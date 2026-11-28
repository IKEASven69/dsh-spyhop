/**
 * 重锚横幅状态（F5，PLAN §6；原型 banner :421/:180 同款滑入横幅）。
 *
 * 职责边界（docs/api-contract.md §4）：失效检测（30% 阈值、rename 缓存）全在引擎（K8 实装），
 * 前端只消费 graph meta——`reanchor === true` 或 `reanchor_ratio ≥ 阈值` 就显示横幅，绝不自己
 * 推算失效比例；引擎不提供（当前 K8 之前恒 reanchor=false、无 ratio）就不显示。
 * 「确认重锚」把引擎给的 mappings 原样回传 POST /api/reanchor/confirm，确认后才改写协议文件。
 */
import type { Graph, ReanchorMapping } from './model/types.ts';

/** 展示阈值：与引擎 K8 的 30% 口径一致（PLAN §8 验收 6）；只用于双保险，判定以引擎 reanchor 为主。 */
export const REANCHOR_SHOW_RATIO = 0.3;

export interface ReanchorBannerState {
  /** 引擎给出的失效比例（0-1）；缺省 null = 引擎只置了 reanchor 标志。 */
  ratio: number | null;
  /** 引擎检测到的改名候选，原样回传 confirm；缺省空 = 引擎未给出映射。 */
  mappings: ReanchorMapping[];
}

/** 横幅纯函数：由 graph meta 推导横幅状态；引擎未判定需要重锚时为 null。 */
export function bannerOf(graph: Pick<Graph, 'reanchor' | 'reanchor_ratio' | 'reanchor_mappings'>): ReanchorBannerState | null {
  const ratio = typeof graph.reanchor_ratio === 'number' && Number.isFinite(graph.reanchor_ratio) ? graph.reanchor_ratio : null;
  const flagged = graph.reanchor === true || (ratio !== null && ratio >= REANCHOR_SHOW_RATIO);
  if (!flagged) return null;
  return { ratio, mappings: graph.reanchor_mappings ?? [] };
}

/** 失效比例展示为百分比（33.3% 这种一位小数；null 不展示数字）。 */
export function ratioText(ratio: number | null): string | null {
  if (ratio === null) return null;
  return `${Math.round(ratio * 1000) / 10}%`;
}

/** 横幅文案（原型 :1157 风格：一句话 + 细节；警示图标由横幅 DOM 层用 SVG 画，S4 禁 emoji）。
 *  尾句按对照表 #8 白话化：不出现「改名映射 / 改写 .archmap/」等内部口径。 */
export function bannerText(projectName: string, state: ReanchorBannerState): string {
  const pct = ratioText(state.ratio);
  const sample = state.mappings.length ? `（如 ${shortKey(state.mappings[0].from)} → ${shortKey(state.mappings[0].to)}）` : '';
  const head = pct
    ? `「${projectName}」的布局坐标与当前图对不上：${pct} 的已存坐标失效${sample}`
    : `「${projectName}」检测到未确认的重命名${sample}`;
  return `${head}。确认后会把改名前保存的卡片位置挪到改名后的文件/功能上，并更新项目档案。`;
}

/** confirm 请求体：mappings 原样透传引擎 meta，前端不增删改。 */
export function confirmPayload(project: string, mappings: ReanchorMapping[]): { project: string; mappings: ReanchorMapping[] } {
  return { project, mappings: mappings.map((m) => ({ from: m.from, to: m.to })) };
}

function shortKey(key: string): string {
  return key.replace(/^(feature|file|dir):/, '');
}
