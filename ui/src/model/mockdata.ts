/**
 * mock 数据：三个仿真项目，功能命名与原型 v0.6 一致（canvas-workbench-proto.html :488-506），
 * 文件路径按三个真实仓的语言与目录习惯编造（whale-scout 的 lib/*.mjs、hippo 的 src/*.ts、anyfind 的 Rust crate）。
 * 代码层对齐 K4/K5 内核形状（docs/api-contract.md §4 graph）：file/dir/module 节点 +
 * import（文件→文件与文件→外部模块）/ inject（dsh.client.inject 宿主注入）边。
 * 只用于 mock 传输（`?mock=1`）与单测，不代表真实扫描结果。
 */
import type { ArchEvent, CheckRecord, DocEntry, Feature, GraphFlowEdge, GraphNode, InboxCandidate, Memory, Pit, Pos, ProjectMode, SpecEntry, SubmittedCandidate, Task } from './types.ts';

export interface MockSeed {
  path: string;
  mode: ProjectMode;
  features: Feature[];
  /** 功能流程边演示种子（features.json 可选顶层 flowEdges，0.1.0 主菜A；P4 切片给 mock 内存态
   *  初始值——采纳链路 features/flow 在它上面增删，graph 响应派生 missing 标注镜像内核口径）。
   *  缺省 = 无边（旧 seed 零迁移）。 */
  flowEdges?: GraphFlowEdge[];
  /** 代码层节点（模拟扫描产物）：目录与文件。 */
  code: GraphNode[];
  /** import 边 `[from, to]`：from 文件引用 to 文件（仓内相对路径）。 */
  imports: [string, string][];
  /** 外部依赖说明符（裸 import / node: 前缀 / @scope/pkg）。 */
  modules: string[];
  /** 文件 → 外部模块 的 import 边 `[file, specifier]`。 */
  moduleImports: [string, string][];
  /** dsh.client.inject 宿主注入边 `[client 入口文件, specifier]`（whale-scout 实况有、另两仓无）。 */
  injects: [string, string][];
  /**
   * events.jsonl 的初始内容（S4 dashboard 总览页演示用；只读项目被 mock 端强制为空——契约：
   * 只读项目事件不落盘）。`at` 用固定时刻：同一输入得到同一演示数据。
   */
  events?: ArchEvent[];
  /** 任务库演示数据（GET /api/tasks；只读项目恒空——协议口径：无 .archmap/ 就没有任务库）。 */
  tasks?: Task[];
  /** 坑库演示数据（GET /api/pits；只读项目恒空——协议口径；挂载 key 含 dir:/file:/feature: 三形态）。 */
  pits?: Pit[];
  /** 项目知识演示数据（GET /api/memory 的 project 层；只读项目恒空——协议口径）。 */
  memories?: Memory[];
  /**
   * 个人记忆演示数据（GET /api/memory 的 personal 层；跟人走——transport 实例级共享，
   * 与项目无关。合并全部 seed 的条目、按 id 去重）。
   */
  personalMemories?: Memory[];
  /** 文档库演示数据（GET /api/docs 的索引条目 + 正文；契约只读，mock 直接给内存态）。 */
  docs?: (DocEntry & { body: string })[];
  /** 需求库演示数据（GET /api/specs，M3 R1b D22）：specs 内存态初始内容；只读项目恒空。 */
  specs?: SpecEntry[];
  /** 收件箱候选演示种子（GET /api/inbox，M2 第 4 轮）：演示通道给静态候选（与 tasks/pits/docs
   *  同口径的演示数据）；规则真值由内核 + contract.py 断言。忽略记录是实例态（seed 不带）。
   *  `submitted`（M3 R1b D22-2）= agent 候选暂存演示（spec 起草四件 payload，SKILL.md 同结构）。 */
  inbox?: { candidates: InboxCandidate[]; submitted?: SubmittedCandidate[] };
  /** 体检记录演示种子（GET /api/checks，M2 第 5 轮）：checks.jsonl 的初始内容；mock 端按它
   *  派生 check 事件（时间线绿红演示）。三态真值由内核推导 + contract.py 断言。 */
  checkRecords?: CheckRecord[];
  /** 冲突预警演示种子（M3 R5b，D27）：静态给定的冲突信号（feature + 过检后改动的文档集 +
   *  基准=最近一次通过时刻）；GET /api/checks 的 features[].conflict（黄条/抽屉数据源）与
   *  GET /api/inbox 的 conflict 候选**同源**取这份 seed（镜像内核一处推导两处消费）。
   *  演示态不模拟文档 mtime 时序（判据③恒不触发同款注记）：复检归零按「该功能出现晚于
   *  base_at 的新通过记录即消」演示；真值在内核 + contract.py。 */
  conflicts?: MockConflictSeed[];
  /**
   * 版本管理演示种子（GET /api/history，M2 第 5 轮·后半）：.archmap/history/ 快照批次的初始
   * 内容，旧→新排列（mock 端反序成项目态，列表输出新→旧与内核一致）。批次 id 为固定 UTC
   * 紧凑形态（同一输入得到同一演示数据）；content 为演示文本（与 transport/mock.ts 的
   * 当前态文本同格式，diff 演示用）；task/pit 为恢复用的结构态（演示通道直推内存态——
   * 恢复落盘真值由内核 + contract.py 断言）。
   */
  history?: MockHistorySeed[];
  /** 「未提交」演示值（graph.uncommitted，D20）：git status --porcelain 行数模拟；缺省 0。 */
  uncommitted?: number;
  /**
   * 重锚演示（F5，默认不带）：模拟「layout.json 里存着改名前的旧坐标」——打开时把 stale 并入
   * 项目坐标，mock graph 端按 K8 口径报告失效比例与改名候选（见 transport/mock.ts）。仅 `?demo-reanchor=1` 装载。
   */
  reanchor?: { stale: Record<string, Pos>; mappings: [string, string][] };
}

/** 冲突预警演示种子（MockSeed.conflicts 条目，M3 R5b D27）。 */
export interface MockConflictSeed {
  /** 功能 id（该功能在 seed.features 里且配置了 check）。 */
  feature: string;
  /** 过检后改动的归属文档（字典序演示）。 */
  docs: string[];
  /** 基准 = 最近一次体检通过记录时刻（RFC 3339）。 */
  base_at: string;
}

