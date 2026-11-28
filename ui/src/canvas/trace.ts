/**
 * trace.ts —— 全景追溯（0.1.1 P3，画布的第四种视图态；需求正典三「全景模型：四层+伴随层，双向追溯」
 * 与 F3「四层影响链」）：把整个项目的「需求 → 任务 → 功能 → 文件」四层影响链一张图画全。
 * 区域图（minigraph.ts）是按节点裁剪的子图，本模块是同一套数据口径的全量图；两者都落在同一个
 * 画布引擎（canvas/render.ts）上渲染，不做第二套图引擎。
 *
 * 数据拼装（零新端点，全部来自既有只读缓存，与区域图同一口径）：
 * - 需求：GET /api/specs 缓存；任务：GET /api/tasks 缓存；功能 / 文件 / import：GET /api/graph 缓存；
 * - 文件层 = 功能挂载文件 ∪ 任务点名文件（「功能展开」的那一层；未归属文件属于结构模式，不进全景图）。
 *
 * 连边两色（边方向 = 「上层产出 / 归属下层」，与区域图一致）：
 * - flow（主角）：协议流程边 features.json flowEdges——生成 / 纠正后的白话流程；
 * - layer（半透明，不抢主流程边）：需求→任务、需求→功能、任务→功能、任务→文件、功能→文件，
 *   以及依赖入边：文件→文件 import/mod、功能→功能 import 推导流向（协议同对边赢过推导边，flowEdgesOf）。
 *
 * 波及（D34 入边闭包，跨层贯穿）：「谁指向我谁受影响」——改文件 → 亮它的所属功能 / 点名它的任务 /
 *   引用它的文件 → 亮动到这些功能的任务 → 亮挂在这些功能上的需求。闭包沿 scene.ts downstreamHops 同一
 *   方向（单源时逐值相等，单测钉住）。协议流程边不进波及闭包（D34 口径不变）。
 *
 * 分层布局（纯函数 layoutTrace）：四层自上而下竖向排开（需求 / 任务 / 功能 / 文件）；功能层按流程边
 *   方向自左向右分列（最长路径分层 featureRanks，同列纵向叠放、各列对中）；任务 / 需求 / 文件层按所连
 *   功能的横坐标重心定位（连线尽量竖直），放不下折行；没有任何连线的孤立节点沉到本层底部。
 *
 * 大仓保护：全量节点数超过 TRACE_NODE_MAX（200）时按层折叠——节点最多的层先折成一张「▸ N 个」折叠卡，
 *   点按展开、层名旁「折叠」收起；波及闭包在全量图上算，被折叠的层整层点亮（折叠卡代亮）。
 *
 * 测试分层（仓库惯例）：collectTraceGraph / traceFoldPlan / traceClosure / layoutTrace 纯函数
 * → trace.test.ts（node --test）；DOM 渲染与页面接入 → tools/ui_smoke.py 真浏览器。
 */
import { mgMountFeatureIds } from '../minigraph.ts';
import type { DiffAffectedResult, Graph, Pos, SpecEntry } from '../model/types.ts';
import { touchedFeatures, type TaskItem } from '../tasks.ts';
import { DEFAULT_SIZE, featureRanks, type Size } from './layout.ts';
import type { Rect } from './camera.ts';
import {
  allCards, buildProjectSpec, cardId, flowEdgesOf, protocolFlowEdges,
  type CardLayer, type CardSpec, type EdgeSpec, type Lod, type ProjectSpec, type ViewMode,
} from './scene.ts';

/** 四层（行序：自上而下 需求 → 任务 → 功能 → 文件）。 */
export type TraceLayerName = CardLayer;
export const TRACE_LAYERS: readonly TraceLayerName[] = ['spec', 'task', 'feature', 'file'];
/** 工具条分段按钮 / 层级胶囊上的名字。 */
export const TRACE_LABEL = '全景追溯';
export const TRACE_LAYER_NAMES: Record<TraceLayerName, string> = {
  spec: '需求', task: '任务', feature: '功能', file: '文件',
};
/** 层名旁的一句白话（第一次打开的人能看懂这一层是什么）。 */
export const TRACE_LAYER_NOTES: Record<TraceLayerName, string> = {
  spec: '要做什么', task: '做到哪了', feature: '按流程从左到右', file: '代码在哪',
};
/** 大仓保护线：全量节点数超过它就按层折叠（默认只留折叠卡，点按展开）。 */
export const TRACE_NODE_MAX = 200;

