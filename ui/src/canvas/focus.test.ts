import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOCUS_BAND_GAP, FOCUS_INNER_GAP, FOCUS_ROW_GAP, FOCUS_STAGE_PAD, focusLayout, isForwardHop, type FocusItem } from './focus.ts';
import { ZOOM_MIN } from './camera.ts';

/** 与渲染层同一批 fit 参数（render.ts 的 WAVE_FIT 常量口径）。 */
const OPT = { minZ: ZOOM_MIN, maxZ: 1.15, pad: 24, topReserve: 40 };
const CARD = 78; // 文件卡典型高（标题 + 路径 pill）

function items(hops: number[]): FocusItem[] {
  return hops.map((hop, i) => ({ id: `f${String(i).padStart(2, '0')}.ts`, hop, w: 200, h: CARD }));
}

test('focusLayout：矮宽视口选 LR（按跳分列），列序 = 跳序，源头钉在原位不动', () => {
  const src = { x: 40, y: 500, w: 200, h: CARD };
  const list = items([1, 1, 2, 2, 3, 4]);
  // 矮视口：TB 的多行纵向装不下 → LR 分列胜出。
  const plan = focusLayout(src, list, { w: 1338, h: 300 }, OPT);
  // 源头不在 pos 里（涟漪的锚点不动）。
  assert.equal(plan.pos.size, list.length);
  // 按跳分组：此规模每跳一列；下一跳的列 x ≥ 上一跳列右缘 + 带距。
  const hopOf = new Map(list.map((c) => [c.id, c.hop]));
  const hopCols = new Map<number, Set<number>>();
  for (const [idp, p] of plan.pos) {
    const hop = hopOf.get(idp)!;
    (hopCols.get(hop) ?? hopCols.set(hop, new Set()).get(hop)!).add(p.x);
  }
  const hops = [...hopCols.keys()].sort((a, b) => a - b);
  assert.deepEqual(hops, [1, 2, 3, 4]);
  let prevRight = src.x + src.w;
  for (const hop of hops) {
    const xs = [...hopCols.get(hop)!].sort((a, b) => a - b);
    assert.equal(xs.length, 1, '此规模每跳一列');
    assert.ok(xs[0] >= prevRight + FOCUS_BAND_GAP - 1, `hop${hop} 列在上一列右侧（带距 ${FOCUS_BAND_GAP}）`);
    prevRight = xs[0] + 200;
  }
  // 列内纵向居中在源头中线：hop1 两卡的列中心 ≈ 源头中心。
  const h1 = list.filter((c) => c.hop === 1).map((c) => plan.pos.get(c.id)!);
  const colTop = Math.min(...h1.map((p) => p.y));
  const colBottom = Math.max(...h1.map((p) => p.y)) + CARD;
  assert.ok(Math.abs((colTop + colBottom) / 2 - (src.y + src.h / 2)) <= FOCUS_INNER_GAP);
});

test('focusLayout：窄视口选 TB（按跳分行），行序 = 跳序且各行居中在源头中轴', () => {
  const src = { x: 40, y: 40, w: 200, h: CARD };
  // 窄而高：LR 的宽度会压垮缩放，TB 胜出。
  const plan = focusLayout(src, items([1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 4]), { w: 634, h: 602 }, OPT);
  const rows = [...plan.pos.entries()].map(([, p]) => p.y);
  const xs = [...plan.pos.entries()].map(([, p]) => p.x);
  const srcCx = src.x + src.w / 2;
  // 每行以源头中轴居中：任意卡行的左右跨度中点 ≈ srcCx（允许取整误差）。
  const byY = new Map<number, { x: number; w: number }[]>();
  for (const [, p] of plan.pos) {
    const list = byY.get(p.y) ?? [];
    list.push({ x: p.x, w: 200 });
    byY.set(p.y, list);
  }
  for (const [, list] of byY) {
    const left = Math.min(...list.map((c) => c.x));
    const right = Math.max(...list.map((c) => c.x + c.w));
    assert.ok(Math.abs((left + right) / 2 - srcCx) <= 2, `行居中于源头中轴（中点 ${((left + right) / 2).toFixed(1)} vs ${srcCx}）`);
  }
  assert.ok(Math.min(...rows) >= src.y + src.h + FOCUS_ROW_GAP - 1, '源头行之下开始排跳行');
  assert.ok(Math.max(...xs) - Math.min(...xs) + 200 <= 200 * 3 + FOCUS_INNER_GAP * 2 + 1, '最宽行 ≤ 3 卡（hop2 换行成 3+3）');
});

