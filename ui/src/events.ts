/**
 * 事件推送消费薄模块（0.2.0 P6，契约 §事件推送）：把内核 `GET /api/events/stream`
 *（text/event-stream）的帧流解成事件，供时间线页/收件箱页/画布缺口角标三处实时消费。
 *
 * 分工（与 GET /api/events 的轮询口径共用同一套游标语义）：
 * - 帧里的 `id` = 事件在事件文件里的序号（= 已消费条数）；断线重连带 `since = 上次收到的 id`
 *   续读不漏（与内核的 Last-Event-ID 取大者口径对齐，重推由本模块按 id 去重）；
 * - `data` 与 GET /api/events 条目同形（at/kind/actor/sum/refs）；
 * - 实时通道不可用（旧内核没有这个端点 / 桌面壳没有流式通道 / 连续失败）→ 降级：白话提示
 *   + 轮询兜底（照旧用 GET /api/events 按游标补读），不崩不空转。
 *
 * 测试分层（仓库惯例）：纯函数（帧解析 / 续读游标 / 降级判定）→ events.test.ts（node --test）；
 * fetch 适配器与页面接入 → tools/ui_smoke.py 真浏览器 + mock 假流（同一套帧解析路径）。
 */
import type { ArchEvent } from './model/types.ts';
import { isRecord } from './transport/types.ts';

// ---------------------------------------------------------------- 纯函数

/** SSE 一帧（`id:` + `data:` 块）。id 不是数字时为 null（帧照常带出 data，消费侧不收）。 */
export interface SseFrame {
  id: number | null;
  data: string;
}

/**
 * 从缓冲里切出完整帧（空行分隔的块），余下不完整的文本返回（行尾已归一成 \n——
 * 跨块拆开的 \r\n 对也在此对齐）。注释块（`: …` 心跳）与只有 id 没有 data 的块不出帧
 * （SSE 口径：没有 data 不派发）。
 */
export function takeSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  let rest = buffer.replace(/\r\n/g, '\n');
  for (;;) {
    const idx = rest.indexOf('\n\n');
    if (idx < 0) break;
    const block = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const frame = parseSseBlock(block);
    if (frame) frames.push(frame);
  }
  return { frames, rest };
}

function parseSseBlock(block: string): SseFrame | null {
  let id: number | null = null;
  let data = '';
  let hasData = false;
  for (const raw of block.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'id') {
      const n = Number(value);
      id = Number.isInteger(n) && n >= 0 ? n : null;
    } else if (field === 'data') {
      if (hasData) data += '\n';
      data += value;
      hasData = true;
    }
  }
  return hasData ? { id, data } : null;
}

