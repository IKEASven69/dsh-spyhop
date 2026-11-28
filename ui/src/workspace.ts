/**
 * 工作区现场快照（第 5 轮 S5）纯函数：快照构建、脏检测（含相机容差）、名称校验、恢复计划。
 * 协议面（.archmap/workspace/<name>.json，契约 §workspace）：
 *   { version: 0, name, projects: [{path, camera, layers, mode, selected?}], savedAt }
 * 本模块无 DOM / transport 依赖：app.ts 传值调用，mock 传输复用同一套名称校验。
 */
import { round } from './canvas/camera.ts';
import type { ViewMode } from './canvas/scene.ts';
import type { Camera } from './model/types.ts';

/** 单项目的现场切片（契约 §workspace 的 projects[] 条目）。 */
export interface WorkspaceProjectSnapshot {
  path: string;
  camera: Camera;
  layers: string[];
  mode: ViewMode;
  /** 该项目内被选中的节点 key；无选中省略。 */
  selected?: string;
}

/** 一个工作区（保存/加载的单位；加载得到的还带 savedAt）。 */
export interface WorkspaceSnapshot {
  name: string;
  projects: WorkspaceProjectSnapshot[];
  savedAt?: string;
}

/** GET /api/workspace/list 响应条目。 */
export interface WorkspaceEntry {
  name: string;
  savedAt: string;
  projects: number;
}

/** 选择器里的一行：条目 + 它所在的宿主项目（工作区文件存在哪个项目的 .archmap/ 下）。 */
export interface HostedEntry extends WorkspaceEntry {
  host: string;
}

/** 当前「现场」：从应用状态抽取的最小输入。 */
export interface WorkspaceScene {
  /** 激活项目（画布上的项目组合，顺序即帧序）。 */
  active: string[];
  /** 画布实时相机（单项目 = 该项目相机；多项目同框 = 共享的世界相机）。 */
  camera: Camera;
  mode: ViewMode;
  codeLayer: boolean;
  /** 当前选中卡 `<项目>|<key>`，无选中 null。 */
  selected: string | null;
}

/** 相机取整（与相机写回 layout.json 同口径：x/y 一位小数、z 四位）；比较前先取整，防浮点尾差误报脏。 */
export function tidyCamera(cam: Camera): Camera {
  return { x: round(cam.x, 1), y: round(cam.y, 1), z: round(cam.z, 4) };
}

function sameCam(a: Camera, b: Camera): boolean {
  const x = tidyCamera(a);
  const y = tidyCamera(b);
  return x.x === y.x && x.y === y.y && x.z === y.z;
}

function validCamera(cam: unknown): Camera | null {
  if (cam === null || typeof cam !== 'object') return null;
  const c = cam as Record<string, unknown>;
  const { x, y, z } = c;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || z <= 0) return null;
  return { x, y, z };
}

/** 图层开关 → 协议 layers（M1：功能层恒开 + 代码层开关）。 */
export function layersOf(codeLayer: boolean): string[] {
  return codeLayer ? ['feature', 'code'] : ['feature'];
}

/** 协议 layers → 代码图层开关。 */
export function codeLayerOf(layers: unknown): boolean {
  return Array.isArray(layers) && layers.includes('code');
}

/**
 * 从现场构建快照。相机取画布实时相机：多项目同框时各项目记录同一个世界相机，
 * 模式/图层是全局开关也各记同值——恢复时统一取首个项目的值（契约 §workspace）。
 */
export function captureWorkspace(name: string, scene: WorkspaceScene): WorkspaceSnapshot {
  const camera = tidyCamera(scene.camera);
  const projects = scene.active.map((path) => {
    const project: WorkspaceProjectSnapshot = {
      path,
      camera: { ...camera },
      layers: layersOf(scene.codeLayer),
      mode: scene.mode,
    };
    if (scene.selected?.startsWith(`${path}|`)) project.selected = scene.selected.slice(path.length + 1);
    return project;
  });
  return { name, projects };
}

/**
 * 两份现场是否相同（脏检测 = 当前现场 ≠ 基线）：项目组合与顺序、相机（取整后）、图层、模式、选中
 * 任一不同即不同。name / savedAt 不参与（比较的是现场，不是文件）。
 */
export function sameSnapshot(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  if (a.projects.length !== b.projects.length) return false;
  return a.projects.every((x, i) => {
    const y = b.projects[i]!;
    return x.path === y.path
      && sameCam(x.camera, y.camera)
      && x.mode === y.mode
      && codeLayerOf(x.layers) === codeLayerOf(y.layers)
      && (x.selected ?? null) === (y.selected ?? null);
  });
}

