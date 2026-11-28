/**
 * skillpanel.ts —— 「使用说明安装」面板的纯函数与文案（0.2.0 P9）：把 /spyhop 使用说明
 * （skill 目录三件套）装进四家 AI 工具的技能目录（Claude Code / ZCode / dsh / 通用技能位），
 * agent 装了它就会查鲸瞰工作台：看健康、查波及、领任务、交证据。
 *
 * 分工：形状校验与文案判定在这里（node --test 正反例）；状态四行与安装/更新按钮、确认框、
 * toast 渲染在 app.ts 设置页⑤节；数据来自内核 GET /api/skill/status 与
 * POST /api/skill/install（本文件不落库、不碰文件系统）。
 *
 * 线协议（内核侧按同表实现）：
 * - GET /api/skill/status → 200 {"ok":true,"fingerprint":"<16位hex>","files":[...],
 *   "targets":[{id,tool_dir,parent,path,state,fingerprint},…共4条固定顺序 claude,zcode,dsh,agents]}
 *   state ∈ no_parent（工具目录不存在）/ not_installed / installed / outdated；
 * - POST /api/skill/install body {"target":"claude"} → 200 {"ok":true,"target":{…刷新后的条目…}}。
 *
 * 按钮口径（钉死）：not_installed→「安装」（直接装，不确认）；outdated→「更新」（先弹确认框
 * ——覆盖已有目录会丢本地改动）；installed 与 no_parent→无按钮（前者的活已干完，后者装不了）。
 *
 * 内置技能包（2026-11-28 补强，拍板「skill 面板=管理+内置精选」；只加键、旧内核缺键兜底）：
 * - GET /api/skill/status 可选键 `packages`：内置包清单 [{id,name,origin,license,fingerprint,files}]，
 *   首版恰一条自有的 /spyhop（不打包第三方包——要收先逐个核对许可）。旧内核不带该键 → 按顶层
 *   fingerprint/files 兜底成一条（来源照旧、许可未知不出那一段）；带了但形状不对 → 整体不要
 *   （与四行目标同一口径：不拿半截数据画面板）。
 * - 目标条目可选键 `existing`：安装目录里已有的同名文件数（安装会覆盖它们）。not_installed 且
 *   existing>0（位置上有残留、还没有说明文件）→ 点「安装」也先弹覆盖确认；缺键按 0。
 */

// ---------------------------------------------------------------- 用户可见文案（逐字断言面）

/** 设置页⑤节说明段（status 行文案）。 */
export const SKILL_INTRO = '安装 /spyhop 使用说明后，agent 可查询鲸瞰工作台：健康状态、波及面、领取任务、提交证据。';
/** 状态加载失败时 status 行的前缀（+ describeError，如实显示不弹假成功）。 */
export const SKILL_LOAD_FAIL = '读取安装状态失败：';
/** 安装/更新成功 toast 前缀（+ 安装路径）。 */
export const SKILL_DONE = '已安装到';
/** 安装/更新失败 toast 前缀（+ describeError）。 */
export const SKILL_FAIL = '安装失败：';
/** 四态状态文案（installed/not_installed/outdated；no_parent 含 parent 路径）。 */
export const SKILL_STATE_INSTALLED = '已安装（版本一致）';
export const SKILL_STATE_NOT_INSTALLED = '未安装';
export const SKILL_STATE_OUTDATED = '已安装，版本不一致（可更新）';
/** 覆盖安装确认框（仅更新路径弹）：标题/正文/主按钮逐字。 */
export const SKILL_CONFIRM_TITLE = '覆盖安装使用说明？';
export const SKILL_CONFIRM_BTN = '覆盖安装';
/** 安装与更新两个动作的按钮文案。 */
export const SKILL_BTN_INSTALL = '安装';
export const SKILL_BTN_UPDATE = '更新';

