/**
 * ledger.ts —— 功能节点的四本账拼装（0.1.0 P5 账本挂节点切片，需求正典 F2「账本挂功能节点：
 * 点功能→出任务/文档/坑」+ N4 决策记忆）：把已记在各账本页面（任务库/文档库/坑库/记忆页）的
 * 条目按「归属这个功能」拉到功能详情抽屉里，账已记、不再躺左侧页面。纯现算零协议零新端点
 * ——全部输入是四个既有只读列表缓存（GET /api/tasks / /api/docs / /api/pits / /api/memory）。
 *
 * 关联口径（与区域图 minigraph / 坑库归属桶同一套，不造第二套语义）：
 * - 任务书：planned/actual 影响该功能（区域图 relatedTasks 同口径）∪ covers 覆盖该功能的
 *   验收条目（`<fid>:<aid>` 前缀，D32 covers 语义）——行上如实标注来源（计划/实际/覆盖验收）；
 * - 文档：mounts 挂该功能（mountBucket 归一——裸 id 原型口径与 feature: 前缀同桶）；
 * - 坑：mounts 挂该功能（同一归一），未修置顶（sortPits）；
 * - 决策记忆：项目层记忆挂该功能（同一归一）；遗忘态（已作废软删）不进账（与记忆页默认
 *   列表隐藏同口径），按 id 字典序稳定排列。
 *
 * 测试分层（仓库惯例）：本模块纯函数 → ledger.test.ts（node --test）；DOM 呈现与跳转
 * → tools/ui_smoke.py 真浏览器。
 */
import { mountBucket, sortPits, type PitItem } from './pit.ts';
import { isForgotten, type MemoryItem } from './memory.ts';
import type { DocEntry } from './model/types.ts';
import type { TaskItem } from './tasks.ts';

/** 一条任务与它挂到该功能的账目来源（planned/actual/covers 可并存，按此序去重展示）。 */
export interface LedgerTask {
  t: TaskItem;
  how: ('planned' | 'actual' | 'covers')[];
}

/** 任务账：planned/actual 影响该功能 ∪ covers 覆盖该功能验收条目；按任务 id 字典序稳定排序。 */
export function featureLedgerTasks(fid: string, tasks: TaskItem[]): LedgerTask[] {
  const out: LedgerTask[] = [];
  for (const t of tasks) {
    const how: LedgerTask['how'] = [];
    if (t.planned.includes(fid)) how.push('planned');
    if (t.actual.includes(fid)) how.push('actual');
    if ((t.covers ?? []).some((c) => c.startsWith(`${fid}:`))) how.push('covers');
    if (how.length) out.push({ t, how });
  }
  return out.sort((a, b) => (a.t.id < b.t.id ? -1 : a.t.id > b.t.id ? 1 : 0));
}

/** 文档账：mounts 挂该功能（mountBucket 归一，裸 id 同桶）；按路径字典序稳定排序。 */
export function featureLedgerDocs(fid: string, docs: DocEntry[]): DocEntry[] {
  return docs
    .filter((d) => d.mounts.some((m) => mountBucket(m) === `feature:${fid}`))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** 坑账：mounts 挂该功能（同一归一）；sortPits 排序（未修红色置顶 → 验证次数降序 → id）。 */
export function featureLedgerPits(fid: string, pits: PitItem[]): PitItem[] {
  return sortPits(pits.filter((p) => p.mounts.some((m) => mountBucket(m) === `feature:${fid}`)));
}

/** 决策记忆账：项目层记忆挂该功能（同一归一）；遗忘态（已作废软删）不进账；按 id 字典序。 */
export function featureLedgerMemories(fid: string, memories: MemoryItem[]): MemoryItem[] {
  return memories
    .filter((m) => !isForgotten(m) && m.mounts.some((x) => mountBucket(x) === `feature:${fid}`))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 账目来源的白话短语（行上 sub 用）。 */
export const LEDGER_HOW_LABELS: Record<LedgerTask['how'][number], string> = {
  planned: '计划改它',
  actual: '实际改了它',
  covers: '覆盖它的验收',
};
