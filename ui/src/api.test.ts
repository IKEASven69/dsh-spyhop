import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from './api.ts';
import type { Transport } from './transport/types.ts';

function recording(): { t: Transport; calls: [string, string, unknown][] } {
  const calls: [string, string, unknown][] = [];
  const t: Transport = {
    kind: 'mock',
    describe: 'rec',
    get: async (path) => (calls.push(['GET', path, undefined]), {}),
    post: async (path, body) => (calls.push(['POST', path, body]), {}),
  };
  return { t, calls };
}

test('路径与查询串按契约拼装（项目路径做 URL 编码）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  await api.health();
  await api.openProject('D:\\coding\\鲸 scout');
  await api.openProject('D:\\x', ['lib/', '.tsc/']);
  await api.openProject('D:\\y', []);
  await api.initProject('D:\\x');
  await api.graph('D:\\coding\\a+b');
  await api.layout('D:\\x');
  await api.events('D:\\x', 3);
  await api.events('D:\\x');
  await api.saveLayout('D:\\x', { 'feature:F1': { x: 1, y: 2 } });
  await api.saveLayout('D:\\x', {}, { x: 0, y: 0, z: 0.8 });
  assert.deepEqual(calls, [
    ['GET', '/api/health', undefined],
    ['POST', '/api/project/open', { path: 'D:\\coding\\鲸 scout' }],
    ['POST', '/api/project/open', { path: 'D:\\x', exclude: ['lib/', '.tsc/'] }],
    ['POST', '/api/project/open', { path: 'D:\\y' }],
    ['POST', '/api/project/init', { path: 'D:\\x' }],
    ['GET', '/api/graph?project=D%3A%5Ccoding%5Ca%2Bb', undefined],
    ['GET', '/api/layout?project=D%3A%5Cx', undefined],
    ['GET', '/api/events?project=D%3A%5Cx&since=3', undefined],
    ['GET', '/api/events?project=D%3A%5Cx&since=0', undefined],
    ['POST', '/api/layout/save', { project: 'D:\\x', positions: { 'feature:F1': { x: 1, y: 2 } } }],
    ['POST', '/api/layout/save', { project: 'D:\\x', positions: {}, camera: { x: 0, y: 0, z: 0.8 } }],
  ]);
});

test('bindSource 拼装 POST /api/source/bind（P2：libs 库绑定）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  await api.bindSource('D:\\x', 'docs', 'vault/');
  assert.deepEqual(calls, [
    ['POST', '/api/source/bind', { project: 'D:\\x', lib: 'docs', dir: 'vault/' }],
  ]);
});

test('listPits/createPit/updatePit/deletePit 拼装（M2 契约 §pit；vcmd null 原样透传）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  const P = 'D:' + String.fromCharCode(92) + 'x'; // 'D:\x'（测试路径字面量，避免转义歧义）
  await api.listPits(P);
  await api.listPits(P, { state: '未修' });
  await api.createPit(P, { title: '新坑', mounts: ['dir:lib', 'feature:F1'], verify: 2 });
  await api.updatePit(P, 'p1', { state: '已修', vcmd: null });
  await api.deletePit(P, 'p1');
  assert.deepEqual(calls, [
    ['GET', '/api/pits?project=D%3A%5Cx', undefined],
    ['GET', '/api/pits?project=D%3A%5Cx&state=' + encodeURIComponent('未修'), undefined],
    ['POST', '/api/pit/create', { project: P, title: '新坑', mounts: ['dir:lib', 'feature:F1'], verify: 2 }],
    ['POST', '/api/pit/update', { project: P, id: 'p1', state: '已修', vcmd: null }],
    ['POST', '/api/pit/delete', { project: P, id: 'p1' }],
  ]);
});

