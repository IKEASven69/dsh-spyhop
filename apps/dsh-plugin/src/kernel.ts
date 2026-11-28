/**
 * archmap 内核地址发现 + 代理客户端 + 内核获取链（PLAN D7 / D10；「装上就能用」2026-11-21 拍板）。
 *
 * 发现顺序：① 环境变量 ARCHMAP_KERNEL_URL（e2e 与多实例测试钩子）→ ② $ARCHMAP_HOME/config.json 的 kernel_url
 * （ARCHMAP_HOME 缺省 %APPDATA%/archmap；内核启动时写回实际端口）→ ③ 缺省 http://127.0.0.1:8791。
 * 结果缓存在内存，不逐请求重读配置（AnyFind 每请求重读 15-25ms 的反面教材）；建立缓存时校验一次
 * /api/health 的 service:"archmap"，确认端口上是自己的内核。遇 KernelDown 重读配置再重试一次。
 *
 * 内核获取链（服务启动时，acquireKernel）：① 按发现顺序探测到健康外部内核 → 复用（现状行为不变，绝不杀
 * 外部内核）；② 无外部内核且 win32 → 兜底拉起 vendor/archmapd.exe（缺省端口被非 archmap 服务占用时自动
 * 改用空闲端口；端口由宿主进程内持有、宿主不写 config.json——内核自身按 D10 写回 $ARCHMAP_HOME/config.json
 * 的缺省行为不变；不注入 ARCHMAP_HOME 等环境，内核用自身缺省）→ 轮询 /api/health 至就绪（超时如实报错）；
 * ③ 非 win32 → 不 spawn，提示文案随代理错误上页面。ARCHMAP_KERNEL_SPAWN=0 可关闭兜底拉起（回到只连外部内核）。
 */
import { spawn as spawnProcess, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_KERNEL_URL = 'http://127.0.0.1:8791';
/** 内置内核拉起的缺省端口（与 DEFAULT_KERNEL_URL 同源推导）。 */
export const DEFAULT_KERNEL_PORT = Number(new URL(DEFAULT_KERNEL_URL).port);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
/** 连接池里空闲连接的存活时间：短于内核的 30s 空闲断开（docs/api-contract.md §1），避免复用一条内核正要关的连接。 */
export const IDLE_SOCKET_MS = 25_000;

export type KernelSource = 'env' | 'config' | 'default' | 'bundled';

export interface KernelTarget {
  url: string;
  source: KernelSource;
  /** 被忽略的配置项说明（非法地址、读配置失败等），随错误一起报给用户。 */
  notes: string[];
}

export interface DiscoverEnv {
  ARCHMAP_KERNEL_URL?: string;
  ARCHMAP_HOME?: string;
  APPDATA?: string;
}

/**
 * 只接受 `http://<回环地址>[:端口]`：内核只监听 127.0.0.1；被改过的配置不得把带着 dsh 会话的代理请求导向外部地址。
 * 返回规范化的 `http://host:port`，非法返回 null。
 */
export function normalizeKernelUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  return `http://${u.host}`;
}

export function configPath(env: DiscoverEnv): string | null {
  const home = env.ARCHMAP_HOME?.trim() || (env.APPDATA?.trim() ? join(env.APPDATA.trim(), 'archmap') : '');
  return home ? join(home, 'config.json') : null;
}

