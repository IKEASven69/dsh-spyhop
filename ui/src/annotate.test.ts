import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleNote, canvasNotePayload, canvasNoteTitle, groupNotesByProject, marqueeKindsFor,
  marqueeRouteOf, noteRefsOf, noteTaskDraft, parseCanvasNotePayload,
} from './annotate.ts';

// ---------------------------------------------------------------- 手势互斥判定

test('互斥判定：批注模式开 → 框选交批注（三类命中）；关 → 交建功能（只命中文件）', () => {
  assert.equal(marqueeRouteOf(true), 'annotate');
  assert.deepEqual(marqueeKindsFor(true), ['feature', 'file', 'task']);
  assert.equal(marqueeRouteOf(false), 'create-feature');
  assert.deepEqual(marqueeKindsFor(false), ['file']);
});

test('互斥判定的命中集不共享：建功能集里没有 feature/task，批注集里两类都在', () => {
  const feat = marqueeKindsFor(false);
  const note = marqueeKindsFor(true);
  assert.equal(feat.includes('feature'), false);
  assert.equal(feat.includes('task'), false);
  assert.equal(note.includes('feature'), true);
  assert.equal(note.includes('task'), true);
  assert.deepEqual(marqueeKindsFor(true), ['feature', 'file', 'task'], '返回新数组，调用方随便改不污染常量');
});

// ---------------------------------------------------------------- refs 归一

test('refs 归一正例：三类卡 key 保留，去重 + 字典序（同一选集恒同一形态）', () => {
  assert.deepEqual(
    noteRefsOf(['file:lib/b.mjs', 'feature:F1', 'task:t3', 'file:lib/b.mjs', 'feature:F1']),
    ['feature:F1', 'file:lib/b.mjs', 'task:t3'],
  );
});

test('refs 归一反例：目录/模块/折叠/需求卡与空 id 一律丢弃', () => {
  assert.deepEqual(
    noteRefsOf(['dir:lib', 'module:lib', 'fold:task', 'spec:s1', 'feature:', 'file:', 'task:']),
    [],
  );
  assert.deepEqual(noteRefsOf(['dir:lib', 'feature:F2']), ['feature:F2']);
  assert.deepEqual(noteRefsOf([]), []);
  assert.deepEqual(noteRefsOf(['  file:lib/a.mjs  ']), ['file:lib/a.mjs'], '前后空白先归一再判');
});

// ---------------------------------------------------------------- 意图条目组装

test('意图条目组装正例：一句话意图 trim + refs 归一 + 项目归一', () => {
  const n = assembleNote('  这几个文件拆成两个功能 ', ['file:lib/a.mjs', 'feature:F1', 'dir:lib'], ' mock://whale ');
  assert.deepEqual(n, {
    text: '这几个文件拆成两个功能',
    refs: ['feature:F1', 'file:lib/a.mjs'],
    project: 'mock://whale',
  });
});

test('意图条目组装反例：空白意图 / 无可绑定对象 / 空项目 → null（按钮禁用同口径）', () => {
  assert.equal(assembleNote('   ', ['feature:F1'], 'mock://whale'), null);
  assert.equal(assembleNote('这里加导出', ['dir:lib'], 'mock://whale'), null);
  assert.equal(assembleNote('这里加导出', [], 'mock://whale'), null);
  assert.equal(assembleNote('这里加导出', ['feature:F1'], '  '), null);
});

test('按项目分组：一个项目一包（各自进各自项目的收件箱），条目顺序保持', () => {
  const a = assembleNote('第一条', ['feature:F1'], 'mock://whale')!;
  const b = assembleNote('第二条', ['file:lib/a.mjs'], 'mock://whale')!;
  const c = assembleNote('第三条', ['task:t1'], 'mock://hippo')!;
  const g = groupNotesByProject([a, b, c]);
  assert.deepEqual([...g.keys()], ['mock://whale', 'mock://hippo']);
  assert.deepEqual(g.get('mock://whale')!.map((x) => x.text), ['第一条', '第二条']);
  assert.deepEqual(g.get('mock://hippo')!.map((x) => x.text), ['第三条']);
});

