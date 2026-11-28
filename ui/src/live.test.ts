/** live.ts 纯函数（0.2.0 P7 直播模式：进度上报流 / 点亮判定 / 收束判定 / 改动窗口锚）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diffWindowStart, isClaimEvent, isSubmitEvent, liveLitFiles, livePhase, progressEntries,
} from './live.ts';
import type { ArchEvent } from './model/types.ts';

const ev = (at: string, kind: string, actor: string, sum: string, refs?: Record<string, unknown>): ArchEvent =>
  ({ at, kind, actor, sum, ...(refs ? { refs } : {}) });

const CLAIM = ev('2026-11-26T10:00:00Z', 'task', '你', '领取任务「采集器并发重构」', { task: 't5' });
const SUBMIT = ev('2026-11-26T10:30:00Z', 'task', '你', '提交待验收「采集器并发重构」', { task: 't5' });
const CREATE = ev('2026-11-20T09:00:00Z', 'task', '你', '创建任务「采集器并发重构」', { task: 't5' });

test('isClaimEvent / isSubmitEvent：摘要前缀 + refs.task 指到本任务才算（别家任务的事件不认）', () => {
  assert.equal(isClaimEvent(CLAIM, 't5'), true);
  assert.equal(isClaimEvent(CLAIM, 't6'), false);
  assert.equal(isClaimEvent(SUBMIT, 't5'), false);
  assert.equal(isSubmitEvent(SUBMIT, 't5'), true);
  assert.equal(isSubmitEvent(ev('2026-11-26T10:31:00Z', 'task', '你', '更新任务「采集器并发重构」', { task: 't5' }), 't5'), false);
});

test('progressEntries：只收本任务的进度上报；refs.files 缺省=空（记录性引用不硬造）', () => {
  const events = [
    CREATE, CLAIM,
    ev('2026-11-26T10:05:00Z', 'progress', 'agent', '去重逻辑改完了', { task: 't5', files: ['lib/radar.mjs'] }),
    ev('2026-11-26T10:06:00Z', 'progress', 'agent', '别人的进度', { task: 't6', files: ['lib/x.mjs'] }),
    ev('2026-11-26T10:07:00Z', 'progress', '小汐', '开始补断言', { task: 't5' }),
  ];
  const entries = progressEntries(events, 't5');
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    at: '2026-11-26T10:05:00Z', actor: 'agent', sum: '去重逻辑改完了', files: ['lib/radar.mjs'],
  });
  assert.deepEqual(entries[1]!.files, []);
  assert.equal(entries[1]!.actor, '小汐');
});

test('liveLitFiles：累计涉及文件顺序去重（先报先亮，逐个点亮按此序）', () => {
  assert.deepEqual(liveLitFiles([
    { at: 'a', actor: 'agent', sum: '1', files: ['lib/b.mjs', 'lib/a.mjs'] },
    { at: 'b', actor: 'agent', sum: '2', files: ['lib/a.mjs', 'lib/c.mjs'] },
    { at: 'c', actor: 'agent', sum: '3', files: [] },
  ]), ['lib/b.mjs', 'lib/a.mjs', 'lib/c.mjs']);
  assert.deepEqual(liveLitFiles([]), []);
});

test('livePhase：没领过=none；领了在实现中=live；提交事件/阶段离开实现中=settled（收束判定口径）', () => {
  const t = { id: 't5', stage: '实现中', agent: '待派发' };
  // 无领取痕迹 → none。
  assert.equal(livePhase([], t), 'none');
  // 现查口径：经办已认领（agent 非待派发）也算领过。
  assert.equal(livePhase([], { ...t, agent: '鲸γ' }), 'live');
  // 领取事件经流到达（缓存未刷也认）→ live。
  assert.equal(livePhase([CLAIM], t), 'live');
  // 提交事件到达 → 收束（即使缓存还挂在实现中）。
  assert.equal(livePhase([CLAIM, SUBMIT], t), 'settled');
  // 现查阶段已离开实现中（待验收/验证中/已归档/人工改出）→ 收束。
  assert.equal(livePhase([CLAIM], { ...t, stage: '待验收' }), 'settled');
  assert.equal(livePhase([CLAIM], { ...t, stage: '已归档', agent: '鲸α' }), 'settled');
  // 只有创建事件（没领过）→ none。
  assert.equal(livePhase([CREATE], t), 'none');
});

test('diffWindowStart：task 模式取本任务最近一条领取事件；退创建事件；都没有=null', () => {
  const events = [
    CREATE,
    ev('2026-11-25T08:00:00Z', 'task', '你', '领取任务「采集器并发重构」', { task: 't5' }),
    ev('2026-11-26T10:00:00Z', 'task', '你', '领取任务「采集器并发重构」', { task: 't5' }),
    ev('2026-11-26T10:00:05Z', 'task', '你', '领取任务「别的活」', { task: 't6' }),
  ];
  assert.equal(diffWindowStart(events, { taskId: 't5' }), '2026-11-26T10:00:00Z', '取最近一条领取（不是别人家的）');
  assert.equal(diffWindowStart(events, { taskId: 't6' }), '2026-11-26T10:00:05Z');
  // 没领过 → 退创建事件。
  assert.equal(diffWindowStart([CREATE], { taskId: 't5' }), '2026-11-20T09:00:00Z');
  // 什么都没有 → null（如实：找不到这次改动的起点记录）。
  assert.equal(diffWindowStart([], { taskId: 't5' }), null);
});

test('diffWindowStart：会话模式（收件箱采收卡）只认候选时刻之前的领取事件', () => {
  const events = [
    ev('2026-11-20T09:00:00Z', 'task', '你', '领取任务「旧活」', { task: 't1' }),
    ev('2026-11-26T10:00:00Z', 'task', '你', '领取任务「新活」', { task: 't5' }),
  ];
  assert.equal(
    diffWindowStart(events, { before: '2026-11-21T00:00:00Z' }),
    '2026-11-20T09:00:00Z',
    '采收候选的时刻之前最近一条领取 = 那轮活的起点',
  );
  assert.equal(diffWindowStart(events, { before: '2026-11-19T00:00:00Z' }), null);
});
