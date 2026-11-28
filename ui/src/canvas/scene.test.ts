import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LIST_MAX, DETAIL_NAMES, FILE_Z, LOD_BLOCK_Z, LOD_FULL_Z, MODULE_Z, ROOT_DIR_KEY, allCards, buildProjectSpec, protocolFlowEdges,
  detailOfZ, downstreamHops, featureDownstream, featureFlows, fileDownstream, graphForOwner, hopLabel, lodOfZ,
  ownerNames, owners, waveMinZ, waveStats,
} from './scene.ts';
import { ZOOM_MIN } from './camera.ts';
import { graphOf } from '../transport/mock.ts';
import { mockSeeds, type MockSeed } from '../model/mockdata.ts';
import type { Graph } from '../model/types.ts';

const whale = mockSeeds()[0];
const G = graphOf(whale, whale.path);
const P = whale.path;
const id = (key: string) => `${P}|${key}`;

function graph(seed: Partial<MockSeed> & Pick<MockSeed, 'features'>): Graph {
  const full: MockSeed = { path: 'p', mode: 'initialized', code: [], imports: [], modules: [], moduleImports: [], injects: [], ...seed };
  return graphOf(full, 'p');
}

test('graphForOwner：按人过滤是纯视图（只留该归属人功能的图副本）；空串 = 原图；不共享 features 数组', () => {
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['a1.ts'], owner: '张三' },
      { id: 'B', name: 'b', files: ['b.ts'], owner: '李四' },
      { id: 'C', name: 'c', files: ['c.ts'] },
    ],
    imports: [['a1.ts', 'b.ts'], ['b.ts', 'c.ts']],
  });
  // 空串 = 原样返回（全量）。
  assert.equal(graphForOwner(g, ''), g);
  assert.equal(graphForOwner(g, '').features.length, 3);
  // 过滤副本：只留张三的功能；其余字段共享引用（纯视图，不复制图数据）。
  const filtered = graphForOwner(g, '张三');
  assert.deepEqual(filtered.features.map((f) => f.id), ['A']);
  assert.equal(filtered.nodes, g.nodes);
  assert.equal(filtered.edges, g.edges);
  // 流向推导在过滤副本上只剩「张三的功能」参与的边（李四的功能不可见）。
  assert.deepEqual(featureFlows(filtered), []);
  assert.deepEqual(featureFlows(graphForOwner(g, '李四')), []);
  // 无主（C）也能作为过滤值吗——不：owner 缺省无主，过滤值按归属人字符串匹配，无主功能不在任何人的结果里。
  assert.deepEqual(graphForOwner(g, '王五').features, []);
});

test('ownerNames：归属人去重按首次出现顺序；无主不产生选项', () => {
  assert.deepEqual(
    ownerNames([
      { id: 'A', name: 'a', files: [], owner: '张三' },
      { id: 'B', name: 'b', files: [] },
      { id: 'C', name: 'c', files: [], owner: '李四' },
      { id: 'D', name: 'd', files: [], owner: '张三' },
      { id: 'E', name: 'e', files: [], owner: '' },
    ]),
    ['张三', '李四'],
  );
  assert.deepEqual(ownerNames([{ id: 'A', name: 'a', files: [] }]), []);
  assert.deepEqual(ownerNames([]), []);
});

test('featureFlows：跨功能 import 聚合成「引用方 → 被引用方」流向，功能内与未归属文件的引用不计', () => {
  assert.deepEqual(featureFlows(G), [
    { from: 'F6', to: 'F1', count: 1 },
    { from: 'F1', to: 'F2', count: 1 },
    { from: 'F2', to: 'F3', count: 1 },
    { from: 'F3', to: 'F4', count: 1 },
    { from: 'F3', to: 'F5', count: 1 },
    { from: 'F0', to: 'F1', count: 1 }, // F0（发布前自检）只有流出边：亮灯时是 F6 波及外的对比卡（S3-3）
  ]);
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['a1.ts', 'a2.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
    imports: [['a1.ts', 'b.ts'], ['a2.ts', 'b.ts'], ['b.ts', 'a1.ts'], ['a1.ts', 'a2.ts']],
  });
  assert.deepEqual(featureFlows(g), [
    { from: 'A', to: 'B', count: 2 },
    { from: 'B', to: 'A', count: 1 },
  ]);
});