// ---- 版式常量（世界坐标 px）----
/** 行内卡片净距 / 行间净距。 */
export const TRACE_GAP_X = 40;
export const TRACE_GAP_Y = 16;
/** 层与层之间的净距（层间连线与层名标注的走廊）。 */
export const TRACE_BAND_GAP = 96;
/** 全图顶部留白（第一层的层名标注画在这条带里）。 */
export const TRACE_TOP = 96;
/** 左右与底部留白。 */
export const TRACE_PAD = 40;
/** 折行行宽：一层里的节点排到这个宽度就另起一行（至少与功能层的宽度齐平）。 */
export const TRACE_ROW_W = 1680;
/** 功能层同一列最多叠放几张（同层节点多时续到右边的下一列，不撑高整层）。 */
export const TRACE_COL_MAX = 4;

/** 层 → 画布节点 key 前缀（`spec:<id>` / `task:<id>` / `feature:<id>` / `file:<路径>`）。 */
export function traceKeyOf(layer: TraceLayerName, id: string): string {
  return `${layer}:${id}`;
}

/** 画布节点 key → 层；不是四层节点（含折叠卡 `fold:*`）返回 null。裸层名（折叠卡内部拆出的
 *  `task` 等，无冒号）也按层名收——与 mgMemoryOf 同款「不带前缀原样当层名」兜底。 */
export function traceLayerOfKey(key: string): TraceLayerName | null {
  const i = key.indexOf(':');
  const head = i < 0 ? key : key.slice(0, i);
  return (TRACE_LAYERS as readonly string[]).includes(head) ? (head as TraceLayerName) : null;
}

/** 折叠卡的节点 key（`fold:<层>`）。 */
export function traceFoldKey(layer: TraceLayerName): string {
  return `fold:${layer}`;
}

/** 画布卡片 id（`<项目>|<key>`）→ 层；折叠卡归到被折叠的那一层；不是全景追溯的卡片返回 null。 */
export function traceLayerOfCard(card: string): TraceLayerName | null {
  const key = card.slice(card.indexOf('|') + 1);
  return key.startsWith('fold:') ? traceLayerOfKey(key.slice('fold:'.length)) : traceLayerOfKey(key);
}

/** 一批画布卡片按四层计数（亮灯徽章用）：入参是每张卡的 `layer` 字段（既有画布的卡不带 → 全部
 *  undefined → 返回 null，调用方走原口径）。按字段而不是按 key 前缀判——既有画布的 feature 卡 key
 *  同样是 `feature:<id>`，按前缀会把非全景追溯的画布误判进来。折叠卡的 layer = 被折叠的那一层（代亮）。 */
export function traceWaveCounts(layers: Iterable<CardLayer | undefined>): Record<TraceLayerName, number> | null {
  const out: Record<TraceLayerName, number> = { spec: 0, task: 0, feature: 0, file: 0 };
  let hit = false;
  for (const layer of layers) {
    if (!layer) continue;
    hit = true;
    out[layer] += 1;
  }
  return hit ? out : null;
}

// ---- 数据拼装 ----

/**
 * 连边两色：'flow' = 协议流程边（主角，画布同款蓝色实线，带白话标签）；
 * 'layer' = 层间连边与依赖入边（半透明）。from / to 是节点 key（见 traceKeyOf）。
 */
export type TraceEdgeKind = 'flow' | 'layer';
export interface TraceEdge {
  from: string;
  to: string;
  kind: TraceEdgeKind;
  /** 协议流程边的白话说明（仅 flow）。 */
  label?: string;
}

/** 一个项目的四层全量图（不受折叠影响；显示态见 traceProjectSpec）。 */
export interface TraceModel {
  project: string;
  graph: Graph;
  specs: SpecEntry[];
  tasks: TaskItem[];
  /** 文件层（去重保序）。 */
  files: string[];
  edges: TraceEdge[];
  counts: Record<TraceLayerName, number>;
  /** 全量节点数（四层之和）。 */
  total: number;
}

/** 需求 → 任务 的 covers 链（D32）：任务的 covers 成员 `<功能id>:<验收条目id>` 命中的验收条目，其 source
 *  路径段指向这篇需求（`.archmap/specs/<id>.md` 或展示形态 `specs/<id>.md`）= 这条需求产出了这个任务。 */
