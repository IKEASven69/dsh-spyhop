/**
 * dsh-spyhop host 半 LLM 通道层（0.1.0 主菜第一批地基，需求正典 F1 的插件侧）。
 *
 * 用法照抄生产验证过的先例 dsh-hippo src/dsh-llm.ts：宿主服务名 'llm'（@deepseek-ai/dsh-llm 的
 * LlmRuntime）——prepareCall({provider, model, maxTokens}) → prepared.stream({ ...prepared.config,
 * system, messages: [createUserMessage({content:[{type:'text',text}], source:{kind:'user'}})], signal })
 * → AsyncIterable<StreamChunk>，聚合 text-delta。模型解析首选 agentDefaultModel 服务
 * currentSelection()（跟随用户在 dsh 里的设置实时变化）。
 *
 * 落地纪律（whale-scout lib/hostdeps.mjs 记录的 2026-10-16 整树不激活事故为前车之鉴）：
 * @deepseek-ai/* 绝不静态 import——package.json 里 peerDependencies 声明（optional meta 照抄 hippo
 * 先例）+ 运行时 await import() 惰性加载 + 仅 inject 作用域内使用 + 解析失败降级不崩。本文件顶部的
 * @deepseek-ai/dsh-llm 只有 import type（构建期擦除，lib/index.js 运行时零 @deepseek-ai 静态语句）。
 *
 * cordis 语义注意（registry.d.ts:111 实读）：ctx.inject(deps, cb) 是「服务齐备才执行回调」，缺服务时
 * 回调永不执行、fiber 永不落地。因此两段式：先属性 peek 判服务可用（读面零挂起风险），可用后才 inject
 * 进入作用域执行（@deepseek-ai 惰性 import 与流式调用都发生在 inject 回调内）；inject 外再加保险丝，
 * 防服务瞬态缺席把调用挂死。
 *
 * 模型解析三级降级链（每级失败原因记录进 degradation；全部失败返回 via:'unavailable'，绝不抛崩宿主）：
 *   ① host-service：agentDefaultModel.currentSelection() 给路由 + ctx.llm 流式生成；
 *   ② direct：读 ~/.dsh/settings.yaml 的 agent-default-model 行与 provider 节（baseURL/api/apiKeyEnv，
 *      hippo providerDirectComplete 同款配方；key 环境变量优先、~/.dsh/.credentials.yaml 兜底），
 *      anthropic-messages / openai-completions 分协议直连，reasoning_content 兜底照抄 hippo；
 *   ③ config：插件自有 config 可选字段 dutyProvider/dutyModel/dutyBaseURL/dutyApiKeyEnv/dutyApi
 *      （whale-scout index.js:474-478 duty* 先例；host config 原为空 Record，此处只加可选字段），
 *      与 ② 同配方直连；
 *   ④ null：三级全败，generateText 返 via:'unavailable' + 原因链。
 * 生成编排（0.1.0 P2 切片2 接线）：src/orchestrate.ts 消费本通道层（generateText / llmStatus），
 * 组装 seed→prompt→单次生成→解析→校验→收件箱提交；本文件仍是纯通道层（不做编排）。
 * 0.2.0 P8 第二意见：generateTextVia 只走指定一级通道（换模型语义下不跨级降级）+
 * LlmLevelStatus 带 route（选异通道按 provider/model 比对），src/review.ts 消费。
 * ARCHMAP_LLM=0 跳过全部 LLM 路径（照 ARCHMAP_KERNEL_SPAWN=0 先例）。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GenerateOptions, LlmCallConfig, LlmRuntime, PreparedLlmCall, StreamChunk } from '@deepseek-ai/dsh-llm';
import type { DefaultModelSelection, HostScope, LlmDutyConfig, PluginContext } from './types.ts';

/** @deepseek-ai/dsh-llm 运行时惰性动态 import 的模块说明符（绝不静态 import——见文件头落地纪律）。 */
const DSH_LLM_MODULE = '@deepseek-ai/dsh-llm';
/** dsh 用户配置目录两文件（hippo dsh-llm.ts 同款路径推导；gateway 选项可指到临时目录做测试隔离）。 */
const DSH_SETTINGS_PATH = join(homedir(), '.dsh', 'settings.yaml');
const DSH_CREDENTIALS_PATH = join(homedir(), '.dsh', '.credentials.yaml');
/** 生成缺省时限（hippo dshLlmComplete 同款 120s）。 */
export const DEFAULT_LLM_TIMEOUT_MS = 120_000;
/** 直连配方缺省 max_tokens（hippo providerDirectComplete 同款）。 */
const DIRECT_DEFAULT_MAX_TOKENS = 8192;
/** inject 保险丝时限：peek 已确认可用后回调若仍未启动，按服务瞬态缺席处置（远大于 cordis 同步启动路径）。 */
const INJECT_FUSE_MS = 5_000;

