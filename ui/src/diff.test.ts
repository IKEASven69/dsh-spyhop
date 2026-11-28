/** diff.ts 纯函数（改动影响入口：端点响应→亮灯映射、提交范围表单校验）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffEmpty, diffRangeReady, diffRefValid, diffWaveMap } from './diff.ts';
import type { DiffAffectedResult } from './model/types.ts';

const res = (over: Partial<DiffAffectedResult>): DiffAffectedResult => ({
  project: 'P', mode: 'worktree', range: null, changed: [], changed_offgraph: [],
  rescan: false, head: null, affected: [], features: [], ...over,
});

test('diffRefValid：与内核 valid_ref 同口径——拒空串/前导 -/空白/控制字符/超长', () => {
  assert.equal(diffRefValid('HEAD'), true);
  assert.equal(diffRefValid('main'), true);
  assert.equal(diffRefValid('abc123'), true);
  assert.equal(diffRefValid(''), false);
  assert.equal(diffRefValid('-M'), false);
  assert.equal(diffRefValid('--output=/tmp/evil'), false);
  assert.equal(diffRefValid('a b'), false);
  assert.equal(diffRefValid('a\tb'), false);
  assert.equal(diffRefValid('a\nb'), false);
  assert.equal(diffRefValid('x'.repeat(257)), false);
});

test('diffRangeReady：from/to 双双合法且不同才可分析（自比恒空集，不发请求）', () => {
  assert.equal(diffRangeReady('abc', 'def'), true);
  assert.equal(diffRangeReady('abc', 'abc'), false);
  assert.equal(diffRangeReady('abc', ''), false);
  assert.equal(diffRangeReady('', 'def'), false);
  assert.equal(diffRangeReady('ab c', 'def'), false);
});

test('diffEmpty：改动集为空 = 无改动（空集而非错误的契约口径）', () => {
  assert.equal(diffEmpty(res({})), true);
  assert.equal(diffEmpty(res({ changed: ['a.ts'] })), false);
});

test('diffWaveMap：改动集本体 0 层、下游按端点层数、不覆盖同卡已有值', () => {
  const wave = diffWaveMap('p1', res({
    changed: ['src/core/engine.ts', 'src/core/ghost.ts'],
    affected: [{ path: 'src/app/main.ts', hop: 1 }, { path: 'src/app/view.ts', hop: 2 }],
  }));
  assert.deepEqual(
    [...wave.entries()].sort(),
    [
      ['p1|file:src/app/main.ts', 1],
      ['p1|file:src/app/view.ts', 2],
      ['p1|file:src/core/engine.ts', 0],
      ['p1|file:src/core/ghost.ts', 0], // 图外文件也进映射，由 applyWave 按卡过滤（无卡不亮）
    ],
  );
  // 空响应 → 空 wave（清除语义由调用方传 null 表达）。
  assert.equal(diffWaveMap('p1', res({})).size, 0);
});

// ---------------------------------------------------------------- P7 改动窗口与写前快照对照

import {
  beforeStructObjects, createdInWindow, DIFF_WINDOW_SLACK_MS, earliestWindowRefs,
  parseMdFields, pickWindowBatches,
} from './diff.ts';
import { emptyStructObjects } from './minigraph.ts';
import type { ArchEvent, HistoryBatch } from './model/types.ts';

const batch = (id: string, at: string, paths: string[], op = 'task/update'): HistoryBatch => ({
  id, at, op,
  files: paths.map((path) => ({ path, deleted_now: false })),
});
const ev = (at: string, kind: string, sum: string, refs: Record<string, unknown> = {}): ArchEvent =>
  ({ at, kind, actor: 'agent', sum, refs });

test('pickWindowBatches：时钟容差只认领取动作自己的写前快照（op=task/claim）；其余事件前的写不收；无起点=空窗口', () => {
  const batches = [
    batch('b4', '2026-11-26T10:00:31Z', ['.archmap/tasks/t1.md']),
    batch('b3', '2026-11-26T10:00:28Z', ['.archmap/tasks/t1.md'], 'task/claim'),
    batch('b2', '2026-11-26T10:00:28Z', ['.archmap/features.json']),
    batch('b1', '2026-11-26T10:00:25Z', ['.archmap/tasks/t5.md'], 'task/claim'),
    batch('b0', '2026-11-25T08:00:00Z', ['.archmap/tasks/t9.md']),
  ];
  // 起点 10:00:30：b3（领取批次，容差内）收进；b2 同刻但不是领取动作（领取前的准备写）不收；
  // b1 差 5s 出容差、b0 前一天，都不收。
  assert.deepEqual(pickWindowBatches(batches, '2026-11-26T10:00:30Z').map((b) => b.id), ['b4', 'b3']);
  // 终点封口：窗口 [11-25 07:00, 11-26 09:30] 只收 b0。
  assert.deepEqual(pickWindowBatches(batches, '2026-11-25T07:00:00Z', '2026-11-26T09:30:00Z').map((b) => b.id), ['b0']);
  // 找不到起点（null）→ 空窗口（不猜）。
  assert.deepEqual(pickWindowBatches(batches, null), []);
  void DIFF_WINDOW_SLACK_MS;
});

test('earliestWindowRefs：每路径取窗口内最早一批（它的写前快照=改动前内容），按路径字典序', () => {
  const refs = earliestWindowRefs([
    batch('b3', '2026-11-26T10:00:02Z', ['.archmap/tasks/t1.md']),
    batch('b2', '2026-11-26T10:00:00Z', ['.archmap/tasks/t1.md', '.archmap/features.json']),
    batch('b4', '2026-11-26T10:00:03Z', ['.archmap/features.json']),
  ]);
  assert.deepEqual(refs, [
    { id: 'b2', at: '2026-11-26T10:00:00Z', path: '.archmap/features.json' },
    { id: 'b2', at: '2026-11-26T10:00:00Z', path: '.archmap/tasks/t1.md' },
  ]);
});

test('parseMdFields：frontmatter 单行标量与 [a, b] 列表；非 frontmatter 文本回空表', () => {
  const f = parseMdFields(['---', 'id: t5', 'title: 采集器并发重构', 'planned: [F1, F3]', 'files: []', '---', '正文'].join('\n'));
  assert.equal(f.id?.[0], 't5');
  assert.equal(f.title?.[0], '采集器并发重构');
  assert.deepEqual(f.planned, ['F1', 'F3']);
  assert.deepEqual(f.files, []);
  assert.deepEqual(parseMdFields('没有 frontmatter'), {});
});

test('createdInWindow：创建/记录事件落在窗口内才判新建；个人记忆跳过；窗口外不算', () => {
  const events = [
    ev('2026-11-26T09:59:00Z', 'task', '创建任务「新活」', { task: 't9' }),
    ev('2026-11-26T10:00:10Z', 'spec', '创建需求「新需求」', { spec: 's9' }),
    ev('2026-11-26T10:00:11Z', 'memory', '记录项目知识「新知识」', { memory: 'm9' }),
    ev('2026-11-26T10:00:12Z', 'memory', '记录个人记忆「新画像」', { memory: 'm1', scope: 'personal' }),
    ev('2026-11-26T10:00:13Z', 'task', '更新任务「旧活」', { task: 't1' }),
  ];
  const created = createdInWindow(events, '2026-11-26T10:00:00Z');
  assert.deepEqual(created.task, [], '创建事件在窗口前（9:59）不判新建；更新事件不算创建');
  assert.deepEqual(created.spec, ['s9']);
  assert.deepEqual(created.memory, ['m9'], '个人记忆不进项目结构');
});

test('beforeStructObjects：窗口快照逐路径回卷 + 窗口内新建剔除 + 删除对象留在改动前 + 坏快照跳过', () => {
  const current = emptyStructObjects();
  current.tasks = [{ id: 't1', title: '新稿', planned: ['F2'], actual: [], files: ['lib/a.mjs'] }];
  current.features = [{ id: 'F1', name: '采集', files: ['lib/a.mjs'] }];
  current.flowEdges = [{ from: 'F1', to: 'F2' }];
  const snapshots = [
    {
      path: '.archmap/tasks/t1.md',
      content: ['---', 'id: t1', 'title: 旧稿', 'planned: [F1]', 'actual: []', 'files: []', '---', ''].join('\n'),
    },
    {
      path: '.archmap/tasks/t9.md',
      content: ['---', 'id: t9', 'title: 已删的活', 'planned: [F1]', 'actual: []', 'files: []', '---', ''].join('\n'),
    },
    { path: '.archmap/features.json', content: '{"version":0,"features":[{"id":"F1","name":"采集","files":[]}]}' },
    { path: '.archmap/tasks/bad.md', content: '---\nid: bad\nbroken' }, // 坏形态：跳过不猜
    { path: '.archmap/features.json.bad', content: '{oops' },
  ];
  const before = beforeStructObjects(current, snapshots, {
    task: ['t8'], spec: [], pit: [], memory: [], feature: [],
  });
  // 快照回卷：t1 回到旧稿（planned F1、无文件）。
  const t1 = before.tasks.find((x) => x.id === 't1')!;
  assert.deepEqual(t1.planned, ['F1']);
  assert.deepEqual(t1.files, []);
  // 删除对象（t9 只在快照里）留在改动前。
  assert.ok(before.tasks.some((x) => x.id === 't9'));
  // 窗口内新建（t8 在 created）不进改动前——即使当前态没有它也不该出现。
  assert.ok(!before.tasks.some((x) => x.id === 't8'));
  // features.json 快照回卷：F1 挂 0 文件、流程边回空。
  assert.deepEqual(before.features[0]!.files, []);
  assert.deepEqual(before.flowEdges, []);
});
