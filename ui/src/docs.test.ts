/** docs.ts 纯函数（文档库分类/筛选/排序）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  docDirs, docFilterChips, docMounts, docStatuses, docTypes, filterDocs, isProtoDocPath, PROTO_DOC_TYPE, sortDocs,
  INITIAL_DOC_FILTER, type DocEntry,
} from './docs.ts';

const mk = (over: Partial<DocEntry>): DocEntry => ({
  path: 'docs/x.md', dir: '', title: 'x', type: '未标', status: '生效',
  mounts: [], mtime: 100, inferred: false, ...over,
});

const DOCS: DocEntry[] = [
  mk({ path: 'docs/README.md', dir: '', title: 'README', type: '未标', status: '生效', mtime: 50 }),
  mk({ path: 'docs/adr/001.md', dir: 'adr', title: '决策一', type: 'ADR', status: '生效', mounts: ['F4'], mtime: 200 }),
  mk({ path: 'docs/adr/002.md', dir: 'adr', title: '决策二', type: 'ADR', status: '草稿', mounts: ['F2', 'F4'], mtime: 300 }),
  mk({ path: 'docs/runbook/夜班.md', dir: 'runbook', title: '夜班手册', type: 'runbook', status: '生效', mounts: ['F6'], mtime: 100 }),
  mk({ path: 'docs/runbook/发布.md', dir: 'runbook', title: '发布步骤', type: 'runbook', status: '草稿', mtime: 400 }),
];

test('docDirs/docTypes/docStatuses：计数与确定性排序', () => {
  assert.deepEqual(docDirs(DOCS), [
    { dir: '', name: '（根目录）', depth: 0, count: 1 },
    { dir: 'adr', name: 'adr', depth: 1, count: 2 },
    { dir: 'runbook', name: 'runbook', depth: 1, count: 2 },
  ]);
  assert.deepEqual(docTypes(DOCS).map((t) => t.name), ['ADR', 'runbook', '未标']);
  assert.deepEqual(docTypes(DOCS).map((t) => t.count), [2, 2, 1]);
  assert.deepEqual(docStatuses(DOCS), [
    { name: '生效', count: 3 },
    { name: '草稿', count: 2 },
  ]);
});

test('docDirs：多级全路径树（父先于子；无直接落文档的祖先层也进树可导航）', () => {
  const tree = docDirs([
    mk({ path: 'docs/README.md', dir: '' }),
    mk({ path: 'docs/guide/ops/a.md', dir: 'guide/ops' }),
    mk({ path: 'docs/guide/b.md', dir: 'guide' }),
    mk({ path: 'docs/guide-x/c.md', dir: 'guide-x' }),
  ]);
  assert.deepEqual(tree.map((n) => [n.dir, n.name, n.depth, n.count]), [
    ['', '（根目录）', 0, 1],
    ['guide', 'guide', 1, 1],
    ['guide-x', 'guide-x', 1, 1],
    ['guide/ops', 'ops', 2, 1],
  ]);
  // 选中 `guide` 只筛直接落在该目录的文档（子目录内容不并入——与原型目录树筛选同口径）。
  const picked = filterDocs(tree.map((_, i) => [
    mk({ path: 'docs/README.md', dir: '' }),
    mk({ path: 'docs/guide/ops/a.md', dir: 'guide/ops' }),
    mk({ path: 'docs/guide/b.md', dir: 'guide' }),
    mk({ path: 'docs/guide-x/c.md', dir: 'guide-x' }),
  ][i]), { ...INITIAL_DOC_FILTER, cat: { mode: 'dir', dir: 'guide' } });
  assert.deepEqual(picked.map((d) => d.path), ['docs/guide/b.md']);
});

test('docMounts：计数降序、平手按 key 字典序（全局桶 key = 空串排最前）', () => {
  const mounts = docMounts(DOCS, (id) => ({ F2: '分诊漏斗', F4: '镜像', F6: '夜班' })[id] ?? id);
  assert.deepEqual(mounts.map((m) => [m.label, m.count]), [
    ['全局（不归属功能）', 2], ['镜像', 2], ['分诊漏斗', 1], ['夜班', 1],
  ]);
});

test('filterDocs：分类 → 类型胶囊 → 全文搜索 三层叠加', () => {
  const byDir = filterDocs(DOCS, { ...INITIAL_DOC_FILTER, cat: { mode: 'dir', dir: 'adr' } });
  assert.deepEqual(byDir.map((d) => d.title), ['决策二', '决策一']);
  const byMountGlobal = filterDocs(DOCS, { ...INITIAL_DOC_FILTER, cat: { mode: 'mount', value: null } });
  assert.deepEqual(byMountGlobal.map((d) => d.title), ['发布步骤', 'README']);
  const byTypeAndQ = filterDocs(DOCS, {
    ...INITIAL_DOC_FILTER, types: ['ADR'], q: '决策',
  });
  assert.equal(byTypeAndQ.length, 2);
  const qPath = filterDocs(DOCS, { ...INITIAL_DOC_FILTER, q: '夜班.md' });
  assert.deepEqual(qPath.map((d) => d.title), ['夜班手册']);
  assert.equal(filterDocs(DOCS, { ...INITIAL_DOC_FILTER, q: '不存在' }).length, 0);
});

test('sortDocs：mtime 降序 / title 码位序 / mounts 数降序，平手按 path 保底', () => {
  assert.deepEqual(sortDocs(DOCS, 'mtime').map((d) => d.title), ['发布步骤', '决策二', '决策一', '夜班手册', 'README']);
  // title 按码位（确定性；'一' U+4E00 < '二' U+4E8C，R 为 ASCII 最小）。
  assert.deepEqual(sortDocs(DOCS, 'title').map((d) => d.title), ['README', '决策一', '决策二', '发布步骤', '夜班手册']);
  assert.deepEqual(sortDocs(DOCS, 'mounts').slice(0, 2).map((d) => d.title), ['决策二', '决策一']);
});

test('docFilterChips：分类/搜索/类型胶囊各自可清除；归属 chip 用功能名', () => {
  assert.deepEqual(docFilterChips({ ...INITIAL_DOC_FILTER }), []);
  const chips = docFilterChips({
    cat: { mode: 'dir', dir: 'adr' }, q: '决策', types: ['ADR', 'ADR'], sort: 'mtime',
  });
  assert.deepEqual(chips.map((c) => c.kind), ['cat', 'q', 'type', 'type']);
  assert.match(chips[0].label, /目录 · adr/);
  assert.match(chips[1].label, /搜索：决策/);
  const mountChip = docFilterChips(
    { ...INITIAL_DOC_FILTER, cat: { mode: 'mount', value: 'F4' } },
    (id) => ({ F4: '镜像' })[id] ?? id,
  )[0];
  assert.match(mountChip.label, /归属 · 镜像/);
  const globalChip = docFilterChips(
    { ...INITIAL_DOC_FILTER, cat: { mode: 'mount', value: null } },
    (id) => id,
  )[0];
  assert.match(globalChip.label, /归属 · 全局/);
});

test('原型类型常量与路径分流（M3 R6c，D30-2）：html/htm 大小写不敏感；类型名与内核 docsindex 同款', () => {
  assert.equal(PROTO_DOC_TYPE, '原型');
  assert.equal(isProtoDocPath('docs/proto/canvas-proto.html'), true);
  assert.equal(isProtoDocPath('docs/wire/PROTO-Wide.HTM'), true);
  assert.equal(isProtoDocPath('docs/需求-采集.md'), false);
  assert.equal(isProtoDocPath('specs/s1.htmlx'), false, '扩展名必须恰为 html/htm');
  // 原型行从内核索引进来后走通用类型筛选（docTypes 出现过的类型按字典序——「原型」自然在列）。
  const protos: DocEntry[] = [
    { path: 'docs/proto/canvas-proto.html', dir: 'proto', title: 'canvas-proto', type: PROTO_DOC_TYPE, status: '生效', mounts: [], mtime: 1, inferred: true },
    { path: 'docs/需求-采集.md', dir: '', title: '需求-采集', type: '需求', status: '生效', mounts: [], mtime: 2, inferred: true },
  ];
  assert.deepEqual(docTypes(protos).map((t) => t.name), ['原型', '需求']);
  assert.deepEqual(filterDocs(protos, { ...INITIAL_DOC_FILTER, cat: { mode: 'type', value: PROTO_DOC_TYPE } }).map((d) => d.path),
    ['docs/proto/canvas-proto.html']);
});
