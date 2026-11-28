/** pit.ts 纯函数（坑库三态/归属/来源筛选与排序、卡上挂载坑、D29 解法检索与同类解法）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filterPits, groupPitsByMount, INITIAL_PIT_FILTER, mountBucket, mountHitsScope, mountLabel, pitCountsByFeature,
  pitFilterChips, pitMounts, pitOf, pitsOnCard, pitSources, pitStateCounts, similarSolutions, solvedPits,
  solutionSearch, sortPits, PIT_STATES,
  type PitItem,
} from './pit.ts';

const mk = (over: Partial<PitItem>): PitItem => ({
  id: 'p1', title: '坑', state: '未修', mounts: [], src: '', verify: 0, life: '试用',
  why: '', how: '', vcmd: null, body: '', ...over,
});

const PITS: PitItem[] = [
  mk({ id: 'p3', title: 'pnpm 拒收盘符', state: '已修', mounts: ['feature:F4', 'dir:lib'], src: 'git 记录', verify: 3 }),
  mk({ id: 'p1', title: '热重载建假家', state: '已绕过', mounts: ['feature:F6', 'dir:ops'], src: '会话标记', verify: 2 }),
  mk({ id: 'p4', title: 'radar 重复计数', state: '未修', mounts: ['file:lib/radar.mjs'], src: '', verify: 0 }),
  mk({ id: 'p2', title: '转义串骗过采集', state: '已绕过', mounts: ['F1'], src: '会话标记', verify: 2 }),
];

test('pitOf：缺字段按协议缺省兜底（state=未修 / life=试用 / verify=0），白名单外手编值归位缺省', () => {
  assert.deepEqual(
    pitOf({ id: 'p9', title: '手编' }),
    { id: 'p9', title: '手编', state: '未修', mounts: [], src: '', verify: 0, life: '试用', why: '', how: '', vcmd: null, body: '' },
  );
  assert.equal(pitOf({ state: '手编的三态' }).state, '未修'); // 展示层归一（引擎读侧原样，taskOf 同款）
  assert.equal(pitOf({ life: '任意' }).life, '试用');
  assert.equal(pitOf({ verify: -3 }).verify, 0);
  assert.equal(pitOf({ verify: 2.9 }).verify, 2.9); // 数值透传（内核写侧才取整）
  assert.equal(pitOf({ vcmd: undefined }).vcmd, null);
});

test('pitStateCounts：三态计数（页头 open bugs 口径）', () => {
  assert.deepEqual(pitStateCounts(PITS), { 未修: 1, 已绕过: 2, 已修: 1 });
  assert.deepEqual(pitStateCounts([]), { 未修: 0, 已绕过: 0, 已修: 0 });
  assert.ok(PIT_STATES[0] === '未修', '三态顺序未修最前');
});

test('mountBucket/mountLabel：裸功能 id 归 feature 桶；dir:/file:/feature: 三形态标签', () => {
  assert.equal(mountBucket('F1'), 'feature:F1');
  assert.equal(mountBucket('dir:ops'), 'dir:ops');
  assert.equal(mountBucket('file:lib/radar.mjs'), 'file:lib/radar.mjs');
  assert.equal(mountLabel('dir:ops', (id) => id), '目录 ops');
  assert.equal(mountLabel('dir:', (id) => id), '目录 （项目根）');
  assert.equal(mountLabel('file:lib/radar.mjs', (id) => id), 'lib/radar.mjs');
  assert.equal(mountLabel('feature:F6', () => '夜班自动化'), '夜班自动化');
  assert.equal(mountLabel('F6', () => '夜班自动化'), 'F6'); // 未知前缀原样
});

test('mountHitsScope：「路上的坑」三口径——功能挂载（含裸 id）/文件精确/目录段对齐前缀；不命中的反例', () => {
  // ① feature:<fid> 与裸功能 id 都命中 planned ∪ actual。
  assert.equal(mountHitsScope(['feature:F2'], ['F2', 'F3'], []), true);
  assert.equal(mountHitsScope(['F3'], ['F2', 'F3'], []), true, '裸功能 id（读侧容忍口径）同款命中');
  assert.equal(mountHitsScope(['feature:F9'], ['F2'], []), false, '挂的功能不在作用范围内');
  // ② file:<relpath> 精确命中任务 files。
  assert.equal(mountHitsScope(['file:lib/a.ts'], [], ['lib/a.ts']), true);
  assert.equal(mountHitsScope(['file:lib/a.ts'], [], ['lib/a.tsx', 'lib/sub/a.ts']), false, '精确匹配：前缀相同不算');
  // ③ dir:<relpath> 段对齐前缀（dir:lib 命中 lib/a.ts 不命中 libx/a.ts）；dir: 空内容段 = 项目根命中一切。
  assert.equal(mountHitsScope(['dir:lib'], [], ['lib/a.ts']), true);
  assert.equal(mountHitsScope(['dir:lib'], [], ['libx/a.ts']), false, '段对齐：lib 不命中 libx');
  assert.equal(mountHitsScope(['dir:lib'], [], ['lib']), true, '目录本身算段对齐');
  assert.equal(mountHitsScope(['dir:'], [], ['anything/x.ts']), true, '项目根命中一切');
  assert.equal(mountHitsScope(['dir:'], [], []), true, '项目根对空清单也成立（与演示内核 risk 口径一致）');
  assert.equal(mountHitsScope(['dir:ops'], [], ['lib/a.ts']), false);
  // 组合：多挂载任一命中即可；空挂载 / 空范围不命中；未知前缀原样不命中。
  assert.equal(mountHitsScope(['feature:F9', 'dir:lib'], ['F2'], ['lib/a.ts']), true, '任一挂载命中');
  assert.equal(mountHitsScope([], ['F2'], ['lib/a.ts']), false);
  assert.equal(mountHitsScope(['feature:F2', 'file:lib/a.ts', 'dir:lib'], [], []), false, '范围全空则功能/文件/子目录挂载都不命中（项目根挂载除外，见上）');
  assert.equal(mountHitsScope(['whatever:x'], ['F2'], ['lib/a.ts']), false, '未知前缀不命中');
});

test('pitMounts/pitSources：归属位置与来源分桶计数（挂多桶的坑每桶各计一次）', () => {
  const mounts = pitMounts(PITS);
  assert.deepEqual(mounts, [
    { value: 'feature:F4', count: 1 },
    { value: 'dir:lib', count: 1 },
    { value: 'feature:F6', count: 1 },
    { value: 'dir:ops', count: 1 },
    { value: 'file:lib/radar.mjs', count: 1 },
    { value: 'feature:F1', count: 1 }, // 裸 id p2 归 feature 桶
  ]);
  const srcs = pitSources(PITS);
  assert.deepEqual(srcs, [
    { value: 'git 记录', label: 'git 记录', count: 1 }, // 字典序（码点）
    { value: '会话标记', label: '会话标记', count: 2 },
    { value: '', label: '未记来源', count: 1 }, // 未记来源桶恒最后
  ]);
});

test('sortPits：未修置顶 → 同态验证次数降序 → id；filterPits 三态/归属/来源/全文', () => {
  assert.deepEqual(sortPits(PITS).map((p) => p.id), ['p4', 'p1', 'p2', 'p3']);
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, state: '未修' }).map((p) => p.id), ['p4']);
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, state: '已绕过' }).map((p) => p.id), ['p1', 'p2']);
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, mount: 'feature:F4' }).map((p) => p.id), ['p3']);
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, mount: 'feature:F1' }).map((p) => p.id), ['p2'], '裸 id 挂载命中 feature 桶');
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, src: '' }).map((p) => p.id), ['p4'], '来源空串 = 未记来源桶');
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, q: 'radar' }).map((p) => p.id), ['p4'], '全文命中挂载外的正文/方案字段');
  assert.deepEqual(filterPits(PITS, { ...INITIAL_PIT_FILTER, q: 'radar' }).map((p) => p.id), ['p4']);
  assert.equal(filterPits(PITS, { ...INITIAL_PIT_FILTER }).length, 4);
});

test('pitFilterChips：四类可清除标签（含归属用功能名、未记来源）', () => {
  const nameOf = (id: string) => (id === 'F4' ? 'Obsidian 镜像' : id);
  assert.deepEqual(pitFilterChips({ state: '未修', mount: 'feature:F4', src: '', q: '  ' }, nameOf), [
    { kind: 'state', label: '未修 ×' },
    { kind: 'mount', label: '归属 · Obsidian 镜像 ×', value: 'feature:F4' },
    { kind: 'src', label: '来源 · 未记来源 ×', value: '' },
  ]);
  assert.deepEqual(pitFilterChips({ state: null, mount: null, src: null, q: '盘符' }, nameOf), [
    { kind: 'q', label: '搜索：盘符 ×' },
  ]);
  assert.deepEqual(pitFilterChips(INITIAL_PIT_FILTER), []);
});

test('pitsOnCard：画布卡（节点 key）的挂载坑，未修置顶', () => {
  assert.deepEqual(pitsOnCard(PITS, 'feature:F4').map((p) => p.id), ['p3']);
  assert.deepEqual(pitsOnCard(PITS, 'feature:F1').map((p) => p.id), ['p2'], '裸 id 归 feature 桶');
  assert.deepEqual(pitsOnCard(PITS, 'file:lib/radar.mjs').map((p) => p.id), ['p4']);
  assert.deepEqual(pitsOnCard(PITS, 'dir:lib').map((p) => p.id), ['p3']);
  assert.deepEqual(pitsOnCard(PITS, 'feature:F9'), []);
  // 混合态的目录：未修在前。
  const mixed = [
    mk({ id: 'pa', state: '已修', mounts: ['dir:lib'] }),
    mk({ id: 'pb', state: '未修', mounts: ['dir:lib'] }),
  ];
  assert.deepEqual(pitsOnCard(mixed, 'dir:lib').map((p) => p.id), ['pb', 'pa']);
});

test('pitCountsByFeature：功能卡角标数据（裸 id 计入；未修单列）', () => {
  const counts = pitCountsByFeature(PITS);
  assert.deepEqual(counts.get('F4'), { total: 1, unfixed: 0 });
  assert.deepEqual(counts.get('F6'), { total: 1, unfixed: 0 });
  assert.deepEqual(counts.get('F1'), { total: 1, unfixed: 0 });
  assert.equal(counts.has('F2'), false);
  // 同功能多坑：未修计数分开。
  const multi = [
    mk({ id: 'px', state: '未修', mounts: ['feature:F1'] }),
    mk({ id: 'py', state: '已修', mounts: ['feature:F1'] }),
    mk({ id: 'pz', state: '未修', mounts: ['F1'] }),
  ];
  assert.deepEqual(pitCountsByFeature(multi).get('F1'), { total: 3, unfixed: 2 });
});

/* ---------------- D29 解法模板（M3 R6a）：解法检索 + 同类解法提示 ---------------- */

