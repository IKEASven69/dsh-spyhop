/**
 * dsh-spyhop host 半「第二意见」编排层（0.2.0 P8）：任务进「待验收」后，用户可让**另一个**
 * 模型看看这次改动，给一份**参考意见**（同意/顾虑/建议三段）——意见卡进收件箱，卡上标注
 * 「模型复核参考·不是验收依据」。这是可选辅助，**绝不参与验收判定**（验收裁判只有引擎复跑测试）。
 *
 * 流水线（与 orchestrate.ts 同一纪律：LLM 只在壳侧参与，内核零模型参与；AI 不直写库）：
 *   ① 通道判定：读 llmStatus 的通道状态枚举（三级链 + 逐级 route），选「与当前生效模型不同
 *      的另一条备用通道」（pickReviewChannel：provider+model 都不同才算换模型；证明不了不同
 *      不选）——只有一条可用模型通道 → 503 白话置灰口径（UI 同文案置灰），ARCHMAP_LLM=0 →
 *      503 llm_off（UI 隐藏入口）；
 *   ② 请求内容 = 任务正文 + 证据清单（progress 上报流 + 提交的完工证据）+ 改动摘要
 *      （复用 P7 改动对照的数据组装——装配在 ui/src/review.ts，本层只收结构化内容包白话化
 *      投喂）；prompt 组装是纯函数（buildReviewPrompt，selftest 快照四件齐全）；
 *   ③ generateTextVia 只走选定那级（换模型语义下不跨级降级——掉回当前模型等于没换）；
 *   ④ 解析：复用 orchestrate.parseLlmJson 的 JSON 容错 → validateReviewDraft 三段抽取；
 *      解析失败原文照进收件箱候选并注明（绝不静默丢弃）；
 *   ⑤ POST 内核 /api/inbox/submit kind=review（白名单扩值同 canvas-note 先例）——意见卡
 *      候选进收件箱，人审采纳后才谈落库（建议开成任务 = 前端组合 task/create）。
 *
 * 路径设计（与 generate/produce 同层协调点口径）：`POST /api/review/produce` 是宿主自有
 * 编排路由（handleApi 在代理转发前拦截）；内核契约未定义同名端点，将来内核若新增须先协调。
 * 防重复：同任务的复核请求在飞时第二条 409 review_busy（请求期间 UI 按钮同步置灰）。
 *
 * 复核材料补强（交叉复核对标，只加不改——内容包多带可选键，旧 UI 不带时逐字节同形）：
 *   ① 验收条目：任务 covers 逐条（编号/级别/原文/体检命令/当前结论）进材料，system 提示词要求
 *      「逐条对照——证据没覆盖到、或条目不是通过的，在顾虑段点名」；输出仍是三段参考意见，
 *      **不下逐项判定**（验收裁判只有引擎复跑，模型逐项判 pass/fail 就是抢裁判的活）；
 *   ② 任务书结构面：经办、计划/实际影响的功能（对不上要在顾虑段指出）、证据对应的声明、
 *      改动文件清单（任务点名文件 ∪ 上报流文件）；
 *   ③ basis：意见基于当时的材料（证据/上报/条目/文件计数 + 最近证据时刻 + 结构对照是否取到）
 *      随候选落进收件箱——读的人看得出意见是对着哪一版证据说的。
 */
import { Buffer } from 'node:buffer';
import type { KernelClient, ForwardResponse } from './kernel.ts';
import type { LlmGateway, LlmRoute, LlmStatus, LlmVia } from './llm.ts';
import { OrchestrateHttpError, parseLlmJson } from './orchestrate.ts';

/** 编排路由在内核 /api 面上的宿主自有路径（handleApi 在代理转发前拦截）。 */
export const REVIEW_PRODUCE_KERNEL_PATH = '/api/review/produce';
/** 意见卡的固定标注（卡面逐字 + payload.notice 同一字面量；selftest/ui_smoke 双端逐字断言）。 */
export const REVIEW_NOTICE = '模型复核参考·不是验收依据';
/** 意见卡的提交方自报（中文白话标识，不露英文内部术语）。 */
export const REVIEW_BY = '模型复核';
/** 解析失败时附进候选的原始文本上限（同 generate 的 RAW_TEXT_LIMIT 口径）。 */
const RAW_TEXT_LIMIT = 20_000;

