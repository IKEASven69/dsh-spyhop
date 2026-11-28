/**
 * 收件箱页的纯函数（M2 第 4 轮，PLAN M2-R8 / D13；M3 R2 增 spec/harvest 暂存候选聚合）：
 * 候选类型白话名与色档、忽略指纹匹配、多项目聚合与计数。
 * 规则候选由内核规则 provider 现算（docs/api-contract.md §inbox）；spec/harvest 暂存候选
 * 经 inbox/submit 显式通道进来（payload 引擎不解释）——本模块不做任何规则判定，页面只是视图。
 */
import type { ArchEvent, InboxCandidate, InboxDismissed, InboxResult, SubmittedCandidate, Task } from './model/types.ts';

/** 候选类型的白话名（页卡类型标识；内核 `type` 原样透传，未知类型回退「候选」）。
 *  spec/harvest 是协议与技能通道名不作界面词（§13.2 定稿表）：界面用「需求起草」「会话采收」；
 *  conflict（M3 R5b，D27）界面用「体检结论可能过期」——用户面说结论不说「冲突」；
 *  generate（0.1.0 主菜A，P4 切片）界面用「功能候选」——AI 功能图候选待纠正采纳；
 *  canvas-note（0.2.0 P5 画布批注）界面用「画布意图」——你在画布上圈着对象写的想法；
 *  review（0.2.0 P8 第二意见）界面用「模型复核参考」——另一个模型给的参考意见，不是验收依据。 */
export const INBOX_TYPE_NAMES: Record<string, string> = {
  cluster: '建功能候选',
  docbind: '文档库绑定失联',
  docref: '文档引用失联',
  pitverify: '坑验证提醒',
  taskstall: '任务停滞',
  conflict: '体检结论可能过期',
  spec: '需求起草',
  harvest: '会话采收',
  generate: '功能候选',
  'canvas-note': '画布意图',
  review: '模型复核参考',
};

/** 类型色档（徽标 tone）：cluster 绿（建一个东西）、docbind/docref 琥珀（需要重新指路）、
 *  pitverify 红（未修坑）、taskstall 琥珀（要跟进）、conflict 琥珀（结论可能已过期——与画布
 *  黄条同色系，D27）、spec/harvest/review 信息蓝（AI 起草或参考待人审）、generate 绿（建功能
 *  候选一类）。 */
export function inboxTypeTone(type: string): 'ok' | 'warn' | 'err' | 'info' {
  switch (type) {
    case 'cluster':
    case 'generate':
      return 'ok';
    case 'pitverify':
      return 'err';
    case 'docbind':
    case 'docref':
    case 'taskstall':
    case 'conflict':
      return 'warn';
    case 'review':
      return 'info';
    default:
      return 'info';
  }
}

export function inboxTypeName(type: string): string {
  return INBOX_TYPE_NAMES[type] ?? '候选';
}

/** 暂存候选的类型白话副题（定稿表 #2/#3 的一句话口径，卡头建议行用）。 */
export const SUBMITTED_TYPE_HINT: Record<string, string> = {
  spec: 'AI 起草的需求稿、验收标准、任务拆解，逐件确认后才生效',
  harvest: '这次干活路上记下的决策、坑、待办，逐条归档',
  'canvas-note': '画布上针对选中对象记录的想法；确认后可转为任务',
  review: '另一模型对本次改动的参考意见（同意/顾虑/建议）；不作为验收依据',
};

/** 候选有没有「采纳」直达（内核 adopt=null = 只有改后采纳与忽略，如任务停滞）。 */
export function adoptable(c: InboxCandidate): boolean {
  return Boolean(c.adopt && c.adopt.endpoint);
}

/** 单项目的候选归一（缺字段按协议缺省兜底，与内核响应解耦）。 */
export function candidateOf(raw: Partial<InboxCandidate>): InboxCandidate {
  return {
    id: raw.id ?? '',
    type: raw.type ?? '',
    title: raw.title ?? '',
    suggest: raw.suggest ?? '',
    evidence: raw.evidence ?? [],
    project: raw.project ?? '',
    adopt: raw.adopt ?? null,
  };
}

/** 聚合多个项目的收件箱响应：候选/暂存候选/忽略/待分诊拼接 + 计数求和（多项目帧同口径聚合）。
 *  `submitted`（M3 R1b 加字段）单列计数，不进 total（契约：total 语义不变 = 规则候选+待分诊）。 */
export interface InboxAggregate {
  candidates: InboxCandidate[];
  submitted: SubmittedCandidate[];
  dismissed: InboxDismissed[];
  triage: Task[];
  count: { candidates: number; submitted: number; triage: number; total: number };
}

export function mergeInbox(results: InboxResult[]): InboxAggregate {
  const agg: InboxAggregate = {
    candidates: [],
    submitted: [],
    dismissed: [],
    triage: [],
    count: { candidates: 0, submitted: 0, triage: 0, total: 0 },
  };
  for (const r of results) {
    agg.candidates.push(...r.candidates.map(candidateOf));
    agg.submitted.push(...(r.submitted ?? []));
    agg.dismissed.push(...r.dismissed);
    agg.triage.push(...r.triage);
    agg.count.candidates += r.count.candidates;
    agg.count.submitted += r.count.submitted ?? (r.submitted ?? []).length;
    agg.count.triage += r.count.triage;
    agg.count.total += r.count.total;
  }
  return agg;
}

