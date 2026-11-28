/** ui/src/checks.ts 纯函数单测（M2 第 5 轮 PLAN §11.9 + M3 R4 验收结论矩阵，PLAN §13.2-D32/D33）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCEPTANCE_STATE_LABELS, acceptanceRecords, acceptanceState, acceptanceTone, activeWaiver,
  checkAcceptanceOf, checkFeatureOf, checkMarkOf, checkTurns, CONFLICT_BADGE_LABEL, conflictDrawerNote,
  conflictTitle, healthBadge, healthBadgeLabel, healthBadgeTitle,
  healthTone, healthsByFeature, lastRunRecord, runRecordSummary, turnLabel, validateCheckCmd,
  waiveAcceptanceOf,
} from './checks.ts';
import type { ArchEvent, CheckRecord } from './model/types.ts';

function checkEvent(at: string, feature: string, result: 'pass' | 'fail'): ArchEvent {
  return { at, kind: 'check', actor: '你', sum: `体检${result === 'pass' ? '通过' : '失败'}「${feature}」`, refs: { feature, result } };
}

test('徽标三态展示：档位/短文案/白话 title（PLAN §11.9 §3 四句）', () => {
  assert.equal(healthTone('pass'), 'ok');
  assert.equal(healthTone('stale'), 'warn');
  assert.equal(healthTone('fail'), 'err');
  assert.equal(healthTone('未知新档位'), 'warn', '未知档位按 warn 保守显示');
  assert.equal(healthBadgeLabel('pass'), '体检通过');
  assert.equal(healthBadgeLabel('stale'), '待复检');
  assert.equal(healthBadgeLabel('fail'), '体检失败');
  // title 白话四句：通过 / 改动后未复检 / 失败 / 从未体检。
  assert.match(healthBadgeTitle('pass', true), /最近体检通过/);
  assert.match(healthBadgeTitle('stale', true), /改动后未重新体检/);
  assert.match(healthBadgeTitle('fail', false), /最近体检失败/);
  assert.match(healthBadgeTitle('stale', null), /尚未体检/);
  const b = healthBadge({ state: 'fail', last_ok: false });
  assert.deepEqual(b, { tone: 'err', label: '体检失败', title: healthBadgeTitle('fail', false) });
});

test('healthsByFeature：GET /api/checks 的 features[] 归组（画布徽标数据）', () => {
  const m = healthsByFeature([
    { feature: 'F1', name: '一', state: 'pass', last_at: 't', last_ok: true, changed: [] },
    { feature: 'F2', name: '二', state: 'fail', last_at: 't', last_ok: false, changed: ['x'] },
  ]);
  assert.deepEqual(m.get('F1'), { state: 'pass', last_ok: true });
  assert.deepEqual(m.get('F2'), { state: 'fail', last_ok: false });
  assert.equal(m.size, 2);
});

// ---- 冲突预警（M3 R5b，PLAN §13.2-D27）：黄条短文案 / 悬停白话 / 抽屉说明行 / 归组透传 ----

test('conflict 纯函数：黄条短文案 + D27 白话 title + 抽屉说明行（份数代入与文档清单）', () => {
  const two = { docs: ['docs/b.md', 'docs/a.md'], base_at: '2026-11-13T09:02:00+08:00' };
  assert.equal(CONFLICT_BADGE_LABEL, '结论可能过期');
  assert.equal(
    conflictTitle(two),
    '体检通过后有 2 份相关文档被改动（docs/b.md、docs/a.md），结论可能过期，请重新体检确认',
  );
  assert.equal(
    conflictDrawerNote(two),
    '体检通过后有 2 份相关文档被改动——结论可能已过期：docs/b.md、docs/a.md'
    + '（最近一次体检通过：2026-11-13 09:02）。重新跑一次体检确认。',
  );
  const three = { docs: ['docs/1.md', 'docs/2.md', 'docs/3.md'], base_at: '2026-11-13T09:02:00Z' };
  assert.match(conflictTitle(three), /有 3 份相关文档被改动/);
  assert.match(conflictDrawerNote(three), /2026-11-13 09:02/);
});

test('healthsByFeature 透传 conflict（M3 R5b：黄条数据源随徽标数据同一归组；无信号无键）', () => {
  const m = healthsByFeature([
    { feature: 'F1', name: '一', state: 'fail', last_at: 't', last_ok: false, changed: [], conflict: { docs: ['docs/a.md', 'docs/b.md'], base_at: 't0' } },
    { feature: 'F2', name: '二', state: 'pass', last_at: 't', last_ok: true, changed: [] },
  ]);
  assert.deepEqual(m.get('F1'), {
    state: 'fail', last_ok: false,
    conflict: { docs: ['docs/a.md', 'docs/b.md'], base_at: 't0' },
  });
  assert.deepEqual(m.get('F2'), { state: 'pass', last_ok: true });
});

test('checkMarkOf/checkFeatureOf：只认 check 事件与合法 result（未知/缺失按 null）', () => {
  assert.equal(checkMarkOf(checkEvent('t', 'F1', 'pass')), 'pass');
  assert.equal(checkMarkOf({ at: 't', kind: 'scan', actor: 'e', sum: 's' }), null, '非 check 事件恒 null');
  assert.equal(checkMarkOf({ at: 't', kind: 'check', actor: '你', sum: 's', refs: {} }), null, 'result 缺失按 null');
  assert.equal(checkMarkOf({ at: 't', kind: 'check', actor: '你', sum: 's', refs: { result: '??' } }), null);
  assert.equal(checkFeatureOf(checkEvent('t', 'F1', 'fail')), 'F1');
  assert.equal(checkFeatureOf({ at: 't', kind: 'check', actor: '你', sum: 's' }), null);
});

test('checkTurns：同功能相邻结论翻转处标转折（绿转红/红转绿；缺失结论不打断序列）', () => {
  const rows = [
    { projectId: 'p', seq: 0, event: checkEvent('2026-11-13T09:00:00Z', 'F1', 'pass') },
    { projectId: 'p', seq: 1, event: checkEvent('2026-11-13T10:00:00Z', 'F1', 'pass') },
    { projectId: 'p', seq: 2, event: checkEvent('2026-11-13T11:00:00Z', 'F1', 'fail') },
    { projectId: 'p', seq: 3, event: { at: 't', kind: 'scan', actor: 'e', sum: 's' } },
    { projectId: 'p', seq: 4, event: { at: 't2', kind: 'check', actor: '你', sum: '坏行', refs: {} } },
    { projectId: 'p', seq: 5, event: checkEvent('2026-11-13T12:00:00Z', 'F1', 'pass') },
    { projectId: 'p', seq: 6, event: checkEvent('2026-11-13T12:00:00Z', 'F2', 'fail') },
  ];
  const turns = checkTurns(rows);
  assert.equal(turns.length, 2, '绿转红 + 红转绿各一次（F2 首次记录不算转折）');
  assert.deepEqual(turns[0], { projectId: 'p', feature: 'F1', at: '2026-11-13T11:00:00Z', from: 'pass', to: 'fail', seq: 2 });
  assert.deepEqual(turns[1], { projectId: 'p', feature: 'F1', at: '2026-11-13T12:00:00Z', from: 'fail', to: 'pass', seq: 5 });
  assert.equal(turnLabel(turns[0]!), '由绿转红');
  assert.equal(turnLabel(turns[1]!), '由红转绿');
  // 无事件/单条 → 无转折。
  assert.deepEqual(checkTurns([]), []);
  assert.deepEqual(checkTurns([{ projectId: 'p', seq: 0, event: checkEvent('t', 'F1', 'fail') }]), []);
});

test('validateCheckCmd：与内核同规则的元字符黑名单（mock 通道共用前端这一份）', () => {
  assert.equal(validateCheckCmd('node --version').ok, true);
  assert.equal(validateCheckCmd('  cargo test  ').ok, true);
  for (const bad of ['a && b', 'a | b', 'a; b', 'a > x', 'a < x', 'echo `x`', 'echo $(x)', 'a\nb', ' ']) {
    assert.equal(validateCheckCmd(bad).ok, false, `${JSON.stringify(bad)} 应被拒`);
  }
});

// ---- M3 R4：验收条目结论矩阵（D32/D33；判定表与内核 derive_health 同一套口径）----

function runRec(at: string, ok: boolean, extra: Partial<CheckRecord> = {}): CheckRecord {
  return {
    at, feature: 'F1', cmd: 'git --version', ok, timeout: false, exit: ok ? 0 : 1,
    commit: null, changed: [], files: ['lib/a.ts'], kind: 'run', ...extra,
  };
}

/** 豁免行（kind=waiver，无运行字段——读侧先按 kind 分流，D33 记录形态）。 */
function waiverRec(at: string, ref: string, extra: Partial<CheckRecord> = {}): CheckRecord {
  return {
    at, feature: 'F1', kind: 'waiver', acceptance: null,
    waiver: { reason: '外部依赖挂了', by: '张三' }, ref,
    ...extra,
  } as unknown as CheckRecord;
}

