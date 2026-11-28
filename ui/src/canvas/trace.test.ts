/** canvas/trace.ts 纯函数单测（0.1.1 P3 全景追溯：四层数据拼装 / 大仓折叠保护 / 跨层波及闭包 /
 *  分层布局）。DOM 渲染与页面接入 → tools/ui_smoke.py 真浏览器（仓库惯例）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downstreamHops } from './scene.ts';
import { graphOf } from '../transport/mock.ts';
import { mockSeeds, type MockSeed } from '../model/mockdata.ts';
import type { Graph } from '../model/types.ts';
import {
  TRACE_LAYERS, TRACE_NODE_MAX, collectTraceGraph, layoutTrace, traceClosure, traceDiffWave,
  traceFoldKey, traceFoldPlan, traceFolded, traceImpactEdges, traceKeyOf, traceLayerOfCard,
  traceLayerOfKey, traceProjectSpec, traceShownCount, traceWaveCounts, traceWaveOf,
  type TraceLayerName,
} from './trace.ts';

const whale = mockSeeds()[0];
const G = graphOf(whale, whale.path);
const P = whale.path;
const TASKS = whale.tasks ?? [];
const SPECS = whale.specs ?? [];

function graph(seed: Partial<MockSeed> & Pick<MockSeed, 'features'>): Graph {
  const full: MockSeed = { path: 'p', mode: 'initialized', code: [], imports: [], modules: [], moduleImports: [], injects: [], ...seed };
  const g = graphOf(full, 'p');
  // graphOf 不透传 flowEdges（演示内核另有内存态路径）：协议流程边按 minigraph.test 先例直接挂上。
  return seed.flowEdges ? { ...g, flowEdges: seed.flowEdges } : g;
}

function traceModel(g: Graph = G, tasks = TASKS, specs = SPECS) {
  return collectTraceGraph({ project: P, graph: g, tasks, specs });
}

/** 画布卡片 id（按模型自己的项目号——whale 用 P、手造小图用 'p'）。 */
const card = (key: string, project = P): string => `${project}|${key}`;

// ---- 数据拼装：四层节点与层间边（whale seed 期望值逐条手推，见文件头）----

