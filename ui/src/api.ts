/** 类型化的内核客户端：只做路径拼装与类型标注，行为全在 transport。 */
import type {
  AcceptanceEntry, Camera, CheckRunResult, ChecksResult, CheckWaiveResult, CreateFeatureResult, CreateMemoryResult, CreatePitResult, CreateSpecResult, CreateTaskResult, DiffAffectedResult, DocDetail, DocListResult, EventsResult, EvidenceInput, FeaturesFlowResult, FeatureWriteResult, FlowUpsert, GenerateSeedResult, Graph, Health,
  HistoryItem, HistoryRestoreResult, HistoryResult, InboxDismissResult, InboxResult, InboxSubmitResult, InitResult, LayoutResult, MemoryListResult, MemoryPrefsResult, OpenResult, Pos, PitListResult, ReanchorConfirmResult, ReanchorMapping, ReplayResult, ReportResult, SaveLayoutResult, ScanProgressResult, SourceBindResult, SpecListResult,
  TaskClaimResult, TaskListResult, TaskSubmitResult, WorkorderResult, WorkspaceData, WorkspaceListResult, WorkspaceSaveResult,
} from './model/types.ts';
import type { WorkspaceSnapshot } from './workspace.ts';
import { installBody, type SkillInstallResult, type SkillStatusResult } from './skillpanel.ts';
import type { Transport } from './transport/types.ts';

