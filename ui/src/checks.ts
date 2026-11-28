/**
 * 体检与健康层的纯函数（M2 第 5 轮，PLAN §11.9 / D16）：
 * - 徽标三态展示（白话 title：最近体检通过 / 改动后未重新体检 / 最近体检失败 / 还没体检过）；
 * - 时间线绿红转折点：同一功能相邻 check 事件结论翻转处标转折（绿→红 / 红→绿），
 *   转折抽屉以 (feature, at) 对齐 GET /api/checks 的记录取「转折区间改动清单」。
 * 三态的**推导**在内核（archmapd::checks::derive_health，cargo 单测 + contract.py 黑盒双守门）；
 * 本模块只管展示与事件流派生，不重算内核口径（mock 传输用它做同语义演示态，见 mock.ts）。
 */
import type { ArchEvent, CheckFeatureHealth, CheckRecord, ConflictBrief } from './model/types.ts';

/** check 事件的 refs.result 值（引擎写入；读取容忍缺失/未知值——按「未知」不出色）。 */
export type CheckResultMark = 'pass' | 'fail' | null;

/** check 事件的结果标记（refs.result；非 check 事件恒 null）。 */
export function checkMarkOf(ev: ArchEvent): CheckResultMark {
  if (ev.kind !== 'check') return null;
  const r = (ev.refs ?? {}) as Record<string, unknown>;
  return r.result === 'pass' ? 'pass' : r.result === 'fail' ? 'fail' : null;
}

/** check 事件指向的功能 id（refs.feature；非 check 事件恒 null）。 */
export function checkFeatureOf(ev: ArchEvent): string | null {
  if (ev.kind !== 'check') return null;
  const r = (ev.refs ?? {}) as Record<string, unknown>;
  return typeof r.feature === 'string' && r.feature.trim() ? r.feature.trim() : null;
}

/** check 事件点名的验收条目 id（refs.acceptance；功能级 check 事件恒 null，M3 R1a D32）。 */
export function checkAcceptanceOf(ev: ArchEvent): string | null {
  if (ev.kind !== 'check') return null;
  const r = (ev.refs ?? {}) as Record<string, unknown>;
  return typeof r.acceptance === 'string' && r.acceptance.trim() ? r.acceptance.trim() : null;
}

/** waive 事件点名的验收条目 id（refs.acceptance；功能级豁免恒 null，M3 R1a D33）。 */
export function waiveAcceptanceOf(ev: ArchEvent): string | null {
  if (ev.kind !== 'waive') return null;
  const r = (ev.refs ?? {}) as Record<string, unknown>;
  return typeof r.acceptance === 'string' && r.acceptance.trim() ? r.acceptance.trim() : null;
}

/** 徽标视觉档：ok（绿）/ warn（琥珀）/ err（红）/ waived（独立档位——D33 非绿非红不复绿）。 */
export type HealthTone = 'ok' | 'warn' | 'err' | 'waived';

/** 三态 + 已豁免 → 视觉档（fail→err、waived→waived、pass→ok；未知值按 warn 保守显示）。 */
export function healthTone(state: string): HealthTone {
  return state === 'pass' ? 'ok' : state === 'fail' ? 'err' : state === 'waived' ? 'waived' : 'warn';
}

/** 徽标短文案（卡上角标位，越短越好；title 里给完整白话）。 */
export function healthBadgeLabel(state: string): string {
  return state === 'pass' ? '体检通过' : state === 'fail' ? '体检失败' : state === 'waived' ? '已豁免' : '待复检';
}

/** 徽标悬停白话 title（PLAN §11.9 §3 的白话三句 + §13.2 定稿表 #5「已豁免」整句；
 *  lastOk=null = 配置了命令但从未体检）。 */
export function healthBadgeTitle(state: string, lastOk: boolean | null, waiver?: { at: string; by: string; reason: string }): string {
  if (state === 'waived') {
    // 定稿表 #5 原文句式：体检失败，但 <谁> 在 <何时> 签字放行（理由：<一句话>），改动后将重新体检。
    const who = waiver?.by || '有人';
    const when = waiver ? waiver.at.replace('T', ' ').slice(0, 16) : '此前';
    const why = waiver?.reason || '（理由未留档）';
    return `体检失败，但 ${who} 在 ${when} 签字放行（理由：${why}），改动后将重新体检`;
  }
  if (lastOk === null) return '尚未体检；点「运行体检」执行';
  if (state === 'fail') return '最近体检失败：打开详情看失败原因，修好后再跑一次。';
  if (state === 'stale') return '改动后未重新体检：上次体检通过之后，这里归属的文件或文档有改动，请重新体检确认。';
  return '最近体检通过：之后归属的文件与文档没有改动。';
}

/** 生效豁免摘要（健康输入与徽标 title 共用；`acceptance` 只有点名条目级豁免才有）。 */
export interface WaiverBrief {
  at: string;
  by: string;
  reason: string;
  acceptance?: string | null;
}

