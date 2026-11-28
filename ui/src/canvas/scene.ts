/**
 * 场景规格：由一个项目的图数据推导画布上的卡片与边（纯函数，不含坐标）。
 *
 * - 功能流向：协议流程边 flowEdges（0.1.0 主菜A：LLM 生成第一稿+用户纠正）为主角，跨功能的
 *   import 边聚合计数（确定性，不靠 LLM）作兜底；同一对协议边赢过推导边（0.1.0 画布翻转）。
 * - 徽章模式（功能流程视图，默认第一眼）：只有功能卡 + 流向边（原型 shot_v14_badge）。
 * - 工作模式 + 代码图层（F3 语义缩放，PLAN §6：功能 → 模块 → 文件）：
 *   · 功能级（拉远）：只有功能卡；
 *   · 模块级：全部入图文件按顶层目录聚合成目录卡，挂载功能各画一条挂载主干；
 *   · 文件级（拉近）：功能卡下挂文件卫星列 + 未归属文件逐个出卡（F4 框选建功能的原料）；import 边懒加载（亮灯才画）。
 * - 亮灯波及：downstreamHops 移植原型 downstreamOf（canvas-workbench-proto.html :510-520）
 *   ——BFS 沿**入边**（谁引用我谁受影响，D34 方向反转；M1-M3 初版沿出边与直觉相反已废）、
 *   跳数从 1 起、排除起点；hopLabel 对齐原型 :521。
 * 任务/文档/坑卫星属于 M2。
 */
import { ZOOM_MIN } from './camera.ts';
import type { FeatureHeat } from '../heat.ts';
import type { Feature, Graph } from '../model/types.ts';

export type ViewMode = 'badge' | 'work';
/** 卡片种类：feature/file/dir = 既有三种；spec/task/fold = 全景追溯（0.1.1 P3）四层全图里的需求卡 /
 *  任务卡 / 折叠卡（按层折叠时代表整层的那一张）。只加不改名。 */
export type CardKind = 'feature' | 'file' | 'dir' | 'spec' | 'task' | 'fold';
/** 全景追溯的四层（自上而下：需求 → 任务 → 功能 → 文件）。 */
export type CardLayer = 'spec' | 'task' | 'feature' | 'file';
/** 语义缩放分级（F3）。 */
export type DetailLevel = 'feature' | 'module' | 'file';

export interface Pill {
  text: string;
  tone?: 'path' | 'shared';
}

/** 数量徽章的比例条（第 5 轮 S2 评审口径：数量徽章改 3px 比例条）：value/max 决定填充比例，label 保留数值文本。 */
export interface Meter {
  value: number;
  max: number;
  label: string;
}