/** 生成走的是哪一级通道（unavailable = 三级全败）。 */
export type LlmVia = 'host-service' | 'direct' | 'config' | 'unavailable';

/** 统一失败分类（口径四类为主：NO_ADAPTER / INVALID_PREPARED_CALL / 超时 / 服务缺失；直连路径另加实用细分）。 */
export type LlmStage =
  | 'switch-off'
  | 'service-missing'
  | 'import-failed'
  // 'no-route' 已删除（0.1.0 P2 债清理）：主菜B 留下的死枚举——从未有任何路径构造过该 stage，
  // 留着只会误导消费方（路由解析失败在实现里归为 host-service 级的 reason，不是独立 stage）。
  | 'no-adapter'
  | 'invalid-prepared-call'
  | 'timeout'
  | 'stream-failed'
  | 'key-missing';

/** 统一 LLM 失败：stage 分类 + 中文 reason。generateText 内部捕获降级，绝不抛出宿主。 */
export class LlmUnavailable extends Error {
  readonly stage: LlmStage;
  readonly reason: string;
  constructor(stage: LlmStage, reason: string) {
    super(reason);
    this.name = 'LlmUnavailable';
    this.stage = stage;
    this.reason = reason;
  }
}

/** 一条模型路由（provider + 模型 id，可能带适配器推理档位）。 */
export interface LlmRoute {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/** 直连一条连接描述（settings.yaml provider 节或 duty 字段归一后的形状）。 */
interface DirectConn {
  baseURL: string;
  api?: string;
  apiKeyEnv: string;
}

export interface GenerateTextResult {
  text?: string;
  provider?: string;
  model?: string;
  via: LlmVia;
  /** 各失败级的原因链（顺序 = 降级顺序；成功级不产生条目）。 */
  degradation?: string[];
}

export interface LlmLevelStatus {
  level: Exclude<LlmVia, 'unavailable'>;
  ok: boolean;
  reason?: string;
  /** 该级将使用的模型路由（ok 时必有；0.2.0 P8 加可选字段——第二意见选异通道要按路由比对模型）。 */
  route?: LlmRoute;
}

export interface LlmStatus {
  /** ARCHMAP_LLM=0 时为 false，levels 为空。 */
  enabled: boolean;
  /** 链走到哪级（第一个可用的级；全败 = 'unavailable'）。 */
  via: LlmVia;
  /** 该级将使用的模型路由；unavailable 时为 null。 */
  route: LlmRoute | null;
  /** 每级的判定与原因（零 LLM I/O：不发起生成、不建适配器）。 */
  levels: LlmLevelStatus[];
  /** 失败级原因链（同 generateText 的 degradation 口径）。 */
  reasons: string[];
}

export interface LlmGatewayInput {
  system: string;
  prompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmGatewayOptions {
  /** dsh 用户配置文件路径（缺省 ~/.dsh/settings.yaml；selftest 指到临时目录隔离，绝不读真实用户配置）。 */
  settingsPath?: string;
  /** dsh 凭证库路径（缺省 ~/.dsh/.credentials.yaml）。 */
  credentialsPath?: string;
}

export interface LlmGateway {
  /**
   * 一次生成：按三级降级链取第一成功级，聚合完整文本。
   * 永不抛错——全败返回 via:'unavailable' + degradation 原因链。
   */
  generateText(input: LlmGatewayInput): Promise<GenerateTextResult>;
  /**
   * 只走指定一级通道的一次生成（0.2.0 P8 第二意见「换个模型」）：不跨级降级——换模型语义下
   * 掉回当前生效模型等于没换，失败如实返回 via:'unavailable' + 该级原因（调用方可重试）。
   * 永不抛错，同 generateText 纪律。
   */
  generateTextVia(level: Exclude<LlmVia, 'unavailable'>, input: LlmGatewayInput): Promise<GenerateTextResult>;
  /** 诊断口：链当前走到哪级与每级原因（零 LLM I/O）。 */
  llmStatus(): LlmStatus;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function trimNonEmpty(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/** ARCHMAP_LLM=0：跳过全部 LLM 路径（每次调用现读，测试可在同进程翻转开关态）。 */
function llmDisabled(): boolean {
  return process.env.ARCHMAP_LLM === '0';
}

/**
 * 服务存在性探测（可选注入的正确写法，2026-11-23 实机验收修复）：
 * cordis 的 ctx 是 Proxy——服务未由在位 fiber 提供时，属性读（`ctx.llm`）不是回 undefined 而是
 * **抛错** `cannot get property "llm" without inject`（cordis 4.1.0 lib/index.js ReflectService.handler
 * get 陷阱；实测矩阵：从未提供、兄弟 fiber 已提供但本插件未 inject 两种情形都抛错——属性读解析只走
 * 本 fiber 的 committed/provisions 祖先链，不查全局服务表）。属性读因此绝不能当探测用，否则探测本身
 * 先崩（实机 500「生成编排失败：cannot get property llm without inject」的根因）。
 * 正确探测 = `ctx.reflect.get(name, true)`：cordis 官方「无 inject 要求的读」（lib/index.js
 * ReflectService.get——各 ctx 经原型链共享根 reflect 的全局服务表，strict=true 只认 active fiber 的
 * 实现），缺席返回 undefined、从不抛错（实测：缺席 undefined / 兄弟 fiber 提供返回服务本尊）。
 * 无 reflect 的普通 ctx（selftest mock 等）回退属性读；两层 try/catch 双保险，探测永不抛。
 */
interface ReflectPeek {
  get?(name: string, strict?: boolean): unknown;
}

function peekService(ctx: PluginContext, name: string): unknown {
  try {
    const reflect = (ctx as { reflect?: ReflectPeek }).reflect;
    if (reflect && typeof reflect.get === 'function') {
      // cordis ctx：undefined = 服务缺席（在位性由 strict 语义保证），不必再走会抛错的属性读。
      return reflect.get(name, true);
    }
  } catch {
    return undefined;
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[name]; // 普通对象（mock）：属性读不会抛
  } catch {
    return undefined;
  }
}

/**
 * 在 inject 作用域内执行一段异步工作。peek 已确认服务可用后才进来；cordis 若因服务瞬态缺席没有启动
 * 回调，保险丝按 service-missing 兜底拒绝（注册表语义见文件头），调用不挂死。
 */
function runInInject<T>(ctx: PluginContext, names: string[], fn: (scope: HostScope) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let started = false;
    const settle = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(fuse);
      run();
    };
    const fuse: ReturnType<typeof setTimeout> = setTimeout(() => {
      if (!started) {
        settle(() => reject(new LlmUnavailable('service-missing', `宿主生成服务未在 ${INJECT_FUSE_MS}ms 内就绪（服务瞬态缺席）`)));
      }
    }, INJECT_FUSE_MS);
    fuse.unref?.();
    try {
      const fiber = ctx.inject(names, (scope) => {
        started = true;
        fn(scope).then((v) => settle(() => resolve(v)), (e) => settle(() => reject(e)));
      });
      Promise.resolve(fiber).then(undefined, (e) => settle(() => reject(e)));
    } catch (e) {
      settle(() => reject(e));
    }
  });
}

/** 把任意异常归一到 LlmUnavailable 分类（ask 口径四类 + 实用细分）。 */
function toUnavailable(e: unknown): LlmUnavailable {
  if (e instanceof LlmUnavailable) return e;
  const text = msg(e);
  const name = (e as { name?: string })?.name;
  const code = (e as { code?: string })?.code;
  const failureCode = (e as { failure?: { code?: string } })?.failure?.code;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new LlmUnavailable('timeout', `生成超时：${text}`);
  }
  if (code === 'NO_ADAPTER' || failureCode === 'NO_ADAPTER' || text.includes('NO_ADAPTER')) {
    return new LlmUnavailable('no-adapter', `宿主未注册该模型的生成通道（NO_ADAPTER）：${text}`);
  }
  if (text.includes('INVALID_PREPARED_CALL')) {
    return new LlmUnavailable('invalid-prepared-call', `生成请求被宿主校验拒绝（INVALID_PREPARED_CALL）：${text}`);
  }
  if (text.includes('ERR_MODULE_NOT_FOUND') || text.includes('Cannot find module') || text.includes('Failed to resolve import')) {
    return new LlmUnavailable('import-failed', `宿主模型组件缺失（@deepseek-ai/dsh-llm 未随宿主安装）：${text}`);
  }
  return new LlmUnavailable('stream-failed', text);
}

