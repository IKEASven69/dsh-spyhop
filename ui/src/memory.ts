/**
 * 记忆页的纯函数（M2 第 3 轮，对照原型 v0.6 :591-598 记忆对象 + :2140 记忆页）：
 * 两层视图（个人记忆跟人走 / 项目知识跟仓走）、生命周期徽章（试用/已确认/已强制/已替代/
 * 已作废）、类别分桶、全文筛选与遗忘态过滤。内核协议字段见 docs/api-contract.md §memory。
 */

/** 类别（PLAN §4.8 `kind` 定稿；顺序即展示顺序）。 */
export const MEMORY_KINDS = ['画像', '协作策略', '项目策略', '项目模型', '经历'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_KIND_DEFAULT: MemoryKind = '项目策略';

/** 生命周期（原型 :591 五态；顺序即展示顺序）。 */
export const MEMORY_LIFES = ['试用', '已确认', '已强制', '已替代', '已作废'] as const;
export type MemoryLife = (typeof MEMORY_LIFES)[number];
export const MEMORY_LIFE_DEFAULT: MemoryLife = '试用';
/** 遗忘态（D12-2：遗忘 = 软删 + 可回滚；life 落此值，was 记遗忘前的值）。 */
export const LIFE_FORGOTTEN: MemoryLife = '已作废';

/** 注入策略（原型 `inj`）。 */
export const MEMORY_INJS = ['常驻', '按需'] as const;
/** 权威来源（原型 `auth`）。 */
export const MEMORY_AUTHS = ['用户', '仓库', 'AI 推断'] as const;

/** 引擎契约的记忆形状（GET /api/memory 的条目，两层共用）。 */
export interface MemoryItem {
  id: string;
  title: string;
  kind: string;
  sub: string;
  why: string;
  how: string;
  life: string;
  auth: string;
  inj: string;
  mounts: string[];
  src: string;
  verify: number;
  vcmd: string | null;
  ver: number;
  prev: string | null;
  was: string | null;
  body: string;
}

/** 缺字段按协议缺省兜底（手编文件缺 kind/life/auth/inj/ver 时显示一致）；白名单外的手编值
 *  归位缺省（pitOf/taskOf 同款 UI 归一口径——引擎读侧原样透传，展示层归位才能进筛选）。 */
export function memoryOf(m: Partial<MemoryItem>): MemoryItem {
  return {
    id: m.id ?? '',
    title: m.title ?? '',
    kind: MEMORY_KINDS.includes(m.kind as MemoryKind) ? (m.kind as MemoryKind) : MEMORY_KIND_DEFAULT,
    sub: m.sub ?? '',
    why: m.why ?? '',
    how: m.how ?? '',
    life: MEMORY_LIFES.includes(m.life as MemoryLife) ? (m.life as MemoryLife) : MEMORY_LIFE_DEFAULT,
    auth: MEMORY_AUTHS.includes(m.auth as (typeof MEMORY_AUTHS)[number])
      ? (m.auth as (typeof MEMORY_AUTHS)[number])
      : '用户',
    inj: MEMORY_INJS.includes(m.inj as (typeof MEMORY_INJS)[number]) ? (m.inj as (typeof MEMORY_INJS)[number]) : '按需',
    mounts: m.mounts ?? [],
    src: m.src ?? '',
    verify: typeof m.verify === 'number' && Number.isFinite(m.verify) && m.verify >= 0 ? m.verify : 0,
    vcmd: m.vcmd ?? null,
    ver: typeof m.ver === 'number' && m.ver >= 1 ? m.ver : 1,
    prev: m.prev ?? null,
    was: m.was ?? null,
    body: m.body ?? '',
  };
}

/** 是否处于遗忘态（软删：默认列表隐藏，「已遗忘」桶可见、可回滚）。 */
export function isForgotten(m: MemoryItem): boolean {
  return memoryOf(m).life === LIFE_FORGOTTEN;
}

/** 生命周期徽章的色档（styles.css 的 am-mlife- 类；试用=琥珀、已确认/已强制=绿、已替代/已作废=灰）。 */
export function lifeTone(life: string): 'ok' | 'warn' | 'dim' {
  if (life === '已确认' || life === '已强制') return 'ok';
  if (life === '试用') return 'warn';
  return 'dim';
}

/** 两层视图的一行（带所属层与所属项目——个人层与项目层同列渲染时用于分组标题与项目色标）。 */
export interface MemoryRow {
  scope: 'personal' | 'project';
  /** 项目 id（scope=personal 恒空串）；列表头「个人记忆 / 项目知识」分组用。 */
  projectId: string;
  memory: MemoryItem;
}

/** 两层列表 → 展示行（个人层在前——跟人走的记忆跨项目恒可用；层内按标题字典序稳定排序）。 */
export function memoryRows(
  personal: MemoryItem[],
  projectByP: { projectId: string; memories: MemoryItem[] }[],
): MemoryRow[] {
  const sortMemories = (list: MemoryItem[]) =>
    [...list].sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1));
  const out: MemoryRow[] = [];
  for (const m of sortMemories(personal)) out.push({ scope: 'personal', projectId: '', memory: m });
  for (const g of projectByP) {
    for (const m of sortMemories(g.memories)) out.push({ scope: 'project', projectId: g.projectId, memory: m });
  }
  return out;
}

