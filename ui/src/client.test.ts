import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_PATH, embedUrl, inject, apply, type DynamicSlots, type HostContext } from './client.ts';

test('embedUrl：dsh 插件全页 iframe 地址', () => {
  assert.equal(APP_PATH, '/dsh-spyhop/app/');
  assert.equal(embedUrl(), '/dsh-spyhop/app/?embed=1');
  assert.equal(embedUrl('dark'), '/dsh-spyhop/app/?embed=1&theme=dark');
  assert.equal(embedUrl('light'), '/dsh-spyhop/app/?embed=1&theme=light');
});

test('inject 声明 slots 服务（cordis 缺服务拒加载）', () => {
  assert.deepEqual(inject, ['slots']);
});

function mockSlots(): { slots: DynamicSlots; injected: string[]; regs: { options: Record<string, unknown>; component: unknown }[] } {
  const injected: string[] = [];
  const regs: { options: Record<string, unknown>; component: unknown }[] = [];
  const slots: DynamicSlots = {
    inject: (key, cb) => {
      injected.push(key);
      cb(); // cordis 语义：槽位物化时才注册，mock 立即物化
      return () => {};
    },
    register: (options, component) => {
      regs.push({ options, component });
      return () => {};
    },
  };
  return { slots, injected, regs };
}

test('apply：注册 main 槽（key=spyhop）+ sidebar.panellist 行（P2 壳注册，2026-11-13 改名）', () => {
  const { slots, injected, regs } = mockSlots();
  apply({ slots });
  assert.deepEqual(injected, ['main', 'sidebar.panellist']);
  const main = regs.find((r) => r.options.name === 'main');
  assert.equal(main?.options.key, 'spyhop');
  assert.equal(main?.options.registrant, 'dsh-spyhop');
  const row = regs.find((r) => r.options.name === 'sidebar.panellist');
  assert.equal(row?.options.id, 'spyhop');
  assert.equal((row?.options.label as () => string)(), '鲸瞰工作台');
  assert.equal(row?.options.order, 56);
});

test('apply：slots 缺席降级——告警不抛错（全页路由不依赖 client 半）', () => {
  let warned = '';
  const ctx: HostContext = { logger: { warn: (m: string) => { warned = m; } } };
  assert.doesNotThrow(() => apply(ctx));
  assert.match(warned, /slots/);
});
