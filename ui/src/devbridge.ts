/**
 * webmcp 最小控制通道的页桥（第 5 轮 S1，契约 §dev，M1 实验性）：
 * `window.__archmapDevBridge = { call(name, args?), getSnapshot() }`，shell 初始化后挂载。
 *
 * - UI 态工具（select/focus/toggle_layer/zoom）在这里**直接驱动前端同一状态源**（不绕过）：
 *   select 走与用户点击同一 selectCard 路径（选中 + 亮灯波及 + 详情抽屉）、toggle_layer 与
 *   工具条 code 图层开关同一实现、zoom 与缩放按钮同一入口（zoomBy/fit/overview，含相机写回
 *   语义）——保证 AI 看到和操作的就是用户看到的。
 * - 其余工具 POST 内核 `/api/dev/tool` 分发（feature CRUD / reanchor_confirm 复用内核写路径；
 *   get_state 的 ui 字段——选中态/实时缩放——由本桥合并，内核不知道 UI 态）。
 * - getSnapshot()：本地 UI 状态快照，不碰内核。
 * - call 永不 reject：失败一律以 `{ error: { code, message } }` resolve（内核契约错误透传 code）。
 */
import type { Canvas } from './canvas/render.ts';
import { ZOOM_MAX, ZOOM_MIN, clamp } from './canvas/camera.ts';
import { cardId, type DetailLevel, type ViewMode } from './canvas/scene.ts';
import type { Camera, ProjectMode } from './model/types.ts';
import { KernelError, describeError, isRecord, type Transport } from './transport/types.ts';

export interface DevSelected {
  project: string;
  key: string;
  kind: string;
  id: string;
}

export interface DevSnapshot {
  ready: boolean;
  transport: Transport['kind'];
  mode: ViewMode;
  code_layer: boolean;
  camera: Camera;
  zoom: number;
  zoom_pct: number;
  zoom_level: DetailLevel;
  active: string[];
  projects: { id: string; name: string; mode: ProjectMode; active: boolean }[];
  selected: DevSelected | null;
}

export interface DevBridgeDeps {
  transport: Transport;
  canvas: Canvas;
  /** 首轮装载完成（成功或已展示错误）后为 true（root dataset ready）。 */
  ready(): boolean;
  /** 语义缩放当前分级（state.detail，随 renderCanvas 更新）。 */
  detail(): DetailLevel;
  mode(): ViewMode;
  codeLayer(): boolean;
  projects(): { id: string; name: string; mode: ProjectMode }[];
  active(): string[];
  /**
   * 选中一张卡并触发亮灯/抽屉（app.selectCard，与用户点击同一路径）。
   * 返回是否命中当前画布上的卡片。
   */
  selectCard(project: string, key: string): boolean;
  /** 代码图层开关（工具条同一实现：aria-pressed + 重渲染）。 */
  setCodeLayer(on: boolean): void;
}

export interface DevBridge {
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  getSnapshot(): DevSnapshot;
}

declare global {
  interface Window {
    __archmapDevBridge?: DevBridge;
  }
}

const UI_TOOLS: readonly string[] = ['select', 'focus', 'toggle_layer', 'zoom'];

