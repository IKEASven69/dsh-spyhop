/**
 * 时间线页的纯函数（M2 第 3 轮，PLAN M2-R7；对照原型 v0.6 :1920 时间线 + :449 事件图例）：
 * 数据源 = GET /api/events 契约端点（events.jsonl 只追加事件流，只读项目恒空——协议口径）。
 * 泳道两种模式（按项目 / 按事件类型）、里程碑标记（对象级动作）、「今天」高亮、
 * 时间范围筛选。筛选状态独立于画布图层（原型 :1920 口径——不读写任何画布状态）。
 */
import type { ArchEvent } from './model/types.ts';

/** 泳道模式：按项目分道（多项目同看）/ 按事件类型分道（单项目看节奏）。 */
export type LaneMode = 'project' | 'kind';

/** 时间范围筛选：全部 / 最近 7 天 / 最近 30 天（按条目时刻与「今天」的差）。 */
export const TIME_RANGES = [
  { key: 'all', label: '全部', days: null },
  { key: '30d', label: '最近 30 天', days: 30 },
  { key: '7d', label: '最近 7 天', days: 7 },
] as const;
export type TimeRangeKey = (typeof TIME_RANGES)[number]['key'];

/** 事件类型白话名（图例口径；未知 kind 原样透传——events 读取容忍将来新增种类）。
 *  `waive`（M3 R1a 第 13 个 kind）与 `spec`（M3 R1b 第 14 个）白话名随 R4 补齐。 */
const KIND_LABELS: Record<string, string> = {
  scan: '扫描',
  feature: '功能',
  layout: '布局',
  source: '来源绑定',
  reanchor: '布局修复',
  struct: '结构',
  workspace: '工作区',
  task: '任务',
  pit: '坑',
  memory: '记忆',
  inbox: '收件箱',
  check: '体检',
  waive: '豁免',
  spec: '需求',
  /** agent 干活进度上报（0.2.0 P6，kind 16）。 */
  progress: '进度',
};

export function eventKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

/**
 * 里程碑口径（确定性：对象级动作才入列——改变项目结构或对象状态的动作；
 * scan/layout/source/workspace 是过程事件不作里程碑）。check（体检结论，M2 第 5 轮）
 * 是对象级结论动作，入列；waive（红灯签字放行，M3 R1a D33——同样是对象级结论动作）随
 * R4 入列（只加不改）。
 * 对齐原型 :449 图例「✚ 创建 · ✓ 验证 · ⚑ 坑 · ✦ 记忆 · ▣ 归档」的对象动作语义。
 */
export const MILESTONE_KINDS: ReadonlySet<string> = new Set(['feature', 'task', 'pit', 'memory', 'reanchor', 'check', 'waive']);

export function isMilestone(ev: ArchEvent): boolean {
  return MILESTONE_KINDS.has(ev.kind);
}

/** 泳道里的一行：事件 + 所属项目（项目名在 kind 泳道里仍显示，用来区分来源）。 */
export interface TimelineRow {
  /** 项目 id（GET /api/events 的会话 key）。 */
  projectId: string;
  projectName: string;
  /** 全文件序号（稳定排序用；events 端点文件序 = 时间序）。 */
  seq: number;
  event: ArchEvent;
}

/** RFC 3339 → 毫秒时刻（非法/缺省返回 null，条目按「未知时刻」处理沉底）。 */
export function eventTime(ev: ArchEvent): number | null {
  const t = Date.parse(ev.at);
  return Number.isFinite(t) ? t : null;
}

