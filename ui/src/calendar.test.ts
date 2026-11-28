/** 回放日历纯函数单测（0.1.0 P6 日历时间线）：月网格、日切密度、日切时刻、逐日步进、
 *  当日事件清单。时区不敏感：夹具一律用本地 Date 构造，期望值按本地日历日写死。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dayAt, dayCounts, dayEvents, dayKey, dayKeyOf, densityLevel, isFutureDay, monthCells,
  monthLabel, shiftDay, shiftMonth, todayKey, WEEKDAYS, dayRowParts,
} from './calendar.ts';
import type { ArchEvent } from './model/types.ts';

/** 本地时刻 → RFC 3339（本地时区偏移形如 +08:00；同一输入得到同一断言素材）。 */
function localRfc3339(y: number, m: number, d: number, hh: number, mm: number, ss = 0): string {
  const dt = new Date(y, m - 1, d, hh, mm, ss);
  const off = -dt.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${y}-${pad(m)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

const ev = (at: string, sum: string, kind = 'feature'): ArchEvent => ({ at, kind, actor: '你', sum });

test('monthCells：2026-11 周一开头补齐 42 格、跨月格 inMonth=false、11-01 落在周日位', () => {
  const cells = monthCells(2026, 11);
  assert.equal(cells.length, 42);
  // 2026-11-01 是周日：周一开头的网格里它落第 7 格（下标 6），前 6 格是 10 月补齐格。
  assert.equal(cells[6]!.iso, '2026-11-01');
  assert.equal(cells[6]!.day, 1);
  for (let i = 0; i < 6; i++) assert.equal(cells[i]!.inMonth, false, `补齐格 ${i} 不属目标月`);
  assert.equal(cells[0]!.iso, '2026-10-26', '回退到所在周的周一');
  // 目标月 30 天全在列，且 11-30 是最后一个 inMonth 格。
  const inMonth = cells.filter((c) => c.inMonth);
  assert.equal(inMonth.length, 30);
  assert.equal(inMonth[0]!.iso, '2026-11-01');
  assert.equal(inMonth.at(-1)!.iso, '2026-11-30');
  // 尾部补齐格进 12 月。
  assert.equal(cells.at(-1)!.iso, '2026-12-06');
  assert.equal(cells.at(-1)!.inMonth, false);
});

test('dayKey/dayKeyOf：本地日切；解析失败 = null（不硬造归属）', () => {
  // 23:04+08:00 的本地日就是当天（本机时区构造，dayKeyOf 往返一致）。
  const ms = new Date(2026, 10, 9, 23, 4, 47).getTime();
  assert.equal(dayKeyOf(ms), '2026-11-09');
  assert.equal(dayKey(localRfc3339(2026, 11, 9, 23, 4, 47)), '2026-11-09');
  assert.equal(dayKey('时间未知'), null);
  assert.equal(dayKey(''), null);
});

test('dayCounts：按本地日计数；解析不了的条目不计（密度标记数据源）', () => {
  const counts = dayCounts([
    ev(localRfc3339(2026, 11, 10, 21, 31), 'a'),
    ev(localRfc3339(2026, 11, 10, 22, 0), 'b'),
    ev(localRfc3339(2026, 11, 9, 23, 4), 'c'),
    ev('时间未知', 'd'),
  ]);
  assert.equal(counts.get('2026-11-10'), 2);
  assert.equal(counts.get('2026-11-09'), 1);
  assert.equal(counts.size, 2, '无法解析的时刻不进任何一天');
  assert.deepEqual(dayCounts([]), new Map());
});

test('densityLevel：0 不出档、1–2 低、3–5 中、6+ 高（边界全走一遍）', () => {
  assert.equal(densityLevel(0), 0);
  assert.equal(densityLevel(1), 1);
  assert.equal(densityLevel(2), 1);
  assert.equal(densityLevel(3), 2);
  assert.equal(densityLevel(5), 2);
  assert.equal(densityLevel(6), 3);
  assert.equal(densityLevel(30), 3);
});

test('dayEvents：只留该本地日、时间升序、同刻按原序稳定；他日与不可解析剔除', () => {
  const rows = dayEvents([
    ev(localRfc3339(2026, 11, 13, 21, 30), '晚的'),
    ev(localRfc3339(2026, 11, 13, 9, 0), '早A'),
    ev(localRfc3339(2026, 11, 12, 10, 0), '前一天'),
    ev(localRfc3339(2026, 11, 13, 9, 2), '早B'),
    ev('时间未知', '未知'),
  ], '2026-11-13');
  assert.deepEqual(rows.map((r) => r.sum), ['早A', '早B', '晚的'], '升序 + 他日/未知剔除');
  // 同刻稳定序：两条同一秒，按输入原序。
  const tie = dayEvents([
    ev(localRfc3339(2026, 11, 13, 9, 0, 5), '先写'),
    ev(localRfc3339(2026, 11, 13, 9, 0, 5), '后写'),
  ], '2026-11-13');
  assert.deepEqual(tie.map((r) => r.sum), ['先写', '后写']);
});

test('dayAt：该日本地 23:59:59 的 RFC 3339 带时区偏移（喂 GET /api/replay 的 at）', () => {
  const at = dayAt('2026-11-13');
  assert.match(at!, /2026-11-13T23:59:59[+-]\d{2}:\d{2}$/);
  // 往返：解析回来 = 本地当日 23:59:59。
  assert.equal(dayKey(at!), '2026-11-13');
  assert.equal(new Date(Date.parse(at!)).getHours(), 23);
  assert.equal(new Date(Date.parse(at!)).getMinutes(), 59);
  assert.equal(new Date(Date.parse(at!)).getSeconds(), 59);
  // 非法 iso = null（不造时刻）。
  assert.equal(dayAt('2026-13-40'), null);
  assert.equal(dayAt('垃圾'), null);
});

test('shiftDay：逐日步进跨月跨年归一（10-31+1 → 11-01；03-01-1 → 02-28；闰年 02-28+1 → 02-29）', () => {
  assert.equal(shiftDay('2026-10-31', 1), '2026-11-01');
  assert.equal(shiftDay('2026-11-01', -1), '2026-10-31');
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28', '2026 平年');
  assert.equal(shiftDay('2028-02-28', 1), '2028-02-29', '2028 闰年');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('垃圾', 1), null);
});

test('shiftMonth / monthLabel / WEEKDAYS：月导航跨年归一（2026-12+1 → 2027-01）', () => {
  assert.deepEqual(shiftMonth(2026, 11, -1), { y: 2026, m: 10 });
  assert.deepEqual(shiftMonth(2026, 12, 1), { y: 2027, m: 1 });
  assert.deepEqual(shiftMonth(2026, 1, -1), { y: 2025, m: 12 });
  assert.equal(monthLabel(2026, 11), '2026年11月');
  assert.deepEqual([...WEEKDAYS], ['一', '二', '三', '四', '五', '六', '日']);
});

test('todayKey / isFutureDay：未来日禁选、今天可选、过去可选（基准=nowMs 注入不碰墙钟）', () => {
  const now = new Date(2026, 10, 22, 15, 0).getTime();
  assert.equal(todayKey(now), '2026-11-22');
  assert.equal(isFutureDay('2026-11-23', now), true);
  assert.equal(isFutureDay('2026-11-22', now), false, '今天可选');
  assert.equal(isFutureDay('2026-11-21', now), false);
  assert.equal(isFutureDay('2027-01-01', now), true);
});

test('dayRowParts：本地 HH:mm + 类型白话名 + 摘要兜底（解析失败回退 —:—）', () => {
  const p = dayRowParts(ev(localRfc3339(2026, 11, 13, 21, 30), '体检失败「分诊漏斗」', 'check'));
  assert.equal(p.clock, '21:30');
  assert.equal(p.kind, '体检');
  assert.equal(p.sum, '体检失败「分诊漏斗」');
  const bad = dayRowParts(ev('时间未知', ''));
  assert.equal(bad.clock, '—:—');
  assert.equal(bad.sum, '（无摘要）');
});