/** 单通道置灰的白话提示（UI 置灰文案与 503 message 逐字同源——只有一个可用模型通道）。 */
export const REVIEW_SINGLE_MSG = '当前只有一个可用模型通道，没法换模型给意见';
/** 上一条还在跑的防重提示（409 review_busy）。 */
export const REVIEW_BUSY_MSG = '上一条模型复核请求仍在执行，请待其完成后再发起';

// ---------------------------------------------------------------- 内容包（UI 装配 → 本层白话化投喂）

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
  /** 这条证据对应的声明（体检基线引用，如 F1:A2 条目级 / F1 功能级；缺省 = 没给）。 */
  ref?: string;
}

export interface ReviewChangeSummary {
  summary: string;
  added: string[];
  removed: string[];
}

/** 验收条目材料行（交叉复核对标补强；ui/src/review.ts reviewCriteriaOf 同构装配）。 */
export interface ReviewCriterion {
  /** `<功能id>:<条目id>`（任务 covers 原文）。 */
  ref: string;
  /** 条目原文；读不成条目时为空串。 */
  text: string;
  /** 两级制白话：场景级 / 单元级。 */
  level: string;
  /** 条目挂的体检命令（有才给）。 */
  check?: string;
  /** 条目当前结论（五态白话：通过/失败/还没跑/人工验收/已豁免）；读不到 = 空串。 */
  state: string;
  /** 读不成条目时的白话说明（声明看不懂 / 功能清单没取到 / 条目已不存在）。 */
  note?: string;
}

/** 「意见基于当时的材料」的事实面（随候选落进收件箱）。 */
export interface ReviewBasis {
  evidence: number;
  progress: number;
  criteria: number;
  files: number;
  structural: boolean;
  evidenceAt: string;
}

/** 请求内容包（任务正文 + 证据清单两半 + 改动摘要；ui/src/review.ts 同构装配）。
 *  后五个键为交叉复核对标补强（只加可选；旧 UI 不带时缺省兜底——criteria 缺键 = 不出该段）；
 *  criteriaExtra / changedFilesExtra 只由归一层产生（封顶后还有几条没列出），不来自请求体。 */
export interface ReviewContent {
  taskId: string;
  taskTitle: string;
  taskBody: string;
  progress: ReviewProgressLine[];
  evidence: ReviewEvidenceLine[];
  change: ReviewChangeSummary | null;
  agent?: string;
  planned?: string[];
  actual?: string[];
  criteria?: ReviewCriterion[];
  changedFiles?: string[];
  /** 验收条目超过上限没列进材料的条数（没有超限 = 缺省）。 */
  criteriaExtra?: number;
  /** 改动文件超过上限没列进材料的个数（没有超限 = 缺省）。 */
  changedFilesExtra?: number;
}

/** 验收条目进材料的条数上限（超限如实标注剩余条数，不静默截断）。 */
const CRITERIA_LIMIT = 64;
/** 单条验收条目原文进材料的字符上限。 */
const CRITERION_TEXT_LIMIT = 2_000;
/** 改动文件清单进材料的个数上限（超限如实标注剩余个数）。 */
const CHANGED_FILES_LIMIT = 200;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

/** 验收条目材料行归一（半截形态不崩：缺键按空；条目数封顶 CRITERIA_LIMIT——超限部分不进材料，
 *  由 extra 带回「还有几条没列出」，提示词与 basis 如实标注，不静默截断）。 */
function normalizeCriteria(v: unknown): { rows: ReviewCriterion[]; extra: number } | undefined {
  if (!Array.isArray(v)) return undefined;
  const rows = v.filter(isRecord);
  const kept = rows.slice(0, CRITERIA_LIMIT).map((c) => {
    const check = optStr(c.check);
    const note = optStr(c.note);
    const rawText = str(c.text);
    return {
      ref: str(c.ref),
      text: rawText.length > CRITERION_TEXT_LIMIT ? `${rawText.slice(0, CRITERION_TEXT_LIMIT)}…（原文超长已截断）` : rawText,
      level: str(c.level),
      ...(check !== undefined ? { check } : {}),
      state: str(c.state),
      ...(note !== undefined ? { note } : {}),
    };
  });
  return { rows: kept, extra: Math.max(0, rows.length - CRITERIA_LIMIT) };
}

