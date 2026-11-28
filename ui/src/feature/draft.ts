/**
 * 功能草稿状态机（F4，PLAN §6）：建功能（框选命中作初始文件）与编辑功能（现有值作初始）共用。
 * 纯函数——DOM 交互在 app.ts，这里只管「草稿值 + 校验 + 是否有改动」。
 * 提交侧走引擎 API（feature/create、feature/update），不做本地写文件。
 */

export interface FeatureDraft {
  name: string;
  /** 有序文件清单（POSIX 相对路径，无重复）。 */
  files: string[];
  /** 归属人（M2 第 10 轮 D15）：空串 = 无主。trim 后为空按无主提交。 */
  owner: string;
}

export type DraftAction =
  | { type: 'set-name'; name: string }
  | { type: 'set-owner'; owner: string }
  | { type: 'add-files'; files: string[] }
  | { type: 'remove-file'; file: string };

/** 初始草稿：建功能 = 框选命中（去重保序）；编辑 = 功能现值。owner 缺省无主（空串）。 */
export function initDraft(name: string, files: string[], owner = ''): FeatureDraft {
  return { name, files: dedupe(files), owner };
}

export function reduceDraft(d: FeatureDraft, a: DraftAction): FeatureDraft {
  switch (a.type) {
    case 'set-name':
      return { ...d, name: a.name };
    case 'set-owner':
      return { ...d, owner: a.owner };
    case 'add-files':
      return { ...d, files: dedupe([...d.files, ...a.files]) };
    case 'remove-file':
      return { ...d, files: d.files.filter((f) => f !== a.file) };
  }
}

function dedupe(files: string[]): string[] {
  return [...new Set(files)];
}

/** 名称 trim 后非空才可提交（契约 §4 feature/create 与 update 的 name 校验）。 */
export function draftNameOk(d: FeatureDraft): boolean {
  return d.name.trim().length > 0;
}

/** 编辑态：与初始值完全一致（同名/同归属/同清单）时没有可保存的改动。 */
export function draftDirty(base: FeatureDraft, d: FeatureDraft): boolean {
  return base.name !== d.name
    || base.owner.trim() !== d.owner.trim()
    || base.files.length !== d.files.length
    || base.files.some((f, i) => f !== d.files[i]);
}

/** 提交参数：create 用全部；update 只给有改动的字段（files 给出即整体替换，契约 §4）。
 *  owner 改动即三态提交：新归属非空 = 设置，清空 = null（契约 §功能归属，清除回无主）。 */
export function draftPayload(base: FeatureDraft, d: FeatureDraft): { name?: string; files?: string[]; owner?: string | null } {
  const out: { name?: string; files?: string[]; owner?: string | null } = {};
  if (base.name !== d.name) out.name = d.name.trim();
  if (base.files.join('\n') !== d.files.join('\n')) out.files = d.files;
  const own = d.owner.trim();
  if (base.owner.trim() !== own) out.owner = own || null;
  return out;
}
