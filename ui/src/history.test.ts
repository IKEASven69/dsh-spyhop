/** 版本管理纯函数单测（M2 第 5 轮·后半，PLAN §11.10）：diff、统计、回收站反查、未提交合计。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchesFor, batchClock, diffRows, diffStat, fileLabel, opLabel, sumUncommitted, trashOf } from './history.ts';
import type { HistoryBatch } from './model/types.ts';

const batch = (id: string, op: string, files: { path: string; deleted_now: boolean }[]): HistoryBatch =>
  ({ id, at: '2026-11-15T09:30:00Z', op, files });

test('diffRows：增删行标注 + 公共行对齐；diffStat 计数', () => {
  const { rows } = diffRows('a\nb\nc\n', 'a\nB\nc\nd\n');
  assert.deepEqual(
    rows.filter((r) => r.t !== 'same'),
    [{ t: 'del', s: 'b' }, { t: 'add', s: 'B' }, { t: 'add', s: 'd' }],
  );
  const stat = diffStat('a\nb\nc\n', 'a\nB\nc\nd\n');
  assert.deepEqual({ added: stat.added, removed: stat.removed }, { added: 2, removed: 1 });
  // 内容一致 → 零增删。
  const same = diffStat('x\ny\n', 'x\ny\n');
  assert.deepEqual({ added: same.added, removed: same.removed, truncated: same.truncated }, { added: 0, removed: 0, truncated: false });
  // 末尾换行差异不算一行。
  assert.equal(diffStat('x', 'x\n').truncated, false);
  assert.deepEqual(diffRows('x', 'x\n').rows, [{ t: 'same', s: 'x' }]);
});

test('diffRows：超规模降级（truncated 标记 + 前后缀对齐）', () => {
  const big = Array.from({ length: 900 }, (_, i) => `line-${i}`).join('\n');
  const changed = big.replace('line-450', 'line-450-changed');
  const r = diffRows(big, changed);
  assert.equal(r.truncated, true, '超过 DIFF_LINE_CAP → 降级');
  // 降级仍保证公共前后缀对齐：中段里有一对 del/add。
  const dels = r.rows.filter((x) => x.t === 'del');
  const adds = r.rows.filter((x) => x.t === 'add');
  assert.equal(dels.length, 1);
  assert.equal(adds.length, 1);
  assert.equal(dels[0]!.s, 'line-450');
  assert.equal(adds[0]!.s, 'line-450-changed');
});

test('opLabel / fileLabel：操作白话名 + 剥 .archmap/ 前缀；未知 op 原样透传', () => {
  assert.equal(opLabel('task/delete'), '删除任务');
  assert.equal(opLabel('history/restore'), '恢复（恢复前留的底）');
  assert.equal(opLabel('future/op'), 'future/op');
  assert.equal(fileLabel('.archmap/tasks/t1.md'), 'tasks/t1.md');
  assert.equal(fileLabel('.archmap/features.json'), 'features.json');
  assert.equal(fileLabel('other.txt'), 'other.txt');
});

test('batchClock：RFC 3339 → 本地 MM-DD HH:mm:ss；非法回退原文', () => {
  const t = batchClock('2026-11-15T01:02:03Z');
  assert.match(t, /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(batchClock('not-a-time'), 'not-a-time');
});

test('trashOf / batchesFor：回收站反查（deleted_now 展开）+ 按文件过滤批次', () => {
  const batches = [
    batch('b1', 'task/delete', [{ path: '.archmap/tasks/t9.md', deleted_now: true }]),
    batch('b2', 'feature/update', [{ path: '.archmap/features.json', deleted_now: false }]),
    batch('b3', 'task/update', [
      { path: '.archmap/tasks/t1.md', deleted_now: false },
      { path: '.archmap/tasks/t2.md', deleted_now: true },
    ]),
  ];
  const trash = trashOf('项目A', batches);
  assert.deepEqual(trash.map((e) => e.file.path), ['.archmap/tasks/t9.md', '.archmap/tasks/t2.md']);
  assert.equal(trash[0]!.project, '项目A');
  assert.deepEqual(batchesFor(batches, '.archmap/features.json').map((b) => b.id), ['b2']);
  assert.deepEqual(batchesFor(batches, '.archmap/tasks/t1.md').map((b) => b.id), ['b3']);
  assert.deepEqual(batchesFor(batches, '.archmap/none'), []);
});

test('sumUncommitted：null（非 git）不参与合计、全 null → null', () => {
  assert.equal(sumUncommitted([3, null, 4]), 7);
  assert.equal(sumUncommitted([null, undefined]), null);
  assert.equal(sumUncommitted([]), null);
  assert.equal(sumUncommitted([0]), 0);
});
