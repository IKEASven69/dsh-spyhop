/** ui/src/minigraph.ts 纯函数单测（2026-11-22 导航纲领切片：区域图模型/折叠/布局；
 *  0.1.1 P2 追加坑/记忆/文件三类锚点、竖排折行与四类先例不退化）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileDownstream } from './canvas/scene.ts';
import { graphOf } from './transport/mock.ts';
import { mockSeeds, type MockSeed } from './model/mockdata.ts';
import type { Graph } from './model/types.ts';
import {
  MG_COLLAPSE_MAX, MG_DOC_MAX, MG_FILE_MAX, applyCollapse, collectAreaGraph, layoutAreaGraph,
  mgMemoryAnchorId, mgMemoryOf, mgMountFeatureIds,
  type MgAnchor, type MgEdge, type MgEdgeKind, type MgInput, type MgModel, type MgNode,
} from './minigraph.ts';

const whale = mockSeeds()[0];
const G = graphOf(whale, whale.path);
const P = whale.path;
/** whale seed 的任务/需求/文档演示数据（Task/SpecEntry/DocEntry 形状齐全）。 */
const TASKS = whale.tasks ?? [];
const SPECS = whale.specs ?? [];
const DOCS = whale.docs ?? [];

function graph(seed: Partial<MockSeed> & Pick<MockSeed, 'features'>): Graph {
  const full: MockSeed = { path: 'p', mode: 'initialized', code: [], imports: [], modules: [], moduleImports: [], injects: [], ...seed };
  return graphOf(full, 'p');
}

function collect(anchor: { kind: 'spec' | 'task' | 'feature' | 'doc'; id: string }, g: Graph = G) {
  return collectAreaGraph({ project: P, anchor, graph: g, tasks: TASKS, specs: SPECS, docs: DOCS });
}

const kinds = (m: { nodes: { kind: string; key: string }[] }, kind: string) =>
  m.nodes.filter((n) => n.kind === kind && !('ref' in n && n.ref)).map((n) => n.key);
const keysOf = (m: { nodes: { key: string; ref?: boolean }[] }) => m.nodes.map((n) => n.key);

// renderMiniLine 的 DOM 组装归 tools/ui_smoke.py 真浏览器链路（node --test 无 DOM，md.ts 同一口径）。

// ---- mgMountFeatureIds：挂载串归一 ----

test('mgMountFeatureIds：feature: 前缀与裸 id 都收，dir:/file: 不算功能归属，去重保序', () => {
  assert.deepEqual(mgMountFeatureIds(['feature:F1', 'F2', 'dir:lib', 'file:a.ts', 'feature:F1']), ['F1', 'F2']);
  assert.deepEqual(mgMountFeatureIds([]), []);
});

// ---- 功能锚点：数据拼装（tasks/features files/入边闭包）----

test('功能锚点（F1）：关联任务/需求/文件/引用方闭包全拼装，锚点节点在列，canvasKey 指向自己', () => {
  const m = collect({ kind: 'feature', id: 'F1' });
  assert.equal(m.project, P);
  assert.deepEqual(kinds(m, 'feature'), ['feature:F1'], '主功能集只有锚点（引用方带 ref 标记不计）');
  // whale seed：t5 计划影响 F1 → 关联任务；s1 挂 feature:F1 → 关联需求。
  assert.ok(kinds(m, 'task').includes('task:t5'), `关联任务缺 t5：${kinds(m, 'task')}`);
  assert.deepEqual(kinds(m, 'spec'), ['spec:s1']);
  // F1 挂 3 个文件（watchlist/radar/fetch），≤ MG_FILE_MAX 全展示。
  assert.equal(m.fileCount, 3);
  assert.equal(kinds(m, 'file').length, 3);
  // 入边闭包（谁引用我）：F6→F1 与 F0→F1（import 推导），2 个引用方 ≤ 折叠阈值 → 不折叠。
  assert.deepEqual(m.referrerIds.sort(), ['F0', 'F6']);
  assert.equal(m.canvasKey, 'feature:F1');
  // 引用边：F6/F0 → F1（ref）。
  assert.ok(m.edges.some((e) => e.from === 'feature:F6' && e.to === 'feature:F1' && e.kind === 'ref'));
  assert.ok(m.edges.some((e) => e.from === 'feature:F0' && e.to === 'feature:F1' && e.kind === 'ref'));
  // 需求→功能（flow）与 任务→功能（spine）边在列。
  assert.ok(m.edges.some((e) => e.from === 'spec:s1' && e.to === 'feature:F1' && e.kind === 'flow'));
  assert.ok(m.edges.some((e) => e.from === 'task:t5' && e.to === 'feature:F1' && e.kind === 'spine'));
  // 摘要含牵动面计数。
  assert.match(m.summary, /牵动面：/);
  assert.match(m.summary, /需求 1/);
  assert.match(m.summary, /引用方 2/);
});

test('功能锚点状态语义：坑角标（未修红）与体检红灯红进 badges；无数据不给', () => {
  const g2 = graph({
    features: [
      { id: 'A', name: '甲', files: ['a.ts'] },
      { id: 'B', name: '乙', files: ['b.ts'] },
    ],
    imports: [['b.ts', 'a.ts']],
  });
  const pits = new Map([['A', { total: 2, unfixed: 1 }]]);
  const healths = new Map([['A', { state: 'fail' }], ['B', { state: 'pass' }]]);
  const m = collectAreaGraph({ project: 'p', anchor: { kind: 'feature', id: 'A' }, graph: g2, tasks: [], specs: [], docs: [], pits, healths });
  const a = m.nodes.find((n) => n.key === 'feature:A')!;
  assert.deepEqual(a.badges, [{ text: '坑 2', tone: 'err' }, { text: '体检失败', tone: 'err' }],
    '未修坑与红灯都是红色 err 档');
  assert.match(a.title, /1 个未修/);
  assert.match(a.title, /最近体检失败/);
  // 健康正常（pass）不出徽标；坑全部已处置出中性徽标。
  const m3 = collectAreaGraph({ project: 'p', anchor: { kind: 'feature', id: 'B' }, graph: g2, tasks: [], specs: [], docs: [], pits, healths });
  const b = m3.nodes.find((n) => n.key === 'feature:B')!;
  assert.deepEqual(b.badges, []);
  const m4 = collectAreaGraph({
    project: 'p', anchor: { kind: 'feature', id: 'A' }, graph: g2, tasks: [], specs: [], docs: [],
    pits: new Map([['A', { total: 3, unfixed: 0 }]]), healths: new Map([['A', { state: 'stale' }]]),
  });
  assert.deepEqual(m4.nodes.find((n) => n.key === 'feature:A')!.badges,
    [{ text: '坑 3', tone: '' }, { text: '待复检', tone: 'warn' }]);
});