export function discoverKernel(env: DiscoverEnv, read: (path: string) => string = (p) => readFileSync(p, 'utf8')): KernelTarget {
  const notes: string[] = [];
  const fromEnv = env.ARCHMAP_KERNEL_URL;
  if (fromEnv !== undefined && fromEnv.trim() !== '') {
    const url = normalizeKernelUrl(fromEnv);
    if (url) return { url, source: 'env', notes };
    notes.push(`ARCHMAP_KERNEL_URL 不是 http://<回环地址>:<端口>，已忽略：${fromEnv}`);
  }
  const cfg = configPath(env);
  if (cfg) {
    try {
      const data: unknown = JSON.parse(read(cfg));
      const raw = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).kernel_url : undefined;
      const url = normalizeKernelUrl(raw);
      if (url) return { url, source: 'config', notes };
      notes.push(`${cfg} 的 kernel_url 不是 http://<回环地址>:<端口>，已忽略`);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') notes.push(`读取 ${cfg} 失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { url: DEFAULT_KERNEL_URL, source: 'default', notes };
}

// ---------------------------------------------------------------------------
// 内核获取链（「装上就能用」，2026-11-21 拍板）：复用外部内核优先，无外部内核时 win32 兜底拉起内置内核。
// ---------------------------------------------------------------------------

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface HealthProbe {
  healthy: boolean;
  version: string | null;
}

/** 对 `<url>/api/health` 打一次探测：HTTP 200 且 `service === 'archmap'` 才算健康内核，任何失败都算不健康。 */
export function probeKernelHealth(url: string, timeoutMs: number): Promise<HealthProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (p: HealthProbe) => {
      if (!settled) {
        settled = true;
        resolve(p);
      }
    };
    try {
      const u = new URL('/api/health', url);
      const r = http.get(
        { hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || 80, path: u.pathname, timeout: timeoutMs },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let service: unknown;
            let version: string | null = null;
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
              service = data.service;
              if (typeof data.version === 'string') version = data.version;
            } catch {
              service = undefined;
            }
            done({ healthy: res.statusCode === 200 && service === 'archmap', version });
          });
          res.on('error', () => done({ healthy: false, version: null }));
        },
      );
      r.on('timeout', () => {
        r.destroy();
        done({ healthy: false, version: null });
      });
      r.on('error', () => done({ healthy: false, version: null }));
    } catch {
      done({ healthy: false, version: null });
    }
  });
}

/** 试绑 127.0.0.1:`<port>`（随即释放）：true = 当前空闲；被占（含其他进程占用）返回 false。 */
export function portAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** 由系统分配一个空闲回环端口（绑定 0 拿到后立即释放；存在释放后被抢注的理论竞态，仅供拉起内核用）。 */
export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

/** ③ 非 win32 平台的页面提示口径（2026-11-21 拍板原文）。 */
export const BUNDLED_KERNEL_WINDOWS_ONLY_HINT = '内置内核仅限 Windows，请设置 ARCHMAP_KERNEL_URL 连接远程内核或自行编译。';

export interface AcquireOptions {
  /** 内置内核可执行文件绝对路径（vendor/archmapd.exe）。 */
  vendorExe: string;
  /** 平台判定（测试可注入；缺省 process.platform）。 */
  platform?: NodeJS.Platform;
  /** 禁用兜底拉起（ARCHMAP_KERNEL_SPAWN=0）：回到「只连外部内核」的现状行为。 */
  spawnDisabled?: boolean;
  /** ① 外部内核探活的单次超时（缺省 2000ms）。 */
  probeTimeoutMs?: number;
  /** ② 拉起后就绪轮询的总时限（缺省 15000ms，超时如实报错不静默）。 */
  readyTimeoutMs?: number;
  /** 启动日志出口（宿主接 console；缺省静默）。 */
  log?: (line: string, level?: 'info' | 'error') => void;
}

export type AcquireResult =
  /** ① 发现地址上有健康内核 → 复用（现状行为不变，外部内核生命周期不归本插件）。 */
  | { kind: 'external'; target: KernelTarget }
  /** ② 兜底拉起成功：调用方持有 child（生命周期跟随宿主，停止时 kill）。 */
  | { kind: 'bundled'; url: string; port: number; child: ChildProcess }
  /** ③ 不拉起（非 win32 / 被禁用 / 拉起失败）：note 随代理错误上页面，target 维持 D7 现状行为。 */
  | { kind: 'none'; target: KernelTarget; note: string };