function specHasCover(g: Graph, covers: readonly string[] | undefined, specId: string): boolean {
  if (!covers?.length) return false;
  const shown = `specs/${specId}.md`;
  const full = `.archmap/${shown}`;
  for (const f of g.features) {
    for (const a of f.acceptance ?? []) {
      const path = (a.source.split('#')[0] ?? '').replace(/^\.\//, '');
      if (path !== shown && path !== full) continue;
      if (covers.includes(`${f.id}:${a.id}`)) return true;
    }
  }
  return false;
}

/**
 * 由既有缓存拼装四层全量图（纯函数）。边方向一律「上层产出 / 归属下层」或「引用方 → 被引用方」，
 * 所以 D34 的入边闭包（谁指向我谁受影响）天然自下而上贯穿：文件 → 功能 → 任务 → 需求。
 */
export function collectTraceGraph(input: { project: string; graph: Graph; tasks: TaskItem[]; specs: SpecEntry[] }): TraceModel {
  const g = input.graph;
  const feats = new Map(g.features.map((f) => [f.id, f] as const));
  const edges: TraceEdge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: TraceEdgeKind, label?: string): void => {
    if (from === to) return;
    const k = `${kind}\u0000${from}\u0000${to}`;
    if (seen.has(k)) return;
    seen.add(k);
    edges.push(label === undefined ? { from, to, kind } : { from, to, kind, label });
  };

  // 文件层：功能挂载 ∪ 任务点名（顺序去重）。
  const fileSet = new Set<string>();
  const files: string[] = [];
  const pushFile = (f: string): void => {
    if (!fileSet.has(f)) {
      fileSet.add(f);
      files.push(f);
    }
  };
  for (const f of g.features) for (const p of new Set(f.files)) pushFile(p);
  for (const t of input.tasks) for (const p of new Set(t.files)) pushFile(p);

  // 需求 → 功能（归属）：`feature:<id>` 与裸 id 都收（mgMountFeatureIds 归一，与区域图同一口径）。
  for (const s of input.specs) {
    for (const fid of mgMountFeatureIds(s.mounts)) {
      if (feats.has(fid)) add(`spec:${s.id}`, `feature:${fid}`, 'layer');
    }
  }
  // 需求 → 任务（产出）：需求挂的功能与任务做的功能有交集，或任务的 covers 命中这篇需求的验收条目。
  for (const s of input.specs) {
    const sm = new Set(mgMountFeatureIds(s.mounts));
    for (const t of input.tasks) {
      if (touchedFeatures(t).some((f) => sm.has(f)) || specHasCover(g, t.covers, s.id)) add(`spec:${s.id}`, `task:${t.id}`, 'layer');
    }
  }
  // 任务 → 功能（计划 / 实际动到的功能）。
  for (const t of input.tasks) {
    for (const fid of touchedFeatures(t)) if (feats.has(fid)) add(`task:${t.id}`, `feature:${fid}`, 'layer');
  }
  // 任务 → 文件（任务点名的文件）。
  for (const t of input.tasks) {
    for (const p of new Set(t.files)) if (fileSet.has(p)) add(`task:${t.id}`, `file:${p}`, 'layer');
  }
  // 功能 → 文件（归属）。
  for (const f of g.features) {
    for (const p of new Set(f.files)) if (fileSet.has(p)) add(`feature:${f.id}`, `file:${p}`, 'layer');
  }
  // 依赖入边：文件 → 文件（import / mod，引用方 → 被引用方；两端都在文件层才画）。
  for (const e of g.edges) {
    if (e.kind !== 'import' && e.kind !== 'mod') continue;
    if (!e.from.startsWith('file:') || !e.to.startsWith('file:') || e.from === e.to) continue;
    if (fileSet.has(e.from.slice('file:'.length)) && fileSet.has(e.to.slice('file:'.length))) add(e.from, e.to, 'layer');
  }
  // 功能 → 功能：协议流程边（主角）+ import 推导流向（依赖入边，协议同对边赢过推导边）——与画布同一份口径
  // （flowEdgesOf）；哪条是协议边按端点对回查 protocolFlowEdges，不靠标签文案猜。
  const proto = new Map(protocolFlowEdges(input.project, g).map((e) => [`${e.from}\u0000${e.to}`, e.label] as const));
  for (const e of flowEdgesOf(input.project, g)) {
    const from = e.from.slice(e.from.indexOf('|') + 1);
    const to = e.to.slice(e.to.indexOf('|') + 1);
    const label = proto.get(`${e.from}\u0000${e.to}`);
    if (label !== undefined || proto.has(`${e.from}\u0000${e.to}`)) add(from, to, 'flow', label);
    else add(from, to, 'layer');
  }

  const counts: Record<TraceLayerName, number> = {
    spec: input.specs.length, task: input.tasks.length, feature: g.features.length, file: files.length,
  };
  const total = counts.spec + counts.task + counts.feature + counts.file;
  return {
    project: input.project, graph: g, specs: [...input.specs], tasks: [...input.tasks], files, edges, counts, total,
  };
}

// ---- 大仓保护：按层折叠 ----

/** 超过保护线时默认折叠哪些层：节点最多的层先折（同数先折下层），直到显示的节点数回到保护线内。 */
export function traceFoldPlan(m: TraceModel): TraceLayerName[] {
  if (m.total <= TRACE_NODE_MAX) return [];
  const folded: TraceLayerName[] = [];
  let shown = m.total;
  const order = [...TRACE_LAYERS].sort((a, b) =>
    m.counts[b] - m.counts[a] || TRACE_LAYERS.indexOf(b) - TRACE_LAYERS.indexOf(a));
  for (const layer of order) {
    if (shown <= TRACE_NODE_MAX) break;
    folded.push(layer);
    shown -= Math.max(0, m.counts[layer] - 1);
  }
  return folded;
}

