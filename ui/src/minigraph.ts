/**
 * minigraph.ts —— 区域图（MiniGraph，2026-11-22 导航纲领切片，REQUIREMENTS 二「导航纲领」：
 * 「点任何节点展开它的区域图（局部关联流程）；区域图与大画布共用同一图引擎与同一份数据，
 * 区域图=按节点裁剪的子图，不做第二套实现」）。
 *
 * 数据拼装（零新端点，全部现有只读数据就地组合）：
 * - tasks：GET /api/tasks 缓存（covers 声明作任务节点副标）；
 * - features/files：GET /api/graph 缓存（p.graph）；
 * - 坑库 / 记忆：GET /api/pits、GET /api/memory 缓存（0.1.1 P2 三类锚点用；MgInput.pitItems / memories）；
 * - 入边闭包（谁引用我）：canvas/scene.ts `featureDownstream`（功能）/ `fileDownstream`（文件）——与画布
 *   亮灯波及同一引擎同一语义（D34 口径不变：只沿 import 推导，协议流程边不进影响链）。
 * 边绘制复用画布能力：canvas/geometry.ts `curve()`（贝塞尔连线）+ 画布同款三色边
 * （flow 蓝 / spine 灰 / ref 琥珀虚线=import 语义色），不造第二套图引擎。
 *
 * 布局：横向流程式 R→T→F→文件（分层列）；窄容器（宽 < MG_NARROW_W）自动竖排（分层行；
 * 竖排且调用方给了容器宽度时行内折行——整图不出宿主右边界，0.1.1 P2 起）。
 * 波及大（引用方 > MG_COLLAPSE_MAX）时折叠成「▸ N 引用方」一个节点，点按展开、可再收起。
 * 节点用现有语义色：需求=紫（项目第二色）、任务=琥珀、功能=项目主色、文件=青、文档=灰、
 * 坑=玫红、记忆=绿；功能节点带坑角标（未修红）与健康红灯（体检失败红）。
 *
 * 锚点七类（账本实体全部是图节点，REQUIREMENTS 二「导航纲领」）：
 * - 需求 / 任务 / 功能 / 文档（2026-11-22 首批）：主功能集 → 关联任务·需求·伴随文档·文件·
 *   入边闭包引用方（collectAreaGraph 主体）；
 * - 坑 / 记忆（决策）/ 文件（0.1.1 P2 补完）：collectEntityGraph——各自节点集见其注释；
 *   与首批共用主功能集口径、文件/文档封顶与真实计数、引用方折叠（applyCollapse 同一套）。
 *
 * 测试分层（仓库惯例）：collectAreaGraph / applyCollapse / layoutAreaGraph 纯函数
 * → minigraph.test.ts（node --test）；DOM 渲染与页面接入 → tools/ui_smoke.py 真浏览器。
 *
 * 第三种数据形态（0.2.0 P7，Diff 区域图）：collectDiffGraph——「改动前→改动后」的结构联系
 * 对照（写前快照对照的两态对象集进来，绿=新加的联系、红=断掉的联系、变化边两端呼吸标记）；
 * 大 diff 截断保护同 P3 口径（真实计数不瞒报）。渲染复用本文件同一套（renderMiniGraph）。
 */
import { curve } from './canvas/geometry.ts';
import { featureDownstream, featureFlows, fileDownstream, hopLabel, owners } from './canvas/scene.ts';
import { el, svgEl } from './dom.ts';
import type { DocDetail, DocEntry, Feature, Graph, Pos, SpecEntry, Task } from './model/types.ts';
import { mountBucket, mountHitsScope, sortPits, type PitItem } from './pit.ts';
import type { MemoryItem } from './memory.ts';

export type MgKind = 'spec' | 'task' | 'feature' | 'file' | 'doc' | 'pit' | 'memory' | 'more';
/** 分层（横向=列 / 竖排=行）：需求·文档·坑·记忆(伴随) 0 → 任务 1 → 功能 2 → 文件 3。 */
export const MG_LAYER: Record<MgKind, number> = {
  spec: 0, doc: 0, pit: 0, memory: 0, task: 1, feature: 2, file: 3, more: 2,
};
/** 引用方折叠阈值：闭包超过这个数就折叠成「▸ N 引用方」一个节点（点按展开）。 */
export const MG_COLLAPSE_MAX = 3;
/** 文件节点上限（区域图是局部视图不是全量清单；真实总数进 summary/fileCount 不瞒报）。 */
export const MG_FILE_MAX = 6;
/** 伴随文档节点上限（每区域至多 3 篇，保持「一两行高」的局部感）。 */
export const MG_DOC_MAX = 3;
/** 窄容器阈值（px）：宿主宽度小于它时自动竖排。 */
export const MG_NARROW_W = 560;
/** Diff 区域图的变化边上限（大 diff 截断保护，同 P3 口径：超出截断 + 真实计数不瞒报）。 */
export const MG_DIFF_EDGE_MAX = 60;

export type MgAnchorKind = 'spec' | 'task' | 'feature' | 'doc' | 'pit' | 'memory' | 'file';
/** 区域图锚点：需求 id / 任务 id / 功能 id / 文档路径 / 坑 id / 记忆 `<层>:<id>`（见 mgMemoryAnchorId）/
 *  文件路径（仓内相对路径）。 */
export interface MgAnchor { kind: MgAnchorKind; id: string }

/** 记忆两层（契约 §memory）：个人记忆跟人走 / 项目知识跟仓走。 */
export type MgMemoryScope = 'personal' | 'project';
/** 记忆锚点 id：两层 id 各自独立编号，带层前缀才唯一——`project:m1` / `personal:m1`。 */
export function mgMemoryAnchorId(scope: MgMemoryScope, id: string): string {
  return `${scope}:${id}`;
}
/** 记忆锚点 id 还原成层与 id（mgMemoryAnchorId 的逆；不带层前缀的原样当项目知识 id——缺省兜底）。 */
export function mgMemoryOf(anchorId: string): { scope: MgMemoryScope; id: string } {
  const i = anchorId.indexOf(':');
  const head = i < 0 ? '' : anchorId.slice(0, i);
  return head === 'personal' || head === 'project'
    ? { scope: head, id: anchorId.slice(i + 1) }
    : { scope: 'project', id: anchorId };
}

export interface MgBadge { text: string; tone: 'err' | 'warn' | '' }

export interface MgNode {
  /** 区域内唯一 key：`spec:<id>` / `task:<id>` / `feature:<id>` / `file:<path>` / `doc:<path>` /
   *  `pit:<id>` / `memory:<层>:<id>` / `more:*`。 */
  key: string;
  kind: MgKind;
  label: string;
  sub?: string;
  /** 锚点本体节点。 */
  anchor: boolean;
  badges: MgBadge[];
  /** 悬浮白话（title）。 */
  title: string;
  /** 入边闭包引用方节点（applyCollapse 折叠对象；主功能集不带）。 */
  ref?: boolean;
  /** 第三形态（Diff 区域图）：这次改动动到的对象（呼吸描边标记）——add 只碰新加的联系 /
   *  del 只碰断掉的联系 / touch 两类都碰。缺省 = 非 diff 视图。 */
  diff?: MgDiffMark;
}

export type MgEdgeKind = 'flow' | 'spine' | 'ref';
/** 边的 diff 标记（0.2.0 P7 Diff 区域图）：add = 改动后新加的联系（绿）/ del = 改动后断掉的联系（红）。 */
export type MgDiffMark = 'add' | 'del' | 'touch';
export interface MgEdge {
  from: string;
  to: string;
  kind: MgEdgeKind;
  /** 第三形态（Diff 区域图）：绿=新加的联系、红=断掉的联系；缺省 = 普通边。 */
  diff?: 'add' | 'del';
}

