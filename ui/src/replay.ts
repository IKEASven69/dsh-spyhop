/**
 * 回放的纯函数（M3 R5a，PLAN §13.2-D26）：时刻选择器选项、横幅定稿句、缺口/口径行、
 * 历史事件过滤、回放图与健康徽标数据装配、写端点只读闸。
 * 数据源 = GET /api/replay（契约 §回放，只读零写入）；画布渲染复用既有管线，回放态与
 * 编辑态的视觉区分（横幅 + 根标记 + 写入口禁用）在 app/shell 层接线。
 */
import { batchClock, opLabel } from './history.ts';
import type {
  ArchEvent, CheckFeatureHealth, Feature, Graph, HistoryBatch, ReplayResult,
} from './model/types.ts';
import { KernelError, type Transport } from './transport/types.ts';

/** 时刻选择器一个选项（value = 批次 at；label = 本地时刻 · 操作白话名）。 */
export interface ReplayOption {
  at: string;
  label: string;
}

/** 可用快照批次时刻列表（新→旧，与 GET /api/history 同序；空 = 这个项目还没有历史留档）。 */
export function replayOptions(batches: HistoryBatch[]): ReplayOption[] {
  return batches.map((b) => ({ at: b.at, label: `${batchClock(b.at)} · ${opLabel(b.op)}` }));
}

/** 横幅前半句（**定稿表 #7 原文**：「正在查看 <时刻> 的历史状态（只读）：点此返回当前」；
 *  `<时刻>` = 实际采用的快照时刻 `effective_at`，后半句是横幅按钮文案）。 */
export function replayBannerHead(effectiveAt: string): string {
  return `正在查看 ${batchClock(effectiveAt)} 的历史状态（只读）：`;
}

/** 横幅按钮文案（定稿表 #7 后半句；点击退出回放回当前态）。 */
export const REPLAY_BACK_LABEL = '点此返回当前';

/** 缺口与覆盖口径行（服务端白话整句原样展示——协议路径已在服务端剥前缀，不直出）。 */
export function replayNotes(data: ReplayResult): string[] {
  return [...data.gaps.map((g) => g.message), ...data.notes];
}

/** 单条事件是否 ≤ at（与内核 `keep_at` 同口径：无法解析的时刻保留，不静默丢素材）。 */
export function eventAtOrBefore(ev: ArchEvent, at: string): boolean {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return true;
  const t = Date.parse(ev.at);
  return !Number.isFinite(t) || t <= atMs;
}

/** 历史事件过滤（`at ≤ t`）。 */
export function filterEventsUpTo(events: ArchEvent[], at: string): ArchEvent[] {
  return events.filter((e) => eventAtOrBefore(e, at));
}

/** 回放态的功能层图（D26 v1：代码层不回放——扫描态是引擎缓存无历史，nodes/edges 恒空；
 *  mounts 按历史挂载文件去重建算，与 buildProjectSpec 的缺省口径同源）。 */
export function replayGraph(data: ReplayResult): Graph {
  const features: Feature[] = data.features ?? [];
  const mounts: Record<string, number> = {};
  for (const f of features) mounts[f.id] = new Set(f.files).size;
  return {
    project: data.project,
    layers: ['feature'],
    features,
    nodes: [],
    edges: [],
    mounts,
    head: null,
    dirty: false,
    uncommitted: null,
    reanchor: false,
    reanchor_ratio: null,
    reanchor_mappings: [],
    timings: { scan_ms: 0, parse_ms: 0, graph_ms: 0, total_ms: 0 },
  };
}

/** 回放态健康徽标数据（buildProjectSpec 的 healths 参数；与 healthsForCanvas 同形状）。 */
export function replayHealthMap(
  data: ReplayResult,
): Map<string, { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance?: string | null } }> {
  const out = new Map<string, { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance?: string | null } }>();
  for (const h of data.health as CheckFeatureHealth[]) {
    out.set(h.feature, { state: h.state, last_ok: h.last_ok, ...(h.waiver ? { waiver: h.waiver } : {}) });
  }
  return out;
}

/** 写端点只读闸（M3 R5a）：回放期间一切 POST 在传输层直接拒绝、**不发请求**
 *  （硬保证——「写端点不发请求」断言覆盖的对象；工具条/画布写入口另在 UI 层禁用）。 */
export interface WriteGate {
  blocked: boolean;
}

/** 包一层传输：`get` 原样透传；`post` 在闸打开时拒绝（回放中），绝不触达网络。 */
export function gatedTransport(t: Transport, gate: WriteGate): Transport {
  return {
    kind: t.kind,
    describe: t.describe,
    detail: t.detail,
    get: (path) => t.get(path),
    post: (path, body) => {
      if (gate.blocked) {
        return Promise.reject(new KernelError(
          'replay_readonly',
          '回放中为只读，写操作已停用；点横幅「点此返回当前」退出',
          403,
        ));
      }
      return t.post(path, body);
    },
    // 事件推送（P6）是只读通道：原样透传（回放闸只挡写；回放视图按事件时刻自行过滤实时事件）。
    ...(t.openEventStream ? { openEventStream: t.openEventStream.bind(t) } : {}),
  };
}
