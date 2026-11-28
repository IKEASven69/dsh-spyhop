import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ICON_NAMES, ICON_SPRITE, iconEl, useTag } from './icons.ts';

test('ICON_NAMES 与 ICON_SPRITE 的 symbol id 一一对应（漏一个都是编程错误）', () => {
  const ids = [...ICON_SPRITE.matchAll(/<symbol id="am-i-([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(ids)], [...ICON_NAMES], 'sprite 里的 symbol 必须与白名单同名同序、无重复');
});

test('sprite 语法：全部 symbol 带 viewBox，stroke 系属性在 CSS 层统一（线性 2px）', () => {
  const symbols = [...ICON_SPRITE.matchAll(/<symbol[^>]*>/g)].map((m) => m[0]);
  assert.equal(symbols.length, ICON_NAMES.length);
  for (const s of symbols) assert.match(s, /viewBox="0 0 24 24"/);
});

test('useTag / iconEl：引用 #am-i-<name>，aria-hidden 随行（Node 无 DOM，用最小桩验证拼装）', () => {
  assert.match(useTag('canvas'), /href="#am-i-canvas"/);
  assert.match(useTag('canvas'), /aria-hidden="true"/);
  const calls: [string, string][] = [];
  const fake = (_tag: string) => {
    const attrs = new Map<string, string>();
    const children: { getAttribute: (k: string) => string | null }[] = [];
    return {
      append(child: unknown) { children.push(child as { getAttribute: (k: string) => string | null }); },
      setAttribute(k: string, v: string) { attrs.set(k, v); },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => children[0] ?? null,
    };
  };
  const doc = { createElementNS: (ns: string, tag: string) => (calls.push([ns, tag]), fake(tag)) } as unknown as Document;
  const svg = iconEl(doc, 'folder');
  assert.match(svg.getAttribute('class')!, /(^| )am-ic($| )/);
  assert.equal(svg.getAttribute('aria-hidden'), 'true');
  assert.equal(svg.querySelector('use')!.getAttribute('href'), '#am-i-folder');
  // createElementNS 两次都在 SVG 命名空间（svg + use）
  assert.ok(calls.every(([ns]) => ns === 'http://www.w3.org/2000/svg'), JSON.stringify(calls));
});