/** 内容包宽松归一（手写/半截形态不崩，缺的按空如实处置）。 */
export function normalizeReviewContent(raw: unknown): ReviewContent {
  const rec = isRecord(raw) ? raw : {};
  const progress = Array.isArray(rec.progress)
    ? rec.progress.filter(isRecord).map((p) => ({
        at: str(p.at),
        actor: str(p.actor),
        sum: str(p.sum),
        files: strList(p.files),
      }))
    : [];
  const evidence = Array.isArray(rec.evidence)
    ? rec.evidence.filter(isRecord).map((e) => {
        const ref = optStr(e.ref);
        return {
          cmd: str(e.cmd),
          exit: typeof e.exit === 'number' && Number.isFinite(e.exit) ? e.exit : null,
          at: str(e.at),
          note: str(e.note),
          ...(ref !== undefined ? { ref } : {}),
        };
      })
    : [];
  const change = isRecord(rec.change)
    ? { summary: str(rec.change.summary), added: strList(rec.change.added), removed: strList(rec.change.removed) }
    : null;
  const criteria = normalizeCriteria(rec.criteria);
  const agent = optStr(rec.agent);
  const allFiles = Array.isArray(rec.changedFiles) ? strList(rec.changedFiles) : undefined;
  const changedFiles = allFiles === undefined ? undefined : allFiles.slice(0, CHANGED_FILES_LIMIT);
  const filesExtra = allFiles === undefined ? 0 : Math.max(0, allFiles.length - CHANGED_FILES_LIMIT);
  return {
    taskId: str(rec.taskId),
    taskTitle: str(rec.taskTitle),
    taskBody: str(rec.taskBody),
    progress,
    evidence,
    change,
    ...(agent !== undefined ? { agent } : {}),
    ...(Array.isArray(rec.planned) ? { planned: strList(rec.planned) } : {}),
    ...(Array.isArray(rec.actual) ? { actual: strList(rec.actual) } : {}),
    ...(criteria ? { criteria: criteria.rows } : {}),
    ...(criteria && criteria.extra > 0 ? { criteriaExtra: criteria.extra } : {}),
    ...(changedFiles !== undefined ? { changedFiles } : {}),
    ...(filesExtra > 0 ? { changedFilesExtra: filesExtra } : {}),
  };
}

/** 「意见基于当时的材料」事实面（计数如实：封顶没列出的条目与文件也数进去）。 */
export function reviewBasisOf(content: ReviewContent): ReviewBasis {
  const last = content.evidence[content.evidence.length - 1];
  return {
    evidence: content.evidence.length,
    progress: content.progress.length,
    criteria: (content.criteria?.length ?? 0) + (content.criteriaExtra ?? 0),
    files: (content.changedFiles?.length ?? 0) + (content.changedFilesExtra ?? 0),
    structural: content.change !== null,
    evidenceAt: last ? last.at : '',
  };
}

// ---------------------------------------------------------------- ① 通道选择（纯函数）

export interface ReviewChannelChoice {
  level: Exclude<LlmVia, 'unavailable'>;
  route: LlmRoute;
}

/**
 * 选「与当前生效模型不同的另一条备用通道」（读 llmStatus 的通道状态枚举）：
 * ok 且不是当前生效级、route 的 provider+model 都与生效路由不同——证明不了「换了模型」的
 * 不选（同模型双通道不是第二意见）。都没有 → null（调用方回单通道置灰口径）。
 */
export function pickReviewChannel(status: LlmStatus): ReviewChannelChoice | null {
  if (!status.enabled || status.via === 'unavailable') return null;
  const active = status.route;
  const alts = status.levels.filter((l) => l.ok && l.level !== status.via && l.route !== undefined);
  for (const l of alts) {
    const r = l.route!;
    if (active === null || r.provider !== active.provider || r.model !== active.model) {
      return { level: l.level, route: r };
    }
  }
  return null;
}