const SOL: PitItem[] = [
  mk({ id: 's1', title: '热重载建假家', state: '已绕过', mounts: ['feature:F6', 'dir:ops'], verify: 2,
    why: '热重载另建假 profile', how: 'junction 锚定真实 profile 目录' }),
  mk({ id: 's2', title: '转义串骗过采集', state: '已绕过', mounts: ['F1', 'file:lib/watch.mjs'], verify: 2,
    why: '中文被转成转义串', how: '构建固定 UTF-8 输出' }),
  mk({ id: 's3', title: 'pnpm 拒收盘符', state: '已修', mounts: ['feature:F4'], verify: 3,
    why: '绝对盘符路径装不上', how: '链接写相对路径' }),
  mk({ id: 's4', title: 'radar 重复计数', state: '未修', mounts: ['feature:F1'], verify: 0,
    why: '兜底窗口期计两次', how: '初步思路：批次号去重' }), // 未修：how 非空也无解法可荐
  mk({ id: 's5', title: '还没写解法的坑', state: '已绕过', mounts: ['feature:F9'], verify: 1,
    why: '现象记了', how: '   ' }), // how 空白：无解法可荐
  mk({ id: 's6', title: '夜班热重载建假家（复现）', state: '已修', mounts: ['dir:lib'], verify: 1,
    why: '', how: '锚定真实目录' }), // 题名含 s1 全串：title 子串命中素材
];

