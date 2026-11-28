import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFetchTransport, type FetchFn } from './fetch.ts';
import { KernelDown, KernelError } from './types.ts';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fake(handler: (url: string) => Response | Promise<Response>): { fn: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    return handler(url);
  };
  return { fn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('GET：拼接 base 与路径（去掉 base 末尾斜杠），不带 body', async () => {
  const f = fake(() => json(200, { ok: true }));
  const t = createFetchTransport({ base: 'http://127.0.0.1:9999/', fetchFn: f.fn });
  assert.deepEqual(await t.get('/api/health'), { ok: true });
  assert.equal(f.calls[0].url, 'http://127.0.0.1:9999/api/health');
  assert.equal(f.calls[0].init?.method, 'GET');
  assert.equal(f.calls[0].init?.body, undefined);
  assert.equal(t.kind, 'fetch');
  // R1a 对照表 #20：describe 白话「本地服务」，完整地址在 detail（悬停详情）。
  assert.equal(t.describe, '本地服务');
  assert.equal(t.detail, 'fetch http://127.0.0.1:9999');
});

test('POST：JSON body + Content-Type: application/json', async () => {
  const f = fake(() => json(200, { project: 'p', mode: 'readonly' }));
  const t = createFetchTransport({ base: 'http://h:1', fetchFn: f.fn });
  await t.post('/api/project/open', { path: 'D:\\x\\鲸' });
  const init = f.calls[0].init!;
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json' });
  assert.equal(init.body, JSON.stringify({ path: 'D:\\x\\鲸' }));
});

test('契约错误体 → KernelError(code, message, status)', async () => {
  const f = fake(() => json(404, { error: { code: 'project_not_open', message: '项目未打开：x' } }));
  const t = createFetchTransport({ base: 'http://h:1', fetchFn: f.fn });
  await assert.rejects(t.get('/api/graph?project=x'), (e: unknown) => {
    assert.ok(e instanceof KernelError);
    assert.equal(e.code, 'project_not_open');
    assert.equal(e.status, 404);
    assert.equal(e.message, '项目未打开：x');
    return true;
  });
});

test('不符合契约的错误体或非 JSON 响应 → bad_response', async () => {
  for (const res of [() => json(500, { oops: 1 }), () => new Response('<html>', { status: 502 }), () => new Response('not json', { status: 200 })]) {
    const t = createFetchTransport({ base: 'http://h:1', fetchFn: fake(res).fn });
    await assert.rejects(t.get('/api/health'), (e: unknown) => e instanceof KernelError && e.code === 'bad_response');
  }
});

test('网络错误 → KernelDown，白话消息（地址不进文案，对照表 #21）', async () => {
  const fn: FetchFn = async () => {
    throw new TypeError('Failed to fetch');
  };
  const t = createFetchTransport({ base: 'http://127.0.0.1:8791', fetchFn: fn });
  await assert.rejects(t.get('/api/health'), (e: unknown) => {
    assert.ok(e instanceof KernelDown);
    assert.match(e.message, /连不上本地服务/);
    assert.doesNotMatch(e.message, /127\.0\.0\.1:8791/);
    return true;
  });
});

test('空 body 的成功响应返回 null', async () => {
  const t = createFetchTransport({ base: 'http://h:1', fetchFn: fake(() => new Response('', { status: 200 })).fn });
  assert.equal(await t.get('/x'), null);
});

test('dsh 代理的 502 kernel_down → KernelDown（保留代理给出的引导文案）；kernel_mismatch 仍是 KernelError', async () => {
  const down = createFetchTransport({
    base: 'http://h:1/dsh-spyhop',
    fetchFn: fake(() => json(502, { error: { code: 'kernel_down', message: '连不上鲸瞰工作台服务 http://127.0.0.1:8791（来源：缺省地址）：ECONNREFUSED。请先启动鲸瞰工作台桌面版' } })).fn,
  });
  await assert.rejects(down.get('/api/health'), (e: unknown) => {
    assert.ok(e instanceof KernelDown);
    assert.match(e.message, /请先启动鲸瞰工作台桌面版/);
    return true;
  });
  const mismatch = createFetchTransport({
    base: 'http://h:1/dsh-spyhop',
    fetchFn: fake(() => json(502, { error: { code: 'kernel_mismatch', message: '上运行的不是鲸瞰工作台的服务' } })).fn,
  });
  await assert.rejects(mismatch.get('/api/health'), (e: unknown) => e instanceof KernelError && e.code === 'kernel_mismatch');
});
