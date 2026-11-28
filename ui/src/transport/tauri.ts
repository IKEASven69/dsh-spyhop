import { KernelDown, KernelError, describeError, errorFromBody, isRecord, type Transport } from './types.ts';

/**
 * Tauri 壳代理约定（D1 实装，PLAN D2/D11）：
 * - 命令 `kernel_get { path }` / `kernel_post { path, body }`，由壳的 Rust 侧用缓存的连接转发到内核；
 * - 成功时 resolve `{ status: number, body: <内核 JSON> }`（4xx/5xx 也走 resolve，由前端按契约解析错误体）；
 * - 连不上内核时 reject（错误字符串），前端映射为 KernelDown。
 */
export type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function createTauriTransport(invoke: InvokeFn): Transport {
  async function call(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    let res: unknown;
    try {
      res = await invoke(cmd, args);
    } catch (e) {
      throw new KernelDown(`连不上内置服务：${describeError(e)}`);
    }
    if (!isRecord(res) || typeof res.status !== 'number') {
      throw new KernelError('bad_response', 'Tauri 壳返回格式不符合 {status, body} 约定', 0);
    }
    if (res.status >= 400) throw errorFromBody(res.status, res.body);
    return res.body ?? null;
  }

  return {
    kind: 'tauri',
    // 界面写明 D11 行为：关闭独立版会停掉它自己拉起的服务（状态条常驻提示）。
    describe: '独立版内置服务（关闭窗口会停止它）',
    get: (path) => call('kernel_get', { path }),
    post: (path, body) => call('kernel_post', { path, body }),
  };
}

/** 在 Tauri 2 webview 里找 invoke：`withGlobalTauri` 时有 `__TAURI__.core.invoke`，否则用 `__TAURI_INTERNALS__.invoke`。 */
export function findTauriInvoke(win: unknown): InvokeFn | null {
  if (!isRecord(win)) return null;
  const globalTauri = win.__TAURI__;
  if (isRecord(globalTauri) && isRecord(globalTauri.core) && typeof globalTauri.core.invoke === 'function') {
    const core = globalTauri.core;
    return (cmd, args) => (core.invoke as InvokeFn)(cmd, args);
  }
  const internals = win.__TAURI_INTERNALS__;
  if (isRecord(internals) && typeof internals.invoke === 'function') {
    return (cmd, args) => (internals.invoke as InvokeFn)(cmd, args);
  }
  return null;
}