// ---- 亮灯波及（F3：原型 :510-521 downstreamOf/hopLabel 的移植；D34 方向反转 = 入边闭包） ----

test('downstreamHops：入边闭包（谁引用我谁受影响）、跳数从 1 起、排除起点、先到先定、成环安全（D34 反转语义）', () => {
  const edges = [
    { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' },
    { from: 'c', to: 'e' }, { from: 'e', to: 'a' }, // e 引用 a：a 的引用方闭包经 e 上溯到 c→d/e
    { from: 'x', to: 'a' }, // x 直接引用 a：一跳
  ];
  // 改 a：点亮引用它的 e(1)、x(1)（邻接按边序：e 先入）；再上溯引用 e 的 c(2)；再上溯引用 c 的 b(3)。
  // a 引用的 b 不亮（依赖不受影响）。
  assert.deepEqual([...downstreamHops(['a'], edges)], [['e', 1], ['x', 1], ['c', 2], ['b', 3]]);
  // 改 c：点亮引用它的 b(1)；再上溯引用 b 的 a(2)；再上溯引用 a 的 e(3)、x(3)。c 引用的 d/e 不亮。
  assert.deepEqual([...downstreamHops(['c'], edges)], [['b', 1], ['a', 2], ['e', 3], ['x', 3]]);
  assert.deepEqual([...downstreamHops(['a', 'c'], edges)], [['e', 1], ['x', 1], ['b', 1]]); // 多起点：跳数按最近起点（邻接按边序 e 先入）
  assert.equal(downstreamHops(['a'], []).size, 0);
});

test('hopLabel：直接影响一层/二层/三层/更深（R1a 对照表 #18 统一「层／影响」口径）', () => {
  assert.equal(hopLabel(1), '直接影响一层');
  assert.equal(hopLabel(2), '二层影响');
  assert.equal(hopLabel(3), '三层影响');
  assert.equal(hopLabel(4), '更深影响');
  assert.equal(hopLabel(9), '更深影响');
});

// ---- 亮灯波及统计与 fitView 下限（S3 演示级重做） ----

test('waveStats：按卡片 key 前缀计功能/文件数与最深跳数（悬浮徽章口径）', () => {
  assert.deepEqual(waveStats(new Map()), { features: 0, files: 0, maxHop: 0 });
  assert.deepEqual(waveStats(new Map([['p|feature:F1', 1], ['p|feature:F2', 2], ['p|feature:F3', 3], ['p|feature:F4', 4], ['p|feature:F5', 4]])),
    { features: 5, files: 0, maxHop: 4 });
  assert.deepEqual(waveStats(new Map([['p|file:a.ts', 1], ['p|file:b.ts', 1], ['p|file:c.ts', 2]])),
    { features: 0, files: 3, maxHop: 2 });
  // 目录卡不波及（waveOf 只回 feature/file），但统计口径对未知 key 不崩、不计入两类。
  assert.deepEqual(waveStats(new Map([['p|dir:lib', 1]])), { features: 0, files: 0, maxHop: 1 });
});

test('waveMinZ：波及 fitView 的缩放下限保持当前语义分级不被跨级', () => {
  assert.equal(waveMinZ('file', 'work', true), FILE_Z); // 文件级波及缩到 <1.2 文件卡会消失
  assert.equal(waveMinZ('module', 'work', true), MODULE_Z);
  assert.equal(waveMinZ('feature', 'work', true), ZOOM_MIN);
  assert.equal(waveMinZ('file', 'badge', true), ZOOM_MIN); // 徽章模式恒功能级，无跨级约束
  assert.equal(waveMinZ('file', 'work', false), ZOOM_MIN); // 代码图层关同理
});

test('featureDownstream：whale F4 沿功能流向反向逐跳（谁引用我：F3 一跳 … F0/F6 更远，D34）', () => {
  // 入边闭包：F4（镜像）被 F3（台账）引用，F3 被 F2 引用，F2 被 F1 引用，F1 被 F6/F0 引用
  // （rev 邻接按功能流向首现序，F6→F1 先于 F0→F1）。
  assert.deepEqual([...featureDownstream(G, 'F4')], [['F3', 1], ['F2', 2], ['F1', 3], ['F6', 4], ['F0', 4]]);
  assert.deepEqual([...featureDownstream(G, 'F2')], [['F1', 1], ['F6', 2], ['F0', 2]]);
  assert.equal(featureDownstream(G, 'F6').size, 0); // 顶层功能无引用方（index.js 不是功能）
});

test('fileDownstream：沿 import 边反向 BFS（谁引用我），跳数正确；未挂载文件也在图内（亮灯时渲染层按卡片过滤）', () => {
  const hops = fileDownstream(G, 'lib/watchlist.mjs');
  assert.deepEqual([...hops], [
    ['ops/nightshift.mjs', 1], ['selfcheck.mjs', 1], ['index.js', 2],
  ]);
  assert.equal(fileDownstream(G, 'index.js').size, 0); // 顶层入口无引用方
});

// ---- 语义缩放分级（F3：功能 → 模块 → 文件） ----

test('detailOfZ：阈值与开关门——徽章/代码图层关恒为功能级；floor=module 保底模块级', () => {
  assert.equal(detailOfZ(1.5, 'work', true), 'file');
  assert.equal(detailOfZ(FILE_Z, 'work', true), 'file');
  assert.equal(detailOfZ(1.0, 'work', true), 'module');
  assert.equal(detailOfZ(MODULE_Z, 'work', true), 'module');
  assert.equal(detailOfZ(0.5, 'work', true), 'feature');
  assert.equal(detailOfZ(0.5, 'work', true, 'module'), 'module'); // 无功能项目：再拉远也保住模块卡
  assert.equal(detailOfZ(1.5, 'badge', true), 'feature');
  assert.equal(detailOfZ(1.5, 'work', false), 'feature');
  assert.deepEqual(DETAIL_NAMES, { feature: '功能', module: '模块', file: '文件' });
});

test('lodOfZ：卡片内部 LOD 三档阈值——<30% 色块、30–80% 紧凑、≥80% 完整（S2，与语义缩放 0.7/1.2 正交）', () => {
  assert.equal(lodOfZ(2), 'full');
  assert.equal(lodOfZ(LOD_FULL_Z), 'full');
  assert.equal(lodOfZ(0.79), 'compact');
  assert.equal(lodOfZ(LOD_BLOCK_Z), 'compact');
  assert.equal(lodOfZ(0.29), 'block');
  assert.equal(lodOfZ(0.25), 'block');
  // LOD 与语义分级正交：同一 z 可以既在「功能」级又处于 compact 档（分级管有哪些卡，LOD 管卡内细节）。
  assert.equal(detailOfZ(0.5, 'work', true), 'feature');
  assert.equal(lodOfZ(0.5), 'compact');
});

test('buildProjectSpec 的 lod：compact 收掉副标题与卡内文件清单（徽章/比例条保留）；block 只留计数；卡片集合不变', () => {
  const full = buildProjectSpec(P, G, 'work', true, 'module', 'full');
  const compact = buildProjectSpec(P, G, 'work', true, 'module', 'compact');
  const block = buildProjectSpec(P, G, 'work', true, 'module', 'block');
  // compact：功能卡副标题与代码清单消失，比例条与标题保留；目录卡文件清单消失、「N 个功能在用」pill 保留。
  assert.deepEqual(compact.features.map((c) => c.sub), ['', '', '', '', '', '', '']);
  assert.deepEqual(compact.features.map((c) => c.codes), [[], [], [], [], [], [], []]);
  assert.deepEqual(compact.features.map((c) => c.meter?.label), full.features.map((c) => c.meter?.label));
  assert.deepEqual(compact.extras.map((c) => c.codes), [[], [], []]);
  assert.deepEqual(compact.extras.map((c) => c.pills.map((p) => p.text)), [['5 个功能在用'], ['1 个功能在用'], ['1 个功能在用']]);
  assert.deepEqual(compact.extras.map((c) => c.meter?.label), ['11 文件', '3 文件', '2 文件']);
  // block：pill 也收掉，比例条 label（=数量文本）保留；卡片集合与边不变。
  assert.deepEqual(block.extras.map((c) => c.pills), [[], [], []]);
  assert.deepEqual(block.extras.map((c) => c.meter?.label), ['11 文件', '3 文件', '2 文件']);
  assert.deepEqual(block.features.map((c) => c.meter?.label), full.features.map((c) => c.meter?.label));
  assert.equal(allCards(block).length, allCards(full).length);
  assert.deepEqual(
    block.edges.map((e) => [e.kind, e.from, e.to]),
    full.edges.map((e) => [e.kind, e.from, e.to]),
  );
  // full（缺省）：代码图层开时清单齐全（回归既有行为）。
  assert.equal(full.features[1].codes.length, 3);
  assert.equal(full.extras[0].codes.length, CODE_LIST_MAX + 1);
  // 语义缩放阈值不受 LOD 影响（衔接不打架）。
  assert.equal(detailOfZ(0.75, 'work', true), 'module');
  assert.equal(lodOfZ(0.75), 'compact');
});

test('徽章模式：只有功能卡 + 流向边（标签为引用数），没有卫星与目录卡', () => {
  const s = buildProjectSpec(P, G, 'badge', false, 'feature');
  assert.deepEqual(s.features.map((c) => c.key), ['feature:F6', 'feature:F1', 'feature:F2', 'feature:F3', 'feature:F4', 'feature:F5', 'feature:F0']);
  assert.equal(s.features[1].title, 'watchlist 采集');
  assert.equal(s.features[1].sub, '微博 13 博主 · radar 兜底');
  // S2：数量徽章改比例条——「N 文件」从 badge pill 移到 meter（满格 = 项目内最大挂载数，whale 是 F1 的 3）。
  assert.deepEqual(s.features[1].badges, []);
  assert.deepEqual(s.features[1].meter, { value: 3, max: 3, label: '3 文件' });
  assert.deepEqual(s.features.map((c) => c.meter?.value), [2, 3, 2, 1, 2, 1, 1]);
  assert.deepEqual(s.features[1].codes, []);
  assert.deepEqual(s.columns, []);
  assert.deepEqual(s.extras, []);
  assert.deepEqual(s.imports, []);
  assert.deepEqual(s.edges.map((e) => [e.kind, e.from, e.to, e.label]), [
    ['flow', id('feature:F6'), id('feature:F1'), '1 处引用'],
    ['flow', id('feature:F1'), id('feature:F2'), '1 处引用'],
    ['flow', id('feature:F2'), id('feature:F3'), '1 处引用'],
    ['flow', id('feature:F3'), id('feature:F4'), '1 处引用'],
    ['flow', id('feature:F3'), id('feature:F5'), '1 处引用'],
    ['flow', id('feature:F0'), id('feature:F1'), '1 处引用'],
  ]);
  assert.equal(allCards(s).length, 7);
});

test('工作模式·功能级（拉远或代码图层关）：只有功能卡，无卫星、无目录卡', () => {
  const s = buildProjectSpec(P, G, 'work', true, 'feature');
  assert.deepEqual(s.columns, []);
  assert.deepEqual(s.extras, []);
  assert.deepEqual(s.imports, []);
  assert.equal(allCards(s).length, 7);
  assert.equal(s.features[1].codes.length, 3, '功能卡内的挂载文件清单仍随代码图层显示');
});

test('工作模式·模块级：全部入图文件按顶层目录聚合（按文件数降序），目录卡列出文件清单与挂载数，挂载功能各画一条主干', () => {
  const s = buildProjectSpec(P, G, 'work', true, 'module');
  assert.deepEqual(s.columns, []);
  assert.deepEqual(s.imports, []);
  // 目录卡按文件数降序：lib(11) → 根目录(3) → ops(2)；「N 文件」在比例条上（S2），pill 只剩功能挂载
  // （根目录 3 文件由 F0 挂载 selfcheck.mjs 后也带挂载 pill，S3-3 夹具）。
  // S4 禁 emoji：📁 由渲染层用 SVG 图标画，标题只留目录文本。
  assert.deepEqual(s.extras.map((c) => [c.key, c.title, c.pills.map((p) => p.text), c.files?.length]), [
    ['dir:lib', 'lib/', ['5 个功能在用'], 11],
    [ROOT_DIR_KEY, '（根目录）', ['1 个功能在用'], 3],
    ['dir:ops', 'ops/', ['1 个功能在用'], 2],
  ]);
  assert.deepEqual(s.extras.map((c) => c.meter), [
    { value: 11, max: 11, label: '11 文件' },
    { value: 3, max: 11, label: '3 文件' },
    { value: 2, max: 11, label: '2 文件' },
  ]);
  // lib 11 个文件超过清单上限：截断并注明剩余数。
  const lib = s.extras.find((c) => c.key === 'dir:lib')!;
  assert.deepEqual(lib.codes.slice(0, 2), ['lib/watchlist.mjs', 'lib/radar.mjs']);
  assert.equal(lib.codes.length, CODE_LIST_MAX + 1);
  assert.equal(lib.codes[CODE_LIST_MAX], '… 另 3 个');
  const spines = s.edges.filter((e) => e.kind === 'spine');
  assert.equal(spines.length, 7); // F1-F5 → dir:lib（5 条）+ F6 → dir:ops + F0 → 根目录（selfcheck 挂载，S3-3）
  assert.deepEqual(spines.map((e) => e.to), [id('dir:lib'), id('dir:lib'), id('dir:lib'), id('dir:lib'), id('dir:lib'), id(ROOT_DIR_KEY), id('dir:ops')]);
  assert.equal(allCards(s).length, 7 + 3);
});

test('工作模式·模块级（无功能项目）：目录卡就是全部内容，无「功能挂载」pill、无主干', () => {
  const bare: Graph = { ...G, features: [], mounts: {} };
  const s = buildProjectSpec(P, bare, 'work', true, 'module');
  assert.equal(s.features.length, 0);
  assert.deepEqual(s.extras.map((c) => c.key), ['dir:lib', ROOT_DIR_KEY, 'dir:ops']);
  // S2：「N 文件」pill 改为比例条（满格 = 最大目录 lib 的 11）。
  assert.deepEqual(s.extras.find((c) => c.key === 'dir:lib')!.pills, []);
  assert.deepEqual(s.extras.map((c) => c.meter?.label), ['11 文件', '3 文件', '2 文件']);
  assert.equal(s.edges.length, 0);
});

test('工作模式·文件级：每个功能下挂文件卫星列 + 挂载主干；未归属文件逐个出文件卡（F4 框选原料）', () => {
  const s = buildProjectSpec(P, G, 'work', true, 'file');
  const f1 = s.columns.find((c) => c.feature === id('feature:F1'))!;
  assert.deepEqual(f1.cards.map((c) => [c.key, c.title, c.pills.map((p) => p.text)]), [
    ['file:lib/watchlist.mjs', 'watchlist.mjs', ['lib/']],
    ['file:lib/radar.mjs', 'radar.mjs', ['lib/']],
    ['file:lib/fetch.mjs', 'fetch.mjs', ['lib/']],
  ]);
  // S2：文件卡带扩展名（左色条按类型着色：.mjs → js 族青色；.ts → 蓝）。
  assert.deepEqual(f1.cards.map((c) => c.ty), ['mjs', 'mjs', 'mjs']);
  assert.equal(allCards(s).every((c) => c.kind !== 'file' || c.ty !== undefined), true);
  for (const c of f1.cards) assert.equal(c.column, id('feature:F1'));
  const spines = s.edges.filter((e) => e.kind === 'spine');
  assert.equal(spines.length, 12); // 11 挂载文件 + selfcheck.mjs（F0 挂载，S3-3 夹具）
  assert.equal(s.edges.filter((e) => e.kind === 'flow').length, 6);
  // F4：未归属文件不再聚合目录卡，直接出文件卡（目录进 pill）；顺序按顶层目录分组、组内文件序。
  assert.deepEqual(s.extras.map((c) => [c.key, c.title, c.pills.map((p) => p.text)]), [
    ['file:index.js', 'index.js', []],
    ['file:client.js', 'client.js', []],
    ['file:lib/state.mjs', 'state.mjs', ['lib/']],
    ['file:lib/util.mjs', 'util.mjs', ['lib/']],
  ]);
  assert.equal(s.extras.every((c) => c.kind === 'file' && !c.column), true);
  assert.equal(allCards(s).length, 7 + 12 + 4);
  // 懒加载边（S3-2 放开「已挂载」限制）：文件级全部入图文件都出卡，两端都是 file 节点的边全收——
  // 只读仓（无功能）的波及子图才有传播边可画；渲染层亮灯时再按「前向传播（跳数恰 +1）」过滤。
  assert.deepEqual(
    s.imports.map((e) => [e.from.slice(P.length + 6), e.to.slice(P.length + 6)]),
    [
      ['index.js', 'ops/nightshift.mjs'],
      ['index.js', 'lib/state.mjs'],
      ['client.js', 'lib/state.mjs'],
      ['selfcheck.mjs', 'lib/state.mjs'],
      ['ops/nightshift.mjs', 'ops/doctor.mjs'],
      ['ops/nightshift.mjs', 'lib/watchlist.mjs'],
      ['lib/watchlist.mjs', 'lib/fetch.mjs'],
      ['lib/watchlist.mjs', 'lib/radar.mjs'],
      ['lib/watchlist.mjs', 'lib/triage.mjs'],
      ['lib/radar.mjs', 'lib/fetch.mjs'],
      ['lib/fetch.mjs', 'lib/util.mjs'],
      ['lib/triage.mjs', 'lib/rules.mjs'],
      ['lib/triage.mjs', 'lib/ledger.mjs'],
      ['lib/ledger.mjs', 'lib/mirror.mjs'],
      ['lib/ledger.mjs', 'lib/publish.mjs'],
      ['lib/ledger.mjs', 'lib/state.mjs'],
      ['lib/mirror.mjs', 'lib/junction.mjs'],
      ['lib/mirror.mjs', 'lib/util.mjs'],
      ['selfcheck.mjs', 'lib/watchlist.mjs'],
    ],
  );
  assert.equal(s.imports.every((e) => e.kind === 'import'), true);
});

test('共享文件：只出一张卡（挂在第一个功能下），其余功能画共享虚线', () => {
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['shared.ts', 'a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts', 'shared.ts'] },
      { id: 'C', name: 'c', files: ['shared.ts'] },
    ],
  });
  assert.deepEqual([...owners(g.features).entries()], [
    ['shared.ts', ['A', 'B', 'C']],
    ['a.ts', ['A']],
    ['b.ts', ['B']],
  ]);
  const s = buildProjectSpec('p', g, 'work', true, 'file');
  const cards = allCards(s).filter((c) => c.key === 'file:shared.ts');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].column, 'p|feature:A');
  assert.deepEqual(cards[0].pills, [{ text: '共享 · 3 功能', tone: 'shared' }]);
  assert.deepEqual(
    s.edges.filter((e) => e.to === 'p|file:shared.ts').map((e) => [e.kind, e.from]),
    [['spine', 'p|feature:A'], ['shared', 'p|feature:B'], ['shared', 'p|feature:C']],
  );
  assert.deepEqual(s.columns.find((c) => c.feature === 'p|feature:C')!.cards, []);
});

