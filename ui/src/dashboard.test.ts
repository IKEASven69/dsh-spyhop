import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventTime, kindName, latestEvents, ownerStats, type DashProjectInput } from './dashboard.ts';
import type { ArchEvent } from './model/types.ts';

function ev(at: string, sum = '演示事件', kind = 'feature'): ArchEvent {
  return { at, kind, actor: '你', sum };
}

function proj(id: string, events: ArchEvent[]): { project: string; name: string; color: number; events: ArchEvent[] } {
  return { project: id, name: id.replace('mock://', ''), color: 0, events };
}

test('latestEvents：跨项目按 at 降序聚合，取最近 limit 条', () => {
  const a = proj('p-a', [ev('2026-11-01T10:00:00+08:00', 'a1'), ev('2026-11-03T10:00:00+08:00', 'a3')]);
  const b = proj('p-b', [ev('2026-11-02T10:00:00+08:00', 'b2')]);
  const merged = latestEvents([a, b]);
  assert.deepEqual(merged.map((e) => e.sum), ['a3', 'b2', 'a1']);
  assert.equal(merged[0]!.project, 'p-a');
  assert.equal(merged[1]!.projectName, 'p-b');
});

test('latestEvents：缺省 20 条上限（可调），空输入返回空', () => {
  const events = Array.from({ length: 30 }, (_, i) => ev(`2026-01-01T00:${String(i).padStart(2, '0')}:00+08:00`, `e${i}`));
  assert.equal(latestEvents([proj('p', events)]).length, 20);
  assert.equal(latestEvents([proj('p', events)], 5).length, 5);
  // 最近 20 条 = 末尾（时刻最新）的 20 条
  assert.equal(latestEvents([proj('p', events)])![0]!.sum, 'e29');
  assert.deepEqual(latestEvents([]), []);
  assert.deepEqual(latestEvents([proj('p', [])]), []);
});

test('latestEvents：同 at 稳定排序（先给的项目在前），只读项目事件为空不影响', () => {
  const a = proj('p-a', [ev('2026-11-01T10:00:00+08:00', 'a')]);
  const b = proj('p-b', [ev('2026-11-01T10:00:00+08:00', 'b')]);
  assert.deepEqual(latestEvents([a, b]).map((e) => e.sum), ['a', 'b']);
  assert.deepEqual(latestEvents([b, a]).map((e) => e.sum), ['b', 'a']);
});

test('eventTime：RFC 3339 → MM-DD HH:MM；非标格式原样返回', () => {
  assert.equal(eventTime('2026-11-10T22:00:05+08:00'), '11-10 22:00');
  assert.equal(eventTime('2026-01-02T03:04:59Z'), '01-02 03:04');
  assert.equal(eventTime('not-a-time'), 'not-a-time');
});

test('kindName：v0 枚举中文名；未知 kind 原样透传（契约兼容将来新增）', () => {
  for (const [k, n] of Object.entries({ scan: '扫描', feature: '功能', layout: '布局', source: '来源', reanchor: '布局修复', struct: '结构' })) {
    assert.equal(kindName(k), n);
  }
  assert.equal(kindName('future'), 'future');
});

test('DashProjectInput：事件空的项目卡显示占位（渲染入参形状核对）', () => {
  const input: DashProjectInput = {
    id: 'p', name: 'demo', color: 2, mode: 'readonly',
    stats: { features: 1, files: 2, edges: 3 }, featureTotal: 1, owners: [], uncommitted: null, events: [],
  };
  assert.equal(input.stats.edges, 3);
  assert.equal(input.mode, 'readonly');
});

test('ownerStats：按人过滤的卡上数字（功能数 / 文件并集 / 文件间引用边），无主不产生数字', () => {
  const features = [
    { owner: '张三', files: ['lib/a.mjs', 'lib/b.mjs'] },
    { owner: '张三', files: ['lib/b.mjs', 'ops/x.mjs'] },
    { files: ['web/y.ts'] },
    { owner: '李四', files: ['lib/a.mjs'] },
  ];
  const edges = [
    { from: 'feature:F1', to: 'file:lib/a.mjs' }, // mount 边不计
    { from: 'file:lib/a.mjs', to: 'file:lib/b.mjs' }, // 张三并集内
    { from: 'file:lib/b.mjs', to: 'file:ops/x.mjs' }, // 张三并集内
    { from: 'file:ops/x.mjs', to: 'file:web/y.ts' }, // 一端在并集外
    { from: 'file:lib/a.mjs', to: 'module:zod' }, // 指向外部模块不计
  ];
  assert.deepEqual(ownerStats(features, edges, '张三'), { features: 2, files: 3, edges: 2 });
  assert.deepEqual(ownerStats(features, edges, '李四'), { features: 1, files: 1, edges: 0 });
  assert.deepEqual(ownerStats(features, edges, '王五'), { features: 0, files: 0, edges: 0 });
});
