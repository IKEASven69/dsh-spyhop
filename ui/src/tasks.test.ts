/** tasks.ts 纯函数（任务库看板/五态分诊/派单流转证据清单/风险角标）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  claimable, evidenceResultLine, kanbanReduce, lastTaskEvent, parseCover, parseEvidenceList, parseEvidenceRecord,
  riskBadgeText, riskBadgeTitle,
  submittable, submitVerdict, taskOf, touchedFeatures, TRI_NAMES, STAGE_NAMES,
  type TaskItem, type TaskRisk,
} from './tasks.ts';

const mk = (over: Partial<TaskItem>): TaskItem => ({
  id: 't1', title: '任务', type: '实现', stage: '未开工', tri: '待分诊',
  planned: [], actual: [], files: [], agent: '待派发', docs: [], body: '',
  ...over,
});

test('看板四列：分诊队列/可派发/进行中/已归档（原型口径）', () => {
  const r = kanbanReduce([
    mk({ id: 'a', tri: '待分诊', stage: '未开工' }),
    mk({ id: 'b', tri: '等信息', stage: '未开工' }),
    mk({ id: 'c', tri: '需人工', stage: '未开工' }),
    mk({ id: 'd', tri: '可派发', stage: '未开工' }),
    mk({ id: 'e', tri: '可派发', stage: '实现中' }),
    mk({ id: 'f', tri: '待分诊', stage: '已归档' }),
  ]);
  assert.deepEqual(r.columns.map((c) => c.key), ['triage', 'ready', 'active', 'archived']);
  assert.deepEqual(r.columns.map((c) => c.tasks.map((t) => t.id)), [['a', 'b', 'c'], ['d'], ['e'], ['f']]);
  assert.equal(r.skipped, 0);
});

test('分诊为「不修」且未开工的任务不进看板列，计数另报', () => {
  const r = kanbanReduce([mk({ tri: '不修' })]);
  assert.equal(r.columns.every((c) => c.tasks.length === 0), true);
  assert.equal(r.skipped, 1);
  // 「不修」但已在执行/归档的照常按阶段进列（阶段优先于分诊态）。
  const r2 = kanbanReduce([mk({ tri: '不修', stage: '实现中' })]);
  assert.equal(r2.columns.find((c) => c.key === 'active')?.tasks.length, 1);
  assert.equal(r2.skipped, 0);
});

test('taskOf 缺字段兜底：tri/stage/agent 按协议缺省', () => {
  const t = taskOf({ id: 't9', title: '旧任务' });
  assert.equal(t.tri, '待分诊');
  assert.equal(t.stage, '未开工');
  assert.equal(t.agent, '待派发');
  assert.deepEqual(t.planned, []);
  // 手编的未知枚举值兜到缺省（写端点白名单之外读取容忍、显示兜底）。
  assert.equal(taskOf({ tri: '自创态' as never }).tri, '待分诊');
  assert.equal(taskOf({ stage: '自创阶' as never }).stage, '未开工');
  // 空白 agent 兜「待派发」。
  assert.equal(taskOf({ agent: '   ' }).agent, '待派发');
});

test('五态与执行阶段白名单顺序（PLAN 定稿；M3 R1b 增「待验收」一个值——加值不改名）', () => {
  assert.deepEqual(TRI_NAMES, ['待分诊', '等信息', '可派发', '需人工', '不修']);
  assert.deepEqual(STAGE_NAMES, ['未开工', '设计中', '实现中', '待验收', '验证中', '已归档']);
  // 待验收的任务照常进「进行中」列（活干完等人复核，尚未归档）且不被兜底成未开工。
  const r = kanbanReduce([mk({ id: 'a', tri: '可派发', stage: '待验收' })]);
  assert.equal(r.columns.find((c) => c.key === 'active')?.tasks[0]?.id, 'a');
  assert.equal(taskOf({ stage: '待验收' }).stage, '待验收');
});

test('claimable/submittable：D24 状态机前置（可派发且未派发才能领；实现中才能提交）', () => {
  assert.equal(claimable(mk({ tri: '可派发', agent: '待派发' })), true);
  assert.equal(claimable(mk({ tri: '可派发', agent: '' })), true);
  assert.equal(claimable(mk({ tri: '可派发', agent: '鲸α' })), false, '已领不能再领');
  assert.equal(claimable(mk({ tri: '待分诊', agent: '待派发' })), false);
  assert.equal(submittable(mk({ stage: '实现中' })), true);
  assert.equal(submittable(mk({ stage: '待验收' })), false);
  assert.equal(submittable(mk({ stage: '未开工' })), false);
});

test('riskBadgeText/riskBadgeTitle：D25 定稿句式 + 新词定稿表 #10 悬停白话（数字代入）', () => {
  const r: TaskRisk = { files: 3, pits: 2, stale_docs: 1 };
  assert.equal(riskBadgeText(r), '动 3 文件 · 2 坑 · 1 文档过期');
  // 定稿表 #10 原文（「按挂载文件估算：可能动 N 个文件、路上有 N 个未修坑、N 篇相关文档
  // 过期；无体检基线的功能不计数」）——无体检基线不计数注记随句带走。
  assert.equal(riskBadgeTitle(r),
    '按挂载文件估算：可能动 3 个文件、路上有 2 个未修坑、1 篇相关文档过期；无体检基线的功能不计数');
  // 全零照常出句（零风险也是信息）；risk 缺省（老内核）→ 空串，呈现面据此不渲染角标。
  assert.equal(riskBadgeText({ files: 0, pits: 0, stale_docs: 0 }), '动 0 文件 · 0 坑 · 0 文档过期');
  assert.equal(riskBadgeText(undefined), '');
  assert.equal(riskBadgeTitle(undefined), '');
});

test('taskOf risk 透传：有则带键、缺省不带（引擎现算派生视图，不落任务文件）', () => {
  const withRisk = taskOf({ id: 't1', risk: { files: 1, pits: 0, stale_docs: 2 } });
  assert.deepEqual(withRisk.risk, { files: 1, pits: 0, stale_docs: 2 });
  assert.equal('risk' in taskOf({ id: 't2' }), false);
});

test('parseEvidenceList：三字段一组严格解析（D31 清单格式，与 skill 同口径）', () => {
  const ok = parseEvidenceList('# 注释\ncmd: cargo test\nexit: 0\nnote: 会话日志 line 12\n\ncmd: git --version\nnote: 终端留档 3\nexit: 2\n');
  assert.deepEqual(ok, { rows: [
    { cmd: 'cargo test', exit: 0, note: '会话日志 line 12' },
    { cmd: 'git --version', exit: 2, note: '终端留档 3' },
  ] });
  // 反例：坏行/缺 note（反收据）/重复字段/exit 非整数/条目不完整/空清单——带行号人话。
  for (const [text, frag] of [
    ['cmd: a\nbogus line', '第 2 行看不懂'],
    ['cmd: a\nexit: 0', '最后一条证据不完整'],
    ['cmd: a\nexit: 0\n', '最后一条证据不完整'],
    ['cmd: a\nexit: 0\nnote: n\ncmd: b\nexit: 1\nnote: n2\ncmd: c', '最后一条证据不完整'],
    ['cmd: a\nexit: x\nnote: n', 'exit 不是整数'],
    ['cmd: a\nexit: 0\nnote: ', '没有引用的声明行引擎不受理'],
    ['cmd: a\ncmd: b\nexit: 1\nnote: n', '重复字段 cmd'],
    ['# 只有注释\n', '清单里没有条目'],
  ] as [string, string][]) {
    const r = parseEvidenceList(text);
    assert.equal('error' in r, true, text);
    assert.equal((r as { error: string }).error.includes(frag), true, (r as { error: string }).error);
  }
});

test('parseEvidenceRecord：落档 JSON 条目解析，坏条目如实返回 null（呈现面标注）', () => {
  const rec = parseEvidenceRecord('{"cmd":"git --version","exit":0,"at":"2026-11-16T08:00:00Z","ref":"F1:A1","note":"会话日志 line 3"}');
  assert.deepEqual(rec, { cmd: 'git --version', exit: 0, at: '2026-11-16T08:00:00Z', ref: 'F1:A1', note: '会话日志 line 3' });
  assert.equal(parseEvidenceRecord('随手写的条目'), null);
  assert.equal(parseEvidenceRecord('{"cmd":"x"}'), null, '缺字段不算落档条目');
});

test('evidenceResultLine/submitVerdict：提交反馈文案（反收据——结论只转述引擎判定）', () => {
  assert.equal(evidenceResultLine({ ok: true, timeout: false, cmd: 'cargo test', ref: 'F1:A1', note: '日志 1', declared_exit: 0, exit: 0, mismatch: false }),
    '[通过] cargo test（F1:A1）申报 0 / 复跑 0；运行记录引用：日志 1');
  assert.equal(evidenceResultLine({ ok: false, timeout: false, cmd: 'x', ref: 'F1', note: '日志 2', declared_exit: 0, exit: 1, mismatch: true }),
    '[失败] x（F1）申报 0 / 复跑 1（申报与复跑不一致，以引擎为准）；运行记录引用：日志 2');
  assert.equal(evidenceResultLine({ ok: false, timeout: true, cmd: 'x', ref: 'F1', note: '日志 3', declared_exit: 0, exit: null, mismatch: true }),
    '[超时] x（F1）申报 0 / 复跑 无（申报与复跑不一致，以引擎为准）；运行记录引用：日志 3');
  assert.equal(submitVerdict(true, [{ ok: true }]), '全部通过，任务进入「待验收」，等待复核');
  assert.equal(submitVerdict(false, [{ ok: true }, { ok: false }]),
    '1 条通过、1 条未通过，任务保留在「实现中」，修复后重新提交');
});

test('touchedFeatures：实际在前、计划在后、去重保序', () => {
  assert.deepEqual(touchedFeatures(mk({ planned: ['F2', 'F3'], actual: ['F3', 'F1'] })), ['F3', 'F1', 'F2']);
  assert.deepEqual(touchedFeatures(mk({})), []);
});

test('lastTaskEvent：取事件流里该任务最后一条（倒序扫描）', () => {
  const evs = [
    { at: '1', kind: 'task', sum: '创建任务「A」', refs: { task: 't1' } },
    { at: '2', kind: 'task', sum: '更新任务「A」', refs: { task: 't1' } },
    { at: '3', kind: 'task', sum: '创建任务「B」', refs: { task: 't2' } },
    { at: '4', kind: 'scan', sum: '扫描' },
  ];
  assert.equal(lastTaskEvent(evs, 't1')?.sum, '更新任务「A」');
  assert.equal(lastTaskEvent(evs, 't2')?.sum, '创建任务「B」');
  assert.equal(lastTaskEvent(evs, 't9'), null);
});

test('parseCover：covers 成员 `<功能id>:<验收条目id>` 拆解；手编坏条目如实返回 null', () => {
  assert.deepEqual(parseCover('F1:A2'), { feature: 'F1', acceptance: 'A2' });
  assert.deepEqual(parseCover(' F1 : A10 '), { feature: 'F1', acceptance: 'A10' }, '两端空白裁掉');
  assert.equal(parseCover('mod:x:1'), null, '恰一个冒号（内核写端点同口径）——多冒号判坏条目');
  for (const bad of ['', 'F1', ':A1', 'F1:', 'F1', ' : ', 'A1', 'mod:x:1']) {
    assert.equal(parseCover(bad), null, `${JSON.stringify(bad)} 应判坏条目`);
  }
  // taskOf 透传 covers（缺省不带键）。
  assert.deepEqual(taskOf({ covers: ['F1:A1'] }).covers, ['F1:A1']);
  assert.equal(taskOf({}).covers, undefined);
});
