/**
 * 「生成功能图」路由 seam（0.1.0 主菜 F1，画布翻转切片）：功能流程的第一稿由 LLM 编排生成
 * （REQUIREMENTS N5「一切第一稿由 agent/LLM 生成，用户只纠正验收」）。内核是确定性零模型参与
 * （架构红线），LLM 编排在壳侧（dsh 插件 host 半 / 桌面壳侧）——UI 侧只定义这条路由的形状：
 *
 * - `GenerateRoute`：`project → 进度回调 + AbortSignal → 生成结果（功能数/流程边数）`。
 *   实现方负责调 LLM、把候选送进收件箱（kind=generate，AI 不直写库）、经内核写端点落库；
 *   UI 侧完成/失败/取消后的画面刷新与纠正引导（app.ts）。
 * - 通道发现（resolveGenerateRoute 三通道）：① 宿主在创建应用前把路由挂到 `window.__spyhopGenerateRoute`
 *   （dsh 客户端半 / 桌面壳前端接线）；② createApp 经 options 注入（单测/实验通道，优先级最高）；
 *   ③ 0.1.0 P2 切片2 起的内置通道：页面由 dsh-spyhop host 半提供（地址在 /dsh-spyhop/app/ 下）时，
 *   直连宿主自有编排路由 `POST api/generate/produce`（与代理路由同层的 host 半端点——拉内核 seed、
 *   调 LLM、候选全量送收件箱）。三处都没有 = 通道未接线：按钮点击后 UI 如实提示，绝不假装生成成功。
 * - `AbortSignal` 是取消的唯一通路：实现方必须响应 abort（自身收尾并让 promise 以
 *   AbortError 拒绝）；UI 侧取消按钮只负责 abort 与画面收敛。
 */

/** 进度上报（0-100 的整数 + 一句白话进度说明；实现方自行分档上报）。 */
export interface GenerateProgress {
  pct: number;
  note: string;
}

/** 生成结果：候选计数 + 编排附加信息。0.1.0 P2 切片2 起：编排路由把候选全量送进收件箱（AI 绝不
 *  直写库），features/flowEdges 语义 = 进收件箱待纠正的候选数量（纠正引导看收件箱）；附加字段
 *  （收件箱候选 id / LLM 通道 / 降级原因链 / 解析失败标记）为只加不改名的可选扩展。 */
export interface GenerateOutcome {
  features: number;
  flowEdges: number;
  /** 收件箱候选指纹（如 generate:1；路由实现方可给）。 */
  candidateId?: string;
  /** LLM 走的是哪级通道（host-service / direct / config；实现方自报）。 */
  via?: string;
  /** 静态被跳过的降级级原因链（主菜B llmStatus 口径原样透传）。 */
  degradation?: string[];
  /** true = AI 返回解析不出 JSON，原始文本已附进收件箱候选（绝不静默丢弃）。 */
  parseFailed?: boolean;
  parseError?: string;
}

export interface GenerateRouteOptions {
  signal: AbortSignal;
  onProgress(p: GenerateProgress): void;
}

export type GenerateRoute = (project: string, opts: GenerateRouteOptions) => Promise<GenerateOutcome>;

declare global {
  interface Window {
    /** 壳侧注入的生成路由（dsh 插件 host 半 / 桌面壳前端接线）；缺省 = 走后续通道发现。 */
    __spyhopGenerateRoute?: GenerateRoute;
  }
}

// ---------------------------------------------------------------- ③ 内置通道：宿主自有编排路由（P2 切片2）

/** dsh-spyhop host 半提供页面的地址前缀（host 半静态 ui 挂在 /dsh-spyhop/app/，编排路由与代理同层）。 */
export const PLUGIN_APP_PATH_PREFIX = '/dsh-spyhop/app/';
/** 编排路由地址（相对页面；host 半在代理转发前拦截 POST，见 apps/dsh-plugin/src/orchestrate.ts）。 */
export const PLUGIN_GENERATE_ENDPOINT = 'api/generate/produce';

function winHref(win: Window | null): string | null {
  try {
    const h = (win as { location?: { href?: unknown } } | null)?.location?.href;
    return typeof h === 'string' && h !== '' ? h : null;
  } catch {
    return null;
  }
}

/** 页面是否由 dsh-spyhop host 半提供（地址在 /dsh-spyhop/app/ 下）：是则可用内置编排通道。 */
export function isPluginServedApp(win: Window | null): boolean {
  const href = winHref(win);
  if (href === null) return false;
  try {
    return new URL(href).pathname.startsWith(PLUGIN_APP_PATH_PREFIX);
  } catch {
    return false;
  }
}

function outcomeFromOrchestrate(data: unknown): GenerateOutcome {
  const rec = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const degradation = Array.isArray(rec.degradation)
    ? rec.degradation.filter((s): s is string => typeof s === 'string' && s.includes(':'))
    : undefined;
  return {
    features: num(rec.features),
    flowEdges: num(rec.flowEdges),
    ...(typeof rec.candidateId === 'string' ? { candidateId: rec.candidateId } : {}),
    ...(typeof rec.via === 'string' ? { via: rec.via } : {}),
    ...(degradation !== undefined && degradation.length > 0 ? { degradation } : {}),
    ...(rec.parseFailed === true ? { parseFailed: true } : {}),
    ...(typeof rec.parseError === 'string' ? { parseError: rec.parseError } : {}),
  };
}