test('五态结论判定表：最近记录是豁免 → 已豁免；运行记录按结论；无记录按声明分「还没跑/人工验收」', () => {
  // 无记录：声明了命令 = 还没跑；没声明 = 人工验收（引擎拒跑人工条目，无记录可言）。
  assert.equal(acceptanceState([], true), 'none');
  assert.equal(acceptanceState([], false), 'manual');
  // 最近一条是运行记录 → 按结论（旧记录无 kind 键零迁移，按 run 读）。
  assert.equal(acceptanceState([runRec('t0', true)], true), 'pass');
  assert.equal(acceptanceState([runRec('t0', false)], true), 'fail');
  const noKind = { ...runRec('t0', true) } as CheckRecord;
  delete (noKind as { kind?: string }).kind;
  assert.equal(acceptanceState([noKind], true), 'pass', '0.2.0 旧记录无 kind 键按 run 读');
  // 最近一条是豁免 → 已豁免（即便更早有红灯；不复绿、不回「还没跑」）。
  const waived = [runRec('t0', true), runRec('t1', false), waiverRec('t2', 't1')];
  assert.equal(acceptanceState(waived, true), 'waived');
  // 豁免之后又跑：最新是运行记录 → 原三态接管（复检通过归绿 / 又红回 fail）。
  assert.equal(acceptanceState([...waived, runRec('t3', true)], true), 'pass', '复检通过 → 归绿');
  assert.equal(acceptanceState([...waived, runRec('t3', false)], true), 'fail', '复检又红 → 回失败（需重新签字）');
  // 五态词表 = 定稿表 #6 逐字。
  assert.deepEqual(ACCEPTANCE_STATE_LABELS, {
    pass: '通过', fail: '失败', none: '还没跑', manual: '人工验收', waived: '已豁免',
  });
  assert.deepEqual(
    (['pass', 'fail', 'none', 'manual', 'waived'] as const).map(acceptanceTone),
    ['ok', 'err', 'idle', 'manual', 'waived'],
  );
});

