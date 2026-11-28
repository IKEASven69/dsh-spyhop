import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ENTRY, ENTRY_KEY, isEntryMode, readEntryMode, writeEntryMode, type EntryMode } from './entrymode.ts';

/** 最小 Storage 桩：Map 语义，够 getItem/setItem。 */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}
function fakeWin(store: ReturnType<typeof fakeStorage> | null): Window {
  return { localStorage: store } as unknown as Window;
}

test('readEntryMode：无记忆返回 null（调用方按缺省画布落页且不算「已问过」）', () => {
  assert.equal(readEntryMode(null), null);
  assert.equal(readEntryMode(fakeWin(null)), null);
  assert.equal(readEntryMode(fakeWin(fakeStorage())), null);
});

test('readEntryMode：只认 canvas|overview，其余值（手编/脏数据）当缺失兜底', () => {
  const store = fakeStorage();
  store.setItem(ENTRY_KEY, 'overview');
  assert.equal(readEntryMode(fakeWin(store)), 'overview');
  store.setItem(ENTRY_KEY, 'canvas');
  assert.equal(readEntryMode(fakeWin(store)), 'canvas');
  for (const bad of ['dashboard', 'Canvas', '', ' null', 'canvas ']) {
    store.setItem(ENTRY_KEY, bad);
    assert.equal(readEntryMode(fakeWin(store)), null, bad);
  }
});

test('writeEntryMode → readEntryMode round-trip；localStorage 不可用时静默不抛', () => {
  const store = fakeStorage();
  const win = fakeWin(store);
  writeEntryMode(win, 'overview');
  assert.equal(readEntryMode(win), 'overview');
  writeEntryMode(win, 'canvas');
  assert.equal(readEntryMode(win), 'canvas');
  // 无存储/抛异常的宿主：写入静默，读取恒 null（缺省画布）。
  writeEntryMode(null, 'overview');
  assert.equal(readEntryMode(null), null);
  const throwing = fakeWin({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } } as ReturnType<typeof fakeStorage>);
  assert.equal(readEntryMode(throwing), null);
  writeEntryMode(throwing, 'canvas');
});

test('DEFAULT_ENTRY = canvas（0.1.0 画布翻转：默认直入画布，ComfyUI 式）', () => {
  assert.equal(DEFAULT_ENTRY, 'canvas');
  assert.ok(isEntryMode(DEFAULT_ENTRY satisfies EntryMode));
});