/** 一个功能的健康展示输入（GET /api/checks 的 features[] 条目）。 */
export type HealthBadgeInput = Pick<CheckFeatureHealth, 'state' | 'last_ok'> & {
  waiver?: WaiverBrief;
  /** 冲突预警（M3 R5b，D27）：信号出现时携带——画布黄条与抽屉说明的数据源，
   *  不参与三态推导（判据③的叠加信号，黄条独立于健康徽标渲染）。 */
  conflict?: ConflictBrief;
};

/** 徽标全套（卡角标与抽屉共用）：档位 + 短文案 + 悬停 title。 */
export function healthBadge(h: HealthBadgeInput): { tone: HealthTone; label: string; title: string } {
  return {
    tone: healthTone(h.state),
    label: healthBadgeLabel(h.state),
    title: healthBadgeTitle(h.state, h.last_ok, h.waiver),
  };
}

// ---- 冲突预警（M3 R5b，PLAN §13.2-D27）：功能卡黄条 + 抽屉说明的纯函数。
//      判定在内核（archmapd::conflict::doc_conflicts，cargo + contract 双守门），本模块只管
//      展示文案（内核候选的 D27 白话句同源）；黄条独立于健康徽标（≥2 份文档过检后改动）。

/** 黄条角标短文案（卡上角标位；title 给完整白话）。 */
export const CONFLICT_BADGE_LABEL = '结论可能过期';

/** 黄条悬停白话 title（D27 定稿句式「体检通过后有两份相关文档被改动——结论可能已过期」
 *  按实际份数代入 + 文档清单 + 处置建议）。 */
export function conflictTitle(conflict: ConflictBrief): string {
  const docs = conflict.docs.join('、');
  const n = conflict.docs.length;
  return `体检通过后有 ${n} 份相关文档被改动（${docs}），结论可能过期，请重新体检确认`;
}

/** 抽屉「体检」段的冲突说明行（点开见明细：D27 句 + 逐文档 + 基准时刻）。 */
export function conflictDrawerNote(conflict: ConflictBrief): string {
  const when = conflict.base_at.replace('T', ' ').slice(0, 16);
  const docs = conflict.docs.join('、');
  const n = conflict.docs.length;
  return `体检通过后有 ${n} 份相关文档被改动——结论可能已过期：${docs}（最近一次体检通过：${when}）。重新跑一次体检确认。`;
}

/**
 * 画布功能卡健康角标数据（feature id → 输入）；由 GET /api/checks 的 features[] 归组。
 * `state` 为未知字符串时仍透传（engine 新增档位前端不炸，按 warn 显示）。
 */
export function healthsByFeature(features: CheckFeatureHealth[]): Map<string, HealthBadgeInput> {
  const out = new Map<string, HealthBadgeInput>();
  for (const f of features) {
    out.set(f.feature, {
      state: f.state,
      last_ok: f.last_ok,
      ...(f.waiver ? { waiver: f.waiver } : {}),
      ...(f.conflict ? { conflict: f.conflict } : {}),
    });
  }
  return out;
}

/** 一处绿红转折：同功能相邻 check 事件结论翻转（from → to）+ 该事件的文件序号（时间线对齐用）。 */
export interface CheckTurn {
  projectId: string;
  feature: string;
  /** 转折发生的 check 事件时刻（= 落盘记录的 at，转折抽屉按它对齐记录）。 */
  at: string;
  from: 'pass' | 'fail';
  to: 'pass' | 'fail';
  /** 该事件在时间线全序里的序号（TimelineRow.seq），转折标记挂在这一行上。 */
  seq: number;
}

/**
 * 绿红转折点（前端纯函数，PLAN §11.9 §4）：按事件流顺序扫描 check 事件，同一功能
 * 相邻两次结论不同处记一次转折。结论缺失（refs.result 异常）的事件不打断序列——
 * 两侧最近的有效结论直接比较。**只看功能级记录**（M3 R4）：验收条目级运行
 * （refs.acceptance）表达的是条目结论，不进功能健康线——混进来会造出功能卡上不存在的假转折。
 */
export function checkTurns(rows: { projectId: string; seq: number; event: ArchEvent }[]): CheckTurn[] {
  const last = new Map<string, { mark: 'pass' | 'fail'; seq: number; at: string }>();
  const turns: CheckTurn[] = [];
  for (const r of rows) {
    const feature = checkFeatureOf(r.event);
    const mark = checkMarkOf(r.event);
    if (!feature || !mark || checkAcceptanceOf(r.event)) continue;
    const prev = last.get(feature);
    if (prev && prev.mark !== mark) {
      turns.push({ projectId: r.projectId, feature, at: r.event.at, from: prev.mark, to: mark, seq: r.seq });
    }
    last.set(feature, { mark, seq: r.seq, at: r.event.at });
  }
  return turns;
}

/** 转折的白话一句话（时间线行标与抽屉标题用）。 */
export function turnLabel(turn: CheckTurn): string {
  return turn.from === 'pass' ? '由绿转红' : '由红转绿';
}

