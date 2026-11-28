/** geninbox.ts 纯函数（generate 候选 payload 解析 / 就地纠正 EditHere / 采纳形态换算 /
 *  「采纳后会发生什么」汇总行 / 采纳前问题清单）的单元测试（P4 收件箱切片）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyGenerateEdits, editsCount, editsEmpty, editsLines, emptyEdits, ensureEdits,
  generateAdoptProblems, generatePreviewLines, parseGeneratePayload, whatHappensGenerateLine,
} from './geninbox.ts';
import type { CandidateEdits } from './geninbox.ts';

/** whale 演示种子 generate:1 的 payload 同款最小夹具（apps/dsh-plugin orchestrate 组装形态）。 */
const payload = {
  features: [
    { name: '断供兜底台账', description: 'radar 兜底命中后直进台账', files: ['lib/radar.mjs', 'lib/ledger.mjs'] },
    { name: '镜像发布链', description: '月台账成稿后走镜像并通知发布', files: ['lib/mirror.mjs', 'lib/publish.mjs', 'lib/state.mjs'] },
  ],
  flowEdges: [
    { id: 'gen:1:e0', from: '断供兜底台账', to: '镜像发布链', label: '台账成稿后触发镜像' },
    { id: 'gen:1:e1', from: '镜像发布链', to: 'F0', label: '发布前先过自检' },
  ],
  tasks: [{ title: '镜像发布链补一段成稿冒烟', type: '验证', planned: [], files: ['lib/publish.mjs'], docs: [], body: '' }],
  rationale: '按「采集 → 台账 → 镜像 → 发布」主线聚簇。',
};

test('parseGeneratePayload：完整 payload 三数组+理由逐字段解析', () => {
  const p = parseGeneratePayload(payload);
  assert.equal(p.features.length, 2);
  assert.deepEqual(p.features[0], { name: '断供兜底台账', description: 'radar 兜底命中后直进台账', files: ['lib/radar.mjs', 'lib/ledger.mjs'] });
  assert.deepEqual(p.features[1]!.files, ['lib/mirror.mjs', 'lib/publish.mjs', 'lib/state.mjs']);
  assert.deepEqual(p.flowEdges, payload.flowEdges, '边原样（id/from/to/label）');
  assert.equal(p.tasks.length, 1);
  assert.equal(p.tasks[0]!.title, '镜像发布链补一段成稿冒烟');
  assert.equal(p.rationale, payload.rationale);
  assert.equal(p.parseError, '');
  assert.equal(p.raw, '');
});

test('parseGeneratePayload：宽进兜底——非对象/缺键/形态不符全兜底为空，绝不抛', () => {
  // 非 object（null / 数组 / 标量）→ 全空。
  for (const bad of [null, undefined, 42, 'x', [], true]) {
    const p = parseGeneratePayload(bad);
    assert.deepEqual(p, { features: [], flowEdges: [], tasks: [], rationale: '', parseError: '', raw: '' });
  }
  // 空对象 → 全空缺省。
  assert.deepEqual(parseGeneratePayload({}).features, []);
  // 条目形态不符逐条兜底（对象缺键 / 非对象条目 / 非字符串数组过滤）。
  const p = parseGeneratePayload({
    features: [{ name: '只有名字' }, 'junk', null, { name: 42, files: 'not-array' }],
    flowEdges: [{ from: 'a' }, 7],
    tasks: [{ title: '只有标题' }, { title: '带文件', files: ['a.mjs', 3, 'b.mjs'] }],
  });
  assert.deepEqual(p.features[0], { name: '只有名字', description: '', files: [] });
  assert.deepEqual(p.features[1], { name: '', description: '', files: [] }, '非对象条目兜底为空条目');
  assert.deepEqual(p.features[2], { name: '', description: '', files: [] });
  assert.deepEqual(p.features[3], { name: '', description: '', files: [] }, 'name 非字符串兜底空');
  assert.deepEqual(p.flowEdges[0], { id: 'e0', from: 'a', to: '', label: '' }, 'id 缺省按下标补编');
  assert.deepEqual(p.flowEdges[1], { id: 'e1', from: '', to: '', label: '' });
  assert.deepEqual(p.tasks[0], { title: '只有标题', type: '', planned: [], files: [], docs: [], body: '' });
  assert.deepEqual(p.tasks[1]!.files, ['a.mjs', 'b.mjs'], '非字符串文件被过滤');
});

