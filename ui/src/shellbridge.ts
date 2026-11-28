/**
 * 壳能力桥（P8 桌面批，两壳共用一份 ui 的设置页数据面）。
 *
 * 设置页除了「入口偏好」这类纯前端偏好，还要拿到壳侧事实：内核状态/一键重启/手动地址、
 * LLM 检测与手填（桌面）或宿主降级链状态（dsh）、更新检查（桌面）。这些能力按运行环境
 * 分发，解析序：
 *   ① `window.__spyhopShell`（显式注入——ui_smoke 的 mock 桥与未来壳侧接线同一通道，
 *     与 generate.ts 的 `window.__spyhopGenerateRoute` seam 同款约定）；
 *   ② Tauri invoke 存在（桌面壳）→ 壳命令桥（kernel_status、kernel_restart、kernel_set_url、
 *     llm 系列、update 系列——Rust 侧见 apps/desktop/src-tauri/src/{kernel,llm,update}.rs）；
 *   ③ 页面地址在 dsh 插件前缀下（dsh host 半）→ dsh 桥：只有「LLM 降级链状态」
 *     （同源 GET api/generate/llmstatus，host 半拦截宿主自有端点），内核与更新不适用。
 * 三处都没有 = null（纯浏览器/静态轨）：设置页各节如实显示能力缺席，不画假控件。
 *
 * 结构化防御与 desktop.ts / findTauriInvoke 同款：缺字段/不是函数一律视为没有该能力，
 * 绝不抛错。自动更新偏好（启动静默检查开/关）是纯前端 localStorage，放这层就近导出。
 */
import { findTauriInvoke, type InvokeFn } from './transport/tauri.ts';
import { DSH_APP_PREFIX } from './transport/select.ts';

// ---------------------------------------------------------------- 状态视图（与 Rust 返回面对齐）

/** 桌面壳内核状态（kernel.rs KernelStatusView）。 */
export interface KernelStatusView {
  state: 'starting' | 'up' | 'down';
  url?: string;
  adopted: boolean;
  healthy: boolean;
  message: string;
}

/** 检测到的 dsh provider（cordis.patch.yml llm-pi-ai.providers.<名>）。 */
export interface LlmDetectedProvider {
  name: string;
  base_url?: string;
  api?: string;
  api_key_env?: string;
}

/** 检测到的一个 dsh profile（llm.rs DetectedProfile；key 只报有无，绝无明文）。 */
export interface LlmDetectedProfile {
  name: string;
  default_provider?: string;
  default_model?: string;
  providers: LlmDetectedProvider[];
  key_env_set: boolean;
  key_creds: boolean;
}

/** 保存的选择/手填（llm.json 形态；key 只存 env 名）。 */
export interface LlmSavedConfig {
  mode: 'detected' | 'manual';
  profile?: string;
  base_url?: string;
  model?: string;
  api_key_env?: string;
  api?: string;
}

/** 生效连接（llm.rs EffectiveConn）。 */
export interface LlmEffective {
  source: 'detected' | 'manual';
  profile?: string;
  base_url: string;
  model: string;
  api: string;
  api_key_env: string;
  key_resolved: boolean;
  key_source?: string;
}

/** 桌面 LLM 全量状态（llm.rs LlmStatusView）。 */
export interface LlmDesktopStatus {
  dsh_home: string;
  detected: LlmDetectedProfile[];
  saved: LlmSavedConfig | null;
  effective: LlmEffective | null;
  note?: string;
}

/** 一级降级链条目（dsh 宿主 llmStatus 口径；桌面壳映射成单级链）。
 *  `route`（0.2.0 P8 加可选字段）：该级将用的模型（第二意见「换模型」按它比对异同）。 */
export interface LlmChainLevel {
  level: string;
  ok: boolean;
  reason?: string;
  route?: { provider: string; model: string };
}

/** 降级链状态（设置页「LLM 状态」的链面）。
 *  `enabled`（0.2.0 P8 加可选字段）：模型总开关状态（false = ARCHMAP_LLM=0 整体关闭）。 */
export interface LlmChainView {
  via: string;
  levels: LlmChainLevel[];
  reasons: string[];
  enabled?: boolean;
  /** 当前生效级的模型（第二意见比对异同的基准）。 */
  route?: { provider: string; model: string } | null;
}