test('acceptanceRecords：按 feature + acceptance 双维切流（与内核 entries_for 同口径，功能级不混入）', () => {
  const checks: CheckRecord[] = [
    runRec('t0', true), // 功能级（无 acceptance 键）
    runRec('t1', false, { acceptance: 'A1' }),
    runRec('t2', true, { acceptance: 'A2' }),
    waiverRec('t3', 't1', { acceptance: 'A1' }),
    runRec('t4', true, { feature: 'F2', acceptance: 'A1' }), // 别的功能同名条目
  ];
  const a1 = acceptanceRecords(checks, 'F1', 'A1');
  assert.deepEqual(a1.map((r) => r.at), ['t1', 't3'], '条目子流含豁免行、不含功能级与 F2');
  assert.deepEqual(acceptanceRecords(checks, 'F1', 'A2').map((r) => r.at), ['t2']);
  assert.deepEqual(acceptanceRecords(checks, 'F1', 'A9'), [], '点名不存在的条目 → 空流');
});

test('lastRunRecord / activeWaiver / runRecordSummary：摘要取运行行、豁免行给签字三件套', () => {
  const records = [runRec('t1', false), waiverRec('t2', 't1')];
  const last = lastRunRecord(records);
  assert.equal(last?.at, 't1', '最近一次「运行」记录（豁免行不算运行）');
  assert.equal(lastRunRecord([]), null);
  const w = activeWaiver(records);
  assert.deepEqual({ by: w?.by, reason: w?.reason, ref: w?.ref }, { by: '张三', reason: '外部依赖挂了', ref: 't1' });
  assert.equal(activeWaiver([runRec('t1', false)]), null, '没有生效豁免 → null');
  assert.equal(activeWaiver([runRec('t1', false), waiverRec('t2', 't1'), runRec('t3', true)]), null,
    '复检接管后旧豁免不再生效');
  assert.match(runRecordSummary(runRec('2026-11-14T10:11:12Z', true)), /2026-11-14 10:11 · 通过 · 退出码 0 · git --version/);
  assert.match(runRecordSummary(runRec('t', false)), /失败/);
  assert.match(runRecordSummary({ ...runRec('t', false), timeout: true, exit: null }), /超时终止 · 无退出码/);
});

