/** 回放纯函数单测（M3 R5a，PLAN §13.2-D26）：选择器选项、定稿表 #7 横幅句、缺口行、
 *  历史事件过滤、回放图/健康徽标装配、写端点只读闸（不发请求的硬保证）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eventAtOrBefore, filterEventsUpTo, gatedTransport, replayBannerHead, replayGraph,
  replayHealthMap, replayNotes, replayOptions, REPLAY_BACK_LABEL,
} from './replay.ts';
import type { ArchEvent, HistoryBatch, ReplayResult } from './model/types.ts';
import type { Transport } from './transport/types.ts';

const batch = (id: string, at: string, op: string): HistoryBatch =>
  ({ id, at, op, files: [{ path: '.archmap/features.json', deleted_now: false }] });

function replayFixture(over: Partial<ReplayResult> = {}): ReplayResult {
  return {
    project: 'D:/proj',
    at: '2026-11-18T12:00:00Z',
    effective_at: '2026-11-18T12:00:00Z',
    batch: '20261118T120000000000Z',
    features: [{ id: 'F1', name: '巡检', files: ['lib/a.ts'], check: 'git --version' }],
    layout: { positions: { 'feature:F1': { x: 1, y: 2 } }, camera: null },
    tasks: [],
    specs: [],
    pits: [],
    memory: [],
    health: [{ feature: 'F1', name: '巡检', state: 'pass', last_at: '2026-11-18T11:00:00Z', last_ok: true, changed: [] }],
    checks: [],
    events: [],
    gaps: [{ scope: 'tasks', code: 'no_material', message: '该时段无留档：任务在所选时刻没有可用快照（对象多为该时刻之后创建或改动），不显示、不猜测补全' }],
    notes: ['画布回放只显示功能层：目录与文件的扫描结果没有历史留档，不猜测补全'],
    ...over,
  };
}

test('replayOptions：批次时刻列表（本地时刻 · 操作白话名，新→旧原序）；空列表 = 无可回放素材', () => {
  const opts = replayOptions([
    batch('20261118T120000000000Z', '2026-11-18T12:00:00Z', 'feature/update'),
    batch('20261118T110000000000Z', '2026-11-18T11:00:00Z', 'task/update'),
    batch('20261118T100000000000Z', '2026-11-18T10:00:00Z', 'unknown-op'),
  ]);
  assert.equal(opts.length, 3);
  assert.equal(opts[0]!.at, '2026-11-18T12:00:00Z');
  assert.match(opts[0]!.label, /更新功能$/);
  assert.match(opts[1]!.label, /更新任务$/);
  // 未知 op 原样透传（读取容忍，opLabel 同款）。
  assert.match(opts[2]!.label, /unknown-op$/);
  // 每项 label 含本地时刻（batchClock 形态 MM-DD HH:mm:ss）。
  for (const o of opts) assert.match(o.label, /\d{2}-\d{2} \d{2}:\d{2}:\d{2} · /);
  assert.deepEqual(replayOptions([]), []);
});

test('横幅句 = 定稿表 #7 整句（<时刻> 代入 effective_at，后半句是按钮文案）', () => {
  const head = replayBannerHead('2026-11-18T12:00:00Z');
  assert.match(head, /^正在查看 .+ 的历史状态（只读）：$/);
  // 拼起来逐字对上定稿表句式：「正在查看 <时刻> 的历史状态（只读）：点此返回当前」。
  assert.match(head + REPLAY_BACK_LABEL, /^正在查看 .+ 的历史状态（只读）：点此返回当前$/);
  assert.equal(REPLAY_BACK_LABEL, '点此返回当前');
});

test('replayNotes：缺口 message 在前、覆盖口径 notes 在后（白话整句原样）', () => {
  const data = replayFixture({
    gaps: [
      { scope: 'tasks', code: 'no_material', message: '该时段无留档：任务…' },
      { scope: 'layout', code: 'no_snapshot', message: '以下对象在所选时刻没有留档快照…：layout.json' },
    ],
    notes: ['画布回放只显示功能层：…', '体检的历史结论按当时的体检记录推导；…'],
  });
  const lines = replayNotes(data);
  assert.equal(lines.length, 4);
  assert.match(lines[0]!, /^该时段无留档/);
  assert.match(lines[1]!, /^以下对象在所选时刻没有留档快照/);
  assert.match(lines[2]!, /^画布回放只显示功能层/);
  assert.match(lines[3]!, /^体检的历史结论/);
});

test('eventAtOrBefore / filterEventsUpTo：at ≤ t 保留、之后剔除、无法解析的时刻保留（不丢素材）', () => {
  const ev = (at: string, sum: string): ArchEvent => ({ at, kind: 'task', actor: '你', sum });
  const events = [
    ev('2026-11-18T09:00:00Z', '早'),
    ev('2026-11-18T12:00:00Z', '恰好'),
    ev('2026-11-18T12:00:01Z', '晚'),
    ev('时间未知', '未知'),
  ];
  const at = '2026-11-18T12:00:00Z';
  assert.equal(eventAtOrBefore(events[0]!, at), true);
  assert.equal(eventAtOrBefore(events[1]!, at), true);
  assert.equal(eventAtOrBefore(events[2]!, at), false);
  assert.equal(eventAtOrBefore(events[3]!, at), true, '无法解析的时刻保留');
  assert.deepEqual(filterEventsUpTo(events, at).map((e) => e.sum), ['早', '恰好', '未知']);
  // at 本身解析不了 → 全保留（不静默清空）。
  assert.equal(filterEventsUpTo(events, '??').length, 4);
});

test('replayGraph：历史 features 装配、mounts 去重建算、代码层恒空（D26 v1 不回放）', () => {
  const g = replayGraph(replayFixture());
  assert.equal(g.layers[0], 'feature');
  assert.equal(g.nodes.length, 0);
  assert.equal(g.edges.length, 0);
  assert.deepEqual(g.mounts, { F1: 1 });
  assert.equal(g.reanchor, false);
  assert.equal(g.head, null);
  // features 为 null（该时刻无留档）→ 空图，不造数据。
  const empty = replayGraph(replayFixture({ features: null }));
  assert.deepEqual(empty.features, []);
  assert.deepEqual(empty.mounts, {});
  // 重复文件去重（buildProjectSpec 缺省口径同源）。
  const dup = replayGraph(replayFixture({
    features: [{ id: 'F1', name: '巡检', files: ['lib/a.ts', 'lib/a.ts', 'lib/b.ts'] }],
  }));
  assert.deepEqual(dup.mounts, { F1: 2 });
});

test('replayHealthMap：feature id → 徽标三件；带豁免摘要透传、无豁免不带键', () => {
  const m = replayHealthMap(replayFixture());
  assert.deepEqual(m.get('F1'), { state: 'pass', last_ok: true });
  const waived = replayHealthMap(replayFixture({
    health: [{
      feature: 'F1', name: '巡检', state: 'waived', last_at: '2026-11-18T11:00:00Z', last_ok: null, changed: [],
      waiver: { at: '2026-11-18T11:00:00Z', by: '张三', reason: '外部依赖临时不可用', acceptance: null },
    }],
  }));
  assert.equal(waived.get('F1')!.state, 'waived');
  assert.deepEqual(waived.get('F1')!.waiver, {
    at: '2026-11-18T11:00:00Z', by: '张三', reason: '外部依赖临时不可用', acceptance: null,
  });
  assert.equal(replayHealthMap(replayFixture({ health: [] })).size, 0);
});

test('gatedTransport：回放中 post 一律拒绝且不触达内层（写端点不发请求）；get 原样透传', async () => {
  const calls: string[] = [];
  const inner: Transport = {
    kind: 'fetch',
    describe: '测试传输',
    get: (p) => {
      calls.push(`GET ${p}`);
      return Promise.resolve({ ok: 'get' });
    },
    post: (p, body) => {
      calls.push(`POST ${p} ${JSON.stringify(body)}`);
      return Promise.resolve({ ok: 'post' });
    },
  };
  const gate = { blocked: false };
  const t = gatedTransport(inner, gate);
  // 未关闸：透传。
  assert.deepEqual(await t.get('/api/replay?x=1'), { ok: 'get' });
  assert.deepEqual(await t.post('/api/layout/save', { a: 1 }), { ok: 'post' });
  assert.deepEqual(calls, ['GET /api/replay?x=1', 'POST /api/layout/save {"a":1}']);
  // 关闸（回放中）：post 拒绝 + 内层一次都没被调（请求根本不出去）。
  gate.blocked = true;
  await assert.rejects(
    () => t.post('/api/feature/delete', { id: 'F1' }),
    (e: unknown) => (e as { code?: string }).code === 'replay_readonly'
      && (e as { status?: number }).status === 403
      && String((e as Error).message).includes('回放中为只读'),
  );
  await t.get('/api/graph?project=x'); // 读端点照常
  assert.deepEqual(calls, [
    'GET /api/replay?x=1', 'POST /api/layout/save {"a":1}', 'GET /api/graph?project=x',
  ], '关闸后零 POST 记录');
  // 开闸恢复。
  gate.blocked = false;
  assert.deepEqual(await t.post('/api/task/update', { id: 't1' }), { ok: 'post' });
  assert.equal(calls.at(-1), 'POST /api/task/update {"id":"t1"}');
  // describe/detail 原样（状态条连接信息不受闸影响）。
  assert.equal(t.describe, '测试传输');
});
