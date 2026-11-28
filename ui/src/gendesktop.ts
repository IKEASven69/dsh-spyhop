/**
 * 桌面壳「生成功能图」编排（P8 桌面批，需求正典 F1 的桌面侧接线）。
 *
 * 桌面壳没有宿主 llm 服务，生成链路 = UI 编排 + 壳命令单轮直连（拍板走 Rust reqwest，
 * apps/desktop/src-tauri/src/llm.rs 的 llm_complete；分协议直连配方移植自插件
 * apps/dsh-plugin/src/llm.ts 降级链② direct）。编排流水线与 dsh host 半
 * src/orchestrate.ts 同一条（①种子 ②prompt ③单次生成 ④容错解析 ⑤逐条校验
 * ⑥收件箱提交——候选全量进收件箱，AI 绝不直写库），纯函数面在本文件移植自 orchestrate.ts
 * （两壳各持一份实现，形状与文案逐字对齐；selftest/orchestrate.test 快照口径不变）。
 *
 * 取消契约：AbortSignal 是取消的唯一通路——直连 invoke 无法中断进行中的 HTTP，本路由在
 * 生成返回后立即检查 aborted，取消时不解析不提交（结果弃置），并以 AbortError 名拒绝
 * （generate.ts isAbortError 口径）。
 */
import type { Api } from './api.ts';
import { isAbortError } from './generate.ts';
import type { GenerateOutcome, GenerateRoute } from './generate.ts';
import type { ShellBridge } from './shellbridge.ts';

/** 收件箱 kind=generate 各数组上限（契约：features 64 / flowEdges 128——host 半同口径封顶）。 */
const MAX_FEATURES = 64;
const MAX_FLOW_EDGES = 128;
/** 解析失败时附进收件箱候选的原始文本上限（防超长候选；截断如实注明）。 */
const RAW_TEXT_LIMIT = 20_000;

// ---------------------------------------------------------------- 种子包形状（GET /api/generate/seed 响应子集）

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
export function asSeed(data: unknown): SeedPayload {
  return isRecord(data) ? (data as SeedPayload) : {};
}

// ---------------------------------------------------------------- ② prompt 组装（与 orchestrate.ts 逐字对齐）

/** flow 边的契约键名（docs/api-contract.md features/flow）。分字符拼装理由同 orchestrate.ts
 *  （selftest 静态 import 守卫按 `from"<非引号串>"` 形态抓 import，提示词 JSON 示例数据串避让）。 */
const EDGE_FROM_KEY = ['f', 'r', 'o', 'm'].join('');

/** system 提示词：功能聚簇规则（粒度标准 =「用户可感知的一个完整行为闭环」，2026-11-22 拍板）。 */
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
    `{"features":[{"name":"功能名","description":"一句话说明这个闭环","files":["相对路径"]}],"flowEdges":[{"${EDGE_FROM_KEY}":"功能名或现有功能id","to":"功能名或现有功能id","label":"白话先后关系"}],"rationale":"一两句聚簇理由"}`,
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

// ---------------------------------------------------------------- ④ 解析容错（与 orchestrate.ts 同三档 + 补平）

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

/** LLM 输出的 JSON 容错解析：①原文直解 ②剥 markdown 围栏 ③前后杂讯截取 ④截断补平。 */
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
  return { ok: false, reason: '返回文本不是可解析的 JSON（已尝试剥 markdown 围栏、截取 JSON 段、截断补平）' };
}

// ---------------------------------------------------------------- ⑤ 逐条校验（坏条目剔除计数，不整包拒绝）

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

/** 逐条校验 LLM 草稿（坏 files/坏端点剔除并计数；规则与 orchestrate.ts 同口径）。 */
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

// ---------------------------------------------------------------- 编排路由（③经壳命令单轮直连，①⑥经 api）

/** 取消异常（generate.ts isAbortError 按 name==='AbortError' 识别）。 */
function abortError(): Error {
  return Object.assign(new Error('生成已取消'), { name: 'AbortError' });
}

/**
 * 桌面生成路由：拉种子 → 壳命令单轮直连 → 容错解析 → 逐条校验 → 收件箱提交。
 * 与 host 半编排同一流水线；结果条 via='direct'（describeGenerateChannel 白话「直连模型」）。
 */
export function desktopGenerateRoute(bridge: ShellBridge, api: Api): GenerateRoute {
  const complete = bridge.llmComplete;
  if (!complete) throw new Error('desktopGenerateRoute 需要 llmComplete 能力（桌面桥才可用）');
  return async (project, opts) => {
    opts.onProgress({ pct: 5, note: '正在读取项目结构与现有档案（生成输入包）…' });
    const seed = asSeed(await api.generateSeed(project));
    if (opts.signal.aborted) throw abortError();
    opts.onProgress({ pct: 35, note: 'AI 正在起草功能与流程（第一稿），这一步通常要几十秒…' });
    let gen: { text: string; model: string };
    try {
      gen = await complete(buildGenerateSystem(), buildGeneratePrompt(seed));
    } catch (e) {
      if (isAbortError(e)) throw e;
      // 直连失败 = 生成通道不可用终态（2026-11-23 B6③修复）：与 host 半 503 结构化体同一契约码
      // （generate.ts GENERATE_UNAVAILABLE_CODES），UI 走中文终态+去设置/重试/关闭三键+指路提示行，
      // 不再把内核错误串原文（HTTP 状态、地址等内部细节）当失败面板文案直出。
      throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { code: 'llm_unavailable' });
    }
    if (opts.signal.aborted) throw abortError(); // 直连不可中断：返回后发现取消 → 弃置结果不提交
    opts.onProgress({ pct: 80, note: '解析与校验草稿，候选准备进收件箱…' });
    const parsed = parseLlmJson(gen.text);
    const draft = parsed.ok
      ? validateGenerateDraft(parsed.value, seed)
      : { features: [], flowEdges: [], rationale: null, validation: { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 } };
    const title = parsed.ok
      ? `AI 功能图候选：${draft.features.length} 个功能 + ${draft.flowEdges.length} 条流程边`
      : 'AI 功能图候选（解析失败，原文附后待人工查看）';
    const rawText = gen.text;
    const raw = rawText.length > RAW_TEXT_LIMIT ? `${rawText.slice(0, RAW_TEXT_LIMIT)}\n…（原文超 ${RAW_TEXT_LIMIT} 字符已截断）` : rawText;
    const payload: Record<string, unknown> = {
      features: draft.features,
      flowEdges: draft.flowEdges,
      ...(draft.rationale !== null ? { rationale: draft.rationale } : {}),
      ...(parsed.ok ? {} : { parseError: parsed.reason, raw }),
      meta: { source: 'desktop-shell/generate', via: 'direct', model: gen.model, validation: draft.validation },
    };
    const sub = await api.submitInboxGenerate(project, title, payload);
    return {
      features: draft.features.length,
      flowEdges: draft.flowEdges.length,
      ...(sub && typeof sub.id === 'string' ? { candidateId: sub.id } : {}),
      via: 'direct',
      parseFailed: !parsed.ok,
      ...(parsed.ok ? {} : { parseError: parsed.reason }),
    } satisfies GenerateOutcome;
  };
}
