/** review.ts 纯函数（0.2.0 P8 第二意见：入口三态通道判定 / 请求内容组装 / 意见卡 payload /
 *  建议开成任务映射）的单元测试。断言只加不删。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildReviewContent, parseReviewPayload, reviewBasisLine, reviewChannelLine, reviewCriteriaOf, reviewGate,
  reviewLevelLabel, reviewNodeLabel, reviewTaskDraft,
  REVIEW_CRITERION_DANGLING, REVIEW_CRITERION_NO_FEATURES, REVIEW_CRITERION_UNPARSED,
  REVIEW_NOTE_NONE, REVIEW_NOTE_SINGLE, REVIEW_NOTE_UNKNOWN, REVIEW_NOTICE,
  type ReviewChainStatus,
} from './review.ts';
import type { ArchEvent, CheckRecord } from './model/types.ts';
import type { MgDiffModel } from './minigraph.ts';
import type { TaskItem } from './tasks.ts';

const ev = (at: string, kind: string, actor: string, sum: string, refs?: Record<string, unknown>): ArchEvent =>
  ({ at, kind, actor, sum, ...(refs ? { refs } : {}) });

const task = (over: Partial<TaskItem> = {}): TaskItem => ({
  id: 't5', title: '采集器并发重构', type: '重构', stage: '待验收', tri: '可派发',
  planned: ['F1'], actual: ['F1'], files: ['lib/watchlist.mjs'], agent: '鲸α', docs: [],
  body: '把采集器的并发改成池化，别丢批次。',
  evidence: [JSON.stringify({ cmd: 'node --version', exit: 0, at: '2026-11-26T10:30:00Z', ref: 'r1', note: '会话日志 line 12' })],
  ...over,
});

// ---------------------------------------------------------------- 入口三态（通道判定正反例）

test('reviewGate：总开关关闭 → 隐藏（不给死按钮）', () => {
  const status: ReviewChainStatus = {
    enabled: false, via: 'unavailable', route: null,
    levels: [],
  };
  assert.deepEqual(reviewGate(status), { mode: 'hidden' });
});

test('reviewGate：状态读不到 / 空通道表 → 置灰 + 读不到提示（如实，不装有不装没有）', () => {
  assert.deepEqual(reviewGate(null), { mode: 'single', note: REVIEW_NOTE_UNKNOWN });
  assert.deepEqual(reviewGate({ enabled: true, via: 'unavailable', route: null, levels: [] }),
    { mode: 'single', note: REVIEW_NOTE_UNKNOWN });
});

test('reviewGate：只有一条可用通道 → 置灰 + 单通道提示逐字', () => {
  const status: ReviewChainStatus = {
    enabled: true, via: 'config', route: { provider: 'duty-p', model: 'duty-m' },
    levels: [
      { level: 'host-service', ok: false },
      { level: 'direct', ok: false },
      { level: 'config', ok: true, route: { provider: 'duty-p', model: 'duty-m' } },
    ],
  };
  assert.deepEqual(reviewGate(status), { mode: 'single', note: REVIEW_NOTE_SINGLE });
});

test('reviewGate：通道全不可用 → 置灰 + 没有可用通道提示', () => {
  const status: ReviewChainStatus = {
    enabled: true, via: 'unavailable', route: null,
    levels: [
      { level: 'host-service', ok: false },
      { level: 'direct', ok: false },
      { level: 'config', ok: false },
    ],
  };
  assert.deepEqual(reviewGate(status), { mode: 'single', note: REVIEW_NOTE_NONE });
});

test('reviewGate：存在与生效模型不同的异通道 → 就绪（正例）', () => {
  const status: ReviewChainStatus = {
    enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' },
    levels: [
      { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
      { level: 'direct', ok: true, route: { provider: 'p1', model: 'm1' } },
      { level: 'config', ok: true, route: { provider: 'duty-p', model: 'duty-m' } },
    ],
  };
  assert.deepEqual(reviewGate(status), { mode: 'ready' });
});

test('reviewGate：双通道同模型 → 仍算只有一个可用模型通道（换模型是核心，反例）', () => {
  const status: ReviewChainStatus = {
    enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' },
    levels: [
      { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
      { level: 'direct', ok: true, route: { provider: 'p1', model: 'm1' } },
    ],
  };
  assert.deepEqual(reviewGate(status), { mode: 'single', note: REVIEW_NOTE_SINGLE });
});

// ---------------------------------------------------------------- 请求内容组装（正反例）

test('buildReviewContent：任务正文 + 证据清单两半 + 改动摘要四件齐全（正例）', () => {
  const events = [
    ev('2026-11-26T10:05:00Z', 'progress', 'agent', '去重逻辑改完了', { task: 't5', files: ['lib/watchlist.mjs'] }),
    ev('2026-11-26T10:06:00Z', 'progress', 'agent', '别人的进度', { task: 't6' }),
    ev('2026-11-26T10:07:00Z', 'progress', '小汐', '开始补断言', { task: 't5' }),
  ];
  const diff: MgDiffModel = {
    project: 'p', nodes: [], added: 1, removed: 1, truncated: false, empty: false,
    summary: '这次改动：新加的联系 1 条、断掉的联系 1 条，动到 2 个对象',
    edges: [
      { from: 'feature:F1', to: 'file:lib/state.mjs', kind: 'spine', diff: 'add' },
      { from: 'feature:F1', to: 'file:lib/fetch.mjs', kind: 'spine', diff: 'del' },
    ],
  };
  const content = buildReviewContent({ task: task(), events, diff });
  assert.equal(content.taskId, 't5');
  assert.equal(content.taskTitle, '采集器并发重构');
  assert.equal(content.taskBody, '把采集器的并发改成池化，别丢批次。');
  assert.equal(content.progress.length, 2, '只收 refs.task=t5 的进度上报');
  assert.equal(content.progress[0]!.sum, '去重逻辑改完了');
  assert.deepEqual(content.progress[0]!.files, ['lib/watchlist.mjs']);
  assert.equal(content.evidence.length, 1);
  assert.equal(content.evidence[0]!.cmd, 'node --version');
  assert.equal(content.evidence[0]!.exit, 0);
  assert.equal(content.evidence[0]!.note, '会话日志 line 12');
  assert.equal(content.change?.summary, '这次改动：新加的联系 1 条、断掉的联系 1 条，动到 2 个对象');
  assert.deepEqual(content.change?.added, ['功能 F1 → 文件 lib/state.mjs']);
  assert.deepEqual(content.change?.removed, ['功能 F1 → 文件 lib/fetch.mjs']);
});

test('buildReviewContent：没有上报/没落证据/没取到对照 → 如实空（反例，不装满）', () => {
  const content = buildReviewContent({ task: task({ evidence: undefined, body: '' }), events: [], diff: null });
  assert.deepEqual(content.progress, []);
  assert.deepEqual(content.evidence, []);
  assert.equal(content.change, null);
  assert.equal(content.taskBody, '');
});

test('buildReviewContent：坏证据条目原文如实带过（手编坏条目不静默丢）', () => {
  const content = buildReviewContent({
    task: task({ evidence: ['这不是 JSON'] }), events: [], diff: null,
  });
  assert.equal(content.evidence.length, 1);
  assert.ok(content.evidence[0]!.cmd.startsWith('（看不懂的证据记录，原样带过）'));
  assert.equal(content.evidence[0]!.exit, null);
});

test('reviewNodeLabel：图节点键 → 白话行文（功能/文件/任务…；未知前缀原样）', () => {
  assert.equal(reviewNodeLabel('feature:F1'), '功能 F1');
  assert.equal(reviewNodeLabel('file:lib/a.mjs'), '文件 lib/a.mjs');
  assert.equal(reviewNodeLabel('task:t5'), '任务 t5');
  assert.equal(reviewNodeLabel('weird:x'), 'weird:x');
  assert.equal(reviewNodeLabel('nocolon'), 'nocolon');
});

// ---------------------------------------------------------------- 意见卡 payload 与采纳映射（正反例）

const cardPayload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  notice: REVIEW_NOTICE,
  task: 't5',
  taskTitle: '采集器并发重构',
  opinion: { agree: '同意段', concerns: '顾虑段', suggestions: '建议段' },
  meta: { channel: 'config', provider: 'duty-p', model: 'duty-m' },
  ...over,
});

test('parseReviewPayload：三段/标注/来源如实归一（正例）', () => {
  const p = parseReviewPayload(cardPayload());
  assert.equal(p.notice, REVIEW_NOTICE);
  assert.equal(p.task, 't5');
  assert.deepEqual(p.opinion, { agree: '同意段', concerns: '顾虑段', suggestions: '建议段' });
  assert.equal(p.parseFailed, false);
  assert.equal(p.raw, undefined);
  assert.equal(p.meta.channel, 'config');
  assert.equal(p.meta.model, 'duty-m');
  assert.equal(reviewChannelLine(p), '意见来自 插件专属配置 · 模型 duty-m');
});

test('parseReviewPayload：半截形态容忍（缺段按空、parseFailed/raw 如实透出）', () => {
  const p = parseReviewPayload({ opinion: { agree: '只有一段' }, parseFailed: true, raw: '散文原文' });
  assert.deepEqual(p.opinion, { agree: '只有一段', concerns: '', suggestions: '' });
  assert.equal(p.parseFailed, true);
  assert.equal(p.raw, '散文原文');
  assert.equal(p.meta.channel, '');
  assert.equal(reviewChannelLine(p), '');
});

test('reviewTaskDraft：建议段第一行做标题、三段全文进正文（正例）', () => {
  const d = reviewTaskDraft(parseReviewPayload(cardPayload()));
  assert.equal(d?.title, '复核建议：建议段');
  assert.ok(d!.body.includes('「采集器并发重构」的模型复核参考'));
  assert.ok(d!.body.includes(REVIEW_NOTICE));
  assert.ok(d!.body.includes('同意：') && d!.body.includes('同意段'));
  assert.ok(d!.body.includes('顾虑：') && d!.body.includes('顾虑段'));
  assert.ok(d!.body.includes('建议：') && d!.body.includes('建议段'));
});

test('reviewTaskDraft：建议段空退到顾虑段；两段都空 = 没有可开的活 → null（反例）', () => {
  const fallback = reviewTaskDraft(parseReviewPayload(cardPayload({
    opinion: { agree: '同意段', concerns: '顾虑里的一句', suggestions: '' },
  })));
  assert.equal(fallback?.title, '复核建议：顾虑里的一句');
  assert.equal(reviewTaskDraft(parseReviewPayload(cardPayload({
    opinion: { agree: '只有同意', concerns: '  ', suggestions: '' },
  }))), null);
});

// ---------------------------------------------------------------- 交叉复核对标补强（只加：验收条目材料 / 任务书结构面 / basis）

const FEATS = [
  { id: 'F1', name: 'watchlist 采集', acceptance: [
    { id: 'A1', text: '并发上限可配置，改完不用重启', source: '.archmap/specs/x#验收-1', check: 'node --version', level: 'scenario' },
    { id: 'A2', text: '退避时批次不丢', source: '.archmap/specs/x#验收-2' },
  ] },
  { id: 'F3', name: '月文件台账', acceptance: [] },
];

const run = (feature: string, acceptance: string | null, ok: boolean, at: string): CheckRecord => ({
  at, feature, cmd: 'node --version', ok, timeout: false, exit: ok ? 0 : 1, commit: null, changed: [], files: [], acceptance,
});

test('reviewCriteriaOf：covers 逐条解析——编号/原文/级别/体检命令/当前结论，与「覆盖的验收」段同口径（正例）', () => {
  const checks: CheckRecord[] = [
    run('F1', 'A1', false, '2026-11-26T10:00:00Z'),
    run('F1', 'A1', true, '2026-11-26T10:30:00Z'),
  ];
  const rows = reviewCriteriaOf(['F1:A1', 'F1:A2'], FEATS, checks);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    ref: 'F1:A1', text: '并发上限可配置，改完不用重启', level: '场景级', check: 'node --version', state: '通过',
  }, '最近一条记录通过 → 通过；场景级如实');
  assert.deepEqual(rows[1], { ref: 'F1:A2', text: '退避时批次不丢', level: '单元级', state: '人工验收' },
    '没声明体检命令且无记录 = 人工验收；没标级别按单元级');
});

test('reviewCriteriaOf：失败 / 还没跑 / 已豁免如实（与验收结论矩阵同一张判定表）', () => {
  const failed: CheckRecord[] = [run('F1', 'A1', true, '2026-11-26T10:00:00Z'), run('F1', 'A1', false, '2026-11-26T10:31:00Z')];
  assert.equal(reviewCriteriaOf(['F1:A1'], FEATS, failed)[0]!.state, '失败', '最近一条记录失败 → 失败');
  assert.equal(reviewCriteriaOf(['F1:A1'], FEATS, [])[0]!.state, '还没跑', '声明了体检命令但没有记录 → 还没跑');
  const waived: CheckRecord[] = [...failed, {
    ...run('F1', 'A1', false, '2026-11-26T10:40:00Z'),
    kind: 'waiver', waiver: { reason: '看完签字放行', by: '阿鲸' }, ref: '2026-11-26T10:31:00Z',
  }];
  assert.equal(reviewCriteriaOf(['F1:A1'], FEATS, waived)[0]!.state, '已豁免', '最近一条是签字放行 → 已豁免');
});

test('reviewCriteriaOf：坏声明 / 功能清单没取到 / 条目已不存在 / 体检记录没取到——如实带过不静默丢（反例）', () => {
  const rows = reviewCriteriaOf(['看不懂的声明', 'F1:A1', 'F9:A1', 'F3:A1'], FEATS, [run('F1', 'A1', true, '2026-11-26T10:30:00Z')]);
  assert.equal(rows.length, 4, 'covers 有几条就带几条，读不成的也带');
  assert.deepEqual({ ref: rows[0]!.ref, text: rows[0]!.text, note: rows[0]!.note },
    { ref: '看不懂的声明', text: '', note: REVIEW_CRITERION_UNPARSED });
  assert.equal(rows[1]!.text, '并发上限可配置，改完不用重启');
  assert.equal(rows[2]!.note, REVIEW_CRITERION_DANGLING, '功能不在 = 失联');
  assert.equal(rows[3]!.note, REVIEW_CRITERION_DANGLING, '功能在但条目不在 = 同样失联');
  assert.equal(REVIEW_CRITERION_UNPARSED, '这条覆盖声明看不懂（手编条目，原样带过）');
  assert.equal(REVIEW_CRITERION_DANGLING, '条目已不存在（引用还在任务里，如实标注）');
  assert.equal(reviewCriteriaOf(['F1:A1'], null, [])[0]!.note, REVIEW_CRITERION_NO_FEATURES);
  assert.equal(REVIEW_CRITERION_NO_FEATURES, '功能清单还没取到，条目原文读不到');
  assert.equal(reviewCriteriaOf(['F1:A1'], FEATS, null)[0]!.state, '', '体检记录没取到：结论留空，不装通过也不装没跑');
  assert.deepEqual(reviewCriteriaOf(undefined, FEATS, []), []);
  assert.deepEqual(reviewCriteriaOf([], FEATS, []), []);
});

test('reviewLevelLabel：场景级 / 单元级（没标按单元级）', () => {
  assert.equal(reviewLevelLabel('scenario'), '场景级');
  assert.equal(reviewLevelLabel('unit'), '单元级');
  assert.equal(reviewLevelLabel(undefined), '单元级');
});

test('buildReviewContent：带功能清单与体检记录——验收条目/经办/计划实际功能/改动文件/证据对应声明齐全（正例）', () => {
  const events = [
    ev('2026-11-26T10:05:00Z', 'progress', 'agent', '池化改完了', { task: 't5', files: ['lib/pool.mjs', 'lib/watchlist.mjs'] }),
    ev('2026-11-26T10:06:00Z', 'progress', 'agent', '别人的进度', { task: 't6', files: ['lib/other.mjs'] }),
  ];
  const t = task({
    planned: ['F1'], actual: ['F1', 'F9'], files: ['lib/watchlist.mjs'], covers: ['F1:A1', 'F1:A2'],
    evidence: [JSON.stringify({ cmd: 'node --version', exit: 0, at: '2026-11-26T10:30:00Z', ref: 'F1:A1', note: '会话日志 line 12' })],
  });
  const content = buildReviewContent({
    task: t, events, diff: null, features: FEATS, checks: [run('F1', 'A1', true, '2026-11-26T10:30:00Z')],
  });
  assert.equal(content.agent, '鲸α');
  assert.deepEqual(content.planned, ['F1（watchlist 采集）']);
  assert.deepEqual(content.actual, ['F1（watchlist 采集）', 'F9'], '功能名读不到只给编号');
  assert.deepEqual(content.criteria.map((c) => c.ref), ['F1:A1', 'F1:A2']);
  assert.equal(content.criteria[0]!.state, '通过');
  assert.equal(content.evidence[0]!.ref, 'F1:A1', '证据对应的声明随行带上（模型拿它把证据对到条目上）');
  assert.deepEqual(content.changedFiles, ['lib/watchlist.mjs', 'lib/pool.mjs'],
    '任务点名文件在前、上报流文件随后，顺序去重；别的任务的文件不混入');
  // 既有四件不受补强影响。
  assert.equal(content.taskBody, '把采集器的并发改成池化，别丢批次。');
  assert.equal(content.progress.length, 1);
  assert.equal(content.evidence.length, 1);
  assert.equal(content.change, null);
});

test('buildReviewContent：没有 covers / 不传功能清单与体检记录——如实空，旧调用形态照旧可用（反例）', () => {
  const bare = buildReviewContent({ task: task(), events: [], diff: null });
  assert.deepEqual(bare.criteria, []);
  assert.deepEqual(bare.changedFiles, ['lib/watchlist.mjs']);
  assert.deepEqual(bare.planned, ['F1'], '功能清单没给：只给编号');
  assert.equal(bare.agent, '鲸α');
  const unresolved = buildReviewContent({ task: task({ covers: ['F1:A1'] }), events: [], diff: null });
  assert.deepEqual(unresolved.criteria,
    [{ ref: 'F1:A1', text: '', level: '单元级', state: '', note: REVIEW_CRITERION_NO_FEATURES }]);
});

test('parseReviewPayload：basis 如实归一（正例）/ 缺 basis 不出键 / 坏形态按空兜底（反例）', () => {
  const p = parseReviewPayload(cardPayload({
    basis: { evidence: 1, progress: 2, criteria: 3, files: 4, structural: true, evidenceAt: '2026-11-26T10:30:00Z' },
  }));
  assert.deepEqual(p.basis, { evidence: 1, progress: 2, criteria: 3, files: 4, structural: true, evidenceAt: '2026-11-26T10:30:00Z' });
  assert.equal(parseReviewPayload(cardPayload()).basis, undefined, '旧候选没有 basis：不出键');
  assert.equal(parseReviewPayload(cardPayload({ basis: '坏形态' })).basis, undefined);
  assert.deepEqual(parseReviewPayload(cardPayload({ basis: { evidence: -1, files: 'x' } })).basis,
    { evidence: 0, progress: 0, criteria: 0, files: 0, structural: false, evidenceAt: '' });
});

test('reviewBasisLine：计数如实逐字；没有验收条目就不提那一段（不装满）', () => {
  assert.equal(
    reviewBasisLine({ evidence: 1, progress: 1, criteria: 2, files: 3, structural: true, evidenceAt: '2026-11-26T10:30:00Z' }),
    '意见基于当时的材料：完工证据 1 条（最近一条 2026-11-26 10:30） · 验收条目 2 条 · 改动文件 3 个 · 结构对照已取到',
  );
  assert.equal(
    reviewBasisLine({ evidence: 0, progress: 0, criteria: 0, files: 0, structural: false, evidenceAt: '' }),
    '意见基于当时的材料：完工证据 0 条 · 改动文件 0 个',
  );
});

test('reviewGate：备用通道可用但没报模型——证明不了换了模型，从严置灰（只加）', () => {
  const status: ReviewChainStatus = {
    enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' },
    levels: [
      { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
      { level: 'direct', ok: true },
    ],
  };
  assert.deepEqual(reviewGate(status), { mode: 'single', note: REVIEW_NOTE_SINGLE });
});

test('reviewGate：换模型判据 = provider 或 model 任一不同（只加）', () => {
  const base = { enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' } };
  assert.deepEqual(reviewGate({ ...base, levels: [
    { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
    { level: 'direct', ok: true, route: { provider: 'p1', model: 'm2' } },
  ] }), { mode: 'ready' }, '同 provider 异 model：算换模型');
  assert.deepEqual(reviewGate({ ...base, levels: [
    { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
    { level: 'direct', ok: true, route: { provider: 'p2', model: 'm1' } },
  ] }), { mode: 'ready' }, '异 provider 同 model：算换模型');
});
