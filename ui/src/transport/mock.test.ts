import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockTransport } from './mock.ts';
import { KernelError } from './types.ts';
import type { Graph, Health, OpenResult } from '../model/types.ts';
import { pitOf, similarSolutions, solvedPits, solutionSearch, type PitItem } from '../pit.ts';
import { codeNodes, mockSeeds, reanchorDemoSeeds } from '../model/mockdata.ts';
import { harvestPreviewLines, memoryDraftOf, parseHarvestPayload, pitDraftOf, taskDraftOf } from '../harvest.ts';

const WHALE = 'mock://dsh-whale-scout';

async function rejectsWith(p: Promise<unknown>, code: string, status: number) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof KernelError, String(e));
    assert.equal(e.code, code);
    assert.equal(e.status, status);
    return true;
  });
}

function assertConsistent(g: Graph) {
  const keys = new Set(g.nodes.map((n) => n.key));
  assert.equal(keys.size, g.nodes.length, '节点 key 唯一');
  for (const n of g.nodes) assert.match(n.key, /^(feature|file|dir|module):/);
  for (const e of g.edges) {
    assert.ok(keys.has(e.from), `边起点缺失：${e.from}`);
    assert.ok(keys.has(e.to), `边终点缺失：${e.to}`);
  }
  for (const f of g.features) assert.equal(g.mounts[f.id], new Set(f.files).size);
}

test('health 列出预置的三个 mock 项目', async () => {
  const h = (await createMockTransport().get('/api/health')) as Health;
  assert.equal(h.service, 'archmap');
  assert.deepEqual(h.projects, [WHALE, 'mock://dsh-hippo', 'mock://anyfind']);
});

test('graph 符合契约形状且自洽（feature 层 + 模拟扫描的代码层）', async () => {
  const t = createMockTransport();
  for (const seed of mockSeeds()) {
    const g = (await t.get(`/api/graph?project=${encodeURIComponent(seed.path)}`)) as Graph;
    assert.equal(g.project, seed.path);
    for (const field of ['layers', 'features', 'nodes', 'edges', 'mounts', 'head', 'dirty', 'reanchor', 'timings']) {
      assert.ok(field in g, `缺字段 ${field}`);
    }
    assertConsistent(g);
    assert.ok(g.edges.some((e) => e.kind === 'mount'));
    assert.ok(g.edges.some((e) => e.kind === 'import'));
  }
});

test('代码层（K4/K5 形状）：module 节点、文件 → 外部模块 import 边、dsh.client.inject 注入边', async () => {
  const t = createMockTransport();
  const whale = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  const keys = new Set(whale.nodes.map((n) => n.key));
  // module 节点 = 声明的外部依赖 ∪ inject 清单，去重。
  for (const spec of ['node:fs', 'node:https', 'zod', '@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-web-server']) {
    assert.ok(keys.has(`module:${spec}`), `缺 module:${spec}`);
    assert.equal(whale.nodes.find((n) => n.key === `module:${spec}`)!.kind, 'module');
  }
  const modImport = whale.edges.filter((e) => e.kind === 'import' && e.to.startsWith('module:'));
  assert.deepEqual(modImport.map((e) => [e.from, e.to]), [
    ['file:index.js', 'module:node:fs'],
    ['file:lib/fetch.mjs', 'module:node:https'],
    ['file:lib/watchlist.mjs', 'module:zod'],
  ]);
  const injects = whale.edges.filter((e) => e.kind === 'inject');
  assert.deepEqual(injects.map((e) => [e.from, e.to]), [
    ['file:client.js', 'module:@deepseek-ai/dsh-client-runtime'],
    ['file:client.js', 'module:@deepseek-ai/dsh-web-server'],
  ]);
  // hippo / anyfind 无宿主注入（对齐真实仓：exports 指向入库产物时契约不建 inject 边）。
  for (const path of ['mock://dsh-hippo', 'mock://anyfind']) {
    const g = (await t.get(`/api/graph?project=${encodeURIComponent(path)}`)) as Graph;
    assert.equal(g.edges.filter((e) => e.kind === 'inject').length, 0);
    assert.ok(g.nodes.some((n) => n.kind === 'module'));
    assert.ok(g.edges.some((e) => e.kind === 'import' && e.to.startsWith('module:')));
  }
});

test('open：已知项目回模式；新路径 → 只读空项目；缺 path → bad_param', async () => {
  const t = createMockTransport();
  const whale = (await t.post('/api/project/open', { path: WHALE })) as OpenResult;
  assert.equal(whale.mode, 'initialized');
  const fresh = (await t.post('/api/project/open', { path: 'D:\\new', exclude: ['lib/'] })) as OpenResult;
  assert.deepEqual([fresh.mode, fresh.exclude], ['readonly', ['lib/']]);
  const g = (await t.get('/api/graph?project=D%3A%5Cnew')) as Graph;
  assert.deepEqual([g.nodes, g.edges, g.features], [[], [], []]);
  await rejectsWith(t.post('/api/project/open', {}), 'bad_param', 400);
});

test('init：只读 → initialized；重复 → 409；未知路径 → path_not_found', async () => {
  const t = createMockTransport();
  const r = (await t.post('/api/project/init', { path: 'mock://dsh-hippo' })) as { created: string[] };
  assert.ok(r.created.includes('.archmap/features.json'));
  assert.equal(t.projects.get('mock://dsh-hippo')!.mode, 'initialized');
  await rejectsWith(t.post('/api/project/init', { path: 'mock://dsh-hippo' }), 'already_initialized', 409);
  await rejectsWith(t.post('/api/project/init', { path: 'mock://nope' }), 'path_not_found', 404);
});

test('错误路径：缺 project / 未打开 / 未知路径 / 方法不符', async () => {
  const t = createMockTransport();
  await rejectsWith(t.get('/api/graph'), 'bad_param', 400);
  await rejectsWith(t.get('/api/graph?project=mock%3A%2F%2Fnope'), 'project_not_open', 404);
  await rejectsWith(t.get('/api/nope'), 'not_found', 404);
  await rejectsWith(t.post('/api/health', {}), 'method_not_allowed', 405);
});

test('codeNodes：目录按祖先链去重，文件与目录 key 规范', () => {
  assert.deepEqual(
    codeNodes(['a/b/c.ts', 'a/d.ts', 'e.js']).map((n) => n.key),
    ['dir:a', 'dir:a/b', 'file:a/b/c.ts', 'file:a/d.ts', 'file:e.js'],
  );
});

test('layout：只读项目为空；save 按 key 合并、相机替换，并惰性转为已初始化', async () => {
  const t = createMockTransport();
  const HIPPO = 'mock://dsh-hippo';
  const q = (p: string) => `/api/layout?project=${encodeURIComponent(p)}`;
  assert.deepEqual(await t.get(q(HIPPO)), { positions: {}, camera: null });
  const r1 = await t.post('/api/layout/save', { project: HIPPO, positions: { 'feature:H1': { x: 1, y: 2 }, 'file:a.ts': { x: 3, y: 4 } } });
  assert.deepEqual(r1, { ok: true, saved: 2, initialized: true });
  const r2 = await t.post('/api/layout/save', { project: HIPPO, positions: { 'feature:H1': { x: 9, y: 9 } }, camera: { x: 0, y: 0, z: 0.8 } });
  assert.deepEqual(r2, { ok: true, saved: 1, initialized: false });
  assert.deepEqual(await t.get(q(HIPPO)), {
    positions: { 'feature:H1': { x: 9, y: 9 }, 'file:a.ts': { x: 3, y: 4 } },
    camera: { x: 0, y: 0, z: 0.8 },
  });
});

test('layout/save 校验：缺 project / 非法 key / 非有限坐标 / camera.z<=0 / 未打开', async () => {
  const t = createMockTransport();
  await rejectsWith(t.post('/api/layout/save', { positions: {} }), 'bad_param', 400);
  await rejectsWith(t.post('/api/layout/save', { project: WHALE, positions: { 'bogus:x': { x: 1, y: 1 } } }), 'bad_param', 400);
  await rejectsWith(t.post('/api/layout/save', { project: WHALE, positions: { 'feature:F1': { x: Infinity, y: 1 } } }), 'bad_param', 400);
  await rejectsWith(t.post('/api/layout/save', { project: WHALE, camera: { x: 0, y: 0, z: 0 } }), 'bad_param', 400);
  await rejectsWith(t.post('/api/layout/save', { project: 'mock://nope', positions: {} }), 'project_not_open', 404);
  await rejectsWith(t.get('/api/layout?project=mock%3A%2F%2Fnope'), 'project_not_open', 404);
});

// ---- feature 三端点（K6 形状，F4 前端走它们写回） ----

test('feature/create：编 id 取最大 n+1、files 去重保序、note 空白不落、graph 即时反映', async () => {
  const t = createMockTransport();
  const r1 = (await t.post('/api/feature/create', {
    project: WHALE, name: ' 新功能 ', note: '  ', files: ['lib/watchlist.mjs', 'index.js', 'lib/watchlist.mjs'],
  })) as { id: string; initialized: boolean };
  // mock whale 现有 F1-F6 → F7；名称 trim；note 空白 = 无；files 去重保序。
  assert.deepEqual([r1.id, r1.initialized], ['F7', false]);
  const g = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  const f = g.features.find((x) => x.id === 'F7')!;
  assert.deepEqual([f.name, f.files], ['新功能', ['lib/watchlist.mjs', 'index.js']]);
  assert.ok(!('note' in f));
  assertConsistent(g);
  const r2 = (await t.post('/api/feature/create', { project: WHALE, name: '再一个', files: [] })) as { id: string };
  assert.equal(r2.id, 'F8');
});

test('feature/create：只读项目惰性建骨架（initialized=true）；缺字段与非法 files → bad_param', async () => {
  const t = createMockTransport();
  const FRESH = 'mock://fresh';
  await t.post('/api/project/open', { path: FRESH });
  const r = (await t.post('/api/feature/create', { project: FRESH, name: '首个', files: ['a.mjs'] })) as { id: string; initialized: boolean };
  assert.deepEqual([r.id, r.initialized], ['F1', true]);
  assert.equal(t.projects.get(FRESH)!.mode, 'initialized');
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, files: [] }), 'bad_param', 400); // 缺 name
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, name: ' ', files: [] }), 'bad_param', 400); // name 空白
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, name: 'x' }), 'bad_param', 400); // 缺 files
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, name: 'x', files: ['lib\\a.mjs'] }), 'bad_param', 400); // 反斜杠
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, name: 'x', files: ['../逃逸.mjs'] }), 'bad_param', 400); // ..
  await rejectsWith(t.post('/api/feature/create', { project: WHALE, name: 'x', files: ['lib//a.mjs'] }), 'bad_param', 400); // 空段
});

