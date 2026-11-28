/**
 * 坑库页的纯函数（M2 第 3 轮，对照原型 v0.6 :1848 避坑库页 + :1157 坑触达提示）：
 * 三态（未修/已绕过/已修）计数与筛选、归属位置（挂模块/文件/功能）分桶、来源分桶、
 * 排序（未修置顶）与可清除筛选 chips；「路上的坑」挂载命中三口径（mountHitsScope，0.1.1 起
 * 抽成单一实现供演示内核与区域图共用）。内核协议字段见 docs/api-contract.md §pit。
 * 用户面用词「归属」（对照表 #9 口径）；协议字段名 `mounts` 不改。
 */

/** 三态（PLAN §4.7 `state` 定稿；顺序即展示顺序，未修最前）。 */
export const PIT_STATES = ['未修', '已绕过', '已修'] as const;
export type PitState = (typeof PIT_STATES)[number];
export const PIT_STATE_DEFAULT: PitState = '未修';

/** 可信度（PLAN §4.7 `life` 定稿）。 */
export const PIT_LIFES = ['试用', '已确认', '已强制'] as const;
export type PitLife = (typeof PIT_LIFES)[number];
export const PIT_LIFE_DEFAULT: PitLife = '试用';

/** 引擎契约的坑形状（GET /api/pits 的条目）。 */
export interface PitItem {
  id: string;
  title: string;
  state: string;
  mounts: string[];
  src: string;
  verify: number;
  life: string;
  why: string;
  how: string;
  vcmd: string | null;
  body: string;
}

/** 缺字段按协议缺省兜底（手编文件缺 state/life/verify 时显示一致）；白名单外的手编值归位缺省
 *  （taskOf 同款 UI 归一口径——引擎读侧原样透传，展示层归位才能进三态筛选）。 */
export function pitOf(p: Partial<PitItem>): PitItem {
  return {
    id: p.id ?? '',
    title: p.title ?? '',
    state: PIT_STATES.includes(p.state as PitState) ? (p.state as PitState) : PIT_STATE_DEFAULT,
    mounts: p.mounts ?? [],
    src: p.src ?? '',
    verify: typeof p.verify === 'number' && Number.isFinite(p.verify) && p.verify >= 0 ? p.verify : 0,
    life: PIT_LIFES.includes(p.life as PitLife) ? (p.life as PitLife) : PIT_LIFE_DEFAULT,
    why: p.why ?? '',
    how: p.how ?? '',
    vcmd: p.vcmd ?? null,
    body: p.body ?? '',
  };
}

/** 三态是否未解决（未修 = 红色置顶与角标红的口径）。 */
export function pitUnfixed(p: PitItem): boolean {
  return pitOf(p).state === '未修';
}

/** 归属位置过滤桶的 key：挂载 key 归一——裸 id（原型口径）归入 `feature:<id>` 桶。 */
export function mountBucket(mount: string): string {
  if (mount.startsWith('dir:') || mount.startsWith('file:') || mount.startsWith('feature:')) return mount;
  return `feature:${mount}`;
}

/** 归属位置展示名：dir:/file: 给路径本身，feature: 翻功能名（找不到原样 id）；未知前缀原样。 */
export function mountLabel(mount: string, featureName: (id: string) => string): string {
  if (mount.startsWith('dir:')) return `目录 ${mount.slice(4) || '（项目根）'}`;
  if (mount.startsWith('file:')) return mount.slice('file:'.length);
  if (mount.startsWith('feature:')) return featureName(mount.slice('feature:'.length));
  return mount;
}