/**
 * 体检命令安全校验（与内核 archmapd::checks::validate_check_cmd 同一规则，mock 传输与
 * 表单侧共用前端这一份）：trim 后非空、不含 shell 组合注入元字符（反引号 / $ / 管道 /
 * 逻辑串接 / 分号 / 重定向 / 换行）。通过返回 trim 后的声明值。
 */
const FORBIDDEN_CHARS = ['`', '$', '|', '&', ';', '<', '>', '\n', '\r'];

export function validateCheckCmd(raw: string): { ok: true; cmd: string } | { ok: false; reason: string } {
  const cmd = raw.trim();
  if (!cmd) return { ok: false, reason: '体检命令为空' };
  const bad = cmd.split('').find((c) => FORBIDDEN_CHARS.includes(c));
  if (bad !== undefined) return { ok: false, reason: `体检命令含禁止字符（shell 组合形态）：${bad === '\n' ? '换行' : bad}` };
  return { ok: true, cmd };
}

// ---- 验收条目结论矩阵（M3 R4，PLAN §13.2-D32/D33；spec 阅读页矩阵 / 功能抽屉验收段 /
//      任务 covers 视图三处同源消费）。推导 = 纯前端从 GET /api/checks 的 checks[] 记录
//      现算，判定表与内核 archmapd::checks::derive_health 同一套口径（按序先命中先定：
//      最近一条是豁免行 → 已豁免；最近一条是运行记录 → 按结论 通过/失败；无记录 → 按声明
//      分「还没跑 / 人工验收」）——不另造第二套语义。功能级的「改动后待复检」判据①②③要
//      读盘上 git/mtime，前端无从现算且定稿五态里没有这一列（定稿表 #6），仍由功能级健康
//      徽标表达（D32：健康推导不纳入验收条目记录，徽标语义保持单一）。

/** 验收条目结论五态（§13.2 定稿表 #6：通过 / 失败 / 还没跑 / 人工验收 / 已豁免）。 */
export type AcceptanceState = 'pass' | 'fail' | 'none' | 'manual' | 'waived';

/** 五态白话列名（定稿表 #6 逐字，界面文案一律用这套词）。 */
export const ACCEPTANCE_STATE_LABELS: Record<AcceptanceState, string> = {
  pass: '通过',
  fail: '失败',
  none: '还没跑',
  manual: '人工验收',
  waived: '已豁免',
};

/** 五态 → 视觉档（通过绿 / 失败红 / 还没跑灰 / 人工验收琥珀 / 已豁免独立档）。 */
export type AcceptanceTone = 'ok' | 'err' | 'idle' | 'manual' | 'waived';

export function acceptanceTone(state: AcceptanceState): AcceptanceTone {
  return state === 'pass' ? 'ok'
    : state === 'fail' ? 'err'
    : state === 'none' ? 'idle'
    : state === 'manual' ? 'manual'
    : 'waived';
}

/** 单条验收的记录子流（旧→新，含豁免行）：按 feature + acceptance 双维过滤——
 *  与内核 `entries_for` 同口径，功能级与条目级记录互不混流（D32）。 */
export function acceptanceRecords(checks: CheckRecord[], feature: string, aid: string): CheckRecord[] {
  return checks.filter((r) => r.feature === feature && (r.acceptance ?? null) === aid);
}

/** 该条目的结论五态（判定表同内核 derive_health 的记录序分支；`hasCheck` = 条目声明了体检命令）。 */
export function acceptanceState(records: CheckRecord[], hasCheck: boolean): AcceptanceState {
  const last = records[records.length - 1];
  if (last) return last.kind === 'waiver' ? 'waived' : last.ok ? 'pass' : 'fail';
  return hasCheck ? 'none' : 'manual';
}

/** 子流里最近一条**运行**记录（豁免行不算运行；没有 → null）——矩阵行点开的摘要数据。 */
export function lastRunRecord(records: CheckRecord[]): CheckRecord | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!;
    if (r.kind !== 'waiver') return r;
  }
  return null;
}

/** 生效豁免（子流最后一条是豁免行时给签字摘要，否则 null；D33 可见面理由/谁/何时）。 */
export function activeWaiver(records: CheckRecord[]): { at: string; by: string; reason: string; ref?: string } | null {
  const last = records[records.length - 1];
  if (!last || last.kind !== 'waiver' || !last.waiver) return null;
  return { at: last.at, by: last.waiver.by, reason: last.waiver.reason, ...(last.ref ? { ref: last.ref } : {}) };
}

/** 最近一次运行记录的白话摘要（矩阵行点开 / 抽屉验收段共用）：
 *  「<时刻> · <通过|失败|超时终止> · 退出码 N · <命令>」。 */
export function runRecordSummary(r: CheckRecord): string {
  const when = r.at.replace('T', ' ').slice(0, 16);
  const verdict = r.ok ? '通过' : r.timeout ? '超时终止' : '失败';
  const exit = r.exit === null ? '无退出码' : `退出码 ${r.exit}`;
  return `${when} · ${verdict} · ${exit} · ${r.cmd}`;
}
