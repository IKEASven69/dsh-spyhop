/**
 * 布局（纯函数）：已保存坐标优先；没有坐标的节点——项目已有用户布局时挂到连接最多的已定位邻居旁，
 * 否则按自动版式放置——再做防重叠下推（PLAN D6「存活节点保留坐标，新节点放在连接最多的邻居旁」）。
 * 版式参照原型：功能主行 x = 40 + i·256，卫星列在功能卡下方 56px 起逐张下排（canvas-workbench-proto.html :954-975）。
 * 坐标一律是项目内局部坐标（layout.json 存的就是它）；多项目时由 stackFrames 给出各项目原点。
 */
import type { Pos } from '../model/types.ts';
import type { Rect } from './camera.ts';
import { overlaps } from './geometry.ts';
import type { FeatureFlow, ProjectSpec } from './scene.ts';

export interface Size {
  w: number;
  h: number;
}

export const LEFT = 40;
/** 功能列步进 = 卡宽 200 + 净距 72（第 5 轮 S2 评审口径「模块间距 72px」）：自动主行、上排、
 *  「新节点挂连接最多的已定位邻居」落位（layoutProject ②）都用它，净距随之一致。 */
export const COL_W = 272;
export const UPPER_Y = 12;
export const MAIN_Y = 40;
export const MAIN_Y_WITH_UPPER = 170;
export const COLUMN_DROP = 56;
/** 卫星列内文件卡的纵向净距（同功能文件紧凑成列）。 */
export const STACK_GAP = 18;
/** 模块级目录汇总卡的纵向净距（评审口径：模块间距 72px——拉远看结构时目录卡彼此留呼吸空隙）。 */
export const DIR_GAP = 72;
export const PLACE_GAP = 24;
export const CLEARANCE = 12;
export const DEFAULT_SIZE: Size = { w: 200, h: 80 };

