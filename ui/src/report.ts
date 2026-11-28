/**
 * 巡视周报视图纯函数（M3 R5c，PLAN §13.2-D28 / §13.3-R5c）：
 * - 多项目聚合：激活项目逐个 `GET /api/report`（引擎现算）后计数求和、条目拼接；
 * - 定稿表 #8 文案与四件栏目白话名（新词先对照 §13.2 定稿表——本文件是 #8 的唯一词源）；
 * - 面板渲染：总览页「巡视」卡与时间线页侧栏入口**共用同一函数**（两处可见零重复）。
 *
 * 触发口径（D28 定稿）= 打开页面现算 + 手动「重新盘点」按钮——本模块零规则判定、
 * 零定时器（刷新只由调用方的用户动作触发）；数据真假在内核 + contract（mock 为演示态）。
 */
import { el } from './dom.ts';
import type { ReportHealthSummary, ReportResult, ReportSection } from './model/types.ts';

/** 定稿表 #8 逐字：巡视面板说明句（「打开现算 + 手动刷新」口径随文案可见）。 */
export const REPORT_CARD_NOTE = '一键盘点：体检结果、过期文档、该复核的坑、停滞任务';
/** 定稿表 #8 逐字：手动刷新按钮。 */
export const REPORT_REFRESH_LABEL = '重新盘点';

/** 四件栏目白话名（前四个词与定稿表 #8 句内点名一致；键 = 响应字段名）。 */
export const REPORT_SECTIONS = [
  { key: 'health', label: '体检结果' },
  { key: 'docs', label: '过期文档' },
  { key: 'pits', label: '该复核的坑' },
  { key: 'tasks', label: '停滞任务' },
] as const;
export type ReportSectionKey = (typeof REPORT_SECTIONS)[number]['key'];

/** 聚合后的四件（多项目求和；`projects` = 参与聚合的项目数）。 */
export interface ReportAggregate {
  health: ReportHealthSummary;
  docs: ReportSection;
  pits: ReportSection;
  tasks: ReportSection;
  projects: number;
}

function emptyHealth(): ReportHealthSummary {
  return {
    pass: 0, fail: 0, stale: 0, waived: 0, no_check: 0,
    failed: [], last_pass_at: null, last_fail_at: null,
  };
}

function emptySection(): ReportSection {
  return { count: 0, recent7: 0, items: [] };
}

/** 聚合多个项目的 report 响应（计数求和、条目按输入序拼接——项目序由调用方给定，确定性）。 */
export function mergeReports(results: ReportResult[]): ReportAggregate {
  const agg: ReportAggregate = {
    health: emptyHealth(),
    docs: emptySection(),
    pits: emptySection(),
    tasks: emptySection(),
    projects: results.length,
  };
  for (const r of results) {
    const h = agg.health;
    const src = r.health;
    h.pass += src.pass;
    h.fail += src.fail;
    h.stale += src.stale;
    h.waived += src.waived;
    h.no_check += src.no_check;
    h.failed.push(...src.failed);
    // 「最近」= 跨项目取更晚的时刻（RFC 3339 解析；解析失败的不参与比较——引擎盖章恒可解析）。
    h.last_pass_at = latestAt(h.last_pass_at, src.last_pass_at);
    h.last_fail_at = latestAt(h.last_fail_at, src.last_fail_at);
    for (const key of ['docs', 'pits', 'tasks'] as const) {
      const sec = agg[key];
      sec.count += r[key].count;
      sec.recent7 += r[key].recent7;
      sec.items.push(...r[key].items);
    }
  }
  return agg;
}

function latestAt(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta)) return b;
  if (!Number.isFinite(tb)) return a;
  return tb > ta ? b : a;
}

/** 取四件之一（键为响应字段名）。 */
export function sectionOf(agg: ReportAggregate, key: ReportSectionKey): ReportSection | ReportHealthSummary {
  return key === 'health' ? agg.health : agg[key];
}

/** 体检汇总一行白话（四态 + 未配置体检；「已豁免」单列不算通过——D33）。 */
export function healthLine(h: ReportHealthSummary): string {
  return `通过 ${h.pass} · 失败 ${h.fail} · 待复检 ${h.stale} · 已豁免 ${h.waived} · 未配置体检 ${h.no_check}`;
}

/** 问题件计数摘要：现存全部 +（有现存时）最近 7 天新增两层（D28「周」的呈现）。 */
export function sectionCountText(s: ReportSection): string {
  if (s.count === 0) return '0 件';
  return `${s.count} 件 · 最近 7 天新增 ${s.recent7}`;
}

/** 四件问题总数（时间线侧栏入口摘要数字用：体检是态计数不入问题数）。 */
export function problemTotal(agg: ReportAggregate): number {
  return agg.docs.count + agg.pits.count + agg.tasks.count;
}

/** 本地时刻 `HH:MM:SS`（盘点时刻由界面本地时钟显示——响应无墙钟字段）。 */
export function clockText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export interface ReportPanelDeps {
  /** 聚合结果；null = 还没有现算结果。 */
  report: ReportAggregate | null;
  /** 正在计算（手动刷新中）。 */
  loading: boolean;
  /** 最近一次盘点时刻（本地时钟；null = 还没盘过）。 */
  at: string | null;
  /** 参与盘点的已建档项目数；0 → 空态提示（只读打开不算建档）。 */
  scope: number;
  /** 项目 id → 显示名（多项目时明细行标注来源）。 */
  nameOf(id: string): string;
  onRefresh(): void;
}

