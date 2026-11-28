import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeGenerateChannel,
  isAbortError,
  isGenerateUnavailable,
  isPluginServedApp,
  pluginGenerateRoute,
  resolveGenerateRoute,
  PLUGIN_GENERATE_ENDPOINT,
  type GenerateOutcome,
  type GenerateRoute,
} from './generate.ts';

const route: GenerateRoute = async () => ({ features: 1, flowEdges: 1 });

function winWith(routeValue: GenerateRoute | undefined): Window {
  const w = routeValue === undefined ? {} : { __spyhopGenerateRoute: routeValue };
  return w as unknown as Window;
}

function winAt(href: string | undefined): Window {
  const w = href === undefined ? {} : { location: { href } };
  return w as unknown as Window;
}

test('resolveGenerateRoute：显式注入优先于 window 挂载的路由', () => {
  const other: GenerateRoute = async () => ({ features: 2, flowEdges: 0 });
  assert.equal(resolveGenerateRoute(winWith(route), other), other);
});

test('resolveGenerateRoute：无显式注入时读 window.__spyhopGenerateRoute；缺省 = null（通道未接线）', () => {
  assert.equal(resolveGenerateRoute(winWith(route)), route);
  assert.equal(resolveGenerateRoute(winWith(undefined)), null);
  assert.equal(resolveGenerateRoute(null), null);
});

test('resolveGenerateRoute（P2 切片2 第三通道）：host 半提供的页面（/dsh-spyhop/app/ 下）自动内置编排路由', () => {
  const builtIn = resolveGenerateRoute(winAt('http://127.0.0.1:8790/dsh-spyhop/app/?embed=1'));
  assert.equal(typeof builtIn, 'function');
  const injected: GenerateRoute = async () => ({ features: 0, flowEdges: 0 });
  // 显式注入仍然最优先（实验/单测通道不被内置通道顶掉）。
  assert.equal(resolveGenerateRoute(winAt('http://127.0.0.1:8790/dsh-spyhop/app/'), injected), injected);
  assert.equal(resolveGenerateRoute(winWith(route), undefined), route);
});

test('resolveGenerateRoute：非 host 半页面（桌面壳/静态服务/无 location）不走内置通道 → null', () => {
  assert.equal(resolveGenerateRoute(winAt('http://127.0.0.1:4173/?kernel=x')), null);
  assert.equal(resolveGenerateRoute(winAt('http://dsh.example/dsh-spyhop/apple')), null);
  assert.equal(resolveGenerateRoute(winAt(undefined)), null);
});

test('isPluginServedApp：按地址 pathname 判定，缺 location / 非 URL / 前缀边界都如实 false', () => {
  assert.equal(isPluginServedApp(winAt('http://127.0.0.1:1/dsh-spyhop/app/')), true);
  assert.equal(isPluginServedApp(winAt('http://127.0.0.1:1/dsh-spyhop/app/?embed=1&theme=dark')), true);
  assert.equal(isPluginServedApp(winAt('http://127.0.0.1:1/dsh-spyhop/api/health')), false);
  assert.equal(isPluginServedApp(winAt('http://127.0.0.1:1/dsh-spyhop/apple')), false);
  assert.equal(isPluginServedApp(winAt(undefined)), false);
  assert.equal(isPluginServedApp(null), false);
});

test('isAbortError：只认 AbortError 名（取消契约），普通错误不算取消', () => {
  assert.ok(isAbortError(new DOMException('aborted', 'AbortError')));
  assert.ok(isAbortError(Object.assign(new Error('x'), { name: 'AbortError' })));
  assert.equal(isAbortError(new Error('boom')), false);
  assert.equal(isAbortError('AbortError'), false);
  assert.equal(isAbortError(null), false);
});

/** fetch 桩：按序吐响应/异常，记录调用参数；测试结束恢复全局 fetch。 */
function withFetchStub(stub: (input: unknown, init?: RequestInit) => Promise<Response>, fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  const calls: Array<{ input: unknown; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ input, init });
    return stub(input, init);
  }) as typeof fetch;
  return fn().finally(() => {
    assert.equal(calls.length >= 1, true);
    assert.equal(String(calls[0]?.input), PLUGIN_GENERATE_ENDPOINT);
    assert.equal((calls[0]?.init as RequestInit | undefined)?.method, 'POST');
    globalThis.fetch = real;
  });
}

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('pluginGenerateRoute：成功响应映射候选计数与附加信息（via/降级链过滤/candidateId）', async () => {
  await withFetchStub(
    async () =>
      jsonResponse(200, {
        ok: true,
        project: 'D:/x',
        candidateId: 'generate:7',
        features: 3,
        flowEdges: 2,
        via: 'config',
        degradation: ['host-service: 宿主 llm 服务缺席', 'direct: settings 不可读', '垃圾行'],
        parseFailed: false,
      }),
    async () => {
      const r = pluginGenerateRoute();
      const notes: string[] = [];
      const out = await r('D:/x', {
        signal: new AbortController().signal,
        onProgress: (p) => notes.push(p.note),
      });
      assert.deepEqual(
        { features: out.features, flowEdges: out.flowEdges, candidateId: out.candidateId, via: out.via },
        { features: 3, flowEdges: 2, candidateId: 'generate:7', via: 'config' },
      );
      assert.deepEqual(out.degradation, ['host-service: 宿主 llm 服务缺席', 'direct: settings 不可读']);
      assert.equal(out.parseFailed, undefined);
      assert.ok(notes.length >= 2);
    },
  );
});

