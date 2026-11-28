/** 连线几何（移植原型 canvas-workbench-proto.html :980-1009）：纯函数，输入卡片矩形，输出 SVG path。 */
import type { Rect } from './camera.ts';

export type LabelMode = 'h' | 'v' | 'c';

export interface Curve {
  d: string;
  /** 标签锚点。 */
  mx: number;
  my: number;
  m: LabelMode;
}

/** 功能卡标题行的纵向锚点偏移（原型 flowCurve 的 y+38）。 */
export const FLOW_Y = 38;

const n = (v: number) => Math.round(v * 10) / 10;

export function anchors(a: Rect, b: Rect): { p1: [number, number]; p2: [number, number]; m: 'h' | 'v' } {
  const ca: [number, number] = [a.x + a.w / 2, a.y + a.h / 2];
  const cb: [number, number] = [b.x + b.w / 2, b.y + b.h / 2];
  const dx = cb[0] - ca[0];
  const dy = cb[1] - ca[1];
  if (Math.abs(dx) > Math.abs(dy)) {
    return { p1: [dx > 0 ? a.x + a.w : a.x, ca[1]], p2: [dx > 0 ? b.x : b.x + b.w, cb[1]], m: 'h' };
  }
  return { p1: [ca[0], dy > 0 ? a.y + a.h : a.y], p2: [cb[0], dy > 0 ? b.y : b.y + b.h], m: 'v' };
}

export function curve(a: Rect, b: Rect): Curve {
  const r = anchors(a, b);
  const [x1, y1] = r.p1;
  const [x2, y2] = r.p2;
  let d: string;
  if (r.m === 'h') {
    const mx = (x1 + x2) / 2;
    d = `M${n(x1)},${n(y1)} C${n(mx)},${n(y1)} ${n(mx)},${n(y2)} ${n(x2)},${n(y2)}`;
  } else {
    const my = (y1 + y2) / 2;
    d = `M${n(x1)},${n(y1)} C${n(x1)},${n(my)} ${n(x2)},${n(my)} ${n(x2)},${n(y2)}`;
  }
  return { d, mx: (x1 + x2) / 2, my: (y1 + y2) / 2, m: r.m };
}

/** 功能 → 功能流向：横向时两端都取卡片标题行高度，等高时画直线。 */
export function flowCurve(a: Rect, b: Rect): Curve {
  const r = anchors(a, b);
  if (r.m === 'h') {
    const x1 = r.p1[0];
    const x2 = r.p2[0];
    const y1 = a.y + Math.min(FLOW_Y, a.h / 2);
    const y2 = b.y + Math.min(FLOW_Y, b.h / 2);
    if (Math.abs(y1 - y2) < 1) return { d: `M${n(x1)},${n(y1)} L${n(x2)},${n(y2)}`, mx: (x1 + x2) / 2, my: y1, m: 'h' };
    const mx = (x1 + x2) / 2;
    return { d: `M${n(x1)},${n(y1)} C${n(mx)},${n(y1)} ${n(mx)},${n(y2)} ${n(x2)},${n(y2)}`, mx, my: (y1 + y2) / 2, m: 'h' };
  }
  return curve(a, b);
}

/** 功能卡 → 卫星卡的主干/挂载线：卫星在下方时底边中点 → 顶边中点；卫星在上方（上排功能向上排的列）时反过来。 */
export function attach(f: Rect, s: Rect): string {
  const above = s.y + s.h <= f.y;
  const x1 = f.x + f.w / 2;
  const y1 = above ? f.y : f.y + f.h;
  const x2 = s.x + s.w / 2;
  const y2 = above ? s.y + s.h : s.y;
  if (Math.abs(x1 - x2) < 2) return `M${n(x1)},${n(y1)} L${n(x2)},${n(y2)}`;
  const my = (y1 + y2) / 2;
  return `M${n(x1)},${n(y1)} C${n(x1)},${n(my)} ${n(x2)},${n(my)} ${n(x2)},${n(y2)}`;
}

/** 卫星卡侧边 → 另一张功能卡侧边（共享文件的旁路线）。 */
export function sideLink(s: Rect, f: Rect): Curve {
  const right = f.x + f.w / 2 > s.x + s.w / 2;
  const sx = right ? s.x + s.w : s.x;
  const sy = s.y + s.h / 2;
  const ex = right ? f.x : f.x + f.w;
  const ey = f.y + f.h * 0.74;
  const cx = (sx + ex) / 2;
  return { d: `M${n(sx)},${n(sy)} C${n(cx)},${n(sy)} ${n(cx)},${n(ey)} ${n(ex)},${n(ey)}`, mx: cx, my: (sy + ey) / 2, m: 'c' };
}

export function unionBounds(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}