// ---- 折叠：引用方 > MG_COLLAPSE_MAX 折成「▸ N 引用方」 ----

test('折叠：F4 锚点 5 个引用方（> 阈值）→ 折叠态出「▸ 5 引用方」节点，展开出逐个节点+收起位', () => {
  const m = collect({ kind: 'feature', id: 'F4' });
  assert.equal(m.referrerIds.length, 5, `F4 的引用方（whale seed 实测应为 F3/F2/F1/F6/F0）：${m.referrerIds}`);
  assert.ok(m.referrerIds.length > MG_COLLAPSE_MAX);
  const collapsed = applyCollapse(m, true);
  const more = collapsed.nodes.find((n) => n.key === 'more:referrers');
  assert.ok(more, '折叠态必须有 more:referrers 节点');
  assert.equal(more!.label, '▸ 5 引用方');
  assert.ok(!collapsed.nodes.some((n) => n.ref), '折叠态不带逐个引用方节点');
  assert.ok(!collapsed.nodes.some((n) => n.key === 'more:collapse'), '折叠态不出现收起位');
  // 折叠节点连回主功能（ref 边）。
  assert.ok(collapsed.edges.some((e) => e.from === 'more:referrers' && e.to === 'feature:F4' && e.kind === 'ref'));
  assert.ok(!collapsed.edges.some((e) => e.from === 'feature:F3'), '被折叠引用方的边全部收起');
  const expanded = applyCollapse(m, false);
  for (const id of m.referrerIds) {
    const n = expanded.nodes.find((x) => x.key === `feature:${id}`);
    assert.ok(n, `展开态缺引用方 ${id}`);
    assert.ok(n!.ref, '展开态引用方节点带 ref 标记');
    assert.match(n!.sub ?? '', /影响/, '展开态引用方带跳数副标');
  }
  assert.ok(expanded.nodes.some((n) => n.key === 'more:collapse'), '展开态尾部有收起位');
  assert.ok(expanded.edges.some((e) => e.from === 'feature:F3' && e.to === 'feature:F4' && e.kind === 'ref'));
});

test('折叠：引用方 ≤ 阈值时两个态等价（F1 只有 2 个引用方）', () => {
  const m = collect({ kind: 'feature', id: 'F1' });
  const c = applyCollapse(m, true);
  const e = applyCollapse(m, false);
  assert.deepEqual(keysOf(c), keysOf(e));
  assert.ok(!c.nodes.some((n) => n.key === 'more:referrers'), '未超阈值不出现折叠节点');
});

// ---- 任务锚点：actual/planned 主功能集 + 任务自带文件 ----

test('任务锚点（t2）：主功能 F2/F3，关联任务含自身与同功能任务，文件并入任务 files 去重', () => {
  const t2 = TASKS.find((t) => t.id === 't2')!;
  const m = collect({ kind: 'task', id: 't2' });
  assert.deepEqual(kinds(m, 'feature'), ['feature:F2', 'feature:F3'], '主功能集 = actual ∪ planned（去重保序）');
  assert.ok(kinds(m, 'task').includes('task:t2'), '锚点任务本体在任务节点集');
  assert.ok(kinds(m, 'task').includes('task:t1'), '同功能任务 t1 在关联集');
  assert.deepEqual(kinds(m, 'spec'), ['spec:s1'], 's1 挂 F3 → 关联需求');
  // 文件 = F2(triage/rules) ∪ F3(ledger) ∪ t2.files(radar/ledger 去重) = 4。
  assert.equal(m.fileCount, 4);
  assert.ok(m.nodes.some((n) => n.key === 'file:lib/radar.mjs'));
  // 任务→功能 spine 边 + 协议外引用闭包。
  assert.ok(m.edges.some((e) => e.from === 'task:t2' && e.to === 'feature:F2' && e.kind === 'spine'));
  assert.ok(m.edges.some((e) => e.from === 'task:t2' && e.to === 'feature:F3' && e.kind === 'spine'));
  assert.ok(t2.covers === undefined, 'whale t2 无 covers（covers 副标分支由 t 覆盖条目的任务测）');
});

test('任务 covers 副标：带 covers 的任务节点出「覆盖 N 条验收」徽标', () => {
  const g2 = graph({ features: [{ id: 'A', name: '甲', files: ['a.ts'] }] });
  const tasks = [{ ...TASKS[0], id: 't9', title: '九', planned: ['A'], actual: [], files: [], covers: ['A:A1', 'A:A2'], body: '' }];
  const m = collectAreaGraph({ project: 'p', anchor: { kind: 'task', id: 't9' }, graph: g2, tasks, specs: [], docs: [] });
  const t = m.nodes.find((n) => n.key === 'task:t9')!;
  assert.deepEqual(t.badges, [{ text: '覆盖 2 条验收', tone: '' }]);
});

// ---- 需求锚点：mounts 归一 + R→T 产出链 ----