export interface CardSpec {
  /** DOM 内唯一：`<项目>|<节点 key>`。 */
  id: string;
  project: string;
  /** 节点 key（layout.json 的键）：`feature:<id>` / `file:<relpath>` / `dir:<relpath>`。 */
  key: string;
  kind: CardKind;
  title: string;
  sub: string;
  badges: string[];
  /** 代码图层：功能卡内列出挂载文件；模块级目录卡列出目录内文件。 */
  codes: string[];
  pills: Pill[];
  /** 数量比例条：功能卡 = 挂载文件数（项目内最大为满格）；目录卡 = 目录文件数（最大目录为满格）。 */
  meter?: Meter;
  /** 文件卡的扩展名（小写无点，如 `ts`/`mjs`/`json`）：文件类型左色条按它着色。 */
  ty?: string;
  /** 卫星卡所属功能的卡片 id。 */
  column?: string;
  /** 目录汇总卡包含的文件（仓内相对路径）。 */
  files?: string[];
  /** 功能卡的归属坑计数（M2 第 3 轮）：详细模式或坑图层开启且 count>0 时给值；unfixed>0 红色显示。 */
  pits?: { total: number; unfixed: number; hot?: boolean };
  /** 功能卡的健康三态（M2 第 5 轮，PLAN §11.9）：配置了体检命令的功能给值（GET /api/checks
   *  推导）；M3 R1a 起带第四态 `waived` 与豁免签字摘要（D33 可见面：徽标第四态 + 悬停整句）；
   *  M3 R5b 起带冲突预警摘要（D27：≥2 份归属文档过检后改动——黄条角标数据，独立于徽标）。 */
  health?: { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance?: string | null }; conflict?: { docs: string[]; base_at: string } };
  /** 验收证据覆盖缺口角标（0.1.0 P5 账本挂节点切片）：无覆盖 = covered:false（灰点）；
   *  有「红灯未豁免」条目 = red:true（红点，赢过灰点）；有条目且无开着的红灯 = 不给值（无角标）。 */
  gap?: { covered: boolean; red: boolean };
  /** 活动热度（0.2.0 P4「画布活动热度」）：最近 N 天有事件动过该功能才给值（heat.ts 现算聚合）。
   *  与缺口角标（右上圆点）、坑角标（琥珀「坑 N」胶囊）视觉区分——青色小胶囊 + 描边热度圈。 */
  heat?: FeatureHeat;
  /** 所属层（0.1.1 P3 全景追溯）：只有全景追溯场景里的卡片带（折叠卡 = 被折叠的那一层）；
   *  既有卡片不带——渲染层据此切换四层分层布局，并把这些卡片当「坐标是派生的」（不可拖动写回）。 */
  layer?: CardLayer;
  /** 状态徽标（0.1.1 P3）：任务卡的执行阶段 / 需求卡的状态 / 覆盖条数等，任何种类都可带；
   *  渲染为卡内一行胶囊（tone：err 红 / warn 琥珀 / '' 中性）。缺省不出这一行。 */
  marks?: { text: string; tone: 'err' | 'warn' | '' }[];
  /** 色块档（拉远 z<30%）卡面上留的文字（0.1.1 P3）：需求/任务/折叠卡给标题或计数；
   *  缺省走既有口径（比例条的数量文本）。 */
  blockText?: string;
  /** 悬浮白话（title，0.1.1 P3）：缺省不设。 */
  tip?: string;
}

/** 连线种类：flow/spine/shared/import = 既有四种；layer = 全景追溯（0.1.1 P3）的层间连边与依赖入边
 *  （半透明，不抢主流程边）。只加不改名。 */
export type EdgeKind = 'flow' | 'spine' | 'shared' | 'import' | 'layer';

export interface EdgeSpec {
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
}

export interface FeatureFlow {
  from: string;
  to: string;
  count: number;
}

export interface ProjectSpec {
  project: string;
  features: CardSpec[];
  /** 工作模式：每个功能的卫星列（与 features 同序）。 */
  columns: { feature: string; cards: CardSpec[] }[];
  /** 工作模式：目录汇总卡（模块级 = 全部入图文件按顶层目录；文件级 = 未归属文件按顶层目录）。 */
  extras: CardSpec[];
  edges: EdgeSpec[];
  flows: FeatureFlow[];
  /** 文件级：入图文件之间的 import 边（挂起的懒加载边，仅亮灯波及时由渲染层画）。 */
  imports: EdgeSpec[];
}

export const CODE_LIST_MAX = 8;
/** 根目录文件的汇总卡 key（`dir:` + 空相对路径 = 项目根）。 */
export const ROOT_DIR_KEY = 'dir:';

/** 语义缩放阈值：z 达到 MODULE_Z 进模块级、FILE_Z 进文件级（画布 z ∈ [0.25, 2]，F2 相机）。 */
export const MODULE_Z = 0.7;
export const FILE_Z = 1.2;

/**
 * 卡片内部 LOD（第 5 轮 S2 评审口径，与语义缩放阈值衔接、互不打架）：
 * 语义缩放（feature/module/file）决定画布上**有哪些卡**；LOD 决定**每张卡内部给多少细节**。
 *  - full（z ≥ 80%）：完整列表——副标题、代码清单全开；
 *  - compact（30% ≤ z < 80%，即 zoom<80% 只留标题+徽章的收紧档）：隐藏卡内文件清单与副标题，
 *    保留标题、比例条与 pill（评审「zoom<50% 只留目录名+徽章」在此合并为 30–80% 一档，成体系且无空隙）；
 *  - block（z < 30%）：卡片退化纯色块，只留数量文本。
 */
