/**
 * dsh-spyhop host 半生成编排层（0.1.0 P2 切片2，需求正典 F1「LLM 生成第一稿+用户纠正」的插件侧接线）。
 *
 * 一条编排流水线（LLM 只在这一层参与，内核保持确定性零模型参与——架构红线）：
 *   ① 从内核拉 `GET /api/generate/seed?project=`（只读现算输入包：文件树/现有功能/流程边/文档/坑/验收）；
 *   ② 组装 prompt：system = 功能聚簇规则（粒度标准 =「用户可感知的一个完整行为闭环」，2026-11-22 拍板 B1；
 *      借鉴成熟的五类型图路由思想——先判型再组织、一条主线、有界节点数、语义边标签、生成后校验，
 *      只借思想不引代码），
 *      prompt = 种子包的白话化投喂（不出现协议路径）；
 *   ③ LlmGateway.generateText 单次调用（主菜B 通道层：三级降级 + ARCHMAP_LLM=0 总开关）；
 *   ④ 解析：JSON 容错——剥 markdown 围栏 → 前后杂讯截取 → 截断补平（括号配平修复）；
 *      全部失败 = 原始文本照进收件箱候选并注明解析失败，绝不静默丢弃；
 *   ⑤ 逐条校验：features[].files 对种子文件树做存在性校验（树上没有的路径剔除并计数），
 *      flowEdges 端点存在性（候选功能名 ∪ 现有功能 id/名称），坏条目剔除不整包拒绝；
 *   ⑥ POST 内核 `/api/inbox/submit` kind=generate——候选全量进收件箱，AI 绝不直写库（铁律：
 *      候选不是库内事实，人审采纳后由前端组合既有显式写端点落库，契约 docs/api-contract.md）。
 *
 * 路径设计（与代理路由同层，如实报）：编排路由是宿主自有端点，落在既有 API prefix 内、
 * `POST /dsh-spyhop/api/generate/produce`（app 入口 `/dsh-spyhop/app/api/generate/produce` 同一代码路径），
 * 在代理转发前拦截——既有两条 prefix 路由注册面不变。该路径内核契约未定义（内核 generate 面只有
 * GET /api/generate/seed），由本插件持有：内核将来若新增同名 POST 端点，须先协调宿主路径（协调点如实留档）。
 * ARCHMAP_LLM=0 / 三级降级全败 → 路由回明确不可用态（503 + 契约错误体），不拉种子不假成功。
 * 成功响应透传 via 与降级原因链（主菜B llmStatus 口径），UI 结果条据此显示通道与降级路径。
 */
import { Buffer } from 'node:buffer';
import type { KernelClient, ForwardResponse } from './kernel.ts';
import type { LlmGateway } from './llm.ts';

/** 编排路由在内核 /api 面上的宿主自有路径（handleApi 在转发前拦截；见文件头路径设计）。 */
export const GENERATE_PRODUCE_KERNEL_PATH = '/api/generate/produce';
/** 收件箱 kind=generate 各数组上限（docs/api-contract.md：features 64 / flowEdges 128——宿主先按同口径封顶）。 */
const MAX_FEATURES = 64;
const MAX_FLOW_EDGES = 128;
/** 解析失败时附进收件箱候选的原始文本上限（防超长候选；截断如实注明）。 */
const RAW_TEXT_LIMIT = 20_000;

// ---------------------------------------------------------------- HTTP 语义错误（handleApi 统一转错误响应体）

