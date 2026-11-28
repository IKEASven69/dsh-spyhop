/** skillpanel.ts 纯函数（0.2.0 P9 使用说明安装：形状校验 / 四态文案 / 按钮与确认框判定）的
 *  单元测试。断言只加不删。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  confirmCopy, installBody, needConfirm, normalizeSkillStatus, skillAction, skillBoundaryNote, skillLabel, skillNote,
  skillPackMeta, skillPackTitle, skillPacksTitle, skillStateText,
  SKILL_CONFIRM_BTN, SKILL_CONFIRM_TITLE, SKILL_PACK_BOUNDARY, SKILL_PACKS_TITLE, SKILL_STATE_INSTALLED,
  SKILL_STATE_NOT_INSTALLED, SKILL_STATE_OUTDATED, SKILL_TARGETS_TITLE, SKILL_VERSION_HINT,
  type SkillPackage, type SkillTarget,
} from './skillpanel.ts';

const entry = (over: Partial<SkillTarget> = {}): SkillTarget => ({
  id: 'claude', tool_dir: '.claude', parent: 'C:\\Users\\demo\\.claude',
  path: 'C:\\Users\\demo\\.claude\\skills\\spyhop',
  state: 'not_installed', fingerprint: null,
  ...over,
});

const statusPayload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true,
  fingerprint: '1a2b3c4d5e6f7081',
  files: ['SKILL.md', 'spyhop.py', 'README.md'],
  targets: [
    entry(),
    entry({ id: 'zcode', tool_dir: '.zcode', parent: 'C:\\Users\\demo\\.zcode', path: 'C:\\Users\\demo\\.zcode\\skills\\spyhop', state: 'installed', fingerprint: '1a2b3c4d5e6f7081' }),
    entry({ id: 'dsh', tool_dir: '.dsh', parent: 'C:\\Users\\demo\\.dsh', path: 'C:\\Users\\demo\\.dsh\\skills\\spyhop', state: 'outdated', fingerprint: '0f9e8d7c6b5a4321' }),
    entry({ id: 'agents', tool_dir: '.agents', parent: 'C:\\Users\\demo\\.agents', path: 'C:\\Users\\demo\\.agents\\skills\\spyhop', state: 'no_parent' }),
  ],
  ...over,
});

// ---------------------------------------------------------------- 状态文案与目标 label（逐字）

test('skillStateText：四态文案逐字（no_parent 带没找到的 parent 路径）', () => {
  assert.equal(skillStateText(entry()), '未安装');
  assert.equal(skillStateText(entry({ state: 'installed', fingerprint: '1a2b3c4d5e6f7081' })), '已安装（版本一致）');
  assert.equal(skillStateText(entry({ state: 'outdated', fingerprint: '0f9e8d7c6b5a4321' })), '已安装，版本不一致（可更新）');
  assert.equal(skillStateText(entry({ id: 'agents', tool_dir: '.agents', parent: 'C:\\Users\\demo\\.agents', path: 'C:\\Users\\demo\\.agents\\skills\\spyhop', state: 'no_parent' })),
    '没找到 C:\\Users\\demo\\.agents：请先创建目录或启动对应工具');
  assert.equal(SKILL_STATE_NOT_INSTALLED, '未安装');
  assert.equal(SKILL_STATE_INSTALLED, '已安装（版本一致）');
  assert.equal(SKILL_STATE_OUTDATED, '已安装，版本不一致（可更新）');
});

test('skillLabel：四家工具名逐字；未知 id 原样回显（兜底）', () => {
  assert.equal(skillLabel('claude'), 'Claude Code');
  assert.equal(skillLabel('zcode'), 'ZCode');
  assert.equal(skillLabel('dsh'), 'dsh');
  assert.equal(skillLabel('agents'), '通用技能位（.agents）');
  assert.equal(skillLabel('future'), 'future');
});

// ---------------------------------------------------------------- 按钮映射与确认框判定（正反例）

test('skillAction：not_installed→安装 / outdated→更新；installed 与 no_parent→无按钮（反例）', () => {
  assert.deepEqual(skillAction(entry()), { label: '安装' });
  assert.deepEqual(skillAction(entry({ state: 'outdated', fingerprint: '0f9e8d7c6b5a4321' })), { label: '更新' });
  assert.equal(skillAction(entry({ state: 'installed', fingerprint: '1a2b3c4d5e6f7081' })), null);
  assert.equal(skillAction(entry({ state: 'no_parent' })), null);
});

test('needConfirm：仅 outdated（覆盖安装）要确认；直接安装不确认', () => {
  assert.equal(needConfirm(entry({ state: 'outdated', fingerprint: '0f9e8d7c6b5a4321' })), true);
  assert.equal(needConfirm(entry()), false);
  assert.equal(needConfirm(entry({ state: 'installed', fingerprint: '1a2b3c4d5e6f7081' })), false);
  assert.equal(needConfirm(entry({ state: 'no_parent' })), false);
});

test('confirmCopy：标题/正文/主按钮逐字（正文带目标路径，明说本地改动会丢）', () => {
  const cp = confirmCopy(entry({ state: 'outdated', fingerprint: '0f9e8d7c6b5a4321' }));
  assert.equal(cp.title, '覆盖安装使用说明？');
  assert.equal(SKILL_CONFIRM_TITLE, '覆盖安装使用说明？');
  assert.equal(cp.body, '将覆盖 C:\\Users\\demo\\.claude\\skills\\spyhop 里已有的 /spyhop 使用说明（本地改动会丢失）。');
  assert.equal(cp.confirmText, '覆盖安装');
  assert.equal(SKILL_CONFIRM_BTN, '覆盖安装');
});

test('installBody：请求体 {"target":"<id>"}（四家逐个）', () => {
  assert.deepEqual(installBody('claude'), { target: 'claude' });
  assert.deepEqual(installBody('zcode'), { target: 'zcode' });
  assert.deepEqual(installBody('dsh'), { target: 'dsh' });
  assert.deepEqual(installBody('agents'), { target: 'agents' });
});

// ---------------------------------------------------------------- normalizeSkillStatus（正反例）

test('normalizeSkillStatus：合法响应原样收下（四目标 claude,zcode,dsh,agents 固定顺序）', () => {
  const norm = normalizeSkillStatus(statusPayload());
  assert.ok(norm !== null);
  assert.deepEqual(norm!.targets.map((t) => t.id), ['claude', 'zcode', 'dsh', 'agents']);
  assert.equal(norm!.fingerprint, '1a2b3c4d5e6f7081');
  assert.deepEqual(norm!.files, ['SKILL.md', 'spyhop.py', 'README.md']);
  assert.equal(norm!.targets[1]!.state, 'installed');
  assert.equal(norm!.targets[2]!.fingerprint, '0f9e8d7c6b5a4321');
  assert.equal(norm!.targets[3]!.fingerprint, null);
  assert.deepEqual(norm!.targets[0]!.parent, 'C:\\Users\\demo\\.claude');
});

test('normalizeSkillStatus：缺 targets / targets 数目不对 → null（反例，不拿半截数据画面板）', () => {
  const missing = statusPayload();
  delete missing['targets'];
  assert.equal(normalizeSkillStatus(missing), null);
  const three = statusPayload({ targets: (statusPayload()['targets'] as Record<string, unknown>[]).slice(0, 3) });
  assert.equal(normalizeSkillStatus(three), null);
});

test('normalizeSkillStatus：坏 state / 顺序错 / 缺 path / 坏 fingerprint → null（反例）', () => {
  const badState = statusPayload();
  (badState['targets'] as Record<string, unknown>[])[0]!['state'] = 'half_installed';
  assert.equal(normalizeSkillStatus(badState), null);
  const reordered = statusPayload();
  const t = reordered['targets'] as Record<string, unknown>[];
  [t[0], t[1]] = [t[1], t[0]];
  assert.equal(normalizeSkillStatus(reordered), null);
  const noPath = statusPayload();
  delete (noPath['targets'] as Record<string, unknown>[])[2]!['path'];
  assert.equal(normalizeSkillStatus(noPath), null);
  const badFp = statusPayload();
  (badFp['targets'] as Record<string, unknown>[])[1]!['fingerprint'] = 42;
  assert.equal(normalizeSkillStatus(badFp), null);
});

test('normalizeSkillStatus：ok 非 true / fingerprint 缺失 / 非 record 输入 → null（反例）', () => {
  assert.equal(normalizeSkillStatus(statusPayload({ ok: false })), null);
  const noFp = statusPayload();
  delete noFp['fingerprint'];
  assert.equal(normalizeSkillStatus(noFp), null);
  assert.equal(normalizeSkillStatus(null), null);
  assert.equal(normalizeSkillStatus('ok'), null);
  assert.equal(normalizeSkillStatus([]), null);
});

// ---------------------------------------------------------------- 内置技能包 / 版本标识 / 残留确认（2026-11-28 补强，对标 comet init）

const FP = '1a2b3c4d5e6f7081';
const OLD_FP = '0f9e8d7c6b5a4321';
const FILES = ['SKILL.md', 'spyhop.py', 'README.md'];

const packPayload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'spyhop', name: '/spyhop', origin: 'self', license: 'Apache-2.0', fingerprint: FP, files: FILES,
  ...over,
});

test('normalizeSkillStatus：带 packages → 原样收下（恰一条 /spyhop，来源/许可/指纹/文件齐）；目标条目的 existing 原样收下', () => {
  const base = statusPayload();
  const targets = base['targets'] as Record<string, unknown>[];
  targets[0]!['existing'] = 2;
  targets[1]!['existing'] = 3;
  const norm = normalizeSkillStatus({ ...base, packages: [packPayload()] });
  assert.ok(norm !== null);
  assert.equal(norm!.packages.length, 1);
  assert.deepEqual(norm!.packages[0], {
    id: 'spyhop', name: '/spyhop', origin: 'self', license: 'Apache-2.0', fingerprint: FP, files: FILES,
  });
  assert.equal(norm!.targets[0]!.existing, 2);
  assert.equal(norm!.targets[1]!.existing, 3);
  assert.equal(norm!.targets[2]!.existing, 0, '没带 existing 的条目按 0');
  // 顶层既有键照旧。
  assert.equal(norm!.fingerprint, FP);
  assert.deepEqual(norm!.files, FILES);
  assert.deepEqual(norm!.targets.map((t) => t.id), ['claude', 'zcode', 'dsh', 'agents']);
});

test('normalizeSkillStatus：旧内核不带 packages → 兜底成一条（来源 self、许可留空、指纹与文件取顶层）', () => {
  const norm = normalizeSkillStatus(statusPayload());
  assert.ok(norm !== null);
  assert.deepEqual(norm!.packages, [{ id: 'spyhop', name: '/spyhop', origin: 'self', license: '', fingerprint: FP, files: FILES }]);
  assert.ok(norm!.targets.every((t) => t.existing === 0), 'existing 缺键一律 0');
});

test('normalizeSkillStatus：packages 形状不对 → null（缺 name / files 不是数组 / packages 不是数组）；清单可缺 origin 与 license', () => {
  const noName = statusPayload({ packages: [packPayload({ name: undefined })] });
  assert.equal(normalizeSkillStatus(noName), null);
  const badFiles = statusPayload({ packages: [packPayload({ files: 'SKILL.md' })] });
  assert.equal(normalizeSkillStatus(badFiles), null);
  const notArray = statusPayload({ packages: { id: 'spyhop' } });
  assert.equal(normalizeSkillStatus(notArray), null);
  const badFp = statusPayload({ packages: [packPayload({ fingerprint: '' })] });
  assert.equal(normalizeSkillStatus(badFp), null);
  // 可缺的两个键：缺了如实留空，不让整节读不出。
  const bare = normalizeSkillStatus(statusPayload({ packages: [packPayload({ origin: undefined, license: undefined })] }));
  assert.ok(bare !== null);
  assert.deepEqual(bare!.packages[0], { id: 'spyhop', name: '/spyhop', origin: '', license: '', fingerprint: FP, files: FILES });
  // origin / license 为空串：等同缺省（界面不出那两段）；带了却不是字符串 → 整体不要。
  const blank = normalizeSkillStatus(statusPayload({ packages: [packPayload({ origin: '', license: '' })] }));
  assert.ok(blank !== null);
  assert.equal(blank!.packages[0]!.origin, '');
  assert.equal(blank!.packages[0]!.license, '');
  assert.equal(normalizeSkillStatus(statusPayload({ packages: [packPayload({ license: 42 })] })), null);
  assert.equal(normalizeSkillStatus(statusPayload({ packages: [packPayload({ origin: 7 })] })), null);
  // existing 坏形态（负数 / 小数 / 字符串）按 0，不拒绝整份状态。
  const base = statusPayload();
  const targets = base['targets'] as Record<string, unknown>[];
  targets[0]!['existing'] = -1;
  targets[1]!['existing'] = 1.5;
  targets[2]!['existing'] = '2';
  const norm = normalizeSkillStatus(base);
  assert.ok(norm !== null);
  assert.deepEqual(norm!.targets.map((t) => t.existing), [0, 0, 0, 0]);
});

test('skillPacksTitle / skillPackTitle / skillPackMeta：内置技能包块文案逐字（许可未知与来源未知各不出那一段）', () => {
  assert.equal(skillPacksTitle(1), '内置技能包（目前 1 个）');
  assert.equal(SKILL_PACKS_TITLE, '内置技能包（目前 {n} 个）');
  assert.equal(skillPacksTitle(3), '内置技能包（目前 3 个）');
  assert.equal(SKILL_TARGETS_TITLE, '安装到 AI 工具（各自独立管理）');
  const pack: SkillPackage = { id: 'spyhop', name: '/spyhop', origin: 'self', license: 'Apache-2.0', fingerprint: FP, files: FILES };
  assert.equal(skillPackTitle(pack), '/spyhop 使用说明');
  assert.equal(skillPackMeta(pack), '鲸瞰工作台自带 · 许可 Apache-2.0 · 版本标识 1a2b3c4d5e6f7081 · 3 个文件（SKILL.md、spyhop.py、README.md）');
  // 旧内核兜底条目（许可留空）：不出「许可」那一段。
  assert.equal(skillPackMeta({ ...pack, license: '' }), '鲸瞰工作台自带 · 版本标识 1a2b3c4d5e6f7081 · 3 个文件（SKILL.md、spyhop.py、README.md）');
  // 第三方包：来源说「第三方」；来源不在已知表里就不出那一段（不猜）。
  assert.equal(skillPackMeta({ ...pack, origin: 'third_party' }), '第三方 · 许可 Apache-2.0 · 版本标识 1a2b3c4d5e6f7081 · 3 个文件（SKILL.md、spyhop.py、README.md）');
  assert.equal(skillPackMeta({ ...pack, origin: '', license: '' }), '版本标识 1a2b3c4d5e6f7081 · 3 个文件（SKILL.md、spyhop.py、README.md）');
  assert.equal(SKILL_VERSION_HINT, '由文件内容计算的版本标识，内容变更即变化，用于核对版本');
});

test('skillBoundaryNote：清单恰一条且是自带的 → 首版边界注记逐字；多条 / 含第三方 → 空串（注记不再成立）', () => {
  const own: SkillPackage = { id: 'spyhop', name: '/spyhop', origin: 'self', license: 'Apache-2.0', fingerprint: FP, files: FILES };
  const other: SkillPackage = { ...own, id: 'other', name: '/other', origin: 'third_party' };
  assert.equal(skillBoundaryNote([own]), '首版仅内置鲸瞰工作台自带技能包；第三方技能包将逐个核对许可后收录。');
  assert.equal(SKILL_PACK_BOUNDARY, skillBoundaryNote([own]));
  assert.equal(skillBoundaryNote([]), '');
  assert.equal(skillBoundaryNote([other]), '');
  assert.equal(skillBoundaryNote([own, { ...own, id: 'two' }]), '');
});

test('skillNote：可更新行给「现在装着的 / 软件自带的」两个标识逐字；位置上有残留给个数逐字；其余空串', () => {
  const outdated = entry({ state: 'outdated', fingerprint: OLD_FP, existing: 3 });
  assert.equal(skillNote(outdated, FP), '现在装着的是 0f9e8d7c6b5a4321，软件自带的是 1a2b3c4d5e6f7081；点「更新」换为内置版本。');
  const leftover = entry({ state: 'not_installed', fingerprint: null, existing: 2 });
  assert.equal(skillNote(leftover, FP), '这个位置已经有 2 个同名文件；安装将覆盖并先行确认。');
  // 没有要说的话就不出：干净未装 / 已装一致 / 目录不存在 / 可更新但读不到指纹（内容不完整，标识无从给）。
  assert.equal(skillNote(entry(), FP), '');
  assert.equal(skillNote(entry({ state: 'installed', fingerprint: FP, existing: 3 }), FP), '');
  assert.equal(skillNote(entry({ state: 'no_parent' }), FP), '');
  assert.equal(skillNote(entry({ state: 'outdated', fingerprint: null, existing: 2 }), FP), '');
});

test('needConfirm：未装但位置上已有残留同名文件（existing>0）也要先确认；existing 为 0 / 缺键不确认（正反例）', () => {
  assert.equal(needConfirm(entry({ state: 'not_installed', existing: 2 })), true);
  assert.equal(needConfirm(entry({ state: 'not_installed', existing: 0 })), false);
  assert.equal(needConfirm(entry({ state: 'not_installed' })), false, '旧内核缺键按 0');
  // 已装一致 / 目录不存在：就算带着 existing 也不弹（那两行没有按钮，也轮不到确认）。
  assert.equal(needConfirm(entry({ state: 'installed', fingerprint: FP, existing: 3 })), false);
  assert.equal(needConfirm(entry({ state: 'no_parent', existing: 3 })), false);
});

test('confirmCopy：残留路径正文逐字（带个数、明说本地内容会丢）；可更新路径正文与旧版逐字同形', () => {
  const leftover = confirmCopy(entry({ state: 'not_installed', existing: 2 }));
  assert.equal(leftover.title, '覆盖安装使用说明？');
  assert.equal(leftover.body, '将覆盖 C:\\Users\\demo\\.claude\\skills\\spyhop 里已有的 2 个同名文件（本地内容会丢失）。');
  assert.equal(leftover.confirmText, '覆盖安装');
  const outdated = confirmCopy(entry({ state: 'outdated', fingerprint: OLD_FP, existing: 3 }));
  assert.equal(outdated.body, '将覆盖 C:\\Users\\demo\\.claude\\skills\\spyhop 里已有的 /spyhop 使用说明（本地改动会丢失）。');
});
