/**
 * 总览页（dashboard，第 5 轮 S4）：默认首页。项目卡片网格（名称 + 图规模 stats + 最近 3 条事件，
 * 点击进对应画布）+「最近动态」（跨项目事件聚合最近 20 条）+ 波及快捷入口说明位。
 *
 * 数据全走既有契约端点：graph（已在 ProjectView 里）+ GET /api/events（K3 起，只读项目恒空）；
 * 不加内核端点。任务状态维度属 M2，这里不做。
 */
import { el } from './dom.ts';
import { iconEl } from './icons.ts';
import type { ProjectView } from './model/project.ts';
import type { ArchEvent } from './model/types.ts';
import { renderReportPanel, type ReportAggregate } from './report.ts';

/** 品牌素材（ui/public/brand/，构建时原样拷进产物根；相对路径在插件子路径 / tauri / file 协议下都可解析）。 */
export const BRAND = {
  portrait: './brand/whalechan-standard-character-portrait.webp',
  cheerful: './brand/whale-cheerful.webp',
  serious: './brand/whale-serious.webp',
  shy: './brand/whale-shy.webp',
} as const;

export interface DashEvent {
  project: string;
  projectName: string;
  color: number;
  at: string;
  kind: string;
  actor: string;
  sum: string;
}

export interface DashProjectInput {
  id: string;
  name: string;
  color: number;
  mode: ProjectView['mode'];
  stats: { features: number; files: number; edges: number };
  /** 功能总数（未过滤口径）：按人过滤时 stats 是过滤后数字，卡上用「N/总数」表达部分视图。 */
  featureTotal?: number;
  /** 该项目功能的全部归属人（去重保序，无主不产生选项；M2 第 10 轮 D15）。 */
  owners: string[];
  /** 项目仓未提交条目数（D20，M2 第 5 轮·后半；graph.uncommitted；null = 非 git 仓）。 */
  uncommitted: number | null;
  events: ArchEvent[];
}

/** 事件条目显示时刻：RFC 3339 → `MM-DD HH:MM`（本地字段直取，不再做时区换算——内核与用户同机）。 */
export function eventTime(at: string): string {
  // `2026-11-10T22:00:05+08:00` → `11-10 22:00`
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at);
  return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : at;
}

const KIND_NAMES: Record<string, string> = {
  scan: '扫描',
  feature: '功能',
  layout: '布局',
  source: '来源',
  reanchor: '布局修复',
  struct: '结构',
  workspace: '工作区',
  task: '任务',
  pit: '坑',
  memory: '记忆',
  inbox: '收件箱',
  check: '体检',
};

export function kindName(kind: string): string {
  return KIND_NAMES[kind] ?? kind;
}

/**
 * 跨项目事件聚合：按 `at` 降序取最近 limit 条（默认 20）。同 `at` 时按输入顺序稳定排序
 * （先给的项目在前——与项目胶囊同序，用户可预期）。
 */
export function latestEvents(perProject: { project: string; name: string; color: number; events: ArchEvent[] }[], limit = 20): DashEvent[] {
  const merged: DashEvent[] = [];
  for (const { project, name, color, events } of perProject) {
    for (const e of events) {
      merged.push({ project, projectName: name, color, at: e.at, kind: e.kind, actor: e.actor, sum: e.sum });
    }
  }
  const idx = new Map(merged.map((e, i) => [e, i]));
  merged.sort((a, b) => (a.at === b.at ? idx.get(a)! - idx.get(b)! : a.at < b.at ? 1 : -1));
  return merged.slice(0, limit);
}

export interface DashboardDeps {
  projects: DashProjectInput[];
  /** 每项目最近事件（events.jsonl 顺序，旧 → 新；渲染前先做跨项目聚合）。 */
  events: Map<string, ArchEvent[]>;
  /** 事件仍在装载（首屏先出项目卡，动态列随后填充）。 */
  loading?: boolean;
  /** 激活项目的「待分诊 N」计数（候选 + tri<2 任务，GET /api/inbox 的 count 求和；M2 第 4 轮）。 */
  inboxTotal: number;
  /** 按人过滤当前值（'' = 不过滤；M2 第 10 轮 D15）。 */
  ownerFilter: string;
  onOpenProject(id: string): void;
  onOpenCanvas(): void;
  onOpenInbox(): void;
  /** 巡视（M3 R5c D28）：四件聚合结果（null = 还没现算）+ 盘点时刻/进行中 + 参与项目数 + 手动刷新。 */
  report: ReportAggregate | null;
  reportAt: string | null;
  reportLoading: boolean;
  reportScope: number;
  onRefreshReport(): void;
  /** 项目卡「按人过滤」下拉改动（'' = 清除过滤，恢复全量）。 */
  onOwnerFilter(value: string): void;
  /** 空态「打开项目」按钮（F8 门面批第二项）：走统一打开链路（桌面壳原生文件夹选择器 /
   *  web 壳手输路径弹窗由 app 内运行时探测分流）。 */
  onOpenProjectFolder(): void;
  /** 空态主 CTA「打开演示项目」（P7 首次动线）：一键打开仓内 demo/whale-notes 种子仓。
   *  路径解析在 app 侧（?demoProject= 或壳注入的 window.__spyhopDemoProject）；两边都没接时
   *  app 给白话提示，本组件只管出按钮。 */
  onOpenDemoProject(): void;
}

