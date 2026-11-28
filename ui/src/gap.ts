/**
 * gap.ts —— 验收证据覆盖缺口（0.1.0 P5 账本挂节点切片）：声明（验收条目）与证据（复跑记录）
 * 的配对缺口视图。纯现算零协议零新端点——全部输入是既有缓存（features.json 的 acceptance
 * 条目 + GET /api/checks 的记录与三态推导），与结论矩阵（checks.ts 判定表）同一数据源，
 * 不新造第二套判定语义。
 *
 * 三态 gap（每条验收条目标注其一或无缺口）：
 * - 「有声明无证据」：条目声明了体检命令，但从没跑过——声明在、证据零；
 * - 「有证据未复跑」：条目最近一次体检通过，但功能级健康是「待复检」（上次通过之后归属
 *   文件/文档有改动）——证据在、可能已过期；功能级 stale 判据在内核，前端只消费推导结果；
 * - 「红灯未豁免」：条目最近一次体检失败且没人签字放行——红灯还开着。
 * 不进三态的条目（如实，不算缺口）：人工验收（没配命令，本来就没有自动证据）、已豁免
 * （红灯有人签字，不是「未豁免」）、证据新鲜（通过且功能无改动）。
 *
 * 画布缺口角标（功能级汇总，两态）：无覆盖=灰点（功能没有任何验收条目）；有红灯=红点
 * （存在「红灯未豁免」条目）；其余（有条目且无开着的红灯）不出角标——矩阵视图里已有逐条
 * 缺口，卡上不再重复噪音。
 *
 * 测试分层（仓库惯例）：本模块纯函数 → gap.test.ts（node --test）；DOM 呈现与页面接入
 * → tools/ui_smoke.py 真浏览器。
 */
import { acceptanceRecords, acceptanceState, type AcceptanceState } from './checks.ts';
import type { AcceptanceEntry, CheckRecord } from './model/types.ts';

/** 缺口三态（判定 = acceptanceState 五态 + 功能级 stale 的纯前端现算）。 */
export type AcceptanceGap = 'no-evidence' | 'not-rerun' | 'red-open';

/** 三态白话短名（矩阵行缺口胶囊与图例逐字）。 */
export const ACCEPTANCE_GAP_LABELS: Record<AcceptanceGap, string> = {
  'no-evidence': '有声明无证据',
  'not-rerun': '有证据未复跑',
  'red-open': '红灯未豁免',
};

/** 三态 → 视觉档：无证据灰（idle）/ 未复跑琥珀（warn）/ 红灯红（err）。 */
export function gapTone(g: AcceptanceGap): 'idle' | 'warn' | 'err' {
  return g === 'no-evidence' ? 'idle' : g === 'not-rerun' ? 'warn' : 'err';
}

/** 三态悬停白话（胶囊 title——第一次打开的人能看懂缺口在说什么）。 */
export const ACCEPTANCE_GAP_TITLES: Record<AcceptanceGap, string> = {
  'no-evidence': '该验收已配置体检命令但未运行；点「运行体检」补充证据。',
  'not-rerun': '该验收上次体检通过，此后功能有改动，证据可能过期；请复跑确认。',
  'red-open': '该验收最近一次体检失败且未放行；可修复后复跑，或签字放行。',
};

/**
 * 一条验收的缺口三态（null = 不算缺口）。判定与结论矩阵同一子流（acceptanceRecords
 * feature+acceptance 双维过滤，D32 口径），`featureStale` = 功能级健康为「待复检」。
 */
export function acceptanceGapOf(records: CheckRecord[], hasCheck: boolean, featureStale: boolean): AcceptanceGap | null {
  const st: AcceptanceState = acceptanceState(records, hasCheck);
  if (st === 'none') return 'no-evidence'; // 声明了命令、零记录
  if (st === 'fail') return 'red-open'; // 最近失败且没豁免（waived 分支在先）
  if (st === 'pass' && featureStale) return 'not-rerun'; // 有证据但功能有改动未复检
  return null; // manual / waived / 证据新鲜
}

/** 一个功能的缺口行（对齐验收段矩阵行序：条目原序）。 */
export interface GapRow {
  a: AcceptanceEntry;
  /** 结论五态（与结论胶囊同源）。 */
  state: AcceptanceState;
  /** 缺口三态；null = 不算缺口（人工验收 / 已豁免 / 证据新鲜）。 */
  gap: AcceptanceGap | null;
}

/** 功能的条目级缺口清单（调用方给功能级 stale 布尔——来源 GET /api/checks 的 features[]）。 */
export function gapRowsOf(
  feat: { acceptance?: AcceptanceEntry[] },
  checks: CheckRecord[],
  feature: string,
  featureStale: boolean,
): GapRow[] {
  return (feat.acceptance ?? []).map((a) => {
    const records = acceptanceRecords(checks, feature, a.id);
    return { a, state: acceptanceState(records, !!a.check?.trim()), gap: acceptanceGapOf(records, !!a.check?.trim(), featureStale) };
  });
}

/** 三态计数（图例用；恒含三键，零计数也出——图例第一次就完整）。 */
export function gapCounts(rows: GapRow[]): Record<AcceptanceGap, number> {
  const out: Record<AcceptanceGap, number> = { 'no-evidence': 0, 'not-rerun': 0, 'red-open': 0 };
  for (const r of rows) if (r.gap) out[r.gap] += 1;
  return out;
}

/** 画布缺口角标（功能级两态）。null = 不出角标（有条目且无开着的红灯）。 */
export interface GapBadge {
  /** false = 无覆盖（没有任何验收条目）→ 灰点。 */
  covered: boolean;
  /** true = 存在「红灯未豁免」条目 → 红点（赢过灰点）。 */
  red: boolean;
}

/** 单功能的角标判定（条目声明 + 记录子流现算）。 */
export function gapBadgeOf(feat: { acceptance?: AcceptanceEntry[] }, checks: CheckRecord[], feature: string): GapBadge | null {
  const list = feat.acceptance ?? [];
  if (!list.length) return { covered: false, red: false };
  const red = list.some((a) => acceptanceGapOf(acceptanceRecords(checks, feature, a.id), !!a.check?.trim(), false) === 'red-open');
  return red ? { covered: true, red: true } : null;
}

/** 一批功能 → feature id → 角标（画布场景推导入参；只带出非 null 的）。 */
export function gapBadgesByFeature<F extends { id: string; acceptance?: AcceptanceEntry[] }>(
  features: F[],
  checks: CheckRecord[],
): Map<string, GapBadge> {
  const out = new Map<string, GapBadge>();
  for (const f of features) {
    const b = gapBadgeOf(f, checks, f.id);
    if (b) out.set(f.id, b);
  }
  return out;
}

/** 角标悬停白话（卡上 title）。 */
export function gapBadgeTitle(b: GapBadge): string {
  return b.red
    ? '该功能存在体检失败且未放行的验收条目，请查看功能详情。'
    : '该功能暂无验收条目；验收标准确立后显示在此处。';
}