/** 用户对折叠态的显式覆盖（会话内）：open = 点过「展开」的层，closed = 点过「折叠」的层。 */
export interface TraceFoldUser {
  open: Set<TraceLayerName>;
  closed: Set<TraceLayerName>;
}

/** 当前折叠的层 = 保护线给出的方案 − 用户展开的 + 用户折叠的（数据变了方案自动重算，用户的选择留在上面）。 */
export function traceFolded(m: TraceModel, user?: TraceFoldUser): Set<TraceLayerName> {
  const out = new Set(traceFoldPlan(m));
  for (const layer of user?.open ?? []) out.delete(layer);
  for (const layer of user?.closed ?? []) if (m.counts[layer] > 0) out.add(layer);
  return out;
}

/** 折叠态下画布上的节点数（未折叠层逐个 + 每个折叠层 1 张折叠卡）。 */
export function traceShownCount(m: TraceModel, folded: Set<TraceLayerName>): number {
  let n = 0;
  for (const layer of TRACE_LAYERS) n += folded.has(layer) ? 1 : m.counts[layer];
  return n;
}

// ---- 显示态：全量图 → 画布场景 ----

type HealthMap = NonNullable<Parameters<typeof buildProjectSpec>[8]>;

/** 渲染一层场景所需的开关与角标数据（全部是 app 既有缓存，零新请求）。 */
export interface TraceView {
  lod: Lod;
  /** 沿用进入前的视图模式与图层：功能卡的角标口径就是那一档（见取舍），只是不在卡内再列文件。 */
  mode: ViewMode;
  codeLayer: boolean;
  pitCounts?: Map<string, { total: number; unfixed: number }>;
  pitLayer?: boolean;
  healths?: HealthMap;
  gaps?: Map<string, { covered: boolean; red: boolean }>;
  /** 活动热度（0.2.0 P4，heat.ts 现算聚合）：功能卡「最近被动过」角标同款数据。 */
  heats?: Parameters<typeof buildProjectSpec>[10];
  /** 当前折叠的层（traceFolded）。 */
  folded: Set<TraceLayerName>;
}

/**
 * 全量图 → 画布场景 ProjectSpec（纯函数）：功能卡与文件卡走 buildProjectSpec 同一份卡片定义（语义色、
 * 坑 / 健康 / 缺口角标原样），需求卡 / 任务卡 / 折叠卡是全景追溯新增的三种卡片；两端都在场的边才画。
 */
