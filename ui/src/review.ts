/**
 * review.ts —— 「第二意见」的纯函数与路由 seam（0.2.0 P8）：任务进「待验收」后，用户可让
 * 另一个模型看看这次改动，给一份**参考意见**（同意/顾虑/建议三段）——意见卡进收件箱，
 * 卡上标注「模型复核参考·不是验收依据」。可选辅助，**绝不参与验收判定**（验收裁判只有
 * 引擎复跑测试）。
 *
 * 分工：判定与数据整理在这里（node --test 正反例）；按钮/确认框/意见卡渲染在 app.ts；
 * 意见生成走壳侧编排路由（window.__spyhopReviewRoute seam 或 dsh host 半同源
 * `POST api/review/produce`，apps/dsh-plugin/src/review.ts——换一条**异通道**模型生成、
 * 候选经 inbox/submit kind=review 进收件箱）。本文件不落库、不判验收。
 *
 * 口径（三态入口，钉死）：
 * - 隐藏 = 模型总开关关闭（enabled=false）——与「生成」同口径，不给死按钮；
 * - 置灰 = 没法换模型：没有可用通道、只有单条通道、或备用通道与生效模型同模型
 *   （换模型给意见的核心是「另一个模型」，同模型双通道不算）；白话提示逐字见常量；
 * - 就绪 = 存在一条与当前生效模型不同的备用通道。
 *
 * 复核材料补强（交叉复核对标，只加不改）：任务书里「要覆盖的验收条目」逐条进材料
 * （reviewCriteriaOf——与任务详情「覆盖的验收」段同一数据源同一结论口径），另带经办、
 * 计划/实际影响的功能、改动文件清单；意见卡多一行「意见基于当时的材料」（basis——
 * 读的人看得出这份意见是对着哪一版证据说的）。输出仍是三段参考意见，不是验收依据。
 */
import type { AcceptanceEntry, ArchEvent, CheckRecord } from './model/types.ts';
import type { MgDiffModel } from './minigraph.ts';
import { progressEntries } from './live.ts';
import { ACCEPTANCE_STATE_LABELS, acceptanceRecords, acceptanceState } from './checks.ts';
import { parseCover, parseEvidenceRecord, type TaskItem } from './tasks.ts';

// ---------------------------------------------------------------- 用户可见文案（逐字断言面）

/** 入口按钮（待验收任务详情，可选辅助入口）。 */
export const REVIEW_BTN = '请求模型复核';
/** 意见卡固定标注（卡面 + payload.notice 同一字面量；与插件 REVIEW_NOTICE 逐字同源）。 */
export const REVIEW_NOTICE = '模型复核参考·不是验收依据';
/** 确认框说明（白话：这一步做什么 + 参考意见不是验收依据——验收以测试复跑为准）。 */
export const REVIEW_CONFIRM_MSG = '请求另一模型复核本次改动；意见仅供参考，验收以测试复跑为准。';
/** 置灰提示——只有一个可用模型通道（与插件 503 单通道文案逐字同源）。 */
export const REVIEW_NOTE_SINGLE = '当前只有一个可用模型通道，没法换模型给意见';
/** 置灰提示——没有可用的模型通道。 */
export const REVIEW_NOTE_NONE = '当前没有可用的模型通道，没法换模型给意见';
/** 置灰提示——通道状态读不到（如实说读不到，不装有也不装没有）。 */
export const REVIEW_NOTE_UNKNOWN = '读不到模型通道状态，没法换模型给意见';
/** 意见卡三段的段名（同意/顾虑/建议）。 */
export const REVIEW_SECTIONS = ['同意', '顾虑', '建议'] as const;

// ---------------------------------------------------------------- 入口三态（通道判定纯函数）

export interface ReviewLevelInfo {
  level: string;
  ok: boolean;
  /** 该通道将用的模型（ok 级自带；缺省 = 通道状态没给，比不了模型时从严不选）。 */
  route?: { provider: string; model: string } | null;
}

