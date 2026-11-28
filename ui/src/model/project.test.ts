import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphStats, projectName, toggleActive } from './project.ts';
import { graphOf } from '../transport/mock.ts';
import { mockSeeds } from './mockdata.ts';

test('projectName：Windows 路径 / POSIX 路径 / mock 地址取最后一段', () => {
  assert.equal(projectName('D:\\coding\\dsh-whale-scout'), 'dsh-whale-scout');
  assert.equal(projectName('D:\\coding\\anyfind\\'), 'anyfind');
  assert.equal(projectName('/home/u/dsh-hippo'), 'dsh-hippo');
  assert.equal(projectName('mock://dsh-hippo'), 'dsh-hippo');
  assert.equal(projectName('C:\\'), 'C:');
});

test('graphStats：按节点种类计数（含 module 外部依赖）', () => {
  const seed = mockSeeds()[0];
  const s = graphStats(graphOf(seed, seed.path));
  assert.equal(s.features, 7); // F1-F6 + F0 发布前自检（S3-3 亮灯对比卡）
  assert.equal(s.modules, 5); // node:fs / node:https / zod + 2 个 inject 注入
  assert.ok(s.files >= 16 && s.dirs >= 2 && s.edges > 0);
});

test('toggleActive：至少保留一个，新增项按项目列表顺序排列', () => {
  const all = ['a', 'b', 'c'];
  assert.deepEqual(toggleActive(all, ['a'], 'a'), { active: ['a'], refused: true });
  assert.deepEqual(toggleActive(all, ['c'], 'a'), { active: ['a', 'c'], refused: false });
  assert.deepEqual(toggleActive(all, ['a', 'c'], 'a'), { active: ['c'], refused: false });
});
