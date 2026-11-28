/**
 * editor.ts —— 编辑器模块：打开/键入/自动保存。
 * 自动保存 800ms 防抖（坑：立即写盘在连续输入时把持久化层打满——见 .archmap/pits 的教训口径）。
 */
import { getNote, updateNote, type Note } from './store';
import { normalizeTags, suggestTags } from './tags';

export const AUTOSAVE_DELAY_MS = 800;

export interface EditorState {
  noteId: string | null;
  dirty: boolean;
  lastSavedAt: number | null;
}

/** 当前编辑态（单开编辑器：鲸记笔记的窗口模型是一篇笔记一个面板）。 */
export const state: EditorState = { noteId: null, dirty: false, lastSavedAt: null };

let timer: ReturnType<typeof setTimeout> | null = null;

/** 打开一篇笔记进编辑器；找不到（或已在回收站）返回 false。 */
export function open(id: string): boolean {
  const note = getNote(id);
  if (!note || note.deletedAt !== null) return false;
  state.noteId = id;
  state.dirty = false;
  return true;
}

/** 键入回调：标记脏并排一次防抖保存。 */
export function onInput(title: string, content: string): void {
  if (!state.noteId) return;
  state.dirty = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => save(title, content), AUTOSAVE_DELAY_MS);
}

/** 立即保存（防抖到期或用户 Ctrl+S）。保存同时按正文刷新标签建议。 */
export function save(title: string, content: string): Note | null {
  if (!state.noteId) return null;
  const saved = updateNote(state.noteId, { title, content });
  if (saved) {
    state.dirty = false;
    state.lastSavedAt = saved.updatedAt;
    // 标签建议只基于正文前 500 字（长文不整篇扫——全文检索是搜索模块的职责）。
    suggestTags(saved.content.slice(0, 500));
  }
  return saved;
}

/** 关闭编辑器；有未保存改动返回 false，由调用方先确认。 */
export function close(): boolean {
  if (state.dirty) return false;
  state.noteId = null;
  if (timer) clearTimeout(timer);
  timer = null;
  return true;
}

/** 当前笔记的标签（归一后）——标签侧栏直接消费。 */
export function tagsOfCurrent(): string[] {
  const note = state.noteId ? getNote(state.noteId) : null;
  return note ? normalizeTags(extractHashtags(note.content)) : [];
}

/** 极简正文 hashtag 提取：#开头 直到空白（归一口径在 tags.ts）。 */
export function extractHashtags(content: string): string[] {
  return content.split(/\s+/).filter((w) => w.startsWith('#') && w.length > 1);
}