test('collectTraceGraph（whale seed）：四层节点数与全量节点数如实，文件层 = 功能挂载 ∪ 任务点名', () => {
  const m = traceModel();
  assert.deepEqual(m.counts, { spec: 1, task: 7, feature: 7, file: 12 });
  assert.equal(m.total, 27);
  // 文件层顺序：功能声明序在前（F6 夜班两个 → F1 三个 …），任务点名的文件都已在功能文件里（去重）。
  assert.deepEqual(m.files.slice(0, 5), ['ops/nightshift.mjs', 'ops/doctor.mjs', 'lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs']);
  assert.ok(!m.files.includes('lib/util.mjs'), '没有任何功能挂、也没有任务点名的文件不进文件层（未归属文件属于结构模式）');
  // 需求 / 任务 / 功能卡本体都在场。
  assert.ok(m.edges.some((e) => e.from === 'spec:s1' && e.to === 'feature:F1' && e.kind === 'layer'), '需求 → 功能（归属）');
  assert.ok(m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t5' && e.kind === 'layer'), '需求 → 任务（产出：t5 计划 F1，s1 挂 F1）');
  assert.ok(m.edges.some((e) => e.from === 'task:t5' && e.to === 'feature:F1' && e.kind === 'layer'), '任务 → 功能（计划）');
  assert.ok(m.edges.some((e) => e.from === 'task:t2' && e.to === 'file:lib/radar.mjs' && e.kind === 'layer'), '任务 → 文件（点名）');
  assert.ok(m.edges.some((e) => e.from === 'feature:F1' && e.to === 'file:lib/radar.mjs' && e.kind === 'layer'), '功能 → 文件（归属）');
  // 依赖入边：文件 → 文件（import，引用方 → 被引用方；两端都在文件层）。
  assert.ok(m.edges.some((e) => e.from === 'file:lib/watchlist.mjs' && e.to === 'file:lib/radar.mjs' && e.kind === 'layer'), 'import 入边');
  // 功能 → 功能：import 推导流向（无协议流程边时全是依赖入边 layer）。
  assert.ok(m.edges.some((e) => e.from === 'feature:F6' && e.to === 'feature:F1' && e.kind === 'layer'), '推导流向（F6 → F1）');
  // s1 的产出边只连「碰得到 F1/F3」的任务：t3/t4/t7 不进。
  assert.ok(!m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t3'));
  assert.ok(!m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t4'));
  assert.ok(!m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t7'));
  // 任务 → 功能只连计划 / 实际动到的功能。
  assert.ok(!m.edges.some((e) => e.from === 'task:t2' && e.to === 'feature:F1'), 't2 只动 F2/F3，不连 F1');
});

test('collectTraceGraph：协议流程边是 flow（带白话标签、主角），import 推导是 layer（依赖入边）', () => {
  const g2 = graph({
    features: [
      { id: 'A', name: '甲', files: ['a.ts'] },
      { id: 'B', name: '乙', files: ['b.ts'] },
      { id: 'C', name: '丙', files: ['c.ts'] },
    ],
    imports: [['b.ts', 'a.ts']],
    flowEdges: [{ id: 'e1', from: 'A', to: 'B', label: '甲完进乙' }],
  });
  const m = traceModel(g2, [], []);
  assert.ok(m.edges.some((e) => e.from === 'feature:A' && e.to === 'feature:B' && e.kind === 'flow' && e.label === '甲完进乙'),
    '协议流程边 = flow + 白话标签（画布主角）');
  // b.ts 引用 a.ts → B 引用 A 的推导流向 = layer；A→B 既有协议边（flow）又有推导（layer，方向相反不冲突）。
  assert.ok(m.edges.some((e) => e.from === 'feature:B' && e.to === 'feature:A' && e.kind === 'layer'), '推导流向 = 依赖入边 layer');
  assert.ok(!m.edges.some((e) => e.from === 'feature:A' && e.to === 'feature:B' && e.kind === 'layer'), '同对协议边赢过推导边（flowEdgesOf 口径）');
});

test('collectTraceGraph：任务 covers 命中需求的验收条目 → 需求 → 任务产出边（D32）', () => {
  const g2 = graph({
    features: [{ id: 'A', name: '甲', files: ['a.ts'], acceptance: [{ id: 'A1', text: '能用', source: '.archmap/specs/s9.md#用法' }] }],
  });
  const specs = [{ id: 's9', title: '九', type: '', status: '生效', mounts: [], body: '', mtime: 1 }];
  const tasks = [{ id: 't9', title: '九号活', type: '实现', stage: '实现中', tri: '可派发', planned: [], actual: [], files: [], agent: '甲', docs: [], covers: ['A:A1'], body: '' }];
  const m = traceModel(g2, tasks, specs);
  assert.ok(m.edges.some((e) => e.from === 'spec:s9' && e.to === 'task:t9' && e.kind === 'layer'),
    'covers 命中这条需求的验收条目（source 指向它）= 这条需求产出了这个任务');
});

// ---- 大仓保护：>200 节点按层折叠，可展开 ----

test('traceFoldPlan：≤200 不折；>200 先折节点最多的层（同数先折下层），到保护线内为止', () => {
  assert.equal(TRACE_NODE_MAX, 200, '大仓保护线 = 200 个节点（任务书阈值，界面文案同源）');
  const big = (counts: Record<TraceLayerName, number>): ReturnType<typeof traceModel> => {
    const specs = Array.from({ length: counts.spec }, (_, i) => ({ id: `s${i}`, title: `需${i}`, type: '', status: '', mounts: [], body: '', mtime: 0 }));
    const tasks = Array.from({ length: counts.task }, (_, i) => ({ id: `t${i}`, title: `务${i}`, type: '', stage: '未开工', tri: '待分诊', planned: [], actual: [], files: [], agent: '', docs: [], body: '' }));
    const feats = Array.from({ length: counts.feature }, (_, i) => ({ id: `F${i}`, name: `功${i}`, files: [`f${i}.ts`] }));
    const files = Array.from({ length: counts.file }, (_, i) => `f${i}.ts`);
    // 文件层按「功能挂载 ∪ 任务点名」收集：把全部文件都挂到功能上（files 数组逐个塞）。
    const spread = feats.map((f) => ({ ...f, files: [f.files[0]!] }));
    for (let i = 0; i < counts.file; i++) {
      const target = spread[i % Math.max(1, spread.length)];
      if (target) target.files.push(files[i]!);
    }
    return collectTraceGraph({ project: 'p', graph: graph({ features: spread }), tasks, specs });
  };

  const small = big({ spec: 1, task: 1, feature: 1, file: 1 });
  assert.equal(small.total, 4);
  assert.deepEqual(traceFoldPlan(small), [], '保护线内不折叠');

  // 130 文件 + 70 功能 = 200 → 恰好不折；再加 1 个功能 = 201 → 折节点最多的层（文件 130）。
  const atLine = big({ spec: 0, task: 0, feature: 70, file: 130 });
  assert.equal(atLine.total, 200);
  assert.deepEqual(traceFoldPlan(atLine), []);
  const over = big({ spec: 0, task: 0, feature: 71, file: 130 });
  assert.equal(over.total, 201);
  assert.deepEqual(traceFoldPlan(over), ['file'], '文件层 130 最多 → 先折它（折后 71+1=72 ≤ 200）');

  // 更大：130 文件 + 130 功能 + 100 任务 = 360 → 折文件（231）再折功能（102）到保护线内
  //（功能与文件同为 130：同数先折下层——文件在功能之下先折；功能 130 > 任务 100 后折功能）。
  const huge = big({ spec: 0, task: 100, feature: 130, file: 130 });
  assert.equal(huge.total, 360);
  assert.deepEqual(traceFoldPlan(huge), ['file', 'feature'], '先折节点最多的文件层，再折功能层');
  const folded = traceFolded(huge, undefined);
  assert.deepEqual([...folded].sort(), ['feature', 'file']);
  // 显示态节点数 = 未折叠层逐个（任务 100）+ 每个折叠层 1 张折叠卡（文件、功能各 1）。
  assert.equal(traceShownCount(huge, folded), 100 + 1 + 1);
});

test('traceFolded：用户展开 / 折叠的覆盖叠在保护线方案上（会话内选择优先）', () => {
  const huge = collectTraceGraph({
    project: 'p',
    graph: graph({ features: Array.from({ length: 130 }, (_, i) => ({ id: `F${i}`, name: `功${i}`, files: [`f${i}.ts`] })) }),
    tasks: Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, title: `务${i}`, type: '', stage: '未开工', tri: '待分诊', planned: [], actual: [], files: [], agent: '', docs: [], body: '' })),
    specs: [],
  });
  // 130 功能 + 130 文件（每个功能挂一个）+ 100 任务 = 360。
  assert.equal(huge.total, 360);
  const plan = traceFoldPlan(huge);
  assert.deepEqual(plan, ['file', 'feature'], '文件 130 与功能 130 同数先折下层（文件），再折功能');
  // 用户点开文件层：方案仍要折它，但用户的选择赢。
  const opened = traceFolded(huge, { open: new Set(['file']), closed: new Set() });
  assert.ok(!opened.has('file'), '用户展开的层不再折叠');
  assert.ok(opened.has('feature'), '没被用户动过的层照方案折叠');
  // 用户又把任务层折上（方案本不折它）：用户的选择赢。
  const closed = traceFolded(huge, { open: new Set(), closed: new Set(['task']) });
  assert.ok(closed.has('task') && closed.has('file') && closed.has('feature'));
  // 空层的用户折叠不生效（没东西可折）。
  const empty = collectTraceGraph({ project: 'p', graph: graph({ features: [] }), tasks: [], specs: [] });
  assert.deepEqual(traceFoldPlan(empty), []);
  assert.ok(!traceFolded(empty, { open: new Set(), closed: new Set(['file']) }).has('file'), '0 个节点的层不出现折叠卡');
});

// ---- 跨层波及闭包（D34 入边闭包）----

test('traceClosure 单源与 scene.downstreamHops 同值（同一方向同语义；起点保留在结果里记 0 层）', () => {
  // file→file 的 import/mod 子图上：闭包去掉起点 = 画布文件亮灯同一集合同一跳数。
  const edges = G.edges
    .filter((e) => (e.kind === 'import' || e.kind === 'mod') && e.from.startsWith('file:') && e.to.startsWith('file:') && e.from !== e.to)
    .map((e) => ({ from: e.from, to: e.to }));
  for (const seed of ['file:lib/ledger.mjs', 'file:lib/watchlist.mjs', 'file:ops/doctor.mjs']) {
    const hops = traceClosure(edges, [[seed, 0]]);
    const mine = new Map([...hops].filter(([k]) => k !== seed));
    const theirs = downstreamHops([seed], edges);
    assert.deepEqual([...mine].sort(), [...theirs].sort(), `同值同向：${seed}`);
    assert.equal(hops.get(seed), 0, '起点保留 0 层（改动集本体要亮）');
  }
});

test('traceWaveOf：改文件 → 跨层亮功能 → 任务 → 需求（四层贯穿；流程边不进闭包，D34 口径不变）', () => {
  const m = traceModel();
  const wave = traceWaveOf(m, 'file:lib/radar.mjs', new Set());
  // 文件层：引用它的文件（watchlist 一跳）。
  assert.equal(wave.get(card('file:lib/watchlist.mjs')), 1);
  // 功能层：所属功能 F1 一跳（F1→radar 归属边入边方向）。
  assert.equal(wave.get(card('feature:F1')), 1);
  // 任务层：点名这个文件的 t2 一跳；动到 F1 的 t5 两跳。
  assert.equal(wave.get(card('task:t2')), 1);
  assert.equal(wave.get(card('task:t5')), 2);
  // 需求层：挂 F1 的 s1 两跳（跨层贯穿到顶）。
  assert.equal(wave.get(card('spec:s1')), 2);
  // 依赖入边继续向上传：F1 被 F6 引用（推导流向 layer 在闭包里）→ F6 两跳、t4（动 F6）三跳；
  // F0 引用 F1（selfcheck → watchlist 的推导流向）→ F0 两跳；nightshift / selfcheck 沿文件引用链两跳。
  assert.equal(wave.get(card('feature:F6')), 2);
  assert.equal(wave.get(card('task:t4')), 3);
  assert.equal(wave.get(card('feature:F0')), 2, 'F0 引用 F1 的文件 → 被波及（谁引用我谁受影响）');
  assert.equal(wave.get(card('file:ops/nightshift.mjs')), 2, 'nightshift 引用 watchlist → 文件引用链');
  assert.equal(wave.get(card('file:selfcheck.mjs')), 2);
  // 只标受影响面、不标依赖（D14 边界）：F1 依赖 F2/F3 的文件（F1 → F2 / F3 是 F1 的出边）——
  // 改 radar 波及 F1，F1 的依赖（上游）不亮；动 F2/F3 的任务与挂它们的需求也不亮。
  assert.ok(!wave.has(card('feature:F2')) && !wave.has(card('feature:F3')), '依赖方向不亮（D14：只标受影响面）');
  assert.ok(!wave.has(card('task:t1')) && !wave.has(card('task:t6')), '动到上游依赖功能的任务不亮');
  // 源点自身不在结果里（与画布亮灯 wave 图同口径）。
  assert.ok(!wave.has(card('file:lib/radar.mjs')));
  // 点功能卡：亮它的引用方与上游（任务 / 需求），文件层不倒流亮（文件是它的下游，不是入边方向）。
  const fromF1 = traceWaveOf(m, 'feature:F1', new Set());
  assert.ok(fromF1.has(card('feature:F6')), 'F6 引用 F1 → 亮');
  assert.ok(fromF1.has(card('task:t5')) && fromF1.has(card('spec:s1')), '动到 F1 的任务与挂它的需求也亮');
  assert.ok(!fromF1.has(card('file:lib/radar.mjs')), '文件是 F1 的下游：入边闭包不倒流');
});

test('traceWaveOf：折叠层由折叠卡代亮（取层内最小跳数）', () => {
  const m = traceModel();
  const wave = traceWaveOf(m, 'file:lib/radar.mjs', new Set(['task']));
  assert.ok(!wave.has(card('task:t2')), '任务层折叠后逐个任务卡不在画布上');
  const fold = wave.get(card('fold:task'));
  assert.equal(fold, 1, '折叠卡代整层亮：层内最小跳数（t2 一跳）');
  const waveF = traceWaveOf(m, 'file:lib/radar.mjs', new Set(['spec']));
  assert.equal(waveF.get(card('fold:spec')), 2, '需求层折叠卡 = s1 的两跳');
});

test('traceDiffWave：改动集本体 0 层 + 内核受影响文件层数作起点，沿层间连边上传四层', () => {
  const m = traceModel();
  const wave = traceDiffWave(m, {
    project: P, mode: 'worktree', range: null,
    changed: ['lib/radar.mjs'], changed_offgraph: ['nope.ts'], rescan: false, head: null,
    affected: [{ path: 'lib/watchlist.mjs', hop: 1 }],
    features: [],
  }, new Set());
  assert.equal(wave.get(card('file:lib/radar.mjs')), 0, '改动集本体 0 层（diffWaveMap 同口径）');
  assert.equal(wave.get(card('file:lib/watchlist.mjs')), 1, '内核给的受影响文件层数作起点');
  assert.equal(wave.get(card('feature:F1')), 1, '上传到所属功能');
  assert.equal(wave.get(card('task:t2')), 1, '点名改动文件的任务');
  assert.equal(wave.get(card('spec:s1')), 2, '跨层贯穿到需求层');
  assert.ok(!wave.has(card('file:nope.ts')), '图外文件没有卡，不亮（diffWaveMap 同口径）');
});

test('traceWaveCounts：按四层计数（按卡片 layer 字段判，折叠卡归到它代亮的层）；无 layer 的卡返回 null', () => {
  // layer 值序列（render 层从 CardSpec.layer 取；折叠卡的 layer = 被折叠的层）。
  const counts = traceWaveCounts(['file', 'feature', 'task', 'spec', 'task']);
  assert.deepEqual(counts, { spec: 1, task: 2, feature: 1, file: 1 });
  assert.equal(traceWaveCounts([undefined, undefined]), null, '既有画布的卡不带 layer → 原口径');
  assert.equal(traceLayerOfCard(`${P}|fold:task`), 'task', '折叠卡归到被折叠的层');
  assert.equal(traceLayerOfCard(`${P}|fold:spec`), 'spec');
  assert.equal(traceLayerOfCard(`${P}|dir:lib`), null, '目录卡不是全景追溯的四层节点');
});

// ---- 显示态：全量图 → 画布场景 ----

function view(over: Partial<Parameters<typeof traceProjectSpec>[1]> = {}) {
  return { lod: 'full' as const, mode: 'badge' as const, codeLayer: false, folded: new Set<TraceLayerName>(), ...over };
}

test('traceProjectSpec：四层卡片齐全（需求/任务卡带状态徽标与语义色 key）、边按折叠态过滤', () => {
  const m = traceModel();
  const spec = traceProjectSpec(m, view());
  const cards = [...spec.features, ...spec.extras];
  assert.equal(cards.filter((c) => c.layer === 'spec').length, 1, '需求卡 1');
  assert.equal(cards.filter((c) => c.layer === 'task').length, 7, '任务卡 7');
  assert.equal(cards.filter((c) => c.layer === 'feature').length, 7, '功能卡 7（buildProjectSpec 同源）');
  assert.equal(cards.filter((c) => c.layer === 'file').length, 12, '文件卡 12');
  const task = cards.find((c) => c.key === 'task:t1')!;
  assert.equal(task.kind, 'task');
  assert.ok(task.marks?.some((mk) => mk.text === '实现中'), `任务卡带执行阶段徽标：${JSON.stringify(task.marks)}`);
  assert.match(task.sub ?? '', /经办 鲸α/, '任务卡副标带经办人（状态徽标与副标同现有卡片语言）');
  const specCard = cards.find((c) => c.key === 'spec:s1')!;
  assert.equal(specCard.kind, 'spec');
  assert.ok(specCard.marks?.some((mk) => mk.text === '评审中'), '需求卡带状态徽标');
  // 功能卡沿用 buildProjectSpec（语义色 = 项目色）；坑角标 / 健康徽标在给数据时出现
  //（坑角标在「详细模式或坑图层开启」时可见——showPits 口径，这里开坑图层）。
  const withPits = traceProjectSpec(m, view({ pitCounts: new Map([['F1', { total: 2, unfixed: 1 }]]), pitLayer: true }));
  const f1 = withPits.extras.concat(withPits.features).find((c) => c.key === 'feature:F1')!;
  assert.equal(f1.kind, 'feature');
  assert.ok(f1.pits && f1.pits.total === 2, '功能卡的坑角标原样保留（现有语义色与状态徽标）');
  // 边：两端都在场才画；层间连边 kind=layer、协议边 kind=flow。
  const ids = new Set(cards.map((c) => c.id));
  assert.ok(spec.edges.every((e) => ids.has(e.from) && ids.has(e.to)), '没有悬空边');
  assert.ok(spec.edges.some((e) => e.kind === 'layer' && e.from === card('feature:F1') && e.to === card('file:lib/radar.mjs')));
  // 折叠任务层：任务卡消失、折叠卡出现、触及任务层的边全部收起。
  const folded = traceProjectSpec(m, view({ folded: new Set(['task']) }));
  const fcards = [...folded.features, ...folded.extras];
  assert.ok(!fcards.some((c) => c.kind === 'task'), '折叠层的卡不出现');
  const foldTask = fcards.find((c) => c.kind === 'fold')!;
  assert.equal(foldTask.key, 'fold:task', '折叠卡在场');
  assert.equal(foldTask.layer, 'task', '折叠卡的 layer = 被折叠的层（代亮用）');
  assert.equal(fcards.filter((c) => c.layer === 'task').length, 1, '任务层只剩这一张折叠卡');
  assert.ok(!folded.edges.some((e) => e.from.startsWith(`${card('task:')}`) || e.to.startsWith(`${card('task:')}`)),
    '触及折叠层的边全部收起');
  assert.ok(folded.edges.some((e) => e.from === card('feature:F1') && e.to === card('file:lib/radar.mjs')), '其余边不受影响');
});

// ---- 分层布局 ----

function layoutOf(m: ReturnType<typeof traceModel>, folded: Set<TraceLayerName> = new Set(), sizes?: Map<string, { w: number; h: number }>) {
  const spec = traceProjectSpec(m, view({ folded }));
  const s = sizes ?? new Map([...spec.features, ...spec.extras].map((c) => [c.id, { w: 200, h: 80 }]));
  return { spec, lay: layoutTrace(spec, s), project: m.project };
}
/** 卡片局部坐标（project 跟模型走：whale 用 P、手造小图用 'p'）。 */
const pos = (lay: { pos: Map<string, { x: number; y: number }> }, key: string, project = P) =>
  lay.pos.get(`${project}|${key}`)!;

test('layoutTrace：四层自上而下（需求 → 任务 → 功能 → 文件），层间垂直分布', () => {
  const { lay } = layoutOf(traceModel());
  const specY = pos(lay, 'spec:s1').y;
  const taskY = pos(lay, 'task:t1').y;
  const featY = pos(lay, 'feature:F1').y;
  const fileY = pos(lay, 'file:lib/radar.mjs').y;
  assert.ok(specY < taskY && taskY < featY && featY < fileY, `R→T→F→文件 自上而下：${specY} < ${taskY} < ${featY} < ${fileY}`);
  assert.equal(lay.bands.length, 4, '四层都在（各层都有节点）');
  assert.deepEqual(lay.bands.map((b) => b.layer), ['spec', 'task', 'feature', 'file'], '层序自上而下');
  assert.ok(lay.bands[0]!.y < lay.bands[1]!.y && lay.bands[1]!.y < lay.bands[2]!.y && lay.bands[2]!.y < lay.bands[3]!.y);
  assert.ok(lay.w > 0 && lay.h > 0, '整图有宽高');
});

test('layoutTrace：功能层按流程边方向自左向右分列（最长路径分层，同列纵向叠放、各列对中）', () => {
  // 流程边 F1 → F2 → F3：列序 F1（0）→ F2（1）→ F3（2），x 递增。
  const g2 = graph({
    features: [
      { id: 'F1', name: '一', files: ['a.ts'] },
      { id: 'F2', name: '二', files: ['b.ts'] },
      { id: 'F3', name: '三', files: ['c.ts'] },
    ],
    flowEdges: [{ id: 'e1', from: 'F1', to: 'F2' }, { id: 'e2', from: 'F2', to: 'F3' }],
  });
  const m = collectTraceGraph({ project: 'p', graph: g2, tasks: [], specs: [] });
  const { lay } = layoutOf(m);
  const x1 = pos(lay, 'feature:F1', 'p').x;
  const x2 = pos(lay, 'feature:F2', 'p').x;
  const x3 = pos(lay, 'feature:F3', 'p').x;
  assert.ok(x1 < x2 && x2 < x3, `流程方向自左向右：${x1} < ${x2} < ${x3}`);
  // 有连线的层（文件层）也按所连功能的重心排：a.ts 在 F1 正下方附近。
  const fa = pos(lay, 'file:a.ts', 'p');
  const fc = pos(lay, 'file:c.ts', 'p');
  assert.ok(fa.x < fc.x, '文件层按所连功能的水平中心定位（连线尽量竖直）');
  // 协议流程边反向（F3 → F1）时按流程方向换列：F3 在左、F1 在右（按边方向排，不按 id 序）。
  const g3 = graph({
    features: [
      { id: 'F1', name: '一', files: ['a.ts'] },
      { id: 'F3', name: '三', files: ['c.ts'] },
    ],
    flowEdges: [{ id: 'e1', from: 'F3', to: 'F1' }],
  });
  const m3 = collectTraceGraph({ project: 'p', graph: g3, tasks: [], specs: [] });
  const l3 = layoutOf(m3).lay;
  assert.ok(pos(l3, 'feature:F3', 'p').x < pos(l3, 'feature:F1', 'p').x, '边方向 F3 → F1：F3 在左');
});

test('layoutTrace：孤立节点沉到本层底部（另起一行）；同一输入两次布局逐值一致', () => {
  // 孤立 = 图上没有任何连线的节点：ORPHAN 没有文件、没有任务 / 需求挂它 → 在功能层沉底。
  const m5 = collectTraceGraph({
    project: 'p',
    graph: graph({ features: [{ id: 'A', name: '甲', files: ['a.ts'] }, { id: 'ORPHAN', name: '孤', files: [] }] }),
    tasks: [], specs: [],
  });
  const { lay } = layoutOf(m5);
  const aY = pos(lay, 'feature:A', 'p').y;
  const orphanY = pos(lay, 'feature:ORPHAN', 'p').y;
  assert.ok(orphanY > aY, `孤立功能（没有连线）沉到功能层底部：${orphanY} > ${aY}`);
  const band = lay.bands.find((b) => b.layer === 'feature')!;
  assert.equal(band.isolated, 1, '层块如实记孤立节点个数');
  // 有连线的 a.ts 不进沉底区（它在主区）。
  assert.ok(pos(lay, 'file:a.ts', 'p').y > orphanY, '文件层在功能层之下（层序不因孤立行乱）');
  // 确定性：同样输入再来一次逐值一致。
  const again = layoutOf(m5).lay;
  assert.deepEqual([...again.pos].sort(), [...lay.pos].sort(), '同样输入同样布局');
  assert.deepEqual(again.bands, lay.bands);
});

test('layoutTrace：折叠卡归到被折叠层的顶部、水平居中到其余卡片的外接范围', () => {
  const m = traceModel();
  const { spec, lay } = layoutOf(m, new Set(['task']));
  const foldPos = pos(lay, 'fold:task');
  const others = spec.extras.concat(spec.features).filter((c) => c.kind !== 'fold');
  const minX = Math.min(...others.map((c) => lay.pos.get(c.id)!.x));
  const maxX = Math.max(...others.map((c) => lay.pos.get(c.id)!.x + 200));
  const foldMid = foldPos.x + 100; // 折叠卡宽 200
  assert.ok(Math.abs(foldMid - (minX + maxX) / 2) < 200, `折叠卡水平居中：${foldMid} vs 中心 ${(minX + maxX) / 2}`);
  const band = lay.bands.find((b) => b.layer === 'task')!;
  assert.equal(band.y, foldPos.y, '折叠层的层块 = 折叠卡本身');
  // 任务层折叠后：任务层的 y 在需求层与功能层之间（层序不乱）。
  const specY = pos(lay, 'spec:s1').y;
  const featY = pos(lay, 'feature:F1').y;
  assert.ok(specY < foldPos.y && foldPos.y < featY, '折叠层仍在原层位（自上而下层序不变）');
});

// ---- 节点 key 与闭包边口径（全景追溯卡片的身份证与 D34 边界）----

test('traceKeyOf / traceFoldKey / traceLayerOfKey：四层 key 正反例（裸层名兜底、非四层 null）', () => {
  assert.equal(traceKeyOf('spec', 's1'), 'spec:s1');
  assert.equal(traceKeyOf('file', 'lib/radar.mjs'), 'file:lib/radar.mjs');
  for (const layer of TRACE_LAYERS) assert.equal(traceLayerOfKey(traceKeyOf(layer, 'x')), layer, `round-trip ${layer}`);
  assert.equal(traceFoldKey('task'), 'fold:task', '折叠卡 key 形态');
  assert.equal(traceLayerOfKey('fold:task'), null, '折叠卡的节点 key 不带层前缀（层归属走 traceLayerOfCard）');
  assert.equal(traceLayerOfKey('dir:lib'), null, '目录卡不是四层节点');
  assert.equal(traceLayerOfKey(''), null);
  assert.equal(traceLayerOfKey('task'), 'task', '裸层名（折叠卡内部拆出）也按层名收，与 mgMemoryOf 同款兜底');
});

test('traceImpactEdges + traceClosure：协议流程边不进波及闭包；环上取最小跳数；多源带起始跳数', () => {
  // 协议流程边 A→B 不进闭包；import 推导流向 B→A（b.ts 引用 a.ts）是依赖入边，进闭包。
  const g2 = graph({
    features: [
      { id: 'A', name: '甲', files: ['a.ts'] },
      { id: 'B', name: '乙', files: ['b.ts'] },
    ],
    imports: [['b.ts', 'a.ts']],
    flowEdges: [{ id: 'e1', from: 'A', to: 'B', label: '甲完进乙' }],
  });
  const m = traceModel(g2, [], []);
  const impact = traceImpactEdges(m);
  assert.ok(!impact.some((e) => e.from === 'feature:A' && e.to === 'feature:B'), '协议流程边不进波及闭包（D34 口径不变）');
  assert.ok(impact.some((e) => e.from === 'feature:B' && e.to === 'feature:A'), 'import 推导流向（依赖入边）进闭包');
  assert.ok(impact.some((e) => e.from === 'file:b.ts' && e.to === 'file:a.ts'), '文件依赖入边进闭包');
  const waveA = traceWaveOf(m, 'feature:A', new Set());
  assert.equal(waveA.get(card('feature:B')), 1, '改 A：引用它的 B 亮（谁引用我谁受影响）');
  assert.ok(!waveA.has(card('file:a.ts')), 'a.ts 是 A 的下游（归属边出向）：入边闭包不倒流');
  const waveB = traceWaveOf(m, 'feature:B', new Set());
  assert.ok(!waveB.has(card('feature:A')) && !waveB.has(card('file:a.ts')),
    '改 B：A 与 a.ts 是被引用方，依赖方向不倒流；协议流程边 A→B 也不传波及');
  // 多源带起始跳数（改动集口径：本体 0 + 受影响文件层数）+ 环 + 自环。
  const hops = traceClosure(
    [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }, { from: 'x', to: 'c' }, { from: 'a', to: 'a' }],
    [['a', 0], ['x', 2]],
  );
  assert.equal(hops.get('a'), 0, '起点 0 层保留（改动集本体要亮）');
  assert.equal(hops.get('c'), 1, 'c 指向 a：一跳');
  assert.equal(hops.get('b'), 2, 'b 经 c 到 a：两跳（环上取最小，不绕圈）');
  assert.equal(hops.get('x'), 2, 'x 以 2 层起步不被后续更差的 3 层覆盖');
});

