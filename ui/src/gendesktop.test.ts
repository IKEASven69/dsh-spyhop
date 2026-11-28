/**
 * 桌面生成编排纯函数面单测（P8 桌面批）：与 dsh host 半 orchestrate.ts 移植对齐的口径——
 * prompt 组装 / JSON 容错解析 / 逐条校验；路由层的取消契约与「取消不提交」在 e2e/冒烟轨验
 * （node:test 无 DOM/网络基建，invoke 通道不做假实现）。断言只加不删。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  asSeed, buildGeneratePrompt, buildGenerateSystem, parseLlmJson, validateGenerateDraft,
  type SeedPayload,
} from './gendesktop.ts';

const SEED: SeedPayload = {
  project: 'D:/demo/whale',
  initialized: true,
  tree: {
    entries: [
      { path: 'src', kind: 'dir', depth: 1 },
      { path: 'src/store.ts', kind: 'file', depth: 2 },
      { path: 'src/app.ts', kind: 'file', depth: 2 },
    ],
    truncated: false,
    totalFiles: 2,
    totalDirs: 1,
    maxDepth: 6,
    maxEntries: 500,
  },
  features: [{ id: 'F1', name: '采集', note: '已有功能', files: ['src/store.ts'] }],
  flowEdges: [{ from: 'F1', to: 'F2' }],
  docs: [{ title: '操作指南', type: '指南', features: ['F1'] }],
  pits: [{ id: 'p1', title: '导入崩溃', state: '未修' }],
  acceptance: [{ feature: 'F1', id: 'A1', text: '用户打开页面看到列表', level: 'scenario' }],
};

test('system 提示词给粒度标准与 JSON 形状', () => {
  const s = buildGenerateSystem();
  assert.ok(s.includes('用户可感知的一个完整行为闭环'), '粒度标准在案');
  assert.ok(s.includes('"features"') && s.includes('"flowEdges"') && s.includes('"rationale"'), 'JSON 形状键名齐');
  assert.ok(!s.includes('```'), '不让模型输出围栏');
});

test('prompt 白话投喂种子全要素（树/档案/边/文档/坑/验收）', () => {
  const p = buildGeneratePrompt(SEED);
  assert.ok(p.includes('项目：D:/demo/whale（initialized=true）'));
  assert.ok(p.includes('src/store.ts'));
  assert.ok(p.includes('F1｜采集｜src/store.ts｜已有功能'), '现有功能档案行');
  assert.ok(p.includes('现有流程边：F1→F2'));
  assert.ok(p.includes('相关文档：操作指南（指南，归属 F1）'));
  assert.ok(p.includes('在册的坑：p1 导入崩溃（未修）'));
  assert.ok(p.includes('[F1] 用户打开页面看到列表（scenario）'));
  // 空种子：如实说「无档案」，不编功能。
  const empty = buildGeneratePrompt(asSeed(null));
  assert.ok(empty.includes('现有功能档案：无'));
  assert.ok(empty.includes('initialized=false'));
});

test('parseLlmJson 四档容错：原文/围栏/杂讯截取/截断补平', () => {
  const good = '{"features":[]}';
  assert.deepEqual(parseLlmJson(good), { ok: true, value: { features: [] } });
  const fenced = '好的，这是提案：\n```json\n{"features":[{"name":"A"}]}\n```\n以上。';
  assert.deepEqual(parseLlmJson(fenced), { ok: true, value: { features: [{ name: 'A' }] } });
  const noisy = '前言 {"flowEdges":[]} 后记';
  assert.deepEqual(parseLlmJson(noisy), { ok: true, value: { flowEdges: [] } });
  // 截断补平：字符串里的未闭合括号也能配平回来。
  const truncated = '{"features":[{"name":"采 集","files":["src/store.ts"';
  const r = parseLlmJson(truncated);
  assert.ok(r.ok, '截断补平成功');
  if (r.ok) assert.deepEqual(r.value, { features: [{ name: '采 集', files: ['src/store.ts'] }] });
  assert.equal(parseLlmJson('   ').ok, false, '空文本拒绝');
  assert.equal(parseLlmJson('完全不是 JSON').ok, false, '全败给 ok:false');
});

test('validateGenerateDraft 坏 files/坏端点/重复边剔除计数', () => {
  const value = {
    features: [
      { name: '采集', description: '主闭环', files: ['src/store.ts', 'not-in-tree.ts', 'src/store.ts', ''] },
      { name: '  ', files: [] },
      { description: '没有名字' },
    ],
    flowEdges: [
      { from: '采集', to: 'F1', label: '采集后入库' },
      { from: '幽灵', to: '采集' },
      { from: '采集', to: 'F1', label: '重复边' },
      'not-an-object',
    ],
    rationale: ' 一条主线 ',
  };
  const d = validateGenerateDraft(value, SEED);
  assert.equal(d.features.length, 1);
  assert.deepEqual(d.features[0]!.files, ['src/store.ts'], '树上没有/重复/空路径剔除');
  assert.equal(d.validation.droppedFiles, 3);
  assert.equal(d.validation.droppedFeatures, 2, '空白名与无名字段剔除');
  assert.equal(d.flowEdges.length, 1);
  assert.deepEqual(d.flowEdges[0], { from: '采集', to: 'F1', label: '采集后入库' });
  assert.equal(d.validation.droppedEdges, 3, '坏端点+重复边+非对象剔除');
  assert.equal(d.rationale, '一条主线');
  // 非对象形态 → 空草稿（不崩）。
  assert.equal(validateGenerateDraft(null, SEED).features.length, 0);
  // 上限封顶：>64 功能、>128 边按计数剔除（不整包拒绝）。
  const many = validateGenerateDraft(
    { features: Array.from({ length: 66 }, (_, i) => ({ name: `F${i}`, files: [] })), flowEdges: [] },
    SEED,
  );
  assert.equal(many.features.length, 64);
  assert.equal(many.validation.droppedFeatures, 2);
});

// ---------------------------------------------------------------- 路由层（2026-11-23 实机验收 B6③ 钉回归）

import { desktopGenerateRoute } from './gendesktop.ts';
import type { Api } from './api.ts';
import type { ShellBridge } from './shellbridge.ts';

/** 只实现路由用到的两方法的假 Api（路由只碰 generateSeed / submitInboxGenerate）。 */
function fakeApi(seed: unknown, submitted: { payload?: unknown } = {}): Api {
  return {
    generateSeed: async () => seed,
    submitInboxGenerate: async (_p: string, _t: string, payload: Record<string, unknown>) => {
      submitted.payload = payload;
      return { id: 'g:9', ok: true } as never;
    },
  } as unknown as Api;
}

