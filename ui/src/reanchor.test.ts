import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bannerOf, bannerText, confirmPayload, ratioText, REANCHOR_SHOW_RATIO } from './reanchor.ts';

test('bannerOf：引擎未判定（K8 之前真内核的常态）→ null，横幅不出现', () => {
  assert.equal(bannerOf({ reanchor: false }), null);
  assert.equal(bannerOf({ reanchor: false, reanchor_ratio: 0, reanchor_mappings: [] }), null);
});

test('bannerOf：reanchor=true → 显示；ratio 与 mappings 原样透传', () => {
  const mappings = [{ from: 'file:lib/old.mjs', to: 'file:lib/new.mjs' }];
  assert.deepEqual(bannerOf({ reanchor: true, reanchor_ratio: 0.5, reanchor_mappings: mappings }),
    { ratio: 0.5, mappings });
  // 引擎只置标志、没给比例/映射（K8 形态未定，两种都要能显示）。
  assert.deepEqual(bannerOf({ reanchor: true }), { ratio: null, mappings: [] });
});

test('bannerOf：reanchor=false 但 ratio ≥ 30% 阈值 → 仍显示（双保险，判定权仍在引擎 meta）', () => {
  assert.deepEqual(bannerOf({ reanchor: false, reanchor_ratio: REANCHOR_SHOW_RATIO }), { ratio: 0.3, mappings: [] });
  assert.equal(bannerOf({ reanchor: false, reanchor_ratio: 0.29 }), null);
  // 非法比例（NaN/Infinity）当缺省处理，不抛错。
  assert.equal(bannerOf({ reanchor: false, reanchor_ratio: Number.NaN }), null);
});

test('ratioText：百分比一位小数；null 保持 null', () => {
  assert.equal(ratioText(1 / 3), '33.3%');
  assert.equal(ratioText(0.3), '30%');
  assert.equal(ratioText(null), null);
});

test('bannerText：带比例与改名示例；无比例的文案不含百分数', () => {
  const withRatio = bannerText('whale-scout', {
    ratio: 0.333, mappings: [{ from: 'file:lib/old.mjs', to: 'file:lib/watchlist.mjs' }],
  });
  assert.match(withRatio, /「whale-scout」的布局坐标与当前图对不上：33\.3%/);
  assert.match(withRatio, /lib\/old\.mjs → lib\/watchlist\.mjs/);
  // R1a 对照表 #8：尾句白话化（不出现「改名映射 / 改写 .archmap/」）。
  assert.match(withRatio, /确认后会把改名前保存的卡片位置挪到改名后的文件\/功能上，并更新项目档案。/);
  const bare = bannerText('hippo', { ratio: null, mappings: [] });
  assert.match(bare, /「hippo」检测到未确认的重命名/);
  assert.ok(!bare.includes('%'));
});

test('confirmPayload：project + mappings 深拷贝透传，不改引擎给的内容', () => {
  const mappings = [{ from: 'feature:F1', to: 'feature:F2' }];
  const p = confirmPayload('p1', mappings);
  assert.deepEqual(p, { project: 'p1', mappings });
  assert.notEqual(p.mappings, mappings); // 拷贝：后续改动不会串进引擎 meta
});
