/**
 * 版本管理的纯函数（M2 第 5 轮·后半，PLAN §11.10 / D17-D19）：历史批次展示、
 * 行级 diff（快照版 vs 当前）、回收站反查条目与「未提交」提示文案。
 * 数据源 = GET /api/history 与 /api/history/item（契约 §版本管理）；恢复动作走
 * POST /api/history/restore（写端点，确认弹窗在 app 层）。全部确定性、无 DOM。
 */
import type { HistoryBatch, HistoryFileEntry } from './model/types.ts';

/** 写端点名 → 白话操作名（未知 op 原样透传——操作表会随端点增加，读取容忍）。 */
const OP_LABELS: Record<string, string> = {
  'feature/create': '新建功能',
  'feature/update': '更新功能',
  'feature/delete': '删除功能',
  'layout/save': '保存布局',
  'reanchor/confirm': '应用改名并修复布局',
  'source/bind': '来源绑定',
  'workspace/save': '保存工作区',
  'workspace/delete': '删除工作区',
  'task/create': '新建任务',
  'task/update': '更新任务',
  'task/delete': '删除任务',
  'spec/create': '新建需求',
  'spec/update': '更新需求',
  'spec/delete': '删除需求',
  'pit/create': '记录坑',
  'pit/update': '更新坑',
  'pit/delete': '删除坑',
  'memory/create': '记录项目知识',
  'memory/update': '更新记忆',
  'memory/delete': '删除记忆',
  'memory/prefs': '切换记忆开关',
  'inbox/dismiss': '忽略候选',
  'history/restore': '恢复（恢复前留的底）',
};

export function opLabel(op: string): string {
  return OP_LABELS[op] ?? op;
}

/** 展示用文件名：剥掉 `.archmap/` 前缀（协议路径不示人，文案纪律）。 */
export function fileLabel(path: string): string {
  return path.replace(/^\.archmap\//, '');
}

/** 批次时刻展示（本地时区 MM-DD HH:mm:ss；解析失败回退原文）。 */
export function batchClock(at: string): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return at;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 一行 diff：same = 两版都有 / del = 只在旧版（快照）/ add = 只在新版（当前）。 */
export interface DiffRow {
  t: 'same' | 'del' | 'add';
  s: string;
}

/** diff 规模上限（行）：超出按「公共前后缀 + 中段整体替换」降级，rows.truncated = true。 */
export const DIFF_LINE_CAP = 800;

export interface DiffResult {
  rows: DiffRow[];
  /** 超出 DIFF_LINE_CAP 降级时为 true（只保证前后缀对齐，中段不做逐行对齐）。 */
  truncated: boolean;
}

/** 行级 diff（LCS；超规模降级为前后缀对齐）。输入为全文文本，末尾换行差异忽略。 */
export function diffRows(before: string, after: string): DiffResult {
  const a = before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  if (a.length > DIFF_LINE_CAP || b.length > DIFF_LINE_CAP) {
    return { rows: fallbackDiff(a, b), truncated: true };
  }
  const n = a.length;
  const m = b.length;
  // LCS 长度表（滚动行 + 回溯需要全表：n、m ≤ 800 时 64 万格，可接受）。
  const dp = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] = a[i] === b[j]
        ? dp[at(i + 1, j + 1)] + 1
        : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ t: 'same', s: a[i] });
      i++;
      j++;
    } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) {
      rows.push({ t: 'del', s: a[i] });
      i++;
    } else {
      rows.push({ t: 'add', s: b[j] });
      j++;
    }
  }
  while (i < n) rows.push({ t: 'del', s: a[i++] });
  while (j < m) rows.push({ t: 'add', s: b[j++] });
  return { rows, truncated: false };
}

/** 降级 diff：公共前后缀对齐，中段整段 del + add（不做逐行对齐）。 */
function fallbackDiff(a: string[], b: string[]): DiffRow[] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const rows: DiffRow[] = a.slice(0, p).map((x) => ({ t: 'same' as const, s: x }));
  for (const x of a.slice(p, a.length - s)) rows.push({ t: 'del', s: x });
  for (const x of b.slice(p, b.length - s)) rows.push({ t: 'add', s: x });
  for (const x of a.slice(a.length - s)) rows.push({ t: 'same' as const, s: x });
  return rows;
}

/** diff 统计（版本列表里的「+N −N」摘要）。 */
export function diffStat(before: string, after: string): { added: number; removed: number; truncated: boolean } {
  const { rows, truncated } = diffRows(before, after);
  return {
    added: rows.filter((r) => r.t === 'add').length,
    removed: rows.filter((r) => r.t === 'del').length,
    truncated,
  };
}

/** 回收站反查（D19 现算口径的 ui 侧取用）：batches 里 deleted_now = true 的文件逐条展开。 */
export interface TrashEntry {
  project: string;
  batch: HistoryBatch;
  file: HistoryFileEntry;
}

export function trashOf(project: string, batches: HistoryBatch[]): TrashEntry[] {
  const out: TrashEntry[] = [];
  for (const b of batches) {
    for (const f of b.files) {
      if (f.deleted_now) out.push({ project, batch: b, file: f });
    }
  }
  return out;
}

/** 项目列表回里历史批次含某文件（项目根相对路径）的子集（详情面板「历史」段的数据源）。 */
export function batchesFor(batches: HistoryBatch[], path: string): HistoryBatch[] {
  return batches.filter((b) => b.files.some((f) => f.path === path));
}

/** 「未提交」合计（D20）：给出各项目 graph.uncommitted（null = 非 git），全 null → null。 */
export function sumUncommitted(values: (number | null | undefined)[]): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return nums.length ? nums.reduce((x, y) => x + y, 0) : null;
}
