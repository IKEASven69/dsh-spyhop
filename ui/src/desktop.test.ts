import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findTauriDialogOpen, pickProjectFolder } from './desktop.ts';

/** 造一个 fake window（node 环境无 window）：只带探测面关心的字段。 */
function fakeWin(__TAURI__: unknown): unknown {
  return { __TAURI__ };
}

test('findTauriDialogOpen：web 壳（无 __TAURI__）→ null', () => {
  assert.equal(findTauriDialogOpen(null), null);
  assert.equal(findTauriDialogOpen(undefined), null);
  assert.equal(findTauriDialogOpen('not-object'), null);
  assert.equal(findTauriDialogOpen(fakeWin(undefined)), null);
  assert.equal(findTauriDialogOpen({}), null);
});

test('findTauriDialogOpen：结构缺字段 / open 不是函数 → null（防御，绝不抛错）', () => {
  assert.equal(findTauriDialogOpen(fakeWin({})), null);
  assert.equal(findTauriDialogOpen(fakeWin({ dialog: {} })), null);
  assert.equal(findTauriDialogOpen(fakeWin({ dialog: { open: 'not-a-fn' } })), null);
  assert.equal(findTauriDialogOpen(fakeWin({ dialog: null })), null);
  assert.equal(findTauriDialogOpen(fakeWin(null)), null);
});

test('findTauriDialogOpen：桌面壳（dialog.open 是函数）→ 原样返回该函数', () => {
  const open = () => Promise.resolve('D:\\repo');
  const win = fakeWin({ dialog: { open } });
  assert.equal(findTauriDialogOpen(win), open);
});

test('pickProjectFolder：resolve 字符串路径 → 原样返回', async () => {
  const calls: unknown[] = [];
  const picked = await pickProjectFolder(async (opts) => {
    calls.push(opts);
    return 'D:\\coding\\archmap';
  }, '选择要打开的项目文件夹');
  assert.equal(picked, 'D:\\coding\\archmap');
  // 调用参数钉死：文件夹 + 单选（目录对话框语义），标题透传给原生窗口。
  assert.deepEqual(calls, [{ directory: true, multiple: false, title: '选择要打开的项目文件夹' }]);
});

test('pickProjectFolder：取消（null）/ 空串 → null（不动现场）', async () => {
  assert.equal(await pickProjectFolder(async () => null, 't'), null);
  assert.equal(await pickProjectFolder(async () => '', 't'), null);
  assert.equal(await pickProjectFolder(async () => '   ', 't'), null);
});

test('pickProjectFolder：数组形态兼容，取首个非空字符串', async () => {
  assert.equal(await pickProjectFolder(async () => ['D:\\a', 'D:\\b'], 't'), 'D:\\a');
  assert.equal(await pickProjectFolder(async () => ['', 'D:\\b'], 't'), 'D:\\b');
  assert.equal(await pickProjectFolder(async () => [], 't'), null);
  assert.equal(await pickProjectFolder(async () => [42, null], 't'), null);
});

test('pickProjectFolder：插件调用 reject（壳异常防御位）→ null，不向上抛', async () => {
  assert.equal(await pickProjectFolder(async () => {
    throw new Error('dialog unavailable');
  }, 't'), null);
});