/** 通道状态（壳桥 llmChain 的结构化面；enabled 缺省 = 状态里没报开关）。 */
export interface ReviewChainStatus {
  enabled?: boolean;
  /** 当前生效的通道级（host-service / direct / config）。 */
  via: string;
  route?: { provider: string; model: string } | null;
  levels: ReviewLevelInfo[];
}

export type ReviewGate = { mode: 'hidden' } | { mode: 'single'; note: string } | { mode: 'ready' };

/**
 * 入口三态判定（与插件 pickReviewChannel 同一套「换模型」口径）：隐藏 = 总开关关闭；
 * 就绪 = 存在一条 ok 的异通道且它的模型与生效模型不同（比不了模型的从严不选）；
 * 否则置灰 + 白话提示（读不到状态 / 没有通道 / 只有一个可用模型通道）。
 */
export function reviewGate(status: ReviewChainStatus | null): ReviewGate {
  if (status === null) return { mode: 'single', note: REVIEW_NOTE_UNKNOWN };
  if (status.enabled === false) return { mode: 'hidden' };
  if (status.levels.length === 0) return { mode: 'single', note: REVIEW_NOTE_UNKNOWN };
  const active = status.route ?? null;
  const alts = status.levels.filter((l) => l.ok && l.level !== status.via && l.route != null);
  for (const l of alts) {
    const r = l.route!;
    if (active === null || r!.provider !== active.provider || r!.model !== active.model) {
      return { mode: 'ready' };
    }
  }
  const okCount = status.levels.filter((l) => l.ok).length;
  return okCount === 0
    ? { mode: 'single', note: REVIEW_NOTE_NONE }
    : { mode: 'single', note: REVIEW_NOTE_SINGLE };
}

// ---------------------------------------------------------------- 请求内容组装（纯函数）

export interface ReviewProgressLine {
  at: string;
  actor: string;
  sum: string;
  files: string[];
}

export interface ReviewEvidenceLine {
  cmd: string;
  exit: number | null;
  at: string;
  note: string;
  /** 这条证据对应的声明（体检基线引用，如 F1:A2 条目级 / F1 功能级；没有 = 缺省）。 */
  ref?: string;
}

export interface ReviewChangeSummary {
  summary: string;
  added: string[];
  removed: string[];
}

/** 验收条目材料行（任务 covers 逐条解析；与任务详情「覆盖的验收」段同一数据源同一结论口径）。 */
export interface ReviewCriterion {
  /** `<功能id>:<条目id>`（任务 covers 原文——模型点名哪一条时照抄它）。 */
  ref: string;
  /** 条目原文；读不成条目时为空串（note 给白话说明，不静默丢）。 */
  text: string;
  /** 两级制白话：场景级 / 单元级（没标按单元级——与验收矩阵呈现同口径）。 */
  level: string;
  /** 条目挂的体检命令（有才给）。 */
  check?: string;
  /** 条目当前结论（五态白话：通过/失败/还没跑/人工验收/已豁免）；体检记录没取到 = 空串。 */
  state: string;
  /** 读不成条目时的白话说明（声明看不懂 / 功能清单没取到 / 条目已不存在）。 */
  note?: string;
}

/** 请求内容包（任务正文 + 证据清单两半 + 改动摘要；与插件 ReviewContent 同构）。
 *  后五个键是交叉复核对标补强（只加）：旧调用方不传 features/checks 时照旧可用，读不到的如实空。 */
export interface ReviewContent {
  taskId: string;
  taskTitle: string;
  taskBody: string;
  progress: ReviewProgressLine[];
  evidence: ReviewEvidenceLine[];
  change: ReviewChangeSummary | null;
  /** 经办人自报（待验收任务 = 领取时登记的经办；空 = 没登记）。 */
  agent: string;
  /** 计划 / 实际影响的功能（「F1（名称）」行；功能清单没取到只给编号）。 */
  planned: string[];
  actual: string[];
  /** 要覆盖的验收条目（任务 covers 逐条解析；任务没声明 = 空数组）。 */
  criteria: ReviewCriterion[];
  /** 改动文件清单（任务点名文件在前、上报流文件随后，顺序去重）。 */
  changedFiles: string[];
}

