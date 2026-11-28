import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  captureWorkspace, codeLayerOf, layersOf, recentEntries, restorePlan, sameSnapshot, sortEntries, tidyCamera,
  workspaceNameError, type WorkspaceSnapshot,
} from './workspace.ts';

const CAM = { x: 10.04, y: -3.96, z: 0.8 };

function scene(overrides: Partial<Parameters<typeof captureWorkspace>[1]> = {}) {
  return {
    active: ['D:/a', 'D:/b'],
    camera: CAM,
    mode: 'work' as const,
    codeLayer: true,
    selected: 'D:/a|feature:F1',
    ...overrides,
  };
}

test('captureWorkspace：项目组合/相机/图层/模式/选中逐项进快照（多层多值）', () => {
  const ws = captureWorkspace('巡检', scene());
  assert.equal(ws.name, '巡检');
  assert.deepEqual(ws.projects, [
    {
      path: 'D:/a',
      camera: tidyCamera(CAM),
      layers: ['feature', 'code'],
      mode: 'work',
      selected: 'feature:F1',
    },
    { path: 'D:/b', camera: tidyCamera(CAM), layers: ['feature', 'code'], mode: 'work' },
  ]);
  // 快照是独立副本：各项目相机对象互不相同，改快照不串改其它项目。
  assert.notEqual(ws.projects[0]!.camera, ws.projects[1]!.camera);
  const before = tidyCamera(CAM);
  ws.projects[0]!.camera.x = 999;
  assert.deepEqual(tidyCamera(CAM), before);
});

test('captureWorkspace：徽章模式/关代码图层/无选中', () => {
  const ws = captureWorkspace('s', scene({ mode: 'badge', codeLayer: false, selected: null }));
  assert.deepEqual(ws.projects[0], { path: 'D:/a', camera: tidyCamera(CAM), layers: ['feature'], mode: 'badge' });
  assert.equal('selected' in ws.projects[0]!, false);
});

test('tidyCamera：容差取整（x/y 一位小数、z 四位）——相机尾差不误报脏', () => {
  assert.deepEqual(tidyCamera({ x: 10.0400001, y: -3.9599999, z: 0.80000001 }), { x: 10, y: -4, z: 0.8 });
});

test('sameSnapshot：组合/顺序/相机/图层/模式/选中任一变化即不同', () => {
  const base = () => captureWorkspace('w', scene());
  assert.equal(sameSnapshot(base(), base()), true, '同现场（含浮点尾差）应相等');
  assert.equal(sameSnapshot(base(), captureWorkspace('改名', scene())), true, 'name 不参与现场比较');
  const cases: WorkspaceSnapshot[] = [
    captureWorkspace('w', scene({ active: ['D:/b', 'D:/a'] })), // 顺序变
    captureWorkspace('w', scene({ active: ['D:/a'] })), // 组合变
    captureWorkspace('w', scene({ camera: { ...CAM, z: 1.2 } })), // 相机变
    captureWorkspace('w', scene({ mode: 'badge' })), // 模式变
    captureWorkspace('w', scene({ codeLayer: false })), // 图层变
    captureWorkspace('w', scene({ selected: 'D:/b|file:lib/x.ts' })), // 选中变
    captureWorkspace('w', scene({ selected: null })),
  ];
  assert.equal(sameSnapshot(base(), cases[0]!), false);
  assert.equal(sameSnapshot(base(), cases[1]!), false);
  assert.equal(sameSnapshot(base(), cases[2]!), false);
  // 容差内：y=-3.96±0.04 内的尾差（tidyCamera 取整后相同）不算改动。
  assert.equal(sameSnapshot(base(), captureWorkspace('w', scene({ camera: { ...CAM, y: -3.959999 } }))), true);
  assert.equal(sameSnapshot(base(), cases[3]!), false);
  assert.equal(sameSnapshot(base(), cases[4]!), false);
  assert.equal(sameSnapshot(base(), cases[5]!), false);
  assert.equal(sameSnapshot(base(), cases[6]!), false);
});

test('restorePlan：模式/图层/相机取首个项目的值；路径去重保序；selected 取首个', () => {
  const plan = restorePlan({
    name: 'w',
    projects: [
      { path: 'D:/a', camera: { x: 1, y: 2, z: 0.5 }, layers: ['feature'], mode: 'badge', selected: 'feature:F9' },
      { path: 'D:/a', camera: { x: 9, y: 9, z: 2 }, layers: ['feature', 'code'], mode: 'work' },
      { path: 'D:/b', camera: { x: 5, y: 5, z: 1 }, layers: ['feature', 'code'], mode: 'work', selected: 'dir:lib' },
    ],
  });
  assert.deepEqual(plan.paths, ['D:/a', 'D:/b']);
  assert.deepEqual(plan.camera, { x: 1, y: 2, z: 0.5 }, '相机取首个合法的');
  assert.equal(plan.mode, 'badge', '模式取首个项目的值（多项目同框保存时各记同值）');
  assert.equal(plan.codeLayer, false);
  assert.deepEqual(plan.selection, { project: 'D:/a', key: 'feature:F9' });
});

