/** 前端与内核之间的传输抽象（PLAN D3）：Tauri invoke 代理 / 直接 fetch / 纯 mock 三种实现。 */
import type { ArchEvent } from '../model/types.ts';

export type TransportKind = 'tauri' | 'fetch' | 'mock';

/** 事件推送回调（0.2.0 P6，契约 §事件推送）。 */
export interface EventStreamHandler {
  /** 收到一条新事件（id = 事件文件序号 = 续读游标）。 */
  onEvent(id: number, ev: ArchEvent): void;
  /** 实时通道降级（不可用/连续失败）：调用方转轮询兜底 + 白话提示；只在降级时回调一次。 */
  onDown(permanent: boolean): void;
}

export interface EventStreamHandle {
  close(): void;
}

export interface Transport {
  readonly kind: TransportKind;
  /** 人可读的连接描述（状态条显示；白话，不含实现名与地址——对照表 #20/#21）。 */
  readonly describe: string;
  /** 悬停详情（完整地址/实现名等诊断信息；缺省不给悬停）。 */
  readonly detail?: string;
  /** `path` 含查询串，如 `/api/graph?project=...`。 */
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
  /** 事件推送（P6，GET /api/events/stream 同游标语义）：从 since 续读 + 实时跟进。
   *  返回 null / 方法缺席 = 本通道不支持实时推送（如桌面壳 invoke 通道），调用方降级轮询兜底。 */
  openEventStream?(project: string, since: number, handler: EventStreamHandler): EventStreamHandle | null;
}

/** 内核返回了契约错误（HTTP 4xx/5xx + `{"error":{"code","message"}}`）。 */
export class KernelError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'KernelError';
    this.code = code;
    this.status = status;
  }
}

/** 连不上内核（网络错误、代理不可达、壳侧拒绝）。 */
export class KernelDown extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KernelDown';
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 从契约错误体构造 KernelError；体不符合契约时给 `bad_response`。 */
export function errorFromBody(status: number, body: unknown): KernelError {
  const err = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (err && typeof err.code === 'string') {
    const message = typeof err.message === 'string' ? err.message : err.code;
    return new KernelError(err.code, message, status);
  }
  return new KernelError('bad_response', `服务返回了无法理解的错误响应（HTTP ${status}）`, status);
}

export function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