export type Lod = 'full' | 'compact' | 'block';
export const LOD_FULL_Z = 0.8;
export const LOD_BLOCK_Z = 0.3;

export function lodOfZ(z: number): Lod {
  if (z < LOD_BLOCK_Z) return 'block';
  if (z < LOD_FULL_Z) return 'compact';
  return 'full';
}

export const DETAIL_NAMES: Record<DetailLevel, string> = { feature: '功能', module: '模块', file: '文件' };

/**
 * 由相机缩放推导语义分级。徽章模式或代码图层关闭时恒为功能级；
 * floor='module' 用于没有任何功能的项目（只读仓库无 features.json）——再拉远也保住模块卡，
 * 避免整幅画布只剩空状态。
 */
export function detailOfZ(z: number, mode: ViewMode, codeLayer: boolean, floor: DetailLevel = 'feature'): DetailLevel {
  if (mode !== 'work' || !codeLayer) return 'feature';
  if (z >= FILE_Z) return 'file';
  if (z >= MODULE_Z) return 'module';
  return floor === 'module' ? 'module' : 'feature';
}

export function cardId(project: string, key: string): string {
  return `${project}|${key}`;
}

export function featureKey(id: string): string {
  return `feature:${id}`;
}

/** 文件 → 挂载它的功能 id（按 features 顺序）。 */
export function owners(features: Feature[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of features) {
    for (const file of new Set(f.files)) {
      const list = out.get(file) ?? [];
      list.push(f.id);
      out.set(file, list);
    }
  }
  return out;
}

/**
 * 按人过滤（M2 第 10 轮 D15，纯视图）：owner 为空 = 原图（全量）；否则返回只保留该归属人
 * 功能的图副本——**不删数据、不写盘、不参与协议**：仅作为 buildProjectSpec 的输入做视图渲染，
 * features.json 恒不动。功能清单变了，下游推导（owners/flows/卫星列/目录主干）自然只呈现
 * 该人的功能与其文件，其余文件按「未归属」呈现（视图语义，不是数据变更）。
 */
export function graphForOwner(g: Graph, owner: string): Graph {
  if (!owner) return g;
  return { ...g, features: g.features.filter((f) => f.owner === owner) };
}

/** 一组功能的全部归属人（去重、按首次出现顺序；无主不产生选项）。 */
export function ownerNames(features: Feature[]): string[] {
  const out: string[] = [];
  for (const f of features) {
    if (f.owner && !out.includes(f.owner)) out.push(f.owner);
  }
  return out;
}

/** 跨功能 import → 功能流向计数；按首次出现顺序输出，结果确定。 */
export function featureFlows(g: Graph): FeatureFlow[] {
  const own = owners(g.features);
  const counts = new Map<string, FeatureFlow>();
  for (const e of g.edges) {
    if (e.kind !== 'import' || !e.from.startsWith('file:') || !e.to.startsWith('file:')) continue;
    const fa = own.get(e.from.slice(5)) ?? [];
    const fb = own.get(e.to.slice(5)) ?? [];
    for (const a of fa) {
      for (const b of fb) {
        if (a === b) continue;
        const k = `${a}\u0000${b}`;
        const cur = counts.get(k);
        if (cur) cur.count += 1;
        else counts.set(k, { from: a, to: b, count: 1 });
      }
    }
  }
  return [...counts.values()];
}

/**
 * BFS 受影响闭包（原型 downstreamOf 的移植，canvas-workbench-proto.html :510-520）：
 * 从一组起点沿**入边方向**广度优先（方向反转 2026-11-21 用户拍板，PLAN §13.2-D34）——
 * 改动某卡点亮**直接或间接引用它的卡**（谁依赖我谁受影响），层数 = 最短引用链长；
 * 返回 `节点 → 跳数`；跳数从 1 起，起点自身与已在起点的目标不计，先到先定（结果确定，成环安全）。
 * （M1-M3 初版沿出边「点亮它引用的卡」，与直觉相反——round-m2-6 §八-5 观察在案后拍板反转；
 * 内核 diff::affected_closure 与本函数同一语义，contract/e2e 用 python 镜像逐值互核。）
 */