test('需求锚点（s1）：挂载 F1/F3 归一，R→T 边只在任务与需求共功能时出现，canvasKey 取首个主功能', () => {
  const m = collect({ kind: 'spec', id: 's1' });
  assert.deepEqual(kinds(m, 'feature'), ['feature:F1', 'feature:F3']);
  assert.equal(m.canvasKey, 'feature:F1');
  // t5 计划影响 F1（s1 挂 F1）→ R→T；t4 只碰 F6 → 不与 s1 连边。
  assert.ok(m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t5' && e.kind === 'flow'));
  assert.ok(!m.edges.some((e) => e.from === 'spec:s1' && e.to === 'task:t4'));
  assert.ok(m.edges.some((e) => e.from === 'spec:s1' && e.to === 'feature:F3' && e.kind === 'flow'));
});

// ---- 文档锚点：伴随层挂功能 ----

test('文档锚点：挂载功能归一为锚点区域；锚点文档自身不重复出现在关联文档集', () => {
  const m = collect({ kind: 'doc', id: 'docs/adr/001-junction.md' });
  assert.deepEqual(kinds(m, 'feature'), ['feature:F4']);
  assert.ok(!m.nodes.some((n) => n.key === 'doc:docs/adr/001-junction.md' && !n.anchor), '锚点文档只出现一次（anchor 位）');
  assert.equal(m.nodes.filter((n) => n.key === 'doc:docs/adr/001-junction.md').length, 1);
});

// ---- 锚点缺失：占位节点不崩 ----

test('锚点对象不在数据里：给占位节点零关联，不假装有关联', () => {
  const m = collect({ kind: 'feature', id: 'GONE' });
  assert.equal(m.nodes.length, 1);
  assert.equal(m.nodes[0]!.anchor, true);
  assert.equal(m.canvasKey, undefined);
  assert.match(m.nodes[0]!.title, /已不在项目数据里/);
});

// ---- 文件截断：节点封顶、计数如实 ----

test('文件节点按 MG_FILE_MAX 封顶，末位带 +N 徽标，fileCount 保留真实总数', () => {
  const files = Array.from({ length: 9 }, (_, i) => `f${i}.ts`);
  const g2 = graph({ features: [{ id: 'A', name: '甲', files }] });
  const m = collectAreaGraph({ project: 'p', anchor: { kind: 'feature', id: 'A' }, graph: g2, tasks: [], specs: [], docs: [] });
  assert.equal(m.fileCount, 9);
  assert.equal(kinds(m, 'file').length, MG_FILE_MAX);
  const last = m.nodes.find((n) => n.key === `file:f${MG_FILE_MAX - 1}.ts`)!;
  assert.deepEqual(last.badges, [{ text: '+3', tone: '' }]);
});

// ---- 协议流程边：两端都在区域内才画 ----

test('协议 flowEdges：区域内两端的协议边上画（flow），区域外端点的不画；D34 影响链闭包不受协议边影响', () => {
  const g2 = graph({
    features: [
      { id: 'A', name: '甲', files: ['a.ts'] },
      { id: 'B', name: '乙', files: ['b.ts'] },
      { id: 'C', name: '丙', files: ['c.ts'] },
    ],
    imports: [['b.ts', 'a.ts']],
  });
  const g3: Graph = { ...g2, flowEdges: [{ id: 'e1', from: 'A', to: 'B' }, { id: 'e2', from: 'A', to: 'C' }] };
  const m = collectAreaGraph({ project: 'p', anchor: { kind: 'feature', id: 'A' }, graph: g3, tasks: [], specs: [], docs: [] });
  assert.ok(m.edges.some((e) => e.from === 'feature:A' && e.to === 'feature:B' && e.kind === 'flow'), 'A→B 协议边在区域内，上画');
  assert.ok(!m.edges.some((e) => e.from === 'feature:A' && e.to === 'feature:C'), 'C 不是 B 的引用方也不在展示集，协议边不画');
  // B 引用 A（import）→ 引用方闭包仍只沿 import 推导（协议边不进闭包）。
  assert.deepEqual(m.referrerIds, ['B']);
  const g4: Graph = { ...g2, flowEdges: [{ id: 'e1', from: 'C', to: 'B' }] };
  const m4 = collectAreaGraph({ project: 'p', anchor: { kind: 'feature', id: 'A' }, graph: g4, tasks: [], specs: [], docs: [] });
  assert.deepEqual(m4.referrerIds, ['B'], '协议边 C→B 不改变入边闭包（D34 口径不变）');
});

// ---- 布局：横向分层列 / 竖排分层行 ----

test('layoutAreaGraph 横向：层是列（x 随层递增），列内竖排，各列纵向对中', () => {
  const items = [
    { key: 'r1', layer: 0, w: 150, h: 40 },
    { key: 't1', layer: 1, w: 150, h: 40 },
    { key: 'f1', layer: 2, w: 150, h: 40 },
    { key: 'f2', layer: 2, w: 150, h: 40 },
  ];
  const lay = layoutAreaGraph(items, false);
  const p = (k: string) => lay.pos.get(k)!;
  assert.ok(p('r1')!.x < p('t1')!.x && p('t1')!.x < p('f1')!.x, 'R→T→F 从左到右');
  assert.ok(p('f1')!.y < p('f2')!.y, '同层列内竖排');
  const colCenter = (p('f1')!.y + p('f2')!.y + 40) / 2;
  assert.equal(Math.round(colCenter), Math.round(p('t1')!.y + 20), '单节点列与两节点列对中齐');
  assert.ok(lay.w > 150 * 2 && lay.h >= 40 * 2 + 14);
});

test('layoutAreaGraph 竖排：层是行（y 随层递增），行内横排', () => {
  const items = [
    { key: 'r1', layer: 0, w: 150, h: 40 },
    { key: 't1', layer: 1, w: 150, h: 40 },
    { key: 'f1', layer: 2, w: 150, h: 40 },
    { key: 'f2', layer: 2, w: 150, h: 40 },
  ];
  const lay = layoutAreaGraph(items, true);
  const p = (k: string) => lay.pos.get(k)!;
  assert.ok(p('r1')!.y < p('t1')!.y && p('t1')!.y < p('f1')!.y, 'R→T→F 从上到下');
  assert.equal(p('f1')!.y, p('f2')!.y, '同层行内横排（同一行）');
  assert.ok(p('f1')!.x < p('f2')!.x);
});

// ---- 0.1.1 P2：坑 / 记忆（决策）/ 文件三类锚点（导航纲领「每个节点互相关联」补完）----
// whale seed 素材：坑 p1(feature:F6+dir:ops) p2(feature:F1+file:lib/watchlist.mjs) p3(feature:F4+dir:lib)
// p4(file:lib/radar.mjs) p5(feature:F2)；项目知识 m1/m2 挂 F3、m3 挂 F6、m5 挂 F1+watchlist；
// import 链 ledger ← triage ← watchlist ← nightshift/selfcheck ← index。期望值逐条按数据手推。

const PITS = whale.pits ?? [];
const MEMS = whale.memories ?? [];
const PERSONAL = whale.personalMemories ?? [];

function collectEntity(anchor: MgAnchor, over: Partial<MgInput> = {}): MgModel {
  return collectAreaGraph({
    project: P, anchor, graph: G, tasks: TASKS, specs: SPECS, docs: DOCS,
    pitItems: PITS, memories: { personal: PERSONAL, project: MEMS }, ...over,
  });
}
const nodeKeys = (m: { nodes: MgNode[] }) => m.nodes.map((n) => n.key);
const nodeOf = (m: { nodes: MgNode[] }, key: string) => m.nodes.find((n) => n.key === key) ?? null;
const hasEdge = (m: { edges: MgEdge[] }, from: string, to: string, kind: MgEdgeKind) =>
  m.edges.some((e) => e.from === from && e.to === to && e.kind === kind);

test('坑锚点（p2：功能挂载 + 文件精确挂载）：当时任务 + 关联功能 + 踩坑文件，锚点坑带状态徽标', () => {
  const m = collectEntity({ kind: 'pit', id: 'p2' });
  const anchor = nodeOf(m, 'pit:p2')!;
  assert.equal(anchor.kind, 'pit');
  assert.ok(anchor.anchor, '锚点坑节点带 anchor 标记');
  assert.equal(anchor.label, '采集规则被构建转义串骗过');
  assert.deepEqual(anchor.badges, [{ text: '已绕过', tone: 'warn' }], '状态作徽标：已绕过=琥珀');
  // 当时任务：t5 计划影响 F1（口径①）；踩坑文件 = 精确挂载 watchlist → F1 的 radar/fetch。
  assert.deepEqual(nodeKeys(m), [
    'pit:p2', 'task:t5', 'feature:F1', 'file:lib/watchlist.mjs', 'file:lib/radar.mjs', 'file:lib/fetch.mjs',
  ]);
  assert.equal(m.fileCount, 3);
  assert.equal(m.canvasKey, 'feature:F1', '「在画布中查看」指向首个关联功能');
  assert.equal(m.summary, '牵动面：坑 1 · 任务 1 · 功能 1 · 文件 3');
  // 边：坑 → 当时任务 / 关联功能 / 精确挂载的文件；任务 → 功能；功能 → 文件。
  assert.ok(hasEdge(m, 'pit:p2', 'task:t5', 'spine'));
  assert.ok(hasEdge(m, 'pit:p2', 'feature:F1', 'spine'));
  assert.ok(hasEdge(m, 'task:t5', 'feature:F1', 'spine'));
  assert.ok(hasEdge(m, 'feature:F1', 'file:lib/watchlist.mjs', 'spine'));
  assert.ok(hasEdge(m, 'pit:p2', 'file:lib/watchlist.mjs', 'spine'), '精确挂载的文件由坑直接连出');
  assert.ok(hasEdge(m, 'feature:F1', 'file:lib/radar.mjs', 'spine'));
  assert.ok(!hasEdge(m, 'pit:p2', 'file:lib/radar.mjs', 'spine'), '功能名下的文件只从功能连出，不重复连坑');
});

test('坑锚点（p4：只挂文件）：当时任务走「文件精确命中任务 files」口径，关联功能 = 文件所属功能', () => {
  const m = collectEntity({ kind: 'pit', id: 'p4' });
  assert.deepEqual(nodeOf(m, 'pit:p4')!.badges, [{ text: '未修', tone: 'err' }], '未修=红');
  // t2 的 files[] 点名 lib/radar.mjs → 当时任务；t5 虽计划影响 F1，但坑没挂功能、t5.files 为空 → 不算
  // （「路上的坑」三口径照搬，不另造「功能名下都算」的第二套判定）。
  assert.deepEqual(nodeKeys(m), [
    'pit:p4', 'task:t2', 'feature:F1', 'file:lib/radar.mjs', 'file:lib/watchlist.mjs', 'file:lib/fetch.mjs',
  ]);
  assert.ok(hasEdge(m, 'pit:p4', 'task:t2', 'spine'));
  assert.ok(!hasEdge(m, 'task:t2', 'feature:F1', 'spine'), 't2 的计划/实际功能是 F2/F3，不连 F1');
  assert.ok(hasEdge(m, 'pit:p4', 'feature:F1', 'spine'), '文件所属功能也算关联功能');
  assert.ok(hasEdge(m, 'pit:p4', 'file:lib/radar.mjs', 'spine'));
  assert.equal(m.canvasKey, 'feature:F1');
});

test('坑锚点（p3：功能挂载 + 目录挂载）：当时任务含目录段对齐命中的任务，踩坑文件封顶且真实计数不瞒报', () => {
  const m = collectEntity({ kind: 'pit', id: 'p3' });
  assert.deepEqual(nodeOf(m, 'pit:p3')!.badges, [{ text: '已修', tone: '' }], '已修=中性徽标');
  // ① F4 → t3/t7；③ dir:lib 段对齐 → t1（triage/rules）t2（radar/ledger）；按任务清单顺序。
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'task').map((n) => n.key), ['task:t1', 'task:t2', 'task:t3', 'task:t7']);
  for (const t of ['t1', 't2', 't3', 't7']) assert.ok(hasEdge(m, 'pit:p3', `task:${t}`, 'spine'), `坑连到当时任务 ${t}`);
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'feature').map((n) => n.key), ['feature:F4'],
    '目录挂载不推导功能（挂在目录上 ≠ 目录里每个功能都相关）');
  // 文件 = F4 的 mirror/junction 在前 → lib/ 下其余文件；lib 共 11 个文件 → 封顶 6、末位 +5。
  assert.equal(m.fileCount, 11, '真实总数进 fileCount');
  assert.equal(m.nodes.filter((n) => n.kind === 'file').length, MG_FILE_MAX);
  assert.equal(m.nodes.find((n) => n.kind === 'file')!.key, 'file:lib/mirror.mjs', '关联功能的文件排在最前');
  const last = m.nodes.filter((n) => n.kind === 'file').at(-1)!;
  assert.deepEqual(last.badges, [{ text: '+5', tone: '' }]);
  // 目录挂载覆盖到、又不属于关联功能的文件由坑直接连出；F4 自己的文件从功能连出。
  assert.ok(hasEdge(m, 'pit:p3', 'file:lib/watchlist.mjs', 'spine'));
  assert.ok(hasEdge(m, 'feature:F4', 'file:lib/mirror.mjs', 'spine'));
  assert.ok(!hasEdge(m, 'pit:p3', 'file:lib/mirror.mjs', 'spine'));
  assert.equal(m.summary, '牵动面：坑 1 · 任务 4 · 功能 1 · 文件 11');
});