export function traceProjectSpec(m: TraceModel, view: TraceView): ProjectSpec {
  const project = m.project;
  const g = m.graph;
  const base = buildProjectSpec(project, g, view.mode, view.codeLayer, 'feature', view.lod,
    view.pitCounts, view.pitLayer ?? false, view.healths, view.gaps, view.heats);
  // 功能层折叠 = 功能卡让位给折叠卡（与需求 / 任务 / 文件三层同口径；折叠卡代整层出面与代亮）。
  const features: CardSpec[] = view.folded.has('feature')
    ? []
    : base.features.map((c) => ({ ...c, codes: [], layer: 'feature' as const }));

  const extras: CardSpec[] = [];
  if (!view.folded.has('spec')) {
    for (const s of m.specs) {
      const key = `spec:${s.id}`;
      const title = s.title || s.id;
      extras.push({
        id: cardId(project, key), project, key, kind: 'spec', layer: 'spec',
        title, sub: s.type || '', badges: [], codes: [], pills: [],
        marks: [{ text: s.status || '草稿', tone: s.status === '生效' ? '' : 'warn' }],
        blockText: title,
        tip: `需求「${title}」（状态：${s.status || '草稿'}）。点按打开这篇需求。`,
      });
    }
  }
  if (!view.folded.has('task')) {
    for (const t of m.tasks) {
      const key = `task:${t.id}`;
      const title = t.title || t.id;
      const marks: { text: string; tone: 'err' | 'warn' | '' }[] = [{ text: t.stage, tone: t.stage === '待验收' ? 'warn' : '' }];
      if (t.covers?.length) marks.push({ text: `覆盖 ${t.covers.length} 条验收`, tone: '' });
      extras.push({
        id: cardId(project, key), project, key, kind: 'task', layer: 'task',
        title, sub: [t.type, `经办 ${t.agent}`].filter(Boolean).join(' · '), badges: [], codes: [], pills: [],
        marks, blockText: title,
        tip: `任务「${title}」（阶段：${t.stage} · 分诊：${t.tri}）。点按打开任务详情。`,
      });
    }
  }
  if (!view.folded.has('file')) {
    const fileSet = new Set(m.files);
    const fileLevel = buildProjectSpec(project, g, 'work', true, 'file', view.lod,
      view.pitCounts, view.pitLayer ?? false, view.healths, view.gaps, view.heats);
    // 顺序：所属功能在前的在前（功能声明序），未被功能收录的（任务点名）排最后。
    const pick = (c: CardSpec): void => {
      if (c.kind === 'file' && fileSet.has(c.key.slice('file:'.length))) extras.push({ ...c, layer: 'file' });
    };
    for (const col of fileLevel.columns) for (const c of col.cards) pick(c);
    for (const c of fileLevel.extras) pick(c);
  }
  // 折叠卡：一层一张，代整层出面（波及闭包里这一层的节点由它代亮）。
  for (const layer of TRACE_LAYERS) {
    if (!view.folded.has(layer) || m.counts[layer] === 0) continue;
    const key = traceFoldKey(layer);
    const name = TRACE_LAYER_NAMES[layer];
    // 展开后图上节点数 = 全量（折叠态是「其余层节点 + 这张折叠卡」= total - counts + 1，不是展开后的数）。
    const rest = m.total;
    extras.push({
      id: cardId(project, key), project, key, kind: 'fold', layer,
      title: `▸ ${name} ${m.counts[layer]} 个`, sub: '已折叠 · 点按展开', badges: [], codes: [], pills: [],
      blockText: `${name} ${m.counts[layer]}`,
      tip: `这一层有 ${m.counts[layer]} 个${name}，超过 ${TRACE_NODE_MAX} 个的保护线，先折叠成一张。`
        + `点按逐个展开（展开后图上共 ${rest} 个节点）`,
    });
  }

  const shown = new Set(allCards({ project, features, columns: [], extras, edges: [], flows: [], imports: [] })
    .map((c) => c.key));
  const edges: EdgeSpec[] = [];
  for (const e of m.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue;
    edges.push(e.kind === 'flow'
      ? { from: cardId(project, e.from), to: cardId(project, e.to), kind: 'flow', label: e.label }
      : { from: cardId(project, e.from), to: cardId(project, e.to), kind: 'layer' });
  }
  return { project, features, columns: [], extras, edges, flows: base.flows, imports: [] };
}

// ---- 波及（D34 入边闭包，跨层贯穿）----

/**
 * 多源带起始跳数的入边闭包（桶队列，按跳数升序出队 = 最短路）：seeds 是 `节点 key → 起始跳数`
 * （选中一张卡 = 单源 0；改动集亮灯 = 改动文件 0 + 内核给出的受影响文件层数）。单源 0 起步时与
 * scene.ts downstreamHops 同向同值（它把起点排除在结果外，这里保留起点及其起始跳数——改动集本体要亮）。
 */
export function traceClosure(
  edges: ReadonlyArray<{ from: string; to: string }>, seeds: Iterable<[string, number]>,
): Map<string, number> {
  // 入边邻接：to ← [指向 to 的 from]（边 from→to 表示 from 产出 / 归属 / 引用 to）。
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const list = adj.get(e.to) ?? [];
    if (!list.includes(e.from)) list.push(e.from);
    adj.set(e.to, list);
  }
  const best = new Map<string, number>();
  const queue: string[][] = [];
  const offer = (id: string, hop: number): void => {
    const cur = best.get(id);
    if (cur !== undefined && cur <= hop) return;
    best.set(id, hop);
    (queue[hop] ??= []).push(id);
  };
  for (const [id, hop] of seeds) offer(id, hop);
  for (let hop = 0; hop < queue.length; hop++) {
    for (const cur of queue[hop] ?? []) {
      if (best.get(cur) !== hop) continue; // 过期条目：已被更小跳数取代
      for (const nx of adj.get(cur) ?? []) offer(nx, hop + 1);
    }
  }
  return best;
}

/** 进波及闭包的边：全部层间连边与依赖入边（协议流程边不进，D34 口径不变）。 */
export function traceImpactEdges(m: TraceModel): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const e of m.edges) if (e.kind === 'layer') out.push({ from: e.from, to: e.to });
  return out;
}

/** 闭包 → 画布卡片 id → 跳数；被折叠的层整层点亮（取层内最小跳数，记在折叠卡上）。 */
function traceToCards(m: TraceModel, hops: Map<string, number>, folded: Set<TraceLayerName>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, hop] of hops) {
    const layer = traceLayerOfKey(key);
    if (!layer) continue;
    const id = cardId(m.project, folded.has(layer) ? traceFoldKey(layer) : key);
    const cur = out.get(id);
    if (cur === undefined || hop < cur) out.set(id, hop);
  }
  return out;
}