test('restorePlan：坏数据防御——坏条目跳过、坏相机不选、空项目退回缺省', () => {
  assert.deepEqual(restorePlan({ name: 'w', projects: [] }), {
    paths: [], mode: 'badge', codeLayer: false, camera: null, selection: null,
  });
  const plan = restorePlan({
    name: 'w',
    projects: [
      { path: '', camera: { x: 1, y: 2, z: 0.5 }, layers: ['feature'], mode: 'work' }, // 空 path 跳过
      { path: 'D:/z', camera: { x: 0, y: 0, z: -1 }, layers: [], mode: 'weird' }, // 坏相机/坏模式
      { path: 'D:/ok', camera: { x: 3, y: 4, z: 1 }, layers: ['feature', 'code'], mode: 'work' },
    ],
  });
  assert.deepEqual(plan.paths, ['D:/z', 'D:/ok']);
  assert.deepEqual(plan.camera, { x: 3, y: 4, z: 1 }, '首个项目相机非法 → 取下一个合法的');
  assert.deepEqual(plan.mode, 'work');
  assert.equal(plan.codeLayer, true);
  assert.equal(plan.selection, null);
});

// R1a 模式不变式归一（PLAN §11.4 M2-R1a 定稿）：「详细模式 ⇔ 代码图层开启」——
// 旧快照 work+代码关（以及 badge+代码开）恢复时归一为 概要+代码关；协议值不迁移。
test('restorePlan：不变式归一——mode=work 且代码关 → 概要+代码关；badge+代码开 → 概要+代码关', () => {
  const staleWork = restorePlan({
    name: 'w',
    projects: [{ path: 'D:/a', camera: { x: 0, y: 0, z: 1 }, layers: ['feature'], mode: 'work' }],
  });
  assert.equal(staleWork.mode, 'badge', '旧快照 work+代码关 → 概要');
  assert.equal(staleWork.codeLayer, false, '旧快照 work+代码关 → 代码关');
  const staleBadgeCode = restorePlan({
    name: 'w',
    projects: [{ path: 'D:/a', camera: null, layers: ['feature', 'code'], mode: 'badge' }],
  });
  assert.equal(staleBadgeCode.mode, 'badge');
  assert.equal(staleBadgeCode.codeLayer, false, '旧快照 badge+代码开 → 代码关（概要只看功能）');
  const valid = restorePlan({
    name: 'w',
    projects: [{ path: 'D:/a', camera: null, layers: ['feature', 'code'], mode: 'work' }],
  });
  assert.equal(valid.mode, 'work', '合法组合 work+代码开 原样保留');
  assert.equal(valid.codeLayer, true);
});

