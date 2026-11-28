/**
 * 入口双模式（0.1.0 画布翻转，REQUIREMENTS N1/F1 用户拍板）：打开应用先落哪一页——
 * `canvas` = 直接进画布（ComfyUI 式，默认）；`overview` = 先看总览仪表盘（可选模式）。
 *
 * 只管「记忆与读取」这一件小事：localStorage 单键存储 + 缺省值兜底。问一次的时机、
 * 设置页与工具条开关在 app.ts（它们要看 URL 参数与页面状态，不在这层）。
 * 本地纯前端偏好：不进协议、不写仓、不上传（localStorage 只在这台浏览器）。
 */

export type EntryMode = 'canvas' | 'overview';

/** localStorage 键。0.1.0 首发线，无历史版本需要迁移。 */
export const ENTRY_KEY = 'spyhop.entryMode';

/** 缺省入口 = 画布（默认直入画布，拍板口径）；键缺失/值非法都回到它。 */
export const DEFAULT_ENTRY: EntryMode = 'canvas';

/** 存储形态守卫：只认 'canvas' | 'overview'，其余一律当缺失（手编/脏数据兜底）。 */
export function isEntryMode(v: unknown): v is EntryMode {
  return v === 'canvas' || v === 'overview';
}

/**
 * 读入口偏好。`win` 或 localStorage 不可用（无痕/嵌入式等）返回 null =「没有记忆」——
 * 调用方按缺省画布落页，且不把 null 当成「已问过」。
 */
export function readEntryMode(win: Window | null): EntryMode | null {
  try {
    const raw = win?.localStorage?.getItem(ENTRY_KEY) ?? null;
    return isEntryMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** 写入口偏好；写入失败（localStorage 禁用）静默——偏好只是记忆，不阻塞主流程。 */
export function writeEntryMode(win: Window | null, mode: EntryMode): void {
  try {
    win?.localStorage?.setItem(ENTRY_KEY, mode);
  } catch {
    // localStorage 不可用：本次会话内仍按内存态生效，下次启动回到缺省画布。
  }
}
