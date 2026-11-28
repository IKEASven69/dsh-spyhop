/**
 * dsh-spyhop host 半（PLAN D7 / P1）。
 *
 * 两条 prefix 路由：
 * - `/dsh-spyhop/app`：静态 ui 产物（全页 iframe 的页面）；其下 `/dsh-spyhop/app/api/*` 也是内核代理
 *   （dsh-hippo 单前缀结构的同款入口，与下一条走同一代码路径）；
 * - `/dsh-spyhop/api/*`：代理到本机 archmap 内核的 `/api/*`（PLAN D7；ui 在 /dsh-spyhop/app/ 下用这条）。
 * 全部过鉴权门（有 connection 服务走官方 admit）。注册期只做注册：web 目录与内核地址一律惰性到首个请求
 * （dsh-hippo src/index.ts:292-318 的教训：注册期抛错会炸掉整个 effect 块）。
 * 零 `@deepseek-ai/*` 运行时 import（LLM 通道层 src/llm.ts 为例外结构：惰性动态 import + 解析失败降级，
 * 宿主包类型面只有 import type，构建期擦除）；不注册 agent 工具 / 斜杠命令（M1 范围）。
 * 内核获取链（2026-11-21 拍板「装上就能用」）：服务启动时复用健康外部内核（现状行为不变，绝不杀外部内核）；
 * 无外部内核且 win32 兜底拉起 vendor/archmapd.exe（端口进程内持有，宿主不写 config.json），生命周期跟随本服务；
 * 非 win32 不拉起，提示文案随代理错误上页面。ARCHMAP_KERNEL_SPAWN=0 关闭兜底拉起（回到任何情况下不 spawn）。
 * LLM 通道层 + 生成编排（0.1.0 主菜B / P2 切片2，需求正典 F1 插件侧）：createLlmGateway 交付
 * generateText / llmStatus（三级降级链 + ARCHMAP_LLM=0 总开关）；src/orchestrate.ts 在既有 API prefix
 * 内拦宿主自有编排路由 `POST /dsh-spyhop/api/generate/produce`——拉内核 generate/seed → 组装 prompt →
 * 单次 LLM 生成 → JSON 容错解析 → 逐条校验 → 内核 inbox/submit kind=generate（候选全量进收件箱，
 * AI 绝不直写库）。ARCHMAP_LLM=0 / 降级链全败 → 503 明确不可用态（llm_off / llm_unavailable）。
 * 0.2.0 P8 第二意见：同层拦 `POST /dsh-spyhop/api/review/produce`（src/review.ts）——换个模型
 * 给待验收任务的改动提参考意见（同意/顾虑/建议三段），候选经 inbox/submit kind=review 进收件箱，
 * 卡上标注「模型复核参考·不是验收依据」（绝不参与验收判定）。交叉复核对标补强（只加）：复核
 * 材料多带验收条目/经办/计划实际功能/改动文件等可选键，意见卡带「意见基于当时的材料」事实面。
 */
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BodyTooLarge, admitRequest, readBody, sendError, sendJson, splitUrl } from './http.ts';
import { KernelProxyError, acquireKernel, createKernelClient, discoverKernel, type KernelClient } from './kernel.ts';
import { createLlmGateway, type LlmGateway, type LlmStatus } from './llm.ts';
import { GENERATE_PRODUCE_KERNEL_PATH, OrchestrateHttpError, orchestrateGenerate } from './orchestrate.ts';
import { REVIEW_PRODUCE_KERNEL_PATH, normalizeReviewContent, orchestrateReview, type ReviewContent } from './review.ts';
import { serveStatic } from './static.ts';
import type { HostScope, LlmDutyConfig, PluginContext } from './types.ts';

export const name = 'dsh-spyhop';
export const APP_PREFIX = '/dsh-spyhop/app';
export const API_PREFIX = '/dsh-spyhop/api';
/** app 前缀下的同一代理（dsh-hippo 单前缀结构 `/<插件>/app/api/*` 的同款入口），与 API_PREFIX 走同一代码路径。 */
export const APP_API_PREFIX = `${APP_PREFIX}/api`;
/** 与内核 HTTP 层 body 上限一致（docs/api-contract.md §1）。 */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** 宿主自有 LLM 状态端点（P8 桌面批：设置页「LLM 状态」的 dsh 轨数据源——链走到哪级与逐级原因，
 *  零 LLM I/O 只读本地配置）。宿主自有路径同 produce 路由的协调点口径：内核将来若新增同名端点须先协调。 */