const noopOpts = () => ({ signal: new AbortController().signal, onProgress: () => {} });

test('desktopGenerateRoute 直连失败包装 llm_unavailable 契约码（B6③：终态指路）', async () => {
  const route = desktopGenerateRoute(
    {
      kind: 'mock',
      llmComplete: async () => { throw new Error('模型服务返回 502 Bad Gateway（没有返回内容）'); },
    } as unknown as ShellBridge,
    fakeApi(SEED),
  );
  const err: unknown = await route('D:/demo/whale', noopOpts()).then(() => null, (e) => e);
  assert.ok(err instanceof Error, '失败应抛错');
  assert.equal((err as { code?: string }).code, 'llm_unavailable', '失败必须带不可用终态契约码（UI 据此给去设置/重试/关闭三键）');
  assert.match((err as Error).message, /502/, '原始细节保留在 message（不进面板文案，但日志可见）');
});

test('desktopGenerateRoute 直连取消 AbortError 原样穿透（取消契约不变）', async () => {
  const route = desktopGenerateRoute(
    {
      kind: 'mock',
      llmComplete: async () => { throw Object.assign(new Error('已取消'), { name: 'AbortError' }); },
    } as unknown as ShellBridge,
    fakeApi(SEED),
  );
  await assert.rejects(
    route('D:/demo/whale', noopOpts()),
    (e: Error) => e.name === 'AbortError',
    '取消不得被包装成 llm_unavailable（取消=收场不是失败终态）',
  );
});

test('desktopGenerateRoute 成功链：直连 → 解析校验 → 收件箱提交（via=direct）', async () => {
  const submitted: { payload?: unknown } = {};
  const route = desktopGenerateRoute(
    {
      kind: 'mock',
      llmComplete: async () => ({
        text: JSON.stringify({
          features: [{ name: '采集', description: '主闭环', files: ['src/store.ts'] }],
          flowEdges: [{ from: '采集', to: 'F1', label: '采集后入库' }],
          rationale: '一条主线',
        }),
        model: 'mock-model',
      }),
    } as unknown as ShellBridge,
    fakeApi(SEED, submitted),
  );
  const out = await route('D:/demo/whale', noopOpts());
  assert.equal(out.features, 1);
  assert.equal(out.flowEdges, 1);
  assert.equal(out.via, 'direct');
  assert.equal(out.parseFailed, false);
  const payload = submitted.payload as { meta?: { via?: string; source?: string } };
  assert.equal(payload?.meta?.via, 'direct', '候选 meta 带通道（收件箱可见）');
  assert.equal(payload?.meta?.source, 'desktop-shell/generate');
});
