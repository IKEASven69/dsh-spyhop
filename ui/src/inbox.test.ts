/** inbox.ts 纯函数（候选类型白话名/色档、多项目聚合、计数与空态、忽略快照行）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adoptable, candidateOf, dismissedLine, GRAPH_EVENT_KINDS, inboxHealthy, inboxTotal, inboxTypeTone,
  inboxTypeName, mergeInbox, repoChangedSince, scanBaselineLine, SUBMITTED_TYPE_HINT, TRIAGE_ACTIONS,
  whatHappensConflictLine, whatHappensSpecLine,
} from './inbox.ts';
import type { ArchEvent, InboxCandidate, InboxResult, SubmittedCandidate } from './model/types.ts';

const cand = (over: Partial<InboxCandidate>): InboxCandidate => ({
  id: 'cluster:lib', type: 'cluster', title: 'lib/ 下有 3 个文件还没有归属功能',
  suggest: '建议把这组文件归成一个功能', evidence: ['lib/a.mjs（未归属任何功能）'],
  project: 'mock://dsh-whale-scout',
  adopt: { endpoint: '/api/feature/create', body: { name: 'lib', files: ['lib/a.mjs'] } },
  ...over,
});

const result = (over: Partial<InboxResult>): InboxResult => ({
  project: 'mock://dsh-whale-scout', provider: 'rules', candidates: [], dismissed: [], triage: [],
  count: { candidates: 0, triage: 0, total: 0 },
  ...over,
});

/** 暂存候选夹具（M3 R2）：spec 类起草包最小形态。 */
const submitted = (over: Partial<SubmittedCandidate>): SubmittedCandidate => ({
  id: 'spec:1', type: 'spec', title: 'radar 兜底直进台账（起草包）', by: 'agent',
  at: '2026-11-14T09:00:00+08:00', payload: {},
  ...over,
});

test('inboxTypeName/inboxTypeTone：五类白话名与色档，未知类型回退「候选」+ info', () => {
  assert.equal(inboxTypeName('cluster'), '建功能候选');
  assert.equal(inboxTypeName('docbind'), '文档库绑定失联');
  assert.equal(inboxTypeName('docref'), '文档引用失联');
  assert.equal(inboxTypeName('pitverify'), '坑验证提醒');
  assert.equal(inboxTypeName('taskstall'), '任务停滞');
  // conflict（M3 R5b，D27）：用户面说结论不说「冲突」——与画布黄条同一白话口径。
  assert.equal(inboxTypeName('conflict'), '体检结论可能过期');
  assert.equal(inboxTypeTone('conflict'), 'warn');
  // 暂存候选类型白话名（M3 R2，§13.2 定稿表 #2/#3：协议通道名 spec/harvest 不作界面词）。
  assert.equal(inboxTypeName('spec'), '需求起草');
  assert.equal(inboxTypeName('harvest'), '会话采收');
  assert.equal(SUBMITTED_TYPE_HINT['spec'], 'AI 起草的需求稿、验收标准、任务拆解，逐件确认后才生效');
  assert.equal(SUBMITTED_TYPE_HINT['harvest'], '这次干活路上记下的决策、坑、待办，逐条归档');
  assert.equal(inboxTypeName('future-kind'), '候选');
  assert.equal(inboxTypeTone('cluster'), 'ok');
  assert.equal(inboxTypeTone('pitverify'), 'err');
  assert.equal(inboxTypeTone('docbind'), 'warn');
  assert.equal(inboxTypeTone('docref'), 'warn');
  assert.equal(inboxTypeTone('taskstall'), 'warn');
  assert.equal(inboxTypeTone('future-kind'), 'info');
});

test('adoptable：内核 adopt=null（如 taskstall 跟进）没有采纳直达', () => {
  assert.equal(adoptable(cand({})), true);
  assert.equal(adoptable(cand({ adopt: null })), false);
  assert.equal(adoptable(cand({ adopt: { endpoint: '/api/pit/update', body: {} } })), true);
});

test('candidateOf：缺字段按协议缺省兜底（与内核响应解耦）', () => {
  const c = candidateOf({ id: 'pitverify:p9' });
  assert.equal(c.type, '');
  assert.equal(c.title, '');
  assert.deepEqual(c.evidence, []);
  assert.equal(c.adopt, null);
  assert.equal(c.project, '');
});