/**
 * 挂载是否命中一个作用范围——「路上的坑」三口径的**单一实现**（契约 §task/workorder 与 GET /api/tasks
 * `risk.pits`：① 挂载 `feature:<fid>`（或裸功能 id，读侧容忍口径）命中 featureIds；② `file:<relpath>`
 * 精确命中 files；③ `dir:<relpath>` 按 `/` 段对齐前缀命中 files（`dir:` 空内容段 = 项目根，命中一切；
 * `dir:lib` 命中 `lib/a.ts` 不命中 `libx/a.ts`）。与内核 `pit_on_task` 同语义；演示内核的 risk /
 * 工单包与区域图坑锚点「当时任务」、文件锚点「关联坑」都复用它——不造第二套判定。
 * 纯函数；不看坑状态（「未修」限定由调用方按各自口径加，例如路上的坑只算未修）。
 */
export function mountHitsScope(mounts: string[], featureIds: string[], files: string[]): boolean {
  for (const m of mounts) {
    const bare = !m.includes(':') ? m : null;
    const fid = m.startsWith('feature:') ? m.slice('feature:'.length) : bare;
    if (fid && featureIds.includes(fid)) return true;
    if (m.startsWith('file:') && files.includes(m.slice('file:'.length))) return true;
    if (m.startsWith('dir:')) {
      const dir = m.slice('dir:'.length);
      if (!dir || files.some((f) => f === dir || f.startsWith(`${dir}/`))) return true;
    }
  }
  return false;
}

/** 归属位置清单（按出现顺序去重的桶 + 计数；挂载在多个桶的坑每桶各计一次）。 */
export function pitMounts(pits: PitItem[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of pits) {
    for (const m of p.mounts) {
      const k = mountBucket(m);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return [...counts.entries()].map(([value, count]) => ({ value, count }));
}

/** 来源清单（出现过的来源按字典序 + 计数；空来源归「未记来源」桶）。 */
export function pitSources(pits: PitItem[]): { value: string; label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of pits) {
    const k = p.src.trim();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, label: value || '未记来源', count }))
    .sort((a, b) => {
      const aEmpty = a.value === '';
      const bEmpty = b.value === '';
      if (aEmpty !== bEmpty) return aEmpty ? 1 : -1; // 未记来源桶最后
      return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
    });
}

/** 三态计数（页头与筛选键用；未修数 = open bugs，原型 :1847 口径）。 */
export function pitStateCounts(pits: PitItem[]): Record<PitState, number> {
  const out: Record<PitState, number> = { 未修: 0, 已绕过: 0, 已修: 0 };
  for (const p of pits) {
    const s = pitOf(p).state;
    if (PIT_STATES.includes(s as PitState)) out[s as PitState] += 1;
  }
  return out;
}

/** 页面筛选态：null = 不限；`mode` 缺省 'all'（可选字段——手构筛选态的旧调用零迁移）。 */
export interface PitFilterState {
  /** 'solution' = 解法检索模式（D29 ①：限定已绕过|已修 + q 只搜 how/why/title）。 */
  mode?: 'all' | 'solution';
  state: PitState | null;
  mount: string | null;
  src: string | null;
  q: string;
}

export const INITIAL_PIT_FILTER: PitFilterState = { mode: 'all', state: null, mount: null, src: null, q: '' };

/** 筛选 + 排序（坑库主查询：三态 → 归属位置 → 来源 → 全文搜索；排序未修置顶 → id）。
 *  解法模式（D29 ①）：先限定候选池（已绕过|已修且有解法），q 只搜 how/why/title
 *  （大小写不敏感——解法检索按解法字段找，不搜来源/正文）；归属位置筛选照用（聚类筛选）。 */