/** 版本管理演示批次（MockSeed.history 条目）。 */
export interface MockHistorySeed {
  /** 批次 id（UTC 微秒紧凑时间戳形态，固定字符串）。 */
  id: string;
  /** RFC 3339 快照时刻。 */
  at: string;
  /** 触发快照的写端点名。 */
  op: string;
  files: {
    /** 项目根相对路径（`.archmap/…`）。 */
    path: string;
    /** 快照全文（演示文本，格式与 mock 当前态序列化一致）。 */
    content: string;
    /** 恢复用的结构态（演示通道按它回推内存态）。 */
    task?: Task;
    pit?: Pit;
  }[];
}

/** 由文件路径生成 `dir:` 与 `file:` 节点（目录按祖先链去重、按出现顺序）。 */
export function codeNodes(paths: string[]): GraphNode[] {
  const out: GraphNode[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      const key = `dir:${dir}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ key, kind: 'dir', label: parts[i - 1] });
      }
    }
    const key = `file:${p}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ key, kind: 'file', label: parts[parts.length - 1] });
    }
  }
  return out;
}

function whale(): MockSeed {
  const paths = [
    'index.js', 'client.js', 'selfcheck.mjs',
    'ops/nightshift.mjs', 'ops/doctor.mjs',
    'lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs', 'lib/triage.mjs', 'lib/rules.mjs',
    'lib/ledger.mjs', 'lib/mirror.mjs', 'lib/junction.mjs', 'lib/publish.mjs', 'lib/state.mjs', 'lib/util.mjs',
  ];
  return {
    path: 'mock://dsh-whale-scout',
    mode: 'initialized',
    features: [
      // check 字段（M2 第 5 轮 D16）：F1/F2/F6 配了体检命令（演示徽标三态），其余未配置（无徽标）。
      // owner 字段（M2 第 10 轮 D15）：F1/F6 归「阿鲸」、F2 归「小汐」，其余缺省无主（不落该键）。
      { id: 'F6', name: '夜班自动化', note: '22:00 · 步骤 0.5 进程体检', files: ['ops/nightshift.mjs', 'ops/doctor.mjs'], check: 'node ops/doctor.mjs --dry-run', owner: '阿鲸' },
      { id: 'F1', name: 'watchlist 采集', note: '微博 13 博主 · radar 兜底', files: ['lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs'], check: 'node --version', owner: '阿鲸' },
      { id: 'F2', name: '分诊漏斗', note: '规则 → 一预审 → LLM 二审', files: ['lib/triage.mjs', 'lib/rules.mjs'], check: 'node scripts/check-triage.mjs', owner: '小汐' },
      { id: 'F3', name: '月文件台账', note: '台账生成 · 断供兜底', files: ['lib/ledger.mjs'] },
      { id: 'F4', name: 'Obsidian 镜像', note: 'Junction 链接 · 增量同步', files: ['lib/mirror.mjs', 'lib/junction.mjs'] },
      { id: 'F5', name: '发布 / 通知', note: '成稿 → 投放', files: ['lib/publish.mjs'] },
      // 亮灯对比卡（S3-3 评审；D34 方向反转后改由 F5 承担）：演示选中被引用最多的末端功能 F4
      // （镜像），其引用方闭包覆盖 F3/F2/F1/F6/F0——压暗叙事需要对比对象——F5（发布/通知）
      // 没有任何入边（没有任何文件引用 publish），永远不在「谁引用我」的波及里，
      // 亮灯时作为「整场聚光里唯一未波及的暗卡」入画。
      { id: 'F0', name: '发布前自检', note: 'selfcheck 冒烟', files: ['selfcheck.mjs'] },
    ],
    code: codeNodes(paths),
    imports: [
      ['index.js', 'ops/nightshift.mjs'], ['index.js', 'lib/state.mjs'], ['client.js', 'lib/state.mjs'],
      ['selfcheck.mjs', 'lib/state.mjs'],
      ['ops/nightshift.mjs', 'ops/doctor.mjs'], ['ops/nightshift.mjs', 'lib/watchlist.mjs'],
      ['lib/watchlist.mjs', 'lib/fetch.mjs'], ['lib/watchlist.mjs', 'lib/radar.mjs'], ['lib/watchlist.mjs', 'lib/triage.mjs'],
      ['lib/radar.mjs', 'lib/fetch.mjs'], ['lib/fetch.mjs', 'lib/util.mjs'],
      ['lib/triage.mjs', 'lib/rules.mjs'], ['lib/triage.mjs', 'lib/ledger.mjs'],
      ['lib/ledger.mjs', 'lib/mirror.mjs'], ['lib/ledger.mjs', 'lib/publish.mjs'], ['lib/ledger.mjs', 'lib/state.mjs'],
      ['lib/mirror.mjs', 'lib/junction.mjs'], ['lib/mirror.mjs', 'lib/util.mjs'],
      // F0 的唯一流出边（放列表末尾：flows 聚合按首次出现排序，既有 F6→F1→… 的顺序不受扰动）。
      ['selfcheck.mjs', 'lib/watchlist.mjs'],
    ],
    modules: ['node:fs', 'node:https', 'zod'],
    moduleImports: [
      ['index.js', 'node:fs'],
      ['lib/fetch.mjs', 'node:https'],
      ['lib/watchlist.mjs', 'zod'],
    ],
    injects: [
      ['client.js', '@deepseek-ai/dsh-client-runtime'],
      ['client.js', '@deepseek-ai/dsh-web-server'],
    ],
    // dashboard 总览页「最近动态」的演示事件（S4）：固定时刻、按时间升序（events.jsonl 只追加，
    // 文件序即时间序）；feature/* 写操作继续按契约追加（transport/mock.ts）。
    events: [
      { at: '2026-11-09T23:04:47+08:00', kind: 'feature', actor: '你', sum: '更新功能「watchlist 采集」挂 3 文件', refs: { feature: 'F1' } },
      { at: '2026-11-10T21:31:02+08:00', kind: 'feature', actor: '你', sum: '创建功能「发布前自检」挂 1 文件', refs: { feature: 'F0' } },
      { at: '2026-11-10T21:42:11+08:00', kind: 'feature', actor: '你', sum: '创建功能「夜班自动化」挂 2 文件', refs: { feature: 'F6' } },
      { at: '2026-11-10T21:58:40+08:00', kind: 'layout', actor: '你', sum: '保存画布布局（6 张卡片的位置）' },
      { at: '2026-11-10T22:00:05+08:00', kind: 'scan', actor: 'engine', sum: '夜班扫描完成：16 文件 · 21 连线' },
    ],
    // 体检记录演示种子（M2 第 5 轮）：F1 通过（绿）、F2 先过再挂（红 + 时间线绿转红转折）、
    // F6 配了命令但从未体检（琥珀「还没体检过」）。check 事件由 mock 端按记录派生（同一 at）。
    checkRecords: [
      { at: '2026-11-13T09:00:00+08:00', feature: 'F1', cmd: 'node --version', ok: true, timeout: false, exit: 0,
        commit: null, changed: [], files: ['lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs'] },
      { at: '2026-11-13T09:02:00+08:00', feature: 'F2', cmd: 'node scripts/check-triage.mjs', ok: true, timeout: false, exit: 0,
        commit: null, changed: [], files: ['lib/triage.mjs', 'lib/rules.mjs'] },
      { at: '2026-11-13T21:30:00+08:00', feature: 'F2', cmd: 'node scripts/check-triage.mjs', ok: false, timeout: false, exit: 1,
        commit: null, changed: ['lib/rules.mjs'], files: ['lib/triage.mjs', 'lib/rules.mjs'] },
    ],
    // 冲突预警演示种子（M3 R5b，D27）：F2 最近一次通过（2026-11-13T09:02:00+08:00）之后，
    // 两份归属文档（分诊三层漏斗 / 分诊规则与例外）都被改过——画布黄条、抽屉说明与收件箱
    // conflict 候选同源消费这份 seed（复检归零 = F2 出现晚于 base_at 的新通过记录即消）。
    conflicts: [
      {
        feature: 'F2',
        docs: ['docs/design/分诊三层漏斗.md', 'docs/design/分诊规则与例外.md'],
        base_at: '2026-11-13T09:02:00+08:00',
      },
    ],
    // 「未提交」演示值（D20）：模拟 whale 演示仓有 3 项工作区改动未提交（状态条/总览提示用）。
    uncommitted: 3,
    // 版本管理演示种子（M2 第 5 轮·后半，D17）：三个写前快照批次，旧→新。
    // ① t1 的旧稿（任务详情「历史」段 + 与当前 diff 演示）；② features.json 配 check 之前的
    // 旧版（功能详情「历史」段演示）；③ 已删除任务 t9 全文（回收站反查 + 一键恢复演示）。
    // 文本格式与 transport/mock.ts 的当前态序列化一致（md + frontmatter / 2 空格 JSON）。
    history: [
      {
        id: '20261112T020000000000Z', at: '2026-11-12T10:00:00+08:00', op: 'task/update',
        files: [{
          path: '.archmap/tasks/t1.md',
          task: { id: 't1', title: '分诊阈值热更新', type: '实现', stage: '设计中', tri: '待分诊',
            planned: ['F2', 'F3'], actual: [], files: [], agent: '待派发', docs: [],
            body: '（旧稿）阈值方案待评审：先人工比对三档参数。' },
          content: [
            '---',
            'id: t1',
            'title: 分诊阈值热更新',
            'type: 实现',
            'stage: 设计中',
            'tri: 待分诊',
            'planned: [F2, F3]',
            'actual: []',
            'files: []',
            'agent: 待派发',
            'docs: []',
            '---',
            '（旧稿）阈值方案待评审：先人工比对三档参数。',
          ].join('\n'),
        }],
      },
      {
        id: '20261113T013000000000Z', at: '2026-11-13T09:30:00+08:00', op: 'feature/update',
        files: [{
          path: '.archmap/features.json',
          content: JSON.stringify({ version: 0, features: [
            { id: 'F6', name: '夜班自动化', note: '22:00 · 步骤 0.5 进程体检', files: ['ops/nightshift.mjs', 'ops/doctor.mjs'], check: 'node ops/doctor.mjs --dry-run' },
            { id: 'F1', name: 'watchlist 采集', note: '微博 13 博主 · radar 兜底', files: ['lib/watchlist.mjs', 'lib/radar.mjs', 'lib/fetch.mjs'] },
            { id: 'F2', name: '分诊漏斗', note: '规则 → 一预审 → LLM 二审', files: ['lib/triage.mjs', 'lib/rules.mjs'] },
            { id: 'F3', name: '月文件台账', note: '台账生成 · 断供兜底', files: ['lib/ledger.mjs'] },
            { id: 'F4', name: 'Obsidian 镜像', note: 'Junction 链接 · 增量同步', files: ['lib/mirror.mjs', 'lib/junction.mjs'] },
            { id: 'F5', name: '发布 / 通知', note: '成稿 → 投放', files: ['lib/publish.mjs'] },
            { id: 'F0', name: '发布前自检', note: 'selfcheck 冒烟', files: ['selfcheck.mjs'] },
          ] }, null, 2) + '\n',
        }],
      },
      {
        id: '20261114T000000000000Z', at: '2026-11-14T08:00:00+08:00', op: 'task/delete',
        files: [{
          path: '.archmap/tasks/t9.md',
          task: { id: 't9', title: '旧版采集去重脚本清理', type: '重构', stage: '未开工', tri: '不修',
            planned: ['F1'], actual: [], files: [], agent: '待派发', docs: [],
            body: '分诊结论：去重已由 lib/watchlist.mjs 接管，脚本下线。' },
          content: [
            '---',
            'id: t9',
            'title: 旧版采集去重脚本清理',
            'type: 重构',
            'stage: 未开工',
            'tri: 不修',
            'planned: [F1]',
            'actual: []',
            'files: []',
            'agent: 待派发',
            'docs: []',
            '---',
            '分诊结论：去重已由 lib/watchlist.mjs 接管，脚本下线。',
          ].join('\n'),
        }],
      },
    ],
    // 任务库演示数据（原型 :523-528 的六条任务语义，字段按协议定稿）。
    tasks: [
      { id: 't1', title: '分诊阈值热更新', type: '实现', stage: '实现中', tri: '可派发',
        planned: ['F2', 'F3'], actual: [], files: ['lib/triage.mjs', 'lib/rules.mjs'],
        agent: '鲸α', docs: ['docs/design/分诊三层漏斗.md'],
        body: '阈值改动不重启进程：rules.mjs 读配置节热生效。' },
      { id: 't2', title: '微博断供 → radar 直进台账', type: '修复', stage: '已归档', tri: '可派发',
        planned: ['F2', 'F3'], actual: ['F2', 'F3'], files: ['lib/radar.mjs', 'lib/ledger.mjs'],
        agent: '鲸α', docs: [],
        body: '断供兜底链路：radar 命中即落台账，不再等待微博源。' },
      { id: 't3', title: '镜像增量同步', type: '实现', stage: '未开工', tri: '可派发',
        planned: ['F4'], actual: [], files: [], agent: '待派发',
        docs: ['docs/adr/001-junction.md', 'docs/retired/旧镜像迁移.md'],
        body: '' },
      { id: 't4', title: '夜班进程体检收紧', type: '加固', stage: '验证中', tri: '可派发',
        planned: ['F6'], actual: ['F6'], files: ['ops/doctor.mjs'], agent: '鲸β', docs: ['docs/runbook/夜班体检.md'],
        body: '' },
      { id: 't5', title: '采集器并发重构', type: '重构', stage: '设计中', tri: '需人工',
        planned: ['F1'], actual: [], files: [], agent: '鲸γ', docs: [],
        body: '并发上限与退避策略需要人工拍板。' },
      { id: 't6', title: '台账 schema v2', type: '设计', stage: '未开工', tri: '待分诊',
        planned: ['F3'], actual: [], files: [], agent: '待派发', docs: [],
        body: '' },
      { id: 't7', title: '旧版 junction 巡检脚本清理', type: '重构', stage: '未开工', tri: '不修',
        planned: ['F4'], actual: [], files: [], agent: '待派发', docs: [],
        body: '分诊结论：junction 已由 lib/junction.mjs 接管，脚本保留只读即可。' },
    ],
    // 坑库演示数据（原型 :548-551 的 P1-P3 语义 + 一条未修演示 p4；挂载 key 按协议定稿三形态）。
    pits: [
      { id: 'p1', title: 'dsh web 热重载建假家', state: '已绕过',
        mounts: ['feature:F6', 'dir:ops'], src: '会话「坑=」标记 10-24', verify: 2, life: '已确认',
        why: '热重载会另建一份假 profile，junction 指过去就读不到真数据',
        how: 'junction 一律锚定真实 profile 目录；动夜班前先确认目标路径',
        vcmd: null, body: 'T4 在 11-05 踩中并按此绕过，夜班恢复。\n\n- 动夜班前先确认目标路径\n- junction 一律指向真实 profile 目录\n\n先看 `ops/doctor.mjs` 的输出再动手。' },
      { id: 'p2', title: '采集规则被构建转义串骗过', state: '已绕过',
        mounts: ['feature:F1', 'file:lib/watchlist.mjs'], src: '会话「坑=」标记 10-26', verify: 2, life: '已确认',
        why: '构建默认 ASCII 输出，中文被转成转义串，下游按字面匹配会落空',
        how: '构建参数固定 UTF-8 输出；采集规则别按转义串匹配',
        vcmd: null, body: '同上轮复验一次，均命中原文案。' },
      { id: 'p3', title: '包管理器拒收带盘符的链接路径', state: '已修',
        mounts: ['feature:F4', 'dir:lib'], src: 'git 记录 · rename 提交', verify: 3, life: '已强制',
        why: '链接依赖写绝对盘符路径时装不上',
        how: '链接一律写相对路径；验证命令在提交前拦截',
        vcmd: '! grep -nE "link:[A-Za-z]:/" package.json', body: '11-04 起连续三次验证通过。' },
      { id: 'p4', title: 'radar 兜底窗口期重复计数', state: '未修',
        mounts: ['file:lib/radar.mjs'], src: '', verify: 0, life: '试用',
        why: '兜底触发时上游还没落账，同一批次会计两次',
        how: '初步思路：以批次号去重（未验证）',
        vcmd: null, body: '现象只在夜班窗口出现过两次，待复现脚本。' },
      { id: 'p5', title: '分诊规则误杀中文条目', state: '未修',
        mounts: ['feature:F2'], src: '', verify: 0, life: '试用',
        why: '中文条目在规则层被当噪声丢掉，二审没收到',
        how: '初步思路：规则层对中文路由直接放行（未验证）',
        vcmd: null, body: '' },
    ],
    // 项目知识演示数据（原型 :595-598 的 M5-M8 语义；生命周期五态齐备，含一条已作废软删演示）。
    memories: [
      { id: 'm1', title: 'F3 月文件台账是 F4 镜像、F5 发布的唯一上游', kind: '项目模型', sub: '拓扑',
        why: '镜像和发布都只吃台账产物，改台账格式两边都会断',
        how: '改 F3 前先看「改动影响」两条下游', life: '已确认', auth: '仓库', inj: '按需',
        mounts: ['feature:F3'], src: '底图 · 自动出图', verify: 2, vcmd: null, ver: 1, prev: null, was: null,
        body: '11-05 底图刷新后复核仍成立。' },
      { id: 'm2', title: '数据格式标记 kb-scout-memory 不随改名变更（改了读不回旧台账）', kind: '项目策略', sub: '约束',
        why: '旧台账按这个标记回读，一改就全部失联',
        how: '重命名项目或模块时保留该标记字段', life: '已确认', auth: '用户', inj: '按需',
        mounts: ['feature:F3'], src: '用户拍板 · 会话 11-04', verify: 3, vcmd: null, ver: 1, prev: null, was: null,
        body: '' },
      { id: 'm3', title: '改 ops/ 前先跑 doctor --dry-run', kind: '项目策略', sub: '流程',
        why: '夜班链路脆弱，先体检再动手能挡住假家类问题',
        how: 'ops/ 下文件改动前执行 dry-run，结果贴进任务记录', life: '试用', auth: 'AI 推断', inj: '按需',
        mounts: ['feature:F6'], src: '会话观察 · T4 第 9 轮', verify: 1,
        vcmd: 'python -X utf8 ops/doctor.mjs --dry-run', ver: 2, prev: null, was: null,
        body: '11-06 T4 提交前 dry-run 拦下一次误改。' },
      { id: 'm4', title: '旧版 junction 巡检脚本可以整批删除', kind: '项目策略', sub: '约束',
        why: '当时以为脚本还有兜底职责', how: '（被坑库 p7 推翻）junction 已由 lib/junction.mjs 接管',
        life: '已作废', auth: 'AI 推断', inj: '按需', mounts: ['feature:F4'],
        src: '会话观察 10-28', verify: 0, vcmd: null, ver: 2, prev: null, was: '试用',
        body: '遗忘演示条目：软删保留在盘上，可一键恢复（回滚改回试用）。' },
      { id: 'm5', title: '采集规则禁止按构建转义串匹配', kind: '项目策略', sub: '约束',
        why: '构建默认 ASCII 输出会骗过字面匹配', how: '规则层一律按原文匹配；构建固定 UTF-8',
        life: '已强制', auth: '用户', inj: '常驻', mounts: ['feature:F1', 'file:lib/watchlist.mjs'],
        src: '坑库 p2 验证后升级', verify: 2, vcmd: null, ver: 1, prev: null, was: null,
        body: '' },
    ],
    // 个人记忆演示数据（原型 :591-594 的 M1-M4 语义；跟人走，跨项目同列）。
    personalMemories: [
      { id: 'm1', title: '中文沟通；主力环境 Windows + Git Bash', kind: '画像', sub: '语言与环境',
        why: '决定命令示例、路径分隔符与报错文案的写法',
        how: '示例按 Win / Git Bash 给；对话用中文', life: '已确认', auth: '用户', inj: '常驻',
        mounts: [], src: '画像设定 · 用户填写', verify: 0, vcmd: null, ver: 1, prev: null, was: null, body: '' },
      { id: 'm2', title: 'OpenCLI 开网页默认 --window background + --site-session ephemeral', kind: '协作策略', sub: '工具',
        why: '不弹可见窗口，也避免旧版常驻站点会话挂起',
        how: '凡是 OpenCLI 打开网页都带这两个参数', life: '已确认', auth: '用户', inj: '常驻',
        mounts: [], src: '仓库文件 · AGENTS.md', verify: 0, vcmd: null, ver: 1, prev: null, was: null, body: '' },
      { id: 'm3', title: '不说绝对：只说「截至某日、在哪些渠道内未发现」', kind: '协作策略', sub: '表达',
        why: '「没有 / 不存在」无法证伪，容易误导决策',
        how: '否定性结论一律带日期、渠道和盲区声明', life: '已确认', auth: '用户', inj: '常驻',
        mounts: [], src: '用户原话 · no-absolute-absence-claims', verify: 0, vcmd: null, ver: 1, prev: null, was: null, body: '' },
      { id: 'm4', title: 'WebSearch 配额耗尽时改走 raw 直连源', kind: '经历', sub: '工具',
        why: '搜索配额是硬上限，耗尽后继续搜只会空转',
        how: '调研类任务先看配额，耗尽就换直连源', life: '试用', auth: 'AI 推断', inj: '按需',
        mounts: [], src: '会话观察 · 11-07 搜索报错记录', verify: 1, vcmd: null, ver: 1, prev: null, was: null, body: '' },
    ],
    // 演示 mtime 时基（走查直修③，2026-11-22）：六档值整体平移在 2026-11-16 10:40 ~
    // 2026-11-20 22:46（偏移 -4_233_600，旧基 2027-01-04~08 是未来日期，与同演示「最近动态」
    // 的 2026-11 事件互相矛盾）。相对次序与各档间距、以及「mtime 晚于最近一次体检通过」的
    // stale_docs 判据关系（transport/mock.ts）原样保留——整基平移，不单点改值。
    docs: [
      { path: 'docs/README.md', dir: '', title: 'README', type: '未标', status: '生效', mounts: [], mtime: 1_795_056_000, inferred: true,
        body: '# whale-scout 文档\n\n本目录是文档库的绑定目录（协议缺省 docs/）。\n' },
      { path: 'docs/adr/001-junction.md', dir: 'adr', title: 'NTFS junction 决策', type: 'ADR', status: '生效', mounts: ['F4'], mtime: 1_794_969_600, inferred: false,
        // F8 门面批 md 渲染演示正文：块级要素齐备 + 三类恶意样例（script/onerror/javascript: 链接，
        // ui_smoke 断言全剥不执行）。示意图指向站点根 /index.html——渲染层按文档目录解析后
        // 以页面基址请求，加载必失败但不产生 404 请求（断言图片失败占位且 console error 保持 0）。
        body: '## 背景\n\nLinux symlink 在 Windows 需要开发者模式特权。\n\n## 决策\n\n采用 NTFS junction（mklink /J），不申请特权。\n'
          + '\n### 处置\n\n```sh\ncmd /c rmdir mirror-link\n```\n\n| 场景 | 处置 |\n| --- | --- |\n| 链接失效 | 删 junction 重建 |\n| 目标搬移 | 重锚到新位置 |\n'
          + '\n- 变更前先通知使用方\n- 重建后回归验证\n  - 采集与台账都读这条链接\n\n> 参考：删除 junction 不会删到目标目录的内容。\n\n~~symlink 方案~~ 已废弃，详见 [鲸瞰工作台主页](https://example.com/whale-scout)。\n'
          + '\n<script>alert(\'md-xss-script\')</script><img src="data:image/png;base64,AAAA" onerror="window.__md_xss_onerror=1"><a href="javascript:alert(\'md-xss-js\')">恶链样例</a>\n\n![部署示意](/index.html)\n' },
      { path: 'docs/design/分诊三层漏斗.md', dir: 'design', title: '分诊三层漏斗怎么走', type: '设计', status: '生效', mounts: ['F2'], mtime: 1_795_142_400, inferred: false,
        body: '规则层 → 一预审 → 二审，任何一层有结论就落地，不许跳层。\n' },
      { path: 'docs/design/分诊规则与例外.md', dir: 'design', title: '分诊规则与例外口径', type: '设计', status: '生效', mounts: ['F2'], mtime: 1_795_186_000, inferred: false,
        body: '（体检通过后补写的例外口径——规则层直放的两种情况。）\n' },
      { path: 'docs/runbook/夜班体检.md', dir: 'runbook', title: '夜班进程体检处置手册', type: 'runbook', status: '生效', mounts: ['F6'], mtime: 1_794_883_200, inferred: false,
        body: '体检失败先看 ops/doctor.mjs 的输出，再按手册逐条处置。\n' },
      { path: 'docs/runbook/发布回滚.md', dir: 'runbook', title: '发布回滚步骤', type: 'runbook', status: '草稿', mounts: ['F5'], mtime: 1_794_796_800, inferred: false,
        body: '（草稿）回滚顺序待与发布轨核对。\n' },
    ],
    // 需求库演示数据（M3 R1b D22）：一条工作台档案里的需求（「需求」一等类型；R2 文档库合并
    // 呈现 + 阅读页验收条目骨架演示素材——条目为空骨架如实、结论矩阵随 R4）。
    specs: [
      { id: 's1', title: '微博断供兜底需求', type: '功能需求', status: '评审中', mounts: ['feature:F1', 'feature:F3'],
        body: '## 背景\n\n微博源不稳，断供时台账会缺块。\n\n## 目标\n\nradar 兜底直进台账，断供不缺数。\n\n## 边界\n\n只管微博源；其他源不在本需求内。\n',
        mtime: 1_795_142_400 },
    ],
    // 收件箱候选演示种子（M2 第 4 轮）：四类候选齐备（聚簇/文档引用失联/坑验证提醒/任务停滞），
    // 忽略记录是实例态。候选为静态演示数据（与 tasks/pits/docs 同口径），采纳组合 mock 自身写端点。
    // submitted（M3 R2）：一条 spec 起草候选（起草四件 payload 结构 = skill SKILL.md 指引同款），
    // 采纳链路演示素材：spec/create → feature/update 验收条目 → task/create 带 covers → dismiss。
    // submitted（M3 R6b）：一条 harvest 会话采收候选（逐条目 payload 结构 = SKILL.md 指引同款），
    // 采纳链路演示素材：memory/create（决策）→ pit/create（坑）→ task/create（待办）→ dismiss。
    inbox: {
      submitted: [
        {
          id: 'spec:1', type: 'spec', title: 'radar 兜底直进台账（起草包）', by: 'agent',
          at: '2026-11-14T09:00:00+08:00',
          payload: {
            spec: {
              title: 'radar 兜底直进台账', type: '功能需求', status: '草稿',
              mounts: ['feature:F1', 'feature:F3'],
              body: '## 背景\n\n微博源断供时台账缺块（坑库 p4 同源）。\n\n## 目标\n\nradar 兜底命中即直进台账，断供不缺数、不重复计数。\n',
            },
            questions: [
              '兜底触发那一批，上限窗口取多久（分钟数）？',
              '「兜底来源」在台账里要不要单列一列？',
            ],
            acceptance: [
              { feature: 'F1', text: '兜底触发时同一批次只计一次（按批次号去重）', source: '.archmap/specs/新需求#验收-1', check: 'node --version', level: 'unit' },
              { feature: 'F3', text: '兜底写入的台账行带「兜底」来源标记', source: '.archmap/specs/新需求#验收-2', level: 'scenario' },
            ],
            tasks: [
              { title: 'radar 兜底按批次号去重', type: '实现', planned: ['F1'], files: ['lib/radar.mjs'], docs: [], covers: [0], body: '坑 p4 的解法落地；改前先看坑库 p4。' },
              { title: '台账兜底来源标记', type: '实现', planned: ['F3'], files: ['lib/ledger.mjs'], docs: [], covers: [1], body: '' },
            ],
          },
        },
        {
          id: 'harvest:1', type: 'harvest', title: '雷达兜底这轮活儿的采收包', by: 'agent',
          at: '2026-11-20T16:30:00+08:00',
          payload: {
            items: [
              { kind: 'decision', title: '断供判定以批次号为唯一去重键', mounts: ['feature:F1'],
                body: '断供窗口内同一批次可能重复投递；台账只认批次号第一次出现，后续按幂等丢弃。' },
              { kind: 'pit', title: 'Windows 下批次文件名大小写不敏感导致去重漏判', state: '未修',
                mounts: ['file:lib/radar.mjs'], why: '同名不同大小写的批次文件在 Linux 演示环境去重正常、Windows 本地漏判。',
                how: '去重键统一 lower-case 后再比对（已验证一次）。', src: '本轮会话' },
              { kind: 'todo', title: '给批次去重补一条体检命令', type: '修复', planned: ['F1'],
                files: ['lib/radar.mjs'], docs: [], body: '解法落地后把去重断言固化成可跑的体检。' },
            ],
          },
        },
          // 功能图候选演示（P4 收件箱切片）：kind=generate 的 payload 结构 = 内核 inbox/submit
          // 轻量准入同款（features[{name,description,files}]/flowEdges[{id,from,to,label}]/tasks）
          // + 宿主编排附带的 rationale/meta（apps/dsh-plugin orchestrate.ts 组装形态）。
          // 采纳链路演示素材：feature/create ×2 → features/flow → task/create → dismiss。
        {
          id: 'generate:1', type: 'generate', title: 'AI 功能图候选：2 个功能 + 2 条流程边', by: 'dsh-spyhop',
          at: '2026-11-11T09:30:00+08:00',
          payload: {
            features: [
              { name: '断供兜底台账', description: 'radar 兜底命中后直进台账，断供不缺数、不重复计数', files: ['lib/radar.mjs', 'lib/ledger.mjs'] },
              { name: '镜像发布链', description: '月台账成稿后走 Obsidian 镜像并通知发布', files: ['lib/mirror.mjs', 'lib/publish.mjs', 'lib/state.mjs'] },
            ],
            flowEdges: [
              { id: 'gen:1:e0', from: '断供兜底台账', to: '镜像发布链', label: '台账成稿后触发镜像' },
              { id: 'gen:1:e1', from: '镜像发布链', to: 'F0', label: '发布前先过自检' },
            ],
            tasks: [
              { title: '镜像发布链补一段成稿冒烟', type: '验证', planned: ['F1'], files: ['lib/publish.mjs'], docs: [], body: '成稿后到发布之间补一条用户视角冒烟。' },
            ],
            rationale: '按「采集 → 台账 → 镜像 → 发布」主线聚簇，兜底闭环独立成功能。',
            meta: {
              source: 'dsh-spyhop/generate-produce', via: 'host-service',
              validation: { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 }, seedTruncated: false,
            },
          },
        },
      ],
      candidates: [
        {
          id: 'cluster:lib', type: 'cluster', project: 'mock://dsh-whale-scout',
          title: 'lib/ 下有 2 个文件还没有归属功能',
          suggest: '建议把这组文件归成一个功能（建议名「lib」）；范围想改就用「改后采纳」去画布调整。',
          evidence: ['lib/state.mjs（未归属任何功能）', 'lib/util.mjs（未归属任何功能）'],
          adopt: { endpoint: '/api/feature/create', body: { name: 'lib', files: ['lib/state.mjs', 'lib/util.mjs'] } },
        },
        {
          id: 'docref:t3', type: 'docref', project: 'mock://dsh-whale-scout',
          title: '任务「镜像增量同步」引用的文档有 1 篇已找不到',
          suggest: '把引用改到文档的新位置（「改后采纳」去任务库改），或清理失联引用（采纳=清理）。',
          evidence: ['docs/retired/旧镜像迁移.md（文件已不存在）', '现存引用 1 篇 · 失联 1 篇'],
          adopt: { endpoint: '/api/task/update', body: { id: 't3', docs: ['docs/adr/001-junction.md'] } },
        },
        {
          id: 'pitverify:p4', type: 'pitverify', project: 'mock://dsh-whale-scout',
          title: '坑「radar 兜底窗口期重复计数」未修，已 14 天没有记过验证',
          suggest: '确认它仍未修就记一次验证（采纳=记一次验证）；其实已修/已绕过就去坑库改状态。',
          evidence: ['状态：未修', '没有任何记录，按文件时刻 2026-10-31 起算', '已验证 0 次'],
          adopt: { endpoint: '/api/pit/update', body: { id: 'p4', verify: 1 } },
        },
        {
          id: 'taskstall:t3', type: 'taskstall', project: 'mock://dsh-whale-scout',
          title: '任务「镜像增量同步」停在「可派发」已 9 天没有动静',
          suggest: '去任务库跟进这条任务：派发、改分诊或归档（「改后采纳」直达）。',
          evidence: ['分诊：可派发 · 阶段：未开工 · 负责人：待派发', '最近一次记录：2026-11-05T03:00:00Z（创建任务「镜像增量同步」）', '已停滞 9 天'],
          adopt: null,
        },
      ],
    },
  };
}

