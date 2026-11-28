/**
 * 任务库页的纯函数（M2 第 2 轮，对照原型 v0.6 :661/:1638-1670）：
 * 五态分诊与执行阶段白名单、看板分列、任务卡聚合；M3 R3a 增派单流转的证据清单解析与
 * 提交反馈文案（D31）；M3 R3b 增风险角标文案（D25，新词定稿表 #10）。内核协议字段见
 * docs/api-contract.md §task。
 */

import type { TaskRisk } from './model/types.ts';

export type { TaskRisk };

/** 分诊五态（PLAN §11.0 M2-2 定稿，原型 TRI 同款；顺序即白名单顺序）。 */
export const TRI_NAMES = ['待分诊', '等信息', '可派发', '需人工', '不修'] as const;
export type Tri = (typeof TRI_NAMES)[number];
export const TRI_DEFAULT: Tri = '待分诊';

/** 执行阶段（PLAN §4.6 `stage` 注释定稿 + M3 R1b（D24）增「待验收」一个值——加值不改名，
 *  「待验收」= 证据清单被引擎复跑全过、等人复核（M3 R3a 派单流转）。 */
export const STAGE_NAMES = ['未开工', '设计中', '实现中', '待验收', '验证中', '已归档'] as const;
export type Stage = (typeof STAGE_NAMES)[number];
export const STAGE_DEFAULT: Stage = '未开工';
/** 归档前的最后一个执行阶段（归档 = 流转到「已归档」）。 */
export const LAST_WORK_STAGE: Stage = '验证中';

/** 引擎契约的任务形状（GET /api/tasks 的条目）。 */
export interface TaskItem {
  id: string;
  title: string;
  type: string;
  stage: string;
  tri: string;
  planned: string[];
  actual: string[];
  files: string[];
  agent: string;
  docs: string[];
  covers?: string[];
  /** 完工证据最终清单（D31：单行 JSON 字符串列表，submit 复跑全过落档）。 */
  evidence?: string[];
  /** 风险三计数（D25：引擎现算只读派生视图；缺省 = 引擎未提供）。 */
  risk?: TaskRisk;
  body: string;
}

/** 缺字段按协议缺省兜底（手编文件缺 tri/stage/agent 时显示一致）。 */
export function taskOf(t: Partial<TaskItem>): TaskItem {
  return {
    id: t.id ?? '',
    title: t.title ?? '',
    type: t.type ?? '',
    stage: STAGE_NAMES.includes(t.stage as Stage) ? (t.stage as Stage) : STAGE_DEFAULT,
    tri: TRI_NAMES.includes(t.tri as Tri) ? (t.tri as Tri) : TRI_DEFAULT,
    planned: t.planned ?? [],
    actual: t.actual ?? [],
    files: t.files ?? [],
    agent: t.agent?.trim() ? t.agent : '待派发',
    docs: t.docs ?? [],
    ...(t.covers ? { covers: t.covers } : {}),
    ...(t.evidence ? { evidence: t.evidence } : {}),
    ...(t.risk ? { risk: t.risk } : {}),
    body: t.body ?? '',
  };
}

/** 看板四列（原型 :1652-1656 口径）：分诊队列 / 可派发 / 进行中 / 已归档。
 *  「待验收」进「进行中」列（活干完了等人复核，尚未归档）。 */
export interface KanbanColumn {
  key: 'triage' | 'ready' | 'active' | 'archived';
  name: string;
  tasks: TaskItem[];
}