test('已豁免徽标第四态（D33 可见面 + 定稿表 #5 整句）：非绿非红、title 带谁/何时/理由', () => {
  assert.equal(healthTone('waived'), 'waived', '独立档位（不落 amber 待复检档）');
  assert.equal(healthBadgeLabel('waived'), '已豁免');
  const title = healthBadgeTitle('waived', null, { at: '2026-11-14T10:00:00Z', by: '张三', reason: '外部依赖挂了' });
  assert.match(title, /体检失败，但 张三 在 2026-11-14 10:00 签字放行（理由：外部依赖挂了），改动后将重新体检/);
  const b = healthBadge({ state: 'waived', last_ok: null, waiver: { at: '2026-11-14T10:00:00Z', by: '张三', reason: 'r' } });
  assert.deepEqual([b.tone, b.label], ['waived', '已豁免']);
  // 无签字摘要兜底（手编/旧数据）：仍给出整句骨架，不冒充绿灯。
  assert.match(healthBadgeTitle('waived', null), /签字放行/);
});

test('checkAcceptanceOf/waiveAcceptanceOf：refs.acceptance 只在对应 kind 上取', () => {
  const accCheck: ArchEvent = { at: 't', kind: 'check', actor: '你', sum: 's', refs: { feature: 'F1', result: 'pass', acceptance: 'A2' } };
  assert.equal(checkAcceptanceOf(accCheck), 'A2');
  assert.equal(checkAcceptanceOf(checkEvent('t', 'F1', 'pass')), null, '功能级 check 无 acceptance');
  assert.equal(checkAcceptanceOf({ at: 't', kind: 'waive', actor: '你', sum: 's', refs: { acceptance: 'A2' } }), null, '只认 check');
  const accWaive: ArchEvent = { at: 't', kind: 'waive', actor: '你', sum: 's', refs: { feature: 'F1', acceptance: 'A2' } };
  assert.equal(waiveAcceptanceOf(accWaive), 'A2');
  assert.equal(waiveAcceptanceOf({ at: 't', kind: 'waive', actor: '你', sum: 's', refs: { feature: 'F1' } }), null, '功能级豁免恒 null');
  assert.equal(waiveAcceptanceOf(accCheck), null);
});

test('checkTurns 不吃条目级记录：验收条目红绿不造功能卡上不存在的假转折', () => {
  const rows = [
    { projectId: 'p', seq: 0, event: checkEvent('2026-11-13T09:00:00Z', 'F1', 'pass') },
    // 条目级失败（refs.acceptance）夹在功能级两条绿之间：不打断功能健康线。
    { projectId: 'p', seq: 1, event: { at: '2026-11-13T10:00:00Z', kind: 'check', actor: '你', sum: '验收 A1', refs: { feature: 'F1', result: 'fail', acceptance: 'A1' } } },
    { projectId: 'p', seq: 2, event: checkEvent('2026-11-13T11:00:00Z', 'F1', 'pass') },
    { projectId: 'p', seq: 3, event: checkEvent('2026-11-13T12:00:00Z', 'F1', 'fail') },
  ];
  assert.deepEqual(checkTurns(rows).map((t) => [t.seq, t.from, t.to]), [[3, 'pass', 'fail']],
    '唯一转折 = 功能级绿→红（seq 3）');
});
