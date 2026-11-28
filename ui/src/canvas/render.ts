/**
 * 画布渲染层（命令式 DOM + SVG，PLAN D3）：先量卡片尺寸再布局，然后画 SVG 边；
 * 平移 / 滚轮缩放 / 卡片拖动 / 项目框聚焦。交互参照原型 canvas-workbench-proto.html :2584-2676。
 * 不持有业务状态：坐标写回、详情抽屉、相机持久化都经 hooks 交给 app。
 */
import { el, svgEl } from '../dom.ts';
import { iconEl } from '../icons.ts';
import { CONFLICT_BADGE_LABEL, conflictTitle, healthBadge } from '../checks.ts';
import { gapBadgeTitle } from '../gap.ts';
import { heatBadgeText, heatTitle } from '../heat.ts';
import type { Camera, Pos, ProjectMode } from '../model/types.ts';
import type { ShellRefs } from '../shell.ts';
import { FIT, IDENTITY, OVERVIEW, ZOOM_MAX, ZOOM_MIN, cameraCss, centerOn, clamp, fitBounds, fitFocus, panBy, round, toWorld, zoomAt, type Rect } from './camera.ts';
import { attach, curve, flowCurve, overlaps, sideLink, unionBounds } from './geometry.ts';
import { FOCUS_STAGE_PAD, focusLayout, isForwardHop, type FocusItem } from './focus.ts';
import { layoutProject, stackFrames, type FrameBox, type Size } from './layout.ts';
import { marqueeHits, normalizeRect } from './marquee.ts';
import { allCards, waveStats, type CardSpec, type EdgeSpec, type Lod, type Meter, type ProjectSpec } from './scene.ts';
import { TRACE_LAYER_NAMES, TRACE_LAYER_NOTES, layoutTrace, traceWaveCounts, type TraceLayerName } from './trace.ts';

/** 全景追溯场景（0.1.1 P3）：该项目的卡片走四层分层布局。 */
export interface TraceScene {
  /** 项目超过大仓保护线（节点数 > 200）：层名旁给「折叠」入口，点按把该层折回一张折叠卡。 */
  foldable: boolean;
}

export interface SceneProject {
  spec: ProjectSpec;
  name: string;
  color: number;
  mode: ProjectMode;
  /** layout.json（或只读项目的会话内存）里的局部坐标。 */
  saved: Record<string, Pos>;
  /** 卡片内部 LOD 档（S2）：block 渲染纯色块，full/compact 常规结构（内容量由 buildProjectSpec 按 lod 收紧）。 */
  lod: Lod;
  /** 全景追溯场景（0.1.1 P3）：四层分层布局（layoutTrace）；卡片坐标是派生的——不可拖动写回、
   *  波及不做文件级聚焦归拢、舞台内无关卡只压暗不清场。缺省 = 既有场景。 */
  trace?: TraceScene;
}

export interface CanvasHooks {
  /** 卡片拖动落下：局部坐标（已取整）。 */
  onMove(project: string, key: string, local: Pos): void;
  /** 点卡片（null = 点空白）。 */
  onSelect(card: CardSpec | null): void;
  /** 点项目框标题。 */
  onProject(project: string): void;
  /** 用户主动改了相机（平移结束 / 滚轮 / 缩放按钮 / 适应 / 总览 / 聚焦）。 */
  onCamera(cam: Camera): void;
  /** 相机缩放值变化（含程序性 setCamera/fit/overview）：F3 语义缩放分级由此驱动。 */
  onZoom(cam: Camera): void;
  /** 橡皮筋框选结束（F4 / 0.2.0 P5）：命中的卡片 id（`<项目>|<key>`，字典序，命中集由
   *  setMarqueeKinds 决定——建功能只文件 / 批注三类）；拖出框但零命中不回调。 */
  onMarquee(hits: string[]): void;
  /** 全景追溯（0.1.1 P3）：点层名旁的「折叠」，把该项目这一层折回一张折叠卡。 */
  onTraceFold?(project: string, layer: TraceLayerName): void;
}

export interface Canvas {
  render(projects: SceneProject[]): void;
  camera(): Camera;
  setCamera(cam: Camera): void;
  fit(user: boolean): void;
  overview(user: boolean): void;
  zoomBy(factor: number): void;
  focusFrame(project: string): void;
  select(cardId: string | null): void;
  /** 当前选中的卡片 id（`<项目>|<key>`），无选中为 null（S1 devbridge 快照用）。 */
  selected(): string | null;
  /** 画布平移居中到某卡片（缩放不变；相机写回语义同 focusFrame）。卡片不在当前画布 → false。 */
  focusCard(cardId: string): boolean;
  /** 亮灯波及：wave = 卡片 id → 跳数（1 起）；null 清除。选中卡为源头。非空时压暗 + 徽章 + 自动适应波及子图。
   *  hold（M2-R9 D14 改动影响入口）：点亮集合来源是「改动集」而非用户选中——没有选中卡时，
   *  波及默认随重渲染（LOD/分级切换）清场；hold=true 的改动集亮灯跨重渲染保留（重渲染尾部
   *  applyWaveClasses 会按新卡片集重贴类）。点选卡片 / Esc / 点空白（select→applyWave(null)）仍即清场。 */
  applyWave(wave: Map<string, number> | null, opts?: { minZ?: number; hold?: boolean }): void;
  /** 波及来源卡的种类（S3-2）：'file' = 聚焦布局进行中（app 据此冻结语义分级），null = 无波及。 */
  waveLevel(): 'file' | 'feature' | null;
  /** 橡皮筋命中的卡种（0.2.0 P5 批注模式 ↔ Shift 框选建功能互斥的一半）：
   *  缺省 ['file']（建功能口径）；批注模式由 app 切 ['feature','file','task']。 */
  setMarqueeKinds(kinds: string[]): void;
  /** 右栏联动（S3）：悬停抽屉波及行时高亮对应画布卡片；null 清除。卡片不在画布上时静默忽略。 */
  hover(cardId: string | null): void;
  /** 某项目当前画布上全部卡片的局部坐标（取整），用于首次拖动时把整幅布局钉进 layout.json。 */
  localPositions(project: string): Record<string, Pos>;
  /** 画布上有卡片但全部在视口外（样式走查 #2/#3 的兜底判定；无卡片返回 false）。 */
  allCardsOffscreen(): boolean;
  /** 平移居中当前语义级的全部卡片（缩放不变；样式走查 #2：分级变化后把本级内容拉回视口）。
   *  只平移不改 z——分级切换本身已把 z 带进新级的阈值带，改 z 会再生「fit 又跨级」的振荡。 */
  fitLevel(user: boolean): void;
  /** fit 全部卡片但把缩放钳在给定阈值带内（ensureCardsVisible 用）：自动回中不换档——跨档会触发
   *  重渲染把兜底提示立刻隐藏（并产生 fit↔布局在阈值上的拉锯）。 */
  fitClamped(user: boolean, band: { min: number; max: number }): void;
  /** 一次性 fit 全部卡片（不迭代）：refitView 用——「fit→跨 LOD 重排→再 fit」会在阈值上来回振荡，
   *  这里只算一次相机，收尾用 fitLevel 平移居中（refitView 先渲染再 fitAll 再渲染，取到稳定档）。 */
  fitAll(user: boolean): void;
  /** 回放只读（M3 R5a D26）：开着时卡片只作平移抓手（不拖动写回、不点选开抽屉）、
   *  Shift 不出橡皮筋（不进建功能流程）；平移/缩放/适应仍可用。 */
  setReadonly(v: boolean): void;
  destroy(): void;
}