/** 分诊为「不修」且尚未归档的任务不进看板列（原型同口径）；计数另报，页头白话说明。 */
export function kanbanReduce(tasks: TaskItem[]): { columns: KanbanColumn[]; skipped: number } {
  const col = (key: KanbanColumn['key'], name: string): KanbanColumn => ({ key, name, tasks: [] });
  const cols: Record<KanbanColumn['key'], KanbanColumn> = {
    triage: col('triage', '分诊队列'),
    ready: col('ready', '可派发'),
    active: col('active', '进行中'),
    archived: col('archived', '已归档'),
  };
  let skipped = 0;
  for (const raw of tasks) {
    const t = taskOf(raw);
    const archived = t.stage === '已归档';
    const working = t.stage === '设计中' || t.stage === '实现中' || t.stage === '待验收' || t.stage === '验证中';
    if (archived) cols.archived.tasks.push(t);
    else if (working) cols.active.tasks.push(t);
    else if (t.tri === '可派发') cols.ready.tasks.push(t);
    else if (t.tri === '不修') skipped += 1;
    else cols.triage.tasks.push(t);
  }
  return { columns: [cols.triage, cols.ready, cols.active, cols.archived], skipped };
}

/** 可领取（M3 R3a D24 状态机前置）：分诊「可派发」且还没有经办人。 */
export function claimable(t: TaskItem): boolean {
  return t.tri === '可派发' && (!t.agent.trim() || t.agent === '待派发');
}

/** 可提交完工证据（D24 前置）：「实现中」阶段（领取后才谈得上完工）。 */
export function submittable(t: TaskItem): boolean {
  return t.stage === '实现中';
}

/** 风险角标正文（M3 R3b D25 定稿句式）：「动 N 文件 · N 坑 · N 文档过期」；
 *  无 risk（老内核未提供）→ 空串（呈现面据此不渲染角标）。 */
export function riskBadgeText(r: TaskRisk | undefined): string {
  if (!r) return '';
  return `动 ${r.files} 文件 · ${r.pits} 坑 · ${r.stale_docs} 文档过期`;
}

/** 风险角标悬停白话（新词定稿表 #10 原文，数字随任务代入）：口径随句说清——
 *  按挂载文件估算 + 无体检基线的功能不计数（D25「按 0 计入」的用户面说法）。 */
export function riskBadgeTitle(r: TaskRisk | undefined): string {
  if (!r) return '';
  return `按挂载文件估算：可能动 ${r.files} 个文件、路上有 ${r.pits} 个未修坑、`
    + `${r.stale_docs} 篇相关文档过期；无体检基线的功能不计数`;
}

/** 证据清单单条（D31 三字段：cmd 命令原文 / exit 申报退出码 / note 运行记录引用）。 */
export interface EvidenceRow {
  cmd: string;
  exit: number;
  note: string;
}

/** 证据清单纯文本解析（与 skill 同一格式口径，D31 严格清单）：`cmd:`/`exit:`/`note:`
 *  三行一组、空行分隔条目、# 注释；字段缺/重复/exit 非整数/条目不完整 → 人话错误（带行号）。 */
export function parseEvidenceList(text: string): { rows: EvidenceRow[] } | { error: string } {
  const rows: EvidenceRow[] = [];
  let cur: Partial<EvidenceRow> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    const key = (idx < 0 ? line : line.slice(0, idx)).trim();
    if (idx < 0 || !['cmd', 'exit', 'note'].includes(key)) {
      return { error: `第 ${i + 1} 行看不懂：每行是 cmd:/exit:/note: 开头的「字段: 值」，空行分隔条目` };
    }
    if (key in cur) return { error: `第 ${i + 1} 行重复字段 ${key}：一条证据只给一次` };
    const value = (idx < 0 ? '' : line.slice(idx + 1)).trim();
    if (key === 'exit') {
      if (!/^-?\d+$/.test(value)) return { error: `第 ${i + 1} 行 exit 不是整数：${value || '（空）'}` };
      cur.exit = Number(value);
    } else if (key === 'cmd') {
      cur.cmd = value;
    } else {
      cur.note = value;
    }
    if (cur.cmd !== undefined && cur.exit !== undefined && cur.note !== undefined) {
      if (!cur.cmd || !cur.note) {
        return { error: `第 ${i + 1} 条缺 cmd 或 note——note 是命令输出引用（会话日志/终端留档位置），没有引用的声明行引擎不受理` };
      }
      rows.push({ cmd: cur.cmd, exit: cur.exit, note: cur.note });
      cur = {};
    }
  }
  if (cur.cmd !== undefined || cur.exit !== undefined || cur.note !== undefined) {
    return { error: '最后一条证据不完整：每条都要 cmd/exit/note 三字段' };
  }
  if (!rows.length) return { error: '清单里没有条目：至少一条（cmd/exit/note 三行一组）' };
  return { rows };
}