// ---------------------------------------------------------------- ② prompt 组装（纯函数）

/**
 * system 提示词：三段参考意见的输出契约。硬规则：只依据给定材料、不下验收结论（验收以
 * 测试复跑为准，不由模型决定）、只输出一个 JSON 对象（agree/concerns/suggestions 三段）。
 */
export function buildReviewSystem(): string {
  return [
    '你是软件改动的复核助手：对一次待验收的改动给「第二意见」——这是参考意见，不是验收结论（验收由测试复跑判定，不由你决定）。',
    '读完用户给的材料（任务正文、证据清单、改动摘要）后，输出恰好三段的 JSON 对象：',
    '{"agree":"同意的部分：哪些证据站得住、哪些改动方向对","concerns":"顾虑的部分：证据缺口、风险、说不清的地方","suggestions":"建议的部分：具体可执行的跟进动作；拿不准就写拿不准"}',
    '硬规则：',
    '- 三段都用中文白话写，每段一到五句话；读的人是做这单活的人和验收的人；',
    '- 只依据给定材料发言，材料里没有的不要编；看不出来就如实说看不出来；',
    '- 材料里列了验收条目时，逐条对照：证据清单和改动有没有覆盖到每一条；没覆盖到、或条目现在不是「通过」的，在顾虑段点名是哪一条（编号照抄）；',
    '- 计划影响的功能和实际影响的功能对不上的，在顾虑段指出来；',
    '- 不下验收结论（不说「通过」「不通过」这类判定，也不逐条判验收条目过没过），只给参考意见；',
    '- 只输出一个 JSON 对象，不要输出解释、注释或 markdown 围栏。',
  ].join('\n');
}

/** 用户提示词：内容包的白话化投喂（确定性拼装；缺件如实标注不装满）。 */
export function buildReviewPrompt(content: ReviewContent): string {
  const lines: string[] = [];
  lines.push(`任务：${content.taskTitle || '（没给标题）'}（编号 ${content.taskId || '（没给编号）'}）`);
  if (content.agent !== undefined) lines.push(`经办：${content.agent}`);
  if (content.planned !== undefined && content.planned.length > 0) {
    lines.push(`计划影响的功能：${content.planned.join('、')}`);
  }
  if (content.actual !== undefined && content.actual.length > 0) {
    lines.push(`实际影响的功能：${content.actual.join('、')}`);
  }
  lines.push('任务正文：');
  lines.push(content.taskBody.trim() !== '' ? content.taskBody : '（任务书正文为空）');
  lines.push('');
  // 验收条目段：只在材料带了 criteria 键时出现（旧 UI 不带 = 不说有也不说没有）；带了就如实——
  // 没声明说没声明，读不成的条目原样带过（不静默丢）。
  if (content.criteria !== undefined) {
    const total = content.criteria.length + (content.criteriaExtra ?? 0);
    lines.push(`这单活要覆盖的验收条目（共 ${total} 条——交付要对得上每一条）：`);
    if (total === 0) {
      lines.push('  （这单活没有声明要覆盖的验收条目）');
    } else {
      for (const c of content.criteria) {
        if (c.text === '') {
          lines.push(`  - ${c.ref || '（没给编号）'}：${c.note || '条目原文读不到（如实标注）'}`);
          continue;
        }
        const parts = [`${c.ref || '（没给编号）'}（${c.level || '单元级'}）：${c.text}`];
        if (c.check !== undefined) parts.push(`体检命令：${c.check}`);
        parts.push(`现在的结论：${c.state || '读不到'}`);
        lines.push(`  - ${parts.join(' ｜ ')}`);
      }
      if ((content.criteriaExtra ?? 0) > 0) {
        lines.push(`  - （还有 ${content.criteriaExtra} 条没列出——材料封顶 ${CRITERIA_LIMIT} 条，如实标注）`);
      }
    }
    lines.push('');
  }
  lines.push(`证据清单一 · 干活进度上报流（共 ${content.progress.length} 条，过程记录不是完工证据）：`);
  if (content.progress.length > 0) {
    for (const p of content.progress) {
      const at = p.at.replace('T', ' ').slice(0, 16);
      const files = p.files.length > 0 ? `，改了这些文件：${p.files.join('、')}` : '';
      lines.push(`  - ${at} · ${p.actor || '（没署名）'} · ${p.sum}${files}`);
    }
  } else {
    lines.push('  （这次没有实时上报）');
  }
  lines.push(`证据清单二 · 提交的完工证据（共 ${content.evidence.length} 条，机器逐条复跑全过才落档）：`);
  if (content.evidence.length > 0) {
    for (const e of content.evidence) {
      const exit = e.exit === null ? '无' : String(e.exit);
      const ref = e.ref !== undefined ? `对应声明 ${e.ref}；` : '';
      lines.push(`  - ${e.cmd}（${ref}复跑退出码 ${exit}，运行记录引用：${e.note || '（没给引用）'}）`);
    }
  } else {
    lines.push('  （还没有落档的完工证据）');
  }
  if (content.changedFiles !== undefined && content.changedFiles.length + (content.changedFilesExtra ?? 0) > 0) {
    const total = content.changedFiles.length + (content.changedFilesExtra ?? 0);
    const extra = (content.changedFilesExtra ?? 0) > 0
      ? `（另有 ${content.changedFilesExtra} 个没列出——材料封顶 ${CHANGED_FILES_LIMIT} 个，如实标注）`
      : '';
    lines.push(`改动文件（共 ${total} 个）：${content.changedFiles.join('、')}${extra}`);
  }
  lines.push('改动摘要（这次改动的结构变化——「改动前→改动后」联系对照）：');
  if (content.change !== null) {
    lines.push(`  ${content.change.summary || '（没有摘要）'}`);
    if (content.change.added.length > 0) lines.push(`  新加的联系：${content.change.added.join('；')}`);
    if (content.change.removed.length > 0) lines.push(`  断掉的联系：${content.change.removed.join('；')}`);
  } else {
    lines.push('  （这次改动的结构对照没取到，按任务正文与证据判断）');
  }
  lines.push('请按系统提示的 JSON 形状给出三段参考意见（agree/concerns/suggestions）。');
  return lines.join('\n');
}

