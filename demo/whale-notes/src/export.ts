/**
 * export.ts —— 导出：把笔记打包成 Markdown 或 HTML 下载。
 * 标签转成 front-matter（md）或 meta 行（html），标题兜底「无标题笔记」。
 */

import { get, type NoteDoc } from './store.ts';
import { tagsOf } from './tags.ts';

export type ExportFormat = 'md' | 'html';

/** 单篇 → Markdown 文本（front-matter 带 id 与标签）。 */
export function toMarkdown(doc: NoteDoc): string {
  const tags = tagsOf(doc);
  const lines = [
    '---',
    `id: ${doc.id}`,
    `title: ${doc.title}`,
    `updated: ${new Date(doc.updatedAt).toISOString()}`,
    ...(tags.length ? [`tags: [${tags.join(', ')}]`] : []),
    '---',
    '',
    doc.content,
  ];
  return lines.join('\n');
}

/** 单篇 → HTML 片段（标题 + 标签行 + 段落）。 */
export function toHtml(doc: NoteDoc): string {
  const tags = tagsOf(doc).map((t) => `<span class="tag">#${escape(t)}</span>`).join(' ');
  const body = doc.content
    .split(/\n{2,}/)
    .map((para) => `<p>${escape(para).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  return [
    `<article data-note-id="${escape(doc.id)}">`,
    `  <h2>${escape(doc.title)}</h2>`,
    ...(tags ? [`  <p class="tags">${tags}</p>`] : []),
    body,
    '</article>',
  ].join('\n');
}

/** 导出一篇为下载用字符串；回收站里的笔记拒绝导出。 */
export function exportNote(id: string, format: ExportFormat): string | null {
  const doc = get(id);
  if (!doc) return null;
  return format === 'md' ? toMarkdown(doc) : toHtml(doc);
}

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