/** 选中全景追溯里的一张卡 → 跨层波及（源头自身不在结果里，与画布亮灯 wave 图同口径）。 */
export function traceWaveOf(m: TraceModel, key: string, folded: Set<TraceLayerName>): Map<string, number> {
  const hops = traceClosure(traceImpactEdges(m), [[key, 0]]);
  hops.delete(key);
  return traceToCards(m, hops, folded);
}

/**
 * 改动影响（项目抽屉「分析工作区改动」）在全景追溯里的跨层亮灯：改动集本体 0 层 + 内核给出的受影响
 * 文件层数作起点（只取进了文件层的；图外文件没有卡，不亮——与 diffWaveMap 同口径），再沿层间连边
 * 向上传到功能 → 任务 → 需求。
 */
export function traceDiffWave(m: TraceModel, res: DiffAffectedResult, folded: Set<TraceLayerName>): Map<string, number> {
  const seeds = new Map<string, number>();
  const take = (path: string, hop: number): void => {
    if (!m.files.includes(path)) return;
    const key = `file:${path}`;
    const cur = seeds.get(key);
    if (cur === undefined || hop < cur) seeds.set(key, hop);
  };
  for (const path of res.changed) take(path, 0);
  for (const a of res.affected) take(a.path, a.hop);
  return traceToCards(m, traceClosure(traceImpactEdges(m), [...seeds]), folded);
}

// ---- 分层布局 ----

/** 一层在画布上的落位（不含层名标注）。 */
export interface TraceBand {
  layer: TraceLayerName;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 行数（功能层 = 列数；其余层 = 折行数）。 */
  rows: number;
  /** 沉到本层底部的孤立节点个数。 */
  isolated: number;
}

export interface TraceLayout {
  pos: Map<string, Pos>;
  /** 自上而下的层序（空层不出现）。 */
  bands: TraceBand[];
  w: number;
  h: number;
}

