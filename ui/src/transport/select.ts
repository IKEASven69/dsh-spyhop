import { createFetchTransport } from './fetch.ts';
import { createMockTransport } from './mock.ts';
import { heatDemoSeeds, reanchorDemoSeeds, traceDemoSeeds } from '../model/mockdata.ts';
import { createTauriTransport, findTauriInvoke } from './tauri.ts';
import type { Transport } from './types.ts';

/** 内核缺省地址（PLAN D10）。 */
export const DEFAULT_KERNEL = 'http://127.0.0.1:8791';
/** dsh 插件 host 半挂出静态 ui 的前缀（PLAN D7）；该子路径下的页面经同源代理访问内核。 */
export const DSH_APP_PREFIX = '/dsh-spyhop/app';

export interface SelectEnv {
  search: string;
  pathname: string;
  origin: string;
  /** 用于探测 Tauri 注入（`window`）。 */
  win?: unknown;
}

export interface Selection {
  transport: Transport;
  warnings: string[];
}

/**
 * 选择传输，优先级：`?mock=1` > Tauri webview > `?kernel=<url>` > dsh 插件子路径同源代理 > 缺省 8791。
 */
export function selectTransport(env: SelectEnv): Selection {
  const q = new URLSearchParams(env.search);
  const warnings: string[] = [];
  const mock = q.get('mock');
  if (mock !== null && mock !== '0' && mock !== 'false') {
    // demo-reanchor：装载重锚演示 seeds（whale-scout 的 layout.json 存着改名前旧坐标，F5 横幅演示）。
    const demo = q.get('demo-reanchor');
    // demo-trace：装载全景追溯演示 seeds（0.1.1 P3：whale 任务层 200+ 节点越过大仓保护线，折叠/展开演示）。
    const trace = q.get('demo-trace');
    // demo-heat：装载活动热度演示 seeds（0.2.0 P4：whale 三条近期事件——F1 两路命中出角标、F2 超窗不出）。
    const heat = q.get('demo-heat');
    // demo-nostream（0.2.0 P6）：模拟「本通道没有实时推送」——事件推送降级为轮询兜底（降级提示演示）。
    const noStream = q.get('demo-nostream');
    const seeds = demo !== null && demo !== '0' && demo !== 'false' ? reanchorDemoSeeds()
      : trace !== null && trace !== '0' && trace !== 'false' ? traceDemoSeeds()
      : heat !== null && heat !== '0' && heat !== 'false' ? heatDemoSeeds()
      : undefined;
    return {
      transport: createMockTransport(seeds, {
        noStream: noStream !== null && noStream !== '0' && noStream !== 'false',
      }),
      warnings,
    };
  }
  const invoke = findTauriInvoke(env.win);
  if (invoke) return { transport: createTauriTransport(invoke), warnings };

  const kernel = q.get('kernel');
  if (kernel) {
    const base = parseKernelUrl(kernel);
    if (base) return { transport: createFetchTransport({ base }), warnings };
    warnings.push(`?kernel=${kernel} 不是 http(s) 地址，已忽略`);
  }
  if (env.pathname === DSH_APP_PREFIX || env.pathname.startsWith(`${DSH_APP_PREFIX}/`)) {
    return { transport: createFetchTransport({ base: `${env.origin}/dsh-spyhop` }), warnings };
  }
  return { transport: createFetchTransport({ base: DEFAULT_KERNEL }), warnings };
}

function parseKernelUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}