export interface MgModel {
  project: string;
  anchor: MgAnchor;
  /** 一句话位置与牵动面（列表迷你线 title / 阅读页顶图副标）。 */
  summary: string;
  nodes: MgNode[];
  edges: MgEdge[];
  /** 入边闭包引用方 id 全集（功能锚点族=功能 id、文件锚点=文件路径；不含主功能；展开时逐个出现）。 */
  referrerIds: string[];
  /** 关联文件真实总数（节点按 MG_FILE_MAX 截断，计数不瞒报；文件锚点=锚点文件自身计 1）。 */
  fileCount: number;
  /** 「在画布中查看」的目标画布 key（feature:<id>；文件锚点=file:<路径>；锚点无关联功能时缺省）。 */
  canvasKey?: string;
}

export interface MgInput {
  project: string;
  anchor: MgAnchor;
  graph: Graph;
  tasks: Task[];
  specs: SpecEntry[];
  /** 文档索引条目（DocEntry）或单篇详情（DocDetail）——两态同构字段结构兼容。 */
  docs: Pick<DocEntry, 'path' | 'title' | 'type' | 'status' | 'mounts'>[] | DocDetail[];
  /** 功能归属坑计数（画布坑角标同源缓存；缺省无坑数据）。 */
  pits?: Map<string, { total: number; unfixed: number }>;
  /** 功能健康态（GET /api/checks 推导缓存；缺省无健康数据）。 */
  healths?: Map<string, { state: string }>;
  /** 坑库全量（GET /api/pits 缓存）：坑锚点本体与文件锚点「关联坑」用。缺省空表（缺字段缺省兜底）。 */
  pitItems?: PitItem[];
  /** 记忆两层（GET /api/memory 缓存）：记忆锚点用。缺省空表。 */
  memories?: { personal: MemoryItem[]; project: MemoryItem[] };
}

/** 挂载串 → 功能 id（`feature:F1` 与裸 `F1` 都收；dir:/file: 挂载不算功能归属）。 */
export function mgMountFeatureIds(mounts: string[]): string[] {
  return [...new Set(mounts
    .map((m) => (m.startsWith('feature:') ? m.slice('feature:'.length) : m))
    .filter((m) => !m.includes(':')))];
}

function featureBadges(input: MgInput, id: string): MgBadge[] {
  const out: MgBadge[] = [];
  const pit = input.pits?.get(id);
  if (pit && pit.total > 0) out.push({ text: `坑 ${pit.total}`, tone: pit.unfixed > 0 ? 'err' : '' });
  const h = input.healths?.get(id);
  if (h?.state === 'fail') out.push({ text: '体检失败', tone: 'err' });
  else if (h?.state === 'waived') out.push({ text: '已豁免', tone: 'warn' });
  else if (h?.state === 'stale') out.push({ text: '待复检', tone: 'warn' });
  return out;
}

function featureTitle(input: MgInput, f: Feature, hop?: number): string {
  const bits: string[] = [];
  const pit = input.pits?.get(f.id);
  if (pit?.total) bits.push(`归属 ${pit.total} 个坑${pit.unfixed ? `（${pit.unfixed} 个未修）` : '（都已处置）'}`);
  const h = input.healths?.get(f.id);
  if (h?.state === 'fail') bits.push('最近体检失败');
  else if (h?.state === 'waived') bits.push('红灯已签字放行');
  else if (h?.state === 'stale') bits.push('改动后待复检');
  return `功能「${f.name}」${hop ? `（${hopLabel(hop)}：它引用了这里，改动会互相牵动）` : ''}。`
    + `点按在画布上定位（亮灯看波及）。${bits.length ? ` ${bits.join('；')}。` : ''}`;
}

// ---- 节点形状（锚点与关联节点同形；锚点位由 anchor 标记，两类锚点族共用同一份定义）----

function featureNodeOf(input: MgInput, f: Feature, opts?: { hop?: number; ref?: boolean }): MgNode {
  return {
    key: `feature:${f.id}`, kind: 'feature', label: f.name,
    sub: opts?.hop ? hopLabel(opts.hop) : undefined,
    anchor: false,
    badges: featureBadges(input, f.id),
    title: featureTitle(input, f, opts?.hop),
    ref: opts?.ref,
  };
}

function specNodeOf(s: SpecEntry, anchor: boolean): MgNode {
  return {
    key: `spec:${s.id}`, kind: 'spec', label: s.title || s.id, sub: s.status || undefined,
    anchor, badges: [],
    title: `需求「${s.title || s.id}」。点按打开这篇需求（阅读页）。`,
  };
}

function taskNodeOf(t: Task, anchor: boolean): MgNode {
  return {
    key: `task:${t.id}`, kind: 'task', label: t.title || t.id, sub: t.stage || undefined,
    anchor,
    badges: t.covers?.length ? [{ text: `覆盖 ${t.covers.length} 条验收`, tone: '' }] : [],
    title: `任务「${t.title || t.id}」（阶段：${t.stage}）。点按打开任务详情。`,
  };
}

function docNodeOf(d: { path: string; title: string; type: string }, anchor: boolean): MgNode {
  return {
    key: `doc:${d.path}`, kind: 'doc', label: d.title || d.path.split('/').pop() || d.path,
    sub: d.type || undefined, anchor, badges: [],
    title: `文档「${d.title || d.path}」。点按打开阅读。`,
  };
}

function fileNodeOf(f: string, badges: MgBadge[] = []): MgNode {
  return {
    key: `file:${f}`, kind: 'file', label: f.split('/').pop() || f,
    sub: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) || undefined : undefined,
    anchor: false,
    badges,
    title: `文件 ${f}。点按在画布上定位。`,
  };
}

/** 坑节点：状态作徽标（未修红 / 已绕过琥珀 / 已修中性，坑库页态标同色档）。 */
function pitNodeOf(p: PitItem, anchor: boolean): MgNode {
  return {
    key: `pit:${p.id}`, kind: 'pit', label: p.title || p.id,
    anchor,
    badges: [{ text: p.state, tone: p.state === '未修' ? 'err' : p.state === '已绕过' ? 'warn' : '' }],
    title: `坑「${p.title || p.id}」（状态：${p.state}）。点按打开坑详情。`,
  };
}

/** 记忆节点：副标 = 层（个人记忆/项目知识）· 类别。 */
function memoryNodeOf(scope: MgMemoryScope, m: MemoryItem, anchor: boolean): MgNode {
  const layer = scope === 'personal' ? '个人记忆' : '项目知识';
  return {
    key: `memory:${mgMemoryAnchorId(scope, m.id)}`, kind: 'memory', label: m.title || m.id,
    sub: `${layer}${m.kind ? ` · ${m.kind}` : ''}`,
    anchor, badges: [],
    title: `记忆「${m.title || m.id}」（${layer}）。点按打开这条记忆详情。`,
  };
}

/** 锚点种类的用户面名字（占位节点与「已不在数据里」摘要共用）。 */
const MG_ANCHOR_KIND_NAME: Record<MgAnchorKind, string> = {
  spec: '需求', task: '任务', feature: '功能', doc: '文档', pit: '坑', memory: '记忆', file: '文件',
};

/** 锚点对象已不在数据里（被删除/改号/未入图）：如实给一个占位节点，不假装有关联。 */
function missingNodeOf(a: MgAnchor): MgNode {
  return {
    key: `${a.kind}:${a.id}`, kind: a.kind, label: a.id, anchor: true, badges: [],
    title: `这个${MG_ANCHOR_KIND_NAME[a.kind]}已不在项目数据里（可能被删除或改号）。`,
  };
}

