/**
 * 壳能力桥单测（P8 桌面批）：解析序（显式注入 > Tauri invoke > dsh 页面前缀 > null）、
 * 结构化防御（空对象/缺 kind 不认）、桌面桥命令映射、自动更新偏好存取。
 * node:test 无真 window：用最小 fake（对象 + 可选 localStorage/location）。
 * 断言只加不删（P8 全新文件，零既有断言）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_UPDATE_KEY, dshShellBridge, findInjectedShell, readAutoUpdateCheck, resolveShellBridge,
  tauriShellBridge, writeAutoUpdateCheck,
} from './shellbridge.ts';

function fakeWin(extra: Record<string, unknown> = {}, pathname = '/'): Window & Record<string, unknown> {
  return { location: { pathname }, ...extra } as unknown as Window & Record<string, unknown>;
}

test('findInjectedShell 结构化防御：要 kind + 至少一个能力方法', () => {
  assert.equal(findInjectedShell(null), null);
  assert.equal(findInjectedShell({}), null);
  assert.equal(findInjectedShell({ __spyhopShell: {} }), null, '空对象不认');
  assert.equal(findInjectedShell({ __spyhopShell: { kind: 'mock' } }), null, '只有 kind 没有方法不认');
  const ok = { __spyhopShell: { kind: 'mock', updateCheck: () => Promise.resolve(null) } };
  assert.equal(findInjectedShell(ok), (ok as { __spyhopShell: unknown }).__spyhopShell);
  const badKind = { __spyhopShell: { kind: 'bogus', updateCheck: () => 1 } };
  assert.equal(findInjectedShell(badKind), null, 'kind 白名单外不认');
});

test('解析序：显式注入 > tauri invoke > dsh 前缀 > null', () => {
  const injected = { kind: 'mock', kernelStatus: () => 1 };
  assert.equal(resolveShellBridge(fakeWin({ __spyhopShell: injected }) as unknown as Window), injected, '① 注入最高');
  const invokeWin = fakeWin({ __TAURI__: { core: { invoke: () => Promise.resolve({}) } } });
  const b2 = resolveShellBridge(invokeWin as unknown as Window);
  assert.equal(b2?.kind, 'tauri', '② 无注入时探 tauri');
  assert.equal(resolveShellBridge(fakeWin({}, '/dsh-spyhop/app/') as unknown as Window)?.kind, 'dsh', '③ dsh 页面前缀');
  assert.equal(resolveShellBridge(fakeWin() as unknown as Window), null, '④ 都没有 = null');
  // 注入优先于 tauri：两者同时在时注入赢。
  const both = fakeWin({ __spyhopShell: injected, __TAURI__: { core: { invoke: () => 1 } } });
  assert.equal(resolveShellBridge(both as unknown as Window), injected);
});

test('tauri 桥命令映射：方法名与 Rust 命令/参数一一对应', async () => {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const invoke = (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === 'llm_status') return Promise.resolve({ effective: null, note: '未配置' });
    if (cmd === 'update_check') return Promise.resolve({ available: false, current: '0.1.0', mode: 'portable' });
    if (cmd === 'kernel_status') return Promise.resolve({ state: 'up', url: 'http://127.0.0.1:8791', adopted: false, healthy: true, message: 'ok' });
    return Promise.resolve({});
  };
  const b = tauriShellBridge(invoke);
  assert.equal(b.kind, 'tauri');
  await b.kernelStatus?.();
  const chain = await b.llmChain?.();
  assert.deepEqual(chain, { via: 'unavailable', levels: [{ level: 'direct', ok: false, reason: '未配置' }], reasons: ['未配置'] }, '桌面状态映射成单级链');
  await b.llmSaveDesktop?.({ mode: 'detected', profile: 'web' });
  await b.llmComplete?.('sys', 'p');
  await b.kernelSetUrl?.('http://127.0.0.1:9999');
  await b.updateCheck?.();
  assert.deepEqual(calls, [
    ['kernel_status', undefined],
    ['llm_status', undefined],
    ['llm_save', { req: { mode: 'detected', profile: 'web' } }],
    ['llm_complete', { system: 'sys', prompt: 'p' }],
    ['kernel_set_url', { url: 'http://127.0.0.1:9999' }],
    ['update_check', undefined],
  ], '命令面与 Rust invoke_handler 注册表一致');
});

test('dsh 桥：llmstatus 端点解析 levels/reasons（fetch 注入）', async () => {
  const realFetch = globalThis.fetch;
  const wanted: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    wanted.push(String(input));
    return new Response(JSON.stringify({
      enabled: true, via: 'direct',
      levels: [{ level: 'host-service', ok: false, reason: '宿主 llm 服务缺席' }, { level: 'direct', ok: true }],
      reasons: ['host-service: 宿主 llm 服务缺席'],
    }), { status: 200 });
  }) as typeof fetch;
  try {
    const b = dshShellBridge();
    const c = await b.llmChain!();
    assert.equal(c.via, 'direct');
    assert.equal(c.levels.length, 2);
    assert.equal(c.levels[0]!.ok, false);
    assert.deepEqual(c.reasons, ['host-service: 宿主 llm 服务缺席']);
    assert.ok(wanted[0]!.includes('api/generate/llmstatus'), '端点路径正确');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('dsh 桥：llmstatus 503 结构化不可用体如实透出 via/levels/reasons（2026-11-23 实机验收修复）', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        enabled: true,
        via: 'unavailable',
        route: null,
        levels: [
          { level: 'host-service', ok: false, reason: '宿主模型服务未加载（本环境没有可用的模型服务）' },
          { level: 'direct', ok: false, reason: 'settings 不可读' },
          { level: 'config', ok: false, reason: '插件 config 未配置 dutyBaseURL/dutyModel（留空 = 不启用 ③ 级）' },
        ],
        reasons: ['host-service: a', 'direct: b', 'config: c'],
        error: { code: 'llm_unavailable', message: '生成通道当前不可用：还没有可用的模型服务，到设置里配好模型后可重试。' },
      }),
      { status: 503 },
    )) as typeof fetch;
  try {
    const b = dshShellBridge();
    const c = await b.llmChain!();
    assert.equal(c.via, 'unavailable');
    assert.equal(c.levels.length, 3);
    assert.equal(c.levels[0]!.ok, false);
    assert.deepEqual(c.reasons, ['host-service: a', 'direct: b', 'config: c']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('dsh 桥：llmstatus 503 但 body 不是约定形状 → 退回「端点不可达」白话（行为不变）', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('internal error', { status: 503 })) as typeof fetch;
  try {
    const b = dshShellBridge();
    const c = await b.llmChain!();
    assert.deepEqual(c, { via: 'unavailable', levels: [], reasons: ['LLM 状态端点不可达（HTTP 503）'] });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('自动更新偏好：缺省开、显式关、写回', () => {
  const store = new Map<string, string>();
  const win = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } } as unknown as Window;
  assert.equal(readAutoUpdateCheck(win), true, '缺省开');
  assert.equal(readAutoUpdateCheck(null), true, '无 window 兜底开');
  writeAutoUpdateCheck(win, false);
  assert.equal(store.get(AUTO_UPDATE_KEY), '0');
  assert.equal(readAutoUpdateCheck(win), false);
  writeAutoUpdateCheck(win, true);
  assert.equal(store.get(AUTO_UPDATE_KEY), '1');
  // 存储抛错不炸（无痕模式兜底）。
  const broken = { localStorage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } } } as unknown as Window;
  assert.equal(readAutoUpdateCheck(broken), true);
  assert.doesNotThrow(() => writeAutoUpdateCheck(broken, false));
});
