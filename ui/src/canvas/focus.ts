/**
 * 亮灯聚焦布局（第 5 轮 S3-2 评审返工）：文件级波及的子图按跳数归拢成「源头 → 一跳列 → 二跳列 …」
 * 的分层传播图，让波及子图完整落进视口。为什么需要它：真实仓文件级的自然版式是单列散布
 * （hippo 演示源的 11 张波及卡散在约 1.5 万 px 高的竖列里），自然 fitView 压到缩放下限也只能
 * 露出 2 张——「传播叙事断裂」。归拢是临时显示坐标，不写回 layout.json（退出波及即还原）。
 *
 * 纯函数：输入源头矩形、各跳卡片（含实测尺寸）与可用视口，输出各卡临时位置与舞台边界。
 * 排布在 LR（按跳分列，宽视口）/ TB（按跳分行，窄视口）× 换行上限的候选里枚举，
 * 取「能放进可用视口的最大缩放」者——涟漪层次的最大可读性是唯一目标；平手偏 LR（阅读方向）。
 */
import { clamp, type Rect, type Viewport } from './camera.ts';

/** 跳带（一跳一列/一行）之间的间距：给流动波及边 + 箭头留呼吸。 */
export const FOCUS_BAND_GAP = 64;
/** 同跳内卡片净距（列内纵向 / 行内横向 / 换行子列横向）。 */
export const FOCUS_INNER_GAP = 24;
/** TB 纵排时跳行之间的间距。 */
export const FOCUS_ROW_GAP = 48;
/** 舞台 = 子图包围盒向四周外扩此余量（涟漪圈 +11 / 辉光 24 / 边框 1.5 的呼吸位）。 */
export const FOCUS_STAGE_PAD = 28;

export interface FocusItem {
  id: string;
  /** BFS 跳数（1 起）。 */
  hop: number;
  w: number;
  h: number;
}

export interface FocusPlan {
  /** 波及卡的临时显示位置（源头不在其中——源头钉在原位，是涟漪的锚点）。 */
  pos: Map<string, { x: number; y: number }>;
  /** 舞台边界（子图包围盒 + FOCUS_STAGE_PAD）：罩板镂空、徽章锚定、幽灵清场都用它。 */
  stage: Rect;
}

export type FocusOrientation = 'lr' | 'tb';

interface Candidate {
  orientation: FocusOrientation;
  /** 每列/每行容纳的卡数上限（换行粒度）。 */
  limit: number;
  /** 相对源头锚点的包围盒（不含舞台余量）。 */
  bounds: Rect;
  pos: Map<string, { x: number; y: number }>;
}

function chunk<T>(items: T[], limit: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += Math.max(1, limit)) out.push(items.slice(i, i + Math.max(1, limit)));
  return out;
}

function place(
  src: Rect,
  groups: FocusItem[][],
  orientation: FocusOrientation,
  limit: number,
): Candidate {
  const pos = new Map<string, { x: number; y: number }>();
  let minX = src.x;
  let minY = src.y;
  let maxX = src.x + src.w;
  let maxY = src.y + src.h;
  if (orientation === 'lr') {
    // 源头列 → 一跳列 → 二跳列 …：各列纵向居中在源头中线上（graphviz dot 的分层观感）。
    const cy = src.y + src.h / 2;
    let x = src.x + src.w + FOCUS_BAND_GAP;
    for (const group of groups) {
      const cols = chunk(group, limit);
      for (const col of cols) {
        const colW = Math.max(...col.map((c) => c.w));
        const colH = col.reduce((s, c) => s + c.h, 0) + FOCUS_INNER_GAP * (col.length - 1);
        let y = Math.round(cy - colH / 2);
        for (const c of col) {
          pos.set(c.id, { x, y });
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + colW);
          maxY = Math.max(maxY, y + c.h);
          y += c.h + FOCUS_INNER_GAP;
        }
        x += colW + FOCUS_INNER_GAP;
      }
      x += FOCUS_BAND_GAP - FOCUS_INNER_GAP; // 跳带之间拉开（覆盖上一组的尾随净距）
    }
  } else {
    // 源头行 → 一跳行 → …：各行横向居中在源头中轴上；窄视口（宽 < 高）常胜出。
    const cx = src.x + src.w / 2;
    let y = src.y + src.h + FOCUS_ROW_GAP;
    for (const group of groups) {
      const rows = chunk(group, limit);
      for (const row of rows) {
        const rowH = Math.max(...row.map((c) => c.h));
        const rowW = row.reduce((s, c) => s + c.w, 0) + FOCUS_INNER_GAP * (row.length - 1);
        let x = Math.round(cx - rowW / 2);
        for (const c of row) {
          pos.set(c.id, { x, y });
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + c.w);
          maxY = Math.max(maxY, y + rowH);
          x += c.w + FOCUS_INNER_GAP;
        }
        y += rowH + FOCUS_INNER_GAP;
      }
      y += FOCUS_ROW_GAP - FOCUS_INNER_GAP;
    }
  }
  return { orientation, limit, bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, pos };
}

function inflate(b: Rect, pad: number): Rect {
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

/**
 * 聚焦布局。`budget` 是减去抽屉预留、徽章顶部预留与画布呼吸后的可用屏幕区（CSS px）；
 * 候选打分 = 把候选包围盒放进 budget 的最大缩放（clamp 到 [minZ, maxZ]），
 * 平手时依次偏 LR、更小换行上限、更小面积。
 */
export function focusLayout(
  src: Rect,
  items: FocusItem[],
  budget: Viewport,
  opt: { minZ: number; maxZ: number; pad: number; topReserve: number },
): FocusPlan {
  const hops = [...new Set(items.map((c) => c.hop))].sort((a, b) => a - b);
  const groups = hops.map((hop) =>
    items.filter((c) => c.hop === hop).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
  const maxN = Math.max(1, ...groups.map((g) => g.length));
  const usable = {
    w: Math.max(120, budget.w - opt.pad * 2),
    h: Math.max(80, budget.h - opt.topReserve - opt.pad * 2),
  };
  let best: Candidate | null = null;
  // 字典序打分：先最大可读缩放，平手偏 LR（阅读方向）、更小换行上限、更小面积。
  let bestKey: number[] | null = null;
  const lexLess = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  };
  for (const orientation of ['lr', 'tb'] as const) {
    for (let limit = 1; limit <= maxN; limit++) {
      const cand = place(src, groups, orientation, limit);
      const z = clamp(Math.min(usable.w / cand.bounds.w, usable.h / cand.bounds.h), opt.minZ, opt.maxZ);
      const area = cand.bounds.w * cand.bounds.h;
      const key = [z, orientation === 'lr' ? 1 : 0, -limit, -area];
      if (!bestKey || lexLess(bestKey, key)) {
        best = cand;
        bestKey = key;
      }
    }
  }
  const picked = best ?? place(src, groups, 'lr', maxN);
  return { pos: picked.pos, stage: inflate(picked.bounds, FOCUS_STAGE_PAD) };
}

/** 前向传播边判定：波及图只画「跳数恰好 +1」的边（BFS 树的传播路径）；同跳/回边是噪音。 */
export function isForwardHop(fromHop: number, toHop: number): boolean {
  return toHop === fromHop + 1;
}