export function downstreamHops(sources: string[], edges: { from: string; to: string }[]): Map<string, number> {
  const src = new Set(sources);
  // 入边邻接：to ← [引用 to 的 from]（边 from→to 表示 from 引用 to）。
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const list = adj.get(e.to) ?? [];
    if (!list.includes(e.from)) list.push(e.from);
    adj.set(e.to, list);
  }
  const out = new Map<string, number>();
  const queue: { id: string; d: number }[] = [...src].map((id) => ({ id, d: 0 }));
  while (queue.length) {
    const cur = queue.shift()!;
    for (const nx of adj.get(cur.id) ?? []) {
      if (src.has(nx) || out.has(nx)) continue;
      out.set(nx, cur.d + 1);
      queue.push({ id: nx, d: cur.d + 1 });
    }
  }
  return out;
}

/** 跳数 → 波及清单行文案（对照表 #18 统一「层／影响」口径：直接影响一层/二层/三层/更深）。 */
export function hopLabel(d: number): string {
  return d <= 1 ? '直接影响一层' : d === 2 ? '二层影响' : d === 3 ? '三层影响' : '更深影响';
}

export interface WaveStats {
  /** 波及的功能卡数（选中功能时）。 */
  features: number;
  /** 波及的文件卡数（选中文件时）。 */
  files: number;
  /** 最深跳数（波及为空时 0）。 */
  maxHop: number;
}

/**
 * 波及子图统计（第 5 轮 S3 悬浮波及徽章的口径）：波及键是卡片 id（`<项目>|<key>`），
 * 按 key 前缀分别计功能卡与文件卡，最深跳数取波及值最大者。
 */
export function waveStats(wave: Map<string, number>): WaveStats {
  let features = 0;
  let files = 0;
  let maxHop = 0;
  for (const [id, hop] of wave) {
    const key = id.slice(id.indexOf('|') + 1);
    if (key.startsWith('feature:')) features += 1;
    else if (key.startsWith('file:')) files += 1;
    if (hop > maxHop) maxHop = hop;
  }
  return { features, files, maxHop };
}

/**
 * 功能波及 fitView 的缩放下限（S3）：功能波及保持自然版式（不归拢），fitView 下限取当前语义分级
 * 的门槛值，避免 fit 把画布拉到别的分级（场景重排）——文件级 ≥1.2 / 模块级 ≥0.7；
 * 功能级（徽章模式/代码图层关）无此约束，下限即 ZOOM_MIN。
 * （S3-2 起**文件波及不再走此下限**：改为聚焦布局 + 亮灯期间语义分级冻结，见 canvas/focus.ts
 * 与 app.currentDetail——文件卡归拢后的子图可以整体缩到本级阈值以下而卡片不消失。）
 */
export function waveMinZ(detail: DetailLevel, mode: ViewMode, codeLayer: boolean): number {
  if (mode !== 'work' || !codeLayer) return ZOOM_MIN;
  return detail === 'file' ? FILE_Z : detail === 'module' ? MODULE_Z : ZOOM_MIN;
}

/** 引用该功能的功能（沿 import 推导的功能流向**反向** BFS：谁引用我谁受影响，D34），key 为功能 id。 */
export function featureDownstream(g: Graph, id: string): Map<string, number> {
  const edges = featureFlows(g)
    .filter((f) => f.from !== f.to)
    .map((f) => ({ from: f.from, to: f.to }));
  return downstreamHops([id], edges);
}