/** 仓内相对路径是否落在目录挂载下（`dir:` 段对齐口径：dir: 空内容段 = 项目根命中一切）。 */
function underDir(file: string, dir: string): boolean {
  return !dir || file === dir || file.startsWith(`${dir}/`);
}

/**
 * 由锚点拼装区域图模型（纯函数）。折叠不做在这里——模型永远带全量引用方节点（带 ref 标记），
 * 显示态由 applyCollapse 裁剪；同一模型可以在「折叠/展开」两个态之间反复切换，零重算。
 * 需求/任务/功能/文档四类走本函数主体；坑/记忆/文件三类转 collectEntityGraph（同一入口，调用方不分）。
 */
export function collectAreaGraph(input: MgInput): MgModel {
  if (input.anchor.kind === 'pit' || input.anchor.kind === 'memory' || input.anchor.kind === 'file') {
    return collectEntityGraph(input);
  }
  const g = input.graph;
  const feats = new Map(g.features.map((f) => [f.id, f] as const));
  const nodes: MgNode[] = [];
  const edges: MgEdge[] = [];
  const seen = new Set<string>();
  const addNode = (n: MgNode): void => {
    if (seen.has(n.key)) return;
    seen.add(n.key);
    nodes.push(n);
  };
  const addEdge = (from: string, to: string, kind: MgEdgeKind): void => {
    if (from === to) return;
    if (edges.some((e) => e.from === from && e.to === to && e.kind === kind)) return;
    edges.push({ from, to, kind });
  };

  const featureNode = (f: Feature, opts?: { hop?: number; ref?: boolean }): MgNode => featureNodeOf(input, f, opts);

  // ---- 锚点与主功能集 ----
  const primaryIds: string[] = [];
  let anchorNode: MgNode | null = null;
  const spec = input.anchor.kind === 'spec' ? input.specs.find((s) => s.id === input.anchor.id) ?? null : null;
  const task = input.anchor.kind === 'task' ? input.tasks.find((t) => t.id === input.anchor.id) ?? null : null;
  const doc = input.anchor.kind === 'doc' ? input.docs.find((d) => d.path === input.anchor.id) ?? null : null;
  const feat = input.anchor.kind === 'feature' ? feats.get(input.anchor.id) ?? null : null;
  if (spec) {
    anchorNode = specNodeOf(spec, true);
    for (const id of mgMountFeatureIds(spec.mounts)) if (feats.has(id) && !primaryIds.includes(id)) primaryIds.push(id);
  } else if (task) {
    anchorNode = taskNodeOf(task, true);
    for (const id of [...task.actual, ...task.planned]) if (feats.has(id) && !primaryIds.includes(id)) primaryIds.push(id);
  } else if (doc) {
    anchorNode = docNodeOf(doc, true);
    for (const id of mgMountFeatureIds(doc.mounts)) if (feats.has(id) && !primaryIds.includes(id)) primaryIds.push(id);
  } else if (feat) {
    anchorNode = { ...featureNode(feat), anchor: true, title: featureTitle(input, feat), ref: undefined };
    primaryIds.push(feat.id);
  } else {
    // 锚点对象已不在数据里（被删除/改号）：如实给一个占位节点，不假装有关联。
    anchorNode = missingNodeOf(input.anchor);
  }
  addNode(anchorNode!);

  // ---- 关联数据（全部主功能集的并集视角）----
  const relatedTasks = input.tasks.filter((t) =>
    t.planned.some((x) => primaryIds.includes(x)) || t.actual.some((x) => primaryIds.includes(x)));
  const relatedSpecs = input.specs.filter((s) => mgMountFeatureIds(s.mounts).some((x) => primaryIds.includes(x)));
  const relatedDocs = input.docs
    .filter((d) => d.path !== input.anchor.id && mgMountFeatureIds(d.mounts).some((x) => primaryIds.includes(x)))
    .slice(0, MG_DOC_MAX);

  // 文件集：主功能挂载 + 锚点任务自带（顺序去重）；节点截断、计数如实。
  const fileSeen = new Set<string>();
  const files: string[] = [];
  const pushFile = (f: string): void => {
    if (!fileSeen.has(f)) {
      fileSeen.add(f);
      files.push(f);
    }
  };
  for (const id of primaryIds) for (const f of feats.get(id)?.files ?? []) pushFile(f);
  if (task) for (const f of task.files) pushFile(f);
  const fileCount = files.length;
  const shownFiles = files.slice(0, MG_FILE_MAX);

  // ---- 入边闭包（谁引用我）：与画布亮灯同一引擎 featureDownstream（D34 语义不动）----
  const closure = new Map<string, number>();
  for (const id of primaryIds) {
    for (const [k, hop] of featureDownstream(g, id)) {
      if (primaryIds.includes(k)) continue;
      const cur = closure.get(k);
      if (cur === undefined || hop < cur) closure.set(k, hop);
    }
  }
  const referrerIds = [...closure.keys()].sort((a, b) => (closure.get(a)! - closure.get(b)!) || (a < b ? -1 : 1));

  // ---- 节点装配（固定次序：锚点→需求→任务→主功能→引用方→文件→文档）----
  for (const s of relatedSpecs) addNode(specNodeOf(s, false));
  for (const t of relatedTasks) addNode(taskNodeOf(t, false));
  for (const id of primaryIds) {
    const f = feats.get(id)!;
    addNode(featureNode(f));
  }
  for (const id of referrerIds) {
    addNode(featureNode(feats.get(id)!, { hop: closure.get(id), ref: true }));
  }
  shownFiles.forEach((f, i) => {
    const extra = fileCount - shownFiles.length;
    addNode(fileNodeOf(f, i === shownFiles.length - 1 && extra > 0 ? [{ text: `+${extra}`, tone: '' }] : []));
  });
  for (const d of relatedDocs) addNode(docNodeOf(d, false));

  // ---- 边装配 ----
  // R→T（flow）：需求挂的功能与任务做的功能有交集 = 这条需求产出了这条任务。
  for (const s of relatedSpecs) {
    const sm = mgMountFeatureIds(s.mounts);
    for (const t of relatedTasks) {
      const tf = [...t.actual, ...t.planned];
      if (sm.some((x) => tf.includes(x))) addEdge(`spec:${s.id}`, `task:${t.id}`, 'flow');
    }
    // R→F（flow）：需求直接挂功能（没有任务链时也成立）。
    for (const id of primaryIds) if (sm.includes(id)) addEdge(`spec:${s.id}`, `feature:${id}`, 'flow');
  }
  // T→F（spine）：任务计划/实际影响的功能。
  for (const t of relatedTasks) {
    for (const id of [...t.actual, ...t.planned]) {
      if (primaryIds.includes(id)) addEdge(`task:${t.id}`, `feature:${id}`, 'spine');
    }
  }
  // F→文件（spine）：归属功能 → 挂载文件；任务自带文件（不在任何主功能里）从锚点任务连出。
  for (const f of shownFiles) {
    const owner = primaryIds.find((id) => feats.get(id)?.files.includes(f));
    if (owner) addEdge(`feature:${owner}`, `file:${f}`, 'spine');
    else if (task && task.files.includes(f)) addEdge(`task:${task.id}`, `file:${f}`, 'spine');
  }
  // doc→F（spine）：伴随文档挂到主功能。
  for (const d of relatedDocs) {
    const hit = mgMountFeatureIds(d.mounts).find((x) => primaryIds.includes(x));
    if (hit) addEdge(`doc:${d.path}`, `feature:${hit}`, 'spine');
  }
  // 协议流程边（flow）：主菜A features.json flowEdges——两端都在区域内才画（0.1.0 画布翻转
  // 同一份数据；不进影响链闭包，D34 口径不变）。
  const displayedIds = new Set([...primaryIds, ...referrerIds]);
  for (const e of g.flowEdges ?? []) {
    if (!displayedIds.has(e.from) || !displayedIds.has(e.to) || e.from === e.to) continue;
    addEdge(`feature:${e.from}`, `feature:${e.to}`, 'flow');
  }
  // 入边闭包引用边（ref）：引用方 → 它引用的区域内功能（import 推导，与画布 import 同语义色）。
  const referrerSet = new Set(referrerIds);
  for (const fl of featureFlows(g)) {
    if (!referrerSet.has(fl.from) || !displayedIds.has(fl.to)) continue;
    addEdge(`feature:${fl.from}`, `feature:${fl.to}`, 'ref');
  }

  // ---- 摘要与画布目标 ----
  const nSpec = nodes.filter((n) => n.kind === 'spec').length;
  const nTask = nodes.filter((n) => n.kind === 'task').length;
  const nFeat = primaryIds.length + referrerIds.length;
  const nDoc = nodes.filter((n) => n.kind === 'doc').length;
  const parts: string[] = [];
  if (nSpec) parts.push(`需求 ${nSpec}`);
  if (nTask) parts.push(`任务 ${nTask}`);
  if (nFeat) parts.push(`功能 ${nFeat}${referrerIds.length ? `（其中引用方 ${referrerIds.length}）` : ''}`);
  if (fileCount) parts.push(`文件 ${fileCount}`);
  if (nDoc) parts.push(`文档 ${nDoc}`);
  const summary = parts.length ? `牵动面：${parts.join(' · ')}` : '还没有可显示的关联——先挂功能或建任务。';
  const canvasKey = primaryIds.length ? `feature:${primaryIds[0]}` : undefined;
  return { project: input.project, anchor: input.anchor, summary, nodes, edges, referrerIds, fileCount, canvasKey };
}