function hippo(): MockSeed {
  const paths = [
    'src/index.ts', 'src/core/paths.ts', 'src/session/capture.ts', 'src/memory/ingest.ts',
    'src/memory/recall.ts', 'src/memory/embed.ts', 'src/memory/soft-delete.ts',
    'web/src/main.tsx', 'web/src/RightPanel.tsx',
  ];
  return {
    path: 'mock://dsh-hippo',
    mode: 'readonly',
    features: [
      { id: 'H1', name: '记忆写入', note: '会话 → 候选记忆', files: ['src/session/capture.ts', 'src/memory/ingest.ts'] },
      { id: 'H2', name: '召回', note: '相似判例检索', files: ['src/memory/recall.ts', 'src/memory/embed.ts'] },
      { id: 'H3', name: '遗忘审批', note: '软删 + 审批门', files: ['src/memory/soft-delete.ts'] },
      { id: 'H4', name: '右栏视图', note: 'dsh web 插件 UI', files: ['web/src/RightPanel.tsx'] },
    ],
    code: codeNodes(paths),
    imports: [
      ['src/index.ts', 'src/session/capture.ts'], ['src/index.ts', 'src/core/paths.ts'],
      ['src/session/capture.ts', 'src/memory/ingest.ts'], ['src/memory/ingest.ts', 'src/memory/embed.ts'],
      ['src/memory/ingest.ts', 'src/core/paths.ts'], ['src/memory/recall.ts', 'src/memory/embed.ts'],
      ['src/memory/soft-delete.ts', 'src/memory/recall.ts'], ['web/src/RightPanel.tsx', 'src/memory/recall.ts'],
      ['web/src/main.tsx', 'web/src/RightPanel.tsx'],
    ],
    modules: ['node:path', 'cordis', 'react'],
    moduleImports: [
      ['src/core/paths.ts', 'node:path'],
      ['src/index.ts', 'cordis'],
      ['web/src/main.tsx', 'react'],
    ],
    injects: [],
    // 只读项目没有 .archmap/ ⇒ 无任务库（协议口径）；文档库走缺省绑定 docs/ 照常可读。
    docs: [
      { path: 'docs/memory-ingest.md', dir: '', title: '记忆写入链路', type: '设计', status: '生效', mounts: ['H1'], mtime: 1_795_056_000, inferred: false,
        body: '会话 → 候选记忆 → 查重 → 入库。\n' },
      { path: 'docs/adr/002-soft-delete.md', dir: 'adr', title: '软删与审批门', type: 'ADR', status: '草稿', mounts: ['H3'], mtime: 1_794_969_600, inferred: false,
        body: '遗忘 = 软删 + 审批门，可回滚。\n' },
    ],
  };
}

