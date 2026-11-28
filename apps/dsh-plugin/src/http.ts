/** HTTP 小工具 + 请求鉴权门（参照 dsh-hippo src/index.ts:160-207 的做法，代码重写）。 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConnectionAuth, HostScope } from './types.ts';

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
  });
  response.end(text);
}

/** 错误体与 archmap 内核契约一致：`{"error":{"code","message"}}`（docs/api-contract.md §1）。 */
export function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

export class BodyTooLarge extends Error {}

/** 读请求体，超过 limit 字节即中止并抛 BodyTooLarge。 */
export function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    request.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new BodyTooLarge(`请求体超过 ${limit} 字节`));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    request.on('error', (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
  });
}

/** 带 Origin 的请求必须与 Host 同源（服务缺席时的回退栅，防跨站 POST）。 */
function sameOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  if (origin === undefined || host === undefined) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 请求鉴权门。有 connection 服务（dsh web 组合）走官方 admit：拒绝时按官方语义回 401（未认证）/ 403（来源不受信）。
 * 服务缺席（无 web 的组合、激活顺序未至）退回同源栅：读请求放行、写请求要求 Origin 与 Host 同源。
 * 逐请求惰性取服务，不吃插件激活顺序。返回 false 表示已写出拒绝响应。
 */
export function admitRequest(host: HostScope, request: IncomingMessage, response: ServerResponse): boolean {
  const conn = host.get('connection') as ConnectionAuth | undefined;
  if (conn !== undefined && conn !== null && typeof conn.admit === 'function') {
    const admission = conn.admit(request);
    if ('rejection' in admission) {
      const unauth = admission.rejection === 401;
      sendError(response, admission.rejection, unauth ? 'unauthenticated' : 'forbidden', unauth ? '未认证的浏览器会话' : '请求来源不受信任');
      return false;
    }
    return true;
  }
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  if (!sameOrigin(request)) {
    sendError(response, 403, 'forbidden', '仅接受同源写请求');
    return false;
  }
  return true;
}

/** 拆请求目标：`/dsh-spyhop/app/?embed=1` → { pathname: '/dsh-spyhop/app/', search: '?embed=1' }。 */
export function splitUrl(url: string | undefined): { pathname: string; search: string } {
  const raw = url ?? '/';
  const i = raw.indexOf('?');
  return i < 0 ? { pathname: raw, search: '' } : { pathname: raw.slice(0, i), search: raw.slice(i) };
}