/** 编排层抛出的 HTTP 语义错误：status + 契约错误码 + 白话 message + 可选附加字段（并入响应顶层）。 */
export class OrchestrateHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, body?: Record<string, unknown>) {
    super(message);
    this.name = 'OrchestrateHttpError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// ---------------------------------------------------------------- 种子包（GET /api/generate/seed 响应的结构子集）

export interface SeedTreeEntry {
  path?: unknown;
  kind?: unknown;
  depth?: unknown;
}

export interface SeedPayload {
  project?: unknown;
  initialized?: unknown;
  tree?: { entries?: SeedTreeEntry[]; truncated?: unknown; totalFiles?: unknown; totalDirs?: unknown; maxDepth?: unknown; maxEntries?: unknown };
  features?: Array<{ id?: unknown; name?: unknown; note?: unknown; files?: unknown }>;
  flowEdges?: Array<{ from?: unknown; to?: unknown }>;
  docs?: Array<{ title?: unknown; type?: unknown; features?: unknown }>;
  pits?: Array<{ id?: unknown; title?: unknown; state?: unknown; life?: unknown }>;
  acceptance?: Array<{ feature?: unknown; id?: unknown; text?: unknown; level?: unknown; check?: unknown }>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 种子包结构收口：非对象形态一律按空种子处理（编排不因种子形状异常崩掉）。 */
function asSeed(data: unknown): SeedPayload {
  return isRecord(data) ? (data as SeedPayload) : {};
}

// ---------------------------------------------------------------- ② prompt 组装（纯函数，selftest 快照）

/** flow 边的契约键名（docs/api-contract.md features/flow）。`from` 键名分字符拼装：bundle 文本里
 *  不得出现 `"from"` 独立字面量或 `from":"` 相邻引号序列——selftest ① 组「静态 import 守卫」正则按
 *  `from"<非引号串>"` 形态抓 import，提示词里的 JSON 示例数据串与之同形会误报（守卫断言不动，
 *  数据串侧避让；运行时 join 结果与直写完全一致）。 */
const EDGE_FROM_KEY = ['f', 'r', 'o', 'm'].join('');
const EDGE_TO_KEY = 'to';

/**
 * system 提示词：功能聚簇规则。图组织不变式（判型 → 一条主线 → 有界节点 → 语义边标签）来自成熟图生成范式的公共思想，
 * 只借思想；输出 JSON 形状与内核 kind=generate 契约对齐（features/flowEdges/rationale）。
 */
export function buildGenerateSystem(): string {
  return [
    '你是仓库功能建模助手：把给定的项目结构种子（文件树、现有功能档案、流程边、文档、坑、验收条目）归纳成「功能聚簇 + 功能流程」提案。',
    '先给种子判型（主线工作流 / 组件协作 / 数据流转，取最贴切的一种），再按该型的自然先后顺序排布功能与流程边。',
    '粒度标准：一个功能 = 用户可感知的一个完整行为闭环（从用户的一个动作到看得见的结果）；不要把单个函数或一行代码当功能，也不要把互不相干的闭环捆成一个功能。',
    '组织原则：一条主线闭环优先，功能数量宁精勿滥（以 8-12 个为宜）；支线功能挂在最相关的功能旁；每条流程边写白话 label 表达真实的先后或触发关系；不确定的不要编。',
    '硬规则：',
    '- features[].files 只能从种子给出的文件树路径里选，绝不发明路径；',
    '- flowEdges 的 from/to 写功能名（新功能）或现有功能的 id/名称，端点必须是真实存在的功能；',
    '- 只输出一个 JSON 对象，不要输出解释、注释或 markdown 围栏。JSON 形状：',
    `{"features":[{"name":"功能名","description":"一句话说明这个闭环","files":["相对路径"]}],"flowEdges":[{"${EDGE_FROM_KEY}":"功能名或现有功能id","${EDGE_TO_KEY}":"功能名或现有功能id","label":"白话先后关系"}],"rationale":"一两句聚簇理由"}`,
  ].join('\n');
}

/** 用户提示词：种子包的白话化投喂（确定性拼装，无墙钟字段）。 */
export function buildGeneratePrompt(seed: SeedPayload): string {
  const lines: string[] = [];
  lines.push(`项目：${str(seed.project) || '（未知）'}（initialized=${seed.initialized === true ? 'true' : 'false'}）`);
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const entries = Array.isArray(tree.entries) ? tree.entries : [];
  lines.push(`文件树（共 ${str(tree.totalFiles) || '?'} 个文件 / ${str(tree.totalDirs) || '?'} 个目录，深度上限 ${str(tree.maxDepth) || '?'}、条目上限 ${str(tree.maxEntries) || '?'}${tree.truncated === true ? '；已截断，下面列表不完整' : ''}）：`);
  for (const e of entries) {
    const p = str(e?.path);
    if (p === '') continue;
    lines.push(`  ${e?.kind === 'dir' ? '[目录] ' : ''}${p}`);
  }
  const feats = Array.isArray(seed.features) ? seed.features : [];
  if (feats.length > 0) {
    lines.push('现有功能档案（id｜名称｜挂载文件｜说明）：');
    for (const f of feats) {
      const files = Array.isArray(f?.files) ? f.files.filter((x) => typeof x === 'string').join('、') : '';
      lines.push(`  ${str(f?.id)}｜${str(f?.name)}｜${files || '（无）'}｜${str(f?.note)}`);
    }
  } else {
    lines.push('现有功能档案：无（这是一个还没有功能档案的项目，请从文件树归纳第一稿）。');
  }
  const edges = Array.isArray(seed.flowEdges) ? seed.flowEdges : [];
  if (edges.length > 0) {
    lines.push(`现有流程边：${edges.map((e) => `${str(e?.from) || '?'}→${str(e?.to) || '?'}`).join('；')}`);
  }
  const docs = Array.isArray(seed.docs) ? seed.docs : [];
  if (docs.length > 0) {
    lines.push(`相关文档：${docs.map((d) => `${str(d?.title)}（${str(d?.type)}，归属 ${Array.isArray(d?.features) ? d.features.join('/') : ''}）`).join('；')}`);
  }
  const pits = Array.isArray(seed.pits) ? seed.pits : [];
  if (pits.length > 0) {
    lines.push(`在册的坑：${pits.map((p) => `${str(p?.id)} ${str(p?.title)}（${str(p?.state)}）`).join('；')}`);
  }
  const acc = Array.isArray(seed.acceptance) ? seed.acceptance : [];
  if (acc.length > 0) {
    lines.push(`验收条目：${acc.map((a) => `[${str(a?.feature)}] ${str(a?.text)}（${str(a?.level)}）`).join('；')}`);
  }
  lines.push('请按系统提示的粒度标准与 JSON 形状，输出这份项目的功能聚簇与功能流程提案。');
  return lines.join('\n');
}

// ---------------------------------------------------------------- ④ 解析容错（纯函数，selftest 三例）

export type ParseOutcome = { ok: true; value: unknown } | { ok: false; reason: string };

/** 截断补平：从首个 { 起做括号配平扫描（感知字符串与转义），末尾补齐未闭合的引号与括号。 */
function repairTruncatedJson(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (let p = start; p < text.length; p++) {
    const c = text[p];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      if (stack[stack.length - 1] !== c) return null;
      stack.pop();
    }
  }
  let out = text.slice(start);
  if (inStr) out += '"';
  while (stack.length > 0) out += stack.pop();
  return out;
}

/**
 * LLM 输出的 JSON 容错解析，逐档降级：
 *   ① 原文直解；② 剥 markdown 围栏（```json … ```）；③ 前后杂讯截取（首个 { 到最后一个 }）；
 *   ④ 截断补平（括号配平修复）。全败返回 ok:false + 原因（调用方把原文附进收件箱，绝不静默丢弃）。
 */
export function parseLlmJson(raw: string): ParseOutcome {
  const text = raw.trim();
  if (text === '') return { ok: false, reason: 'LLM 返回空文本' };
  const fence = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const attempts: string[] = [text];
  if (fence) attempts.push(fence[1].trim());
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i >= 0 && j > i) attempts.push(text.slice(i, j + 1));
  if (fence) {
    const fi = fence[1].indexOf('{');
    const fj = fence[1].lastIndexOf('}');
    if (fi >= 0 && fj > fi) attempts.push(fence[1].slice(fi, fj + 1));
  }
  for (const a of attempts) {
    try {
      return { ok: true, value: JSON.parse(a) as unknown };
    } catch {
      /* 尝试下一档 */
    }
  }
  const repaired = repairTruncatedJson(text);
  if (repaired !== null) {
    try {
      return { ok: true, value: JSON.parse(repaired) as unknown };
    } catch {
      /* 补平仍不成，落败 */
    }
  }
  return { ok: false, reason: '返回文本不是可解析的 JSON（已尝试去除 markdown 围栏、截取 JSON 段、截断补平）' };
}

