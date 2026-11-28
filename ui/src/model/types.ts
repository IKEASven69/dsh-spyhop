/** 引擎接口契约 v0 的数据形状（docs/api-contract.md §4）。 */

export type ProjectMode = 'readonly' | 'initialized';

export interface Health {
  ok: boolean;
  service: string;
  version: string;
  data_dir: string;
  projects: string[];
}

export interface OpenResult {
  project: string;
  mode: ProjectMode;
  exclude: string[];
  head: string | null;
  dirty: boolean;
}

export interface InitResult {
  project: string;
  created: string[];
}

export interface Feature {
  id: string;
  name: string;
  note?: string;
  files: string[];
  /** 体检命令（M2 第 5 轮 D16，契约 §功能体检）：可选单条命令串，缺省 = 未配置（不参与健康层）。 */
  check?: string;
  /** 归属人（M2 第 10 轮 D15）：可选字符串，缺省 = 无主（协议不落该键）。按人过滤只在前端视图层用它。 */
  owner?: string;
  /** 验收条目（M3 R1a D32，契约 §验收条目与豁免）：功能内唯一 `A<n>`；缺省 = 无条目。
   *  spec 阅读页验收条目骨架（R2）与采纳链路（covers 换算）读它。 */
  acceptance?: AcceptanceEntry[];
}

/** features.json 功能对象上的验收条目（check 缺省 = 人工验收条目无自动化）。
 *  `level`（0.1.0 主菜A，P7 验收两级制）：'scenario'（场景级——用户视角操作链路，验收主依据）
 *  | 'unit'（单元级——代码测试命令，辅助）；缺省/旧数据无此键 = unit 语义（呈现面兜底）。 */
export interface AcceptanceEntry {
  id: string;
  text: string;
  /** 指回需求原文位置 `<路径>#<锚点>`（写端点格式校验；不校验磁盘存在）。 */
  source: string;
  check?: string;
  level?: string;
}

export type NodeKind = 'feature' | 'file' | 'dir' | 'module';

export interface GraphNode {
  key: string;
  kind: NodeKind;
  label: string;
}

/** `mount`（功能 → 文件）、`import`（文件 → 文件/模块，扫描产出）、`inject`（宿主注入）、
 * `mod`（Rust mod 声明，K5）；未来种类按字符串透传。 */
export interface GraphEdge {
  from: string;
  to: string;
  kind: string;
}

export interface Timings {
  scan_ms: number;
  parse_ms: number;
  graph_ms: number;
  total_ms: number;
}

/** features.json 可选顶层 `flowEdges[]` 条目（0.1.0 主菜A，契约 §功能流程边）：功能节点间的
 *  流程边（LLM 生成第一稿 + 用户纠正，AI 不直写库——落库走 /api/features/flow 写端点）。
 *  `label` 白话流程说明（可省）；`source` = llm|manual（可省）；graph 派生视图对失联边
 *  （from/to 指向已删除的功能）带 `missing` 标注（`["from"]`/`["to"]`/两者，只在失联时出现）。 */
export interface GraphFlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  source?: string;
  missing?: string[];
}