test('traceProjectSpec / layoutTrace：空项目（四层零节点）不出卡不画边、布局零宽高', () => {
  const empty = collectTraceGraph({ project: 'p', graph: graph({ features: [] }), tasks: [], specs: [] });
  assert.equal(empty.total, 0);
  assert.deepEqual(traceFoldPlan(empty), [], '空项目不折叠');
  const spec = traceProjectSpec(empty, view());
  assert.equal(spec.features.length + spec.extras.length, 0, '零节点零卡片');
  assert.equal(spec.edges.length, 0);
  const lay = layoutTrace(spec, new Map());
  assert.equal(lay.pos.size, 0);
  assert.deepEqual(lay.bands, [], '空层不出层块');
  assert.equal(lay.w, 0);
  assert.equal(lay.h, 0);
});

test('traceProjectSpec：折叠功能层 = 功能卡让位给折叠卡（与其余三层同口径；显示态与 traceShownCount 一致）', () => {
  const m = traceModel();
  const folded = traceProjectSpec(m, view({ folded: new Set(['feature']) }));
  const cards = [...folded.features, ...folded.extras];
  assert.equal(cards.filter((c) => c.kind === 'feature').length, 0, '折叠层的功能卡不出现（让位给折叠卡）');
  const fold = cards.find((c) => c.kind === 'fold')!;
  assert.equal(fold.key, 'fold:feature', '功能层折叠卡在场');
  assert.equal(fold.layer, 'feature', '折叠卡的 layer = 被折叠的层（代亮用）');
  assert.ok((fold.tip ?? '').includes('超过 200 个的保护线'), `折叠卡白话说清阈值：${fold.tip}`);
  assert.ok((fold.tip ?? '').includes('展开后图上共 27 个节点'), '展开后节点数 = 全量（27），不是折叠态的 21');
  assert.ok(!folded.edges.some((e) => e.from === card('feature:F1') || e.to === card('feature:F1')),
    '触及功能层的边全部收起');
  assert.equal(cards.length, 1 + 7 + 12 + 1, '显示态 = 需求 1 + 任务 7 + 文件 12 + 折叠卡 1');
  assert.equal(traceShownCount(m, new Set(['feature'])), cards.length, '显示态节点数与 traceShownCount 同口径');
});