/**
 * 坑 / 记忆（决策）/ 文件三类锚点（0.1.1 P2，导航纲领「每个节点互相关联」补完）：伴随层与代码层
 * 实体自己的局部图。数据同样全部来自既有只读缓存（graph / tasks / docs / pits / memory），零新端点。
 * 节点集按锚点各自收口，裁剪口径照四类先例（文件/文档封顶与真实计数、引用方入边闭包折叠）：
 * - 坑 = 踩坑文件 + 当时任务 + 关联功能
 *   · 关联功能 = 直接挂载的功能 ∪ 精确挂载文件所属的功能（owners）；
 *   · 当时任务 = 作用范围碰到这个坑位置的任务（「路上的坑」三口径反向，mountHitsScope；不看坑
 *     状态——已修的坑也要能回看当时哪些任务动过这里）；
 *   · 踩坑文件 = 精确挂载的文件 → 关联功能的文件 → 目录挂载覆盖到的文件（封顶 MG_FILE_MAX）。
 * - 记忆 = 关联功能 + 文档：关联功能同上；文档 = 挂在这些功能名下的文档（封顶 MG_DOC_MAX）。
 * - 文件 = 所属功能 + 引用方 + 关联任务与坑
 *   · 所属功能 = owners；引用方 = 引用它的文件的入边闭包（fileDownstream——画布文件亮灯同一引擎，
 *     D34 口径不变），超过 MG_COLLAPSE_MAX 折叠（applyCollapse，与功能锚点同一套）；
 *   · 关联任务 = files[] 点名它的任务 ∪ 计划/实际动到所属功能的任务；
 *   · 关联坑 = 挂载命中它的坑（所属功能 / 精确文件 / 祖先目录段对齐——mountHitsScope 同一口径）。
 * 目录挂载（dir:）只展开成文件、不推导功能：挂在目录上说明关于整个目录，不等于目录里每个功能都相关。
 */
