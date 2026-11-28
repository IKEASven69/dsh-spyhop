import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_KERNEL, selectTransport } from './select.ts';

const env = (search: string, pathname = '/', win: unknown = {}) => ({
  search,
  pathname,
  origin: 'http://127.0.0.1:3181',
  win,
});

test('?mock=1 → mock（优先于一切）', () => {
  const s = selectTransport(env('?mock=1&kernel=http://127.0.0.1:1', '/', { __TAURI_INTERNALS__: { invoke() {} } }));
  assert.equal(s.transport.kind, 'mock');
  assert.equal(selectTransport(env('?mock')).transport.kind, 'mock');
});

test('?mock=0 / false 不算 mock', () => {
  assert.equal(selectTransport(env('?mock=0')).transport.kind, 'fetch');
  assert.equal(selectTransport(env('?mock=false')).transport.kind, 'fetch');
});

test('Tauri webview → tauri（即使带 ?kernel=）', () => {
  const s = selectTransport(env('?kernel=http://127.0.0.1:1', '/', { __TAURI_INTERNALS__: { invoke() {} } }));
  assert.equal(s.transport.kind, 'tauri');
});

// R1a 对照表 #20：状态条 describe 一律白话「本地服务」，完整地址/实现名移到 detail（悬停详情）——
// 路由选择的核对（连到哪个 base）改查 detail，口径不放宽。
test('?kernel= → fetch 直连该地址', () => {
  const s = selectTransport(env('?kernel=http://127.0.0.1:5555/'));
  assert.equal(s.transport.kind, 'fetch');
  assert.equal(s.transport.describe, '本地服务');
  assert.equal(s.transport.detail, 'fetch http://127.0.0.1:5555');
  assert.deepEqual(s.warnings, []);
});

test('非法 ?kernel= → 忽略并给出警告，回落缺省地址', () => {
  for (const bad of ['javascript:alert(1)', 'not a url', 'file:///C:/x']) {
    const s = selectTransport(env(`?kernel=${encodeURIComponent(bad)}`));
    assert.equal(s.transport.detail, `fetch ${DEFAULT_KERNEL}`);
    assert.equal(s.warnings.length, 1);
  }
});

test('dsh 插件子路径 → 同源代理 /dsh-spyhop', () => {
  assert.equal(selectTransport(env('?embed=1', '/dsh-spyhop/app/')).transport.detail, 'fetch http://127.0.0.1:3181/dsh-spyhop');
  assert.equal(selectTransport(env('', '/dsh-spyhop/app')).transport.detail, 'fetch http://127.0.0.1:3181/dsh-spyhop');
  assert.equal(selectTransport(env('', '/dsh-spyhop/apple')).transport.detail, `fetch ${DEFAULT_KERNEL}`);
});

test('缺省 → http://127.0.0.1:8791', () => {
  assert.equal(DEFAULT_KERNEL, 'http://127.0.0.1:8791');
  assert.equal(selectTransport(env('')).transport.detail, `fetch ${DEFAULT_KERNEL}`);
});
