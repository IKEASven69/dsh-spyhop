/** 画布相机：屏幕坐标 = 世界坐标 × z + (x, y)。对应原型 px/py/z（canvas-workbench-proto.html :2584-2622）。 */
import type { Camera, Pos } from '../model/types.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Viewport {
  w: number;
  h: number;
}

/** 滚轮/按钮缩放范围（原型 :2618；S2 放宽下限 0.4→0.25，让 LOD 色块档 z<30% 可达）。 */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 2;

export const IDENTITY: Camera = { x: 0, y: 0, z: 1 };

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 以屏幕点 pivot 为不动点缩放。 */
export function zoomAt(cam: Camera, factor: number, pivot: Pos, lo = ZOOM_MIN, hi = ZOOM_MAX): Camera {
  const z = clamp(cam.z * factor, lo, hi);
  const k = z / cam.z;
  return { x: pivot.x - (pivot.x - cam.x) * k, y: pivot.y - (pivot.y - cam.y) * k, z };
}

export function panBy(cam: Camera, dx: number, dy: number): Camera {
  return { x: cam.x + dx, y: cam.y + dy, z: cam.z };
}

export function toWorld(cam: Camera, p: Pos): Pos {
  return { x: (p.x - cam.x) / cam.z, y: (p.y - cam.y) / cam.z };
}

export function toScreen(cam: Camera, p: Pos): Pos {
  return { x: p.x * cam.z + cam.x, y: p.y * cam.z + cam.y };
}

export interface FitOptions {
  minZ: number;
  maxZ: number;
  pad: number;
}

/** 适应画布（原型 fit：z ∈ [0.7, 1]、边距 48；内容放不下时贴左上而不是硬居中）。 */
export const FIT: FitOptions = { minZ: 0.7, maxZ: 1, pad: 48 };
/** 总览（原型 overview：用户主动操作，允许缩到 0.2，边距 40，始终居中）。 */
export const OVERVIEW: FitOptions = { minZ: 0.2, maxZ: 1, pad: 40 };

export function fitBounds(b: Rect, vp: Viewport, opt: FitOptions, centerAlways = false): Camera {
  if (b.w <= 0 || b.h <= 0) return { ...IDENTITY };
  const z = clamp(Math.min((vp.w - opt.pad) / b.w, (vp.h - opt.pad) / b.h), opt.minZ, opt.maxZ);
  const half = opt.pad / 2;
  const fitsX = b.w * z < vp.w - opt.pad;
  const fitsY = b.h * z < vp.h - opt.pad;
  const x = centerAlways || fitsX ? (vp.w - b.w * z) / 2 - b.x * z : half - b.x * z;
  const y = centerAlways || fitsY ? (vp.h - b.h * z) / 2 - b.y * z : half - b.y * z;
  return { x, y, z };
}

/**
 * 以一张卡片为中心平移相机（S3 波及 fitView 用：波及子图放不下、z 压到下限时，按联合边界居中
 * 会把画框落在子图中间的空白区——离群波及卡把边界拉宽，画框里只剩无关卡。此时改为以选中源头卡
 * 为中心：波及故事的主角与它周边的波及卡保证同框，其余波及向四周延伸出画框）。
 */
export function centerOn(cam: Camera, r: Rect, vp: Viewport): Camera {
  return {
    x: vp.w / 2 - (r.x + r.w / 2) * cam.z,
    y: vp.h / 2 - (r.y + r.h / 2) * cam.z,
    z: cam.z,
  };
}

/**
 * 波及舞台 fitView（S3-2）：在 fitBounds（始终居中）之上预留视口顶部一条给悬浮波及徽章的呼吸带，
 * 舞台在剩余区域里居中后整体下移半条带——徽章骑在舞台顶边时不再压住卡片。
 */
export function fitFocus(b: Rect, vp: Viewport, opt: FitOptions, topReserve = 0): Camera {
  const inner: Viewport = { w: vp.w, h: Math.max(120, vp.h - topReserve) };
  const cam = fitBounds(b, inner, opt, true);
  return { ...cam, y: cam.y + topReserve / 2 };
}

export function cameraCss(cam: Camera): string {
  return `translate(${round(cam.x)}px, ${round(cam.y)}px) scale(${round(cam.z, 4)})`;
}

export function round(v: number, digits = 2): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

export function sameCamera(a: Camera | null, b: Camera | null): boolean {
  if (!a || !b) return a === b;
  return round(a.x) === round(b.x) && round(a.y) === round(b.y) && round(a.z, 4) === round(b.z, 4);
}
