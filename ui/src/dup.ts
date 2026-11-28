/**
 * dup.ts —— 防重复明示（0.2.0 P4，需求正典 F12「提需求/建任务时 UI 明示已有任务与需求」）：
 * 按候选/表单当前关联的功能，从既有任务库与需求库缓存现算「该功能已有任务/需求」黄条。
 * 纯现算零协议零新端点——全部输入是既有只读缓存（GET /api/tasks 与 GET /api/specs），
 * 与画布风险角标（任务卡「N 坑」三计数）互不相干：那说的是风险，这说的是重复。
 *
 * 判定口径（现算、只读）：
 * - 任务算「已有」：covers（`<功能id>:<条目id>` 取功能段）/ planned / actual 任一命中该功能
 *   **且未归档**（stage ≠「已归档」）；归档 = 这单活收尾了，不再算在办。
 * - 需求算「已有」：mounts 挂载该功能（`feature:<id>` 或裸 id，与挂载归一同口径）**且未完成**
 *   （status 自由文本——含「完成」二字视为完成，其余含空串都算未完成；D22 只定字段名未定枚举，
 *   如实按字面判）。
 * - 任务编辑面板排除自己（excludeTaskId）：自己不报自己。
 *
 * 测试分层（仓库惯例）：本模块纯函数 → dup.test.ts（node --test）；DOM 呈现与页面接入
 * → tools/ui_smoke.py 真浏览器。
 */

/** 防重复看的最小任务形状（GET /api/tasks 条目的结构子集；Task 结构上满足它）。 */
export interface DupTask {
  id: string;
  title: string;
  stage: string;
  tri: string;
  planned: string[];
  actual: string[];
  covers?: string[];
}

/** 防重复看的最小需求形状（GET /api/specs 条目的结构子集；SpecEntry 结构上满足它）。 */
export interface DupSpec {
  id: string;
  title: string;
  status: string;
  mounts: string[];
}

/** 黄条里的一条目（可点开详情）。 */
export interface DupItem {
  kind: 'task' | 'spec';
  /** 任务 id（t3）或需求 id（s2）。 */
  id: string;
  /** 白话显示号：t3 → T3、s2 → R2（需求层/任务层的白话编号）；不认识的 id 原样。 */
  label: string;
  title: string;
  /** 短语分组：进行中任务 / 已判不修的任务 / 需求——黄条句式按组带名词。 */
  group: 'task' | 'task-ignored' | 'spec';
  /** 按钮悬停白话：任务给分诊与阶段，需求给状态。 */
  note: string;
}

/** 一个功能的重复提示（items 空 = 不出黄条）。 */
export interface DupWarn {
  feature: string;
  name: string;
  items: DupItem[];
}

/** 任务/需求条目的白话显示号（t3→T3、s2→R2；其余原样）。 */
export function dupLabel(id: string): string {
  const t = /^t(\d+)$/i.exec(id.trim());
  if (t) return `T${t[1]}`;
  const s = /^s(\d+)$/i.exec(id.trim());
  if (s) return `R${s[1]}`;
  return id.trim();
}

/** 任务是否算「已有/在办」：未归档（stage ≠「已归档」）——「进行中」的台账口径。 */
export function taskOpen(t: DupTask): boolean {
  return t.stage !== '已归档';
}

/** 需求是否未完成（status 自由文本：含「完成」二字 = 已完成，其余含空串 = 未完成）。 */
export function specUnfinished(s: DupSpec): boolean {
  return !s.status.includes('完成');
}

/** 任务与功能的关联判定：covers 功能段 / planned / actual 任一命中。 */
export function taskTouchesFeature(t: DupTask, fid: string): boolean {
  if (t.planned.includes(fid) || t.actual.includes(fid)) return true;
  return (t.covers ?? []).some((c) => {
    const i = c.indexOf(':');
    return i > 0 && c.slice(0, i) === fid;
  });
}

/** 挂载串 → 功能 id 归一（`feature:F1` 与裸 `F1` 都收；dir:/file: 挂载不算功能归属）。
 *  与 minigraph.ts `mgMountFeatureIds` 同口径（那边服务区域图、这边服务防重复，各自独立小函数）。 */
