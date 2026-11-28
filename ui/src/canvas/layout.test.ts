import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLUMN_DROP, COL_W, FRAME_HEAD, FRAME_MIN_W, FRAME_PAD_X, FRAME_TOP, FRAME_X, LEFT, MAIN_Y,
  MAIN_Y_WITH_UPPER, MIN_CARD_GAP, STACK_GAP, UPPER_Y, autoFeatureSlots, declutterCards, featureRanks,
  findFree, layoutProject, stackFrames, type Size,
} from './layout.ts';
import { allCards, buildProjectSpec } from './scene.ts';
import { graphOf } from '../transport/mock.ts';
import type { Pos } from '../model/types.ts';
import { mockSeeds } from '../model/mockdata.ts';
import type { FeatureFlow } from './scene.ts';

const whale = mockSeeds()[0];
const G = graphOf(whale, whale.path);
const P = whale.path;
const id = (key: string) => `${P}|${key}`;
const flow = (from: string, to: string, count = 1): FeatureFlow => ({ from, to, count });

test('featureRanks：最长路径分层，环上的回边被丢弃，结果确定', () => {
  const r = featureRanks(['a', 'b', 'c', 'd'], [flow('a', 'b'), flow('b', 'c'), flow('b', 'd'), flow('c', 'a'), flow('a', 'c')]);
  assert.deepEqual([...r.entries()], [['a', 0], ['b', 1], ['c', 2], ['d', 2]]);
});

test('autoFeatureSlots：whale 主行 F6→F1→F2→F3→F4，同层的 F5 放到其前驱 F3 正上方（同原型 :494）', () => {
  const ids = ['F6', 'F1', 'F2', 'F3', 'F4', 'F5'];
  const flows = [flow('F6', 'F1'), flow('F1', 'F2'), flow('F2', 'F3'), flow('F3', 'F4'), flow('F3', 'F5')];
  const s = autoFeatureSlots(ids, flows);
  assert.deepEqual(s.get('F6'), { x: LEFT, y: MAIN_Y_WITH_UPPER });
  assert.deepEqual(s.get('F3'), { x: LEFT + 3 * COL_W, y: MAIN_Y_WITH_UPPER });
  assert.deepEqual(s.get('F4'), { x: LEFT + 4 * COL_W, y: MAIN_Y_WITH_UPPER });
  assert.deepEqual(s.get('F5'), { x: LEFT + 3 * COL_W, y: UPPER_Y });
  assert.deepEqual(s.get('F5'), { x: 856, y: 12 }, '列步进 272 = 卡宽 200 + 净距 72（S2 评审口径，原型 256 已按间距调整）');
});

test('autoFeatureSlots：上排位置被占时右移；多前驱取引用数最多的', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  // a → b、c、d 同层（rank 1）：b 进主行，c、d 都以 a 为前驱 → c 在 a 上方，d 右移一格。
  const s = autoFeatureSlots(ids, [flow('a', 'b'), flow('a', 'c'), flow('a', 'd'), flow('b', 'e', 1), flow('c', 'e', 3)]);
  assert.deepEqual(s.get('c'), { x: LEFT, y: UPPER_Y });
  assert.deepEqual(s.get('d'), { x: LEFT + COL_W, y: UPPER_Y });
  assert.deepEqual(s.get('e'), { x: LEFT + 2 * COL_W, y: MAIN_Y_WITH_UPPER });
});

test('autoFeatureSlots：同层的多个源头（无前驱）放在其后继正上方', () => {
  // hippo mock：H1、H3、H4 都引用 H2（H2 在 rank 1）。H1 进主行，H3/H4 放 H2 上方，被占则右移。
  const s = autoFeatureSlots(['H1', 'H2', 'H3', 'H4'], [flow('H1', 'H2'), flow('H3', 'H2'), flow('H4', 'H2')]);
  assert.deepEqual(s.get('H1'), { x: LEFT, y: MAIN_Y_WITH_UPPER });
  assert.deepEqual(s.get('H2'), { x: LEFT + COL_W, y: MAIN_Y_WITH_UPPER });
  assert.deepEqual(s.get('H3'), { x: LEFT + COL_W, y: UPPER_Y });
  assert.deepEqual(s.get('H4'), { x: LEFT + 2 * COL_W, y: UPPER_Y });
});

test('autoFeatureSlots：没有流向的功能接在主行末尾；无上排时主行 y = 40', () => {
  const s = autoFeatureSlots(['x', 'a', 'b'], [flow('a', 'b')]);
  assert.deepEqual([...s.entries()], [
    ['a', { x: LEFT, y: MAIN_Y }],
    ['b', { x: LEFT + COL_W, y: MAIN_Y }],
    ['x', { x: LEFT + 2 * COL_W, y: MAIN_Y }],
  ]);
});