/** 功能流向分层：最长路径；有环时按 DFS 次序去掉回边，结果确定。 */
export function featureRanks(ids: string[], flows: FeatureFlow[]): Map<string, number> {
  const known = new Set(ids);
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const f of flows) {
    if (f.from !== f.to && known.has(f.from) && known.has(f.to) && !adj.get(f.from)!.includes(f.to)) {
      adj.get(f.from)!.push(f.to);
    }
  }
  const color = new Map<string, number>();
  const dag = new Map<string, string[]>(ids.map((id) => [id, []]));
  const visit = (u: string) => {
    color.set(u, 1);
    for (const v of adj.get(u)!) {
      const c = color.get(v) ?? 0;
      if (c === 1) continue; // 回边：成环，丢弃
      dag.get(u)!.push(v);
      if (c === 0) visit(v);
    }
    color.set(u, 2);
  };
  for (const id of ids) if (!color.get(id)) visit(id);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const vs of dag.values()) for (const v of vs) indeg.set(v, indeg.get(v)! + 1);
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => indeg.get(id) === 0);
  while (queue.length) {
    const u = queue.shift()!;
    for (const v of dag.get(u)!) {
      rank.set(v, Math.max(rank.get(v)!, rank.get(u)! + 1));
      indeg.set(v, indeg.get(v)! - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  return rank;
}

/**
 * 功能自动版式：有流向的功能按层排主行（每层第一个进主行）；同层其余的放上排，
 * 位置在它的主要前驱正上方（原型 :494 的「发布/通知」在「月文件台账」上方），被占则右移；
 * 没有流向的功能接在主行末尾。
 */
export function autoFeatureSlots(ids: string[], flows: FeatureFlow[]): Map<string, Pos> {
  const known = new Set(ids);
  const connected = new Set<string>();
  for (const f of flows) {
    if (f.from !== f.to && known.has(f.from) && known.has(f.to)) {
      connected.add(f.from);
      connected.add(f.to);
    }
  }
  const rank = featureRanks(ids, flows);
  const maxRank = Math.max(0, ...ids.filter((id) => connected.has(id)).map((id) => rank.get(id)!));
  const main: string[] = [];
  const upper: string[] = [];
  for (let r = 0; r <= maxRank; r++) {
    const inRank = ids.filter((id) => connected.has(id) && rank.get(id) === r);
    if (inRank.length) {
      main.push(inRank[0]);
      upper.push(...inRank.slice(1));
    }
  }
  const row = [...main, ...ids.filter((id) => !connected.has(id))];
  const mainY = upper.length ? MAIN_Y_WITH_UPPER : MAIN_Y;
  const out = new Map<string, Pos>();
  row.forEach((id, i) => out.set(id, { x: LEFT + i * COL_W, y: mainY }));
  const upperTaken = new Set<number>();
  const colOf = (id: string) => {
    const p = out.get(id);
    return p ? Math.round((p.x - LEFT) / COL_W) : null;
  };
  for (const id of upper) {
    // 首选：引用数最多的已放置前驱的正上方；没有前驱（同层的多个源头）则放在其首个已放置后继的正上方。
    let best: { col: number; count: number; order: number } | null = null;
    for (const f of flows) {
      if (f.to !== id || f.from === id) continue;
      const col = colOf(f.from);
      if (col === null) continue;
      const order = ids.indexOf(f.from);
      if (!best || f.count > best.count || (f.count === best.count && order < best.order)) {
        best = { col, count: f.count, order };
      }
    }
    let col = best?.col ?? null;
    if (col === null) {
      for (const f of flows) {
        if (f.from === id && f.to !== id && colOf(f.to) !== null) {
          col = colOf(f.to);
          break;
        }
      }
    }
    let c = col ?? row.length;
    while (upperTaken.has(c)) c += 1;
    upperTaken.add(c);
    out.set(id, { x: LEFT + c * COL_W, y: UPPER_Y });
  }
  return out;
}

/** 从候选点开始，若与已放置矩形重叠就下推到其下方，直到空位。 */
export function findFree(candidate: Pos, size: Size, placed: Rect[]): Pos {
  let y = candidate.y;
  for (let i = 0; i < 1000; i++) {
    const r = { x: candidate.x, y, w: size.w, h: size.h };
    const hit = placed.find((p) => overlaps(r, p, CLEARANCE));
    if (!hit) return { x: candidate.x, y };
    y = hit.y + hit.h + PLACE_GAP;
  }
  return { x: candidate.x, y };
}

/** 同 findFree，但向上让位（上排功能的卫星列向上排）。 */
export function findFreeUp(candidate: Pos, size: Size, placed: Rect[]): Pos {
  let y = candidate.y;
  for (let i = 0; i < 1000; i++) {
    const r = { x: candidate.x, y, w: size.w, h: size.h };
    const hit = placed.find((p) => overlaps(r, p, CLEARANCE));
    if (!hit) return { x: candidate.x, y };
    y = hit.y - PLACE_GAP - size.h;
  }
  return { x: candidate.x, y };
}

export function layoutProject(spec: ProjectSpec, sizes: Map<string, Size>, saved: Record<string, Pos>): Map<string, Pos> {
  const sizeOf = (id: string) => sizes.get(id) ?? DEFAULT_SIZE;
  const out = new Map<string, Pos>();
  const placed: Rect[] = [];
  const put = (id: string, p: Pos) => {
    out.set(id, p);
    const s = sizeOf(id);
    placed.push({ x: p.x, y: p.y, w: s.w, h: s.h });
  };
  const cards = [...spec.features, ...spec.columns.flatMap((c) => c.cards), ...spec.extras];
  const hasSaved = cards.some((c) => saved[c.key]);
  // ① 已保存坐标一律原样保留。
  for (const c of cards) {
    const p = saved[c.key];
    if (p) put(c.id, { x: p.x, y: p.y });
  }
  // ② 功能卡：新功能挂到连接最多的已定位邻居右侧；全新项目走自动版式。
  const ids = spec.features.map((c) => c.key.slice('feature:'.length));
  const idToCard = new Map(spec.features.map((c) => [c.key.slice('feature:'.length), c.id]));
  const auto = autoFeatureSlots(ids, spec.flows);
  const autoMain = new Set<string>();
  const autoUpper = new Set<string>();
  for (const id of ids) {
    const cid = idToCard.get(id)!;
    if (out.has(cid)) continue;
    let candidate = auto.get(id)!;
    if (hasSaved) {
      let best: { pos: Pos; count: number } | null = null;
      for (const f of spec.flows) {
        const other = f.from === id ? f.to : f.to === id ? f.from : null;
        if (!other || other === id) continue;
        const pos = out.get(idToCard.get(other) ?? '');
        if (pos && (!best || f.count > best.count)) best = { pos, count: f.count };
      }
      if (best) candidate = { x: best.pos.x + COL_W, y: best.pos.y };
    }
    if (!hasSaved) (candidate.y === UPPER_Y ? autoUpper : autoMain).add(cid);
    put(cid, findFree(candidate, sizeOf(cid), placed));
  }
  // ③ 卫星列：自动版式下各列顶端对齐（主行最低卡底 + 56）；被拖过的功能按它自己的底边；
  //    上排功能（压在前驱正上方）的卫星列向上排，不压前驱那一列。
  let mainBottom = -Infinity;
  for (const cid of autoMain) mainBottom = Math.max(mainBottom, out.get(cid)!.y + sizeOf(cid).h);
  const columnTop = (fcid: string) => {
    const p = out.get(fcid)!;
    const own = p.y + sizeOf(fcid).h;
    return (autoMain.has(fcid) ? Math.max(own, mainBottom) : own) + COLUMN_DROP;
  };
  for (const col of spec.columns) {
    const fp = out.get(col.feature);
    if (!fp) continue;
    if (autoUpper.has(col.feature)) {
      let bottom = fp.y - COLUMN_DROP;
      for (const c of col.cards) {
        if (out.has(c.id)) continue;
        const s = sizeOf(c.id);
        const p = findFreeUp({ x: fp.x, y: bottom - s.h }, s, placed);
        put(c.id, p);
        bottom = p.y - STACK_GAP;
      }
      continue;
    }
    let y = columnTop(col.feature);
    for (const c of col.cards) {
      if (out.has(c.id)) continue;
      const p = findFree({ x: fp.x, y }, sizeOf(c.id), placed);
      put(c.id, p);
      y = p.y + sizeOf(c.id).h + STACK_GAP;
    }
  }
  // ④ 未归属目录汇总卡：放在最右一列之后。
  if (spec.extras.length) {
    let maxX = LEFT - COL_W;
    let top = -Infinity;
    for (const c of spec.features) {
      const p = out.get(c.id);
      if (!p) continue;
      maxX = Math.max(maxX, p.x);
      if (!autoUpper.has(c.id)) top = Math.max(top, columnTop(c.id));
    }
    const x = maxX + COL_W;
    let y = Number.isFinite(top) ? top : MAIN_Y;
    for (const c of spec.extras) {
      if (out.has(c.id)) continue;
      const p = findFree({ x, y }, sizeOf(c.id), placed);
      put(c.id, p);
      y = p.y + sizeOf(c.id).h + (c.kind === 'dir' ? DIR_GAP : STACK_GAP);
    }
  }
  // ⑤ 负间距兜底（样式走查 #5/#6）：已存坐标/拖动落点造成的卡片重叠（异形粘连、胶囊被盖）
  //    按卡片顺序做一次确定性下推——只动重叠者，正常布局（含卫星列 18px 紧凑净距）零改动，
  //    「拖动写回 / 坐标不丢 / 重载恢复」断言不受影响。拖拽释放的碰撞推挤同由此覆盖（落点重叠
  //    的卡在下一次渲染时被推开）。
  declutterCards(out, sizes);
  return out;
}

/** 卡片之间允许的最小净距（样式走查 #5 建议 24px）：仅用于重叠兜底推挤，不改变常规版式净距。 */
export const MIN_CARD_GAP = 24;

/** 确定性去重叠：按输入顺序，后面的卡与前面任一卡重叠时下推到其下方 MIN_CARD_GAP 处，直到无重叠。 */
export function declutterCards(pos: Map<string, Pos>, sizes: Map<string, Size>): void {
  const ids = [...pos.keys()];
  const sizeOf = (id: string) => sizes.get(id) ?? DEFAULT_SIZE;
  const rectOf = (id: string): Rect => {
    const p = pos.get(id)!;
    const s = sizeOf(id);
    return { x: p.x, y: p.y, w: s.w, h: s.h };
  };
  for (let pass = 0; pass < 300; pass++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      const ra = rectOf(ids[i]!);
      for (let j = i + 1; j < ids.length; j++) {
        const idJ = ids[j]!;
        const rb = rectOf(idJ);
        if (!overlaps(ra, rb, 0)) continue;
        pos.get(idJ)!.y = ra.y + ra.h + MIN_CARD_GAP;
        moved = true;
      }
    }
    if (!moved) return;
  }
}

// ---- 多项目框（原型 renderFrames :927-948） ----

export const FRAME_X = 16;
export const FRAME_TOP = 16;
export const FRAME_PAD_X = 18;
export const FRAME_HEAD = 52;
export const FRAME_PAD_B = 32;
export const FRAME_GAP = 44;
export const FRAME_MIN_W = 640;

export interface FrameBox {
  project: string;
  /** 单项目时为 null（不画框）。 */
  rect: Rect | null;
  /** 项目局部坐标原点在世界坐标中的位置。 */
  origin: Pos;
}

/** 单项目不画框、原点 (0,0)；多项目纵向堆叠、等宽（原型 renderFrames :924-948 三框同宽，下限 640）。 */
export function stackFrames(contents: { project: string; bounds: Rect | null }[]): FrameBox[] {
  if (contents.length === 1) return [{ project: contents[0].project, rect: null, origin: { x: 0, y: 0 } }];
  // 各项目内容需要的宽度 → 取最大者统一：小项目不缩窄（等宽整饬，与原型一致）。
  const widths = contents.map((c) => {
    const b = c.bounds ?? { x: LEFT, y: MAIN_Y, w: DEFAULT_SIZE.w, h: DEFAULT_SIZE.h };
    return b.x + b.w - Math.min(0, b.x) + 2 * FRAME_PAD_X;
  });
  const w = Math.max(FRAME_MIN_W, ...widths);
  const out: FrameBox[] = [];
  let y = FRAME_TOP;
  for (const c of contents) {
    const b = c.bounds ?? { x: LEFT, y: MAIN_Y, w: DEFAULT_SIZE.w, h: DEFAULT_SIZE.h };
    const minX = Math.min(0, b.x);
    const minY = Math.min(0, b.y);
    const origin = { x: FRAME_X + FRAME_PAD_X - minX, y: y + FRAME_HEAD - minY };
    const h = b.y + b.h - minY + FRAME_HEAD + FRAME_PAD_B;
    out.push({ project: c.project, rect: { x: FRAME_X, y, w, h }, origin });
    y += h + FRAME_GAP;
  }
  return out;
}