export function filterPits(pits: PitItem[], f: PitFilterState): PitItem[] {
  if (f.mode === 'solution') {
    let pool = solvedPits(pits);
    if (f.mount) pool = pool.filter((p) => p.mounts.some((m) => mountBucket(m) === f.mount));
    const q = f.q.trim().toLowerCase();
    if (q) pool = pool.filter((p) => solutionHay(p).includes(q));
    return pool; // solvedPits 已按 sortPits 排序
  }
  const q = f.q.trim().toLowerCase();
  const out = pits.filter((p) => {
    const t = pitOf(p);
    if (f.state && t.state !== f.state) return false;
    if (f.mount && !t.mounts.some((m) => mountBucket(m) === f.mount)) return false;
    if (f.src !== null && (t.src.trim() || '') !== f.src) return false;
    if (q) {
      const hay = `${t.title} ${t.src} ${t.why} ${t.how} ${t.body}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortPits(out);
}

/** 排序：未修最前（红色置顶）→ 已绕过 → 已修；同态内验证次数降序（多次验证的更可信），再按 id。 */
export function sortPits(list: PitItem[]): PitItem[] {
  const order = (s: string) => {
    const i = PIT_STATES.indexOf(s as PitState);
    return i < 0 ? PIT_STATES.length : i;
  };
  return [...list].sort((a, b) => {
    const ta = pitOf(a);
    const tb = pitOf(b);
    if (order(ta.state) !== order(tb.state)) return order(ta.state) - order(tb.state);
    if (ta.verify !== tb.verify) return tb.verify - ta.verify;
    return ta.id < tb.id ? -1 : ta.id > tb.id ? 1 : 0;
  });
}

/** 可清除筛选 chips（解法模式 / 三态 / 归属位置 / 来源 / 搜索词各一条）。 */
export function pitFilterChips(
  f: PitFilterState,
  featureName: (id: string) => string = (id) => id,
): { kind: 'solution' | 'state' | 'mount' | 'src' | 'q'; label: string; value?: string }[] {
  const out: { kind: 'solution' | 'state' | 'mount' | 'src' | 'q'; label: string; value?: string }[] = [];
  if (f.mode === 'solution') out.push({ kind: 'solution', label: '解法检索 ×' });
  if (f.state) out.push({ kind: 'state', label: `${f.state} ×` });
  if (f.mount) out.push({ kind: 'mount', label: `归属 · ${mountLabel(f.mount, featureName)} ×`, value: f.mount });
  if (f.src !== null) out.push({ kind: 'src', label: `来源 · ${f.src || '未记来源'} ×`, value: f.src });
  if (f.q.trim()) out.push({ kind: 'q', label: `搜索：${f.q.trim()} ×` });
  return out;
}

/**
 * 某张画布卡的挂载坑清单（抽屉「归属的坑」段；未修置顶由 sortPits 保证）：
 * key 为画布节点 key（`file:<path>` / `dir:<dir>` / `feature:<id>`）。
 */
export function pitsOnCard(pits: PitItem[], key: string): PitItem[] {
  return sortPits(pits.filter((p) => p.mounts.some((m) => mountBucket(m) === key)));
}

/**
 * 功能卡角标数据（详细模式可见）：feature id → {total, unfixed}。
 * 挂载含裸功能 id（原型口径）的坑按 feature 桶计。
 */
export function pitCountsByFeature(pits: PitItem[]): Map<string, { total: number; unfixed: number }> {
  const out = new Map<string, { total: number; unfixed: number }>();
  for (const raw of pits) {
    const p = pitOf(raw);
    const seen = new Set<string>();
    for (const m of p.mounts) {
      const k = mountBucket(m);
      if (!k.startsWith('feature:') || seen.has(k)) continue;
      seen.add(k);
      const fid = k.slice('feature:'.length);
      const cur = out.get(fid) ?? { total: 0, unfixed: 0 };
      cur.total += 1;
      if (pitUnfixed(p)) cur.unfixed += 1;
      out.set(fid, cur);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* D29 解法模板（M3 R6a）：how 字段升检索一等公民——纯读侧现算，协议零改动。 */

/** 有解法可荐的状态（D29 定稿：限定「已绕过|已修」——未修坑的 how 多半是未验证的初步思路，
 *  无解法可荐，不进检索池也不作同类提示）。 */
export const SOLVED_PIT_STATES: readonly string[] = ['已绕过', '已修'];

/** 解法候选池：状态已绕过|已修 且 how 非空；排序 = sortPits（已绕过 → 已修，verify 降序，id）。 */
export function solvedPits(pits: PitItem[]): PitItem[] {
  return sortPits(
    pits.filter((raw) => {
      const p = pitOf(raw);
      return SOLVED_PIT_STATES.includes(p.state) && p.how.trim() !== '';
    }),
  );
}

/** 解法检索的命中字段（D29 ①：how/why/title 三字段，大小写不敏感；不含来源/正文）。 */
export function solutionHay(p: PitItem): string {
  const t = pitOf(p);
  return `${t.title} ${t.why} ${t.how}`.toLowerCase();
}

/** 解法检索（D29 ①）：候选池 + q 子串匹配 how/why/title；空 q = 候选池全量（浏览口径）。
 *  确定性：纯函数无时间无随机，同输入恒同输出。 */
export function solutionSearch(pits: PitItem[], q: string): PitItem[] {
  const needle = q.trim().toLowerCase();
  const pool = solvedPits(pits);
  if (!needle) return pool;
  return pool.filter((p) => solutionHay(p).includes(needle));
}

/** 归属聚类分组（D29 ① 呈现：同功能/同模块的坑聚合）：桶 key 字典序；
 *  挂多个桶的坑每桶各现一次（pitMounts 计数同口径）。 */
export function groupPitsByMount(pits: PitItem[]): { mount: string; pits: PitItem[] }[] {
  const groups = new Map<string, PitItem[]>();
  for (const raw of pits) {
    const p = pitOf(raw);
    const seen = new Set<string>();
    for (const m of p.mounts) {
      const k = mountBucket(m);
      if (seen.has(k)) continue; // 同坑重复挂同桶只计一次
      seen.add(k);
      const cur = groups.get(k) ?? [];
      cur.push(p);
      groups.set(k, cur);
    }
  }
  return [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((mount) => ({ mount, pits: groups.get(mount)! }));
}

/** 同类解法提示（D29 ②）：seed（新坑草稿 / 被触达的未修坑）的同类已解坑。
 *  匹配口径（确定性）：① 归属交集——seed 与候选的挂载桶（mountBucket 归一）有共同桶；
 *  ② 题名子串——seed 题名与候选题名互为子串之一（trim 非空、忽略大小写）。
 *  排序：归属命中在前（交集桶多者优先）→ verify 降序 → id 字典序；题名命中按同款次键排后。
 *  截断 ≤3 条（D29 条款「≤3 条预览」）。 */
export interface SimilarSolution {
  pit: PitItem;
  reason: 'mount' | 'title';
}

export function similarSolutions(
  pits: PitItem[],
  seed: { id?: string; title?: string; mounts?: string[] },
): SimilarSolution[] {
  const seedTitle = (seed.title ?? '').trim().toLowerCase();
  const seedBuckets = new Set((seed.mounts ?? []).map((m) => mountBucket(m)));
  const mountHits: { hit: SimilarSolution; overlap: number }[] = [];
  const titleHits: SimilarSolution[] = [];
  for (const candidate of solvedPits(pits)) {
    if (seed.id && candidate.id === seed.id) continue; // 不提示自己
    const buckets = new Set(candidate.mounts.map((m) => mountBucket(m)));
    let overlap = 0;
    for (const b of seedBuckets) if (buckets.has(b)) overlap += 1;
    if (overlap > 0) {
      mountHits.push({ hit: { pit: candidate, reason: 'mount' }, overlap });
      continue;
    }
    const t = candidate.title.trim().toLowerCase();
    if (seedTitle && t && (seedTitle.includes(t) || t.includes(seedTitle))) {
      titleHits.push({ pit: candidate, reason: 'title' });
    }
  }
  const byVerifyId = (a: PitItem, b: PitItem) =>
    b.verify - a.verify || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  mountHits.sort((a, b) => b.overlap - a.overlap || byVerifyId(a.hit.pit, b.hit.pit));
  const titleSorted = [...titleHits].sort((a, b) => byVerifyId(a.pit, b.pit));
  return [...mountHits.map((m) => m.hit), ...titleSorted].slice(0, 3);
}
