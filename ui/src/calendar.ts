/**
 * 回放日历的纯函数（0.1.0 P6 日历时间线，PLAN 画布翻转切片）：月网格、日格活动密度、
 * 日切时刻（该日本地 23:59:59 的 RFC 3339，喂给既有 GET /api/replay 的 at）、
 * 逐日步进与当日事件清单。数据源 = 事件缓存（GET /api/events）+ 既有回放链
 * （enterReplay / exitReplay，app 层接线）；全部确定性、无 DOM、零新端点零协议改动。
 *
 * 日界口径：全部按本地时区日历日切分（与时间线页 isToday 同口径）；时刻无法解析的
 * 事件分不到任何一天——密度与当日清单如实不计（内核写出的时刻恒可解析；手编数据
 * 不硬造归属）。
 */
import type { ArchEvent } from './model/types.ts';
import { eventKindLabel } from './timeline.ts';

/** 月网格一格：iso = 本地日历日 YYYY-MM-DD；inMonth = 是否属于目标月（前后补齐格）。 */
export interface CalCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

/** 本地时刻 → YYYY-MM-DD（日切唯一入口，全部日界比较走它）。 */
export function dayKeyOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** RFC 3339 时刻 → 本地日历日；解析失败 = null（分不到任何一天，如实不计）。 */
export function dayKey(at: string): string | null {
  const t = Date.parse(at);
  return Number.isFinite(t) ? dayKeyOf(t) : null;
}

/** 本地 2026-11-10 → Date（本地时区当日 00:00）。iso 合法性按格式 + 数值范围守卫
 *  （JS Date 对月 13 / 日 40 会静默进位——必须回验年月日逐字吻合才算合法日）。 */
function localDay(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(y, mo - 1, d);
  if (Number.isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * 月网格（周一开头，固定 6 行 × 7 列 = 42 格，版式高度稳定）：从目标月 1 日回退到
 * 所在周的周一，顺填 42 格；跨月格 inMonth=false。y = 2026、m = 1..12。
 */
export function monthCells(y: number, m: number): CalCell[] {
  const first = new Date(y, m - 1, 1);
  const back = (first.getDay() + 6) % 7; // 周一=0（getDay 周日=0）
  const start = new Date(y, m - 1, 1 - back);
  const cells: CalCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({ iso: dayKeyOf(d.getTime()), day: d.getDate(), inMonth: d.getMonth() === m - 1 });
  }
  return cells;
}

/** 该日事件数（密度标记数据源；时刻解析不了的条目分不到日，如实不计）。 */
export function dayCounts(events: ArchEvent[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) {
    const k = dayKey(e.at);
    if (!k) continue;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** 密度档位：0 = 无活动（不出标记）；1 = 1–2 条；2 = 3–5 条；3 = 6 条以上。 */
export function densityLevel(n: number): 0 | 1 | 2 | 3 {
  if (n <= 0) return 0;
  if (n <= 2) return 1;
  if (n <= 5) return 2;
  return 3;
}

/** 某个本地日的事件清单（时间升序；同刻按原序稳定；解析不了的时刻不硬造归属）。 */
export function dayEvents(events: ArchEvent[], iso: string): ArchEvent[] {
  return events
    .map((e, i) => ({ e, i, t: Date.parse(e.at) }))
    .filter((x) => Number.isFinite(x.t) && dayKeyOf(x.t) === iso)
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.e);
}

/**
 * 日切回放时刻：该日本地 23:59:59 的 RFC 3339（带本地时区偏移）。回放口径 = 素材
 * `at ≤ t`（内核 latest_le / checks·events 过滤），取当日末秒即「看这一天结束时的状态」；
 * 偏移形如 +08:00（内核 rfc3339_secs 与 mock Date.parse 均接受）。iso 非法 = null。
 */
export function dayAt(iso: string): string | null {
  const d = localDay(iso);
  if (!d) return null;
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
  const off = -end.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  const oh = pad(Math.floor(Math.abs(off) / 60));
  const om = pad(Math.abs(off) % 60);
  return `${dayKeyOf(end.getTime())}T23:59:59${sign}${oh}:${om}`;
}

/** 逐日步进（前后翻日；跨月跨年由 Date 归一）。iso 非法 = null。 */
export function shiftDay(iso: string, delta: number): string | null {
  const d = localDay(iso);
  if (!d) return null;
  return dayKeyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta).getTime());
}

/** 月导航（‹ › 翻月；跨年由 Date 归一）。m 取 1..12，返回归一后的 { y, m }。 */
export function shiftMonth(y: number, m: number, delta: number): { y: number; m: number } {
  const d = new Date(y, m - 1 + delta, 1);
  return { y: d.getFullYear(), m: d.getMonth() + 1 };
}

/** 月标题（面板头）：`2026年11月`。 */
export function monthLabel(y: number, m: number): string {
  return `${y}年${m}月`;
}

/** 周表头（周一开头）：一二三四五六日。 */
export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** 「今天」（本地日历日）——日格高亮与未来日禁选的基准。 */
export function todayKey(nowMs: number): string {
  return dayKeyOf(nowMs);
}

/** 是否晚于今天（未来日没有事件也没有留档，禁选——不造空白回放）。 */
export function isFutureDay(iso: string, nowMs: number): boolean {
  return iso > todayKey(nowMs);
}

/** 当日清单一行：时刻（本地 HH:mm，解析失败回退「—:—」）+ 类型白话名 + 摘要。 */
export function dayRowParts(ev: ArchEvent): { clock: string; kind: string; sum: string } {
  const t = new Date(Date.parse(ev.at));
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    clock: Number.isNaN(t.getTime()) ? '—:—' : `${pad(t.getHours())}:${pad(t.getMinutes())}`,
    kind: eventKindLabel(ev.kind),
    sum: ev.sum || '（无摘要）',
  };
}