// ---------------------------------------------------------------- ⑤ 逐条校验（纯函数，selftest 坏 files/坏端点）

export interface DraftFeature {
  name: string;
  description: string;
  files: string[];
}

export interface DraftEdge {
  from: string;
  to: string;
  label?: string;
}

export interface DraftValidation {
  droppedFeatures: number;
  droppedFiles: number;
  droppedEdges: number;
}

export interface GenerateDraft {
  features: DraftFeature[];
  flowEdges: DraftEdge[];
  rationale: string | null;
  validation: DraftValidation;
}

/**
 * 逐条校验 LLM 草稿（坏条目剔除并计数，不整包拒绝）：
 * - features：name trim 后非空才收；files 逐条对照种子文件树的 file 条目（树上没有的路径剔除）；
 * - flowEdges：from/to 端点必须命中「候选功能名 ∪ 现有功能 id/名称」，label 为字符串才收（trim，超长截到 4096）；
 * - rationale：字符串才有。
 */
export function validateGenerateDraft(value: unknown, seed: SeedPayload): GenerateDraft {
  const fileIndex = new Set<string>();
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const entries = Array.isArray(tree.entries) ? tree.entries : [];
  for (const e of entries) {
    if (isRecord(e) && e.kind === 'file' && typeof e.path === 'string' && e.path !== '') fileIndex.add(e.path);
  }
  const endpoints = new Set<string>();
  const feats = Array.isArray(seed.features) ? seed.features : [];
  for (const f of feats) {
    if (isRecord(f)) {
      if (typeof f.id === 'string' && f.id !== '') endpoints.add(f.id);
      if (typeof f.name === 'string' && f.name.trim() !== '') endpoints.add(f.name.trim());
    }
  }
  const validation: DraftValidation = { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 };
  const out: GenerateDraft = { features: [], flowEdges: [], rationale: null, validation };
  if (!isRecord(value)) return out;

  const rawFeatures = Array.isArray(value.features) ? value.features : [];
  for (const item of rawFeatures) {
    if (out.features.length >= MAX_FEATURES) {
      validation.droppedFeatures++;
      continue;
    }
    if (!isRecord(item) || typeof item.name !== 'string' || item.name.trim() === '') {
      validation.droppedFeatures++;
      continue;
    }
    const rawFiles = Array.isArray(item.files) ? item.files : [];
    const files: string[] = [];
    const seen = new Set<string>();
    for (const f of rawFiles) {
      if (typeof f !== 'string' || f.trim() === '' || !fileIndex.has(f.trim()) || seen.has(f.trim())) {
        validation.droppedFiles++;
        continue;
      }
      seen.add(f.trim());
      files.push(f.trim());
    }
    out.features.push({
      name: item.name.trim(),
      description: typeof item.description === 'string' ? item.description.trim() : '',
      files,
    });
  }

  // 端点集合先收完候选功能名再做流程边校验（flowEdges 可连新功能之间 / 新功能与现有功能——
  // 现有功能 id/名称已在集合里，候选名在这里并入）。
  for (const f of out.features) endpoints.add(f.name);
  const rawEdges = Array.isArray(value.flowEdges) ? value.flowEdges : [];
  const edgeSeen = new Set<string>();
  for (const item of rawEdges) {
    if (out.flowEdges.length >= MAX_FLOW_EDGES) {
      validation.droppedEdges++;
      continue;
    }
    if (!isRecord(item)) {
      validation.droppedEdges++;
      continue;
    }
    const from = typeof item.from === 'string' ? item.from.trim() : '';
    const to = typeof item.to === 'string' ? item.to.trim() : '';
    if (from === '' || to === '' || !endpoints.has(from) || !endpoints.has(to)) {
      validation.droppedEdges++;
      continue;
    }
    const key = `${from}\u0000${to}`;
    if (edgeSeen.has(key)) {
      validation.droppedEdges++;
      continue;
    }
    edgeSeen.add(key);
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 4096) : '';
    out.flowEdges.push(label !== '' ? { from, to, label } : { from, to });
  }

  if (typeof value.rationale === 'string' && value.rationale.trim() !== '') out.rationale = value.rationale.trim();
  return out;
}