// ---- 内置技能包块与行内说明（2026-11-28 补强；全部逐字断言面）----
/** 「内置技能包」小标题（{n} = 清单条数）。小标题不用 .am-set-h（设置页节标题计数断言钉死为 5）。 */
export const SKILL_PACKS_TITLE = '内置技能包（目前 {n} 个）';
/** 四行工具目标之前的小标题。 */
export const SKILL_TARGETS_TITLE = '安装到 AI 工具（各自独立管理）';
/** 元信息行里「版本标识」的悬浮提示（说清这串字符是什么、拿它干什么）。 */
export const SKILL_VERSION_HINT = '由文件内容计算的版本标识，内容变更即变化，用于核对版本';
/** 首版边界注记（拍板：首版只内置自有的这一个，第三方包要逐个核对过许可才收）。 */
export const SKILL_PACK_BOUNDARY = '首版仅内置鲸瞰工作台自带技能包；第三方技能包将逐个核对许可后收录。';
/** 可更新行的补充说明（{old} = 现在装着的标识，{new} = 软件自带的标识）。 */
export const SKILL_NOTE_OUTDATED = '现在装着的是 {old}，软件自带的是 {new}；点「更新」换为内置版本。';
/** 位置上有残留同名文件时的补充说明（{n} = 个数）。 */
export const SKILL_NOTE_LEFTOVER = '这个位置已经有 {n} 个同名文件；安装将覆盖并先行确认。';
/** 来源 origin → 白话；表外的来源不出这一段（如实，不猜）。 */
const SKILL_ORIGINS: Record<string, string> = { self: '鲸瞰工作台自带', third_party: '第三方' };

// ---------------------------------------------------------------- 线协议形状（status/install 共用）

/** 安装目标的四个工具位（固定顺序；内核契约钉死，面板按此序渲染四行）。 */
export const SKILL_TARGET_IDS = ['claude', 'zcode', 'dsh', 'agents'] as const;
export type SkillTargetId = (typeof SKILL_TARGET_IDS)[number];

const SKILL_LABELS: Record<SkillTargetId, string> = {
  claude: 'Claude Code',
  zcode: 'ZCode',
  dsh: 'dsh',
  agents: '通用技能位（.agents）',
};

/** 目标条目（GET status 的 targets[] 成员与 POST install 响应的 target 同形）。 */
export interface SkillTarget {
  id: string;
  tool_dir: string;
  parent: string;
  path: string;
  state: string;
  fingerprint: string | null;
  /** 安装目录里已有的同名文件数（安装会覆盖它们）；旧内核不带该键，缺省按 0。 */
  existing?: number;
}

/** 内置技能包清单条目（GET status 的可选键 packages[] 成员）。 */
export interface SkillPackage {
  id: string;
  name: string;
  /** `self` = 鲸瞰工作台自带 / `third_party` = 第三方（核对过许可才入表）；未知来源原样保留。 */
  origin: string;
  /** 许可（SPDX 名）；旧内核兜底条目为空串，界面不出「许可」那一段。 */
  license: string;
  /** 内容指纹（16 位十六进制）= 面板显示的「版本标识」。 */
  fingerprint: string;
  files: string[];
}

/** GET /api/skill/status 响应。 */
export interface SkillStatusResult {
  ok: true;
  fingerprint: string;
  files: string[];
  targets: SkillTarget[];
  /** 内置技能包清单（始终至少一条：旧内核不带 packages 键时按顶层 fingerprint/files 兜底）。 */
  packages: SkillPackage[];
}

/** POST /api/skill/install 响应：target = 安装后的刷新条目（面板原地刷新该行用）。 */
export interface SkillInstallResult {
  ok: true;
  target: SkillTarget;
}

const SKILL_STATES = ['no_parent', 'not_installed', 'installed', 'outdated'] as const;

function isNonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v !== '';
}

/** 非负整数才收（旧内核缺键 → 0；坏形态 → 0，不拿它触发多余的确认框）。 */
function toCount(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
}

function toSkillTarget(v: unknown): SkillTarget | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!isNonEmpty(r['id']) || !isNonEmpty(r['tool_dir']) || !isNonEmpty(r['parent']) || !isNonEmpty(r['path'])) return null;
  if (typeof r['state'] !== 'string' || !(SKILL_STATES as readonly string[]).includes(r['state'])) return null;
  if (r['fingerprint'] !== null && !isNonEmpty(r['fingerprint'])) return null;
  return {
    id: r['id'],
    tool_dir: r['tool_dir'],
    parent: r['parent'],
    path: r['path'],
    state: r['state'],
    fingerprint: r['fingerprint'],
    existing: toCount(r['existing']),
  };
}