// ---------------------------------------------------------------- settings.yaml 解析（hippo 同款配方）

/** settings.yaml 文本里的 agent-default-model 行 → 路由（hippo readDefaultModel 同款正则）。 */
export function readDefaultModelFromSettings(yamlText: string): LlmRoute | null {
  const start = yamlText.indexOf('agent-default-model:');
  if (start === -1) return null;
  const end = yamlText.indexOf('\n\n', start);
  const section = yamlText.slice(start, end === -1 ? undefined : end);
  const provider = section.match(/^\s+provider:\s*(\S+)/m)?.[1];
  const model = section.match(/^\s+model:\s*(\S+)/m)?.[1];
  return provider && model ? { provider, model } : null;
}

/** settings.yaml 文本里某 provider 节的连接参数（hippo providerDirectComplete 同款节切分与正则）。 */
export function readProviderConnection(yamlText: string, provider: string): DirectConn | null {
  const provHeader = '  ' + provider + ':';
  const provStart = yamlText.indexOf(provHeader);
  if (provStart === -1) return null;
  const rest = yamlText.slice(provStart + provHeader.length);
  const nextProv = rest.search(/\n    \S[^:\n]*:/);
  const sect = nextProv === -1 ? rest : rest.slice(0, nextProv);
  const baseURL = sect.match(/baseURL:\s*(\S+)/)?.[1];
  const api = sect.match(/api:\s*(\S+)/)?.[1];
  const apiKeyEnv = sect.match(/apiKeyEnv:\s*(\S+)/)?.[1];
  if (baseURL === undefined) return null;
  return { baseURL, api, apiKeyEnv: apiKeyEnv ?? '' };
}

