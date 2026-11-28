/**
 * 纯 mock 传输：在内存里按契约（docs/api-contract.md）实现前端用到的端点与错误码，
 * 供 `?mock=1` 开发与单测使用，不连内核、不碰磁盘。graph 额外带代码层（模拟扫描产物）。
 * 工作区端点（S5）与 source/bind（P2）同语义：写走覆盖写、事件追加、错误码一致；项目 id 是 `mock://` 形态，
 * path 只做非空检查（内核侧才做绝对路径校验——契约 §workspace 的文件系统规则属内核）。
 */
import type { AcceptanceEntry, ArchEvent, Camera, CheckRecord, CheckRunResult, CheckWaiveResult, DocEntry, Feature, FlowUpsert, Graph, GraphEdge, GraphFlowEdge, GraphNode, HistoryBatch, InboxCandidate, InboxDismissed, Memory, Pit, Pos, ProjectMode, ReanchorMapping, SpecEntry, SubmittedCandidate, Task, TaskRisk, TaskSubmitResult, WorkorderResult } from '../model/types.ts';
import { createSseConsumer, formatSseFrame } from '../events.ts';
import { mockSeeds, type MockConflictSeed, type MockHistorySeed, type MockSeed } from '../model/mockdata.ts';
import { workspaceNameError } from '../workspace.ts';
import { validateCheckCmd } from '../checks.ts';
import { sourceFormatOk } from '../specs.ts';
import { mountHitsScope } from '../pit.ts';
import { SKILL_TARGET_IDS, type SkillTarget } from '../skillpanel.ts';
import { KernelError, isRecord, type EventStreamHandler, type EventStreamHandle, type Transport } from './types.ts';

export interface MockProject {
  seed: MockSeed;
  mode: ProjectMode;
  exclude: string[];
  positions: Record<string, Pos>;
  camera: Camera | null;
  /** sources.json 的 libs 内存态（P2 source/bind 同语义；初值 = 协议缺省四键）。 */
  libs: Record<string, string>;
  /** events.jsonl 的内存态（只读项目恒空——契约：只读项目事件不落盘）。 */
  events: ArchEvent[];
  /** 任务库内存态（M2：只读项目恒空——协议口径；任务 id 与磁盘 `<id>.md` 同构）。 */
  tasks: Task[];
  /** 坑库内存态（M2 第 3 轮：只读项目恒空——协议口径；坑 id 与磁盘 `<id>.md` 同构）。 */
  pits: Pit[];
  /** 需求库内存态（M3 R1b D22：只读项目恒空——协议口径；specs 目录不进骨架，首个 create 前为空）。 */
  specs: SpecEntry[];
  /** 项目知识层内存态（M2 第 3 轮：只读项目恒空——协议口径；记忆 id 与磁盘 `<id>.md` 同构）。 */
  memories: Memory[];
  /** 暂停学习/暂停注入开关（.archmap/memory.json 的内存态；缺失 = 都不暂停）。 */
  prefs: { learn_paused: boolean; inject_paused: boolean };
  /** 收件箱忽略记录（.archmap/inbox.json 的内存态，M2 第 4 轮；候选本体是 seed 静态演示数据）。 */
  dismissed: InboxDismissed[];
  /** 收件箱 agent 候选暂存（M3 R1b D22-2：seed 静态演示 + inbox/submit 追加的实例态，只追加）。 */
  submitted: SubmittedCandidate[];
  /** 体检记录（.archmap/checks.jsonl 的内存态，M2 第 5 轮；只追加）。 */
  checks: CheckRecord[];
  /** 版本管理快照批次（.archmap/history/ 的内存态，M2 第 5 轮·后半；新→旧；只追加）。 */
  history: MockHistorySeed[];
  /** 功能流程边（features.json 可选顶层 flowEdges 的内存态，0.1.0 主菜A / P4 切片；初值 =
   *  seed.flowEdges，features/flow 在其上增删；graph 响应派生 missing 标注镜像内核口径）。 */
  flowEdges: GraphFlowEdge[];
}

/** 工作区的 mock 内存态：按宿主项目索引；文件按 name 索引 → 内存里按小写 name 归一键。 */
export interface MockWorkspace {
  name: string;
  projects: unknown[];
  savedAt: string;
}

export interface MockKernel extends Transport {
  readonly projects: Map<string, MockProject>;
  readonly workspaces: Map<string, Map<string, MockWorkspace>>;
  /** 个人记忆层（M2 第 3 轮：跟人走——transport 实例级共享，跨项目同列；演示态）。 */
  readonly personalMemories: Memory[];
}

const ROUTES: [string, string][] = [
  ['GET', '/api/health'],
  ['GET', '/api/skill/status'],
  ['POST', '/api/skill/install'],
  ['POST', '/api/project/open'],
  ['POST', '/api/project/init'],
  ['GET', '/api/graph'],
  ['GET', '/api/layout'],
  ['GET', '/api/events'],
  ['GET', '/api/events/stream'],
  ['POST', '/api/events/progress'],
  ['POST', '/api/layout/save'],
  ['POST', '/api/source/bind'],
  ['POST', '/api/feature/create'],
  ['POST', '/api/features/flow'],
  ['POST', '/api/feature/update'],
  ['POST', '/api/feature/delete'],
  ['POST', '/api/reanchor/confirm'],
  ['GET', '/api/workspace/list'],
  ['POST', '/api/workspace/save'],
  ['POST', '/api/workspace/load'],
  ['POST', '/api/workspace/delete'],
  ['GET', '/api/tasks'],
  ['POST', '/api/task/create'],
  ['POST', '/api/task/update'],
  ['POST', '/api/task/delete'],
  ['GET', '/api/task/workorder'],
  ['POST', '/api/task/claim'],
  ['POST', '/api/task/submit'],
  ['GET', '/api/docs'],
  ['GET', '/api/doc'],
  ['GET', '/api/pits'],
  ['POST', '/api/pit/create'],
  ['POST', '/api/pit/update'],
  ['POST', '/api/pit/delete'],
  ['GET', '/api/memory'],
  ['POST', '/api/memory/create'],
  ['POST', '/api/memory/update'],
  ['POST', '/api/memory/delete'],
  ['POST', '/api/memory/prefs'],
  ['GET', '/api/inbox'],
  ['POST', '/api/inbox/dismiss'],
  ['POST', '/api/inbox/submit'],
  ['GET', '/api/checks'],
  ['POST', '/api/checks/run'],
  ['POST', '/api/checks/waive'],
  ['POST', '/api/diff/affected'],
  ['GET', '/api/history'],
  ['GET', '/api/history/item'],
  ['POST', '/api/history/restore'],
  ['GET', '/api/replay'],
  ['GET', '/api/report'],
  ['GET', '/api/specs'],
  ['POST', '/api/spec/create'],
  ['POST', '/api/spec/update'],
  ['POST', '/api/spec/delete'],
];

const NODE_KEY = /^(feature|file|dir):/;
const WORKSPACE_LAYERS = ['feature', 'code'];
const WORKSPACE_MODES = ['badge', 'work'];
const SELECTED_PREFIXES = ['feature:', 'file:', 'dir:'];
/** sources.json 的协议缺省 libs（PLAN §4.4；与内核 SourcesFile::default 同值）。 */
const DEFAULT_LIBS: Record<string, string> = {
  docs: 'docs/', tasks: '.archmap/tasks/', pits: '.archmap/pits/', memory: '.archmap/memory/',
};

/** 图里全部节点 key（重锚失效判定用：已存坐标的 key 不在图里 = 失效）。 */
function nodeKeys(g: Graph): Set<string> {
  return new Set(g.nodes.map((n) => n.key));
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function badParam(message: string): KernelError {
  return new KernelError('bad_param', message, 400);
}

/** seed → 契约 graph（feature 层 + 模拟扫描的代码层：file/dir/module 节点与 import/inject 边）。 */
export function graphOf(seed: MockSeed, project: string): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const mounts: Record<string, number> = {};
  const keys = new Set<string>();
  const add = (n: GraphNode) => {
    if (!keys.has(n.key)) {
      keys.add(n.key);
      nodes.push(n);
    }
  };
  for (const f of seed.features) {
    add({ key: `feature:${f.id}`, kind: 'feature', label: f.name });
  }
  for (const n of seed.code) add(n);
  for (const spec of seed.modules) {
    add({ key: `module:${spec}`, kind: 'module', label: spec });
  }
  for (const f of seed.features) {
    const files = [...new Set(f.files)];
    for (const file of files) {
      add({ key: `file:${file}`, kind: 'file', label: file.split('/').pop() ?? file });
      edges.push({ from: `feature:${f.id}`, to: `file:${file}`, kind: 'mount' });
    }
    mounts[f.id] = files.length;
  }
  for (const [from, to] of seed.imports) {
    edges.push({ from: `file:${from}`, to: `file:${to}`, kind: 'import' });
  }
  for (const [from, spec] of seed.moduleImports) {
    edges.push({ from: `file:${from}`, to: `module:${spec}`, kind: 'import' });
  }
  for (const [entry, spec] of seed.injects) {
    add({ key: `file:${entry}`, kind: 'file', label: entry.split('/').pop() ?? entry });
    add({ key: `module:${spec}`, kind: 'module', label: spec });
    edges.push({ from: `file:${entry}`, to: `module:${spec}`, kind: 'inject' });
  }
  return {
    project,
    layers: ['feature', 'code'],
    detail: ['dir', 'file'],
    features: seed.features.map((f) => ({ ...f, files: [...f.files] })),
    nodes,
    edges,
    mounts,
    head: null,
    dirty: false,
    // 未提交数（D20，M2 第 5 轮·后半）：演示仓给 seed 值；只读形态无仓 → null。
    uncommitted: seed.mode === 'initialized' ? (seed.uncommitted ?? 0) : null,
    reanchor: false,
    timings: { scan_ms: 0, parse_ms: 0, graph_ms: 0, total_ms: 0 },
  };
}