/**
 * 按人过滤后的项目卡统计（M2 第 10 轮 D15，纯视图推导，不动数据）：features = 该归属人的功能数；
 * files = 这些功能声明文件的并集；edges = 两端文件都在该并集内的引用边（import/mod）。
 * 清除过滤时走既有 graphStats 全量口径（调用方负责）。
 */
export function ownerStats(
  features: { owner?: string; files: string[] }[],
  edges: { from: string; to: string }[],
  owner: string,
): { features: number; files: number; edges: number } {
  const feats = features.filter((f) => f.owner === owner);
  const files = new Set<string>();
  for (const f of feats) {
    for (const file of new Set(f.files)) files.add(file);
  }
  let edgeCount = 0;
  for (const e of edges) {
    if (!e.from.startsWith('file:') || !e.to.startsWith('file:')) continue;
    if (files.has(e.from.slice('file:'.length)) && files.has(e.to.slice('file:'.length))) edgeCount += 1;
  }
  return { features: feats.length, files: files.size, edges: edgeCount };
}

/** 项目卡里的最近事件行（最多 3 条，最新在上）。 */
function projectEventRows(doc: Document, input: DashProjectInput): HTMLElement {
  const wrap = el(doc, 'div', 'am-dcard-evs');
  const events = [...input.events].reverse().slice(0, 3);
  if (!events.length) {
    wrap.append(el(doc, 'span', 'am-dcard-ev empty', input.mode === 'initialized' ? '暂无记录' : '只读打开 · 无事件流'));
    return wrap;
  }
  for (const e of events) {
    const row = el(doc, 'span', 'am-dcard-ev');
    row.append(el(doc, 'b', '', kindName(e.kind)), doc.createTextNode(` ${e.sum}`));
    row.title = `${eventTime(e.at)} · ${e.sum}`;
    wrap.append(row);
  }
  return wrap;
}