// ---------------------------------------------------------------- ④ 三段抽取（纯函数）

export interface ReviewDraft {
  agree: string;
  concerns: string;
  suggestions: string;
}

/** 三段抽取：对象形态才收，逐段取字符串（缺段按空，不整包拒绝）；非对象 → 全空。 */
export function validateReviewDraft(value: unknown): ReviewDraft {
  const out: ReviewDraft = { agree: '', concerns: '', suggestions: '' };
  if (!isRecord(value)) return out;
  const pick = (k: keyof ReviewDraft): void => {
    const v = value[k];
    if (typeof v === 'string') out[k] = v.trim().slice(0, 8000);
  };
  pick('agree');
  pick('concerns');
  pick('suggestions');
  return out;
}

// ---------------------------------------------------------------- ⑤ 编排流水线

export interface ReviewDeps {
  kernel: KernelClient;
  gateway: LlmGateway;
}

export interface ReviewInput {
  project: string;
  task: string;
  content: ReviewContent;
  timeoutMs?: number;
}

export interface ReviewOk {
  ok: true;
  project: string;
  task: string;
  candidateId: string | null;
  /** 走的是哪级通道（host-service / direct / config）。 */
  channel: string;
  model?: string;
  /** true = 模型返回解析不出三段 JSON，原文已附进收件箱候选（绝不静默丢弃）。 */
  parseFailed: boolean;
  notice: string;
}

/** 在飞请求防重（同项目+同任务一条在飞，第二条 409 review_busy；结束即放行可重试）。 */
const inFlight = new Set<string>();

function expectKernelJson(res: ForwardResponse, what: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(res.body.toString('utf8')) as unknown;
  } catch {
    data = undefined;
  }
  if (res.status >= 200 && res.status < 300 && isRecord(data)) return data;
  const err = isRecord(data) && isRecord(data.error) ? data.error : null;
  const code = err && typeof err.code === 'string' ? err.code : 'kernel_error';
  const message = err && typeof err.message === 'string' ? err.message : `内核 ${what} 返回 HTTP ${res.status}`;
  throw new OrchestrateHttpError(res.status, code, message);
}