/**
 * 内置编排通道实现：POST 宿主编排路由（同源，单次请求承载全流程），进度按阶段上报，
 * abort 直接透传给 fetch（实现方义务：以 AbortError 拒绝）；错误把宿主契约错误体的白话
 * message 原样抛出（如 ARCHMAP_LLM=0 →「LLM 通道已关闭…」），不做二次包装掩盖。
 */
export function pluginGenerateRoute(): GenerateRoute {
  return async (project, opts) => {
    opts.onProgress({ pct: 5, note: '正在读取项目结构与现有档案（生成输入包）…' });
    let resp: Response;
    try {
      resp = await fetch(PLUGIN_GENERATE_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project }),
        signal: opts.signal,
      });
    } catch (e) {
      if (isAbortError(e)) throw e;
      throw new Error('生成编排请求发不出去（生成通道服务不可达，请确认 dsh 服务在运行）。');
    }
    opts.onProgress({ pct: 55, note: 'AI 正在起草功能与流程（第一稿），这一步通常要几十秒…' });
    const data: unknown = await resp.json().catch(() => null);
    if (!resp.ok) {
      const err = typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>).error
        : undefined;
      const errRec = typeof err === 'object' && err !== null && !Array.isArray(err) ? (err as Record<string, unknown>) : null;
      const code = errRec && typeof errRec.code === 'string' ? errRec.code : '';
      const message = errRec && typeof errRec.message === 'string' && errRec.message !== ''
        ? errRec.message
        : `生成编排请求失败（HTTP ${resp.status}）`;
      throw Object.assign(new Error(message), { code: code || 'generate_failed' });
    }
    const rec = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
    if (!rec || rec.ok !== true) throw new Error('生成编排响应不是约定的形状（缺 ok:true）。');
    return outcomeFromOrchestrate(rec);
  };
}

/** 路由解析顺序：显式注入（options）优先，其次宿主挂到 window 的路由，再次内置编排通道（host 半同源）；都没有 = null（未接线）。 */
export function resolveGenerateRoute(win: Window | null, injected?: GenerateRoute): GenerateRoute | null {
  if (injected) return injected;
  if (win?.__spyhopGenerateRoute) return win.__spyhopGenerateRoute;
  if (isPluginServedApp(win)) return pluginGenerateRoute();
  return null;
}

// ---------------------------------------------------------------- 结果条文案（via / 降级路径白话化）

const VIA_LABEL: Record<string, string> = {
  'host-service': '宿主模型服务',
  direct: '直连模型',
  config: '插件专属配置',
  unavailable: '不可用',
};

function viaLabel(v: string): string {
  return VIA_LABEL[v] ?? v;
}

/**
 * 生成结果条的通道描述：`（通道：插件专属配置；降级路径：宿主模型服务 → 直连模型）`。
 * via 缺省且无降级链 = 空串（通道未上报就不显示，如单测注入的假路由）。降级链取每条原因的级前缀，
 * 去重保序（链 = 静态被跳过的级，主菜B llmStatus 口径）。
 */
export function describeGenerateChannel(outcome: GenerateOutcome): string {
  const via = typeof outcome.via === 'string' && outcome.via !== '' ? viaLabel(outcome.via) : '';
  const chain: string[] = [];
  for (const d of outcome.degradation ?? []) {
    const i = d.indexOf(':');
    const level = i > 0 ? d.slice(0, i) : '';
    if (level === '') continue;
    const label = viaLabel(level);
    if (!chain.includes(label)) chain.push(label);
  }
  if (via === '' && chain.length === 0) return '';
  const parts: string[] = [];
  if (via !== '') parts.push(`通道：${via}`);
  if (chain.length > 0) parts.push(`降级路径：${chain.join(' → ')}`);
  return `（${parts.join('；')}）`;
}

/** 路由实现方的 abort 异常识别：契约规定实现方在取消时以 `AbortError` 名拒绝。 */
export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

// ---------------------------------------------------------------- 不可用终态识别（2026-11-23 实机验收修复）

/** 生成通道不可用的契约错误码（host 半 503 结构化体；llm_off = 启动开关关闭态，同属不可用终态）。 */
export const GENERATE_UNAVAILABLE_CODES: readonly string[] = ['llm_unavailable', 'llm_off'];

/**
 * 该异常是否为「生成通道不可用」终态（路由实现方按宿主契约错误体抛出 code）。
 * UI 据此给中文不可用终态面板（一句话 + 去设置/重试/关闭 + 指路提示行），不再把实现细节当错误文案直出。
 */
export function isGenerateUnavailable(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && GENERATE_UNAVAILABLE_CODES.includes(code);
}