/** 证据落档条目（D31 evidence 列表项：单行 JSON，键序 cmd/exit/at/ref/note）。 */
export interface EvidenceRecord {
  cmd: string;
  exit: number | null;
  at: string;
  ref: string;
  note: string;
}

/** 落档清单解析（呈现面容忍坏条目——手编字符串如实标注，不静默丢）。 */
export function parseEvidenceRecord(raw: string): EvidenceRecord | null {
  try {
    const v = JSON.parse(raw) as Partial<EvidenceRecord>;
    if (v && typeof v.cmd === 'string' && typeof v.at === 'string' && typeof v.ref === 'string') {
      return {
        cmd: v.cmd,
        exit: typeof v.exit === 'number' ? v.exit : null,
        at: v.at,
        ref: v.ref,
        note: typeof v.note === 'string' ? v.note : '',
      };
    }
  } catch {
    // 非 JSON（手编坏条目）→ null，呈现面如实标注
  }
  return null;
}

/** 提交反馈单行文案（[通过]/[失败]/[超时] + 申报/复跑对照（不一致标注以引擎为准）+ 引用）。 */
export function evidenceResultLine(r: {
  ok: boolean; timeout: boolean; cmd: string; ref: string; note: string;
  declared_exit: number; exit: number | null; mismatch: boolean;
}): string {
  const mark = r.ok ? '[通过]' : r.timeout ? '[超时]' : '[失败]';
  let exits = `申报 ${r.declared_exit} / 复跑 ${r.exit ?? '无'}`;
  if (r.mismatch) exits += '（申报与复跑不一致，以引擎为准）';
  return `${mark} ${r.cmd}（${r.ref}）${exits}；运行记录引用：${r.note}`;
}

/** 提交总结论（反收据口径：结论只转述引擎判定，工具不替引擎下结论）。 */
export function submitVerdict(accepted: boolean, results: { ok: boolean }[]): string {
  if (accepted) return '全部通过，任务进入「待验收」，等待复核';
  const ok = results.filter((r) => r.ok).length;
  return `${ok} 条通过、${results.length - ok} 条未通过，任务保留在「实现中」，修复后重新提交`;
}

/** 任务卡上的功能引用清单（计划 + 实际去重，实际在前——详情面板「实际改动」优先展示）。 */
export function touchedFeatures(t: TaskItem): string[] {
  const out: string[] = [];
  for (const f of [...t.actual, ...t.planned]) {
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** covers 成员拆解（M3 R4，D32）：`<功能id>:<验收条目id>`（如 F1:A2）——与内核写端点同一
 *  格式口径（非空、恰含一个 `:`、两段各自非空）；违反即手编坏条目 → null，呈现面如实标注
 *  不静默丢（人手直编绕过端点的形态，读取只容忍不改写）。 */
export function parseCover(raw: string): { feature: string; acceptance: string } | null {
  const parts = raw.split(':');
  if (parts.length !== 2) return null;
  const feature = (parts[0] ?? '').trim();
  const acceptance = (parts[1] ?? '').trim();
  if (!feature || !acceptance) return null;
  return { feature, acceptance };
}

/** 事件流里的任务最近一条（详情面板「最近记录」；引擎事件 refs.task = id）。 */
export interface TaskEventRef {
  at: string;
  kind: string;
  sum: string;
  refs?: Record<string, unknown>;
}

export function lastTaskEvent(events: TaskEventRef[], id: string): TaskEventRef | null {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].refs?.task === id) return events[i];
  }
  return null;
}
