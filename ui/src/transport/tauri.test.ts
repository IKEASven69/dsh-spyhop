import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTauriTransport, findTauriInvoke, type InvokeFn } from './tauri.ts';
import { KernelDown, KernelError } from './types.ts';

function recorder(reply: (cmd: string) => unknown): { invoke: InvokeFn; calls: [string, unknown][] } {
  const calls: [string, unknown][] = [];
  const invoke: InvokeFn = async (cmd, args) => {
    calls.push([cmd, args]);
    return reply(cmd);
  };
  return { invoke, calls };
}

test('get/post 走 kernel_get/kernel_post，透传 path 与 body', async () => {
  const r = recorder(() => ({ status: 200, body: { ok: true } }));
  const t = createTauriTransport(r.invoke);
  assert.deepEqual(await t.get('/api/health'), { ok: true });
  await t.post('/api/project/open', { path: 'D:\\p' });
  assert.deepEqual(r.calls, [
    ['kernel_get', { path: '/api/health' }],
    ['kernel_post', { path: '/api/project/open', body: { path: 'D:\\p' } }],
  ]);
  assert.equal(t.kind, 'tauri');
});

test('status >= 400 → 按契约错误体抛 KernelError', async () => {
  const t = createTauriTransport(recorder(() => ({ status: 409, body: { error: { code: 'already_initialized', message: '已初始化' } } })).invoke);
  await assert.rejects(t.post('/api/project/init', { path: 'x' }), (e: unknown) => e instanceof KernelError && e.code === 'already_initialized' && e.status === 409);
});

test('invoke reject → KernelDown；返回格式不符 → bad_response', async () => {
  const down = createTauriTransport(async () => {
    throw 'connection refused';
  });
  await assert.rejects(down.get('/api/health'), (e: unknown) => e instanceof KernelDown && /connection refused/.test(e.message));
  const weird = createTauriTransport(recorder(() => 'not-an-object').invoke);
  await assert.rejects(weird.get('/api/health'), (e: unknown) => e instanceof KernelError && e.code === 'bad_response');
});

test('findTauriInvoke：__TAURI__.core 优先，其次 __TAURI_INTERNALS__，都没有 → null', async () => {
  const seen: string[] = [];
  const core = { invoke: async (cmd: string) => (seen.push(`core:${cmd}`), null) };
  const internals = { invoke: async (cmd: string) => (seen.push(`internals:${cmd}`), null) };
  await findTauriInvoke({ __TAURI__: { core }, __TAURI_INTERNALS__: internals })!('a');
  await findTauriInvoke({ __TAURI_INTERNALS__: internals })!('b');
  assert.deepEqual(seen, ['core:a', 'internals:b']);
  assert.equal(findTauriInvoke({}), null);
  assert.equal(findTauriInvoke(undefined), null);
  assert.equal(findTauriInvoke({ __TAURI__: { core: {} } }), null);
});