const RESERVED_STEMS = new Set([
  'con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8',
  'com9', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const RESERVED_CHARS = '<>:"/\\|?*';
export const WORKSPACE_NAME_MAX = 64;

/**
 * 名称校验（与内核 validate_workspace_name 同口径；名称即文件名 stem）：trim 后非空、≤64 字符、
 * 不是 `.`/`..`、不含控制字符与 Windows 文件名保留字符、不是保留设备名。
 * 返回 null = 合法，否则给用户看的错误文案。
 */
export function workspaceNameError(raw: string): string | null {
  const name = raw.trim();
  if (!name) return '工作区名称不能为空';
  if ([...name].length > WORKSPACE_NAME_MAX) return `工作区名称超过 ${WORKSPACE_NAME_MAX} 字符`;
  if (name === '.' || name === '..') return `工作区名称不允许「${name}」`;
  for (const ch of name) {
    const cp = ch.codePointAt(0)!;
    // Unicode Cc：C0（U+0000–U+001F）、DEL 与 C1（U+007F–U+009F），同 Rust char::is_control。
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return '工作区名称含控制字符';
    if (RESERVED_CHARS.includes(ch)) return `工作区名称含文件名保留字符：${ch}`;
  }
  if (RESERVED_STEMS.has(name.toLowerCase())) return `工作区名称是 Windows 保留设备名：${name}`;
  return null;
}

/** 恢复计划：加载到的工作区 → 切换动作的确定性输入。 */
export interface WorkspaceRestorePlan {
  /** 依序重开的项目路径（去重保序）。 */
  paths: string[];
  mode: ViewMode;
  codeLayer: boolean;
  /** 现场相机：首个带合法相机的项目；一个都没有为 null（退回自动适应）。 */
  camera: Camera | null;
  /** 恢复选中：首个带 selected 的项目。 */
  selection: { project: string; key: string } | null;
}

/** restorePlan 的宽松输入：接受 WorkspaceSnapshot 与 transport 层的 WorkspaceData
 *  （后者 mode/layers/selected 是透传的 string/unknown——restorePlan 自己做运行时防御）。 */
export interface WorkspaceLike {
  name: string;
  projects: ReadonlyArray<{
    path?: unknown;
    camera?: unknown;
    layers?: unknown;
    mode?: unknown;
    selected?: unknown;
  }>;
  savedAt?: string;
}

/**
 * 工作区 → 恢复计划。模式/图层/相机取**首个**项目的值（保存侧各项目同值记录）。
 * 引擎已校验过文件；这里仍逐条防御（缺字段/未来取值跳过而不抛），坏条目不拖垮整次切换。
 *
 * 模式不变式归一（R1a 定稿「详细模式 ⇔ 代码图层开启」）：协议值 mode:"badge"/"work" 不迁移，
 * 但凡不满足「work 且代码图层开」的旧快照（work+代码关、badge+代码开）恢复时一律归一为
 * 概要模式 + 代码关——按钮态与画面永不脱钩。
 */
export function restorePlan(ws: WorkspaceLike): WorkspaceRestorePlan {
  const plan: WorkspaceRestorePlan = { paths: [], mode: 'badge', codeLayer: false, camera: null, selection: null };
  let switches = false;
  for (const p of Array.isArray(ws.projects) ? ws.projects : []) {
    if (!p || typeof p.path !== 'string' || !p.path.trim()) continue;
    if (!plan.paths.includes(p.path)) plan.paths.push(p.path);
    plan.camera ??= validCamera(p.camera);
    if (!switches && (p.mode === 'badge' || p.mode === 'work')) {
      switches = true;
      plan.mode = p.mode;
      plan.codeLayer = codeLayerOf(p.layers);
    }
    if (!plan.selection && typeof p.selected === 'string' && p.selected) {
      plan.selection = { project: p.path, key: p.selected };
    }
  }
  if (!(plan.mode === 'work' && plan.codeLayer)) {
    plan.mode = 'badge';
    plan.codeLayer = false;
  }
  return plan;
}

/** 选择器排序：最近保存在前；同刻按宿主、名称升序（稳定、与输入顺序无关）。 */
export function sortEntries(entries: HostedEntry[]): HostedEntry[] {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...entries].sort((a, b) => cmp(b.savedAt, a.savedAt) || cmp(a.host, b.host) || cmp(a.name, b.name));
}

// ---- 最近打开（F8 门面批第二项）：内核 workspace 数据聚合的历史项目组合 ----
// 数据源只有 .archmap/workspace/<name>.json（内核侧，两壳同源），UI 不造第二份存储；
// 快照里的 projects[].path 就是「历史项目路径」，组合重开复用 restorePlan 同一展开。

/** 「最近打开」菜单的一行：一个已保存工作区承载的历史项目组合。 */
export interface RecentEntry {
  /** 工作区文件所在宿主项目 id（重开时 loadWorkspace 的宿主参数）。 */
  host: string;
  /** 工作区名（重开时 loadWorkspace 的名称参数）。 */
  name: string;
  /** 保存时刻（引擎盖章的 RFC 3339；快照缺失时空串，排序沉底）。 */
  savedAt: string;
  /** 该组合去重保序后的项目路径（restorePlan 展开口径）。 */
  paths: string[];
}

/**
 * 聚合「最近打开」：输入 = 各宿主项目的全部工作区快照（宿主 id + 快照本体）。
 * 每条经 restorePlan 展开项目组合（坏条目自然被跳过，不拖垮整表）；同一项目组合
 * （路径序列相同）只留最近保存的一次；结果按 savedAt 倒序（最近在前）。
 * 无有效条目返回空数组——上层据此隐藏入口（不出现假按钮）。
 */
export function recentEntries(items: ReadonlyArray<{ host: string; snapshot: WorkspaceLike }>): RecentEntry[] {
  const byKey = new Map<string, RecentEntry>();
  for (const { host, snapshot } of items) {
    const paths = restorePlan(snapshot).paths;
    if (!paths.length) continue;
    const savedAt = typeof snapshot.savedAt === 'string' ? snapshot.savedAt : '';
    const key = paths.join('\n');
    const prev = byKey.get(key);
    if (!prev || prev.savedAt <= savedAt) {
      byKey.set(key, { host, name: snapshot.name, savedAt, paths: [...paths] });
    }
  }
  return [...byKey.values()].sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
}
