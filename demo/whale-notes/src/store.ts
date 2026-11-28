/**
 * store.ts —— 鲸记笔记的数据层：笔记的唯一事实源。
 * 内存 Map 持有全部笔记（含回收站里的），持久化经 persist() 由宿主决定写到哪
 * （桌面端写本地库，网页端写 IndexedDB——本种子仓只给出进程内实现）。
 */

export interface Note {
  /** 稳定 id：`n` + 毫秒时间戳（同毫秒冲突追加序号）。 */
  id: string;
  title: string;
  content: string;
  /** 最后修改时刻（epoch 毫秒）。 */
  updatedAt: number;
  /** 移入回收站的时刻；null = 未删除。 */
  deletedAt: number | null;
}

const notes = new Map<string, Note>();
let seq = 0;

/** 建一篇空笔记（标题缺省「无标题笔记」）。 */
export function createNote(title = '无标题笔记', now = Date.now()): Note {
  const id = `n${now}${seq > 0 ? `-${seq}` : ''}`;
  seq += 1;
  const note: Note = { id, title, content: '', updatedAt: now, deletedAt: null };
  notes.set(id, note);
  return note;
}

/** 按 id 取笔记；找不到返回 null（调用方兜底，不抛异常）。 */
export function getNote(id: string): Note | null {
  return notes.get(id) ?? null;
}

/** 全部未删除笔记，按更新时间新→旧。 */
export function loadNotes(): Note[] {
  return [...notes.values()]
    .filter((n) => n.deletedAt === null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 回收站清单：已软删除的笔记（trash.ts 消费）。 */
export function deletedNotes(): Note[] {
  return [...notes.values()].filter((n) => n.deletedAt !== null);
}

/** 更新标题或正文；updatedAt 由这里盖章，调用方不自己填时间。 */
export function updateNote(
  id: string,
  patch: Partial<Pick<Note, 'title' | 'content'>>,
  now = Date.now(),
): Note | null {
  const note = notes.get(id);
  if (!note || note.deletedAt !== null) return null;
  if (patch.title !== undefined) note.title = patch.title;
  if (patch.content !== undefined) note.content = patch.content;
  note.updatedAt = now;
  return note;
}

/** 软删除：进回收站（trash.ts 负责恢复与到期清理）。 */
export function softDeleteNote(id: string, now = Date.now()): boolean {
  const note = notes.get(id);
  if (!note || note.deletedAt !== null) return false;
  note.deletedAt = now;
  return true;
}

/** 从回收站恢复（trash.ts 用）。 */
export function restoreNote(id: string): boolean {
  const note = notes.get(id);
  if (!note || note.deletedAt === null) return false;
  note.deletedAt = null;
  note.updatedAt = Date.now();
  return true;
}

/** 彻底删除（回收站「彻底删除」动作）；id 不存在返回 false。 */
export function removeForever(id: string): boolean {
  return notes.delete(id);
}

/** 供持久化/备份整体读出（含已删除——备份必须完整）。 */
export function exportAll(): Note[] {
  return [...notes.values()];
}

/** 持久化钩子：宿主在启动与变更时调用（本种子仓仅进程内占位）。 */
export function persist(): void {
  // 桌面端：写 %APPDATA%/whale-notes/library.json（临时文件 + 原子替换）。
  // 网页端：IndexedDB 单库单表。两端实现都挂在宿主装配层（src/app.ts）。
}