test('workspaceNameError：与内核 validate_workspace_name 同口径', () => {
  for (const bad of ['', '   ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'con', 'NUL', 'com1', 'Lpt2', 'a\u0007b', 'a\u0085b']) {
    assert.ok(workspaceNameError(bad), `应拒绝：${JSON.stringify(bad)}`);
  }
  // 首尾空白 trim（同内核口径）：'x\n' 归一为 'x' 合法。
  assert.equal(workspaceNameError('x\n'), null);
  assert.equal(workspaceNameError(' 发布巡检 v2 '), null);
  assert.equal(workspaceNameError('工作区（一）.备份'), null, '中文与点号合法');
  assert.equal(workspaceNameError('长'.repeat(64)), null);
  assert.ok(workspaceNameError('长'.repeat(65)));
});

test('layersOf/codeLayerOf：图层开关 ↔ 协议 layers 双向', () => {
  assert.deepEqual(layersOf(false), ['feature']);
  assert.deepEqual(layersOf(true), ['feature', 'code']);
  assert.equal(codeLayerOf(['feature']), false);
  assert.equal(codeLayerOf(['feature', 'code']), true);
  assert.equal(codeLayerOf(undefined), false);
});

test('sortEntries：最近保存优先；同刻按宿主、名称升序', () => {
  const rows = [
    { name: 'b', savedAt: '2026-11-11T08:00:00Z', projects: 1, host: 'D:/h1' },
    { name: 'a', savedAt: '2026-11-11T09:00:00Z', projects: 1, host: 'D:/h2' },
    { name: 'z', savedAt: '2026-11-11T08:00:00Z', projects: 1, host: 'D:/h0' },
    { name: 'a', savedAt: '2026-11-11T08:00:00Z', projects: 1, host: 'D:/h1' },
  ];
  assert.deepEqual(sortEntries(rows).map((r) => `${r.savedAt}@${r.host}/${r.name}`), [
    '2026-11-11T09:00:00Z@D:/h2/a',
    '2026-11-11T08:00:00Z@D:/h0/z',
    '2026-11-11T08:00:00Z@D:/h1/a',
    '2026-11-11T08:00:00Z@D:/h1/b',
  ]);
});

// ---- 最近打开（F8 门面批第二项）：内核 workspace 快照 → 历史项目组合聚合 ----

test('recentEntries：逐条展开项目组合 + savedAt 倒序', () => {
  const items = [
    { host: 'D:/h1', snapshot: captureWorkspace('巡检', scene({ active: ['D:/a', 'D:/b'] })) },
    { host: 'D:/h2', snapshot: captureWorkspace('夜班', scene({ active: ['D:/c'] })) },
  ];
  // captureWorkspace 不写 savedAt（引擎盖章在内核侧）：手动补（loadWorkspace 的返回带 savedAt）。
  (items[0]!.snapshot as { savedAt?: string }).savedAt = '2026-11-11T09:00:00Z';
  (items[1]!.snapshot as { savedAt?: string }).savedAt = '2026-11-12T10:00:00+08:00';
  const rows = recentEntries(items);
  assert.deepEqual(rows, [
    { host: 'D:/h2', name: '夜班', savedAt: '2026-11-12T10:00:00+08:00', paths: ['D:/c'] },
    { host: 'D:/h1', name: '巡检', savedAt: '2026-11-11T09:00:00Z', paths: ['D:/a', 'D:/b'] },
  ]);
});

test('recentEntries：同一项目组合只留最近保存的一次（去重按路径序列）', () => {
  const mk = (host: string, name: string, savedAt: string) => {
    const snap = captureWorkspace(name, scene({ active: ['D:/a', 'D:/b'] }));
    (snap as { savedAt?: string }).savedAt = savedAt;
    return { host, snapshot: snap as unknown as Parameters<typeof recentEntries>[0][number]['snapshot'] };
  };
  const rows = recentEntries([
    mk('D:/h1', '旧现场', '2026-11-01T08:00:00Z'),
    mk('D:/h1', '新现场', '2026-11-02T08:00:00Z'),
    mk('D:/h2', '别的宿主同组合', '2026-11-03T08:00:00Z'),
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.name, rows[0]!.host, rows[0]!.savedAt], ['别的宿主同组合', 'D:/h2', '2026-11-03T08:00:00Z']);
  // 组合不同（哪怕只差一个路径）是两行。
  const other = captureWorkspace('另一组', scene({ active: ['D:/a'] }));
  (other as { savedAt?: string }).savedAt = '2026-11-04T08:00:00Z';
  const two = recentEntries([mk('D:/h1', '双项目', '2026-11-01T08:00:00Z'), { host: 'D:/h1', snapshot: other as never }]);
  assert.equal(two.length, 2);
});

test('recentEntries：坏条目跳过（无有效路径/空组合），savedAt 缺失沉底', () => {
  // 坏对象（projects 不是数组）是协议外输入，类型层造不出来——显式断言表达「运行时防御」口径。
  const broken = { name: '坏对象', projects: 'not-array' } as unknown as Parameters<typeof recentEntries>[0][number]['snapshot'];
  const rows = recentEntries([
    { host: 'D:/h1', snapshot: { name: '空组合', projects: [] } },
    { host: 'D:/h1', snapshot: { name: '坏路径', projects: [{ path: '  ' }] } },
    { host: 'D:/h1', snapshot: broken },
  ]);
  assert.deepEqual(rows, [], '全坏 → 空数组（上层据此隐藏入口）');
  const snap = captureWorkspace('无时刻', scene({ active: ['D:/a'] }));
  const withAt = captureWorkspace('有时刻', scene({ active: ['D:/b'] }));
  (withAt as { savedAt?: string }).savedAt = '2026-11-05T00:00:00Z';
  const mixed = recentEntries([
    { host: 'D:/h1', snapshot: snap as never },
    { host: 'D:/h2', snapshot: withAt as never },
  ]);
  assert.deepEqual(mixed.map((r) => r.name), ['有时刻', '无时刻'], 'savedAt 缺失（空串）排在有效时刻之后');
});