test('feature/update：三态 note、files 整体替换、缺省字段不动、至少给一项', async () => {
  const t = createMockTransport();
  await t.post('/api/feature/update', { project: WHALE, id: 'F1', name: 'watchlist 采集 v2' });
  await t.post('/api/feature/update', { project: WHALE, id: 'F1', note: null }); // 清除备注
  let g = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  const f1 = g.features.find((x) => x.id === 'F1')!;
  assert.deepEqual([f1.name, f1.files, 'note' in f1], ['watchlist 采集 v2', ['lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs'], false]);
  await t.post('/api/feature/update', { project: WHALE, id: 'F1', note: '新备注' }); // 设置备注（缺省字段不动）
  await t.post('/api/feature/update', { project: WHALE, id: 'F1', files: ['lib/radar.mjs'] }); // files 整体替换
  g = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  const f2 = g.features.find((x) => x.id === 'F1')!;
  assert.deepEqual([f2.name, f2.note, f2.files], ['watchlist 采集 v2', '新备注', ['lib/radar.mjs']]);
  assertConsistent(g);
  await rejectsWith(t.post('/api/feature/update', { project: WHALE, id: 'F1' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/feature/update', { project: WHALE, id: 'F99', name: 'x' }), 'feature_not_found', 404);
});

test('feature owner（M2 第 10 轮 D15）：mock 与内核同语义——create trim 落键 / 缺省无主 / update 三态清除回无主', async () => {
  const t = createMockTransport();
  const FRESH = 'mock://fresh-owner';
  await t.post('/api/project/open', { path: FRESH });
  // create 带 owner：trim 落键；graph 即时透出。
  await t.post('/api/feature/create', { project: FRESH, name: '采集', files: ['a.mjs'], owner: ' 张三 ' });
  let g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.equal(g.features[0]!.owner, '张三');
  // create 缺省：无主不落键。
  await t.post('/api/feature/create', { project: FRESH, name: '无主', files: [] });
  g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.ok(!('owner' in g.features[1]!));
  // update 三态：设置 / 缺省不动 / null 清除 / 空白清除。
  await t.post('/api/feature/update', { project: FRESH, id: 'F2', owner: '李四' });
  g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.equal(g.features[1]!.owner, '李四');
  await t.post('/api/feature/update', { project: FRESH, id: 'F2', name: '无主二号' }); // 缺省不动
  g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.equal(g.features[1]!.owner, '李四');
  await t.post('/api/feature/update', { project: FRESH, id: 'F2', owner: null });
  g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.ok(!('owner' in g.features[1]!));
  await t.post('/api/feature/update', { project: FRESH, id: 'F2', owner: '   ' });
  g = (await t.get(`/api/graph?project=${encodeURIComponent(FRESH)}`)) as Graph;
  assert.ok(!('owner' in g.features[1]!));
  assert.equal(g.features[1]!.name, '无主二号'); // 其余字段未受牵连
  // 类型错误 → bad_param；缺字段（无可更新项）→ bad_param。
  await rejectsWith(t.post('/api/feature/create', { project: FRESH, name: 'x', files: [], owner: 42 }), 'bad_param', 400);
  await rejectsWith(t.post('/api/feature/update', { project: FRESH, id: 'F2', owner: 42 }), 'bad_param', 400);
});

test('feature/update 与 delete：未初始化项目（无 features.json）⇒ feature_not_found，不建骨架', async () => {
  const t = createMockTransport();
  // hippo 在 mock 里是 readonly 且带演示功能；按契约，未初始化 ⇒ 一律 feature_not_found。
  await rejectsWith(t.post('/api/feature/update', { project: 'mock://dsh-hippo', id: 'H1', name: 'x' }), 'feature_not_found', 404);
  await rejectsWith(t.post('/api/feature/delete', { project: 'mock://dsh-hippo', id: 'H1' }), 'feature_not_found', 404);
  assert.equal(t.projects.get('mock://dsh-hippo')!.mode, 'readonly');
});

test('feature/delete：从 features.json 移除；编号按当前文件 max+1（内核 api.rs next_feature_id 同款）', async () => {
  const t = createMockTransport();
  assert.deepEqual(await t.post('/api/feature/delete', { project: WHALE, id: 'F6' }), { ok: true });
  let g = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  assert.ok(!g.features.some((x) => x.id === 'F6'));
  assertConsistent(g);
  await rejectsWith(t.post('/api/feature/delete', { project: WHALE, id: 'F6' }), 'feature_not_found', 404);
  // 删非最大 id（F2）后新建：max 仍来自 F5 → F6，已删的 F2 不复活（契约脚本同款场景）。
  await t.post('/api/feature/delete', { project: WHALE, id: 'F2' });
  const r = (await t.post('/api/feature/create', { project: WHALE, name: '后建', files: [] })) as { id: string };
  assert.equal(r.id, 'F6');
});

// ---------------------------------------------------------------- F5 重锚

test('graph 重锚 meta（F5 演示，模拟 K8 检测口径）：默认 seeds 恒 reanchor=false；演示 seeds 报失效比例与映射', async () => {
  const plain = createMockTransport();
  let g = (await plain.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  assert.equal(g.reanchor, false);
  assert.equal(g.reanchor_ratio, undefined); // K8 前的真内核形态：无比例字段

  const demo = createMockTransport(reanchorDemoSeeds());
  g = (await demo.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  assert.equal(g.reanchor, true);
  assert.equal(g.reanchor_ratio, 1 / 3); // 6 个已存坐标里 2 个失效（deprecated/legacy 已改名）
  assert.deepEqual(g.reanchor_mappings, [
    { from: 'file:lib/deprecated.mjs', to: 'file:lib/watchlist.mjs' },
    { from: 'file:lib/legacy.mjs', to: 'file:lib/util.mjs' },
  ]);
  // 无演示数据的项目不受影响。
  const hippo = (await demo.get('/api/graph?project=mock%3A%2F%2Fdsh-hippo')) as Graph;
  assert.equal(hippo.reanchor, false);
  assert.equal(hippo.reanchor_mappings, undefined);
});

test('reanchor/confirm：把确认的改名落进布局坐标，此后 graph 不再报失效；校验与错误路径', async () => {
  const t = createMockTransport(reanchorDemoSeeds());
  const g0 = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  const mappings = g0.reanchor_mappings!;
  const old = (await t.get(`/api/layout?project=${encodeURIComponent(WHALE)}`)) as { positions: Record<string, { x: number; y: number }> };
  assert.deepEqual(await t.post('/api/reanchor/confirm', { project: WHALE, mappings }), { ok: true });
  const after = (await t.get(`/api/layout?project=${encodeURIComponent(WHALE)}`)) as typeof old;
  // 旧 key 坐标原样搬到新 key（确认后才改写，位置不变）。
  assert.ok(after.positions['file:lib/watchlist.mjs'], '改名后新 key 有坐标');
  assert.equal(after.positions['file:lib/deprecated.mjs'], undefined);
  assert.deepEqual(after.positions['file:lib/watchlist.mjs'], old.positions['file:lib/deprecated.mjs']);
  const g1 = (await t.get(`/api/graph?project=${encodeURIComponent(WHALE)}`)) as Graph;
  assert.equal(g1.reanchor, false);
  assert.equal(g1.reanchor_ratio, undefined);
  // 幂等：再确认一次同样的映射不报错、坐标不动。
  assert.deepEqual(await t.post('/api/reanchor/confirm', { project: WHALE, mappings }), { ok: true });
  const after2 = (await t.get(`/api/layout?project=${encodeURIComponent(WHALE)}`)) as typeof old;
  assert.deepEqual(after2.positions['file:lib/watchlist.mjs'], old.positions['file:lib/deprecated.mjs']);
  // 校验：缺 project / mappings 非数组 / 元素形状不对 / 项目未打开。
  await rejectsWith(t.post('/api/reanchor/confirm', { mappings: [] }), 'bad_param', 400);
  await rejectsWith(t.post('/api/reanchor/confirm', { project: WHALE, mappings: 'x' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/reanchor/confirm', { project: WHALE, mappings: [{ from: 'a' }] }), 'bad_param', 400);
  await rejectsWith(t.post('/api/reanchor/confirm', { project: 'mock://nope', mappings: [] }), 'project_not_open', 404);
});


test('events（S4 dashboard 数据通道）：只读恒空、已初始化给 seed 事件、since 切片、写操作追加', async () => {
  const t = createMockTransport();
  // 契约 §4：只读项目恒返回 {events:[],total:0}。
  const ro = (await t.get('/api/events?project=mock%3A%2F%2Fdsh-hippo')) as { events: unknown[]; total: number };
  assert.deepEqual(ro, { events: [], total: 0 });
  // whale（initialized）：seed 事件按文件序返回，refs.kind 原样。
  const all = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}`)) as {
    events: { at: string; kind: string; actor: string; sum: string }[];
    total: number;
  };
  assert.equal(all.total, all.events.length);
  assert.ok(all.events.length >= 3, `seed 事件至少 3 条（实际 ${all.events.length}）`);
  // 文件序 = 时间序（events.jsonl 只追加）：首条最旧、末条最新。
  assert.ok(all.events.every((e, i) => i === 0 || all.events[i - 1]!.at <= e.at), '事件按 at 升序');
  // 末条 = 体检记录种子派生的 check 事件（M2 第 5 轮：F2 失败记录 at 最晚；refs.result 原样）。
  assert.equal(all.events[all.events.length - 1]!.kind, 'check');
  const lastCheck = all.events[all.events.length - 1]! as unknown as { refs?: { result?: string; feature?: string } };
  assert.equal(lastCheck.refs?.result, 'fail');
  assert.equal(lastCheck.refs?.feature, 'F2');
  assert.equal(all.events.filter((e) => e.kind === 'check').length, 3, '三条体检记录各派生一条事件');
  assert.ok(all.events.some((e) => e.kind === 'feature' && e.sum.includes('夜班自动化')));
  // since 切片：跳过前 1 条后数量 -1；since 超过总数给空。
  const tail = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}&since=1`)) as typeof all;
  assert.equal(tail.total, all.total);
  assert.equal(tail.events.length, all.events.length - 1);
  assert.deepEqual(tail.events[0], all.events[1]);
  const beyond = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}&since=${all.total + 5}`)) as typeof all;
  assert.deepEqual(beyond.events, []);
  // 错误路径：since 非非负整数 → bad_param；项目未打开 → project_not_open。
  await rejectsWith(t.get(`/api/events?project=${encodeURIComponent(WHALE)}&since=-1`), 'bad_param', 400);
  await rejectsWith(t.get(`/api/events?project=${encodeURIComponent(WHALE)}&since=x`), 'bad_param', 400);
  await rejectsWith(t.get('/api/events'), 'bad_param', 400);
  await rejectsWith(t.get('/api/events?project=mock%3A%2F%2Fnope'), 'project_not_open', 404);
  // feature/create 追加事件（契约：events.jsonl 只追加；只追加，不改旧行）。
  const before = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}`)) as typeof all;
  await t.post('/api/feature/create', { project: WHALE, name: '演示功能', files: ['lib/demo.mjs'] });
  const after = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}`)) as typeof all;
  assert.equal(after.total, before.total + 1);
  assert.equal(after.total, after.events.length);
  const last = after.events[after.events.length - 1]!;
  assert.equal(last.kind, 'feature');
  assert.ok(last.sum.includes('演示功能'));
  assert.match(last.at, /^\d{4}-\d{2}-\d{2}T/);
  // 旧行原样保留（只追加语义）。
  assert.deepEqual(after.events.slice(0, before.total), before.events);
});

// ---- S5：工作区（同语义路由）----

type WsSaved = { ok: boolean; name: string; savedAt: string; initialized: boolean };
type WsList = { workspaces: { name: string; savedAt: string; projects: number }[] };
type WsLoaded = { name: string; projects: unknown[]; savedAt: string };
type EvPage = { events: { kind: string; sum: string; refs?: Record<string, unknown> }[]; total: number };
const wsList = (t: ReturnType<typeof createMockTransport>, project: string) =>
  t.get(`/api/workspace/list?project=${encodeURIComponent(project)}`) as Promise<WsList>;

test('workspace：save→list→load round-trip；同名覆盖；大小写变体归一', async () => {
  const t = createMockTransport();
  const projects = [
    { path: WHALE, camera: { x: -120, y: 40, z: 0.8 }, layers: ['feature', 'code'], mode: 'work', selected: 'feature:F1' },
    { path: 'mock://dsh-hippo', camera: { x: 0, y: 0, z: 1 }, layers: ['feature'], mode: 'badge' },
  ];
  const saved = (await t.post('/api/workspace/save', { project: WHALE, name: ' 巡检 ', projects })) as WsSaved;
  assert.equal(saved.ok, true);
  assert.equal(saved.name, '巡检', 'name trim 归一');
  assert.match(saved.savedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(saved.initialized, false, 'whale 预置已初始化 → 本次没有惰性建骨架');
  assert.deepEqual(await wsList(t, WHALE), { workspaces: [{ name: '巡检', savedAt: saved.savedAt, projects: 2 }] });
  const loaded = (await t.post('/api/workspace/load', { project: WHALE, name: '巡检' })) as WsLoaded;
  assert.deepEqual(loaded, { name: '巡检', projects, savedAt: saved.savedAt });
  // 切换幂等：重复 load 响应相同，且返回的是副本（改返回值不串改存储）。
  (loaded.projects[0] as { mode: string }).mode = 'badge';
  const again = (await t.post('/api/workspace/load', { project: WHALE, name: '巡检' })) as WsLoaded;
  assert.deepEqual(again, { name: '巡检', projects, savedAt: saved.savedAt });
  // 同名覆盖（内容整体替换）+ 大小写变体归一（新拼写生效、仍单条目）。
  await t.post('/api/workspace/save', { project: WHALE, name: '巡检', projects: [] });
  await t.post('/api/workspace/save', { project: WHALE, name: 'Demo', projects: [] });
  await t.post('/api/workspace/save', { project: WHALE, name: 'demo', projects: [] });
  const list2 = await wsList(t, WHALE);
  assert.deepEqual(list2.workspaces.map((w) => [w.name, w.projects]), [['demo', 0], ['巡检', 0]]);
  const loaded2 = (await t.post('/api/workspace/load', { project: WHALE, name: 'DEMO' })) as WsLoaded;
  assert.equal(loaded2.name, 'demo', '按大小写折叠命中，返回存储的规范拼写');
});

test('workspace：只读项目 save 惰性转 initialized 并落事件；delete 落事件；list 空态', async () => {
  const t = createMockTransport();
  const ro = 'mock://never-opened-before';
  await t.post('/api/project/open', { path: ro });
  assert.deepEqual(await wsList(t, ro), { workspaces: [] });
  const saved = (await t.post('/api/workspace/save', { project: ro, name: '首存', projects: [
    { path: ro, camera: { x: 0, y: 0, z: 1 }, layers: ['feature'], mode: 'badge' },
  ] })) as WsSaved;
  assert.equal(saved.initialized, true);
  const ev = (await t.get(`/api/events?project=${encodeURIComponent(ro)}`)) as EvPage;
  assert.equal(ev.total, 1);
  assert.equal(ev.events[0]!.kind, 'workspace');
  assert.deepEqual(ev.events[0]!.refs, { workspace: '首存', projects: 1 });
  assert.ok(ev.events[0]!.sum.includes('首存'));
  assert.deepEqual(await t.post('/api/workspace/delete', { project: ro, name: '首存' }), { ok: true });
  const ev2 = (await t.get(`/api/events?project=${encodeURIComponent(ro)}`)) as EvPage;
  assert.equal(ev2.total, 2);
  assert.equal(ev2.events[1]!.kind, 'workspace');
  assert.deepEqual(ev2.events[1]!.refs, { workspace: '首存' });
  assert.deepEqual(await wsList(t, ro), { workspaces: [] });
});

test('workspace 错误路径：坏名 / 坏 camera / 坏 layers / 坏 mode / 坏 selected / 未打开 / 不存在', async () => {
  const t = createMockTransport();
  const save = (body: Record<string, unknown>) => t.post('/api/workspace/save', body);
  await rejectsWith(save({ project: WHALE, projects: [] }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'a/b', projects: [] }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'x' }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'x', projects: [
    { path: 'p', camera: { x: 0, y: 0, z: 0 }, layers: ['feature'], mode: 'work' }] }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'x', projects: [
    { path: 'p', camera: { x: 0, y: 0, z: 1 }, layers: ['task'], mode: 'work' }] }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'x', projects: [
    { path: 'p', camera: { x: 0, y: 0, z: 1 }, layers: ['feature'], mode: 'focus' }] }), 'bad_param', 400);
  await rejectsWith(save({ project: WHALE, name: 'x', projects: [
    { path: 'p', camera: { x: 0, y: 0, z: 1 }, layers: ['feature'], mode: 'work', selected: 'module:r' }] }), 'bad_param', 400);
  await rejectsWith(save({ project: 'mock://nope', name: 'x', projects: [] }), 'project_not_open', 404);
  await rejectsWith(t.post('/api/workspace/load', { project: WHALE, name: 'ghost' }), 'workspace_not_found', 404);
  await rejectsWith(t.post('/api/workspace/delete', { project: WHALE, name: 'ghost' }), 'workspace_not_found', 404);
  await rejectsWith(t.get(`/api/workspace/list?project=${encodeURIComponent('mock://nope')}`), 'project_not_open', 404);
});

// ---- P2：source/bind（同语义路由）----

type BindResult = { ok: boolean; libs: Record<string, string>; initialized: boolean };

test('source/bind：libs 同名覆盖、exclude 语义不受影响、事件追加、只读惰性转 initialized', async () => {
  const t = createMockTransport();
  const bind = (body: Record<string, unknown>) => t.post('/api/source/bind', body) as Promise<BindResult>;
  // whale 预置已初始化：bind 缺省 docs → vault/，libs 全量返回（协议缺省四键 + 覆盖）。
  const r1 = await bind({ project: WHALE, lib: ' docs ', dir: 'vault/' });
  assert.equal(r1.ok, true);
  assert.equal(r1.initialized, false, 'whale 预置已初始化 → 本次没有惰性建骨架');
  assert.deepEqual(r1.libs, {
    docs: 'vault/', tasks: '.archmap/tasks/', pits: '.archmap/pits/', memory: '.archmap/memory/',
  });
  // 新 key + 同名覆盖；libs 返回的是副本（改返回值不串改存储）。
  await bind({ project: WHALE, lib: 'guide', dir: 'guide/' });
  const r3 = await bind({ project: WHALE, lib: 'docs', dir: 'docs/' });
  assert.equal(r3.libs.docs, 'docs/');
  r3.libs.docs = 'tampered';
  const r4 = await bind({ project: WHALE, lib: 'docs', dir: 'x/' });
  assert.equal(r4.libs.docs, 'x/', 'libs 副本，存储不受上一步污染');
  // 事件：四次 bind 各一条 source 事件（refs.lib/dir）。
  const ev = (await t.get(`/api/events?project=${encodeURIComponent(WHALE)}`)) as EvPage;
  const src = ev.events.filter((e) => e.kind === 'source');
  assert.equal(src.length, 4);
  assert.deepEqual(src[0]!.refs, { lib: 'docs', dir: 'vault/' });
  assert.deepEqual(src[3]!.refs, { lib: 'docs', dir: 'x/' });
  assert.ok(src[3]!.sum.includes('docs → x/'));
  // 只读项目 bind → 惰性转 initialized 且事件落盘（appendEvent 只记 initialized 态）。
  const ro = 'mock://never-bound';
  await t.post('/api/project/open', { path: ro });
  const rb = await bind({ project: ro, lib: 'docs', dir: 'vault/' });
  assert.equal(rb.initialized, true);
  const ev2 = (await t.get(`/api/events?project=${encodeURIComponent(ro)}`)) as EvPage;
  assert.equal(ev2.total, 1);
  assert.equal(ev2.events[0]!.kind, 'source');
});

test('source/bind 错误路径：缺/空/越界 lib、非法 dir、未打开、405', async () => {
  const t = createMockTransport();
  const bind = (body: Record<string, unknown>) => t.post('/api/source/bind', body);
  await rejectsWith(bind({ project: WHALE, dir: 'd/' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: '  ', dir: 'd/' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'x'.repeat(4097), dir: 'd/' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs', dir: ' ' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs', dir: '/abs' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs', dir: 'C:/x' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs', dir: 'a\\b' }), 'bad_param', 400);
  await rejectsWith(bind({ project: WHALE, lib: 'docs', dir: 'a/../b' }), 'bad_param', 400);
  await rejectsWith(bind({ lib: 'docs', dir: 'd/' }), 'bad_param', 400);
  await rejectsWith(bind({ project: 'mock://nope', lib: 'docs', dir: 'd/' }), 'project_not_open', 404);
  await rejectsWith(t.get('/api/source/bind'), 'method_not_allowed', 405);
});

test('tasks（M2 契约 §task）：列表/过滤/CRUD 与只读项目恒空', async () => {
  const t = createMockTransport();
  const q = encodeURIComponent;
  // whale（initialized）seed 带 7 条演示任务；hippo（readonly）恒空（无 .archmap/ 就没有任务库）。
  const whale = (await t.get(`/api/tasks?project=${qp(WHALE)}`)) as { tasks: { id: string; tri: string }[]; total: number };
  assert.equal(whale.total, 7);
  const hippo = (await t.get(`/api/tasks?project=${qp('mock://dsh-hippo')}`)) as { tasks: unknown[]; total: number };
  assert.deepEqual(hippo, { tasks: [], total: 0 });
  // 过滤：tri 白名单命中；非法值 bad_param。
  const ready = (await t.get(`/api/tasks?project=${qp(WHALE)}&tri=${q('可派发')}`)) as { total: number };
  assert.equal(ready.total, whale.tasks.filter((x) => x.tri === '可派发').length);
  await rejectsWith(t.get(`/api/tasks?project=${qp(WHALE)}&tri=bogus`), 'bad_param', 400);
  await rejectsWith(t.get('/api/tasks'), 'bad_param', 400);
  await rejectsWith(t.get('/api/tasks?project=mock://nope'), 'project_not_open', 404);
  // create：缺 title / 非法 tri → bad_param；正常创建编 id（max+1）、追加 task 事件。
  await rejectsWith(t.post('/api/task/create', { project: WHALE }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/create', { project: WHALE, title: 'x', tri: 'bogus', files: [] }), 'bad_param', 400);
  const created = (await t.post('/api/task/create', { project: WHALE, title: '  新任务 ', planned: ['F1', 'F1', 'F2'], files: [] })) as { id: string; initialized: boolean };
  assert.deepEqual(created, { id: 't8', initialized: false });
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { kind: string; refs?: Record<string, unknown> }[] };
  assert.equal(evs.events.at(-1)?.kind, 'task');
  assert.equal(evs.events.at(-1)?.refs?.task, 't8');
  // update：分诊快捷改 + 至少一项校验；delete：删除后复删 404 task_not_found。
  assert.deepEqual(await t.post('/api/task/update', { project: WHALE, id: 't8', tri: '需人工' }), { ok: true });
  const listed = (await t.get(`/api/tasks?project=${qp(WHALE)}&tri=${q('需人工')}`)) as { tasks: { id: string }[] };
  assert.ok(listed.tasks.some((x) => x.id === 't8'));
  await rejectsWith(t.post('/api/task/update', { project: WHALE, id: 't8' }), 'bad_param', 400);
  // D31 反收据（与内核同语义）：写端点拒绝 stage=待验收（白话指向提交完工证据）、
  // 校验失败零改动；其余白名单值流转照常（出待验收的人手改不在此限）。
  await rejectsWith(
    t.post('/api/task/create', { project: WHALE, title: '想直接待验收', stage: '待验收', files: [] }),
    'bad_param', 400);
  const stageOfT1 = async (): Promise<string> =>
    ((await t.get(`/api/tasks?project=${qp(WHALE)}`)) as { tasks: { id: string; stage: string }[] })
      .tasks.find((x) => x.id === 't1')!.stage;
  const stageBefore = await stageOfT1();
  await rejectsWith(t.post('/api/task/update', { project: WHALE, id: 't1', stage: '待验收' }), 'bad_param', 400);
  assert.equal(await stageOfT1(), stageBefore, 'update 拒绝置待验收零改动');
  assert.deepEqual(await t.post('/api/task/update', { project: WHALE, id: 't1', stage: '验证中' }), { ok: true });
  assert.equal(await stageOfT1(), '验证中', '其余阶段流转照常');
  assert.deepEqual(await t.post('/api/task/delete', { project: WHALE, id: 't8' }), { ok: true });
  await rejectsWith(t.post('/api/task/delete', { project: WHALE, id: 't8' }), 'task_not_found', 404);
  await rejectsWith(t.post('/api/task/update', { project: WHALE, id: 't8', tri: '可派发' }), 'task_not_found', 404);
  // 只读项目 update/delete 同内核：task_not_found 且不建骨架（mode 不变）。
  await rejectsWith(t.post('/api/task/update', { project: 'mock://dsh-hippo', id: 't1', tri: '可派发' }), 'task_not_found', 404);
  const opened = (await t.post('/api/project/open', { path: 'mock://dsh-hippo' })) as OpenResult;
  assert.equal(opened.mode, 'readonly');
});

test('派单流转（M3 R3a 契约 §task/workorder·claim·submit）：状态机前置 + 严格清单 + 演示态复跑', async () => {
  const t = createMockTransport();
  // workorder 现算：t1（planned F2/F3，F2 配 check）→ 体检基线含命令原文；只读/缺参/未知 404/400。
  const wo = (await t.get(`/api/task/workorder?project=${qp(WHALE)}&id=t1`)) as {
    task: { id: string }; docs: unknown[]; pits: unknown[]; checks: { feature: string; check: string }[];
  };
  assert.equal(wo.task.id, 't1');
  assert.ok(Array.isArray(wo.docs) && Array.isArray(wo.pits));
  assert.ok(wo.checks.some((c) => c.feature === 'F2' && c.check === 'node scripts/check-triage.mjs'), JSON.stringify(wo.checks));
  await rejectsWith(t.get('/api/task/workorder'), 'bad_param', 400);
  await rejectsWith(t.get(`/api/task/workorder?project=${qp('mock://dsh-hippo')}&id=t1`), 'task_not_found', 404);
  await rejectsWith(t.get(`/api/task/workorder?project=${qp(WHALE)}&id=tX`), 'task_not_found', 404);

  // claim 状态机（D24）：t3 可派发/待派发 → 领取成功（agent/stage/内嵌工单包）；再领/已派/只读 → task_state_conflict / task_not_found。
  const claim = (await t.post('/api/task/claim', { project: WHALE, id: 't3', claimant: '鲸δ' })) as {
    agent: string; stage: string; workorder: { task: { agent: string; id: string } };
  };
  assert.equal(claim.agent, '鲸δ');
  assert.equal(claim.stage, '实现中');
  assert.equal(claim.workorder.task.agent, '鲸δ');
  await rejectsWith(t.post('/api/task/claim', { project: WHALE, id: 't3' }), 'task_state_conflict', 409);
  await rejectsWith(t.post('/api/task/claim', { project: WHALE, id: 't1' }), 'task_state_conflict', 409);
  await rejectsWith(t.post('/api/task/claim', { project: 'mock://dsh-hippo', id: 't1' }), 'task_not_found', 404);

  // submit 严格清单（D31）：无清单/缺 note（反收据）/声明集外命令/timeout 越界 → bad_param；
  // 经办不一致/未领取 → task_state_conflict；演示态复跑恒通过（同 checks/run 演示态）→ 待验收 + evidence 落档。
  await rejectsWith(t.post('/api/task/submit', { project: WHALE, id: 't3', claimant: '鲸δ' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/submit', { project: WHALE, id: 't3', claimant: '鲸δ', evidence: [] }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: 't3', claimant: '鲸δ', evidence: [{ cmd: 'git --version', exit: 0 }],
  }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: 't3', claimant: '鲸δ', evidence: [{ cmd: 'git --versionx', exit: 0, note: 'x' }],
  }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: 't3', claimant: '鲸δ', timeout_secs: 601, evidence: [{ cmd: 'git --version', exit: 0, note: 'x' }],
  }), 'bad_param', 400);
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: 't3', claimant: '别人', evidence: [{ cmd: 'git --version', exit: 0, note: 'x' }],
  }), 'task_state_conflict', 409);
  // t3 planned F4 无 check → 声明集空：任何命令都被拒（引擎绝不执行未声明命令）。
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: 't3', claimant: '鲸δ', evidence: [{ cmd: 'git --version', exit: 0, note: 'x' }],
  }), 'bad_param', 400);
  // 新任务挂 F1（check=node --version）：claim → submit 全过 → 待验收 + evidence 落档。
  const created = (await t.post('/api/task/create', {
    project: WHALE, title: '派单演练', tri: '可派发', planned: ['F1'], files: [],
  })) as { id: string };
  await t.post('/api/task/claim', { project: WHALE, id: created.id, claimant: '鲸δ' });
  const sub = (await t.post('/api/task/submit', {
    project: WHALE, id: created.id, claimant: '鲸δ',
    evidence: [{ cmd: 'node --version', exit: 3, note: '会话日志 line 12' }],
  })) as {
    accepted: boolean; stage: string;
    results: { ok: boolean; mismatch: boolean; declared_exit: number; exit: number; ref: string; note: string }[];
  };
  assert.equal(sub.accepted, true);
  assert.equal(sub.stage, '待验收');
  assert.deepEqual(
    { ok: sub.results[0].ok, mismatch: sub.results[0].mismatch, declared: sub.results[0].declared_exit, exit: sub.results[0].exit },
    { ok: true, mismatch: true, declared: 3, exit: 0 },
    '演示态复跑按通过模拟：判定以复跑为准，申报 3 如实标 mismatch');
  assert.equal(sub.results[0].ref, 'F1');
  assert.equal(sub.results[0].note, '会话日志 line 12');
  const listed = (await t.get(`/api/tasks?project=${qp(WHALE)}`)) as {
    tasks: { id: string; stage: string; evidence?: string[] }[];
  };
  const mine = listed.tasks.find((x) => x.id === created.id)!;
  assert.equal(mine.stage, '待验收');
  assert.equal(mine.evidence?.length, 1);
  assert.ok(mine.evidence![0]!.includes('"note":"会话日志 line 12"'), mine.evidence![0]);
  // 待验收后再 submit / 未领取就 submit → task_state_conflict（状态机不动）。
  await rejectsWith(t.post('/api/task/submit', {
    project: WHALE, id: created.id, claimant: '鲸δ', evidence: [{ cmd: 'node --version', exit: 0, note: 'x' }],
  }), 'task_state_conflict', 409);
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as {
    events: { kind: string; sum: string; refs?: Record<string, unknown> }[];
  };
  assert.ok(evs.events.some((e) => e.kind === 'task' && e.sum === '领取任务「派单演练」'));
  assert.ok(evs.events.some((e) => e.kind === 'task' && e.sum === '提交待验收「派单演练」'));
  assert.ok(evs.events.some((e) => e.kind === 'check' && e.refs?.task === created.id));
});

test('任务风险三计数（M3 R3b 契约 §tasks 可选 risk 字段，D25）：现算 + 确定性 + 与工单包同源 + claim 内嵌', async () => {
  const t = createMockTransport();
  type Risk = { files: number; pits: number; stale_docs: number };
  const listOnce = () => t.get(`/api/tasks?project=${qp(WHALE)}`) as Promise<{ tasks: { id: string; risk?: Risk }[] }>;
  // t1（planned F2/F3 + files 2 个与 F2 挂载重叠）：文件并集 3（triage/rules/ledger 去重）、
  // 路上的坑 1（p5 未修挂 feature:F2）、文档过期 2（分诊三层漏斗 + 分诊规则与例外——都挂
  // F2 且 mtime 晚于 F2 最近一次通过 09:02+08；M3 R5b 起冲突演示素材加了第二篇；其后 21:30
  // 失败记录不充通过基线）。
  const l1 = await listOnce();
  const t1 = l1.tasks.find((x) => x.id === 't1')!;
  assert.deepEqual(t1.risk, { files: 3, pits: 1, stale_docs: 2 }, JSON.stringify(t1.risk));
  // t3（planned F4 无体检记录）：挂载文件 2、无未修坑命中、F4 无通过记录 → 过期按 0 计入
  //（D25 定稿：无基线的风险由健康徽标表达，不在本计数重复）。
  const t3 = l1.tasks.find((x) => x.id === 't3')!;
  assert.deepEqual(t3.risk, { files: 2, pits: 0, stale_docs: 0 }, JSON.stringify(t3.risk));
  // 确定性：两次读取 risk 逐值一致（同一输入同一演示数据）。
  const l2 = await listOnce();
  assert.deepEqual(l2.tasks.find((x) => x.id === 't1')!.risk, t1.risk);
  // 与工单包同源：risk.pits = 工单包「路上的坑」条数（同一命中集合推导）。
  const wo = (await t.get(`/api/task/workorder?project=${qp(WHALE)}&id=t1`)) as { pits: { id: string }[] };
  assert.equal(t1.risk!.pits, wo.pits.length);
  assert.deepEqual(wo.pits.map((p) => p.id), ['p5']);
  // claim 响应内嵌 risk（D25）：领取前后值一致——claim 只写 agent/stage，不动挂载结构。
  const claim = (await t.post('/api/task/claim', { project: WHALE, id: 't3', claimant: '鲸δ' })) as { risk?: Risk };
  assert.deepEqual(claim.risk, { files: 2, pits: 0, stale_docs: 0 }, JSON.stringify(claim.risk));
});

test('docs（M2 契约 §docs）：只读索引与单篇正文', async () => {
  const t = createMockTransport();
  const q = encodeURIComponent;
  const list = (await t.get(`/api/docs?project=${qp(WHALE)}`)) as { bind: string; total: number; skipped: number; docs: { path: string; title: string }[] };
  assert.equal(list.bind, 'docs/');
  assert.equal(list.total, 6); // M3 R5b 起增「分诊规则与例外」（conflict 演示素材，挂 F2）
  assert.equal(list.skipped, 0);
  const readme = list.docs.find((d) => d.path === 'docs/README.md');
  assert.equal(readme?.title, 'README');
  const detail = (await t.get(`/api/doc?project=${qp(WHALE)}&path=${q('docs/adr/001-junction.md')}`)) as { title: string; body: string };
  assert.equal(detail.title, 'NTFS junction 决策');
  assert.match(detail.body, /junction/);
  // 越界/缺 path → bad_param（同内核口径）。
  await rejectsWith(t.get(`/api/doc?project=${qp(WHALE)}&path=${q('lib/watchlist.mjs')}`), 'bad_param', 400);
  await rejectsWith(t.get(`/api/doc?project=${qp(WHALE)}`), 'bad_param', 400);
  await rejectsWith(t.get(`/api/tasks`), 'bad_param', 400);
});

test('pits（M2 契约 §pit）：列表/过滤/CRUD 与只读项目恒空', async () => {
  const t = createMockTransport();
  const q = encodeURIComponent;
  // whale（initialized）seed 带 5 条演示坑；hippo（readonly）恒空（无 .archmap/ 就没有坑库）。
  const whale = (await t.get(`/api/pits?project=${qp(WHALE)}`)) as { pits: { id: string; state: string }[]; total: number };
  assert.equal(whale.total, 5);
  const hippo = (await t.get(`/api/pits?project=${qp('mock://dsh-hippo')}`)) as { pits: unknown[]; total: number };
  assert.deepEqual(hippo, { pits: [], total: 0 });
  // 过滤：state 白名单命中；非法值 bad_param。
  const fixed = (await t.get(`/api/pits?project=${qp(WHALE)}&state=${q('已修')}`)) as { pits: { id: string }[]; total: number };
  assert.equal(fixed.total, whale.pits.filter((x) => x.state === '已修').length);
  await rejectsWith(t.get(`/api/pits?project=${qp(WHALE)}&state=bogus`), 'bad_param', 400);
  await rejectsWith(t.get('/api/pits'), 'bad_param', 400);
  await rejectsWith(t.get('/api/pits?project=mock://nope'), 'project_not_open', 404);
  // create：缺 title / 非法三态 / 挂载 key 非法 → bad_param；正常创建编 id（max+1）、追加 pit 事件。
  await rejectsWith(t.post('/api/pit/create', { project: WHALE }), 'bad_param', 400);
  await rejectsWith(t.post('/api/pit/create', { project: WHALE, title: 'x', state: 'bogus' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/pit/create', { project: WHALE, title: 'x', mounts: ['F6'] }), 'bad_param', 400);
  await rejectsWith(t.post('/api/pit/create', { project: WHALE, title: 'x', mounts: ['file:'] }), 'bad_param', 400);
  await rejectsWith(t.post('/api/pit/create', { project: WHALE, title: 'x', mounts: ['dir:../up'] }), 'bad_param', 400);
  const created = (await t.post('/api/pit/create', {
    project: WHALE, title: '  新坑 ', state: '未修', mounts: ['dir:', 'feature:F1', 'dir:'],
    verify: 1,
  })) as { id: string; initialized: boolean };
  assert.deepEqual(created, { id: 'p6', initialized: false });
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { kind: string; refs?: Record<string, unknown> }[] };
  assert.equal(evs.events.at(-1)?.kind, 'pit');
  assert.equal(evs.events.at(-1)?.refs?.pit, 'p6');
  // update：三态快捷改 + 挂载重写 + 至少一项校验 + vcmd 三态；delete：删除后复删 404 pit_not_found。
  assert.deepEqual(await t.post('/api/pit/update', { project: WHALE, id: 'p6', state: '已绕过', vcmd: 'npm test' }), { ok: true });
  const listed = (await t.get(`/api/pits?project=${qp(WHALE)}`)) as { pits: { id: string; state: string; vcmd: string | null; mounts: string[] }[] };
  const p6 = listed.pits.find((x) => x.id === 'p6');
  assert.equal(p6?.state, '已绕过');
  assert.equal(p6?.vcmd, 'npm test');
  assert.deepEqual(p6?.mounts, ['dir:', 'feature:F1'], '挂载去重保序');
  await rejectsWith(t.post('/api/pit/update', { project: WHALE, id: 'p6' }), 'bad_param', 400);
  assert.deepEqual(await t.post('/api/pit/update', { project: WHALE, id: 'p6', vcmd: null }), { ok: true });
  const cleared = (await t.get(`/api/pits?project=${qp(WHALE)}`)) as { pits: { id: string; vcmd: string | null }[] };
  assert.equal(cleared.pits.find((x) => x.id === 'p6')?.vcmd, null);
  assert.deepEqual(await t.post('/api/pit/delete', { project: WHALE, id: 'p6' }), { ok: true });
  await rejectsWith(t.post('/api/pit/delete', { project: WHALE, id: 'p6' }), 'pit_not_found', 404);
  await rejectsWith(t.post('/api/pit/update', { project: WHALE, id: 'p6', state: '已修' }), 'pit_not_found', 404);
  // 只读项目 update/delete 同内核：pit_not_found 且不建骨架（mode 不变）。
  await rejectsWith(t.post('/api/pit/update', { project: 'mock://dsh-hippo', id: 'p1', state: '已修' }), 'pit_not_found', 404);
  const opened = (await t.post('/api/project/open', { path: 'mock://dsh-hippo' })) as OpenResult;
  assert.equal(opened.mode, 'readonly');
});

test('memory（M2 契约 §memory）：两层列表/CRUD/遗忘回滚/开关与只读口径', async () => {
  const t = createMockTransport();
  // whale（initialized）seed 带 5 条演示项目知识 + 4 条个人记忆；hippo（readonly）项目层恒空、个人层照常。
  const whale = (await t.get(`/api/memory?project=${qp(WHALE)}`)) as {
    personal: { id: string }[]; project: { id: string; life: string }[]; prefs: { learn_paused: boolean; inject_paused: boolean }; total: number;
  };
  assert.equal(whale.project.length, 5);
  assert.equal(whale.personal.length, 4);
  assert.deepEqual(whale.prefs, { learn_paused: false, inject_paused: false });
  assert.equal(whale.total, 9);
  const hippo = (await t.get(`/api/memory?project=${qp('mock://dsh-hippo')}`)) as { project: unknown[]; personal: unknown[] };
  assert.deepEqual(hippo.project, [], '只读项目项目层恒空');
  assert.equal(hippo.personal.length, 4, '个人层跟人走，只读项目也照常列出');
  await rejectsWith(t.get('/api/memory'), 'bad_param', 400);
  await rejectsWith(t.get('/api/memory?project=mock://nope'), 'project_not_open', 404);
  // create：缺 title / 白名单外 kind / scope=personal 拒收 → bad_param；正常创建编 id（max+1）、追加 memory 事件。
  await rejectsWith(t.post('/api/memory/create', { project: WHALE }), 'bad_param', 400);
  await rejectsWith(t.post('/api/memory/create', { project: WHALE, title: 'x', kind: '自创' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/memory/create', { project: WHALE, title: 'x', life: '永恒' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/memory/create', { project: WHALE, title: 'x', scope: 'personal' }), 'bad_param', 400);
  const created = (await t.post('/api/memory/create', {
    project: WHALE, title: '  新知识 ', kind: '项目模型', mounts: ['dir:', 'feature:F1', 'dir:'],
    verify: 1, inj: '常驻',
  })) as { id: string; initialized: boolean };
  assert.deepEqual(created, { id: 'm6', initialized: false });
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { kind: string; refs?: Record<string, unknown> }[] };
  assert.equal(evs.events.at(-1)?.kind, 'memory');
  assert.equal(evs.events.at(-1)?.refs?.memory, 'm6');
  // update：内容字段纠正；生命周期语义——遗忘=life 落已作废 + was 记遗忘前；恢复=改回 + was 清。
  assert.deepEqual(await t.post('/api/memory/update', { project: WHALE, id: 'm6', how: '新做法' }), { ok: true });
  assert.deepEqual(await t.post('/api/memory/update', { project: WHALE, id: 'm6', life: '已确认' }), { ok: true });
  assert.deepEqual(await t.post('/api/memory/update', { project: WHALE, id: 'm6', life: '已作废' }), { ok: true });
  const forgotten = (await t.get(`/api/memory?project=${qp(WHALE)}`)) as { project: { id: string; life: string; was: string | null }[] };
  const m6 = forgotten.project.find((x) => x.id === 'm6')!;
  assert.equal(m6.life, '已作废');
  assert.equal(m6.was, '已确认', 'was 记遗忘前的值（软删可回滚）');
  // 演示数据里 m4 本来就是已作废（was=试用），恢复一条验证回滚清 was。
  assert.deepEqual(await t.post('/api/memory/update', { project: WHALE, id: 'm4', life: '试用' }), { ok: true });
  const restored = (await t.get(`/api/memory?project=${qp(WHALE)}`)) as { project: { id: string; life: string; was: string | null }[] };
  const m4 = restored.project.find((x) => x.id === 'm4')!;
  assert.equal(m4.life, '试用');
  assert.equal(m4.was, null, '恢复后 was 清 null');
  await rejectsWith(t.post('/api/memory/update', { project: WHALE, id: 'm6' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/memory/update', { project: WHALE, id: 'mX', life: '已确认' }), 'memory_not_found', 404);
  // 个人层（scope=personal）：纠正写实例级共享层，跨项目同列；事件带 scope=personal。
  assert.deepEqual(await t.post('/api/memory/update', {
    project: WHALE, id: 'm1', scope: 'personal', why: '新原因',
  }), { ok: true });
  const again = (await t.get(`/api/memory?project=${qp('mock://dsh-hippo')}`)) as { personal: { id: string; why: string }[] };
  assert.equal(again.personal.find((x) => x.id === 'm1')?.why, '新原因', '个人层跨项目一致（跟人走）');
  const evs2 = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { refs?: Record<string, unknown> }[] };
  assert.equal(evs2.events.at(-1)?.refs?.scope, 'personal');
  // 个人层永久删除；复删 404 memory_not_found。
  assert.deepEqual(await t.post('/api/memory/delete', { project: WHALE, id: 'm1', scope: 'personal' }), { ok: true });
  await rejectsWith(t.post('/api/memory/delete', { project: WHALE, id: 'm1', scope: 'personal' }), 'memory_not_found', 404);
  // 只读项目 update/delete 同内核：memory_not_found（项目层）且 mode 不变。
  await rejectsWith(t.post('/api/memory/update', { project: 'mock://dsh-hippo', id: 'm2', life: '已确认' }), 'memory_not_found', 404);
  // prefs：开关读写、缺开关 bad_param、实际变化才追加事件。
  await rejectsWith(t.post('/api/memory/prefs', { project: WHALE }), 'bad_param', 400);
  const prefs = (await t.post('/api/memory/prefs', { project: WHALE, learn_paused: true })) as { learn_paused: boolean; inject_paused: boolean };
  assert.deepEqual(prefs, { ok: true, learn_paused: true, inject_paused: false, initialized: false });
  const back = (await t.get(`/api/memory?project=${qp(WHALE)}`)) as { prefs: { learn_paused: boolean } };
  assert.equal(back.prefs.learn_paused, true);
  const evs3 = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { refs?: Record<string, unknown>; sum?: string }[] };
  assert.equal(evs3.events.at(-1)?.refs?.pref, 'memory');
  assert.match(evs3.events.at(-1)?.sum ?? '', /暂停从工作学习/);
  // 只读项目 prefs 照常可用（mock 内存态同语义）。
  assert.deepEqual(await t.post('/api/memory/prefs', { project: 'mock://dsh-hippo', inject_paused: true }), {
    ok: true, learn_paused: false, inject_paused: true, initialized: false,
  });
});

const qp = (pp: string) => encodeURIComponent(pp);

test('inbox（M2 契约 §inbox）：候选演示种子 + 忽略剔除 + triage 计数 + 只读空表', async () => {
  const t = createMockTransport();
  const r = (await t.get(`/api/inbox?project=${qp(WHALE)}`)) as {
    provider: string; candidates: { id: string; type: string; adopt: { endpoint: string; body?: object } | null }[];
    submitted: { id: string; type: string; payload: Record<string, unknown>; by: string }[];
    dismissed: { id: string }[]; triage: { id: string; tri: string }[];
    count: { candidates: number; submitted: number; triage: number; total: number };
  };
  assert.equal(r.provider, 'rules', '候选生成器标识 = rules（无模型参与）');
  // whale 演示种子：四类候选齐备（聚簇/文档引用失联/坑验证提醒/任务停滞）+ conflict 候选
  //（M3 R5b，D27：F2 通过后两份归属文档被改动——seed.conflicts 同源生成，排序在最后）。
  const ids = r.candidates.map((c) => c.id);
  assert.deepEqual(ids, ['cluster:lib', 'docref:t3', 'pitverify:p4', 'taskstall:t3', 'conflict:F2']);
  assert.equal(r.candidates.find((c) => c.id === 'taskstall:t3')?.adopt, null, '跟进没有确定性写动作（adopt=null）');
  assert.equal(r.candidates.find((c) => c.id === 'cluster:lib')?.adopt?.endpoint, '/api/feature/create');
  // conflict 候选文案 = 内核 D27 白话逐字（title/suggest/evidence/采纳=复检该功能）。
  const cf = r.candidates.find((c) => c.id === 'conflict:F2')!;
  assert.equal(cf.type, 'conflict');
  assert.equal(cf.adopt?.endpoint, '/api/checks/run');
  assert.deepEqual(cf.adopt && (cf.adopt.body as object), { feature: 'F2' });
  const cfFull = (await t.get(`/api/inbox?project=${qp(WHALE)}`)) as { candidates: { id: string; title: string; suggest: string; evidence: string[] }[] };
  const c2 = cfFull.candidates.find((c) => c.id === 'conflict:F2')!;
  assert.equal(c2.title, '功能「分诊漏斗」体检通过后有 2 份相关文档被改动');
  assert.equal(c2.suggest, '体检通过后有 2 份相关文档被改动，结论可能过期，请重新体检确认。');
  assert.ok(c2.evidence.includes('docs/design/分诊三层漏斗.md（体检通过之后被改动）'));
  assert.ok(c2.evidence.includes('docs/design/分诊规则与例外.md（体检通过之后被改动）'));
  assert.ok(c2.evidence.some((e) => e.startsWith('最近一次体检通过：')));
  assert.deepEqual(r.triage.map((x) => x.id), ['t6'], 'tri<2 任务进待分诊区');
  // 暂存候选单列（M3 R1b 加字段）：submitted 不进 total（契约 total 语义不变）。
  // M3 R6b 起 whale seed 带 spec:1 + harvest:1；P4 起追加 generate:1（功能图候选演示种子）。
  assert.deepEqual(r.count, { candidates: 5, submitted: 3, triage: 1, total: 6 });
  assert.equal(r.submitted[0]?.id, 'spec:1');
  assert.equal(r.submitted[0]?.type, 'spec');
  assert.equal(r.submitted[0]?.by, 'agent');
  assert.deepEqual((r.submitted[0]?.payload as { spec: { title: string } }).spec.title, 'radar 兜底直进台账', 'payload 引擎不解释、原样透出');
  assert.equal(r.submitted[1]?.id, 'harvest:1');
  assert.equal(r.submitted[1]?.type, 'harvest');
  // P4：generate 候选原样透出（features/flowEdges/tasks 三数组 + 宿主编排 meta）。
  const gen = r.submitted[2]!;
  assert.equal(gen.id, 'generate:1');
  assert.equal(gen.type, 'generate');
  assert.equal(gen.by, 'dsh-spyhop');
  const genPayload = gen.payload as { features: { name: string; files: string[] }[]; flowEdges: object[]; tasks: object[]; meta: { via: string } };
  assert.equal(genPayload.features.length, 2);
  assert.equal(genPayload.flowEdges.length, 2);
  assert.equal(genPayload.tasks.length, 1);
  assert.equal(genPayload.meta.via, 'host-service');
  // 只读项目：空表 200（契约：无 .archmap/ 就没有收件箱）。
  const ro = (await t.get(`/api/inbox?project=${qp('mock://dsh-hippo')}`)) as typeof r;
  assert.deepEqual(ro.candidates, []);
  assert.deepEqual(ro.submitted, []);
  assert.deepEqual(ro.count, { candidates: 0, submitted: 0, triage: 0, total: 0 });
  // 忽略真链路：指纹落实例态 → 候选剔除、dismissed 列出、计数回落、inbox 事件追加。
  const d = (await t.post('/api/inbox/dismiss', { project: WHALE, id: 'pitverify:p4', type: 'pitverify', title: '坑验证提醒' })) as {
    ok: boolean; initialized: boolean; dismissed: { id: string; at: string }[];
  };
  assert.equal(d.ok, true);
  assert.equal(d.initialized, false);
  assert.deepEqual(d.dismissed.map((x) => x.id), ['pitverify:p4']);
  assert.equal(typeof d.dismissed[0]?.at, 'string', '忽略记录带引擎盖章时刻');
  const r2 = (await t.get(`/api/inbox?project=${qp(WHALE)}`)) as typeof r;
  assert.deepEqual(r2.candidates.map((c) => c.id), ['cluster:lib', 'docref:t3', 'taskstall:t3', 'conflict:F2']);
  assert.deepEqual(r2.dismissed.map((x) => x.id), ['pitverify:p4']);
  // P4 起 submitted 带 generate:1——规则候选的 dismiss 只动 candidates 计数，submitted 三条不动。
  assert.deepEqual(r2.count, { candidates: 4, submitted: 3, triage: 1, total: 5 });
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { kind: string; refs?: Record<string, unknown> }[] };
  assert.equal(evs.events.at(-1)?.kind, 'inbox');
  assert.equal(evs.events.at(-1)?.refs?.candidate, 'pitverify:p4');
  // 同 id 幂等：覆盖快照不叠加。
  const d2 = (await t.post('/api/inbox/dismiss', { project: WHALE, id: 'pitverify:p4', type: 'pitverify', title: 'again' })) as { dismissed: { id: string; title: string }[] };
  assert.deepEqual(d2.dismissed.map((x) => x.id), ['pitverify:p4']);
  await rejectsWith(t.post('/api/inbox/dismiss', { project: WHALE }), 'bad_param', 400);
  await rejectsWith(t.post('/api/inbox/dismiss', { project: 'mock://nowhere', id: 'x' }), 'project_not_open', 404);
  await rejectsWith(t.get('/api/inbox'), 'bad_param', 400);
  await rejectsWith(t.get(`/api/inbox?project=${qp('mock://nowhere')}`), 'project_not_open', 404);
});

test('report（M3 契约 §巡视周报）：四件演示态聚合 + 不滤忽略 + 只读全零', async () => {
  const t = createMockTransport();
  const r = (await t.get(`/api/report?project=${qp(WHALE)}`)) as {
    health: { pass: number; fail: number; stale: number; waived: number; no_check: number;
              failed: { id: string; name: string }[]; last_pass_at: string | null; last_fail_at: string | null };
    docs: { count: number; recent7: number; items: { id: string; kind?: string; days: number | null; project: string }[] };
    pits: { count: number; recent7: number; items: { id: string; days: number | null }[] };
    tasks: { count: number; recent7: number; items: { id: string; days: number | null }[] };
  };
  // 三件 = 收件箱演示种子的 docref/pitverify/taskstall 同源取件（cluster 不属周报四件）。
  assert.equal(r.docs.count, 1);
  assert.equal(r.docs.items[0]?.id, 'docref:t3');
  assert.equal(r.docs.items[0]?.kind, 'missing');
  assert.equal(r.docs.items[0]?.days, null, '失联件无「成问题」时刻（不入 recent7）');
  assert.equal(r.docs.recent7, 0, '演示态不模拟时间窗（真值在内核 + contract）');
  assert.equal(r.pits.count, 1);
  assert.equal(r.pits.items[0]?.id, 'pitverify:p4');
  assert.equal(r.pits.items[0]?.days, null);
  assert.equal(r.tasks.count, 1);
  assert.equal(r.tasks.items[0]?.id, 'taskstall:t3');
  // 健康从 checks 演示态现算：F2 最近一条失败 → 失败清单与四态计数齐全（真值在内核 + contract）。
  assert.equal(r.health.fail, 1);
  assert.deepEqual(r.health.failed.map((f) => f.id), ['F2']);
  assert.equal(typeof r.health.pass, 'number');
  assert.equal(typeof r.health.stale, 'number');
  assert.equal(typeof r.health.waived, 'number');
  assert.equal(typeof r.health.no_check, 'number');
  assert.equal(typeof r.health.last_pass_at, 'string', '演示种子有通过记录 → 给最近通过时刻');
  assert.equal(typeof r.health.last_fail_at, 'string');
  // 忽略分叉口径：收件箱忽略 pitverify:p4 后，周报仍如实点名（时点快照不滤忽略）。
  await t.post('/api/inbox/dismiss', { project: WHALE, id: 'pitverify:p4', type: 'pitverify', title: '坑验证提醒' });
  const r2 = (await t.get(`/api/report?project=${qp(WHALE)}`)) as typeof r;
  assert.equal(r2.pits.count, 1, '周报不滤忽略');
  assert.equal(r2.pits.items[0]?.id, 'pitverify:p4');
  // 只读项目：四件全零 200（契约：无 .archmap/ 就没有可盘点的档案）。
  const ro = (await t.get(`/api/report?project=${qp('mock://dsh-hippo')}`)) as typeof r;
  assert.deepEqual(
    [ro.health.pass, ro.health.fail, ro.health.stale, ro.health.waived, ro.health.no_check],
    [0, 0, 0, 0, 0],
  );
  assert.equal(ro.docs.count, 0);
  assert.equal(ro.pits.count, 0);
  assert.equal(ro.tasks.count, 0);
  await rejectsWith(t.get('/api/report'), 'bad_param', 400);
  await rejectsWith(t.get(`/api/report?project=${qp('mock://nowhere')}`), 'project_not_open', 404);
});

test('source/bind dir=null（M2 第 4 轮）：解除绑定 libs 移键幂等 + 解除事件；缺 dir 字段仍 bad_param', async () => {
  const t = createMockTransport();
  await t.post('/api/source/bind', { project: WHALE, lib: 'docs', dir: 'gonedocs/' });
  const r = (await t.post('/api/source/bind', { project: WHALE, lib: 'docs', dir: null })) as { ok: boolean; libs: Record<string, string> };
  assert.equal(r.ok, true);
  assert.equal('docs' in r.libs, false, 'libs.docs 已移除');
  // 幂等：再解一次照常 ok。
  const again = (await t.post('/api/source/bind', { project: WHALE, lib: 'docs', dir: null })) as { ok: boolean };
  assert.equal(again.ok, true);
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { sum?: string }[] };
  assert.match(evs.events.at(-1)?.sum ?? '', /解除绑定 docs/);
  await rejectsWith(t.post('/api/source/bind', { project: WHALE, lib: 'docs' }), 'bad_param', 400);
});

// ---- 功能体检（M2 第 5 轮，契约 §checks）：记录内存态 + 同语义三态推导 ----

type ChecksResult = { project: string; total: number; checks: { feature: string; ok: boolean; at: string; files: string[] }[]; features: { feature: string; state: string; last_ok: boolean | null; changed: string[] }[] };

test('checks GET（M2 第 5 轮）：种子记录 + 三态推导（绿/红/从未体检）；只读项目空表', async () => {
  const t = createMockTransport();
  const r = (await t.get(`/api/checks?project=${qp(WHALE)}`)) as ChecksResult;
  assert.equal(r.total, 3, '种子三条记录');
  const by = new Map(r.features.map((f) => [f.feature, f]));
  assert.equal(by.get('F1')?.state, 'pass', 'F1 最近记录通过且挂载集未变');
  assert.equal(by.get('F2')?.state, 'fail', 'F2 最近记录失败');
  assert.equal(by.get('F6')?.state, 'stale', 'F6 配了命令但从未体检 → 待复检');
  assert.equal(by.get('F6')?.last_ok, null);
  assert.deepEqual(by.get('F3'), undefined, '未配置 check 的功能不参与（无徽标数据）');
  assert.equal(r.checks.filter((x) => x.feature === 'F2').length, 2, 'F2 两条记录（先过再挂）');
  // 只读项目（hippo seed 是 readonly）→ 空表 200。
  const ro = (await t.get('/api/checks?project=mock%3A%2F%2Fdsh-hippo')) as ChecksResult;
  assert.deepEqual(ro, { project: 'mock://dsh-hippo', total: 0, checks: [], features: [] });
  await rejectsWith(t.get('/api/checks'), 'bad_param', 400);
  await rejectsWith(t.get(`/api/checks?project=${qp('mock://nowhere')}`), 'project_not_open', 404);
});

test('conflict 演示（M3 R5b，D27）：features[].conflict 与收件箱候选同源 seed + 复检归零', async () => {
  const t = createMockTransport();
  type Risk = { feature: string; state?: string; conflict?: { docs: string[]; base_at: string } };
  const featOf = async (): Promise<Map<string, Risk>> => {
    const r = (await t.get(`/api/checks?project=${qp(WHALE)}`)) as ChecksResult;
    return new Map(r.features.map((f) => [f.feature, f as Risk]));
  };
  // F2 带 conflict（seed.conflicts 同源：两份文档 + base_at = 最近一次通过 09:02+08）；
  // 三态不受影响（fail 照判——黄条是判据③的叠加信号）；F1/F6 无信号无键。
  const by = await featOf();
  assert.deepEqual(by.get('F2')?.conflict, {
    docs: ['docs/design/分诊三层漏斗.md', 'docs/design/分诊规则与例外.md'],
    base_at: '2026-11-13T09:02:00+08:00',
  });
  assert.equal(by.get('F2')?.state, 'fail', '冲突不改三态推导');
  assert.equal('conflict' in (by.get('F1') ?? {}), false, 'F1 无信号无键');
  assert.equal('conflict' in (by.get('F6') ?? {}), false, 'F6 无通过记录不警');
  // 复检归零（演示口径：新通过记录晚于 base_at → 信号消）：F2 复检通过后 conflict 消失、
  // 收件箱 conflict 候选同消（两处同一份 active 判定；真值在内核 + contract.py）。
  const run = (await t.post('/api/checks/run', { project: WHALE, feature: 'F2' })) as { ok: boolean };
  assert.equal(run.ok, true);
  const after = await featOf();
  assert.equal('conflict' in (after.get('F2') ?? {}), false, '复检通过后 conflict 归零（演示）');
  assert.equal(after.get('F2')?.state, 'pass', '复检通过回绿');
  const inbox = (await t.get(`/api/inbox?project=${qp(WHALE)}`)) as { candidates: { id: string }[] };
  assert.equal(inbox.candidates.some((c) => c.id === 'conflict:F2'), false, '候选同消');
});

test('checks/run（M2 第 5 轮）：run-all 只跑配置了 check 的功能 + 记录与 check 事件落内存；点名未配置/不存在/只读/元字符同语义拒绝', async () => {
  const t = createMockTransport();
  const r = (await t.post('/api/checks/run', { project: WHALE })) as { ok: boolean; ran: number; results: { feature: string; ok: boolean; exit: number }[] };
  assert.equal(r.ok, true);
  assert.equal(r.ran, 3, 'F1/F2/F6 配了 check');
  assert.ok(r.results.every((x) => x.ok && x.exit === 0), 'mock 演示态按通过模拟');
  const after = (await t.get(`/api/checks?project=${qp(WHALE)}`)) as ChecksResult;
  assert.equal(after.total, 6, '三条种子 + 三条新记录（只追加）');
  const by = new Map(after.features.map((f) => [f.feature, f]));
  assert.equal(by.get('F2')?.state, 'pass', '运行后 F2 归绿（mock 按通过模拟）');
  const evs = (await t.get(`/api/events?project=${qp(WHALE)}`)) as { events: { kind: string; refs?: Record<string, unknown> }[] };
  const newChecks = evs.events.filter((e) => e.kind === 'check');
  assert.equal(newChecks.length, 6, '三条种子派生 + 三条运行事件');
  // run-all 按 features.json（seed.features）顺序跑：F6 最先、F2 最后一条。
  assert.deepEqual(newChecks.slice(3).map((e) => e.refs?.feature), ['F6', 'F1', 'F2']);
  assert.equal(newChecks.at(-1)?.refs?.feature, 'F2');
  // 点名未配置 check 的功能（F3 没配）→ bad_param；不存在的功能 → feature_not_found。
  await rejectsWith(t.post('/api/checks/run', { project: WHALE, feature: 'F3' }), 'bad_param', 400);
  await rejectsWith(t.post('/api/checks/run', { project: WHALE, feature: 'F9' }), 'feature_not_found', 404);
  // timeout_secs 越界 → bad_param；缺 project → bad_param。
  await rejectsWith(t.post('/api/checks/run', { project: WHALE, timeout_secs: 0 }), 'bad_param', 400);
  await rejectsWith(t.post('/api/checks/run', { project: WHALE, timeout_secs: 601 }), 'bad_param', 400);
  await rejectsWith(t.post('/api/checks/run', {}), 'bad_param', 400);
  // 只读项目 → check_readonly（只读语义先于功能查找）。
  await rejectsWith(t.post('/api/checks/run', { project: 'mock://dsh-hippo' }), 'check_readonly', 403);
  await rejectsWith(t.post('/api/checks/run', { project: 'mock://dsh-hippo', feature: 'F1' }), 'check_readonly', 403);
  await rejectsWith(t.post('/api/checks/run', { project: 'mock://nowhere' }), 'project_not_open', 404);
});

// ---- 版本管理（M2 第 5 轮·后半，契约 §版本管理）：history 三路由同语义 ----

type HistBatch = { id: string; at: string; op: string; files: { path: string; deleted_now: boolean }[] };
type HistResult = { project: string; total: number; batches: HistBatch[] };
type HistItem = { id: string; op: string; path: string; content: string; current: string | null };

test('history GET（M2 第 5 轮·后半）：种子批次新→旧 + deleted_now 现算（t9 已删=回收站态）；只读项目空表', async () => {
  const t = createMockTransport();
  const r = (await t.get(`/api/history?project=${qp(WHALE)}`)) as HistResult;
  assert.equal(r.total, 3, '种子三个批次');
  assert.deepEqual(r.batches.map((b) => b.op), ['task/delete', 'feature/update', 'task/update'], '新→旧');
  const del = r.batches[0];
  assert.equal(del.files[0].path, '.archmap/tasks/t9.md');
  assert.equal(del.files[0].deleted_now, true, 't9 不在任务库 → 回收站态现算');
  assert.equal(r.batches[2].files[0].deleted_now, false, 't1 还在任务库');
  // 只读项目（hippo）→ 空表 200（无 .archmap/ 视为空，同内核口径）。
  const ro = (await t.get('/api/history?project=mock%3A%2F%2Fdsh-hippo')) as HistResult;
  assert.deepEqual(ro, { project: 'mock://dsh-hippo', total: 0, batches: [] });
  await rejectsWith(t.get('/api/history'), 'bad_param', 400);
  await rejectsWith(t.get(`/api/history?project=${qp('mock://nowhere')}`), 'project_not_open', 404);
});

test('history item/restore（M2 第 5 轮·后半）：item 快照+current；restore 已删任务回任务库（deleted_now 翻 false）；错误路径同语义', async () => {
  const t = createMockTransport();
  const list = (await t.get(`/api/history?project=${qp(WHALE)}`)) as HistResult;
  const delId = list.batches[0].id;
  const item = (await t.get(`/api/history/item?project=${qp(WHALE)}&id=${delId}&path=${qp('.archmap/tasks/t9.md')}`)) as HistItem;
  assert.equal(item.op, 'task/delete');
  assert.match(item.content, /旧版采集去重脚本清理/);
  assert.equal(item.current, null, 't9 已删 → current null');
  // 恢复：任务回任务库（收件箱待分诊计数联动用同一份内存态）。
  const rr = (await t.post('/api/history/restore', { project: WHALE, id: delId })) as { ok: boolean; restored: string[] };
  assert.equal(rr.ok, true);
  assert.deepEqual(rr.restored, ['.archmap/tasks/t9.md']);
  const after = (await t.get(`/api/history?project=${qp(WHALE)}`)) as HistResult;
  assert.equal(after.batches.find((b) => b.id === delId)?.files[0].deleted_now, false, '恢复后退出回收站态');
  const tasks = (await t.get(`/api/tasks?project=${qp(WHALE)}`)) as { tasks?: { id: string }[] };
  assert.ok((tasks.tasks ?? []).some((x) => x.id === 't9'), 't9 回到任务列表');
  // features.json 批次恢复：结构态回推（graph features 跟上）。
  const updId = list.batches[1].id;
  const r2 = (await t.post('/api/history/restore', { project: WHALE, id: updId })) as { ok: boolean };
  assert.equal(r2.ok, true);
  const g = (await t.get(`/api/graph?project=${qp(WHALE)}`)) as { features: { id: string; check?: string }[] };
  const f1 = g.features.find((f) => f.id === 'F1');
  assert.equal(f1?.check, undefined, '恢复到配 check 之前的 features.json');
  // 错误路径：批次不存在 / path 不在批次 / 缺参 / 只读项目。
  await rejectsWith(t.get(`/api/history/item?project=${qp(WHALE)}&id=20991231T000000000000Z&path=${qp('.archmap/tasks/t1.md')}`), 'history_not_found', 404);
  await rejectsWith(t.get(`/api/history/item?project=${qp(WHALE)}&id=${delId}&path=${qp('.archmap/tasks/t1.md')}`), 'history_not_found', 404);
  await rejectsWith(t.get(`/api/history/item?project=${qp(WHALE)}&id=${delId}`), 'bad_param', 400);
  await rejectsWith(t.post('/api/history/restore', { project: WHALE }), 'bad_param', 400);
  await rejectsWith(t.post('/api/history/restore', { project: WHALE, id: '20991231T000000000000Z' }), 'history_not_found', 404);
  await rejectsWith(t.post('/api/history/restore', { project: 'mock://dsh-hippo', id: delId }), 'history_not_found', 404);
  await rejectsWith(t.post('/api/history/restore', { project: 'mock://nowhere', id: delId }), 'project_not_open', 404);
});

test('pit 演示数据过 D29 纯函数（M3 R6a mock 同语义）：解法检索候选池 + 同类解法命中与未修排除', async () => {
  const t = createMockTransport();
  const { pits } = (await t.get(`/api/pits?project=${qp(WHALE)}`)) as { pits: PitItem[] };
  // 解法候选池：whale seed 已解坑 = p1/p2/p3（p4/p5 未修排除）。
  assert.deepEqual(solvedPits(pits.map(pitOf)).map((p) => p.id), ['p1', 'p2', 'p3']);
  assert.deepEqual(solutionSearch(pits.map(pitOf), 'junction').map((p) => p.id), ['p1']);
  assert.deepEqual(solutionSearch(pits.map(pitOf), '去重'), [], 'p4 未修（how 含「去重」）无解法可荐');
  // 同类解法：挂 feature:F6 的新坑 → p1 归属交集命中；p5（未修挂 F2）不作提示来源。
  assert.deepEqual(
    similarSolutions(pits.map(pitOf), { title: '又建假家', mounts: ['feature:F6'] }).map((h) => [h.pit.id, h.reason]),
    [['p1', 'mount']],
  );
  assert.deepEqual(similarSolutions(pits.map(pitOf), { title: '分诊又误杀', mounts: ['feature:F2'] }), [],
    'p5 未修不作同类解法来源');
});

test('harvest 演示数据过 R6b 纯函数（mock 同语义）：会话采收种子可解析可映射，采纳链路素材齐', async () => {
  const t = createMockTransport();
  const r = (await t.get(`/api/inbox?project=${qp(WHALE)}`)) as {
    submitted: { id: string; type: string; payload: unknown }[];
  };
  const seed = r.submitted.find((s) => s.id === 'harvest:1');
  assert.equal(seed?.type, 'harvest');
  const p = parseHarvestPayload(seed?.payload);
  assert.equal(p.error, null, '演示种子结构完整可采纳');
  assert.deepEqual(harvestPreviewLines(p), ['采收条目：决策 1 · 坑 1 · 待办 1']);
  assert.deepEqual(p.items.map((i) => i.kind), ['decision', 'pit', 'todo']);
  // 采纳映射三类草稿齐（决策→memory kind 白名单值 / 坑→pit 挂载透传 / 待办→task planned）。
  assert.equal(memoryDraftOf(p.items[0]!).kind, '项目策略');
  assert.deepEqual(pitDraftOf(p.items[1]!).mounts, ['file:lib/radar.mjs']);
  assert.deepEqual(taskDraftOf(p.items[2]!).planned, ['F1']);
  // 通道同语义：inbox/submit 追加第二条 harvest 候选编号独立递增（harvest:2）。
  const s = (await t.post('/api/inbox/submit', {
    project: WHALE, kind: 'harvest', title: '第二条采收包', payload: { items: [{ kind: 'todo', title: '又一个待办' }] },
  })) as { id: string };
  assert.equal(s.id, 'harvest:2');
});