export interface Api {
  health(): Promise<Health>;
  openProject(path: string, exclude?: string[]): Promise<OpenResult>;
  initProject(path: string): Promise<InitResult>;
  graph(project: string): Promise<Graph>;
  layout(project: string): Promise<LayoutResult>;
  /** GET /api/events（契约既有端点，K3 起；只读）：`since` 之后的事件 + 文件内总数。 */
  events(project: string, since?: number): Promise<EventsResult>;
  /** 显式写操作：按 key 合并写回 layout.json；camera 省略则不动相机。 */
  saveLayout(project: string, positions: Record<string, Pos>, camera?: Camera): Promise<SaveLayoutResult>;
  /** 显式写操作（K6）：建功能写回 features.json；只读会话惰性建骨架。owner = 归属人（D15，可省 = 无主）。 */
  createFeature(project: string, name: string, files: string[], note?: string, owner?: string): Promise<CreateFeatureResult>;
  /** 显式写操作（0.1.0 主菜A，契约 §功能流程边）：批量 upsert（同 id 覆盖幂等）+按 id delete
   *  （不存在容忍跳过 skipped）。生成候选采纳链路的流程边落点（AI 不直写库——采纳时前端组合）。 */
  featuresFlow(project: string, upserts: FlowUpsert[], deletes: string[]): Promise<FeaturesFlowResult>;
  /** 显式写操作（K6）：给出的字段覆盖，缺省字段不动；note/owner 三态（缺省不动 / null 清除 / 字符串设置）。
   *  `acceptance`（M3 R1a D32 三态：缺省不动 / null 清除 / 数组整体替换；条目 id 可省由引擎编
   *  `A<n>`）——响应带 resolved 后的条目（含引擎生成的 id，采纳链路写任务 covers 要用）。 */
  updateFeature(project: string, id: string, patch: {
    name?: string; note?: string | null; files?: string[]; owner?: string | null;
    acceptance?: NewAcceptanceInput[] | null;
  }): Promise<FeatureWriteResult & { acceptance?: AcceptanceEntry[] }>;
  /** 显式写操作（K6）：按 id 删除并写回。 */
  deleteFeature(project: string, id: string): Promise<FeatureWriteResult>;
  /** 显式写操作（K8 实装）：用户在重锚横幅确认后，把改名映射写回 features.json/layout.json。 */
  confirmReanchor(project: string, mappings: ReanchorMapping[]): Promise<ReanchorConfirmResult>;
  /** 显式写操作（P2）：lib → dir 库绑定写进 sources.json 的 libs（同名覆盖；只读会话惰性建骨架）。
   *  dir=null 为解除绑定（M2 第 4 轮契约增补，收件箱「绑定失联」候选的清理直达）。 */
  bindSource(project: string, lib: string, dir: string | null): Promise<SourceBindResult>;
  /** GET /api/workspace/list（S5，只读）：宿主项目目录下的工作区（按 name 排序）。 */
  listWorkspaces(project: string): Promise<WorkspaceListResult>;
  /** 显式写操作（S5）：保存现场快照（savedAt 引擎盖章；同名覆盖；只读会话惰性建骨架）。 */
  saveWorkspace(project: string, ws: WorkspaceSnapshot): Promise<WorkspaceSaveResult>;
  /** 只读（S5）：读回一个工作区；切换幂等（同一请求恒得同一响应，零写仓）。 */
  loadWorkspace(project: string, name: string): Promise<WorkspaceData>;
  /** 显式写操作（S5）：按 name 删除工作区文件。 */
  deleteWorkspace(project: string, name: string): Promise<FeatureWriteResult>;
  /** GET /api/tasks（契约 §task，M2 第 2 轮，只读）：任务库列表；stage/tri 可选过滤。 */
  listTasks(project: string, filter?: { stage?: string; tri?: string }): Promise<TaskListResult>;
  /** 显式写操作（M2）：新建任务写 .archmap/tasks/<id>.md；只读会话惰性建骨架。 */
  createTask(project: string, draft: TaskDraft): Promise<CreateTaskResult>;
  /** 显式写操作（M2）：给出的字段覆盖，缺省字段不动（body 给字符串才替换正文）。 */
  updateTask(project: string, id: string, patch: Partial<TaskDraft>): Promise<FeatureWriteResult>;
  /** 显式写操作（M2）：按 id 删除任务文件。 */
  deleteTask(project: string, id: string): Promise<FeatureWriteResult>;
  /** GET /api/task/workorder（契约 §task/workorder，M3 R1b D23，只读零写入）：任务资料
   *  现算派生视图（任务全文 + 文档存在性 + 路上的坑 + 体检基线）。 */
  workorder(project: string, id: string): Promise<WorkorderResult>;
  /** 显式写操作（M3 R3a D24）：领取任务（tri=可派发 且未派发）→ agent/stage=实现中 + 内嵌工单包。
   *  claimant = 自报执行者标识（缺省引擎落「agent」）。前置不满足 → 409 task_state_conflict。 */
  claimTask(project: string, id: string, claimant?: string): Promise<TaskClaimResult>;
  /** 显式写操作（M3 R3a D24/D31）：提交完工证据清单（引擎逐条自己复跑判定，不采信申报值；
   *  全过才置「待验收」+ evidence 落档，否则 accepted:false 状态不动）。 */
  submitTask(project: string, id: string, evidence: EvidenceInput[],
             opts?: { claimant?: string; timeoutSecs?: number }): Promise<TaskSubmitResult>;
  /** GET /api/docs（契约 §docs，M2，只读）：绑定目录索引（引擎推断缺字段）。 */
  listDocs(project: string): Promise<DocListResult>;
  /** GET /api/doc（只读）：单篇正文。 */
  readDoc(project: string, path: string): Promise<DocDetail>;
  /** GET /api/pits（契约 §pit，M2 第 3 轮，只读）：坑库列表；state 可选过滤。 */
  listPits(project: string, filter?: { state?: string }): Promise<PitListResult>;
  /** 显式写操作（M2）：新建坑写 .archmap/pits/<id>.md；只读会话惰性建骨架。 */
  createPit(project: string, draft: PitDraft): Promise<CreatePitResult>;
  /** 显式写操作（M2）：给出的字段覆盖，缺省字段不动（vcmd 三态：缺省不动 / null 清除 / 字符串）。 */
  updatePit(project: string, id: string, patch: Partial<PitDraft>): Promise<FeatureWriteResult>;
  /** 显式写操作（M2）：按 id 删除坑文件。 */
  deletePit(project: string, id: string): Promise<FeatureWriteResult>;
  /** GET /api/memory（契约 §memory，M2 第 3 轮，只读）：两层记忆 + 暂停开关。 */
  listMemory(project: string): Promise<MemoryListResult>;
  /** 显式写操作（M2）：新建项目知识写 .archmap/memory/<id>.md（个人层不支持新建）。 */
  createMemory(project: string, draft: MemoryDraft): Promise<CreateMemoryResult>;
  /** 显式写操作（M2）：scope 寻址两层；给出的字段覆盖，缺省字段不动（vcmd/prev 三态）。 */
  updateMemory(project: string, id: string, patch: Partial<MemoryDraft> & { scope?: string }): Promise<FeatureWriteResult>;
  /** 显式写操作（M2）：按 id + scope 物理删除记忆文件。 */
  deleteMemory(project: string, id: string, scope?: string): Promise<FeatureWriteResult>;
  /** 显式写操作（M2）：暂停学习/暂停注入开关（.archmap/memory.json）。 */
  saveMemoryPrefs(project: string, patch: { learn_paused?: boolean; inject_paused?: boolean }): Promise<MemoryPrefsResult>;
  /** GET /api/inbox（契约 §inbox，M2 第 4 轮，只读）：候选 + 忽略记录 + 待分诊任务（现算）。 */
  listInbox(project: string): Promise<InboxResult>;
  /** 显式写操作（M2）：忽略候选（指纹落 .archmap/inbox.json）。 */
  dismissInbox(project: string, id: string, type: string, title: string): Promise<InboxDismissResult>;
  /** GET /api/specs（契约 §需求库，M3 R1b，只读）：需求库列表；type/feature 可选过滤。 */
  listSpecs(project: string, filter?: { type?: string; feature?: string }): Promise<SpecListResult>;
  /** 显式写操作（M3 R1b D22）：新建需求写 .archmap/specs/<id>.md；只读会话惰性建骨架。
   *  采纳链路第一步（spec 类候选 → 协议需求文档）。 */
  createSpec(project: string, draft: SpecDraft): Promise<CreateSpecResult>;
  /** GET /api/checks（契约 §功能体检，M2 第 5 轮，只读）：尾部记录 + 逐功能健康三态。
   *  M3 R4 矩阵直接消费 `checks[]`（含条目级运行与豁免行）现算五态结论。 */
  listChecks(project: string): Promise<ChecksResult>;
  /** 显式写操作（M2 第 5 轮）：运行指定功能或全部配置了 check 的功能的体检命令。
   *  M3 R1a（D32）：`acceptance` 点名验收条目（须与 feature 同给），条目级命令真链路。 */
  runChecks(project: string, feature?: string, opts?: { acceptance?: string; timeoutSecs?: number }): Promise<CheckRunResult>;
  /** 显式写操作（M3 R1a D33）：红灯签字放行——`reason` 必填非空、`by` 可选（缺省引擎落「用户」），
   *  `acceptance` 点名条目级豁免。只允许对当前红灯（失败态）豁免；已豁免再 waive → bad_param。 */
  waiveChecks(project: string, feature: string, opts: { reason: string; by?: string; acceptance?: string }): Promise<CheckWaiveResult>;
  /** GET /api/history（契约 §版本管理，M2 第 5 轮·后半，只读）：快照批次列表（新→旧，回收站态现算）。 */
  listHistory(project: string): Promise<HistoryResult>;
  /** GET /api/history/item（只读）：某版全文 + 当前磁盘全文（文件已删 null）。 */
  readHistoryItem(project: string, id: string, path: string): Promise<HistoryItem>;
  /** 显式写操作（契约 §版本管理 D18）：把快照写回原路径（path 缺省 = 批次内全部；已删文件重建）。 */
  restoreHistory(project: string, id: string, path?: string): Promise<HistoryRestoreResult>;
  /** GET /api/replay（契约 §回放，M3 R5a D26，只读零写入）：按最晚 ≤at 快照批次重建
   *  历史态（features/layout/对象 + 历史三态 + 历史事件），带缺口标注与 effective_at。 */
  replay(project: string, at: string): Promise<ReplayResult>;
  /** GET /api/report（契约 §巡视周报，M3 R5c D28，只读零写入）：四件现算聚合——体检汇总 +
   *  陈旧文档盘点 + 坑复核提醒 + 任务停滞清单。打开现算 + 手动「重新盘点」，零后台零定时。 */
  report(project: string): Promise<ReportResult>;
  /** POST /api/diff/affected（契约 §diff，M2 第 9 轮 D14 + D34，只读零写入）：改动集 →
   *  受影响闭包（谁引用改动文件谁受影响）文件/功能与层数。mode 缺省 worktree（分析工作区
   *  改动）；commits 需 from/to。 */
  diffAffected(project: string, opts?: { mode?: 'worktree' | 'commits'; from?: string; to?: string }): Promise<DiffAffectedResult>;
  /** GET /api/scan/progress（契约 §4，P8 桌面批增补，只读零写入）：扫描进度现值。
   *  轮询消费方（addProject 的进度阶段文案）自行吞错——mock/旧内核无此端点时停轮询降级。 */
  scanProgress(project: string): Promise<ScanProgressResult>;
  /** GET /api/generate/seed（契约 §4，0.1.0 主菜A 增补，只读现算零落盘）：生成输入包
   *  （桌面壳编排路由的①步；host 半编排不经过 ui）。 */
  generateSeed(project: string): Promise<GenerateSeedResult>;
  /** POST /api/inbox/submit kind=generate（显式通道）：桌面壳编排的⑥步——候选全量进
   *  收件箱，AI 绝不直写库。 */
  submitInboxGenerate(project: string, title: string, payload: Record<string, unknown>): Promise<InboxSubmitResult>;
  /** POST /api/inbox/submit kind=canvas-note（0.2.0 P5 画布批注，显式通道）：画布上圈对象
   *  写的一句话意图打包进收件箱（「发给 agent」），供 agent 起草时取件；by 自报「你」。 */
  submitCanvasNote(project: string, title: string, payload: Record<string, unknown>): Promise<InboxSubmitResult>;
  /** GET /api/skill/status（0.2.0 P9，只读）：/spyhop 使用说明的源指纹与四家 AI 工具技能目录
   *  的安装状态（固定顺序 claude,zcode,dsh,agents；无项目参数——装的是「这台工具」不是项目）。 */
  skillStatus(): Promise<SkillStatusResult>;
  /** POST /api/skill/install（0.2.0 P9 显式写操作）：把 /spyhop 使用说明装进/覆盖到指定工具
   *  技能目录；target 未知/缺省 → 400 bad_param，工具目录不存在 → 404 skill_parent_missing。 */
  skillInstall(target: string): Promise<SkillInstallResult>;
}

