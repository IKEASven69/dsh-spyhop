/** ui/src/dup.ts 纯函数单测（0.2.0 P4 防重复明示：黄条匹配逻辑正反例 + 白话句式逐字）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUP_GROUP_LABEL, dupLabel, dupMountFeatureIds, dupPhrases, dupWarnFor, dupWarnText, dupWarns,
  specTouchesFeature, specUnfinished, taskOpen, taskTouchesFeature, type DupSpec, type DupTask,
} from './dup.ts';

const task = (over: Partial<DupTask>): DupTask => ({
  id: 't1', title: '任务甲', stage: '实现中', tri: '可派发', planned: [], actual: [], ...over,
});
const spec = (over: Partial<DupSpec>): DupSpec => ({
  id: 's1', title: '需求甲', status: '草稿', mounts: [], ...over,
});

// ---- 三个判定原语 ----

test('任务在办 = 未归档（已归档不算进行中）', () => {
  assert.equal(taskOpen(task({ stage: '未开工' })), true);
  assert.equal(taskOpen(task({ stage: '实现中' })), true);
  assert.equal(taskOpen(task({ stage: '待验收' })), true);
  assert.equal(taskOpen(task({ stage: '已归档' })), false);
});

test('需求未完成：status 含「完成」二字 = 已完成，其余（含空串）都算未完成', () => {
  assert.equal(specUnfinished(spec({ status: '草稿' })), true);
  assert.equal(specUnfinished(spec({ status: '评审中' })), true);
  assert.equal(specUnfinished(spec({ status: '' })), true);
  assert.equal(specUnfinished(spec({ status: '已完成' })), false);
  assert.equal(specUnfinished(spec({ status: '2026-11-26 完成' })), false);
});

test('任务关联功能：covers 功能段 / planned / actual 任一命中（covers 只取冒号前的功能段）', () => {
  assert.equal(taskTouchesFeature(task({ planned: ['F1'] }), 'F1'), true);
  assert.equal(taskTouchesFeature(task({ planned: ['F1'] }), 'F2'), false);
  assert.equal(taskTouchesFeature(task({ actual: ['F2'] }), 'F2'), true);
  assert.equal(taskTouchesFeature(task({ covers: ['F3:A1'] }), 'F3'), true);
  assert.equal(taskTouchesFeature(task({ covers: ['F3:A1'] }), 'A1'), false, '条目段不是功能 id');
  assert.equal(taskTouchesFeature(task({ covers: ['F3'] }), 'F3'), false, '缺冒号的残缺 covers 不猜');
  assert.equal(taskTouchesFeature(task({}), 'F1'), false, '三处都没提 = 无关');
});

test('需求关联功能：mounts 归一（feature: 前缀与裸 id 都收；dir:/file: 不算功能归属）', () => {
  assert.deepEqual(dupMountFeatureIds(['feature:F1', 'F2', 'file:lib/a.mjs', 'dir:lib', 'feature:F1']), ['F1', 'F2']);
  assert.equal(specTouchesFeature(spec({ mounts: ['feature:F1'] }), 'F1'), true);
  assert.equal(specTouchesFeature(spec({ mounts: ['F1'] }), 'F1'), true);
  assert.equal(specTouchesFeature(spec({ mounts: ['file:lib/a.mjs'] }), 'F1'), false);
});

test('白话显示号：t3→T3、s2→R2；不认识的 id 原样', () => {
  assert.equal(dupLabel('t3'), 'T3');
  assert.equal(dupLabel('T12'), 'T12');
  assert.equal(dupLabel('s2'), 'R2');
  assert.equal(dupLabel('spec:9'), 'spec:9');
});

// ---- dupWarnFor：单功能正反例 ----

test('无重复不出黄条：命中但全归档 / 全完成 / 全不相关都返回 null', () => {
  assert.equal(dupWarnFor('F1', '采集', [task({ stage: '已归档', planned: ['F1'] })], []), null);
  assert.equal(dupWarnFor('F1', '采集', [], [spec({ status: '已完成', mounts: ['feature:F1'] })]), null);
  assert.equal(dupWarnFor('F1', '采集', [task({ planned: ['F2'] })], [spec({ mounts: ['feature:F2'] })]), null);
});

test('有重复出黄条：任务在前需求在后，白话句式逐字（示例句）', () => {
  const w = dupWarnFor('F1', '采集调度',
    [task({ id: 't3', title: '修复去重', stage: '实现中', planned: ['F1'] })],
    [spec({ id: 's2', title: '支持断点续采', status: '评审中', mounts: ['feature:F1'] })]);
  assert.ok(w);
  assert.equal(dupWarnText(w!), '注意：功能「采集调度」已有进行中任务 T3『修复去重』和需求 R2『支持断点续采』，点名字查看');
});

test('多任务同组：名词只带一次，「、」分隔、「和」收尾', () => {
  const w = dupWarnFor('F3', '月文件台账',
    [task({ id: 't1', title: '分诊阈值热更新', stage: '实现中', planned: ['F3'] }),
     task({ id: 't6', title: '台账 schema v2', stage: '未开工', planned: ['F3'] })],
    [spec({ id: 's1', title: '微博断供兜底需求', status: '评审中', mounts: ['feature:F3'] })]);
  assert.ok(w);
  assert.equal(dupWarnText(w!),
    '注意：功能「月文件台账」已有进行中任务 T1『分诊阈值热更新』、T6『台账 schema v2』和需求 R1『微博断供兜底需求』，点名字查看');
});

test('分诊「不修」的任务单列一组（不算进行中，如实报「已判不修」）', () => {
  const w = dupWarnFor('F4', 'Obsidian 镜像',
    [task({ id: 't3', title: '镜像增量同步', stage: '未开工', planned: ['F4'] }),
     task({ id: 't7', title: '旧版 junction 巡检脚本清理', stage: '未开工', tri: '不修', planned: ['F4'] })], []);
  assert.ok(w);
  assert.deepEqual(dupPhrases(w!).map((p) => p.text),
    ['进行中任务 T3『镜像增量同步』', '已判不修的任务 T7『旧版 junction 巡检脚本清理』']);
  assert.equal(dupWarnText(w!),
    '注意：功能「Obsidian 镜像」已有进行中任务 T3『镜像增量同步』和已判不修的任务 T7『旧版 junction 巡检脚本清理』，点名字查看');
});

test('任务编辑面板排除自己：自己不报自己（别的照报）', () => {
  const tasks = [
    task({ id: 't5', title: '采集器并发重构', stage: '设计中', planned: ['F1'] }),
    task({ id: 't9', title: '另一个', stage: '实现中', planned: ['F1'] }),
  ];
  const self = dupWarnFor('F1', '采集', tasks, [], 't5');
  assert.ok(self);
  assert.deepEqual(self!.items.map((i) => i.id), ['t9'], 't5 被排除、t9 照报');
  const none = dupWarnFor('F1', '采集', [task({ id: 't5', planned: ['F1'] })], [], 't5');
  assert.equal(none, null, '只剩自己 → 无重复不出黄条');
});

test('条目白话与悬停标注：任务给分诊与阶段、需求给状态', () => {
  const w = dupWarnFor('F1', '采集',
    [task({ id: 't3', title: '修复去重', stage: '设计中', tri: '需人工', covers: ['F1:A1'] })],
    [spec({ id: 's2', title: '断点续采', status: '评审中', mounts: ['F1'] })]);
  assert.ok(w);
  assert.deepEqual(w!.items.map((i) => i.note), [
    '分诊：需人工 · 阶段：设计中——点开任务详情',
    '状态：评审中——点开需求阅读页',
  ]);
  assert.deepEqual(dupPhrases(w!).map((p) => p.text), ['进行中任务 T3『修复去重』', '需求 R2『断点续采』']);
});

// ---- dupWarns：多功能顺序与去重 ----

test('dupWarns：保持输入顺序、无重复的功能不出条、重复功能项只算一次', () => {
  const tasks = [task({ id: 't5', title: '采集器并发重构', stage: '设计中', planned: ['F1'] })];
  const specs = [spec({ id: 's1', title: '微博断供兜底需求', status: '评审中', mounts: ['feature:F1', 'feature:F3'] })];
  const out = dupWarns([
    { id: 'F3', name: '月文件台账' },
    { id: 'F5', name: '发布 / 通知' },
    { id: 'F1', name: 'watchlist 采集' },
    { id: 'F1', name: 'watchlist 采集' },
  ], tasks, specs);
  assert.deepEqual(out.map((w) => w.feature), ['F3', 'F1'], 'F5 无重复不出；F1 去重只算一次');
  assert.deepEqual(out.map((w) => w.items.map((i) => i.id)), [['s1'], ['t5', 's1']]);
  assert.equal(dupWarnText(out[1]!), '注意：功能「watchlist 采集」已有进行中任务 T5『采集器并发重构』和需求 R1『微博断供兜底需求』，点名字查看');
});

test('组名白话逐字', () => {
  assert.deepEqual(DUP_GROUP_LABEL, { task: '进行中任务', 'task-ignored': '已判不修的任务', spec: '需求' });
});