test('坑锚点（p1：功能 + 目录 ops）：目录挂载的文件与功能文件去重；canvasKey 指向功能', () => {
  const m = collectEntity({ kind: 'pit', id: 'p1' });
  assert.deepEqual(nodeKeys(m), ['pit:p1', 'task:t4', 'feature:F6', 'file:ops/nightshift.mjs', 'file:ops/doctor.mjs'],
    'dir:ops 覆盖 ops/nightshift.mjs、ops/doctor.mjs，与 F6 的文件同一批（去重）');
  assert.equal(m.fileCount, 2);
  assert.equal(m.canvasKey, 'feature:F6');
  assert.ok(!hasEdge(m, 'pit:p1', 'file:ops/nightshift.mjs', 'spine'), '都归 F6 的文件只从功能连出');
});

test('坑锚点：锚点不在坑库 / 缺坑库数据 → 占位节点零关联，摘要如实说「已不在项目数据里」', () => {
  const gone = collectEntity({ kind: 'pit', id: 'GONE' });
  assert.equal(gone.nodes.length, 1);
  assert.ok(gone.nodes[0]!.anchor);
  assert.equal(gone.nodes[0]!.kind, 'pit');
  assert.match(gone.nodes[0]!.title, /这个坑已不在项目数据里/);
  assert.match(gone.summary, /已不在项目数据里/);
  assert.equal(gone.canvasKey, undefined);
  // MgInput 不带 pitItems（缺字段缺省兜底）：不崩、同样占位。
  const bare = collectAreaGraph({ project: P, anchor: { kind: 'pit', id: 'p1' }, graph: G, tasks: TASKS, specs: SPECS, docs: DOCS });
  assert.equal(bare.nodes.length, 1);
  assert.match(bare.summary, /已不在项目数据里/);
  // 坑在库里但没挂任何位置：只剩锚点，摘要给白话指路而不是「牵动面：坑 1」。
  const unmounted = collectEntity({ kind: 'pit', id: 'px' }, { pitItems: [...PITS, { ...PITS[0]!, id: 'px', mounts: [] }] });
  assert.equal(unmounted.nodes.length, 1);
  assert.match(unmounted.summary, /还没连上任何任务、功能或文件/);
});