test('parseGeneratePayload：parseError/raw 透传（AI 原文解析失败不静默丢弃）', () => {
  const p = parseGeneratePayload({ ...payload, parseError: 'Unexpected token', raw: '{"features": [半截' });
  assert.equal(p.parseError, 'Unexpected token');
  assert.equal(p.raw, '{"features": [半截');
});

test('ensureEdits：无则建、有则复用同一实例（就地记录纠正的第一步）', () => {
  const store = new Map<string, CandidateEdits>();
  const a = ensureEdits(store, 'generate:1');
  assert.deepEqual(a, emptyEdits());
  assert.equal(store.get('generate:1'), a, '同一候选再次 ensure 返回同一纠正集合');
  a.droppedEdges.push(0);
  assert.equal(store.get('generate:1')!.droppedEdges.length, 1);
});

test('editsCount/editsEmpty：标题/名/描述各 1、文件增删按文件计、划边按边计、剔除条目按条目计', () => {
  assert.equal(editsCount(emptyEdits()), 0);
  assert.equal(editsEmpty(emptyEdits()), true);
  // generate 侧：改名 +1、描述 +1、移除 2 文件 + 圈入 1 文件 +3、划边 1 +1 = 6。
  const e = emptyEdits();
  e.features['0'] = { name: '新名', description: '新描述', removedFiles: ['a', 'b'], addedFiles: ['c'] };
  e.droppedEdges = [1];
  assert.equal(editsCount(e), 6);
  assert.equal(editsEmpty(e), false);
  // 纠正值与原稿相同时仍计数（editsCount 不读原稿——「改回原样」也是一次明确表态）。
  const same = emptyEdits();
  same.features['0'] = { name: '断供兜底台账', description: undefined as unknown as string, removedFiles: [], addedFiles: [] };
  assert.equal(editsCount(same), 1);
  // spec 侧：标题 +1、剔除两条验收 +2。
  const se = emptyEdits();
  se.title = '改名后的标题';
  se.removedAcc = [0, 2];
  assert.equal(editsCount(se), 3);
  // 空白标题不算纠正（点开又没改，不制造假纠正数）。
  const blank = emptyEdits();
  blank.title = '   ';
  assert.equal(editsCount(blank), 0);
  assert.equal(editsEmpty(blank), true);
});

test('editsLines：纠正清单逐条「原稿 → 纠正」白话行（EditHere 原稿与纠正分离留 diff）', () => {
  const p = parseGeneratePayload(payload);
  const e = emptyEdits();
  e.features['0'] = { name: '兜底台账改', description: '新描述', removedFiles: ['lib/ledger.mjs'], addedFiles: ['lib/util.mjs'] };
  e.features['1'] = { name: undefined, description: undefined, removedFiles: [], addedFiles: ['lib/state.mjs'] };
  e.droppedEdges = [0];
  const lines = editsLines(e, p);
  assert.deepEqual(lines, [
    '功能「断供兜底台账」的名字 → 「兜底台账改」',
    '功能「断供兜底台账」的描述 → 「新描述」',
    '功能「断供兜底台账」移除文件 lib/ledger.mjs',
    '功能「断供兜底台账」圈入文件 lib/util.mjs',
    '功能「镜像发布链」圈入文件 lib/state.mjs',
    '划掉流程边「台账成稿后触发镜像」',
  ]);
  // 无 label 的边按「from → to」呈现。
  const p2 = parseGeneratePayload({ flowEdges: [{ id: 'x', from: 'a', to: 'b' }] });
  const e2 = emptyEdits();
  e2.droppedEdges = [0];
  assert.deepEqual(editsLines(e2, p2), ['划掉流程边「a → b」']);
  // 越界下标安全跳过（纠正集合比原稿长——手改会话态不崩）。
  const e3 = emptyEdits();
  e3.droppedEdges = [99];
  assert.deepEqual(editsLines(e3, p), []);
});