test('solvedPits：解法候选池 = 已绕过|已修 且 how 非空（未修/空白解法排除），排序同 sortPits', () => {
  assert.deepEqual(solvedPits(SOL).map((p) => p.id), ['s1', 's2', 's3', 's6'], 's4 未修、s5 how 空白均排除');
  assert.deepEqual(solvedPits([]), []);
});

test('solutionSearch：how/why/title 子串命中、大小写不敏感、未命中空、状态过滤反例、确定性', () => {
  assert.deepEqual(solutionSearch(SOL, 'junction').map((p) => p.id), ['s1'], 'how 命中');
  assert.deepEqual(solutionSearch(SOL, 'JUNCTION').map((p) => p.id), ['s1'], '大小写不敏感');
  assert.deepEqual(solutionSearch(SOL, '转义串').map((p) => p.id), ['s2'], 'title 命中');
  assert.deepEqual(solutionSearch(SOL, '装不上').map((p) => p.id), ['s3'], 'why 命中');
  assert.deepEqual(solutionSearch(SOL, '去重'), [], 's4 的 how 含「去重」但未修被排除——未修坑无解法可荐');
  assert.deepEqual(solutionSearch(SOL, 'radar'), [], 's4 的 title 命中但未修被排除');
  assert.deepEqual(solutionSearch(SOL, 'zzz 不存在'), [], '未命中空');
  assert.deepEqual(solutionSearch(SOL, '').map((p) => p.id), ['s1', 's2', 's3', 's6'], '空 q = 候选池全量（浏览口径）');
  // 确定性：同输入两次同输出。
  assert.deepEqual(solutionSearch(SOL, 'junction'), solutionSearch(SOL, 'junction'));
});