test('mergeInbox：多项目候选/忽略/待分诊拼接 + 计数求和', () => {
  const a = result({
    candidates: [cand({})],
    triage: [{ id: 't6', title: '台账 schema v2', type: '', stage: '未开工', tri: '待分诊', planned: [], actual: [], files: [], agent: '', docs: [], body: '' }],
    dismissed: [{ id: 'taskstall:t2', type: 'taskstall', title: '旧', at: '2026-11-14T00:00:00Z' }],
    count: { candidates: 1, triage: 1, total: 2 },
  });
  const b = result({
    project: 'mock://dsh-hippo',
    candidates: [cand({ id: 'pitverify:p1', type: 'pitverify' })],
    submitted: [submitted({})],
    count: { candidates: 1, submitted: 1, triage: 0, total: 1 },
  });
  const agg = mergeInbox([a, b]);
  assert.equal(agg.candidates.length, 2);
  assert.equal(agg.triage.length, 1);
  assert.equal(agg.dismissed.length, 1);
  // 暂存候选单列（M3 R1b 加字段）：submitted 单独求和，不进 total（契约 total 语义不变）。
  assert.equal(agg.submitted.length, 1);
  assert.deepEqual(agg.count, { candidates: 2, submitted: 1, triage: 1, total: 3 });
  assert.equal(mergeInbox([]).count.total, 0);
  assert.equal(mergeInbox([]).count.submitted, 0);
  // 0.2.0 旧内核响应无 submitted 键 → 兜底空数组、计数回退 submitted 数组长度。
  const legacy = mergeInbox([result({ count: { candidates: 1, triage: 0, total: 1 } })]);
  assert.equal(legacy.submitted.length, 0);
  assert.equal(legacy.count.submitted, 0);
});

test('inboxTotal：rail 徽标 = 各项目 count.total 求和（缺 count 兜底 0）', () => {
  assert.equal(inboxTotal([result({ count: { candidates: 2, triage: 1, total: 3 } }), result({ count: { candidates: 0, triage: 0, total: 4 } })]), 7);
  assert.equal(inboxTotal([{} as InboxResult]), 0);
});

test('inboxHealthy：候选/暂存候选与待分诊都为空 = 一切在轨（空态文案判定）', () => {
  assert.equal(inboxHealthy({ candidates: [], submitted: [], triage: [] }), true);
  assert.equal(inboxHealthy({ candidates: [cand({})], submitted: [], triage: [] }), false);
  assert.equal(inboxHealthy({ candidates: [], submitted: [submitted({})], triage: [] }), false, '暂存候选未处理完不算在轨');
  assert.equal(inboxHealthy({ candidates: [], submitted: [], triage: [{ id: 't1', title: '', type: '', stage: '', tri: '待分诊', planned: [], actual: [], files: [], agent: '', docs: [], body: '' }] }), false);
});

test('dismissedLine：忽略快照行 = 时刻 · 类型 · 标题（RFC 3339 去掉 T/Z）', () => {
  assert.equal(
    dismissedLine({ id: 'pitverify:p4', type: 'pitverify', title: '坑「radar」未修', at: '2026-11-14T08:01:00Z' }),
    '2026-11-14 08:01:00 · 坑验证提醒 · 坑「radar」未修',
  );
  assert.equal(dismissedLine({ id: 'x', type: 'future', title: '', at: 't' }), 't · 候选', '空标题不追加段');
});

test('TRIAGE_ACTIONS：待分诊快捷分诊四动作（原型 :1904 口径，不含「待分诊」自身）', () => {
  assert.deepEqual(TRIAGE_ACTIONS.map((a) => a.tri), ['可派发', '需人工', '不修', '等信息']);
});

// ---------------------------------------------------------------- P4 收件箱（扫描基线 / 黄条 / 汇总行）

const ev = (at: string, kind: string, sum = '演示'): ArchEvent => ({ at, kind, actor: 'engine', sum });

test('P4 inboxTypeName/inboxTypeTone：generate=功能候选 · 绿档（与 cluster 同为建一个东西）', () => {
  assert.equal(inboxTypeName('generate'), '功能候选');
  assert.equal(inboxTypeTone('generate'), 'ok');
});

test('P4 GRAPH_EVENT_KINDS：只认 scan/struct/feature/flow（伴随层事件不动功能图）', () => {
  assert.deepEqual([...GRAPH_EVENT_KINDS], ['scan', 'struct', 'feature', 'flow']);
});

