/**
 * 文档库页的纯函数（M2 第 2 轮，对照原型 v0.6 :1669-1846 的左分类 + 顶部筛选）：
 * 分类维度（目录树/类型/归属功能/状态）计数、筛选与排序。数据来自 GET /api/docs 只读索引
 * （docs/api-contract.md §docs）；`path` 相对项目根，与画布 `file:<path>` 节点 key 内容段同口径。
 */

/** 引擎契约的文档索引条目形状。 */
export interface DocEntry {
  path: string;
  /** 相对绑定目录的父目录（"" = 绑定目录根部）。 */
  dir: string;
  title: string;
  type: string;
  status: string;
  mounts: string[];
  mtime: number;
  inferred: boolean;
}

/** 分类选择：null = 全部；其余四类各带定位值。 */
export type DocCategory =
  | { mode: 'dir'; dir: string }
  | { mode: 'type'; value: string }
  | { mode: 'mount'; value: string | null }
  | { mode: 'status'; value: string };

export type DocSort = 'mtime' | 'title' | 'mounts';

export interface DocFilterState {
  cat: DocCategory | null;
  q: string;
  types: string[];
  sort: DocSort;
}

export const INITIAL_DOC_FILTER: DocFilterState = { cat: null, q: '', types: [], sort: 'mtime' };

/** 文档库「原型」类型名（M3 R6c，D30-2）：绑定目录里 `.html`/`.htm` 且文件名含 proto 的
 *  文件由内核只读登记为这个类型（不解析内容）。界面不内嵌渲染 html（规避任意页面执行面），
 *  阅读面 = 文件信息 + 外部打开指引。 */
export const PROTO_DOC_TYPE = '原型';

/** 路径是否原型 html（阅读面分流用）：扩展名 `.html`/`.htm`（大小写不敏感）。文件名含
 *  proto 的登记口径在内核（docsindex `is_proto_html`）——能进列表的原型行都已过了那道闸，
 *  前端按扩展名分流即可；不读内容分流的纪律两边同款。 */
export function isProtoDocPath(path: string): boolean {
  const p = path.toLowerCase();
  return p.endsWith('.html') || p.endsWith('.htm');
}

/** 类型清单：出现过的类型按字典序（确定性；不引入原型 TYPEBASE 基表——真数据说什么是什么）。 */
export function docTypes(docs: DocEntry[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of docs) counts.set(d.type, (counts.get(d.type) ?? 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 目录树节点（dir = 相对绑定目录的父目录全路径；计数 = 直接落在该目录的文档数）。 */
export interface DocDirNode {
  name: string;
  dir: string;
  /** 树深（根目录 0，一级 1，`guide/ops` 为 2……渲染缩进用）。 */
  depth: number;
  count: number;
}

/** 目录树清单（多级全路径，父先于子、同级按字典序；"" = 绑定目录根部）。 */
export function docDirs(docs: DocEntry[]): DocDirNode[] {
  const counts = new Map<string, number>();
  for (const d of docs) counts.set(d.dir, (counts.get(d.dir) ?? 0) + 1);
  const dirs = [...counts.keys()];
  // 祖先段（中间层）即使没有直接落文档也进树（可选中导航）；父先于子由「段前缀排序」保证。
  const all = new Set<string>(dirs);
  for (const dir of dirs) {
    const segs = dir.split('/');
    for (let i = 1; i < segs.length; i++) all.add(segs.slice(0, i).join('/'));
  }
  return [...all]
    .sort((a, b) => {
      if (a === b) return 0;
      if (a === '') return -1; // 根目录最先；字典序天然父先于子（前缀更短者小）
      if (b === '') return 1;
      return a < b ? -1 : 1;
    })
    .map((dir) => ({
      dir,
      name: dir === '' ? '（根目录）' : dir.split('/').at(-1)!,
      depth: dir === '' ? 0 : dir.split('/').length,
      count: counts.get(dir) ?? 0,
    }));
}

/** 归属功能清单（计数降序，平手按键名字典序；null = 全局不归属功能）。 */
export function docMounts(
  docs: DocEntry[],
  featureName: (id: string) => string,
): { value: string | null; label: string; count: number }[] {
  const counts = new Map<string | null, number>();
  for (const d of docs) {
    if (!d.mounts.length) counts.set(null, (counts.get(null) ?? 0) + 1);
    for (const m of d.mounts) counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({
      value,
      label: value === null ? '全局（不归属功能）' : featureName(value),
      count,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      const ka = String(a.value ?? '');
      const kb = String(b.value ?? '');
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

/** 状态清单（原型三态 生效/草稿/过期 的出现集合 + 计数，按字典序）。 */
export function docStatuses(docs: DocEntry[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const d of docs) counts.set(d.status, (counts.get(d.status) ?? 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 分类是否命中（归属类：null 值 = 「全局」桶）。 */
function catPasses(d: DocEntry, cat: DocCategory): boolean {
  switch (cat.mode) {
    case 'dir':
      return d.dir === cat.dir;
    case 'type':
      return d.type === cat.value;
    case 'mount':
      return cat.value === null ? d.mounts.length === 0 : d.mounts.includes(cat.value);
    case 'status':
      return d.status === cat.value;
  }
}

/** 排序：mtime 降序（更新在前）→ title 字典序 → mounts 数降序；同键按 path 字典序保底确定性。 */
export function sortDocs(list: DocEntry[], sort: DocSort): DocEntry[] {
  const c = [...list];
  c.sort((a, b) => {
    if (sort === 'title' && a.title !== b.title) return a.title < b.title ? -1 : 1;
    if (sort === 'mtime' && a.mtime !== b.mtime) return b.mtime - a.mtime;
    if (sort === 'mounts' && a.mounts.length !== b.mounts.length) return b.mounts.length - a.mounts.length;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return c;
}

/** 筛选 + 排序（文档库主查询：分类 → 类型胶囊 → 全文搜索 → 排序）。 */
export function filterDocs(docs: DocEntry[], f: DocFilterState): DocEntry[] {
  const q = f.q.trim().toLowerCase();
  const out = docs.filter((d) => {
    if (f.cat && !catPasses(d, f.cat)) return false;
    if (f.types.length && !f.types.includes(d.type)) return false;
    if (q) {
      const hay = `${d.title} ${d.path} ${d.type}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return sortDocs(out, f.sort);
}

/** 可清除筛选 chips 的描述（可清除标签：分类 / 搜索词 / 类型胶囊各一条）。
 *  `featureName` 把归属功能的 feature id 翻成功能名（缺省原样显示 id）。 */
export function docFilterChips(
  f: DocFilterState,
  nameOf: (id: string) => string = (id) => id,
): { kind: 'cat' | 'q' | 'type'; label: string; value?: string }[] {
  const out: { kind: 'cat' | 'q' | 'type'; label: string; value?: string }[] = [];
  if (f.cat) {
    const label =
      f.cat.mode === 'dir'
        ? `目录 · ${f.cat.dir || '（根目录）'}`
        : f.cat.mode === 'type'
          ? `类型 · ${f.cat.value}`
          : f.cat.mode === 'mount'
            ? `归属 · ${f.cat.value === null ? '全局' : nameOf(f.cat.value)}`
            : `状态 · ${f.cat.value}`;
    out.push({ kind: 'cat', label: `${label} ×` });
  }
  if (f.q.trim()) out.push({ kind: 'q', label: `搜索：${f.q.trim()} ×` });
  for (const ty of f.types) out.push({ kind: 'type', label: `${ty} ×`, value: ty });
  return out;
}
