/**
 * 宿主服务的最小结构类型（本插件零 `@deepseek-ai/*` **运行时** import：PLAN D7 / BASELINE 附1c，
 * 避免 host 半裸 import 宿主包导致整树不激活的事故；0.1.0 主菜B 起 LLM 通道层允许
 * `import type` 类型面引用与惰性动态 import——运行时不变量由 selftest 对 lib/index.js 守卫）。
 * 字段取自参考插件 dsh-hippo 的用法与 @deepseek-ai/dsh-llm 0.2.2-rc.2 的 .d.ts 实读。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LlmRuntime } from '@deepseek-ai/dsh-llm';

export type RouteHandler = (request: IncomingMessage, response: ServerResponse) => void;

export interface RouteDef {
  kind: 'prefix' | 'exact';
  path: string;
  handler: RouteHandler;
}

export interface WebServerService {
  /** 返回注销函数；同 (kind, path) 重复注册宿主会抛错（BASELINE 附1c）。 */
  register(route: RouteDef): () => void;
}

/** dsh 浏览器会话鉴权面（dsh-client-connection 的 HostConnectionHandle 结构子集）。 */
export interface ConnectionAuth {
  admit(request: { headers: IncomingMessage['headers'] }): { peer: unknown } | { rejection: 401 | 403 };
}

/**
 * dsh 默认模型选择（@deepseek-ai/dsh-agent-default-model 的 AgentDefaultModelConfig.currentSelection()
 * 返回的 ModelSelection 结构子集：provider/model 必有，reasoningEffort 缺省跟随 provider 默认）。
 */
export interface DefaultModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/**
 * 插件自有 LLM 配置（cordis config 的可选字段；0.1.0 主菜B 加入，host config 原为空 Record 只加不改。
 * whale-scout index.js:474-478 duty* 先例；全部留空 = 不启用 LLM 通道层 ③ config 级）。
 */
export interface LlmDutyConfig {
  dutyProvider?: string;
  dutyModel?: string;
  dutyBaseURL?: string;
  dutyApiKeyEnv?: string;
  /** 协议名（anthropic-messages / anthropic → /v1/messages；其余值 → openai 兼容 /chat/completions）。 */
  dutyApi?: string;
}

/** `ctx.inject(['webServer'], scope => …)` 给出的作用域（cordis 把 ctx 本体传给回调）。 */
export interface HostScope {
  webServer: WebServerService;
  get(name: string): unknown;
  effect(fn: () => (() => void) | void, label?: string): unknown;
  /** dsh 宿主 llm 服务（@deepseek-ai/dsh-llm LlmRuntime；服务缺席时 cordis 场景下为 undefined）。 */
  llm?: LlmRuntime;
}

export interface PluginContext {
  inject(names: string[], callback: (scope: HostScope) => unknown): unknown;
  /**
   * dsh 宿主 llm 服务（属性 peek 判可用——cordis 的 ctx.inject 缺服务时回调永不执行、fiber 永不落地，
   * 故读面先 peek、流式生成可用后才 inject 进作用域；缺席 = undefined）。
   */
  llm?: LlmRuntime;
  /** dsh 默认模型服务（跟随用户在 dsh 里的设置实时变化；缺席 = undefined）。 */
  agentDefaultModel?: { currentSelection(): DefaultModelSelection };
}
