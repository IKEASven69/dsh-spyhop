/** timeline.ts 纯函数单测（M2 第 3 轮）：里程碑口径 / 泳道两种模式 / 时间范围与今天高亮 / ⌖ 目标。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  eventCanvasTarget, eventClock, eventKindLabel, eventRefObject, filterTimeline, firstTodayIndex,
  INITIAL_TIMELINE_FILTER, isMilestone, isToday, laneGroups, laneKeyOf, timelineLanes,
  type TimelineFilterState, type TimelineRow,
} from './timeline.ts';
import type { ArchEvent } from './model/types.ts';

/** 固定「今天」= 2026-11-14 12:00 本地时区（测试锚点，不依赖运行时刻）。 */
const NOW = new Date(2026, 10, 14, 12, 0, 0).getTime();
const DAY = 86_400_000;
const at = (offsetDays: number, hour = 9) => {
  const d = new Date(NOW + offsetDays * DAY);
  d.setHours(hour, 5, 0, 0);
  return d.toISOString();
};

const ev = (kind: string, atStr: string, sum = '', refs?: Record<string, unknown>): ArchEvent =>
  ({ at: atStr, kind, actor: '你', sum, ...(refs ? { refs } : {}) });

const row = (projectId: string, projectName: string, event: ArchEvent, seq: number): TimelineRow =>
  ({ projectId, projectName, seq, event });

const rows: TimelineRow[] = [
  row('w', 'whale', ev('scan', at(-40), '全量扫描'), 0),
  row('w', 'whale', ev('feature', at(-3), '创建功能「甲」', { feature: 'F1' }), 1),
  row('w', 'whale', ev('pit', at(-1), '记录坑「热重载」', { pit: 'p1' }), 2),
  row('h', 'hippo', ev('layout', at(0, 8), '保存画布布局'), 3),
  row('h', 'hippo', ev('memory', at(0, 11), '记录项目知识「乙」', { memory: 'm1' }), 4),
  row('w', 'whale', ev('scan', '不是合法时间', '坏时间戳'), 5),
];

test('isMilestone：对象级动作入列，过程事件不入列', () => {
  for (const kind of ['feature', 'task', 'pit', 'memory', 'reanchor']) {
    assert.equal(isMilestone(ev(kind, at(0))), true, kind);
  }
  for (const kind of ['scan', 'layout', 'source', 'workspace', 'struct', '未知种类']) {
    assert.equal(isMilestone(ev(kind, at(0))), false, kind);
  }
});

test('filterTimeline：时间范围裁剪、坏时间戳条目在「全部」下保留且沉底', () => {
  const f: TimelineFilterState = { ...INITIAL_TIMELINE_FILTER };
  const all = filterTimeline(rows, f, NOW);
  assert.equal(all.length, 6, '全部范围不裁剪');
  assert.equal(all.at(-1)?.event.kind, 'scan', '坏时间戳沉底');
  const week = filterTimeline(rows, { ...f, range: '7d' }, NOW);
  assert.deepEqual(week.map((r) => r.seq), [1, 2, 3, 4], '7 天窗口裁掉 40 天前的扫描');
  const msOnly = filterTimeline(rows, { ...f, milestoneOnly: true }, NOW);
  assert.deepEqual(msOnly.map((r) => r.seq), [1, 2, 4], '只看里程碑');
  // 升序（今天条目在最后两行——按时刻排）。
  const times = week.map((r) => Date.parse(r.event.at));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('laneKeyOf / timelineLanes / laneGroups：按项目与按事件类型两种模式', () => {
  const f: TimelineFilterState = { ...INITIAL_TIMELINE_FILTER };
  const shown = filterTimeline(rows, f, NOW);
  assert.deepEqual(timelineLanes(shown, 'project'), [
    { key: 'w', label: 'whale', count: 4 },
    { key: 'h', label: 'hippo', count: 2 },
  ]);
  assert.deepEqual(timelineLanes(shown, 'kind').map((l) => l.label), ['扫描', '功能', '坑', '布局', '记忆']);
  const kindGroups = laneGroups(shown, 'kind');
  assert.equal(kindGroups.find((g) => g.key === 'pit')?.rows.length, 1);
  assert.equal(laneKeyOf(shown[0], 'kind'), 'scan');
});

test('firstTodayIndex / isToday：泳道内首个今天条目（本地日历日）', () => {
  const f: TimelineFilterState = { ...INITIAL_TIMELINE_FILTER };
  const shown = filterTimeline(rows, f, NOW);
  const todayLane = laneGroups(shown, 'project').find((g) => g.key === 'h')!;
  assert.equal(firstTodayIndex(todayLane.rows, NOW), 0, 'hippo 两条都是今天');
  const whaleLane = laneGroups(shown, 'project').find((g) => g.key === 'w')!;
  assert.equal(firstTodayIndex(whaleLane.rows, NOW), -1, 'whale 没有今天条目');
  const noon = new Date(2026, 10, 14, 23, 59).getTime();
  const midnight = new Date(2026, 10, 14, 0, 0).getTime();
  assert.equal(isToday(noon, NOW), true);
  assert.equal(isToday(midnight, NOW), true);
  assert.equal(isToday(NOW + DAY, NOW), false);
});

test('eventClock / eventKindLabel：跨年补年份、未知 kind 原样透传', () => {
  const e = ev('scan', at(-400), '去年');
  assert.match(eventClock(e, NOW), /^2025-/, '跨年条目补年份');
  const thisYear = ev('scan', at(-1));
  assert.doesNotMatch(eventClock(thisYear, NOW), /^\d{4}-/, '同年不补年份（MM-DD HH:mm）');
  assert.equal(eventKindLabel('scan'), '扫描');
  assert.equal(eventKindLabel('pit'), '坑');
  assert.equal(eventKindLabel('never-heard'), 'never-heard');
});

test('eventCanvasTarget / eventRefObject：refs 里的功能/文件可 ⌖，对象引用取首个', () => {
  assert.equal(eventCanvasTarget(ev('feature', at(0), '', { feature: 'F1' })), 'feature:F1');
  assert.equal(eventCanvasTarget(ev('layout', at(0), '', { file: 'lib/a.mjs' })), 'file:lib/a.mjs');
  assert.equal(eventCanvasTarget(ev('scan', at(0), '', { commit: 'abc' })), null);
  assert.equal(eventCanvasTarget(ev('pit', at(0), '', {})), null);
  assert.deepEqual(eventRefObject(ev('pit', at(0), '', { pit: 'p1' })), { label: '坑', id: 'p1' });
  assert.deepEqual(eventRefObject(ev('task', at(0), '', { task: 't2' })), { label: '任务', id: 't2' });
  assert.equal(eventRefObject(ev('scan', at(0), '', {})), null);
});