function collectEntityGraph(input: MgInput): MgModel {
  const g = input.graph;
  const a = input.anchor;
  const feats = new Map(g.features.map((f) => [f.id, f] as const));
  const own = owners(g.features);
  const graphFiles = g.nodes
    .filter((n) => n.kind === 'file' && n.key.startsWith('file:'))
    .map((n) => n.key.slice('file:'.length));
  const nodes: MgNode[] = [];
  const edges: MgEdge[] = [];
  const seen = new Set<string>();
  const addNode = (n: MgNode): void => {
    if (seen.has(n.key)) return;
    seen.add(n.key);
    nodes.push(n);
  };
  const addEdge = (from: string, to: string, kind: MgEdgeKind): void => {
    if (from === to) return;
    if (edges.some((e) => e.from === from && e.to === to && e.kind === kind)) return;
    edges.push({ from, to, kind });
  };

  /** 挂载串拆三类（mountBucket 归一：裸功能 id → feature:<id>；未知前缀不入任何一类）。 */
  const splitMounts = (mounts: string[]): { featureIds: string[]; files: string[]; dirs: string[] } => {
    const out = { featureIds: [] as string[], files: [] as string[], dirs: [] as string[] };
    for (const raw of mounts) {
      const m = mountBucket(raw);
      if (m.startsWith('feature:')) out.featureIds.push(m.slice('feature:'.length));
      else if (m.startsWith('file:')) out.files.push(m.slice('file:'.length));
      else if (m.startsWith('dir:')) out.dirs.push(m.slice('dir:'.length));
    }
    return out;
  };
  /** 关联功能：功能挂载 ∪ 精确挂载文件所属的功能（去重保序；只收图里存在的功能）。 */
  const featuresOf = (mounts: string[]): string[] => {
    const ids: string[] = [];
    const push = (id: string): void => {
      if (feats.has(id) && !ids.includes(id)) ids.push(id);
    };
    const m = splitMounts(mounts);
    for (const id of m.featureIds) push(id);
    for (const f of m.files) for (const id of own.get(f) ?? []) push(id);
    return ids;
  };
  /** 摘要（锚点自身计入，与四类先例同口径；锚点已不在数据里 / 只剩锚点一个节点时改给白话说明）。 */
  const finish = (opts: {
    primaryIds: string[]; fileCount: number; referrerIds: string[]; canvasKey?: string; aloneNote: string; missing?: boolean;
  }): MgModel => {
    const count = (kind: MgKind): number => nodes.filter((n) => n.kind === kind && !n.ref).length;
    const parts: string[] = [];
    const push = (kind: MgKind, label: string): void => {
      const n = count(kind);
      if (n) parts.push(`${label} ${n}`);
    };
    push('pit', '坑');
    push('memory', '记忆');
    push('task', '任务');
    push('feature', '功能');
    if (opts.fileCount) parts.push(`文件 ${opts.fileCount}`);
    push('doc', '文档');
    if (opts.referrerIds.length) parts.push(`引用方 ${opts.referrerIds.length}`);
    const summary = opts.missing
      ? `这个${MG_ANCHOR_KIND_NAME[a.kind]}已不在项目数据里（可能被删除或改号），没有可画的关联。`
      : nodes.length <= 1 ? opts.aloneNote : `牵动面：${parts.join(' · ')}`;
    return {
      project: input.project, anchor: a, summary, nodes, edges,
      referrerIds: opts.referrerIds, fileCount: opts.fileCount, canvasKey: opts.canvasKey,
    };
  };

  // ---- 坑锚点：踩坑文件 + 当时任务 + 关联功能 ----
  if (a.kind === 'pit') {
    const pit = input.pitItems?.find((x) => x.id === a.id) ?? null;
    const mounts = splitMounts(pit?.mounts ?? []);
    const primaryIds = pit ? featuresOf(pit.mounts) : [];
    const key = `pit:${a.id}`;
    addNode(pit ? pitNodeOf(pit, true) : missingNodeOf(a));
    // 当时任务：作用范围（计划 ∪ 实际功能、files[]）碰到这个坑的挂载位置。
    const tasks = pit ? input.tasks.filter((t) => mountHitsScope(pit.mounts, [...t.actual, ...t.planned], t.files)) : [];
    // 踩坑文件：精确挂载 → 关联功能的文件 → 目录挂载覆盖到的文件（顺序去重；封顶、计数如实）。
    const fileSeen = new Set<string>();
    const files: string[] = [];
    const pushFile = (f: string): void => {
      if (!fileSeen.has(f)) {
        fileSeen.add(f);
        files.push(f);
      }
    };
    for (const f of mounts.files) pushFile(f);
    for (const id of primaryIds) for (const f of feats.get(id)!.files) pushFile(f);
    for (const dir of mounts.dirs) for (const f of graphFiles) if (underDir(f, dir)) pushFile(f);
    const fileCount = files.length;
    const shown = files.slice(0, MG_FILE_MAX);
    for (const t of tasks) addNode(taskNodeOf(t, false));
    for (const id of primaryIds) addNode(featureNodeOf(input, feats.get(id)!));
    shown.forEach((f, i) => addNode(fileNodeOf(
      f, i === shown.length - 1 && fileCount > shown.length ? [{ text: `+${fileCount - shown.length}`, tone: '' }] : [],
    )));
    // 边：坑 → 当时任务 / 关联功能；任务 → 功能；功能 → 文件；精确挂载的文件与无主文件由坑直接连出。
    for (const t of tasks) addEdge(key, `task:${t.id}`, 'spine');
    for (const id of primaryIds) addEdge(key, `feature:${id}`, 'spine');
    for (const t of tasks) {
      for (const id of [...t.actual, ...t.planned]) {
        if (primaryIds.includes(id)) addEdge(`task:${t.id}`, `feature:${id}`, 'spine');
      }
    }
    for (const f of shown) {
      const owner = primaryIds.find((id) => feats.get(id)!.files.includes(f));
      if (owner) addEdge(`feature:${owner}`, `file:${f}`, 'spine');
      if (mounts.files.includes(f) || !owner) addEdge(key, `file:${f}`, 'spine');
    }
    return finish({
      primaryIds, fileCount, referrerIds: [],
      canvasKey: primaryIds.length ? `feature:${primaryIds[0]}` : undefined,
      aloneNote: '还没连上任何任务、功能或文件——补上归属位置后，这里会显示它们。',
      missing: !pit,
    });
  }

  // ---- 记忆（决策）锚点：关联功能 + 文档 ----
  if (a.kind === 'memory') {
    const { scope, id } = mgMemoryOf(a.id);
    const m = (scope === 'personal' ? input.memories?.personal : input.memories?.project)?.find((x) => x.id === id) ?? null;
    const primaryIds = m ? featuresOf(m.mounts) : [];
    const key = `memory:${a.id}`;
    addNode(m ? memoryNodeOf(scope, m, true) : missingNodeOf(a));
    const docs = primaryIds.length
      ? input.docs.filter((d) => mgMountFeatureIds(d.mounts).some((x) => primaryIds.includes(x))).slice(0, MG_DOC_MAX)
      : [];
    for (const fid of primaryIds) addNode(featureNodeOf(input, feats.get(fid)!));
    for (const d of docs) addNode(docNodeOf(d, false));
    // 边：记忆 → 关联功能；文档 → 功能（伴随文档挂到功能）。
    for (const fid of primaryIds) addEdge(key, `feature:${fid}`, 'spine');
    for (const d of docs) {
      const hit = mgMountFeatureIds(d.mounts).find((x) => primaryIds.includes(x));
      if (hit) addEdge(`doc:${d.path}`, `feature:${hit}`, 'spine');
    }
    return finish({
      primaryIds, fileCount: 0, referrerIds: [],
      canvasKey: primaryIds.length ? `feature:${primaryIds[0]}` : undefined,
      aloneNote: scope === 'personal'
        ? '个人记忆跟人走、不挂位置，没有可画的关联。'
        : '还没挂到具体位置——挂上功能后，这里会显示相关功能与文档。',
      missing: !m,
    });
  }

  // ---- 文件锚点：所属功能 + 引用方 + 关联任务与坑 ----
  const path = a.id;
  const anchorKey = `file:${path}`;
  // 文件不在当前项目的图里（卡片已失效 / 未入扫描）：占位节点零关联，不假装有关联（四类先例同口径）。
  if (!g.nodes.some((n) => n.key === anchorKey)) {
    addNode(missingNodeOf(a));
    return finish({ primaryIds: [], fileCount: 0, referrerIds: [], aloneNote: '', missing: true });
  }
  const primaryIds = own.get(path) ?? [];
  addNode({ ...fileNodeOf(path), anchor: true });
  // 引用方：引用它的文件的入边闭包（import + mod 反向，跳数小者在前）。
  const closure = fileDownstream(g, path);
  const referrerIds = [...closure.keys()].sort((x, y) => (closure.get(x)! - closure.get(y)!) || (x < y ? -1 : 1));
  // 关联坑（未修置顶，与账本「归属的坑」同序）与关联任务。
  const pits = sortPits((input.pitItems ?? []).filter((p) => mountHitsScope(p.mounts, primaryIds, [path])));
  const tasks = input.tasks.filter((t) =>
    t.files.includes(path) || [...t.actual, ...t.planned].some((x) => primaryIds.includes(x)));
  for (const p of pits) addNode(pitNodeOf(p, false));
  for (const t of tasks) addNode(taskNodeOf(t, false));
  for (const fid of primaryIds) addNode(featureNodeOf(input, feats.get(fid)!));
  for (const f of referrerIds) {
    const hop = closure.get(f)!;
    const base = fileNodeOf(f);
    addNode({
      ...base,
      sub: `${hopLabel(hop)}${base.sub ? ` · ${base.sub}` : ''}`,
      title: `文件 ${f}：它引用了这里（${hopLabel(hop)}）。点按在画布上定位。`,
      ref: true,
    });
  }
  // 边：坑 / 所属功能 → 文件；任务 → 所属功能、点名了它的任务 → 文件；引用方 → 它引用的区域内文件（ref）。
  for (const p of pits) addEdge(`pit:${p.id}`, anchorKey, 'spine');
  for (const fid of primaryIds) addEdge(`feature:${fid}`, anchorKey, 'spine');
  for (const t of tasks) {
    for (const fid of [...t.actual, ...t.planned]) {
      if (primaryIds.includes(fid)) addEdge(`task:${t.id}`, `feature:${fid}`, 'spine');
    }
    if (t.files.includes(path)) addEdge(`task:${t.id}`, anchorKey, 'spine');
  }
  const referrerSet = new Set(referrerIds);
  const shownFiles = new Set([path, ...referrerIds]);
  for (const e of g.edges) {
    if ((e.kind !== 'import' && e.kind !== 'mod') || !e.from.startsWith('file:') || !e.to.startsWith('file:')) continue;
    const from = e.from.slice('file:'.length);
    const to = e.to.slice('file:'.length);
    if (referrerSet.has(from) && shownFiles.has(to)) addEdge(`file:${from}`, `file:${to}`, 'ref');
  }
  return finish({
    primaryIds, fileCount: 1, referrerIds,
    canvasKey: anchorKey,
    aloneNote: '还没有可显示的关联——没有功能收录它，也没有任务或坑碰到它。',
  });
}