/** dsh host 半 llmstatus 响应（apps/dsh-plugin/src/llm.ts LlmStatus）。 */
export interface LlmHostStatus extends LlmChainView {
  enabled: boolean;
  route: { provider: string; model: string } | null;
}

/** 更新检查结果（update.rs UpdateCheckView）。 */
export interface UpdateCheckView {
  available: boolean;
  current: string;
  version?: string;
  notes?: string;
  mode: string;
  url?: string;
  error?: string;
}

/** 壳能力桥。缺某方法 = 该能力在本环境不可用（设置页如实显示，不出假按钮）。 */
export interface ShellBridge {
  kind: 'tauri' | 'dsh' | 'mock';
  /** 内核检测状态（桌面）。 */
  kernelStatus?(): Promise<KernelStatusView>;
  /** 内核一键重启（桌面；失联态按钮）。 */
  kernelRestart?(): Promise<KernelStatusView>;
  /** 手动填服务地址（桌面；loopback only，Rust 侧校验）。 */
  kernelSetUrl?(url: string): Promise<KernelStatusView>;
  /** LLM 降级链状态（桌面=生效链单级；dsh=宿主三级链）。 */
  llmChain?(): Promise<LlmChainView>;
  /** 桌面 LLM 全量状态（检测列表/保存态/生效连接——手填表单数据源）。 */
  llmDesktop?(): Promise<LlmDesktopStatus>;
  /** 保存检测选择或手填（桌面；返回刷新后的全量状态）。 */
  llmSaveDesktop?(cfg: LlmSavedConfig): Promise<LlmDesktopStatus>;
  /** 「测试连接」（桌面；真发一次最小请求，成功失败都回白话）。 */
  llmTestDesktop?(): Promise<{ ok: boolean; message: string }>;
  /** 生成链路的单轮直连（桌面；gendesktop.ts 消费）。 */
  llmComplete?(system: string, prompt: string): Promise<{ text: string; model: string }>;
  /** 更新检查（桌面）。 */
  updateCheck?(): Promise<UpdateCheckView>;
  /** 更新安装（桌面；NSIS=静默安装器后退出，便携=原子替换后重启）。 */
  updateInstall?(): Promise<{ ok: boolean; message: string; version?: string }>;
}

// ---------------------------------------------------------------- ①显式注入（mock / 壳接线）

/** 在 window 上找显式注入的桥（init script / 壳侧接线），结构化校验。 */
export function findInjectedShell(win: unknown): ShellBridge | null {
  if (!win || typeof win !== 'object') return null;
  const shell = (win as Record<string, unknown>).__spyhopShell;
  if (!shell || typeof shell !== 'object' || Array.isArray(shell)) return null;
  const kind = (shell as Record<string, unknown>).kind;
  if (kind !== 'tauri' && kind !== 'dsh' && kind !== 'mock') return null;
  // 至少要有一个能力方法才认（防止随便挂个空对象骗过探测）。
  const methods = Object.keys(shell as Record<string, unknown>).filter((k) => k !== 'kind');
  if (methods.length === 0) return null;
  return shell as ShellBridge;
}

// ---------------------------------------------------------------- ②桌面壳（Tauri invoke）

/** 桌面桥：每个方法对应一个 Rust 命令（invoke 参数名与命令签名一致）。 */
export function tauriShellBridge(invoke: InvokeFn): ShellBridge {
  const call = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
    invoke(cmd, args) as Promise<T>;
  return {
    kind: 'tauri',
    kernelStatus: () => call<KernelStatusView>('kernel_status'),
    kernelRestart: () => call<KernelStatusView>('kernel_restart'),
    kernelSetUrl: (url) => call<KernelStatusView>('kernel_set_url', { url }),
    llmChain: async () => {
      const s = await call<{ effective: LlmEffective | null; note?: string }>('llm_status');
      return {
        via: s.effective ? 'direct' : 'unavailable',
        levels: [{ level: 'direct', ok: Boolean(s.effective), reason: s.effective ? undefined : s.note }],
        reasons: s.effective ? [] : [s.note ?? '未配置'],
      };
    },
    llmDesktop: () => call<LlmDesktopStatus>('llm_status'),
    llmSaveDesktop: (cfg) => call<LlmDesktopStatus>('llm_save', { req: cfg }),
    llmTestDesktop: () => call<{ ok: boolean; message: string }>('llm_test'),
    llmComplete: (system, prompt) => call<{ text: string; model: string }>('llm_complete', { system, prompt }),
    updateCheck: () => call<UpdateCheckView>('update_check'),
    updateInstall: () => call<{ ok: boolean; message: string; version?: string }>('update_install'),
  };
}