/** rail 徽标 / 总览页的「待分诊 N」数字：候选 + 待分诊任务（内核 count.total 已含两半，
 *  这里兜底求和以防多项目手拼）。 */
export function inboxTotal(results: Pick<InboxResult, 'count'>[]): number {
  return results.reduce((sum, r) => sum + (r.count?.total ?? 0), 0);
}

/** 忽略记录的白话行（已忽略折叠区）：「时刻 · 类型 · 标题」。 */
export function dismissedLine(d: InboxDismissed): string {
  const at = (d.at ?? '').replace('T', ' ').replace('Z', '');
  const name = inboxTypeName(d.type);
  return `${at} · ${name}${d.title ? ` · ${d.title}` : ''}`;
}

/** 待分诊快捷分诊按钮（原型 :1904 口径：→可派发 / 需人工 / 不修 / 等信息）。 */
export const TRIAGE_ACTIONS: { tri: Task['tri']; label: string }[] = [
  { tri: '可派发', label: '→ 可派发' },
  { tri: '需人工', label: '需人工' },
  { tri: '不修', label: '不修' },
  { tri: '等信息', label: '等信息' },
];

/** 空态判定：候选、暂存候选与待分诊都为空 = 「没有待分诊的事项，一切在轨」。 */
export function inboxHealthy(agg: Pick<InboxAggregate, 'candidates' | 'submitted' | 'triage'>): boolean {
  return agg.candidates.length === 0 && agg.submitted.length === 0 && agg.triage.length === 0;
}

// ---------------------------------------------------------------- 扫描基线与「仓库已变」黄条（P4）

/** 影响候选有效性的图结构事件种类（P4「基于哪次扫描生成」与「仓库已变」黄条的判定集）：
 *  scan（重新扫描）/ struct（重锚等结构确认）/ feature（功能增删改）/ flow（流程边变更）。
 *  task/pit/memory 等伴随层事件不改变功能图，不进判定。 */
export const GRAPH_EVENT_KINDS: string[] = ['scan', 'struct', 'feature', 'flow'];

/** 时刻的卡面短格式（`2026-11-10 22:00`，去秒与时区——卡内一行，悬停见完整 RFC3339）。 */
function shortWhen(at: string): string {
  return at.slice(0, 16).replace('T', ' ');
}

/** 「基于哪次扫描生成」：候选时刻之前（含）最后一条 scan 事件 → 白话行。
 *  没有任何 scan 记录 → null（卡面显示「生成时没有扫描记录」——如实，不臆断）。 */
export function scanBaselineLine(candidateAt: string, events: ArchEvent[]): string | null {
  let hit: ArchEvent | null = null;
  for (const e of events) {
    if (e.kind !== 'scan') continue;
    if (e.at <= candidateAt) hit = e;
  }
  return hit ? `基于 ${shortWhen(hit.at)} 的扫描生成（${hit.sum}）` : null;
}

/** 「仓库已变」黄条素材（复用冲突预警的机制与呈现语言：生成后的确定性比对，不自动丢弃）：
 *  候选时刻之后存在图结构事件（GRAPH_EVENT_KINDS）→ 返回第一条（sum 做黄条说明）。
 *  无 → null（候选与仓库一致，不出黄条）。 */
export function repoChangedSince(candidateAt: string, events: ArchEvent[]): ArchEvent | null {
  for (const e of events) {
    if (GRAPH_EVENT_KINDS.includes(e.kind) && e.at > candidateAt) return e;
  }
  return null;
}

/** spec 类候选（需求包）的「采纳后会发生什么」汇总行（纠正后数值如实）：
 *  「采纳后会发生什么：新建 1 份需求 · 2 条验收条目（覆盖 F1、F3）· 2 个任务」。 */
export function whatHappensSpecLine(
  specCount: number,
  acceptance: { feature: string }[],
  taskCount: number,
): string {
  const feats: string[] = [];
  for (const a of acceptance) {
    const f = a.feature.trim();
    if (f && !feats.includes(f)) feats.push(f);
  }
  const parts: string[] = [];
  if (specCount) parts.push(`新建 ${specCount} 份需求`);
  if (acceptance.length) parts.push(`${acceptance.length} 条验收条目${feats.length ? `（覆盖 ${feats.join('、')}）` : ''}`);
  if (taskCount) parts.push(`${taskCount} 个任务`);
  return parts.length ? `采纳后会发生什么：${parts.join(' · ')}` : '采纳后会发生什么：这份起草包四件都是空的，采纳不会写入任何数据。';
}

/** conflict 候选（冲突预警）的「采纳后会发生什么」汇总行：采纳 = 复检该功能——
 *  通过后基准前移，改动都可比对新基准；无 ≥2 份新改动即归零（D27 判据原话白话化）。 */
export function whatHappensConflictLine(featureId: string, featureName: string): string {
  const label = featureName ? `${featureId} ${featureName}` : featureId;
  return `采纳后会发生什么：复检「${label}」——通过后体检基准前移，改动可比对新基准；没有新改动预警即消。`;
}