/** 内置包清单条目的形状校验：id / name / fingerprint / files 必备；origin 与 license 可缺
 * （空串等同缺省——按未知留空，界面不出那两段），但带了就必须是字符串。 */
function toSkillPackage(v: unknown): SkillPackage | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (!isNonEmpty(r['id']) || !isNonEmpty(r['name']) || !isNonEmpty(r['fingerprint'])) return null;
  if (!Array.isArray(r['files']) || !r['files'].every((f) => typeof f === 'string' && f !== '')) return null;
  if (r['origin'] !== undefined && typeof r['origin'] !== 'string') return null;
  if (r['license'] !== undefined && typeof r['license'] !== 'string') return null;
  return {
    id: r['id'],
    name: r['name'],
    origin: typeof r['origin'] === 'string' ? r['origin'] : '',
    license: typeof r['license'] === 'string' ? r['license'] : '',
    fingerprint: r['fingerprint'],
    files: [...(r['files'] as string[])],
  };
}

/** 旧内核（不带 packages 键）的兜底条目：/spyhop 是那一版内核唯一内嵌的东西，来源照旧；
 * 许可无从得知就留空（界面不出那一段，不猜）。 */
function legacyPackage(fingerprint: string, files: string[]): SkillPackage {
  return { id: 'spyhop', name: '/spyhop', origin: 'self', license: '', fingerprint, files: [...files] };
}

/**
 * 解析校验 GET /api/skill/status 响应（线协议形状）：四条目标缺一不可且必须按
 * claude,zcode,dsh,agents 固定顺序；state 必须是四态之一；fingerprint 非空字符串或 null。
 * 不合形状（旧内核无此端点不会走到这里，但坏响应/半截数据）返回 null——面板如实报
 * 「读取安装状态失败」，绝不拿半截数据渲染假面板。
 * `packages` 可选：缺键 → 兜底一条；带了但形状不对 → 同样整体不要（不渲染半截清单）。
 */
export function normalizeSkillStatus(raw: unknown): SkillStatusResult | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r['ok'] !== true) return null;
  if (!isNonEmpty(r['fingerprint'])) return null;
  if (!Array.isArray(r['files']) || !r['files'].every((f) => typeof f === 'string')) return null;
  if (!Array.isArray(r['targets']) || r['targets'].length !== SKILL_TARGET_IDS.length) return null;
  const targets: SkillTarget[] = [];
  for (let i = 0; i < r['targets'].length; i++) {
    const t = toSkillTarget(r['targets'][i]);
    if (!t || t.id !== SKILL_TARGET_IDS[i]) return null; // 顺序或形状不对 = 整体不要
    targets.push(t);
  }
  const files = [...(r['files'] as string[])];
  let packages: SkillPackage[];
  if (r['packages'] === undefined) {
    packages = [legacyPackage(r['fingerprint'], files)];
  } else if (Array.isArray(r['packages'])) {
    const parsed: SkillPackage[] = [];
    for (const p of r['packages']) {
      const pack = toSkillPackage(p);
      if (!pack) return null; // 清单里有坏条目 = 整体不要
      parsed.push(pack);
    }
    packages = parsed;
  } else {
    return null;
  }
  return { ok: true, fingerprint: r['fingerprint'], files, targets, packages };
}

// ---------------------------------------------------------------- 内置技能包块（清单 / 版本标识 / 边界注记）

/** 清单小标题（{n} = 条数）。 */
export function skillPacksTitle(count: number): string {
  return SKILL_PACKS_TITLE.replace('{n}', String(count));
}

/** 包条目 → 清单行标题。界面把 skill 叫「使用说明」（「/spyhop 使用说明」）。 */
export function skillPackTitle(pack: SkillPackage): string {
  return `${pack.name} 使用说明`;
}

/** 包条目 → 元信息行：来源 · 许可 · 版本标识 · N 个文件（文件名）。许可未知（旧内核兜底）
 * 不出那一段；来源不在已知表里也不出那一段（如实，不猜）。 */