/** 明细行（四件通用）：标题 + 证据行 + 建议行；多项目时标题尾标项目名。 */
function itemRow(doc: Document, item: ReportResult['docs']['items'][number],
                nameOf: (id: string) => string, showProject: boolean): HTMLElement {
  const row = el(doc, 'div', 'am-rrow');
  row.dataset.role = 'report-item';
  row.dataset.itemid = item.id;
  const head = el(doc, 'p', 'am-rrow-t', item.title);
  if (showProject) {
    head.append(el(doc, 'span', 'am-rrow-p', ` · ${nameOf(item.project)}`));
  }
  row.append(head);
  for (const line of item.evidence) row.append(el(doc, 'p', 'am-rrow-e', line));
  if (item.suggest) row.append(el(doc, 'p', 'am-rrow-s', item.suggest));
  return row;
}

function emptyLine(doc: Document, key: ReportSectionKey): HTMLElement {
  const text = key === 'health'
    ? '暂无可盘点的项目；初始化项目档案后自动生成。'
    : key === 'docs'
      ? '无过期文档。'
      : key === 'pits'
        ? '没有需要复核的坑。'
        : '无停滞任务。';
  return el(doc, 'p', 'am-rempty', text);
}

/**
 * 面板主体：定稿表 #8 说明句 + 「重新盘点」按钮与盘点时刻 + 四件 `<details>`（逐件点开明细）。
 * 总览「巡视」卡与时间线页侧栏入口共用；展开态由 details 原生承载，重渲染后回拢。
 */
export function renderReportPanel(doc: Document, deps: ReportPanelDeps): HTMLElement {
  const panel = el(doc, 'div', 'am-rpanel');
  panel.dataset.role = 'report-panel';
  panel.append(el(doc, 'p', 'am-rnote', REPORT_CARD_NOTE));

  const bar = el(doc, 'div', 'am-rbar');
  const btn = el(doc, 'button', 'am-btn pri');
  btn.type = 'button';
  btn.dataset.role = 'report-refresh';
  btn.textContent = REPORT_REFRESH_LABEL;
  btn.disabled = deps.loading;
  btn.title = '按当前项目数据重新盘点。';
  btn.addEventListener('click', () => deps.onRefresh());
  bar.append(btn);
  const stamp = el(doc, 'span', 'am-rstamp');
  stamp.dataset.role = 'report-stamp';
  stamp.textContent = deps.at ? `盘点于 ${deps.at}` : '';
  if (deps.loading) stamp.append(el(doc, 'em', '', deps.at ? '（正在重新盘点…）' : '（正在盘点…）'));
  bar.append(stamp);
  panel.append(bar);

  if (deps.scope === 0) {
    panel.append(el(doc, 'p', 'am-rempty',
      '还没有已建档的项目：初始化项目档案后，这里会现算体检与问题盘点。'));
    return panel;
  }
  const agg = deps.report;
  if (!agg) {
    panel.append(el(doc, 'p', 'am-rempty',
      deps.loading ? '正在盘点…' : '暂无盘点结果，点「重新盘点」生成。'));
    return panel;
  }

  const showProject = agg.projects > 1;
  for (const { key, label } of REPORT_SECTIONS) {
    const det = el(doc, 'details', 'am-rsec');
    det.dataset.role = 'report-sec';
    det.dataset.sec = key;
    const sum = el(doc, 'summary', '');
    sum.append(el(doc, 'span', 'lb', label));
    const count = el(doc, 'em', 'cnt');
    count.dataset.role = 'report-count';
    count.dataset.sec = key;
    if (key === 'health') {
      const h = agg.health;
      count.textContent = `${h.pass} 过 · ${h.fail} 失败 · ${h.stale} 待复检 · ${h.waived} 已豁免`;
      sum.append(count);
      det.append(sum);
      const body = el(doc, 'div', 'am-rbody');
      body.append(el(doc, 'p', 'am-rline', healthLine(h)));
      if (h.failed.length) {
        for (const f of h.failed) {
          body.append(el(doc, 'p', 'am-rrow-t',
            `「${f.name}」（${f.id}）体检失败`));
        }
      }
      body.append(el(doc, 'p', 'am-rline',
        h.last_pass_at ? `最近一次通过：${h.last_pass_at}` : '还没有体检通过记录。'));
      body.append(el(doc, 'p', 'am-rline',
        h.last_fail_at ? `最近一次失败：${h.last_fail_at}` : '最近没有体检失败。'));
      if (h.pass + h.fail + h.stale + h.waived + h.no_check === 0) {
        body.append(emptyLine(doc, 'health'));
      }
      det.append(body);
    } else {
      const sec = agg[key];
      count.textContent = sectionCountText(sec);
      sum.append(count);
      det.append(sum);
      const body = el(doc, 'div', 'am-rbody');
      if (!sec.items.length) {
        body.append(emptyLine(doc, key));
      } else {
        for (const item of sec.items) body.append(itemRow(doc, item, deps.nameOf, showProject));
      }
      det.append(body);
    }
    panel.append(det);
  }
  return panel;
}