test('记忆锚点（project:m3 挂 F6）：关联功能 + 文档，不带任务', () => {
  const m = collectEntity({ kind: 'memory', id: mgMemoryAnchorId('project', 'm3') });
  const anchor = nodeOf(m, 'memory:project:m3')!;
  assert.ok(anchor.anchor);
  assert.equal(anchor.sub, '项目知识 · 项目策略', '副标 = 层 · 类别');
  assert.deepEqual(nodeKeys(m), ['memory:project:m3', 'feature:F6', 'doc:docs/runbook/夜班体检.md'],
    '文档 = 挂在关联功能名下的文档');
  assert.ok(hasEdge(m, 'memory:project:m3', 'feature:F6', 'spine'));
  assert.ok(hasEdge(m, 'doc:docs/runbook/夜班体检.md', 'feature:F6', 'spine'));
  assert.equal(m.nodes.some((n) => n.kind === 'task'), false, '记忆锚点节点集 = 关联功能 + 文档');
  assert.equal(m.canvasKey, 'feature:F6');
  assert.equal(m.fileCount, 0);
  assert.equal(m.summary, '牵动面：记忆 1 · 功能 1 · 文档 1');
});

test('记忆锚点（project:m1 挂 F3）：F3 名下没有文档 → 只有功能；计划影响 F3 的任务不进图', () => {
  const m = collectEntity({ kind: 'memory', id: 'project:m1' });
  assert.deepEqual(nodeKeys(m), ['memory:project:m1', 'feature:F3']);
  assert.equal(m.summary, '牵动面：记忆 1 · 功能 1');
  // 挂在文件上的记忆（m5：F1 + file:lib/watchlist.mjs）：文件归属功能与功能挂载去重成一个 F1。
  const m5 = collectEntity({ kind: 'memory', id: 'project:m5' });
  assert.deepEqual(nodeKeys(m5), ['memory:project:m5', 'feature:F1']);
});

test('记忆锚点：文档按 MG_DOC_MAX 封顶、次序稳定', () => {
  const docs = ['d', 'c', 'b', 'a', 'e'].map((n) => ({
    path: `docs/${n}.md`, dir: 'docs', title: n, type: '设计', status: '生效', mounts: ['F3'], mtime: 1, inferred: false,
  }));
  const m = collectEntity({ kind: 'memory', id: 'project:m1' }, { docs });
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'doc').map((n) => n.key),
    ['doc:docs/d.md', 'doc:docs/c.md', 'doc:docs/b.md'], `最多 ${MG_DOC_MAX} 篇`);
  assert.equal(MG_DOC_MAX, 3);
});

