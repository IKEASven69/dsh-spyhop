import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchors, attach, curve, flowCurve, overlaps, sideLink, unionBounds } from './geometry.ts';

const A = { x: 40, y: 170, w: 200, h: 100 };
const B = { x: 296, y: 170, w: 200, h: 120 };
const UP = { x: 296, y: 12, w: 200, h: 80 };

test('anchors：横向取左右边中点，纵向取上下边中点', () => {
  assert.deepEqual(anchors(A, B), { p1: [240, 220], p2: [296, 230], m: 'h' });
  const below = { x: 40, y: 400, w: 200, h: 60 };
  assert.deepEqual(anchors(A, below), { p1: [140, 270], p2: [140, 400], m: 'v' });
});

test('flowCurve：同一行的功能画直线、锚在标题行；高低不同时画三次曲线', () => {
  const straight = flowCurve(A, B);
  assert.equal(straight.d, 'M240,208 L296,208');
  assert.equal(straight.m, 'h');
  const bent = flowCurve(A, { ...B, y: 200 });
  assert.match(bent.d, /^M240,208 C268,208 268,238 296,238$/);
  assert.equal(flowCurve(A, { x: 40, y: 600, w: 200, h: 80 }).m, 'v');
});

test('curve：纵向连线从上边出、下边进', () => {
  const above = { x: 100, y: 12, w: 200, h: 80 };
  const c = curve(A, above);
  assert.equal(c.m, 'v');
  assert.equal(c.d, 'M140,170 C140,131 200,131 200,92');
  assert.equal(curve(A, UP).m, 'h', '|dx| > |dy| 时走横向');
});

test('attach：功能卡底部中点 → 卫星卡顶部中点，同列画直线；卫星在上方时从顶边连到卫星底边', () => {
  assert.equal(attach(A, { x: 40, y: 326, w: 200, h: 60 }), 'M140,270 L140,326');
  assert.match(attach(A, { x: 60, y: 326, w: 200, h: 60 }), /^M140,270 C140,298 160,298 160,326$/);
  assert.equal(attach(A, { x: 40, y: 50, w: 200, h: 60 }), 'M140,170 L140,110');
});

test('sideLink：从卫星卡朝向功能卡一侧出线', () => {
  const s = { x: 40, y: 400, w: 200, h: 60 };
  const right = sideLink(s, B);
  assert.ok(right.d.startsWith('M240,430 C'));
  assert.ok(right.d.endsWith('296,258.8'), right.d);
  const left = sideLink({ ...s, x: 600 }, B);
  assert.ok(left.d.startsWith('M600,430 C'));
});

test('unionBounds / overlaps', () => {
  assert.deepEqual(unionBounds([A, B, UP]), { x: 40, y: 12, w: 456, h: 278 });
  assert.equal(unionBounds([]), null);
  assert.ok(overlaps(A, { x: 239, y: 200, w: 10, h: 10 }));
  assert.ok(!overlaps(A, B));
  assert.ok(overlaps(A, B, 60), '间距 56 < 60 视为重叠');
});