/** 渲染总览页到 host（每次全量重建：数据量小、状态简单）。 */
export function renderDashboard(host: HTMLElement, deps: DashboardDeps): void {
  const doc = host.ownerDocument;
  const root = el(doc, 'div', 'am-dash');
  const head = el(doc, 'header', 'am-dash-head');
  const mascot = el(doc, 'img', 'am-dash-mascot');
  mascot.src = BRAND.cheerful;
  mascot.alt = '';
  mascot.draggable = false;
  const headline = el(doc, 'div', 'am-dash-headline');
  headline.append(el(doc, 'h1', '', '鲸瞰工作台'));
  headline.append(el(doc, 'p', '', '把仓库画成一张图：功能、文件，与改动会波及谁。'));
  head.append(mascot, headline);
  root.append(head);

  if (!deps.projects.length) {
    // 空状态（未开项目）：立绘点缀 + 引导（P7 首次动线：主 CTA 打开演示项目，次按钮打开自己的文件夹）。
    const emptyCard = el(doc, 'div', 'am-dash-empty');
    const img = el(doc, 'img', 'am-dash-empty-mascot');
    img.src = BRAND.portrait;
    img.alt = '';
    img.draggable = false;
    const body = el(doc, 'div', 'am-dash-empty-body');
    body.append(el(doc, 'b', '', '尚未打开项目'));
    body.append(el(doc, 'p', '',
      '先点「打开演示项目」看一个现成小应用被画成图；也可以打开项目文件夹，选择你自己的仓库——'
      + '只读打开不会写入该目录，之后可以在这里建立项目档案。'));
    // 两个入口并排：主 CTA 一键打开仓内演示项目（路径由壳/URL 注入）；次按钮走统一打开链路
    // （桌面壳原生文件夹选择器、web 壳手输路径弹窗，分流在 app 统一链路里做）。
    const btnRow = el(doc, 'div', 'am-dash-empty-btns');
    const demoBtn = el(doc, 'button', 'am-btn pri');
    demoBtn.type = 'button';
    demoBtn.dataset.role = 'dash-open-demo';
    demoBtn.append(iconEl(doc, 'canvas'), doc.createTextNode('打开演示项目'));
    demoBtn.addEventListener('click', () => deps.onOpenDemoProject());
    const openBtn = el(doc, 'button', 'am-btn');
    openBtn.type = 'button';
    openBtn.dataset.role = 'dash-open-folder';
    openBtn.append(iconEl(doc, 'folder'), doc.createTextNode('打开我的项目文件夹'));
    openBtn.addEventListener('click', () => deps.onOpenProjectFolder());
    btnRow.append(demoBtn, openBtn);
    body.append(btnRow);
    body.append(el(doc, 'p', 'am-dash-empty-sub', '也可以从命令行带 ?project= 路径直达画布。'));
    emptyCard.append(img, body);
    root.append(emptyCard);
    host.replaceChildren(root);
    return;
  }

  const grid = el(doc, 'div', 'am-dash-grid');
  const main = el(doc, 'section', 'am-dash-main');
  main.append(el(doc, 'h2', 'am-dash-h', `项目（${deps.projects.length}）`));
  const cards = el(doc, 'div', 'am-dash-cards');
  for (const p of deps.projects) {
    const card = el(doc, 'button', 'am-dcard');
    card.type = 'button';
    card.dataset.project = p.id;
    card.title = `${p.id}（${p.mode === 'initialized' ? '已初始化' : '只读'}）`;
    const top = el(doc, 'span', 'am-dcard-top');
    const dot = el(doc, 'span', 'am-pdot');
    dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
    top.append(dot, el(doc, 'span', 'am-dcard-name', p.name));
    const mode = el(doc, 'em', p.mode === 'initialized' ? 'am-dcard-mode ok' : 'am-dcard-mode', p.mode === 'initialized' ? '已初始化' : '只读');
    top.append(mode);
    // 按人过滤（M2 第 10 轮 D15）：过滤时 stats 是该归属人的数字，用「N/总数」表达部分视图。
    const statText = deps.ownerFilter
      ? `功能 ${p.stats.features}/${p.featureTotal ?? p.stats.features} · 文件 ${p.stats.files} · 连线 ${p.stats.edges}`
      : `功能 ${p.stats.features} · 文件 ${p.stats.files} · 连线 ${p.stats.edges}`;
    const statline = el(doc, 'span', 'am-dcard-stats', statText);
    statline.title = deps.ownerFilter
      ? `按人过滤「${deps.ownerFilter}」：只统计归属该人的功能（文件数 = 这些功能包含的文件，连线数 = 它们之间的引用）。选「全部功能」恢复全量。`
      : `功能 ${p.stats.features} · 文件 ${p.stats.files} · 连线（引用） ${p.stats.edges}`;
    card.append(top, statline, projectEventRows(doc, p));
    // 「有 N 项未提交」（D20，M2 第 5 轮·后半）：工作区有改动且还没 git 提交时提示。
    if (typeof p.uncommitted === 'number' && p.uncommitted > 0) {
      const unc = el(doc, 'span', 'am-dcard-unc', `有 ${p.uncommitted} 项未提交`);
      unc.dataset.role = 'dash-uncommitted';
      unc.title = '项目内未提交的改动总数（含打开项目前已有的改动，不全是本工具写入）；本工具不会自动执行提交。';
      card.append(unc);
    }
    card.addEventListener('click', () => deps.onOpenProject(p.id));
    // 归属下拉是卡按钮的兄弟节点（按钮内不能放可交互控件），同占一格；只改视图渲染，
    // 不删数据、不写盘、不参与协议（D15）。清除过滤 = 选「全部功能」。
    const wrap = el(doc, 'div', 'am-dcardwrap');
    wrap.append(card);
    if (p.owners.length) {
      const own = el(doc, 'label', 'am-dcard-own');
      own.append(doc.createTextNode('按人过滤'));
      const sel = el(doc, 'select', 'am-dsort am-dcard-ownsel') as HTMLSelectElement;
      sel.dataset.role = 'dash-owner-filter';
      sel.dataset.project = p.id;
      const all = doc.createElement('option');
      all.value = '';
      all.textContent = '全部功能';
      sel.append(all);
      for (const name of p.owners) {
        const o = doc.createElement('option');
        o.value = name;
        o.textContent = name;
        sel.append(o);
      }
      if (deps.ownerFilter && !p.owners.includes(deps.ownerFilter)) {
        // 全局过滤值在本项目没有功能时也保留选项：卡上 stats 显示 0/N，用户能看出数字为什么变小。
        const o = doc.createElement('option');
        o.value = deps.ownerFilter;
        o.textContent = deps.ownerFilter;
        sel.append(o);
      }
      sel.value = deps.ownerFilter;
      sel.title = '只看归属这个人的功能：同时作用于本卡的数字与画布；选「全部功能」清除过滤。';
      sel.addEventListener('change', () => deps.onOwnerFilter(sel.value));
      own.append(sel);
      wrap.append(own);
    }
    cards.append(wrap);
  }
  main.append(cards);
  grid.append(main);

  const side = el(doc, 'aside', 'am-dash-side');
  side.append(el(doc, 'h2', 'am-dash-h', '最近动态'));
  const feed = el(doc, 'ol', 'am-dash-feed');
  feed.dataset.role = 'dash-feed';
  const all = latestEvents(
    deps.projects.map((p) => ({ project: p.id, name: p.name, color: p.color, events: deps.events.get(p.id) ?? [] })),
    20,
  );
  if (!all.length) {
    const li = el(doc, 'li', 'am-dash-feed-empty', deps.loading ? '正在读取动态…' : '暂无动态：打开项目后的扫描、保存布局等操作会记录在这里。');
    feed.append(li);
  }
  for (const e of all) {
    const li = el(doc, 'li', 'am-dash-feeditem');
    li.dataset.project = e.project;
    const dot = el(doc, 'span', 'am-pdot');
    dot.style.setProperty('--am-pc', `var(--am-p${e.color})`);
    const body = el(doc, 'div', 'am-dash-feedbody');
    const line1 = el(doc, 'p', 'am-dash-feedsum', e.sum);
    const meta = el(doc, 'p', 'am-dash-feedmeta');
    meta.append(
      el(doc, 'span', '', e.projectName),
      el(doc, 'span', 'am-dash-feedkind', kindName(e.kind)),
      el(doc, 'span', '', eventTime(e.at)),
    );
    body.append(line1, meta);
    li.append(dot, body);
    li.title = `${e.projectName} · ${e.actor} · ${e.at}`;
    feed.append(li);
  }
  side.append(feed);
  // 待分诊入口（M2 第 4 轮）：收件箱计数进总览页——有事项给数字与引导，空态给健康文案。
  const triTip = el(doc, 'div', 'am-dash-tip');
  triTip.dataset.role = 'dash-inbox';
  const triHead = el(doc, 'p', 'am-dash-tip-h');
  triHead.append(iconEl(doc, 'inbox'), el(doc, 'b', '', `待分诊 ${deps.inboxTotal}`));
  triTip.append(triHead);
  triTip.append(el(doc, 'p', '',
    deps.inboxTotal > 0
      ? '收件箱有候选与待分诊任务，可采纳、修改后采纳或忽略。'
      : '收件箱为空；有新情况时会出现提示。'));
  const goInbox = el(doc, 'button', 'am-btn pri');
  goInbox.type = 'button';
  goInbox.append(doc.createTextNode('打开收件箱'));
  goInbox.addEventListener('click', () => deps.onOpenInbox());
  triTip.append(goInbox);
  side.append(triTip);
  // 巡视卡（M3 R5c D28，定稿表 #8）：打开现算 + 手动「重新盘点」——面板主体与时间线页
  // 侧栏入口共用 renderReportPanel（两处可见、一份渲染）。独立类名（不用 am-dash-tip）
  // 保持既有说明位计数断言稳定。
  const repCard = el(doc, 'section', 'am-dash-report');
  repCard.dataset.role = 'dash-report';
  const repHead = el(doc, 'p', 'am-dash-tip-h');
  repHead.append(iconEl(doc, 'overview'), el(doc, 'b', '', '巡视'));
  repCard.append(repHead);
  const nameById = new Map(deps.projects.map((p) => [p.id, p.name]));
  repCard.append(renderReportPanel(doc, {
    report: deps.report,
    loading: deps.reportLoading,
    at: deps.reportAt,
    scope: deps.reportScope,
    nameOf: (id) => nameById.get(id) ?? id,
    onRefresh: () => deps.onRefreshReport(),
  }));
  side.append(repCard);
  const tip = el(doc, 'div', 'am-dash-tip');
  const tipHead = el(doc, 'p', 'am-dash-tip-h');
  tipHead.append(iconEl(doc, 'inbox'), el(doc, 'b', '', '改动影响'));
  tip.append(tipHead);
  tip.append(el(doc, 'p', '', '在画布点一张功能或文件卡，画布会高亮受它影响的卡——直接或间接引用它的文件与功能，并在顶部显示「影响 N 功能 · N 文件 · 最深 N 层」。'));
  const open = el(doc, 'button', 'am-btn pri');
  open.type = 'button';
  open.append(doc.createTextNode('打开画布'));
  open.addEventListener('click', () => deps.onOpenCanvas());
  tip.append(open);
  side.append(tip);
  grid.append(side);
  root.append(grid);
  host.replaceChildren(root);
}