// ---- 第三种数据形态：Diff 区域图（0.2.0 P7，「改动前→改动后」的结构变化一图看）----
// 数据源口径：写前快照对照（history/ 的写前快照 vs 当前态，装配在 diff.ts「改动窗口」）。
// 本段只做「两态对象集 → 变化边 + 受影响节点」的纯对照；import 推导边（ref）不进对照
//（代码扫描态没有「改动前」数据源，两态同用当前图只会制造假绿假红——如实不画）。

/** 结构联系的对象集（改动前/改动后同构）。字段宽松：写前快照解析出的半截对象也装得下。 */
export interface StructObjects {
  tasks: { id: string; title?: string; planned?: string[]; actual?: string[]; files?: string[] }[];
  specs: { id: string; title?: string; mounts?: string[] }[];
  features: { id: string; name?: string; files?: string[] }[];
  pits: { id: string; title?: string; mounts?: string[] }[];
  memories: { id: string; title?: string; mounts?: string[] }[];
  /** features.json 顶层 flowEdges（协议流程边 F→F）。 */
  flowEdges: { from: string; to: string }[];
}

export function emptyStructObjects(): StructObjects {
  return { tasks: [], specs: [], features: [], pits: [], memories: [], flowEdges: [] };
}

/** 挂载串里的功能 id（`feature:F1`/裸 `F1`）与精确文件挂载（`file:` 前缀）。 */
function mountSplit(mounts: string[] | undefined): { features: string[]; files: string[] } {
  const features: string[] = [];
  const files: string[] = [];
  for (const raw of mounts ?? []) {
    const m = mountBucket(raw);
    if (m.startsWith('feature:')) features.push(m.slice('feature:'.length));
    else if (m.startsWith('file:')) files.push(m.slice('file:'.length));
  }
  return { features: [...new Set(features)], files: [...new Set(files)] };
}

/**
 * 对象集 → 结构联系（边集合；纯函数、确定性次序）。只收**直接声明**的联系：
 * 需求→功能（flow）、任务→功能（spine，planned∪actual）、任务→文件（spine）、
 * 功能→文件（spine）、坑→功能/文件（spine）、记忆→功能（spine）、协议流程边 F→F（flow）。
 * 间接推导的联系（需求→任务交集、import 引用方）不进对照——那是视图推导不是声明，
 * 对照它们会把「没动过的联系」误报成变化。
 */