/** feature/update `acceptance` 数组的单条输入（M3 R1a D32）：`id` 可省（引擎编 A<n>，
 *  数组整体替换语义下重给全量条目时也可带 id 保号）；source 过写端点格式校验。 */
export interface NewAcceptanceInput {
  id?: string;
  text: string;
  source: string;
  check?: string;
  /** 验收两级制标签（P7，0.1.0 主菜A）：'scenario' | 'unit'；缺省/空白 = 不落键（unit 语义）。 */
  level?: string;
}

/** task/create·update 的可写字段（契约 §task）。`covers`（M3 R1a D32）成员格式
 *  `<功能id>:<验收条目id>`（如 F1:A2），引用必须存在（采纳链路由前端保证先写验收条目）。 */
export interface TaskDraft {
  title: string;
  type?: string;
  stage?: string;
  tri?: string;
  planned?: string[];
  actual?: string[];
  files?: string[];
  agent?: string;
  docs?: string[];
  covers?: string[];
  body?: string;
}

/** spec/create 的可写字段（契约 §需求库；type/status 自由文本，mounts 三前缀形态）。 */
export interface SpecDraft {
  title: string;
  type?: string;
  status?: string;
  mounts?: string[];
  body?: string;
}

/** pit/create·update 的可写字段（契约 §pit；mounts 为挂载节点 key）。 */
export interface PitDraft {
  title: string;
  state?: string;
  mounts?: string[];
  src?: string;
  verify?: number;
  life?: string;
  why?: string;
  how?: string;
  vcmd?: string | null;
  body?: string;
}