// ---------------------------------------------------------------- 编排流水线（①⑥ 经内核代理，②⑤ 纯函数，③④ 通道层）

export interface OrchestrateDeps {
  kernel: KernelClient;
  gateway: LlmGateway;
}

export interface OrchestrateInput {
  project: string;
  timeoutMs?: number;
}

/** 内核响应收口：2xx + JSON 对象才放行，否则把内核的状态/错误码/白话信息透传成编排层错误。 */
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

export interface OrchestrateOk {
  ok: true;
  project: string;
  candidateId: string | null;
  features: number;
  flowEdges: number;
  via: string;
  model?: string;
  /** 静态被跳过的降级级原因链（llmStatus 口径；链没跳级则缺省）。 */
  degradation?: string[];
  parseFailed: boolean;
  parseError?: string;
}

/**
 * 生成编排全流程（见文件头 ①-⑥）。绝不直写库：落点只有内核 inbox/submit kind=generate。
 * 抛 OrchestrateHttpError（handleApi 转契约错误体）或 KernelProxyError（handleApi 原样透传）。
 */
export async function orchestrateGenerate(deps: OrchestrateDeps, input: OrchestrateInput): Promise<OrchestrateOk> {
  // ⓪ 明确不可用态先于一切内核流量：ARCHMAP_LLM=0 → llm_off；三级静态全败 → llm_unavailable（原因链透传）。
  // 两种 503 体同构：契约错误包（code + 中文 message）+ via + 降级原因链 reasons（2026-11-23 实机验收
  // 修复口径：结构化不可用态，UI 据此给中文终态面板，绝不上抛英文内部术语）。
  const status = deps.gateway.llmStatus();
  if (!status.enabled) {
    throw new OrchestrateHttpError(
      503,
      'llm_off',
      'LLM 通道已关闭：本次以 ARCHMAP_LLM=0 启动，全部 AI 生成路径已停用（引擎与画布的确定性功能不受影响）。要恢复生成，请在 dsh 启动环境去掉该设置后重启。',
      { via: 'unavailable', reasons: ['ARCHMAP_LLM=0——LLM 通道层整体关闭'] },
    );
  }
  if (status.via === 'unavailable') {
    throw new OrchestrateHttpError(
      503,
      'llm_unavailable',
      `LLM 通道当前不可用（模型解析三级降级链全败）：${status.reasons.join('；')}`,
      { via: 'unavailable', reasons: status.reasons },
    );
  }
  // ① 拉种子（只读现算输入包；内核错误原样透传给调用方）。
  const seedRes = await deps.kernel.forward({ method: 'GET', path: `/api/generate/seed?project=${encodeURIComponent(input.project)}` });
  const seed = asSeed(expectKernelJson(seedRes, 'generate/seed'));
  // ② 组装 prompt（system 聚簇规则 + 种子白话投喂）。
  const system = buildGenerateSystem();
  const prompt = buildGeneratePrompt(seed);
  // ③ LLM 单次生成（通道层三级降级；全败抛 llm_unavailable 并透传原因链）。
  const gen = await deps.gateway.generateText({
    system,
    prompt,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  });
  if (gen.via === 'unavailable' || gen.text === undefined) {
    const chain = gen.degradation ?? [];
    throw new OrchestrateHttpError(
      503,
      'llm_unavailable',
      `LLM 生成失败（降级链逐级尝试后仍无产出）：${chain.join('；')}`,
      { via: 'unavailable', reasons: chain },
    );
  }
  // ④ 解析容错（失败不丢弃：原文进收件箱候选）。
  const parsed = parseLlmJson(gen.text);
  // ⑤ 逐条校验（坏 files / 坏端点剔除并计数）。
  const draft = parsed.ok
    ? validateGenerateDraft(parsed.value, seed)
    : { features: [], flowEdges: [], rationale: null, validation: { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 } };
  // ⑥ 收件箱提交（kind=generate；候选全量进收件箱，AI 绝不直写库）。
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const title = parsed.ok
    ? `AI 功能图候选：${draft.features.length} 个功能 + ${draft.flowEdges.length} 条流程边`
    : 'AI 功能图候选（解析失败，原文附后待人工查看）';
  const rawText = gen.text;
  const raw = rawText.length > RAW_TEXT_LIMIT ? `${rawText.slice(0, RAW_TEXT_LIMIT)}\n…（原文超 ${RAW_TEXT_LIMIT} 字符已截断）` : rawText;
  const payload: Record<string, unknown> = {
    features: draft.features,
    flowEdges: draft.flowEdges,
    ...(draft.rationale !== null ? { rationale: draft.rationale } : {}),
    ...(parsed.ok
      ? {}
      : { parseError: parsed.reason, raw }),
    meta: {
      source: 'dsh-spyhop/generate-produce',
      via: gen.via,
      ...(gen.provider !== undefined ? { provider: gen.provider } : {}),
      ...(gen.model !== undefined ? { model: gen.model } : {}),
      validation: draft.validation,
      seedTruncated: tree.truncated === true,
    },
  };
  const subRes = await deps.kernel.forward({
    method: 'POST',
    path: '/api/inbox/submit',
    body: Buffer.from(JSON.stringify({ project: input.project, kind: 'generate', title, payload, by: 'dsh-spyhop' }), 'utf8'),
    contentType: 'application/json',
  });
  const sub = expectKernelJson(subRes, 'inbox/submit');
  const candidateId = typeof sub.id === 'string' ? sub.id : null;
  return {
    ok: true,
    project: input.project,
    candidateId,
    features: draft.features.length,
    flowEdges: draft.flowEdges.length,
    via: gen.via,
    ...(gen.model !== undefined ? { model: gen.model } : {}),
    ...(status.reasons.length > 0 ? { degradation: status.reasons } : {}),
    parseFailed: !parsed.ok,
    ...(parsed.ok ? {} : { parseError: parsed.reason }),
  };
}
