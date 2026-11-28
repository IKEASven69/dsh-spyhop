/**
 * trash.ts —— 回收站：软删、恢复、彻底清空。
 * 删除永远先软删（可反悔），彻底清除是显式的第二动作。
 */

import { get, listActive, loadAll, saveAll, setDeleted, type NoteDoc } from './store.ts';

/** 回收站里的文档，按删除时刻（updatedAt）降序。 */
export function listTrashed(): NoteDoc[] {
  return loadAll()
    .filter((d) => d.deleted)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 软删一篇笔记；返回 false = 不存在或已在回收站。 */
export function moveToTrash(id: string): boolean {
  return setDeleted(id, true);
}

/** 从回收站恢复；返回 false = 不存在或不在回收站。 */
export function restore(id: string): boolean {
  return setDeleted(id, false);
}

/** 彻底删除一篇（回收站内才允许）；返回是否真删了。 */
export function purge(id: string): boolean {
  if (!get(id)?.deleted && !listTrashed().some((d) => d.id === id)) return false;
  const docs = loadAll().filter((d) => d.id !== id);
  saveAll(docs);
  return true;
}

/** 清空回收站（返回清掉的数量）。 */
export function emptyTrash(): number {
  const trashed = listTrashed();
  saveAll(loadAll().filter((d) => !d.deleted));
  return trashed.length;
}
