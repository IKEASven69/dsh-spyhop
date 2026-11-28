/**
 * heat.ts —— 画布活动热度（0.2.0 P4「画布活动热度」）：功能节点「最近被动过」热度标记的纯现算。
 * 数据源 = 既有 GET /api/events 事件缓存（events.jsonl 只追加事件流），零新端点零协议改动。
 *
 * 口径（现算、只读）：
 * - 时间窗：最近 HEAT_WINDOW_DAYS 天（常量可调）内、时刻能读出来的事件；读不出时刻的事件
 *   不猜、不计（如实跳过）。
 * - 命中：事件 refs 命中该功能（refs.feature = 功能 id）或其挂载文件（refs.file ∈ 功能 files[]）
 *   ——「最近被动过」看的是事实（谁动了哪），不看意图。
 * - 无命中不出热度标记；只读项目本来就没有事件缓存（契约：只读项目事件流恒空）——如实不显示。
 * - 聚合一次现算：featureHeat 单遍扫事件建 per-功能清单；呈现层按 events/功能缓存引用缓存结果，
 *   缓存变更（换引用）才重算，不每次渲染全量扫。
 *
 * 测试分层（仓库惯例）：本模块纯函数 → heat.test.ts（node --test）；DOM 呈现与页面接入
 * → tools/ui_smoke.py 真浏览器。
 */
import type { ArchEvent } from './model/types.ts';

/** 热度时间窗（天）：窗口内有事件动过才算「最近被动过」。 */
export const HEAT_WINDOW_DAYS = 7;
/** 悬浮清单最多列几条（总条数照实报，超出的注明没列全）。 */
export const HEAT_ACTIONS_MAX = 5;

/** 一条「被动过」的记录（谁/何时/干了什么——events 的 actor/at/sum 原样）。 */
export interface HeatAction {
  at: string;
  actor: string;
  sum: string;
  kind: string;
}

/** 一个功能的热度聚合。 */
export interface FeatureHeat {
  /** 窗口内命中事件总数。 */
  count: number;
  /** 最近在前（最多 HEAT_ACTIONS_MAX 条）。 */
  actions: HeatAction[];
}

/** 单条事件是否与该功能相关：refs.feature 命中功能 id / refs.file 命中其挂载文件。 */
export function eventTouchesFeature(ev: ArchEvent, fid: string, files: ReadonlySet<string>): boolean {
  const refs = (ev.refs ?? {}) as Record<string, unknown>;
  const f = refs.feature;
  if (typeof f === 'string' && f.trim() === fid) return true;
  const file = refs.file;
  if (typeof file === 'string') {
    const p = file.trim().replace(/^file:/, '');
    if (p && files.has(p)) return true;
  }
  return false;
}

/**
 * 热度聚合（纯函数，单遍扫事件）：窗口内命中该功能/其挂载文件的事件 → 每功能热度。
 * 无命中的功能不进结果（呈现层据此「无事件不显示」）；结果确定（同输入同输出）。
 */
export function featureHeat(
  events: ArchEvent[],
  features: { id: string; files: string[] }[],
  now: number,
  windowDays: number = HEAT_WINDOW_DAYS,
): Map<string, FeatureHeat> {
  const since = now - windowDays * 86_400_000;
  const byId = new Map(features.map((f) => [f.id, f]));
  // 文件 → 所属功能（挂载文件命中口径；同文件多归属逐个计）。
  const fileOwners = new Map<string, string[]>();
  for (const f of features) {
    for (const file of new Set(f.files)) {
      const list = fileOwners.get(file) ?? [];
      list.push(f.id);
      fileOwners.set(file, list);
    }
  }
  const hits = new Map<string, HeatAction[]>();
  for (const ev of events) {
    const ms = Date.parse(ev.at);
    if (!Number.isFinite(ms)) continue; // 时刻读不出来：不猜不计
    if (ms < since) continue;
    const refs = (ev.refs ?? {}) as Record<string, unknown>;
    const targets = new Set<string>();
    const f = refs.feature;
    if (typeof f === 'string' && byId.has(f.trim())) targets.add(f.trim());
    const file = refs.file;
    if (typeof file === 'string') {
      for (const fid of fileOwners.get(file.trim().replace(/^file:/, '')) ?? []) targets.add(fid);
    }
    for (const fid of targets) {
      const list = hits.get(fid) ?? [];
      list.push({ at: ev.at, actor: ev.actor, sum: ev.sum, kind: ev.kind });
      hits.set(fid, list);
    }
  }
  const out = new Map<string, FeatureHeat>();
  for (const [fid, list] of hits) {
    // 最近在前（同刻保持事件原序——Array#sort 稳定）。
    list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    out.set(fid, { count: list.length, actions: list.slice(0, HEAT_ACTIONS_MAX) });
  }
  return out;
}

/** 热度角标文字：「最近动过 N 次」。 */
export function heatBadgeText(h: FeatureHeat): string {
  return `最近动过 ${h.count} 次`;
}

/** 时刻的短格式（`2026-11-24 10:32`）；读不出来如实「时间未知」。 */
export function heatTimeText(at: string): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return '时间未知';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 一条动作行（谁 · 何时 · 干了什么——events 的 actor/at/sum）。 */
export function heatActionLine(a: HeatAction): string {
  return `${a.actor || '（未记录）'} · ${heatTimeText(a.at)} · ${a.sum}`;
}

/** 悬浮清单白话（角标 title）：总条数 + 最近动作列表（最多 HEAT_ACTIONS_MAX 条，没列全如实注明）。 */
export function heatTitle(h: FeatureHeat, windowDays: number = HEAT_WINDOW_DAYS): string {
  const lines = [
    `最近 ${windowDays} 天动过 ${h.count} 次（最近在前）：`,
    ...h.actions.map(heatActionLine),
  ];
  if (h.count > h.actions.length) {
    lines.push(`（共 ${h.count} 条，这里只列最近 ${h.actions.length} 条；完整记录在时间线页）`);
  }
  return lines.join('\n');
}
