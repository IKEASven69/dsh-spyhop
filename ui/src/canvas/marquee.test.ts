import test from 'node:test';
import assert from 'node:assert/strict';
import { marqueeHits, normalizeRect, type MarqueeCard } from './marquee.ts';

const card = (id: string, kind: string, x: number, y: number, project = 'p1'): MarqueeCard => ({
  id, project, kind, rect: { x, y, w: 100, h: 60 },
});

const cards: MarqueeCard[] = [
  card('p1|file:a.mjs', 'file', 0, 0),
  card('p1|file:b.mjs', 'file', 200, 0),
  card('p1|file:c.mjs', 'file', 0, 200),
  card('p1|feature:F1', 'feature', 200, 200),
  card('p1|dir:lib', 'dir', 400, 0),
  card('p2|file:x.ts', 'file', 500, 300, 'p2'),
];

test('normalizeRect：任意拖动方向归一成正矩形', () => {
  assert.deepEqual(normalizeRect({ x: 10, y: 20 }, { x: 110, y: 80 }), { x: 10, y: 20, w: 100, h: 60 });
  assert.deepEqual(normalizeRect({ x: 110, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, w: 100, h: 60 });
  assert.deepEqual(normalizeRect({ x: 5, y: 5 }, { x: 5, y: 5 }), { x: 5, y: 5, w: 0, h: 0 });
});

test('marqueeHits：完全包含三个文件卡（含跨项目），按 id 字典序', () => {
  const box = normalizeRect({ x: -50, y: -50 }, { x: 700, y: 400 });
  assert.deepEqual(marqueeHits(box, cards), ['p1|file:a.mjs', 'p1|file:b.mjs', 'p1|file:c.mjs', 'p2|file:x.ts']);
});

test('marqueeHits：部分相交命中、不相邻不命中、功能卡与目录卡永不命中', () => {
  // 只擦到 a 的右下角与 b 的左下角；feature/dir 卡在框内也不算。
  const box = normalizeRect({ x: 80, y: 40 }, { x: 230, y: 30 });
  assert.deepEqual(marqueeHits(box, cards), ['p1|file:a.mjs', 'p1|file:b.mjs']);
});

test('marqueeHits：贴边（重叠面积为零）不命中', () => {
  // 框 (100,0)-(250,60)：左边正好贴 a 的右边（不命中 a），与 b (200,0)-(300,60) 重叠 50 宽（命中 b）。
  const box = { x: 100, y: 0, w: 150, h: 60 };
  assert.deepEqual(marqueeHits(box, cards), ['p1|file:b.mjs']);
});

test('marqueeHits：零尺寸（点击，未拖出框）与不相交都返回空', () => {
  assert.deepEqual(marqueeHits({ x: 50, y: 30, w: 0, h: 0 }, cards), []); // 点在卡内但没拖出框
  assert.deepEqual(marqueeHits({ x: 500, y: 500, w: 60, h: 60 }, cards), []); // 拖出框但没有卡
  assert.deepEqual(marqueeHits({ x: 50, y: 30, w: 1, h: 1 }, []), []); // 空画布
});
