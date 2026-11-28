import test from 'node:test';
import assert from 'node:assert/strict';
import { draftDirty, draftNameOk, draftPayload, initDraft, reduceDraft } from './draft.ts';

test('initDraft：文件去重保序；owner 缺省无主（空串），传入即记', () => {
  const d = initDraft('采集', ['lib/a.mjs', 'lib/b.mjs', 'lib/a.mjs']);
  assert.deepEqual(d, { name: '采集', files: ['lib/a.mjs', 'lib/b.mjs'], owner: '' });
  assert.deepEqual(initDraft('采集', [], ' 张三 '), { name: '采集', files: [], owner: ' 张三 ' });
});

test('set-owner：任意输入都进草稿；改动三态进 payload（设置 / null 清除）', () => {
  let d = initDraft('采集', ['lib/a.mjs']);
  assert.equal(d.owner, '');
  d = reduceDraft(d, { type: 'set-owner', owner: ' 张三 ' });
  assert.equal(d.owner, ' 张三 ');
  d = reduceDraft(d, { type: 'set-owner', owner: '' });
  assert.equal(d.owner, '');
});

test('set-name：任意输入都进草稿，校验在 draftNameOk', () => {
  let d = initDraft('采集', ['lib/a.mjs']);
  d = reduceDraft(d, { type: 'set-name', name: '  ' });
  assert.equal(d.name, '  ');
  assert.equal(draftNameOk(d), false);
  d = reduceDraft(d, { type: 'set-name', name: ' 采集 v2 ' });
  assert.equal(draftNameOk(d), true);
});

test('add-files：加入清单尾端、去重；remove-file 删除指定项', () => {
  let d = initDraft('采集', ['lib/a.mjs']);
  d = reduceDraft(d, { type: 'add-files', files: ['lib/c.mjs', 'lib/a.mjs', 'lib/b.mjs'] });
  assert.deepEqual(d.files, ['lib/a.mjs', 'lib/c.mjs', 'lib/b.mjs']);
  d = reduceDraft(d, { type: 'remove-file', file: 'lib/c.mjs' });
  assert.deepEqual(d.files, ['lib/a.mjs', 'lib/b.mjs']);
  d = reduceDraft(d, { type: 'remove-file', file: 'lib/不存在.mjs' }); // 删不存在的项是幂等 no-op
  assert.deepEqual(d.files, ['lib/a.mjs', 'lib/b.mjs']);
});

test('draftDirty：同名同归属同清单 = 无改动；改名 / 改归属 / 增删文件都算改动', () => {
  const base = initDraft('采集', ['lib/a.mjs', 'lib/b.mjs']);
  assert.equal(draftDirty(base, initDraft('采集', ['lib/a.mjs', 'lib/b.mjs'])), false);
  assert.equal(draftDirty(base, reduceDraft(base, { type: 'set-name', name: '采集 v2' })), true);
  assert.equal(draftDirty(base, reduceDraft(base, { type: 'add-files', files: ['lib/c.mjs'] })), true);
  assert.equal(draftDirty(base, reduceDraft(base, { type: 'remove-file', file: 'lib/a.mjs' })), true);
  // 顺序不同也是改动（files 给出即整体替换）。
  assert.equal(draftDirty(base, initDraft('采集', ['lib/b.mjs', 'lib/a.mjs'])), true);
  // 归属：无主 → 张三 = 改动；同值（含首尾空白差异）= 无改动。
  const owned = initDraft('采集', ['lib/a.mjs', 'lib/b.mjs'], '张三');
  assert.equal(draftDirty(owned, initDraft('采集', ['lib/a.mjs', 'lib/b.mjs'])), true);
  assert.equal(draftDirty(owned, initDraft('采集', ['lib/a.mjs', 'lib/b.mjs'], ' 张三 ')), false);
});

test('draftPayload：只给有改动的字段；都没改给空对象（上层据此禁用保存）', () => {
  const base = initDraft('采集', ['lib/a.mjs', 'lib/b.mjs']);
  assert.deepEqual(draftPayload(base, initDraft('采集', ['lib/a.mjs', 'lib/b.mjs'])), {});
  assert.deepEqual(draftPayload(base, reduceDraft(base, { type: 'set-name', name: ' 采集 v2 ' })), { name: '采集 v2' });
  assert.deepEqual(
    draftPayload(base, reduceDraft(base, { type: 'remove-file', file: 'lib/a.mjs' })),
    { files: ['lib/b.mjs'] },
  );
  const both = reduceDraft(reduceDraft(base, { type: 'set-name', name: '台账' }), { type: 'add-files', files: ['lib/c.mjs'] });
  assert.deepEqual(draftPayload(base, both), { name: '台账', files: ['lib/a.mjs', 'lib/b.mjs', 'lib/c.mjs'] });
});

test('draftPayload：owner 三态——无主→有人 = 设置；有人→无主 = null 清除；同值不进 payload', () => {
  const owned = initDraft('采集', [], '张三');
  // 有人 → 空串 = 清除回无主（owner: null，契约 §功能归属三态）。
  assert.deepEqual(draftPayload(owned, initDraft('采集', [])), { owner: null });
  assert.deepEqual(draftPayload(owned, initDraft('采集', [], '  ')), { owner: null });
  // 改归属 = 设置新值（trim）。
  assert.deepEqual(draftPayload(owned, initDraft('采集', [], ' 李四 ')), { owner: '李四' });
  // 同值（含空白差异）不进 payload。
  assert.deepEqual(draftPayload(owned, initDraft('采集', [], ' 张三 ')), {});
  // 无主 → 有人 = 设置。
  assert.deepEqual(draftPayload(initDraft('采集', []), initDraft('采集', [], '王五')), { owner: '王五' });
  // owner 变了且文件也变了：两个字段一起给。
  const base = initDraft('采集', ['lib/a.mjs']);
  const next = reduceDraft(reduceDraft(base, { type: 'set-owner', owner: '张三' }), { type: 'remove-file', file: 'lib/a.mjs' });
  assert.deepEqual(draftPayload(base, next), { files: [], owner: '张三' });
});