test('记忆锚点：两层 id 各自独立——锚点 id 带层前缀才唯一；个人记忆不挂位置如实说明', () => {
  assert.equal(mgMemoryAnchorId('project', 'm1'), 'project:m1');
  assert.equal(mgMemoryAnchorId('personal', 'm1'), 'personal:m1');
  assert.deepEqual(mgMemoryOf('personal:m1'), { scope: 'personal', id: 'm1' });
  assert.deepEqual(mgMemoryOf('project:a:b'), { scope: 'project', id: 'a:b' }, 'id 里带冒号：只按第一个冒号切层');
  assert.deepEqual(mgMemoryOf('m9'), { scope: 'project', id: 'm9' }, '不带层前缀原样当项目知识 id（缺省兜底）');
  assert.deepEqual(mgMemoryOf('whatever:m9'), { scope: 'project', id: 'whatever:m9' }, '不认识的层前缀不吞');
  // 同号不同层是两条不同的记忆（项目知识 m1「唯一上游」 vs 个人记忆 m1「中文沟通」）。
  const proj = collectEntity({ kind: 'memory', id: 'project:m1' });
  const person = collectEntity({ kind: 'memory', id: 'personal:m1' });
  assert.equal(nodeOf(proj, 'memory:project:m1')!.label, 'F3 月文件台账是 F4 镜像、F5 发布的唯一上游');
  const pa = nodeOf(person, 'memory:personal:m1')!;
  assert.equal(pa.label, '中文沟通；主力环境 Windows + Git Bash');
  assert.equal(pa.sub, '个人记忆 · 画像');
  assert.deepEqual(nodeKeys(person), ['memory:personal:m1'], '个人记忆没挂位置 → 只有锚点');
  assert.match(person.summary, /个人记忆跟人走、不挂位置/);
  assert.equal(person.canvasKey, undefined);
  // 锚点不在记忆库：占位 + 如实摘要。
  const gone = collectEntity({ kind: 'memory', id: 'project:GONE' });
  assert.equal(gone.nodes.length, 1);
  assert.match(gone.summary, /已不在项目数据里/);
  // 项目知识在库里但没挂位置：白话指路。
  const unmounted = collectEntity({ kind: 'memory', id: 'project:mx' },
    { memories: { personal: [], project: [{ ...MEMS[0]!, id: 'mx', mounts: [] }] } });
  assert.match(unmounted.summary, /还没挂到具体位置/);
});

test('文件锚点（lib/ledger.mjs）：所属功能 + 关联任务与坑 + 引用方入边闭包（与画布文件亮灯同一引擎）', () => {
  const m = collectEntity({ kind: 'file', id: 'lib/ledger.mjs' });
  const anchor = nodeOf(m, 'file:lib/ledger.mjs')!;
  assert.ok(anchor.anchor);
  assert.equal(anchor.label, 'ledger.mjs');
  assert.equal(anchor.sub, 'lib');
  // 所属功能 F3；任务 = 计划/实际动到 F3 的 t1/t2/t6（t2 还点名了这个文件）；坑 = 挂 dir:lib 的 p3。
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'feature').map((n) => n.key), ['feature:F3']);
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'task').map((n) => n.key), ['task:t1', 'task:t2', 'task:t6']);
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'pit').map((n) => n.key), ['pit:p3']);
  // 引用方 = fileDownstream 的 key 全集（import 反向 BFS），按跳数升序、同跳按路径。
  assert.deepEqual(m.referrerIds, ['lib/triage.mjs', 'lib/watchlist.mjs', 'ops/nightshift.mjs', 'selfcheck.mjs', 'index.js']);
  assert.deepEqual([...m.referrerIds].sort(), [...fileDownstream(G, 'lib/ledger.mjs').keys()].sort(), '与画布亮灯同一引擎同一集合');
  const tri = nodeOf(m, 'file:lib/triage.mjs')!;
  assert.ok(tri!.ref && tri!.sub === '直接影响一层 · lib', '引用方带 ref 标记与跳数副标');
  assert.equal(nodeOf(m, 'file:index.js')!.sub, '更深影响');
  assert.equal(m.fileCount, 1, '文件锚点：锚点文件自身计 1（引用方另计）');
  assert.equal(m.canvasKey, 'file:lib/ledger.mjs', '「在画布中查看」定位到这个文件');
  assert.equal(m.summary, '牵动面：坑 1 · 任务 3 · 功能 1 · 文件 1 · 引用方 5');
  // 边：坑/所属功能 → 文件；任务 → 所属功能、点名了它的任务 → 文件；引用方 → 它引用的区域内文件。
  assert.ok(hasEdge(m, 'pit:p3', 'file:lib/ledger.mjs', 'spine'));
  assert.ok(hasEdge(m, 'feature:F3', 'file:lib/ledger.mjs', 'spine'));
  assert.ok(hasEdge(m, 'task:t1', 'feature:F3', 'spine'));
  assert.ok(hasEdge(m, 'task:t2', 'file:lib/ledger.mjs', 'spine'), 'files[] 点名了它的任务直接连文件');
  assert.ok(!hasEdge(m, 'task:t1', 'file:lib/ledger.mjs', 'spine'));
  assert.ok(hasEdge(m, 'file:lib/triage.mjs', 'file:lib/ledger.mjs', 'ref'));
  assert.ok(hasEdge(m, 'file:index.js', 'file:ops/nightshift.mjs', 'ref'), '间接引用方连它引用的那个引用方');
});

test('文件锚点折叠：引用方 5 > MG_COLLAPSE_MAX →「▸ 5 引用方」连锚点文件；展开逐个 + 收起位（与功能锚点同一套）', () => {
  const m = collectEntity({ kind: 'file', id: 'lib/ledger.mjs' });
  assert.ok(m.referrerIds.length > MG_COLLAPSE_MAX);
  const collapsed = applyCollapse(m, true);
  const more = collapsed.nodes.find((n) => n.key === 'more:referrers');
  assert.equal(more?.label, '▸ 5 引用方');
  assert.ok(!collapsed.nodes.some((n) => n.ref), '折叠态不带逐个引用方节点');
  assert.ok(!collapsed.edges.some((e) => e.kind === 'ref' && e.from !== 'more:referrers'), '引用边全部收起');
  assert.deepEqual(collapsed.edges.filter((e) => e.from === 'more:referrers'),
    [{ from: 'more:referrers', to: 'file:lib/ledger.mjs', kind: 'ref' }], '折叠节点只连锚点文件');
  const expanded = applyCollapse(m, false);
  assert.equal(expanded.nodes.filter((n) => n.ref).length, 5);
  assert.ok(expanded.nodes.some((n) => n.key === 'more:collapse'));
  assert.ok(hasEdge(m, 'file:selfcheck.mjs', 'file:lib/watchlist.mjs', 'ref'));
});