export function structureRels(o: StructObjects): MgEdge[] {
  const out: MgEdge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: MgEdgeKind): void => {
    if (from === to) return;
    const k = `${from}|${to}|${kind}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ from, to, kind });
  };
  for (const s of o.specs) {
    for (const fid of mountSplit(s.mounts).features) add(`spec:${s.id}`, `feature:${fid}`, 'flow');
  }
  for (const t of o.tasks) {
    for (const fid of [...new Set([...(t.actual ?? []), ...(t.planned ?? [])])]) {
      add(`task:${t.id}`, `feature:${fid}`, 'spine');
    }
    for (const f of t.files ?? []) add(`task:${t.id}`, `file:${f}`, 'spine');
  }
  for (const f of o.features) {
    for (const file of f.files ?? []) add(`feature:${f.id}`, `file:${file}`, 'spine');
  }
  for (const p of o.pits) {
    const m = mountSplit(p.mounts);
    for (const fid of m.features) add(`pit:${p.id}`, `feature:${fid}`, 'spine');
    for (const f of m.files) add(`pit:${p.id}`, `file:${f}`, 'spine');
  }
  for (const m0 of o.memories) {
    for (const fid of mountSplit(m0.mounts).features) add(`memory:${m0.id}`, `feature:${fid}`, 'spine');
  }
  for (const e of o.flowEdges) add(`feature:${e.from}`, `feature:${e.to}`, 'flow');
  // 确定性次序（对照结果与输入顺序无关）。
  out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return out;
}

/** Diff 区域图模型（第三形态）：变化边 + 受影响节点 + 白话摘要。 */
export interface MgDiffModel {
  project: string;
  nodes: MgNode[];
  edges: MgEdge[];
  /** 新加的联系条数（截断前真值）。 */
  added: number;
  /** 断掉的联系条数（截断前真值）。 */
  removed: number;
  /** 超过 MG_DIFF_EDGE_MAX 截断时为 true（真实计数进摘要，不瞒报）。 */
  truncated: boolean;
  /** 前后无任何联系变化。 */
  empty: boolean;
  /** 一句话摘要（无变化时 = 「这次没有结构变化」）。 */
  summary: string;
}

/** 图例文案（Diff 区域图固定图例，白话纪律）。 */
export const MG_DIFF_LEGEND = ['绿=新加的联系', '红=断掉的联系'] as const;

/** 对象名查找（改动后优先、改动前兜底；都缺时用 id）。 */
function structLabel(o: StructObjects, kind: MgKind, id: string): string {
  const hit =
    kind === 'task' ? o.tasks.find((x) => x.id === id)
    : kind === 'spec' ? o.specs.find((x) => x.id === id)
    : kind === 'feature' ? o.features.find((x) => x.id === id)
    : kind === 'pit' ? o.pits.find((x) => x.id === id)
    : kind === 'memory' ? o.memories.find((x) => x.id === id)
    : null;
  const name = hit && ('title' in hit ? hit.title : undefined) || (hit && 'name' in hit ? hit.name : undefined);
  return (typeof name === 'string' && name.trim()) || id;
}

/**
 * 两态对照（纯函数）：改动后新加的联系亮绿、改动后断掉的联系亮红，变化边两端的对象
 * 带呼吸标记（add 只碰新联系 / del 只碰断联系 / touch 两类都碰）。变化边超过
 * MG_DIFF_EDGE_MAX 截断展示、真实计数进摘要（同 P3 大图保护口径）。无变化 = empty。
 */
export function collectDiffGraph(input: { project: string; before: StructObjects; after: StructObjects }): MgDiffModel {
  const keyOf = (e: { from: string; to: string; kind: MgEdgeKind }) => `${e.from}|${e.to}|${e.kind}`;
  const beforeRels = structureRels(input.before);
  const afterRels = structureRels(input.after);
  const beforeKeys = new Set(beforeRels.map(keyOf));
  const afterKeys = new Set(afterRels.map(keyOf));
  const added = afterRels.filter((e) => !beforeKeys.has(keyOf(e)));
  const removed = beforeRels.filter((e) => !afterKeys.has(keyOf(e)));
  const total = added.length + removed.length;
  const shown = [...added.map((e) => ({ ...e, diff: 'add' as const })), ...removed.map((e) => ({ ...e, diff: 'del' as const }))]
    .slice(0, MG_DIFF_EDGE_MAX);
  // 受影响节点 = 变化边两端（含被删对象——它只出现在改动前那侧）。
  const label = (key: string): { kind: MgKind; id: string } => {
    const i = key.indexOf(':');
    return { kind: (i < 0 ? 'more' : key.slice(0, i)) as MgKind, id: i < 0 ? key : key.slice(i + 1) };
  };
  const marks = new Map<string, { add: boolean; del: boolean }>();
  for (const e of shown) {
    for (const k of [e.from, e.to]) {
      const m = marks.get(k) ?? { add: false, del: false };
      if (e.diff === 'add') m.add = true;
      else m.del = true;
      marks.set(k, m);
    }
  }
  const nodes: MgNode[] = [...marks.entries()].map(([key, m]) => {
    const { kind, id } = label(key);
    const name = kind === 'file' ? (id.split('/').pop() || id) : structLabel(input.after, kind, id) !== id
      ? structLabel(input.after, kind, id) : structLabel(input.before, kind, id);
    const diff: MgDiffMark = m.add && m.del ? 'touch' : m.add ? 'add' : 'del';
    const badges: MgBadge[] = [];
    if (m.add) badges.push({ text: '新加的联系', tone: '' });
    if (m.del) badges.push({ text: '断掉的联系', tone: 'err' });
    return {
      key, kind, label: name,
      sub: kind === 'file' && id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : undefined,
      anchor: false, badges, diff,
      title: kind === 'file'
        ? `文件 ${id}：${m.add ? '这次新加了联系' : ''}${m.add && m.del ? '，也' : ''}${m.del ? '断掉了联系' : ''}。`
        : `「${name}」：${m.add ? '这次新加了联系' : ''}${m.add && m.del ? '，也' : ''}${m.del ? '断掉了联系' : ''}。`,
    };
  });
  const empty = total === 0;
  const summary = empty
    ? '这次没有结构变化'
    : `这次改动：新加的联系 ${added.length} 条、断掉的联系 ${removed.length} 条，动到 ${nodes.length} 个对象`
      + (total > shown.length ? `（变化太多，只画了前 ${shown.length} 条，还有 ${total - shown.length} 条没画出来）` : '');
  return {
    project: input.project,
    nodes,
    edges: shown,
    added: added.length,
    removed: removed.length,
    truncated: total > shown.length,
    empty,
    summary,
  };
}

/** Diff 区域图图例（绿/红两色白话；空变化时不渲染图例）。 */
export function renderDiffLegend(doc: Document): HTMLElement {
  const box = el(doc, 'div', 'am-mg-legend');
  box.dataset.role = 'diff-legend';
  for (const [i, text] of MG_DIFF_LEGEND.entries()) {
    box.append(el(doc, 'span', `am-mg-legend-chip ${i === 0 ? 'add' : 'del'}`, text));
  }
  return box;
}

/**
 * 显示态裁剪：collapsed=true 时引用方逐个节点与触及它们的边收起，换成「▸ N 引用方」一个节点
 * （连到它指向的那类节点——功能锚点族连主功能列，文件锚点连锚点文件）；false 时逐个出现并在
 * 尾部补「◂ 收起引用方」节点（点按折回）。引用方为空时两个态等价（原样返回）。
 * 引用方 = 带 ref 标记的节点（与 model.referrerIds 一一对应）——不写死 feature: 前缀，两类锚点族共用。
 */
/** 渲染层吃的最小形状（MgModel 与 Diff 形态 MgDiffModel 都满足）。 */
export interface MgGraphish {
  nodes: MgNode[];
  edges: MgEdge[];
  referrerIds?: string[];
}

export function applyCollapse(model: MgGraphish, collapsed: boolean): { nodes: MgNode[]; edges: MgEdge[] } {
  const refNodes = model.nodes.filter((n) => n.ref);
  const refKeys = new Set(refNodes.map((n) => n.key));
  // 引用方为空或不超过折叠阈值：逐个展示就是全部形态，collapsed 参数不产生差异。
  if (!refKeys.size || refNodes.length <= MG_COLLAPSE_MAX) {
    return { nodes: [...model.nodes], edges: [...model.edges] };
  }
  const base = model.nodes.filter((n) => !n.ref);
  const baseEdges = model.edges.filter((e) => !refKeys.has(e.from) && !refKeys.has(e.to));
  if (!collapsed) {
    const chip: MgNode = {
      key: 'more:collapse', kind: 'more', label: '◂ 收起引用方', anchor: false, badges: [],
      title: '点按把引用方折回一个节点。',
    };
    // 展开态 = 模型全量节点（含逐个引用方）+ 尾部收起位。
    return { nodes: [...model.nodes, chip], edges: [...model.edges] };
  }
  const refCount = model.referrerIds?.length ?? refNodes.length;
  const more: MgNode = {
    key: 'more:referrers', kind: 'more', label: `▸ ${refCount} 引用方`, anchor: false, badges: [],
    title: `${refCount} 个功能引用了这里（改动会牵动它们）。点按展开逐个看。`,
  };
  // 折叠节点连回它指向的那类节点（引用方节点与被指向节点同类：功能 ← 功能、文件 ← 文件）。
  const refKind = refNodes[0]!.kind;
  const targets = base.filter((n) => n.kind === refKind).map((n) => n.key);
  return {
    nodes: [...base, more],
    edges: [...baseEdges, ...targets.map((t) => ({ from: 'more:referrers', to: t, kind: 'ref' as const }))],
  };
}

/** 布局输入项（渲染层量完尺寸后传入）。 */
export interface MgLayoutItem { key: string; layer: number; w: number; h: number }

/**
 * 分层布局（纯函数）：横向 = 层是列（R|T|F|文件 从左到右，列内竖排、各列对中齐）；
 * 竖排 = 层是行（从上到下，行内横排、左对齐）。列间距留边线走廊。
 * `maxW`（可省，仅竖排生效）：给了就在行内折行——下一个节点放不下（右缘越过 maxW）另起一行，
 * 同层节点排完才进下一层，整图不出宿主右边界（320px 抽屉里一个节点 150px，同层 ≥2 个不折行必被裁）；
 * 缺省 0 = 不折行（横向布局永不折行）。
 */
export function layoutAreaGraph(
  items: MgLayoutItem[], vertical: boolean, maxW = 0,
): { pos: Map<string, Pos>; w: number; h: number } {
  const GAP_X = 44;
  const GAP_Y = 14;
  const pos = new Map<string, Pos>();
  const layers: { layer: number; items: MgLayoutItem[] }[] = [];
  for (const it of items) {
    let L = layers.find((x) => x.layer === it.layer);
    if (!L) {
      L = { layer: it.layer, items: [] };
      layers.push(L);
    }
    L.items.push(it);
  }
  layers.sort((a, b) => a.layer - b.layer);
  if (!vertical) {
    const cols = layers.map((L) => ({
      L,
      w: Math.max(0, ...L.items.map((i) => i.w)),
      h: L.items.reduce((s, i) => s + i.h, 0) + GAP_Y * Math.max(0, L.items.length - 1),
    }));
    const totalH = Math.max(0, ...cols.map((c) => c.h));
    let x = 0;
    for (const c of cols) {
      let y = Math.max(0, (totalH - c.h) / 2);
      for (const it of c.L.items) {
        pos.set(it.key, { x: Math.round(x), y: Math.round(y) });
        y += it.h + GAP_Y;
      }
      x += c.w + GAP_X;
    }
    return { pos, w: Math.max(0, x - GAP_X), h: totalH };
  }
  // 竖排：层是行，行内从左到右；折行只在 maxW > 0 时发生，不折行时坐标与整行排布逐值一致。
  let y = 0;
  let totalW = 0;
  for (const L of layers) {
    let x = 0;
    let lineH = 0;
    for (const it of L.items) {
      // 折行：本行已有节点且再放这个就越过宿主右边界（maxW 缺省/为 0 时恒不触发）。
      if (x > 0 && maxW > 0 && x + it.w > maxW) {
        x = 0;
        y += lineH + GAP_Y;
        lineH = 0;
      }
      pos.set(it.key, { x: Math.round(x), y: Math.round(y) });
      x += it.w + GAP_X;
      lineH = Math.max(lineH, it.h);
      totalW = Math.max(totalW, x - GAP_X);
    }
    y += lineH + GAP_Y;
  }
  return { pos, w: Math.max(0, totalW), h: Math.max(0, y - GAP_Y) };
}

export interface MgRenderOpts {
  /** 引用方折叠态（缺省 true = 折叠）。 */
  collapsed?: boolean;
  /** 竖排（缺省横排；窄容器由调用方按 MG_NARROW_W 判定传入）。 */
  vertical?: boolean;
  /** 竖排折行宽度（px）：调用方传宿主内容宽——同层节点放不下就另起一行，整图不出宿主右边界；
   *  缺省 0 = 不折行（横向布局永不折行）。 */
  maxW?: number;
  /** 挂载容器：给了就先把宿主插进去再量节点尺寸。节点脱离文档树时 offsetWidth/offsetHeight 恒为 0
   *  （此前一直落在 150×40 兜底值上——带徽标或两行标题的高节点会压住下一个节点）；缺省不插，
   *  由调用方自己插入（量到的仍是兜底值，旧行为）。 */
  into?: HTMLElement;
  /** 折叠/展开切换（点「▸ N 引用方」展开、点「◂ 收起引用方」折回）。 */
  onToggleCollapse?(next: boolean): void;
  /** 节点点按导航（key；more:* 由组件内部消化不回调）。 */
  onNode?(key: string): void;
}

let mgSeq = 0;

/** 区域图 DOM 渲染（命令式，同画布渲染先量后布再画边的三步）。返回宿主元素（传了 `into` 则已挂进容器）。
 *  吃 MgGraphish：锚点区域图（MgModel）与 Diff 形态（MgDiffModel）同一套渲染。 */
export function renderMiniGraph(doc: Document, model: MgGraphish, opts: MgRenderOpts = {}): HTMLElement {
  const collapsed = opts.collapsed ?? true;
  const host = el(doc, 'div', `am-mg${opts.vertical ? ' vertical' : ''}`);
  // 先挂进文档树再量：脱离文档的元素量不出真实宽高。
  if (opts.into) opts.into.replaceChildren(host);
  const disp = applyCollapse(model, collapsed);
  if (!disp.nodes.length) {
    host.append(el(doc, 'div', 'am-note', '这个对象还没有可画的关联。'));
    return host;
  }
  // 箭头标记按实例编 id（一页可能同时有多张区域图，SVG id 不能互撞）。
  const uid = `mg${++mgSeq}`;
  const svg = svgEl(doc, 'svg');
  svg.setAttribute('class', 'am-mg-svg');
  svg.setAttribute('aria-hidden', 'true');
  const defs = svgEl(doc, 'defs');
  for (const kind of ['flow', 'spine', 'ref', 'diff-add', 'diff-del'] as const) {
    const m = svgEl(doc, 'marker');
    m.setAttribute('id', `${uid}-${kind}`);
    m.setAttribute('viewBox', '0 0 10 10');
    m.setAttribute('refX', '9');
    m.setAttribute('refY', '5');
    m.setAttribute('markerWidth', '7');
    m.setAttribute('markerHeight', '7');
    m.setAttribute('markerUnits', 'userSpaceOnUse');
    m.setAttribute('orient', 'auto');
    const p = svgEl(doc, 'path');
    p.setAttribute('d', 'M0,1 L10,5 L0,9 z');
    p.setAttribute('fill',
      kind === 'diff-add' ? 'var(--am-green)'
      : kind === 'diff-del' ? 'var(--am-red)'
      : kind === 'flow' ? 'var(--am-accent)' : kind === 'ref' ? 'var(--am-glow)' : 'var(--am-faint)');
    m.append(p);
    defs.append(m);
  }
  svg.append(defs);
  const box = el(doc, 'div', 'am-mg-box');
  host.append(svg, box);
  // ① 先插入全部节点（隐藏）量尺寸；② 分层布局；③ 落位 + 画边（canvas/geometry.curve 同源）。
  const els = new Map<string, HTMLElement>();
  for (const n of disp.nodes) {
    const e = el(doc, 'button', `am-mg-node k-${n.kind}${n.anchor ? ' anchor' : ''}${n.diff ? ` diff-${n.diff}` : ''}`);
    e.type = 'button';
    e.dataset.mg = n.key;
    e.title = n.title;
    e.append(el(doc, 'div', 't', n.label));
    if (n.sub) e.append(el(doc, 'div', 's', n.sub));
    for (const b of n.badges) e.append(el(doc, 'span', `am-mg-bdg${b.tone ? ` ${b.tone}` : ''}`, b.text));
    e.addEventListener('click', () => {
      if (n.key === 'more:referrers') opts.onToggleCollapse?.(false);
      else if (n.key === 'more:collapse') opts.onToggleCollapse?.(true);
      else opts.onNode?.(n.key);
    });
    e.style.visibility = 'hidden';
    box.append(e);
    els.set(n.key, e);
  }
  const items: MgLayoutItem[] = disp.nodes.map((n) => ({
    key: n.key,
    layer: MG_LAYER[n.kind],
    w: els.get(n.key)!.offsetWidth || 150,
    h: els.get(n.key)!.offsetHeight || 40,
  }));
  const lay = layoutAreaGraph(items, !!opts.vertical, opts.vertical ? opts.maxW ?? 0 : 0);
  const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const n of disp.nodes) {
    const p = lay.pos.get(n.key)!;
    const size = items.find((i) => i.key === n.key)!;
    const e = els.get(n.key)!;
    e.style.left = `${p.x}px`;
    e.style.top = `${p.y}px`;
    e.style.visibility = '';
    rects.set(n.key, { x: p.x, y: p.y, w: size.w, h: size.h });
  }
  host.style.width = `${lay.w}px`;
  host.style.height = `${lay.h}px`;
  svg.setAttribute('width', String(lay.w));
  svg.setAttribute('height', String(lay.h));
  svg.style.width = `${lay.w}px`;
  svg.style.height = `${lay.h}px`;
  for (const e of disp.edges) {
    const a = rects.get(e.from);
    const b = rects.get(e.to);
    if (!a || !b) continue;
    const path = svgEl(doc, 'path');
    path.setAttribute('class', `am-mg-edge ${e.kind}${e.diff ? ` diff-${e.diff}` : ''}`);
    path.setAttribute('d', curve(a, b).d);
    path.setAttribute('marker-end', `url(#${uid}-${e.diff ? `diff-${e.diff}` : e.kind})`);
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    path.dataset.mgEdge = e.diff ? `diff-${e.diff}` : e.kind;
    svg.append(path);
  }
  return host;
}