function anyfind(): MockSeed {
  const paths = [
    'src-tauri/src/main.rs', 'src-tauri/src/hotkey.rs', 'src-tauri/src/indexer.rs',
    'core/anyfind-core/src/lib.rs', 'core/anyfind-core/src/query.rs', 'core/anyfindd/src/main.rs',
  ];
  return {
    path: 'mock://anyfind',
    mode: 'readonly',
    features: [
      { id: 'A1', name: '文件索引', note: 'Everything SDK', files: ['src-tauri/src/indexer.rs', 'core/anyfind-core/src/lib.rs'] },
      { id: 'A2', name: 'AI 记忆检索', note: '自然语言查本机文件', files: ['core/anyfind-core/src/query.rs'] },
      { id: 'A3', name: 'Tauri 外壳 · 全局热键', note: 'Alt+F 唤起', files: ['src-tauri/src/main.rs', 'src-tauri/src/hotkey.rs'] },
    ],
    code: codeNodes(paths),
    imports: [
      ['src-tauri/src/main.rs', 'src-tauri/src/hotkey.rs'], ['src-tauri/src/main.rs', 'src-tauri/src/indexer.rs'],
      ['src-tauri/src/indexer.rs', 'core/anyfind-core/src/lib.rs'], ['core/anyfind-core/src/query.rs', 'core/anyfind-core/src/lib.rs'],
      ['core/anyfindd/src/main.rs', 'core/anyfind-core/src/query.rs'],
    ],
    modules: ['tokio', 'serde', 'windows-sys'],
    moduleImports: [
      ['src-tauri/src/indexer.rs', 'windows-sys'],
      ['core/anyfindd/src/main.rs', 'tokio'],
      ['core/anyfind-core/src/lib.rs', 'serde'],
    ],
    injects: [],
    docs: [
      { path: 'docs/indexer-notes.md', dir: '', title: 'indexer 笔记', type: '未标', status: '生效', mounts: ['A1'], mtime: 1_795_056_000, inferred: false,
        body: 'Everything SDK 的回调在 UI 线程之外。\n' },
    ],
  };
}