test('filterPits 解法模式：q 只搜 how/why/title（不搜正文/来源），归属筛选照用，状态筛选让位模式', () => {
  const sol = { ...INITIAL_PIT_FILTER, mode: 'solution' as const, q: 'radar' };
  assert.deepEqual(filterPits(SOL, sol), [], '解法模式搜「radar」：s4 未修被状态过滤（对照：全部模式命中）');
  assert.deepEqual(filterPits(SOL, { ...INITIAL_PIT_FILTER, q: 'radar' }).map((p) => p.id), ['s4'], '全部模式全文照命中');
  assert.deepEqual(filterPits(SOL, { ...sol, q: '' }).map((p) => p.id), ['s1', 's2', 's3', 's6']);
  assert.deepEqual(filterPits(SOL, { ...sol, q: '', mount: 'feature:F1' }).map((p) => p.id), ['s2'], '归属聚类筛选照用（s4 被状态排除）');
});

test('pitFilterChips：解法模式 chip（清空回全部坑）', () => {
  assert.deepEqual(pitFilterChips({ mode: 'solution', state: null, mount: null, src: null, q: '' }), [
    { kind: 'solution', label: '解法检索 ×' },
  ]);
});

test('groupPitsByMount：归属聚类（同功能/同模块聚合），桶字典序、挂多桶的坑每桶各现一次', () => {
  const groups = groupPitsByMount(solvedPits(SOL));
  assert.deepEqual(groups.map((g) => g.mount), [
    'dir:lib', 'dir:ops', 'feature:F1', 'feature:F4', 'feature:F6', 'file:lib/watch.mjs',
  ]);
  assert.deepEqual(groups.find((g) => g.mount === 'dir:ops')!.pits.map((p) => p.id), ['s1']);
  assert.deepEqual(groups.find((g) => g.mount === 'feature:F1')!.pits.map((p) => p.id), ['s2'], '裸 id 归 feature 桶');
  const s1Mounts = groups.filter((g) => g.pits.some((p) => p.id === 's1')).map((g) => g.mount);
  assert.deepEqual(s1Mounts.sort(), ['dir:ops', 'feature:F6'], 's1 挂两桶两组各现');
  assert.deepEqual(groupPitsByMount([]), []);
});

test('similarSolutions：归属交集优先、题名互为子串次之、未修/自身排除、≤3 截断、确定性', () => {
  // 归属交集（feature:F6）+ 题名子串（s6 含 s1 全串）：mount 命中在前。
  const seed = { title: '热重载建假家', mounts: ['feature:F6'] };
  assert.deepEqual(similarSolutions(SOL, seed), [
    { pit: SOL[0], reason: 'mount' },
    { pit: SOL[5], reason: 'title' },
  ]);
  // 自身排除：带 id 时不再提示自己。
  assert.deepEqual(similarSolutions(SOL, { id: 's1', ...seed }), [{ pit: SOL[5], reason: 'title' }]);
  // 空种子（无归属无题名）不命中任何坑。
  assert.deepEqual(similarSolutions(SOL, { title: '', mounts: [] }), []);
  // 未修坑不作提示来源：挂 feature:F1 的 s4 未修，只有 s2 可荐。
  assert.deepEqual(similarSolutions(SOL, { title: '全新坑', mounts: ['feature:F1'] }), [
    { pit: SOL[1], reason: 'mount' },
  ]);
  // 多交集优先：seed 同挂 F1+watch 两桶，s2 双交集唯一命中。
  assert.deepEqual(similarSolutions(SOL, { title: 'x', mounts: ['feature:F1', 'file:lib/watch.mjs'] }), [
    { pit: SOL[1], reason: 'mount' },
  ]);
  // 截断 ≤3 与排序（交集降序 → verify 降序 → id）。
  const many = [
    mk({ id: 'a1', title: '坑一', state: '已绕过', mounts: ['dir:ops'], verify: 1, how: '解一' }),
    mk({ id: 'a2', title: '坑二', state: '已绕过', mounts: ['dir:ops'], verify: 5, how: '解二' }),
    mk({ id: 'a3', title: '坑三', state: '已修', mounts: ['dir:ops'], verify: 5, how: '解三' }),
    mk({ id: 'a4', title: '坑四', state: '已修', mounts: ['dir:ops'], verify: 9, how: '解四' }),
    mk({ id: 'a5', title: '坑五', state: '已绕过', mounts: ['dir:ops'], verify: 2, how: '解五' }),
  ];
  assert.deepEqual(similarSolutions(many, { title: '新', mounts: ['dir:ops'] }).map((h) => h.pit.id), [
    'a4', 'a2', 'a3',
  ], 'verify 降序（a4=9）→ 同 verify id 序（a2<a3）；a1/a5 截断');
  // 确定性：同输入两次同输出。
  assert.deepEqual(similarSolutions(SOL, seed), similarSolutions(SOL, seed));
});
