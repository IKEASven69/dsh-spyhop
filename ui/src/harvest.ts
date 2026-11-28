/**
 * harvest 类候选（会话采收，M3 R6b，PLAN §13.3 / D30-1）payload 的纯函数：
 * 逐条目解析/校验/预览行 + 条目 → 既有显式写端点草稿的映射（决策→memory/create 仅项目
 * 知识层、坑→pit/create、待办→task/create，附建议挂载）。采纳链路本体（按序组合、失败
 * 即停逐条报）在 app.ts——引擎对 payload 不解释内部键（契约 §inbox/submit），本模块是
 * skill（SKILL.md payload 结构指引）与前端采纳流的共同口径（与 specs.ts 的 spec 四件同款分工）。
 */
import type { MemoryDraft, PitDraft, TaskDraft } from './api.ts';

/** 逐条目类型（D30-1 定稿：决策/坑/待办三类；通道名 harvest 不作界面词——§13.2 定稿表 #3）。 */
export type HarvestItemKind = 'decision' | 'pit' | 'todo';

export const HARVEST_ITEM_KINDS: HarvestItemKind[] = ['decision', 'pit', 'todo'];

/** 条目类型的界面词（卡内逐条目前缀）。 */
export const HARVEST_KIND_LABEL: Record<HarvestItemKind, string> = {
  decision: '决策',
  pit: '坑',
  todo: '待办',
};

/** 逐条目的归档去向（采纳映射的白话说明——按钮点下去会发生什么，第一次打开也看得懂）。 */
export const HARVEST_DEST_LABEL: Record<HarvestItemKind, string> = {
  decision: '记入项目知识（记忆库）',
  pit: '登记到坑库',
  todo: '开成任务（任务库）',
};

/** 坑条目的状态白名单（契约 §pit 同款；缺省未修）。 */
export const HARVEST_PIT_STATES = ['未修', '已绕过', '已修'];

/** 决策→memory 的 kind 定值（契约 §memory 白名单值「项目策略」——会话里拍板的做事方式）。 */
export const HARVEST_DECISION_MEMORY_KIND = '项目策略';

/** harvest 类候选 payload 的条目形态（skill SKILL.md 同款结构；引擎透传不解释）。 */
export interface HarvestItem {
  kind: HarvestItemKind | '';
  title: string;
  /** 决策正文 / 待办正文（memory·task 的 body）。 */
  body?: string;
  /** 建议挂载（决策→memory.mounts、坑→pit.mounts；形如 feature:F1 / dir:lib / file:lib/a.mjs）。 */
  mounts?: string[];
  /** 坑条目专属：状态（缺省未修）/ 现象 / 解法 / 来源。 */
  state?: string;
  why?: string;
  how?: string;
  src?: string;
  /** 待办条目专属：类型 / 建议影响功能 / 建议改动文件 / 相关文档。 */
  type?: string;
  planned?: string[];
  files?: string[];
  docs?: string[];
}