/** 每次调用返回新副本，mock 状态互不污染。 */
export function mockSeeds(): MockSeed[] {
  return [whale(), hippo(), anyfind()];
}

/**
 * 重锚演示 seeds（`?mock=1&demo-reanchor=1`，F5）：whale-scout 的 layout.json 里存着 6 个坐标，
 * 其中 2 个是改名前的旧文件（lib/deprecated.mjs、lib/legacy.mjs 已不在图里）——失效 2/6 ≈ 33%，
 * 越过 K8 的 30% 口径；改名候选由演示映射给出。hippo/anyfind 保持原样（多项目下横幅只报失效项目）。
 */
export function reanchorDemoSeeds(): MockSeed[] {
  const w = whale();
  // 重锚演示不带冲突预警素材（M3 R5b 起 whale seed 默认带 conflict:F2 黄条）：黄条会撑高
  // F2 功能卡，把该列文件卡的自动版式往下推、挤占演示坐标 (296,220) 触发防重叠错位——
  // 两个演示各考各的，互不掺对方素材。
  w.conflicts = undefined;
  w.reanchor = {
    stale: {
      'feature:F1': { x: 40, y: 40 },
      'feature:F2': { x: 296, y: 40 },
      'feature:F3': { x: 552, y: 40 },
      'file:lib/state.mjs': { x: 40, y: 220 },
      'file:lib/deprecated.mjs': { x: 296, y: 220 },
      'file:lib/legacy.mjs': { x: 552, y: 220 },
    },
    mappings: [
      ['file:lib/deprecated.mjs', 'file:lib/watchlist.mjs'],
      ['file:lib/legacy.mjs', 'file:lib/util.mjs'],
    ],
  };
  return [w, hippo(), anyfind()];
}