test('代码图层：功能卡列出挂载文件，超过上限时截断并注明剩余数', () => {
  const files = Array.from({ length: CODE_LIST_MAX + 3 }, (_, i) => `src/f${i}.ts`);
  const g = graph({ features: [{ id: 'A', name: 'a', files }] });
  const codes = buildProjectSpec('p', g, 'badge', true, 'feature').features[0].codes;
  assert.equal(codes.length, CODE_LIST_MAX + 1);
  assert.equal(codes[0], 'src/f0.ts');
  assert.equal(codes[CODE_LIST_MAX], '… 另 3 个');
  assert.deepEqual(buildProjectSpec('p', g, 'badge', false, 'feature').features[0].codes, []);
});

// ---- 坑角标（M2 第 3 轮）：详细模式可见、计数与未修数来自 pit.ts 的 pitCountsByFeature ----

test('buildProjectSpec 坑角标：详细模式带坑计数，概要模式/代码图层关不给值，无坑功能不给值', () => {
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
  });
  const counts = new Map([['A', { total: 3, unfixed: 1 }], ['B', { total: 2, unfixed: 0 }]]);
  // 详细模式（work + code on）：功能卡带 pits 计数；坑图层关 ⇒ 无红色描边标记（hot 缺省 false）。
  const work = buildProjectSpec('p', g, 'work', true, 'module', 'full', counts);
  assert.deepEqual(work.features.find((f) => f.key === 'feature:A')!.pits, { total: 3, unfixed: 1, hot: false });
  assert.deepEqual(work.features.find((f) => f.key === 'feature:B')!.pits, { total: 2, unfixed: 0, hot: false });
  // 概要模式（badge）与代码图层关：不给值（概要视图保持只有功能与引用）。
  assert.equal(buildProjectSpec('p', g, 'badge', true, 'feature', 'full', counts).features[0].pits, undefined);
  assert.equal(buildProjectSpec('p', g, 'work', false, 'feature', 'full', counts).features[0].pits, undefined);
  // 无坑数据/计数 0：不给值。
  assert.equal(buildProjectSpec('p', g, 'work', true, 'module', 'full').features[0].pits, undefined);
  const zero = new Map([['A', { total: 0, unfixed: 0 }]]);
  assert.equal(buildProjectSpec('p', g, 'work', true, 'module', 'full', zero).features[0].pits, undefined);
});