/**
 * 协议流程边 → 画布边（0.1.0 画布翻转，REQUIREMENTS 七「第一眼=功能流程」）：features.json
 * 可选顶层 flowEdges[]（0.1.0 主菜A 落协议，LLM 生成第一稿+用户纠正）是功能流程视图的主角。
 * 合并口径（确定性纯函数，零模型参与）：
 * - 只画两端功能都在场的边——失联边（from/to 指向已删除功能，graph 带 `missing` 标注）与
 *   自环（from===to）一律跳过；同对 (from,to) 重复条目只画第一条（id 唯一但协议不查重对）；
 * - 旧文件/无边 = 协议键缺失 → 空数组（缺字段缺省兜底，0.1.0 旧图零迁移可读）；
 * - **不进亮灯图**：D34 影响链只沿 import 推导流向（featureDownstream 与内核
 *   diff::affected_closure 同语义互核），流程边是呈现层的事实，不改变点亮语义。
 */
export function protocolFlowEdges(project: string, g: Graph): EdgeSpec[] {
  const ids = new Set(g.features.map((f) => f.id));
  const fid = (id: string) => cardId(project, featureKey(id));
  const out: EdgeSpec[] = [];
  const seen = new Set<string>();
  for (const e of g.flowEdges ?? []) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const pair = `${e.from}\u0000${e.to}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    out.push({ from: fid(e.from), to: fid(e.to), kind: 'flow', label: e.label });
  }
  return out;
}

/**
 * 功能流向边（画布功能层的全部「流程」连线；buildProjectSpec 与全景追溯 canvas/trace.ts 共用这一份口径，
 * 0.1.1 P3 抽出——同一对边的「谁赢」规则只写一处）：协议流程边（主角）+ import 推导流向（自动分析
 * 兜底，带「N 处引用」标签）；同一对 (from,to) 协议边赢过推导边，方向相反的两条边语义不同都保留。
 */
export function flowEdgesOf(project: string, g: Graph): EdgeSpec[] {
  const fid = (id: string) => cardId(project, featureKey(id));
  const proto = protocolFlowEdges(project, g);
  const protoPairs = new Set(proto.map((e) => `${e.from}\u0000${e.to}`));
  return [
    ...proto,
    ...featureFlows(g)
      .filter((fl) => !protoPairs.has(`${fid(fl.from)}\u0000${fid(fl.to)}`))
      .map((fl) => ({ from: fid(fl.from), to: fid(fl.to), kind: 'flow' as const, label: `${fl.count} 处引用` })),
  ];
}

/** 引用该文件的文件（沿 import + mod 边**反向** BFS；mod 是 Rust 声明边，K5；D34 入边闭包），key 为仓内相对路径。 */
export function fileDownstream(g: Graph, relpath: string): Map<string, number> {
  const edges: { from: string; to: string }[] = [];
  for (const e of g.edges) {
    if ((e.kind !== 'import' && e.kind !== 'mod') || !e.from.startsWith('file:') || !e.to.startsWith('file:')) continue;
    edges.push({ from: e.from.slice('file:'.length), to: e.to.slice('file:'.length) });
  }
  return downstreamHops([relpath], edges);
}

/** 文件扩展名（小写、无点）；无扩展名返回空串。 */
export function fileExt(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const i = base.lastIndexOf('.');
  return i <= 0 ? '' : base.slice(i + 1).toLowerCase();
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

function topDir(path: string): string {
  const i = path.indexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function buildProjectSpec(
  project: string,
  g: Graph,
  mode: ViewMode,
  codeLayer: boolean,
  detail: DetailLevel,
  lod: Lod = 'full',
  /** 归属坑计数（M2 第 3 轮，feature id → {total, unfixed}；缺省无坑数据）。 */
  pitCounts?: Map<string, { total: number; unfixed: number }>,
  /** 坑图层（M2 第 3 轮，PLAN M2-R5）：开启时概要模式也显示归属坑角标，未修坑卡红色描边。 */
  pitLayer = false,
  /** 功能健康三态（M2 第 5 轮，PLAN §11.9）：feature id → GET /api/checks 的推导；缺省无健康数据。
   *  M3 R1a 起随带已豁免签字摘要（徽标第四态 title 用）。 */
  healths?: Map<string, { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance?: string | null }; conflict?: { docs: string[]; base_at: string } }>,
  /** 验收证据覆盖缺口角标（0.1.0 P5，gap.ts gapBadgesByFeature 现算）：feature id → 两态；
   *  缺省无缺口数据（无角标，不打假覆盖）。 */
  gaps?: Map<string, { covered: boolean; red: boolean }>,
  /** 活动热度（0.2.0 P4，heat.ts featureHeat 现算聚合）：feature id → 窗口内事件聚合；
   *  缺省无热度数据（无角标——无事件不显示）。 */
  heats?: Map<string, FeatureHeat>,
): ProjectSpec {
  const own = owners(g.features);
  const flows = featureFlows(g);
  // LOD 收紧：compact 起隐藏卡内文件清单与副标题（徽章/比例条/pill 保留）；block 再收掉 pill。
  const hideLists = lod !== 'full';
  // 比例条满格：功能卡以项目内最大挂载数为满格（先算一遍）。
  const mountedOf = (f: Feature) => g.mounts[f.id] ?? [...new Set(f.files)].length;
  const maxMounted = Math.max(0, ...g.features.map(mountedOf));
  // 坑角标在详细模式（工作模式 + 代码图层开）或坑图层开启时出现；坑图层额外给未修坑卡红色描边。
  const showPits = (mode === 'work' && codeLayer) || pitLayer;
  const features: CardSpec[] = g.features.map((f) => {
    const files = [...new Set(f.files)];
    const mounted = mountedOf(f);
    const pit = showPits && pitCounts?.get(f.id);
    return {
      id: cardId(project, featureKey(f.id)),
      project,
      key: featureKey(f.id),
      kind: 'feature',
      title: f.name,
      sub: hideLists ? '' : f.note ?? '',
      badges: [],
      meter: { value: mounted, max: maxMounted, label: `${mounted} 文件` },
      codes: codeLayer && !hideLists
        ? files.slice(0, CODE_LIST_MAX).concat(files.length > CODE_LIST_MAX ? [`… 另 ${files.length - CODE_LIST_MAX} 个`] : [])
        : [],
      pills: [],
      pits: pit && pit.total > 0 ? { ...pit, hot: pitLayer && pit.unfixed > 0 } : undefined,
      health: healths?.get(f.id),
      ...(gaps?.has(f.id) ? { gap: gaps.get(f.id) } : {}),
      heat: heats?.get(f.id),
    };
  });
  const fid = (id: string) => cardId(project, featureKey(id));
  // 功能流向边 = 协议流程边（主角，生成/纠正后的白话流程）+ import 推导流向（自动分析兜底）。
  // 同一对 (from,to) 协议边赢过推导边（协议边是用户纠正过的正典）；方向相反的两条边语义不同，都保留。
  // （合并口径在 flowEdgesOf——全景追溯的同一份功能流向也走它。）
  const edges: EdgeSpec[] = [...flowEdgesOf(project, g)];
  const columns: ProjectSpec['columns'] = [];
  const extras: CardSpec[] = [];
  const imports: EdgeSpec[] = [];
  if (mode === 'work' && codeLayer && detail === 'module') {
    // 模块级：全部入图文件按顶层目录聚合（挂载与否都算）；目录被哪些功能挂载，就画几条挂载主干。
    // 目录卡按文件数降序（同数按名称）：最大的目录先落画布，语义缩放的「模块」层一眼是主体结构。
    const groups = new Map<string, { files: string[]; mounted: Set<string> }>();
    for (const n of g.nodes) {
      if (n.kind !== 'file') continue;
      const path = n.key.slice('file:'.length);
      const top = topDir(path);
      const grp = groups.get(top) ?? { files: [], mounted: new Set<string>() };
      grp.files.push(path);
      for (const owner of own.get(path) ?? []) grp.mounted.add(owner);
      groups.set(top, grp);
    }
    const maxDirFiles = Math.max(0, ...[...groups.values()].map((x) => x.files.length));
    const sorted = [...groups].sort((a, b) => b[1].files.length - a[1].files.length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [top, grp] of sorted) {
      const key = top ? `dir:${top}` : ROOT_DIR_KEY;
      const card: CardSpec = {
        id: cardId(project, key),
        project,
        key,
        kind: 'dir',
        // 目录卡标题不带图标字符（📁 由渲染层用 SVG 图标画，S4 禁 emoji）；根目录显式注明。
        title: top ? `${top}/` : '（根目录）',
        sub: '',
        badges: [],
        meter: { value: grp.files.length, max: maxDirFiles, label: `${grp.files.length} 文件` },
        codes: hideLists
          ? []
          : grp.files.slice(0, CODE_LIST_MAX).concat(grp.files.length > CODE_LIST_MAX ? [`… 另 ${grp.files.length - CODE_LIST_MAX} 个`] : []),
        pills: lod === 'block' || !grp.mounted.size ? [] : [{ text: `${grp.mounted.size} 个功能在用` }],
        files: grp.files,
      };
      extras.push(card);
      for (const owner of grp.mounted) edges.push({ from: fid(owner), to: card.id, kind: 'spine' });
    }
  } else if (mode === 'work' && codeLayer && detail === 'file') {
    for (const f of g.features) {
      const cards: CardSpec[] = [];
      for (const file of new Set(f.files)) {
        const fo = own.get(file) ?? [];
        if (fo[0] !== f.id) continue;
        const key = `file:${file}`;
        const pills: Pill[] = [];
        const dir = dirOf(file);
        if (dir) pills.push({ text: dir, tone: 'path' });
        if (fo.length > 1) pills.push({ text: `共享 · ${fo.length} 功能`, tone: 'shared' });
        const card: CardSpec = {
          id: cardId(project, key),
          project,
          key,
          kind: 'file',
          title: baseName(file),
          sub: '',
          badges: [],
          codes: [],
          pills,
          ty: fileExt(file),
          column: fid(f.id),
        };
        cards.push(card);
        edges.push({ from: fid(f.id), to: card.id, kind: 'spine' });
        for (const other of fo.slice(1)) edges.push({ from: fid(other), to: card.id, kind: 'shared' });
      }
      columns.push({ feature: fid(f.id), cards });
    }
    const groups = new Map<string, string[]>();
    for (const n of g.nodes) {
      if (n.kind !== 'file') continue;
      const path = n.key.slice(5);
      if (own.has(path)) continue;
      const top = topDir(path);
      const list = groups.get(top) ?? [];
      list.push(path);
      groups.set(top, list);
    }
    // F4：文件级把未归属文件展开成文件卡（round-2 预告「F4 接入后文件级自然展开」）——
    // 框选建功能的原料是文件卡；模块级仍是目录聚合（拉远看结构、拉近选文件）。
    for (const [, files] of groups) {
      for (const path of files) {
        const dir = dirOf(path);
        extras.push({
          id: cardId(project, `file:${path}`),
          project,
          key: `file:${path}`,
          kind: 'file',
          title: baseName(path),
          sub: '',
          badges: [],
          codes: [],
          pills: dir ? [{ text: dir, tone: 'path' }] : [],
          ty: fileExt(path),
        });
      }
    }
    // 懒加载边：文件级才收集（渲染层只在实际亮灯时画），两端都必须已出卡——文件级全部入图文件
    // 都有卡（挂载的进功能卫星列、未归属的 F4 起逐个展开），故按 file 节点集合过滤即可。
    // S3-2 起放开「已挂载」限制：只读仓（无功能）的波及子图才有传播边可画（涟漪叙事的前提）。
    const have = new Set(g.nodes.filter((n) => n.kind === 'file').map((n) => n.key));
    for (const e of g.edges) {
      if (e.kind !== 'import' && e.kind !== 'mod') continue;
      if (!have.has(e.from) || !have.has(e.to) || e.from === e.to) continue;
      imports.push({ from: cardId(project, e.from), to: cardId(project, e.to), kind: 'import' });
    }
  }
  return { project, features, columns, extras, edges, flows, imports };
}

/** 一个项目在当前模式下的全部卡片（功能 → 卫星列 → 目录汇总）。 */
export function allCards(spec: ProjectSpec): CardSpec[] {
  return [...spec.features, ...spec.columns.flatMap((c) => c.cards), ...spec.extras];
}