/**
 * 全景追溯演示 seeds（`?mock=1&demo-trace=1`，0.1.1 P3）：whale 的任务层加 200 条批量演示任务
 * （不挂功能不点名文件——保持 whale 既有 7 条任务与四层连线原样），四层合计 227 个节点越过
 * 全景追溯的大仓保护线（200 个，TRACE_NODE_MAX）——进图即按层折叠：任务层（207 个，节点最多）
 * 先折成一张「▸ 任务 207 个」折叠卡，用来演示「点折叠卡展开 / 层名旁『折叠』收起」与折叠卡代亮。
 * 另挂一条协议流程边（F1→F2），让流程边（主角）与层间连边（半透明）两种连线在同屏对照。
 * hippo/anyfind 保持原样（多项目演示里只有 whale 越线）。
 */
export function traceDemoSeeds(): MockSeed[] {
  const w = whale();
  w.tasks = [...(w.tasks ?? []), ...Array.from({ length: 200 }, (_, i) => ({
    id: `t${100 + i}`, title: `批量演示任务 ${i + 1}`, type: '实现', stage: '未开工', tri: '待分诊',
    planned: [], actual: [], files: [], agent: '待派发', docs: [], body: '',
  }))];
  w.flowEdges = [{ id: 'te1', from: 'F1', to: 'F2', label: '采集完进分诊' }];
  return [w, hippo(), anyfind()];
}