/** 解析结果：宽松提取（预览总能画出）+ 严格校验结论（error 非空 = 不可采纳，采纳前判停）。 */
export interface ParsedHarvestPayload {
  items: HarvestItem[];
  error: string | null;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

const strOrUndef = (v: unknown, key: string): Record<string, string> =>
  (typeof v === 'string' && v.trim() ? { [key]: v } : {});

/** harvest 类候选 payload 解析（宽进：缺键/形态不符兜底为空，绝不抛；严出：`error` 落
 *  第一处不可采纳的问题）。与 parseSpecPayload 同款纪律：预览与校验分离。 */
export function parseHarvestPayload(payload: unknown): ParsedHarvestPayload {
  const out: ParsedHarvestPayload = { items: [], error: null };
  if (!isRec(payload) || !Array.isArray(payload['items'])) {
    out.error = 'payload 缺 items 数组（应为逐条目清单：kind/title/…，见 SKILL.md）';
    return out;
  }
  for (const raw of payload['items']) {
    if (!isRec(raw)) continue;
    const kind = typeof raw['kind'] === 'string' ? raw['kind'] : '';
    const item: HarvestItem = {
      kind: (HARVEST_ITEM_KINDS as string[]).includes(kind) ? (kind as HarvestItemKind) : '',
      title: typeof raw['title'] === 'string' ? raw['title'] : '',
      ...strOrUndef(raw['body'], 'body'),
      ...(Array.isArray(raw['mounts']) ? { mounts: strArr(raw['mounts']) } : {}),
      ...strOrUndef(raw['state'], 'state'),
      ...strOrUndef(raw['why'], 'why'),
      ...strOrUndef(raw['how'], 'how'),
      ...strOrUndef(raw['src'], 'src'),
      ...strOrUndef(raw['type'], 'type'),
      ...(Array.isArray(raw['planned']) ? { planned: strArr(raw['planned']) } : {}),
      ...(Array.isArray(raw['files']) ? { files: strArr(raw['files']) } : {}),
      ...(Array.isArray(raw['docs']) ? { docs: strArr(raw['docs']) } : {}),
    };
    out.items.push(item);
  }
  if (!out.items.length) {
    out.error = '采收包里没有条目（items 数组为空或没有可识别的条目）';
    return out;
  }
  for (let i = 0; i < out.items.length; i++) {
    const it = out.items[i];
    const n = `第 ${i + 1} 条`;
    if (!it.kind) {
      out.error = `采收条目 ${n} 的 kind 不认识（只认 decision/pit/todo 三类：决策/坑/待办）`;
      return out;
    }
    if (!it.title.trim()) {
      out.error = `采收条目 ${n}（${HARVEST_KIND_LABEL[it.kind]}）缺标题（items[${i}].title）`;
      return out;
    }
    if (it.kind === 'pit' && it.state && !HARVEST_PIT_STATES.includes(it.state)) {
      out.error = `采收条目 ${n}（坑）的状态「${it.state}」不在白名单（未修/已绕过/已修）`;
      return out;
    }
  }
  return out;
}

/** 卡头预览行（合计一行——逐条目明细在证据行区）。 */
export function harvestPreviewLines(p: ParsedHarvestPayload): string[] {
  const counts = { decision: 0, pit: 0, todo: 0 };
  for (const it of p.items) {
    if (it.kind) counts[it.kind] += 1;
  }
  return [`采收条目：决策 ${counts.decision} · 坑 ${counts.pit} · 待办 ${counts.todo}`];
}

/** 逐条目证据行（采纳前人工核对用：类型 + 标题 + 归档去向 + 建议挂载/现象解法/影响面摘要）。 */
export function harvestItemLine(item: HarvestItem): string {
  if (!item.kind) return `（kind 不认识）${item.title.trim() || '（无标题）'}`;
  const dest = HARVEST_DEST_LABEL[item.kind];
  const bits: string[] = [];
  if (item.mounts?.length) bits.push(`挂 ${item.mounts.join('、')}`);
  if (item.kind === 'pit') {
    if (item.why?.trim()) bits.push(`现象：${item.why.trim()}`);
    if (item.how?.trim()) bits.push(`解法：${item.how.trim()}`);
    if (item.state?.trim()) bits.push(`状态：${item.state.trim()}`);
  }
  if (item.kind === 'todo') {
    if (item.type?.trim()) bits.push(`类型 ${item.type.trim()}`);
    if (item.planned?.length) bits.push(`影响 ${item.planned.join('、')}`);
  }
  const detail = bits.length ? `（${bits.join(' · ')}）` : '';
  return `${HARVEST_KIND_LABEL[item.kind]}「${item.title.trim()}」→ ${dest}${detail}`;
}

// ---- 采纳映射（D30-1：条目 → 既有显式写端点的请求草稿；字段只透传不发明）----

/** 决策 → POST /api/memory/create（仅项目知识层——契约：个人记忆不由引擎代建）。 */
export function memoryDraftOf(item: HarvestItem): MemoryDraft {
  return {
    title: item.title.trim(),
    kind: HARVEST_DECISION_MEMORY_KIND,
    ...(item.mounts?.length ? { mounts: item.mounts } : {}),
    ...(item.body?.trim() ? { body: item.body } : {}),
  };
}

/** 坑 → POST /api/pit/create（状态缺省未修由引擎兜底，这里不显式发明）。 */
export function pitDraftOf(item: HarvestItem): PitDraft {
  return {
    title: item.title.trim(),
    ...(item.state?.trim() ? { state: item.state.trim() } : {}),
    ...(item.mounts?.length ? { mounts: item.mounts } : {}),
    ...(item.why?.trim() ? { why: item.why } : {}),
    ...(item.how?.trim() ? { how: item.how } : {}),
    ...(item.src?.trim() ? { src: item.src } : {}),
  };
}

/** 待办 → POST /api/task/create（不预设分诊与阶段——那是人在任务库里的动作，与 spec
 *  采纳流同款纪律；无 covers——采收条目没有验收草稿上下文）。 */
export function taskDraftOf(item: HarvestItem): TaskDraft {
  return {
    title: item.title.trim(),
    ...(item.type?.trim() ? { type: item.type.trim() } : {}),
    ...(item.planned?.length ? { planned: item.planned } : {}),
    files: item.files ?? [],
    docs: item.docs ?? [],
    ...(item.body?.trim() ? { body: item.body } : {}),
  };
}
