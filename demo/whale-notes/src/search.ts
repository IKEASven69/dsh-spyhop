/**
 * search.ts —— 全文搜索：标题命中 3 倍权重，大小写不敏感。
 * 鲸记笔记是本地应用，千篇量级内直接线性扫（倒排化在 docs/whale-notes-overview.md 的 backlog）。
 */
import { loadNotes, type Note } from './store';
import { byTag } from './tags';

export interface Hit {
  note: Note;
  /** 命中分：标题 3 分/词，正文 1 分/词。 */
  score: number;
}

/** 搜索：词与词 AND；空查询返回空（不假装全量）。`tag:` 前缀走标签过滤。 */
export function search(query: string): Hit[] {
  const q = query.trim();
  if (!q) return [];
  if (q.startsWith('tag:')) {
    return byTag(q.slice(4)).map((note) => ({ note, score: 1 }));
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: Hit[] = [];
  for (const note of loadNotes()) {
    const title = note.title.toLowerCase();
    const body = note.content.toLowerCase();
    let score = 0;
    let matchedAll = true;
    for (const w of words) {
      const inTitle = title.includes(w);
      const inBody = body.includes(w);
      if (!inTitle && !inBody) {
        matchedAll = false;
        break;
      }
      score += (inTitle ? 3 : 0) + (inBody ? 1 : 0);
    }
    if (matchedAll) hits.push({ note, score });
  }
  return hits.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt);
}