export function skillPackMeta(pack: SkillPackage): string {
  const parts: string[] = [];
  const origin = SKILL_ORIGINS[pack.origin];
  if (origin) parts.push(origin);
  if (pack.license) parts.push(`许可 ${pack.license}`);
  parts.push(`版本标识 ${pack.fingerprint}`);
  parts.push(`${pack.files.length} 个文件（${pack.files.join('、')}）`);
  return parts.join(' · ');
}

/** 首版边界注记：只在「清单恰一条、且是自带的」时出（这句说的就是现状；以后清单变了，
 * 这句不再成立，自动不出——不靠人记得回来改）。 */
export function skillBoundaryNote(packs: SkillPackage[]): string {
  return packs.length === 1 && packs[0]!.origin === 'self' ? SKILL_PACK_BOUNDARY : '';
}

/** 安装目录里已有的同名文件数（安装会覆盖它们）；旧内核缺键按 0。 */
export function leftoverCount(entry: SkillTarget): number {
  return entry.existing ?? 0;
}

/** 行内补充说明（逐字；没有要说的话就回空串，界面不出这一行）：outdated 给「现在装着的 /
 * 软件自带的」两个版本标识；未装但位置上有残留同名文件给说明；其余不出。 */
export function skillNote(entry: SkillTarget, builtinFingerprint: string): string {
  if (entry.state === 'outdated' && entry.fingerprint) {
    return SKILL_NOTE_OUTDATED.replace('{old}', entry.fingerprint).replace('{new}', builtinFingerprint);
  }
  if (entry.state === 'not_installed' && leftoverCount(entry) > 0) {
    return SKILL_NOTE_LEFTOVER.replace('{n}', String(leftoverCount(entry)));
  }
  return '';
}

// ---------------------------------------------------------------- 文案与动作判定（渲染面共用）

/** 目标 id → 工具名（逐字）；未知 id 原样回显（normalize 已拦，防御兜底）。 */
export function skillLabel(id: string): string {
  return SKILL_LABELS[id as SkillTargetId] ?? id;
}

/** 条目 → 状态行文案（逐字；no_parent 带上没找到的 parent 路径，指路「先创建它」）。 */
export function skillStateText(entry: SkillTarget): string {
  switch (entry.state) {
    case 'not_installed': return SKILL_STATE_NOT_INSTALLED;
    case 'installed': return SKILL_STATE_INSTALLED;
    case 'outdated': return SKILL_STATE_OUTDATED;
    case 'no_parent': return `没找到 ${entry.parent}：请先创建目录或启动对应工具`;
    default: return `状态未知（${entry.state}）`; // normalize 已拦，防御兜底不进面板
  }
}

/** 条目 → 行内动作（按钮文案）；installed（活已干完）与 no_parent（装不了）无按钮。 */
export function skillAction(entry: SkillTarget): { label: string } | null {
  if (entry.state === 'not_installed') return { label: SKILL_BTN_INSTALL };
  if (entry.state === 'outdated') return { label: SKILL_BTN_UPDATE };
  return null;
}

/** 写入前要不要先确认覆盖：「更新」（覆盖已有安装）要；「安装」在位置上已有残留同名文件
 * （existing>0，装下去会盖掉它们）时也要——只有确实没东西可盖的首次安装才直接装。 */
export function needConfirm(entry: SkillTarget): boolean {
  if (entry.state === 'outdated') return true;
  return entry.state === 'not_installed' && leftoverCount(entry) > 0;
}

/** 覆盖安装确认框文案（逐字；正文带目标路径，明说本地改动会丢）。未装但位置上有残留同名
 * 文件时，正文如实说盖掉的是几个同名文件。 */
export function confirmCopy(entry: SkillTarget): { title: string; body: string; confirmText: string } {
  const leftover = entry.state === 'not_installed' ? leftoverCount(entry) : 0;
  return {
    title: SKILL_CONFIRM_TITLE,
    body: leftover > 0
      ? `将覆盖 ${entry.path} 里已有的 ${leftover} 个同名文件（本地内容会丢失）。`
      : `将覆盖 ${entry.path} 里已有的 /spyhop 使用说明（本地改动会丢失）。`,
    confirmText: SKILL_CONFIRM_BTN,
  };
}

/** POST /api/skill/install 请求体（线协议：{"target":"<id>"}）。 */
export function installBody(id: string): { target: string } {
  return { target: id };
}