/** 列表迷你流程线（一两行高）：每层一枚胶囊按 R→T→F 排（锚点层优先取锚点）+「N 文件」计数位，
 *  整线 title = 牵动面摘要（悬浮）。 */
export function renderMiniLine(doc: Document, model: MgModel): HTMLElement {
  const line = el(doc, 'div', 'am-mini-line');
  line.title = model.summary;
  const pick = (kind: MgKind): MgNode | null => {
    const pool = model.nodes.filter((n) => n.kind === kind && !n.ref).sort((a, b) => (a.anchor ? -1 : b.anchor ? 1 : 0));
    return pool[0] ?? null;
  };
  const chips = (['spec', 'task', 'feature'] as const).map(pick).filter((n): n is MgNode => n !== null);
  chips.forEach((n, i) => {
    if (i) line.append(el(doc, 'span', 'am-mini-arrow', '→'));
    const c = el(doc, 'span', `am-mini-chip k-${n.kind}${n.anchor ? ' anchor' : ''}`, n.label);
    c.title = `${n.label}${n.sub ? `（${n.sub}）` : ''}`;
    line.append(c);
  });
  if (model.fileCount > 0) {
    if (chips.length) line.append(el(doc, 'span', 'am-mini-arrow', '→'));
    line.append(el(doc, 'span', 'am-mini-chip k-file', `${model.fileCount} 文件`));
  }
  return line;
}
