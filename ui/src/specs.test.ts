/** specs.ts 纯函数（spec 类候选解析/校验/预览/证据行/采纳报告、需求条目 → 文档库行）的单元测试。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SPEC_DOC_TYPE, adoptReport, adoptSource, isProtoSourcePath, parseSpecPayload, sourceFormatOk, specDocRows,
  specEvidenceLines, specPreviewLines,
} from './specs.ts';
import type { SpecEntry } from './model/types.ts';

/** 起草四件完整夹具（skill SKILL.md payload 指引同结构）。 */
const fullPayload = {
  spec: { title: 'radar 兜底直进台账', type: '功能需求', status: '草稿', mounts: ['feature:F1', 'feature:F3'], body: '## 背景\n断供缺块。' },
  questions: ['兜底窗口上限取多久？'],
  acceptance: [
    { feature: 'F1', text: '同一批次只计一次', source: '.archmap/specs/新需求#验收-1', check: 'node --version' },
    { feature: 'F3', text: '兜底行带来源标记', source: '.archmap/specs/新需求#验收-2' },
  ],
  tasks: [
    { title: 'radar 批次号去重', type: '实现', planned: ['F1'], files: ['lib/radar.mjs'], docs: [], covers: [0], body: '' },
    { title: '台账兜底标记', planned: ['F3'], covers: [1] },
  ],
};

test('sourceFormatOk：恰一个 #、两段各自非空（D32 写端点同款规则）', () => {
  assert.equal(sourceFormatOk('.archmap/specs/s1.md#验收-1'), true);
  assert.equal(sourceFormatOk('a#b'), true);
  assert.equal(sourceFormatOk(''), false);
  assert.equal(sourceFormatOk('没有井号'), false);
  assert.equal(sourceFormatOk('#只有后段'), false);
  assert.equal(sourceFormatOk('只有前段#'), false);
  assert.equal(sourceFormatOk('a#b#c'), false, '两个 # 不合格');
  assert.equal(sourceFormatOk(42), false);
});

test('parseSpecPayload：完整四件解析出全部起草内容且 error 为空（可采纳）', () => {
  const p = parseSpecPayload(fullPayload);
  assert.equal(p.error, null);
  assert.equal(p.spec.title, 'radar 兜底直进台账');
  assert.deepEqual(p.spec.mounts, ['feature:F1', 'feature:F3']);
  assert.equal(p.questions.length, 1);
  assert.equal(p.acceptance.length, 2);
  assert.equal(p.acceptance[0]!.check, 'node --version');
  assert.equal(p.acceptance[1]!.check, undefined, 'check 缺省 = 人工验收条目');
  assert.equal(p.tasks.length, 2);
  assert.deepEqual(p.tasks[0]!.covers, [0]);
});

test('parseSpecPayload：损坏/缺键 payload 宽松兜底（预览可画），严格 error 落第一处问题（采纳判停）', () => {
  const empty = parseSpecPayload(null);
  assert.match(empty.error!, /payload 不是对象/);
  assert.equal(empty.spec.title, '');
  assert.deepEqual(empty.acceptance, []);
  assert.match(parseSpecPayload({}).error!, /缺标题/);
  assert.match(parseSpecPayload({ spec: { title: 'x' }, acceptance: [{ feature: '', text: 't', source: 'a#b' }] }).error!, /缺归属功能/);
  assert.match(parseSpecPayload({ spec: { title: 'x' }, acceptance: [{ feature: 'F1', text: '', source: 'a#b' }] }).error!, /缺断言正文/);
  assert.match(parseSpecPayload({ spec: { title: 'x' }, acceptance: [{ feature: 'F1', text: 't', source: '没有锚点' }] }).error!, /source 格式非法/);
  assert.match(parseSpecPayload({ spec: { title: 'x' }, tasks: [{ title: '', covers: [] }] }).error!, /缺标题/);
  const oob = parseSpecPayload({ spec: { title: 'x' }, acceptance: [{ feature: 'F1', text: 't', source: 'a#b' }], tasks: [{ title: 'y', covers: [5] }] });
  assert.match(oob.error!, /超出验收草稿范围/);
  // 形态不符的键宽松兜底为空（不抛、不误采纳）。
  const weird = parseSpecPayload({ spec: { title: 'x' }, questions: '不是数组', acceptance: '也不是', tasks: 42 });
  assert.equal(weird.error, null, '校验只看已知键的内容');
  assert.deepEqual(weird.questions, []);
  assert.deepEqual(weird.acceptance, []);
  assert.deepEqual(weird.tasks, []);
});

test('specPreviewLines：起草四件分块摘要（卡内预览）', () => {
  const lines = specPreviewLines(parseSpecPayload(fullPayload));
  assert.equal(lines.length, 4);
  assert.match(lines[0]!, /需求稿：radar 兜底直进台账/);
  assert.match(lines[0]!, /种类 功能需求/);
  assert.match(lines[1]!, /澄清问题：1 条/);
  assert.match(lines[2]!, /验收标准草稿：2 条/);
  assert.match(lines[3]!, /任务拆解草稿：2 条/);
  const bare = specPreviewLines(parseSpecPayload(null));
  assert.match(bare[0]!, /（无标题）/);
});