export const LLM_STATUS_KERNEL_PATH = '/api/generate/llmstatus';

/** 事件推送流（0.2.0 P6，契约 §事件推送）：text/event-stream 长连接——走流式转发（逐块透传
 *  不缓冲），客户端断开即收上游连接。 */
export const EVENT_STREAM_KERNEL_PATH = '/api/events/stream';

/**
 * 插件配置（cordis.patch.yml 的 config）。M1 无配置项，内核地址走 D7 发现顺序；0.1.0 主菜B 起 LLM
 * 通道层只加可选 duty* 字段（LlmDutyConfig，whale-scout duty* 先例），全部留空 = 不启用 ③ config 级。
 */
export interface Config extends LlmDutyConfig {}

export {
  BUNDLED_KERNEL_WINDOWS_ONLY_HINT,
  DEFAULT_KERNEL_PORT,
  DEFAULT_KERNEL_URL,
  DEFAULT_MAX_RESPONSE_BYTES,
  IDLE_SOCKET_MS,
  acquireKernel,
  configPath,
  discoverKernel,
  normalizeKernelUrl,
  pickFreePort,
  portAvailable,
  probeKernelHealth,
  createKernelClient,
} from './kernel.ts';
export { injectDemoScript, resolveStatic } from './static.ts';
// 生成编排层（0.1.0 P2 切片2）：宿主自有编排路由 + 纯函数面（prompt 组装 / JSON 容错解析 / 逐条校验）。
export {
  GENERATE_PRODUCE_KERNEL_PATH,
  OrchestrateHttpError,
  buildGeneratePrompt,
  buildGenerateSystem,
  orchestrateGenerate,
  parseLlmJson,
  validateGenerateDraft,
} from './orchestrate.ts';
export type {
  DraftEdge,
  DraftFeature,
  DraftValidation,
  GenerateDraft,
  OrchestrateDeps,
  OrchestrateInput,
  OrchestrateOk,
  ParseOutcome,
  SeedPayload,
  SeedTreeEntry,
} from './orchestrate.ts';

// 第二意见编排层（0.2.0 P8）：宿主自有编排路由 + 纯函数面（异通道选择 / prompt 组装 / 三段抽取）。
// 交叉复核对标补强（只加）：内容包多带验收条目/经办/计划实际功能/改动文件等可选键，
// reviewBasisOf 把「意见基于当时的材料」事实面随候选落进收件箱。
export {
  REVIEW_BUSY_MSG,
  REVIEW_NOTICE,
  REVIEW_PRODUCE_KERNEL_PATH,
  REVIEW_SINGLE_MSG,
  buildReviewPrompt,
  buildReviewSystem,
  normalizeReviewContent,
  orchestrateReview,
  pickReviewChannel,
  reviewBasisOf,
  validateReviewDraft,
} from './review.ts';
export type {
  ReviewBasis,
  ReviewChannelChoice,
  ReviewContent,
  ReviewCriterion,
  ReviewDeps,
  ReviewDraft,
  ReviewInput,
  ReviewOk,
} from './review.ts';

// LLM 通道层（0.1.0 主菜B）：宿主模型接入 + 三级降级链 + ARCHMAP_LLM=0 开关；生成编排后续接线。
export {
  DEFAULT_LLM_TIMEOUT_MS,
  LlmUnavailable,
  createLlmGateway,
  readDefaultModelFromSettings,
  readProviderConnection,
  resolveApiKey,
} from './llm.ts';
export type {
  GenerateTextResult,
  LlmGateway,
  LlmGatewayInput,
  LlmGatewayOptions,
  LlmLevelStatus,
  LlmRoute,
  LlmStage,
  LlmStatus,
  LlmVia,
} from './llm.ts';
export type { DefaultModelSelection, LlmDutyConfig } from './types.ts';

/** 插件包根：lib/index.js 的上一级（link: 安装与 npm 安装都成立）。 */
export function pluginRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

/**
 * demo 种子仓解析（P8 桌面批收尾 P7 注入位）：① `ARCHMAP_DEMO_PROJECT` 环境变量（e2e 与部署侧
 * 显式指路）；② link:/仓内布局推导（pluginRoot/../.. = archmap 仓根 → demo/whale-notes）。
 * 判据 = 目录下有 `.archmap/features.json`（种子仓标记）。两处都没有 = null（不注入，
 * ui 白话提示兜底——绝不硬造路径）。npm 安装（独立成仓）没有仓内 demo，如实 null。
 */
