import { openFetchEventStream } from '../events.ts';
import { KernelDown, KernelError, describeError, errorFromBody, type EventStreamHandler, type EventStreamHandle, type Transport } from './types.ts';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface FetchTransportOptions {
  /** 内核根地址：`http://127.0.0.1:8791`（直连）或 `<origin>/dsh-spyhop`（dsh 插件同源代理）。 */
  base: string;
  /** 测试注入；缺省用全局 fetch（浏览器自动复用 keep-alive 连接）。 */
  fetchFn?: FetchFn;
}

export function createFetchTransport(opts: FetchTransportOptions): Transport {
  const base = opts.base.replace(/\/+$/, '');
  const fetchFn: FetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await fetchFn(base + path, init);
    } catch (e) {
      // 完整地址不进错误文案（对照表 #20/#21）：悬停详情走 Transport.detail。
      throw new KernelDown(`连不上本地服务：${describeError(e)}`);
    }
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new KernelError('bad_response', `服务返回了无法解析的响应（HTTP ${res.status}）`, res.status);
      }
    }
    if (!res.ok) {
      const err = errorFromBody(res.status, data);
      // dsh 插件同源代理连不上内核时回 502 kernel_down（apps/dsh-plugin）：与直连的网络错误同样按 KernelDown 处理。
      if (err.code === 'kernel_down') throw new KernelDown(err.message);
      throw err;
    }
    return data;
  }

  return {
    kind: 'fetch',
    describe: '本地服务',
    // 完整地址与实现名只在悬停详情（对照表 #20）。
    detail: `fetch ${base}`,
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    // 事件推送（P6）：真 SSE 流（text/event-stream）；断线续读与降级判定在 events.ts。
    openEventStream: (project: string, since: number, handler: EventStreamHandler): EventStreamHandle =>
      openFetchEventStream(base, project, since, handler, fetchFn),
  };
}