/** 时刻是否落在「今天」（本地时区日历日比较）。 */
export function isToday(tsMs: number, nowMs: number): boolean {
  const d = new Date(tsMs);
  const n = new Date(nowMs);
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

export interface TimelineFilterState {
  mode: LaneMode;
  range: TimeRangeKey;
  /** 只看里程碑（原型「里程碑 N / 全部 N」口径的开关形态）。 */
  milestoneOnly: boolean;
  /** 泳道过滤（mode=project 时为项目 id，mode=kind 时为事件类型）；null = 全部道。 */
  lane: string | null;
}

export const INITIAL_TIMELINE_FILTER: TimelineFilterState = {
  mode: 'project',
  range: 'all',
  milestoneOnly: false,
  lane: null,
};

/** 主查询：范围 → 只看里程碑 → 泳道过滤；输出按时刻升序（泳道内从上到下 = 从早到晚）。
 *  「全部」范围保留未知时刻的条目（沉底）；给定时间窗口时未知时刻不属于任何窗口，裁掉。 */
export function filterTimeline(rows: TimelineRow[], f: TimelineFilterState, nowMs: number): TimelineRow[] {
  const range = TIME_RANGES.find((r) => r.key === f.range) ?? TIME_RANGES[0];
  const cutoff = range.days === null ? null : nowMs - range.days * 86_400_000;
  return rows
    .filter((r) => {
      if (f.milestoneOnly && !isMilestone(r.event)) return false;
      if (f.lane && laneKeyOf(r, f.mode) !== f.lane) return false;
      if (cutoff !== null) {
        const ts = eventTime(r.event);
        if (ts === null || ts < cutoff) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const ta = eventTime(a.event);
      const tb = eventTime(b.event);
      if (ta === null && tb === null) return a.seq - b.seq;
      if (ta === null) return 1; // 未知时刻沉底
      if (tb === null) return -1;
      return ta - tb || a.seq - b.seq;
    });
}

/** 泳道归组 key（mode=project → 项目 id；mode=kind → 事件类型原值）。 */
export function laneKeyOf(row: TimelineRow, mode: LaneMode): string {
  return mode === 'project' ? row.projectId : row.event.kind;
}

export function laneLabelOf(row: TimelineRow, mode: LaneMode): string {
  return mode === 'project' ? row.projectName : eventKindLabel(row.event.kind);
}

/** 泳道清单（出现顺序 = rows 里首次出现顺序——project 按项目装载序、kind 按事件类型首现序）。 */
export function timelineLanes(rows: TimelineRow[], mode: LaneMode): { key: string; label: string; count: number }[] {
  const seen = new Map<string, { key: string; label: string; count: number }>();
  for (const r of rows) {
    const key = laneKeyOf(r, mode);
    const cur = seen.get(key);
    if (cur) cur.count += 1;
    else seen.set(key, { key, label: laneLabelOf(r, mode), count: 1 });
  }
  return [...seen.values()];
}

/** 泳道视图：按 key 分道，每道内保持 filterTimeline 的升序。 */
export function laneGroups(rows: TimelineRow[], mode: LaneMode): { key: string; label: string; rows: TimelineRow[] }[] {
  const groups = new Map<string, { key: string; label: string; rows: TimelineRow[] }>();
  for (const r of rows) {
    const key = laneKeyOf(r, mode);
    const g = groups.get(key);
    if (g) g.rows.push(r);
    else groups.set(key, { key, label: laneLabelOf(r, mode), rows: [r] });
  }
  return [...groups.values()];
}

/** 「今天」分隔线：范围内第一个今天的条目（升序扫描；没有今天的条目返回 null）。 */
export function firstTodayIndex(rows: TimelineRow[], nowMs: number): number {
  for (let i = 0; i < rows.length; i++) {
    const ts = eventTime(rows[i].event);
    if (ts !== null && isToday(ts, nowMs)) return i;
  }
  return -1;
}

/** 条目时刻展示（MM-DD HH:mm；跨年补年份；未知时刻返回「时间未知」）。 */
export function eventClock(ev: ArchEvent, nowMs: number): string {
  const ts = eventTime(ev);
  if (ts === null) return '时间未知';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const base = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const ny = new Date(nowMs).getFullYear();
  return y === ny ? base : `${y}-${base}`;
}

/** 条目可跳转的画布目标（refs.feature → feature:<id>；refs.file/dir 同名 key；其余 null）。 */
export function eventCanvasTarget(ev: ArchEvent): string | null {
  const refs = (ev.refs ?? {}) as Record<string, unknown>;
  const feature = refs.feature;
  if (typeof feature === 'string' && feature.trim()) return `feature:${feature.trim()}`;
  for (const key of ['file', 'dir']) {
    const v = refs[key];
    if (typeof v === 'string' && v.trim()) return `${key}:${v.trim()}`;
  }
  return null;
}

/** 条目关联的对象 id（详情抽屉展示：功能/任务/坑/记忆等；没有则 null）。 */
export function eventRefObject(ev: ArchEvent): { label: string; id: string } | null {
  const refs = (ev.refs ?? {}) as Record<string, unknown>;
  for (const [key, label] of [['feature', '功能'], ['task', '任务'], ['pit', '坑'], ['memory', '记忆'], ['workspace', '工作区'], ['lib', '来源']] as const) {
    const v = refs[key];
    if (typeof v === 'string' && v.trim()) return { label, id: v.trim() };
  }
  return null;
}