/**
 * 第二意见编排全流程（见文件头 ①-⑤）。绝不直写库：落点只有内核 inbox/submit kind=review。
 * 抛 OrchestrateHttpError（handleApi 转契约错误体）或 KernelProxyError（原样透传）。
 */
export async function orchestrateReview(deps: ReviewDeps, input: ReviewInput): Promise<ReviewOk> {
  const key = `${input.project} ${input.task}`;
  if (inFlight.has(key)) {
    throw new OrchestrateHttpError(409, 'review_busy', REVIEW_BUSY_MSG);
  }
  inFlight.add(key);
  try {
    // ① 通道判定：总开关关闭 → 明确不可用；选不出异通道 → 单通道口径（与 UI 置灰同文案）。
    const status = deps.gateway.llmStatus();
    if (!status.enabled) {
      throw new OrchestrateHttpError(
        503,
        'llm_off',
        '模型通道已关闭：本次启动停用了全部模型功能，没法换模型给意见（看板与档案等其余功能不受影响）。',
        { via: 'unavailable', reasons: ['ARCHMAP_LLM=0——LLM 通道层整体关闭'] },
      );
    }
    const choice = pickReviewChannel(status);
    if (choice === null) {
      throw new OrchestrateHttpError(503, 'single_channel', REVIEW_SINGLE_MSG, {
        via: status.via,
        reasons: status.reasons,
      });
    }
    // ② prompt 组装（内容包白话化投喂）+ ③ 只走选定那级（换模型不跨级降级）。
    const system = buildReviewSystem();
    const prompt = buildReviewPrompt(input.content);
    const gen = await deps.gateway.generateTextVia(choice.level, {
      system,
      prompt,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });
    if (gen.via === 'unavailable' || gen.text === undefined) {
      const chain = gen.degradation ?? [];
      throw new OrchestrateHttpError(
        503,
        'llm_unavailable',
        `另一模型本次未产出意见：${chain.join('；')}。可重试。`,
        { via: 'unavailable', reasons: chain },
      );
    }
    // ④ 解析（失败不丢弃：原文进候选）。
    const parsed = parseLlmJson(gen.text);
    const draft = parsed.ok ? validateReviewDraft(parsed.value) : { agree: '', concerns: '', suggestions: '' };
    const parseFailed = !parsed.ok;
    const raw = gen.text.length > RAW_TEXT_LIMIT
      ? `${gen.text.slice(0, RAW_TEXT_LIMIT)}\n…（原文超 ${RAW_TEXT_LIMIT} 字符已截断）`
      : gen.text;
    const taskTitle = input.content.taskTitle || input.task;
    const payload: Record<string, unknown> = {
      notice: REVIEW_NOTICE,
      task: input.task,
      taskTitle,
      opinion: draft,
      ...(parseFailed ? { parseFailed: true, raw } : {}),
      meta: {
        channel: gen.via,
        ...(gen.provider !== undefined ? { provider: gen.provider } : {}),
        ...(gen.model !== undefined ? { model: gen.model } : {}),
      },
      // 意见基于当时的材料（交叉复核对标补强，只加）：读的人看得出意见是对着哪一版证据说的。
      basis: reviewBasisOf(input.content),
    };
    // ⑤ 候选进收件箱（kind=review；AI 绝不直写库）。
    const subRes = await deps.kernel.forward({
      method: 'POST',
      path: '/api/inbox/submit',
      body: Buffer.from(JSON.stringify({
        project: input.project,
        kind: 'review',
        title: `第二意见：${taskTitle}`,
        payload,
        by: REVIEW_BY,
      }), 'utf8'),
      contentType: 'application/json',
    });
    const sub = expectKernelJson(subRes, 'inbox/submit');
    return {
      ok: true,
      project: input.project,
      task: input.task,
      candidateId: typeof sub.id === 'string' ? sub.id : null,
      channel: gen.via,
      ...(gen.model !== undefined ? { model: gen.model } : {}),
      parseFailed,
      notice: REVIEW_NOTICE,
    };
  } finally {
    inFlight.delete(key);
  }
}
