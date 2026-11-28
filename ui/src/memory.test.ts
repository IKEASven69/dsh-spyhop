/** memory.ts 纯函数单测（M2 第 3 轮）：缺字段兜底归一 / 遗忘态 / 两层分组 / 筛选与 chips。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterMemories, INITIAL_MEMORY_FILTER, isForgotten, lifeTone, memoryAuthBuckets, memoryFilterChips,
  memoryKindBuckets, memoryMountLabel, memoryOf, memoryRows, MEMORY_KIND_DEFAULT, MEMORY_LIFE_DEFAULT,
  type MemoryItem, type MemoryRow,
} from './memory.ts';

const m = (over: Partial<MemoryItem>): MemoryItem => memoryOf({ id: 'm1', title: '甲', ...over });

test('memoryOf：缺字段按协议缺省兜底，白名单外手编值归位缺省', () => {
  const bare = memoryOf({});
  assert.equal(bare.kind, MEMORY_KIND_DEFAULT);
  assert.equal(bare.life, MEMORY_LIFE_DEFAULT);
  assert.equal(bare.auth, '用户');
  assert.equal(bare.inj, '按需');
  assert.equal(bare.verify, 0);
  assert.equal(bare.ver, 1);
  assert.equal(bare.was, null);
  assert.equal(bare.mounts.length, 0);
  // 白名单外归位（引擎读侧原样透传，展示层归位才能进筛选）。
  const odd = memoryOf({ kind: '自创类', life: '神秘', auth: '机器人', inj: '永不', ver: 0, verify: -3 });
  assert.equal(odd.kind, MEMORY_KIND_DEFAULT);
  assert.equal(odd.life, MEMORY_LIFE_DEFAULT);
  assert.equal(odd.auth, '用户');
  assert.equal(odd.inj, '按需');
  assert.equal(odd.ver, 1);
  assert.equal(odd.verify, 0);
});

test('isForgotten / lifeTone：遗忘态识别与徽章三档色', () => {
  assert.equal(isForgotten(m({ life: '已作废' })), true);
  assert.equal(isForgotten(m({ life: '试用' })), false);
  assert.equal(lifeTone('试用'), 'warn');
  assert.equal(lifeTone('已确认'), 'ok');
  assert.equal(lifeTone('已强制'), 'ok');
  assert.equal(lifeTone('已替代'), 'dim');
  assert.equal(lifeTone('已作废'), 'dim');
});

test('memoryRows：个人层在前、层内按标题字典序（码点序）；项目分组保持装载序', () => {
  const personal = [m({ id: 'p2', title: 'b 后记' }), m({ id: 'p1', title: 'a 前记' })];
  const rows = memoryRows(personal, [
    { projectId: 'whale', memories: [m({ id: 'w1', title: 'c 台账' })] },
    { projectId: 'hippo', memories: [m({ id: 'h1', title: 'd 镜像' })] },
  ]);
  assert.deepEqual(rows.map((r) => r.memory.id), ['p1', 'p2', 'w1', 'h1']);
  assert.deepEqual(rows.map((r) => r.scope), ['personal', 'personal', 'project', 'project']);
  assert.deepEqual(rows.map((r) => r.projectId), ['', '', 'whale', 'hippo']);
});

test('memoryKindBuckets / memoryAuthBuckets：类别与权威分桶计数', () => {
  const rows: MemoryRow[] = [
    { scope: 'project', projectId: 'w', memory: m({ id: 'a', kind: '项目策略', auth: '用户' }) },
    { scope: 'project', projectId: 'w', memory: m({ id: 'b', kind: '项目策略', auth: '仓库' }) },
    { scope: 'personal', projectId: '', memory: m({ id: 'c', kind: '画像', auth: 'AI 推断' }) },
  ];
  assert.deepEqual(memoryKindBuckets(rows), [
    { value: '项目策略', count: 2 },
    { value: '画像', count: 1 },
  ]);
  assert.equal(memoryAuthBuckets(rows).find((b) => b.value === '用户')?.count, 1);
  assert.equal(memoryAuthBuckets(rows).find((b) => b.value === '仓库')?.count, 1);
  assert.equal(memoryAuthBuckets(rows).find((b) => b.value === 'AI 推断')?.count, 1);
});

test('filterMemories：层 / 类别 / 全文 / 已遗忘开关逐层过滤，默认隐藏软删', () => {
  const rows: MemoryRow[] = [
    { scope: 'personal', projectId: '', memory: m({ id: 'a', title: '中文沟通', kind: '画像', life: '已确认' }) },
    { scope: 'project', projectId: 'w', memory: m({ id: 'b', title: '台账是唯一上游', kind: '项目模型', life: '试用' }) },
    { scope: 'project', projectId: 'w', memory: m({ id: 'c', title: '旧结论', why: '已经不成立', life: '已作废', was: '试用' }) },
  ];
  const f = { ...INITIAL_MEMORY_FILTER };
  // 默认隐藏已遗忘（软删不进列表）。
  assert.deepEqual(filterMemories(rows, f).map((r) => r.memory.id), ['a', 'b']);
  // 层过滤。
  assert.deepEqual(filterMemories(rows, { ...f, scope: 'personal' }).map((r) => r.memory.id), ['a']);
  // 类别过滤。
  assert.deepEqual(filterMemories(rows, { ...f, kind: '项目模型' }).map((r) => r.memory.id), ['b']);
  // 全文搜索（命中 why）。
  assert.deepEqual(filterMemories(rows, { ...f, q: '不成立' }).map((r) => r.memory.id), []);
  assert.deepEqual(filterMemories(rows, { ...f, q: '台账' }).map((r) => r.memory.id), ['b']);
  // 已遗忘桶：只看软删条目（正常条目不进）。
  assert.deepEqual(filterMemories(rows, { ...f, showForgotten: true }).map((r) => r.memory.id), ['c']);
});

test('memoryFilterChips：层 / 类别 / 搜索词各一条', () => {
  assert.deepEqual(memoryFilterChips({ ...INITIAL_MEMORY_FILTER }), []);
  assert.deepEqual(
    memoryFilterChips({ scope: 'personal', kind: '画像', q: '中文', showForgotten: false }).map((c) => c.label),
    ['个人记忆 ×', '画像 ×', '搜索：中文 ×'],
  );
  assert.deepEqual(
    memoryFilterChips({ scope: 'project', kind: null, q: '  ', showForgotten: false }).map((c) => c.label),
    ['项目知识 ×'],
  );
});

test('memoryMountLabel：feature 翻功能名、dir/file 给路径、未知前缀原样', () => {
  assert.equal(memoryMountLabel('feature:F1', () => '夜班自动化'), '夜班自动化');
  assert.equal(memoryMountLabel('dir:ops', (id) => id), '目录 ops');
  assert.equal(memoryMountLabel('dir:', (id) => id), '目录 （项目根）');
  assert.equal(memoryMountLabel('file:lib/a.mjs', (id) => id), 'lib/a.mjs');
  assert.equal(memoryMountLabel('F6', (id) => id), 'F6', '裸功能 id 原样');
});