/** data JSON → 事件对象（与 GET /api/events 条目同形）；不是合法事件形状返回 null（丢帧不崩）。 */
export function frameEvent(frame: SseFrame): ArchEvent | null {
  let v: unknown;
  try {
    v = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  const { at, kind, actor, sum } = v;
  if (typeof at !== 'string' || typeof kind !== 'string' || typeof actor !== 'string' || typeof sum !== 'string') {
    return null;
  }
  return {
    at,
    kind,
    actor,
    sum,
    ...(isRecord(v.refs) ? { refs: v.refs as Record<string, unknown> } : {}),
  };
}

/** 重连续读游标：`since` 与上次收到的 id 取大者——宁可重推不漏推（重推按 id 去重）。 */
export function resumeSince(since: number, lastId: number | null): number {
  return Math.max(since, lastId ?? 0);
}

/** 连续失败多少次后放弃实时通道（瞬断重试 2s 一次；契约错误/端点缺席立即放弃）。 */
export const STREAM_MAX_FAILURES = 3;

export interface StreamHealth {
  failures: number;
  degraded: boolean;
}

export function streamAfterOpen(h: StreamHealth): StreamHealth {
  return { failures: 0, degraded: h.degraded };
}

/** 一次失败后的健康度：`permanent` = 不可恢复（端点不存在/参数错）→ 立即降级。 */
export function streamAfterFailure(h: StreamHealth, permanent: boolean): StreamHealth {
  const failures = h.failures + 1;
  return { failures, degraded: h.degraded || permanent || failures >= STREAM_MAX_FAILURES };
}

/** 帧序列化（mock 假流与单测用；与内核 http.rs 的 sse_frame 同格式）。 */
export function formatSseFrame(id: number, ev: ArchEvent): string {
  return `id: ${id}\ndata: ${JSON.stringify(ev)}\n\n`;
}

// ---------------------------------------------------------------- 消费器与适配器

/** 逐块喂 SSE 文本、按帧产出事件（fetch 轨与 mock 假流共用同一套帧解析——等价假流）。 */
export function createSseConsumer(onEvent: (id: number, ev: ArchEvent) => void): { push(text: string): void } {
  let buf = '';
  return {
    push(chunk: string) {
      // 行尾归一（跨块的 \r\n 对拆开也能对齐；单 \r 行尾不在支持面，内核/mock 恒 \n）。
      buf = (buf + chunk).replace(/\r\n/g, '\n');
      const { frames, rest } = takeSseFrames(buf);
      buf = rest;
      for (const f of frames) {
        if (f.id === null) continue; // id 非数字的帧不消费（内核恒发数字 id）
        const ev = frameEvent(f);
        if (ev) onEvent(f.id, ev);
      }
    },
  };
}

export interface EventStreamHandler {
  /** 收到一条新事件（id = 文件序号 = 续读游标）。 */
  onEvent(id: number, ev: ArchEvent): void;
  /** 实时通道降级（不可用/连续失败）：调用方转轮询兜底 + 白话提示。只在降级时回调一次。 */
  onDown(permanent: boolean): void;
}

export interface EventStreamHandle {
  close(): void;
}

/** 轮询兜底间隔（降级后按 GET /api/events 游标补读；本地 loopback 秒级即可）。 */
export const POLL_FALLBACK_MS = 3000;

/**
 * fetch 轨的实时流（真内核 text/event-stream）：打开 → 回放+实时 → 断线按游标续读重连；
 * 契约错误（4xx）或连续失败 [`STREAM_MAX_FAILURES`] 次 → onDown 降级，不再重试。
 */
export function openFetchEventStream(
  baseUrl: string,
  project: string,
  since: number,
  handler: EventStreamHandler,
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>,
): EventStreamHandle {
  const base = baseUrl.replace(/\/+$/, '');
  const doFetch = fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const decoder = new TextDecoder();
  let closed = false;
  let lastId: number | null = null;
  let health: StreamHealth = { failures: 0, degraded: false };
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timer = null;
        resolve();
      }, ms);
    });

  async function run(): Promise<void> {
    while (!closed) {
      const url = `${base}/api/events/stream?project=${encodeURIComponent(project)}&since=${resumeSince(since, lastId)}`;
      abort = new AbortController();
      let permanent = false;
      try {
        const res = await doFetch(url, { signal: abort.signal });
        if (res.status >= 400) {
          // 契约错误体（bad_param / project_not_open / 端点缺席的 404…）：重试无意义。
          permanent = true;
          throw new Error(`stream http ${res.status}`);
        }
        if (!res.body) throw new Error('stream has no body');
        health = streamAfterOpen(health);
        const consumer = createSseConsumer((id, ev) => {
          lastId = id;
          handler.onEvent(id, ev);
        });
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          consumer.push(decoder.decode(value, { stream: true }));
        }
        // 流被服务端正常收掉（重连续读）：按瞬断处理。
        if (closed) return;
        throw new Error('stream ended');
      } catch {
        if (closed) return;
        health = streamAfterFailure(health, permanent);
        if (health.degraded) {
          handler.onDown(permanent);
          return;
        }
        await sleep(2000);
      } finally {
        abort = null;
      }
    }
  }
  void run();

  return {
    close() {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      abort?.abort();
    },
  };
}

/**
 * 轮询兜底（降级轨）：照 GET /api/events 的游标纪律按间隔补读（since = 已消费条数），
 * 新条目以同一 (id, 事件) 口径交出去——三处消费点零改动照常实时化（只是慢几秒）。
 * 读失败静默等下一轮（不空转、不弹错——降级提示已给过）。
 */
export function openPollEventStream(
  since: number,
  read: (since: number) => Promise<{ events: ArchEvent[]; total: number }>,
  onEvent: (id: number, ev: ArchEvent) => void,
  intervalMs: number = POLL_FALLBACK_MS,
): EventStreamHandle {
  let cursor = since;
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const r = await read(cursor);
      r.events.forEach((ev, i) => onEvent(cursor + i + 1, ev));
      cursor = r.total;
    } catch {
      // 降级兜底读失败：等下一轮（提示已给，不重复打扰）。
    }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };
  let timer: ReturnType<typeof setTimeout> = setTimeout(() => void tick(), intervalMs);
  return {
    close() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
