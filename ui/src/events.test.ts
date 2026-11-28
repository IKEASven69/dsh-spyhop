/** ui/src/events.ts 纯函数单测（0.2.0 P6 事件推送：帧解析 / 续读游标 / 降级判定 / 假流等价）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArchEvent } from './model/types.ts';
import {
  createSseConsumer, formatSseFrame, frameEvent, openPollEventStream, resumeSince,
  streamAfterFailure, streamAfterOpen, takeSseFrames, POLL_FALLBACK_MS, STREAM_MAX_FAILURES,
} from './events.ts';

const ev = (over: Partial<ArchEvent> = {}): ArchEvent => ({
  at: '2026-11-26T10:00:00Z', kind: 'progress', actor: 'agent', sum: '正在改雷达去重逻辑',
  refs: { task: 't1', files: ['lib/radar.mjs'] }, ...over,
});

// ---- takeSseFrames / frameEvent：帧解析正反例 ----

test('帧解析：id+data 块出帧，注释块（心跳）与只有 id 的块不出帧', () => {
  const { frames, rest } = takeSseFrames('id: 3\ndata: {"at":"t","kind":"progress","actor":"a","sum":"s"}\n\n: ping\n\nid: 4\n\nid: 5\ndata: {"at":"t2","kind":"task","actor":"a","sum":"s2"}\n\n');
  assert.equal(rest, '');
  assert.equal(frames.length, 2);
  assert.equal(frames[0].id, 3);
  assert.equal(frames[0].data, '{"at":"t","kind":"progress","actor":"a","sum":"s"}');
  assert.equal(frames[1].id, 5);
});

test('帧解析：不完整的块留在 rest（跨块拼接后能续上）', () => {
  const first = takeSseFrames('id: 1\ndata: {"at":"t","kind":"scan","actor":"a","sum":"半');
  assert.equal(first.frames.length, 0);
  assert.equal(first.rest, 'id: 1\ndata: {"at":"t","kind":"scan","actor":"a","sum":"半');
  const second = takeSseFrames(first.rest + '截"}\n\nid: 2\ndata: {"at":"t","kind":"scan","actor":"a","sum":"二"}\n\n');
  assert.equal(second.frames.length, 2);
  assert.equal(second.frames[0].id, 1);
  assert.equal(JSON.parse(second.frames[0].data).sum, '半截');
  assert.equal(second.frames[1].id, 2);
});

test('帧解析：多行 data 按换行拼接；id 非数字出 null（消费侧不收）', () => {
  const { frames } = takeSseFrames('data: 第一行\ndata: 第二行\n\ndata: 无 id 帧\n\nid: x\ndata: 坏 id 帧\n\n');
  assert.equal(frames.length, 3);
  assert.equal(frames[0].id, null);
  assert.equal(frames[0].data, '第一行\n第二行');
  assert.equal(frames[1].id, null);
  assert.equal(frames[2].id, null, 'id 不是数字 → null');
  assert.equal(frames[2].data, '坏 id 帧');
});

test('帧解析：CRLF 行尾同口径（\\r\\n\\r\\n 分块）', () => {
  const { frames, rest } = takeSseFrames('id: 1\r\ndata: {"at":"t","kind":"scan","actor":"a","sum":"s"}\r\n\r\n');
  assert.equal(rest, '');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].id, 1);
});

test('事件形状：合法 JSON 出事件；坏 JSON / 缺字段 / 非对象返回 null（丢帧不崩）', () => {
  assert.deepEqual(frameEvent({ id: 1, data: JSON.stringify(ev()) }), ev());
  assert.equal(frameEvent({ id: 1, data: '不是 json' }), null);
  assert.equal(frameEvent({ id: 1, data: '{"kind":"scan"}' }), null);
  assert.equal(frameEvent({ id: 1, data: '[1,2]' }), null);
  const noRefs = frameEvent({ id: 1, data: '{"at":"t","kind":"scan","actor":"a","sum":"s"}' });
  assert.deepEqual(noRefs, { at: 't', kind: 'scan', actor: 'a', sum: 's' });
});

// ---- resumeSince：断线续读游标 ----

test('续读游标：since 与上次 id 取大者（不漏优先，重推按 id 去重）', () => {
  assert.equal(resumeSince(0, null), 0);
  assert.equal(resumeSince(5, null), 5);
  assert.equal(resumeSince(2, 7), 7);
  assert.equal(resumeSince(9, 7), 9);
  assert.equal(resumeSince(0, 3), 3);
});

// ---- streamAfterFailure / streamAfterOpen：降级判定 ----

test('降级判定：瞬断累计 3 次放弃；契约错误（permanent）立即降级；开流清零失败计数', () => {
  let h = { failures: 0, degraded: false };
  h = streamAfterFailure(h, false);
  assert.deepEqual(h, { failures: 1, degraded: false }, '第 1 次瞬断不降级');
  h = streamAfterFailure(h, false);
  assert.equal(h.degraded, false);
  h = streamAfterFailure(h, false);
  assert.equal(h.degraded, true, `累计 ${STREAM_MAX_FAILURES} 次瞬断降级`);
  // permanent：一次即降级。
  assert.equal(streamAfterFailure({ failures: 0, degraded: false }, true).degraded, true);
  // 开流成功清零（已降级的不复活——降级是会话内终态）。
  assert.deepEqual(streamAfterOpen({ failures: 2, degraded: false }), { failures: 0, degraded: false });
  assert.deepEqual(streamAfterOpen({ failures: 2, degraded: true }), { failures: 0, degraded: true });
});

// ---- formatSseFrame + createSseConsumer：mock 假流与真流同一套解析（等价） ----

test('假流等价：格式化帧喂进消费器 = 事件原样产出；坏 id 帧被丢弃', () => {
  const seen: { id: number; ev: ArchEvent }[] = [];
  const c = createSseConsumer((id, e) => seen.push({ id, ev: e }));
  c.push(formatSseFrame(1, ev({ sum: '第一条' })));
  c.push(formatSseFrame(2, ev({ sum: '第二条' })).slice(0, 10)); // 半截帧
  assert.equal(seen.length, 1, '半截帧不产出');
  c.push(formatSseFrame(2, ev({ sum: '第二条' })).slice(10)); // 补完
  assert.equal(seen.length, 2);
  assert.deepEqual(seen.map((s) => s.id), [1, 2]);
  assert.equal(seen[1].ev.sum, '第二条');
  c.push('id: x\ndata: ' + JSON.stringify(ev()) + '\n\n');
  assert.equal(seen.length, 2, 'id 非数字的帧被丢弃（游标不被带偏）');
  c.push('id: 3\ndata: 坏 json\n\n');
  assert.equal(seen.length, 2, '坏 JSON 帧被丢弃');
});

// ---- openPollEventStream：降级轮询兜底按游标补读 ----

test('轮询兜底：按游标补读（id = since + 序），total 推进游标；close 停表', async () => {
  const pages = [
    { events: [ev({ sum: '一' }), ev({ sum: '二' })], total: 2 },
    { events: [ev({ sum: '三' })], total: 3 },
    { events: [], total: 3 },
  ];
  const seen: { id: number; sum: string }[] = [];
  let calls = 0;
  const handle = openPollEventStream(0, async () => pages[calls++] ?? { events: [], total: 3 },
    (id, e) => seen.push({ id, sum: e.sum }), 5);
  await new Promise((r) => setTimeout(r, 60));
  handle.close();
  const after = seen.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, after, 'close 后不再补读');
  assert.deepEqual(seen, [
    { id: 1, sum: '一' }, { id: 2, sum: '二' }, { id: 3, sum: '三' },
  ]);
  assert.equal(POLL_FALLBACK_MS, 3000);
});
