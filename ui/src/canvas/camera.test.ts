import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIT, OVERVIEW, cameraCss, centerOn, fitBounds, fitFocus, panBy, sameCamera, toScreen, toWorld, zoomAt } from './camera.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);

test('zoomAt：以屏幕点为不动点缩放，并夹在 0.25–2（S2 放宽下限让 LOD 色块档可达）', () => {
  const cam = { x: 100, y: 50, z: 1 };
  const pivot = { x: 400, y: 300 };
  const before = toWorld(cam, pivot);
  const z2 = zoomAt(cam, 1.1, pivot);
  near(z2.z, 1.1);
  const after = toWorld(z2, pivot);
  near(after.x, before.x);
  near(after.y, before.y);
  assert.equal(zoomAt({ x: 0, y: 0, z: 1.9 }, 1.5, pivot).z, 2);
  assert.equal(zoomAt({ x: 0, y: 0, z: 0.45 }, 0.5, pivot).z, 0.25);
});

test('toWorld / toScreen 互逆；panBy 只平移', () => {
  const cam = { x: -37.5, y: 12, z: 0.8 };
  const p = { x: 123.4, y: -56.7 };
  const back = toScreen(cam, toWorld(cam, p));
  near(back.x, p.x);
  near(back.y, p.y);
  assert.deepEqual(panBy(cam, 10, -5), { x: -27.5, y: 7, z: 0.8 });
});

test('fitBounds：适应画布 z ∈ [0.7, 1]，放得下居中，放不下贴左上', () => {
  const small = fitBounds({ x: 40, y: 170, w: 400, h: 100 }, { w: 1000, h: 600 }, FIT);
  assert.equal(small.z, 1);
  near(small.x, (1000 - 400) / 2 - 40);
  near(small.y, (600 - 100) / 2 - 170);
  const huge = fitBounds({ x: 0, y: 0, w: 5000, h: 3000 }, { w: 1000, h: 600 }, FIT);
  assert.equal(huge.z, 0.7);
  near(huge.x, 24);
  near(huge.y, 24);
});

test('fitBounds：总览允许缩到 0.2 且始终居中；空内容 → 单位相机', () => {
  const o = fitBounds({ x: 16, y: 16, w: 3000, h: 2000 }, { w: 1000, h: 600 }, OVERVIEW, true);
  near(o.z, Math.min(960 / 3000, 560 / 2000));
  near(o.x, (1000 - 3000 * o.z) / 2 - 16 * o.z);
  assert.deepEqual(fitBounds({ x: 0, y: 0, w: 0, h: 0 }, { w: 10, h: 10 }, FIT), { x: 0, y: 0, z: 1 });
});

test('cameraCss 与 sameCamera', () => {
  assert.equal(cameraCss({ x: 10.123, y: -4.5, z: 0.81234 }), 'translate(10.12px, -4.5px) scale(0.8123)');
  assert.ok(sameCamera({ x: 1.001, y: 2, z: 1 }, { x: 1.004, y: 2, z: 1 }));
  assert.ok(!sameCamera({ x: 1, y: 2, z: 1 }, { x: 1, y: 2, z: 1.1 }));
  assert.ok(sameCamera(null, null));
  assert.ok(!sameCamera(null, { x: 0, y: 0, z: 1 }));
});

test('centerOn：以卡片中心平移相机（S3 波及 fitView 子图放不下时改以源头卡为中心）', () => {
  const vp = { w: 800, h: 600 };
  // 卡中心 (525, 105) 落到视口中心 (400, 300)
  assert.deepEqual(centerOn({ x: 0, y: 0, z: 2 }, { x: 500, y: 100, w: 50, h: 10 }, vp), { x: -650, y: 90, z: 2 });
  // 原相机已居中且 z 不变 → 幂等
  const cam = centerOn({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, w: 100, h: 50 }, vp);
  assert.deepEqual(centerOn(cam, { x: 0, y: 0, w: 100, h: 50 }, vp), cam);
});

test('fitFocus：波及舞台 fitView 在视口顶部预留徽章呼吸带（S3-2）——舞台在剩余区居中后整体下移半带', () => {
  const vp = { w: 1000, h: 600 };
  const reserve = 40;
  // 不预留时（topReserve=0）与 fitBounds 始终居中一致。
  const plain = fitFocus({ x: 0, y: 0, w: 400, h: 300 }, vp, { minZ: 0.25, maxZ: 1.15, pad: 24 });
  const base = fitBounds({ x: 0, y: 0, w: 400, h: 300 }, vp, { minZ: 0.25, maxZ: 1.15, pad: 24 }, true);
  assert.deepEqual(plain, base);
  // 预留后：z 按扣除呼吸带后的高度计算；y = 剩余区居中 + 半条带下移（徽章骑在舞台顶边不压卡）。
  const withR = fitFocus({ x: 0, y: 0, w: 400, h: 300 }, vp, { minZ: 0.25, maxZ: 1.15, pad: 24 }, reserve);
  assert.equal(withR.z, Math.min((1000 - 48) / 400, (600 - 40 - 48) / 300, 1.15));
  near(withR.y, (600 - 40 - 300 * withR.z) / 2 + reserve / 2);
  // 舞台底边不出画布：screenY(stage.bottom) ≤ vp.h。
  const bottom = (0 + 300) * withR.z + withR.y;
  assert.ok(bottom <= vp.h + 1e-9);
});