export function createMockTransport(
  seeds: MockSeed[] = mockSeeds(),
  opts: { noStream?: boolean } = {},
): MockKernel {
  const projects = new Map<string, MockProject>();
  const workspaces = new Map<string, Map<string, MockWorkspace>>();
  /** 事件流订阅者（P6 假流）：项目 → 逐订阅者的帧文本入口；写动作追加事件即推给全部订阅者。 */
  const streamSubs = new Map<string, Set<(text: string) => void>>();
  // 个人记忆层（跟人走）：transport 实例级共享，合并全部 seed 的演示条目（按 id 去重保序）。
  const personalMemories: Memory[] = [];
  for (const seed of seeds) {
    for (const m of seed.personalMemories ?? []) {
      if (!personalMemories.some((x) => x.id === m.id)) personalMemories.push(structuredClone(m));
    }
  }
  // /spyhop 使用说明安装（0.2.0 P9，演示态）：固定四态齐全——claude 未装 / zcode 已装（与源
  // 指纹一致）/ dsh 装过但版本不一致（可更新）/ agents 工具目录不存在（装不了）。install 在
  // 内存里翻成 installed（agents 恒 404，镜像内核 skill_parent_missing）。与内核同口径：
  // 状态属「这台工具」不属项目，transport 实例级一份。
  const SKILL_SRC_FP = '1a2b3c4d5e6f7081';
  const SKILL_FILES = ['SKILL.md', 'spyhop.py', 'README.md'];
  const skillTargets: SkillTarget[] = [
    { id: 'claude', tool_dir: '.claude', parent: 'C:\\Users\\demo\\.claude', path: 'C:\\Users\\demo\\.claude\\skills\\spyhop', state: 'not_installed', fingerprint: null, existing: 0 },
    { id: 'zcode', tool_dir: '.zcode', parent: 'C:\\Users\\demo\\.zcode', path: 'C:\\Users\\demo\\.zcode\\skills\\spyhop', state: 'installed', fingerprint: SKILL_SRC_FP, existing: 3 },
    { id: 'dsh', tool_dir: '.dsh', parent: 'C:\\Users\\demo\\.dsh', path: 'C:\\Users\\demo\\.dsh\\skills\\spyhop', state: 'outdated', fingerprint: '0f9e8d7c6b5a4321', existing: 3 },
    { id: 'agents', tool_dir: '.agents', parent: 'C:\\Users\\demo\\.agents', path: 'C:\\Users\\demo\\.agents\\skills\\spyhop', state: 'no_parent', fingerprint: null, existing: 0 },
  ];
  // 内置技能包清单（2026-11-28 补强，镜像内核 packages[]）：首版恰一条自带的 /spyhop。
  const skillPackages = [
    { id: 'spyhop', name: '/spyhop', origin: 'self', license: 'Apache-2.0', fingerprint: SKILL_SRC_FP, files: SKILL_FILES },
  ];
  for (const seed of seeds) {
    // 重锚演示（F5）：stale 坐标模拟「layout.json 里存着改名前的旧 key」。
    projects.set(seed.path, {
      seed, mode: seed.mode, exclude: [], positions: structuredClone(seed.reanchor?.stale ?? {}), camera: null,
      libs: { ...DEFAULT_LIBS },
      events: seed.mode === 'initialized' ? structuredClone(seed.events ?? []) : [],
      tasks: seed.mode === 'initialized' ? structuredClone(seed.tasks ?? []) : [],
      pits: seed.mode === 'initialized' ? structuredClone(seed.pits ?? []) : [],
      memories: seed.mode === 'initialized' ? structuredClone(seed.memories ?? []) : [],
      // 需求库内存态（M3 R1b D22）：specs 目录不进骨架——只读项目 / 首个 create 前恒空。
      specs: seed.mode === 'initialized' ? structuredClone(seed.specs ?? []) : [],
      prefs: { learn_paused: false, inject_paused: false },
      dismissed: [],
      submitted: structuredClone(seed.inbox?.submitted ?? []),
      checks: seed.mode === 'initialized' ? structuredClone(seed.checkRecords ?? []) : [],
      // 版本管理批次（M2 第 5 轮·后半）：seed 旧→新，反序存成新→旧（列表输出与内核一致）。
      history: seed.mode === 'initialized' ? structuredClone(seed.history ?? []).reverse() : [],
      // 功能流程边内存态（P4 切片）：初值 = seed.flowEdges（缺省无边零迁移）；features/flow 在其上增删。
      flowEdges: structuredClone(seed.flowEdges ?? []),
    });
    // 种子体检记录派生 check 事件（时间线绿红演示；真内核是 run 端点同一次落记录+事件）。
    const proj = projects.get(seed.path)!;
    for (const rec of proj.checks) {
      const name = seed.features.find((f) => f.id === rec.feature)?.name ?? rec.feature;
      proj.events.push({
        at: rec.at,
        kind: 'check',
        actor: '你',
        sum: rec.ok ? `体检通过「${name}」` : `体检失败「${name}」`,
        refs: { feature: rec.feature, result: rec.ok ? 'pass' : 'fail' },
      });
    }
  }

  function opened(q: URLSearchParams): [string, MockProject] {
    const project = q.get('project')?.trim();
    if (!project) throw badParam('缺少 project');
    const p = projects.get(project);
    if (!p) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
    return [project, p];
  }

function pathOf(body: unknown): string {
  const path = isRecord(body) ? body.path : undefined;
  if (typeof path !== 'string' || !path.trim()) throw badParam('缺少 path');
  return path.trim();
}

/** feature/create·update 的 files[] 校验（契约 §4）：POSIX 相对路径、去重保序。 */
function cleanFiles(v: unknown): string[] {
  if (!Array.isArray(v)) throw badParam('files 必须为字符串数组');
  const out: string[] = [];
  for (const f of v) {
    if (typeof f !== 'string' || !f || f.length > 4096) throw badParam(`文件路径非法：${String(f)}`);
    if (f.includes('\\') || /^[a-zA-Z]:/.test(f) || f.startsWith('/')) {
      throw badParam(`文件路径必须为仓内 POSIX 相对路径：${f}`);
    }
    const segs = f.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..')) throw badParam(`文件路径段非法：${f}`);
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

/** pit mounts 校验（契约 §pit）：`dir:<路径>` / `file:<路径>` / `feature:<id>` 三前缀形态、去重保序。
 *  `dir:` 空内容段 = 项目根（合法）；`file:` 空内容段不是文件。 */
function cleanMounts(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw badParam('mounts 必须为字符串数组');
  const bad = (m: string) => badParam(`mounts 项必须是 dir:<路径> / file:<路径> / feature:<功能 id> 之一：${m}`);
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== 'string') throw badParam('mounts 必须为字符串数组');
    const m = raw.trim();
    const i = m.indexOf(':');
    if (i <= 0) throw bad(m);
    const prefix = m.slice(0, i);
    const rest = m.slice(i + 1);
    if (prefix === 'dir') {
      if (rest) cleanFiles([rest]);
    } else if (prefix === 'file') {
      if (!rest) throw bad(m);
      cleanFiles([rest]);
    } else if (prefix === 'feature') {
      if (!rest.trim()) throw badParam(`mounts 项 feature: 后缺少功能 id：${m}`);
      if (rest.length > 128) throw badParam(`mounts 项超过 128 字符：${m}`);
    } else {
      throw bad(m);
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/** task covers 校验（契约 §任务库 covers 字段，M3 R1a D32）：成员 `<功能id>:<验收条目id>`
 *  恰一个 `:`、两段各自非空，且引用存在（功能在 features 上、条目在该功能的 acceptance 上）。
 *  undefined/null → 空数组（未声明不落键）。 */
function cleanCovers(proj: MockProject, v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw badParam('covers 必须为字符串数组');
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== 'string') throw badParam('covers 必须为字符串数组');
    const m = raw.trim();
    const i = m.indexOf(':');
    if (i <= 0 || i !== m.lastIndexOf(':') || i === m.length - 1) {
      throw badParam(`covers 成员格式非法（应为 <功能id>:<验收条目id>，如 F1:A2）：${m}`);
    }
    const fid = m.slice(0, i);
    const aid = m.slice(i + 1);
    const feat = proj.seed.features.find((x) => x.id === fid);
    if (!feat || !(feat.acceptance ?? []).some((a) => a.id === aid)) {
      throw badParam(`covers 引用不存在：${m}（先写验收条目再写任务——采纳链路由前端保证顺序）`);
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

  /** 追加事件（契约：events.jsonl 只追加；`at` 用真实时刻的 RFC 3339）。
   *  P6 起追加即推给事件流订阅者（假流与真内核同语义：写动作落事件、事件实时推出去）。 */
  function appendEvent(project: string, kind: string, actor: string, sum: string, refs: Record<string, unknown> = {}) {
    const proj = projects.get(project);
    if (!proj || proj.mode === 'readonly') return;
    proj.events.push({ at: new Date().toISOString(), kind, actor, sum, refs });
    emitStream(project, proj.events.length, proj.events[proj.events.length - 1]);
  }

  /** 把一帧推给该项目的全部事件流订阅者（帧文本走与真流同一套解析——等价假流）。 */
  function emitStream(project: string, id: number, ev: ArchEvent) {
    const subs = streamSubs.get(project);
    if (!subs) return;
    const text = formatSseFrame(id, ev);
    for (const push of subs) push(text);
  }

  // ---- 写前快照（P7 mock 镜像内核 D17；历史查看/回放/Diff 区域图共用序列化）----
  const mockTaskText = (t: Task): string => [
    '---',
    `id: ${t.id}`,
    `title: ${t.title}`,
    `type: ${t.type}`,
    `stage: ${t.stage}`,
    `tri: ${t.tri}`,
    `planned: ${t.planned.length ? `[${t.planned.join(', ')}]` : '[]'}`,
    `actual: ${t.actual.length ? `[${t.actual.join(', ')}]` : '[]'}`,
    `files: ${t.files.length ? `[${t.files.join(', ')}]` : '[]'}`,
    `agent: ${t.agent}`,
    `docs: ${t.docs.length ? `[${t.docs.join(', ')}]` : '[]'}`,
    '---',
    t.body,
  ].join('\n');
  const mountsLine = (mounts: string[] | undefined): string =>
    `mounts: ${mounts && mounts.length ? `[${mounts.join(', ')}]` : '[]'}`;
  const mockFeaturesText = (proj: MockProject): string =>
    JSON.stringify(
      { version: 0, features: proj.seed.features, ...(proj.flowEdges.length ? { flowEdges: proj.flowEdges } : {}) },
      null, 2,
    ) + '\n';
  /** 当前磁盘态文本（文件已删/不存在 → null）。 */
  const mockFileText = (proj: MockProject, path: string): string | null => {
    const task = /^\.archmap\/tasks\/(.+)\.md$/.exec(path);
    if (task) {
      const t = proj.tasks.find((x) => x.id === task[1]);
      return t ? mockTaskText(t) : null;
    }
    const spec = /^\.archmap\/specs\/(.+)\.md$/.exec(path);
    if (spec) {
      const s = proj.specs.find((x) => x.id === spec[1]);
      if (!s) return null;
      return ['---', `id: ${s.id}`, `title: ${s.title}`, `type: ${s.type}`, `status: ${s.status}`,
        mountsLine(s.mounts), '---', s.body].join('\n');
    }
    const pit = /^\.archmap\/pits\/(.+)\.md$/.exec(path);
    if (pit) {
      const p = proj.pits.find((x) => x.id === pit[1]);
      if (!p) return null;
      return ['---', `id: ${p.id}`, `title: ${p.title}`, `state: ${p.state}`, mountsLine(p.mounts), '---', p.body].join('\n');
    }
    const mem = /^\.archmap\/memory\/(.+)\.md$/.exec(path);
    if (mem) {
      const m = proj.memories.find((x) => x.id === mem[1]);
      if (!m) return null;
      return ['---', `id: ${m.id}`, `title: ${m.title}`, `kind: ${m.kind}`, mountsLine(m.mounts), '---', m.body].join('\n');
    }
    if (path === '.archmap/features.json') return mockFeaturesText(proj);
    return null;
  };
  /** 写前快照（D17 镜像）：写/删之前把目标文件当前内容记一批——内容与最近一批一致跳过（去重），
   *  新建类无内容可保不入批（创建增量靠创建事件判定，与内核同口径）。 */
  function snapBefore(project: string, op: string, paths: string[]) {
    const proj = projects.get(project);
    if (!proj || proj.mode !== 'initialized') return;
    const files: MockHistorySeed['files'] = [];
    for (const path of paths) {
      const content = mockFileText(proj, path);
      if (content === null) continue; // 新建类：无内容可保（同内核 snapshot_before）
      const latest = proj.history.find((b) => b.files.some((f) => f.path === path));
      const prev = latest?.files.find((f) => f.path === path);
      if (prev && prev.content === content) continue;
      const task = /^\.archmap\/tasks\/(.+)\.md$/.exec(path);
      const pit = /^\.archmap\/pits\/(.+)\.md$/.exec(path);
      const tObj = task ? proj.tasks.find((x) => x.id === task[1]) : undefined;
      const pObj = pit ? proj.pits.find((x) => x.id === pit[1]) : undefined;
      files.push({
        path, content,
        ...(tObj ? { task: structuredClone(tObj) } : {}),
        ...(pObj ? { pit: structuredClone(pObj) } : {}),
      });
    }
    if (!files.length) return;
    const base = new Date().toISOString().replace(/[-:.]/g, '');
    let id = base;
    let n = 1;
    while (proj.history.some((b) => b.id === id)) id = `${base}-${++n}`;
    proj.history.unshift({ id, at: new Date().toISOString(), op, files });
  }

  /** workspace/save 的 projects[] 校验（契约 §workspace；path 只查非空——mock 项目 id 非文件系统路径）。 */
  function cleanWorkspaceProjects(v: unknown): unknown[] {
    if (!Array.isArray(v)) throw badParam('缺少 projects');
    if (v.length > 64) throw badParam('projects 超过 64 个项目');
    return v.map((item, i) => {
      const at = (m: string) => badParam(`projects[${i}]：${m}`);
      if (!isRecord(item)) throw at('必须是对象');
      if (typeof item.path !== 'string' || !item.path.trim()) throw at('缺少 path');
      const c = item.camera;
      if (!isRecord(c) || !finite(c.x) || !finite(c.y) || !finite(c.z) || c.z <= 0) {
        throw at('camera 必须为有限数且 z > 0');
      }
      const layers = item.layers;
      if (!Array.isArray(layers) || !layers.length) throw at('layers 不能为空');
      if (layers.some((l) => !WORKSPACE_LAYERS.includes(l as string)) || new Set(layers).size !== layers.length) {
        throw at(`layers 取值非法：${layers.join(',')}`);
      }
      if (typeof item.mode !== 'string' || !WORKSPACE_MODES.includes(item.mode)) throw at(`mode 非法：${String(item.mode)}`);
      const out: Record<string, unknown> = {
        path: item.path.trim(),
        camera: { x: c.x, y: c.y, z: c.z },
        layers: [...layers],
        mode: item.mode,
      };
      if (item.selected !== undefined && item.selected !== null) {
        if (typeof item.selected !== 'string' || !SELECTED_PREFIXES.some((p) => (item.selected as string).startsWith(p))) {
          throw at(`selected 必须以 feature:/file:/dir: 开头：${String(item.selected)}`);
        }
        out.selected = item.selected;
      }
      return out;
    });
  }

  /** 请求体里的 project（必须已打开）与 name（按契约校验并 trim）。 */
  function workspaceTarget(body: unknown): { project: string; proj: MockProject; name: string } {
    const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
    if (!project) throw badParam('缺少 project');
    if (!isRecord(body) || typeof body.name !== 'string') throw badParam('缺少 name');
    const err = workspaceNameError(body.name);
    if (err) throw badParam(err);
    const proj = projects.get(project);
    if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
    return { project, proj, name: body.name.trim() };
  }

  async function route(method: string, target: string, body: unknown): Promise<unknown> {
    const [path, query = ''] = target.split('?', 2);
    const q = new URLSearchParams(query);
    if (method === 'GET' && path === '/api/health') {
      return { ok: true, service: 'archmap', version: 'mock', data_dir: '(mock)', projects: [...projects.keys()] };
    }
    if (method === 'GET' && path === '/api/skill/status') {
      // /spyhop 使用说明安装状态（P9，只读）：源指纹 + 四目标固定顺序（SKILL_TARGET_IDS 即契约序）
      // + 内置技能包清单 packages[]（补强键，镜像内核；旧内核不带时界面自行兜底）。
      return {
        ok: true, fingerprint: SKILL_SRC_FP,
        files: [...SKILL_FILES],
        targets: structuredClone(skillTargets),
        packages: structuredClone(skillPackages),
      };
    }
    if (method === 'POST' && path === '/api/skill/install') {
      // 安装/更新（P9 显式写操作，镜像内核错误语义）：缺 target / 未知 target → 400 bad_param；
      // 工具目录不存在（no_parent）→ 404 skill_parent_missing（文案与线协议逐字同源）；
      // 其余翻成 installed（指纹对齐源、existing=三件齐）并返回刷新条目。
      const target = isRecord(body) && typeof body.target === 'string' ? body.target.trim() : '';
      if (!target) throw badParam('缺少 target');
      const t = skillTargets.find((x) => x.id === target);
      if (!t) throw badParam(`未知安装目标：${target}（可选：${[...SKILL_TARGET_IDS].join('、')}）`);
      if (t.state === 'no_parent') {
        throw new KernelError('skill_parent_missing', `未找到 ${t.parent}：请先启动对应工具（或创建该目录）后再安装`, 404);
      }
      t.state = 'installed';
      t.fingerprint = SKILL_SRC_FP;
      t.existing = SKILL_FILES.length;
      return { ok: true, target: { ...t } };
    }
    if (method === 'POST' && path === '/api/project/open') {
      const p = pathOf(body);
      const exclude = isRecord(body) && Array.isArray(body.exclude) ? body.exclude.map(String) : [];
      let proj = projects.get(p);
      if (!proj) {
        const empty: MockSeed = { path: p, mode: 'readonly', features: [], code: [], imports: [], modules: [], moduleImports: [], injects: [] };
        proj = { seed: empty, mode: 'readonly', exclude, positions: {}, camera: null, libs: { ...DEFAULT_LIBS }, events: [], tasks: [], pits: [], specs: [], memories: [], prefs: { learn_paused: false, inject_paused: false }, dismissed: [], submitted: [], checks: [], history: [], flowEdges: [] };
        projects.set(p, proj);
      } else if (proj.mode === 'readonly') {
        proj.exclude = exclude;
      }
      return { project: p, mode: proj.mode, exclude: proj.exclude, head: null, dirty: false };
    }
    if (method === 'POST' && path === '/api/project/init') {
      const p = pathOf(body);
      const proj = projects.get(p);
      if (!proj) throw new KernelError('path_not_found', `目录不存在：${p}`, 404);
      if (proj.mode === 'initialized') {
        throw new KernelError('already_initialized', `项目已初始化：${p}`, 409);
      }
      proj.mode = 'initialized';
      return {
        project: p,
        created: ['features.json', 'layout.json', 'sources.json', 'events.jsonl']
          .map((f) => `.archmap/${f}`)
          .concat(['.archmap/tasks/', '.archmap/pits/', '.archmap/memory/']),
      };
    }
    if (method === 'GET' && path === '/api/graph') {
      const [project, proj] = opened(q);
      const g = graphOf(proj.seed, project);
      // 功能流程边派生视图（0.1.0 主菜A / P4 切片，镜像内核口径）：内存态原样透出，失联边
      //（from/to 指向已删除的功能）带 missing 标注——只在失联时出现；无边不落键（同内核
      // skip_serializing_if，旧 seed 零迁移）。
      const ids = new Set(proj.seed.features.map((f) => f.id));
      const flowEdges = proj.flowEdges.map((e) => {
        const missing: string[] = [];
        if (!ids.has(e.from)) missing.push('from');
        if (!ids.has(e.to)) missing.push('to');
        return missing.length ? { ...e, missing } : { ...e };
      });
      if (flowEdges.length) g.flowEdges = flowEdges;
      // 重锚 meta（模拟 K8 检测口径）：演示映射里 from 仍占着已存坐标、而 to 已在图里 → 失效；
      // 比例 = 失效 key 数 / 已存坐标总数。无演示数据的项目恒 reanchor=false（与真内核 K8 前一致）。
      const mapping = proj.seed.reanchor?.mappings ?? [];
      const stale = mapping.filter(([from, to]) => proj.positions[from] !== undefined && nodeKeys(g).has(to));
      g.reanchor = stale.length > 0;
      if (stale.length) {
        // 只在引擎「判定需要重锚」时才带比例与映射（K8 前的真内核这两个字段都不出现）。
        g.reanchor_ratio = stale.length / Math.max(1, Object.keys(proj.positions).length);
        g.reanchor_mappings = stale.map(([from, to]) => ({ from, to }));
      }
      return g;
    }
    if (method === 'GET' && path === '/api/layout') {
      const [, proj] = opened(q);
      if (proj.mode === 'readonly') return { positions: {}, camera: null };
      return { positions: structuredClone(proj.positions), camera: proj.camera ? { ...proj.camera } : null };
    }
    if (method === 'GET' && path === '/api/events') {
      // 契约 §4（K3 起）：since = 已消费条数；只读项目恒空（事件不落盘）。
      const [, proj] = opened(q);
      const sinceRaw = q.get('since') ?? '0';
      if (!/^\d+$/.test(sinceRaw)) throw badParam(`since 必须是非负整数：${sinceRaw}`);
      const since = Number(sinceRaw);
      if (proj.mode === 'readonly') return { events: [], total: 0 };
      return { events: structuredClone(proj.events.slice(since)), total: proj.events.length };
    }
    if (method === 'GET' && path === '/api/events/stream') {
      // 非流式调用同内核「接线说明」（契约 §事件推送）；真正的消费走 openEventStream（假流）。
      const [project, proj] = opened(q);
      const sinceRaw = q.get('since') ?? '0';
      if (!/^\d+$/.test(sinceRaw)) throw badParam(`since 必须是非负整数：${sinceRaw}`);
      return {
        ok: true, stream: 'text/event-stream', project,
        since: Number(sinceRaw), kind: q.get('kind') || null,
        muted: proj.mode !== 'initialized',
      };
    }
    if (method === 'POST' && path === '/api/events/progress') {
      // 干活进度上报（P6，契约 §事件推送）：kind=progress 落 events，actor 缺省 agent；
      // 未初始化项目惰性建骨架（同内核 ensure_initialized 口径）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const sum = isRecord(body) && typeof body.sum === 'string' ? body.sum.trim() : '';
      if (!sum) throw badParam('缺少 sum（一句状态）');
      if (sum.length > 4096) throw badParam('sum 超过 4096 字符');
      const actor = isRecord(body) && typeof body.actor === 'string' && body.actor.trim()
        ? body.actor.trim() : 'agent';
      const task = isRecord(body) && typeof body.task === 'string' && body.task.trim()
        ? body.task.trim() : null;
      let files: string[] | null = null;
      if (isRecord(body) && body.files !== undefined) {
        if (!Array.isArray(body.files)) throw badParam('files 必须是字符串数组');
        if (body.files.length > 64) throw badParam('files 超过 64 条');
        const out = body.files.map((f, i) => {
          const t = typeof f === 'string' ? f.trim() : '';
          if (!t) throw badParam(`files[${i}] 不能为空`);
          return t;
        });
        if (out.length) files = out;
      }
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const initialized = proj.mode !== 'initialized';
      if (initialized) proj.mode = 'initialized';
      const refs: Record<string, unknown> = {};
      if (task) refs.task = task;
      if (files) refs.files = files;
      appendEvent(project, 'progress', actor, sum, refs);
      return { ok: true, event: structuredClone(proj.events[proj.events.length - 1]), initialized };
    }
    if (method === 'POST' && path === '/api/layout/save') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const positions = isRecord(body) && isRecord(body.positions) ? body.positions : {};
      const parsed: Record<string, Pos> = {};
      for (const [key, p] of Object.entries(positions)) {
        if (!NODE_KEY.test(key)) throw badParam(`节点 key 必须以 feature:/file:/dir: 开头：${key}`);
        if (!isRecord(p) || !finite(p.x) || !finite(p.y)) throw badParam(`节点 ${key} 的坐标不是有限数`);
        parsed[key] = { x: p.x, y: p.y };
      }
      let camera: Camera | null = null;
      if (isRecord(body) && body.camera != null) {
        const c = body.camera;
        if (!isRecord(c) || !finite(c.x) || !finite(c.y) || !finite(c.z) || c.z <= 0) {
          throw badParam('camera 必须为有限数且 z > 0');
        }
        camera = { x: c.x, y: c.y, z: c.z };
      }
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      Object.assign(proj.positions, parsed);
      if (camera) proj.camera = camera;
      return { ok: true, saved: Object.keys(parsed).length, initialized };
    }
    if (method === 'POST' && path === '/api/source/bind') {
      // P2 同语义：libs 同名覆盖；exclude 等字段原样保留（内存态无 exclude 写回，只改 libs）。
      // M2 第 4 轮：dir=null = 解除绑定（libs 移键，幂等；收件箱「绑定失联」候选的清理直达）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      if (!isRecord(body) || typeof body.lib !== 'string') throw badParam('缺少 lib');
      const lib = body.lib.trim();
      if (!lib) throw badParam('lib 不能为空');
      if (lib.length > 4096) throw badParam(`lib 超过 4096 字符`);
      if (!isRecord(body) || !('dir' in body)) throw badParam('缺少 dir');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      if (body.dir === null) {
        delete proj.libs[lib];
        appendEvent(project, 'source', '你', `解除绑定 ${lib}`, { lib, dir: '' });
        return { ok: true, libs: { ...proj.libs }, initialized };
      }
      if (typeof body.dir !== 'string') throw badParam('缺少 dir');
      const dir = body.dir.trim();
      // dir 校验同内核 validate_relative：非空、非绝对、无盘符、POSIX 正斜杠、无 ..。
      if (!dir) throw badParam('dir 不能为空');
      if (dir.startsWith('/') || dir.includes(':')) throw badParam('dir 必须是相对项目根的路径');
      if (dir.includes('\\')) throw badParam('dir 必须是 POSIX 风格正斜杠路径');
      if (dir.split('/').some((s) => s === '..')) throw badParam('dir 不允许包含 ..');
      proj.libs[lib] = dir;
      appendEvent(project, 'source', '你', `绑定 ${lib} → ${dir}`, { lib, dir });
      return { ok: true, libs: { ...proj.libs }, initialized };
    }
    if (method === 'POST' && path === '/api/features/flow') {
      // 0.1.0 主菜A / P4 切片（契约 §功能流程边，镜像内核 api.rs features_flow 全套语义）：
      // 批量 upsert（同 id 覆盖幂等）+ 按 id delete（不存在容忍 skipped）；批内校验不碰内存态
      //（校验失败零写入零入史）；引用存在校验（from/to 指向现有 feature id）；一次批量请求一条
      // flow 批次事件（refs.upserts/deletes 计数 + refs.ids = deletes 批内序在前、upserts 在后）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const upsertsRaw = isRecord(body) && Array.isArray(body.upserts) ? body.upserts : [];
      const deletesRaw = isRecord(body) && Array.isArray(body.deletes)
        ? body.deletes.filter((x): x is string => typeof x === 'string') : [];
      if (!upsertsRaw.length && !deletesRaw.length) {
        throw badParam('至少提供一个变更（upserts / deletes 任一非空）');
      }
      const FLOW_SOURCES = ['llm', 'manual'];
      const norm: FlowUpsert[] = [];
      const upsertSeen = new Set<string>();
      upsertsRaw.forEach((item, i) => {
        if (!isRecord(item)) throw badParam(`upserts[${i}] 必须是对象`);
        const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
        if (!id) throw badParam(`upserts[${i}] 缺少 id`);
        if (id.length > 128) throw badParam(`upserts[${i}] id 超过 128 字符：${id}`);
        const from = typeof item['from'] === 'string' ? item['from'].trim() : '';
        if (!from) throw badParam(`upserts[${i}] 缺少 from`);
        const to = typeof item['to'] === 'string' ? item['to'].trim() : '';
        if (!to) throw badParam(`upserts[${i}] 缺少 to`);
        const label = typeof item['label'] === 'string' && item['label'].trim() ? item['label'].trim() : '';
        const source = typeof item['source'] === 'string' && item['source'].trim() ? item['source'].trim() : '';
        if (source && !FLOW_SOURCES.includes(source)) {
          throw badParam(`flow 边 source 必须是 ${FLOW_SOURCES.join(' / ')} 之一：${source}`);
        }
        if (upsertSeen.has(id)) throw badParam(`flow 边 id 本批次重复：${id}`);
        upsertSeen.add(id);
        norm.push(label || source ? { id, from, to, ...(label ? { label } : {}), ...(source ? { source } : {}) } : { id, from, to });
      });
      const delIds: string[] = [];
      const delSeen = new Set<string>();
      for (const raw of deletesRaw) {
        const id = raw.trim();
        if (!id) throw badParam('deletes 含空 id');
        if (upsertSeen.has(id)) throw badParam(`flow 边 id 同时出现在 upserts 与 deletes：${id}`);
        if (!delSeen.has(id)) { delSeen.add(id); delIds.push(id); }
      }
      // 未初始化项目（mock 的 readonly 形态）：deletes-only 全部 skipped 幂等返回（零写入零入史
      // 不建骨架）；含 upserts 引用校验必失败 → bad_param（内核 14f4506 同口径）。
      if (proj.mode !== 'initialized' && !norm.length) {
        return { ok: true, upserts: 0, deletes: 0, skipped: delIds.length };
      }
      const existing = new Set(proj.seed.features.map((f) => f.id));
      for (const e of norm) {
        if (!existing.has(e.from)) throw badParam(`flow 边 ${e.id} 的 from 指向不存在的功能 id：${e.from}`);
        if (!existing.has(e.to)) throw badParam(`flow 边 ${e.id} 的 to 指向不存在的功能 id：${e.to}`);
      }
      // 先删后写（删除幂等如实报 skipped；同 id 覆盖）。
      snapBefore(project, 'features/flow', ['.archmap/features.json']);
      let skipped = 0;
      for (const id of delIds) {
        const pos = proj.flowEdges.findIndex((e) => e.id === id);
        if (pos >= 0) proj.flowEdges.splice(pos, 1);
        else skipped += 1;
      }
      for (const e of norm) {
        const pos = proj.flowEdges.findIndex((x) => x.id === e.id);
        if (pos >= 0) proj.flowEdges[pos] = { ...e };
        else proj.flowEdges.push({ ...e });
      }
      const eventIds = [...delIds, ...norm.map((e) => e.id)];
      appendEvent(project, 'flow', '你', `功能流程边变更 +${norm.length}/-${delIds.length - skipped}`,
        { upserts: norm.length, deletes: delIds.length - skipped, ids: eventIds });
      return { ok: true, upserts: norm.length, deletes: delIds.length - skipped, skipped };
    }
    if (method === 'POST' && path === '/api/feature/create') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const name = isRecord(body) && typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw badParam('name 必填（trim 后非空）');
      if (!isRecord(body) || body.files === undefined) throw badParam('缺少 files');
      const files = cleanFiles(body.files);
      const note = isRecord(body) && typeof body.note === 'string' ? body.note.trim() : '';
      // owner（M2 第 10 轮 D15，与内核同语义）：trim，空白视为无主（不落该键）；非字符串 → bad_param。
      if (isRecord(body) && body.owner !== undefined && typeof body.owner !== 'string') {
        throw badParam('owner 必须为字符串');
      }
      const owner = isRecord(body) && typeof body.owner === 'string' ? body.owner.trim() : '';
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      // id 编号：现有 F<数字> 形态最大 n + 1（契约 §4，不复活已删 id——mock 内存态即全量）。
      let max = 0;
      for (const f of proj.seed.features) {
        const m = /^F(\d+)$/.exec(f.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `F${max + 1}`;
      const feature: Feature = { id, name, files };
      if (note) feature.note = note;
      if (owner) feature.owner = owner;
      snapBefore(project, 'feature/create', ['.archmap/features.json']);
      proj.seed.features.push(feature);
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      appendEvent(project, 'feature', '你', `创建功能「${name}」挂 ${files.length} 文件`, { feature: id });
      return { id, initialized };
    }
    if (method === 'POST' && path === '/api/feature/update') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      // 契约 §4 update：项目未初始化（无 features.json）⇒ 功能必然不存在，不建骨架。
      if (proj.mode !== 'initialized') throw new KernelError('feature_not_found', `功能不存在：${id}`, 404);
      const f = proj.seed.features.find((x) => x.id === id);
      if (!f) throw new KernelError('feature_not_found', `功能不存在：${id}`, 404);
      const b = isRecord(body) ? body : {};
      if (b.name === undefined && b.note === undefined && b.files === undefined && b.owner === undefined
        && b.acceptance === undefined) {
        throw badParam('name/note/files/owner/acceptance 至少给一项');
      }
      snapBefore(project, 'feature/update', ['.archmap/features.json']);
      if (b.name !== undefined) {
        if (typeof b.name !== 'string' || !b.name.trim()) throw badParam('name 必填（trim 后非空）');
        f.name = b.name.trim();
      }
      if (b.note !== undefined) {
        if (b.note === null) delete f.note;
        else if (typeof b.note === 'string') {
          const t = b.note.trim();
          if (t) f.note = t;
          else delete f.note; // 空白 = 清除
        } else throw badParam('note 必须为字符串或 null');
      }
      // owner 三态（M2 第 10 轮 D15，与内核同语义）：缺省不动 / null 或空白清除回无主 / 字符串设置。
      if (b.owner !== undefined) {
        if (b.owner === null) delete f.owner;
        else if (typeof b.owner === 'string') {
          const t = b.owner.trim();
          if (t) f.owner = t;
          else delete f.owner; // 空白 = 清除
        } else throw badParam('owner 必须为字符串或 null');
      }
      if (b.files !== undefined) f.files = cleanFiles(b.files);
      // acceptance 三态（M3 R1a D32，与内核同语义）：缺省不动 / null 清除 / 数组整体替换；
      // 条目 id 可省（引擎编功能内唯一 A<n>，单调取现存最大 +1）；source 过写端点格式校验
      //（恰一个 #、两段各自非空）；check 可选（人工验收条目）。响应带 resolved 条目
      //（采纳链路拿引擎生成的 id 写任务 covers）。
      let resolved: Feature['acceptance'] | undefined;
      if (b.acceptance !== undefined) {
        if (b.acceptance === null) {
          delete f.acceptance;
          resolved = [];
        } else {
          if (!Array.isArray(b.acceptance)) throw badParam('acceptance 必须为条目数组或 null');
          const seen = new Set<string>();
          let max = 0;
          for (const a of f.acceptance ?? []) {
            const m = /^A(\d+)$/.exec(a.id);
            if (m) max = Math.max(max, Number(m[1]));
          }
          const out: NonNullable<Feature['acceptance']> = [];
          for (const raw of b.acceptance) {
            if (!isRecord(raw)) throw badParam('acceptance 条目必须是对象');
            const text = typeof raw.text === 'string' ? raw.text.trim() : '';
            if (!text) throw badParam('acceptance 条目缺少 text（验收断言正文）');
            if (!sourceFormatOk(raw.source)) {
              throw badParam('acceptance source 格式非法（应为 <路径>#<锚点>，恰一个 # 且两段各自非空）');
            }
            if (raw.check !== undefined && typeof raw.check !== 'string') throw badParam('acceptance check 必须为字符串');
            let aid = typeof raw.id === 'string' ? raw.id.trim() : '';
            if (!aid) aid = `A${max + out.length + 1}`;
            if (aid.length > 128) throw badParam(`acceptance id 超过 128 字符：${aid}`);
            if (seen.has(aid)) throw badParam(`acceptance id 本批次重复：${aid}`);
            seen.add(aid);
            const entry: NonNullable<Feature['acceptance']>[number] = { id: aid, text, source: raw.source as string };
            if (typeof raw.check === 'string' && raw.check.trim()) entry.check = raw.check.trim();
            // level（P7 验收两级制，0.1.0 主菜A 写侧 normalize 同口径）：空白/null/缺省不落键
            //（= unit 语义）；只认 scenario/unit 白名单，非法 → bad_param。
            if (raw.level !== undefined && raw.level !== null) {
              if (typeof raw.level !== 'string') throw badParam('acceptance level 必须为字符串');
              const lv = raw.level.trim();
              if (lv) {
                if (lv !== 'scenario' && lv !== 'unit') throw badParam(`acceptance level 只认 scenario / unit：${lv}`);
                entry.level = lv;
              }
            }
            out.push(entry);
          }
          if (out.length) f.acceptance = out;
          else delete f.acceptance;
          resolved = out;
        }
        appendEvent(project, 'feature', '你', `更新功能「${f.name}」的验收条目（${resolved?.length ?? 0} 条）`, { feature: f.id });
        return { ok: true, acceptance: resolved };
      }
      appendEvent(project, 'feature', '你', `更新功能「${f.name}」（${f.id}）`, { feature: f.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/feature/delete') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('feature_not_found', `功能不存在：${id}`, 404);
      const i = proj.seed.features.findIndex((x) => x.id === id);
      if (i < 0) throw new KernelError('feature_not_found', `功能不存在：${id}`, 404);
      snapBefore(project, 'feature/delete', ['.archmap/features.json']);
      const [gone] = proj.seed.features.splice(i, 1);
      appendEvent(project, 'feature', '你', `删除功能「${gone!.name}」（${gone!.id}）`, { feature: gone!.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/reanchor/confirm') {
      // K8 实装前的演示实现：把用户确认的改名映射落进 mock 的布局坐标（features.json 无文件级 key，不动）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      if (!isRecord(body) || !Array.isArray(body.mappings)) throw badParam('缺少 mappings');
      const mappings: ReanchorMapping[] = body.mappings.map((m: unknown) => {
        if (!isRecord(m) || typeof m.from !== 'string' || typeof m.to !== 'string' || !m.from || !m.to) {
          throw badParam('mappings 元素必须是 {from,to}');
        }
        return { from: m.from, to: m.to };
      });
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      for (const m of mappings) {
        const p = proj.positions[m.from];
        if (p === undefined) continue; // 引擎 meta 里已确认过的映射幂等跳过
        delete proj.positions[m.from];
        proj.positions[m.to] = p;
      }
      return { ok: true };
    }
    if (method === 'GET' && path === '/api/workspace/list') {
      const [project] = opened(q);
      const list = [...(workspaces.get(project)?.values() ?? [])]
        .map((w) => ({ name: w.name, savedAt: w.savedAt, projects: w.projects.length }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { workspaces: list };
    }
    if (method === 'POST' && path === '/api/workspace/save') {
      const { project, proj, name } = workspaceTarget(body);
      const items = cleanWorkspaceProjects(isRecord(body) ? body.projects : undefined);
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      const savedAt = new Date().toISOString();
      let store = workspaces.get(project);
      if (!store) {
        store = new Map();
        workspaces.set(project, store);
      }
      // 同名覆盖；仅大小写不同按同一工作区（新拼写生效，同内核口径）。
      store.set(name.toLowerCase(), { name, projects: items, savedAt });
      appendEvent(project, 'workspace', '你', `保存工作区「${name}」（${items.length} 个项目现场）`, { workspace: name, projects: items.length });
      return { ok: true, name, savedAt, initialized };
    }
    if (method === 'POST' && path === '/api/workspace/load') {
      const { project, name } = workspaceTarget(body);
      const ws = workspaces.get(project)?.get(name.toLowerCase());
      if (!ws) throw new KernelError('workspace_not_found', `工作区不存在：${name}`, 404);
      return { name: ws.name, projects: structuredClone(ws.projects), savedAt: ws.savedAt };
    }
    if (method === 'POST' && path === '/api/workspace/delete') {
      const { project, name } = workspaceTarget(body);
      const store = workspaces.get(project);
      const ws = store?.get(name.toLowerCase());
      if (!store || !ws) throw new KernelError('workspace_not_found', `工作区不存在：${name}`, 404);
      store.delete(name.toLowerCase());
      appendEvent(project, 'workspace', '你', `删除工作区「${ws.name}」`, { workspace: ws.name });
      return { ok: true };
    }
    // 路上的坑命中三口径（M3 R3a 与内核 pit_on_task 同语义）：实现收进 pit.ts `mountHitsScope`
    // （0.1.1 区域图坑锚点「当时任务」/文件锚点「关联坑」反向复用同一份——同源不漂移）；
    // 此处保留别名，risk「N 坑」与工单包两处调用不变。
    const pitOnTask = mountHitsScope;
    // risk 三计数现算（M3 R3b D25，演示态与内核同口径）：files = 任务 files ∪ planned
    // 功能挂载文件（去重）；pits = 未修坑命中 planned∪actual ∪ files（与工单包同源）；
    // stale_docs = planned 功能归属文档 mtime 晚于最近一次通过记录者（无通过记录的功能
    // 按 0 计入——「过期」= 晚于通过基线，无基线风险由健康徽标表达，不在此重复）。
    const riskOf = (proj: MockProject, t: Task): TaskRisk => {
      const plannedActual = [...new Set([...t.planned, ...t.actual])];
      const files = new Set(t.files);
      for (const fid of t.planned) {
        const f = proj.seed.features.find((x) => x.id === fid);
        for (const file of f?.files ?? []) files.add(file);
      }
      const pits = proj.pits.filter((p) => p.state === '未修' && pitOnTask(p.mounts ?? [], plannedActual, t.files));
      const stale = new Set<string>();
      for (const fid of t.planned) {
        const pass = [...proj.checks].reverse().find((r) => r.feature === fid && r.ok);
        if (!pass) continue;
        const passSecs = Date.parse(pass.at) / 1000;
        if (!Number.isFinite(passSecs)) continue;
        for (const d of proj.seed.docs ?? []) {
          const owner = d.mounts.some((m) => m === fid || m === `feature:${fid}`);
          if (owner && d.mtime > passSecs) stale.add(d.path);
        }
      }
      return { files: files.size, pits: pits.length, stale_docs: stale.size };
    };
    if (method === 'GET' && path === '/api/tasks') {
      // 契约 §task（M2 第 2 轮）：列表只读；stage/tri 可选过滤（白名单外 bad_param）；
      // 只读项目恒空（无 .archmap/ 就没有任务库）。M3 R3b（D25）：逐任务附 risk 三计数
      // 现算（演示态与内核同口径——files 并集 / 路上的坑 / 无通过记录按 0 计入）。
      const [, proj] = opened(q);
      const TRI = ['待分诊', '等信息', '可派发', '需人工', '不修'];
      const STAGES = ['未开工', '设计中', '实现中', '待验收', '验证中', '已归档'];
      const stage = q.get('stage');
      const tri = q.get('tri');
      if (stage && !STAGES.includes(stage)) throw badParam(`stage 必须是执行阶段之一：${stage}`);
      if (tri && !TRI.includes(tri)) throw badParam(`tri 必须是五态之一：${tri}`);
      const tasks = proj.mode === 'readonly'
        ? []
        : proj.tasks.filter((t) => (!stage || t.stage === stage) && (!tri || t.tri === tri));
      const out = structuredClone(tasks).map((t) => ({ ...t, risk: riskOf(proj, t) }));
      return { tasks: out, total: out.length };
    }
    if (method === 'POST' && path === '/api/task/create') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const title = isRecord(body) && typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) throw badParam('title 必填（trim 后非空）');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const TRI = ['待分诊', '等信息', '可派发', '需人工', '不修'];
      const STAGES = ['未开工', '设计中', '实现中', '待验收', '验证中', '已归档'];
      const en = (v: unknown, list: string[], key: string): string => {
        if (v === undefined) return list[0];
        if (typeof v !== 'string' || !list.includes(v)) throw badParam(`${key} 非法：${String(v)}`);
        return v;
      };
      const stage = en(b.stage, STAGES, 'stage');
      // D31 反收据（与内核同语义）：写端点不提供跳过复跑直接置「待验收」的入口。
      if (stage === '待验收') {
        throw badParam('「待验收」不可手动设置：需提交完工证据并通过机器复跑');
      }
      const tri = en(b.tri, TRI, 'tri');
      const type = typeof b.type === 'string' && b.type.trim() ? b.type.trim() : '';
      const agent = typeof b.agent === 'string' && b.agent.trim() ? b.agent.trim() : '待派发';
      const ids = (v: unknown): string[] => {
        if (v === undefined) return [];
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw badParam('功能 id 列表非法');
        return [...new Set((v as string[]).map((x) => x.trim()))];
      };
      let max = 0;
      for (const t of proj.tasks) {
        const m = /^t(\d+)$/.exec(t.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `t${max + 1}`;
      const covers = cleanCovers(proj, b.covers);
      const task: Task = {
        id, title, type, stage, tri,
        planned: ids(b.planned), actual: ids(b.actual),
        files: cleanFiles(b.files ?? []),
        agent, docs: cleanFiles(b.docs ?? []),
        body: typeof b.body === 'string' ? b.body : '',
        ...(covers.length ? { covers } : {}),
      };
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      proj.tasks.push(task);
      appendEvent(project, 'task', '你', `创建任务「${title}」`, { task: id });
      return { id, initialized };
    }
    if (method === 'POST' && path === '/api/task/update') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const t = proj.tasks.find((x) => x.id === id);
      if (!t) throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const b = isRecord(body) ? body : {};
      const TEXT_FIELDS = ['title', 'type', 'stage', 'tri', 'agent', 'body'] as const;
      if (TEXT_FIELDS.every((k) => b[k] === undefined) && b.planned === undefined && b.actual === undefined
        && b.files === undefined && b.docs === undefined && b.covers === undefined) {
        throw badParam('至少提供一个可更新字段');
      }
      // D31 反收据（与内核同语义）：写端点不提供跳过复跑直接置「待验收」的入口——
      // 校验先于任何字段落值（失败零改动）；出「待验收」的人手改照常。
      if (b.stage !== undefined && b.stage === '待验收') {
        throw badParam('「待验收」不可手动设置：需提交完工证据并通过机器复跑');
      }
      snapBefore(project, 'task/update', [`.archmap/tasks/${id}.md`]);
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim()) throw badParam('title 必填（trim 后非空）');
        t.title = b.title.trim();
      }
      const TRI = ['待分诊', '等信息', '可派发', '需人工', '不修'];
      const STAGES = ['未开工', '设计中', '实现中', '待验收', '验证中', '已归档'];
      for (const [k, list] of [['tri', TRI], ['stage', STAGES]] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string' || !list.includes(v)) throw badParam(`${k} 非法：${String(v)}`);
          t[k] = v as never;
        }
      }
      for (const k of ['type', 'agent'] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string' || !v.trim()) throw badParam(`${k} 必须为非空字符串`);
          t[k] = v.trim();
        }
      }
      if (b.body !== undefined) {
        if (typeof b.body !== 'string') throw badParam('body 必须为字符串');
        t.body = b.body;
      }
      for (const k of ['planned', 'actual'] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw badParam(`${k} 列表非法`);
          t[k] = [...new Set((v as string[]).map((x) => x.trim()))];
        }
      }
      if (b.files !== undefined) t.files = cleanFiles(b.files);
      if (b.docs !== undefined) t.docs = cleanFiles(b.docs);
      // covers 三态（M3 R1a D32，与内核同语义）：缺省不动 / null 或空数组清除 / 数组设置
      //（成员格式 `<功能id>:<条目id>` 且引用必须存在）。
      if (b.covers !== undefined) {
        const covers = b.covers === null ? [] : cleanCovers(proj, b.covers);
        if (covers.length) t.covers = covers;
        else delete t.covers;
      }
      appendEvent(project, 'task', '你', `更新任务「${t.title}」`, { task: t.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/task/delete') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const i = proj.tasks.findIndex((x) => x.id === id);
      if (i < 0) throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      snapBefore(project, 'task/delete', [`.archmap/tasks/${id}.md`]);
      const [gone] = proj.tasks.splice(i, 1);
      appendEvent(project, 'task', '你', `删除任务「${gone!.title}」`, { task: gone!.id });
      return { ok: true };
    }
    if (method === 'GET' && path === '/api/docs') {
      // 契约 §docs（M2 第 2 轮）：绑定目录只读索引（mock 用 seed 的内存演示数据）。
      const [, proj] = opened(q);
      const docs: DocEntry[] = (proj.seed.docs ?? []).map(({ body: _body, ...rest }) => rest);
      return { bind: 'docs/', docs, total: docs.length, skipped: 0 };
    }
    if (method === 'GET' && path === '/api/doc') {
      const [, proj] = opened(q);
      const docPath = q.get('path')?.trim();
      if (!docPath) throw badParam('缺少 path');
      const hit = (proj.seed.docs ?? []).find((d) => d.path === docPath);
      if (!hit) throw badParam(`路径必须落在文档库绑定目录（docs/）内：${docPath}`);
      const { body: text, ...rest } = hit;
      return { ...structuredClone(rest), body: text };
    }
    if (method === 'GET' && path === '/api/pits') {
      // 契约 §pit（M2 第 3 轮）：列表只读；state 可选过滤（白名单外 bad_param）；
      // 只读项目恒空（无 .archmap/ 就没有坑库）。
      const [, proj] = opened(q);
      const STATES = ['未修', '已绕过', '已修'];
      const state = q.get('state');
      if (state && !STATES.includes(state)) throw badParam(`state 必须是三态之一：${state}`);
      const pits = proj.mode === 'readonly'
        ? []
        : proj.pits.filter((t) => !state || t.state === state);
      return { pits: structuredClone(pits), total: pits.length };
    }
    if (method === 'POST' && path === '/api/pit/create') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const title = isRecord(body) && typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) throw badParam('title 必填（trim 后非空）');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const STATES = ['未修', '已绕过', '已修'];
      const LIFES = ['试用', '已确认', '已强制'];
      const en = (v: unknown, list: string[], key: string): string => {
        if (v === undefined) return list[0];
        if (typeof v !== 'string' || !list.includes(v)) throw badParam(`${key} 非法：${String(v)}`);
        return v;
      };
      const state = en(b.state, STATES, 'state');
      const life = en(b.life, LIFES, 'life');
      const mounts = cleanMounts(b.mounts);
      const text = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
      let max = 0;
      for (const t of proj.pits) {
        const m = /^p(\d+)$/.exec(t.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `p${max + 1}`;
      const pit: Pit = {
        id, title, state, mounts,
        src: text(b.src),
        verify: typeof b.verify === 'number' && Number.isFinite(b.verify) && b.verify >= 0 ? Math.floor(b.verify) : 0,
        life,
        why: text(b.why),
        how: text(b.how),
        vcmd: text(b.vcmd) || null,
        body: typeof b.body === 'string' ? b.body : '',
      };
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      proj.pits.push(pit);
      appendEvent(project, 'pit', '你', `记录坑「${title}」`, { pit: id });
      return { id, initialized };
    }
    if (method === 'POST' && path === '/api/pit/update') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('pit_not_found', `坑不存在：${id}`, 404);
      const t = proj.pits.find((x) => x.id === id);
      if (!t) throw new KernelError('pit_not_found', `坑不存在：${id}`, 404);
      const b = isRecord(body) ? body : {};
      const TEXT_FIELDS = ['title', 'state', 'src', 'life', 'why', 'how', 'body'] as const;
      if (TEXT_FIELDS.every((k) => b[k] === undefined) && b.mounts === undefined
        && b.verify === undefined && b.vcmd === undefined) {
        throw badParam('至少提供一个可更新字段');
      }
      const STATES = ['未修', '已绕过', '已修'];
      const LIFES = ['试用', '已确认', '已强制'];
      const text = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
      snapBefore(project, 'pit/update', [`.archmap/pits/${id}.md`]);
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim()) throw badParam('title 必填（trim 后非空）');
        t.title = b.title.trim();
      }
      for (const [k, list] of [['state', STATES], ['life', LIFES]] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string' || !list.includes(v)) throw badParam(`${k} 非法：${String(v)}`);
          t[k] = v as never;
        }
      }
      if (b.mounts !== undefined) t.mounts = cleanMounts(b.mounts);
      for (const k of ['src', 'why', 'how'] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string') throw badParam(`${k} 必须为字符串`);
          t[k] = text(v);
        }
      }
      if (b.verify !== undefined) {
        if (typeof b.verify !== 'number' || !Number.isFinite(b.verify) || b.verify < 0) throw badParam('verify 必须为非负数');
        t.verify = Math.floor(b.verify);
      }
      if (b.vcmd !== undefined) {
        if (b.vcmd === null) t.vcmd = null;
        else if (typeof b.vcmd === 'string') t.vcmd = text(b.vcmd) || null;
        else throw badParam('vcmd 必须为字符串或 null');
      }
      if (b.body !== undefined) {
        if (typeof b.body !== 'string') throw badParam('body 必须为字符串');
        t.body = b.body;
      }
      appendEvent(project, 'pit', '你', `更新坑「${t.title}」`, { pit: t.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/pit/delete') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('pit_not_found', `坑不存在：${id}`, 404);
      const i = proj.pits.findIndex((x) => x.id === id);
      if (i < 0) throw new KernelError('pit_not_found', `坑不存在：${id}`, 404);
      snapBefore(project, 'pit/delete', [`.archmap/pits/${id}.md`]);
      const [gone] = proj.pits.splice(i, 1);
      appendEvent(project, 'pit', '你', `删除坑「${gone!.title}」`, { pit: gone!.id });
      return { ok: true };
    }
    if (method === 'GET' && path === '/api/memory') {
      // 契约 §memory（M2 第 3 轮）：两层列表只读 + 暂停开关（个人层 transport 实例级共享——跟人走；
      // 项目层只读项目恒空——协议口径）。
      const [, proj] = opened(q);
      const project = proj.mode === 'initialized' ? structuredClone(proj.memories) : [];
      return {
        personal: structuredClone(personalMemories),
        project,
        prefs: { ...proj.prefs },
        total: project.length + personalMemories.length,
      };
    }
    if (method === 'POST' && path === '/api/memory/create') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const scope = typeof b.scope === 'string' && b.scope ? b.scope : 'project';
      if (scope === 'personal') throw badParam('个人记忆不支持经接口创建（请在个人记忆目录手动新建，或改记为项目知识）');
      if (scope !== 'project') throw badParam(`scope 必须是 project / personal 之一：${scope}`);
      const title = typeof b.title === 'string' ? b.title.trim() : '';
      if (!title) throw badParam('title 必填（trim 后非空）');
      const KINDS = ['画像', '协作策略', '项目策略', '项目模型', '经历'];
      const LIFES = ['试用', '已确认', '已强制', '已替代', '已作废'];
      const AUTHS = ['用户', '仓库', 'AI 推断'];
      const INJS = ['常驻', '按需'];
      const en = (v: unknown, list: string[], key: string, dflt: string): string => {
        if (v === undefined || (typeof v === 'string' && !v.trim())) return dflt;
        if (typeof v !== 'string' || !list.includes(v)) throw badParam(`${key} 必须是 ${list.join(' / ')} 之一：${String(v)}`);
        return v;
      };
      const kind = en(b.kind, KINDS, 'kind', '项目策略');
      const life = en(b.life, LIFES, 'life', '试用');
      const auth = en(b.auth, AUTHS, 'auth', '用户');
      const inj = en(b.inj, INJS, 'inj', '按需');
      const mounts = cleanMounts(b.mounts);
      const text = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
      if (b.ver !== undefined && (typeof b.ver !== 'number' || b.ver < 1)) throw badParam('ver 必须为 ≥1 的整数');
      let max = 0;
      for (const t of proj.memories) {
        const m = /^m(\d+)$/.exec(t.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `m${max + 1}`;
      const memory: Memory = {
        id, title, kind, life, auth, inj, mounts,
        sub: text(b.sub),
        why: text(b.why),
        how: text(b.how),
        src: text(b.src),
        verify: typeof b.verify === 'number' && Number.isFinite(b.verify) && b.verify >= 0 ? Math.floor(b.verify) : 0,
        vcmd: text(b.vcmd) || null,
        ver: typeof b.ver === 'number' && b.ver >= 1 ? Math.floor(b.ver) : 1,
        prev: text(b.prev) || null,
        was: null,
        body: typeof b.body === 'string' ? b.body : '',
      };
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      proj.memories.push(memory);
      appendEvent(project, 'memory', '你', `记录项目知识「${title}」`, { memory: id });
      return { id, initialized };
    }
    if (method === 'POST' && path === '/api/memory/update') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const scope = typeof b.scope === 'string' && b.scope ? b.scope : 'project';
      if (scope !== 'project' && scope !== 'personal') throw badParam(`scope 必须是 project / personal 之一：${scope}`);
      const list = scope === 'personal' ? personalMemories : proj.memories;
      if (scope === 'project' && proj.mode !== 'initialized') {
        throw new KernelError('memory_not_found', `记忆不存在：${id}`, 404);
      }
      const t = list.find((x) => x.id === id);
      if (!t) throw new KernelError('memory_not_found', `记忆不存在：${id}`, 404);
      const TEXT_FIELDS = ['title', 'kind', 'sub', 'why', 'how', 'life', 'auth', 'inj', 'src', 'body'] as const;
      if (TEXT_FIELDS.every((k) => b[k] === undefined) && b.mounts === undefined
        && b.verify === undefined && b.vcmd === undefined && b.ver === undefined && b.prev === undefined) {
        throw badParam('至少提供一个可更新字段');
      }
      const KINDS = ['画像', '协作策略', '项目策略', '项目模型', '经历'];
      const LIFES = ['试用', '已确认', '已强制', '已替代', '已作废'];
      const AUTHS = ['用户', '仓库', 'AI 推断'];
      const INJS = ['常驻', '按需'];
      const text = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
      if (scope === 'project') snapBefore(project, 'memory/update', [`.archmap/memory/${id}.md`]);
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim()) throw badParam('title 必填（trim 后非空）');
        t.title = b.title.trim();
      }
      // 生命周期语义（契约 §memory）：遗忘 = life 落已作废 + was 记遗忘前的值；恢复 = 改回 + was 清。
      // 旧值在白名单赋值循环覆盖前捕获（was 必须记「遗忘前」的 life）。
      const prevLife = t.life;
      for (const [k, list2] of [['kind', KINDS], ['life', LIFES], ['auth', AUTHS], ['inj', INJS]] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string' || !list2.includes(v)) throw badParam(`${k} 非法：${String(v)}`);
          t[k] = v as never;
        }
      }
      if (b.life !== undefined) {
        if (b.life === '已作废') {
          if (prevLife !== '已作废') t.was = prevLife;
        } else {
          t.was = null;
        }
      }
      if (b.mounts !== undefined) t.mounts = cleanMounts(b.mounts);
      for (const k of ['sub', 'why', 'how', 'src'] as const) {
        const v = b[k];
        if (v !== undefined) {
          if (typeof v !== 'string') throw badParam(`${k} 必须为字符串`);
          t[k] = text(v);
        }
      }
      if (b.verify !== undefined) {
        if (typeof b.verify !== 'number' || !Number.isFinite(b.verify) || b.verify < 0) throw badParam('verify 必须为非负数');
        t.verify = Math.floor(b.verify);
      }
      if (b.vcmd !== undefined) {
        if (b.vcmd === null) t.vcmd = null;
        else if (typeof b.vcmd === 'string') t.vcmd = text(b.vcmd) || null;
        else throw badParam('vcmd 必须为字符串或 null');
      }
      if (b.prev !== undefined) {
        if (b.prev === null) t.prev = null;
        else if (typeof b.prev === 'string') t.prev = text(b.prev) || null;
        else throw badParam('prev 必须为字符串或 null');
      }
      const sum = scope === 'personal'
        ? `更新记忆「${t.title}」`
        : (b.life === '已作废' ? `遗忘「${t.title}」` : `更新记忆「${t.title}」`);
      appendEvent(project, 'memory', '你', sum, scope === 'personal' ? { memory: t.id, scope } : { memory: t.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/memory/delete') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const scope = typeof b.scope === 'string' && b.scope ? b.scope : 'project';
      if (scope !== 'project' && scope !== 'personal') throw badParam(`scope 必须是 project / personal 之一：${scope}`);
      const list = scope === 'personal' ? personalMemories : proj.memories;
      if (scope === 'project' && proj.mode !== 'initialized') {
        throw new KernelError('memory_not_found', `记忆不存在：${id}`, 404);
      }
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new KernelError('memory_not_found', `记忆不存在：${id}`, 404);
      if (scope === 'project') snapBefore(project, 'memory/delete', [`.archmap/memory/${id}.md`]);
      const [gone] = list.splice(i, 1);
      appendEvent(project, 'memory', '你', `删除记忆「${gone!.title}」`,
        scope === 'personal' ? { memory: gone!.id, scope } : { memory: gone!.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/memory/prefs') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      if (b.learn_paused === undefined && b.inject_paused === undefined) throw badParam('至少提供一个开关');
      const sums: string[] = [];
      if (b.learn_paused !== undefined) {
        if (typeof b.learn_paused !== 'boolean') throw badParam('learn_paused 必须为布尔');
        if (proj.prefs.learn_paused !== b.learn_paused) sums.push(b.learn_paused ? '暂停从工作学习' : '恢复从工作学习');
        proj.prefs.learn_paused = b.learn_paused;
      }
      if (b.inject_paused !== undefined) {
        if (typeof b.inject_paused !== 'boolean') throw badParam('inject_paused 必须为布尔');
        if (proj.prefs.inject_paused !== b.inject_paused) sums.push(b.inject_paused ? '暂停向 agent 提供' : '恢复向 agent 提供');
        proj.prefs.inject_paused = b.inject_paused;
      }
      if (sums.length) appendEvent(project, 'memory', '你', sums.join('、'), { pref: 'memory' });
      return { ok: true, learn_paused: proj.prefs.learn_paused, inject_paused: proj.prefs.inject_paused, initialized: false };
    }
    // 冲突预警演示态（M3 R5b，D27）：seed.conflicts 是静态信号（演示态不模拟文档 mtime 时序，
    // 与判据①③恒不触发同款注记）；「复检归零」按该功能出现晚于 base_at 的**新通过记录**
    // 即消演示（真值在内核 + contract.py）。GET /api/checks 的 features[].conflict（黄条/
    // 抽屉数据源）与 GET /api/inbox 的 conflict 候选同读这份判定——镜像内核一处推导两处消费。
    const activeConflictOf = (proj: MockProject, feature: string, baseAt: string): boolean => {
      const lastPass = [...proj.checks]
        .filter((r) => r.feature === feature && (r.acceptance ?? null) === null)
        .reverse().find((r) => r.kind !== 'waiver' && r.ok);
      return !lastPass || !(Date.parse(lastPass.at) > Date.parse(baseAt));
    };
    const conflictCandidateOf = (proj: MockProject, c: MockConflictSeed): InboxCandidate => {
      const name = proj.seed.features.find((f) => f.id === c.feature)?.name ?? c.feature;
      const n = c.docs.length;
      return {
        id: `conflict:${c.feature}`, type: 'conflict', project: proj.seed.path,
        title: `功能「${name}」体检通过后有 ${n} 份相关文档被改动`,
        suggest: `体检通过后有 ${n} 份相关文档被改动，结论可能过期，请重新体检确认。`,
        evidence: [...c.docs.map((d) => `${d}（体检通过之后被改动）`), `最近一次体检通过：${c.base_at}`],
        adopt: { endpoint: '/api/checks/run', body: { feature: c.feature } },
      };
    };
    if (method === 'GET' && path === '/api/inbox') {
      // M2 第 4 轮同语义：候选 = seed 演示种子（演示通道静态数据；规则真值在内核）按忽略
      // 指纹剔除，再按 mock 现态做「仍适用」过滤（聚簇的全部文件已归属 / 失联引用已清理
      // → 采纳后不再出现，与内核「候选按数据现算消失」同口径）；triage = tri<2 任务；
      // 只读项目空表 200（契约：无 .archmap/ 就没有收件箱）。
      const [, proj] = opened(q);
      if (proj.mode !== 'initialized') {
        return { project: proj.seed.path, provider: 'rules', candidates: [], submitted: [], dismissed: [], triage: [], count: { candidates: 0, submitted: 0, triage: 0, total: 0 } };
      }
      const mounted = new Set(proj.seed.features.flatMap((f) => f.files));
      const docPaths = new Set((proj.seed.docs ?? []).map((d) => d.path));
      const applicable = (cand: InboxCandidate): boolean => {
        if (cand.type === 'cluster') {
          const files = Array.isArray((cand.adopt?.body as { files?: unknown })?.files)
            ? (cand.adopt!.body as { files: string[] }).files : [];
          return files.some((f) => !mounted.has(f));
        }
        if (cand.type === 'docref') {
          const id = (cand.adopt?.body as { id?: unknown })?.id;
          const task = typeof id === 'string' ? proj.tasks.find((x) => x.id === id) : undefined;
          return Boolean(task?.docs.some((d) => !docPaths.has(d)));
        }
        return true;
      };
      const candidates = (proj.seed.inbox?.candidates ?? [])
        .filter((cand) => !proj.dismissed.some((d) => d.id === cand.id))
        .filter(applicable)
        .map((cand) => structuredClone(cand));
      // conflict 候选（M3 R5b，D27）由 seed.conflicts 同源生成（与 features[].conflict 同一
      // 份 active 判定），同样过忽略指纹；「仍适用」= 复检通过后消失（复检归零演示口径）。
      for (const c of proj.seed.conflicts ?? []) {
        if (proj.dismissed.some((d) => d.id === `conflict:${c.feature}`)) continue;
        if (activeConflictOf(proj, c.feature, c.base_at)) candidates.push(conflictCandidateOf(proj, c));
      }
      // 暂存候选（M3 R1b D22-2）：seed 静态演示 + inbox/submit 追加的实例态；被忽略指纹
      // 同样从本列表剔除（与规则候选同口径）。total 语义不变（不含 submitted，契约）。
      const submitted = proj.submitted.filter((s) => !proj.dismissed.some((d) => d.id === s.id));
      const triage = proj.tasks.filter((t) => t.tri === '待分诊' || t.tri === '等信息');
      return {
        project: proj.seed.path,
        provider: 'rules',
        candidates,
        submitted: structuredClone(submitted),
        dismissed: [...proj.dismissed],
        triage,
        count: {
          candidates: candidates.length,
          submitted: submitted.length,
          triage: triage.length,
          total: candidates.length + triage.length,
        },
      };
    }
    if (method === 'POST' && path === '/api/inbox/submit') {
      // M3 R1b D22-2 同语义：宿主 agent 送候选的唯一显式通道；kind 认 spec/harvest/generate
      // 三类 + 0.2.0 P5 增 canvas-note（画布批注意图）+ 0.2.0 P8 增 review（模型复核参考，
      // 第二意见；均只加不改名）；payload 必须是 JSON 对象（引擎不解释内部键，原样暂存原样透出）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const kind = isRecord(body) && typeof body.kind === 'string' ? body.kind.trim() : '';
      if (kind !== 'spec' && kind !== 'harvest' && kind !== 'generate' && kind !== 'canvas-note' && kind !== 'review') {
        throw badParam('kind 只认 spec / harvest / generate / canvas-note / review 五类');
      }
      const title = isRecord(body) && typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) throw badParam('title 必填（trim 后非空）');
      if (!isRecord(body) || !isRecord(body.payload)) throw badParam('payload 必须是 JSON 对象');
      // generate 三数组轻量准入（0.1.0 主菜A / P4，镜像内核口径）：features 条目 name 必填、
      // tasks 条目 title 必填、flowEdges 条目只查对象形态；独立封顶 64/128/64 防滥用。
      if (kind === 'generate') {
        const feats = Array.isArray(body.payload['features']) ? body.payload['features'] : [];
        const edges = Array.isArray(body.payload['flowEdges']) ? body.payload['flowEdges'] : [];
        const tasks = Array.isArray(body.payload['tasks']) ? body.payload['tasks'] : [];
        if (feats.length > 64) throw badParam('generate 负载 features 超过 64 条上限');
        if (edges.length > 128) throw badParam('generate 负载 flowEdges 超过 128 条上限');
        if (tasks.length > 64) throw badParam('generate 负载 tasks 超过 64 条上限');
        feats.forEach((f, i) => {
          if (!isRecord(f) || typeof f['name'] !== 'string' || !f['name'].trim()) {
            throw badParam(`generate 负载 features[${i}] 缺 name（必填）`);
          }
        });
        edges.forEach((e, i) => {
          if (!isRecord(e)) throw badParam(`generate 负载 flowEdges[${i}] 必须是对象`);
        });
        tasks.forEach((tk, i) => {
          if (!isRecord(tk) || typeof tk['title'] !== 'string' || !tk['title'].trim()) {
            throw badParam(`generate 负载 tasks[${i}] 缺 title（必填）`);
          }
        });
      }
      const by = isRecord(body) && typeof body.by === 'string' && body.by.trim() ? body.by.trim() : 'agent';
      let max = 0;
      for (const s of proj.submitted) {
        const m = new RegExp(`^${kind}:(\\d+)$`).exec(s.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `${kind}:${max + 1}`;
      proj.mode = 'initialized';
      proj.submitted.push({ id, type: kind, title, payload: structuredClone(body.payload), by, at: new Date().toISOString() });
      const SUMS: Record<string, string> = {
        spec: `收到需求起草候选「${title}」`,
        harvest: `收到会话采收候选「${title}」`,
        generate: `收到功能生成候选「${title}」`,
        'canvas-note': `收到画布意图候选「${title}」`,
      };
      appendEvent(project, 'inbox', by, SUMS[kind]!, { candidate: id, kind, by });
      return { ok: true, id, submitted: structuredClone(proj.submitted), initialized: false };
    }
    if (method === 'POST' && path === '/api/inbox/dismiss') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const id = isRecord(body) && typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw badParam('缺少 id');
      if (id.length > 256) throw badParam('id 超过 256 字符');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const type = isRecord(body) && typeof body.type === 'string' ? body.type.trim() : '';
      const title = isRecord(body) && typeof body.title === 'string' ? body.title.trim() : '';
      const record: InboxDismissed = { id, type, title, at: new Date().toISOString() };
      const i = proj.dismissed.findIndex((d) => d.id === id);
      if (i >= 0) proj.dismissed[i] = record;
      else proj.dismissed.push(record);
      appendEvent(project, 'inbox', '你', `忽略候选：${title || id}`, { candidate: id });
      return { ok: true, dismissed: [...proj.dismissed], initialized: false };
    }
    // ---- 需求库（M3 R1b D22，契约 §需求库）：specs 内存态读写同语义 ----
    if (method === 'GET' && path === '/api/specs') {
      const [, proj] = opened(q);
      const typeFilter = q.get('type');
      const featureFilter = q.get('feature');
      const specs = proj.mode === 'readonly' ? [] : proj.specs
        .filter((s) => (!typeFilter || s.type === typeFilter)
          && (!featureFilter || s.mounts.some((m) => m === `feature:${featureFilter}` || m === featureFilter)));
      return { specs: structuredClone(specs), total: specs.length };
    }
    if (method === 'POST' && path === '/api/spec/create') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const title = isRecord(body) && typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) throw badParam('title 必填（trim 后非空）');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const b = isRecord(body) ? body : {};
      const specType = typeof b.type === 'string' ? b.type.trim() : '';
      const status = typeof b.status === 'string' ? b.status.trim() : '';
      const mounts = cleanMounts(b.mounts ?? []);
      const specBody = typeof b.body === 'string' ? b.body : '';
      if (specBody.length > 256 * 1024) throw badParam('body 超过 256 KiB 上限');
      let max = 0;
      for (const s of proj.specs) {
        const m = /^s(\d+)$/.exec(s.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
      const id = `s${max + 1}`;
      const initialized = proj.mode === 'readonly';
      proj.mode = 'initialized';
      proj.specs.push({ id, title, type: specType, status, mounts, body: specBody, mtime: Math.floor(Date.now() / 1000) });
      appendEvent(project, 'spec', '你', `创建需求「${title}」`, { spec: id });
      return { id, initialized };
    }
    if (method === 'POST' && path === '/api/spec/update') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id.trim() : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('spec_not_found', `需求不存在：${id}`, 404);
      const s = proj.specs.find((x) => x.id === id);
      if (!s) throw new KernelError('spec_not_found', `需求不存在：${id}`, 404);
      const b = isRecord(body) ? body : {};
      if (b.title === undefined && b.type === undefined && b.status === undefined
        && b.mounts === undefined && b.body === undefined) {
        throw badParam('至少提供一个可更新字段');
      }
      snapBefore(project, 'spec/update', [`.archmap/specs/${id}.md`]);
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim()) throw badParam('title 必填（trim 后非空）');
        s.title = b.title.trim();
      }
      if (b.type !== undefined && typeof b.type === 'string') s.type = b.type.trim();
      if (b.status !== undefined && typeof b.status === 'string') s.status = b.status.trim();
      if (b.mounts !== undefined) s.mounts = cleanMounts(b.mounts);
      if (b.body !== undefined) {
        if (typeof b.body !== 'string') throw badParam('body 必须为字符串');
        s.body = b.body;
      }
      s.mtime = Math.floor(Date.now() / 1000);
      appendEvent(project, 'spec', '你', `更新需求「${s.title}」`, { spec: s.id });
      return { ok: true };
    }
    if (method === 'POST' && path === '/api/spec/delete') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id.trim() : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('spec_not_found', `需求不存在：${id}`, 404);
      const i = proj.specs.findIndex((x) => x.id === id);
      if (i < 0) throw new KernelError('spec_not_found', `需求不存在：${id}`, 404);
      snapBefore(project, 'spec/delete', [`.archmap/specs/${id}.md`]);
      const [gone] = proj.specs.splice(i, 1);
      appendEvent(project, 'spec', '你', `删除需求「${gone!.title}」`, { spec: gone!.id });
      return { ok: true };
    }
    // ---- 功能体检（M2 第 5 轮，契约 §checks）：记录内存态 + 同语义推导 ----
    // mock 无法真跑子进程与 git：三态推导镜像内核可用判据（②挂载集快照比对 + 从未体检），
    // 判据①③（git 改动集 / 归属文档 mtime）在演示态恒不触发（changed 恒空——如实，不硬造）。
    // M3 R1a/R4：豁免行（kind=waiver）进同一张判定表——最近记录是豁免 → waived（演示态无
    // 判据①③数据，恒不回待复检，如实）；条目级与功能级记录互不混流（D32，内核 entries_for 同口径）。
    const mockStream = (proj: MockProject, feature: string, acceptance: string | null): CheckRecord[] =>
      proj.checks.filter((r) => r.feature === feature && (r.acceptance ?? null) === acceptance);
    const mockHealthOf = (proj: MockProject) => {
      const out: {
        feature: string; name: string; state: string; last_at: string | null; last_ok: boolean | null;
        changed: string[]; waiver?: { at: string; by: string; reason: string; acceptance: string | null };
        conflict?: { docs: string[]; base_at: string };
      }[] = [];
      for (const f of proj.seed.features) {
        if (!f.check) continue;
        const recs = mockStream(proj, f.id, null);
        const last = recs[recs.length - 1];
        const lastRun = [...recs].reverse().find((r) => r.kind !== 'waiver');
        const lastPass = [...recs].reverse().find((r) => r.kind !== 'waiver' && r.ok);
        let state = 'stale';
        let changed: string[] = [];
        let waiver: { at: string; by: string; reason: string; acceptance: string | null } | undefined;
        if (last && last.kind === 'waiver') {
          state = 'waived';
          if (last.waiver) {
            waiver = { at: last.at, by: last.waiver.by, reason: last.waiver.reason, acceptance: last.acceptance ?? null };
          }
        } else if (lastRun && lastRun.ok) {
          state = 'pass';
          if (lastPass) {
            const nowSet = [...new Set(f.files)].sort().join('|');
            const baseSet = [...new Set(lastPass.files)].sort().join('|');
            if (nowSet !== baseSet) state = 'stale'; // ② 挂载集变化触发待复检（不进清单）
          }
        } else if (lastRun) {
          state = 'fail';
          changed = lastPass ? lastPass.changed : [];
        }
        const conflict = (proj.seed.conflicts ?? [])
          .filter((c) => c.feature === f.id && activeConflictOf(proj, c.feature, c.base_at))[0];
        out.push({
          feature: f.id, name: f.name, state,
          last_at: (last ?? lastRun)?.at ?? null,
          last_ok: state === 'waived' ? null : lastRun ? lastRun.ok : null,
          changed,
          ...(waiver ? { waiver } : {}),
          ...(conflict ? { conflict: { docs: conflict.docs, base_at: conflict.base_at } } : {}),
        });
      }
      return out;
    };
    if (method === 'GET' && path === '/api/checks') {
      const [project, proj] = opened(q);
      if (proj.mode !== 'initialized') {
        return { project, total: 0, checks: [], features: [] };
      }
      return { project, total: proj.checks.length, checks: [...proj.checks], features: mockHealthOf(proj) };
    }
    // ---- 巡视周报（M3 R5c，契约 §巡视周报）：四件演示态聚合 ----
    // 健康取 mockHealthOf 现态计数（四态 + 未配置体检 + 最近通过/失败时刻）；三件问题从
    // seed.inbox 的演示候选同源取件（docref/pitverify/taskstall，与收件箱同一演示种子；
    // **不滤忽略指纹**——与内核同口径：周报是现存问题的时点快照，忽略只管收件箱那条建议，
    // docref 另按「仍适用」过滤——采纳清理后候选消失）。演示态不模拟时间窗（recent7 恒 0、
    // days 恒 null、无归属文档陈旧件——真值在内核 + contract.py），只读项目四件全零 200。
    if (method === 'GET' && path === '/api/report') {
      const [project, proj] = opened(q);
      const zeroSection = () => ({ count: 0, recent7: 0, items: [] as Record<string, unknown>[] });
      if (proj.mode !== 'initialized') {
        return {
          project,
          health: { pass: 0, fail: 0, stale: 0, waived: 0, no_check: 0,
                    failed: [], last_pass_at: null, last_fail_at: null },
          docs: zeroSection(), pits: zeroSection(), tasks: zeroSection(),
        };
      }
      const hs = mockHealthOf(proj);
      const countState = (s: string) => hs.filter((x) => x.state === s).length;
      const runs = proj.checks.filter((r) => (r.kind ?? 'run') === 'run' && (r.acceptance ?? null) === null);
      const lastOk = [...runs].reverse().find((r) => r.ok);
      const lastBad = [...runs].reverse().find((r) => !r.ok);
      const health = {
        pass: countState('pass'), fail: countState('fail'),
        stale: countState('stale'), waived: countState('waived'),
        no_check: proj.seed.features.filter((f) => !f.check).length,
        failed: hs.filter((x) => x.state === 'fail').map((x) => ({ id: x.feature, name: x.name })),
        last_pass_at: lastOk?.at ?? null,
        last_fail_at: lastBad?.at ?? null,
      };
      const docPaths = new Set((proj.seed.docs ?? []).map((d) => d.path));
      const cands = (proj.seed.inbox?.candidates ?? [])
        .filter((cand) => {
          if (cand.type !== 'docref') return true;
          const id = (cand.adopt?.body as { id?: unknown })?.id;
          const task = typeof id === 'string' ? proj.tasks.find((x) => x.id === id) : undefined;
          return Boolean(task?.docs.some((d) => !docPaths.has(d)));
        })
        .map((cand) => structuredClone(cand));
      const docref = cands.filter((c) => c.type === 'docref')
        .map((c) => ({ ...c, days: null, kind: 'missing' as const, path: null, features: [] as string[] }));
      const pitItems = cands.filter((c) => c.type === 'pitverify')
        .map((c) => ({ ...c, days: null }));
      const taskItems = cands.filter((c) => c.type === 'taskstall')
        .map((c) => ({ ...c, days: null }));
      return {
        project,
        health,
        docs: { count: docref.length, recent7: 0, items: docref },
        pits: { count: pitItems.length, recent7: 0, items: pitItems },
        tasks: { count: taskItems.length, recent7: 0, items: taskItems },
      };
    }
    if (method === 'POST' && path === '/api/checks/run') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      // 只读项目拒绝运行（契约：只读语义先于功能查找；mock 未初始化项目即只读形态）。
      if (proj.mode !== 'initialized') {
        throw new KernelError('check_readonly', '该项目是只读打开（还没有项目档案），无法运行体检——先初始化项目档案再试', 403);
      }
      const timeoutSecs = isRecord(body) ? body.timeout_secs : undefined;
      if (timeoutSecs !== undefined && (typeof timeoutSecs !== 'number' || !Number.isInteger(timeoutSecs) || timeoutSecs < 1 || timeoutSecs > 600)) {
        throw badParam('timeout_secs 必须在 1–600 秒之间');
      }
      const named = isRecord(body) && typeof body.feature === 'string' ? body.feature.trim() : '';
      // M3 R1a（D32）：acceptance 点名验收条目，须与 feature 同给（条目 id 功能内唯一）。
      const accNamed = isRecord(body) && typeof body.acceptance === 'string' ? body.acceptance.trim() : '';
      if (accNamed && !named) throw badParam('点名验收条目必须同时给 feature（条目 id 是功能内唯一的）');
      const targets: { f: Feature; a?: AcceptanceEntry }[] = [];
      if (named) {
        const f = proj.seed.features.find((x) => x.id === named);
        if (!f) throw new KernelError('feature_not_found', `功能 id 不存在：${named}`, 404);
        if (accNamed) {
          const a = (f.acceptance ?? []).find((x) => x.id === accNamed);
          if (!a) throw new KernelError('acceptance_not_found', `功能 ${named} 上不存在验收条目 ${accNamed}`, 404);
          if (!a.check?.trim()) throw badParam(`验收条目 ${named}:${accNamed} 未配置体检命令（人工验收条目），无命令可运行`);
          targets.push({ f, a });
        } else {
          if (!f.check) throw badParam(`功能 ${named} 未配置体检命令（features.json 的 check 字段），无命令可运行`);
          targets.push({ f });
        }
      } else {
        for (const f of proj.seed.features) if (f.check) targets.push({ f });
      }
      const results: CheckRunResult['results'] = [];
      for (const t of targets) {
        const v = validateCheckCmd(t.a?.check ?? t.f.check ?? '');
        if (!v.ok) throw badParam(`${t.a ? '验收条目' : '功能'} ${t.f.id} 的体检命令不合法：${v.reason}`);
        // mock 不实际执行命令（演示态）：按通过模拟；记录与事件同内核一次落盘。
        const at = new Date().toISOString();
        const rec: CheckRecord = {
          at, feature: t.f.id, cmd: v.cmd, ok: true, timeout: false, exit: 0, commit: null,
          changed: [], files: [...new Set(t.f.files)], kind: 'run',
          ...(t.a ? { acceptance: t.a.id } : {}),
        };
        proj.checks.push(rec);
        const label = t.a ? `验收 ${t.a.id}·${t.f.name}` : t.f.name;
        appendEvent(project, 'check', '你', `体检通过「${label}」`,
          { feature: t.f.id, result: 'pass', ...(t.a ? { acceptance: t.a.id } : {}) });
        results.push({
          feature: t.f.id, ...(t.a ? { acceptance: t.a.id } : {}),
          cmd: v.cmd, ok: true, timeout: false, exit: 0, changed: [], at, stdout: '', stderr: '',
        });
      }
      return { ok: true, ran: results.length, results };
    }
    // ---- 红灯签字放行（M3 R1a D33，契约 §checks/waive）：演示态同一张前置判定表 ----
    // mock 演示态判据①③不触发 → 状态只由记录序决定：当前态 fail 才许豁免、已豁免再 waive
    // 拒绝（bad_param）、通过/待复检/无记录拒绝（bad_param）；条目点名不存在 → acceptance_not_found。
    if (method === 'POST' && path === '/api/checks/waive') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') {
        throw new KernelError('check_readonly', '该项目是只读打开（还没有项目档案），无法运行体检——先初始化项目档案再试', 403);
      }
      const feature = isRecord(body) && typeof body.feature === 'string' ? body.feature.trim() : '';
      if (!feature) throw badParam('缺少 feature');
      const reason = isRecord(body) && typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason) throw badParam('reason 必填非空（为什么放行）');
      const by = isRecord(body) && typeof body.by === 'string' && body.by.trim() ? body.by.trim() : '用户';
      const accNamed = isRecord(body) && typeof body.acceptance === 'string' ? body.acceptance.trim() : '';
      const f = proj.seed.features.find((x) => x.id === feature);
      if (!f) throw new KernelError('feature_not_found', `功能 id 不存在：${feature}`, 404);
      if (accNamed && !(f.acceptance ?? []).some((x) => x.id === accNamed)) {
        throw new KernelError('acceptance_not_found', `功能 ${feature} 上不存在验收条目 ${accNamed}`, 404);
      }
      const stream = mockStream(proj, feature, accNamed || null);
      const last = stream[stream.length - 1];
      if (last && last.kind === 'waiver') throw badParam('该体检对象已有生效豁免（先复检出新红灯再放行）');
      const red = last && !last.ok ? last : null;
      if (!red) throw badParam('无生效红灯可豁免（当前不是失败态）');
      const at = new Date().toISOString();
      // 豁免行没有运行字段（cmd/ok/…引擎不落这些键）——读侧一律先按 kind 分流。
      const rec = {
        at, feature, kind: 'waiver', acceptance: accNamed || null,
        waiver: { reason, by }, ref: red.at,
      } as unknown as CheckRecord;
      proj.checks.push(rec);
      appendEvent(project, 'waive', '你', `『${f.name}』体检红灯已签字放行`, {
        feature, by, ref: red.at, ...(accNamed ? { acceptance: accNamed } : {}),
      });
      const waiver: CheckWaiveResult['waiver'] = {
        at, feature, kind: 'waiver', acceptance: accNamed || null, waiver: { reason, by }, ref: red.at,
      };
      return { ok: true, waiver };
    }
    // ---- 派单流转（M3 R3a，契约 §task/workorder · §task/claim · §task/submit，D24/D31）----
    // 工单包现算（与内核 workorder_value 同口径的演示实现）：任务全文 + docs 存在性 +
    // 路上的坑（上方 pitOnTask 三口径，risk「N 坑」同源复用）+ 体检基线（planned∪actual
    // 配 check 的功能）。
    const workorderOf = (project: string, proj: MockProject, t: Task): WorkorderResult => {
      const plannedActual = [...new Set([...t.planned, ...t.actual])];
      const docs = t.docs.map((d) => ({ path: d, exists: (proj.seed.docs ?? []).some((x) => x.path === d) }));
      const pits = proj.pits.filter((p) => p.state === '未修' && pitOnTask(p.mounts ?? [], plannedActual, t.files));
      const health = mockHealthOf(proj);
      const checks = plannedActual.flatMap((fid) => {
        const f = proj.seed.features.find((x) => x.id === fid);
        const h = health.find((x) => x.feature === fid);
        return f?.check && h ? [{ ...h, check: f.check }] : [];
      });
      return { project, task: structuredClone(t), docs, pits: structuredClone(pits), checks };
    };
    if (method === 'GET' && path === '/api/task/workorder') {
      const [project, proj] = opened(q);
      const id = q.get('id')?.trim() ?? '';
      if (!id) throw badParam('缺少 id');
      if (proj.mode !== 'initialized') throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const t = proj.tasks.find((x) => x.id === id);
      if (!t) throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      return workorderOf(project, proj, t);
    }
    if (method === 'POST' && path === '/api/task/claim') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const t = proj.tasks.find((x) => x.id === id);
      if (!t) throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const claimant = isRecord(body) && typeof body.claimant === 'string' && body.claimant.trim()
        ? body.claimant.trim() : 'agent';
      // 前置校验（D24 状态机，与内核同码）：tri=可派发 且 agent=待派发/空。
      const unassigned = !t.agent.trim() || t.agent === '待派发';
      if (t.tri !== '可派发' || !unassigned) {
        throw new KernelError('task_state_conflict',
          `任务「${t.title}」现在不能领取：要先分诊为「可派发」且还没有经办人（当前分诊「${t.tri}」、经办「${t.agent}」）`, 409);
      }
      snapBefore(project, 'task/claim', [`.archmap/tasks/${id}.md`]);
      t.agent = claimant;
      t.stage = '实现中';
      appendEvent(project, 'task', '你', `领取任务「${t.title}」`, { task: t.id });
      // risk 同源现算（M3 R3b D25「claim 响应内嵌」）：领取前后值一致（claim 只写 agent/stage）。
      return { ok: true, id: t.id, agent: claimant, stage: '实现中', risk: riskOf(proj, t), workorder: workorderOf(project, proj, t) };
    }
    if (method === 'POST' && path === '/api/task/submit') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      const id = isRecord(body) && typeof body.id === 'string' ? body.id : '';
      if (!project) throw badParam('缺少 project');
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const t = proj.tasks.find((x) => x.id === id);
      if (!t) throw new KernelError('task_not_found', `任务不存在：${id}`, 404);
      const claimant = isRecord(body) && typeof body.claimant === 'string' && body.claimant.trim()
        ? body.claimant.trim() : 'agent';
      // 前置校验（D24）：stage=实现中 且 claimant 与 agent 一致（防误提交他人工单）。
      if (t.stage !== '实现中' || t.agent !== claimant) {
        throw new KernelError('task_state_conflict',
          `任务「${t.title}」现在不能这样提交：要在「实现中」阶段、且由领取时的经办人提交（当前阶段「${t.stage}」、经办「${t.agent}」、本次申报「${claimant}」）`, 409);
      }
      const timeoutSecs = isRecord(body) ? body.timeout_secs : undefined;
      if (timeoutSecs !== undefined && (typeof timeoutSecs !== 'number' || !Number.isInteger(timeoutSecs) || timeoutSecs < 1 || timeoutSecs > 600)) {
        throw badParam('timeout_secs 必须在 1–600 秒之间');
      }
      const rawItems = isRecord(body) && Array.isArray(body.evidence) ? body.evidence : null;
      if (!rawItems || rawItems.length === 0) {
        throw badParam('缺少证据清单（evidence 非空数组）：完工证据必须逐条附体检命令、申报退出码与运行记录引用');
      }
      // 声明集（D31）：covers 现存条目 check ∪ planned/actual 功能 check；三者皆空 → bad_param。
      const declared: { cmd: string; fid: string; ref: string }[] = [];
      for (const cover of t.covers ?? []) {
        const [fid, aid] = cover.split(':');
        const f = proj.seed.features.find((x) => x.id === fid);
        const a = f?.acceptance?.find((x) => x.id === aid);
        if (f && a?.check) declared.push({ cmd: a.check.trim(), fid: f.id, ref: cover });
      }
      for (const fid of [...new Set([...t.planned, ...t.actual])]) {
        const f = proj.seed.features.find((x) => x.id === fid);
        if (f?.check) declared.push({ cmd: f.check.trim(), fid: f.id, ref: fid });
      }
      if (!(t.covers ?? []).length && !t.planned.length && !t.actual.length) {
        throw badParam('工单未声明作用范围（planned/actual 与 covers 皆空）：请先声明要影响的功能或要覆盖的验收条目');
      }
      // 逐条校验（与内核同规则；mock 不实际执行命令——复跑按通过模拟，同 checks/run 演示态）。
      const entries: { cmd: string; fid: string; ref: string; exit: number; note: string }[] = [];
      rawItems.forEach((raw, i) => {
        const no = i + 1;
        if (!isRecord(raw)) throw badParam(`证据清单第 ${no} 条必须是对象（cmd/exit/note 三字段）`);
        const cmd = typeof raw.cmd === 'string' ? raw.cmd.trim() : '';
        if (!cmd) throw badParam(`证据清单第 ${no} 条缺 cmd（体检命令原文）`);
        const exit = raw.exit;
        if (typeof exit !== 'number' || !Number.isInteger(exit)) {
          throw badParam(`证据清单第 ${no} 条缺 exit（agent 申报退出码，整数——引擎只留档比对，判定以复跑为准）`);
        }
        const note = typeof raw.note === 'string' ? raw.note.trim() : '';
        if (!note) {
          throw badParam(`证据清单第 ${no} 条缺 note（命令输出引用：会话日志/终端留档位置）——无输出引用的声明行不受理；命令全文留运行记录，不写入工单`);
        }
        const hit = declared.find((d) => d.cmd === cmd);
        if (!hit) {
          throw badParam(`证据清单第 ${no} 条的命令不在声明集内：${cmd}——声明集 = covers 条目的体检命令 ∪ planned/actual 功能的体检命令`);
        }
        const v = validateCheckCmd(hit.cmd);
        if (!v.ok) throw badParam(`声明集命令不合法（功能 ${hit.fid}）：${v.reason}`);
        entries.push({ cmd: hit.cmd, fid: hit.fid, ref: hit.ref, exit, note });
      });
      const results: TaskSubmitResult['results'] = [];
      const archived: string[] = [];
      for (const e of entries) {
        const f = proj.seed.features.find((x) => x.id === e.fid)!;
        const at = new Date().toISOString();
        const entryAid = e.ref.includes(':') ? e.ref.split(':')[1] : undefined;
        const rec: CheckRecord = {
          at, feature: e.fid, cmd: e.cmd, ok: true, timeout: false, exit: 0, commit: null,
          changed: [], files: [...new Set(f.files)],
          ...(entryAid ? { acceptance: entryAid } : {}),
        };
        proj.checks.push(rec);
        appendEvent(project, 'check', '你', `体检通过「${entryAid ? `验收 ${entryAid}·${f.name}` : f.name}」`,
          { feature: e.fid, result: 'pass', task: t.id, ...(entryAid ? { acceptance: entryAid } : {}) });
        results.push({
          cmd: e.cmd, ref: e.ref, note: e.note, declared_exit: e.exit, exit: 0,
          ok: true, timeout: false, mismatch: e.exit !== 0, changed: [], at, stdout: '', stderr: '',
        });
        archived.push(JSON.stringify({ cmd: e.cmd, exit: 0, at, ref: e.ref, note: e.note }));
      }
      // mock 演示态复跑恒通过（不执行命令，同 checks/run 演示态）：全过 → 待验收 + evidence 落档。
      snapBefore(project, 'task/submit', [`.archmap/tasks/${id}.md`]);
      t.stage = '待验收';
      t.evidence = archived;
      appendEvent(project, 'task', '你', `提交待验收「${t.title}」`, { task: t.id });
      return { ok: true, accepted: true, id: t.id, stage: '待验收', results };
    }
    // ---- 版本管理（M2 第 5 轮·后半，契约 §版本管理）：history 三路由同语义 ----
    // 当前态文本按对象现序列化（mockFileText/mockTaskText/mockFeaturesText 在外层作用域，
    // 写前快照 snapBefore 与历史查看共用）；deleted_now 现算（任务/坑/记忆按内存态成员判定）
    // ——回收站反查口径与内核一致（D19）。恢复：结构态直推内存态（演示通道；恢复落盘真值由
    // 内核 + contract.py 断言），防误批次在演示态不带（snapshot_id 恒 null）。
    if (method === 'GET' && path === '/api/history') {
      const [project, proj] = opened(q);
      if (proj.mode !== 'initialized') return { project, total: 0, batches: [] };
      const batches: HistoryBatch[] = proj.history.map((b) => ({
        id: b.id, at: b.at, op: b.op,
        files: b.files.map((f) => ({ path: f.path, deleted_now: mockFileText(proj, f.path) === null })),
      }));
      return { project, total: batches.length, batches };
    }
    if (method === 'GET' && path === '/api/history/item') {
      const [project, proj] = opened(q);
      const id = q.get('id')?.trim() ?? '';
      if (!id) throw badParam('缺少 id');
      const fpath = q.get('path')?.trim() ?? '';
      if (!fpath) throw badParam('缺少 path');
      if (proj.mode !== 'initialized') throw new KernelError('history_not_found', `历史批次不存在：${id}`, 404);
      const batch = proj.history.find((b) => b.id === id);
      if (!batch) throw new KernelError('history_not_found', `历史批次不存在：${id}`, 404);
      const file = batch.files.find((f) => f.path === fpath);
      if (!file) throw new KernelError('history_not_found', `路径不在该批次内：${id} 不含 ${fpath}`, 404);
      return {
        project, id, at: batch.at, op: batch.op, path: file.path,
        content: file.content, current: mockFileText(proj, file.path),
      };
    }
    if (method === 'POST' && path === '/api/history/restore') {
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const id = isRecord(body) && typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) throw badParam('缺少 id');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      if (proj.mode !== 'initialized') throw new KernelError('history_not_found', `历史批次不存在：${id}`, 404);
      const batch = proj.history.find((b) => b.id === id);
      if (!batch) throw new KernelError('history_not_found', `历史批次不存在：${id}`, 404);
      const only = isRecord(body) && typeof body.path === 'string' ? body.path.trim() : '';
      const targets = only ? batch.files.filter((f) => f.path === only) : batch.files;
      if (only && !targets.length) {
        throw new KernelError('history_not_found', `路径不在该批次内：${id} 不含 ${only}`, 404);
      }
      const restored: string[] = [];
      for (const f of targets) {
        const tm = /^\.archmap\/tasks\/(.+)\.md$/.exec(f.path);
        if (tm && f.task) {
          const i = proj.tasks.findIndex((x) => x.id === tm[1]);
          const t = structuredClone(f.task);
          if (i >= 0) proj.tasks[i] = t;
          else proj.tasks.push(t);
        }
        const pm = /^\.archmap\/pits\/(.+)\.md$/.exec(f.path);
        if (pm && f.pit) {
          const i = proj.pits.findIndex((x) => x.id === pm[1]);
          const p = structuredClone(f.pit);
          if (i >= 0) proj.pits[i] = p;
          else proj.pits.push(p);
        }
        if (f.path === '.archmap/features.json') {
          try {
            const parsed = JSON.parse(f.content) as { version?: unknown; features?: unknown };
            if (isRecord(parsed) && parsed.version === 0 && Array.isArray(parsed.features)) {
              proj.seed.features = structuredClone(parsed.features) as Feature[];
            }
          } catch { /* 演示文本不合法就保持现态（真值在内核 + contract.py） */ }
        }
        restored.push(f.path);
      }
      return { ok: true, restored, snapshot_id: null };
    }
    if (method === 'GET' && path === '/api/replay') {
      // M3 R5a（D26，契约 §回放）：演示通道同语义重建——按最晚 ≤at 快照批次取历史字节、
      // 写前快照口径、缺口分类（no_material「该时段无留档」/ no_snapshot 逐路径）与内核一致；
      // 演示种子没有的素材（layout 快照、specs/memory 历史）按真实项目同款口径出缺口。
      // 真值由内核 + contract.py 断言（mock 头同款分工）；健康推导是演示简化（末条记录规则）。
      if (!q.get('project')?.trim()) throw badParam('缺少 project');
      const at = q.get('at')?.trim() ?? '';
      if (!at) throw badParam('缺少 at');
      const atMs = Date.parse(at);
      if (!Number.isFinite(atMs)) {
        throw badParam(`at 必须是 RFC 3339 时刻（秒精度，如 2026-11-18T10:00:00Z）：${at}`);
      }
      const [project, proj] = opened(q);
      const keep = (entryAt: string): boolean => {
        const t = Date.parse(entryAt);
        return !Number.isFinite(t) || t <= atMs;
      };
      if (proj.mode !== 'initialized') {
        return {
          project, at, effective_at: null, batch: null, features: null, layout: null,
          tasks: [], specs: [], pits: [], memory: [], health: [], checks: [], events: [],
          gaps: [], notes: [],
        };
      }
      const ordered = [...proj.history].sort(
        (a, b) => (Date.parse(a.at) - Date.parse(b.at)) || a.id.localeCompare(b.id),
      );
      interface ReplayPick { ms: number; id: string; at: string; file: MockHistorySeed['files'][number] }
      const picks = new Map<string, ReplayPick>();
      const later = new Map<string, boolean>();
      let effective: ReplayPick | null = null;
      for (const b of ordered) {
        const ms = Date.parse(b.at);
        for (const f of b.files) {
          if (Number.isFinite(ms) && ms > atMs) later.set(f.path, true);
          if (!Number.isFinite(ms) || ms > atMs) continue;
          const cur = picks.get(f.path);
          if (!cur || ms > cur.ms || (ms === cur.ms && b.id > cur.id)) {
            const pk: ReplayPick = { ms, id: b.id, at: b.at, file: f };
            picks.set(f.path, pk);
            if (!effective || pk.ms > effective.ms || (pk.ms === effective.ms && pk.id > effective.id)) {
              effective = pk;
            }
          }
        }
      }
      const strip = (p: string) => p.replace(/^\.archmap\//, '');
      const gapFor = (scope: string, label: string, known: string[], missing: string[], hasLater: boolean) => {
        if (!missing.length) return null;
        if (missing.length >= known.length && hasLater) {
          return {
            scope, code: 'no_material',
            message: `该时段无留档：${label}在所选时刻没有可用快照（对象多为该时刻之后创建或改动），不显示、不猜测补全`,
          };
        }
        return {
          scope, code: 'no_snapshot',
          message: `以下对象在所选时刻没有留档快照（多为该时刻之后创建或改动），按口径不显示：${missing.map(strip).join('、')}`,
        };
      };
      const gaps: { scope: string; code: string; message: string }[] = [];
      const parseJson = (text: string, what: string): unknown => {
        try {
          return JSON.parse(text);
        } catch {
          throw new KernelError('protocol_error', `回放快照不是合法 JSON（${what}，演示通道同语义暴露）`, 422);
        }
      };
      // features / layout（单文件维度；已建档即视为存在，与真实项目骨架同款）。
      let features: Feature[] | null = null;
      const fp = picks.get('.archmap/features.json');
      if (fp) {
        const parsed = parseJson(fp.file.content, 'features.json') as { features?: unknown };
        features = Array.isArray(parsed.features) ? (parsed.features as Feature[]) : [];
      } else {
        const g = gapFor('features', '功能', ['.archmap/features.json'], ['.archmap/features.json'],
          later.get('.archmap/features.json') === true);
        if (g) gaps.push(g);
      }
      let layout: { positions: Record<string, Pos>; camera: Camera | null } | null = null;
      const lp = picks.get('.archmap/layout.json');
      if (lp) {
        const parsed = parseJson(lp.file.content, 'layout.json') as { positions?: Record<string, Pos>; camera?: Camera | null };
        layout = { positions: parsed.positions ?? {}, camera: parsed.camera ?? null };
      } else {
        const g = gapFor('layout', '布局', ['.archmap/layout.json'], ['.archmap/layout.json'],
          later.get('.archmap/layout.json') === true);
        if (g) gaps.push(g);
      }
      const collect = <T>(dir: string, scope: string, label: string, current: { id: string }[],
        pick: (f: MockHistorySeed['files'][number], stem: string) => T | null): T[] => {
        const prefix = `.archmap/${dir}/`;
        const known = new Set<string>();
        for (const b of ordered) {
          for (const f of b.files) {
            if (f.path.startsWith(prefix) && f.path.endsWith('.md')) known.add(f.path);
          }
        }
        for (const it of current) known.add(`${prefix}${it.id}.md`);
        const missing: string[] = [];
        const out: T[] = [];
        let hasLater = false;
        for (const p of [...known].sort()) {
          if (later.get(p)) hasLater = true;
          const pk = picks.get(p);
          if (!pk) {
            missing.push(p);
            continue;
          }
          const stem = p.slice(prefix.length, -3);
          const obj = pick(pk.file, stem);
          if (obj) out.push(obj);
        }
        const g = gapFor(scope, label, [...known], missing, hasLater);
        if (g) gaps.push(g);
        return out;
      };
      const tasks = collect('tasks', 'tasks', '任务', proj.tasks,
        (f) => (f.task ? structuredClone(f.task) : null));
      const pits = collect('pits', 'pits', '坑', proj.pits,
        (f) => (f.pit ? structuredClone(f.pit) : null));
      const specs = collect('specs', 'specs', '需求', proj.specs, () => null);
      const memory = collect('memory', 'memory', '项目知识', proj.memories, () => null);
      // 历史三态（演示简化：at ≤ t 的功能级记录末条规则；真值在内核 derive_health + contract）。
      const checksAll = proj.checks.filter((r) => keep(r.at));
      const health: unknown[] = [];
      for (const f of features ?? []) {
        if (!f.check) continue;
        const runs = checksAll.filter((r) => r.feature === f.id && (r.kind ?? 'run') === 'run' && !r.acceptance);
        const waiverRow = checksAll.filter((r) => r.feature === f.id && r.kind === 'waiver')
          .pop() ?? null;
        const lastRun = runs[runs.length - 1] ?? null;
        if (waiverRow && (!lastRun || waiverRow.at >= lastRun.at)) {
          health.push({
            feature: f.id, name: f.name, state: 'waived', last_at: waiverRow.at, last_ok: null, changed: [],
            ...(waiverRow.waiver
              ? { waiver: { at: waiverRow.at, by: waiverRow.waiver.by, reason: waiverRow.waiver.reason, acceptance: waiverRow.acceptance ?? null } }
              : {}),
          });
          continue;
        }
        health.push({
          feature: f.id, name: f.name,
          state: lastRun ? (lastRun.ok ? 'pass' : 'fail') : 'stale',
          last_at: lastRun ? lastRun.at : null,
          last_ok: lastRun ? lastRun.ok : null,
          changed: [],
        });
      }
      const notes = [
        '画布回放只显示功能层：目录与文件的扫描结果没有历史留档，不猜测补全',
        '体检的历史结论按当时的体检记录推导；当时的文件改动证据没有留档，改动清单不回放',
      ];
      if (effective && effective.ms < atMs) {
        notes.push('所选时刻之后没有更近的留档，按最晚可用留档时刻重建（留档是写前快照，记录的是触发那次改动之前的内容）');
      }
      return {
        project, at,
        effective_at: effective ? effective.at : null,
        batch: effective ? effective.id : null,
        features, layout, tasks, specs, pits, memory, health,
        checks: checksAll,
        events: proj.events.filter((e) => keep(e.at)),
        gaps, notes,
      };
    }
    if (method === 'POST' && path === '/api/diff/affected') {
      // 改动影响演示（M2-R9 D14；方向反转 D34）：mock 是演示数据，没有真实 git——工作区
      // 模式给确定性演示改动集（被引用最多的文件：入边闭包才有可观的受影响面；并列取
      // 首现序）并在 seed.imports 上做同语义入边 BFS；提交范围模式如实拒绝（真值由真内核
      // + contract.py 断言）。
      const project = isRecord(body) && typeof body.project === 'string' ? body.project.trim() : '';
      if (!project) throw badParam('缺少 project');
      const proj = projects.get(project);
      if (!proj) throw new KernelError('project_not_open', `项目未打开：${project}`, 404);
      const mode = isRecord(body) && typeof body.mode === 'string' && body.mode ? body.mode : 'worktree';
      if (mode !== 'worktree' && mode !== 'commits') throw badParam(`mode 取值非法：${mode}（可选 worktree,commits）`);
      if (proj.mode !== 'initialized') {
        throw new KernelError('diff_readonly', '该项目是只读打开（还没有项目档案），改动影响分析不可用——先初始化项目档案再试', 403);
      }
      if (mode === 'commits') {
        throw badParam('演示数据没有 git 历史，提交范围分析不可用——连接真实服务后再试');
      }
      const inDeg = new Map<string, number>();
      for (const [, to] of proj.seed.imports) inDeg.set(to, (inDeg.get(to) ?? 0) + 1);
      let changed: string[] = [];
      let best = 0;
      for (const [file, n] of inDeg) {
        if (n > best) { best = n; changed = [file]; }
      }
      // 与内核 diff::affected_closure 同语义（入边方向，D34）：跳数 1 起、起点不计、
      // 先到先定、只看 file→file import 边。
      const adj = new Map<string, string[]>();
      for (const [from, to] of proj.seed.imports) {
        if (from === to) continue;
        const list = adj.get(to) ?? [];
        if (!list.includes(from)) list.push(from);
        adj.set(to, list);
      }
      const src = new Set(changed);
      const affected: { path: string; hop: number }[] = [];
      const hops = new Map<string, number>();
      const queue: [string, number][] = [...src].map((s) => [s, 0]);
      while (queue.length) {
        const [cur, d] = queue.shift()!;
        for (const nx of adj.get(cur) ?? []) {
          if (src.has(nx) || hops.has(nx)) continue;
          hops.set(nx, d + 1);
          affected.push({ path: nx, hop: d + 1 });
          queue.push([nx, d + 1]);
        }
      }
      affected.sort((a, b) => a.hop - b.hop || (a.path < b.path ? -1 : 1));
      const features = proj.seed.features
        .map((f) => {
          const hs = [...new Set(f.files)].map((file) =>
            src.has(file) ? 0 : (hops.get(file) ?? Number.POSITIVE_INFINITY));
          const hop = hs.length ? Math.min(...hs) : Number.POSITIVE_INFINITY;
          return hop === Number.POSITIVE_INFINITY ? null : { id: f.id, name: f.name, hop };
        })
        .filter((x): x is { id: string; name: string; hop: number } => x !== null)
        .sort((a, b) => a.hop - b.hop || (a.id < b.id ? -1 : 1));
      return {
        project, mode, range: null, changed, changed_offgraph: [], rescan: false,
        head: null, affected, features,
      };
    }
    if (ROUTES.some(([, p]) => p === path)) {
      throw new KernelError('method_not_allowed', `${path} 不支持 ${method}`, 405);
    }
    throw new KernelError('not_found', `未知路径：${path}`, 404);
  }

  return {
    kind: 'mock',
    describe: '演示数据（本地模拟，不连服务）',
    projects,
    workspaces,
    personalMemories,
    get: (path) => route('GET', path, undefined),
    post: (path, body) => route('POST', path, body),
    // 事件推送假流（P6）：订阅后先回放 since 之后的存量、再实时跟进——帧文本走与真流
    // 同一套解析（events.ts createSseConsumer），写动作追加事件即推送（等价假流）。
    // `?demo-nostream=1` 模拟「本通道不支持实时推送」：返回 null → 调用方降级轮询兜底。
    openEventStream: (project: string, since: number, handler: EventStreamHandler): EventStreamHandle | null => {
      if (opts.noStream) return null;
      const proj = projects.get(project);
      if (!proj) return null;
      const consumer = createSseConsumer((id, ev) => handler.onEvent(id, ev));
      const push = (text: string) => consumer.push(text);
      let subs = streamSubs.get(project);
      if (!subs) {
        subs = new Set();
        streamSubs.set(project, subs);
      }
      subs.add(push);
      proj.events.slice(since).forEach((e, i) => push(formatSseFrame(since + i + 1, structuredClone(e))));
      return {
        close() {
          subs?.delete(push);
        },
      };
    },
  };
}