/**
 * 解析 key：环境变量优先，dsh 凭证库兜底（hippo 同款）。返回 null = 声明了 apiKeyEnv 但没解析到；
 * 返回 '' = 未声明 apiKeyEnv，按无鉴权直连（本地网关场景，如 ollama 系端点）。
 */
export function resolveApiKey(apiKeyEnv: string, env: NodeJS.ProcessEnv, credentialsPath: string): string | null {
  if (apiKeyEnv === '') return '';
  let key = env[apiKeyEnv] ?? '';
  if (key === '') {
    try {
      const creds = readFileSync(credentialsPath, 'utf8');
      // apiKeyEnv 是用户可配值，必须先逃逸正则元字符（审查#5：含 ( [ + 等会直接炸 SyntaxError）
      const esc = apiKeyEnv.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = new RegExp(esc + ":\\s*['\"]?([^'\"\\s]+)").exec(creds);
      if (m) key = m[1];
    } catch {
      /* 无凭证库，继续用空判定 */
    }
  }
  return key === '' ? null : key;
}

// ---------------------------------------------------------------- ① 宿主服务流式生成

/** 服务存在性 peek：宿主 llm 服务（peekService 见上——cordis 走 reflect.get，普通对象走属性读）。 */
function peekLlm(ctx: PluginContext): LlmRuntime | null {
  const svc = peekService(ctx, 'llm') as LlmRuntime | null | undefined;
  return typeof svc?.prepareCall === 'function' ? svc : null;
}

/** 服务存在性 peek：agentDefaultModel 当前路由（缺席/抛错 → null + 原因）。 */
function peekDefaultRoute(ctx: PluginContext): { route: LlmRoute | null; reason?: string } {
  try {
    const adm = peekService(ctx, 'agentDefaultModel') as { currentSelection?: () => DefaultModelSelection } | null | undefined;
    const sel: DefaultModelSelection | undefined = adm?.currentSelection?.();
    if (sel && trimNonEmpty(sel.provider) && trimNonEmpty(sel.model)) {
      const route: LlmRoute = { provider: sel.provider, model: sel.model };
      if (trimNonEmpty(sel.reasoningEffort)) route.reasoningEffort = sel.reasoningEffort;
      return { route };
    }
    return { route: null, reason: '宿主未配置默认模型' };
  } catch (e) {
    return { route: null, reason: '宿主默认模型读取失败（不影响宿主模型服务与其他通道）' };
  }
}