interface Block extends Rect {
  rows: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * 四层分层布局（纯函数；输入是 traceProjectSpec 的场景与渲染层量好的尺寸，输出项目内局部坐标）。
 * - 四层自上而下：需求 / 任务 / 功能 / 文件（层间垂直分布，TRACE_BAND_GAP 走廊走层间连线）；
 * - 功能层按流程边方向自左向右分列：最长路径分层（featureRanks，有环按 DFS 次序去回边，结果确定），
 *   同一层级的节点在同一个 x 位置纵向叠放（超过 TRACE_COL_MAX 续到右边的下一列），各列对中；
 *   有上下层连线但没有流程边的功能接在最后一列之后；
 * - 任务 / 需求 / 文件层按「所连功能（需求层另算所连任务）的水平中心」定位，连线尽量竖直；
 *   与前一张重叠就右移让位，越过行宽另起一行；
 * - 孤立节点（图上没有任何连线）沉到本层底部，另起一行从左排开。
 * 坐标全部取整；同样输入得到同样布局。
 */
export function layoutTrace(spec: ProjectSpec, sizes: Map<string, Size>, opts: { rowW?: number } = {}): TraceLayout {
  const rowW = opts.rowW ?? TRACE_ROW_W;
  const cards = allCards(spec).filter((c) => c.layer !== undefined);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const sizeOf = (c: CardSpec): Size => sizes.get(c.id) ?? DEFAULT_SIZE;
  const pos = new Map<string, Pos>();
  if (!cards.length) return { pos, bands: [], w: 0, h: 0 };

  // 邻接 = 本次显示的连边（折叠层收起的边不算：折叠卡不带连线）。
  const nbrs = new Map<string, string[]>();
  const link = (a: string, b: string): void => {
    const list = nbrs.get(a) ?? [];
    if (!list.includes(b)) list.push(b);
    nbrs.set(a, list);
  };
  for (const e of spec.edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    link(e.from, e.to);
    link(e.to, e.from);
  }
  const hasLink = (c: CardSpec): boolean => (nbrs.get(c.id)?.length ?? 0) > 0;
  const centerX = (id: string): number | null => {
    const p = pos.get(id);
    return p === undefined ? null : p.x + sizeOf(byId.get(id)!).w / 2;
  };
  /** 重心：所连的、符合条件且已定位的邻居的水平中心均值；没有这样的邻居 = null（排在行尾）。 */
  const bary = (c: CardSpec, accept: (n: CardSpec) => boolean): number | null => {
    let sum = 0;
    let n = 0;
    for (const id of nbrs.get(c.id) ?? []) {
      const nb = byId.get(id)!;
      if (!accept(nb)) continue;
      const x = centerX(id);
      if (x === null) continue;
      sum += x;
      n += 1;
    }
    return n ? sum / n : null;
  };

  /** 把一串卡片自左向右排成若干行（自 top 起纵向累加）：有期望中心的按期望位落，与前一张重叠就右移
   *  让位，没有期望的接在行尾；再放一张就越过行宽 wrapW 时另起一行、回到期望位。 */
  const flowRows = (items: { c: CardSpec; want: number | null; i: number }[], top: number, wrapW: number): Block => {
    const rank = (v: number | null): number => (v === null ? Number.POSITIVE_INFINITY : v);
    const ordered = [...items].sort((a, b) => {
      const d = rank(a.want) - rank(b.want);
      return d === d ? d : a.i - b.i; // 两者的期望都是空（∞−∞=NaN）时按输入序
    });
    const rows: { c: CardSpec; x: number }[][] = [];
    let row: { c: CardSpec; x: number }[] = [];
    let right = 0;
    for (const it of ordered) {
      const w = sizeOf(it.c).w;
      const wanted = it.want === null ? 0 : clamp(it.want - w / 2, 0, Math.max(0, wrapW - w));
      let x = row.length === 0 ? wanted : Math.max(wanted, right + TRACE_GAP_X);
      if (row.length && x + w > wrapW + 0.5) {
        rows.push(row);
        row = [];
        x = wanted;
      }
      row.push({ c: it.c, x });
      right = x + w;
    }
    if (row.length) rows.push(row);
    let y = top;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let bottom = top;
    for (const r of rows) {
      const h = Math.max(...r.map(({ c }) => sizeOf(c).h));
      for (const { c, x } of r) {
        pos.set(c.id, { x: Math.round(x), y: Math.round(y) });
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x + sizeOf(c).w);
      }
      y += h + TRACE_GAP_Y;
      bottom = y - TRACE_GAP_Y;
    }
    return { x: minX, y: top, w: maxX - minX, h: bottom - top, rows: rows.length };
  };
  const union = (a: Block, b: Block | null): Block => b
    ? { x: Math.min(a.x, b.x), y: a.y, w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), h: b.y + b.h - a.y, rows: a.rows + b.rows }
    : a;

  /** 需求 / 任务 / 文件层：有连线的按重心排行，孤立的沉底。 */
  const placeLayer = (layer: TraceLayerName, toward: (n: CardSpec) => boolean, wrapW: number): { block: Block; isolated: number } => {
    const real = cards.filter((c) => c.layer === layer && c.kind !== 'fold');
    if (!real.length) return { block: { x: 0, y: 0, w: 0, h: 0, rows: 0 }, isolated: 0 };
    const linked = real.filter(hasLink);
    const lone = real.filter((c) => !hasLink(c));
    const main = flowRows(linked.map((c, i) => ({ c, i, want: bary(c, toward) })), 0, wrapW);
    const rest = lone.length ? flowRows(lone.map((c, i) => ({ c, i, want: null })), main.h + TRACE_GAP_Y * 2, wrapW) : null;
    return { block: union(main, rest), isolated: lone.length };
  };

  // ① 功能层（先定：其余三层以它的横坐标为基准）。
  const feats = cards.filter((c) => c.layer === 'feature' && c.kind !== 'fold');
  const featureEdges = spec.edges.filter((e) =>
    byId.get(e.from)?.layer === 'feature' && byId.get(e.to)?.layer === 'feature');
  const fidOf = (id: string): string => id.slice(id.indexOf('|') + 1 + 'feature:'.length);
  const ranks = featureRanks(feats.map((c) => fidOf(c.id)),
    featureEdges.map((e) => ({ from: fidOf(e.from), to: fidOf(e.to), count: 1 })));
  const inFlow = new Set(featureEdges.flatMap((e) => [e.from, e.to]));
  const maxRank = inFlow.size ? Math.max(...[...inFlow].map((id) => ranks.get(fidOf(id))!)) : -1;
  const groups = new Map<number, CardSpec[]>();
  const loneFeats: CardSpec[] = [];
  for (const c of feats) {
    if (!hasLink(c)) {
      loneFeats.push(c);
      continue;
    }
    const gk = inFlow.has(c.id) ? ranks.get(fidOf(c.id))! : maxRank + 1;
    const list = groups.get(gk) ?? [];
    list.push(c);
    groups.set(gk, list);
  }
  const cols: { cards: CardSpec[]; w: number; h: number }[] = [];
  for (const gk of [...groups.keys()].sort((a, b) => a - b)) {
    const list = groups.get(gk)!;
    for (let i = 0; i < list.length; i += TRACE_COL_MAX) {
      const chunk = list.slice(i, i + TRACE_COL_MAX);
      cols.push({
        cards: chunk,
        w: Math.max(...chunk.map((c) => sizeOf(c).w)),
        h: chunk.reduce((s, c) => s + sizeOf(c).h, 0) + TRACE_GAP_Y * (chunk.length - 1),
      });
    }
  }
  const colH = Math.max(0, ...cols.map((c) => c.h));
  let colX = 0;
  let colMinX = Number.POSITIVE_INFINITY;
  let colMaxX = Number.NEGATIVE_INFINITY;
  for (const col of cols) {
    let y = (colH - col.h) / 2; // 各列对中
    for (const c of col.cards) {
      pos.set(c.id, { x: Math.round(colX), y: Math.round(y) });
      y += sizeOf(c).h + TRACE_GAP_Y;
    }
    colMinX = Math.min(colMinX, colX);
    colMaxX = Math.max(colMaxX, colX + col.w);
    colX += col.w + TRACE_GAP_X;
  }
  const colsBlock: Block = cols.length
    ? { x: colMinX, y: 0, w: colMaxX - colMinX, h: colH, rows: cols.length }
    : { x: 0, y: 0, w: 0, h: 0, rows: 0 };
  const loneBlock = loneFeats.length
    ? flowRows(loneFeats.map((c, i) => ({ c, i, want: null })), cols.length ? colH + TRACE_GAP_Y * 2 : 0, Math.max(rowW, colMaxX - colMinX))
    : null;
  const featureBlock = union(colsBlock, loneBlock);
  // 行宽至少与功能层齐平（其余三层的重心坐标是相对功能层的）。
  const width = Math.max(rowW, featureBlock.w);

  // ② 其余三层：任务 / 文件以所连功能为基准，需求以所连任务与功能为基准。
  const placed: Record<'spec' | 'task' | 'file', { block: Block; isolated: number }> = {
    task: placeLayer('task', (n) => n.layer === 'feature', width),
    spec: placeLayer('spec', (n) => n.layer === 'task' || n.layer === 'feature', width),
    file: placeLayer('file', (n) => n.layer === 'feature' || n.layer === 'task', width),
  };

  // ③ 竖向叠层：自上而下 需求 → 任务 → 功能 → 文件（折叠层 = 一张折叠卡的层块）。
  const bands: TraceBand[] = [];
  let cursor = TRACE_TOP;
  const topOf = new Map<TraceLayerName, number>();
  const hasCards = (layer: TraceLayerName): boolean => cards.some((c) => c.layer === layer);
  const stack = (layer: TraceLayerName, block: Block, isolated: number): void => {
    if (!hasCards(layer)) return;
    const fold = cards.find((c) => c.kind === 'fold' && c.layer === layer);
    if (fold) block = { x: 0, y: 0, w: sizeOf(fold).w, h: sizeOf(fold).h, rows: 1 };
    topOf.set(layer, cursor);
    for (const c of cards) {
      if (c.layer !== layer) continue;
      const p = pos.get(c.id);
      if (p) pos.set(c.id, { x: p.x, y: p.y + cursor });
    }
    bands.push({ layer, x: block.x, y: cursor + block.y, w: block.w, h: block.h, rows: block.rows, isolated });
    cursor += block.h + TRACE_BAND_GAP;
  };
  stack('spec', placed.spec.block, placed.spec.isolated);
  stack('task', placed.task.block, placed.task.isolated);
  stack('feature', featureBlock, loneFeats.length);
  stack('file', placed.file.block, placed.file.isolated);

  // ④ 折叠卡：水平居中到其余卡片的外接范围上（没有其余卡片时居中到行宽）；它的层块按卡自身算。
  const reals = cards.filter((c) => c.kind !== 'fold');
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const c of reals) {
    const p = pos.get(c.id)!;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x + sizeOf(c).w);
  }
  for (const c of cards) {
    if (c.kind !== 'fold') continue;
    const mid = reals.length ? (minX + maxX) / 2 : rowW / 2;
    const x = Math.round(mid - sizeOf(c).w / 2);
    pos.set(c.id, { x, y: topOf.get(c.layer!) ?? TRACE_TOP });
    const band = bands.find((b) => b.layer === c.layer);
    if (band) band.x = x;
  }

  // ⑤ 归一：最左卡片落在 TRACE_PAD，量出整图宽高。
  let allMinX = Number.POSITIVE_INFINITY;
  let allMaxX = Number.NEGATIVE_INFINITY;
  let allMaxY = Number.NEGATIVE_INFINITY;
  for (const c of cards) {
    const p = pos.get(c.id)!;
    allMinX = Math.min(allMinX, p.x);
    allMaxX = Math.max(allMaxX, p.x + sizeOf(c).w);
    allMaxY = Math.max(allMaxY, p.y + sizeOf(c).h);
  }
  const dx = TRACE_PAD - allMinX;
  for (const p of pos.values()) p.x += dx;
  for (const b of bands) b.x += dx;
  return { pos, bands, w: allMaxX + dx + TRACE_PAD, h: allMaxY + TRACE_PAD };
}
