/** ui/src/gap.ts 纯函数单测（0.1.0 P5 账本挂节点切片：验收证据覆盖缺口三态 + 画布角标）。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CheckRecord } from './model/types.ts';
import {
  ACCEPTANCE_GAP_LABELS, acceptanceGapOf, gapBadgeOf, gapBadgesByFeature, gapCounts, gapRowsOf, gapTone,
} from './gap.ts';

/** 记录工厂（缺字段按协议缺省兜底的读侧形态）。 */
const rec = (over: Partial<CheckRecord>): CheckRecord => ({
  at: '2026-11-20T10:00:00+08:00', feature: 'F1', cmd: 'node --version', ok: true, timeout: false,
  exit: 0, commit: null, changed: [], files: [], ...over,
});

const acc = (over: Partial<{ id: string; text: string; source: string; check?: string }>) => ({
  id: 'A1', text: '断言', source: 'specs/s1.md#锚点', ...over,
});

// ---- acceptanceGapOf：三态判定全分支 ----

test('缺口三态：声明无记录 = 有声明无证据（manual 不算缺口）', () => {
  assert.equal(acceptanceGapOf([], true, false), 'no-evidence');
  assert.equal(acceptanceGapOf([], true, true), 'no-evidence', '零记录时 stale 不改变「无证据」结论');
  assert.equal(acceptanceGapOf([], false, false), null, '人工验收（没配命令）不算缺口');
});

test('缺口三态：最近失败未豁免 = 红灯未豁免；豁免行在尾 = 无缺口（不是未豁免）', () => {
  assert.equal(acceptanceGapOf([rec({ ok: false })], true, false), 'red-open');
  assert.equal(
    acceptanceGapOf([rec({ ok: false }), rec({ ok: false, at: '2026-11-21T09:00:00+08:00', kind: 'waiver', waiver: { reason: '放行', by: '张三' }, ref: 'x' })], true, false),
    null,
    '最近一条是豁免行 → 已豁免，不算红灯未豁免',
  );
});

test('缺口三态：通过 + 功能级待复检 = 有证据未复跑；通过 + 功能新鲜 = 无缺口', () => {
  assert.equal(acceptanceGapOf([rec({ ok: true })], true, true), 'not-rerun');
  assert.equal(acceptanceGapOf([rec({ ok: true })], true, false), null);
});

test('缺口三态白话短名逐字（矩阵行胶囊与图例同源）', () => {
  assert.deepEqual(ACCEPTANCE_GAP_LABELS, {
    'no-evidence': '有声明无证据', 'not-rerun': '有证据未复跑', 'red-open': '红灯未豁免',
  });
  assert.equal(gapTone('no-evidence'), 'idle');
  assert.equal(gapTone('not-rerun'), 'warn');
  assert.equal(gapTone('red-open'), 'err');
});

// ---- gapRowsOf / gapCounts：功能级清单与图例计数 ----

test('gapRowsOf：对齐条目原序，逐条结论与缺口同源现算', () => {
  const feat = { acceptance: [acc({ id: 'A1', check: 'git --version' }), acc({ id: 'A2' }), acc({ id: 'A3', check: 'git diff --quiet' })] };
  const checks = [rec({ feature: 'F1', acceptance: 'A1', ok: true }), rec({ feature: 'F1', acceptance: 'A3', ok: false })];
  const rows = gapRowsOf(feat, checks, 'F1', false);
  assert.deepEqual(rows.map((r) => r.a.id), ['A1', 'A2', 'A3']);
  assert.deepEqual(rows.map((r) => r.state), ['pass', 'manual', 'fail']);
  assert.deepEqual(rows.map((r) => r.gap), [null, null, 'red-open']);
  // 同一清单 + 功能级 stale：A1 的通过证据翻成「未复跑」。
  const stale = gapRowsOf(feat, checks, 'F1', true);
  assert.deepEqual(stale.map((r) => r.gap), ['not-rerun', null, 'red-open']);
});

test('gapCounts：三键恒在（零计数也出，图例第一次就完整）', () => {
  const rows = gapRowsOf({ acceptance: [acc({ id: 'A1', check: 'git --version' })] }, [], 'F1', false);
  assert.deepEqual(gapCounts(rows), { 'no-evidence': 1, 'not-rerun': 0, 'red-open': 0 });
  assert.deepEqual(gapCounts([]), { 'no-evidence': 0, 'not-rerun': 0, 'red-open': 0 });
});

// ---- gapBadgeOf / gapBadgesByFeature：画布两态角标 ----

test('角标：无条目 = 灰点（无覆盖）；红灯未豁免 = 红点；已豁免不算红', () => {
  assert.deepEqual(gapBadgeOf({}, [], 'F1'), { covered: false, red: false }, '无验收条目 → 灰点');
  assert.deepEqual(gapBadgeOf({ acceptance: [] }, [], 'F1'), { covered: false, red: false });
  assert.deepEqual(
    gapBadgeOf({ acceptance: [acc({ check: 'git --version' })] }, [], 'F1'), null,
    '有条目零红灯（哪怕都没跑）→ 不出角标（缺口在矩阵视图里逐条说）',
  );
  const fail = rec({ feature: 'F1', acceptance: 'A1', ok: false });
  assert.deepEqual(
    gapBadgeOf({ acceptance: [acc({ check: 'git --version' })] }, [fail], 'F1'), { covered: true, red: true },
    '存在红灯未豁免 → 红点',
  );
  const waived = [
    fail,
    rec({ feature: 'F1', acceptance: 'A1', ok: false, at: '2026-11-21T09:00:00+08:00', kind: 'waiver', waiver: { reason: '放行', by: '张三' }, ref: 'x' }),
  ];
  assert.equal(
    gapBadgeOf({ acceptance: [acc({ check: 'git --version' })] }, waived, 'F1'), null,
    '红灯已签字放行 → 红点消（豁免后不亮红）',
  );
});

test('角标批量：只带出非 null 的功能；条目级记录不串功能（feature+acceptance 双维过滤）', () => {
  const feats = [
    { id: 'F1', acceptance: [acc({ id: 'A1', check: 'git --version' })] },
    { id: 'F2' },
    { id: 'F3', acceptance: [acc({ id: 'A1' })] }, // 人工条目
  ];
  const checks = [rec({ feature: 'F9', acceptance: 'A1', ok: false })]; // 别的功能的红灯不串
  const m = gapBadgesByFeature(feats, checks);
  assert.equal(m.get('F1'), undefined, 'F1 无红灯 → 无角标');
  assert.deepEqual(m.get('F2'), { covered: false, red: false }, 'F2 无条目 → 灰点');
  assert.equal(m.get('F3'), undefined, 'F3 人工条目无记录 → 无红灯无灰点（有条目）');
});