const NODE_KIND_NAMES: Record<string, string> = {
  feature: '功能',
  file: '文件',
  task: '任务',
  spec: '需求',
  pit: '坑',
  memory: '记忆',
  dir: '目录',
  module: '模块',
};

/** 图节点键 → 白话行文（`feature:F1` → 「功能 F1」；未知前缀原样）。 */
export function reviewNodeLabel(key: string): string {
  const i = key.indexOf(':');
  if (i < 0) return key;
  const kind = key.slice(0, i);
  const name = key.slice(i + 1);
  const label = NODE_KIND_NAMES[kind];
  return label ? `${label} ${name}` : key;
}

/** 条目读不成时的白话说明（逐字断言面；与任务详情「覆盖的验收」段同词根）。 */
export const REVIEW_CRITERION_UNPARSED = '这条覆盖声明看不懂（手编条目，原样带过）';
export const REVIEW_CRITERION_NO_FEATURES = '功能清单还没取到，条目原文读不到';
export const REVIEW_CRITERION_DANGLING = '条目已不存在（引用还在任务里，如实标注）';

/** 验收条目的白话级别（没标按单元级——与验收矩阵呈现同口径）。 */
export function reviewLevelLabel(level: string | undefined): string {
  return level === 'scenario' ? '场景级' : '单元级';
}

/**
 * 任务的验收条目材料行（确定性纯函数）：covers 逐条解析——条目原文、级别、体检命令、
 * 当前结论（五态，与任务详情「覆盖的验收」段同一判定：checks 记录子流 + 是否声明体检命令）。
 * 读不成的如实带过不静默丢：声明看不懂 / 功能清单没取到（features=null）/ 条目已不存在；
 * 体检记录没取到（checks=null）时结论留空，不装「通过」也不装「没跑」。
 */
export function reviewCriteriaOf(
  covers: readonly string[] | undefined,
  features: ReadonlyArray<{ id: string; acceptance?: AcceptanceEntry[] }> | null,
  checks: ReadonlyArray<CheckRecord> | null,
): ReviewCriterion[] {
  const out: ReviewCriterion[] = [];
  for (const raw of covers ?? []) {
    const hit = parseCover(raw);
    if (!hit) {
      out.push({ ref: raw, text: '', level: '单元级', state: '', note: REVIEW_CRITERION_UNPARSED });
      continue;
    }
    if (features === null) {
      out.push({ ref: raw, text: '', level: '单元级', state: '', note: REVIEW_CRITERION_NO_FEATURES });
      continue;
    }
    const feat = features.find((f) => f.id === hit.feature);
    const entry = feat?.acceptance?.find((x) => x.id === hit.acceptance);
    if (!feat || !entry) {
      out.push({ ref: raw, text: '', level: '单元级', state: '', note: REVIEW_CRITERION_DANGLING });
      continue;
    }
    const hasCheck = !!entry.check?.trim();
    out.push({
      ref: raw,
      text: entry.text,
      level: reviewLevelLabel(entry.level),
      ...(hasCheck ? { check: entry.check!.trim() } : {}),
      state: checks === null ? '' : ACCEPTANCE_STATE_LABELS[acceptanceState(acceptanceRecords([...checks], hit.feature, hit.acceptance), hasCheck)],
    });
  }
  return out;
}

/** 功能行文：「F1（watchlist 采集）」；功能清单没取到或找不到该功能只给编号。 */
function reviewFeatureLine(id: string, features: ReadonlyArray<{ id: string; name: string }> | null): string {
  const name = features?.find((f) => f.id === id)?.name.trim();
  return name ? `${id}（${name}）` : id;
}