// ---------------------------------------------------------------- 候选标题与载荷

test('候选标题逐字：画布批注 N 条（0 条兜底 1 条口径不减标题）', () => {
  assert.equal(canvasNoteTitle(1), '画布批注 1 条');
  assert.equal(canvasNoteTitle(2), '画布批注 2 条');
  assert.equal(canvasNoteTitle(0), '画布批注 1 条');
});

test('载荷组装：notes 逐条 text/refs 带对象引用；refs 是副本（改载荷不回写条目）', () => {
  const a = assembleNote('这几个文件拆成两个功能', ['feature:F1', 'file:lib/a.mjs'], 'mock://whale')!;
  const p = canvasNotePayload([a]);
  assert.deepEqual(p, { notes: [{ text: '这几个文件拆成两个功能', refs: ['feature:F1', 'file:lib/a.mjs'] }] });
  p.notes[0]!.refs.push('task:t9');
  assert.deepEqual(a.refs, ['feature:F1', 'file:lib/a.mjs'], '载荷持有副本，条目原样');
});

test('载荷解析正例：组装→解析往返逐字（引擎原样透出，前端按它渲染意图卡）', () => {
  const a = assembleNote('这里加导出', ['feature:F2'], 'mock://whale')!;
  const parsed = parseCanvasNotePayload(canvasNotePayload([a]));
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.notes, [{ text: '这里加导出', refs: ['feature:F2'] }]);
});

test('载荷解析反例：非对象载荷 / 缺 notes 数组 / 空数组 / 没有可识别条目 → error 逐字', () => {
  assert.equal(parseCanvasNotePayload([1]).error, '载荷缺 notes 数组（应为逐条意图清单：text/refs）');
  assert.equal(parseCanvasNotePayload({}).error, '载荷缺 notes 数组（应为逐条意图清单：text/refs）');
  assert.equal(parseCanvasNotePayload({ notes: [] }).error, '批注包里没有条目（notes 数组为空或没有可识别的条目）');
  assert.equal(parseCanvasNotePayload({ notes: [1, 'x'] }).error, '批注包里没有条目（notes 数组为空或没有可识别的条目）');
});

test('载荷解析容错：缺 refs 兜底空数组照收；条目缺原文 → error 指到第几条', () => {
  const ok = parseCanvasNotePayload({ notes: [{ text: '只有原文' }] });
  assert.equal(ok.error, null);
  assert.deepEqual(ok.notes, [{ text: '只有原文', refs: [] }]);
  const bad = parseCanvasNotePayload({ notes: [{ text: '好条目' }, { text: '  ' }] });
  assert.equal(bad.error, '第 2 条意图缺原文（notes[1].text）');
});

// ---------------------------------------------------------------- 开成任务采纳映射

test('开成任务映射：功能引用进 planned、文件引用进 files，不预设分诊阶段（harvest 待办同款纪律）', () => {
  const d = noteTaskDraft({ text: ' 这几个文件拆成两个功能 ', refs: ['feature:F1', 'file:lib/a.mjs', 'task:t3'] });
  assert.deepEqual(d, {
    title: '这几个文件拆成两个功能',
    planned: ['F1'],
    files: ['lib/a.mjs'],
    docs: [],
    body: '来自画布批注',
  });
  assert.equal('stage' in d, false);
  assert.equal('tri' in d, false);
  assert.equal('type' in d, false);
});

test('开成任务映射边界：只挂任务卡的意图照样可开（planned/files 空数组）；重复引用不重复透传', () => {
  const d = noteTaskDraft({ text: '给任务 t3 补验收', refs: ['task:t3', 'task:t3'] });
  assert.deepEqual(d.planned, []);
  assert.deepEqual(d.files, []);
  assert.deepEqual(d.docs, []);
  const d2 = noteTaskDraft({ text: '合并两块', refs: ['feature:F1', 'feature:F1', 'file:lib/a.mjs'] });
  assert.deepEqual(d2.planned, ['F1']);
  assert.deepEqual(d2.files, ['lib/a.mjs']);
});