test('listMemory/createMemory/updateMemory/deleteMemory/saveMemoryPrefs 拼装（M2 契约 §memory）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  const P = 'D:' + String.fromCharCode(92) + 'x';
  await api.listMemory(P);
  await api.createMemory(P, { title: '新知识', kind: '项目策略', why: '为什么' });
  await api.updateMemory(P, 'm1', { scope: 'personal', life: '已作废' });
  await api.updateMemory(P, 'm1', { life: '试用' });
  await api.deleteMemory(P, 'm1');
  await api.deleteMemory(P, 'm1', 'personal');
  await api.saveMemoryPrefs(P, { learn_paused: true });
  assert.deepEqual(calls, [
    ['GET', '/api/memory?project=D%3A%5Cx', undefined],
    ['POST', '/api/memory/create', { project: P, title: '新知识', kind: '项目策略', why: '为什么' }],
    ['POST', '/api/memory/update', { project: P, id: 'm1', scope: 'personal', life: '已作废' }],
    ['POST', '/api/memory/update', { project: P, id: 'm1', life: '试用' }],
    ['POST', '/api/memory/delete', { project: P, id: 'm1' }],
    ['POST', '/api/memory/delete', { project: P, id: 'm1', scope: 'personal' }],
    ['POST', '/api/memory/prefs', { project: P, learn_paused: true }],
  ]);
});

test('listChecks/runChecks 拼装（M2 第 5 轮契约 §checks；点名与超时可省；M3 R1a 起条目点名）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  const P = 'D:' + String.fromCharCode(92) + 'x';
  await api.listChecks(P);
  await api.runChecks(P);
  await api.runChecks(P, 'F1');
  await api.runChecks(P, 'F1', { timeoutSecs: 30 });
  await api.runChecks(P, 'F1', { acceptance: 'A2' });
  assert.deepEqual(calls, [
    ['GET', '/api/checks?project=D%3A%5Cx', undefined],
    ['POST', '/api/checks/run', { project: P }],
    ['POST', '/api/checks/run', { project: P, feature: 'F1' }],
    ['POST', '/api/checks/run', { project: P, feature: 'F1', timeout_secs: 30 }],
    ['POST', '/api/checks/run', { project: P, feature: 'F1', acceptance: 'A2' }],
  ]);
});

test('waiveChecks 拼装（M3 R1a D33：reason 必带、by/acceptance 可省）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  const P = 'proj';
  await api.waiveChecks(P, 'F1', { reason: '外部依赖挂了，先放行', by: '张三' });
  await api.waiveChecks(P, 'F1', { reason: '条目级放行', acceptance: 'A3' });
  assert.deepEqual(calls, [
    ['POST', '/api/checks/waive', { project: P, feature: 'F1', reason: '外部依赖挂了，先放行', by: '张三' }],
    ['POST', '/api/checks/waive', { project: P, feature: 'F1', reason: '条目级放行', acceptance: 'A3' }],
  ]);
});

test('listHistory/readHistoryItem/restoreHistory 拼装（M2 第 5 轮·后半契约 §版本管理；path 可省）', async () => {
  const { t, calls } = recording();
  const api = createApi(t);
  const P = 'D:' + String.fromCharCode(92) + 'x';
  await api.listHistory(P);
  await api.readHistoryItem(P, '20261115T010000000000Z', '.archmap/tasks/t1.md');
  await api.restoreHistory(P, '20261115T010000000000Z');
  await api.restoreHistory(P, '20261115T010000000000Z', '.archmap/tasks/t1.md');
  assert.deepEqual(calls, [
    ['GET', '/api/history?project=D%3A%5Cx', undefined],
    ['GET', '/api/history/item?project=D%3A%5Cx&id=20261115T010000000000Z&path=' + encodeURIComponent('.archmap/tasks/t1.md'), undefined],
    ['POST', '/api/history/restore', { project: P, id: '20261115T010000000000Z' }],
    ['POST', '/api/history/restore', { project: P, id: '20261115T010000000000Z', path: '.archmap/tasks/t1.md' }],
  ]);
});