/**
 * ① 级流式生成（在真实 ctx 的 ctx.inject(['llm']) 作用域内：@deepseek-ai/dsh-llm 惰性 import 与 prepared
 * 调用都发生在 inject 回调里）。每次生成新 prepareCall、单次只 dispatch 一次；stream 请求的 call-config
 * 字段以 `{ ...prepared.config }` 原样展开（hippo 坑：字段不一致 → INVALID_PREPARED_CALL）。
 */
async function hostServiceComplete(ctx: PluginContext, llm: LlmRuntime, route: LlmRoute, input: LlmGatewayInput, timeoutMs: number): Promise<string> {
  return runInInject(ctx, ['llm'], async (scope) => {
    const svc = scope.llm ?? llm;
    const mod = await import(DSH_LLM_MODULE);
    const createUserMessage = mod.createUserMessage;
    const signal = AbortSignal.timeout(timeoutMs);
    const callConfig: LlmCallConfig = {
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort as LlmCallConfig['reasoningEffort'] } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    };
    const prepared: PreparedLlmCall = await svc.prepareCall(callConfig, signal);
    let out = '';
    let failure: string | null = null;
    const request: GenerateOptions = {
      ...prepared.config,
      system: input.system,
      messages: [createUserMessage({ content: [{ type: 'text', text: input.prompt }], source: { kind: 'user' } })],
      signal,
    };
    for await (const chunk of prepared.stream(request) as AsyncIterable<StreamChunk>) {
      if (chunk.type === 'text-delta') out += chunk.text;
      else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
        failure = `${chunk.reason.kind}: ${JSON.stringify((chunk.reason as { failure?: { message?: string } }).failure?.message ?? '')}`;
      }
    }
    if (out === '' && failure !== null) throw new LlmUnavailable('stream-failed', `宿主生成流中断（${failure}）`);
    return out;
  });
}

// ---------------------------------------------------------------- ②③ 直连生成（hippo providerDirectComplete 同款配方）

/**
 * 分协议直连一次补全。anthropic-messages/anthropic → POST /v1/messages（x-api-key + anthropic-version +
 * thinking 预算块，拼接 text 块）；其余按 openai 兼容 → POST /chat/completions（Bearer；思考模型正文在
 * reasoning 通道时兜底取 reasoning_content，照抄 hippo）。
 */
async function directComplete(route: LlmRoute, conn: DirectConn, key: string | null, input: LlmGatewayInput, timeoutMs: number): Promise<string> {
  const isAnthropic = conn.api === 'anthropic-messages' || conn.api === 'anthropic';
  const url = conn.baseURL.replace(/\/$/, '') + (isAnthropic ? '/v1/messages' : '/chat/completions');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const maxTokens = input.maxTokens ?? DIRECT_DEFAULT_MAX_TOKENS;
  let body: Record<string, unknown>;
  if (isAnthropic) {
    if (key !== null) {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    }
    // budget_tokens 钳制（0.1.0 P2 债清理）：anthropic 要求 budget_tokens < max_tokens——
    // 固定 2048 在 maxTokens ≤ 2048 时会被服务端整单拒绝；钳到 min(2048, maxTokens-1)。
    const budgetTokens = Math.min(2048, maxTokens - 1);
    body = {
      model: route.model,
      max_tokens: maxTokens,
      thinking: { type: 'enabled', budget_tokens: budgetTokens },
      system: input.system,
      messages: [{ role: 'user', content: input.prompt }],
    };
  } else {
    if (key !== null) headers['Authorization'] = `Bearer ${key}`;
    body = {
      model: route.model,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt },
      ],
      max_tokens: maxTokens,
    };
  }
  let resp: Response;
  try {
    resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw toUnavailable(e);
  }
  if (!resp.ok) {
    throw new LlmUnavailable('stream-failed', `provider ${resp.status}: ${await resp.text().catch(() => '')}`.slice(0, 200));
  }
  const d = (await resp.json()) as
    | { choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> }
    | { content?: Array<{ type: string; text?: string }> };
  if ('content' in d && Array.isArray(d.content)) {
    // anthropic-messages：拼接 text 块（thinking 块由服务端分开返回）
    return d.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
  }
  const m = (d as { choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> }).choices?.[0]?.message;
  const content = m?.content;
  return content !== undefined && content.trim() !== '' ? content : (m?.reasoning_content ?? '');
}

// ---------------------------------------------------------------- 降级链装配