test('P4 scanBaselineLine：候选时刻之前（含）最后一条 scan → 白话行；无 scan 记录 → null', () => {
  const events = [
    ev('2026-11-09T10:00:00+08:00', 'scan', '扫描一：10 文件'),
    ev('2026-11-10T22:00:05+08:00', 'scan', '夜班扫描完成：16 文件 · 21 连线'),
    ev('2026-11-13T09:00:00+08:00', 'check', '体检通过'),
  ];
  // 候选在 11-11 → 基线 = 11-10 的夜班扫描（不是更早的 11-09）。
  assert.equal(
    scanBaselineLine('2026-11-11T09:30:00+08:00', events),
    '基于 2026-11-10 22:00 的扫描生成（夜班扫描完成：16 文件 · 21 连线）',
  );
  // 恰好等于扫描时刻也算「基于」（含）。
  assert.equal(
    scanBaselineLine('2026-11-10T22:00:05+08:00', events),
    '基于 2026-11-10 22:00 的扫描生成（夜班扫描完成：16 文件 · 21 连线）',
  );
  // 早于所有扫描 → null（卡面如实显示没有扫描记录）。
  assert.equal(scanBaselineLine('2026-11-01T00:00:00+08:00', events), null);
  assert.equal(scanBaselineLine('2026-11-11T09:30:00+08:00', []), null);
  // check/task 等非 scan 事件不进基线。
  assert.equal(scanBaselineLine('2026-11-14T00:00:00+08:00', [ev('2026-11-13T09:00:00+08:00', 'check', '体检')]), null);
});

test('P4 repoChangedSince：候选之后有图结构事件 → 返回第一条；无 → null（黄条不亮）', () => {
  const events = [
    ev('2026-11-09T10:00:00+08:00', 'feature', '创建功能 F1'),
    ev('2026-11-10T22:00:05+08:00', 'scan', '夜班扫描'),
    ev('2026-11-14T10:00:00+08:00', 'flow', '功能流程边变更 +1/-0'),
    ev('2026-11-15T10:00:00+08:00', 'struct', '重锚确认'),
    ev('2026-11-16T10:00:00+08:00', 'pit', '记录坑'), // 伴随层事件不算「仓库已变」
  ];
  // 候选在 11-11 → 第一条之后的图结构事件 = 11-14 的 flow。
  const hit = repoChangedSince('2026-11-11T09:30:00+08:00', events);
  assert.equal(hit?.at, '2026-11-14T10:00:00+08:00');
  assert.equal(hit?.kind, 'flow');
  // 候选晚于全部图结构事件 → null（伴随层 pit 事件不触发）。
  assert.equal(repoChangedSince('2026-11-17T00:00:00+08:00', events), null);
  // 候选之后只有伴随层事件 → null。
  assert.equal(repoChangedSince('2026-11-13T00:00:00+08:00', [ev('2026-11-16T10:00:00+08:00', 'pit', '坑')]), null);
  assert.equal(repoChangedSince('2026-11-11T00:00:00+08:00', []), null);
});

test('P4 whatHappensSpecLine：需求包汇总行（纠正后数值如实；剔除后条目与覆盖跟着缩）', () => {
  // 全量：1 需求 · 2 条验收（覆盖 F1、F3）· 2 任务。
  assert.equal(
    whatHappensSpecLine(1, [{ feature: 'F1' }, { feature: 'F3' }], 2),
    '采纳后会发生什么：新建 1 份需求 · 2 条验收条目（覆盖 F1、F3） · 2 个任务',
  );
  // 同功能多条验收 → 覆盖去重列一次。
  assert.equal(
    whatHappensSpecLine(1, [{ feature: 'F1' }, { feature: 'F1' }, { feature: 'F1' }], 1),
    '采纳后会发生什么：新建 1 份需求 · 3 条验收条目（覆盖 F1） · 1 个任务',
  );
  // 空白 feature 条目仍按条目计数（它是一条草稿），只是不进覆盖清单（不臆造功能名）。
  assert.equal(
    whatHappensSpecLine(1, [{ feature: 'F1' }, { feature: '  ' }], 0),
    '采纳后会发生什么：新建 1 份需求 · 2 条验收条目（覆盖 F1）',
  );
  // 四件全空 → 如实说明采纳不写任何数据。
  assert.equal(
    whatHappensSpecLine(0, [], 0),
    '采纳后会发生什么：这份起草包四件都是空的，采纳不会写入任何数据。',
  );
});

test('P4 whatHappensConflictLine：冲突预警汇总行（复检语义，D27 白话口径）', () => {
  assert.equal(
    whatHappensConflictLine('F2', '分诊漏斗'),
    '采纳后会发生什么：复检「F2 分诊漏斗」——通过后体检基准前移，改动可比对新基准；没有新改动预警即消。',
  );
  // 功能名查不到 → 只报 id，不臆造名字。
  assert.equal(
    whatHappensConflictLine('F9', ''),
    '采纳后会发生什么：复检「F9」——通过后体检基准前移，改动可比对新基准；没有新改动预警即消。',
  );
});
