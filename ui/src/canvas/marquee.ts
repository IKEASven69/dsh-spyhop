/**
 * 橡皮筋框选（F4，PLAN §6）：世界坐标选框 × 画布卡片 → 命中的卡片。
 * 纯函数供渲染层与单测共用；命中规则 = 选框与卡片矩形有面积重叠（贴边不算）。
 * 缺省只命中文件卡（`kind === 'file'`）——建功能的原料是文件，功能卡/目录卡不参与多选；
 * 0.2.0 P5 画布批注传三类（feature/file/task）——两套命中集互斥（批注模式 ↔ Shift 框选建功能）。
 */
import type { Rect } from './camera.ts';

export interface MarqueeCard {
  /** DOM 内卡片 id（`<项目>|<节点 key>`）。 */
  id: string;
  project: string;
  kind: string;
  rect: Rect;
}

/** 任意拖动方向归一成正矩形（宽高非负；零尺寸允许，代表一次点击）。 */
export function normalizeRect(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

function overlaps(a: Rect, b: Rect): boolean {
  // 有面积重叠：一维开区间同时相交；贴边（重叠宽或高为 0）不算命中。
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** 命中的卡片 id 列表（按 id 字典序，结果确定；跨项目的命中一并返回，归属判断归调用方）。
 *  `kinds` = 参与命中的卡种（缺省只文件——建功能口径；批注模式传 ['feature','file','task']）。 */
export function marqueeHits(box: Rect, cards: MarqueeCard[], kinds: readonly string[] = ['file']): string[] {
  if (box.w <= 0 || box.h <= 0) return [];
  return cards
    .filter((c) => kinds.includes(c.kind) && overlaps(box, c.rect))
    .map((c) => c.id)
    .sort();
}