interface ChainLevel {
  level: Exclude<LlmVia, 'unavailable'>;
  ok: boolean;
  reason?: string;
  route?: LlmRoute;
  conn?: DirectConn;
  key?: string | null;
}

/** 组装三级降级链（每级判定与原因；① 零 I/O，②③ 只读本地文件，绝不发网络请求）。 */
function resolveChain(ctx: PluginContext, duty: LlmDutyConfig, opts: LlmGatewayOptions): ChainLevel[] {
  const levels: ChainLevel[] = [];

  // ① host-service：agentDefaultModel 路由 + ctx.llm 服务
  const peek = peekDefaultRoute(ctx);
  const llm = peekLlm(ctx);
  const hsReasons: string[] = [];
  if (peek.reason) hsReasons.push(peek.reason);
  if (!llm) hsReasons.push('宿主模型服务未加载（本环境没有可用的模型服务）');
  levels.push({
    level: 'host-service',
    ok: Boolean(peek.route && llm),
    ...(peek.route && llm ? { route: peek.route } : {}),
    ...(hsReasons.length > 0 ? { reason: hsReasons.join('；') } : {}),
  });

  // ② direct：settings.yaml 的 agent-default-model 行 + provider 节
  try {
    const yamlText = readFileSync(opts.settingsPath ?? DSH_SETTINGS_PATH, 'utf8');
    const route = readDefaultModelFromSettings(yamlText);
    if (!route) {
      levels.push({ level: 'direct', ok: false, reason: 'settings.yaml 无 agent-default-model 行' });
    } else {
      const conn = readProviderConnection(yamlText, route.provider);
      if (!conn) {
        levels.push({ level: 'direct', ok: false, reason: `settings 无 provider 节或缺 baseURL：${route.provider}` });
      } else {
        const key = resolveApiKey(conn.apiKeyEnv, process.env, opts.credentialsPath ?? DSH_CREDENTIALS_PATH);
        levels.push(key === null
          ? { level: 'direct', ok: false, reason: `key 未配置（${conn.apiKeyEnv || '无 apiKeyEnv'}）` }
          : { level: 'direct', ok: true, route, conn, key });
      }
    }
  } catch (e) {
    // 0.2.1 文案白话化：界面只说影响面与出路；原始细节落调试日志，不丢诊断。
    console.error('[spyhop] llm 直连级：宿主设置读取失败', opts.settingsPath ?? DSH_SETTINGS_PATH, String(e));
    levels.push({ level: 'direct', ok: false, reason: '宿主设置文件不可读，直连级不可用（宿主模型服务不受影响）' });
  }

  // ③ config：插件自有 duty* 可选字段（whale-scout duty* 先例；全部留空 = 不启用该级）
  const dutyBaseURL = trimNonEmpty(duty.dutyBaseURL);
  const dutyModel = trimNonEmpty(duty.dutyModel);
  if (!dutyBaseURL || !dutyModel) {
    levels.push({ level: 'config', ok: false, reason: '插件 config 未配置 dutyBaseURL/dutyModel（留空则不启用 config 级）' });
  } else {
    const apiKeyEnv = trimNonEmpty(duty.dutyApiKeyEnv) ?? '';
    // 审查#5：resolveApiKey 内部读凭证库可能抛（IO/编码），网关纪律=永不抛，这里就地收成不可用级
    let key: string;
    try {
      key = resolveApiKey(apiKeyEnv, process.env, opts.credentialsPath ?? DSH_CREDENTIALS_PATH);
    } catch (e) {
      levels.push({ level: 'config', ok: false, reason: `插件 config 的 key 读取失败（dutyApiKeyEnv=${apiKeyEnv}）` });
      return levels;
    }
    levels.push(key === null
      ? { level: 'config', ok: false, reason: `duty key 未配置（dutyApiKeyEnv=${apiKeyEnv}）` }
      : {
          level: 'config',
          ok: true,
          route: { provider: trimNonEmpty(duty.dutyProvider) ?? 'duty', model: dutyModel },
          conn: { baseURL: dutyBaseURL, api: trimNonEmpty(duty.dutyApi) ?? undefined, apiKeyEnv },
          key,
        });
  }
  return levels;
}

/**
 * LLM 通道网关。ctx 只用于服务 peek 与 llm inject 作用域；config 是插件 cordis 配置（duty* 可选字段）；
 * opts 仅测试隔离用（把 dsh 配置路径指到临时目录）。
 */