/**
 * 服务启动时的内核获取链。只探测 D7 发现顺序命中的第一个地址（与逐请求发现语义一致：env 优先，
 * env 指向的内核不健康不越级去试缺省端口）；自拉起内核的端口由宿主进程内持有，宿主自身不写 config.json。
 */
export async function acquireKernel(env: DiscoverEnv, opts: AcquireOptions): Promise<AcquireResult> {
  const log = opts.log ?? (() => {});
  const platform = opts.platform ?? process.platform;
  const target = discoverKernel(env);
  if (opts.spawnDisabled) {
    log('内置内核自动拉起已被 ARCHMAP_KERNEL_SPAWN=0 禁用。');
    return {
      kind: 'none',
      target,
      note: '内置内核自动拉起已被 ARCHMAP_KERNEL_SPAWN=0 禁用——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。',
    };
  }
  // ① 已有健康外部内核 → 复用（现状行为不变；绝不杀外部内核）。
  const probe = await probeKernelHealth(target.url, opts.probeTimeoutMs ?? 2_000);
  if (probe.healthy) {
    log(`复用外部内核 ${target.url}${probe.version ? `（v${probe.version}）` : ''}（来源：${SOURCE_LABEL[target.source]}）。`);
    return { kind: 'external', target };
  }
  // ③ 非 win32：不 spawn，提示文案经代理错误带上页面。
  if (platform !== 'win32') {
    return { kind: 'none', target, note: BUNDLED_KERNEL_WINDOWS_ONLY_HINT };
  }
  if (!existsSync(opts.vendorExe)) {
    const note = `未找到内置内核（${opts.vendorExe} 缺失）——请设置 ARCHMAP_KERNEL_URL 连接远程内核或自行编译。`;
    log(note, 'error');
    return { kind: 'none', target, note };
  }
  // ② 兜底拉起 vendor/archmapd.exe：优先绑缺省端口（与手动启动内核的形态一致），被其他服务占用才自动改空闲端口。
  const defaultFree = await portAvailable(DEFAULT_KERNEL_PORT);
  const port = defaultFree ? DEFAULT_KERNEL_PORT : await pickFreePort();
  log(
    defaultFree
      ? `无健康外部内核，拉起插件内置内核（缺省端口 ${DEFAULT_KERNEL_PORT} 空闲）。`
      : `无健康外部内核，缺省端口 ${DEFAULT_KERNEL_PORT} 被其他服务占用，自动改用空闲端口拉起插件内置内核。`,
  );
  let child: ChildProcess;
  try {
    // 环境原样继承：不注入 ARCHMAP_HOME / ARCHMAP_CACHE_HOME 等（内核用自身缺省）；stdio 丢弃内核自身日志。
    child = spawnProcess(opts.vendorExe, ['--port', String(port)], { stdio: 'ignore', windowsHide: true });
  } catch (e) {
    const note = `内置内核拉起失败（${e instanceof Error ? e.message : String(e)}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
    log(note, 'error');
    return { kind: 'none', target, note };
  }
  let spawnError: Error | null = null;
  child.once('error', (e) => {
    spawnError = e;
  });
  const url = `http://127.0.0.1:${port}`;
  const readyTimeoutMs = opts.readyTimeoutMs ?? 15_000;
  const deadline = Date.now() + readyTimeoutMs;
  for (;;) {
    const se = spawnError as Error | null; // 回调内赋值不参与控制流收窄，显式断言读一次
    if (se) {
      const note = `内置内核拉起失败（${se.message}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, 'error');
      return { kind: 'none', target, note };
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      const note = `内置内核进程启动即退出（exit=${child.exitCode ?? child.signalCode}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, 'error');
      return { kind: 'none', target, note };
    }
    const ready = await probeKernelHealth(url, 1_000);
    if (ready.healthy) {
      log(`插件内置内核就绪 ${url}${ready.version ? `（v${ready.version}）` : ''}——生命周期跟随本服务，dsh 停止即退出。`);
      return { kind: 'bundled', url, port, child };
    }
    if (Date.now() > deadline) {
      child.kill();
      const note = `内置内核拉起超时（${readyTimeoutMs}ms 内 /api/health 未就绪）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, 'error');
      return { kind: 'none', target, note };
    }
    await delay(100);
  }
}

/**
 * 代理层错误（代理把它转成 HTTP 状态 + 契约错误体）：
 * - kernel_down：连不上（已按 D7 重读配置重试过）；
 * - kernel_mismatch：端口上不是 archmap 内核；
 * - kernel_timeout：内核在时限内没响应（不重试，避免把等待时间翻倍）；
 * - kernel_response_too_large：响应超过上限（不重试，保护 dsh 进程内存）。
 */
export type ProxyErrorCode = 'kernel_down' | 'kernel_mismatch' | 'kernel_timeout' | 'kernel_response_too_large';

const STATUS: Record<ProxyErrorCode, number> = {
  kernel_down: 502,
  kernel_mismatch: 502,
  kernel_timeout: 504,
  kernel_response_too_large: 502,
};

export class KernelProxyError extends Error {
  readonly code: ProxyErrorCode;
  readonly status: number;
  readonly target: KernelTarget;

  constructor(code: ProxyErrorCode, message: string, target: KernelTarget) {
    super(message);
    this.name = 'KernelProxyError';
    this.code = code;
    this.status = STATUS[code];
    this.target = target;
  }
}

export interface ForwardRequest {
  method: 'GET' | 'POST';
  /** 内核路径，含查询串：`/api/graph?project=…`。 */
  path: string;
  body?: Buffer;
  /** 原样转发浏览器的 Content-Type（内核对写请求要求 application/json，缺了由内核回 415）。 */
  contentType?: string;
}

export interface ForwardResponse {
  status: number;
  body: Buffer;
  contentType: string;
}

/** 流式转发响应（0.2.0 P6 事件推送）：响应头一到即返回，响应体逐块透传不缓冲。 */
export interface StreamResponse {
  status: number;
  contentType: string;
  stream: Readable;
}

interface NetError extends Error {
  code?: string;
}

const SOURCE_LABEL: Record<KernelSource, string> = {
  env: '环境变量 ARCHMAP_KERNEL_URL',
  config: '$ARCHMAP_HOME/config.json',
  default: '缺省地址',
  bundled: '插件内置拉起内核',
};

export const KERNEL_DOWN_HINT = '请先启动鲸瞰工作台桌面版，再回到本页重试。';

export interface KernelClientOptions {
  discover: () => KernelTarget;
  timeoutMs?: number;
  healthTimeoutMs?: number;
  maxResponseBytes?: number;
  /** 服务启动链就绪门（兜底拉起内核等）：首个 forward 前等待一次；链永不 reject（内部自带超时与如实报错）。 */
  waitReady?: () => Promise<void>;
}

export interface KernelClient {
  forward(req: ForwardRequest): Promise<ForwardResponse>;
  /** 流式转发（0.2.0 P6，GET /api/events/stream）：响应体逐块透传不缓冲——text/event-stream
   *  靠长连接持续推帧，整包缓冲会把「实时」拖成「攒完才给」。 */
  forwardStream(req: ForwardRequest): Promise<StreamResponse>;
  /** 当前缓存的内核地址（未解析或已作废时为 null）。 */
  current(): KernelTarget | null;
  close(): void;
}

interface Cached {
  target: KernelTarget;
  verified: boolean;
  /** 进行中的 health 校验：并发请求共用一次，不各打一遍。 */
  verifying: Promise<void> | null;
}

export function createKernelClient(opts: KernelClientOptions): KernelClient {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 16, timeout: IDLE_SOCKET_MS });
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const healthTimeoutMs = opts.healthTimeoutMs ?? 3_000;
  const maxBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  // 校验状态挂在缓存条目上：并发请求各自持有自己拿到的条目，作废只作废失败的那一条，
  // 不会把别的请求刚重新发现、尚未校验的地址误标成「已校验」。
  let cached: Cached | null = null;

  function send(base: string, req: ForwardRequest, timeout: number): Promise<ForwardResponse> {
    return new Promise((resolve, reject) => {
      const u = new URL(req.path, base);
      // 只带内核需要的头：不透传浏览器的 Host/Origin/Cookie（内核守卫会拒外来 Host 与带 Origin 的写请求）。
      const headers: Record<string, string> = { accept: 'application/json' };
      if (req.body) {
        if (req.contentType) headers['content-type'] = req.contentType;
        headers['content-length'] = String(req.body.length);
      }
      const r = http.request(
        {
          hostname: u.hostname.replace(/^\[|\]$/g, ''),
          port: u.port || 80,
          path: u.pathname + u.search,
          method: req.method,
          headers,
          agent,
          timeout,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) {
              // 不带错误参数 destroy：请求已有响应流时，destroy(err) 会把错误发到无人监听的 Socket 上炸掉宿主进程。
              const e = Object.assign(new Error(`内核响应超过 ${maxBytes} 字节`), { code: 'ERESPONSETOOLARGE' });
              r.destroy();
              reject(e);
              return;
            }
            chunks.push(c);
          });
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 502,
              body: Buffer.concat(chunks),
              contentType: String(res.headers['content-type'] ?? 'application/json; charset=utf-8'),
            }),
          );
          res.on('error', reject);
        },
      );
      r.on('timeout', () => {
        const e = Object.assign(new Error(`请求超时（${timeout}ms）`), { code: 'ETIMEDOUT' });
        r.destroy();
        reject(e);
      });
      r.on('error', reject);
      r.end(req.body);
    });
  }

  async function verify(t: KernelTarget): Promise<void> {
    const res = await send(t.url, { method: 'GET', path: '/api/health' }, healthTimeoutMs);
    let service: unknown;
    try {
      service = (JSON.parse(res.body.toString('utf8')) as Record<string, unknown>).service;
    } catch {
      service = undefined;
    }
    if (res.status !== 200 || service !== 'archmap') {
      // service= 是协议字段不示人（PLAN §11.2 对照表 #21）；地址与来源是代理层的诊断详情。
      throw new KernelProxyError(
        'kernel_mismatch',
        `${t.url}（来源：${SOURCE_LABEL[t.source]}）上运行的不是鲸瞰工作台的服务（HTTP ${res.status}）。`,
        t,
      );
    }
  }

  async function forward(req: ForwardRequest): Promise<ForwardResponse> {
    if (opts.waitReady) await opts.waitReady();
    for (let attempt = 0; ; attempt++) {
      const c = cached ?? (cached = { target: opts.discover(), verified: false, verifying: null });
      const t = c.target;
      let phase: 'verify' | 'send' = 'verify';
      try {
        if (!c.verified) {
          c.verifying ??= verify(t).then(() => {
            c.verified = true;
          });
          await c.verifying;
        }
        phase = 'send';
        return await send(t.url, req, timeoutMs);
      } catch (e) {
        if (cached === c) cached = null;
        if (e instanceof KernelProxyError) throw e;
        const err = e as NetError;
        const where = `${t.url}（来源：${SOURCE_LABEL[t.source]}${t.notes.length ? `；${t.notes.join('；')}` : ''}）`;
        const timeout = phase === 'verify' ? healthTimeoutMs : timeoutMs;
        if (err.code === 'ETIMEDOUT') {
          throw new KernelProxyError('kernel_timeout', `鲸瞰工作台服务 ${where} 在 ${timeout}ms 内没有响应。`, t);
        }
        if (err.code === 'ERESPONSETOOLARGE') {
          throw new KernelProxyError('kernel_response_too_large', `鲸瞰工作台服务 ${where} 的响应超过 ${maxBytes} 字节上限。`, t);
        }
        // 重读配置再重试一次（PLAN D7）。写请求只在「连接被拒、请求未发出」时重试，避免重复执行写操作。
        const safe = phase === 'verify' || req.method === 'GET' || err.code === 'ECONNREFUSED';
        if (attempt === 0 && safe) continue;
        const reason = err.code === 'ECONNRESET' ? '连接被重置' : (err.code ?? err.message);
        const stage = phase === 'verify' ? '（发生在 /api/health 校验阶段）' : '';
        throw new KernelProxyError('kernel_down', `连不上鲸瞰工作台服务 ${where}：${reason}${stage}。${KERNEL_DOWN_HINT}`, t);
      }
    }
  }

  /** 流式转发（P6）：响应头一到即 resolve（响应体不缓冲）；契约错误体（定长 JSON）打包成
   *  内存流传回，调用方按同一接口处理。首字节前的空闲才计超时——流建立后由心跳帧保活。 */
  function sendStream(base: string, req: ForwardRequest, timeout: number): Promise<StreamResponse> {
    return new Promise((resolve, reject) => {
      const u = new URL(req.path, base);
      const headers: Record<string, string> = { accept: 'text/event-stream' };
      let settled = false;
      const r = http.request(
        {
          hostname: u.hostname.replace(/^\[|\]$/g, ''),
          port: u.port || 80,
          path: u.pathname + u.search,
          method: req.method,
          headers,
          agent,
          timeout,
        },
        (res) => {
          settled = true;
          const contentType = String(res.headers['content-type'] ?? 'text/event-stream');
          const status = res.statusCode ?? 502;
          if (status >= 400) {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status, contentType, stream: Readable.from([Buffer.concat(chunks)]) }));
            res.on('error', reject);
            return;
          }
          resolve({ status, contentType, stream: res });
        },
      );
      r.on('timeout', () => {
        if (settled) return; // 流已建立：空闲段由服务端心跳保活，不再按请求超时收流
        const e = Object.assign(new Error(`请求超时（${timeout}ms）`), { code: 'ETIMEDOUT' });
        r.destroy();
        reject(e);
      });
      r.on('error', (e: Error) => (settled ? undefined : reject(e)));
      r.end(req.body);
    });
  }

  /** 流式转发入口（P6，GET /api/events/stream）：发现/校验语义与 forward 同款（GET 失败重读配置重试一次）。 */
  async function forwardStream(req: ForwardRequest): Promise<StreamResponse> {
    if (opts.waitReady) await opts.waitReady();
    for (let attempt = 0; ; attempt++) {
      const c = cached ?? (cached = { target: opts.discover(), verified: false, verifying: null });
      const t = c.target;
      let phase: 'verify' | 'send' = 'verify';
      try {
        if (!c.verified) {
          c.verifying ??= verify(t).then(() => {
            c.verified = true;
          });
          await c.verifying;
        }
        phase = 'send';
        return await sendStream(t.url, req, timeoutMs);
      } catch (e) {
        if (cached === c) cached = null;
        if (e instanceof KernelProxyError) throw e;
        const err = e as NetError;
        const where = `${t.url}（来源：${SOURCE_LABEL[t.source]}${t.notes.length ? `；${t.notes.join('；')}` : ''}）`;
        const timeout = phase === 'verify' ? healthTimeoutMs : timeoutMs;
        if (err.code === 'ETIMEDOUT') {
          throw new KernelProxyError('kernel_timeout', `鲸瞰工作台服务 ${where} 在 ${timeout}ms 内没有响应。`, t);
        }
        const safe = phase === 'verify' || err.code === 'ECONNREFUSED';
        if (attempt === 0 && safe) continue;
        const reason = err.code === 'ECONNRESET' ? '连接被重置' : (err.code ?? err.message);
        const stage = phase === 'verify' ? '（发生在 /api/health 校验阶段）' : '';
        throw new KernelProxyError('kernel_down', `连不上鲸瞰工作台服务 ${where}：${reason}${stage}。${KERNEL_DOWN_HINT}`, t);
      }
    }
  }

  return {
    forward,
    forwardStream,
    current: () => cached?.target ?? null,
    close: () => agent.destroy(),
  };
}
