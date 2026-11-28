/** ui/src/heat.ts 纯函数单测（0.2.0 P4 画布活动热度：时间窗聚合正反例 + 悬浮清单白话）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArchEvent } from './model/types.ts';
import {
  HEAT_ACTIONS_MAX, HEAT_WINDOW_DAYS, eventTouchesFeature, featureHeat, heatActionLine,
  heatBadgeText, heatTimeText, heatTitle,
} from './heat.ts';

const ev = (over: Partial<ArchEvent>): ArchEvent => ({
  at: '2026-11-24T10:00:00+08:00', kind: 'feature', actor: '你', sum: '更新功能', ...over,
});
const NOW = Date.parse('2026-11-26T12:00:00+08:00');

// ---- eventTouchesFeature ----

test('命中口径：refs.feature 命中功能 id / refs.file 命中挂载文件；都不中不计', () => {
  const files = new Set(['lib/radar.mjs', 'lib/ledger.mjs']);
  assert.equal(eventTouchesFeature(ev({ refs: { feature: 'F1' } }), 'F1', files), true);
  assert.equal(eventTouchesFeature(ev({ refs: { feature: 'F1' } }), 'F2', files), false);
  assert.equal(eventTouchesFeature(ev({ refs: { file: 'lib/radar.mjs' } }), 'F1', files), true);
  assert.equal(eventTouchesFeature(ev({ refs: { file: 'lib/radar.mjs' } }), 'F2', new Set()), false, '别的功能的文件不算');
  assert.equal(eventTouchesFeature(ev({ refs: { file: 'file:lib/ledger.mjs' } }), 'F1', files), true, 'file: 前缀容忍');
  assert.equal(eventTouchesFeature(ev({ refs: { task: 't5' } }), 'F1', files), false, '只挂任务不挂功能/文件不算');
  assert.equal(eventTouchesFeature(ev({}), 'F1', files), false, '无 refs 不算');
});

// ---- featureHeat：时间窗与聚合 ----

test('时间窗：窗口内计、窗口外不计（N=7 常量、可调参数）', () => {
  assert.equal(HEAT_WINDOW_DAYS, 7);
  const feats = [{ id: 'F1', files: ['lib/a.mjs'] }];
  const events = [
    ev({ at: '2026-11-26T11:00:00+08:00', refs: { feature: 'F1' }, sum: '今天动的' }),
    ev({ at: '2026-11-20T00:00:00+08:00', refs: { feature: 'F1' }, sum: '刚好在窗内' }),
    ev({ at: '2026-11-18T23:00:00+08:00', refs: { feature: 'F1' }, sum: '窗外不动' }),
  ];
  const m = featureHeat(events, feats, NOW);
  assert.equal(m.get('F1')!.count, 2);
  const m3 = featureHeat(events, feats, NOW, 3);
  assert.equal(m3.get('F1')!.count, 1, '窗口天数可调：3 天只留今天那条');
});

test('聚合正例：refs.feature 与 refs.file 两路命中合并计数，最近在前', () => {
  const feats = [{ id: 'F1', files: ['lib/a.mjs', 'lib/b.mjs'] }, { id: 'F2', files: ['lib/c.mjs'] }];
  const events = [
    ev({ at: '2026-11-24T10:00:00+08:00', actor: '你', sum: '早的那条', refs: { feature: 'F1' } }),
    ev({ at: '2026-11-25T09:00:00+08:00', actor: '鲸α', sum: '晚的那条', refs: { file: 'lib/b.mjs' } }),
    ev({ at: '2026-11-25T10:00:00+08:00', actor: '你', sum: '与 F1 无关', refs: { feature: 'F2' } }),
    ev({ at: '2026-11-25T11:00:00+08:00', actor: '你', sum: '两边都提', refs: { feature: 'F1', file: 'lib/c.mjs' } }),
  ];
  const m = featureHeat(events, feats, NOW);
  const f1 = m.get('F1')!;
  assert.equal(f1.count, 3, 'feature 命中 2 + file 命中 1；双 refs 那条只计一次');
  assert.deepEqual(f1.actions.map((a) => a.sum), ['两边都提', '晚的那条', '早的那条'], '最近在前');
  assert.deepEqual(f1.actions.map((a) => a.actor), ['你', '鲸α', '你']);
  const f2 = m.get('F2')!;
  assert.equal(f2.count, 2, 'F2：自己那条 + 双 refs 那条的 file 命中');
});

test('聚合反例：无事件 / 全在窗外 / 时刻读不出来 / 无关功能——都不出条目（无事件不显示）', () => {
  const feats = [{ id: 'F1', files: ['lib/a.mjs'] }, { id: 'F2', files: [] }];
  assert.equal(featureHeat([], feats, NOW).size, 0);
  assert.equal(featureHeat([ev({ at: '2026-11-01T00:00:00+08:00', refs: { feature: 'F1' } })], feats, NOW).size, 0);
  assert.equal(featureHeat([ev({ at: '不是时刻', refs: { feature: 'F1' } })], feats, NOW).size, 0, '读不出时刻不猜不计');
  assert.equal(featureHeat([ev({ refs: { pit: 'p1' } })], feats, NOW).size, 0);
  // 只读项目口径：没有 events 输入就是空结果，绝不抛。
  assert.equal(featureHeat([], [], NOW).size, 0);
});

test('悬浮清单封顶：超 HEAT_ACTIONS_MAX 条只列最近几条、总数照实报', () => {
  const feats = [{ id: 'F1', files: [] }];
  const events = Array.from({ length: 8 }, (_, i) => ev({
    at: new Date(NOW - i * 3_600_000).toISOString(), sum: `第 ${i + 1} 条`, refs: { feature: 'F1' },
  }));
  const h = featureHeat(events, feats, NOW).get('F1')!;
  assert.equal(h.count, 8);
  assert.equal(h.actions.length, HEAT_ACTIONS_MAX);
  assert.deepEqual(h.actions.map((a) => a.sum), ['第 1 条', '第 2 条', '第 3 条', '第 4 条', '第 5 条']);
  assert.equal(HEAT_ACTIONS_MAX, 5);
});

// ---- 白话文案 ----

test('角标与悬浮清单逐字（谁/何时/干了什么）', () => {
  const h = {
    count: 2,
    actions: [
      { at: '2026-11-25T09:30:00+08:00', actor: '鲸α', sum: '领取任务「采集器并发重构」', kind: 'task' },
      { at: '2026-11-24T10:00:00+08:00', actor: '你', sum: '更新功能「watchlist 采集」挂 4 文件', kind: 'feature' },
    ],
  };
  assert.equal(heatBadgeText(h), '最近动过 2 次');
  assert.equal(heatActionLine(h.actions[0]!), '鲸α · 2026-11-25 09:30 · 领取任务「采集器并发重构」');
  assert.equal(heatTitle(h),
    '最近 7 天动过 2 次（最近在前）：\n'
    + '鲸α · 2026-11-25 09:30 · 领取任务「采集器并发重构」\n'
    + '你 · 2026-11-24 10:00 · 更新功能「watchlist 采集」挂 4 文件');
  const more = { count: 8, actions: h.actions };
  assert.equal(heatTitle(more),
    '最近 7 天动过 8 次（最近在前）：\n'
    + '鲸α · 2026-11-25 09:30 · 领取任务「采集器并发重构」\n'
    + '你 · 2026-11-24 10:00 · 更新功能「watchlist 采集」挂 4 文件\n'
    + '（共 8 条，这里只列最近 2 条；完整记录在时间线页）');
});

test('时刻短格式与空署名兜底', () => {
  assert.equal(heatTimeText('2026-11-24T10:05:00+08:00'), '2026-11-24 10:05');
  assert.equal(heatTimeText('不是时刻'), '时间未知');
  assert.equal(heatActionLine({ at: '2026-11-24T10:00:00+08:00', actor: '', sum: '干了活', kind: 'task' }),
    '（未记录） · 2026-11-24 10:00 · 干了活');
});