function err(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

/** 挂载页桥；`view` 不可用（无默认视图的文档）时静默跳过。返回摘除函数。 */
export function mountDevBridge(deps: DevBridgeDeps, view: Window | null): () => void {
  if (!view) return () => {};

  function snapshotCore(): DevSnapshot {
    const active = deps.active();
    const cam = deps.canvas.camera();
    const sel = deps.canvas.selected();
    let selected: DevSelected | null = null;
    if (sel) {
      const i = sel.indexOf('|');
      if (i > 0) {
        const project = sel.slice(0, i);
        const key = sel.slice(i + 1);
        selected = { project, key, kind: key.split(':', 1)[0] || key, id: sel };
      }
    }
    return {
      ready: deps.ready(),
      transport: deps.transport.kind,
      mode: deps.mode(),
      code_layer: deps.codeLayer(),
      camera: { ...cam },
      zoom: cam.z,
      zoom_pct: Math.round(cam.z * 100),
      zoom_level: deps.detail(),
      active,
      projects: deps.projects().map((p) => ({ ...p, active: active.includes(p.id) })),
      selected,
    };
  }

  /** args.project 解析：显式值须已打开；缺省时恰好一个激活项目用它，否则报错。 */
  function resolveProject(args: Record<string, unknown>): string | { error: { code: string; message: string } } {
    const raw = args.project;
    if (raw !== undefined && raw !== null && raw !== '') {
      const p = String(raw);
      if (!deps.projects().some((x) => x.id === p)) {
        return err('project_not_open', `项目未在 UI 打开：${p}`);
      }
      return p;
    }
    const active = deps.active();
    if (active.length === 1) return active[0];
    if (active.length === 0) return err('no_active_project', '当前没有激活项目');
    return err(
      'bad_param',
      `当前有 ${active.length} 个激活项目，须用 args.project 指定（getSnapshot().projects 可查）`,
    );
  }

  function requireKey(args: Record<string, unknown>): string | { error: { code: string; message: string } } {
    const raw = args.key;
    if (typeof raw !== 'string' || !raw.trim()) {
      return err('bad_param', '缺少 args.key（完整节点 key，如 "feature:F1"、"file:src/a.ts"、"dir:lib"）');
    }
    return raw.trim();
  }

  function isErr(v: unknown): v is { error: { code: string; message: string } } {
    return isRecord(v) && isRecord(v.error);
  }

  const tools: Record<string, (args: Record<string, unknown>) => unknown> = {
    /** 选中节点/功能：同用户点击（canvas.select + 亮灯波及 + 详情抽屉）。 */
    select(args) {
      const project = resolveProject(args);
      if (isErr(project)) return project;
      const key = requireKey(args);
      if (isErr(key)) return key;
      if (!deps.selectCard(project, key)) {
        return err('node_not_visible', `当前画布上没有卡片 ${key}（检查项目是否激活、模式/代码图层/语义缩放级）`);
      }
      return { ok: true, selected: { project, key, id: cardId(project, key) }, ui: snapshotCore() };
    },
    /** 画布聚焦：给 key 平移居中该节点（缩放不变）；不给 key 聚焦该项目帧。 */
    focus(args) {
      const project = resolveProject(args);
      if (isErr(project)) return project;
      const key = args.key === undefined || args.key === null || args.key === '' ? null : requireKey(args);
      if (isErr(key)) return key;
      let moved: boolean;
      if (key === null) {
        moved = deps.active().includes(project);
        if (moved) deps.canvas.focusFrame(project);
      } else {
        moved = deps.canvas.focusCard(cardId(project, key));
      }
      if (!moved) {
        return err('node_not_visible', `当前画布上看不到 ${key === null ? '项目帧 ' + project : key}（检查项目是否激活、模式/代码图层/语义缩放级）`);
      }
      return { ok: true, focused: key === null ? { project } : { project, key }, ui: snapshotCore() };
    },
    /** 图层开关：M1 只有 code，与工具条开关同一实现。 */
    toggle_layer(args) {
      const layer = typeof args.layer === 'string' && args.layer.trim() ? args.layer.trim() : 'code';
      if (layer !== 'code') {
        return err('m2_layer', `图层 ${layer} 是 M2 占位（任务/文档/坑/Agent），M1 只有 code`);
      }
      deps.setCodeLayer(typeof args.on === 'boolean' ? args.on : !deps.codeLayer());
      return { ok: true, layer: 'code', on: deps.codeLayer(), ui: snapshotCore() };
    },
    /** 设缩放：z 绝对（钳制 0.25-2）/ factor 相对 / to=fit|overview——与缩放按钮同一入口。 */
    zoom(args) {
      if (args.to === 'fit') {
        deps.canvas.fit(true);
      } else if (args.to === 'overview') {
        deps.canvas.overview(true);
      } else if (typeof args.z === 'number' && Number.isFinite(args.z)) {
        const cam = deps.canvas.camera();
        deps.canvas.zoomBy(clamp(args.z, ZOOM_MIN, ZOOM_MAX) / cam.z);
      } else if (typeof args.factor === 'number' && Number.isFinite(args.factor) && args.factor > 0) {
        deps.canvas.zoomBy(args.factor);
      } else {
        return err('bad_param', 'zoom 需要 args.z（绝对缩放 0.25-2）/ args.factor（正数）/ args.to（"fit"|"overview"）');
      }
      const cam = deps.canvas.camera();
      return {
        ok: true,
        camera: { ...cam },
        zoom: cam.z,
        zoom_pct: Math.round(cam.z * 100),
        zoom_level: deps.detail(),
      };
    },
  };

  /** 内核工具的 args.project 注入：缺省且恰好一个激活项目时填入（AI 操作的就是用户看到的）。 */
  function withProject(args: Record<string, unknown>): Record<string, unknown> {
    const out = { ...args };
    const empty = out.project === undefined || out.project === null || out.project === '';
    if (empty) {
      const active = deps.active();
      if (active.length === 1) out.project = active[0];
    }
    return out;
  }

  async function call(name: string, args?: Record<string, unknown>): Promise<unknown> {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      if (UI_TOOLS.includes(name)) {
        const tool = tools[name];
        return tool ? tool(a) : err('unknown_tool', `未知工具：${name}`);
      }
      const result = await deps.transport.post('/api/dev/tool', { name, args: withProject(a) });
      // get_state 的选中态/实时缩放由页桥合并（内核不知道 UI 态，契约 §dev）。
      if (name === 'get_state' && isRecord(result)) {
        return { ...result, ui: snapshotCore() };
      }
      return result;
    } catch (e) {
      if (e instanceof KernelError) return err(e.code, e.message);
      return err('bridge_error', describeError(e));
    }
  }

  const bridge: DevBridge = {
    call,
    getSnapshot: snapshotCore,
  };
  view.__archmapDevBridge = bridge;
  return () => {
    if (view.__archmapDevBridge === bridge) delete view.__archmapDevBridge;
  };
}