/**
 * 活动热度演示 seeds（`?mock=1&demo-heat=1`，0.2.0 P4）：whale 的事件流叠三条**时刻相对装载
 * 当下**的事件（固定日期会被 7 天时间窗甩出去——热度窗口按「最近 N 天」现算）：
 * ① refs.feature=F1、② refs.file=F1 挂载文件（两条命中 F1 = 「最近动过 2 次」，顺带演示
 * refs 两路命中）；③ refs.feature=F2 十天前（超窗——F2 不出热度角标，反例现场）。
 * hippo/anyfind 保持原样（只读项目无事件 = 无热度角标的如实现场）。
 */
export function heatDemoSeeds(): MockSeed[] {
  const w = whale();
  const at = (daysAgo: number, hour: number) => {
    const d = new Date(Date.now() - daysAgo * 86_400_000);
    d.setHours(hour, 32, 0, 0);
    return d.toISOString();
  };
  w.events = [...(w.events ?? []),
    { at: at(1, 10), kind: 'feature', actor: '你', sum: '更新功能「watchlist 采集」挂 4 文件', refs: { feature: 'F1' } },
    { at: at(2, 9), kind: 'task', actor: '鲸α', sum: '领取任务「采集器并发重构」', refs: { task: 't5', file: 'lib/watchlist.mjs' } },
    { at: at(10, 21), kind: 'feature', actor: '你', sum: '更新功能「分诊漏斗」挂 2 文件', refs: { feature: 'F2' } },
  ];
  return [w, hippo(), anyfind()];
}
