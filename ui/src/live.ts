/**
 * live.ts —— 直播模式的纯函数（0.2.0 P7，REQUIREMENTS §六⑥「画布实时亮灯(正在改+波及面)」收口）：
 * 任务被领取后的实时施工可视——progress 事件（P6 kind=progress，refs.task/refs.files）逐条到达，
 * 涉及文件逐个点亮 + 侧栏进度上报流；提交后直播收束为完成态。全部判定确定性、无 DOM。
 *
 * 分工：判定与数据整理在这里（node --test 正反例）；弹窗接线、点亮动效与侧栏渲染在 app.ts；
 * 进度事件本身来自 P6 事件流（SSE / mock 假流 / 降级轮询——同一条事件总线）。
 *
 * 口径（收束判定，钉死）：
 * - 直播可用（可开直播）= 任务被 claim 过：事件流里有「领取任务」事件（refs.task=本任务）
 *   或现查经办已认领（agent 非「待派发」且非空）。
 * - 直播进行中 = 已领取、还在「实现中」、且没有提交事件。
 * - 收束（完成态）= 提交事件到达（sum 以「提交」开头、refs.task=本任务）或现查阶段已离开
 *   「实现中」（待验收/验证中/已归档/人工改出施工窗口都算收尾）。
 * - 无 progress 事件 = 如实「该任务没有实时上报」，不装空。
 */
import type { ArchEvent } from './model/types.ts';

/** 一条进度上报（侧栏条目）：一句状态 + 改了哪些文件 + 时刻 + 署名。 */
export interface ProgressEntry {
  at: string;
  actor: string;
  sum: string;
  files: string[];
}

function refTask(ev: ArchEvent): string | null {
  const t = ev.refs?.['task'];
  return typeof t === 'string' && t ? t : null;
}

function refFiles(ev: ArchEvent): string[] {
  const f = ev.refs?.['files'];
  return Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string' && !!x) : [];
}

/** 领取事件（白话口径：摘要以「领取」开头、指到本任务）。 */
export function isClaimEvent(ev: ArchEvent, taskId: string): boolean {
  return ev.kind === 'task' && ev.sum.startsWith('领取') && refTask(ev) === taskId;
}

/** 提交事件（摘要以「提交」开头、指到本任务）——直播收束的事件侧信号。 */
export function isSubmitEvent(ev: ArchEvent, taskId: string): boolean {
  return ev.kind === 'task' && ev.sum.startsWith('提交') && refTask(ev) === taskId;
}

/** 本任务的进度上报流（按事件顺序；refs.files 记录性引用——空/缺省 = 这条没报文件）。 */
export function progressEntries(events: ArchEvent[], taskId: string): ProgressEntry[] {
  const out: ProgressEntry[] = [];
  for (const ev of events) {
    if (ev.kind !== 'progress' || refTask(ev) !== taskId) continue;
    out.push({ at: ev.at, actor: ev.actor, sum: ev.sum, files: refFiles(ev) });
  }
  return out;
}

/** 点亮判定：上报流累计涉及的文件（顺序去重——先报先亮，逐个点亮按此序）。 */
export function liveLitFiles(entries: ProgressEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    for (const f of e.files) if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** 直播三态：none = 还没被领取（不开直播）/ live = 施工中（实时点亮）/ settled = 已收束（完成态）。 */
export type LivePhase = 'none' | 'live' | 'settled';

export function livePhase(events: ArchEvent[], task: { id: string; stage: string; agent: string }): LivePhase {
  const claimed = events.some((e) => isClaimEvent(e, task.id))
    || (!!task.agent.trim() && task.agent !== '待派发');
  if (!claimed) return 'none';
  if (events.some((e) => isSubmitEvent(e, task.id))) return 'settled';
  return task.stage === '实现中' ? 'live' : 'settled';
}

/**
 * 「这次改动」的起点（Diff 区域图窗口锚）：
 * - task 模式：本任务最近一条「领取任务」事件的时刻（= 这单活施工窗口起点）；没有领取记录
 *   退到「创建任务」事件；都没有 → null（如实：找不到这次改动的起点记录）。
 * - 会话模式（收件箱采收卡 = 一轮活的收尾）：时刻不晚于 `before` 的最近一条「领取任务」事件；
 *   同样退到创建事件。
 */
export function diffWindowStart(events: ArchEvent[], opts: { taskId?: string; before?: string } = {}): string | null {
  const beforeMs = opts.before ? Date.parse(opts.before) : Number.POSITIVE_INFINITY;
  let claim: string | null = null;
  let create: string | null = null;
  for (const ev of events) {
    if (ev.kind !== 'task') continue;
    if (opts.taskId && refTask(ev) !== opts.taskId) continue;
    const t = Date.parse(ev.at);
    if (Number.isFinite(t) && t > beforeMs) continue;
    if (ev.sum.startsWith('领取')) claim = ev.at;
    else if (ev.sum.startsWith('创建')) create = ev.at;
  }
  return claim ?? create;
}
