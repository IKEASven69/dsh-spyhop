/** ui/src/ledger.ts 纯函数单测（0.1.0 P5 账本挂节点切片：功能节点四本账拼装口径）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureLedgerDocs, featureLedgerMemories, featureLedgerPits, featureLedgerTasks } from './ledger.ts';
import type { DocEntry } from './model/types.ts';
import type { PitItem } from './pit.ts';
import type { MemoryItem } from './memory.ts';
import type { TaskItem } from './tasks.ts';

const task = (over: Partial<TaskItem>): TaskItem => ({
  id: 't1', title: '任务', type: '实现', stage: '未开工', tri: '可派发', planned: [], actual: [],
  files: [], agent: '待派发', docs: [], body: '', ...over,
});
const doc = (over: Partial<DocEntry>): DocEntry => ({
  path: 'docs/a.md', dir: '', title: '文档', type: '设计', status: '生效', mounts: [], mtime: 0, inferred: false, ...over,
});
const pit = (over: Partial<PitItem>): PitItem => ({
  id: 'p1', title: '坑', state: '未修', mounts: [], src: '', verify: 0, life: '试用', why: '', how: '', vcmd: null, body: '', ...over,
});
const mem = (over: Partial<MemoryItem>): MemoryItem => ({
  id: 'm1', title: '记忆', kind: '项目策略', sub: '', why: '', how: '', life: '已确认', auth: '用户', inj: '按需',
  mounts: [], src: '', verify: 0, vcmd: null, ver: 1, prev: null, was: null, body: '', ...over,
});

// ---- 任务账：planned/actual/covers 三来源并集 ----

test('任务账：planned/actual/covers 三来源并集，how 如实标注且去重保序', () => {
  const tasks = [
    task({ id: 't1', planned: ['F1'] }),
    task({ id: 't2', actual: ['F1'] }),
    task({ id: 't3', covers: ['F1:A1', 'F2:A1'] }),
    task({ id: 't4', planned: ['F1'], actual: ['F1'], covers: ['F1:A2'] }),
    task({ id: 't5', planned: ['F9'], covers: ['F9:A1'] }),
    task({ id: 't6' }),
  ];
  const rows = featureLedgerTasks('F1', tasks);
  assert.deepEqual(rows.map((r) => r.t.id), ['t1', 't2', 't3', 't4'], '按 id 稳定排序，无关任务不进账');
  assert.deepEqual(rows[0]!.how, ['planned']);
  assert.deepEqual(rows[1]!.how, ['actual']);
  assert.deepEqual(rows[2]!.how, ['covers'], 'covers 按功能前缀匹配（F1:A1 收、F2:A1 不收）');
  assert.deepEqual(rows[3]!.how, ['planned', 'actual', 'covers'], '多来源并存按固定序');
});

test('任务账：covers 前缀匹配不误伤同尾功能（F1: 不匹配 F11:）', () => {
  const rows = featureLedgerTasks('F1', [task({ id: 't1', covers: ['F11:A1', 'F1:A2'] })]);
  assert.deepEqual(rows.map((r) => r.t.id), ['t1']);
  assert.deepEqual(rows[0]!.how, ['covers']);
});

// ---- 文档/坑账：mountBucket 归一（裸 id 与 feature: 前缀同桶）----

test('文档账：mounts 归一收裸 id 与 feature: 前缀，dir:/file: 不算，按路径排序', () => {
  const rows = featureLedgerDocs('F2', [
    doc({ path: 'docs/b.md', mounts: ['F2'] }),
    doc({ path: 'docs/a.md', mounts: ['feature:F2'] }),
    doc({ path: 'docs/c.md', mounts: ['dir:lib'] }),
    doc({ path: 'docs/d.md', mounts: ['file:lib/x.ts'] }),
    doc({ path: 'docs/e.md', mounts: [] }),
  ]);
  assert.deepEqual(rows.map((d) => d.path), ['docs/a.md', 'docs/b.md'], '裸 id 归入 feature 桶 + 路径字典序');
});

test('坑账：归一同桶 + sortPits 排序（未修置顶 → 验证次数降序 → id）', () => {
  const rows = featureLedgerPits('F1', [
    pit({ id: 'p1', state: '已修', mounts: ['feature:F1'], verify: 5 }),
    pit({ id: 'p2', state: '未修', mounts: ['F1'] }),
    pit({ id: 'p3', state: '未修', mounts: ['dir:lib'] }),
    pit({ id: 'p4', state: '已绕过', mounts: ['feature:F1'], verify: 2 }),
  ]);
  assert.deepEqual(rows.map((p) => p.id), ['p2', 'p4', 'p1'], '未修置顶 → 已绕过 → 已修');
});

// ---- 决策记忆账：项目层挂载 + 遗忘态不进账 ----

test('记忆账：挂载归一收全；遗忘态（已作废软删）不进账；按 id 排序', () => {
  const rows = featureLedgerMemories('F1', [
    mem({ id: 'm2', mounts: ['feature:F1'] }),
    mem({ id: 'm1', mounts: ['F1', 'file:a.ts'] }),
    mem({ id: 'm3', mounts: ['feature:F1'], life: '已作废', was: '已确认' }),
    mem({ id: 'm4', mounts: ['dir:lib'] }),
  ]);
  assert.deepEqual(rows.map((m) => m.id), ['m1', 'm2'], '遗忘态不进账（与记忆页默认列表同口径），id 字典序');
});