interface PlacedCard {
  spec: CardSpec;
  el: HTMLElement;
  /** 布局真值（layout.json 口径的显示矩形）：拖动写回、localPositions 钉布局都用它。 */
  home: Rect;
  /** 当前显示矩形：常态 = home；文件波及聚焦布局下波及卡被临时归拢（不写回）。 */
  rect: Rect;
}

type Gesture =
  | { type: 'pan'; pointer: number; sx: number; sy: number; start: Camera; moved: boolean; click?: string }
  | { type: 'drag'; pointer: number; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  /** Shift + 空白拖动 = 橡皮筋（F4）：世界坐标下命中文件卡；空白普通拖动仍是平移。 */
  | { type: 'marquee'; pointer: number; sx: number; sy: number; moved: boolean; hits: string[] };

const DRAG_THRESHOLD = 4;
const WHEEL_SETTLE_MS = 400;
/** 波及 fitView（S3/S3-2）：呼吸边距、缩放上限（小子图不无限放大）；顶部再预留一条给悬浮徽章。 */
const WAVE_FIT = { minZ: ZOOM_MIN, maxZ: 1.15, pad: 24 };
const WAVE_TOP_RESERVE = 40;
/** 选中态下波及 fit 为右侧抽屉 + 徽章呼吸位预留的视口宽度（样式走查 #7：窄视口抽屉减宽到 280，
 *  预留随视口分档，亮灯子图不再被抽屉盖住约 15px）。 */
export function waveDrawerReserve(vpW: number): number {
  return (vpW < 1280 ? 280 : 320) + 24;
}

export function createCanvas(ui: ShellRefs, hooks: CanvasHooks): Canvas {
  const doc = ui.root.ownerDocument;
  let cam: Camera = { ...IDENTITY };
  let cards = new Map<string, PlacedCard>();
  let edges: EdgeSpec[] = [];
  let imports: EdgeSpec[] = [];
  let frames: FrameBox[] = [];
  let origins = new Map<string, Pos>();
  let selected: string | null = null;
  /** 亮灯波及（F3）：卡片 id → BFS 跳数（1 起）；非空时画布压暗（原型 am-wave/am-dim，:103-104）。 */
  let wave = new Map<string, number>();
  /** 改动集亮灯（M2-R9 D14，applyWave 的 hold）：跨重渲染保留的波及（无选中卡场景）；选中/清除即 false。 */
  let waveHold = false;
  /** 波及来源卡种类（S3-2）：file → 聚焦布局 + app 冻结语义分级；feature → 自然版式。 */
  let waveKind: 'file' | 'feature' | null = null;
  /** 进入波及前的相机（S3-2）：文件波及是临时聚焦视图，退出时还原；功能波及保持 S3「留在原地」。 */
  let camBeforeWave: Camera | null = null;
  /** 波及舞台（世界坐标，S3-2）：罩板镂空、幽灵清场、徽章锚定与 leader 连线的几何依据。 */
  let waveStage: Rect | null = null;
  /** 右栏波及行悬停联动（S3）：当前被高亮的卡片 id。 */
  let hovered: string | null = null;
  let gesture: Gesture | null = null;
  /** 回放只读（M3 R5a D26）：回放态禁拖卡/框选/点选（见 setReadonly）。 */
  let readonly = false;
  let wheelTimer: ReturnType<typeof setTimeout> | null = null;
  // 波及舞台罩板（S3-2）：一个带超大扩散阴影的圆角矩形——阴影把舞台外压暗 ~5%，舞台内保持原底色
  // （「提亮镂空」），挂在 world 最底层（卡片与边都压在它上面）。
  const stageEl = el(doc, 'div', 'am-stage');
  stageEl.dataset.role = 'wave-stage';
  stageEl.style.cssText = 'display:none';
  ui.world.prepend(stageEl);
  // 悬浮波及徽章（S3）：琥珀底大字「波及 N 功能 · N 文件 · 最深 N 跳」；S3-2 起锚定在舞台正上方。
  const waveBadge = el(doc, 'div', 'am-wavebadge');
  waveBadge.dataset.role = 'wave-badge';
  ui.body.append(waveBadge);

  function applyCamera() {
    ui.world.style.transform = cameraCss(cam);
    ui.zoomPct.textContent = `${Math.round(cam.z * 100)}%`;
    // 色块档（LOD block）的最小可读尺寸（样式走查 #9）：块内文字/内边距按 1/z 反向缩放，
    // 屏幕像素尺寸恒定，深缩放下不再缩成几条不可见的浅灰小条。
    ui.root.style.setProperty('--am-z', String(cam.z));
    positionBadge();
  }

  function viewport() {
    return { w: ui.body.clientWidth || 1000, h: ui.body.clientHeight || 600 };
  }

  /** 数量比例条（S2 评审口径「数量徽章改 3px 比例条」）：fill 宽 = value/max，label 保留数值文本。 */
  function meterEl(meter: Meter): HTMLElement {
    const m = el(doc, 'div', 'am-meter');
    const track = el(doc, 'div', 'am-meter-track');
    const fill = el(doc, 'div', 'am-meter-fill');
    fill.style.width = `${meter.max > 0 ? Math.round((meter.value / meter.max) * 100) : 0}%`;
    track.append(fill);
    const lb = el(doc, 'span', 'am-meter-lb', meter.label);
    lb.title = meter.label;
    m.append(track, lb);
    return m;
  }

  /**
   * 卡片 DOM。lod='block'（LOD 色块档，z<30%）：退化为纯色块——功能卡填项目色、文件卡填类型色、
   * 目录卡中性灰，只留数量文本（评审口径「纯色块+文件数」）；compact/full 走常规结构。
   */
  function cardEl(spec: CardSpec, color: number, lod: Lod): HTMLElement {
    const n = el(doc, 'div', spec.kind === 'feature' ? 'am-node am-f' : `am-node am-sat k-${spec.kind}`);
    // 坑图层开启且有未修坑：红色描边提示（M2 第 3 轮，PLAN M2-R5「坑图层」）。
    if (spec.pits?.hot) n.classList.add('am-pithot');
    n.dataset.card = spec.id;
    n.dataset.kind = spec.kind;
    n.dataset.key = spec.key;
    if (spec.ty !== undefined) n.dataset.ty = spec.ty;
    n.style.setProperty('--am-pc', `var(--am-p${color})`);
    // 悬浮白话（0.1.1 P3 全景追溯的需求/任务/折叠卡给；既有卡片不带 = 行为不变）。
    if (spec.tip) n.title = spec.tip;
    if (lod === 'block') {
      n.classList.add('am-block');
      // 色块档文字：全景追溯的需求/任务/折叠卡给 blockText（标题或计数），其余走比例条的数量文本（既有口径）。
      const text = spec.blockText ?? spec.meter?.label;
      if (text) n.append(el(doc, 'div', 'am-blockn', text));
      return n;
    }
    const title = el(doc, 'div', 't', spec.title);
    // 目录卡标题行前置文件夹图标（S4 禁 emoji；.am-sat .t 已是 flex 行，图标占位不挤文本）。
    if (spec.kind === 'dir') title.prepend(iconEl(doc, 'folder'));
    n.append(title);
    if (spec.kind === 'feature') {
      if (spec.sub) n.append(el(doc, 'div', 's', spec.sub));
      if (spec.badges.length) {
        const b = el(doc, 'div', 'am-badges');
        for (const text of spec.badges) b.append(el(doc, 'span', 'am-bdg', text));
        n.append(b);
      }
      // 归属坑角标（M2 第 3 轮）：卡内计数徽章，未修>0 红色；悬停说明坑 = 踩过的问题与绕过/修复办法。
      if (spec.pits && spec.pits.total > 0) {
        const pb = el(doc, 'span', `am-bdg am-pitbdg${spec.pits.unfixed > 0 ? ' hot' : ''}`, `坑 ${spec.pits.total}`);
        pb.title = spec.pits.unfixed > 0
          ? `归属 ${spec.pits.total} 个坑（${spec.pits.unfixed} 个未修）`
          : `归属 ${spec.pits.total} 个坑（都已绕过或修复）`;
        n.append(pb);
      }
      // 健康徽标三态（M2 第 5 轮，PLAN §11.9 §3）：配置了体检命令的功能显示；绿=最近体检通过、
      // 琥珀=改动后未重新体检（或还没体检过）、红=最近体检失败；悬停 title 是白话全文。
      if (spec.health) {
        const h = healthBadge(spec.health);
        const hb = el(doc, 'span', `am-bdg am-healthbdg ${h.tone}`, h.label);
        hb.title = h.title;
        n.append(hb);
      }
      // 冲突预警黄条（M3 R5b，D27）：≥2 份归属文档在体检通过后被改动——独立于健康徽标的
      // 叠加信号（判据③不动：三态照判，黄条只说「结论可能已过期」）；复检通过即消。
      if (spec.health?.conflict) {
        const cb = el(doc, 'span', 'am-bdg am-confbdg warn', CONFLICT_BADGE_LABEL);
        cb.dataset.role = 'conflict-badge';
        cb.title = conflictTitle(spec.health.conflict);
        n.append(cb);
      }
      // 验收证据覆盖缺口角标（0.1.0 P5 账本挂节点切片）：无覆盖 = 灰点、有红灯未豁免 = 红点
      //（红点赢过灰点；有条目且无开着的红灯不出角标——缺口明细在功能抽屉的验收段逐条说）。
      if (spec.gap) {
        const gb = el(doc, 'span', `am-gapdot${spec.gap.red ? ' red' : ''}`);
        gb.dataset.role = 'gap-badge';
        gb.title = gapBadgeTitle(spec.gap);
        n.append(gb);
      }
      // 活动热度角标（0.2.0 P4「画布活动热度」）：最近 N 天有事件动过这个功能才出——
      // 与坑角标（琥珀「坑 N」胶囊）、缺口角标（右上灰/红圆点）视觉区分：青色小胶囊 +
      // 节点描边热度圈（am-heated）；悬停/聚焦给最近动作清单（谁/何时/干了什么）。
      if (spec.heat && spec.heat.count > 0) {
        const hb = el(doc, 'span', 'am-bdg am-heatbdg', heatBadgeText(spec.heat));
        hb.dataset.role = 'heat-badge';
        hb.tabIndex = 0;
        hb.title = heatTitle(spec.heat);
        n.classList.add('am-heated');
        n.append(hb);
      }
      if (spec.meter) n.append(meterEl(spec.meter));
    } else {
      // 副标 + 状态徽标（0.1.1 P3）：全景追溯的需求卡 / 任务卡 / 折叠卡用；既有卫星卡不带这两项 = 结构不变。
      if (spec.sub) n.append(el(doc, 'div', 's', spec.sub));
      if (spec.pills.length) {
        const m = el(doc, 'div', 'm');
        for (const p of spec.pills) {
          const s = el(doc, 'span', p.tone ? `am-pill ${p.tone}` : 'am-pill', p.text);
          s.title = p.text;
          m.append(s);
        }
        n.append(m);
      }
      if (spec.meter) n.append(meterEl(spec.meter));
      if (spec.marks?.length) {
        const marks = el(doc, 'div', 'am-marks');
        for (const mk of spec.marks) {
          marks.append(el(doc, 'span', `am-bdg am-mark${mk.tone ? ` ${mk.tone}` : ''}`, mk.text));
        }
        n.append(marks);
      }
    }
    // 代码清单：功能卡（代码图层开）与模块级目录卡（目录内文件预览）。
    if (spec.codes.length) {
      const c = el(doc, 'div', 'am-codes');
      for (const code of spec.codes) {
        const s = el(doc, 'span', '', code);
        s.title = code;
        c.append(s);
      }
      n.append(c);
    }
    return n;
  }

  function frameEl(f: FrameBox, p: SceneProject): HTMLElement {
    const r = f.rect!;
    const box = el(doc, 'div', 'am-pframe');
    box.dataset.frame = f.project;
    box.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
    box.style.setProperty('--am-pc', `var(--am-p${p.color})`);
    const head = el(doc, 'span', 'ph');
    const dot = el(doc, 'span', 'am-pdot');
    const name = el(doc, 'button', 'pname', p.name);
    name.type = 'button';
    name.title = f.project;
    name.addEventListener('click', () => hooks.onProject(f.project));
    const cardCount = allCards(p.spec).length;
    // 帧头摘要（对照表 #7：组件/连/卡 → 功能/流向/卡片，白话可解码）。
    const struct = el(doc, 'span', 'pstruct',
      `${p.mode === 'initialized' ? '已初始化' : '只读'} · 功能 ${p.spec.features.length} · 流向 ${p.spec.flows.length} · 卡片 ${cardCount}`);
    const focus = el(doc, 'button', '', '聚焦');
    focus.type = 'button';
    focus.dataset.pfocus = f.project;
    focus.prepend(iconEl(doc, 'focus'));
    focus.addEventListener('click', (e) => {
      e.stopPropagation();
      focusFrame(f.project);
    });
    head.append(dot, name, struct, focus);
    box.append(el(doc, 'span', 'pbar'), head);
    return box;
  }

  /** 全景追溯卡片（带 layer 字段）：坐标是派生的，不参与拖动写回与文件级聚焦归拢。 */
  function isTraceCard(id: string | null): boolean {
    return id !== null && cards.get(id)?.spec.layer !== undefined;
  }

  /**
   * 全景追溯的层名标注（0.1.1 P3）：画在每一层上方的层间走廊里、与本层最左的卡片左对齐——
   * 「需求 · 需求 · 目标」「任务 · 任务 · 进度」「功能 · …」「文件 · 文件 · 代码位置」。屏幕像素大小恒定（字号与
   * 上间距按 1/z 反向放大，与色块档 .am-blockn 同一手法）：拉远看全貌时卡片缩成色块，层名仍读得清。
   * 项目超过保护线且该层当前是展开的，旁边给「折叠」入口（点按经 hooks.onTraceFold 交给 app）。
   */
  function bandCaptionEl(p: SceneProject, b: { layer: TraceLayerName; x: number; y: number }, o: Pos): HTMLElement {
    const wrap = el(doc, 'div', `am-tlayer k-${b.layer}`);
    wrap.dataset.traceLayer = b.layer;
    wrap.dataset.project = p.spec.project;
    wrap.style.left = `${o.x + b.x}px`;
    wrap.style.top = `${o.y + b.y}px`;
    const inner = el(doc, 'div', 'am-tlayer-i');
    inner.append(el(doc, 'span', 'am-tlayer-n', TRACE_LAYER_NAMES[b.layer]), el(doc, 'span', 'am-tlayer-d', TRACE_LAYER_NOTES[b.layer]));
    const folded = [...cards.values()].some((c) =>
      c.spec.project === p.spec.project && c.spec.kind === 'fold' && c.spec.layer === b.layer);
    if (p.trace?.foldable && !folded) {
      const btn = el(doc, 'button', 'am-tlayer-x', '折叠') as HTMLButtonElement;
      btn.type = 'button';
      btn.dataset.traceFold = b.layer;
      btn.dataset.project = p.spec.project;
      btn.title = `把${TRACE_LAYER_NAMES[b.layer]}层折成一张卡；点击折叠卡可展开。`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        hooks.onTraceFold?.(p.spec.project, b.layer);
      });
      inner.append(btn);
    }
    wrap.append(inner);
    return wrap;
  }

  function render(projects: SceneProject[]) {
    clearMarquee(); // 重建卡片后命中态失效（正常时序手势已结束，这里防御性清理）
    ui.nodes.replaceChildren();
    ui.frames.replaceChildren();
    cards = new Map();
    // ① 先插入全部卡片（隐藏）量尺寸：卡高随标题换行、徽章、代码列表变化。
    const groups = projects.map((p) => {
      const ids: string[] = [];
      for (const spec of allCards(p.spec)) {
        const e = cardEl(spec, p.color, p.lod);
        e.style.visibility = 'hidden';
        e.style.left = '0px';
        e.style.top = '0px';
        ui.nodes.append(e);
        cards.set(spec.id, { spec, el: e, home: { x: 0, y: 0, w: 0, h: 0 }, rect: { x: 0, y: 0, w: 0, h: 0 } });
        ids.push(spec.id);
      }
      return { p, ids };
    });
    const sizes = new Map<string, Size>();
    for (const [id, c] of cards) sizes.set(id, { w: c.el.offsetWidth, h: c.el.offsetHeight });
    // ② 各项目局部布局 → 内容边界 → 项目框堆叠（全景追溯场景走四层分层布局 layoutTrace）。
    const locals = groups.map(({ p, ids }) => {
      const bands = p.trace ? layoutTrace(p.spec, sizes) : null;
      const pos = bands ? bands.pos : layoutProject(p.spec, sizes, p.saved);
      const rects = ids.flatMap((id) => {
        const q = pos.get(id);
        const s = sizes.get(id);
        return q && s ? [{ ...q, ...s }] : [];
      });
      return { project: p.spec.project, pos, bands: bands?.bands ?? null, bounds: unionBounds(rects) };
    });
    frames = stackFrames(locals.map((l) => ({ project: l.project, bounds: l.bounds })));
    origins = new Map(frames.map((f) => [f.project, f.origin]));
    // ③ 放置卡片。
    groups.forEach(({ p, ids }, i) => {
      const o = origins.get(p.spec.project)!;
      for (const id of ids) {
        const c = cards.get(id)!;
        const q = locals[i].pos.get(id);
        const s = sizes.get(id)!;
        if (!q) continue;
        c.home = { x: o.x + q.x, y: o.y + q.y, w: s.w, h: s.h };
        c.rect = { ...c.home };
        c.el.style.left = `${c.rect.x}px`;
        c.el.style.top = `${c.rect.y}px`;
        c.el.style.visibility = '';
      }
    });
    frames.forEach((f, i) => {
      if (f.rect) ui.frames.append(frameEl(f, projects[i]));
    });
    // 全景追溯的层名标注（自上而下四层；挂在项目框同一层，不挡卡片）。
    groups.forEach(({ p }, i) => {
      const bands = locals[i].bands;
      if (!bands) return;
      const o = origins.get(p.spec.project)!;
      for (const b of bands) ui.frames.append(bandCaptionEl(p, b, o));
    });
    edges = projects.flatMap((p) => p.spec.edges);
    imports = projects.flatMap((p) => p.spec.imports);
    if (selected && cards.has(selected)) cards.get(selected)!.el.classList.add('am-lit');
    else {
      // 选中卡随重渲染消失（语义级/图层切换）：波及故事随之失效，一并清掉。
      // 改动集亮灯（hold，M2-R9）没有选中卡，跨重渲染保留：末尾 applyWaveClasses 会重贴类。
      selected = null;
      if (!waveHold) {
        wave = new Map();
        waveKind = null;
      }
    }
    applyWaveClasses(); // 先定显示坐标（文件波及的归拢位）与舞台，再据此画边与撑世界
    sizeWorld();
    drawEdges();
    positionBadge();
  }

  function contentRects(): Rect[] {
    const rects = [...cards.values()].map((c) => c.rect);
    for (const f of frames) if (f.rect) rects.push(f.rect);
    return rects;
  }

  /** SVG 连线层必须同时写 width/height 属性和 CSS 宽高（宿主 svg 规则可能把它压扁，原型 :943 的注释）。 */
  function sizeWorld() {
    const b = unionBounds(contentRects());
    const w = Math.max(800, Math.ceil((b ? b.x + b.w : 0) + 80));
    const h = Math.max(600, Math.ceil((b ? b.y + b.h : 0) + 80));
    ui.world.style.width = `${w}px`;
    ui.world.style.height = `${h}px`;
    ui.svg.setAttribute('width', String(w));
    ui.svg.setAttribute('height', String(h));
    ui.svg.style.width = `${w}px`;
    ui.svg.style.height = `${h}px`;
  }

  function drawEdges() {
    // 亮灯波及（原型 drawEdges :1035-1056）：波及非空时压暗其余，波及路径上的边高亮；
    // 文件级 import 边懒加载——只在亮灯时画波及子图内的**传播边**（S3-2：沿传播方向
    // 跳数恰 +1，D34 反转后传播从引用方走向源头，import 箭头方向即传播方向；
    // 同跳/回边是噪音；涟漪读的是「怎么传到这里」）。
    const on = wave.size > 0;
    const inWave = (id: string) => wave.has(id);
    const inSet = (id: string) => wave.has(id) || id === selected;
    const frag = doc.createDocumentFragment();
    for (const e of edges) {
      const a = cards.get(e.from);
      const b = cards.get(e.to);
      if (!a || !b) continue;
      let lit = false;
      if (on) {
        // 波及 = 入边闭包（D34）：传播沿「引用方 → 被引用方」往源头走，流向边亮的是
        // 指向波及面/源头方向的那条（波及功能引用了选中功能）。
        if (e.kind === 'flow') lit = inWave(e.from) && (inWave(e.to) || e.to === selected);
        else if (e.kind === 'layer') lit = inSet(e.from) && inSet(e.to); // 层间连边：两端都在波及面里才亮（跨层传播路径）
        else lit = e.from === selected || e.to === selected;
      }
      const path = svgEl(doc, 'path');
      path.setAttribute('class', `am-edge ${e.kind}${lit ? ' am-lit' : ''}`);
      path.setAttribute('vector-effect', 'non-scaling-stroke');
      path.dataset.edge = e.kind;
      if (e.kind === 'flow') {
        const c = flowCurve(a.rect, b.rect);
        path.setAttribute('d', c.d);
        // 波及路径上的流向边换琥珀箭头（S3：亮灯色系统一，避免蓝边配琥珀箭头串色）。
        path.setAttribute('marker-end', lit ? 'url(#am-ar-w)' : 'url(#am-ar-a)');
        frag.append(path);
        if (e.label) {
          const t = svgEl(doc, 'text');
          t.setAttribute('class', `am-elabel${lit ? ' am-lit' : ''}`);
          if (c.m === 'h') {
            t.setAttribute('x', String(c.mx));
            t.setAttribute('y', String(c.my - 9));
            t.setAttribute('text-anchor', 'middle');
          } else {
            t.setAttribute('x', String(c.mx + 10));
            t.setAttribute('y', String(c.my + 4));
          }
          t.textContent = e.label;
          frag.append(t);
        }
      } else if (e.kind === 'spine') {
        path.setAttribute('d', attach(a.rect, b.rect));
        frag.append(path);
      } else if (e.kind === 'layer') {
        // 全景追溯的层间连边与依赖入边（0.1.1 P3）：跨层（需求→任务→功能→文件）走上下底顶中点的
        // 挂载线（attach，自动判上下），同层（功能→功能 / 文件→文件）走通用贝塞尔；淡色箭头。
        const la = a.spec.layer;
        const lb = b.spec.layer;
        path.setAttribute('d', la && lb && la !== lb ? attach(a.rect, b.rect) : curve(a.rect, b.rect).d);
        path.setAttribute('marker-end', lit ? 'url(#am-ar-w)' : 'url(#am-ar-l)');
        frag.append(path);
      } else {
        path.setAttribute('d', sideLink(b.rect, a.rect).d);
        frag.append(path);
      }
    }
    if (on) {
      const hopOf = (id: string) => (id === selected ? 0 : wave.get(id));
      for (const e of imports) {
        if (!(inSet(e.from) && inSet(e.to))) continue;
        const ha = hopOf(e.from);
        const hb = hopOf(e.to);
        // 传播边 = 引用方（远端）→ 被引用方（近源头）：to 端比 from 端近一跳（D34 入边闭包）。
        if (ha === undefined || hb === undefined || !isForwardHop(hb, ha)) continue;
        const a = cards.get(e.from);
        const b = cards.get(e.to);
        if (!a || !b) continue;
        const path = svgEl(doc, 'path');
        path.setAttribute('class', 'am-edge import am-lit');
        path.setAttribute('vector-effect', 'non-scaling-stroke');
        path.setAttribute('d', curve(a.rect, b.rect).d);
        path.setAttribute('marker-end', 'url(#am-ar-w)');
        path.dataset.edge = 'import';
        frag.append(path);
      }
      // 徽章 → 起源节点的细连线（S3-2）：从舞台顶边中点沿顶边走到源头卡中轴，再垂直落到卡顶，
      // 端点一颗小圆点；沿顶边的一段与舞台细边框重合，读作「标签引线」。
      const src = selected ? cards.get(selected) : null;
      if (src && waveStage) {
        const tx = waveStage.x + waveStage.w / 2;
        const ty = waveStage.y;
        const sx = src.rect.x + src.rect.w / 2;
        const sy = src.rect.y - 10;
        const bend = sx < tx ? -12 : 12;
        const d =
          Math.abs(tx - sx) < 16
            ? `M${tx},${ty} L${sx},${sy}`
            : `M${tx},${ty} L${sx + bend},${ty} Q${sx},${ty} ${sx},${ty + 12} L${sx},${sy}`;
        const leader = svgEl(doc, 'path');
        leader.setAttribute('class', 'am-leader');
        leader.setAttribute('d', d);
        leader.setAttribute('vector-effect', 'non-scaling-stroke');
        leader.dataset.role = 'wave-leader';
        frag.append(leader);
        const dot = svgEl(doc, 'circle');
        dot.setAttribute('class', 'am-leader-dot');
        dot.setAttribute('cx', String(sx));
        dot.setAttribute('cy', String(sy));
        dot.setAttribute('r', '3');
        dot.dataset.role = 'wave-leader-dot';
        frag.append(dot);
      }
    }
    ui.edges.replaceChildren(frag);
  }

  /**
   * 波及类名只贴在当前画布上存在的卡（原型 am-wave，:103；S3-2 起逐跳分四档 d1–d4）。
   * 每张波及卡写 `--am-hop`（跳数），CSS 涟漪按 `跳数 × 300ms` 阶梯延迟逐跳点亮；
   * 文件波及同时算聚焦布局（focus.ts 纯函数）：波及卡临时归拢成「源头 → 一跳列 → …」的传播图，
   * 舞台（罩板镂空区）内的无关卡整卡隐去；悬浮徽章按**当前画布可见**的波及卡统计。
   */
  function applyWaveClasses() {
    for (const c of cards.values()) {
      c.el.classList.remove('am-wave', 'd1', 'd2', 'd3', 'd4', 'am-out', 'am-ghost');
      c.el.style.removeProperty('--am-hop');
      c.el.style.removeProperty('--am-fade');
      c.rect = { ...c.home }; // 显示坐标复位；聚焦布局只重写波及卡
      // 复位必须同步回 DOM：聚焦布局的临时归拢位直接写在 el.style 上（下方归拢段），
      // 只复位模型会让上一场波及的归拢位残留在画布上——D34 反转后选中卡自身常在波及集里，
      // Esc 后框选/拖拽即命中残留位（e2e 场景④实测照见；拖残留位还有把临时位写回 layout.json
      // 的风险面）。常态渲染路径 el 本就在 home，此处同步是零变化无操作。
      if (c.el.style.left !== `${c.home.x}px` || c.el.style.top !== `${c.home.y}px`) {
        c.el.style.left = `${c.home.x}px`;
        c.el.style.top = `${c.home.y}px`;
      }
    }
    const visible = new Map<string, number>();
    for (const [id, hop] of wave) {
      const c = cards.get(id);
      if (!c) continue;
      visible.set(id, hop);
      c.el.style.setProperty('--am-hop', String(hop));
      // 跳数内容衰减（S3-3 评审）：1 跳 100% / 2 跳 92% / 3 跳 80% / ≥4 跳 65%（CSS 按档取用）。
      c.el.style.setProperty('--am-fade', hop <= 1 ? '1' : hop === 2 ? '.92' : hop === 3 ? '.8' : '.65');
      c.el.classList.add('am-wave', hop <= 1 ? 'd1' : hop === 2 ? 'd2' : hop === 3 ? 'd3' : 'd4');
    }
    waveStage = null;
    const src = selected ? cards.get(selected) : undefined;
    // 对比幽灵（S3-3 评审）：亮灯舞台里保留一张距源头最近的未波及卡——整场聚光必须有明暗对比对象，
    // 否则「全画布皆波及、无压暗可比」或「唯一未波及卡被视口裁掉」两种失衡都会出现（lit-hippo 的
    // telegram.ts / f3 全波及就是这两例）。幽灵卡扩进舞台（fit 保证完整入画）并豁免清场，保持压暗态。
    let ghostId: string | null = null;
    if (src && visible.size) {
      const scx = src.home.x + src.home.w / 2;
      const scy = src.home.y + src.home.h / 2;
      let bestD = Number.POSITIVE_INFINITY;
      for (const c of cards.values()) {
        if (visible.has(c.spec.id) || c.spec.id === selected || c.spec.project !== src.spec.project) continue;
        const d = (c.home.x + c.home.w / 2 - scx) ** 2 + (c.home.y + c.home.h / 2 - scy) ** 2;
        if (d < bestD) {
          bestD = d;
          ghostId = c.spec.id;
        }
      }
      if (ghostId) cards.get(ghostId)!.el.classList.add('am-ghost');
    }
    if (visible.size && src) {
      if (waveKind === 'file') {
        // 聚焦布局（S3-2）：文件级波及的自然版式是单列散布（真实仓里波及卡散在万 px 竖列上），
        // 归拢成跳数分层图才能「徽章+子图同框」；budget 预留右栏抽屉与徽章顶部呼吸带。
        const items: FocusItem[] = [...visible].map(([id, hop]) => {
          const c = cards.get(id)!;
          return { id, hop, w: c.home.w, h: c.home.h };
        });
        const vp = viewport();
        const budget = { w: Math.max(360, vp.w - (selected ? waveDrawerReserve(vp.w) : 0)), h: vp.h };
        const plan = focusLayout(src.home, items, budget, { minZ: WAVE_FIT.minZ, maxZ: WAVE_FIT.maxZ, pad: WAVE_FIT.pad, topReserve: WAVE_TOP_RESERVE });
        for (const [id, p] of plan.pos) {
          const c = cards.get(id)!;
          c.rect = { ...c.home, x: p.x, y: p.y };
          c.el.style.left = `${c.rect.x}px`;
          c.el.style.top = `${c.rect.y}px`;
        }
        waveStage = plan.stage;
      } else {
        // 功能波及保持自然版式（不归拢）：舞台 = 源头+波及联合边界外扩。
        const ids = selected ? [selected, ...visible.keys()] : [...visible.keys()];
        const b = unionBounds(ids.flatMap((id) => cards.get(id)?.home ?? []));
        waveStage = b
          ? { x: b.x - FOCUS_STAGE_PAD, y: b.y - FOCUS_STAGE_PAD, w: b.w + FOCUS_STAGE_PAD * 2, h: b.h + FOCUS_STAGE_PAD * 2 }
          : null;
      }
      // 幽灵卡扩进舞台（四周同 FOCUS_STAGE_PAD 呼吸位）：fit 以舞台为准，幽灵必然完整入画。
      if (waveStage && ghostId) {
        const g = cards.get(ghostId)!.home;
        const x0 = Math.min(waveStage.x, g.x - FOCUS_STAGE_PAD);
        const y0 = Math.min(waveStage.y, g.y - FOCUS_STAGE_PAD);
        const x1 = Math.max(waveStage.x + waveStage.w, g.x + g.w + FOCUS_STAGE_PAD);
        const y1 = Math.max(waveStage.y + waveStage.h, g.y + g.h + FOCUS_STAGE_PAD);
        waveStage = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      // 幽灵清场（聚焦布局）：舞台内的无关卡整卡隐去，舞台里只讲波及故事（对比幽灵豁免）。
      // 全景追溯（0.1.1 P3）不清场：四层全图的舞台外接矩形里夹着大量未波及的节点，看波及面要的正是
      // 「亮 / 不亮」的对比——它们保持压暗态留在原位（既有场景行为不变）。
      if (waveStage && !isTraceCard(selected)) {
        for (const c of cards.values()) {
          if (visible.has(c.spec.id) || c.spec.id === selected || c.spec.id === ghostId) continue;
          if (overlaps(c.home, waveStage, 0)) c.el.classList.add('am-out');
        }
      }
    }
    ui.root.classList.toggle('am-dim', visible.size > 0);
    updateStageEl();
    const st = waveStats(visible);
    // 全景追溯：波及面按四层分别计数（按卡片 layer 字段判——折叠卡归到它代亮的那一层）；
    // 既有画布的卡不带 layer → traceWaveCounts 返回 null，徽章走原口径。
    const layers = traceWaveCounts([...visible.keys()].map((id) => cards.get(id)?.spec.layer));
    waveBadge.textContent = '';
    if (visible.size) {
      // 顶部统计口径（对照表 #4/#18）：影响 N 功能 · N 文件 · 最深 N 层。
      const parts = layers
        ? [layers.spec ? `影响 ${layers.spec} 需求` : '', layers.task ? `影响 ${layers.task} 任务` : '',
          layers.feature ? `影响 ${layers.feature} 功能` : '', layers.file ? `影响 ${layers.file} 文件` : '']
        : [st.features ? `影响 ${st.features} 功能` : '', st.files ? `影响 ${st.files} 文件` : ''];
      waveBadge.textContent = [...parts.filter(Boolean), `最深 ${st.maxHop} 层`].join(' · ');
      waveBadge.title = layers ? '层数 = 每传到一个相连的节点算一层（文件 → 功能 → 任务 → 需求）' : '层数 = 一次引用为一层';
    }
    waveBadge.classList.toggle('show', visible.size > 0);
    positionBadge();
  }

  function updateStageEl() {
    if (!waveStage) {
      stageEl.style.cssText = 'display:none';
      return;
    }
    stageEl.style.cssText = `left:${waveStage.x}px;top:${waveStage.y}px;width:${waveStage.w}px;height:${waveStage.h}px`;
  }

  /** 徽章锚定舞台正上方（S3-2）：屏幕坐标随相机走（applyCamera 里跟随）；越出视口时钳回边缘。
   *  S3-3：①垂直锚定与源头卡顶缘恒保 ≥8px 间距（窄屏贴顶钳制时不再压住主角卡——舞台离源头太近时
   *  徽章整体上抬让位）；②把徽章实测宽度写进舞台的 --am-gapw，顶边线在胶囊两侧各断开 6px。
   *  世界→屏幕换算必须用 cameraCss 同款舍入值（x/y 两位小数、z 四位）：DOM transform 按舍入值渲染，
   *  全精度计算会在深世界坐标（hippo 单列版式 world y≈7.3 万）放大出 ~3px 漂移，恰好吃掉 8px 让位
   *  保证（D34 切片 hippo 新选源实测发现并修复）。 */
  function positionBadge() {
    if (!waveStage || !wave.size) return;
    const vp = viewport();
    const z = round(cam.z, 4);
    const tx = round(cam.x);
    const ty = round(cam.y);
    const bw = waveBadge.offsetWidth;
    const bh = waveBadge.offsetHeight;
    const cx = clamp((waveStage.x + waveStage.w / 2) * z + tx, bw / 2 + 10, Math.max(bw / 2 + 10, vp.w - bw / 2 - 10));
    const minY = bh / 2 + 10;
    const ideal = waveStage.y * z + ty;
    const src = selected ? cards.get(selected) : null;
    const cap = src ? src.rect.y * z + ty - bh / 2 - 8 : Number.POSITIVE_INFINITY;
    const cy = Math.max(6, Math.min(cap, Math.max(minY, ideal)));
    stageEl.style.setProperty('--am-gapw', `${bw + 12}px`);
    waveBadge.style.left = `${cx}px`;
    waveBadge.style.top = `${cy}px`;
  }

  /** 画布自动适应到波及子图：**选中源头卡 + 波及卡**的联合边界（源头是波及故事的锚点，必须在视口内——
   * wave 集合本身排除源头）；文件波及用舞台边界（已含归拢布局与呼吸余量）、下限放开到 ZOOM_MIN
   * （S3-2：分级由亮灯冻结保证，不再靠缩放下限）；功能波及仍保语义分级下限（S3 行为）。
   * setCamera 可能触发 LOD/分级重渲染、矩形随之变化：最多迭代 3 次收敛。 */
  function fitWave(minZ = ZOOM_MIN) {
    if (!wave.size) return;
    const vp = viewport();
    // 抽屉即将随选中打开（selectCard：select → applyWave → openCardDrawer），按选中态预留右栏宽度居中。
    const w = Math.max(360, vp.w - (selected ? waveDrawerReserve(vp.w) : 0));
    for (let i = 0; i < 3; i++) {
      const ids = selected ? [selected, ...wave.keys()] : [...wave.keys()];
      const b = unionBounds(ids.flatMap((id) => cards.get(id)?.rect ?? []));
      if (!b) return;
      // 舞台统一用 applyWaveClasses 算好的（含对比幽灵的外扩，S3-3）：fit 以它为准，幽灵必然入画；
      // waveStage 为空时才退回联合边界自算。
      const stage =
        waveStage ??
        { x: b.x - FOCUS_STAGE_PAD, y: b.y - FOCUS_STAGE_PAD, w: b.w + FOCUS_STAGE_PAD * 2, h: b.h + FOCUS_STAGE_PAD * 2 };
      // 下限保语义分级时上跟 max（clamp 在 lo>hi 时会恒返回 hi，反而把分级拉跨——S3 首轮实测踩过）。
      const lo = Math.max(waveKind === 'file' ? WAVE_FIT.minZ : minZ, WAVE_FIT.minZ);
      setCamera(fitFocus(stage, { w, h: vp.h }, { ...WAVE_FIT, minZ: lo, maxZ: Math.max(WAVE_FIT.maxZ, lo) }, WAVE_TOP_RESERVE));
      // 子图放不下（z 压到下限）时联合边界居中的画框会落在子图中间的空白区：改为以源头卡为中心，
      // 主角与周边波及卡同框（同 z 平移，不再触发重渲染）。
      const src = selected ? cards.get(selected) : null;
      if (src) {
        const pad = 16;
        const x0 = src.rect.x * cam.z + cam.x;
        const x1 = x0 + src.rect.w * cam.z;
        const y0 = src.rect.y * cam.z + cam.y;
        const y1 = y0 + src.rect.h * cam.z;
        const inside = x0 >= pad && y0 >= pad && x1 <= w - pad && y1 <= vp.h - pad;
        if (!inside) setCamera(centerOn(cam, src.rect, { w, h: vp.h }));
      }
    }
  }

  function applyWave(next: Map<string, number> | null, opts?: { minZ?: number; hold?: boolean }) {
    const prevActive = wave.size > 0;
    const prevKind = waveKind;
    wave = next ? new Map([...next].filter(([id]) => cards.has(id))) : new Map();
    // 改动集亮灯（hold，M2-R9 D14）：只在有波及且没有选中卡时成立；选中卡路径与清除路径照旧。
    waveHold = !!opts?.hold && wave.size > 0 && selected === null;
    const kind = selected ? cards.get(selected)?.spec.kind : null;
    // 全景追溯里四层版式是主体：任何波及都不做文件级聚焦归拢（波及卡不挪位），按「功能波及」的
    // 自然版式走；app 据 waveLevel() 冻结语义分级的逻辑也随之不触发（全景追溯恒为功能级）。
    waveKind = wave.size
      ? (isTraceCard(selected) ? 'feature' : (kind === 'file' || kind === 'feature') ? kind : null)
      : null;
    if (wave.size && !prevActive) camBeforeWave = { ...cam };
    applyWaveClasses();
    drawEdges();
    if (wave.size) {
      fitWave(opts?.minZ);
    } else if (prevActive) {
      // 聚焦视图是临时的（S3-2）：文件波及退出即还原进入前的相机，分级冻结随之自然解冻；
      // 功能波及保持 S3 行为（用户刚点空白/Esc，留在原地）。
      if (prevKind === 'file' && camBeforeWave) setCamera(camBeforeWave);
      camBeforeWave = null;
    }
  }

  function hover(id: string | null) {
    if (hovered) cards.get(hovered)?.el.classList.remove('am-link');
    hovered = id && cards.has(id) ? id : null;
    if (hovered) cards.get(hovered)!.el.classList.add('am-link');
  }

  function setCamera(next: Camera) {
    const zChanged = next.z !== cam.z;
    cam = { ...next };
    applyCamera();
    if (zChanged) hooks.onZoom(cam);
  }

  function fit(user: boolean) {
    const b = unionBounds([...cards.values()].map((c) => c.rect));
    setCamera(b ? fitBounds(b, viewport(), FIT) : IDENTITY);
    if (user) hooks.onCamera(cam);
  }

  function allCardsOffscreen(): boolean {
    if (!cards.size) return false;
    const body = ui.body.getBoundingClientRect();
    for (const c of cards.values()) {
      const b = c.el.getBoundingClientRect();
      if (b.right > body.left && b.left < body.right && b.bottom > body.top && b.top < body.bottom) return false;
    }
    return true;
  }

  function fitLevel(user: boolean) {
    const b = unionBounds([...cards.values()].map((c) => c.rect));
    if (!b) return;
    const vp = viewport();
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    setCamera({ x: vp.w / 2 - cx * cam.z, y: vp.h / 2 - cy * cam.z, z: cam.z });
    if (user) hooks.onCamera(cam);
  }

  function fitAll(user: boolean) {
    const b = unionBounds([...cards.values()].map((c) => c.rect));
    if (!b) return;
    setCamera(fitBounds(b, viewport(), FIT));
    if (user) hooks.onCamera(cam);
  }

  function fitClamped(user: boolean, band: { min: number; max: number }) {
    const b = unionBounds([...cards.values()].map((c) => c.rect));
    if (!b) return;
    const next = fitBounds(b, viewport(), FIT);
    next.z = clamp(next.z, Math.max(ZOOM_MIN, band.min), Math.min(ZOOM_MAX, band.max));
    setCamera(next);
    if (user) hooks.onCamera(cam);
  }

  function overview(user: boolean) {
    const framed = frames.filter((f) => f.rect).map((f) => f.rect!);
    const b = unionBounds(framed.length ? framed : [...cards.values()].map((c) => c.rect));
    if (!b) return;
    setCamera(fitBounds(b, viewport(), OVERVIEW, true));
    if (user) hooks.onCamera(cam);
  }

  function focusFrame(project: string) {
    const f = frames.find((x) => x.project === project);
    if (!f?.rect) return;
    setCamera(fitBounds(f.rect, viewport(), FIT, true));
    hooks.onCamera(cam);
  }

  /** 平移居中到卡片（缩放不变）。屏幕坐标 = 世界坐标 × z + (x, y)（camera.ts），卡片中心贴视口中心。 */
  function focusCard(id: string): boolean {
    const c = cards.get(id);
    if (!c) return false;
    const vp = viewport();
    const cx = c.rect.x + c.rect.w / 2;
    const cy = c.rect.y + c.rect.h / 2;
    setCamera({ x: vp.w / 2 - cx * cam.z, y: vp.h / 2 - cy * cam.z, z: cam.z });
    hooks.onCamera(cam);
    return true;
  }

  function zoomBy(factor: number) {
    const vp = viewport();
    setCamera(zoomAt(cam, factor, { x: vp.w / 2, y: vp.h / 2 }));
    hooks.onCamera(cam);
  }

  function select(id: string | null) {
    if (selected) cards.get(selected)?.el.classList.remove('am-lit');
    selected = id && cards.has(id) ? id : null;
    if (selected) cards.get(selected)!.el.classList.add('am-lit');
    else applyWave(null); // 取消选中同时清波及与压暗（原型 clearSel :1108-1113）
  }

  function localPositions(project: string): Record<string, Pos> {
    const o = origins.get(project) ?? { x: 0, y: 0 };
    const out: Record<string, Pos> = {};
    for (const c of cards.values()) {
      // 布局真值用 home：聚焦布局的临时归拢位绝不写回 layout.json（S3-2）。
      if (c.spec.project === project) out[c.spec.key] = { x: Math.round(c.home.x - o.x), y: Math.round(c.home.y - o.y) };
    }
    return out;
  }

  // ---- 指针：拖空白平移、拖卡片移动、点卡片选中、Shift+空白拖橡皮筋（F4 / 0.2.0 P5 批注） ----
  /** 橡皮筋 UI：选框 div 挂在 world（世界坐标定位，随相机缩放）+ 命中卡贴 am-marq。 */
  let marqueeEl: HTMLElement | null = null;
  /** 橡皮筋命中的卡种（互斥的一半）：缺省只文件 = 建功能；批注模式由 app 切三类。 */
  let marqueeKinds: string[] = ['file'];

  function clearMarquee() {
    marqueeEl?.remove();
    marqueeEl = null;
    for (const c of cards.values()) c.el.classList.remove('am-marq');
  }

  function drawMarquee(g: Extract<Gesture, { type: 'marquee' }>, e: PointerEvent) {
    const r = ui.body.getBoundingClientRect();
    const a = toWorld(cam, { x: g.sx - r.left, y: g.sy - r.top });
    const b = toWorld(cam, { x: e.clientX - r.left, y: e.clientY - r.top });
    const box = normalizeRect(a, b);
    if (!marqueeEl) {
      marqueeEl = el(doc, 'div', 'am-marquee');
      ui.world.append(marqueeEl);
    }
    marqueeEl.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`;
    const next = marqueeHits(
      box,
      [...cards.values()].map((c) => ({ id: c.spec.id, project: c.spec.project, kind: c.spec.kind, rect: c.rect })),
      marqueeKinds,
    );
    for (const c of cards.values()) c.el.classList.toggle('am-marq', next.includes(c.spec.id));
    g.hits = next;
  }

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0 || gesture) return;
    const target = e.target as Element;
    // 浮层 UI 不进画布手势（0.1.0 增 .am-gen 生成面板；P4 增 .am-iprev 收件箱候选预览层；
    // P6 增 .am-cal 回放日历——角落按钮/月网格面板/当日清单侧栏同前缀；0.1.1 P3 增 .am-tlayer 全景追溯
    // 层名标注——里面的「折叠」按钮同款）：
    // pointerdown 落在横幅/引导卡/生成面板/候选预览层/日历浮层上不抢指针捕获——否则 body 的
    // setPointerCapture 会把 pointerup/click 重定向到 body，浮层上的按钮收不到 click
    //（S10 冒烟 2026-11-22 实测定位；P4 首跑探针同款复现：预览层全部交互失效）。
    if (target.closest('.ph, .am-banner, .am-gbanner, .am-replay, .am-gen, .am-empty, .am-iprev, .am-cal, .am-tlayer')) return;
    const node = target.closest<HTMLElement>('[data-card]');
    if (node && node.dataset.card && cards.has(node.dataset.card)) {
      const id = node.dataset.card;
      if (readonly) {
        // 回放只读（M3-R5a D26）：卡片只作平移抓手——不拖动（不写回布局）、不点选（不开抽屉）。
        gesture = { type: 'pan', pointer: e.pointerId, sx: e.clientX, sy: e.clientY, start: { ...cam }, moved: false };
      } else if ((waveKind === 'file' && (wave.has(id) || id === selected)) || isTraceCard(id)) {
        // 聚焦布局中的波及卡/源头卡是临时归拢位（S3-2）：拖动会拿假坐标写回布局——改为平移画布，
        // 点一下仍选中该卡（不产生拖动写回）。全景追溯的四层全图同理（0.1.1 P3：坐标是派生的）。
        gesture = { type: 'pan', pointer: e.pointerId, sx: e.clientX, sy: e.clientY, start: { ...cam }, moved: false, click: id };
      } else {
        const c = cards.get(id)!;
        gesture = { type: 'drag', pointer: e.pointerId, id, sx: e.clientX, sy: e.clientY, ox: c.rect.x, oy: c.rect.y, moved: false };
      }
    } else if (e.shiftKey && !readonly) {
      gesture = { type: 'marquee', pointer: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false, hits: [] };
    } else {
      gesture = { type: 'pan', pointer: e.pointerId, sx: e.clientX, sy: e.clientY, start: { ...cam }, moved: false };
    }
    ui.body.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointer) return;
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (!g.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) g.moved = true;
    if (!g.moved) return;
    if (g.type === 'pan') {
      ui.body.classList.add('am-panning');
      setCamera(panBy(g.start, dx, dy));
      return;
    }
    if (g.type === 'marquee') {
      ui.body.classList.add('am-panning');
      drawMarquee(g, e);
      return;
    }
    const c = cards.get(g.id);
    if (!c) return;
    c.el.classList.add('am-dragging');
    c.rect = { ...c.rect, x: g.ox + dx / cam.z, y: g.oy + dy / cam.z };
    c.el.style.left = `${c.rect.x}px`;
    c.el.style.top = `${c.rect.y}px`;
    drawEdges();
  }

  function onPointerUp(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointer) return;
    gesture = null;
    ui.body.releasePointerCapture?.(e.pointerId);
    ui.body.classList.remove('am-panning');
    if (g.type === 'pan') {
      if (g.moved) hooks.onCamera(cam);
      else if (g.click) {
        // 平移手势落在聚焦布局的波及卡上且没拖动 = 点选该卡（S3-2）。
        select(g.click);
        hooks.onSelect(cards.get(g.click)!.spec);
      } else {
        select(null);
        hooks.onSelect(null);
      }
      return;
    }
    if (g.type === 'marquee') {
      const hits = g.hits;
      clearMarquee();
      if (g.moved && hits.length) hooks.onMarquee(hits);
      else if (!g.moved) {
        // Shift + 点空白（没拖出框）：同点空白——取消选中并收抽屉。
        select(null);
        hooks.onSelect(null);
      }
      return;
    }
    const c = cards.get(g.id);
    if (!c) return;
    c.el.classList.remove('am-dragging');
    if (g.moved) {
      const o = origins.get(c.spec.project) ?? { x: 0, y: 0 };
      hooks.onMove(c.spec.project, c.spec.key, { x: Math.round(c.rect.x - o.x), y: Math.round(c.rect.y - o.y) });
    } else {
      select(g.id);
      hooks.onSelect(c.spec);
    }
  }

  function onPointerCancel(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointer) return;
    gesture = null;
    ui.body.classList.remove('am-panning');
    if (g.type === 'drag') {
      const c = cards.get(g.id);
      if (c) {
        c.el.classList.remove('am-dragging');
        c.rect = { ...c.rect, x: g.ox, y: g.oy };
        c.el.style.left = `${g.ox}px`;
        c.el.style.top = `${g.oy}px`;
        drawEdges();
      }
    } else if (g.type === 'marquee') {
      clearMarquee();
    } else setCamera(g.start);
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = ui.body.getBoundingClientRect();
    setCamera(zoomAt(cam, e.deltaY < 0 ? 1.1 : 0.9, { x: e.clientX - r.left, y: e.clientY - r.top }));
    if (wheelTimer) clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      wheelTimer = null;
      hooks.onCamera(cam);
    }, WHEEL_SETTLE_MS);
  }

  ui.body.addEventListener('pointerdown', onPointerDown);
  ui.body.addEventListener('pointermove', onPointerMove);
  ui.body.addEventListener('pointerup', onPointerUp);
  ui.body.addEventListener('pointercancel', onPointerCancel);
  ui.body.addEventListener('wheel', onWheel, { passive: false });
  applyCamera();

  return {
    render,
    camera: () => ({ ...cam }),
    setCamera,
    fit,
    overview,
    zoomBy,
    focusFrame,
    focusCard,
    select,
    selected: () => selected,
    setReadonly(v: boolean) {
      readonly = v;
      if (v && gesture) {
        // 切入回放时若正有手势进行中：就地取消（拖到一半的卡回原位、橡皮筋收掉）。
        const g = gesture;
        gesture = null;
        ui.body.releasePointerCapture?.(g.pointer);
        ui.body.classList.remove('am-panning');
        if (g.type === 'drag') {
          const c = cards.get(g.id);
          if (c) {
            c.el.classList.remove('am-dragging');
            c.rect = { ...c.rect, x: g.ox, y: g.oy };
            c.el.style.left = `${g.ox}px`;
            c.el.style.top = `${g.oy}px`;
            drawEdges();
          }
        } else if (g.type === 'marquee') {
          clearMarquee();
        }
      }
    },
    applyWave,
    waveLevel: () => waveKind,
    setMarqueeKinds(kinds: string[]) {
      marqueeKinds = [...kinds];
      clearMarquee();
    },
    hover,
    localPositions,
    allCardsOffscreen,
    fitLevel,
    fitAll,
    fitClamped,
    destroy() {
      if (wheelTimer) clearTimeout(wheelTimer);
      clearMarquee();
      waveBadge.remove();
      stageEl.remove();
      ui.body.removeEventListener('pointerdown', onPointerDown);
      ui.body.removeEventListener('pointermove', onPointerMove);
      ui.body.removeEventListener('pointerup', onPointerUp);
      ui.body.removeEventListener('pointercancel', onPointerCancel);
      ui.body.removeEventListener('wheel', onWheel);
    },
  };
}