test('文件锚点（lib/radar.mjs）：关联坑三口径齐备且未修置顶；引用方 4 同样折叠', () => {
  const m = collectEntity({ kind: 'file', id: 'lib/radar.mjs' });
  // p4 精确挂这个文件；p2 挂所属功能 F1；p3 挂祖先目录 lib → 三条都命中，sortPits 未修在前。
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'pit').map((n) => n.key), ['pit:p4', 'pit:p2', 'pit:p3']);
  // 任务：t2 的 files[] 点名它；t5 计划影响所属功能 F1。
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'task').map((n) => n.key), ['task:t2', 'task:t5']);
  assert.deepEqual(m.referrerIds, ['lib/watchlist.mjs', 'ops/nightshift.mjs', 'selfcheck.mjs', 'index.js']);
  assert.ok(hasEdge(m, 'file:lib/watchlist.mjs', 'file:lib/radar.mjs', 'ref'));
  assert.ok(hasEdge(m, 'file:ops/nightshift.mjs', 'file:lib/watchlist.mjs', 'ref'));
  assert.ok(!hasEdge(m, 'file:index.js', 'file:lib/radar.mjs', 'ref'), '间接引用方不直连锚点');
  assert.equal(applyCollapse(m, true).nodes.find((n) => n.key === 'more:referrers')?.label, '▸ 4 引用方');
});

test('文件锚点：引用方不超过阈值不折叠（逐个展示）；孤立文件与未入图文件的如实空态', () => {
  // ops/doctor.mjs：直接引用方 ops/nightshift.mjs、间接引用方 index.js（闭包含二跳）——2 个 ≤ 阈值：
  // 两态等价、引用方逐个在列、带跳数副标。
  const doc = collectEntity({ kind: 'file', id: 'ops/doctor.mjs' });
  assert.deepEqual(doc.referrerIds, ['ops/nightshift.mjs', 'index.js']);
  const c = applyCollapse(doc, true);
  assert.deepEqual(nodeKeys(c), nodeKeys(doc), '未超阈值：折叠态 = 全量节点');
  assert.equal(nodeOf(c, 'file:ops/nightshift.mjs')!.sub, '直接影响一层 · ops');
  assert.equal(nodeOf(c, 'file:index.js')!.sub, '二层影响');
  assert.ok(!nodeKeys(c).includes('more:referrers'));
  // client.js：没有功能收录、没人引用、没有任务与坑 → 只剩锚点，白话说明；画布目标仍是它自己。
  const lone = collectEntity({ kind: 'file', id: 'client.js' });
  assert.deepEqual(nodeKeys(lone), ['file:client.js']);
  assert.match(lone.summary, /没有功能收录它/);
  assert.equal(lone.canvasKey, 'file:client.js');
  // 未入图的文件：占位节点零关联（哪怕有坑挂在能匹配这个路径的目录上），不假装有关联。
  const gone = collectEntity({ kind: 'file', id: 'lib/gone.mjs' });
  assert.equal(gone.nodes.length, 1);
  assert.match(gone.summary, /这个文件已不在项目数据里/);
  assert.equal(gone.canvasKey, undefined);
});

test('四类先例不退化：既有锚点图里不出坑/记忆节点，摘要格式与引用方折叠口径原样', () => {
  const f1 = collect({ kind: 'feature', id: 'F1' });
  assert.equal(f1.summary, '牵动面：需求 1 · 任务 1 · 功能 3（其中引用方 2） · 文件 3');
  assert.ok(!f1.nodes.some((n) => n.kind === 'pit' || n.kind === 'memory'), '既有四类锚点节点集不变（坑仍是功能节点角标）');
  assert.deepEqual(applyCollapse(f1, true), applyCollapse(f1, false), '引用方 2 ≤ 阈值两态等价（原口径）');
  const f4 = collect({ kind: 'feature', id: 'F4' });
  const collapsed = applyCollapse(f4, true);
  assert.equal(collapsed.nodes.find((n) => n.key === 'more:referrers')?.label, '▸ 5 引用方');
  assert.deepEqual(collapsed.edges.filter((e) => e.from === 'more:referrers'),
    [{ from: 'more:referrers', to: 'feature:F4', kind: 'ref' }], '折叠节点仍连主功能（原口径）');
});

// ---- 竖排折行（0.1.1 P2）：调用方给容器宽度时同层放不下另起一行；不给则逐值不变 ----

test('layoutAreaGraph 竖排折行：给了 maxW 同层放不下另起一行，图宽不越过 maxW；不给 maxW 逐值不变', () => {
  const items = [
    { key: 'r1', layer: 0, w: 150, h: 40 },
    { key: 'f1', layer: 2, w: 150, h: 40 },
    { key: 'f2', layer: 2, w: 150, h: 40 },
    { key: 'f3', layer: 2, w: 150, h: 40 },
    { key: 'x1', layer: 3, w: 150, h: 40 },
  ];
  // 不给 maxW：与折行前同一结果（列内 x = i×(w+44)、行高累加）。
  const plain = layoutAreaGraph(items, true);
  assert.deepEqual(plain, layoutAreaGraph(items, true, 0));
  assert.deepEqual(plain.pos.get('f2'), { x: 194, y: 54 });
  assert.deepEqual(plain.pos.get('x1'), { x: 0, y: 108 });
  assert.equal(plain.w, 538);
  assert.equal(plain.h, 148);
  // maxW=270（320px 抽屉的内容宽量级）：150px 的节点一行只放得下一个 → 三层各占一行。
  const narrow = layoutAreaGraph(items, true, 270);
  assert.deepEqual(narrow.pos.get('f1'), { x: 0, y: 54 });
  assert.deepEqual(narrow.pos.get('f2'), { x: 0, y: 108 }, '放不下 → 另起一行');
  assert.deepEqual(narrow.pos.get('f3'), { x: 0, y: 162 });
  assert.deepEqual(narrow.pos.get('x1'), { x: 0, y: 216 }, '同层排完才进下一层');
  assert.equal(narrow.w, 150, '图宽收在最宽的一行内');
  assert.equal(narrow.h, 256);
  // maxW=360：一行放得下两个（150+44+150=344），第三个另起一行。
  const mid = layoutAreaGraph(items, true, 360);
  assert.deepEqual(mid.pos.get('f1'), { x: 0, y: 54 });
  assert.deepEqual(mid.pos.get('f2'), { x: 194, y: 54 });
  assert.deepEqual(mid.pos.get('f3'), { x: 0, y: 108 });
  assert.equal(mid.w, 344);
  assert.equal(mid.h, 202);
  // 横向布局永不折行：maxW 被忽略。
  assert.deepEqual(layoutAreaGraph(items, false, 100), layoutAreaGraph(items, false));
});