test('pluginGenerateRoute：llm_off 不可用态 → 抛宿主白话 message（LLM 通道已关闭）并带错误码', async () => {
  await withFetchStub(
    async () =>
      jsonResponse(503, {
        error: { code: 'llm_off', message: 'LLM 通道已关闭：本次以 ARCHMAP_LLM=0 启动，全部 AI 生成路径已停用。' },
      }),
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: new AbortController().signal, onProgress: () => {} }),
        (e: unknown) => e instanceof Error && e.message.includes('LLM 通道已关闭') && (e as { code?: string }).code === 'llm_off',
      );
    },
  );
});

test('pluginGenerateRoute：503 llm_unavailable 结构化不可用体 → 抛错带契约码（isGenerateUnavailable 认定不可用终态）', async () => {
  await withFetchStub(
    async () =>
      jsonResponse(503, {
        error: { code: 'llm_unavailable', message: 'LLM 通道当前不可用（模型解析三级降级链全败）：host-service: a；direct: b；config: c' },
        via: 'unavailable',
        reasons: ['host-service: a', 'direct: b', 'config: c'],
      }),
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: new AbortController().signal, onProgress: () => {} }),
        (e: unknown) =>
          isGenerateUnavailable(e) && e instanceof Error && (e as { code?: string }).code === 'llm_unavailable',
      );
    },
  );
});

test('isGenerateUnavailable：只认 llm_unavailable / llm_off 两个契约码（英文内部术语与普通错误不认）', () => {
  assert.equal(isGenerateUnavailable(Object.assign(new Error('x'), { code: 'llm_unavailable' })), true);
  assert.equal(isGenerateUnavailable(Object.assign(new Error('x'), { code: 'llm_off' })), true);
  assert.equal(isGenerateUnavailable(Object.assign(new Error('x'), { code: 'bad_param' })), false);
  assert.equal(isGenerateUnavailable(Object.assign(new Error('x'), { code: 'generate_failed' })), false);
  assert.equal(isGenerateUnavailable(new Error('cannot get property "llm" without inject')), false);
  assert.equal(isGenerateUnavailable('llm_unavailable'), false);
  assert.equal(isGenerateUnavailable(null), false);
  assert.equal(isGenerateUnavailable(undefined), false);
});

test('pluginGenerateRoute：非 JSON 错误体 → HTTP 状态兜底文案；响应缺 ok:true → 形状异常', async () => {
  await withFetchStub(
    async () => jsonResponse(500, { not: 'json' }),
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: new AbortController().signal, onProgress: () => {} }),
        (e: unknown) => e instanceof Error && e.message.includes('HTTP 500'),
      );
    },
  );
  await withFetchStub(
    async () => jsonResponse(200, { unexpected: true }),
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: new AbortController().signal, onProgress: () => {} }),
        (e: unknown) => e instanceof Error && e.message.includes('约定的形状'),
      );
    },
  );
});

test('pluginGenerateRoute：fetch abort 以 AbortError 名拒绝（取消契约），非 abort 网络错误转白话', async () => {
  const ctrl = new AbortController();
  await withFetchStub(
    async () => {
      throw new DOMException('aborted', 'AbortError');
    },
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: ctrl.signal, onProgress: () => {} }),
        (e: unknown) => isAbortError(e),
      );
    },
  );
  await withFetchStub(
    async () => {
      throw new Error('ECONNREFUSED');
    },
    async () => {
      const r = pluginGenerateRoute();
      await assert.rejects(
        r('D:/x', { signal: new AbortController().signal, onProgress: () => {} }),
        (e: unknown) => e instanceof Error && e.message.includes('不可达') && !isAbortError(e),
      );
    },
  );
});

test('describeGenerateChannel：via 白话化 + 降级路径去重保序；未上报通道 = 空串', () => {
  assert.equal(describeGenerateChannel({ features: 1, flowEdges: 0 }), '');
  assert.equal(
    describeGenerateChannel({ features: 2, flowEdges: 1, via: 'config' }),
    '（通道：插件专属配置）',
  );
  assert.equal(
    describeGenerateChannel({
      features: 2,
      flowEdges: 1,
      via: 'host-service',
      degradation: [],
    }),
    '（通道：宿主模型服务）',
  );
  assert.equal(
    describeGenerateChannel({
      features: 2,
      flowEdges: 1,
      via: 'config',
      degradation: ['host-service: x', 'direct: y', 'host-service: 又一条', '没有冒号的行'],
    }),
    '（通道：插件专属配置；降级路径：宿主模型服务 → 直连模型）',
  );
});

test('describeGenerateChannel：未知 via 原样显示（不猜）；解析失败标记不影响通道文案', () => {
  const outcome: GenerateOutcome = { features: 0, flowEdges: 0, via: 'future-level', parseFailed: true };
  assert.equal(describeGenerateChannel(outcome), '（通道：future-level）');
});