test('buildProjectSpec 坑图层（M2-R5）：概要模式也带坑计数，未修坑标 hot 红描边，已修/已绕过不标', () => {
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
  });
  const counts = new Map([['A', { total: 3, unfixed: 1 }], ['B', { total: 2, unfixed: 0 }]]);
  // 概要模式 + 坑图层开：角标照常出现（坑数据的可见变化在概要与详细两档一致）。
  const on = buildProjectSpec('p', g, 'badge', false, 'feature', 'full', counts, true);
  assert.deepEqual(on.features.find((f) => f.key === 'feature:A')!.pits, { total: 3, unfixed: 1, hot: true });
  assert.deepEqual(on.features.find((f) => f.key === 'feature:B')!.pits, { total: 2, unfixed: 0, hot: false });
  // 坑图层开 + 详细模式：未修同样标 hot（两档一致）。
  const workOn = buildProjectSpec('p', g, 'work', true, 'module', 'full', counts, true);
  assert.deepEqual(workOn.features.find((f) => f.key === 'feature:A')!.pits, { total: 3, unfixed: 1, hot: true });
  // 坑图层关 + 概要模式：仍不给值（开关关闭时画面与旧版一致）。
  assert.equal(buildProjectSpec('p', g, 'badge', false, 'feature', 'full', counts, false).features[0].pits, undefined);
});