// ---------------------------------------------------------------- ③dsh host 半（同源宿主端点）

/** host 半自有端点（index.ts 拦截宿主自有路径；与生成编排同层）。 */
export const LLM_STATUS_ENDPOINT = 'api/generate/llmstatus';

/** dsh 桥：页面在 /dsh-spyhop/app/ 下时，LLM 链状态走同源宿主端点；其余能力缺席。 */
export function dshShellBridge(): ShellBridge {
  return {
    kind: 'dsh',
    llmChain: async () => {
      const resp = await fetch(LLM_STATUS_ENDPOINT, { headers: { accept: 'application/json' } });
      const d: unknown = await resp.json().catch(() => null);
      const rec = typeof d === 'object' && d !== null && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
      const toLevels = (v: unknown): LlmChainLevel[] =>
        Array.isArray(v)
          ? v.filter((l): l is LlmChainLevel => typeof l === 'object' && l !== null && typeof (l as LlmChainLevel).level === 'string')
          : [];
      const toReasons = (v: unknown): string[] => (Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string') : []);
      // 200 可用与 503 结构化不可用（2026-11-23 实机验收修复：host 半 503 体带 via/levels/reasons 全量
      // 链状态）同一条解析路——设置页链状态如实透出，不把契约内不可用态误报成「端点不可达」。
      // 0.2.0 P8：enabled/route 一并透出（第二意见入口三态判定要用——开关关闭隐藏、异通道比模型）。
      const extra = (r: Record<string, unknown> | null): Pick<LlmChainView, 'enabled' | 'route'> => ({
        ...(typeof r?.enabled === 'boolean' ? { enabled: r.enabled } : {}),
        ...(typeof r?.route === 'object' && r?.route !== null ? { route: r.route as LlmChainView['route'] } : {}),
      });
      if ((resp.ok || resp.status === 503) && rec && Array.isArray(rec.levels) && typeof rec.via === 'string') {
        return { via: rec.via, levels: toLevels(rec.levels), reasons: toReasons(rec.reasons), ...extra(rec) };
      }
      if (!resp.ok) {
        return { via: 'unavailable', levels: [], reasons: [`LLM 状态端点不可达（HTTP ${resp.status}）`] };
      }
      return {
        via: typeof rec?.via === 'string' ? rec.via : 'unavailable',
        levels: toLevels(rec?.levels),
        reasons: toReasons(rec?.reasons),
        ...extra(rec),
      };
    },
  };
}

// ---------------------------------------------------------------- 解析与偏好

/** 解析壳桥：显式注入 > Tauri invoke > dsh 页面前缀 > null。 */
export function resolveShellBridge(win: Window | null): ShellBridge | null {
  const injected = findInjectedShell(win);
  if (injected) return injected;
  const invoke = findTauriInvoke(win);
  if (invoke) return tauriShellBridge(invoke);
  try {
    const path = win?.location?.pathname ?? '';
    if (path === DSH_APP_PREFIX || path.startsWith(`${DSH_APP_PREFIX}/`)) return dshShellBridge();
  } catch {
    /* location 不可读（极端嵌入）：按无桥处理 */
  }
  return null;
}

/** 自动更新偏好键（纯前端 localStorage；'0' = 关，缺省开）。 */
export const AUTO_UPDATE_KEY = 'spyhop.autoUpdateCheck';

/** 读「启动时静默检查更新」偏好（缺省开；存储损坏兜底开）。 */
export function readAutoUpdateCheck(win: Window | null): boolean {
  try {
    return win?.localStorage?.getItem(AUTO_UPDATE_KEY) !== '0';
  } catch {
    return true;
  }
}

/** 写「启动时静默检查更新」偏好；写失败静默（同 entrymode 纪律：偏好只是记忆）。 */
export function writeAutoUpdateCheck(win: Window | null, on: boolean): void {
  try {
    win?.localStorage?.setItem(AUTO_UPDATE_KEY, on ? '1' : '0');
  } catch {
    /* localStorage 不可用：本次会话内存态生效即可 */
  }
}