/** memory/create·update 的可写字段（契约 §memory；update 额外可带 scope 寻址两层）。 */
export interface MemoryDraft {
  title: string;
  kind?: string;
  sub?: string;
  why?: string;
  how?: string;
  life?: string;
  auth?: string;
  inj?: string;
  mounts?: string[];
  src?: string;
  verify?: number;
  vcmd?: string | null;
  ver?: number;
  prev?: string | null;
  body?: string;
}

function query(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

export function createApi(t: Transport): Api {
  return {
    health: () => t.get('/api/health') as Promise<Health>,
    openProject: (path, exclude) =>
      t.post('/api/project/open', exclude && exclude.length ? { path, exclude } : { path }) as Promise<OpenResult>,
    initProject: (path) => t.post('/api/project/init', { path }) as Promise<InitResult>,
    graph: (project) => t.get(`/api/graph?${query({ project })}`) as Promise<Graph>,
    layout: (project) => t.get(`/api/layout?${query({ project })}`) as Promise<LayoutResult>,
    events: (project, since = 0) => t.get(`/api/events?${query({ project, since: String(since) })}`) as Promise<EventsResult>,
    saveLayout: (project, positions, camera) =>
      t.post('/api/layout/save', camera ? { project, positions, camera } : { project, positions }) as Promise<SaveLayoutResult>,
    createFeature: (project, name, files, note, owner) => {
      const body: Record<string, unknown> = { project, name, files };
      if (note) body.note = note;
      if (owner) body.owner = owner;
      return t.post('/api/feature/create', body) as Promise<CreateFeatureResult>;
    },
    featuresFlow: (project, upserts, deletes) => {
      const body: Record<string, unknown> = { project };
      if (upserts.length) body.upserts = upserts;
      if (deletes.length) body.deletes = deletes;
      return t.post('/api/features/flow', body) as Promise<FeaturesFlowResult>;
    },
    updateFeature: (project, id, patch) =>
      t.post('/api/feature/update', { project, id, ...patch }) as Promise<FeatureWriteResult & { acceptance?: AcceptanceEntry[] }>,
    deleteFeature: (project, id) =>
      t.post('/api/feature/delete', { project, id }) as Promise<FeatureWriteResult>,
    confirmReanchor: (project, mappings) =>
      t.post('/api/reanchor/confirm', { project, mappings }) as Promise<ReanchorConfirmResult>,
    bindSource: (project, lib, dir) => t.post('/api/source/bind', { project, lib, dir }) as Promise<SourceBindResult>,
    listWorkspaces: (project) => t.get(`/api/workspace/list?${query({ project })}`) as Promise<WorkspaceListResult>,
    saveWorkspace: (project, ws) => t.post('/api/workspace/save', { project, name: ws.name, projects: ws.projects }) as Promise<WorkspaceSaveResult>,
    loadWorkspace: (project, name) => t.post('/api/workspace/load', { project, name }) as Promise<WorkspaceData>,
    deleteWorkspace: (project, name) => t.post('/api/workspace/delete', { project, name }) as Promise<FeatureWriteResult>,
    listTasks: (project, filter) => {
      const params: Record<string, string> = { project };
      if (filter?.stage) params.stage = filter.stage;
      if (filter?.tri) params.tri = filter.tri;
      return t.get(`/api/tasks?${query(params)}`) as Promise<TaskListResult>;
    },
    createTask: (project, draft) => t.post('/api/task/create', { project, ...draft }) as Promise<CreateTaskResult>,
    updateTask: (project, id, patch) => t.post('/api/task/update', { project, id, ...patch }) as Promise<FeatureWriteResult>,
    deleteTask: (project, id) => t.post('/api/task/delete', { project, id }) as Promise<FeatureWriteResult>,
    workorder: (project, id) => t.get(`/api/task/workorder?${query({ project, id })}`) as Promise<WorkorderResult>,
    claimTask: (project, id, claimant) =>
      t.post('/api/task/claim', claimant ? { project, id, claimant } : { project, id }) as Promise<TaskClaimResult>,
    submitTask: (project, id, evidence, opts) => {
      const body: Record<string, unknown> = { project, id, evidence };
      if (opts?.claimant) body.claimant = opts.claimant;
      if (opts?.timeoutSecs !== undefined) body.timeout_secs = opts.timeoutSecs;
      return t.post('/api/task/submit', body) as Promise<TaskSubmitResult>;
    },
    listDocs: (project) => t.get(`/api/docs?${query({ project })}`) as Promise<DocListResult>,
    readDoc: (project, path) => t.get(`/api/doc?${query({ project, path })}`) as Promise<DocDetail>,
    listPits: (project, filter) => {
      const params: Record<string, string> = { project };
      if (filter?.state) params.state = filter.state;
      return t.get(`/api/pits?${query(params)}`) as Promise<PitListResult>;
    },
    createPit: (project, draft) => t.post('/api/pit/create', { project, ...draft }) as Promise<CreatePitResult>,
    updatePit: (project, id, patch) => t.post('/api/pit/update', { project, id, ...patch }) as Promise<FeatureWriteResult>,
    deletePit: (project, id) => t.post('/api/pit/delete', { project, id }) as Promise<FeatureWriteResult>,
    listMemory: (project) => t.get(`/api/memory?${query({ project })}`) as Promise<MemoryListResult>,
    createMemory: (project, draft) => t.post('/api/memory/create', { project, ...draft }) as Promise<CreateMemoryResult>,
    updateMemory: (project, id, patch) => t.post('/api/memory/update', { project, id, ...patch }) as Promise<FeatureWriteResult>,
    deleteMemory: (project, id, scope) =>
      t.post('/api/memory/delete', scope ? { project, id, scope } : { project, id }) as Promise<FeatureWriteResult>,
    saveMemoryPrefs: (project, patch) => t.post('/api/memory/prefs', { project, ...patch }) as Promise<MemoryPrefsResult>,
    listInbox: (project) => t.get(`/api/inbox?${query({ project })}`) as Promise<InboxResult>,
    dismissInbox: (project, id, type, title) =>
      t.post('/api/inbox/dismiss', { project, id, type, title }) as Promise<InboxDismissResult>,
    listSpecs: (project, filter) => {
      const params: Record<string, string> = { project };
      if (filter?.type) params.type = filter.type;
      if (filter?.feature) params.feature = filter.feature;
      return t.get(`/api/specs?${query(params)}`) as Promise<SpecListResult>;
    },
    createSpec: (project, draft) => t.post('/api/spec/create', { project, ...draft }) as Promise<CreateSpecResult>,
    listChecks: (project) => t.get(`/api/checks?${query({ project })}`) as Promise<ChecksResult>,
    runChecks: (project, feature, opts) =>
      t.post('/api/checks/run', {
        project,
        ...(feature ? { feature } : {}),
        ...(opts?.acceptance ? { acceptance: opts.acceptance } : {}),
        ...(opts?.timeoutSecs !== undefined ? { timeout_secs: opts.timeoutSecs } : {}),
      }) as Promise<CheckRunResult>,
    waiveChecks: (project, feature, opts) =>
      t.post('/api/checks/waive', {
        project,
        feature,
        reason: opts.reason,
        ...(opts.by ? { by: opts.by } : {}),
        ...(opts.acceptance ? { acceptance: opts.acceptance } : {}),
      }) as Promise<CheckWaiveResult>,
    listHistory: (project) => t.get(`/api/history?${query({ project })}`) as Promise<HistoryResult>,
    readHistoryItem: (project, id, path) =>
      t.get(`/api/history/item?${query({ project, id, path })}`) as Promise<HistoryItem>,
  restoreHistory: (project, id, path) =>
    t.post('/api/history/restore', path ? { project, id, path } : { project, id }) as Promise<HistoryRestoreResult>,
  replay: (project, at) => t.get(`/api/replay?${query({ project, at })}`) as Promise<ReplayResult>,
  report: (project) => t.get(`/api/report?${query({ project })}`) as Promise<ReportResult>,
  diffAffected: (project, opts) =>
    t.post('/api/diff/affected', {
      project,
      ...(opts?.mode ? { mode: opts.mode } : {}),
      ...(opts?.from ? { from: opts.from } : {}),
      ...(opts?.to ? { to: opts.to } : {}),
    }) as Promise<DiffAffectedResult>,
  scanProgress: (project) => t.get(`/api/scan/progress?${query({ project })}`) as Promise<ScanProgressResult>,
  generateSeed: (project) => t.get(`/api/generate/seed?${query({ project })}`) as Promise<GenerateSeedResult>,
  submitInboxGenerate: (project, title, payload) =>
    t.post('/api/inbox/submit', { project, kind: 'generate', title, payload, by: 'desktop-shell' }) as Promise<InboxSubmitResult>,
  submitCanvasNote: (project, title, payload) =>
    t.post('/api/inbox/submit', { project, kind: 'canvas-note', title, payload, by: '你' }) as Promise<InboxSubmitResult>,
  skillStatus: () => t.get('/api/skill/status') as Promise<SkillStatusResult>,
  skillInstall: (target) => t.post('/api/skill/install', installBody(target)) as Promise<SkillInstallResult>,
};
}