/** 顺序去重（先出现先留）。 */
function dedupeKeepOrder(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const x of items) {
    const v = x.trim();
    if (v !== '' && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * 请求内容组装（确定性纯函数）：
 * - 任务正文 = 任务书；证据清单一 = progress 上报流（refs.task 命中本任务的过程记录），
 *   证据清单二 = 提交落档的完工证据（机器复跑全过那批；坏条目原文如实带过）；
 * - 改动摘要 = P7 改动对照的数据组装结果（MgDiffModel：summary + 绿/红联系），
 *   没取到就如实 null（提示词里注明没取到，不装满）；
 * - 交叉复核对标补强（只加）：验收条目（covers 逐条解析，见 reviewCriteriaOf）、经办、
 *   计划/实际影响的功能、改动文件清单（任务点名文件 ∪ 上报流文件）。features/checks
 *   可省——省了就如实「读不到」，不阻塞主流程。
 */
export function buildReviewContent(input: {
  task: TaskItem;
  events: ArchEvent[];
  diff: MgDiffModel | null;
  features?: ReadonlyArray<{ id: string; name: string; acceptance?: AcceptanceEntry[] }> | null;
  checks?: ReadonlyArray<CheckRecord> | null;
}): ReviewContent {
  const { task, events, diff } = input;
  const features = input.features === undefined ? null : input.features;
  const checks = input.checks === undefined ? null : input.checks;
  const progress: ReviewProgressLine[] = progressEntries(events, task.id).map((p) => ({
    at: p.at,
    actor: p.actor,
    sum: p.sum,
    files: p.files,
  }));
  const evidence: ReviewEvidenceLine[] = [];
  for (const raw of task.evidence ?? []) {
    const rec = parseEvidenceRecord(raw);
    if (rec) {
      evidence.push({ cmd: rec.cmd, exit: rec.exit, at: rec.at, note: rec.note, ...(rec.ref.trim() ? { ref: rec.ref.trim() } : {}) });
    } else {
      evidence.push({ cmd: `（看不懂的证据记录，原样带过）${raw.slice(0, 200)}`, exit: null, at: '', note: '' });
    }
  }
  const change: ReviewChangeSummary | null = diff === null
    ? null
    : {
        summary: diff.summary,
        added: diff.edges.filter((e) => e.diff === 'add').map((e) => `${reviewNodeLabel(e.from)} → ${reviewNodeLabel(e.to)}`),
        removed: diff.edges.filter((e) => e.diff === 'del').map((e) => `${reviewNodeLabel(e.from)} → ${reviewNodeLabel(e.to)}`),
      };
  return {
    taskId: task.id,
    taskTitle: task.title,
    taskBody: task.body ?? '',
    progress,
    evidence,
    change,
    agent: task.agent ?? '',
    planned: task.planned.map((id) => reviewFeatureLine(id, features)),
    actual: task.actual.map((id) => reviewFeatureLine(id, features)),
    criteria: reviewCriteriaOf(task.covers, features, checks),
    changedFiles: dedupeKeepOrder([...task.files, ...progress.flatMap((p) => p.files)]),
  };
}

// ---------------------------------------------------------------- 意见卡 payload（收件箱渲染面）

export interface ReviewCardPayload {
  notice: string;
  task: string;
  taskTitle: string;
  opinion: { agree: string; concerns: string; suggestions: string };
  /** 解析失败时模型原文（绝不静默丢弃）；解析成功缺省。 */
  raw?: string;
  parseFailed: boolean;
  /** 意见来自哪条通道与哪个模型（如实报，用户看得见「换的是哪个模型」）。 */
  meta: { channel: string; model?: string; provider?: string };
  /** 意见基于当时的材料（交叉复核对标补强，只加；旧候选没有这个键 = 不出这一行）。 */
  basis?: ReviewBasis;
}

/** 「意见基于当时的材料」的事实面（编排层如实落进候选，读的人看得出意见是对着哪一版证据说的）。 */
export interface ReviewBasis {
  /** 完工证据条数。 */
  evidence: number;
  /** 进度上报条数。 */
  progress: number;
  /** 验收条目条数（材料没带 = 0）。 */
  criteria: number;
  /** 改动文件个数。 */
  files: number;
  /** 改动前后的结构对照是否取到。 */
  structural: boolean;
  /** 最近一条完工证据的时刻（RFC 3339；没有证据 = 空串）。 */
  evidenceAt: string;
}

function s(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function n(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

function parseReviewBasis(raw: unknown): ReviewBasis | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  return {
    evidence: n(rec['evidence']),
    progress: n(rec['progress']),
    criteria: n(rec['criteria']),
    files: n(rec['files']),
    structural: rec['structural'] === true,
    evidenceAt: s(rec['evidenceAt']),
  };
}

/** 意见卡 payload 归一（容忍半截形态；缺段按空，raw/parseFailed/basis 如实透出）。 */
export function parseReviewPayload(payload: Record<string, unknown>): ReviewCardPayload {
  const opinion = (payload['opinion'] ?? {}) as Record<string, unknown>;
  const meta = (payload['meta'] ?? {}) as Record<string, unknown>;
  const basis = parseReviewBasis(payload['basis']);
  return {
    notice: s(payload['notice']),
    task: s(payload['task']),
    taskTitle: s(payload['taskTitle']),
    opinion: {
      agree: s(opinion['agree']),
      concerns: s(opinion['concerns']),
      suggestions: s(opinion['suggestions']),
    },
    ...(typeof payload['raw'] === 'string' ? { raw: payload['raw'] } : {}),
    parseFailed: payload['parseFailed'] === true,
    meta: {
      channel: s(meta['channel']),
      ...(typeof meta['model'] === 'string' ? { model: meta['model'] } : {}),
      ...(typeof meta['provider'] === 'string' ? { provider: meta['provider'] } : {}),
    },
    ...(basis ? { basis } : {}),
  };
}

/** 卡面「意见基于当时的材料」行（逐字断言面）：计数如实；没有验收条目就不提那一段，不装满。 */
export function reviewBasisLine(b: ReviewBasis): string {
  const when = b.evidenceAt !== '' ? b.evidenceAt.replace('T', ' ').slice(0, 16) : '';
  const parts = [`完工证据 ${b.evidence} 条${b.evidence > 0 && when ? `（最近一条 ${when}）` : ''}`];
  if (b.criteria > 0) parts.push(`验收条目 ${b.criteria} 条`);
  parts.push(`改动文件 ${b.files} 个`);
  if (b.structural) parts.push('结构对照已取到');
  return `意见基于当时的材料：${parts.join(' · ')}`;
}

/**
 * 「建议开成任务」的落库草稿（采纳走既有分诊流——task/create，与画布意图「开成任务」同款映射）：
 * 建议段（拿不到建议退到顾虑段）第一行做标题、三段全文进正文；两段都空 = 没有可开的活 → null。
 */
export function reviewTaskDraft(p: ReviewCardPayload): { title: string; body: string } | null {
  const source = p.opinion.suggestions.trim() || p.opinion.concerns.trim();
  if (source === '') return null;
  const first = source.split(/\r?\n/).find((l) => l.trim() !== '') ?? source;
  const title = `复核建议：${first.trim().slice(0, 40)}`;
  const body = [
    `来源：任务「${p.taskTitle || p.task}」的模型复核参考（${REVIEW_NOTICE}）。`,
    '',
    '同意：',
    p.opinion.agree.trim() || '（这一段没提）',
    '',
    '顾虑：',
    p.opinion.concerns.trim() || '（这一段没提）',
    '',
    '建议：',
    p.opinion.suggestions.trim() || '（这一段没提）',
  ].join('\n');
  return { title, body };
}

// ---------------------------------------------------------------- 编排路由 seam（同 generate.ts 三通道）

export interface ReviewOutcome {
  /** 收件箱候选指纹（如 review:1；路由实现方可给）。 */
  candidateId?: string;
  /** 意见走的是哪条通道（host-service / direct / config，如实报）。 */
  channel?: string;
  model?: string;
  /** true = 模型原文解析不出三段，原文已附进候选（绝不静默丢弃）。 */
  parseFailed?: boolean;
}

export interface ReviewRequest {
  project: string;
  task: string;
  content: ReviewContent;
}

export type ReviewRoute = (req: ReviewRequest, opts?: { signal?: AbortSignal }) => Promise<ReviewOutcome>;

declare global {
  interface Window {
    /** 壳侧注入的第二意见路由（dsh 插件 host 半 / 测试替身）；缺省 = 走后续通道发现。 */
    __spyhopReviewRoute?: ReviewRoute;
  }
}

/** dsh-spyhop host 半提供页面的地址前缀（与 generate.ts 同一判据）。 */
export const PLUGIN_APP_PATH_PREFIX = '/dsh-spyhop/app/';
/** 编排路由地址（相对页面；host 半在代理转发前拦截 POST，见 apps/dsh-plugin/src/review.ts）。 */
export const PLUGIN_REVIEW_ENDPOINT = 'api/review/produce';

function winHref(win: Window | null): string | null {
  try {
    const h = (win as { location?: { href?: unknown } } | null)?.location?.href;
    return typeof h === 'string' && h !== '' ? h : null;
  } catch {
    return null;
  }
}

/** 页面是否由 dsh-spyhop host 半提供（地址在 /dsh-spyhop/app/ 下）。 */
export function isPluginServedReviewApp(win: Window | null): boolean {
  const href = winHref(win);
  if (href === null) return false;
  try {
    return new URL(href).pathname.startsWith(PLUGIN_APP_PATH_PREFIX);
  } catch {
    return false;
  }
}

/** 内置编排通道：POST 宿主编排路由（同源单请求承载全流程；错误把白话 message 原样抛出）。 */
export function pluginReviewRoute(): ReviewRoute {
  return async (req, opts) => {
    let resp: Response;
    try {
      resp = await fetch(PLUGIN_REVIEW_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: req.project, task: req.task, content: req.content }),
        signal: opts?.signal,
      });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      throw new Error('第二意见请求发不出去（生成通道服务不可达，请确认 dsh 服务在运行）。');
    }
    const data: unknown = await resp.json().catch(() => null);
    if (!resp.ok) {
      const err = typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>).error
        : undefined;
      const errRec = typeof err === 'object' && err !== null && !Array.isArray(err) ? (err as Record<string, unknown>) : null;
      const code = errRec && typeof errRec.code === 'string' ? errRec.code : '';
      const message = errRec && typeof errRec.message === 'string' && errRec.message !== ''
        ? errRec.message
        : `第二意见请求失败（HTTP ${resp.status}）`;
      throw Object.assign(new Error(message), { code: code || 'review_failed' });
    }
    const rec = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
    if (!rec || rec.ok !== true) throw new Error('第二意见响应不是约定的形状（缺 ok:true）。');
    return {
      ...(typeof rec.candidateId === 'string' ? { candidateId: rec.candidateId } : {}),
      ...(typeof rec.channel === 'string' ? { channel: rec.channel } : {}),
      ...(typeof rec.model === 'string' ? { model: rec.model } : {}),
      ...(rec.parseFailed === true ? { parseFailed: true } : {}),
    };
  };
}

/** 路由解析顺序：显式注入优先，其次宿主挂到 window 的路由，再次内置编排通道（host 半同源）；都没有 = null。 */
export function resolveReviewRoute(win: Window | null, injected?: ReviewRoute): ReviewRoute | null {
  if (injected) return injected;
  if (win?.__spyhopReviewRoute) return win.__spyhopReviewRoute;
  if (isPluginServedReviewApp(win)) return pluginReviewRoute();
  return null;
}

/** 通道/模型的白话描述（意见卡如实报「换的是哪个模型」）：`插件专属配置 · 模型 duty-m`。 */
export function reviewChannelLine(p: ReviewCardPayload): string {
  const viaName = p.meta.channel === 'host-service' ? '宿主模型服务'
    : p.meta.channel === 'direct' ? '直连模型'
    : p.meta.channel === 'config' ? '插件专属配置'
    : '';
  const parts: string[] = [];
  if (viaName !== '') parts.push(viaName);
  if (p.meta.model) parts.push(`模型 ${p.meta.model}`);
  return parts.length ? `意见来自 ${parts.join(' · ')}` : '';
}