/** 页面筛选态：null = 不限；showForgotten = 桶语义（true = 只看已遗忘条目；false = 默认隐藏软删）。 */
export interface MemoryFilterState {
  scope: 'personal' | 'project' | null;
  kind: string | null;
  q: string;
  showForgotten: boolean;
}

export const INITIAL_MEMORY_FILTER: MemoryFilterState = {
  scope: null,
  kind: null,
  q: '',
  showForgotten: false,
};

/** 类别分桶（带计数； forgotten 一并计入桶——「已遗忘」是独立开关不看类别）。 */
export function memoryKindBuckets(rows: MemoryRow[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = memoryOf(r.memory).kind;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].map(([value, count]) => ({ value, count }));
}

/** 权威分桶（用户 / 仓库 / AI 推断 + 手编其他值）。 */
export function memoryAuthBuckets(rows: MemoryRow[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = r.memory.auth || '用户';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].map(([value, count]) => ({ value, count }));
}

/** 筛选 + 排序（记忆页主查询：层 → 类别 → 全文搜索 → 已遗忘桶；顺序由 memoryRows 保证）。 */
export function filterMemories(rows: MemoryRow[], f: MemoryFilterState): MemoryRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((row) => {
    const m = memoryOf(row.memory);
    if (f.scope && row.scope !== f.scope) return false;
    // 已遗忘是独立桶：showForgotten=true 只看软删条目；false（默认）软删不进列表。
    if (f.showForgotten !== isForgotten(m)) return false;
    if (f.kind && m.kind !== f.kind) return false;
    if (q) {
      const hay = `${m.title} ${m.sub} ${m.why} ${m.how} ${m.src} ${m.body}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** 可清除筛选 chips（层 / 类别 / 搜索词各一条）。 */
export function memoryFilterChips(f: MemoryFilterState): { kind: 'scope' | 'kind' | 'q'; label: string }[] {
  const out: { kind: 'scope' | 'kind' | 'q'; label: string }[] = [];
  if (f.scope) out.push({ kind: 'scope', label: `${f.scope === 'personal' ? '个人记忆' : '项目知识'} ×` });
  if (f.kind) out.push({ kind: 'kind', label: `${f.kind} ×` });
  if (f.q.trim()) out.push({ kind: 'q', label: `搜索：${f.q.trim()} ×` });
  return out;
}

/** 挂载位置展示名（mountLabel 口径与坑库一致：feature: 翻功能名，dir:/file: 给路径）。 */
export function memoryMountLabel(
  mount: string,
  featureName: (id: string) => string,
): string {
  if (mount.startsWith('dir:')) return `目录 ${mount.slice(4) || '（项目根）'}`;
  if (mount.startsWith('file:')) return mount.slice('file:'.length);
  if (mount.startsWith('feature:')) return featureName(mount.slice('feature:'.length));
  return mount;
}
