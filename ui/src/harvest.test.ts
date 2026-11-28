/** harvest.ts 纯函数（M3 R6b，D30-1 会话采收）的单元测试：逐条目解析/校验/预览行 + 条目 →
 *  既有显式写端点草稿的映射（决策→memory 仅项目知识层、坑→pit、待办→task）。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HARVEST_DECISION_MEMORY_KIND, HARVEST_DEST_LABEL, HARVEST_KIND_LABEL, HARVEST_PIT_STATES,
  harvestItemLine, harvestPreviewLines, memoryDraftOf, parseHarvestPayload, pitDraftOf, taskDraftOf,
} from './harvest.ts';

/** 逐条目完整夹具（skill SKILL.md payload 指引同结构：决策/坑/待办各一条）。 */
const fullPayload = {
  items: [
    { kind: 'decision', title: '断供判定以批次号为唯一去重键', mounts: ['feature:F1'], body: '断供窗口内只认批次号第一次出现。' },
    { kind: 'pit', title: '批次文件名大小写不敏感导致去重漏判', state: '未修', mounts: ['file:lib/radar.mjs'], why: '同名不同大小写漏判。', how: '去重键 lower-case 后比对。', src: '本轮会话' },
    { kind: 'todo', title: '补一条批次去重体检命令', type: '修复', planned: ['F1'], files: ['lib/radar.mjs'], docs: [], body: '解法落地后固化成体检。' },
  ],
};

test('parseHarvestPayload：完整三类条目解析（宽进字段全收）且 error 为空（可采纳）', () => {
  const p = parseHarvestPayload(fullPayload);
  assert.equal(p.error, null);
  assert.equal(p.items.length, 3);
  assert.equal(p.items[0]!.kind, 'decision');
  assert.deepEqual(p.items[0]!.mounts, ['feature:F1']);
  assert.equal(p.items[1]!.state, '未修');
  assert.equal(p.items[1]!.how, '去重键 lower-case 后比对。');
  assert.deepEqual(p.items[2]!.planned, ['F1']);
});

test('parseHarvestPayload：payload 缺 items / 空数组 → 采纳前判停（error 带人话原因）', () => {
  assert.match(parseHarvestPayload({}).error!, /缺 items 数组/);
  assert.match(parseHarvestPayload('不是对象').error!, /缺 items 数组/);
  assert.match(parseHarvestPayload({ items: [] }).error!, /没有条目/);
  assert.match(parseHarvestPayload({ items: ['字符串'] }).error!, /没有条目/);
});

test('parseHarvestPayload：条目级严格校验（第一处问题即停）——kind 不认识 / 缺标题 / 坑状态白名单外', () => {
  assert.match(parseHarvestPayload({ items: [{ kind: 'memo', title: 'x' }] }).error!, /kind 不认识（只认 decision\/pit\/todo/);
  assert.match(parseHarvestPayload({ items: [{ kind: 'decision' }] }).error!, /第 1 条（决策）缺标题/);
  assert.match(parseHarvestPayload({ items: [{ kind: 'pit', title: 'x', state: '修不好' }] }).error!, /状态「修不好」不在白名单/);
  // 前一条完好时错误落第二条（序号如实）。
  const p = parseHarvestPayload({ items: [{ kind: 'decision', title: '好的' }, { kind: 'todo' }] });
  assert.match(p.error!, /第 2 条（待办）缺标题/);
  assert.equal(p.items.length, 2, '宽进：坏条目也提取出来供预览');
});

test('parseHarvestPayload：坑状态白名单 = 契约三态，缺省不发明（state 空串不进草稿）', () => {
  assert.deepEqual(HARVEST_PIT_STATES, ['未修', '已绕过', '已修']);
  const p = parseHarvestPayload({ items: [{ kind: 'pit', title: 'x', state: '' }] });
  assert.equal(p.error, null);
  assert.equal(p.items[0]!.state, undefined, '空串字段不透传（引擎侧缺省未修兜底）');
});

test('harvestPreviewLines / harvestItemLine：卡头合计行 + 逐条目证据行（类型词 + 归档去向 + 摘要）', () => {
  const p = parseHarvestPayload(fullPayload);
  assert.deepEqual(harvestPreviewLines(p), ['采收条目：决策 1 · 坑 1 · 待办 1']);
  assert.match(harvestItemLine(p.items[0]!), /决策「断供判定以批次号为唯一去重键」→ 记入项目知识（记忆库）（挂 feature:F1）/);
  assert.match(harvestItemLine(p.items[1]!), /坑「批次文件名大小写不敏感导致去重漏判」→ 登记到坑库（挂 file:lib\/radar\.mjs · 现象：.* · 解法：.* · 状态：未修）/);
  assert.match(harvestItemLine(p.items[2]!), /待办「补一条批次去重体检命令」→ 开成任务（任务库）（类型 修复 · 影响 F1）/);
  assert.equal(HARVEST_KIND_LABEL.decision, '决策');
  assert.equal(HARVEST_DEST_LABEL.pit, '登记到坑库');
});

test('采纳映射 memoryDraftOf：决策 → memory/create 仅项目知识层字段（kind 定值白名单值，不发明字段）', () => {
  const m = memoryDraftOf(parseHarvestPayload(fullPayload).items[0]!);
  assert.equal(m.title, '断供判定以批次号为唯一去重键');
  assert.equal(m.kind, HARVEST_DECISION_MEMORY_KIND);
  assert.equal(HARVEST_DECISION_MEMORY_KIND, '项目策略', '契约 §memory 白名单值');
  assert.deepEqual(m.mounts, ['feature:F1']);
  assert.equal(m.body, '断供窗口内只认批次号第一次出现。');
  assert.equal('src' in m, false, '不发明来源字段');
});

test('采纳映射 pitDraftOf：坑 → pit/create 字段只透传（状态/挂载/现象/解法/来源）', () => {
  const d = pitDraftOf(parseHarvestPayload(fullPayload).items[1]!);
  assert.equal(d.title, '批次文件名大小写不敏感导致去重漏判');
  assert.equal(d.state, '未修');
  assert.deepEqual(d.mounts, ['file:lib/radar.mjs']);
  assert.equal(d.why, '同名不同大小写漏判。');
  assert.equal(d.how, '去重键 lower-case 后比对。');
  assert.equal(d.src, '本轮会话');
});

test('采纳映射 taskDraftOf：待办 → task/create（不预设分诊阶段、无 covers；files/docs 恒数组）', () => {
  const t = taskDraftOf(parseHarvestPayload(fullPayload).items[2]!);
  assert.equal(t.title, '补一条批次去重体检命令');
  assert.equal(t.type, '修复');
  assert.deepEqual(t.planned, ['F1']);
  assert.deepEqual(t.files, ['lib/radar.mjs']);
  assert.deepEqual(t.docs, []);
  assert.equal('tri' in t, false, '分诊是人的动作');
  assert.equal('covers' in t, false, '采收条目没有验收草稿上下文');
  const bare = taskDraftOf({ kind: 'todo', title: '极简待办' });
  assert.deepEqual(bare.files, []);
  assert.deepEqual(bare.docs, []);
});