export function resolveDemoProjectPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.ARCHMAP_DEMO_PROJECT,
    join(pluginRoot(), '..', '..', 'demo', 'whale-notes'),
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '' && existsSync(join(c.trim(), '.archmap', 'features.json'))) {
      return c.trim();
    }
  }
  return null;
}

/** 最近一次服务自拉起的内置内核 pid（诊断 / 自测用；服务停止或内核退出后为 null）。 */
let latestBundledPid: number | null = null;
export function spawnedKernelPid(): number | null {
  return latestBundledPid;
}

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * `<prefix>/<rest>` → 内核路径 `/api/<rest>`，按 URL 规则规范化（`..`、`%2e%2e` 都会被折叠）后
 * 仍须落在 `/api` 之下，否则返回 null——代理只转发内核的 /api 面。
 */
export function kernelPath(pathname: string, prefix: string = API_PREFIX): string | null {
  let u: URL;
  try {
    u = new URL(`/api${pathname.slice(prefix.length)}`, 'http://kernel.invalid');
  } catch {
    return null;
  }
  return u.pathname === '/api' || u.pathname.startsWith('/api/') ? u.pathname : null;
}

function handleApp(host: HostScope, kernel: KernelClient, gateway: LlmGateway, request: IncomingMessage, response: ServerResponse): void {
  const { pathname, search } = splitUrl(request.url);
  if (underPrefix(pathname, APP_API_PREFIX)) {
    runApi(host, kernel, gateway, request, response, APP_API_PREFIX);
    return;
  }
  if (!admitRequest(host, request, response)) return;
  if (!underPrefix(pathname, APP_PREFIX)) {
    sendError(response, 404, 'not_found', `未知路径：${pathname}`);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendError(response, 405, 'method_not_allowed', `${APP_PREFIX} 只接受 GET/HEAD`);
    return;
  }
  if (pathname === APP_PREFIX) {
    // ui 产物用相对路径（vite base './'）：必须落在带斜杠的目录地址上，资源才解析到 /dsh-spyhop/app/assets/…
    response.writeHead(301, { location: `${APP_PREFIX}/${search}`, 'cache-control': 'no-store' });
    response.end();
    return;
  }
  void serveStatic(request, response, join(pluginRoot(), 'web'), pathname.slice(APP_PREFIX.length), resolveDemoProjectPath()).catch((e: unknown) => {
    console.error(`[dsh-spyhop] 静态资源未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    if (!response.headersSent) sendError(response, 500, 'internal', '页面资源读取失败：请刷新重试；若反复出现，请把 dsh 服务端日志带给维护者。');
  });
}

/**
 * 生成编排请求体：`{project, timeoutMs?}`。timeoutMs 供编排把时限传给 LLM 通道层（测试与小仓可调短）。
 */
interface GenerateProduceBody {
  project: string;
  timeoutMs?: number;
}

function parseGenerateProduceBody(body: Buffer | undefined): GenerateProduceBody {
  let data: unknown;
  try {
    data = JSON.parse((body ?? Buffer.alloc(0)).toString('utf8')) as unknown;
  } catch {
    throw new OrchestrateHttpError(400, 'bad_json', '生成编排请求体不是合法 JSON');
  }
  const rec = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const project = typeof rec.project === 'string' ? rec.project.trim() : '';
  if (project === '') {
    throw new OrchestrateHttpError(400, 'bad_param', '缺少 project：生成编排需要指明要生成功能图的项目路径');
  }
  const t = rec.timeoutMs;
  return {
    project,
    ...(typeof t === 'number' && Number.isFinite(t) && t > 0 ? { timeoutMs: t } : {}),
  };
}

/** 编排路由：成功回 200 结果体；OrchestrateHttpError / 内核代理错误各自按语义转契约错误体；
 *  未知异常兜底中文错误体（细节只进服务端日志，绝不把英文内部术语裸到页面——2026-11-23 实机验收修复）。 */
async function handleGenerateProduce(
  kernel: KernelClient,
  gateway: LlmGateway,
  body: Buffer | undefined,
  response: ServerResponse,
): Promise<void> {
  try {
    const input = parseGenerateProduceBody(body);
    const result = await orchestrateGenerate({ kernel, gateway }, input);
    sendJson(response, 200, result);
  } catch (e) {
    if (e instanceof OrchestrateHttpError) {
      sendJson(response, e.status, { error: { code: e.code, message: e.message }, ...(e.body ?? {}) });
    } else if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 生成编排未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      sendError(response, 500, 'internal', '生成编排遇到内部错误：请重试一次；若反复出现，请把 dsh 服务端日志带给维护者。');
    }
  }
}

/**
 * 第二意见请求体：`{project, task, content, timeoutMs?}`。content 是 UI 装配的内容包
 *（任务正文 + 证据清单 + 改动摘要，src/review.ts 归一）；宽松解析不因半截形态崩掉。
 */
interface ReviewProduceBody {
  project: string;
  task: string;
  content: ReviewContent;
  timeoutMs?: number;
}

function parseReviewProduceBody(body: Buffer | undefined): ReviewProduceBody {
  let data: unknown;
  try {
    data = JSON.parse((body ?? Buffer.alloc(0)).toString('utf8')) as unknown;
  } catch {
    throw new OrchestrateHttpError(400, 'bad_json', '第二意见请求体不是合法 JSON');
  }
  const rec = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const project = typeof rec.project === 'string' ? rec.project.trim() : '';
  if (project === '') {
    throw new OrchestrateHttpError(400, 'bad_param', '缺少 project：第二意见需要指明任务所在的项目路径');
  }
  const task = typeof rec.task === 'string' ? rec.task.trim() : '';
  if (task === '') {
    throw new OrchestrateHttpError(400, 'bad_param', '缺少 task：第二意见需要指明是哪张工单的改动');
  }
  const t = rec.timeoutMs;
  return {
    project,
    task,
    content: normalizeReviewContent(rec.content),
    ...(typeof t === 'number' && Number.isFinite(t) && t > 0 ? { timeoutMs: t } : {}),
  };
}

/** 第二意见编排路由（与 handleGenerateProduce 同一套错误语义与兜底纪律）。 */
async function handleReviewProduce(
  kernel: KernelClient,
  gateway: LlmGateway,
  body: Buffer | undefined,
  response: ServerResponse,
): Promise<void> {
  try {
    const input = parseReviewProduceBody(body);
    const result = await orchestrateReview({ kernel, gateway }, input);
    sendJson(response, 200, result);
  } catch (e) {
    if (e instanceof OrchestrateHttpError) {
      sendJson(response, e.status, { error: { code: e.code, message: e.message }, ...(e.body ?? {}) });
    } else if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 第二意见编排未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      sendError(response, 500, 'internal', '第二意见遇到内部错误：请重试一次；若反复出现，请把 dsh 服务端日志带给维护者。');
    }
  }
}

/**
 * LLM 状态端点（P8 设置页数据源；2026-11-23 实机验收修复结构化不可用态）：
 * 通道可用 → 200 + LlmStatus（行为不变）；不可用 → 503 + 结构化体：契约错误包（code + 中文 message）
 * 与完整链状态（via/levels/reasons）并存——设置页解析链面、生成面板认 code。覆盖 ①宿主模型服务缺失
 * 与 ④降级链全败（via=unavailable，llm_unavailable）、③ARCHMAP_LLM=0（llm_off）；②适配器缺失是生成
 * 时动态失败，由 produce 侧 503 llm_unavailable 带原因链透出（llmStatus 零 LLM I/O 不探测适配器）。
 * 未知异常兜底中文错误体，细节只进服务端日志。
 */
/**
 * 事件推送流转发（0.2.0 P6）：内核的 text/event-stream 逐块透传给浏览器（不缓冲）；
 * 契约错误体（定长 JSON）按普通响应原样转交；客户端断开即收上游连接（不留挂流）。
 */
async function handleEventStream(
  kernel: KernelClient,
  response: ServerResponse,
  path: string,
): Promise<void> {
  let up;
  try {
    up = await kernel.forwardStream({ method: 'GET', path });
  } catch (e) {
    if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 事件流代理未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      sendError(response, 500, 'internal', '事件推送连接失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。');
    }
    return;
  }
  if (up.status >= 400) {
    const chunks: Buffer[] = [];
    for await (const c of up.stream) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    response.writeHead(up.status, {
      'content-type': up.contentType,
      'content-length': String(body.length),
      'cache-control': 'no-store',
    });
    response.end(body);
    return;
  }
  response.writeHead(up.status, { 'content-type': up.contentType, 'cache-control': 'no-store' });
  up.stream.on('error', () => response.end());
  response.on('close', () => up.stream.destroy());
  up.stream.pipe(response);
}

function handleLlmStatus(gateway: LlmGateway, response: ServerResponse): void {
  let status: LlmStatus;
  try {
    status = gateway.llmStatus();
  } catch (e) {
    console.error(`[dsh-spyhop] llmstatus 未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    sendError(response, 500, 'internal', '生成通道状态读取失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。');
    return;
  }
  if (!status.enabled) {
    sendJson(response, 503, {
      error: { code: 'llm_off', message: '生成通道已关闭：本次启动停用了全部 AI 生成路径（画布与档案等其余功能不受影响）。' },
      ...status,
    });
    return;
  }
  if (status.via === 'unavailable') {
    sendJson(response, 503, {
      error: { code: 'llm_unavailable', message: '生成通道当前不可用：尚无可用模型服务，请在设置中配置模型后重试（画布与档案等其余功能不受影响）。' },
      ...status,
    });
    return;
  }
  sendJson(response, 200, status);
}

async function handleApi(
  host: HostScope,
  kernel: KernelClient,
  gateway: LlmGateway,
  request: IncomingMessage,
  response: ServerResponse,
  prefix: string,
): Promise<void> {
  if (!admitRequest(host, request, response)) return;
  const { pathname, search } = splitUrl(request.url);
  const kpath = underPrefix(pathname, prefix) ? kernelPath(pathname, prefix) : null;
  if (!kpath) {
    sendError(response, 404, 'not_found', `未知路径：${pathname}`);
    return;
  }
  const method = request.method;
  if (method !== 'GET' && method !== 'POST') {
    sendError(response, 405, 'method_not_allowed', `${API_PREFIX} 只代理 GET/POST`);
    return;
  }
  let body: Buffer | undefined;
  if (method === 'POST') {
    try {
      body = await readBody(request, MAX_BODY_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) sendError(response, 413, 'payload_too_large', e.message);
      else sendError(response, 400, 'bad_request', `读取请求体失败：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
  }
  // 宿主自有编排路由（代理转发前拦截；与代理路由同层，路径设计见 orchestrate.ts 文件头）。
  // GET /api/generate/seed 等其余 generate 面路径不受影响，照走内核代理。
  if (method === 'POST' && kpath === GENERATE_PRODUCE_KERNEL_PATH) {
    await handleGenerateProduce(kernel, gateway, body, response);
    return;
  }
  // 宿主自有「第二意见」编排路由（0.2.0 P8，路径设计见 review.ts 文件头）：换一个模型给
  // 待验收任务的改动提参考意见，候选经 inbox/submit kind=review 进收件箱。
  if (method === 'POST' && kpath === REVIEW_PRODUCE_KERNEL_PATH) {
    await handleReviewProduce(kernel, gateway, body, response);
    return;
  }
  // 宿主自有 LLM 状态端点（P8）：设置页「LLM 状态」读取链走到哪级（零 LLM I/O，只读本地配置）；
  // 不可用态走 503 结构化体（handleLlmStatus，2026-11-23 实机验收修复）。
  if (method === 'GET' && kpath === LLM_STATUS_KERNEL_PATH) {
    handleLlmStatus(gateway, response);
    return;
  }
  // 事件推送流（0.2.0 P6）：text/event-stream 长连接——流式转发（逐块透传不缓冲）。
  if (method === 'GET' && kpath === EVENT_STREAM_KERNEL_PATH) {
    await handleEventStream(kernel, response, `${kpath}${search}`);
    return;
  }
  const ct = request.headers['content-type'];
  try {
    const res = await kernel.forward({
      method,
      path: `${kpath}${search}`,
      body,
      contentType: typeof ct === 'string' ? ct : undefined,
    });
    response.writeHead(res.status, {
      'content-type': res.contentType,
      'content-length': String(res.body.length),
      'cache-control': 'no-store',
    });
    response.end(res.body);
  } catch (e) {
    if (e instanceof KernelProxyError) sendError(response, e.status, e.code, e.message);
    else {
      console.error(`[dsh-spyhop] 代理未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      sendError(response, 500, 'internal', '代理内核请求失败：本机鲸瞰服务可能没有在运行，请重试；若反复出现，请把 dsh 服务端日志带给维护者。');
    }
  }
}

function runApi(host: HostScope, kernel: KernelClient, gateway: LlmGateway, request: IncomingMessage, response: ServerResponse, prefix: string): void {
  handleApi(host, kernel, gateway, request, response, prefix).catch((e: unknown) => {
    console.error(`[dsh-spyhop] api 路由未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    if (!response.headersSent) sendError(response, 500, 'internal', '页面请求处理失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。');
  });
}

export function apply(ctx: PluginContext, config?: Config): void {
  ctx.inject(['webServer'], (host) => {
    host.effect(() => {
      // LLM 通道网关（0.1.0 主菜B 通道层 + P2 切片2 编排路由共用）：config 的 duty* 可选字段进 ③ config 级。
      // settingsPath/credentialsPath 支持环境变量改指（ARCHMAP_DSH_SETTINGS / ARCHMAP_DSH_CREDENTIALS，
      // selftest 隔离钩子——绝不读真实 ~/.dsh；生产缺省仍是 ~/.dsh/settings.yaml 与 ~/.dsh/.credentials.yaml）。
      const gateway = createLlmGateway(ctx, config, {
        ...(process.env.ARCHMAP_DSH_SETTINGS ? { settingsPath: process.env.ARCHMAP_DSH_SETTINGS } : {}),
        ...(process.env.ARCHMAP_DSH_CREDENTIALS ? { credentialsPath: process.env.ARCHMAP_DSH_CREDENTIALS } : {}),
      });
      // 内核获取链（装上就能用，2026-11-21 拍板）：服务启动时 ① 按 D7 顺序探得健康外部内核 → 复用（现状行为
      // 不变，绝不杀外部内核）；② 无外部内核且 win32 → 兜底拉起 vendor/archmapd.exe（端口进程内持有，宿主
      // 不写 config.json）；③ 非 win32 → 不拉起，提示文案经代理错误上页面。ARCHMAP_KERNEL_SPAWN=0 关闭兜底。
      let bundled: { url: string; child: ChildProcess } | null = null;
      let noneNote: string | null = null;
      let disposed = false;
      const log = (line: string, level: 'info' | 'error' = 'info'): void =>
        (level === 'error' ? console.error : console.log)(`[dsh-spyhop] ${line}`);
      const chain = acquireKernel(process.env, {
        vendorExe: join(pluginRoot(), 'vendor', 'archmapd.exe'),
        spawnDisabled: process.env.ARCHMAP_KERNEL_SPAWN === '0',
        log,
      })
        .then((r) => {
          if (disposed) {
            if (r.kind === 'bundled') r.child.kill();
            return;
          }
          if (r.kind === 'bundled') {
            bundled = { url: r.url, child: r.child };
            latestBundledPid = r.child.pid ?? null;
            r.child.once('exit', () => {
              if (bundled?.child === r.child) {
                bundled = null;
                latestBundledPid = null;
                noneNote = '插件内置内核进程已退出——请重启 dsh、启动鲸瞰工作台桌面版，或设置 ARCHMAP_KERNEL_URL 连接远程内核。';
                log('插件内置内核进程已退出。', 'error');
              }
            });
          } else if (r.kind === 'none') {
            noneNote = r.note;
          }
        })
        .catch((e: unknown) => {
          log(`内核获取链异常：${e instanceof Error ? e.message : String(e)}`, 'error');
        });
      // 内核客户端：自拉起内核就绪前的请求等待获取链（链内部自带超时与如实报错）；就绪后自拉起地址钉在
      // 进程内（不随 config.json 变化）；外部内核仍走 D7 动态发现（含 KernelDown 重读重试，现状不变）。
      const kernel = createKernelClient({
        discover: () => {
          if (bundled) return { url: bundled.url, source: 'bundled', notes: [] };
          const base = discoverKernel(process.env);
          return noneNote ? { ...base, notes: [...base.notes, noneNote] } : base;
        },
        waitReady: () => chain,
      });
      const disposers = [
        host.webServer.register({
          kind: 'prefix',
          path: APP_PREFIX,
          handler: (request, response) => {
            try {
              handleApp(host, kernel, gateway, request, response);
            } catch (e) {
              console.error(`[dsh-spyhop] ui 路由未知异常：${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
              if (!response.headersSent) sendError(response, 500, 'internal', '页面请求处理失败：请刷新重试；若反复出现，请把 dsh 服务端日志带给维护者。');
            }
          },
        }),
        host.webServer.register({
          kind: 'prefix',
          path: API_PREFIX,
          handler: (request, response) => runApi(host, kernel, gateway, request, response, API_PREFIX),
        }),
      ];
      return () => {
        disposed = true;
        for (const d of disposers) d();
        kernel.close();
        // 只杀自己拉起的子进程；外部内核（复用/发现的）绝不碰。
        if (bundled) {
          bundled.child.kill();
          bundled = null;
        }
        latestBundledPid = null;
      };
    }, 'dsh-spyhop: http routes');
  });
}