// ---- 第三形态：Diff 区域图（0.2.0 P7，改动前后结构对照）----

import { collectDiffGraph, emptyStructObjects, MG_DIFF_EDGE_MAX, structureRels, type StructObjects } from './minigraph.ts';

function struct(over: Partial<StructObjects> = {}): StructObjects {
  return { ...emptyStructObjects(), ...over };
}

test('structureRels：只收直接声明的联系（任务→功能/文件、功能→文件、需求挂载、坑/记忆挂载、流程边），确定性次序', () => {
  const rels = structureRels(struct({
    tasks: [{ id: 't1', planned: ['F1', 'F2'], actual: ['F3'], files: ['lib/a.mjs'] }],
    features: [{ id: 'F1', name: '采集', files: ['lib/a.mjs', 'lib/b.mjs'] }],
    specs: [{ id: 's1', title: '需求', mounts: ['feature:F1', 'dir:lib'] }],
    pits: [{ id: 'p1', title: '坑', mounts: ['file:lib/a.mjs', 'feature:F1'] }],
    memories: [{ id: 'm1', title: '决策', mounts: ['feature:F2'] }],
    flowEdges: [{ from: 'F1', to: 'F2' }],
  }));
  const keys = rels.map((e) => `${e.from}->${e.to}:${e.kind}`);
  assert.deepEqual(keys, [
    'feature:F1->feature:F2:flow',
    'feature:F1->file:lib/a.mjs:spine',
    'feature:F1->file:lib/b.mjs:spine',
    'memory:m1->feature:F2:spine',
    'pit:p1->feature:F1:spine',
    'pit:p1->file:lib/a.mjs:spine',
    'spec:s1->feature:F1:flow',
    'task:t1->feature:F1:spine',
    'task:t1->feature:F2:spine',
    'task:t1->feature:F3:spine',
    'task:t1->file:lib/a.mjs:spine',
  ]);
  // dir: 挂载不推导联系（挂目录≠目录里每个功能都相关）；派生的需求→任务交集不进对照。
  assert.ok(!keys.some((k) => k.startsWith('spec:s1->task')));
});

test('collectDiffGraph：新增联系亮绿、断掉联系亮红、两端对象带呼吸标记（add/del/touch）', () => {
  const before = struct({
    tasks: [{ id: 't5', title: '采集器并发重构', planned: ['F1'], actual: [], files: [] }],
    features: [{ id: 'F1', name: 'watchlist 采集', files: ['lib/watchlist.mjs'] }],
  });
  const after = struct({
    tasks: [{ id: 't5', title: '采集器并发重构', planned: ['F3'], actual: [], files: ['lib/watchlist.mjs'] }],
    features: [
      { id: 'F1', name: 'watchlist 采集', files: ['lib/watchlist.mjs'] },
      { id: 'F3', name: '月文件台账', files: ['lib/ledger.mjs'] },
    ],
  });
  const m = collectDiffGraph({ project: P, before, after });
  assert.equal(m.empty, false);
  assert.equal(m.added, 3, 'task→F3、task→watchlist、F3→ledger 三条新加');
  assert.equal(m.removed, 1, 'task→F1 一条断掉');
  const edgeKey = (e: { from: string; to: string; diff?: string }) => `${e.from}->${e.to}:${e.diff}`;
  assert.deepEqual(m.edges.map(edgeKey), [
    'feature:F3->file:lib/ledger.mjs:add',
    'task:t5->feature:F3:add',
    'task:t5->file:lib/watchlist.mjs:add',
    'task:t5->feature:F1:del',
  ]);
  // 受影响节点标记：t5 两类都碰 = touch；F1 只断 = del；F3/文件只新 = add。
  const mark = (k: string) => m.nodes.find((n) => n.key === k)?.diff;
  assert.equal(mark('task:t5'), 'touch');
  assert.equal(mark('feature:F1'), 'del');
  assert.equal(mark('feature:F3'), 'add');
  assert.equal(mark('file:lib/ledger.mjs'), 'add');
  // 徽标白话与图例同语言。
  const t5 = m.nodes.find((n) => n.key === 'task:t5')!;
  assert.deepEqual(t5.badges.map((b) => b.text), ['新加的联系', '断掉的联系']);
  assert.ok(m.summary.includes('新加的联系 3 条') && m.summary.includes('断掉的联系 1 条'));
  // 被删对象的名号从改动前那侧取（t9 案例）。
  const m2 = collectDiffGraph({
    project: P,
    before: struct({ tasks: [{ id: 't9', title: '旧版采集去重脚本清理', planned: ['F1'] }] }),
    after: struct({}),
  });
  assert.equal(m2.nodes.find((n) => n.key === 'task:t9')?.label, '旧版采集去重脚本清理');
  assert.equal(m2.removed, 1);
});

test('collectDiffGraph：无变化如实「这次没有结构变化」；大 diff 截断时真实计数不瞒报', () => {
  const same = struct({ tasks: [{ id: 't1', planned: ['F1'] }] });
  const m = collectDiffGraph({ project: P, before: same, after: same });
  assert.equal(m.empty, true);
  assert.equal(m.summary, '这次没有结构变化');
  assert.deepEqual(m.edges, []);
  // 大 diff：200 条新增联系 → 只画 MG_DIFF_EDGE_MAX 条、计数给全量、truncated 标记。
  const many = struct({
    tasks: Array.from({ length: 200 }, (_, i) => ({ id: `t${i}`, planned: [`F${i % 7}`] })),
  });
  const big = collectDiffGraph({ project: P, before: struct(), after: many });
  assert.equal(big.added, 200);
  assert.equal(big.edges.length, MG_DIFF_EDGE_MAX);
  assert.equal(big.truncated, true);
  assert.ok(big.summary.includes('200 条') && big.summary.includes('没画出来'));
});