export interface Graph {
  project: string;
  layers: string[];
  detail?: string[];
  features: Feature[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** 功能流程边（0.1.0 主菜A，只加字段）：无边/旧文件 = 缺省 undefined；协议纪律只加不改名，
   *  缺字段缺省兜底——读取端必须容忍该键缺失（画布把流程边并进功能流向渲染，D34 亮灯语义不动）。 */
  flowEdges?: GraphFlowEdge[];
  mounts: Record<string, number>;
  head: string | null;
  dirty: boolean;
  /** 项目仓未提交条目数（D20，M2 第 5 轮·后半；git status --porcelain 行数；非 git 仓 null）。
   *  引擎绝不自动 git 提交——界面据此提示「有 N 项未提交」。 */
  uncommitted?: number | null;
  reanchor: boolean;
  /** K8 起引擎随图给出的失效比例（0-1，已存坐标中 key 不在当前图里的占比）；K8 实装前恒缺省。 */
  reanchor_ratio?: number | null;
  /** K8 起引擎检测到的改名候选（from = 布局里的旧 key，to = 当前图里的新 key）；缺省 = 引擎未提供。 */
  reanchor_mappings?: ReanchorMapping[];
  timings: Timings;
}

/** reanchor/confirm（契约 §4，K8 实装）：用户确认的改名 from → to。 */
export interface ReanchorMapping {
  from: string;
  to: string;
}

export interface Pos {
  x: number;
  y: number;
}

export interface Camera {
  x: number;
  y: number;
  z: number;
}

/** GET /api/layout：节点 key → 局部坐标，相机可无。 */
export interface LayoutResult {
  positions: Record<string, Pos>;
  camera: Camera | null;
}

export interface SaveLayoutResult {
  ok: boolean;
  saved: number;
  /** 本次写入是否顺带惰性建了 .archmap/ 骨架。 */
  initialized: boolean;
}

/** POST /api/feature/create（K6）：引擎编 id；只读会话首个写操作惰性建骨架。 */
export interface CreateFeatureResult {
  id: string;
  initialized: boolean;
}

/** POST /api/feature/update | /api/feature/delete（K6）。 */
export interface FeatureWriteResult {
  ok: boolean;
}

/** POST /api/features/flow 的 upsert 条目（0.1.0 主菜A，契约 §功能流程边）：`label` 可省
 *  （空白不落键）；`source` 白名单 llm|manual（可省）。 */
export interface FlowUpsert {
  id: string;
  from: string;
  to: string;
  label?: string;
  source?: string;
}

/** POST /api/features/flow 响应：批量 upsert（同 id 覆盖幂等）+按 id delete（不存在容忍跳过）。 */
export interface FeaturesFlowResult {
  ok: boolean;
  upserts: number;
  deletes: number;
  skipped: number;
}

/** POST /api/reanchor/confirm（契约 §4，引擎 K8 实装）：确认后把改名写进 features.json/layout.json。 */
export interface ReanchorConfirmResult {
  ok: boolean;
}

/** POST /api/source/bind（契约 §source/bind，P2 实装）：libs 同名覆盖后的全量映射。 */
export interface SourceBindResult {
  ok: boolean;
  libs: Record<string, string>;
  /** 本次写入是否顺带惰性建了 .archmap/ 骨架。 */
  initialized: boolean;
}

/** GET /api/events（契约 §4，K3 起）：events.jsonl 单条事件（`at` 为 RFC 3339 时间戳）。 */
export interface ArchEvent {
  at: string;
  kind: string;
  actor: string;
  sum: string;
  refs?: Record<string, unknown>;
}

/** GET /api/events 响应：`since` 之后的条目 + 文件内事件总条数。 */
export interface EventsResult {
  events: ArchEvent[];
  total: number;
}

/** 工作区协议形状（契约 §workspace，第 5 轮 S5）：.archmap/workspace/<name>.json 的 projects[] 条目。 */
export interface WorkspaceProjectData {
  path: string;
  camera: Camera;
  layers: string[];
  mode: string;
  selected?: string;
}

/** POST /api/workspace/load 响应：一个工作区文件的内容（savedAt 为引擎盖章的保存时刻）。 */
export interface WorkspaceData {
  name: string;
  projects: WorkspaceProjectData[];
  savedAt: string;
}

/** GET /api/workspace/list 响应条目。 */
export interface WorkspaceListEntry {
  name: string;
  savedAt: string;
  projects: number;
}

export interface WorkspaceListResult {
  workspaces: WorkspaceListEntry[];
}

/** POST /api/workspace/save 响应。 */
export interface WorkspaceSaveResult {
  ok: boolean;
  name: string;
  savedAt: string;
  /** 本次保存是否顺带惰性建了 .archmap/ 骨架。 */
  initialized: boolean;
}

/** 任务风险三计数（M3 R3b，契约 §tasks 可选 `risk` 字段，D25）：引擎从挂载结构确定性
 *  现算（风险挂结构不挂意图——波及只能从挂载文件算），零落盘、只读。
 *  `files` = 任务 files ∪ planned 功能挂载文件（去重）；`pits` = 路上的坑（未修且挂载
 *  命中任务作用范围，与工单包同源）；`stale_docs` = planned 功能归属文档晚于最近一次
 *  体检通过者（无通过记录的功能按 0 计入——无基线的风险由健康徽标表达，不在此重复）。 */
export interface TaskRisk {
  files: number;
  pits: number;
  stale_docs: number;
}

/** GET /api/tasks 条目（契约 §task，M2 第 2 轮）：.archmap/tasks/*.md 的 frontmatter + 正文。
 *  `covers`（M3 R1a D32）= 覆盖声明 `<功能id>:<验收条目id>`（如 F1:A2）；缺省 = 未声明。
 *  `evidence`（M3 R3a D31）= 完工证据最终清单（单行 JSON 字符串列表，submit 复跑全过落档）；缺省 = 未落档。
 *  `risk`（M3 R3b D25）= 三计数现算（只读派生视图，不落任务文件）；缺省 = 引擎未提供（老内核）。 */
export interface Task {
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
  evidence?: string[];
  risk?: TaskRisk;
  body: string;
}

/** GET /api/tasks 响应：任务列表 + 总数。 */
export interface TaskListResult {
  tasks: Task[];
  total: number;
}

/** POST /api/task/create 响应：引擎编 id（t<n>）；只读会话首个写操作惰性建骨架。 */
export interface CreateTaskResult {
  id: string;
  initialized: boolean;
}

/** GET /api/task/workorder 响应（契约 §task/workorder，M3 R1b D23）：任务资料
 *  （现算派生视图——任务全文 + 相关文档存在性 + 路上的坑 + 体检基线），claim 响应内嵌同构。 */
export interface WorkorderResult {
  project: string;
  task: Task;
  docs: { path: string; exists: boolean }[];
  pits: Pit[];
  checks: {
    feature: string;
    name: string;
    check: string;
    state: string;
    last_at: string | null;
    last_ok: boolean | null;
    changed: string[];
    waiver?: { at: string; by: string; reason: string; acceptance: string | null };
  }[];
}

/** POST /api/task/claim 响应（M3 R3a D24）：领取成功 → agent/stage 写回 + 内嵌工单包；
 *  `risk`（M3 R3b D25）= 三计数同源现算（与 GET /api/tasks 同一推导，领取前后值一致）。 */
export interface TaskClaimResult {
  ok: boolean;
  id: string;
  agent: string;
  stage: string;
  risk?: TaskRisk;
  workorder: WorkorderResult;
}

/** submit 证据清单单条输入（D31 三字段：cmd 命令原文 / exit 申报退出码 / note 运行记录引用）。 */
export interface EvidenceInput {
  cmd: string;
  exit: number;
  note: string;
}

/** submit 结果单条（引擎逐条复跑判定；exit null = 超时/无法启动；输出只随当次响应）。 */
export interface EvidenceResultItem {
  cmd: string;
  ref: string;
  note: string;
  declared_exit: number;
  exit: number | null;
  ok: boolean;
  timeout: boolean;
  mismatch: boolean;
  changed: string[];
  at: string;
  stdout: string;
  stderr: string;
}

/** POST /api/task/submit 响应（M3 R3a D24/D31）：accepted=true → stage=待验收 + evidence 落档；
 *  false → 状态不动（任务留实现中），逐条如实返回。 */
export interface TaskSubmitResult {
  ok: boolean;
  accepted: boolean;
  id: string;
  stage: string;
  results: EvidenceResultItem[];
}

/** GET /api/docs 条目（契约 §docs，M2 第 2 轮）：绑定目录只读索引（缺字段推断完成）。 */
export interface DocEntry {
  /** 相对项目根的 POSIX 路径（= 画布 file:<path> 节点 key 的内容段，⌖ 联动直接可用）。 */
  path: string;
  /** 相对绑定目录的父目录全路径（多级保持完整如 guide/ops；"" = 绑定目录根部）。 */
  dir: string;
  title: string;
  type: string;
  status: string;
  mounts: string[];
  /** 文件修改时刻（Unix 秒）。 */
  mtime: number;
  /** title/type/status/mounts 是否有靠推断得出的字段。 */
  inferred: boolean;
}

/** GET /api/docs 响应：绑定目录 + 索引 + 损坏跳过计数。 */
export interface DocListResult {
  bind: string | null;
  docs: DocEntry[];
  total: number;
  skipped: number;
}

/** GET /api/doc 响应：单篇正文（阅读视图）。 */
export interface DocDetail {
  path: string;
  title: string;
  type: string;
  status: string;
  mounts: string[];
  body: string;
}

/** GET /api/pits 条目（契约 §pit，M2 第 3 轮）：.archmap/pits/*.md 的 frontmatter + 正文。
 *  `mounts` 为挂载节点 key（`dir:<relpath>` / `file:<relpath>` / 可选 `feature:<id>`，
 *  与 layout 节点 key 约定一致；裸功能 id 为 0.1.0/原型旧口径，原样透传）。 */
export interface Pit {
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

/** GET /api/pits 响应：坑列表 + 总数。 */
export interface PitListResult {
  pits: Pit[];
  total: number;
}

/** POST /api/pit/create 响应：引擎编 id（p<n>）；只读会话首个写操作惰性建骨架。 */
export interface CreatePitResult {
  id: string;
  initialized: boolean;
}

/** GET /api/memory 条目（契约 §memory，M2 第 3 轮）：memory/*.md 的 frontmatter + 正文。
 *  两层共用同一份字段协议：scope=personal（个人记忆，跟人走）与 project（项目知识，跟仓走）。 */
export interface Memory {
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
  /** 遗忘前的生命周期值（软删字段；null = 不在遗忘态）。 */
  was: string | null;
  body: string;
}

/** GET /api/memory 响应：两层列表 + 暂停开关。 */
export interface MemoryListResult {
  personal: Memory[];
  project: Memory[];
  prefs: { learn_paused: boolean; inject_paused: boolean };
  total: number;
}

/** POST /api/memory/create 响应：引擎编 id（m<n>）；只读会话首个写操作惰性建骨架。 */
export interface CreateMemoryResult {
  id: string;
  initialized: boolean;
}

/** POST /api/memory/prefs 响应。 */
export interface MemoryPrefsResult {
  ok: boolean;
  learn_paused: boolean;
  inject_paused: boolean;
  initialized: boolean;
}

/** GET /api/inbox 候选条目（契约 §inbox，M2 第 4 轮）：规则现算，`adopt` 为「采纳」直达
 *  的既有写端点调用建议（null = 该类型没有确定性的直接落库动作，如 taskstall）。 */
export interface InboxCandidate {
  /** 候选指纹（`类型:对象`，如 cluster:lib / pitverify:p4），忽略记录按它匹配。 */
  id: string;
  /** 类型标识：cluster | docbind | docref | pitverify | taskstall。 */
  type: 'cluster' | 'docbind' | 'docref' | 'pitverify' | 'taskstall' | string;
  title: string;
  suggest: string;
  evidence: string[];
  /** 所属项目（多项目聚合时前端按它分卡）。 */
  project: string;
  adopt: { endpoint: string; body: Record<string, unknown> } | null;
}

/** .archmap/inbox.json 暂存的 agent 候选（M3 R1b D22-2，契约 §inbox/submit）：经
 *  POST /api/inbox/submit 显式通道进收件箱；payload 引擎不解释原样透出，采纳=前端
 *  组合既有显式写端点（spec：spec/create → feature/update 验收条目 → task/create 带
 *  covers），失败即停逐条报。 */
export interface SubmittedCandidate {
  /** 引擎编指纹（`spec:<n>` / `harvest:<n>`）。 */
  id: string;
  type: 'spec' | 'harvest' | string;
  title: string;
  payload: Record<string, unknown>;
  /** 提交方自报标识（缺省「agent」）。 */
  by: string;
  at: string;
  /** 所属项目（0.2.1 多项目聚合修复：mergeInbox 调用侧打标，动作据此落到对的仓）。 */
  project?: string;
}

/** .archmap/inbox.json 忽略记录（忽略时刻的快照）。 */
export interface InboxDismissed {
  id: string;
  type: string;
  title: string;
  at: string;
}

/** GET /api/inbox 响应：候选 + 暂存候选（M3 R1b 加字段）+ 忽略记录 + 待分诊任务 + 收件箱
 *  计数（total 语义不变 = 规则候选+待分诊；submitted 单列）。 */
export interface InboxResult {
  project: string;
  provider: string;
  candidates: InboxCandidate[];
  /** 暂存的 agent 候选（spec/harvest；0.2.0 旧内核响应无此键 → 前端按空兜底）。 */
  submitted?: SubmittedCandidate[];
  dismissed: InboxDismissed[];
  triage: Task[];
  count: { candidates: number; triage: number; total: number; submitted?: number };
}

/** POST /api/inbox/dismiss 响应。 */
export interface InboxDismissResult {
  ok: boolean;
  dismissed: InboxDismissed[];
  initialized: boolean;
}

/** GET /api/report 的体检汇总（契约 §巡视周报，M3 R5c D28）：四态计数（已豁免单列不算
 *  通过）+ 未配置体检命令的功能数 + 失败清单 + 全库最近通过/失败时刻（功能级运行记录）。 */
export interface ReportHealthSummary {
  pass: number;
  fail: number;
  stale: number;
  waived: number;
  no_check: number;
  failed: { id: string; name: string }[];
  last_pass_at: string | null;
  last_fail_at: string | null;
}

/** 巡视条目（契约 §巡视周报）：docs 两 kind——`stale`（归属文档 mtime 超 30 天，带
 *  path/features）与 `missing`（任务引用失联，收件箱 docref 同源取件）；pits/tasks 条目 =
 *  收件箱候选原样（type/adopt 齐全）+ `days`（同一次推导的 age 天数；missing 为 null）。 */
export interface ReportItem {
  id: string;
  type?: string;
  project: string;
  title: string;
  suggest: string;
  evidence: string[];
  adopt?: { endpoint: string; body: Record<string, unknown> } | null;
  days: number | null;
  kind?: 'stale' | 'missing';
  path?: string | null;
  features?: string[];
}

/** 巡视四件之问题件（docs / pits / tasks）：现存全部计数 + 最近 7 天新增层 + 明细条目。 */
export interface ReportSection {
  count: number;
  recent7: number;
  items: ReportItem[];
}

/** GET /api/report 响应（只读现算零落盘；无墙钟字段——两次调用逐字节一致）。 */
export interface ReportResult {
  project: string;
  health: ReportHealthSummary;
  docs: ReportSection;
  pits: ReportSection;
  tasks: ReportSection;
}

/** 豁免签字（D33 checks.jsonl 豁免行内嵌，M3 R1a）：为什么放行 + 谁签字（均必填非空）。 */
export interface WaiverSignature {
  reason: string;
  by: string;
}

/** GET /api/checks 记录条目（契约 §功能体检，M2 第 5 轮）：checks.jsonl 一行（引擎盖章）。
 *  M3 R1a 增两个可选字段（加字段不改名，0.2.0 旧记录无键零迁移）。 */
export interface CheckRecord {
  at: string;
  feature: string;
  cmd: string;
  ok: boolean;
  timeout: boolean;
  exit: number | null;
  commit: string | null;
  /** 自该功能上一次通过记录以来的改动清单（引擎现算）。 */
  changed: string[];
  /** 本次运行时挂载文件快照（挂载集变化的比对基准）。 */
  files: string[];
  /** 记录种类（D33）：缺省 `run`（旧记录无键）；`waiver` = 红灯签字放行记录。 */
  kind?: string;
  /** 条目级记录的验收条目 id（功能级运行无该键；豁免行功能级为 null）。 */
  acceptance?: string | null;
  /** 豁免签字（`kind:"waiver"` 行才有）。 */
  waiver?: WaiverSignature;
  /** 被豁免那条红灯记录的 at（`kind:"waiver"` 行才有，可审计）。 */
  ref?: string;
}

/** 健康三态（PLAN §11.9 §3）：fail=最近记录失败 / pass=过且无改动 / stale=有改动或从未体检。
 *  M3 R1a 起另有第四态 `waived`（「已豁免」，D33——非绿非红不复绿），以字符串并入。 */
export type CheckHealthState = 'pass' | 'stale' | 'fail';

/** 冲突预警摘要（M3 R5b，D27）：功能归属文档集 ≥2 份 mtime 晚于最近一次功能级体检通过
 *  记录时刻——`GET /api/checks` 的 features[] 在信号出现时携带（无信号无该键，与 waiver
 *  同款「只在特定态出现」纪律）；与收件箱 conflict 候选同一推导（判定在内核）。 */
export interface ConflictBrief {
  /** 通过时刻之后被改动的归属文档（字典序）。 */
  docs: string[];
  /** 基准 = 最近一次功能级体检通过记录时刻（RFC 3339）。 */
  base_at: string;
}

/** GET /api/checks 的 features[] 条目：配置了 check 的功能逐个三态推导（内核纯函数给出）。 */
export interface CheckFeatureHealth {
  feature: string;
  name: string;
  state: CheckHealthState | string;
  last_at: string | null;
  last_ok: boolean | null;
  /** 自最近一次通过记录以来的改动清单现算（通过态空）。 */
  changed: string[];
  /** 生效豁免摘要（state=`waived` 时携带；其余态无该键，D33 可见面）。 */
  waiver?: { at: string; by: string; reason: string; acceptance: string | null };
  /** 冲突预警（M3 R5b，D27；信号出现时携带）——不参与三态推导（判据③的叠加信号）。 */
  conflict?: ConflictBrief;
}

/** GET /api/checks 响应：尾部 ≤200 条记录 + 三态推导。 */
export interface ChecksResult {
  project: string;
  total: number;
  checks: CheckRecord[];
  features: CheckFeatureHealth[];
}

/** POST /api/checks/run 响应：逐功能执行结果（stdout/stderr 截断尾部，仅当次回传不落盘）。
 *  M3 R1a 起点名验收条目时结果带 `acceptance`（条目 id）。 */
export interface CheckRunResult {
  ok: boolean;
  ran: number;
  results: {
    feature: string;
    acceptance?: string | null;
    cmd: string;
    ok: boolean;
    timeout: boolean;
    exit: number | null;
    changed: string[];
    at: string;
    stdout: string;
    stderr: string;
  }[];
}

/** POST /api/checks/waive 响应（M3 R1a D33）：落盘豁免记录回显（`ref` = 被豁免红灯 at）。 */
export interface CheckWaiveResult {
  ok: boolean;
  waiver: {
    at: string;
    feature: string;
    kind: string;
    acceptance: string | null;
    waiver: WaiverSignature;
    ref: string;
  };
}

/** GET /api/history 的单文件条目（契约 §版本管理，M2 第 5 轮·后半）：回收站态现算。 */
export interface HistoryFileEntry {
  /** 项目根相对路径（`.archmap/…`）。 */
  path: string;
  /** 当前磁盘已不存在（true = 处于回收站态；恢复后自动翻 false）。 */
  deleted_now: boolean;
}

/** GET /api/history 的批次条目：一次写前快照（manifest 的展示形态）。 */
export interface HistoryBatch {
  /** 批次 id（UTC 微秒紧凑时间戳；字典序 = 时间序）。 */
  id: string;
  /** RFC 3339 UTC 快照时刻。 */
  at: string;
  /** 触发快照的写端点名（如 `feature/update`）；恢复防误批次为 `history/restore`。 */
  op: string;
  files: HistoryFileEntry[];
}

/** GET /api/history 响应（新→旧）。 */
export interface HistoryResult {
  project: string;
  total: number;
  batches: HistoryBatch[];
}

/** GET /api/history/item 响应：某版全文 + 当前磁盘全文（文件已删 null）——diff 与恢复预览共用。 */
export interface HistoryItem {
  project: string;
  id: string;
  at: string;
  op: string;
  path: string;
  content: string;
  current: string | null;
}

/** POST /api/history/restore 响应：snapshot_id = 恢复前的防误快照批次（内容一致时去重为 null）。 */
export interface HistoryRestoreResult {
  ok: boolean;
  restored: string[];
  snapshot_id: string | null;
}

/** GET /api/replay 缺口条目（M3 R5a，D26）：`no_material` = 该时段无留档（维度级）；
 *  `no_snapshot` = 逐对象无快照（对象级，按口径不显示）。message 为白话整句，界面原样展示。 */
export interface ReplayGap {
  scope: string;
  code: string;
  message: string;
}

/** GET /api/replay 响应（M3 R5a，D26）：按最晚 ≤at 快照批次重建的历史态（只读零写入）。
 *  `effective_at` = 实际采用的快照时刻（恒 ≤ at，写前快照口径——横幅按它显示）；
 *  `features`/`layout` null = 该时刻无留档（不显示）；`gaps[]`/`notes[]` = 缺口与
 *  覆盖不到维度的如实标注（绝不猜测补全）。 */
export interface ReplayResult {
  project: string;
  at: string;
  effective_at: string | null;
  batch: string | null;
  features: Feature[] | null;
  layout: { positions: Record<string, Pos>; camera: Camera | null } | null;
  tasks: Task[];
  specs: SpecEntry[];
  pits: Pit[];
  memory: Memory[];
  health: CheckFeatureHealth[];
  checks: CheckRecord[];
  events: ArchEvent[];
  gaps: ReplayGap[];
  notes: string[];
}

/** POST /api/diff/affected 的单条受影响文件（引用改动文件的直接/间接引用方；契约 §diff，M2 第 9 轮 D14 + D34）。 */
export interface DiffAffectedPath {
  path: string;
  hop: number;
}

/** POST /api/diff/affected 的单条受影响功能（挂载文件命中改动集 0 层 / 受影响闭包其层数，取最小）。 */
export interface DiffAffectedFeature {
  id: string;
  name: string;
  hop: number;
}

/** GET /api/specs 条目（契约 §需求库，M3 R1b D22）：.archmap/specs/*.md 的 frontmatter + 正文。
 *  `mtime`（M3 R2 加字段）= 文件修改时刻（Unix 秒）。 */
export interface SpecEntry {
  id: string;
  title: string;
  /** 需求种类（自由文本；缺字段空串）。 */
  type: string;
  status: string;
  /** 挂载节点 key（`feature:<id>` / `dir:` / `file:`，同 pit 口径；裸 id 原样透传）。 */
  mounts: string[];
  body: string;
  mtime: number;
}

/** GET /api/specs 响应。 */
export interface SpecListResult {
  specs: SpecEntry[];
  total: number;
}

/** POST /api/spec/create 响应：引擎编 id（s<n>）；只读会话首个写操作惰性建骨架。 */
export interface CreateSpecResult {
  id: string;
  initialized: boolean;
}

/** POST /api/diff/affected 响应（只读零写入；改动集为 BFS 起点，不在 affected 内）。 */
export interface DiffAffectedResult {
  project: string;
  mode: 'worktree' | 'commits';
  range: { from: string; to: string } | null;
  changed: string[];
  changed_offgraph: string[];
  rescan: boolean;
  head: string | null;
  affected: DiffAffectedPath[];
  features: DiffAffectedFeature[];
}

/** GET /api/scan/progress 响应（P8 桌面批，契约 §4 增补，只读零写入）：扫描进度现值。
 *  total = 本轮遍历剪枝后入扫描的全部条目（含不解析扩展名）；扫描结束保留终值
 *  （scanning=false，seen==total）；未扫过的项目全 0。 */
export interface ScanProgressResult {
  project: string;
  scanning: boolean;
  seen: number;
  total: number;
}

/** GET /api/generate/seed 响应（0.1.0 主菜A，只读现算零落盘）：LLM 生成的输入包。
 *  结构与 docs/api-contract.md §generate/seed 对齐（桌面壳编排①步消费）。 */
export interface GenerateSeedResult {
  project: string;
  initialized: boolean;
  exclude?: string[];
  tree: {
    entries: Array<{ path: string; kind: string; depth: number }>;
    truncated: boolean;
    totalFiles: number;
    totalDirs: number;
    maxDepth: number;
    maxEntries: number;
  };
  features: Array<{ id: string; name: string; note?: string; files: string[] }>;
  flowEdges?: Array<{ id: string; from: string; to: string; source?: string; label?: string }>;
  docs?: Array<{ title: string; type: string; features: string[] }>;
  pits?: Array<{ id: string; title: string; state: string; life?: string }>;
  acceptance?: Array<{ feature: string; id: string; text: string; level?: string; check?: string }>;
}

/** POST /api/inbox/submit 响应（显式通道）：候选指纹（如 generate:1）+ 初始化标记。 */
export interface InboxSubmitResult {
  ok: boolean;
  id: string;
  initialized?: boolean;
}