test('focusLayout：舞台 = 子图包围盒 + FOCUS_STAGE_PAD，完整罩住源头与全部波及卡', () => {
  const src = { x: 100, y: 200, w: 200, h: 80 };
  const plan = focusLayout(src, items([1, 2, 3]), { w: 1200, h: 800 }, OPT);
  assert.ok(plan.stage.x <= src.x - FOCUS_STAGE_PAD + 0.5);
  assert.ok(plan.stage.y <= src.y - FOCUS_STAGE_PAD + 0.5);
  for (const [, p] of plan.pos) {
    assert.ok(p.x >= plan.stage.x && p.x + 200 <= plan.stage.x + plan.stage.w);
    assert.ok(p.y >= plan.stage.y && p.y + CARD <= plan.stage.y + plan.stage.h);
  }
});

test('focusLayout：换行上限自动选择——大波及（hop1 × 48）折成多列而不是一张天竖列', () => {
  const src = { x: 40, y: 300, w: 200, h: CARD };
  const plan = focusLayout(src, items([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), { w: 1338, h: 899 }, OPT);
  const ys = [...plan.pos.values()].map((p) => p.y);
  const xs = [...new Set([...plan.pos.values()].map((p) => p.x))];
  assert.ok(xs.length >= 2, '48→24 张的 hop 折成多列');
  // 列高不超过视口可容纳（最大 z 下）：任何一列的卡数 ≤ 8（视口高 899-40-48 → z≥1 时约 811px）。
  const colCardMax = Math.max(...xs.map((x) => [...plan.pos.values()].filter((p) => p.x === x).length));
  assert.ok(colCardMax * (CARD + FOCUS_INNER_GAP) <= 899 - 40 - 2 * 24 + FOCUS_INNER_GAP, '换行保证列高可读');
  assert.ok(Math.min(...ys) > src.y - 1000, '列不飘到天上');
});

test('focusLayout：空波及不炸，舞台退化为源头外扩；输入顺序不影响结果（确定性）', () => {
  const src = { x: 40, y: 40, w: 200, h: 80 };
  const empty = focusLayout(src, [], { w: 1000, h: 700 }, OPT);
  assert.equal(empty.pos.size, 0);
  assert.deepEqual(empty.stage, { x: src.x - FOCUS_STAGE_PAD, y: src.y - FOCUS_STAGE_PAD, w: src.w + FOCUS_STAGE_PAD * 2, h: src.h + FOCUS_STAGE_PAD * 2 });
  const a = focusLayout(src, items([1, 1, 2]).reverse(), { w: 1200, h: 800 }, OPT);
  const b = focusLayout(src, items([1, 1, 2]), { w: 1200, h: 800 }, OPT);
  assert.deepEqual([...a.pos.entries()].sort(), [...b.pos.entries()].sort());
});

test('isForwardHop：波及图只画「跳数恰 +1」的传播边；同跳与回边不画', () => {
  assert.equal(isForwardHop(0, 1), true); // 源头（0 跳）→ 一跳
  assert.equal(isForwardHop(1, 2), true);
  assert.equal(isForwardHop(3, 4), true);
  assert.equal(isForwardHop(1, 1), false); // 同跳
  assert.equal(isForwardHop(3, 2), false); // 回边
  assert.equal(isForwardHop(1, 3), false); // 跨级（不可能，防御）
});