export function dupMountFeatureIds(mounts: string[]): string[] {
  return [...new Set(mounts
    .map((m) => (m.startsWith('feature:') ? m.slice('feature:'.length) : m))
    .filter((m) => m && !m.includes(':')))];
}

/** 需求与功能的关联判定：mounts 挂载该功能。 */
export function specTouchesFeature(s: DupSpec, fid: string): boolean {
  return dupMountFeatureIds(s.mounts).includes(fid);
}

/** 单个功能的重复提示（无重复 = null；excludeTaskId = 任务编辑面板排除自己）。 */
export function dupWarnFor(
  feature: string,
  name: string,
  tasks: DupTask[],
  specs: DupSpec[],
  excludeTaskId?: string,
): DupWarn | null {
  const items: DupItem[] = [];
  for (const t of tasks) {
    if (t.id === excludeTaskId) continue;
    if (!taskOpen(t)) continue;
    if (!taskTouchesFeature(t, feature)) continue;
    items.push({
      kind: 'task',
      id: t.id,
      label: dupLabel(t.id),
      title: t.title || t.id,
      group: t.tri === '不修' ? 'task-ignored' : 'task',
      note: `分诊：${t.tri || '（没记）'} · 阶段：${t.stage || '（没记）'}——点开任务详情`,
    });
  }
  for (const s of specs) {
    if (!specUnfinished(s)) continue;
    if (!specTouchesFeature(s, feature)) continue;
    items.push({
      kind: 'spec',
      id: s.id,
      label: dupLabel(s.id),
      title: s.title || s.id,
      group: 'spec',
      note: `状态：${s.status || '（没记）'}——点开需求阅读页`,
    });
  }
  return items.length ? { feature, name, items } : null;
}

/** 候选/表单关联的多个功能 → 逐功能黄条（保持输入顺序，跳过无重复的功能与重复的功能项）。 */
export function dupWarns(
  features: { id: string; name: string }[],
  tasks: DupTask[],
  specs: DupSpec[],
  excludeTaskId?: string,
): DupWarn[] {
  const out: DupWarn[] = [];
  const seen = new Set<string>();
  for (const f of features) {
    const id = f.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const w = dupWarnFor(id, f.name, tasks, specs, excludeTaskId);
    if (w) out.push(w);
  }
  return out;
}

/** 组名（黄条句式里的名词）：进行中任务 / 已判不修的任务 / 需求。 */
export const DUP_GROUP_LABEL: Record<DupItem['group'], string> = {
  task: '进行中任务',
  'task-ignored': '已判不修的任务',
  spec: '需求',
};

/**
 * 黄条短语序列（每条一个可点名字的短语；同组首条带名词、后续只留编号与标题）：
 * 「进行中任务 T3『修复去重』」「T6『台账 schema v2』」「需求 R2『支持断点续采』」。
 * 组序固定：进行中任务 → 已判不修的任务 → 需求；组内按库序（任务列表序/需求列表序）。
 */
export function dupPhrases(w: DupWarn): { text: string; item: DupItem }[] {
  const groups: DupItem['group'][] = ['task', 'task-ignored', 'spec'];
  const out: { text: string; item: DupItem }[] = [];
  for (const g of groups) {
    const list = w.items.filter((i) => i.group === g);
    list.forEach((item, i) => {
      const core = `${item.label}『${item.title}』`;
      out.push({ text: i === 0 ? `${DUP_GROUP_LABEL[g]} ${core}` : core, item });
    });
  }
  return out;
}

/** 黄条整句白话（与黄条 DOM 的 inner_text 逐字一致）：
 *  「注意：功能「采集调度」已有进行中任务 T3『修复去重』和需求 R2『支持断点续采』，点名字查看」。 */
export function dupWarnText(w: DupWarn): string {
  const phrases = dupPhrases(w).map((p) => p.text);
  const body = phrases.length === 1
    ? phrases[0]
    : `${phrases.slice(0, -1).join('、')}和${phrases[phrases.length - 1]}`;
  return `注意：功能「${w.name}」已有${body}，点名字查看`;
}