test('findFree：与已放置矩形重叠时下推到其下方', () => {
  const placed = [{ x: 40, y: 100, w: 200, h: 60 }, { x: 40, y: 184, w: 200, h: 60 }];
  assert.deepEqual(findFree({ x: 40, y: 110 }, { w: 200, h: 50 }, placed), { x: 40, y: 268 });
  assert.deepEqual(findFree({ x: 400, y: 110 }, { w: 200, h: 50 }, placed), { x: 400, y: 110 });
});

function sizes(spec: ReturnType<typeof buildProjectSpec>, f: (key: string) => Size): Map<string, Size> {
  return new Map(allCards(spec).map((c) => [c.id, f(c.key)]));
}

test('全新项目：功能按自动版式；卫星列从主行最低卡底 +56 起逐张下排；目录卡在最右一列之后', () => {
  const spec = buildProjectSpec(P, G, 'work', true, 'file');
  const sz = sizes(spec, (k) => (k === 'feature:F2' ? { w: 200, h: 120 } : k.startsWith('feature:') ? { w: 200, h: 100 } : { w: 200, h: 60 }));
  const pos = layoutProject(spec, sz, {});
  assert.deepEqual(pos.get(id('feature:F1')), { x: LEFT + COL_W, y: MAIN_Y_WITH_UPPER });
  const top = MAIN_Y_WITH_UPPER + 120 + COLUMN_DROP;
  assert.deepEqual(pos.get(id('file:lib/watchlist.mjs')), { x: LEFT + COL_W, y: top });
  assert.deepEqual(pos.get(id('file:lib/radar.mjs')), { x: LEFT + COL_W, y: top + 60 + STACK_GAP });
  // F5 在上排（F3 正上方），它的卫星列向上排，不压 F3 的列。
  assert.deepEqual(pos.get(id('feature:F5')), { x: LEFT + 3 * COL_W, y: UPPER_Y });
  assert.deepEqual(pos.get(id('file:lib/publish.mjs')), { x: LEFT + 3 * COL_W, y: UPPER_Y - COLUMN_DROP - 60 });
  assert.deepEqual(pos.get(id('file:lib/ledger.mjs')), { x: LEFT + 3 * COL_W, y: top });
  // 未归属文件卡（F4：逐文件出卡）：最右一列（F4 所在列）之后，顶端与主行各列对齐、逐张下排。
  assert.deepEqual(pos.get(id('file:index.js')), { x: LEFT + 5 * COL_W, y: top });
  assert.equal(pos.get(id('file:lib/state.mjs'))!.x, LEFT + 5 * COL_W);
  assert.ok(pos.get(id('file:client.js'))!.y > top);
  assert.equal(pos.size, allCards(spec).length);
});

test('已保存坐标原样保留；新功能挂到连接最多的已定位邻居右侧，且不与已有卡重叠', () => {
  const spec = buildProjectSpec(P, G, 'badge', false, 'feature');
  const sz = sizes(spec, () => ({ w: 200, h: 100 }));
  const saved = { 'feature:F6': { x: 500, y: 600 }, 'feature:F1': { x: 756, y: 600 }, 'feature:F2': { x: 1012, y: 600 } };
  const pos = layoutProject(spec, sz, saved);
  assert.deepEqual(pos.get(id('feature:F6')), { x: 500, y: 600 });
  assert.deepEqual(pos.get(id('feature:F2')), { x: 1012, y: 600 });
  // F3 的唯一已定位邻居是 F2 → 放 F2 右侧一列。
  assert.deepEqual(pos.get(id('feature:F3')), { x: 1012 + COL_W, y: 600 });
  // F4、F5 都挂 F3：F4 占 F3 右侧，F5 同位重叠 → 下推。
  assert.deepEqual(pos.get(id('feature:F4')), { x: 1012 + 2 * COL_W, y: 600 });
  assert.equal(pos.get(id('feature:F5'))!.x, 1012 + 2 * COL_W);
  assert.ok(pos.get(id('feature:F5'))!.y >= 600 + 100 + 12);
});

test('被拖过（已保存）的功能：未保存的卫星跟着它的底边下排；已保存的卫星不动', () => {
  const spec = buildProjectSpec(P, G, 'work', true, 'file');
  const sz = sizes(spec, (k) => (k.startsWith('feature:') ? { w: 200, h: 100 } : { w: 200, h: 60 }));
  const saved = { 'feature:F1': { x: 900, y: 900 }, 'file:lib/radar.mjs': { x: 40, y: 2000 } };
  const pos = layoutProject(spec, sz, saved);
  assert.deepEqual(pos.get(id('file:lib/watchlist.mjs')), { x: 900, y: 900 + 100 + COLUMN_DROP });
  assert.deepEqual(pos.get(id('file:lib/radar.mjs')), { x: 40, y: 2000 });
  assert.deepEqual(pos.get(id('file:lib/fetch.mjs')), { x: 900, y: 900 + 100 + COLUMN_DROP + 60 + STACK_GAP });
});