export function createLlmGateway(ctx: PluginContext, config?: LlmDutyConfig, opts: LlmGatewayOptions = {}): LlmGateway {
  const duty: LlmDutyConfig = {
    dutyProvider: config?.dutyProvider,
    dutyModel: config?.dutyModel,
    dutyBaseURL: config?.dutyBaseURL,
    dutyApiKeyEnv: config?.dutyApiKeyEnv,
    dutyApi: config?.dutyApi,
  };

  /** 指定级的一次执行（throws LlmUnavailable；空响应原样返回由调用方按各自语义处置）。 */
  async function executeLevel(lvl: ChainLevel, input: LlmGatewayInput, timeoutMs: number): Promise<string> {
    const route = lvl.route!;
    return lvl.level === 'host-service'
      ? await hostServiceComplete(ctx, peekLlm(ctx)!, route, input, timeoutMs)
      : await directComplete(route, lvl.conn!, lvl.key ?? null, input, timeoutMs);
  }

  async function generateText(input: LlmGatewayInput): Promise<GenerateTextResult> {
    const timeoutMs = input.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    if (llmDisabled()) {
      return { via: 'unavailable', degradation: ['switch-off: ARCHMAP_LLM=0——LLM 通道层整体关闭'] };
    }
    const levels = resolveChain(ctx, duty, opts);
    // 原因链按真实降级顺序单遍记录（0.1.0 P2 债清理：主菜B 原实现先静态收集全部不可用级、再单独一轮
    // 尝试可用级，会把「先试先败」的动态失败挤到链尾——如 ② direct 静态缺配置时 ① host-service 的
    // 动态失败反而排在 direct 之后，顺序失真）。单遍后：链序 = ①→②→③ 的真实尝试序。
    const degradation: string[] = [];
    for (const lvl of levels) {
      if (!lvl.ok) {
        degradation.push(`${lvl.level}: ${lvl.reason}`);
        continue;
      }
      const route = lvl.route!;
      try {
        const text = await executeLevel(lvl, input, timeoutMs);
        if (text.trim() !== '') return { text, provider: route.provider, model: route.model, via: lvl.level };
        degradation.push(`${lvl.level}: 空响应`);
      } catch (e) {
        const u = toUnavailable(e);
        degradation.push(`${lvl.level}: [${u.stage}] ${u.reason}`);
      }
    }
    return { via: 'unavailable', degradation };
  }

  async function generateTextVia(level: Exclude<LlmVia, 'unavailable'>, input: LlmGatewayInput): Promise<GenerateTextResult> {
    const timeoutMs = input.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    if (llmDisabled()) {
      return { via: 'unavailable', degradation: ['switch-off: ARCHMAP_LLM=0——LLM 通道层整体关闭'] };
    }
    const levels = resolveChain(ctx, duty, opts);
    const lvl = levels.find((l) => l.level === level);
    if (!lvl) {
      return { via: 'unavailable', degradation: [`${level}: 未知通道级`] };
    }
    if (!lvl.ok) {
      return { via: 'unavailable', degradation: [`${level}: ${lvl.reason ?? '该级不可用'}`] };
    }
    const route = lvl.route!;
    try {
      const text = await executeLevel(lvl, input, timeoutMs);
      if (text.trim() === '') return { via: 'unavailable', degradation: [`${level}: 空响应`] };
      return { text, provider: route.provider, model: route.model, via: lvl.level };
    } catch (e) {
      const u = toUnavailable(e);
      return { via: 'unavailable', degradation: [`${level}: [${u.stage}] ${u.reason}`] };
    }
  }

  function llmStatus(): LlmStatus {
    if (llmDisabled()) {
      return { enabled: false, via: 'unavailable', route: null, levels: [], reasons: ['ARCHMAP_LLM=0——LLM 通道层整体关闭'] };
    }
    const levels = resolveChain(ctx, duty, opts);
    const first = levels.find((l) => l.ok);
    return {
      enabled: true,
      via: first?.level ?? 'unavailable',
      route: first?.route ?? null,
      levels: levels.map(({ level, ok, reason, route }) => ({
        level,
        ok,
        ...(reason !== undefined ? { reason } : {}),
        ...(route !== undefined ? { route } : {}),
      })),
      reasons: levels.filter((l) => !l.ok && l.reason !== undefined).map((l) => `${l.level}: ${l.reason}`),
    };
  }

  return { generateText, generateTextVia, llmStatus };
}
