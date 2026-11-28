/**
 * tags.ts —— 标签模块：归一、倒排索引、建议。
 * 归一口径：去 #、转小写、去首尾空白；同一篇内去重。单篇上限 20（记忆 m3 的约束口径）。
 */
import { loadNotes, type Note } from './store';

export const MAX_TAGS_PER_NOTE = 20;

/** 标签归一：`#旅行`、`旅行`、`旅行 ` 是同一个标签。 */
export function normalizeTags(raw: string[]): string[] {
  const seen = new Set<string>();
  for (const item of raw) {
    const t = item.replace(/^#/, '').trim().toLowerCase();
    if (t) seen.add(t);
  }
  return [...seen];
}

/** 从一篇笔记提取 hashtag（标题 + 正文）。 */
function hashtagsOf(note: Note): string[] {
  return [...note.title.split(/\s+/), ...note.content.split(/\s+/)].filter((w) => w.startsWith('#'));
}

/** 全库标签倒排：标签 → 笔记 id 列表（loadNotes 只含未删除笔记）。 */
export function tagIndex(): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const note of loadNotes()) {
    for (const t of normalizeTags(hashtagsOf(note))) {
      const ids = index.get(t) ?? [];
      ids.push(note.id);
      index.set(t, ids);
    }
  }
  return index;
}

/** 按标签过滤笔记（标签页与搜索的 tag: 前缀共用）。 */
export function byTag(tag: string): Note[] {
  const [key] = normalizeTags([tag]);
  if (!key) return [];
  const ids = new Set(tagIndex().get(key) ?? []);
  return loadNotes().filter((n) => ids.has(n.id));
}

/** 正文标签建议（editor 保存时调一次）：出现 ≥2 次的 hashtag 才建议，封顶 20。 */
export function suggestTags(content: string): string[] {
  const counts = new Map<string, number>();
  for (const w of content.split(/\s+/)) {
    if (!w.startsWith('#') || w.length < 2) continue;
    const [t] = normalizeTags([w]);
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .slice(0, MAX_TAGS_PER_NOTE)
    .map(([t]) => t);
}
