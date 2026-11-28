/**
 * app.ts —— 鲸记笔记入口：把存储、编辑器、搜索、标签、回收站、同步、导出装配成单页应用。
 * DOM 结构三栏：侧栏（列表/标签/回收站）· 编辑区 · 状态栏（同步与导出动作）。
 */

import { Editor } from './editor.ts';
import { exportNote } from './export.ts';
import { SearchIndex } from './search.ts';
import { syncOnce, RemoteStore } from './sync.ts';
import { create, listActive } from './store.ts';
import { tagCounts } from './tags.ts';
import { emptyTrash, listTrashed, moveToTrash, restore } from './trash.ts';

const remote = new RemoteStore();
const search = new SearchIndex();
search.rebuild();

const editor = new Editor({
  onSaved: () => {
    search.rebuild();
    renderSidebar();
    flash('已保存');
  },
});

const listEl = document.querySelector('#list') as HTMLElement;
const titleEl = document.querySelector('#title') as HTMLInputElement;
const bodyEl = document.querySelector('#body') as HTMLTextAreaElement;
const statusEl = document.querySelector('#status') as HTMLElement;

titleEl.addEventListener('input', () => editor.input(titleEl.value, bodyEl.value));
bodyEl.addEventListener('input', () => editor.input(titleEl.value, bodyEl.value));

/** 侧栏：笔记列表 + 标签云 + 回收站入口。 */
function renderSidebar(): void {
  const tags = tagCounts()
    .slice(0, 8)
    .map((t) => `<button class="tag-chip" data-tag="${t.tag}">#${t.tag}×${t.count}</button>`)
    .join('');
  const items = listActive()
    .map((d) => `<li><button class="note-row" data-id="${d.id}">${d.title}</button></li>`)
    .join('');
  listEl.innerHTML = `<ul>${items}</ul><div class="tag-cloud">${tags}</div>`;
}

/** 打开笔记进编辑器。 */
function openNote(id: string): void {
  const doc = editor.open(id);
  if (!doc) return;
  titleEl.value = doc.title;
  bodyEl.value = doc.content;
  flash(`已打开「${doc.title}」`);
}

/** 状态栏瞬时提示（2 秒后清空）。 */
let flashTimer: ReturnType<typeof setTimeout> | null = null;
function flash(text: string): void {
  statusEl.textContent = text;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (statusEl.textContent = ''), 2000);
}

/** 全局动作（工具栏按钮）。 */
function bindActions(): void {
  document.querySelector('#new')?.addEventListener('click', () => {
    const doc = create('无标题笔记');
    search.rebuild();
    renderSidebar();
    openNote(doc.id);
  });
  document.querySelector('#search-box')?.addEventListener('input', (e) => {
    const hits = search.query((e.target as HTMLInputElement).value);
    listEl.querySelectorAll('.note-row').forEach((row) => {
      const hit = hits.find((h) => h.id === (row as HTMLElement).dataset.id);
      row.classList.toggle('hit', Boolean(hit));
      if (hit) row.innerHTML = `${hit.title}<span class="snippet">${hit.snippet}</span>`;
    });
  });
  document.querySelector('#sync')?.addEventListener('click', () => {
    const report = syncOnce(remote);
    flash(`同步完成：推送 ${report.pushed.length} · 拉取 ${report.pulled.length}`);
    renderSidebar();
  });
  document.querySelector('#export')?.addEventListener('click', () => {
    const doc = editor.doc();
    if (!doc) return;
    const text = exportNote(doc.id, 'md');
    if (text) void navigator.clipboard?.writeText(text);
    flash('已导出 Markdown 到剪贴板');
  });
  document.querySelector('#trash')?.addEventListener('click', () => {
    const doc = editor.doc();
    if (doc && moveToTrash(doc.id)) {
      titleEl.value = '';
      bodyEl.value = '';
      search.rebuild();
      renderSidebar();
      flash('已移入回收站（可恢复）');
    }
  });
  document.querySelector('#empty-trash')?.addEventListener('click', () => {
    const n = emptyTrash();
    flash(n ? `回收站已清空（${n} 篇）` : '回收站已经是空的');
  });
}

/** 回收站面板（演示页隐藏区块，测试可打开）。 */
export function renderTrashPanel(host: HTMLElement): void {
  const rows = listTrashed()
    .map((d) => `<li>${d.title} <button data-restore="${d.id}">恢复</button></li>`)
    .join('');
  host.innerHTML = `<h3>回收站</h3><ul>${rows || '<li>（空）</li>'}</ul>`;
  host.querySelectorAll('[data-restore]').forEach((btn) =>
    btn.addEventListener('click', () => {
      restore((btn as HTMLElement).dataset.restore!);
      search.rebuild();
      renderSidebar();
      renderTrashPanel(host);
    }),
  );
}

function main(): void {
  bindActions();
  renderSidebar();
  const first = listActive()[0];
  if (first) openNote(first.id);
}

main();