test('stackFrames：单项目不画框且原点为 0；多项目纵向堆叠、等宽（原型 :924 三框同宽），负坐标扩框', () => {
  assert.deepEqual(stackFrames([{ project: 'a', bounds: { x: 40, y: 40, w: 300, h: 100 } }]), [
    { project: 'a', rect: null, origin: { x: 0, y: 0 } },
  ]);
  const [a, b] = stackFrames([
    { project: 'a', bounds: { x: 40, y: 12, w: 1500, h: 300 } },
    { project: 'b', bounds: { x: -60, y: 40, w: 300, h: 100 } },
  ]);
  assert.deepEqual(a.rect, { x: FRAME_X, y: FRAME_TOP, w: 1540 + 2 * FRAME_PAD_X, h: 312 + FRAME_HEAD + 32 });
  assert.deepEqual(a.origin, { x: FRAME_X + FRAME_PAD_X, y: FRAME_TOP + FRAME_HEAD });
  const by = FRAME_TOP + a.rect!.h + 44;
  assert.equal(b.rect!.y, by);
  // F5：等宽——窄项目的框拉到与最宽内容一致（不再各自缩窄），原点仍按自身内容对齐。
  assert.equal(b.rect!.w, a.rect!.w);
  assert.deepEqual(b.origin, { x: FRAME_X + FRAME_PAD_X + 60, y: by + FRAME_HEAD });
  // 全部都窄时统一取下限 640。
  const narrow = stackFrames([
    { project: 'x', bounds: { x: 40, y: 40, w: 200, h: 80 } },
    { project: 'y', bounds: { x: 40, y: 40, w: 100, h: 60 } },
  ]);
  assert.ok(narrow.every((f) => f.rect!.w === FRAME_MIN_W));
});

test('无流向的新项目：MAIN_Y 主行', () => {
  const g = graphOf({ path: 'p', mode: 'readonly', features: [{ id: 'A', name: 'a', files: ['a.ts'] }], code: [], imports: [], modules: [], moduleImports: [], injects: [] }, 'p');
  const spec = buildProjectSpec('p', g, 'badge', false, 'feature');
  assert.deepEqual(layoutProject(spec, new Map(), {}).get('p|feature:A'), { x: LEFT, y: MAIN_Y });
});

// 样式走查 #5/#6（whale-07/08/09 卡片互相叠压）：重叠兜底推挤——只动重叠者，正常净距零改动。
test('declutterCards：重叠的卡按顺序下推 MIN_CARD_GAP；无重叠（含 18px 卫星净距）零改动', () => {
  const pos = new Map<string, Pos>([
    ['a', { x: 40, y: 40 }],
    ['b', { x: 60, y: 90 }], // 与 a 重叠（异形粘连）
    ['c', { x: 40, y: 160 }], // 与 a 无重叠，但会被下推的 b 压住 → 连锁再下推
  ]);
  const sizes = new Map<string, Size>([['a', { w: 200, h: 100 }], ['b', { w: 200, h: 60 }], ['c', { w: 200, h: 60 }]]);
  declutterCards(pos, sizes);
  assert.deepEqual(pos.get('a'), { x: 40, y: 40 });
  assert.deepEqual(pos.get('b'), { x: 60, y: 40 + 100 + MIN_CARD_GAP }, 'b 下推到 a 下方 MIN_CARD_GAP 处');
  assert.deepEqual(pos.get('c'), { x: 40, y: 40 + 100 + MIN_CARD_GAP + 60 + MIN_CARD_GAP }, 'c 被 b 压住 → 连锁下推到 b 下方');
  // 推挤后仍重叠的连锁（b 推到 c 下方再叠上 c）也会被下一轮收敛到无重叠。
  const pos2 = new Map<string, Pos>([
    ['x', { x: 0, y: 0 }],
    ['y', { x: 0, y: 10 }],
    ['z', { x: 0, y: 20 }],
  ]);
  const sz2 = new Map<string, Size>([['x', { w: 200, h: 100 }], ['y', { w: 200, h: 100 }], ['z', { w: 200, h: 100 }]]);
  declutterCards(pos2, sz2);
  const rects = [...pos2.values()].map((p) => ({ ...p }));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]!, b = rects[j]!;
      const sep = a.y >= b.y ? a.y - (b.y + 100) : b.y - (a.y + 100);
      assert.ok(sep >= 0 || a.x + 200 <= b.x || b.x + 200 <= a.x, `推挤后仍重叠：${i} vs ${j}`);
    }
  }
});