test('specEvidenceLines：验收草稿逐条 + 任务覆盖声明（证据行，人工核对用）', () => {
  const lines = specEvidenceLines(parseSpecPayload(fullPayload));
  assert.match(lines[0]!, /验收 1 → F1：同一批次只计一次（依据 .*#验收-1） · 可体检：node --version/);
  assert.match(lines[1]!, /验收 2 → F3：兜底行带来源标记（依据 .*#验收-2） · 人工验收/);
  assert.match(lines[2]!, /任务「radar 批次号去重」 · 影响 F1 · 覆盖：同一批次只计一次/);
  assert.match(lines[3]!, /任务「台账兜底标记」 · 影响 F3 · 覆盖：兜底行带来源标记/);
  assert.match(lines[4]!, /待澄清 1 条/);
});

test('adoptSource：路径段改写为实际建成的需求文档路径，锚点原样保留', () => {
  assert.equal(adoptSource('.archmap/specs/新需求#验收-1', 's2'), '.archmap/specs/s2.md#验收-1');
  assert.equal(adoptSource('docs/x.md#段名', 's1'), '.archmap/specs/s1.md#段名');
});

test('isProtoSourcePath + adoptSource 原型锚点（M3 R6c，D30-2）：路径段指原型 html 的 source 原样保留，不改写为需求文档路径', () => {
  assert.equal(isProtoSourcePath('docs/proto/canvas-proto.html#拖拽建卡'), true);
  assert.equal(isProtoSourcePath('docs/wire/PROTO-Wide.HTM#multicanvas'), true, '扩展名大小写不敏感');
  assert.equal(isProtoSourcePath('.archmap/specs/新需求#验收-1'), false);
  assert.equal(isProtoSourcePath('docs/x.md#段名'), false);
  // 回填通道最终形态：原型路径 + 锚点原样保留（改写会指错需求稿正文）。
  assert.equal(adoptSource('docs/proto/canvas-proto.html#拖拽建卡', 's1'), 'docs/proto/canvas-proto.html#拖拽建卡');
  assert.equal(adoptSource('docs/wire/PROTO-Wide.HTM#multicanvas', 's2'), 'docs/wire/PROTO-Wide.HTM#multicanvas');
});

test('adoptReport：成功清单与失败即停（已成功步骤如实列出 + 未执行点明）', () => {
  const ok = adoptReport([
    { step: '需求文档建成（s1）', ok: true, detail: '' },
    { step: '功能 F1 的验收条目', ok: true, detail: '新增 1 条' },
  ], null);
  assert.match(ok[0]!, /\[成功\] 需求文档建成（s1）/);
  assert.equal(ok.length, 2, '成功态不带停止说明');
  const stopped = adoptReport([
    { step: '需求文档建成（s1）', ok: true, detail: '' },
    { step: '功能 F1 的验收条目', ok: false, detail: 'bad_param：…' },
  ], '任务草稿没有写入');
  assert.match(stopped[1]!, /\[失败\] 功能 F1 的验收条目——bad_param/);
  assert.match(stopped[2]!, /后续步骤没有执行：任务草稿没有写入/);
  assert.match(stopped[3]!, /写前有自动快照/);
});

test('specDocRows：需求条目 → 文档库行（「需求」一等类型 + 来源标识 + 展示路径不带协议前缀）', () => {
  const specs: SpecEntry[] = [
    { id: 's1', title: '微博断供兜底需求', type: '功能需求', status: '评审中', mounts: ['feature:F1', 'dir:ops'], body: '', mtime: 1_799_376_000 },
    { id: 's2', title: '', type: '', status: '', mounts: ['F9'], body: '', mtime: 0 },
  ];
  const rows = specDocRows(specs);
  assert.equal(rows[0]!.path, 'specs/s1.md', '协议前缀 .archmap/ 不示人');
  assert.equal(rows[0]!.type, SPEC_DOC_TYPE);
  assert.equal(rows[0]!.status, '评审中');
  assert.deepEqual(rows[0]!.mounts, ['F1', 'dir:ops'], 'feature: 前缀归一为裸 id，其余原样');
  assert.equal(rows[0]!.fromSpec, true);
  assert.equal(rows[0]!.specId, 's1');
  assert.equal(rows[0]!.mtime, 1_799_376_000);
  assert.equal(rows[1]!.title, 's2', '空标题回退 id');
  assert.equal(rows[1]!.status, '草稿', '空状态兜底草稿');
  assert.deepEqual(rows[1]!.mounts, ['F9'], '裸功能 id 原样（读侧容忍口径）');
});