test('protocolFlowEdges（0.1.0 画布翻转）：协议流程边是主角——画边带白话 label，失联/自环/重复对全兜住', () => {
  const g = graph({
    features: [
      { id: 'A', name: 'a', files: ['a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
  });
  const withFlow: Graph = {
    ...g,
    flowEdges: [
      { id: 'e1', from: 'A', to: 'B', label: '采集完进入渲染', source: 'llm' },
      { id: 'e2', from: 'A', to: 'B', label: '重复对只画第一条' },
      { id: 'e3', from: 'A', to: 'A' }, // 自环跳过
      { id: 'e4', from: 'A', to: 'GONE' }, // 失联（功能已删）跳过——missing 标注与否都兜
      { id: 'e5', from: 'GONE', to: 'B', missing: ['from'] },
    ],
  };
  const edges = protocolFlowEdges('p', withFlow);
  assert.deepEqual(edges.map((e) => ({ from: e.from, to: e.to, kind: e.kind })), [
    { from: 'p|feature:A', to: 'p|feature:B', kind: 'flow' },
  ]);
  assert.equal(edges[0].label, '采集完进入渲染');
  // 无 label 的协议边：画边不配字（label 缺省兜底，不硬造文案）。
  const plain: Graph = { ...g, flowEdges: [{ id: 'e1', from: 'B', to: 'A' }] };
  const one = protocolFlowEdges('p', plain);
  assert.equal(one.length, 1);
  assert.equal(one[0].label, undefined);
  // 旧文件/无边 = 协议键缺失 → 空数组（0.1.0 旧图零迁移可读）。
  assert.deepEqual(protocolFlowEdges('p', g), []);
});

test('buildProjectSpec flowEdges 合并（0.1.0 画布翻转）：同对协议边赢过 import 推导边；反向对保留；D34 亮灯语义不动', () => {
  const g0 = graph({
    features: [
      { id: 'A', name: 'a', files: ['a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
    imports: [['a.ts', 'b.ts']], // 推导流向 A→B（1 处引用）
  });
  const covered: Graph = { ...g0, flowEdges: [{ id: 'e1', from: 'A', to: 'B', label: '生成流程' }] };
  const s = buildProjectSpec('p', covered, 'badge', false, 'feature');
  const flows = s.edges.filter((e) => e.kind === 'flow');
  assert.equal(flows.length, 1, '同一对 (from,to) 协议边替换推导边');
  assert.equal(flows[0].label, '生成流程');
  assert.equal(flows[0].from, 'p|feature:A');
  assert.equal(flows[0].to, 'p|feature:B');
  // 方向相反的推导边语义不同：协议 A→B 之外，B→A 的 import 推导边保留。
  const g2 = graph({
    features: [
      { id: 'A', name: 'a', files: ['a.ts'] },
      { id: 'B', name: 'b', files: ['b.ts'] },
    ],
    imports: [['b.ts', 'a.ts']], // 推导 B→A
  });
  const both: Graph = { ...g2, flowEdges: [{ id: 'e1', from: 'A', to: 'B' }] };
  const sBoth = buildProjectSpec('p', both, 'badge', false, 'feature');
  const flowPairs = sBoth.edges.filter((e) => e.kind === 'flow').map((e) => `${e.from}>${e.to}`).sort();
  assert.deepEqual(flowPairs, ['p|feature:A>p|feature:B', 'p|feature:B>p|feature:A']);
  // D34 亮灯语义不动：featureDownstream 只沿 import 推导流向，协议流程边不进影响链。
  assert.deepEqual([...featureDownstream(covered, 'A')], [], '协议边 A→B 不改变「谁引用我」的入边闭包');
  assert.deepEqual([...featureDownstream(g0, 'B')], [['A', 1]], 'import 推导的引用链保持原语义（B 的引用方 A，跳数 1）');
});