test('applyGenerateEdits：无纠正 = 原样；有纠正 = 原稿不动、产出落库形态', () => {
  const p = parseGeneratePayload(payload);
  // 无纠正 → 三数组逐项原样（map 产出新对象，不共享可变引用）。
  const plain = applyGenerateEdits(p, emptyEdits());
  assert.deepEqual(plain.features, p.features);
  assert.deepEqual(plain.flowEdges, p.flowEdges);
  assert.deepEqual(plain.tasks, p.tasks);
  assert.notEqual(plain.features[0], p.features[0], '产出对象是新建的，不共享可变引用');
  // 有纠正 → 原稿不被改动。
  const e = emptyEdits();
  e.features['0'] = { name: ' 兜底台账改 ', description: '新描述', removedFiles: ['lib/ledger.mjs'], addedFiles: ['lib/radar.mjs', 'lib/util.mjs'] };
  e.droppedEdges = [0];
  const plan = applyGenerateEdits(p, e);
  // 原稿恒不变（EditHere：批注不遮原图）。
  assert.equal(p.features[0]!.name, '断供兜底台账');
  assert.deepEqual(p.features[0]!.files, ['lib/radar.mjs', 'lib/ledger.mjs']);
  assert.equal(p.flowEdges.length, 2);
  // 落库形态：名字 trim；移除生效；圈入去重保序（radar 已在 → 不重复）。
  assert.equal(plan.features[0]!.name, '兜底台账改');
  assert.deepEqual(plan.features[0]!.files, ['lib/radar.mjs', 'lib/util.mjs']);
  assert.equal(plan.features[0]!.description, '新描述');
  assert.deepEqual(plan.features[1], p.features[1], '未纠正的功能原样');
  assert.deepEqual(plan.flowEdges, [p.flowEdges[1]], '划掉的边剔除、保留边原样');
});

test('whatHappensGenerateLine：「采纳后会发生什么」汇总行——文件并集去重、零边/零任务分段省略', () => {
  const p = parseGeneratePayload(payload);
  // 全量：2 功能 · 2 边 · 5 文件并集（radar/ledger + mirror/publish/state）· 1 任务。
  assert.equal(
    whatHappensGenerateLine(p.features, p.flowEdges, p.tasks),
    '采纳后会发生什么：新建 2 个功能 · 2 条流程边 · 覆盖 5 个文件 · 1 个任务',
  );
  // 划掉一边后（纠正后数值如实）。
  assert.equal(
    whatHappensGenerateLine(p.features, [p.flowEdges[0]!], p.tasks),
    '采纳后会发生什么：新建 2 个功能 · 1 条流程边 · 覆盖 5 个文件 · 1 个任务',
  );
  // 零边零任务：分段省略不凑数。
  assert.equal(
    whatHappensGenerateLine([p.features[0]!], [], []),
    '采纳后会发生什么：新建 1 个功能 · 覆盖 2 个文件',
  );
  // 解析失败包：零功能零边如实报。
  assert.equal(
    whatHappensGenerateLine([], [], []),
    '采纳后会发生什么：新建 0 个功能 · 覆盖 0 个文件',
  );
});

test('generatePreviewLines：卡面预览行——功能/文件/边/任务计数 + 解析失败提示行', () => {
  const p = parseGeneratePayload(payload);
  assert.deepEqual(generatePreviewLines(p), [
    '功能候选：2 个 · 覆盖 5 个文件',
    '流程边：2 条',
    '任务草稿：1 条',
  ]);
  // 无任务草稿：该行省略。
  const noTasks = parseGeneratePayload({ ...payload, tasks: [] });
  assert.deepEqual(generatePreviewLines(noTasks), ['功能候选：2 个 · 覆盖 5 个文件', '流程边：2 条']);
  // 解析失败：如实提示行。
  const broken = parseGeneratePayload({ parseError: 'bad json', raw: 'x' });
  assert.deepEqual(generatePreviewLines(broken), [
    '功能候选：0 个 · 覆盖 0 个文件',
    '流程边：0 条',
    'AI 原文解析失败——原文附在卡里，逐条核对后再采纳',
  ]);
});

test('generateAdoptProblems：采纳前人工核对清单（没名字/没文件/缺端点/缺标题）与全绿空清单', () => {
  // 好候选 → 空清单（可采纳）。
  assert.deepEqual(generateAdoptProblems(parseGeneratePayload(payload)), []);
  // 四类问题各报一条，带白话定位（第 N 个 / 功能名 / feature[i].name）。
  const bad = parseGeneratePayload({
    features: [
      { name: '  ', description: '', files: [] },
      { name: '无文件功能', description: '', files: [] },
    ],
    flowEdges: [{ id: 'e0', from: 'x', to: '' }],
    tasks: [{ title: ' ', type: '', planned: [], files: [], docs: [], body: '' }],
  });
  const problems = generateAdoptProblems(bad);
  assert.deepEqual(problems, [
    '功能候选第 1 个没有名字（feature[0].name 必填）',
    '功能候选「  」没有覆盖任何文件',
    '功能候选「无文件功能」没有覆盖任何文件',
    '流程边第 1 条缺起点或终点',
    '任务草稿第 1 条缺标题（tasks[0].title 必填）',
  ]);
});
