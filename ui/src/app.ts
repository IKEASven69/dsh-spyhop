/**
 * 应用控制器：`createApp({ transport, container })`（PLAN D3）。两个壳与浏览器调试共用这一份。
 * 装载（health → open → graph → layout）、项目切换、画布（F2：平移/缩放/拖动/多项目框/SVG 边）、
 * 抽屉详情、坐标与相机写回 layout.json。
 *
 * 写仓纪律（docs/api-contract.md §3）：只有用户的显式操作才写——拖动落下写回该节点坐标、
 * 用户主动改相机写回相机、点「初始化 .archmap/」。只读打开的项目拖动只存会话内存，从不触发写仓。
 */
import { createApi } from './api.ts';
import { ZOOM_MAX, ZOOM_MIN, sameCamera, round } from './canvas/camera.ts';
import { createCanvas, type SceneProject } from './canvas/render.ts';
import {
  ACCEPTANCE_STATE_LABELS, acceptanceRecords, acceptanceState, acceptanceTone, activeWaiver,
  checkAcceptanceOf, checkFeatureOf, checkMarkOf, checkTurns, conflictDrawerNote, healthBadge,
  lastRunRecord, runRecordSummary, turnLabel, waiveAcceptanceOf, type AcceptanceState, type CheckTurn,
} from './checks.ts';
import {
  DETAIL_NAMES, FILE_Z, LOD_BLOCK_Z, LOD_FULL_Z, MODULE_Z, allCards, buildProjectSpec, cardId, detailOfZ,
  featureDownstream, featureFlows, featureKey,
  fileDownstream, graphForOwner, hopLabel, lodOfZ, ownerNames, owners, waveMinZ,
  type CardSpec, type DetailLevel, type Lod, type ViewMode,
} from './canvas/scene.ts';
import { BRAND, eventTime, ownerStats, renderDashboard } from './dashboard.ts';
import {
  dayAt, dayCounts, dayEvents, dayKey, densityLevel, isFutureDay, monthCells, monthLabel,
  shiftDay, shiftMonth, todayKey, WEEKDAYS, dayRowParts,
} from './calendar.ts';
import { beforeStructObjects, createdInWindow, diffEmpty, diffRangeReady, diffWaveMap, earliestWindowRefs, pickWindowBatches } from './diff.ts';
import { draftDirty, draftNameOk, draftPayload, initDraft, reduceDraft, type FeatureDraft } from './feature/draft.ts';
import { el } from './dom.ts';
import { mountDevBridge } from './devbridge.ts';
import { confirmDialog, openDialog, promptDialog } from './dialog.ts';
import { DEFAULT_ENTRY, readEntryMode, writeEntryMode, type EntryMode } from './entrymode.ts';
import { describeGenerateChannel, isAbortError, isGenerateUnavailable, resolveGenerateRoute, type GenerateRoute } from './generate.ts';
import { findTauriDialogOpen, pickProjectFolder } from './desktop.ts';
import { iconEl } from './icons.ts';
import { graphStats, projectName, toggleActive, PROJECT_COLORS, type ProjectView } from './model/project.ts';
import type { AcceptanceEntry, ArchEvent, Camera, CheckRecord, CheckRunResult, ChecksResult, DiffAffectedResult, DocDetail, DocListResult, Feature, FlowUpsert, Graph, Health, InboxCandidate, InboxResult, Pos, ReanchorMapping, ReplayResult, ReportResult, SpecEntry, SubmittedCandidate, WorkspaceData } from './model/types.ts';
import { bannerOf, bannerText, confirmPayload } from './reanchor.ts';
import {
  eventAtOrBefore, gatedTransport, replayBannerHead, replayGraph,
  replayHealthMap, replayNotes, replayOptions, REPLAY_BACK_LABEL, type WriteGate,
} from './replay.ts';
import { clockText, mergeReports, problemTotal, renderReportPanel, REPORT_CARD_NOTE, type ReportAggregate } from './report.ts';
import { CANVAS_HINT_ANNOTATE, CANVAS_HINT_DEFAULT, OVERLAY_NOTE, STREAM_DEGRADE_TEXT, buildShell } from './shell.ts';
import {
  docDirs, docFilterChips, docMounts, docStatuses, docTypes, filterDocs,
  INITIAL_DOC_FILTER, isProtoDocPath, PROTO_DOC_TYPE, type DocCategory, type DocEntry, type DocSort,
} from './docs.ts';
import {
  claimable, evidenceResultLine, kanbanReduce, lastTaskEvent, parseCover, parseEvidenceList, parseEvidenceRecord,
  riskBadgeText, riskBadgeTitle,
  submittable, submitVerdict, taskOf, touchedFeatures, TRI_NAMES, STAGE_NAMES,
  type TaskItem, type TaskEventRef,
} from './tasks.ts';
import {
  filterPits, groupPitsByMount, INITIAL_PIT_FILTER, mountBucket, mountLabel, pitCountsByFeature, pitFilterChips,
  pitMounts, pitOf, pitsOnCard, pitSources, pitStateCounts, similarSolutions, solvedPits, PIT_STATES,
  type PitItem,
} from './pit.ts';
import {
  filterMemories, INITIAL_MEMORY_FILTER, isForgotten, lifeTone, memoryAuthBuckets, memoryFilterChips,
  memoryKindBuckets, memoryMountLabel, memoryOf, memoryRows, MEMORY_KINDS, MEMORY_LIFES,
  type MemoryItem, type MemoryRow,
} from './memory.ts';
import {
  eventCanvasTarget, eventClock, eventKindLabel, eventRefObject, filterTimeline, firstTodayIndex,
  INITIAL_TIMELINE_FILTER, isMilestone, isToday, laneGroups, timelineLanes, TIME_RANGES,
  type TimelineRow,
} from './timeline.ts';
import {
  batchClock, batchesFor, diffRows, diffStat, fileLabel, opLabel, sumUncommitted, trashOf,
  type TrashEntry,
} from './history.ts';
import type { HistoryBatch, HistoryItem, HistoryResult } from './model/types.ts';
import { mdHeadings, renderMarkdownBody } from './md.ts';
import {
  adoptable, candidateOf, dismissedLine, inboxHealthy, inboxTotal, inboxTypeTone,
  inboxTypeName, mergeInbox, repoChangedSince, scanBaselineLine, SUBMITTED_TYPE_HINT,
  TRIAGE_ACTIONS, whatHappensConflictLine, whatHappensSpecLine,
} from './inbox.ts';
import {
  applyGenerateEdits, editsCount, editsLines, emptyEdits, ensureEdits, generateAdoptProblems,
  generatePreviewLines, parseGeneratePayload, whatHappensGenerateLine,
  type CandidateEdits, type ParsedGeneratePayload,
} from './geninbox.ts';
import {
  SPEC_DOC_TYPE, adoptReport, adoptSource, parseSpecPayload, specDocRows,
  specEvidenceLines, specPreviewLines, type AdoptStep, type SpecDocRow,
} from './specs.ts';
import {
  HARVEST_DEST_LABEL, HARVEST_KIND_LABEL, harvestItemLine, harvestPreviewLines,
  memoryDraftOf, parseHarvestPayload, pitDraftOf, taskDraftOf,
} from './harvest.ts';
import {
  ANNOTATE_KINDS, assembleNote, canvasNotePayload, canvasNoteTitle, groupNotesByProject,
  marqueeKindsFor, marqueeRouteOf, noteRefsOf, noteTaskDraft, parseCanvasNotePayload,
  type CanvasNoteEntry,
} from './annotate.ts';
import { KernelDown, describeError, type EventStreamHandle, type Transport } from './transport/types.ts';
import { openPollEventStream } from './events.ts';
import { diffWindowStart, liveLitFiles, livePhase, progressEntries } from './live.ts';
import {
  MG_NARROW_W, collectAreaGraph, collectDiffGraph, mgMemoryAnchorId, mgMemoryOf,
  renderDiffLegend, renderMiniGraph, renderMiniLine,
  type MgAnchor, type MgInput, type StructObjects,
} from './minigraph.ts';
import {
  collectTraceGraph, traceDiffWave, traceFolded, traceProjectSpec, traceWaveOf,
  TRACE_LABEL, TRACE_NODE_MAX, type TraceLayerName, type TraceModel,
} from './canvas/trace.ts';
import {
  ACCEPTANCE_GAP_LABELS, ACCEPTANCE_GAP_TITLES, acceptanceGapOf, gapBadgesByFeature, gapCounts, gapRowsOf, gapTone,
  type AcceptanceGap, type GapRow,
} from './gap.ts';
import {
  dupPhrases, dupWarns, type DupWarn,
} from './dup.ts';
import { featureHeat, type FeatureHeat } from './heat.ts';
import {
  featureLedgerDocs, featureLedgerMemories, featureLedgerPits, featureLedgerTasks,
  LEDGER_HOW_LABELS,
} from './ledger.ts';
import {
  captureWorkspace, recentEntries, restorePlan, sameSnapshot, sortEntries, workspaceNameError,
  type WorkspaceLike, type WorkspaceSnapshot,
} from './workspace.ts';
import {
  resolveShellBridge, readAutoUpdateCheck, writeAutoUpdateCheck,
  type KernelStatusView, type LlmChainView, type LlmDesktopStatus, type ShellBridge, type UpdateCheckView,
} from './shellbridge.ts';
import { desktopGenerateRoute } from './gendesktop.ts';
import {
  buildReviewContent, parseReviewPayload, resolveReviewRoute, reviewBasisLine, reviewChannelLine, reviewGate,
  reviewTaskDraft, REVIEW_BTN, REVIEW_CONFIRM_MSG, REVIEW_NOTICE,
  type ReviewChainStatus,
} from './review.ts';
import {
  confirmCopy, needConfirm, normalizeSkillStatus, skillAction, skillBoundaryNote, skillLabel, skillNote,
  skillPackMeta, skillPackTitle, skillPacksTitle, skillStateText,
  SKILL_DONE, SKILL_FAIL, SKILL_INTRO, SKILL_LOAD_FAIL, SKILL_TARGETS_TITLE, SKILL_VERSION_HINT,
  type SkillPackage, type SkillTarget,
} from './skillpanel.ts';

export interface AppOptions {
  transport: Transport;
  container: HTMLElement;
  /** 页面查询参数：`project=<路径>`（可重复）、`theme=light|dark`、`view=dashboard|canvas|timeline|tasks|docs|pits|memory|inbox|settings`（缺省按入口偏好：画布，0.1.0 画布翻转；非法值回退画布）。 */
  params?: URLSearchParams;
  warnings?: string[];
  /** 「生成功能图」路由显式注入（0.1.0 主菜 F1）：壳侧（dsh host 半/桌面壳）也可经
   *  `window.__spyhopGenerateRoute` 注入；两处都没有 = 通道未接线（点击如实提示，不假装成功）。 */
  generateRoute?: GenerateRoute;
  /** 壳能力桥（P8 桌面批）：设置页内核/LLM/更新面的数据源。缺省 = resolveShellBridge 自动
   *  探测（显式注入 > Tauri invoke > dsh 页面前缀 > null）；单测显式传 null 可强制无桥。 */
  shell?: ShellBridge | null;
}

export interface AppHandle {
  /** 首轮装载完成（成功或已展示错误）后 resolve。 */
  ready: Promise<void>;
  destroy(): void;
}

/** 从本机回环地址里取端口（`http://127.0.0.1:n` / `http://localhost:n`）；非回环/缺端口 = null。
 *  服务地址手动保存的退让判定用（B4③）：比较端口而非整串——localhost 与 127.0.0.1 是同一台机器。 */
function loopbackPortOf(url: string): number | null {
  const m = /^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/i.exec(url.trim().replace(/\/+$/, ''));
  return m ? Number(m[1]) : null;
}

const CAMERA_SAVE_MS = 600;

export type PageName = 'dashboard' | 'canvas' | 'timeline' | 'tasks' | 'docs' | 'pits' | 'memory' | 'inbox' | 'settings';
/** 已实装的页面清单（`?view=` 直达白名单；未实装页不在其中，占位入口只提示）。 */
const PAGES: PageName[] = ['dashboard', 'canvas', 'timeline', 'tasks', 'docs', 'pits', 'memory', 'inbox', 'settings'];

export function createApp(opts: AppOptions): AppHandle {
  const doc = opts.container.ownerDocument;
  const params = opts.params ?? new URLSearchParams();
  const root = el(doc, 'div', 'am-root');
  const theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  opts.container.replaceChildren(root);
  const ui = buildShell(root);
  // 入口双模式（0.1.0 画布翻转，REQUIREMENTS N1）：默认直入画布（ComfyUI 式）；localStorage
  // 记了「总览优先」才落总览页；`?view=` 直达（e2e 与旧链路）永远最优先。首次启动的问询在
  // 装载完成后弹（askEntryMode，见 load 尾部）——URL 显式指定 view/project 时不打扰。
  const paramView = PAGES.includes((params.get('view') ?? '') as PageName)
    ? (params.get('view') as PageName)
    : null;
  const entryMode: EntryMode = readEntryMode(doc.defaultView) ?? DEFAULT_ENTRY;
  // 回放只读闸（M3 R5a D26）：回放期间写端点在传输层直接拒绝、不发请求——「写端点
  // 不发请求」断言覆盖的硬保证（工具条/画布写入口另在 UI 层禁用）。
  const writeGate: WriteGate = { blocked: false };
  const transport = gatedTransport(opts.transport, writeGate);
  const api = createApi(transport);
  // 壳能力桥（P8）：显式传入优先（单测/mock），缺省按运行环境自动探测；null = 无桥
  // （纯浏览器轨：设置页内核/LLM/更新各节如实显示能力缺席）。
  const shell: ShellBridge | null = opts.shell !== undefined ? opts.shell : resolveShellBridge(doc.defaultView);
  /** 桌面 LLM 是否已配置（自动检测命中或手填生效）：null=未知（查询中/查询失败），
   *  false=生成按钮置灰（兜底手动框选仍在），true=桌面生成路由可用。 */
  let llmConfigured: boolean | null = null;
  /** 扫描进度轮询是否可用（P8）：mock/旧内核没有 progress 端点 → 首次失败后停轮询降级。 */
  let scanProgressAvailable = true;

  const state = {
    projects: [] as ProjectView[],
    active: [] as string[],
    /** 当前页（0.1.0 画布翻转：默认直入画布；入口偏好=总览时落总览页；`?view=` 直达页面，
     *  e2e 与旧链路用——全部页面可直达）。 */
    page: (paramView ?? (entryMode === 'overview' ? 'dashboard' : 'canvas')) as PageName,
    mode: 'badge' as ViewMode,
    codeLayer: false,
    /** 坑图层（M2 第 3 轮，PLAN M2-R5）：开启时功能流程视图也显示归属坑角标、未修坑卡红色描边。
     *  独立于模式不变式（详细 ⇔ 代码图层开）；不入工作区快照（workspace 协议值不改，D12-1）。 */
    pitLayer: false,
    /** 全景追溯（0.1.1 P3，画布第四种视图态）：null = 既有两档视图（概要/详细），非空 = 全景追溯开着
     *  （工具条「全景追溯」/ 快捷键 3）。`folded`：每项目「用户显式展开 / 折叠」的层覆盖——超过 200 个
     *  节点的保护线方案由 traceFolded 现算，用户的选择叠在上面（会话内，刷新重置）。 */
    trace: null as { folded: Record<string, { open: TraceLayerName[]; closed: TraceLayerName[] }> } | null,
    /** 画布批注（0.2.0 P5，画布第四手势）：annotate = 批注模式开着（工具条「画布批注」/ 快捷键 A
     *  进入；Esc 退出）；notes = 已写待发的意图条目（会话内，「发给 agent」成功后清）；dlg = 输入
     *  弹窗句柄（Esc 退出模式时同步关）。批注模式与 Shift 框选建功能手势互斥（路由只走一处）。 */
    annotate: false,
    annotateNotes: [] as CanvasNoteEntry[],
    annotateDlg: null as { close: (r?: 'confirm' | 'cancel') => void } | null,
    /** 画布意图候选逐条「开成任务」的已归档标记（会话内，与 harvestAdopted 同款口径——防
     *  本次会话重复点同一条；刷新重置按库里的任务清单核对）。 */
    noteAdopted: new Map<string, Set<number>>(),
    /** 语义缩放分级（F3）：由相机 z 与 模式/图层 推导，renderCanvas 前更新。 */
    detail: 'feature' as DetailLevel,
    /** 卡片内部 LOD 档（S2）：由相机 z 推导（<30% 色块 / 30–80% 紧凑 / ≥80% 完整）。 */
    lod: 'full' as Lod,
    /** 每项目的局部坐标：已初始化项目来自 layout.json，只读项目只在会话内存。 */
    positions: new Map<string, Record<string, Pos>>(),
    cameras: new Map<string, Camera | null>(),
    /** 每项目最近事件（GET /api/events，契约既有端点；dashboard 总览页用）。 */
    events: new Map<string, ArchEvent[]>(),
    eventsLoading: false,
    /** 任务库/文档库数据（M2 第 2 轮；GET /api/tasks 与 /api/docs，切页惰性加载）。
     *  `specs`（M3 R2）：需求库条目与文档索引合并呈现（「需求」一等类型）。 */
    taskLists: new Map<string, TaskItem[]>(),
    taskListsLoading: false,
    docLists: new Map<string, { list: DocListResult; specs: SpecEntry[] }>(),
    docListsLoading: false,
    /** 文档库筛选状态与阅读视图（页面内状态，切页保留）。 */
    docFilter: { ...INITIAL_DOC_FILTER },
    docReader: null as { project: string; path: string } | null,
    /** 会话采收逐条采纳的「已归档」标记（M3 R6b，D30-1 逐条采纳）：候选 id → 已归档条目
     *  下标集合。会话内状态——刷新后重置（卡面 title 如实提示防重复采纳）。 */
    harvestAdopted: new Map<string, Set<number>>(),
    /** 坑库数据（M2 第 3 轮；GET /api/pits，装载后惰性加载——画布角标与坑库页共用）。 */
    pitLists: new Map<string, PitItem[]>(),
    pitListsLoading: false,
    /** 坑库筛选状态（页面内状态，切页保留）。 */
    pitFilter: { ...INITIAL_PIT_FILTER },
    /** 按人过滤（M2 第 10 轮 D15）：'' = 不过滤。纯视图过滤——只改画布/总览渲染，
     *  不删数据、不写盘、不参与协议；不入工作区快照（协议值不改，D12-1 同款口径）。 */
    ownerFilter: '',
    /** 功能层引导横幅已关闭（快修③ 2026-11-21）：点「知道了」后本次会话不再弹（会话内状态）。 */
    guideDismissed: false,
    /** 功能体检（M2 第 5 轮；GET /api/checks，装载后预载——画布健康徽标与功能抽屉体检段共用）。 */
    checksLists: new Map<string, ChecksResult>(),
    checksLoading: false,
    /** 版本管理（M2 第 5 轮·后半；GET /api/history，抽屉「历史」段与时间线回收站共用，惰性加载）。 */
    historyLists: new Map<string, HistoryResult>(),
    /** 两层记忆（M2 第 3 轮；GET /api/memory，切页惰性加载：个人层跟人走 + 项目层跟仓走）。 */
    memoryLists: new Map<string, { personal: MemoryItem[]; project: MemoryItem[]; prefs: { learn_paused: boolean; inject_paused: boolean } }>(),
    memoryListsLoading: false,
    /** 记忆页筛选状态（页面内状态，切页保留）。 */
    memoryFilter: { ...INITIAL_MEMORY_FILTER },
    /** 收件箱数据（M2 第 4 轮；GET /api/inbox，装载后预载 + 进页/写操作后重读——候选现算，
     *  缓存只做徽标与切页兜底）。 */
    inboxLists: new Map<string, InboxResult>(),
    inboxLoading: false,
    /** 时间线筛选状态（页面内状态，切页保留；筛选独立于画布图层，原型 :1920 口径）。 */
    timelineFilter: { ...INITIAL_TIMELINE_FILTER },
    noticed: new Set<string>(),
    /** 本会话内用户点过「忽略」的重锚项目：不再弹横幅（引擎 meta 未变就不换回来）。 */
    reanchorDismissed: new Set<string>(),
    /** 下次渲染后按项目重置相机（首轮装载、切换项目）。 */
    needsView: true,
    /** 内核版本（health 给出；「关于」弹窗展示）。 */
    version: '' as string,
    /** 工作区（S5）：current = 最近保存/切换到的 {宿主项目 id, 名字}；baseline = 装载完成/保存/切换
     *  时的现场快照（脏检测基准）。两者都可为 null（尚未有工作区概念的全新会话）。 */
    ws: {
      current: null as { host: string; name: string } | null,
      baseline: null as WorkspaceSnapshot | null,
    },
    /** 回放（M3 R5a，D26）：null = 当前态；非空 = 正在只读回放该项目的历史态。
     *  与编辑态的视觉区分 = 画布顶部回放横幅（定稿表 #7 句）+ 根 data-replay 标记 +
     *  写入口禁用（按钮 disabled + 传输层闸不发请求）；退出回放即回当前态。 */
    replay: null as { project: string; at: string; data: ReplayResult } | null,
    /** 回放日历（P6 日历时间线）：open = 面板开合；ym = 面板正显示的月（null = 开面板时
     *  按回放日/今天定位）。选中日不入此状态——恒从 state.replay.at 推导（单一状态源，
     *  工具条时刻选择器与日历天然同源）。 */
    cal: { open: false, ym: null as { y: number; m: number } | null },
    /** 巡视周报（M3 R5c，D28）：已建档项目的 GET /api/report 现算缓存。
     *  触发口径 = 打开页面现算 + 手动「重新盘点」——零定时器零后台（本状态只被用户动作
     *  与页面进入触发更新）；`reportAt` = 最近一次盘点的本地时钟（响应无墙钟字段）。 */
    reportLists: new Map<string, ReportResult>(),
    reportAt: null as string | null,
    reportLoading: false,
    /** 上一次自动现算失败：不再自动重试（防内核未连时的渲染↔请求循环）；「重新盘点」可重置。 */
    reportFailed: false,
    /** 「生成功能图」（0.1.0 主菜 F1 画布翻转切片）：busy = 生成中（入口按钮禁重复点）；
     *  ctrl = 取消用的 AbortController；project = 正在生成的项目。路由本体在壳侧或 host 半内置
     *  编排通道（generate.ts seam，P2 切片2 三通道接线），UI 只管进度/取消/完成提示壳。 */
    gen: { busy: false, ctrl: null as AbortController | null, project: null as string | null },
    /** 候选就地纠正（P4 收件箱切片，EditHere 范式）：候选 id → 会话内纠正集合。原稿 payload
     *  恒不变，纠正以叠加标记呈现（删除线/新增/改名）；采纳时 applyGenerateEdits 换算成落库
     *  形态——「改完点采纳 = 纠正+入库一步」。会话内状态，刷新重置。 */
    candidateEdits: new Map<string, CandidateEdits>(),
    /** 画布候选预览态（P4）：非空 = 一条功能候选正以半透明叠加层预览在画布上（不动真库）。
     *  预览层操作（拖/划边/圈文件）记进 candidateEdits 同一份纠正清单；「提交纠正并采纳」
     *  一次完成落库；「直接采纳（不预览）」跳过预览。 */
    inboxPreview: null as { projectId: string; candidateId: string } | null,
    /** 直播视图（0.2.0 P7）：null = 没开着；非空 = 某任务的施工直播弹窗（progress 事件逐条
     *  进来时重绘侧栏与点亮）。redraw 幂等，弹窗关闭时清空。 */
    liveView: null as { projectId: string; taskId: string; redraw: () => void } | null,
    /** 当前任务详情抽屉展示的是哪张工单（P7：claim 事件经 SSE 到达时就地补「看直播」入口，
     *  不整抽屉重绘——证据录入框里的半截输入不能被冲掉）。 */
    drawerTask: null as { projectId: string; taskId: string } | null,
  };

  ui.conn.textContent = `连接：${opts.transport.describe}`;
  // 完整地址与实现名不进界面文案（对照表 #20）：移到状态条连接信息的悬停提示。
  if (opts.transport.detail) ui.conn.title = opts.transport.detail;
  ui.tag.textContent = opts.transport.kind === 'mock' ? '演示数据' : '连接中…';
  root.dataset.pendingSaves = '0';

  const cleanups: (() => void)[] = [];
  function on<K extends keyof HTMLElementEventMap>(
    target: HTMLElement | Document,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
  ) {
    target.addEventListener(type, fn as EventListener);
    cleanups.push(() => target.removeEventListener(type, fn as EventListener));
  }

  const find = (id: string) => state.projects.find((p) => p.id === id) ?? null;
  const activeProjects = () => state.projects.filter((p) => state.active.includes(p.id));
  /** 预览层文件池的圈选集合（P4，会话内临时态：预览层重建时按它恢复选中标记，「放入所选」消费）。 */
  const previewPoolSel = new Set<string>();

  // ---- 提示 / 抽屉 ----
  function toast(text: string, kind: 'info' | 'err' = 'info') {
    const t = el(doc, 'div', kind === 'err' ? 'am-toast err' : 'am-toast', text);
    ui.toasts.append(t);
    setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3600);
  }

  function openDrawer(title: string, content: Node[]) {
    state.drawerTask = null; // 任务抽屉在 openTaskDrawer 里回填（claim 事件就地补「看直播」用）
    ui.drawerTitle.textContent = title;
    ui.drawerBody.replaceChildren(...content);
    ui.drawer.classList.add('open');
  }

  function closeDrawer() {
    ui.drawer.classList.remove('open');
  }

  // ---- 页面切换（S4）：总览（默认首页）/ 画布；M2 入口保持只提示 ----
  /** 视图态同步。隐藏页保持布局盒（visibility 而非 display）：画布渲染要在隐藏时能量尺寸，
   *  切回不重排不丢相机；内核未连（load 早退）也要落在正确页面，故装载前先同步一次。 */
  function syncPageViews() {
    ui.root.dataset.page = state.page;
    ui.dashView.classList.toggle('am-off', state.page !== 'dashboard');
    ui.tasksView.classList.toggle('am-off', state.page !== 'tasks');
    ui.docsView.classList.toggle('am-off', state.page !== 'docs');
    ui.pitsView.classList.toggle('am-off', state.page !== 'pits');
    ui.timelineView.classList.toggle('am-off', state.page !== 'timeline');
    ui.memoryView.classList.toggle('am-off', state.page !== 'memory');
    ui.inboxView.classList.toggle('am-off', state.page !== 'inbox');
    ui.settingsView.classList.toggle('am-off', state.page !== 'settings');
    ui.canvasView.classList.toggle('am-off', state.page !== 'canvas');
    for (const b of ui.railButtons) {
      if (b.dataset.m2) continue;
      b.setAttribute('aria-current', String(b.dataset.nav === state.page));
    }
  }
  function setPage(page: PageName) {
    state.page = page;
    // 离开画布页时收起选中与详情抽屉（样式走查 #4）：抽屉是浮层，总览页右半不能被上一页的抽屉盖住。
    if (page !== 'canvas') {
      dismissOffscreenHint();
      canvas.select(null);
      closeDrawer();
      // 状态条手势提示只属于画布（0.2.1 终审 F3 清偿）：非画布页清空，回画布按批注态恢复。
      ui.hint.textContent = '';
    } else {
      ui.hint.textContent = state.annotate ? CANVAS_HINT_ANNOTATE : CANVAS_HINT_DEFAULT;
    }
    syncPageViews();
    // 回画布时相机若从未初始化（隐藏期间装载的）按 needsView 走 renderCanvas 的适应逻辑。
    if (page === 'canvas') renderCanvas();
    if (page === 'tasks') void renderTasksView();
    if (page === 'docs') renderDocsView();
    if (page === 'pits') void renderPitsView();
    if (page === 'timeline') void renderTimelineView();
    if (page === 'memory') void renderMemoryView();
    if (page === 'inbox') void renderInboxView();
    if (page === 'settings') renderSettingsView();
    // 离开文档页时清阅读态（下次回到文档页从列表开始；筛选状态保留）。
    if (page !== 'docs') state.docReader = null;
  }
  syncPageViews();
  renderDashboardView(); // 先出总览页骨架（含未开项目空状态）；数据由 load() 完成后刷新

  /** 事件重读（GET /api/events）：initialized 项目才有事件流（契约：只读项目恒空）。
   *  存全量（文件序旧 → 新）——总览页取尾部、时间线页（M2 第 3 轮）用全量画泳道。 */
  async function refreshEvents() {
    state.eventsLoading = state.projects.some((p) => p.mode === 'initialized' && !state.events.has(p.id));
    const jobs = state.projects
      .filter((p) => p.mode === 'initialized' && !state.events.has(p.id))
      .map(async (p) => {
        try {
          const r = await api.events(p.id, 0);
          state.events.set(p.id, r.events);
        } catch {
          // 事件读取失败不打断主流程：动态列显示「暂无记录」。
          state.events.set(p.id, []);
        }
      });
    if (!jobs.length) {
      syncEventStreams();
      return;
    }
    await Promise.all(jobs);
    state.eventsLoading = false;
    if (state.page === 'dashboard') renderDashboardView();
    syncEventStreams();
  }

  // ---- 事件推送（0.2.0 P6，契约 §事件推送）：三个消费点实时化 ----
  // 时间线页（新事件追加进列表）+ 收件箱页（新候选出现）+ 画布缺口角标（体检/豁免/验收
  // 变化即时重算）。实时通道 = GET /api/events/stream（SSE）；通道缺席/断流按降级处理：
  // 白话横幅 + 轮询兜底（照 GET /api/events 游标补读，慢几秒、不崩不空转）。
  const eventStreams = new Map<string, EventStreamHandle>();
  const pollStreams = new Map<string, EventStreamHandle>();
  let streamDownShown = false;

  /** 已建档项目各开一条实时流（幂等）；只读项目与已移除项目收流。 */
  function syncEventStreams() {
    const alive = new Set(state.projects.map((p) => p.id));
    for (const id of [...eventStreams.keys(), ...pollStreams.keys()]) {
      if (!alive.has(id)) {
        eventStreams.get(id)?.close();
        eventStreams.delete(id);
        pollStreams.get(id)?.close();
        pollStreams.delete(id);
      }
    }
    for (const p of state.projects) {
      if (p.mode !== 'initialized') {
        eventStreams.get(p.id)?.close();
        eventStreams.delete(p.id);
        continue;
      }
      if (!eventStreams.has(p.id) && !pollStreams.has(p.id)) openStreamFor(p);
    }
  }

  /** 打开一条实时流（续读游标 = 已消费条数 = 事件缓存长度）；通道缺席/断流走降级。 */
  function openStreamFor(p: ProjectView) {
    const consumed = (state.events.get(p.id) ?? []).length;
    const handle = transport.openEventStream?.(p.id, consumed, {
      onEvent: (id, ev) => onStreamEvent(p.id, id, ev),
      onDown: () => degradeStream(p.id),
    });
    if (!handle) {
      degradeStream(p.id);
      return;
    }
    eventStreams.set(p.id, handle);
  }

  /** 降级（本会话内实时流不再重试）：白话横幅 + 轮询兜底（照 GET /api/events 游标补读）。 */
  function degradeStream(projectId: string) {
    eventStreams.get(projectId)?.close();
    eventStreams.delete(projectId);
    if (pollStreams.has(projectId)) return;
    showStreamDownBanner();
    const p = find(projectId);
    if (p && p.mode === 'initialized') {
      const consumed = (state.events.get(p.id) ?? []).length;
      pollStreams.set(p.id, openPollEventStream(
        consumed,
        (since) => api.events(p.id, since),
        (id, ev) => onStreamEvent(p.id, id, ev),
      ));
    }
  }

  /** 自动更新降级横幅（P6）：一次会话只弹一次；「知道了」收起（会话内不再弹）。 */
  function showStreamDownBanner() {
    if (streamDownShown) return;
    streamDownShown = true;
    ui.streamDown.replaceChildren();
    ui.streamDown.append(
      el(doc, 'span', 'am-sdown-t', STREAM_DEGRADE_TEXT),
      button('知道了', () => {
        ui.streamDown.hidden = true;
        ui.streamDown.replaceChildren();
      }),
    );
    ui.streamDown.hidden = false;
  }

  /** 一条实时事件进缓存（按 id 去重：重放/重连/轮询重推都不重复入列）+ 三个消费点分路刷新。 */
  function onStreamEvent(projectId: string, id: number, ev: ArchEvent) {
    const list = state.events.get(projectId) ?? [];
    if (id <= list.length) return;
    // 新数组引用：活动热度缓存按引用失效（heatsForCanvas 同源判定），热度角标随之跟上。
    state.events.set(projectId, [...list, ev]);
    // ① 时间线页：新事件追加进列表（重排泳道——事件率低，都是人/agent 的动作级）。
    if (state.page === 'timeline') void renderTimelineView();
    // ② 收件箱页：候选现算随任务/坑/需求/功能/来源/体检等变化而变——重读候选 + 徽标跟上。
    if (['inbox', 'task', 'pit', 'spec', 'feature', 'source', 'memory', 'check', 'waive'].includes(ev.kind)) {
      void refreshInboxData(state.page === 'inbox');
    }
    // ③ 画布缺口角标：体检/豁免动红点、功能验收条目动灰点——重读对应缓存后重画。
    if (ev.kind === 'check' || ev.kind === 'waive') {
      void refreshChecksLists(projectId).then(() => {
        if (state.page === 'canvas') renderCanvas();
      });
    } else if (ev.kind === 'feature') {
      const p = find(projectId);
      if (p) {
        void refreshGraphMeta(p).then(() => {
          if (state.page === 'canvas') renderCanvas();
        });
      }
    }
    // ④ 直播视图（0.2.0 P7）：progress 逐条进侧栏+点亮；task 事件（领取/提交）就地收束。
    const live = state.liveView;
    if (live && live.projectId === projectId && live.taskId === (ev.refs?.['task'] ?? '')) {
      live.redraw();
    }
    // ⑤ 任务库缓存跟上外部写（agent 经写端点落的动作也自带事件）：看板与详情按新值走。
    if (ev.kind === 'task') {
      void refreshTaskLists(projectId).then(() => {
        if (state.page === 'tasks') void renderTasksView();
      });
    }
    // ⑥ 任务详情抽屉（P7）：claim/submit 事件经流到达时就地补/收「看直播」入口（不整抽屉重绘）。
    if (ev.kind === 'task' && state.drawerTask?.projectId === projectId
      && state.drawerTask.taskId === ev.refs?.['task']) {
      syncDrawerLiveAffordance();
    }
  }

  /** 任务抽屉「看直播」入口随事件就地显隐（claim 到达 → 露出；零重建不冲用户输入）。 */
  function syncDrawerLiveAffordance() {
    const dt = state.drawerTask;
    if (!dt) return;
    const btn = ui.drawerBody.querySelector('[data-role="mg-live"]');
    if (!(btn instanceof HTMLElement)) return;
    const events = state.events.get(dt.projectId) ?? [];
    const t = (state.taskLists.get(dt.projectId) ?? []).find((x) => x.id === dt.taskId);
    if (!t) return;
    btn.hidden = livePhase(events, t) === 'none';
  }

  function renderDashboardView() {
    // 巡视周报（D28 打开现算）：进总览页时缺结果就现算一次；手动「重新盘点」另行触发，
    // 失败后不再自动重试（reportFailed 防渲染↔请求循环，重新盘点可重置）。
    if (!state.reportLoading && !state.reportFailed && !reportUpToDate()) void refreshReport();
    renderDashboard(ui.dashView, {
      projects: state.projects.map((p) => {
        const s = graphStats(p.graph);
        // 按人过滤（M2 第 10 轮 D15，纯视图）：开着时项目卡 stats 换成该归属人的数字
        //（文件 = 其功能声明文件并集，连线 = 这些文件之间的引用），用「N/总数」表达部分视图。
        const filtered = state.ownerFilter
          ? ownerStats(p.graph.features, p.graph.edges, state.ownerFilter)
          : { features: s.features, files: s.files, edges: s.edges };
        return {
          id: p.id, name: p.name, color: p.color, mode: p.mode,
          stats: filtered,
          featureTotal: s.features,
          owners: ownerNames(p.graph.features),
          uncommitted: p.graph.uncommitted ?? null,
          events: (state.events.get(p.id) ?? []).slice(-20),
        };
      }),
      events: state.events,
      loading: state.eventsLoading,
      // 待分诊计数进总览页（M2 第 4 轮）：激活项目的候选 + tri<2 任务求和（rail 徽标同源）。
      inboxTotal: inboxTotal(activeProjects().map((p) => state.inboxLists.get(p.id)).filter((x): x is InboxResult => Boolean(x))),
      ownerFilter: state.ownerFilter,
      onOpenProject: (id) => {
        // 项目卡 = 进对应画布：切换为单项目激活（卡片导航语义，不做勾选切换）。
        const p = find(id);
        if (!p) return;
        state.active = [id];
        state.needsView = true;
        cancelCameraSave();
        canvas.select(null);
        closeDrawer();
        setPage('canvas');
        renderAll();
      },
      onOpenCanvas: () => {
        setPage('canvas');
        if (state.active.length > 1) canvas.overview(false);
        else canvas.fit(false);
      },
      onOpenInbox: () => setPage('inbox'),
      onOwnerFilter: (value) => setOwnerFilter(value),
      // 空态「打开项目」按钮（F8 门面批第二项）：同一统一链路（Tauri 分流在 openProjectFlow 内）。
      onOpenProjectFolder: () => void openProjectFlow(),
      // 空态主 CTA「打开演示项目」（P7 首次动线）：一键打开仓内 demo/whale-notes 种子仓。
      onOpenDemoProject: () => void openDemoProject(),
      // 巡视（M3 R5c D28）：四件计数摘要 + 逐件点开明细 + 手动「重新盘点」。
      report: aggregateReport(),
      reportAt: state.reportAt,
      reportLoading: state.reportLoading,
      reportScope: reportTargets().length,
      onRefreshReport: () => void refreshReport(),
    });
  }

  // ---- 巡视周报（M3 R5c，PLAN §13.2-D28）：打开现算 + 手动「重新盘点」，零定时器零后台 ----
  /** 参与盘点的项目 = 激活且已建档（只读打开没有档案可盘，端点也只对已建档现算）。 */
  function reportTargets(): ProjectView[] {
    return activeProjects().filter((p) => p.mode === 'initialized');
  }

  /** 全部参与项目都已有现算结果（空集恒真——没有项目就不发请求）。 */
  function reportUpToDate(): boolean {
    return reportTargets().every((p) => state.reportLists.has(p.id));
  }

  /** 多项目聚合（结果未齐时按已到的先聚合——现算完成前页面先出上一版摘要）。 */
  function aggregateReport(): ReportAggregate | null {
    const results = reportTargets()
      .map((p) => state.reportLists.get(p.id))
      .filter((x): x is ReportResult => Boolean(x));
    return results.length ? mergeReports(results) : null;
  }

  /** 现算一次（打开页面触发或点「重新盘点」）：并行 GET /api/report，完成后本地时钟盖章。 */
  async function refreshReport(): Promise<void> {
    const targets = reportTargets();
    if (!targets.length) {
      state.reportLists.clear();
      state.reportAt = null;
      state.reportLoading = false;
      renderReportViews();
      return;
    }
    state.reportLoading = true;
    state.reportFailed = false;
    renderReportViews();
    try {
      const got = await Promise.all(
        targets.map(async (p) => [p.id, await api.report(p.id)] as const),
      );
      state.reportLists = new Map(got);
      state.reportAt = clockText(new Date());
    } catch {
      // 现算失败不打断主流程：保留上一次结果（若有），自动重试由 reportFailed 拦下，
      // 用户随时可点「重新盘点」再试。
      state.reportFailed = true;
    } finally {
      state.reportLoading = false;
      renderReportViews();
    }
  }

  /** 现算完成后的重渲染落点（只重画承载巡视面板的两页，其余页不动）。 */
  function renderReportViews() {
    if (state.page === 'dashboard') renderDashboardView();
    else if (state.page === 'timeline') void renderTimelineView();
  }

  // ---- 按人过滤（M2 第 10 轮 D15）：画布工具条与总览项目卡共用一个视图态 ----
  /** 工具条下拉的选项随打开项目动态填充（激活项目的全部归属人，去重保序）；
   *  当前过滤值不在选项里时（项目关了/没人叫这个名）静默回「全部功能」。 */
  function syncOwnerFilterOptions() {
    const sel = ui.ownerFilter;
    const names = ownerNames(activeProjects().flatMap((p) => p.graph.features));
    sel.replaceChildren();
    const all = doc.createElement('option');
    all.value = '';
    all.textContent = '全部功能';
    sel.append(all);
    for (const name of names) {
      const o = doc.createElement('option');
      o.value = name;
      o.textContent = name;
      sel.append(o);
    }
    if (state.ownerFilter && !names.includes(state.ownerFilter)) {
      state.ownerFilter = '';
    }
    sel.value = state.ownerFilter;
  }

  /** 过滤只作用于视图渲染（D15）：重画画布与总览卡；不写盘、不动协议数据。 */
  function setOwnerFilter(value: string) {
    if (state.ownerFilter === value) return;
    state.ownerFilter = value;
    syncOwnerFilterOptions();
    renderCanvas();
    renderDashboardView();
  }
  on(ui.ownerFilter, 'change', () => setOwnerFilter(ui.ownerFilter.value));

  // ---- 回放（M3 R5a，PLAN §13.2-D26）：时刻选择器 + 只读回放渲染与横幅 + 写入口禁用 ----
  /** 历史批次列表的在途加载标记（选择器要它填选项；防 renderAll 连发重复请求）。 */
  const replayHistoryWanted = new Set<string>();

  /** 单项目激活时保证其历史批次列表已装载（选择器的「可用快照批次时刻列表」数据源）。 */
  function ensureReplayHistory() {
    const single = state.active.length === 1 ? find(state.active[0]) : null;
    if (!single || single.mode !== 'initialized' || state.historyLists.has(single.id)
      || replayHistoryWanted.has(single.id)) {
      return;
    }
    replayHistoryWanted.add(single.id);
    void reloadHistoryLists(single.id).finally(() => {
      replayHistoryWanted.delete(single.id);
      syncReplaySelectors();
    });
  }

  /** 时刻选择器填充（工具条与时间线页共用一个状态源）：「当前」（退出回放）+ 可用快照
   *  批次时刻列表（本地时刻 · 操作白话名）。只打开一个已建档项目时可用；没有历史留档
   *  时禁用并如实说明（不造选项）。 */
  function fillReplaySelect(sel: HTMLSelectElement) {
    ensureReplayHistory();
    const single = state.active.length === 1 ? find(state.active[0]) : null;
    const batches = single && single.mode === 'initialized'
      ? state.historyLists.get(single.id)?.batches ?? []
      : [];
    const opts = replayOptions(batches);
    const cur = state.replay?.at ?? '';
    sel.replaceChildren();
    const back = el(doc, 'option', '', '当前') as HTMLOptionElement;
    back.value = '';
    sel.append(back);
    for (const o of opts) {
      const opt = el(doc, 'option', '', o.label) as HTMLOptionElement;
      opt.value = o.at;
      sel.append(opt);
    }
    // 回放中的时刻不在选项里（历史列表刚刷新）也保住选中态，不静默跳回「当前」。
    if (state.replay && !opts.some((o) => o.at === cur)) {
      const opt = el(doc, 'option', '', `${batchClock(cur)} · 回放`) as HTMLOptionElement;
      opt.value = cur;
      sel.append(opt);
    }
    sel.value = cur;
    sel.disabled = !single || single.mode !== 'initialized' || (opts.length === 0 && !state.replay);
    sel.title = !single
      ? '回放需要只打开一个项目：先只打开一个项目，再选历史时刻'
      : single.mode !== 'initialized'
        ? '这个项目还没有项目档案，没有历史留档可回放'
        : opts.length || state.replay
          ? '回放：选一个历史留档时刻，只读查看项目当时的状态；选「当前」返回现在的状态'
          : '这个项目还没有历史留档（还没有留下任何改动记录），暂时无法回放';
  }

  function syncReplaySelectors() {
    fillReplaySelect(ui.replayAt);
    const tl = ui.timelineView.querySelector<HTMLSelectElement>('[data-role="replay-at-tl"]');
    if (tl) fillReplaySelect(tl);
  }

  /** 选择器变更：空 = 退出回放回当前态；时刻 = 进入/切换回放（同项目同时刻不重发请求）。 */
  function onReplayChange(value: string) {
    if (!value) {
      exitReplay();
      return;
    }
    const single = state.active.length === 1 ? find(state.active[0]) : null;
    if (!single) {
      syncReplaySelectors();
      return;
    }
    if (state.replay && state.replay.project === single.id && state.replay.at === value) return;
    void enterReplay(single.id, value);
  }

  /** 进入回放（GET /api/replay 只读零写入）：装载历史态 → 关写闸 → 横幅与画布重画。 */
  async function enterReplay(project: string, at: string) {
    try {
      const data = await api.replay(project, at);
      // 等待期间用户可能已切项目/加项目：只在仍单项目激活该仓时进入（回放只对单项目）。
      if (!(state.active.length === 1 && state.active[0] === project)) {
        syncReplaySelectors();
        return;
      }
      state.replay = { project, at, data };
      // 全景追溯与回放互斥（0.1.1 P3）：回放只有功能层，四层全图在回放里会给出「假全量」。
      if (state.trace) {
        state.trace = null;
        syncTraceButton();
      }
      // 画布批注与回放互斥（0.2.0 P5）：回放只读，批注是要写进收件箱的意图。
      if (state.annotate) switchAnnotate(false);
      writeGate.blocked = true;
      cancelCameraSave(); // 挂起的相机写回不许在回放中落盘（退出后再动视角才存）
      root.dataset.replay = 'on';
      syncReplayChrome();
      renderAll();
    } catch (e) {
      toast(`进入回放失败：${describeError(e)}`, 'err');
      syncReplaySelectors();
    }
  }

  /** 退出回放回当前态（不发任何请求——当前数据一直在内存里）。 */
  function exitReplay() {
    if (!state.replay) return;
    state.replay = null;
    writeGate.blocked = false;
    delete root.dataset.replay;
    cancelCameraSave();
    syncReplayChrome();
    renderAll();
  }

  /** 回放态界面同步：横幅（定稿表 #7 整句 + 缺口/口径行）、工具条写入口禁用、
   *  画布只读手势、选择器回填、回放日历（选中日与当日清单跟随）。编辑态（null）全部复原。 */
  function syncReplayChrome() {
    const r = state.replay;
    const scanning = root.dataset.scanning === '1';
    ui.rescan.disabled = Boolean(r) || scanning;
    ui.addProject.disabled = Boolean(r);
    ui.recentBtn.disabled = Boolean(r);
    ui.wsBtn.disabled = Boolean(r);
    canvas.setReadonly(Boolean(r));
    if (!r) {
      ui.replayBanner.hidden = true;
      ui.replayBanner.replaceChildren();
      syncReplaySelectors();
      syncCalendar();
      return;
    }
    const data = r.data;
    const head = el(doc, 'span', 'am-replay-head', replayBannerHead(data.effective_at ?? r.at));
    const back = button(REPLAY_BACK_LABEL, () => exitReplay());
    back.dataset.role = 'replay-exit';
    const main = el(doc, 'div', 'am-replay-main');
    main.append(head, back);
    ui.replayBanner.replaceChildren(main);
    for (const line of replayNotes(data)) {
      ui.replayBanner.append(el(doc, 'div', 'am-replay-note', line));
    }
    ui.replayBanner.hidden = false;
    syncReplaySelectors();
    syncCalendar();
  }

  on(ui.replayAt, 'change', () => onReplayChange(ui.replayAt.value));

  // ---- 回放日历（P6 日历时间线）：画布角落开面板选日期/前后翻日 → 既有回放链 ----
  // 日格带活动密度标记（该日事件数，GET /api/events 缓存）；点日 = 以该日本地 23:59:59 为
  // at 走既有 enterReplay（GET /api/replay 按时刻拼历史，功能浮现/消失、三态、坑增修都在
  // 那条链里拼好）；选中日恒从 state.replay.at 推导（与工具条时刻选择器同一状态源，两侧
  // 互不覆盖）；当日变更清单侧栏点行画布聚焦对应节点；关闭面板 / 「回到现在」退出回放，
  // 写入口禁用沿用 M3 R5a 只读闸（日历自身只发读请求，回放横幅照常出）。

  /** 日历回放的目标项目（与 fillReplaySelect 同口径：单个已建档项目才可用）。 */
  function calTarget(): ProjectView | null {
    const single = state.active.length === 1 ? find(state.active[0]) : null;
    return single && single.mode === 'initialized' ? single : null;
  }

  /** 选中日（本地日历日）= 回放 at 的本地日；无回放 = null。 */
  function calSelIso(): string | null {
    return state.replay ? dayKey(state.replay.at) : null;
  }

  /** 密度标记与当日清单的数据源：目标项目的会话事件缓存（GET /api/events）。 */
  function calEvents(): ArchEvent[] {
    const p = calTarget();
    return p ? state.events.get(p.id) ?? [] : [];
  }

  /** 入口按钮可用态与白话说明（不可用照样出按钮——如实说缺什么，不装没有这个功能）。 */
  function syncCalButton() {
    const single = state.active.length === 1 ? find(state.active[0]) : null;
    ui.calBtn.disabled = !single || single.mode !== 'initialized';
    ui.calBtn.title = !single
      ? '日历回放需要只打开一个项目：先只打开一个项目，再点日历'
      : single.mode !== 'initialized'
        ? '这个项目还没有项目档案，没有历史留档可回放'
        : '日历回放：按日期查看项目当时的状态（回放是只读的）；「回到现在」退出回放';
    ui.calBtn.classList.toggle('live', Boolean(state.replay));
  }

  /** 开合面板：打开时把显示月定位到选中日（回放中）或今天；事件缓存异步就绪后重画。 */
  function openCal(open: boolean) {
    state.cal.open = open;
    if (open) {
      const base = calSelIso() ?? todayKey(Date.now());
      state.cal.ym = { y: Number(base.slice(0, 4)), m: Number(base.slice(5, 7)) };
      void refreshEvents().then(() => {
        if (state.cal.open) renderCalendarPanel();
      });
    }
    syncCalendar();
  }

  /** 关闭面板：日历是按日回放的唯一入口——关掉它就退出回放（回到现在）。 */
  function closeCal() {
    state.cal.open = false;
    ui.calPanel.hidden = true;
    ui.calPanel.replaceChildren();
    ui.calDay.hidden = true;
    ui.calDay.replaceChildren();
    if (state.replay) exitReplay();
  }

  /** 选日进入/切换回放：同日重复点不重发请求；未来日没有事件也没有留档，点了如实不进。 */
  function onCalDayPick(iso: string) {
    const single = calTarget();
    if (!single || isFutureDay(iso, Date.now())) return;
    const at = dayAt(iso);
    if (!at) return;
    if (state.replay && state.replay.project === single.id && state.replay.at === at) return;
    void enterReplay(single.id, at);
  }

  /** 前后翻日（逐日步进；「后一天」越过今天即止——不造空白回放）。 */
  function calStepDay(delta: number) {
    const cur = calSelIso();
    if (!cur) return;
    const next = shiftDay(cur, delta);
    if (next && !isFutureDay(next, Date.now())) onCalDayPick(next);
  }

  /** 日历总同步（syncReplayChrome 与开合都走它）：按钮态 + 面板 + 当日清单。 */
  function syncCalendar() {
    syncCalButton();
    if (!state.cal.open) {
      ui.calPanel.hidden = true;
      ui.calDay.hidden = true;
      return;
    }
    renderCalendarPanel();
    renderCalDayList();
  }

  /** 月网格面板：‹ 月 › 导航 + 周表头 + 42 格（密度标记/今天/选中/未来禁选）+
   *  底部「‹ 前一天 / 后一天 ›」步进与「回到现在」。 */
  function renderCalendarPanel() {
    const panel = ui.calPanel;
    const single = calTarget();
    const ym = state.cal.ym ?? (() => {
      const t = todayKey(Date.now());
      return { y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)) };
    })();
    state.cal.ym = ym;
    const sel = calSelIso();
    const today = todayKey(Date.now());
    const counts = dayCounts(calEvents());
    const now = Date.now();
    panel.replaceChildren();
    // 头：翻月 + 月名 + 关闭。
    const head = el(doc, 'div', 'am-cal-head');
    const prevM = button('‹', () => { state.cal.ym = shiftMonth(ym.y, ym.m, -1); renderCalendarPanel(); });
    prevM.dataset.role = 'cal-prev-month';
    prevM.title = '上个月';
    const nextM = button('›', () => { state.cal.ym = shiftMonth(ym.y, ym.m, 1); renderCalendarPanel(); });
    nextM.dataset.role = 'cal-next-month';
    nextM.title = '下个月';
    const ymEl = el(doc, 'span', 'am-cal-ym', monthLabel(ym.y, ym.m));
    ymEl.dataset.role = 'cal-ym';
    head.append(prevM, ymEl, nextM);
    const close = button('×', () => closeCal());
    close.dataset.role = 'cal-close';
    close.title = '关闭日历（回放中会一并退出回放）';
    head.append(close);
    panel.append(head);
    // 周表头（周一开头）。
    const wk = el(doc, 'div', 'am-cal-wk');
    for (const w of WEEKDAYS) wk.append(el(doc, 'span', '', w));
    panel.append(wk);
    // 日格：密度点 = 该日事件数档位；未来日禁选；回放选中日高亮。
    const grid = el(doc, 'div', 'am-cal-grid');
    for (const c of monthCells(ym.y, ym.m)) {
      const cell = el(doc, 'button', 'am-cal-cell') as HTMLButtonElement;
      cell.type = 'button';
      cell.dataset.day = c.iso;
      cell.textContent = String(c.day);
      if (!c.inMonth) cell.classList.add('off');
      if (c.iso === today) cell.classList.add('today');
      if (c.iso === sel) cell.classList.add('sel');
      const n = counts.get(c.iso) ?? 0;
      const lv = densityLevel(n);
      if (lv > 0) {
        const dot = el(doc, 'i', `am-cal-n l${lv}`, String(n));
        dot.dataset.role = 'cal-density';
        dot.title = `这一天有 ${n} 条活动记录`;
        cell.append(dot);
      }
      const future = isFutureDay(c.iso, now);
      if (future || !single) {
        cell.disabled = true;
        if (future) cell.title = '未来的日子还没有活动记录';
      } else {
        cell.title = n > 0
          ? `查看 ${c.iso} 的历史状态（这一天有 ${n} 条活动记录）`
          : `查看 ${c.iso} 的历史状态`;
        cell.addEventListener('click', () => onCalDayPick(c.iso));
      }
      grid.append(cell);
    }
    panel.append(grid);
    // 底：逐日步进 + 回到现在（无回放时如实禁用）。
    const foot = el(doc, 'div', 'am-cal-foot');
    const dPrev = button('‹ 前一天', () => calStepDay(-1));
    dPrev.dataset.role = 'cal-prev-day';
    dPrev.disabled = !sel;
    dPrev.title = sel ? '回放退一天（逐日切换）' : '先选一个日期，再逐日翻';
    const dNext = button('后一天 ›', () => calStepDay(1));
    dNext.dataset.role = 'cal-next-day';
    dNext.disabled = !sel || (() => { const nx = sel ? shiftDay(sel, 1) : null; return !nx || isFutureDay(nx, now); })();
    dNext.title = sel ? '回放进一天（逐日切换）' : '先选一个日期，再逐日翻';
    const back = button('回到现在', () => exitReplay());
    back.dataset.role = 'cal-now';
    back.disabled = !state.replay;
    back.title = state.replay ? '退出回放，回到项目当前的状态' : '当前就在现在（没有在回放）';
    foot.append(dPrev, dNext, back);
    panel.append(foot);
    panel.hidden = false;
  }

  /** 当日变更清单侧栏（回放中出）：该日事件行（时刻 · 类型白话 · 摘要），点行画布聚焦。 */
  function renderCalDayList() {
    const side = ui.calDay;
    const r = state.replay;
    const iso = calSelIso();
    if (!r || !iso || !state.cal.open) {
      side.hidden = true;
      side.replaceChildren();
      return;
    }
    side.replaceChildren();
    const evs = dayEvents(state.events.get(r.project) ?? [], iso);
    const head = el(doc, 'div', 'am-cal-day-h');
    head.append(
      el(doc, 'div', 'am-cal-day-t', `${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日的变更`),
      el(doc, 'div', 'am-cal-day-sub', evs.length
        ? `这一天有 ${evs.length} 条活动记录——点一条在画布上看它涉及的节点`
        : '这一天没有留下活动记录。画布仍按当日最晚留档回放。'),
    );
    side.append(head);
    const list = el(doc, 'div', 'am-cal-day-list');
    for (const ev of evs) {
      const p = dayRowParts(ev);
      const row = el(doc, 'button', 'am-cal-day-row') as HTMLButtonElement;
      row.type = 'button';
      row.dataset.role = 'cal-day-row';
      const target = eventCanvasTarget(ev);
      row.append(
        el(doc, 'span', 'am-cal-day-clock', p.clock),
        el(doc, 'span', 'am-cal-day-kind', p.kind),
        el(doc, 'span', 'am-cal-day-sum', p.sum),
      );
      if (target) {
        row.title = '点击在画布上定位这条变更涉及的节点';
        row.addEventListener('click', () => focusReplayCard(r.project, target));
      } else {
        row.disabled = true;
        row.title = '这条事件没有可定位的画布对象';
      }
      list.append(row);
    }
    if (!evs.length) list.append(el(doc, 'div', 'am-cal-day-empty', '（空）'));
    side.append(list);
    side.hidden = false;
  }

  /** 回放中的聚焦联动：定位 + 亮灯波及，不开抽屉（抽屉是当前态数据，回放里会误导——
   *  与画布只读手势同一口径）；卡不存在（该时刻还没建/已删）白话如实提示。 */
  function focusReplayCard(project: string, key: string): boolean {
    const id = cardId(project, key);
    const card = currentCards().find((c) => c.id === id) ?? null;
    canvas.select(card ? id : null);
    canvas.applyWave(card ? waveOf(card) : null, { minZ: waveZoomFloor() });
    if (!card) {
      toast('画布上没有这张卡：它在所选时刻的历史图里不存在（可能之后才建或已被删）。', 'err');
      return false;
    }
    canvas.focusCard(id);
    return true;
  }

  on(ui.calBtn, 'click', () => openCal(!state.cal.open));


  // ---- 任务库页（M2 第 2 轮，PLAN M2-R3）：看板四列 + 五态分诊快捷改 + 任务↔功能卡联动 ----
  /** 数据来自 GET /api/tasks（契约 §task）；写回走 task/update·delete（与内核同一套写纪律）。
   *  激活项目聚合展示，卡片带项目色标；只读项目没有任务库（无 .archmap/，协议口径），列表恒空。 */

  function activeTaskRows(): { p: ProjectView; task: TaskItem }[] {
    return activeProjects().flatMap((p) => (state.taskLists.get(p.id) ?? []).map((task) => ({ p, task })));
  }

  /** 惰性加载（每项目一次）；写操作后调 refreshTaskLists 强制重读。 */
  async function ensureTaskLists() {
    const targets = state.projects.filter((p) => p.mode === 'initialized' && !state.taskLists.has(p.id));
    state.taskListsLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        const r = await api.listTasks(p.id);
        state.taskLists.set(p.id, r.tasks.map((t) => taskOf(t)));
      } catch (e) {
        toast(`读取「${p.name}」的任务列表失败：${describeError(e)}`, 'err');
        state.taskLists.set(p.id, []);
      }
    }));
    state.taskListsLoading = false;
  }

  /** 写操作后的重读：只刷目标项目，随后重渲当前任务页（并重开抽屉保持上下文）。 */
  async function refreshTaskLists(projectId: string): Promise<TaskItem[]> {
    try {
      const r = await api.listTasks(projectId);
      const tasks = r.tasks.map((t) => taskOf(t));
      state.taskLists.set(projectId, tasks);
      return tasks;
    } catch (e) {
      toast(`读取任务列表失败：${describeError(e)}`, 'err');
      return state.taskLists.get(projectId) ?? [];
    }
  }

  async function renderTasksView() {
    const view = ui.tasksView;
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '任务'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    await ensureTaskLists();
    if (state.page !== 'tasks') return; // 加载期间用户已切走
    const rows = activeTaskRows();
    const { columns, skipped } = kanbanReduce(rows.map((r) => r.task));
    const head = el(doc, 'div', 'am-ph', '任务');
    const desc = el(
      doc,
      'div',
      'am-pd',
      `看板按执行阶段分列；点卡片开详情，详情里改分诊与阶段会写回该项目的任务文件。`
        + `共 ${rows.length} 条${skipped ? `（另有 ${skipped} 条分诊为「不修」，不进看板）` : ''}`
        + `${state.active.length > 1 ? ` · 显示 ${state.active.map((id) => find(id)?.name ?? id).join('、')}` : ''}`,
    );
    const kan = el(doc, 'div', 'am-kan');
    for (const col of columns) {
      const colEl = el(doc, 'div', 'am-kcol');
      const kh = el(doc, 'div', 'am-kh');
      const dot = el(doc, 'span', `kdot kdot-${col.key}`);
      kh.append(dot, doc.createTextNode(`${col.name} `));
      const n = el(doc, 'b', '', String(col.tasks.length));
      kh.append(n);
      colEl.append(kh);
      if (!col.tasks.length) colEl.append(el(doc, 'div', 'am-kempty', '空'));
      for (const t of col.tasks) {
        const row = rows.find((r) => r.task.id === t.id);
        const card = el(doc, 'button', 'am-krow');
        card.type = 'button';
        card.dataset.task = t.id;
        const ttl = el(doc, 'div', 't');
        if (row && state.active.length > 1) ttl.append(projDot(row.p));
        ttl.append(doc.createTextNode(t.title || t.id));
        const meta = el(doc, 'div', 'm');
        meta.append(el(doc, 'span', '', t.agent));
        meta.append(el(doc, 'span', `am-pill am-pill-${t.stage === '已归档' ? 'done' : col.key}`, t.stage));
        // 风险角标（M3 R3b D25）：三计数现算「动 N 文件 · N 坑 · N 文档过期」，悬停白话
        // 按定稿表 #10 说清口径（含无体检基线不计数注记）；引擎未提供 risk 则不渲染。
        const riskText = riskBadgeText(t.risk);
        if (riskText) {
          const risk = el(doc, 'span', 'am-krisk', riskText);
          risk.dataset.role = 'task-risk';
          risk.title = riskBadgeTitle(t.risk);
          meta.append(risk);
        }
        const touch = el(doc, 'div', 'touch');
        for (const fid of touchedFeatures(t)) touch.append(el(doc, 'span', '', fid));
        card.append(ttl, meta, touch);
        card.addEventListener('click', () => {
          const hit = rows.find((r) => r.task.id === t.id);
          if (hit) openTaskDrawer(hit.p, hit.task);
        });
        colEl.append(card);
        // 迷你流程线（导航纲领取景①）：R→T→F→文件 一两行高胶囊链；点「区域图」在卡下展开
        // 完整区域图（窄卡自动竖排）。装在卡片同级（button 内不嵌 button）；需求链路异步补齐后重绘。
        if (row) {
          const mgAnchor: MgAnchor = { kind: 'task', id: t.id };
          const wrap = el(doc, 'div', 'am-mini');
          wrap.dataset.task = t.id;
          const mgHost = el(doc, 'div', 'am-mini-mg');
          mgHost.hidden = true;
          const drawLine = () => {
            const model = collectAreaGraph({ ...mgInputFor(row.p), anchor: mgAnchor });
            const line = renderMiniLine(doc, model);
            line.dataset.task = t.id;
            const x = el(doc, 'button', 'am-mini-x', '区域图') as HTMLButtonElement;
            x.type = 'button';
            x.dataset.role = 'mini-expand';
            x.dataset.task = t.id;
            x.addEventListener('click', (ev) => {
              ev.stopPropagation();
              mgHost.hidden = !mgHost.hidden;
              x.textContent = mgHost.hidden ? '区域图' : '收起区域图';
              if (!mgHost.hidden && !mgHost.childNodes.length) {
                void ensureMgData(row.p).then(() => {
                  if (mgHost.isConnected) mountMgModel(mgHost, row.p, mgAnchor, true);
                });
              }
            });
            wrap.replaceChildren(line, mgHost, x);
          };
          drawLine();
          void ensureMgData(row.p).then(() => {
            if (wrap.isConnected) drawLine();
          });
          colEl.append(wrap);
        }
        // 派单流转直达入口（M3 R3a）：可领的一键领取（随后详情给任务资料）；可提交的开详情填证据清单。
        const hitRow = rows.find((r) => r.task.id === t.id);
        if (hitRow && hitRow.p.mode === 'initialized' && (claimable(t) || submittable(t))) {
          const isClaim = claimable(t);
          const act = el(doc, 'button', 'am-kact', isClaim ? '领取' : '提交证据');
          act.type = 'button';
          act.dataset.role = isClaim ? 'kanban-claim' : 'kanban-submit';
          act.dataset.task = t.id;
          act.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (isClaim) void claimTaskFlow(hitRow.p, hitRow.task);
            else openTaskDrawer(hitRow.p, hitRow.task);
          });
          colEl.append(act);
        }
      }
      kan.append(colEl);
    }
    view.replaceChildren(head, desc, kan);
  }

  function projDot(p: ProjectView): HTMLElement {
    const d = el(doc, 'span', 'am-pdot');
    d.style.setProperty('--am-pc', `var(--am-p${p.color})`);
    d.title = p.name;
    return d;
  }

  /** 任务详情抽屉：分诊五态（点选即写回 tri）、执行五阶段（点选写回 stage）、
   *  计划/实际功能（⌖ 跳画布亮灯）、相关文档（跳文档库阅读）、删除任务。 */
  function openTaskDrawer(p: ProjectView, task: TaskItem) {
    let busy = false;
    const apply = async (patch: { tri?: string; stage?: string }) => {
      if (busy) return;
      busy = true;
      try {
        await api.updateTask(p.id, task.id, patch);
        const tasks = await refreshTaskLists(p.id);
        void refreshGraphMeta(p);
        void refreshInboxData(); // 分诊/阶段变化进收件箱计数（triage 区），徽标实时跟上
        const next = tasks.find((t) => t.id === task.id);
        toast(patch.tri ? `「${task.title}」分诊改为「${patch.tri}」` : `「${task.title}」阶段改为「${patch.stage}」`);
        if (state.page === 'tasks') void renderTasksView();
        if (next) openTaskDrawer(p, next);
        else closeDrawer();
      } catch (e) {
        toast(`更新任务失败：${describeError(e)}`, 'err');
      } finally {
        busy = false;
      }
    };
    const nodes: Node[] = [];
    // 防重复明示（0.2.0 P4，F12）：这条任务关联的功能上「已有任务/需求」黄条——排除自己。
    // 段体异步填充（需求库缓存惰性装载，与「覆盖的验收」段同款挂载方式）；无重复整段消失。
    // 0.2.1 打磨：黄条提到影响链横条卡**前面**（首屏第一眼就是「这条和别条撞了」，
    // 原来沉在长卡底下要滚动才看见——实机走查发现）。
    if (p.mode === 'initialized') {
      const dupBox = el(doc, 'div', 'am-note', '正在计算该功能已有的任务与需求…');
      dupBox.dataset.role = 'dup-loading';
      nodes.push(dupBox);
      void (async () => {
        await ensureTaskLists();
        await ensureDocLists();
        const featIds = [...new Set([
          ...task.planned, ...task.actual,
          ...(task.covers ?? []).map((c) => (c.includes(':') ? c.slice(0, c.indexOf(':')) : '')).filter(Boolean),
        ])];
        const bars = dupWarnNodes(p, featIds, task.id);
        if (!bars.length) {
          dupBox.remove();
          return;
        }
        dupBox.replaceWith(...bars);
      })();
    }
    // 影响链横条卡（导航纲领取景②）：先看这条任务的位置与牵动面，再读任务书与改状态。
    nodes.push(mgBar(p, { kind: 'task', id: task.id }));
    nodes.push(section('任务'), row('项目', p.name), row('编号', task.id));
    if (p.mode !== 'initialized') nodes.push(el(doc, 'div', 'am-warn', '只读项目没有任务库，改动不可用。'));
    // 任务书正文（F8 门面第一项）：任务文件里的正文本质是 markdown——与文档/坑库同一
    // 解析+清洗链路渲染；此前 Task.body 有字段但界面从不显示（现状核实）。
    nodes.push(section('任务书'));
    const taskBody = renderMarkdownBody(doc, task.body, {
      docPath: `.archmap/tasks/${task.id}.md`,
      emptyNote: '（任务书正文为空，可在任务文件中补充）',
    });
    taskBody.classList.add('am-dbody');
    nodes.push(taskBody);
    // 分诊五态（原型 steps 口径：当前态高亮，其余可点切换）。
    nodes.push(section('分诊 · 五态'));
    const triWrap = el(doc, 'div', 'am-steps');
    for (const tri of TRI_NAMES) {
      const b = el(doc, 'button', `am-step${task.tri === tri ? ' on' : ''}`, tri);
      b.type = 'button';
      b.dataset.tri = tri;
      b.disabled = busy || p.mode !== 'initialized';
      b.addEventListener('click', () => void apply({ tri }));
      triWrap.append(b);
    }
    nodes.push(triWrap);
    // 执行阶段（含「待验收」——证据清单被机器检查全过后的等人复核态，M3 R3a 派单流转）。
    // D31 反收据：「待验收」不可手点——该状态只能由提交完工证据、机器逐条复跑全过触发
    //（引擎写端点同拒，见 api-contract §task stage 条款）；出「待验收」改其他阶段照常。
    nodes.push(section('执行 · 阶段'));
    const stageWrap = el(doc, 'div', 'am-steps');
    for (const stage of STAGE_NAMES) {
      const locked = stage === '待验收';
      const b = el(doc, 'button', `am-step${task.stage === stage ? ' on' : ''}`, stage);
      b.type = 'button';
      b.dataset.stage = stage;
      b.disabled = locked || busy || p.mode !== 'initialized';
      if (locked) {
        b.title = '「待验收」不可手动切换：需提交完工证据并通过机器复跑';
        b.dataset.role = 'stage-locked';
      }
      b.addEventListener('click', () => void apply({ stage }));
      stageWrap.append(b);
    }
    nodes.push(stageWrap);
    nodes.push(el(doc, 'div', 'am-note',
      '「待验收」不可手动切换：需提交完工证据并通过机器复跑；其他阶段可直接选择'));
    // 派单流转（M3 R3a，D24/D31）：领取 → 施工 → 提交完工证据（引擎逐条复跑）→ 待验收。
    if (p.mode === 'initialized') {
      nodes.push(...dispatchNodes(p, task));
    }
    // 覆盖的验收（M3 R4，D32 covers）：这单活覆盖哪些验收条目、各条现在什么结论——
    // 一眼看出「这单活覆盖的验收哪些绿了」。结论与需求阅读页/功能抽屉同源（前端现算）；
    // 失联引用（人手直编绕过端点的形态）如实标注「条目已不存在」。段体异步填充（要先装载
    // 体检记录缓存），与任务资料同一挂载方式。
    if (task.covers?.length) {
      nodes.push(section(`覆盖的验收（${task.covers.length}）`));
      const coverBox = el(doc, 'div', 'am-note', '正在计算结论…');
      coverBox.dataset.role = 'task-covers';
      nodes.push(coverBox);
      void (async () => {
        if (p.mode === 'initialized') await ensureChecksLists();
        const parts: Node[] = [];
        for (const raw of task.covers ?? []) {
          const r = el(doc, 'div', 'am-acc-row');
          r.dataset.role = 'task-cover';
          r.dataset.cover = raw;
          const hit = parseCover(raw);
          if (!hit) {
            r.append(
              el(doc, 'span', 'am-acc-id', raw),
              el(doc, 'span', 'am-acc-text', '该覆盖声明无法识别（手工条目，按原文保留）'),
            );
            parts.push(r);
            continue;
          }
          const feat = p.graph.features.find((f) => f.id === hit.feature);
          const entry = feat?.acceptance?.find((x) => x.id === hit.acceptance);
          r.append(el(doc, 'span', 'am-acc-id', `${hit.feature} · ${hit.acceptance}`));
          if (!feat || !entry) {
            r.append(el(doc, 'span', 'am-acc-text', '条目已不存在（引用还在任务里，如实标注）'));
            parts.push(r);
            continue;
          }
          r.append(el(doc, 'span', 'am-acc-text', entry.text));
          const foot = el(doc, 'div', 'am-acc-foot');
          foot.append(accStatePill(acceptanceStateOf(p.id, hit.feature, hit.acceptance, !!entry.check?.trim())));
          r.append(foot);
          r.title = '点击查看这条验收所在功能的验收段';
          r.addEventListener('click', () => locateOnCanvas(p.id, `feature:${hit.feature}`));
          parts.push(r);
        }
        parts.push(el(doc, 'div', 'am-note',
          '这些是这单活交付要覆盖的验收条目；结论与需求阅读页、功能抽屉同源——绿了才算过。'));
        coverBox.replaceWith(...parts);
      })();
    }
    // 计划 / 实际影响的功能（⌖ 联动：跳画布选中 + 亮灯）。
    nodes.push(section('影响的功能'));
    if (!task.planned.length && !task.actual.length) {
      nodes.push(el(doc, 'div', 'am-note', '还没有标注计划影响的功能。'));
    }
    for (const fid of task.actual) {
      nodes.push(featureRefRow(p, fid, '实际改动'));
    }
    for (const fid of task.planned) {
      if (!task.actual.includes(fid)) nodes.push(featureRefRow(p, fid, '计划影响'));
    }
    // 改动文件（⌖ 定位到文件卡）。
    if (task.files.length) {
      nodes.push(section(`改动文件（${task.files.length}）`));
      for (const f of task.files) {
        nodes.push(fileRefRow(p, f));
      }
    }
    // 相关文档（跳文档库阅读视图）。
    if (task.docs.length) {
      nodes.push(section(`相关文档（${task.docs.length}）`));
      for (const dpath of task.docs) {
        const r = el(doc, 'div', 'am-row click');
        r.append(el(doc, 'span', '', dpath));
        r.addEventListener('click', () => {
          state.docReader = { project: p.id, path: dpath };
          setPage('docs');
        });
        nodes.push(r);
      }
    }
    // 最近记录（事件流里 refs.task = 本任务的最后一条）。
    const last = lastTaskEvent((state.events.get(p.id) ?? []) as TaskEventRef[], task.id);
    nodes.push(section('最近记录'));
    nodes.push(el(doc, 'div', 'am-note', last ? `${last.sum}` : '还没有记录到事件（改动任务后会出现在项目动态里）。'));
    // 历史（M2 第 5 轮·后半，PLAN §11.10）：这条任务的档案文件的版本列表 + 与当前 diff + 恢复。
    if (p.mode === 'initialized') {
      historySection(p, `.archmap/tasks/${task.id}.md`, nodes);
    }
    // 操作区：画布定位 / 删除。
    const acts = el(doc, 'div', 'am-acts');
    if (touchedFeatures(task).length) {
      acts.append(button('⌖ 在画布上定位', () => {
        const fid = task.actual[0] ?? task.planned[0];
        locateOnCanvas(p.id, `feature:${fid}`);
      }));
    }
    if (task.files.length) {
      acts.append(button('⌖ 定位首个文件', () => locateOnCanvas(p.id, `file:${task.files[0]}`)));
    }
    if (p.mode === 'initialized') {
      const del = button('删除任务', () => void removeTask(p, task));
      del.dataset.role = 'task-delete';
      acts.append(del);
    }
    nodes.push(acts);
    openDrawer(task.title || task.id, nodes);
    state.drawerTask = { projectId: p.id, taskId: task.id };
    syncDrawerLiveAffordance();
  }

  /** 派单流转（M3 R3a，D24/D31）：领取任务真链路——POST /api/task/claim（自报标识）；
   *  成功刷新后开详情（任务资料在详情里展示），失败如实报引擎白话（如 task_state_conflict）。
   *  M3 R3b（D25）：领取先过确认弹窗展示风险角标同源三计数——「claim 前三秒知险」，
   *  取消即放弃（零写入）。 */
  async function claimTaskFlow(p: ProjectView, task: TaskItem, claimant?: string): Promise<void> {
    const riskText = riskBadgeText(task.risk);
    const lines: HTMLElement[] = [
      el(doc, 'p', 'am-dlg-p', `领取「${task.title}」？领取后进「实现中」，由你经办（标识会如实记录）。`),
    ];
    if (riskText) {
      const rp = el(doc, 'p', 'am-dlg-p', `领取前看一眼风险：${riskText}。`);
      rp.dataset.role = 'claim-risk';
      rp.title = riskBadgeTitle(task.risk);
      lines.push(rp);
    }
    lines.push(el(doc, 'p', 'am-dlg-p', '详情里有任务资料：相关文档、关联坑与体检基线。'));
    const okToClaim = await confirmDialog(doc, ui.root, {
      title: '领取任务',
      message: lines,
      confirmText: '领取',
    });
    if (!okToClaim) return;
    try {
      await api.claimTask(p.id, task.id, claimant?.trim() || undefined);
      const tasks = await refreshTaskLists(p.id);
      void refreshGraphMeta(p);
      void refreshInboxData(); // 经办/阶段变化进收件箱计数，徽标实时跟上
      toast(`已领取「${task.title}」——进「实现中」，详情里是任务资料`);
      const next = tasks.find((t) => t.id === task.id);
      if (state.page === 'tasks') void renderTasksView();
      if (next) openTaskDrawer(p, next);
      else closeDrawer();
    } catch (e) {
      toast(`领取失败：${describeError(e)}`, 'err');
    }
  }

  /** 提交完工证据真链路（D31 严格清单+引用式）：清单先本地按格式解析，再 POST /api/task/submit
   *  让引擎逐条自己复跑判定；反馈逐条 + 总结论（反收据：结论只转述引擎判定，不替引擎下结论）。 */
  async function submitTaskFlow(p: ProjectView, task: TaskItem, text: string, feedback: HTMLElement): Promise<void> {
    const parsed = parseEvidenceList(text);
    if ('error' in parsed) {
      toast(`证据清单解析失败：${parsed.error}`, 'err');
      return;
    }
    try {
      // 0.2.1 缺陷修复（审查#4）：提交带上领取时的经办人——此前 UI 提交一律缺省「agent」，
      // 领取时填了自定义标识的用户在界面上提交必被经办人一致性拒收（409 无解）。
      const r = await api.submitTask(p.id, task.id, parsed.rows, { claimant: task.agent || undefined });
      const parts: Node[] = [el(doc, 'div', 'am-h', '提交反馈')];
      for (const item of r.results) {
        parts.push(el(doc, 'div', 'am-note', evidenceResultLine(item)));
      }
      parts.push(el(doc, 'div', r.accepted ? 'am-note' : 'am-warn', submitVerdict(r.accepted, r.results)));
      feedback.replaceChildren(...parts);
      const tasks = await refreshTaskLists(p.id);
      void refreshGraphMeta(p);
      if (r.accepted) {
        toast('证据清单全过——任务进入「待验收」');
        const next = tasks.find((t) => t.id === task.id);
        if (state.page === 'tasks') void renderTasksView();
        if (next) openTaskDrawer(p, next);
      } else {
        toast('有没过的条目——任务留在「实现中」', 'err');
        if (state.page === 'tasks') void renderTasksView();
      }
    } catch (e) {
      toast(`提交失败：${describeError(e)}`, 'err');
    }
  }

  // ---- 第二意见（0.2.0 P8）：待验收态可选辅助——换个模型给参考意见，绝不参与验收判定 ----

  /** 通道状态读取（壳桥 llmChain：dsh=宿主降级链 / 桌面=生效连接单级链 / mock=注入替身）；
   *  读不到如实 null（置灰提示「读不到模型通道状态」，不装有不装没有）。 */
  async function readReviewChain(): Promise<ReviewChainStatus | null> {
    try {
      const bridge = resolveShellBridge(doc.defaultView);
      const view = await bridge?.llmChain?.();
      return (view as ReviewChainStatus | null | undefined) ?? null;
    } catch {
      return null;
    }
  }

  /** 「第二意见」入口三态落位：总开关关闭=整段隐藏（不给死按钮）；没法换模型=置灰+白话提示；
   *  就绪=按钮（点击先过确认框）。 */
  async function fillReviewEntry(p: ProjectView, task: TaskItem, box: HTMLElement): Promise<void> {
    const gate = reviewGate(await readReviewChain());
    if (gate.mode === 'hidden') {
      box.previousElementSibling?.remove(); // 「第二意见」段名一起去掉
      box.remove();
      return;
    }
    const btn = button(REVIEW_BTN, () => {}, true);
    btn.dataset.role = 'task-review-btn';
    if (gate.mode === 'single') {
      btn.disabled = true;
      btn.title = gate.note;
      const acts = el(doc, 'div', 'am-acts');
      acts.append(btn);
      const note = el(doc, 'div', 'am-note', gate.note);
      note.dataset.role = 'task-review-note';
      box.replaceWith(acts, note);
      return;
    }
    btn.title = '请求另一模型复核本次改动（仅供参考，不作为验收依据）';
    btn.addEventListener('click', () => void runReviewFlow(p, task, btn));
    const acts = el(doc, 'div', 'am-acts');
    acts.append(btn);
    box.replaceWith(acts);
  }

  /** 「请求模型复核」真链路：确认框白话说明 → 装配请求内容（任务正文 + 证据清单 + 改动摘要，
   *  改动摘要复用 P7 改动对照的数据组装；交叉复核对标补强：另带验收条目/经办/计划实际功能/
   *  改动文件清单）→ 换模型编排（异通道）→ 意见卡进收件箱。
   *  请求期间按钮置灰防重复点击；失败/超时白话提示可重试，不阻塞主流程。 */
  async function runReviewFlow(p: ProjectView, task: TaskItem, btn: HTMLButtonElement): Promise<void> {
    const ok = await confirmDialog(doc, ui.root, {
      title: REVIEW_BTN,
      message: REVIEW_CONFIRM_MSG,
      confirmText: '让另一个模型看',
      cancelText: '算了',
    });
    if (!ok) return;
    const route = resolveReviewRoute(doc.defaultView);
    if (!route) {
      toast('当前环境不支持模型复核。', 'err');
      return;
    }
    btn.disabled = true;
    btn.textContent = '正在请求复核…';
    try {
      const events = (state.events.get(p.id) ?? []) as ArchEvent[];
      let diff = null;
      try {
        const start = diffWindowStart(events, { taskId: task.id });
        const { before, after } = await loadDiffStates(p, start);
        diff = collectDiffGraph({ project: p.id, before, after });
      } catch {
        diff = null; // 结构对照没取到：内容包如实空，提示词注明没取到，不阻塞主流程
      }
      // 验收条目的当前结论要读体检记录，且 submit 复跑会追加条目级记录——所以每次现读一遍
      // （与任务详情「覆盖的验收」段同一判定）；读失败保留手上的旧缓存，一份都没有就如实留空。
      if (p.mode === 'initialized') {
        try {
          state.checksLists.set(p.id, await api.listChecks(p.id));
        } catch {
          // 体检记录没取到：条目结论留空（不装通过也不装没跑），不阻塞主流程
        }
      }
      const content = buildReviewContent({
        task, events, diff,
        features: p.graph.features,
        checks: state.checksLists.get(p.id)?.checks ?? null,
      });
      const outcome = await route({ project: p.id, task: task.id, content });
      const via = outcome.channel === 'host-service' ? '宿主模型服务'
        : outcome.channel === 'direct' ? '直连模型'
        : outcome.channel === 'config' ? '插件专属配置' : '';
      toast(`参考意见已进收件箱（${REVIEW_NOTICE}）${via ? `——意见来自${via}${outcome.model ? `·${outcome.model}` : ''}` : ''}`);
      void refreshInboxData();
    } catch (e) {
      toast(`请求模型复核没成：${describeError(e)}——可以再点一次重试`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = REVIEW_BTN;
    }
  }

  /** 意见卡「建议开成任务」（0.2.0 P8）：建议段 → task/create（与画布意图「开成任务」同款映射
   *  与纪律：不预设分诊阶段、失败即停如实报；成功后 dismiss 移出待分诊——参考意见留档在任务正文）。 */
  async function adoptReviewCandidate(p: ProjectView, cand: SubmittedCandidate): Promise<void> {
    if (p.mode !== 'initialized') {
      toast('这个项目是只读打开：只读项目不写数据。先初始化项目档案，再回来开成任务。', 'err');
      return;
    }
    const draft = reviewTaskDraft(parseReviewPayload(cand.payload));
    if (!draft) {
      toast('该意见建议段为空，无法转为任务，可忽略。', 'err');
      return;
    }
    try {
      const r = await api.createTask(p.id, { title: draft.title, body: draft.body });
      await api.dismissInbox(p.id, cand.id, cand.type, cand.title);
      await Promise.all([refreshTaskLists(p.id), refreshInboxData()]);
      void refreshGraphMeta(p);
      void refreshEvents();
      updateInboxBadge();
      if (state.page === 'inbox') await renderInboxView();
      toast(`建议已开成任务（${r.id}），参考意见已留档，原意见卡已归档`);
    } catch (e) {
      toast(`建议开成任务失败：${describeError(e)}，意见卡保留，可重试或忽略`, 'err');
    }
  }

  /** 详情里的派单流转段（M3 R3a）：领取入口（可领）/ 证据清单录入（实现中）/ 待验收说明 +
   *  落档证据清单展示 + 任务资料（D23 现算：体检基线含命令原文、路上的坑）。 */
  function dispatchNodes(p: ProjectView, task: TaskItem): Node[] {    const nodes: Node[] = [section('派单流转')];
    if (claimable(task)) {
      nodes.push(el(doc, 'div', 'am-note',
        '这条任务可以领取：领取后进「实现中」，下面会有任务资料（相关文档、关联坑与体检基线）。'));
      const who = input('', '你的标识（自报，本地如实记录）', 'claim-who');
      const btn = button('领取任务', () => void claimTaskFlow(p, task, who.value), true);
      btn.dataset.role = 'task-claim';
      const acts = el(doc, 'div', 'am-acts');
      acts.append(btn);
      nodes.push(who, acts);
    } else if (submittable(task)) {
      nodes.push(el(doc, 'div', 'am-note',
        `经办「${task.agent}」正在做。完工后提交证据清单：每条写清跑了哪条体检命令、申报退出码、命令输出留档在哪；`
        + '机器会逐条自己复跑，全过才进「待验收」（活干完了，机器检查全过，等人复核）。清单里只能出现下面体检基线里的命令。'));
      const ta = doc.createElement('textarea');
      ta.className = 'am-evidence';
      ta.dataset.role = 'task-evidence';
      ta.rows = 6;
      ta.placeholder = '每条证据三行一组（空行分隔）：\ncmd: 体检命令原文\nexit: 申报退出码\nnote: 命令输出留档位置';
      const feedback = el(doc, 'div', '');
      feedback.dataset.role = 'task-submit-feedback';
      const btn = button('提交完工证据', () => void submitTaskFlow(p, task, ta.value, feedback), true);
      btn.dataset.role = 'task-submit';
      const acts = el(doc, 'div', 'am-acts');
      acts.append(btn);
      nodes.push(ta, acts, feedback);
    } else if (task.stage === '待验收') {
      nodes.push(el(doc, 'div', 'am-note', '机器复跑全部通过，等待复核。'));
    }
    // 落档的完工证据清单（D31：submit 复跑全过才落档；坏条目如实标注）。
    if (task.evidence?.length) {
      nodes.push(section(`完工证据（${task.evidence.length} 条，机器复跑全过）`));
      for (const raw of task.evidence) {
        const rec = parseEvidenceRecord(raw);
        if (rec) {
          nodes.push(el(doc, 'div', 'am-row', `${rec.exit === 0 ? '[通过]' : '[记录]'} ${rec.cmd}（${rec.ref}）`));
          nodes.push(el(doc, 'div', 'am-note',
            `机器复跑退出码 ${rec.exit ?? '无'} · ${rec.at.replace('T', ' ').slice(0, 16)} · 运行记录引用：${rec.note}`));
        } else {
          nodes.push(el(doc, 'div', 'am-warn', `该证据记录无法识别（手工条目，按原文保留）：${raw.slice(0, 80)}`));
        }
      }
    }
    // 这次改动的结构变化（0.2.0 P7）：submit 证据复跑完成后一图看清「加了哪些联系、断了哪些」。
    if (task.evidence?.length || task.stage === '待验收') {
      nodes.push(section('这次改动'));
      const diffBtn = button('看这次改动的结构变化', () => void openDiffDialog(p, { taskId: task.id }), true);
      diffBtn.dataset.role = 'task-diff';
      diffBtn.title = '改动前后对照一张图：绿=新加的联系，红=断掉的联系。';
      const acts = el(doc, 'div', 'am-acts');
      acts.append(diffBtn);
      nodes.push(acts);
    }
    // 第二意见（0.2.0 P8，可选辅助入口——不抢主流程）：待验收态让另一个模型看看这次改动，
    // 给参考意见（同意/顾虑/建议三段进收件箱，卡上标注「模型复核参考·不是验收依据」）。
    // 绝不参与验收判定——验收以测试复跑为准。入口三态（隐藏/置灰/就绪）按通道状态现判。
    if (task.stage === '待验收') {
      nodes.push(section('第二意见'));
      const reviewBox = el(doc, 'div', 'am-note', '正在确认模型通道…');
      reviewBox.dataset.role = 'task-review-box';
      nodes.push(reviewBox);
      void fillReviewEntry(p, task, reviewBox);
    }
    // 任务资料（D23 现算派生视图，GET /api/task/workorder）：异步取，失败如实标注。
    nodes.push(section('任务资料'));
    const box = el(doc, 'div', 'am-note', '正在计算…');
    nodes.push(box);
    void api.workorder(p.id, task.id).then((wo) => {
      const parts: Node[] = [];
      const checks = wo.checks ?? [];
      if (checks.length) {
        for (const c of checks) {
          const mark: string = ({ pass: '通过', stale: '待复检', fail: '最近体检失败', waived: '已豁免（有人看过放行，改动后会重新体检）' } as Record<string, string>)[c.state] ?? c.state;
          parts.push(el(doc, 'div', 'am-row', `体检：${c.name}（${mark}）`));
          parts.push(el(doc, 'div', 'am-note', `体检命令：${c.check}`));
        }
        parts.push(el(doc, 'div', 'am-note', '证据清单里的命令只能从上面这些体检命令里选。'));
      } else {
        parts.push(el(doc, 'div', 'am-note', '相关功能未配置体检命令，无法提交完工证据。'));
      }
      const pits = wo.pits ?? [];
      parts.push(el(doc, 'div', 'am-row', `关联坑（未修）：${pits.length} 条`));
      for (const pit of pits) {
        parts.push(el(doc, 'div', 'am-note', `${pit.id} ${pit.title}`));
      }
      box.replaceWith(...parts);
    }).catch((e: unknown) => {
      box.replaceWith(el(doc, 'div', 'am-warn', `任务资料读取失败：${describeError(e)}`));
    });
    return nodes;
  }

  /** 详情里的功能引用行：行名 = 功能卡画布 key 的 id；点击 ⌖ 跳画布。 */
  function featureRefRow(p: ProjectView, fid: string, sub: string): HTMLElement {
    const feature = p.graph.features.find((f) => f.id === fid);
    const r = el(doc, 'div', 'am-row click');
    r.append(el(doc, 'span', '', feature ? feature.name : fid));
    r.append(el(doc, 'span', 'sub', sub));
    r.addEventListener('click', () => locateOnCanvas(p.id, `feature:${fid}`));
    return r;
  }

  function fileRefRow(p: ProjectView, rel: string): HTMLElement {
    const r = el(doc, 'div', 'am-row click');
    r.append(el(doc, 'span', '', rel));
    r.append(el(doc, 'span', 'sub', '定位'));
    r.addEventListener('click', () => locateOnCanvas(p.id, `file:${rel}`));
    return r;
  }

  async function removeTask(p: ProjectView, task: TaskItem) {
    const ok = await confirmDialog(doc, ui.root, {
      title: '删除任务',
      message: [
        el(doc, 'p', 'am-dlg-p', `删除任务「${task.title}」？`),
        el(doc, 'p', 'am-dlg-p', `将从 ${p.name} 的项目档案中移除这条任务。删除前会自动留一份底，可在时间线页的回收站找回。`),
      ],
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteTask(p.id, task.id);
      await refreshTaskLists(p.id);
      void reloadHistoryLists(p.id); // 删除入史 → 回收站态即时跟上（同页时间线读缓存）
      void refreshGraphMeta(p);
      closeDrawer();
      if (state.page === 'tasks') void renderTasksView();
      toast(`已删除任务「${task.title}」`);
    } catch (e) {
      toast(`删除任务失败：${describeError(e)}`, 'err');
    }
  }

  /** ⌖ 画布定位联动（任务/文档/区域图共用）：文件与目录需要详细模式才可见（模式不变式：
   *  详细 ⇔ 代码图层开），自动切换并说明；跳转后选中 + 亮灯波及（selectCard 同一路径）。
   *  `opts.wave=false` 关掉波及高亮（区域图互跳与 URL `?focus=` 取景参数用；缺省开）。 */
  function locateOnCanvas(project: string, key: string, opts?: { wave?: boolean }) {
    // 全景追溯下文件 / 目录卡可见（四层全图含文件层）：不需要切到结构模式（0.1.1 P3）。
    if ((key.startsWith('file:') || key.startsWith('dir:')) && state.mode === 'badge' && !state.trace) {
      applyMode('work');
      toast('已切到结构模式：文件与目录只在结构模式显示。');
    }
    setPage('canvas');
    if (!selectCard(project, key, { wave: opts?.wave })) {
      toast('画布上没有这张卡：它可能不在当前项目的图里。', 'err');
    }
  }

  // ---- 文档库页（M2 第 2 轮，PLAN M2-R4）：左分类（目录树/类型/归属/状态带计数）+
  //      顶部筛选（全文搜索/类型胶囊/排序/可清除标签）+ 列表 + 阅读页 + 空态 ----
  // 数据来自 GET /api/docs 只读索引与 GET /api/doc 单篇正文（契约 §docs）；绑定目录零写入。

  function activeDocRows(): { p: ProjectView; doc: DocEntry }[] {
    return activeProjects().flatMap((p) => (state.docLists.get(p.id)?.list.docs ?? []).map((doc) => ({ p, doc })));
  }

  /** 需求库行（M3 R2）：读缓存；确保列表已装载（docs 页共用一次 ensure）。 */
  function activeSpecRows(): { p: ProjectView; specs: SpecEntry[] }[] {
    return activeProjects().map((p) => ({ p, specs: state.docLists.get(p.id)?.specs ?? [] }));
  }

  async function ensureDocLists() {
    const targets = state.projects.filter((p) => !state.docLists.has(p.id));
    state.docListsLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        const list = await api.listDocs(p.id);
        // 需求库与文档索引同取（M3 R2 合并呈现）；只读项目 specs 空表（协议口径），失败降级空表不挡文档列表。
        let specs: SpecEntry[] = [];
        if (p.mode === 'initialized') {
          try {
            specs = (await api.listSpecs(p.id)).specs;
          } catch (e) {
            toast(`读取「${p.name}」的需求列表失败：${describeError(e)}`, 'err');
          }
        }
        state.docLists.set(p.id, { list, specs });
      } catch (e) {
        toast(`读取「${p.name}」的文档列表失败：${describeError(e)}`, 'err');
        state.docLists.set(p.id, { list: { bind: null, docs: [], total: 0, skipped: 0 }, specs: [] });
      }
    }));
    state.docListsLoading = false;
  }

  /** 功能 id → 名称（跨激活项目查找；找不到原样显示 id）。 */
  const featureNameOf = (id: string): string => {
    for (const p of state.projects) {
      const f = p.graph.features.find((x) => x.id === id);
      if (f) return f.name;
    }
    return id;
  };

  // ---- 区域图（2026-11-22 导航纲领切片，REQUIREMENTS 二「导航纲领」）----
  // 「点任何节点展开它的区域图；区域图与大画布共用同一图引擎与同一份数据」。模型拼装与
  // 渲染在 minigraph.ts（复用画布 scene.ts 影响闭包与 geometry.ts 连线），这里只做三件事：
  // 把 app 缓存（graph/tasks/specs/docs/pits/checks/memory）喂给它、承接节点点按导航、提供取景装配
  // （列表迷你线 / 阅读页顶图卡 / 抽屉顶图卡）。0.1.1 P2 起锚点七类齐：坑详情 / 记忆详情 /
  // 画布文件卡三处抽屉顶部同一张「影响链」卡（账本实体全部是图节点）。

  /** 区域图输入：全部来自既有缓存，零新端点（0.1.1 P2 起带坑库全量与记忆两层——坑/记忆/文件三类锚点用）。 */
  function mgInputFor(p: ProjectView): Omit<MgInput, 'anchor'> {
    return {
      project: p.id,
      graph: p.graph,
      tasks: state.taskLists.get(p.id) ?? [],
      specs: state.docLists.get(p.id)?.specs ?? [],
      docs: state.docLists.get(p.id)?.list.docs ?? [],
      pits: pitCountsForCanvas(p.id),
      healths: healthsForCanvas(p.id),
      pitItems: state.pitLists.get(p.id) ?? [],
      memories: state.memoryLists.get(p.id) ?? { personal: [], project: [] },
    };
  }

  /** 区域图所需缓存的惰性补齐（任务/需求列表可能还没装载；失败在各自 ensure 里如实提示）。
   *  `anchor`（可省）给了且是坑/文件/记忆锚点时，一并补坑库与记忆两层——三类新锚点的数据源；
   *  既有四类锚点与列表迷你线的取数行为不变（不传 anchor）。 */
  async function ensureMgData(p: ProjectView, anchor?: MgAnchor): Promise<void> {
    const jobs: Promise<unknown>[] = [];
    const writable = p.mode === 'initialized';
    if (writable && !state.taskLists.has(p.id)) jobs.push(ensureTaskLists());
    if (!state.docLists.has(p.id)) jobs.push(ensureDocLists());
    const needPits = anchor?.kind === 'pit' || anchor?.kind === 'file';
    if (writable && needPits && !state.pitLists.has(p.id)) jobs.push(ensurePitLists());
    if (writable && anchor?.kind === 'memory' && !state.memoryLists.has(p.id)) jobs.push(ensureMemoryLists());
    await Promise.all(jobs);
  }

  /** 区域图节点点按导航（「想看哪就点哪」）：需求/文档跳阅读页、任务开详情、坑开坑详情、记忆开记忆详情、
   *  功能/文件跳画布定位亮灯。 */
  function mgOnNode(p: ProjectView): (key: string) => void {
    return (key: string) => {
      if (key.startsWith('task:')) {
        const t = (state.taskLists.get(p.id) ?? []).find((x) => x.id === key.slice('task:'.length));
        if (t) {
          if (state.page !== 'tasks') setPage('tasks');
          openTaskDrawer(p, t);
        }
        return;
      }
      if (key.startsWith('pit:')) {
        const pit = (state.pitLists.get(p.id) ?? []).find((x) => x.id === key.slice('pit:'.length));
        if (pit) {
          if (state.page !== 'pits') setPage('pits');
          openPitDrawer(p, pit);
        }
        return;
      }
      if (key.startsWith('memory:')) {
        const { scope, id } = mgMemoryOf(key.slice('memory:'.length));
        const got = state.memoryLists.get(p.id);
        const m = (scope === 'personal' ? got?.personal : got?.project)?.find((x) => x.id === id);
        if (m) {
          if (state.page !== 'memory') setPage('memory');
          openMemoryDrawer(p, scope, m);
        }
        return;
      }
      if (key.startsWith('spec:')) {
        void ensureMgData(p).then(() => {
          state.docReader = { project: p.id, path: `specs/${key.slice('spec:'.length)}.md` };
          setPage('docs');
        });
        return;
      }
      if (key.startsWith('doc:')) {
        state.docReader = { project: p.id, path: key.slice('doc:'.length) };
        setPage('docs');
        return;
      }
      if (key.startsWith('feature:') || key.startsWith('file:')) locateOnCanvas(p.id, key);
    };
  }

  /** 往宿主里装配一张区域图（含折叠切换的重绘；竖排按宿主实测宽度自动判定，竖排时按该宽度行内折行）。 */
  function mountMgModel(host: HTMLElement, p: ProjectView, anchor: MgAnchor, startCollapsed = true): void {
    let collapsed = startCollapsed;
    const draw = () => {
      const model = collectAreaGraph({ ...mgInputFor(p), anchor });
      const width = host.clientWidth || 800;
      const vertical = width < MG_NARROW_W;
      // into：先挂进宿主再量节点尺寸（脱离文档树量不出真实宽高）；宿主内容由函数自己替换。
      renderMiniGraph(doc, model, {
        collapsed,
        vertical,
        maxW: host.clientWidth || undefined,
        into: host,
        onToggleCollapse: (next) => {
          collapsed = next;
          draw();
        },
        onNode: mgOnNode(p),
      });
    };
    draw();
  }

  /** 阅读页/抽屉顶部的「影响链」横条卡（可折叠）：先看位置与牵动面，再读正文。
   *  `sub`（可省）：摘要行下的一行白话注解（功能抽屉用它说清上游/下游方向语义，坑/记忆/文件三类
   *  抽屉用它说清这张图在讲什么；其余锚点缺省不出）。 */
  function mgBar(p: ProjectView, anchor: MgAnchor, opts?: { sub?: string }): HTMLElement {
    const bar = el(doc, 'div', 'am-mgbar');
    bar.dataset.role = 'mg-bar';
    const head = el(doc, 'div', 'am-mgbar-h');
    const t = el(doc, 'span', 'am-mgbar-t', '影响链');
    t.title = '这张卡片在项目里的位置与牵动面。点图里的节点可以直接跳过去；「在画布中查看」回到大画布并亮灯波及。';
    const sum = el(doc, 'span', 'am-mgbar-s', '正在计算影响链…');
    sum.dataset.role = 'mg-bar-summary';
    const toggle = el(doc, 'button', 'am-mgbar-x', '收起') as HTMLButtonElement;
    toggle.type = 'button';
    toggle.dataset.role = 'mg-bar-toggle';
    toggle.setAttribute('aria-expanded', 'true');
    const body = el(doc, 'div', 'am-mgbar-b');
    body.dataset.role = 'mg-bar-body';
    let open = true;
    toggle.addEventListener('click', () => {
      open = !open;
      body.classList.toggle('off', !open);
      toggle.textContent = open ? '收起' : '展开影响链';
      toggle.setAttribute('aria-expanded', String(open));
    });
    head.append(t, sum, toggle);
    if (opts?.sub) {
      const sub = el(doc, 'div', 'am-mgbar-sub', opts.sub);
      sub.dataset.role = 'mg-bar-sub';
      bar.append(sub);
    }
    bar.append(head, body);
    void ensureMgData(p, anchor).then(() => {
      if (!bar.isConnected) return;
      const model = collectAreaGraph({ ...mgInputFor(p), anchor });
      sum.textContent = model.summary;
      if (model.canvasKey) {
        const cv = button('⌖ 在画布中查看', () => locateOnCanvas(p.id, model.canvasKey!));
        cv.dataset.role = 'mg-open-canvas';
        cv.classList.add('am-mgbar-cv');
        head.append(cv);
      }
      // 直播入口（0.2.0 P7）：任务锚点且任务被 claim 过（事件流领取记录或经办已认领）才露出。
      if (anchor.kind === 'task') {
        const t = (state.taskLists.get(p.id) ?? []).find((x) => x.id === anchor.id);
        if (t) {
          const liveBtn = button('看直播', () => openLiveDialog(p, t));
          liveBtn.dataset.role = 'mg-live';
          liveBtn.title = '查看该任务的实时进度：上报与文件变更将实时显示。';
          liveBtn.hidden = livePhase(state.events.get(p.id) ?? [], t) === 'none';
          head.append(liveBtn);
        }
      }
      mountMgModel(body, p, anchor, true);
    });
    return bar;
  }

  // ---- 直播模式（0.2.0 P7，REQUIREMENTS §六⑥收口）：任务被 claim 后的实时施工可视 ----
  // 宽弹窗 = 左「任务锚点区域图」（progress 报的文件逐个点亮，呼吸描边）+ 右「进度上报流」侧栏
  //（一句状态+改了哪些文件+时刻，白话；点条目高亮对应文件节点）。submit 后收束为完成态；
  // SSE 不可用降级为手动刷新看最新上报（P6 降级横幅同语言），不崩。

  /** 直播降级提示（P6 降级横幅同语言；点「刷新」手动刷新看最新上报）。 */
  const LIVE_DEGRADE_TEXT =
    '实时上报连接中断，已切换为定时刷新；可点「刷新」手动获取最新上报。';

  /** 点亮判定落 DOM：上报流累计涉及的文件节点逐个亮（呼吸描边；图上没有的文件如实不亮）。 */
  function applyLiveLit(host: HTMLElement, files: string[]) {
    const want = new Set(files.map((f) => `file:${f}`));
    for (const node of host.querySelectorAll<HTMLElement>('[data-mg]')) {
      const key = node.dataset.mg ?? '';
      node.classList.toggle('am-live-lit', want.has(key));
      if (want.has(key)) node.dataset.lit = '1';
    }
  }

  /** 点上报条目 → 对应文件节点高亮（琥珀粗描边，右栏波及行同款联动视觉）。 */
  function highlightLiveFiles(host: HTMLElement, files: string[]) {
    const want = new Set(files.map((f) => `file:${f}`));
    let first: HTMLElement | null = null;
    for (const node of host.querySelectorAll<HTMLElement>('[data-mg]')) {
      const hit = want.has(node.dataset.mg ?? '');
      node.classList.toggle('am-link', hit);
      if (hit && !first) first = node;
    }
    first?.scrollIntoView({ block: 'nearest' });
  }

  /** 直播视图（任务锚点区域图直播态 + 进度上报流侧栏）。 */
  function openLiveDialog(p: ProjectView, task: TaskItem) {
    const anchor: MgAnchor = { kind: 'task', id: task.id };
    const statusLine = el(doc, 'div', 'am-note');
    statusLine.dataset.role = 'live-status';
    const degRow = el(doc, 'div', 'am-live-deg');
    const degText = el(doc, 'span', '', LIVE_DEGRADE_TEXT);
    degText.dataset.role = 'live-deg-text';
    const refreshBtn = button('刷新', () => void refreshLive());
    refreshBtn.dataset.role = 'live-refresh';
    degRow.append(degText, refreshBtn);
    const feed = el(doc, 'div', 'am-live-feed');
    feed.dataset.role = 'live-feed';
    const graphHost = el(doc, 'div', 'am-live-graph');
    const row = el(doc, 'div', 'am-live-row');
    row.append(graphHost, feed);
    const body = [statusLine, degRow, row];
    let collapsed = true;

    const drawGraph = () => {
      const model = collectAreaGraph({ ...mgInputFor(p), anchor });
      const width = graphHost.clientWidth || 640;
      renderMiniGraph(doc, model, {
        collapsed,
        vertical: width < MG_NARROW_W,
        maxW: width || undefined,
        into: graphHost,
        onToggleCollapse: (next) => {
          collapsed = next;
          drawGraph();
        },
        onNode: mgOnNode(p),
      });
      applyLiveLit(graphHost, liveLitFiles(progressEntries(state.events.get(p.id) ?? [], task.id)));
    };

    const redraw = () => {
      const events = state.events.get(p.id) ?? [];
      const phase = livePhase(events, task);
      const entries = progressEntries(events, task.id);
      statusLine.textContent = phase === 'settled'
        ? (entries.length
          ? `已结束：共 ${entries.length} 条上报（下面是这轮上报的留档）`
          : '已结束：该任务没有实时上报')
        : (entries.length
          ? `直播中：共 ${entries.length} 条上报（新上报会自己冒出来）`
          : '直播中：该任务没有实时上报（agent 干活报进度就会冒出来）');
      degRow.hidden = !streamDownShown;
      feed.replaceChildren();
      for (const [i, e] of entries.entries()) {
        const item = el(doc, 'button', 'am-live-ev');
        item.type = 'button';
        item.dataset.role = 'live-entry';
        item.dataset.idx = String(i);
        item.append(el(doc, 'div', 'am-live-ev-h', `${batchClock(e.at)} · ${e.actor || 'agent'}`));
        item.append(el(doc, 'div', 'am-live-ev-sum', e.sum));
        item.append(el(doc, 'div', 'am-live-ev-files',
          e.files.length ? `改了这些文件：${e.files.join('、')}` : '（这步没报改动文件）'));
        item.addEventListener('click', () => highlightLiveFiles(graphHost, e.files));
        feed.append(item);
      }
      feed.scrollTop = feed.scrollHeight;
      barDiffActs.hidden = phase !== 'settled';
      drawGraph();
    };

    const refreshLive = async () => {
      try {
        const r = await api.events(p.id, 0);
        state.events.set(p.id, r.events);
        redraw();
      } catch (e) {
        toast(`刷新进度上报失败：${describeError(e)}`, 'err');
      }
    };

    // 收束后自然衔接（任务详情同款入口）：一图看清这次改动的结构变化。
    const barDiffBtn = button('看这次改动的结构变化', () => void openDiffDialog(p, { taskId: task.id }), true);
    barDiffBtn.dataset.role = 'live-diff';
    const barDiffActs = el(doc, 'div', 'am-acts');
    barDiffActs.hidden = true;
    barDiffActs.append(barDiffBtn);
    body.splice(1, 0, barDiffActs);

    const dlg = openDialog(doc, ui.root, {
      title: `「${task.title}」的施工直播`,
      body,
      confirmText: '关闭',
      cancelText: null,
      wide: true,
    });
    state.liveView = { projectId: p.id, taskId: task.id, redraw };
    void dlg.result.then(() => {
      if (state.liveView?.taskId === task.id) state.liveView = null;
    });
    redraw();
    void ensureMgData(p, anchor).then(redraw);
  }

  // ---- Diff 区域图（0.2.0 P7）：「改动前→改动后」的结构变化一图看 ----
  // 数据源 = 写前快照对照（GET /api/history + /api/history/item 回卷「改动前」，见 diff.ts P7 段）；
  // 对照与渲染 = minigraph 第三形态（collectDiffGraph + renderMiniGraph），绿=新加的联系、
  // 红=断掉的联系、变化边两端呼吸标记。无变化如实「这次没有结构变化」。

  /** 当前态的结构对象集（全部来自既有缓存，零新端点）。 */
  function structObjectsOf(p: ProjectView): StructObjects {
    return {
      tasks: (state.taskLists.get(p.id) ?? []).map((t) => ({
        id: t.id, title: t.title, planned: t.planned, actual: t.actual, files: t.files,
      })),
      specs: (state.docLists.get(p.id)?.specs ?? []).map((s) => ({ id: s.id, title: s.title, mounts: s.mounts })),
      features: p.graph.features.map((f) => ({ id: f.id, name: f.name, files: f.files })),
      pits: (state.pitLists.get(p.id) ?? []).map((x) => ({ id: x.id, title: x.title, mounts: x.mounts })),
      memories: (state.memoryLists.get(p.id)?.project ?? []).map((m) => ({ id: m.id, title: m.title, mounts: m.mounts })),
      flowEdges: (p.graph.flowEdges ?? []).map((e) => ({ from: e.from, to: e.to })),
    };
  }

  /** 「改动前/改动后」两态装配：窗口批次最早写前快照逐路径回卷 + 窗口内新建对象剔除。 */
  async function loadDiffStates(
    p: ProjectView, start: string | null, end?: string | null,
  ): Promise<{ before: StructObjects; after: StructObjects }> {
    await Promise.all([
      refreshTaskLists(p.id),
      p.mode === 'initialized' ? refreshPitLists(p.id) : Promise.resolve([]),
      p.mode === 'initialized' ? refreshMemoryLists(p.id) : Promise.resolve(),
      refreshGraphMeta(p),
    ]);
    state.docLists.delete(p.id);
    await ensureDocLists();
    const after = structObjectsOf(p);
    if (!start) return { before: after, after };
    const hist = await api.listHistory(p.id);
    const refs = earliestWindowRefs(pickWindowBatches(hist.batches, start, end));
    const snapshots = await Promise.all(refs.map(async (r) => {
      try {
        const item = await api.readHistoryItem(p.id, r.id, r.path);
        return { path: r.path, content: item.content };
      } catch {
        return null; // 快照读不出：如实跳过（该路径不进对照），不猜内容。
      }
    }));
    const events = state.events.get(p.id) ?? [];
    const before = beforeStructObjects(
      after,
      snapshots.filter((x): x is { path: string; content: string } => x !== null),
      createdInWindow(events, start, end),
    );
    return { before, after };
  }

  /** Diff 区域图弹窗：入口两处（任务详情 submit 后 / 收件箱会话采收卡）+ 直播收束衔接。 */
  async function openDiffDialog(p: ProjectView, opts: { taskId?: string; before?: string }) {
    const events = state.events.get(p.id) ?? [];
    const start = diffWindowStart(events, opts.taskId ? { taskId: opts.taskId } : { before: opts.before });
    const howNote = el(doc, 'div', 'am-note',
      '对照口径：改动前为动工起点留档，改动后为当前状态；仅比较对象关联（挂载、影响、引用）。');
    const legend = renderDiffLegend(doc);
    legend.hidden = true;
    const summary = el(doc, 'div', 'am-note');
    summary.dataset.role = 'diff-summary';
    const reason = el(doc, 'div', 'am-note');
    reason.dataset.role = 'diff-reason';
    reason.hidden = true;
    const host = el(doc, 'div', 'am-diff-graph');
    openDialog(doc, ui.root, {
      title: '这次改动的结构变化',
      body: [howNote, legend, summary, reason, host],
      confirmText: '关闭',
      cancelText: null,
      wide: true,
    });
    summary.textContent = '正在对照改动前后的结构…';
    try {
      const { before, after } = await loadDiffStates(p, start, opts.before);
      const model = collectDiffGraph({ project: p.id, before, after });
      if (model.empty) {
        summary.textContent = '这次没有结构变化';
        if (!start) {
          reason.hidden = false;
          reason.textContent = '未找到本次改动的起点记录，无法进行前后对照。';
        }
        return;
      }
      legend.hidden = false;
      summary.textContent = model.summary;
      const width = host.clientWidth || 800;
      renderMiniGraph(doc, model, {
        collapsed: true,
        vertical: width < MG_NARROW_W,
        maxW: width || undefined,
        into: host,
        onNode: mgOnNode(p),
      });
    } catch (e) {
      summary.textContent = `对照改动前后失败：${describeError(e)}`;
    }
  }

  /** 阅读页右栏目录（导航纲领切片：右栏降级纯目录）：md 渲染盒提取 h2/h3 → 纯文字缩进列表，
   *  点条目锚点跳转。无标题（短正文）返回 null，阅读页维持单栏。 */
  function buildToc(bodyBox: HTMLElement): HTMLElement | null {
    const hs = mdHeadings(bodyBox);
    if (!hs.length) return null;
    const aside = el(doc, 'aside', 'am-toc');
    aside.dataset.role = 'toc';
    aside.append(el(doc, 'div', 'am-toc-t', '目录'));
    for (const h of hs) {
      const b = el(doc, 'button', `am-toc-i lv${h.level}`, h.text) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.role = 'toc-item';
      b.title = h.text;
      b.addEventListener('click', () => {
        for (const o of aside.querySelectorAll('.am-toc-i.on')) o.classList.remove('on');
        b.classList.add('on');
        bodyBox.ownerDocument.getElementById(h.id)?.scrollIntoView({ block: 'start' });
      });
      aside.append(b);
    }
    return aside;
  }

  async function renderDocsView() {
    const view = ui.docsView;
    // 阅读视图优先（state.docReader 非 null = 正在读某篇）。
    if (state.docReader) {
      void renderDocReader(view);
      return;
    }
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '文档'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    await ensureDocLists();
    if (state.page !== 'docs') return;
    const rows = activeDocRows();
    const specRows = activeSpecRows();
    // 需求库与绑定目录索引合并（M3 R2，D22-1/3）：specs 是「需求」一等类型行（来源标识区分
    // 「工作台档案里的需求」与「仅收录索引」——两类来源如实标注不混同，白话定稿表 #11/#12）。
    const all: (DocEntry | SpecDocRow)[] = [
      ...rows.map((r) => r.doc),
      ...specRows.flatMap((r) => specDocRows(r.specs)),
    ];
    const f = state.docFilter;
    const shown = filterDocs(all, f);
    const head = el(doc, 'div', 'am-ph', '文档');
    const desc = el(
      doc, 'div', 'am-pd',
      '需求 · 目标、验收是什么，从这里拆任务——「需求」是文档库里的一等类型；连同绑定目录里的 markdown 文档一起筛选阅读，这里只是阅读视图，不会改动任何文件。左侧按目录 / 类型 / 归属功能 / 状态筛选，点开读正文。',
    );
    // 左分类栏：全部 + 目录树（多级缩进）+ 类型 + 归属功能 + 状态（带计数）。
    const cat = el(doc, 'div', 'am-dcat');
    const catBtn = (label: string, count: number, on: boolean, pick: () => void) => {
      const b = el(doc, 'button', `am-dcatbtn${on ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      const lb = el(doc, 'span', 'lb', label);
      const em = el(doc, 'em', '', String(count));
      b.append(lb, em);
      b.addEventListener('click', pick);
      return b;
    };
    cat.append(catBtn('全部文档', all.length, !f.cat, () => {
      state.docFilter = { ...f, cat: null };
      renderDocsView();
    }));
    cat.append(el(doc, 'div', 'grp', '按目录'));
    for (const d of docDirs(all)) {
      const b = catBtn(d.name, d.count, f.cat?.mode === 'dir' && f.cat.dir === d.dir, () => {
        toggleCat({ mode: 'dir', dir: d.dir });
      });
      b.style.paddingInlineStart = `${6 + d.depth * 13}px`; // 多级树缩进（原型 docsfilter 同款）
      cat.append(b);
    }
    cat.append(el(doc, 'div', 'grp', '按类型'));
    for (const ty of docTypes(all)) {
      cat.append(catBtn(ty.name, ty.count, f.cat?.mode === 'type' && f.cat.value === ty.name, () => {
        toggleCat({ mode: 'type', value: ty.name });
      }));
    }
    cat.append(el(doc, 'div', 'grp', '按归属功能'));
    for (const m of docMounts(all, featureNameOf)) {
      cat.append(catBtn(m.label, m.count, f.cat?.mode === 'mount' && f.cat.value === m.value, () => {
        toggleCat({ mode: 'mount', value: m.value });
      }));
    }
    cat.append(el(doc, 'div', 'grp', '按状态'));
    for (const s of docStatuses(all)) {
      cat.append(catBtn(s.name, s.count, f.cat?.mode === 'status' && f.cat.value === s.name, () => {
        toggleCat({ mode: 'status', value: s.name });
      }));
    }
    // 顶部筛选栏：搜索 + 类型胶囊 + 排序 + 计数 + 可清除标签。
    const bar = el(doc, 'div', 'am-dbar');
    const q = el(doc, 'input', 'am-dq') as HTMLInputElement;
    q.type = 'search';
    q.placeholder = '搜索标题与路径…';
    q.value = f.q;
    let qTimer = 0;
    q.addEventListener('input', () => {
      doc.defaultView?.clearTimeout(qTimer);
      qTimer = doc.defaultView?.setTimeout(() => {
        state.docFilter = { ...state.docFilter, q: q.value };
        renderDocsView();
        // 重渲染后焦点回搜索框（输入不中断）。
        (ui.docsView.querySelector('.am-dq') as HTMLInputElement | null)?.focus();
      }, 160) ?? 0;
    });
    bar.append(q);
    for (const ty of docTypes(all)) {
      const chip = el(doc, 'button', `am-tchip${f.types.includes(ty.name) ? ' on' : ''}`, ty.name);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(f.types.includes(ty.name)));
      chip.addEventListener('click', () => {
        const types = f.types.includes(ty.name) ? f.types.filter((x) => x !== ty.name) : [...f.types, ty.name];
        state.docFilter = { ...state.docFilter, types };
        renderDocsView();
      });
      bar.append(chip);
    }
    const sortSel = el(doc, 'select', 'am-dsort') as HTMLSelectElement;
    sortSel.setAttribute('aria-label', '排序');
    for (const [v, label] of [['mtime', '按更新时间'], ['title', '按标题'], ['mounts', '按归属数']] as const) {
      const opt = el(doc, 'option', '', label) as HTMLOptionElement;
      opt.value = v;
      sortSel.append(opt);
    }
    sortSel.value = f.sort;
    sortSel.addEventListener('change', () => {
      state.docFilter = { ...state.docFilter, sort: sortSel.value as DocSort };
      renderDocsView();
    });
    bar.append(sortSel);
    bar.append(el(doc, 'span', 'am-dcount', `结果 ${shown.length} 篇`));
    const chipsWrap = el(doc, 'span', 'am-dchips');
    for (const chip of docFilterChips(f, featureNameOf)) {
      const b = el(doc, 'button', 'am-chipf', chip.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        const cur = state.docFilter;
        if (chip.kind === 'cat') state.docFilter = { ...cur, cat: null };
        else if (chip.kind === 'q') state.docFilter = { ...cur, q: '' };
        else state.docFilter = { ...cur, types: cur.types.filter((x) => x !== chip.value) };
        renderDocsView();
      });
      chipsWrap.append(b);
    }
    if (docFilterChips(f, featureNameOf).length) bar.append(chipsWrap);
    // 列表 / 空态。
    const listEl = el(doc, 'div', 'am-dlist');
    if (!all.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      const skipped = [...state.docLists.values()].reduce((n, x) => n + x.list.skipped, 0);
      empty.append(
        el(doc, 'p', '', '这个项目的文档库还没有内容。'),
        el(doc, 'p', 'am-sub', '把一个 markdown 目录绑定到项目的文档来源后，列表会出现在这里。'
          + (skipped ? `另有 ${skipped} 个无法解析的文件被跳过。` : '')),
      );
      listEl.append(empty);
    } else if (!shown.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      empty.append(el(doc, 'p', '', '没有匹配的文档。'));
      const clear = button('清除筛选', () => {
        state.docFilter = { ...INITIAL_DOC_FILTER };
        renderDocsView();
      });
      empty.append(clear);
      listEl.append(empty);
    } else {
      for (const hit of shown) {
        const isSpec = 'specId' in hit;
        const rowInfo = isSpec
          ? specRows.find((r) => r.specs.some((s) => s.id === hit.specId))
          : rows.find((r) => r.doc.path === hit.path);
        const item = el(doc, 'button', 'am-krow am-docrow');
        item.type = 'button';
        const ttl = el(doc, 'div', 't');
        if (rowInfo && state.active.length > 1) ttl.append(projDot(rowInfo.p));
        ttl.append(doc.createTextNode(hit.title));
        ttl.append(el(doc, 'div', 'am-docpath', hit.path));
        item.append(ttl);
        item.append(el(doc, 'span', `am-dstat${hit.status === '生效' ? ' live' : hit.status === '草稿' ? ' draft' : ' old'}`, hit.status));
        item.append(el(doc, 'span', 'am-pill type', hit.type));
        // 来源标识（D22-3：两类来源如实标注不混同；界面词白话定稿见 §13.2 定稿表 #11/#12）：
        // 工作台档案里的需求（引擎管理、可采纳生效）vs 仅收录索引（绑定目录里人手写的需求类
        // md，只读索引不参与验收）。title 悬停给白话解释（第一次打开也能看懂）。
        const src = el(doc, 'span', isSpec ? 'am-pill tone-info am-docsrc' : 'am-docsrc', isSpec ? '工作台档案里的需求' : (hit.type === SPEC_DOC_TYPE ? '仅收录索引' : ''));
        if (isSpec) src.title = '存在工作台档案里、由工作台管理：能挂验收条目、能被任务覆盖';
        else if (hit.type === SPEC_DOC_TYPE) src.title = '项目文件夹里的需求文档，只收录进索引供查阅——不挂验收条目、不进任务覆盖';
        item.append(src);
        const mountLabel = hit.mounts.length ? hit.mounts.map(featureNameOf).join('、') : '全局';
        item.append(el(doc, 'span', 'am-docmount', mountLabel));
        item.addEventListener('click', () => {
          const proj = rowInfo?.p;
          if (proj) {
            state.docReader = { project: proj.id, path: hit.path };
            renderDocsView();
          }
        });
        listEl.append(item);
        // 需求卡迷你流程线（导航纲领取景①）：R→F→文件 胶囊链 +「区域图」卡下展开（与任务卡同款）。
        if ('specId' in hit && rowInfo) {
          // filterDocs 的返回类型是 DocEntry[]（SpecDocRow 走同一列表），in 收窄只给 unknown——
          // 运行时 specId 恒为字符串（SpecDocRow 构造于 specs.ts:229），此处收窄断言安全。
          const specId: string = hit.specId as string;
          const mgAnchor: MgAnchor = { kind: 'spec', id: specId };
          const wrap = el(doc, 'div', 'am-mini inlist');
          wrap.dataset.spec = specId;
          const mgHost = el(doc, 'div', 'am-mini-mg');
          mgHost.hidden = true;
          const drawLine = () => {
            const model = collectAreaGraph({ ...mgInputFor(rowInfo.p), anchor: mgAnchor });
            const line = renderMiniLine(doc, model);
            line.dataset.spec = specId;
            const x = el(doc, 'button', 'am-mini-x', '区域图') as HTMLButtonElement;
            x.type = 'button';
            x.dataset.role = 'mini-expand';
            x.dataset.spec = specId;
            x.addEventListener('click', (ev) => {
              ev.stopPropagation();
              mgHost.hidden = !mgHost.hidden;
              x.textContent = mgHost.hidden ? '区域图' : '收起区域图';
              if (!mgHost.hidden && !mgHost.childNodes.length) {
                void ensureMgData(rowInfo.p).then(() => {
                  if (mgHost.isConnected) mountMgModel(mgHost, rowInfo.p, mgAnchor, true);
                });
              }
            });
            wrap.replaceChildren(line, mgHost, x);
          };
          drawLine();
          listEl.append(wrap);
        }
      }
    }
    const main = el(doc, 'div', 'am-dmain');
    main.append(bar, listEl);
    const wrap = el(doc, 'div', 'am-docwrap');
    wrap.append(cat, main);
    view.replaceChildren(head, desc, wrap);
  }

  /** 左分类再次点击同一项 = 取消该分类（原型 toggle 口径）。 */
  function toggleCat(c: DocCategory) {
    const cur = state.docFilter.cat;
    const same = cur && cur.mode === c.mode
      && (cur.mode === 'dir' && c.mode === 'dir' ? cur.dir === c.dir
        : cur.mode === 'type' && c.mode === 'type' ? cur.value === c.value
          : cur.mode === 'status' && c.mode === 'status' ? cur.value === c.value
            : cur.mode === 'mount' && c.mode === 'mount' && cur.value === c.value);
    state.docFilter = { ...state.docFilter, cat: same ? null : c };
    renderDocsView();
  }

  /** 阅读页：单篇正文 + 返回列表 + ⌖ 定位归属功能 / 文件本身。
   *  需求行（specs/<id>.md，M3 R2）走 spec 阅读页分支；原型 html（M3 R6c，D30-2）走
   *  原型阅读分支——只给文件信息与外部打开指引，不读内容不内嵌渲染（规避任意页面执行面）。 */
  async function renderDocReader(view: HTMLElement) {
    const target = state.docReader!;
    if (target.path.startsWith('specs/')) {
      await renderSpecReader(view, target);
      return;
    }
    if (isProtoDocPath(target.path)) {
      renderProtoReader(view, target);
      return;
    }
    let detail: DocDetail;
    try {
      detail = await api.readDoc(target.project, target.path);
    } catch (e) {
      state.docReader = null;
      toast(`打开文档失败：${describeError(e)}`, 'err');
      renderDocsView();
      return;
    }
    if (state.page !== 'docs' || state.docReader?.path !== target.path) return;
    const proj = find(target.project);
    const box = el(doc, 'div', 'am-reader');
    const back = button('← 返回文档库', () => {
      state.docReader = null;
      renderDocsView();
    });
    back.classList.add('am-dback');
    box.append(back);
    box.append(el(doc, 'div', 'rh', detail.title));
    const meta = el(doc, 'div', 'rm');
    meta.append(el(doc, 'span', 'am-pill type', detail.type));
    // 来源标识（D22-3）：绑定目录里的需求类 md =「仅收录索引」（只读索引，不参与验收）。
    if (detail.type === SPEC_DOC_TYPE) {
      const src = el(doc, 'span', 'am-pill', '仅收录索引');
      src.title = '项目文件夹里的需求文档，只收录进索引供查阅——不挂验收条目、不进任务覆盖';
      meta.append(src);
    }
    meta.append(el(doc, 'span', 'am-dstat live', detail.status));
    meta.append(el(doc, 'span', '', detail.mounts.length
      ? `归属功能：${detail.mounts.map(featureNameOf).join('、')}` : '全局（不归属功能）'));
    if (proj) meta.append(el(doc, 'span', '', proj.name));
    box.append(meta);
    // 影响链横条卡（导航纲领取景②）占位槽：mgBar 的图在异步缓存补齐后绘出（要量宿主宽度定
    // 横排/竖排），必须等阅读页视图连入文档树后再插入——此时 isConnected 守卫才判定有效。
    const barSlot = el(doc, 'div');
    box.append(barSlot);
    // 正文 markdown 全渲染（F8 门面第一项）：marked 解析 + DOMPurify 清洗，容器沿用
    // am-dbody 卡片样式并挂 am-mdoc 主题类；图片按文档来源目录解析、失败占位不崩。
    const docBody = renderMarkdownBody(doc, detail.body, { docPath: target.path });
    docBody.classList.add('am-dbody');
    box.append(docBody);
    // 历史（M2 第 5 轮·后半，PLAN §11.10）：文档库是只读保护的绑定目录，引擎从不改写
    // ——入口同构保留、如实空态（不查询：引擎不会为文档留历史，文档的版本在用户自己的
    // git 或备份里）。
    box.append(section('历史'));
    box.append(el(doc, 'div', 'am-note',
      '文档不会产生历史版本：鲸瞰工作台只读保护文档目录，从不改写这里的文件——文档的版本管理在您自己的 git 或备份里。'));
    const acts = el(doc, 'div', 'am-acts');
    if (proj) {
      if (detail.mounts.length) {
        acts.append(button('⌖ 在画布上定位归属功能', () => locateOnCanvas(proj.id, `feature:${detail.mounts[0]}`)));
      }
      acts.append(button('⌖ 定位这个文件', () => locateOnCanvas(proj.id, `file:${detail.path}`)));
    }
    box.append(acts);
    // 右栏降级纯目录（导航纲领切片）：h2/h3 纯文字缩进列表 + 锚点跳转；无标题短正文维持单栏。
    const toc = buildToc(docBody);
    if (toc) {
      const grid = el(doc, 'div', 'am-readgrid');
      grid.append(box, toc);
      view.replaceChildren(grid);
    } else {
      view.replaceChildren(box);
    }
    // 视图已连入文档树：现在插影响链卡（异步绘出时 isConnected/宽度测量才成立）。
    if (proj) barSlot.replaceWith(mgBar(proj, { kind: 'doc', id: target.path }));
  }

  /** 原型阅读页（M3 R6c，D30-2）：绑定目录里的原型 html 只登记不渲染——文件信息 +
   *  外部打开指引（给出完整路径，用户自己在文件管理器/浏览器打开）；不调 GET /api/doc
   *  （html 内容不读不解析、不内嵌渲染——规避任意 html 执行面）；⌖ 定位文件本体照给
   *  （html 在扫描图里有节点）。索引条目来自 docLists 缓存（找得到就用，找不到按路径兜底）。 */
  function renderProtoReader(view: HTMLElement, target: { project: string; path: string }) {
    const proj = find(target.project);
    const entry = state.docLists.get(target.project)?.list.docs.find((d) => d.path === target.path);
    const title = entry?.title ?? target.path.split('/').at(-1)!.replace(/\.[^.]+$/, '');
    const box = el(doc, 'div', 'am-reader');
    box.dataset.role = 'proto-reader';
    const back = button('← 返回文档库', () => {
      state.docReader = null;
      renderDocsView();
    });
    back.classList.add('am-dback');
    box.append(back);
    box.append(el(doc, 'div', 'rh', title));
    const meta = el(doc, 'div', 'rm');
    meta.append(el(doc, 'span', 'am-pill type', PROTO_DOC_TYPE));
    meta.append(el(doc, 'span', 'am-dstat live', entry?.status ?? '生效'));
    meta.append(el(doc, 'span', '', '全局（不归属功能）'));
    if (proj) meta.append(el(doc, 'span', '', proj.name));
    box.append(meta);
    box.append(el(doc, 'div', 'am-note',
      '原型是 html 交互稿：鲸瞰工作台只登记它的位置（不改动这个文件），不在界面里直接打开渲染'
      + '——避免运行不受信任的页面内容。要看原型，请在文件管理器里找到这个文件，用浏览器打开：'));
    const full = proj ? `${proj.id.replace(/\\/g, '/')}/${target.path}` : target.path;
    const pathLine = el(doc, 'pre', 'am-dbody');
    pathLine.dataset.role = 'proto-path';
    pathLine.textContent = full;
    box.append(pathLine);
    box.append(section('历史'));
    box.append(el(doc, 'div', 'am-note',
      '原型文件不会产生历史版本：鲸瞰工作台只读保护文档目录，从不改写这里的文件——原型的版本管理在您自己的 git 或备份里。'));
    const acts = el(doc, 'div', 'am-acts');
    if (proj) acts.append(button('⌖ 定位这个文件', () => locateOnCanvas(proj.id, `file:${target.path}`)));
    box.append(acts);
    view.replaceChildren(box);
  }

  // ---- 验收条目结论（M3 R4，D32/D33）：矩阵 / 功能抽屉验收段 / 任务 covers 视图三处同源 ----
  // 结论五态由前端从 GET /api/checks 的记录现算（checks.ts 的纯函数，判定表与内核
  // archmapd::checks::derive_health 同一套口径），不新造第二套判定语义。

  /** 一条验收在某项目下的记录子流（checks 缓存未装载按空表——呈现为「还没跑」）。 */
  function acceptanceStreamOf(projectId: string, feature: string, aid: string): CheckRecord[] {
    return acceptanceRecords(state.checksLists.get(projectId)?.checks ?? [], feature, aid);
  }

  /** 该条目当前结论五态（`hasCheck` = 条目声明了体检命令）。 */
  function acceptanceStateOf(projectId: string, feature: string, aid: string, hasCheck: boolean): AcceptanceState {
    return acceptanceState(acceptanceStreamOf(projectId, feature, aid), hasCheck);
  }

  /** 结论胶囊（三处同款）：五态定稿词（§13.2 定稿表 #6）+ data-state 便于断言与样式分档。 */
  function accStatePill(state: AcceptanceState): HTMLElement {
    const pill = el(doc, 'span', `am-acc-state ${acceptanceTone(state)}`, ACCEPTANCE_STATE_LABELS[state]);
    pill.dataset.role = 'acc-state';
    pill.dataset.state = state;
    pill.title = {
      pass: '最近一次体检通过：这条验收现在的结论是绿的。',
      fail: '最近一次体检失败：修好后再跑一次；确实要放行就写理由签字（不改绿）。',
      none: '配置了体检命令，但还没有跑过——点「运行体检」跑第一次。',
      manual: '人工验收条目：没有配体检命令，靠人对着断言核对。',
      waived: '体检失败但有人签字放行（不改绿）——之后有改动会重新体检，复检通过才算绿。',
    }[state];
    return pill;
  }

  /** 五态图例（定稿表 #6 全列名 + 各态计数）：第一次打开也看得懂矩阵在看什么。 */
  function acceptanceLegend(states: AcceptanceState[]): HTMLElement {
    const legend = el(doc, 'div', 'am-acc-legend');
    legend.dataset.role = 'acc-legend';
    for (const key of ['pass', 'fail', 'none', 'manual', 'waived'] as const) {
      const n = states.filter((s) => s === key).length;
      legend.append(el(doc, 'span', `am-acc-state ${acceptanceTone(key)}`, `${ACCEPTANCE_STATE_LABELS[key]} ${n}`));
    }
    return legend;
  }

  /** 矩阵行点开的摘要：最近一次运行记录（时刻/结论/退出码/命令）+ 生效豁免签字（如有）。 */
  function accRunDetailNodes(projectId: string, feature: string, aid: string): Node[] {
    const records = acceptanceStreamOf(projectId, feature, aid);
    const nodes: Node[] = [];
    const last = lastRunRecord(records);
    const line = el(doc, 'div', 'am-note', last
      ? `最近一次运行：${runRecordSummary(last)}`
      : '还没有运行过这条验收的体检命令。');
    line.dataset.role = 'acc-last-run';
    nodes.push(line);
    const w = activeWaiver(records);
    if (w) {
      const wl = el(doc, 'div', 'am-note',
        `已豁免：${w.by} 于 ${w.at.replace('T', ' ').slice(0, 16)} 签字放行（理由：${w.reason}）。`);
      wl.dataset.role = 'acc-waiver';
      nodes.push(wl);
    }
    return nodes;
  }

  /** spec 阅读页（M3 R2，D22）：需求正文 + 验收条目与结论矩阵（M3 R4）+ 历史真态。specs 是
   *  引擎管理的协议文件、有写前快照（spec/update·delete 都进史）——历史入口按 §11.10 文档
   *  口径如实可用（与绑定目录文档的「无历史」空态不同）。 */
  async function renderSpecReader(view: HTMLElement, target: { project: string; path: string }) {
    const proj = find(target.project);
    const specId = target.path.slice('specs/'.length).replace(/\.md$/, '');
    const spec = (state.docLists.get(target.project)?.specs ?? []).find((s) => s.id === specId);
    if (!spec) {
      state.docReader = null;
      toast('这条需求不在列表里：可能已被删除或改号。', 'err');
      renderDocsView();
      return;
    }
    // 验收条目骨架要功能层最新值（采纳刚写完条目时 graph 缓存可能是旧的）。
    if (proj && proj.graph.features.length) {
      /* 已有功能层缓存：直接用（refreshGraphMeta 在采纳链路里已刷） */
    } else if (proj) {
      await refreshGraphMeta(proj);
    }
    if (state.page !== 'docs' || state.docReader?.path !== target.path) return;
    const box = el(doc, 'div', 'am-reader');
    const back = button('← 返回文档库', () => {
      state.docReader = null;
      renderDocsView();
    });
    back.classList.add('am-dback');
    box.append(back);
    box.append(el(doc, 'div', 'rh', spec.title || spec.id));
    const meta = el(doc, 'div', 'rm');
    const srcPill = el(doc, 'span', 'am-pill tone-info', '工作台档案里的需求');
    srcPill.title = '存在工作台档案里、由工作台管理：能挂验收条目、能被任务覆盖';
    meta.append(srcPill);
    if (spec.type) meta.append(el(doc, 'span', 'am-pill type', spec.type));
    meta.append(el(doc, 'span', spec.status === '生效' ? 'am-dstat live' : spec.status === '草稿' ? 'am-dstat draft' : 'am-dstat old', spec.status || '草稿'));
    meta.append(el(doc, 'span', '', spec.mounts.length
      ? `归属功能：${spec.mounts.map((m) => featureNameOf(m.startsWith('feature:') ? m.slice('feature:'.length) : m)).join('、')}`
      : '全局（不归属功能）'));
    if (spec.mtime > 0) {
      const d = new Date(spec.mtime * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      meta.append(el(doc, 'span', '', `修改：${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`));
    }
    if (proj) meta.append(el(doc, 'span', '', proj.name));
    box.append(meta);
    // 影响链横条卡（导航纲领取景②）占位槽：等视图连入文档树后再插（见 renderDocReader 同款注释）。
    const barSlot = el(doc, 'div');
    box.append(barSlot);
    // 需求正文同走 markdown 渲染（工作台档案里的需求本质也是 md 文本；F8 门面第一项）。
    const specBody = renderMarkdownBody(doc, spec.body, { docPath: target.path });
    specBody.classList.add('am-dbody');
    box.append(specBody);
    // 验收条目与结论矩阵（R2 骨架 → R4 结论层，D32/D33）：挂载功能上的条目逐条列出
    //（id / 断言正文 / 依据 / 是否可体检 + 结论五态胶囊），点行展开最近一次运行记录摘要。
    // 结论现算的记录源 = GET /api/checks（惰性装载）；覆盖互链的任务列表同轮装载。
    box.append(section('验收条目'));
    const mounted = [...new Set(spec.mounts
      .map((m) => (m.startsWith('feature:') ? m.slice('feature:'.length) : m))
      .filter((m) => !m.includes(':')))];
    const features = proj?.graph.features ?? [];
    if (proj?.mode === 'initialized') {
      await ensureChecksLists();
      await ensureTaskLists();
    }
    const entries = features
      .filter((f) => mounted.includes(f.id) && (f.acceptance?.length ?? 0) > 0)
      .flatMap((f) => (f.acceptance ?? []).map((a) => ({ feat: f, a })));
    if (!mounted.length) {
      box.append(el(doc, 'div', 'am-note', '这条需求还没有归属功能——采纳或编辑归属后，验收条目会列在这里。'));
    } else if (!entries.length) {
      box.append(el(doc, 'div', 'am-note', '归属的功能上还没有验收条目——验收标准确立后会列在这里。'));
    } else {
      const grid = el(doc, 'div', 'am-acc');
      grid.dataset.role = 'spec-acceptance';
      const states = entries.map(({ feat, a }) => acceptanceStateOf(target.project, feat.id, a.id, !!a.check?.trim()));
      grid.append(acceptanceLegend(states));
      // 缺口视图（P5 账本挂节点切片）：矩阵旁的三态 gap 图例 + 逐条缺口胶囊——
      // 与功能抽屉验收段同源（gap.ts 现算），功能级 stale 从 GET /api/checks 推导取。
      const gapRowsAll: GapRow[] = [];
      const staleIds = new Set((state.checksLists.get(target.project)?.features ?? []).filter((x) => x.state === 'stale').map((x) => x.feature));
      for (const { feat, a } of entries) {
        const records = acceptanceStreamOf(target.project, feat.id, a.id);
        gapRowsAll.push({
          a,
          state: acceptanceState(records, !!a.check?.trim()),
          gap: acceptanceGapOf(records, !!a.check?.trim(), staleIds.has(feat.id)),
        });
      }
      grid.append(gapLegend(gapRowsAll));
      entries.forEach(({ feat, a }, i) => {
        const row = el(doc, 'div', 'am-acc-row clickable');
        row.dataset.role = 'acc-row';
        row.dataset.aid = `${feat.id}:${a.id}`;
        row.title = '点击查看这条验收最近一次运行记录';
        row.append(el(doc, 'span', 'am-acc-id', `${feat.id} · ${a.id}`));
        row.append(el(doc, 'span', 'am-acc-text', a.text));
        row.append(el(doc, 'span', 'am-acc-src', `依据：${a.source.includes('#') ? a.source.slice(a.source.indexOf('#') + 1) : a.source}`));
        row.append(el(doc, 'span', a.check ? 'am-acc-check' : 'am-acc-check manual', a.check ? `可体检：${a.check}` : '人工验收'));
        const foot = el(doc, 'div', 'am-acc-foot');
        foot.append(accStatePill(states[i]!));
        const gap = gapRowsAll[i]?.gap ?? null;
        if (gap) foot.append(gapPill(gap));
        row.append(foot);
        const detail = el(doc, 'div', 'am-acc-detail');
        detail.dataset.role = 'acc-detail';
        detail.append(...accRunDetailNodes(target.project, feat.id, a.id));
        // 覆盖互链（PLAN R4「任务卡↔条目互链」的回链）：这条验收被哪些任务 covers。
        if (proj) {
          const key = `${feat.id}:${a.id}`;
          const covering = (state.taskLists.get(proj.id) ?? []).filter((t) => (t.covers ?? []).includes(key));
          for (const t of covering) {
            const tr = el(doc, 'div', 'am-row click');
            tr.dataset.role = 'acc-cover-task';
            tr.append(
              el(doc, 'span', '', `覆盖任务：${t.title || t.id}`),
              el(doc, 'span', 'sub', t.stage),
            );
            tr.addEventListener('click', (ev) => {
              ev.stopPropagation();
              setPage('tasks');
              openTaskDrawer(proj, t);
            });
            detail.append(tr);
          }
        }
        row.append(detail);
        row.addEventListener('click', () => row.classList.toggle('open'));
        grid.append(row);
      });
      box.append(grid);
      box.append(el(doc, 'div', 'am-note',
        '逐条结论矩阵：每行右侧是这条验收现在的结论（通过 / 失败 / 还没跑 / 人工验收 / 已豁免），'
        + '点行看它最近一次运行记录；绿了才算过，写理由放行不改绿。缺口标签说的是证据覆盖——'
        + '有声明无证据 / 有证据未复跑 / 红灯未豁免，人工验收与已豁免不算缺口。'));
    }
    // 历史真态（specs 有写前快照）：复用既有历史段组件，按文件路径取批次。
    if (proj) {
      const histNodes: Node[] = [];
      historySection(proj, `.archmap/specs/${specId}.md`, histNodes, '这条需求还没有历史版本：被采纳链路或编辑改动过，快照会留在这里。');
      box.append(...histNodes);
      const acts = el(doc, 'div', 'am-acts');
      for (const m of mounted) {
        acts.append(button(`⌖ 在画布上定位 ${featureNameOf(m)}`, () => locateOnCanvas(proj.id, `feature:${m}`)));
      }
      box.append(acts);
    }
    // 右栏降级纯目录（导航纲领切片）：h2/h3 纯文字缩进列表 + 锚点跳转；无标题短正文维持单栏。
    const toc = buildToc(specBody);
    if (toc) {
      const grid = el(doc, 'div', 'am-readgrid');
      grid.append(box, toc);
      view.replaceChildren(grid);
    } else {
      view.replaceChildren(box);
    }
    // 视图已连入文档树：现在插影响链卡（异步绘出时 isConnected/宽度测量才成立）。
    if (proj) barSlot.replaceWith(mgBar(proj, { kind: 'spec', id: specId }));
  }

  // ---- 坑库页（M2 第 3 轮，PLAN M2-R5）：三态筛选 + 归属位置/来源/验证次数 + 详情 + 画布互跳 ----
  // 数据来自 GET /api/pits（契约 §pit）；写回走 pit/update·delete（与内核同一套写纪律）。
  // 画布联动：功能卡归属坑角标（详细模式）、文件/模块抽屉「归属的坑」段（未修红色置顶）、⌖ 互跳。

  function activePitRows(): { p: ProjectView; pit: PitItem }[] {
    return activeProjects().flatMap((p) => (state.pitLists.get(p.id) ?? []).map((pit) => ({ p, pit })));
  }

  /** 惰性加载（每项目一次）；写操作后调 refreshPitLists 强制重读。装载完成后也会预载（画布角标用）。 */
  async function ensurePitLists() {
    const targets = state.projects.filter((p) => p.mode === 'initialized' && !state.pitLists.has(p.id));
    state.pitListsLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        const r = await api.listPits(p.id);
        state.pitLists.set(p.id, r.pits.map((t) => pitOf(t)));
      } catch (e) {
        toast(`读取「${p.name}」的坑列表失败：${describeError(e)}`, 'err');
        state.pitLists.set(p.id, []);
      }
    }));
    state.pitListsLoading = false;
  }

  /** 写操作后的重读：只刷目标项目；落在用户动作链路里（点抽屉按钮），重读后若停在画布页
   *  补一次渲染让角标跟上。坑库页自身的重渲由调用方按 state.page 处理。 */
  async function refreshPitLists(projectId: string): Promise<PitItem[]> {
    const pits = await reloadPitLists(projectId);
    if (state.page === 'canvas') renderCanvas();
    return pits;
  }

  /** 重读单项目的坑列表（失败 toast 兜底为空表，不打断主流程）。 */
  async function reloadPitLists(projectId: string): Promise<PitItem[]> {
    try {
      const r = await api.listPits(projectId);
      const pits = r.pits.map((t) => pitOf(t));
      state.pitLists.set(projectId, pits);
      return pits;
    } catch (e) {
      toast(`读取坑列表失败：${describeError(e)}`, 'err');
      return state.pitLists.get(projectId) ?? [];
    }
  }

  /** 画布角标数据：单项目的 feature id → {total, unfixed}（详细模式或坑图层可见）。
   *  按项目取（feature id 只在项目内唯一）——多项目激活时不串项目。 */
  function pitCountsForCanvas(projectId: string): Map<string, { total: number; unfixed: number }> {
    return pitCountsByFeature(state.pitLists.get(projectId) ?? []);
  }

  // ---- 功能体检（M2 第 5 轮，PLAN §11.9）：GET /api/checks 装载 + 画布徽标 + 抽屉体检段 ----
  // 只读项目端点返回空表（features 全空 = 无健康数据 = 无徽标），照装不报错。

  /** 惰性加载（每项目一次）；体检运行后调 refreshChecksLists 强制重读。装载完成预载（画布徽标用）。 */
  async function ensureChecksLists() {
    const targets = state.projects.filter((p) => !state.checksLists.has(p.id));
    state.checksLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        state.checksLists.set(p.id, await api.listChecks(p.id));
      } catch {
        state.checksLists.set(p.id, emptyChecks(p.id));
      }
    }));
    state.checksLoading = false;
  }

  /** 重读单项目的体检数据（失败兜底为空表，不打断主流程；落在用户动作链路里补画布重渲）。 */
  async function refreshChecksLists(projectId: string): Promise<ChecksResult> {
    try {
      const r = await api.listChecks(projectId);
      state.checksLists.set(projectId, r);
      return r;
    } catch {
      const fallback = emptyChecks(projectId);
      state.checksLists.set(projectId, fallback);
      return fallback;
    }
  }

  function emptyChecks(project: string): ChecksResult {
    return { project, total: 0, checks: [], features: [] };
  }

  /** 画布健康徽标数据：单项目的 feature id → {state, last_ok, waiver, conflict}（GET /api/checks
   *  的 features[]；M3 R1a 起带豁免签字摘要——徽标第四态的悬停整句要它，D33 可见面；M3 R5b
   *  起带冲突预警摘要——功能卡黄条角标要它，D27）。 */
  function healthsForCanvas(projectId: string): Map<string, { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance: string | null }; conflict?: { docs: string[]; base_at: string } }> {
    const out = new Map<string, { state: string; last_ok: boolean | null; waiver?: { at: string; by: string; reason: string; acceptance: string | null }; conflict?: { docs: string[]; base_at: string } }>();
    for (const f of state.checksLists.get(projectId)?.features ?? []) {
      out.set(f.feature, {
        state: f.state,
        last_ok: f.last_ok,
        ...(f.waiver ? { waiver: f.waiver } : {}),
        ...(f.conflict ? { conflict: f.conflict } : {}),
      });
    }
    return out;
  }

  /** 画布缺口角标数据（P5 账本挂节点切片）：单项目的 feature id → 两态缺口（gap.ts 现算——
   *  无覆盖灰点 / 有红灯未豁免红点；有条目且无开着的红灯不出角标）。数据源 = graph 缓存的
   *  acceptance 条目 + checks 缓存的记录子流，与功能抽屉验收段同源。 */
  function gapsForCanvas(projectId: string, g: Graph): Map<string, { covered: boolean; red: boolean }> {
    return gapBadgesByFeature(g.features, state.checksLists.get(projectId)?.checks ?? []);
  }

  /** 活动热度缓存（0.2.0 P4「画布活动热度」）：featureHeat 聚合一次现算——events 缓存或功能
   *  清单换引用（事件重读/图重扫）即失效重算，不每次渲染全量扫事件。 */
  const heatCache = new Map<string, { ev: ArchEvent[]; feats: Feature[]; map: Map<string, FeatureHeat> }>();

  /** 画布活动热度数据：单项目的 feature id → 窗口内事件聚合（heat.ts 现算——「最近被动过」
   *  看事实不看意图：事件 refs 命中该功能/其挂载文件才算）。只读项目没有事件缓存 → 空结果
   *  （无事件不显示，不报错）。 */
  function heatsForCanvas(projectId: string): Map<string, FeatureHeat> {
    const p = find(projectId);
    const evs = state.events.get(projectId) ?? [];
    const feats = p?.graph.features ?? [];
    const hit = heatCache.get(projectId);
    if (hit && hit.ev === evs && hit.feats === feats) return hit.map;
    const map = featureHeat(evs, feats, Date.now());
    heatCache.set(projectId, { ev: evs, feats, map });
    return map;
  }

  // ---- 防重复明示（0.2.0 P4，需求正典 F12）：收件箱候选卡与任务详情面板两处黄条 ----
  // 按候选/表单当前关联的功能，从任务库与需求库缓存现算「该功能已有任务/需求」；条目名可点
  // （键盘可及），点开既有详情导航（任务详情抽屉 / 需求阅读页）；无重复不出黄条。

  /** 黄条里的条目名点击导航（复用既有详情导航：任务→任务详情抽屉、需求→需求阅读页）。 */
  function dupGoItem(p: ProjectView, kind: string, id: string): void {
    if (kind === 'task') {
      const t = (state.taskLists.get(p.id) ?? []).find((x) => x.id === id);
      if (!t) {
        toast('这条任务已经不在任务库里了。', 'err');
        return;
      }
      if (state.page !== 'tasks') setPage('tasks');
      openTaskDrawer(p, t);
      return;
    }
    state.docReader = { project: p.id, path: `specs/${id}.md` };
    if (state.page !== 'docs') setPage('docs');
    else renderDocsView();
  }

  /** 一组功能的黄条 DOM（每个功能一条；无重复的功能不出条，全无则空数组）。 */
  function dupWarnNodes(p: ProjectView, featureIds: string[], excludeTaskId?: string): HTMLElement[] {
    const feats = featureIds
      .map((id) => ({ id, name: p.graph.features.find((f) => f.id === id)?.name ?? id }));
    return dupWarns(feats, state.taskLists.get(p.id) ?? [], state.docLists.get(p.id)?.specs ?? [], excludeTaskId)
      .map((w: DupWarn) => {
        const bar = el(doc, 'div', 'am-dupwarn');
        bar.dataset.role = 'dup-warn';
        bar.dataset.feature = w.feature;
        const phrases = dupPhrases(w);
        // 整句与纯函数 dupWarnText 逐字一致（「注意：功能「X」已有…，点名字查看」）——
        // 名字做成可点按钮（键盘可及），连词与前后缀是纯文本。
        bar.append(doc.createTextNode(`注意：功能「${w.name}」已有`));
        phrases.forEach((ph, i) => {
          if (i > 0) bar.append(doc.createTextNode(i === phrases.length - 1 ? '和' : '、'));
          const b = el(doc, 'button', 'am-dupitem', ph.text);
          b.type = 'button';
          b.dataset.role = 'dup-item';
          b.dataset.dupKind = ph.item.kind;
          b.dataset.dupId = ph.item.id;
          b.title = ph.item.note;
          b.addEventListener('click', () => dupGoItem(p, ph.item.kind, ph.item.id));
          bar.append(b);
        });
        bar.append(doc.createTextNode('，点名字查看'));
        return bar;
      });
  }

  // ---- 版本管理（M2 第 5 轮·后半，PLAN §11.10）：详情面板「历史」段 + 时间线回收站 + 未提交提示 ----
  // 数据来自 GET /api/history(/item)；恢复走 POST /api/history/restore（显式写，确认弹窗如实
  // 说明恢复粒度=文件版本）。只读项目无历史（端点空表 200）——段内如实说明。

  /** 重读单项目的批次列表（失败 toast 兜底为空表，不打断主流程）。
   *  开段即重读的调用方：时间线页进场、详情面板「历史」段（M3 R5a 起——回放选择器会
   *  预载缓存，开段重读保证抽屉看到最新批次）。 */
  async function reloadHistoryLists(projectId: string): Promise<HistoryResult> {
    try {
      const r = await api.listHistory(projectId);
      state.historyLists.set(projectId, r);
      return r;
    } catch {
      const fallback: HistoryResult = { project: projectId, total: 0, batches: [] };
      state.historyLists.set(projectId, fallback);
      return fallback;
    }
  }

  /** 恢复真链路（D18）：确认弹窗 → POST /api/history/restore → 全库列表与徽标重读。
   *  `paths` 缺省 = 批次内全部；`granularityNote` 在弹窗里如实说明恢复粒度（文件版本）。 */
  async function restoreHistory(p: ProjectView, id: string, label: string, paths?: string[], granularityNote?: string) {
    const ok = await confirmDialog(doc, ui.root, {
      title: '恢复这一版',
      message: [
        el(doc, 'p', 'am-dlg-p', `把「${label}」恢复到这一版？`),
        el(doc, 'p', 'am-dlg-p', granularityNote
          ?? '项目档案是按文件存版本的：恢复会把整份文件回到该时刻，其他地方在同一文件里的改动会一并回退。'),
        el(doc, 'p', 'am-dlg-p', '恢复之前，现在的内容会先自动留一份底（以防恢复错了想撤回）。'),
      ],
      confirmText: '恢复',
    });
    if (!ok) return;
    try {
      if (paths && paths.length === 1) await api.restoreHistory(p.id, id, paths[0]);
      else await api.restoreHistory(p.id, id);
      toast(`已恢复「${label}」`);
      await reloadHistoryLists(p.id);
      // 恢复可能回退任何档案对象：任务/坑/记忆/功能列表与画布徽标全部跟上；未提交数也变了。
      await refreshProject(p.id);
      await Promise.all([refreshTaskLists(p.id), refreshPitLists(p.id)]);
      void refreshMemoryLists(p.id);
      void refreshChecksLists(p.id);
      void refreshInboxData();
      void refreshEvents();
      if (state.page === 'timeline') void renderTimelineView();
      if (state.page === 'tasks') void renderTasksView();
      if (state.page === 'pits') void renderPitsView();
      renderAll();
    } catch (e) {
      toast(`恢复失败：${describeError(e)}`, 'err');
    }
  }

  /** 详情面板「历史」段（功能/任务抽屉与文档阅读页共用）：版本列表（新→旧）→ 展开单版 =
   *  与当前的行级 diff + 「恢复这一版」。`emptyNote` 供文档页给只读保护口径的如实空态。
   *  段体异步填充（列表惰性取回后重挂）。 */
  function historySection(p: ProjectView, relPath: string, nodes: Node[], emptyNote?: string) {
    nodes.push(section('历史'));
    const box = el(doc, 'div', 'am-hist');
    box.dataset.role = 'history-section';
    box.dataset.histpath = relPath;
    nodes.push(box);
    void (async () => {
      // 开段即重读（同时间线页口径）：历史可能刚被别处改动——UI 写链路之外还有命令行/技能
      // 直写（M3 R5a 起回放选择器也会预载缓存，开段重读保证抽屉里看到的是最新批次）。
      await reloadHistoryLists(p.id);
      const hist = state.historyLists.get(p.id);
      const batches = hist ? batchesFor(hist.batches, relPath) : [];
      if (!batches.length) {
        box.append(el(doc, 'div', 'am-note', emptyNote
          ?? '这个对象还没有可回看的历史版本——改动项目档案后会自动留底。'));
        return;
      }
      for (const b of batches) {
        box.append(historyBatchRow(p, b, relPath));
      }
      box.append(el(doc, 'div', 'am-note',
        '每一版是改动前自动留下的底；「恢复这一版」会把文件回到该时刻，恢复前会再自动留一份现在的底。'));
    })();
  }

  /** 单个批次的行：时刻 + 操作白话名 + 展开后的 diff / 恢复按钮。 */
  function historyBatchRow(p: ProjectView, batch: HistoryBatch, relPath: string): HTMLElement {
    const det = el(doc, 'details', 'am-hist-batch');
    det.dataset.histbatch = batch.id;
    const sum = el(doc, 'summary', '');
    sum.append(
      el(doc, 'span', 'am-hist-clock', batchClock(batch.at)),
      el(doc, 'span', 'am-hist-op', opLabel(batch.op)),
    );
    det.append(sum);
    const body = el(doc, 'div', 'am-hist-body');
    det.append(body);
    det.addEventListener('toggle', () => {
      if (!det.open || body.dataset.loaded === '1') return;
      body.dataset.loaded = '1';
      void (async () => {
        try {
          const item = await api.readHistoryItem(p.id, batch.id, relPath);
          body.append(historyDiffView(p, item));
        } catch (e) {
          body.append(el(doc, 'div', 'am-note', `读不到这一版的内容：${describeError(e)}`));
        }
      })();
    });
    return det;
  }

  /** 展开的单版视图：与当前的差异（+N −N）+ 行级 diff + 「恢复这一版」。 */
  function historyDiffView(p: ProjectView, item: HistoryItem): HTMLElement {
    const wrap = el(doc, 'div', 'am-hist-diff');
    const current = item.current;
    if (current === null) {
      wrap.append(el(doc, 'div', 'am-note', '这个文件现在已不存在（已删除）——恢复会把整份文件找回来。'));
    } else {
      const stat = diffStat(item.content, current);
      const head = el(doc, 'div', 'am-hist-stat');
      if (stat.added === 0 && stat.removed === 0) {
        head.append(el(doc, 'span', '', '和当前没有差异（内容一致）。'));
      } else {
        head.append(el(doc, 'span', '', '与当前差异：'));
        head.append(el(doc, 'span', 'am-dstat-add', `+${stat.added}`));
        head.append(el(doc, 'span', 'am-dstat-del', `−${stat.removed}`));
      }
      wrap.append(head);
    }
    const rows = diffRows(item.content, current ?? '').rows;
    const pre = el(doc, 'div', 'am-diff');
    if (!rows.length) {
      pre.append(el(doc, 'div', 'am-note', '（空内容）'));
    }
    let shown = 0;
    for (const r of rows) {
      if (r.t === 'same') continue; // diff 视图只显示增删行（避免长文件刷屏）
      if (shown >= 120) {
        pre.append(el(doc, 'div', 'am-diff-note', '…差异太多，只显示前 120 行。'));
        break;
      }
      const line = el(doc, 'div', `am-diff-${r.t}`);
      line.textContent = `${r.t === 'add' ? '+' : '−'} ${r.s}`;
      pre.append(line);
      shown++;
    }
    if (!shown && current !== null) pre.append(el(doc, 'div', 'am-diff-note', '两版内容一致，没有增删行。'));
    wrap.append(pre);
    if (p.mode === 'initialized') {
      const acts = el(doc, 'div', 'am-acts');
      const btn = button('恢复这一版', () => void restoreHistory(
        p, item.id, fileLabel(item.path), [item.path],
        '项目档案是按文件存版本的：恢复会把整份文件回到该时刻，其他地方在同一文件里的改动会一并回退。',
      ));
      btn.dataset.role = 'history-restore';
      acts.append(btn);
      wrap.append(acts);
    }
    return wrap;
  }

  /** 状态条「有 N 项未提交」提示（D20）：合计激活项目的 graph.uncommitted；全 null 或 0 隐藏。 */
  function syncUncommitted() {
    const n = sumUncommitted(activeProjects().map((p) => p.graph.uncommitted));
    const chip = ui.uncommitted;
    if (n === null || n <= 0) {
      chip.hidden = true;
      return;
    }
    chip.hidden = false;
    chip.textContent = `有 ${n} 项未提交`;
    chip.title = '项目内未提交的改动总数（含打开项目前已有的改动，不全是本工具写入）；本工具不会自动执行提交。';
  }

  /** 写操作后的未提交数刷新（只读 graph meta 更新提示与徽标数据，不额外重排画布——调用方
   *  自身的 renderAll 已覆盖渲染）。读档案失败静默（提示条保持旧值即可）。 */
  async function refreshGraphMeta(p: ProjectView): Promise<void> {
    try {
      const g = await api.graph(p.id);
      const view = find(p.id);
      if (view) view.graph = g;
      syncUncommitted();
    } catch { /* 静默：提示条保持旧值 */ }
  }

  async function renderPitsView() {
    const view = ui.pitsView;
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '坑库'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    await ensurePitLists();
    if (state.page !== 'pits') return; // 加载期间用户已切走
    const rows = activePitRows();
    const all = rows.map((r) => r.pit);
    const f = state.pitFilter;
    const shown = filterPits(all, f);
    const counts = pitStateCounts(all);
    const head = el(doc, 'div', 'am-ph', '坑库');
    const openNote = `未修 ${counts['未修']} · 已绕过 ${counts['已绕过']} · 已修 ${counts['已修']}`;
    const solutionMode = f.mode === 'solution';
    const solved = solvedPits(all);
    const desc = el(
      doc, 'div', 'am-pd',
      `坑 = 项目里踩过的问题与绕过/修复办法；每条记着现象、怎么绕过或修好、在哪里验证过。`
        + `共 ${rows.length} 条（${openNote}）`
        + `${state.active.length > 1 ? ` · 显示 ${state.active.map((id) => find(id)?.name ?? id).join('、')}` : ''}`
        + (solutionMode ? ` · 正在按解法找：只列已绕过或已修好的坑，按归属聚在一起` : ''),
    );
    // 左分类栏：全部 + 找解法（D29）+ 三态 + 归属位置 + 来源（带计数）；解法模式下三态/来源让位
    // （模式已限定状态、来源与解法无关），归属位置保留 = 聚类筛选。
    const cat = el(doc, 'div', 'am-dcat');
    const catBtn = (label: string, count: number, on: boolean, pick: () => void, role?: string) => {
      const b = el(doc, 'button', `am-dcatbtn${on ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      if (role) b.dataset.role = role;
      const lb = el(doc, 'span', 'lb', label);
      const em = el(doc, 'em', '', String(count));
      b.append(lb, em);
      b.addEventListener('click', pick);
      return b;
    };
    cat.append(catBtn('全部坑', all.length, !solutionMode && !f.state && !f.mount && f.src === null, () => {
      state.pitFilter = { ...INITIAL_PIT_FILTER, q: f.q };
      renderPitsView();
    }));
    cat.append(catBtn('找解法', solved.length, solutionMode, () => {
      state.pitFilter = { ...INITIAL_PIT_FILTER, mode: 'solution' };
      renderPitsView();
    }, 'pit-solution-toggle'));
    if (!solutionMode) {
      cat.append(el(doc, 'div', 'grp', '按状态'));
      for (const s of PIT_STATES) {
        const b = catBtn(s, counts[s], f.state === s, () => {
          state.pitFilter = { ...f, state: f.state === s ? null : s };
          renderPitsView();
        });
        if (s === '未修') b.classList.add('hot');
        cat.append(b);
      }
    }
    cat.append(el(doc, 'div', 'grp', '按归属位置'));
    for (const m of pitMounts(all)) {
      cat.append(catBtn(mountLabel(m.value, featureNameOf), m.count, f.mount === m.value, () => {
        state.pitFilter = { ...f, mount: f.mount === m.value ? null : m.value };
        renderPitsView();
      }));
    }
    if (!solutionMode) {
      cat.append(el(doc, 'div', 'grp', '按来源'));
      for (const s of pitSources(all)) {
        cat.append(catBtn(s.label, s.count, f.src === s.value, () => {
          state.pitFilter = { ...f, src: f.src === s.value ? null : s.value };
          renderPitsView();
        }));
      }
    }
    // 顶部筛选栏：搜索 + 计数 + 可清除标签 + 记一条坑（D29 ②同类解法提示的落点之一）。
    const bar = el(doc, 'div', 'am-dbar');
    const q = el(doc, 'input', 'am-dq') as HTMLInputElement;
    q.type = 'search';
    // 占位随模式切换（§13.2 定稿表 #9：解法检索占位「搜已有坑的绕过/修复办法」）。
    q.placeholder = solutionMode ? '搜已有坑的绕过/修复办法' : '搜索坑名/现象/方案/证据…';
    q.value = f.q;
    let qTimer = 0;
    q.addEventListener('input', () => {
      doc.defaultView?.clearTimeout(qTimer);
      qTimer = doc.defaultView?.setTimeout(() => {
        state.pitFilter = { ...state.pitFilter, q: q.value };
        renderPitsView();
        // 重渲染后焦点回搜索框（输入不中断）。
        (ui.pitsView.querySelector('.am-dq') as HTMLInputElement | null)?.focus();
      }, 160) ?? 0;
    });
    bar.append(q);
    const addBtn = button('记一条坑', () => void addPitDialog());
    addBtn.dataset.role = 'pit-create';
    bar.append(addBtn);
    bar.append(el(doc, 'span', 'am-dcount', `结果 ${shown.length} 条`));
    const chipsWrap = el(doc, 'span', 'am-dchips');
    for (const chip of pitFilterChips(f, featureNameOf)) {
      const b = el(doc, 'button', 'am-chipf', chip.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        const cur = state.pitFilter;
        if (chip.kind === 'solution') state.pitFilter = { ...INITIAL_PIT_FILTER, q: cur.q };
        else if (chip.kind === 'state') state.pitFilter = { ...cur, state: null };
        else if (chip.kind === 'mount') state.pitFilter = { ...cur, mount: null };
        else if (chip.kind === 'src') state.pitFilter = { ...cur, src: null };
        else state.pitFilter = { ...cur, q: '' };
        renderPitsView();
      });
      chipsWrap.append(b);
    }
    if (pitFilterChips(f, featureNameOf).length) bar.append(chipsWrap);
    // 列表 / 空态。
    const listEl = el(doc, 'div', 'am-dlist');
    if (!all.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      empty.append(
        el(doc, 'p', '', '这个项目还没有记录过坑。'),
        el(doc, 'p', 'am-sub', '踩到问题并绕过/修复后，在这里记一条：现象是什么、怎么绕过或修好、下次怎么提前发现。'),
      );
      const addEmpty = button('记一条坑', () => void addPitDialog());
      addEmpty.dataset.role = 'pit-create';
      empty.append(addEmpty);
      listEl.append(empty);
    } else if (solutionMode && !solved.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      empty.append(
        el(doc, 'p', '', '还没有能当解法用的坑。'),
        el(doc, 'p', 'am-sub', '解法 = 已绕过或已修好的坑里写下的「怎么绕开/怎么修」。把踩过的坑记下来并标注状态，下次就能直接搜到。'),
      );
      listEl.append(empty);
    } else if (!shown.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      empty.append(el(doc, 'p', '', solutionMode ? '没有找到这样的解法。' : '没有匹配的坑。'));
      empty.append(button('清除筛选', () => {
        state.pitFilter = { ...INITIAL_PIT_FILTER, mode: solutionMode ? 'solution' : 'all' };
        renderPitsView();
      }));
      listEl.append(empty);
    } else if (solutionMode) {
      // D29 ① 归属聚类呈现：同功能/同模块的坑聚合在一组，组内行带解法摘要。
      for (const g of groupPitsByMount(shown)) {
        const grp = el(doc, 'div', 'am-solgroup');
        grp.dataset.role = 'sol-group';
        grp.dataset.mount = g.mount;
        grp.append(el(doc, 'div', 'am-solgh', `${mountLabel(g.mount, featureNameOf)} · ${g.pits.length} 条`));
        for (const hit of g.pits) {
          const proj = rows.find((r) => r.pit.id === hit.id)?.p;
          const item = el(doc, 'button', 'am-krow am-pitrow am-solrow');
          item.type = 'button';
          item.dataset.pit = hit.id;
          const ttl = el(doc, 'div', 't');
          if (proj && state.active.length > 1) ttl.append(projDot(proj));
          ttl.append(doc.createTextNode(hit.title || hit.id));
          item.append(ttl);
          item.append(el(doc, 'span', `am-pstat ${hit.state === '已修' ? 'ok' : 'warn'}`, hit.state));
          item.append(el(doc, 'span', 'am-pithow', hit.how));
          item.append(el(doc, 'span', 'am-pitverify', `验证 ${hit.verify} 次`));
          item.addEventListener('click', () => {
            if (proj) openPitDrawer(proj, hit);
          });
          grp.append(item);
        }
        listEl.append(grp);
      }
    } else {
      for (const hit of shown) {
        const rowInfo = rows.find((r) => r.pit.id === hit.id && r.pit.title === hit.title);
        const item = el(doc, 'button', `am-krow am-pitrow${hit.state === '未修' ? ' unfixed' : ''}`);
        item.type = 'button';
        item.dataset.pit = hit.id;
        const ttl = el(doc, 'div', 't');
        if (rowInfo && state.active.length > 1) ttl.append(projDot(rowInfo.p));
        ttl.append(doc.createTextNode(hit.title || hit.id));
        item.append(ttl);
        item.append(el(doc, 'span', `am-pstat ${hit.state === '已修' ? 'ok' : hit.state === '未修' ? 'err' : 'warn'}`, hit.state));
        item.append(el(doc, 'span', 'am-pill type', hit.life));
        const mounts = hit.mounts.length
          ? hit.mounts.map((m) => mountLabel(mountBucket(m), featureNameOf)).join('、')
          : '未指位置';
        item.append(el(doc, 'span', 'am-docmount', mounts));
        item.append(el(doc, 'span', 'am-pitsrc', hit.src.trim() || '未记来源'));
        item.append(el(doc, 'span', 'am-pitverify', `验证 ${hit.verify} 次`));
        item.addEventListener('click', () => {
          const proj = rows.find((r) => r.pit.id === hit.id)?.p;
          if (proj) openPitDrawer(proj, hit);
        });
        listEl.append(item);
      }
    }
    const main = el(doc, 'div', 'am-dmain');
    main.append(bar, listEl);
    const wrap = el(doc, 'div', 'am-docwrap');
    wrap.append(cat, main);
    view.replaceChildren(head, desc, wrap);
  }

  /** 坑详情抽屉：三态快捷改（点选写回 state）/ 记一次验证（verify+1，均走 pit/update 真链路）/
   *  现象（why）/ 绕过方案或解法（how，按状态取名）/ 来源证据（src + 验证次数 + 正文）
   *  + 归属位置（⌖ 跳画布）+ 删除。 */
  function openPitDrawer(p: ProjectView, pit: PitItem) {
    let busy = false;
    const apply = async (patch: { state?: string; verify?: number }) => {
      if (busy) return;
      busy = true;
      try {
        await api.updatePit(p.id, pit.id, patch);
      void refreshGraphMeta(p);
        const pits = await refreshPitLists(p.id);
        void refreshInboxData(); // 状态/验证变化影响 pitverify 候选，徽标实时跟上
        const next = pits.find((x) => x.id === pit.id);
        toast(patch.state
          ? `「${pit.title}」状态改为「${patch.state}」`
          : `已给「${pit.title}」记一次验证（第 ${patch.verify} 次）`);
        if (state.page === 'pits') void renderPitsView();
        if (next) openPitDrawer(p, next);
        else closeDrawer();
      } catch (e) {
        toast(`更新坑失败：${describeError(e)}`, 'err');
      } finally {
        busy = false;
      }
    };
    const t = pitOf(pit);
    const nodes: Node[] = [];
    // 影响链横条卡（0.1.1 P2：坑也是图节点——踩坑文件 + 当时任务 + 关联功能；与任务/功能抽屉
    // 同一张 mgBar，区域图内点节点再展开）。先看这条坑在项目里的位置，再读现象与解法。
    nodes.push(mgBar(p, { kind: 'pit', id: t.id }, {
      sub: '这条坑挂着的功能与文件（踩坑位置），以及作用范围碰到它的任务（当时任务）。',
    }));
    nodes.push(section('坑'), row('项目', p.name), row('编号', t.id));
    if (p.mode !== 'initialized') nodes.push(el(doc, 'div', 'am-warn', '只读项目没有坑库，改动不可用。'));
    // 状态 · 三态（未修/已绕过/已修）：点选写回（任务分诊同款交互；白名单校验在内核写端点）。
    nodes.push(section('状态 · 三态'));
    const stateWrap = el(doc, 'div', 'am-steps');
    for (const s of PIT_STATES) {
      const b = el(doc, 'button', `am-step${t.state === s ? ' on' : ''}`, s);
      b.type = 'button';
      b.dataset.pstate = s;
      b.disabled = p.mode !== 'initialized';
      b.addEventListener('click', () => void apply({ state: s }));
      stateWrap.append(b);
    }
    nodes.push(stateWrap);
    // 现象。
    nodes.push(section('现象'));
    nodes.push(el(doc, 'div', 'am-note', t.why || '（未记现象——下次补上：当时出了什么问题。）'));
    // 绕过方案 / 解法（按状态取名：已修 = 解法，已绕过 = 绕过方案，未修 = 初步思路）。
    nodes.push(section(t.state === '已修' ? '解法' : t.state === '已绕过' ? '绕过方案' : '初步思路'));
    nodes.push(el(doc, 'div', 'am-note', t.how || '（还没有方案。）'));
    // 归属位置（⌖ 跳画布；与画布抽屉互跳的另一半）。
    nodes.push(section('归属位置'));
    if (!t.mounts.length) {
      nodes.push(el(doc, 'div', 'am-note', '还没挂到具体位置。'));
    }
    for (const m of t.mounts) {
      const key = mountBucket(m);
      const r = el(doc, 'div', 'am-row click');
      r.append(el(doc, 'span', '', mountLabel(key, featureNameOf)));
      r.append(el(doc, 'span', 'sub', '定位'));
      r.addEventListener('click', () => locateOnCanvas(p.id, key));
      nodes.push(r);
    }
    // 来源证据：来源一句话 + 可信度 + 验证次数 + 验证命令 + 正文（证据与经过）。
    nodes.push(section('来源证据'));
    const meta = el(doc, 'div', 'am-note', `${t.src.trim() || '未记来源'} · 可信度 ${t.life} · 验证 ${t.verify} 次`);
    nodes.push(meta);
    if (t.vcmd) {
      const code = el(doc, 'code', 'am-pitcmd', t.vcmd);
      code.title = '这条坑的验证命令（记录用，本工具不代跑）';
      nodes.push(code);
    }
    // 坑正文 markdown 全渲染（F8 门面第一项）：与文档正文同一清洗链路；坑条目不带文件
    // 路径，图片无基址可解析——失败走占位（不崩）。
    const pitBody = renderMarkdownBody(doc, t.body);
    pitBody.classList.add('am-pitbody');
    nodes.push(pitBody);
    // 操作区：记一次验证 / ⌖ 画布定位 / 删除。
    const acts = el(doc, 'div', 'am-acts');
    if (t.mounts.length) {
      acts.append(button('⌖ 在画布上定位', () => {
        locateOnCanvas(p.id, mountBucket(t.mounts[0]));
      }));
    }
    if (p.mode === 'initialized') {
      acts.append(button(`记一次验证（第 ${t.verify + 1} 次）`, () => void apply({ verify: t.verify + 1 })));
      const del = button('删除坑', () => void removePit(p, t));
      del.dataset.role = 'pit-delete';
      acts.append(del);
    }
    nodes.push(acts);
    openDrawer(t.title || t.id, nodes);
  }

  async function removePit(p: ProjectView, pit: PitItem) {
    const ok = await confirmDialog(doc, ui.root, {
      title: '删除坑',
      message: [
        el(doc, 'p', 'am-dlg-p', `删除坑「${pit.title}」？`),
        el(doc, 'p', 'am-dlg-p', `将从 ${p.name} 的项目档案中移除这条坑。删除前会自动留一份底，可在时间线页的回收站找回。`),
      ],
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deletePit(p.id, pit.id);
      void reloadHistoryLists(p.id);
      void refreshGraphMeta(p);
      await refreshPitLists(p.id);
      closeDrawer();
      if (state.page === 'pits') void renderPitsView();
      toast(`已删除坑「${pit.title}」`);
    } catch (e) {
      toast(`删除坑失败：${describeError(e)}`, 'err');
    }
  }

  /** 记一条坑（表单弹窗 → pit/create 真链路，D29 ②）：填坑名/归属时现算同类已解坑提示
   *  （确定性子串+归属匹配，同输入两次同输出；≤3 条预览，点行跳既有坑详情——复用引导）。 */
  async function addPitDialog() {
    const projects = activeProjects();
    if (!projects.length) {
      toast('还没有打开的项目', 'err');
      return;
    }
    const parseMounts = (raw: string): string[] =>
      raw.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
    const titleInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    titleInput.placeholder = '一句话说清踩了什么坑（必填）';
    titleInput.dataset.role = 'pit-new-title';
    const stateSel = el(doc, 'select', 'am-dlg-input') as HTMLSelectElement;
    for (const s of PIT_STATES) {
      const o = el(doc, 'option', '', s) as HTMLOptionElement;
      if (s === '未修') o.selected = true;
      stateSel.append(o);
    }
    const mountsInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    mountsInput.placeholder = '挂在哪，如 feature:F1、dir:ops、file:lib/a.mjs（可多个）';
    mountsInput.dataset.role = 'pit-new-mounts';
    const whyInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    whyInput.placeholder = '现象/原因：为什么踩坑（可选）';
    const howInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    howInput.placeholder = '怎么绕开/怎么修（可选——修好后再回来补，会成为可检索的解法）';
    const srcInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    srcInput.placeholder = '来源，如：会话标记 / git 记录（可选）';
    // 多项目同开时选归属项目（单项目不渲染下拉）。
    const projSel = el(doc, 'select', 'am-dlg-input') as HTMLSelectElement;
    for (const p of projects) {
      const o = el(doc, 'option', '', p.name) as HTMLOptionElement;
      o.value = p.id;
      projSel.append(o);
    }
    const currentProject = () => projects.find((p) => p.id === projSel.value) ?? projects[0]!;
    // 同类解法提示区（§13.2 定稿表 #9：「类似坑的既有解法」）：纯读侧现算。
    const similarWrap = el(doc, 'div', 'am-similar');
    similarWrap.dataset.role = 'pit-similar';
    let simTimer = 0;
    const recompute = () => {
      const mounts = parseMounts(mountsInput.value);
      const hits = similarSolutions(state.pitLists.get(currentProject().id) ?? [], {
        title: titleInput.value,
        mounts,
      });
      similarWrap.replaceChildren(el(doc, 'p', 'am-simhead', '类似坑的既有解法'));
      if (!titleInput.value.trim() && !mounts.length) {
        similarWrap.append(el(doc, 'p', 'am-simsub', '填上坑名或归属后，这里会列出类似坑的既有解法——先看看能不能直接用。'));
        return;
      }
      if (!hits.length) {
        similarWrap.append(el(doc, 'p', 'am-simsub', '还没找到类似坑——先记下来，解法验证后再回来补。'));
        return;
      }
      for (const h of hits) {
        const row = el(doc, 'button', 'am-simrow');
        row.type = 'button';
        row.dataset.pit = h.pit.id;
        row.dataset.reason = h.reason;
        row.append(el(doc, 'span', 'am-simname', `${h.pit.title || h.pit.id}（${h.pit.state}）`));
        row.append(el(doc, 'span', 'am-simhow', h.pit.how));
        row.addEventListener('click', () => {
          const proj = currentProject();
          dlg.close('cancel');
          openPitDrawer(proj, h.pit);
        });
        similarWrap.append(row);
      }
    };
    const onSeedInput = () => {
      doc.defaultView?.clearTimeout(simTimer);
      simTimer = doc.defaultView?.setTimeout(recompute, 160) ?? 0;
    };
    titleInput.addEventListener('input', onSeedInput);
    mountsInput.addEventListener('input', onSeedInput);
    projSel.addEventListener('change', recompute);
    const dlg = openDialog(doc, ui.root, {
      title: '记一条坑',
      body: [
        el(doc, 'p', 'am-dlg-p', '写进项目档案的坑库，跟着仓库走；绕过/修好后的「怎么做的」就是下次能搜到的解法。'),
        ...(projects.length > 1 ? [projSel] : []),
        titleInput, stateSel, mountsInput, whyInput, howInput, srcInput,
        similarWrap,
      ],
      confirmText: '记下',
      cancelText: '取消',
    });
    recompute(); // 初始给复用引导文案（无输入态）
    titleInput.focus();
    if ((await dlg.result) !== 'confirm') return;
    const title = titleInput.value.trim();
    if (!title) {
      toast('坑名不能为空', 'err');
      return;
    }
    const proj = currentProject();
    try {
      const r = await api.createPit(proj.id, {
        title,
        state: stateSel.value,
        mounts: parseMounts(mountsInput.value),
        why: whyInput.value.trim() || undefined,
        how: howInput.value.trim() || undefined,
        src: srcInput.value.trim() || undefined,
      });
      await refreshPitLists(proj.id);
      if (state.page === 'pits') void renderPitsView();
      if (state.page === 'canvas') renderCanvas();
      toast(`已记下坑「${title}」（${r.id}）`);
    } catch (e) {
      toast(`记录失败：${describeError(e)}`, 'err');
    }
  }

  // ---- 记忆页（M2 第 3 轮，PLAN M2-R6）：两层视图（个人记忆跟人走 / 项目知识跟仓走）+
  // 生命周期徽章 + 纠正与遗忘（遗忘=软删可回滚）+ 暂停学习/暂停注入开关 ----
  // 数据来自 GET /api/memory（契约 §memory）；写回走 memory/update·delete·prefs（与内核同一套写纪律）。

  /** 两层记忆合并后的展示行（页内缓存的是每个项目的读取结果；个人层跨项目去重合并）。 */
  function memoryRowsFor(): { rows: MemoryRow[]; prefs: { learn_paused: boolean; inject_paused: boolean } | null } {
    const projectByP: { projectId: string; memories: MemoryItem[] }[] = [];
    let personal: MemoryItem[] = [];
    let prefs: { learn_paused: boolean; inject_paused: boolean } | null = null;
    for (const p of activeProjects()) {
      const got = state.memoryLists.get(p.id);
      if (!got) continue;
      projectByP.push({ projectId: p.id, memories: got.project });
      const seen = new Set(personal.map((m) => m.id));
      for (const m of got.personal) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          personal.push(m);
        }
      }
      prefs ??= got.prefs;
    }
    return { rows: memoryRows(personal, projectByP), prefs };
  }

  /** 惰性加载（每项目一次）；写操作后调 refreshMemoryLists 强制重读。 */
  async function ensureMemoryLists() {
    const targets = state.projects.filter((p) => p.mode === 'initialized' && !state.memoryLists.has(p.id));
    state.memoryListsLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        const r = await api.listMemory(p.id);
        state.memoryLists.set(p.id, {
          personal: r.personal.map((m) => memoryOf(m)),
          project: r.project.map((m) => memoryOf(m)),
          prefs: r.prefs,
        });
      } catch (e) {
        toast(`读取「${p.name}」的记忆失败：${describeError(e)}`, 'err');
        state.memoryLists.set(p.id, { personal: [], project: [], prefs: { learn_paused: false, inject_paused: false } });
      }
    }));
    state.memoryListsLoading = false;
  }

  /** 写操作后的重读：只刷目标项目，随后重渲当前记忆页（并重开抽屉保持上下文）。 */
  async function refreshMemoryLists(projectId: string) {
    try {
      const r = await api.listMemory(projectId);
      state.memoryLists.set(projectId, {
        personal: r.personal.map((m) => memoryOf(m)),
        project: r.project.map((m) => memoryOf(m)),
        prefs: r.prefs,
      });
    } catch (e) {
      toast(`读取记忆失败：${describeError(e)}`, 'err');
    }
  }

  /** 暂停开关切换（memory/prefs 真链路）：只读项目按钮禁用（无 .archmap/ 可写）。 */
  async function toggleMemoryPref(projectId: string, key: 'learn_paused' | 'inject_paused', next: boolean) {
    try {
      const r = await api.saveMemoryPrefs(projectId, { [key]: next });
      const pv = find(projectId);
      if (pv) void refreshGraphMeta(pv);
      const got = state.memoryLists.get(projectId);
      if (got) got.prefs = { learn_paused: r.learn_paused, inject_paused: r.inject_paused };
      toast(next
        ? (key === 'learn_paused' ? '已暂停从工作学习' : '已暂停向 agent 提供')
        : (key === 'learn_paused' ? '已恢复从工作学习' : '已恢复向 agent 提供'));
      if (state.page === 'memory') void renderMemoryView();
    } catch (e) {
      toast(`保存开关失败：${describeError(e)}`, 'err');
    }
  }

  async function renderMemoryView() {
    const view = ui.memoryView;
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '记忆'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    await ensureMemoryLists();
    if (state.page !== 'memory') return; // 加载期间用户已切走
    const { rows, prefs } = memoryRowsFor();
    const f = state.memoryFilter;
    const shown = filterMemories(rows, f);
    const head = el(doc, 'div', 'am-ph', '记忆');
    const personalCount = rows.filter((r) => r.scope === 'personal').length;
    const readonlyOnly = activeProjects().every((p) => p.mode !== 'initialized');
    const desc = el(doc, 'div', 'am-pd',
      `记下来的经验，两层存放：个人记忆跟着你走（换项目还在），项目知识跟着仓库走（进版本管理）。`
        + `个人 ${personalCount} 条 · 项目知识 ${rows.length - personalCount} 条`
        + `${state.active.length > 1 ? ` · 显示 ${state.active.map((id) => find(id)?.name ?? id).join('、')}` : ''}`
        + (readonlyOnly ? ' · 只读项目没有项目知识库与暂停开关（只读项目不写数据）。' : ''));
    // 暂停开关（白话：暂停从工作学习 / 暂停向 agent 提供；PLAN M2-R6，落 .archmap/memory.json）。
    const sw = el(doc, 'span', 'am-msw');
    if (prefs) {
      const swBtn = (key: 'learn_paused' | 'inject_paused', label: string) => {
        const on = prefs![key];
        const b = el(doc, 'button', `am-mswbtn${on ? ' on' : ''}`, `${on ? '已' : ''}${label}`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(on));
        b.title = on ? `点击恢复${label.replace(/^暂停/, '')}` : `点击${label}`;
        b.dataset.msw = key;
        b.addEventListener('click', () => {
          const target = state.active.find((id) => state.memoryLists.has(id));
          if (target) void toggleMemoryPref(target, key, !prefs![key]);
        });
        return b;
      };
      sw.append(swBtn('learn_paused', '暂停从工作学习'), swBtn('inject_paused', '暂停向 agent 提供'));
    }
    // 左分类栏：全部 / 两层 / 类别 / 权威 / 已遗忘（软删桶，可回滚）。
    const cat = el(doc, 'div', 'am-dcat');
    const catBtn = (label: string, count: number, on: boolean, pick: () => void) => {
      const b = el(doc, 'button', `am-dcatbtn${on ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      b.append(el(doc, 'span', 'lb', label), el(doc, 'em', '', String(count)));
      b.addEventListener('click', pick);
      return b;
    };
    cat.append(catBtn('全部记忆', rows.filter((r) => !isForgotten(memoryOf(r.memory))).length,
      !f.scope && !f.kind && !f.showForgotten && !f.q, () => {
        state.memoryFilter = { ...INITIAL_MEMORY_FILTER };
        renderMemoryView();
      }));
    // 「已遗忘」桶（软删语义）：列出已作废条目，行点开可恢复；空桶默认隐藏（无条目不出键）。
    const forgottenRows = rows.filter((r) => isForgotten(memoryOf(r.memory)));
    cat.append(el(doc, 'div', 'grp', '按层'));
    const scopeCount = (scope: 'personal' | 'project') =>
      rows.filter((r) => r.scope === scope && !isForgotten(memoryOf(r.memory))).length;
    cat.append(catBtn('个人记忆（跟人走）', scopeCount('personal'), f.scope === 'personal', () => {
      state.memoryFilter = { ...f, scope: f.scope === 'personal' ? null : 'personal' };
      renderMemoryView();
    }));
    cat.append(catBtn('项目知识（跟仓走）', scopeCount('project'), f.scope === 'project', () => {
      state.memoryFilter = { ...f, scope: f.scope === 'project' ? null : 'project' };
      renderMemoryView();
    }));
    cat.append(el(doc, 'div', 'grp', '按类别'));
    for (const k of memoryKindBuckets(rows)) {
      cat.append(catBtn(k.value, k.count, f.kind === k.value, () => {
        state.memoryFilter = { ...f, kind: f.kind === k.value ? null : k.value };
        renderMemoryView();
      }));
    }
    cat.append(el(doc, 'div', 'grp', '按权威'));
    for (const a of memoryAuthBuckets(rows)) {
      const btn = catBtn(a.value, a.count, false, () => {
        state.memoryFilter = { ...f, q: a.value };
        renderMemoryView();
      });
      cat.append(btn);
    }
    if (forgottenRows.length) {
      const fgBtn = catBtn('已遗忘（可恢复）', forgottenRows.length, f.showForgotten, () => {
        state.memoryFilter = { ...INITIAL_MEMORY_FILTER, q: f.q, showForgotten: true };
        renderMemoryView();
      });
      fgBtn.classList.add('hot');
      cat.append(fgBtn);
    }
    // 顶部筛选栏：搜索 + 计数 + chips + 「记一条项目知识」。
    const bar = el(doc, 'div', 'am-dbar');
    const q = el(doc, 'input', 'am-dq') as HTMLInputElement;
    q.type = 'search';
    q.placeholder = '搜索标题/为什么/怎么做/来源…';
    q.value = f.q;
    let qTimer = 0;
    q.addEventListener('input', () => {
      doc.defaultView?.clearTimeout(qTimer);
      qTimer = doc.defaultView?.setTimeout(() => {
        state.memoryFilter = { ...state.memoryFilter, q: q.value };
        renderMemoryView();
        (ui.memoryView.querySelector('.am-dq') as HTMLInputElement | null)?.focus();
      }, 160) ?? 0;
    });
    bar.append(q);
    bar.append(el(doc, 'span', 'am-dcount', `结果 ${shown.length} 条`));
    const chipsWrap = el(doc, 'span', 'am-dchips');
    for (const chip of memoryFilterChips(f)) {
      const b = el(doc, 'button', 'am-chipf', chip.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        const cur = state.memoryFilter;
        if (chip.kind === 'scope') state.memoryFilter = { ...cur, scope: null };
        else if (chip.kind === 'kind') state.memoryFilter = { ...cur, kind: null };
        else state.memoryFilter = { ...cur, q: '' };
        renderMemoryView();
      });
      chipsWrap.append(b);
    }
    if (memoryFilterChips(f).length) bar.append(chipsWrap);
    const writable = state.active.find((id) => find(id)?.mode === 'initialized');
    const addBtn = button('记一条项目知识', () => {
      const target = state.active.find((id) => find(id)?.mode === 'initialized');
      if (target) void addMemoryDialog(find(target)!);
    }, true);
    addBtn.disabled = !writable;
    if (!writable) addBtn.title = '只读项目没有项目知识库，先初始化项目档案';
    bar.append(addBtn);
    // 列表 / 空态（分组：个人记忆 / 每个项目）。
    const listEl = el(doc, 'div', 'am-dlist');
    if (!rows.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      empty.append(
        el(doc, 'p', '', '还没有记下任何经验。'),
        el(doc, 'p', 'am-sub', '踩过坑之后的结论、约定好的做法、重要的依赖关系——都值得记一条：为什么、怎么做，下次就不用再踩一遍。'),
      );
      listEl.append(empty);
    } else if (!shown.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      if (f.showForgotten) {
        empty.append(el(doc, 'p', '', '已遗忘桶是空的——还没有遗忘过任何记忆。'));
      } else {
        empty.append(el(doc, 'p', '', '没有匹配的记忆。'));
        empty.append(button('清除筛选', () => {
          state.memoryFilter = { ...INITIAL_MEMORY_FILTER };
          renderMemoryView();
        }));
      }
      listEl.append(empty);
    } else {
      const groupOf = (r: MemoryRow) => r.scope === 'personal' ? '个人记忆（跟人走）' : (find(r.projectId)?.name ?? r.projectId);
      let lastGroup = '';
      for (const r of shown) {
        const g = groupOf(r);
        if (g !== lastGroup) {
          lastGroup = g;
          const gh = el(doc, 'div', 'am-mgrp');
          if (r.scope === 'project' && state.active.length > 1) gh.append(projDot(find(r.projectId)!));
          gh.append(doc.createTextNode(g));
          listEl.append(gh);
        }
        const m = memoryOf(r.memory);
        const item = el(doc, 'button', `am-krow am-memrow${isForgotten(m) ? ' forgotten' : ''}`);
        item.type = 'button';
        item.dataset.mem = m.id;
        item.dataset.scope = r.scope;
        const ttl = el(doc, 'div', 't');
        ttl.append(doc.createTextNode(m.title || m.id));
        item.append(ttl);
        item.append(el(doc, 'span', `am-mlife am-mlife-${lifeTone(m.life)}`, m.life));
        item.append(el(doc, 'span', 'am-pill type', m.kind));
        if (m.sub) item.append(el(doc, 'span', 'am-docmount', m.sub));
        item.append(el(doc, 'span', 'am-pitsrc', m.inj === '常驻' ? '常驻提供' : '按需提供'));
        item.append(el(doc, 'span', 'am-pitverify', `验证 ${m.verify} 次`));
        item.addEventListener('click', () => {
          const proj = find(r.projectId) ?? state.active.map((id) => find(id)!).find((x) => x.mode === 'initialized') ?? state.projects[0];
          openMemoryDrawer(proj, r.scope, m);
        });
        listEl.append(item);
      }
    }
    const main = el(doc, 'div', 'am-dmain');
    main.append(bar, listEl);
    const wrap = el(doc, 'div', 'am-docwrap');
    wrap.append(cat, main);
    view.replaceChildren(head, desc, sw, wrap);
  }

  /** 记一条项目知识（表单弹窗 → memory/create 真链路）：标题必填，为什么/怎么做/类别可选。 */
  async function addMemoryDialog(p: ProjectView) {
    const titleInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    titleInput.placeholder = '一句话说清这条经验（必填）';
    const whyInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    whyInput.placeholder = '为什么值得记（可选）';
    const howInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
    howInput.placeholder = '具体怎么做（可选）';
    const kindSel = el(doc, 'select', 'am-dlg-input') as HTMLSelectElement;
    for (const k of MEMORY_KINDS) {
      const o = el(doc, 'option', '', k) as HTMLOptionElement;
      if (k === '项目策略') o.selected = true;
      kindSel.append(o);
    }
    const dlg = openDialog(doc, ui.root, {
      title: `记一条项目知识 → ${p.name}`,
      body: [
        el(doc, 'p', 'am-dlg-p', '写进项目档案，跟着仓库走（提交后同事也能看到）。'),
        titleInput, whyInput, howInput, kindSel,
      ],
      confirmText: '记下',
      cancelText: '取消',
    });
    titleInput.focus();
    if ((await dlg.result) !== 'confirm') return;
    const title = titleInput.value.trim();
    if (!title) {
      toast('标题不能为空', 'err');
      return;
    }
    try {
      const r = await api.createMemory(p.id, {
        title,
        kind: kindSel.value,
        why: whyInput.value.trim() || undefined,
        how: howInput.value.trim() || undefined,
        src: '用户手记',
      });
      await refreshMemoryLists(p.id);
      void refreshGraphMeta(p);
      if (state.page === 'memory') void renderMemoryView();
      toast(`已记下项目知识「${title}」（${r.id}）`);
    } catch (e) {
      toast(`记录失败：${describeError(e)}`, 'err');
    }
  }

  /** 记忆详情抽屉：生命周期五态点选（含遗忘/恢复，走 memory/update 真链路）/ 记一次验证 /
   *  为什么 / 怎么做 / 归属位置（⌖）/ 来源与版本 / 永久删除。 */
  function openMemoryDrawer(p: ProjectView, scope: 'personal' | 'project', raw: MemoryItem) {
    let busy = false;
    const apply = async (patch: Record<string, unknown>, done: string) => {
      if (busy) return;
      busy = true;
      try {
        await api.updateMemory(p.id, raw.id, { scope, ...patch });
        await refreshMemoryLists(p.id);
        if (scope === 'project') void refreshGraphMeta(p);
        toast(done);
        if (state.page === 'memory') void renderMemoryView();
        const got = state.memoryLists.get(p.id);
        const next = (scope === 'personal' ? got?.personal : got?.project)?.find((x) => x.id === raw.id);
        if (next) openMemoryDrawer(p, scope, next);
        else closeDrawer();
      } catch (e) {
        toast(`更新记忆失败：${describeError(e)}`, 'err');
      } finally {
        busy = false;
      }
    };
    const m = memoryOf(raw);
    const forgotten = isForgotten(m);
    const nodes: Node[] = [];
    // 影响链横条卡（0.1.1 P2：记忆（决策）也是图节点——关联功能 + 文档；个人记忆跟人走通常
    // 不挂位置，卡内摘要如实说明）。
    nodes.push(mgBar(p, { kind: 'memory', id: mgMemoryAnchorId(scope, m.id) }, {
      sub: scope === 'personal'
        ? '个人记忆跟人走，一般不挂位置；挂了功能或文件的话，这里显示相关功能与文档。'
        : '这条记忆挂着的功能，以及这些功能名下的文档。',
    }));
    nodes.push(section(scope === 'personal' ? '个人记忆' : '项目知识'));
    nodes.push(row('项目', scope === 'personal' ? '跟人走（不在任何仓库里）' : p.name));
    nodes.push(row('编号', `${m.id} · 第 ${m.ver} 版`));
    // 生命周期 · 五态（试用/已确认/已强制/已替代/已作废）：点选写回；遗忘态先给「恢复」按钮。
    nodes.push(section('状态 · 生命周期'));
    const note = el(doc, 'div', 'am-note');
    if (forgotten && m.was) {
      note.textContent = `这条已被遗忘（软删，文件还在，随时可恢复）。遗忘前的状态：${m.was}。`;
      nodes.push(note);
    }
    const lifeWrap = el(doc, 'div', 'am-steps');
    for (const life of MEMORY_LIFES) {
      const b = el(doc, 'button', `am-step${m.life === life ? ' on' : ''}`, life === '已作废' ? '遗忘' : life);
      b.type = 'button';
      b.dataset.mlife = life;
      b.disabled = scope === 'project' && p.mode !== 'initialized';
      if (life === '已作废' && forgotten) b.title = '点「恢复」按钮回到遗忘前的状态';
      b.addEventListener('click', () => {
        if (life === '已作废') void apply({ life }, `已遗忘「${m.title}」（软删，可恢复）`);
        else void apply({ life }, `「${m.title}」状态改为「${life}」`);
      });
      lifeWrap.append(b);
    }
    nodes.push(lifeWrap);
    if (forgotten) {
      const acts0 = el(doc, 'div', 'am-acts');
      const restore = button(`恢复到遗忘前（${m.was ?? '试用'}）`, () => {
        void apply({ life: m.was && MEMORY_LIFES.includes(m.was as never) ? m.was : '试用' }, `已恢复「${m.title}」`);
      });
      restore.dataset.role = 'memory-restore';
      acts0.append(restore);
      nodes.push(acts0);
    }
    // 为什么 / 怎么做。
    nodes.push(section('为什么'));
    nodes.push(el(doc, 'div', 'am-note', m.why || '（未记原因。）'));
    nodes.push(section('怎么做'));
    nodes.push(el(doc, 'div', 'am-note', m.how || '（未记做法。）'));
    // 归属位置（⌖ 跳画布；个人记忆通常不挂位置）。
    nodes.push(section('归属位置'));
    if (!m.mounts.length) {
      nodes.push(el(doc, 'div', 'am-note', scope === 'personal' ? '个人记忆不挂位置（跟人走）。' : '还没挂到具体位置。'));
    }
    for (const mount of m.mounts) {
      const key = mountBucket(mount);
      const r = el(doc, 'div', 'am-row click');
      r.append(el(doc, 'span', '', memoryMountLabel(key, featureNameOf)));
      r.append(el(doc, 'span', 'sub', '定位'));
      r.addEventListener('click', () => locateOnCanvas(p.id, key));
      nodes.push(r);
    }
    // 来源与验证：来源一句话 + 权威 + 注入策略 + 验证次数 + 验证命令 + 正文。
    nodes.push(section('来源与验证'));
    nodes.push(el(doc, 'div', 'am-note',
      `${m.src.trim() || '未记来源'} · 权威 ${m.auth} · ${m.inj === '常驻' ? '常驻提供' : '按需提供'} · 验证 ${m.verify} 次`));
    if (m.vcmd) {
      const code = el(doc, 'code', 'am-pitcmd', m.vcmd);
      code.title = '这条记忆的验证命令（记录用，本工具不代跑）';
      nodes.push(code);
    }
    if (m.prev) nodes.push(el(doc, 'div', 'am-note', `替代链：${m.prev}`));
    // 记忆正文 markdown 全渲染（F8 门面第一项，同坑正文口径）。
    const memBody = renderMarkdownBody(doc, m.body);
    memBody.classList.add('am-pitbody');
    nodes.push(memBody);
    // 操作区：记一次验证 / ⌖ / 永久删除（软删的反面；确认弹窗）。
    const acts = el(doc, 'div', 'am-acts');
    if (m.mounts.length) {
      acts.append(button('⌖ 在画布上定位', () => {
        locateOnCanvas(p.id, mountBucket(m.mounts[0]));
      }));
    }
    if (scope === 'project' && p.mode === 'initialized') {
      acts.append(button(`记一次验证（第 ${m.verify + 1} 次）`, () =>
        void apply({ verify: m.verify + 1 }, `已给「${m.title}」记一次验证（第 ${m.verify + 1} 次）`)));
    }
    const del = button('永久删除', () => void removeMemory(p, scope, m));
    del.dataset.role = 'memory-delete';
    acts.append(del);
    nodes.push(acts);
    openDrawer(m.title || m.id, nodes);
  }

  async function removeMemory(p: ProjectView, scope: 'personal' | 'project', m: MemoryItem) {
    const ok = await confirmDialog(doc, ui.root, {
      title: '永久删除记忆',
      message: [
        el(doc, 'p', 'am-dlg-p', `永久删除「${m.title}」？`),
        el(doc, 'p', 'am-dlg-p', scope === 'personal'
          ? '将从你的个人记忆目录移除这条记忆。这是写操作，个人记忆不在任何仓库里，删除后不可恢复（软删的「遗忘」可在详情里恢复）。'
          : `将从 ${p.name} 的项目档案中移除这条记忆。删除前会自动留一份底，可在时间线页的回收站找回（软删的「遗忘」可在详情里恢复）。`),
      ],
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteMemory(p.id, m.id, scope);
      if (scope === 'project') void reloadHistoryLists(p.id);
      await refreshMemoryLists(p.id);
      void refreshGraphMeta(p);
      closeDrawer();
      if (state.page === 'memory') void renderMemoryView();
      toast(`已删除记忆「${m.title}」`);
    } catch (e) {
      toast(`删除记忆失败：${describeError(e)}`, 'err');
    }
  }

  // ---- 收件箱页（M2 第 4 轮，PLAN M2-R8 / D13）：候选卡（采纳=组合既有写端点直接落库 /
  // 改后采纳=跳对应库页预填 / 忽略=dismiss 落盘）+ 已忽略折叠区 + 待分诊快捷分诊（tri 快捷改）。
  // 候选由内核规则 provider 现算（GET /api/inbox，无状态、无模型）；本页只是视图。 ----

  /** 读取激活项目的收件箱（只读项目恒空表——内核契约），随后同步 rail / 工具条徽标。
   *  `andRender` = 顺带重渲收件箱页（写操作后的徽标实时 + 页面跟随）。 */
  async function refreshInboxData(andRender = false): Promise<void> {
    const targets = state.projects.filter((p) => p.mode === 'initialized');
    state.inboxLoading = targets.length > 0;
    await Promise.all(targets.map(async (p) => {
      try {
        state.inboxLists.set(p.id, await api.listInbox(p.id));
      } catch (e) {
        toast(`读取「${p.name}」的收件箱失败：${describeError(e)}`, 'err');
        state.inboxLists.set(p.id, { project: p.id, provider: 'rules', candidates: [], dismissed: [], triage: [], count: { candidates: 0, triage: 0, total: 0 } });
      }
    }));
    state.inboxLoading = false;
    updateInboxBadge();
    if (andRender && state.page === 'inbox') void renderInboxView();
  }

  /** rail / 工具条「待分诊 N」徽标（候选 + tri<2 任务；0 隐藏——原型 :2506 口径）。
   *  计数只算激活项目（与收件箱页同口径）；renderAll 每次调用（用缓存，零请求）。 */
  function updateInboxBadge() {
    const total = inboxTotal(activeProjects().map((p) => state.inboxLists.get(p.id)).filter((x): x is InboxResult => Boolean(x)));
    for (const b of [ui.navInboxN, ui.tbInboxN]) {
      if (total > 0) {
        b.textContent = `待分诊 ${total}`;
        b.hidden = false;
      } else {
        b.hidden = true;
      }
    }
  }

  function activeInboxRows(): { p: ProjectView; result: InboxResult }[] {
    return activeProjects()
      .filter((p) => p.mode === 'initialized')
      .map((p) => ({ p, result: state.inboxLists.get(p.id) ?? { project: p.id, provider: 'rules', candidates: [], dismissed: [], triage: [], count: { candidates: 0, triage: 0, total: 0 } } }));
  }

  /** 采纳结果弹窗（失败即停逐条报的呈现面）：步骤清单 + 停止说明；单按钮（确定）。 */
  function openAdoptReportDialog(title: string, steps: AdoptStep[], stopped: string | null) {
    const body: Node[] = adoptReport(steps, stopped).map((line) => el(doc, 'p', 'am-dlg-p', line));
    openDialog(doc, ui.root, { title, body, cancelText: null });
  }

  /** spec 类候选采纳（M3 R2，D22-2；P4 增就地纠正与验收两级落库）：前端按序组合既有显式写端点——
   *  ① spec/create（需求文档）→ ② feature/update（验收条目，按功能分组追加；引擎回 resolved
   *  id）→ ③ task/create（带 covers，草稿下标换算成 `<功能id>:<条目id>`）→ ④ inbox/dismiss
   *  （清理暂存引用）。**失败即停逐条报**：任何一步失败立即停止，已成功步骤如实列出、未执行
   *  步骤点明；候选保留在收件箱（不 dismiss），写前快照兜底恢复。绝不走 AI 直写通道——
   *  这里组合的每一步都是契约里的显式写端点，与用户手动操作同一套写守卫。
   *  P4 就地纠正（EditHere）：state.candidateEdits 里的 title/剔除验收条目（removedAcc）在
   *  采纳时应用——「改完点采纳 = 纠正+入库一步」；被剔除条目的 covers 声明随之失效（如实）。
   *  `quiet` = 批量采纳面：不弹逐条报告弹窗（步骤由批量报告汇总），返回执行结果。 */
  async function adoptSpecCandidate(p: ProjectView, cand: SubmittedCandidate, quiet = false)
    : Promise<{ steps: AdoptStep[]; stopped: string | null }> {
    const steps: AdoptStep[] = [];
    if (p.mode !== 'initialized') {
      toast('这个项目是只读打开：只读项目不写数据。先初始化项目档案，再回来采纳。', 'err');
      return { steps, stopped: '只读项目不写数据' };
    }
    const parsed = parseSpecPayload(cand.payload);
    // P4 就地纠正应用（不改动候选 payload 原稿）：标题纠正 + 验收条目剔除（covers 引用随
    // 剔除失效——重映射到保留条目的新下标）。
    const edits = state.candidateEdits.get(cand.id);
    const removed = new Set(edits?.removedAcc ?? []);
    const keptIdx: number[] = [];
    parsed.acceptance.forEach((_, i) => { if (!removed.has(i)) keptIdx.push(i); });
    const remap = new Map<number, number>();
    keptIdx.forEach((old, ni) => remap.set(old, ni));
    const acc = keptIdx.map((i) => parsed.acceptance[i]!);
    if (edits?.title?.trim()) parsed.spec.title = edits.title.trim();
    if (parsed.error) {
      // 采纳前严格校验不通过 = 还没有写入任何数据就停（零写判停）。
      if (!quiet) openAdoptReportDialog('采纳前检查没有通过（还没有写入任何数据）',
        [{ step: '起草四件完整性检查', ok: false, detail: parsed.error }], null);
      return { steps: [{ step: '起草四件完整性检查', ok: false, detail: parsed.error }], stopped: null };
    }
    let stopped: string | null = null;
    let specId = '';
    // 验收草稿下标 → 引擎编条目 id（covers 换算依据）。
    const resolvedIds = new Map<number, string>();
    try {
      const res = await api.createSpec(p.id, {
        title: parsed.spec.title.trim(),
        ...(parsed.spec.type?.trim() ? { type: parsed.spec.type.trim() } : {}),
        ...(parsed.spec.status?.trim() ? { status: parsed.spec.status.trim() } : {}),
        ...(parsed.spec.mounts?.length ? { mounts: parsed.spec.mounts } : {}),
        ...(parsed.spec.body?.trim() ? { body: parsed.spec.body } : {}),
      });
      specId = res.id;
      steps.push({ step: `需求文档建成（${res.id}）`, ok: true, detail: '' });
    } catch (e) {
      steps.push({ step: '写需求文档', ok: false, detail: describeError(e) });
      stopped = '验收条目与任务草稿都没有写入';
    }
    // ② 验收条目：按 feature 分组；与该功能既有条目合并追加（整体替换语义下先带旧条目，不覆盖丢失）。
    //   level（P7 两级制）：草稿声明了 scenario/unit 就原样落库（内核写侧 normalize 同口径）。
    if (!stopped && acc.length) {
      // 功能层先刷到最新（重试采纳时旧条目集必须真实，否则会重复追加）。
      await refreshGraphMeta(p);
      const groups = new Map<string, { text: string; source: string; check?: string; level?: string; at: number }[]>();
      acc.forEach((a, i) => {
        const fid = a.feature.trim();
        const list = groups.get(fid) ?? [];
        list.push({
          text: a.text.trim(), source: adoptSource(a.source, specId),
          ...(a.check?.trim() ? { check: a.check.trim() } : {}),
          ...(a.level ? { level: a.level } : {}), at: i,
        });
        groups.set(fid, list);
      });
      let done = 0;
      for (const [fid, items] of groups) {
        try {
          const feat = p.graph.features.find((f) => f.id === fid);
          if (!feat) throw new Error(`功能 ${fid} 不存在（草稿归属写的是功能 id，画布上没有这张卡）`);
          const existing = (feat.acceptance ?? []).map((a) => ({
            id: a.id, text: a.text, source: a.source, ...(a.check ? { check: a.check } : {}),
            ...(a.level === 'scenario' || a.level === 'unit' ? { level: a.level } : {}),
          }));
          const res = await api.updateFeature(p.id, fid, { acceptance: [...existing, ...items.map(({ at: _at, ...rest }) => rest)] });
          (res.acceptance ?? []).slice(existing.length).forEach((entry, k) => {
            resolvedIds.set(items[k]!.at, entry.id);
          });
          done += items.length;
          steps.push({ step: `功能 ${fid} 的验收条目`, ok: true, detail: `新增 ${items.length} 条` });
        } catch (e) {
          steps.push({ step: `功能 ${fid} 的验收条目（累计已写 ${done} 条）`, ok: false, detail: describeError(e) });
          stopped = '任务草稿没有写入';
          break;
        }
      }
    }
    // ③ 任务：covers 下标 → `<功能id>:<引擎编条目id>`（指向被剔除条目的覆盖声明随之失效——
    //    原稿与纠正分离：剔除是用户的意见，覆盖引用不悬空）。
    if (!stopped && parsed.tasks.length) {
      for (const [ti, t] of parsed.tasks.entries()) {
        try {
          const covers = (t.covers ?? [])
            .filter((ci) => remap.has(ci) && resolvedIds.has(remap.get(ci)!))
            .map((ci) => `${acc[remap.get(ci)!]!.feature.trim()}:${resolvedIds.get(remap.get(ci)!)}`);
          const res = await api.createTask(p.id, {
            title: t.title.trim(),
            ...(t.type?.trim() ? { type: t.type.trim() } : {}),
            ...(t.planned?.length ? { planned: t.planned } : {}),
            files: t.files ?? [],
            docs: t.docs ?? [],
            ...(t.body?.trim() ? { body: t.body } : {}),
            ...(covers.length ? { covers } : {}),
          });
          steps.push({ step: `任务「${t.title.trim()}」建成（${res.id}${covers.length ? `，覆盖 ${covers.join('、')}` : ''}）`, ok: true, detail: '' });
        } catch (e) {
          steps.push({ step: `任务「${t.title.trim()}」（前 ${ti} 个已建成）`, ok: false, detail: describeError(e) });
          stopped = '剩余任务草稿没有写入';
          break;
        }
      }
    }
    // ④ 清理暂存引用（契约 §inbox：采纳后前端对其 id 调 dismiss；候选本体留在暂存可溯）。
    if (!stopped) {
      try {
        await api.dismissInbox(p.id, cand.id, cand.type, cand.title);
        steps.push({ step: '收件箱候选处理完（移出待分诊）', ok: true, detail: '' });
      } catch (e) {
        steps.push({ step: '收件箱候选处理', ok: false, detail: describeError(e) });
        stopped = '候选还留在收件箱，可稍后忽略';
      }
    }
    state.candidateEdits.delete(cand.id);
    // 缓存与画布同步重读：功能层（验收条目）/任务库/需求+文档列表/收件箱。
    // 收件箱重渲染 await 到位后再弹报告（弹窗关闭时视图已是最终态——冒烟与用户看到的一致）。
    state.docLists.delete(p.id);
    void refreshGraphMeta(p);
    await Promise.all([refreshTaskLists(p.id), ensureDocLists(), refreshInboxData()]);
    updateInboxBadge();
    if (state.page === 'inbox') await renderInboxView();
    if (state.page === 'docs') void renderDocsView();
    const okCount = steps.filter((s) => s.ok).length;
    if (quiet) return { steps, stopped };
    if (stopped) {
      openAdoptReportDialog(`采纳在第 ${okCount + 1} 步处停止，已完成步骤如下`, steps, stopped);
      toast('采纳失败即停止，已写入部分保留，详见弹窗清单。', 'err');
    } else {
      openAdoptReportDialog('采纳完成，候选已按序写入', steps, null);
      toast(`采纳完成：需求 ${specId}、验收条目 ${resolvedIds.size} 条、任务 ${parsed.tasks.length} 个。`);
    }
    return { steps, stopped };
  }

  /** spec 类候选「改后采纳」：跳文档库页并把类型筛选预填到「需求」——采纳后的需求会出现在
   *  这个筛选视图里；草稿本体要改就让 agent 忽略后重新起草再送（如实说明，不硬造编辑入口）。 */
  function refineSpecCandidate(cand: SubmittedCandidate) {
    state.docReader = null;
    state.docFilter = { ...INITIAL_DOC_FILTER, cat: { mode: 'type', value: SPEC_DOC_TYPE } };
    setPage('docs');
    void renderDocsView();
    toast(`已到文档库的「${SPEC_DOC_TYPE}」筛选：草稿「${cand.title}」要改就忽略后让它重新起草再送。`);
  }

  /** 流程边端点换算（generate 候选采纳 / P4）：候选边的 from/to 写「候选内功能名」或「现有
   *  功能 id/名」——新功能名查新建结果映射，再查画布功能的 id 与名；都换算不到返回 null
   *  （落库时该边如实判停，不猜 id）。 */
  function flowEndpointId(raw: string, newIds: Map<string, string>, p: ProjectView): string | null {
    const key = raw.trim();
    if (!key) return null;
    const direct = newIds.get(key);
    if (direct) return direct;
    const feat = p.graph.features.find((f) => f.id === key || f.name === key);
    return feat ? feat.id : null;
  }

  /** generate 类候选（AI 功能图候选，P4）采纳：按序组合既有显式写端点——
   *  ① feature/create 逐个（纠正后 name/note=description/files）→ ② features/flow（纠正后的
   *  边，端点名换算功能 id）→ ③ task/create（候选任务草稿）→ ④ inbox/dismiss 清理暂存引用。
   *  **失败即停逐条报**（与 spec 采纳流同款语义）；`quiet` = 批量采纳面不弹逐条弹窗。
   *  就地纠正（EditHere）：edits 在采纳时应用——「改完点采纳 = 纠正+入库一步」。 */
  async function adoptGenerateCandidate(p: ProjectView, cand: SubmittedCandidate, quiet = false)
    : Promise<{ steps: AdoptStep[]; stopped: string | null }> {
    const steps: AdoptStep[] = [];
    if (p.mode !== 'initialized') {
      toast('这个项目是只读打开：只读项目不写数据。先初始化项目档案，再回来采纳。', 'err');
      return { steps, stopped: '只读项目不写数据' };
    }
    const parsed = parseGeneratePayload(cand.payload);
    const edits = state.candidateEdits.get(cand.id) ?? emptyEdits();
    const plan = applyGenerateEdits(parsed, edits);
    const problems = generateAdoptProblems({ ...parsed, features: plan.features, flowEdges: plan.flowEdges, tasks: plan.tasks });
    if (problems.length) {
      // 采纳前严格校验不通过 = 还没有写入任何数据就停（零写判停，spec 采纳流同款）。
      const step: AdoptStep = { step: '采纳前检查', ok: false, detail: problems[0]! };
      if (!quiet) openAdoptReportDialog('采纳前检查没有通过（还没有写入任何数据）', [step], null);
      return { steps: [step], stopped: null };
    }
    let stopped: string | null = null;
    const newIds = new Map<string, string>();
    // ① 逐功能建卡（files 可为空数组？候选功能至少一个文件——generateAdoptProblems 已拦）。
    for (const [fi, f] of plan.features.entries()) {
      try {
        const res = await api.createFeature(p.id, f.name.trim(), f.files, f.description.trim() || undefined);
        newIds.set(f.name.trim(), res.id);
        steps.push({ step: `功能「${f.name.trim()}」建成（${res.id}，${f.files.length} 文件）`, ok: true, detail: '' });
      } catch (e) {
        steps.push({ step: `功能「${f.name.trim()}」（前 ${fi} 个已建成）`, ok: false, detail: describeError(e) });
        stopped = '流程边与任务草稿都没有写入';
        break;
      }
    }
    // ② 流程边：端点换算（候选内新功能名 → 新 id；现有功能 id/名 → id）；换算不到如实判停。
    if (!stopped && plan.flowEdges.length) {
      await refreshGraphMeta(p); // 画布功能层先刷到最新（换算现有功能名要真 id 集）
      const upserts: FlowUpsert[] = [];
      let edgeError: string | null = null;
      for (const [ei, e] of plan.flowEdges.entries()) {
        const from = flowEndpointId(e.from, newIds, p);
        const to = flowEndpointId(e.to, newIds, p);
        if (!from || !to) {
          edgeError = `第 ${ei + 1} 条流程边「${e.label || `${e.from} → ${e.to}`}」的端点换算不到功能（${!from ? e.from : e.to} 不是候选内功能名，也不是画布上现有功能的 id 或名字）`;
          break;
        }
        upserts.push({ id: `${cand.id}:e${ei}`, from, to, ...(e.label.trim() ? { label: e.label.trim() } : {}), source: 'llm' });
      }
      if (edgeError) {
        steps.push({ step: `流程边落库（功能已建成 ${newIds.size} 个）`, ok: false, detail: edgeError });
        stopped = '任务草稿没有写入';
      } else {
        try {
          const res = await api.featuresFlow(p.id, upserts, []);
          steps.push({ step: `流程边落库（${res.upserts} 条）`, ok: true, detail: '' });
        } catch (e) {
          steps.push({ step: '流程边落库', ok: false, detail: describeError(e) });
          stopped = '任务草稿没有写入';
        }
      }
    }
    // ③ 任务草稿（generate payload 的 tasks 数组）。
    if (!stopped && plan.tasks.length) {
      for (const [ti, t] of plan.tasks.entries()) {
        try {
          // planned 引用候选内新功能名时换算成新 id（换算不到原样传——task 端点校验如实报）。
          const planned = (t.planned ?? []).map((x) => newIds.get(x.trim()) ?? x.trim());
          const res = await api.createTask(p.id, {
            title: t.title.trim(),
            ...(t.type.trim() ? { type: t.type.trim() } : {}),
            ...(planned.length ? { planned } : {}),
            files: t.files,
            docs: t.docs,
            ...(t.body.trim() ? { body: t.body } : {}),
          });
          steps.push({ step: `任务「${t.title.trim()}」建成（${res.id}）`, ok: true, detail: '' });
        } catch (e) {
          steps.push({ step: `任务「${t.title.trim()}」（前 ${ti} 个已建成）`, ok: false, detail: describeError(e) });
          stopped = '剩余任务草稿没有写入';
          break;
        }
      }
    }
    // ④ 清理暂存引用（契约 §inbox：采纳后前端对其 id 调 dismiss）。
    if (!stopped) {
      try {
        await api.dismissInbox(p.id, cand.id, cand.type, cand.title);
        steps.push({ step: '收件箱候选处理完（移出待分诊）', ok: true, detail: '' });
      } catch (e) {
        steps.push({ step: '收件箱候选处理', ok: false, detail: describeError(e) });
        stopped = '候选还留在收件箱，可稍后忽略';
      }
    }
    state.candidateEdits.delete(cand.id);
    closeInboxPreview(cand.id);
    // 缓存与画布同步重读：功能层（新功能+流程边）/任务库/收件箱。
    await Promise.all([refreshGraphMeta(p), refreshTaskLists(p.id), refreshInboxData()]);
    void refreshEvents();
    updateInboxBadge();
    if (state.page === 'inbox') await renderInboxView();
    if (state.page === 'canvas') renderCanvas();
    const okCount = steps.filter((s) => s.ok).length;
    if (quiet) return { steps, stopped };
    if (stopped) {
      openAdoptReportDialog(`采纳在第 ${okCount + 1} 步处停止，已完成步骤如下`, steps, stopped);
      toast('采纳失败即停止，已写入部分保留，详见弹窗清单。', 'err');
    } else {
      openAdoptReportDialog('采纳完成——功能图候选已按序落库', steps, null);
      toast(`采纳完成：新建 ${plan.features.length} 个功能、${plan.flowEdges.length} 条流程边、${plan.tasks.length} 个任务。`);
    }
    return { steps, stopped };
  }

  /** harvest 类候选采纳（M3 R6b，D30-1）：按序组合既有显式写端点——决策→memory/create
   *  （仅项目知识层）、坑→pit/create、待办→task/create。`onlyIndex` = 逐条采纳（D30-1
   *  「逐条采纳或整包采纳」的逐条面：单条落库后记会话内「已归档」标记）；null = 整包采纳
   *  （只跑还没归档的条目）。**失败即停逐条报**（与 spec 采纳流同款语义）：任何一条失败
   *  立即停止、已成功条目如实列出；全部归档后对候选 id 调 dismiss 清理暂存引用。绝不走
   *  AI 直写通道——组合的每一步都是契约里的显式写端点，与用户手动操作同一套写守卫。 */
  async function adoptHarvestCandidate(p: ProjectView, cand: SubmittedCandidate, onlyIndex: number | null, quiet = false)
    : Promise<{ steps: AdoptStep[]; stopped: string | null }> {
    const steps: AdoptStep[] = [];
    if (p.mode !== 'initialized') {
      toast('这个项目是只读打开：只读项目不写数据。先初始化项目档案，再回来采纳。', 'err');
      return { steps, stopped: '只读项目不写数据' };
    }
    const parsed = parseHarvestPayload(cand.payload);
    if (parsed.error) {
      // 采纳前严格校验不通过 = 还没有写入任何数据就停（零写判停，spec 采纳流同款）。
      const step: AdoptStep = { step: '采收条目完整性检查', ok: false, detail: parsed.error };
      if (!quiet) openAdoptReportDialog('采纳前检查没有通过（还没有写入任何数据）', [step], null);
      return { steps: [step], stopped: null };
    }
    const adoptedSet = new Set(state.harvestAdopted.get(cand.id) ?? []);
    const indices = onlyIndex !== null
      ? (adoptedSet.has(onlyIndex) ? [] : [onlyIndex])
      : parsed.items.map((_, i) => i).filter((i) => !adoptedSet.has(i));
    let stopped: string | null = null;
    for (const i of indices) {
      const item = parsed.items[i]!;
      const label = item.kind ? HARVEST_KIND_LABEL[item.kind] : '条目';
      try {
        if (item.kind === 'decision') {
          const r = await api.createMemory(p.id, memoryDraftOf(item));
          steps.push({ step: `决策「${item.title.trim()}」记入项目知识（${r.id}）`, ok: true, detail: '' });
        } else if (item.kind === 'pit') {
          const r = await api.createPit(p.id, pitDraftOf(item));
          steps.push({ step: `坑「${item.title.trim()}」登记到坑库（${r.id}）`, ok: true, detail: '' });
        } else if (item.kind === 'todo') {
          const r = await api.createTask(p.id, taskDraftOf(item));
          steps.push({ step: `待办「${item.title.trim()}」开成任务（${r.id}）`, ok: true, detail: '' });
        }
        adoptedSet.add(i);
      } catch (e) {
        steps.push({ step: `${label}「${item.title.trim()}」（前 ${steps.filter((x) => x.ok).length} 条已落库）`, ok: false, detail: describeError(e) });
        stopped = '为保护已写入的数据，后面的条目没有执行';
        break;
      }
    }
    state.harvestAdopted.set(cand.id, adoptedSet);
    // 全部归档 → 清理暂存引用（契约 §inbox：采纳后前端对其 id 调 dismiss；候选本体留在暂存可溯）。
    if (!stopped && adoptedSet.size === parsed.items.length) {
      try {
        await api.dismissInbox(p.id, cand.id, cand.type, cand.title);
        steps.push({ step: '收件箱候选处理完（移出待分诊）', ok: true, detail: '' });
      } catch (e) {
        steps.push({ step: '收件箱候选处理', ok: false, detail: describeError(e) });
        stopped = '候选还留在收件箱，可稍后忽略';
      }
    }
    // 缓存与页面同步重读：记忆/坑/任务/收件箱（画布坑角标数据源 pitLists 同步）。
    await Promise.all([refreshMemoryLists(p.id), refreshPitLists(p.id), refreshTaskLists(p.id), refreshInboxData()]);
    void refreshGraphMeta(p);
    void refreshEvents();
    updateInboxBadge();
    if (state.page === 'inbox') await renderInboxView();
    const okCount = steps.filter((s) => s.ok).length;
    if (quiet) return { steps, stopped };
    if (stopped) {
      openAdoptReportDialog(`会话采收采纳在第 ${okCount + 1} 步停下——已完成的条目如实列出`, steps, stopped);
      toast('采纳失败即停止，已写入部分保留，详见弹窗清单。', 'err');
    } else if (onlyIndex !== null && adoptedSet.size < parsed.items.length) {
      toast(`已归档 1 条（还剩 ${parsed.items.length - adoptedSet.size} 条待采纳）。`);
    } else if (onlyIndex !== null) {
      openAdoptReportDialog('会话采收采纳完成——最后一条已落库', steps, null);
    } else {
      openAdoptReportDialog('会话采收采纳完成，候选已按序写入', steps, null);
    }
    return { steps, stopped };
  }

  /** 「采纳」= 按 adopt.payload 组合既有写端点直接落库（契约 §inbox：不新增采纳端点）。
   *  落库后候选按数据现算消失；相关库缓存与画布同步重读。 */
  /** 返回 true=落库动作成功；false=没执行或失败（0.2.1 审查#6：批量采纳链据此判停，
   *  原实现内部吞错永远不外抛，外层「失败即停」是死分支，失败也报成已执行）。 */
  async function adoptCandidate(p: ProjectView, raw: InboxCandidate): Promise<boolean> {
    const c = candidateOf(raw);
    if (!adoptable(c) || p.mode !== 'initialized') return false;
    const adopt = c.adopt!;
    try {
      if (c.type === 'cluster') {
        const body = adopt.body as { name?: string; files?: string[] };
        const name = typeof body.name === 'string' ? body.name : '未命名功能';
        const files = Array.isArray(body.files) ? body.files : [];
        const res = await api.createFeature(p.id, name, files);
        if (res.initialized) p.mode = 'initialized';
        await refreshProject(p.id);
        toast(`已创建功能「${name}」（${res.id}，${files.length} 文件）`);
      } else if (c.type === 'docbind') {
        await api.bindSource(p.id, 'docs', null);
        toast('已解除失联的文档库绑定；如需重新绑定，请在文档库页重新选择目录。');
      } else if (c.type === 'docref') {
        const body = adopt.body as { id?: string; docs?: string[] };
        const id = typeof body.id === 'string' ? body.id : c.id.slice('docref:'.length);
        const docs = Array.isArray(body.docs) ? body.docs : [];
        await api.updateTask(p.id, id, { docs });
        void refreshGraphMeta(p);
        await refreshTaskLists(p.id);
        toast(`已清理「${id}」的失联文档引用`);
      } else if (c.type === 'pitverify') {
        const body = adopt.body as { id?: string; verify?: number };
        const id = typeof body.id === 'string' ? body.id : c.id.slice('pitverify:'.length);
        const verify = typeof body.verify === 'number' ? body.verify : 0;
        await api.updatePit(p.id, id, { verify });
        void refreshGraphMeta(p);
        await refreshPitLists(p.id);
        toast(`已给「${id}」记一次验证（第 ${verify} 次）`);
      } else if (c.type === 'conflict') {
        // conflict 采纳 = 复检该功能（契约 §inbox 规则表：adopt.endpoint = checks/run）——
        // 通过后基准前移，无 ≥2 份新改动预警即消（P4：汇总行与动作接通同一条真链路）。
        const fid = c.id.slice('conflict:'.length);
        const res = await api.runChecks(p.id, fid);
        const pass = res.results.filter((r) => r.ok).length;
        void refreshGraphMeta(p);
        void refreshChecksLists(p.id).catch(() => {});
        toast(`已复检「${fid}」：${pass} 条体检运行完成${pass > 0 ? '——通过后预警按新基准重新比对' : ''}`);
      } else {
        toast('该类候选不支持直接采纳，请用「改后采纳」到对应页面处理。', 'err');
        return false;
      }
      await refreshInboxData(true);
      return true;
    } catch (e) {
      toast(`采纳失败：${describeError(e)}`, 'err');
      return false;
    }
  }

  /** 「改后采纳」= 跳对应库页预填：聚簇 → 画布（详细模式 + 建功能抽屉预填文件与建议名）、
   *  docref/taskstall → 任务库开该任务详情、pitverify → 坑库开坑详情、docbind → 文档库页。 */
  function refineCandidate(p: ProjectView, raw: InboxCandidate) {
    const c = candidateOf(raw);
    if (c.type === 'cluster') {
      const body = (c.adopt?.body ?? {}) as { name?: string; files?: string[] };
      const files = Array.isArray(body.files) ? body.files : [];
      const name = typeof body.name === 'string' ? body.name : '';
      const dir = c.id.startsWith('cluster:') ? c.id.slice('cluster:'.length) : '';
      if (state.mode === 'badge') {
        applyMode('work');
        toast('已切到结构模式：文件与目录只在结构模式显示。');
      }
      setPage('canvas');
      if (dir && dir !== '.') selectCard(p.id, `dir:${dir}`);
      openCreateFeatureDraft(p, files, name);
      return;
    }
    if (c.type === 'docbind') {
      setPage('docs');
      toast('去文档库页重新绑定：把存放 markdown 的目录指给它（初始化项目可在画布初始化时写入）。');
      return;
    }
    const taskId = c.type === 'docref'
      ? (typeof (c.adopt?.body as { id?: unknown } | null)?.id === 'string' ? (c.adopt!.body as { id: string }).id : c.id.slice('docref:'.length))
      : c.id.slice('taskstall:'.length);
    if (c.type === 'pitverify') {
      const pitId = c.id.slice('pitverify:'.length);
      setPage('pits');
      void (async () => {
        await ensurePitLists();
        const hit = activePitRows().find((r) => r.pit.id === pitId);
        if (hit) openPitDrawer(hit.p, hit.pit);
        else toast('坑库里没有这条坑：它可能已被删除或改号。', 'err');
      })();
      return;
    }
    setPage('tasks');
    void (async () => {
      await ensureTaskLists();
      const hit = activeTaskRows().find((r) => r.task.id === taskId);
      if (hit) openTaskDrawer(hit.p, hit.task);
      else toast('任务库里没有这条任务：它可能已被删除。', 'err');
    })();
  }

  /** 「忽略」= inbox/dismiss 真链路落盘（指纹进 inbox.json），候选从列表消失、进已忽略区。 */
  async function dismissCandidate(p: ProjectView, raw: InboxCandidate) {
    const c = candidateOf(raw);
    try {
      await api.dismissInbox(p.id, c.id, c.type, c.title);
      void refreshGraphMeta(p); // inbox.json 落盘 → 未提交数跟上
      toast('已忽略；同类候选不再提醒（已忽略的可在这页底部查看）。');
      await refreshInboxData(true);
    } catch (e) {
      toast(`忽略失败：${describeError(e)}`, 'err');
    }
  }

  /** 待分诊快捷分诊（原型 :1904 口径）：tri 快捷改写回（task/update 真链路，与任务库详情同款）。 */
  async function quickTriage(p: ProjectView, id: string, tri: string) {
    try {
      await api.updateTask(p.id, id, { tri });
      void refreshGraphMeta(p);
      await refreshTaskLists(p.id);
      toast(`「${id}」分诊改为「${tri}」`);
      await refreshInboxData(true);
    } catch (e) {
      toast(`分诊失败：${describeError(e)}`, 'err');
    }
  }

  // ---- P4 收件箱：扫描基线 / 「仓库已变」黄条 / 批量条 / 画布候选预览层 ----
  // 黄条复用冲突预警的机制与呈现语言（生成后的确定性比对，只加提示不自动丢弃）：
  // 候选时刻之后出现图结构事件（scan/struct/feature/flow，inbox.ts GRAPH_EVENT_KINDS）即亮。 ----

  /** 候选卡的「仓库已变」黄条（P4）：候选 at 之后仓库有图结构改动 → 琥珀黄条提示核对，
   *  候选保留不动（不自动丢弃——与冲突预警「结论可能已过期」同款口径）。 */
  function inboxStaleBanner(p: ProjectView, at: string): HTMLElement | null {
    const hit = repoChangedSince(at, state.events.get(p.id) ?? []);
    if (!hit) return null;
    const b = el(doc, 'div', 'am-warn am-cstale',
      `此候选生成后仓库有改动（${hit.sum}）——采纳前建议核对：仓库可能已经和生成时不一样。候选先留着，不会自动丢弃。`);
    b.dataset.role = 'cand-stale';
    b.title = `${hit.at.replace('T', ' ').slice(0, 16)} · ${hit.kind}`;
    return b;
  }

  /** 候选卡的「基于哪次扫描生成」行（P4）：候选时刻之前最后一条 scan 事件 → 白话行；
   *  没有扫描记录 → 如实说明（不臆断）。 */
  function inboxBaselineNote(p: ProjectView, at: string): HTMLElement {
    const line = scanBaselineLine(at, state.events.get(p.id) ?? []);
    const n = el(doc, 'div', 'am-note am-cbase', line ?? '生成时无扫描记录。');
    n.dataset.role = 'cand-baseline';
    return n;
  }

  /** 批量条（P4）：全部采纳 / 按类型采纳 / 忽略全部——只对可写项目且有候选时出现。
   *  （0.2.1 用词归一：按钮从「丢弃全部」改「忽略全部」，与单卡「忽略」同词——实机走查发现。）
   *  丢弃走确认弹窗（批量 dismiss 是真写，误触代价高）；按类型列出当前候选区的类型与计数。 */
  function inboxBulkBar(): HTMLElement | null {
    const writable = activeProjects().some((p) => p.mode === 'initialized');
    if (!writable) return null;
    const bar = el(doc, 'div', 'am-inbox-bulk');
    bar.dataset.role = 'inbox-bulk';
    const adoptAll = button('全部采纳', () => void bulkAdoptInbox());
    adoptAll.dataset.role = 'bulk-adopt-all';
    bar.append(adoptAll);
    const menu = el(doc, 'details', 'am-bulk-menu');
    const summary = el(doc, 'summary', '', '按类型采纳');
    menu.append(summary);
    const types = new Map<string, number>();
    for (const p of activeProjects()) {
      const r = state.inboxLists.get(p.id);
      if (!r || p.mode !== 'initialized') continue;
      for (const c of r.candidates) types.set(c.type, (types.get(c.type) ?? 0) + 1);
      for (const s of r.submitted ?? []) types.set(s.type, (types.get(s.type) ?? 0) + 1);
    }
    if (!types.size) {
      menu.append(el(doc, 'div', 'am-note', '（现在没有候选）'));
    }
    for (const [type, n] of [...types.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const row = button(`${inboxTypeName(type)}（${n} 条）`, () => void bulkAdoptInbox(type));
      row.dataset.role = 'bulk-adopt-type';
      row.dataset.bulkType = type;
      menu.append(row);
    }
    bar.append(menu);
    const dropAll = button('忽略全部', () => {
      const n = activeProjects().reduce((sum, p) => {
        const r = state.inboxLists.get(p.id);
        return sum + (p.mode === 'initialized' && r ? r.candidates.length + (r.submitted ?? []).length : 0);
      }, 0);
      if (!n) {
        toast('没有可忽略的候选。');
        return;
      }
      const dlg = openDialog(doc, ui.root, {
        title: `把 ${n} 条候选全部忽略？`,
        body: [el(doc, 'p', 'am-dlg-p', `忽略后候选从收件箱移除（可在已忽略区查看）；满足条件的规则候选之后仍会出现。此操作有写前快照兜底。`)],
        danger: true,
        confirmText: '全部忽略',
      });
      void dlg.result.then((r) => {
        if (r !== 'confirm') return;
        void bulkDismissInbox();
      });
    });
    dropAll.dataset.role = 'bulk-drop-all';
    bar.append(dropAll);
    return bar;
  }

  /** 批量采纳的分派项：submitted 候选走对应采纳链（quiet），规则候选走 adoptCandidate。 */
  interface BulkItem { p: ProjectView; s?: SubmittedCandidate; c?: InboxCandidate }

  function bulkItemsFor(type?: string): BulkItem[] {
    const items: BulkItem[] = [];
    for (const p of activeProjects()) {
      const r = state.inboxLists.get(p.id);
      if (!r || p.mode !== 'initialized') continue;
      for (const s of r.submitted ?? []) {
        if (!type || s.type === type) items.push({ p, s });
      }
      for (const c of r.candidates) {
        if (!type || c.type === type) items.push({ p, c });
      }
    }
    return items;
  }

  /** 批量采纳（P4）：逐条按既有单条链路执行（失败即停——一条停，后面的不再执行，与单条
   *  「保护已写数据」同语义）；规则候选结果以提示条如实报（它们本就是 toast 面）。执行完
   *  一个汇总弹窗逐候选逐段报（quiet 复用：不弹中间弹窗）。 */
  async function bulkAdoptInbox(type?: string): Promise<void> {
    const items = bulkItemsFor(type);
    if (!items.length) {
      toast(type ? `没有「${inboxTypeName(type)}」类的候选。` : '没有候选可采纳。');
      return;
    }
    const report: { title: string; steps: AdoptStep[]; stopped: string | null }[] = [];
    for (const it of items) {
      const title = it.s?.title ?? it.c?.title ?? (it.c?.id ?? '');
      if (it.s?.type === 'spec') {
        const r = await adoptSpecCandidate(it.p, it.s, true);
        report.push({ title, steps: r.steps, stopped: r.stopped });
        if (r.stopped) break;
      } else if (it.s?.type === 'generate') {
        const r = await adoptGenerateCandidate(it.p, it.s, true);
        report.push({ title, steps: r.steps, stopped: r.stopped });
        if (r.stopped) break;
      } else if (it.s?.type === 'canvas-note') {
        // 画布意图（P5）：整包开成任务（与 harvest 整包采纳同一条链，失败即停）。
        const r = await adoptNoteCandidate(it.p, it.s, null, true);
        report.push({ title, steps: r.steps, stopped: r.stopped });
        if (r.stopped) break;
      } else if (it.s) {
        const r = await adoptHarvestCandidate(it.p, it.s, null, true);
        report.push({ title, steps: r.steps, stopped: r.stopped });
        if (r.stopped) break;
      } else if (it.c) {
        const ok = await adoptCandidate(it.p, it.c);
        if (ok) {
          report.push({ title, steps: [{ step: '已执行采纳动作（结果见提示条）', ok: true, detail: '' }], stopped: null });
        } else {
          report.push({ title, steps: [{ step: '采纳', ok: false, detail: '落库动作未完成（详见提示条）' }], stopped: '采纳失败' });
          break;
        }
      }
    }
    const steps: AdoptStep[] = [];
    for (const r of report) {
      steps.push({ step: `候选「${r.title}」`, ok: !r.stopped, detail: r.stopped ? `在这一条停下：${r.stopped}` : `${r.steps.filter((s) => s.ok).length} 步完成` });
      steps.push(...r.steps);
    }
    const okCount = report.filter((r) => !r.stopped).length;
    const stoppedMsg = report.find((r) => r.stopped)?.stopped ?? null;
    openAdoptReportDialog(
      stoppedMsg
        ? `批量采纳在「${report[okCount]?.title ?? ''}」处停止，之前的候选已写入`
        : `批量采纳完成：${okCount} 条候选全部写入`,
      steps,
      stoppedMsg,
    );
  }

  /** 批量丢弃（P4）：逐条 inbox/dismiss 真链路（与单条忽略同一写守卫）；失败即停逐条报。 */
  async function bulkDismissInbox(): Promise<void> {
    const items = bulkItemsFor();
    let n = 0;
    let stopped: string | null = null;
    for (const it of items) {
      try {
        if (it.s) await api.dismissInbox(it.p.id, it.s.id, it.s.type, it.s.title);
        else if (it.c) await api.dismissInbox(it.p.id, it.c.id, it.c.type, it.c.title);
        n += 1;
      } catch (e) {
        stopped = `第 ${n + 1} 条忽略失败：${describeError(e)}`;
        break;
      }
    }
    await refreshInboxData(true);
    updateInboxBadge();
    // 视图同步重渲（首跑探针定位）：批量忽略后候选区/暂存区即刻回落，不留已处理的旧卡在页上。
    if (state.page === 'inbox') await renderInboxView();
    if (stopped) toast(`批量忽略在第 ${n + 1} 条停下：已忽略 ${n} 条。${stopped}`, 'err');
    else toast(`已忽略 ${n} 条候选（已忽略区可查）。`);
  }

  // ---- 画布候选预览层（P4）：功能候选以半透明叠加层浮在画布上（不动真库）；
  // 拖文件换归属 / 划掉流程边 / 圈文件进功能——每个操作记进 candidateEdits 同一份结构化
  // 纠正清单（原稿 payload 恒不变，EditHere「批注不遮原图」），「提交纠正并采纳」一次完成。 ----

  function closeInboxPreview(candidateId?: string): void {
    if (candidateId && state.inboxPreview && state.inboxPreview.candidateId !== candidateId) return;
    state.inboxPreview = null;
    ui.body.querySelector('[data-role="iprev"]')?.remove();
  }

  function openInboxPreview(p: ProjectView, cand: SubmittedCandidate): void {
    state.inboxPreview = { projectId: p.id, candidateId: cand.id };
    setPage('canvas');
    renderInboxPreviewLayer();
  }

  /** 预览层当前候选回取（候选被采纳/丢弃后自动收层）。 */
  function previewCandidate(): { p: ProjectView; cand: SubmittedCandidate } | null {
    const prev = state.inboxPreview;
    if (!prev) return null;
    const p = find(prev.projectId);
    const cand = p ? (state.inboxLists.get(p.id)?.submitted ?? []).find((s) => s.id === prev.candidateId) : undefined;
    if (!p || !cand || cand.type !== 'generate') return null;
    return { p, cand };
  }

  function renderInboxPreviewLayer(): void {
    const hit = previewCandidate();
    let layer = ui.body.querySelector('[data-role="iprev"]') as HTMLElement | null;
    if (!hit) {
      layer?.remove();
      if (state.inboxPreview) state.inboxPreview = null;
      return;
    }
    if (!layer) {
      layer = el(doc, 'div', 'am-iprev');
      layer.dataset.role = 'iprev';
      ui.body.append(layer);
    }
    buildInboxPreview(layer, hit.p, hit.cand);
  }

  /** 预览层面板构建（每次纠正后整体重建——纠正动作都是按钮/拖拽触发，无打字焦点问题；
  *  名字/描述的 contenteditable 在 blur 时才写纠正并重建）。 */
  function buildInboxPreview(layer: HTMLElement, p: ProjectView, cand: SubmittedCandidate): void {
    const parsed = parseGeneratePayload(cand.payload);
    const edits = state.candidateEdits.get(cand.id) ?? emptyEdits();
    const plan = applyGenerateEdits(parsed, edits);
    layer.replaceChildren();
    const head = el(doc, 'div', 'am-iprev-h');
    head.append(el(doc, 'span', 'am-pill tone-ok', '功能候选 · 预览'));
    head.append(el(doc, 'span', 'am-iprev-t', cand.title));
    const closeBtn = el(doc, 'button', 'am-btn am-iprev-x', '放弃预览');
    closeBtn.type = 'button';
    closeBtn.dataset.role = 'iprev-close';
    closeBtn.addEventListener('click', () => {
      closeInboxPreview();
      toast('已退出预览：候选原样留在收件箱，没有写入任何数据。');
    });
    head.append(closeBtn);
    layer.append(head);
    layer.append(el(doc, 'div', 'am-iprev-note',
      '候选预览：叠加层仅为预览，画布与项目数据不变。可直接调整归属、移除流程边、圈选文件，修改将记入纠正清单。'));
    // 候选功能卡列表（纠正后形态呈现：移除的文件不再出现——原稿在收件箱卡上原样可查）。
    const featsBox = el(doc, 'div', 'am-iprev-feats');
    plan.features.forEach((f, i) => {
      const card = el(doc, 'div', 'am-iprev-f');
      card.dataset.role = 'iprev-feat';
      card.dataset.featIdx = String(i);
      const nm = el(doc, 'span', 'am-iprev-fname', f.name);
      nm.contentEditable = 'true';
      nm.spellcheck = false;
      nm.dataset.role = 'iprev-fname';
      nm.title = '点字即改：功能名';
      nm.addEventListener('blur', () => {
        const v = (nm.textContent ?? '').trim();
        const e = ensureEdits(state.candidateEdits, cand.id);
        const orig = parsed.features[i]?.name ?? '';
        if (v && v !== orig) e.features[String(i)] = { ...e.features[String(i)], name: v, removedFiles: e.features[String(i)]?.removedFiles ?? [], addedFiles: e.features[String(i)]?.addedFiles ?? [] };
        else delete e.features[String(i)]?.name;
        renderInboxPreviewLayer();
      });
      const nmRow = el(doc, 'div', 'am-iprev-frow');
      nmRow.append(nm);
      card.append(nmRow);
      const ds = el(doc, 'span', 'am-iprev-fdesc', f.description || '（没有描述）');
      ds.contentEditable = 'true';
      ds.spellcheck = false;
      ds.dataset.role = 'iprev-fdesc';
      ds.title = '点字即改：描述';
      ds.addEventListener('blur', () => {
        const v = (ds.textContent ?? '').trim();
        const e = ensureEdits(state.candidateEdits, cand.id);
        const orig = parsed.features[i]?.description ?? '';
        const cur = e.features[String(i)];
        if (v !== orig) e.features[String(i)] = { name: cur?.name, description: v, removedFiles: cur?.removedFiles ?? [], addedFiles: cur?.addedFiles ?? [] };
        else if (cur) delete cur.description;
        renderInboxPreviewLayer();
      });
      const dsRow = el(doc, 'div', 'am-iprev-frow');
      dsRow.append(ds);
      card.append(dsRow);
      const chips = el(doc, 'div', 'am-iprev-chips');
      chips.dataset.role = 'iprev-chips';
      for (const file of f.files) {
        const chip = el(doc, 'span', 'am-iprev-chip', file);
        chip.draggable = true;
        chip.dataset.file = file;
        chip.title = '拖到另一个候选功能卡上 = 换归属';
        chip.addEventListener('dragstart', (ev) => {
          ev.dataTransfer?.setData('text/plain', JSON.stringify({ file, from: i }));
          if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
        });
        chips.append(chip);
      }
      card.append(chips);
      // 圈选放入：池里选中的文件放进这个功能（纠正 addedFiles）。
      const put = button('放入所选', () => {
        if (!poolSel.size) return;
        const e = ensureEdits(state.candidateEdits, cand.id);
        const cur = e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
        const added = [...cur.addedFiles];
        for (const file of poolSel) if (!plan.features[i]!.files.includes(file) && !added.includes(file)) added.push(file);
        e.features[String(i)] = { name: cur.name, description: cur.description, removedFiles: cur.removedFiles, addedFiles: added };
        poolSel.clear();
        renderInboxPreviewLayer();
      });
      put.dataset.role = 'iprev-put';
      put.title = '把下方圈选的文件放进这个功能';
      card.append(put);
      // 拖拽落点：拖进来的文件换归属（removedFiles + addedFiles 成对记）。
      card.addEventListener('dragover', (ev) => ev.preventDefault());
      card.addEventListener('drop', (ev) => {
        ev.preventDefault();
        let data: { file?: string; from?: number } = {};
        try { data = JSON.parse(ev.dataTransfer?.getData('text/plain') ?? '{}') as { file?: string; from?: number }; } catch { /* 非候选拖入忽略 */ }
        if (typeof data.file !== 'string' || typeof data.from !== 'number' || data.from === i) return;
        const e = ensureEdits(state.candidateEdits, cand.id);
        const src = e.features[String(data.from)] ?? { removedFiles: [], addedFiles: [] };
        e.features[String(data.from)] = {
          name: src.name, description: src.description,
          removedFiles: [...new Set([...src.removedFiles, data.file])],
          addedFiles: src.addedFiles.filter((x) => x !== data.file),
        };
        const dst = e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
        e.features[String(i)] = {
          name: dst.name, description: dst.description,
          removedFiles: dst.removedFiles.filter((x) => x !== data.file),
          addedFiles: [...new Set([...dst.addedFiles, data.file!])],
        };
        renderInboxPreviewLayer();
      });
      featsBox.append(card);
    });
    layer.append(featsBox);
    // 流程边列表（划掉 = droppedEdges 记录，原稿边恒在清单里可恢复）。
    if (plan.flowEdges.length || parsed.flowEdges.length) {
      const edgesBox = el(doc, 'div', 'am-iprev-edges');
      edgesBox.dataset.role = 'iprev-edges';
      edgesBox.append(el(doc, 'div', 'am-ish', `流程边 ${plan.flowEdges.length}`));
      plan.flowEdges.forEach((e, _i) => {
        const origIdx = parsed.flowEdges.indexOf(e); // plan 边来自 parsed 引用过滤，引用相等可定位原稿下标
        const row = el(doc, 'div', 'am-iprev-e');
        row.dataset.role = 'iprev-edge';
        row.append(el(doc, 'span', 'am-iprev-elabel', e.label || `${e.from} → ${e.to}`));
        row.append(el(doc, 'span', 'am-iprev-enodes', `${e.from} → ${e.to}`));
        const dropBtn = button(edits.droppedEdges.includes(origIdx) ? '恢复' : '划掉', () => {
          const ed = ensureEdits(state.candidateEdits, cand.id);
          if (ed.droppedEdges.includes(origIdx)) ed.droppedEdges = ed.droppedEdges.filter((x) => x !== origIdx);
          else ed.droppedEdges = [...ed.droppedEdges, origIdx];
          renderInboxPreviewLayer();
        });
        dropBtn.dataset.role = 'iprev-edge-toggle';
        row.append(dropBtn);
        edgesBox.append(row);
      });
      layer.append(edgesBox);
    }
    // 未归属文件池（圈文件进功能的素材：画布上有、不属于任何功能的文件）。
    const covered = new Set<string>();
    for (const f of p.graph.features) for (const file of f.files) covered.add(file);
    const poolFiles = p.graph.nodes
      .filter((n) => n.kind === 'file')
      .map((n) => n.key.slice('file:'.length))
      .filter((file) => !covered.has(file));
    const pool = el(doc, 'div', 'am-iprev-pool');
    pool.dataset.role = 'iprev-pool';
    pool.append(el(doc, 'div', 'am-ish', `未归属文件 ${poolFiles.length}（圈进功能用）`));
    const poolSel = previewPoolSel;
    const chipsRow = el(doc, 'div', 'am-iprev-pchips');
    chipsRow.dataset.role = 'iprev-pchips';
    for (const file of poolFiles) {
      const chip = el(doc, 'span', `am-iprev-pchip${poolSel.has(file) ? ' sel' : ''}`, file);
      chip.dataset.file = file;
      chip.dataset.role = 'iprev-pchip';
      chip.title = '点选（可多选）后点功能卡上的「放入所选」';
      chip.addEventListener('click', () => {
        if (poolSel.has(file)) poolSel.delete(file);
        else poolSel.add(file);
        chip.classList.toggle('sel', poolSel.has(file));
      });
      chipsRow.append(chip);
    }
    pool.append(chipsRow);
    // 橡皮筋圈选（「圈文件」）：在池容器按下拖框，松开时框内文件全选。
    let rubber: HTMLElement | null = null;
    let start: { x: number; y: number } | null = null;
    chipsRow.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).dataset.role === 'iprev-pchip') return;
      start = { x: ev.clientX, y: ev.clientY };
      rubber = el(doc, 'div', 'am-iprev-rubber');
      chipsRow.append(rubber);
      chipsRow.setPointerCapture(ev.pointerId);
    });
    chipsRow.addEventListener('pointermove', (ev) => {
      if (!rubber || !start) return;
      const x = Math.min(start.x, ev.clientX);
      const y = Math.min(start.y, ev.clientY);
      rubber.style.left = `${x - chipsRow.getBoundingClientRect().left + chipsRow.scrollLeft}px`;
      rubber.style.top = `${y - chipsRow.getBoundingClientRect().top + chipsRow.scrollTop}px`;
      rubber.style.width = `${Math.abs(ev.clientX - start.x)}px`;
      rubber.style.height = `${Math.abs(ev.clientY - start.y)}px`;
    });
    chipsRow.addEventListener('pointerup', (ev) => {
      rubber?.remove();
      rubber = null;
      if (!start) return;
      const r = { l: Math.min(start.x, ev.clientX), t: Math.min(start.y, ev.clientY), r: Math.max(start.x, ev.clientX), b: Math.max(start.y, ev.clientY) };
      start = null;
      for (const chip of Array.from(chipsRow.querySelectorAll<HTMLElement>('.am-iprev-pchip'))) {
        const b = chip.getBoundingClientRect();
        const hitBox = b.left < r.r && b.right > r.l && b.top < r.b && b.bottom > r.t;
        if (hitBox) {
          poolSel.add(chip.dataset.file ?? '');
          chip.classList.add('sel');
        }
      }
    });
    layer.append(pool);
    // 纠正清单条（结构化纠正清单：原稿与纠正分离的 diff 逐条 + 提交/放弃）。
    const cor = el(doc, 'div', 'am-iprev-cor');
    cor.dataset.role = 'iprev-corrections';
    const count = editsCount(edits);
    const lines = editsLines(edits, parsed);
    const label = el(doc, 'span', 'am-iprev-count', count
      ? `纠正 ${count} 处（采纳时按纠正写入）`
      : '未作纠正，提交后按原稿采纳');
    label.dataset.role = 'iprev-count';
    cor.append(label);
    if (lines.length) {
      const det = el(doc, 'details', 'am-iprev-list');
      det.append(el(doc, 'summary', '', `纠正清单 ${lines.length} 条`));
      for (const line of lines) det.append(el(doc, 'div', 'am-iprev-line', line));
      cor.append(det);
    }
    const submitBtn = button(count ? '提交纠正并采纳' : '提交（按原稿采纳）', () => void submitPreviewAdoption(), true);
    submitBtn.dataset.role = 'iprev-submit';
    cor.append(submitBtn);
    layer.append(cor);
    if (parsed.parseError) {
      layer.append(el(doc, 'div', 'am-warn', `AI 原文解析失败（${parsed.parseError}），原文已附在候选中，请核对后采纳。`));
    }
  }

  /** 「提交纠正并采纳」：按纠正清单落库（与「直接采纳」同一落库链路）；成功后收层。 */
  async function submitPreviewAdoption(): Promise<void> {
    const hit = previewCandidate();
    if (!hit) return;
    closeInboxPreview();
    await adoptGenerateCandidate(hit.p, hit.cand);
  }

  async function renderInboxView() {
    const view = ui.inboxView;
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '收件箱'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    await refreshInboxData();
    if (state.page !== 'inbox') return; // 加载期间用户已切走
    // 事件缓存先刷到最新（P4）：扫描基线行与「仓库已变」黄条的判定素材——候选现算、事件
    // 同拍现算，采纳产生的写事件即时反映到黄条（与收件箱数据同一次进场刷新）。
    await Promise.all(activeProjects().filter((p) => p.mode === 'initialized').map(async (p) => {
      try {
        state.events.set(p.id, (await api.events(p.id)).events);
      } catch {
        // 拉不到就用既有缓存兜底（黄条口径退回上一拍，不阻塞页面）。
      }
    }));
    if (state.page !== 'inbox') return;
    // 防重复黄条（0.2.0 P4，F12）素材 = 任务/需求两份既有缓存（现算零新端点）：进场补齐。
    await Promise.all([ensureTaskLists(), ensureDocLists()]);
    if (state.page !== 'inbox') return;
    const rows = activeInboxRows();
    // 0.2.1 缺陷修复（审查#1 高）：多项目聚合后按项目标记每条候选/暂存/待分诊——各项目 id 独立
    // 编号（t1/F1 跨项目撞车常见），此前按 id 反查恒命中第一个项目，同 id 时动作会写错项目仓。
    const agg = mergeInbox(rows.map((r) => {
      for (const c of r.result.candidates) c.project = r.p.id;
      for (const s of r.result.submitted ?? []) (s as { project?: string }).project = r.p.id;
      for (const t of r.result.triage) (t as { project?: string }).project = r.p.id;
      return r.result;
    }));
    const head = el(doc, 'div', 'am-ph', '收件箱');
    const allReadonly = activeProjects().length > 0 && activeProjects().every((p) => p.mode !== 'initialized');
    const desc = el(
      doc, 'div', 'am-pd',
      '汇集待分诊事项：自动生成的候选、AI 起草的需求与待分诊任务；可采纳、修改后采纳或忽略。'
        + `${state.active.length > 1 ? ` · 显示 ${state.active.map((id) => find(id)?.name ?? id).join('、')}` : ''}`,
    );
    const listEl = el(doc, 'div', 'am-inbox');
    if (allReadonly) {
      listEl.append(el(doc, 'div', 'am-warn', '已打开的项目均为只读，无收件箱。'));
    }
    // 批量条（P4）：全部采纳 / 按类型采纳 / 忽略全部（只读项目与零候选时不出假按钮）。
    const bulk = inboxBulkBar();
    if (bulk) listEl.append(bulk);
    // （0.2.1 重排如实注记：「候选」整段从页首挪到「待分诊」之前——实机走查发现用户自己发
    // 的画布意图/起草/采收卡被几十条派生候选压在页尾，要滚很久才看到；现在显式送来的卡先出，
    // 现算候选殿后。断言按 data-role 定位，不受顺序影响。）
    // 暂存候选区（M3 R2，D22-2；P4 起 spec=需求包大卡 / generate=功能候选卡 / canvas-note=
    // 画布意图卡（P5）/ review=模型复核参考卡（P8 第二意见）/ 其余=会话采收）：宿主 agent 经显式通道送来的候选；采纳 = 前端按序
    // 组合既有显式写端点（失败即停逐条报），绝不走 AI 直写通道。卡顶 = 类型徽标 + 标题 +
    // 摘要 + 「采纳后会发生什么」汇总行 +「基于哪次扫描生成」行 +「仓库已变」黄条（复用冲突
    // 预警机制，不自动丢弃）。
    const specSubs = agg.submitted.filter((s) => s.type === 'spec');
    const genSubs = agg.submitted.filter((s) => s.type === 'generate');
    const noteSubs = agg.submitted.filter((s) => s.type === 'canvas-note');
    const reviewSubs = agg.submitted.filter((s) => s.type === 'review');
    const harvestSubs = agg.submitted.filter((s) => s.type !== 'spec' && s.type !== 'generate' && s.type !== 'canvas-note' && s.type !== 'review');
    if (specSubs.length) {
      listEl.append(el(doc, 'div', 'am-ish', `需求起草 ${specSubs.length}`));
      for (const s of specSubs) {
        const row = rows.find((r) => r.p.id === ((s as { project?: string }).project || r.p.id) && (r.result.submitted ?? []).some((x) => x.id === s.id));
        const parsed = parseSpecPayload(s.payload);
        const edits = state.candidateEdits.get(s.id);
        const removed = new Set(edits?.removedAcc ?? []);
        const card = el(doc, 'div', 'am-cand spec');
        card.dataset.role = 'inbox-sub';
        card.dataset.candId = s.id;
        card.dataset.candType = s.type;
        const hd = el(doc, 'div', 'am-cand-h');
        hd.append(el(doc, 'span', `am-pill tone-${inboxTypeTone(s.type)}`, inboxTypeName(s.type)));
        // 需求稿标题点字即改（EditHere：原稿不动，改动作记纠正清单，采纳时应用）。
        const ttl = el(doc, 'span', 't', s.title);
        ttl.dataset.role = 'sub-title';
        ttl.contentEditable = 'true';
        ttl.spellcheck = false;
        ttl.title = '点字即改：需求稿标题';
        ttl.addEventListener('blur', () => {
          const v = (ttl.textContent ?? '').trim();
          const e = ensureEdits(state.candidateEdits, s.id);
          if (v && v !== s.title) e.title = v;
          else delete e.title;
          syncSpecWillLine(card, parsed, e);
        });
        hd.append(ttl);
        if (row && state.active.length > 1) {
          const p = row.p;
          const dot = el(doc, 'span', 'am-pdot');
          dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
          hd.append(dot);
        }
        card.append(hd);
        card.append(el(doc, 'div', 'am-cand-s', SUBMITTED_TYPE_HINT[s.type]
          ?? 'agent 提交的候选，逐项确认后生效；不需要可忽略并重新起草。'));
        card.append(inboxBaselineNote(row!.p, s.at));
        const stale = inboxStaleBanner(row!.p, s.at);
        if (stale) card.append(stale);
        // 防重复明示（0.2.0 P4，F12）：这份需求稿当前关联的功能（需求归属 + 验收条目归属 +
        // 任务草稿计划）上「已有任务/需求」黄条——提需求前先看到，点名字查看。
        {
          const assoc: string[] = [];
          const pushId = (raw: string) => {
            const id = raw.trim();
            if (id && !id.includes(':') && !assoc.includes(id)) assoc.push(id);
          };
          for (const m of parsed.spec.mounts ?? []) pushId(m.startsWith('feature:') ? m.slice('feature:'.length) : m);
          for (const a of parsed.acceptance) pushId(a.feature);
          for (const t of parsed.tasks) for (const x of t.planned ?? []) pushId(x);
          for (const bar of dupWarnNodes(row!.p, assoc)) card.append(bar);
        }
        // 「采纳后会发生什么」汇总行（纠正后数值——剔除条目即时反映）。
        const will = specWillLine(parsed, edits ?? null);
        will.dataset.role = 'cand-will';
        card.append(will);
        // 预览行（既有断言面：四件汇总）+ 证据行（逐条核对用）。
        const prev = el(doc, 'ul', 'am-cand-ev');
        prev.dataset.role = 'sub-preview';
        for (const line of specPreviewLines(parsed)) prev.append(el(doc, 'li', '', line));
        card.append(prev);
        const ev = specEvidenceLines(parsed);
        if (ev.length) {
          const ul = el(doc, 'ul', 'am-cand-ev');
          for (const line of ev) ul.append(el(doc, 'li', '', line));
          card.append(ul);
        }
        // 需求稿正文（md 渲染，P4 大卡）+ 澄清问题。
        const bodyText = parsed.spec.body?.trim() ?? '';
        if (bodyText) {
          const bodyBox = el(doc, 'div', 'am-sub-body');
          bodyBox.dataset.role = 'sub-body';
          bodyBox.append(renderMarkdownBody(doc, bodyText, { emptyNote: '（需求稿正文为空）' }));
          card.append(bodyBox);
        }
        if (parsed.questions.length) {
          const qBox = el(doc, 'div', 'am-sub-q');
          qBox.dataset.role = 'sub-questions';
          qBox.append(el(doc, 'div', 'am-ish2', `澄清问题 ${parsed.questions.length} 条（采纳前请先确认）`));
          const qul = el(doc, 'ul', 'am-cand-ev');
          for (const q of parsed.questions) qul.append(el(doc, 'li', '', q));
          qBox.append(qul);
          card.append(qBox);
        }
        // 验收标准草稿区（勾选=保留；取消勾=剔除记纠正清单；场景级/单元级徽标 P7 两级制）。
        if (parsed.acceptance.length) {
          const accBox = el(doc, 'div', 'am-sub-acc');
          accBox.dataset.role = 'sub-acceptance';
          accBox.append(el(doc, 'div', 'am-ish2', `验收标准草稿 ${parsed.acceptance.length} 条（取消勾选 = 剔除这条，采纳时按勾选落库）`));
          parsed.acceptance.forEach((a, i) => {
            const line = el(doc, 'div', `am-sub-accrow${removed.has(i) ? ' cut' : ''}`);
            line.dataset.role = 'sub-accrow';
            line.dataset.accIdx = String(i);
            const cb = el(doc, 'input', 'am-sub-accchk') as HTMLInputElement;
            cb.type = 'checkbox';
            cb.checked = !removed.has(i);
            cb.dataset.role = 'sub-accchk';
            cb.title = '勾选 = 采纳这条；取消勾选 = 剔除（原稿保留，采纳时不写这条）';
            cb.addEventListener('change', () => {
              const e = ensureEdits(state.candidateEdits, s.id);
              if (cb.checked) e.removedAcc = e.removedAcc.filter((x) => x !== i);
              else if (!e.removedAcc.includes(i)) e.removedAcc = [...e.removedAcc, i];
              line.classList.toggle('cut', !cb.checked);
              syncSpecWillLine(card, parsed, e);
            });
            const lbl = el(doc, 'label', 'am-sub-acctext');
            lbl.append(cb);
            lbl.append(el(doc, 'span', '', `验收 ${i + 1} → ${a.feature.trim() || '（未指功能）'}：${a.text.trim()}`));
            line.append(lbl);
            if (a.level === 'scenario' || a.level === 'unit') {
              const lv = el(doc, 'span', `am-pill ${a.level === 'scenario' ? 'tone-info' : ''} am-sub-level`,
                a.level === 'scenario' ? '场景级' : '单元级');
              lv.title = a.level === 'scenario'
                ? '场景级：用户视角的操作链路，e2e/真浏览器复跑，验收主依据。'
                : '单元级：代码测试命令，辅助依据。';
              line.append(lv);
            }
            if (a.check?.trim()) line.append(el(doc, 'span', 'am-sub-acccheck', `可体检：${a.check.trim()}`));
            else line.append(el(doc, 'span', 'am-sub-acccheck dim', '人工验收'));
            accBox.append(line);
          });
          card.append(accBox);
        }
        // 任务拆解草稿区（挂载建议：影响功能 / 文件 / 文档）。
        if (parsed.tasks.length) {
          const tBox = el(doc, 'div', 'am-sub-tasks');
          tBox.dataset.role = 'sub-tasks';
          tBox.append(el(doc, 'div', 'am-ish2', `任务拆解草稿 ${parsed.tasks.length} 条`));
          parsed.tasks.forEach((t, i) => {
            const mount: string[] = [];
            if (t.planned?.length) mount.push(`影响 ${t.planned.join('、')}`);
            if (t.files?.length) mount.push(`文件 ${t.files.join('、')}`);
            if (t.docs?.length) mount.push(`文档 ${t.docs.join('、')}`);
            const line = el(doc, 'div', 'am-sub-taskrow');
            line.dataset.role = 'sub-taskrow';
            line.append(el(doc, 'span', '', `任务 ${i + 1}「${t.title.trim()}」${mount.length ? `（${mount.join(' · ')}）` : ''}`));
            tBox.append(line);
          });
          card.append(tBox);
        }
        if (parsed.error) {
          const warn = el(doc, 'div', 'am-warn', `这份候选包不完整，暂不能采纳（可忽略后让它重新起草）：${parsed.error}`);
          card.append(warn);
        }
        card.append(el(doc, 'div', 'am-note', `提交方 ${s.by || 'agent'} · ${s.at.replace('T', ' ').slice(0, 16)}`));
        const acts = el(doc, 'div', 'am-acts');
        const adoptBtn = button(parsed.error ? '采纳（先修上面的问题）' : '采纳', () => void adoptSpecCandidate(row!.p, s), true);
        adoptBtn.dataset.role = 'inbox-adopt-spec';
        acts.append(adoptBtn);
        if (s.type === 'spec') {
          const refineBtn = button('改后采纳', () => refineSpecCandidate(s));
          refineBtn.dataset.role = 'inbox-refine-spec';
          acts.append(refineBtn);
        }
        const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, {
          id: s.id, type: s.type, title: s.title, suggest: '', evidence: [], project: '', adopt: null,
        }));
        dismissBtn.dataset.role = 'inbox-dismiss';
        acts.append(dismissBtn);
        card.append(acts);
        listEl.append(card);
      }
    }
    // 功能候选区（P4，kind=generate）：功能名/描述点字即改、文件清单勾选增删、流程边列表、
    // 画布预览入口与「直接采纳（不预览）」。就地编辑记 candidateEdits（采纳时一并应用）。
    if (genSubs.length) {
      listEl.append(el(doc, 'div', 'am-ish', `功能候选 ${genSubs.length}`));
      for (const s of genSubs) {
        const row = rows.find((r) => r.p.id === ((s as { project?: string }).project || r.p.id) && (r.result.submitted ?? []).some((x) => x.id === s.id));
        const parsed = parseGeneratePayload(s.payload);
        const edits = state.candidateEdits.get(s.id) ?? emptyEdits();
        const plan = applyGenerateEdits(parsed, edits);
        const problems = generateAdoptProblems({ ...parsed, features: plan.features, flowEdges: plan.flowEdges, tasks: plan.tasks });
        const card = el(doc, 'div', 'am-cand generate');
        card.dataset.role = 'inbox-sub';
        card.dataset.candId = s.id;
        card.dataset.candType = s.type;
        const hd = el(doc, 'div', 'am-cand-h');
        hd.append(el(doc, 'span', `am-pill tone-${inboxTypeTone(s.type)}`, inboxTypeName(s.type)));
        hd.append(el(doc, 'span', 't', s.title));
        if (row && state.active.length > 1) {
          const p = row.p;
          const dot = el(doc, 'span', 'am-pdot');
          dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
          hd.append(dot);
        }
        card.append(hd);
        card.append(el(doc, 'div', 'am-cand-s', SUBMITTED_TYPE_HINT[s.type]
          ?? 'AI 起草的功能图候选：功能名/描述点字即改，文件清单勾选增删，改完点采纳一次落库。'));
        if (parsed.rationale?.trim()) {
          card.append(el(doc, 'div', 'am-note am-gen-why', `聚簇理由：${parsed.rationale.trim()}`));
        }
        card.append(inboxBaselineNote(row!.p, s.at));
        const stale = inboxStaleBanner(row!.p, s.at);
        if (stale) card.append(stale);
        // 防重复明示（0.2.0 P4，F12）：功能候选的任务草稿关联的既有功能上「已有任务/需求」黄条
        // （任务草稿的 planned 可能指向现有功能——建任务前先看到重复）。
        {
          const assoc: string[] = [];
          for (const t of plan.tasks) {
            for (const raw of t.planned ?? []) {
              const id = raw.trim();
              if (id && !id.includes(':') && !assoc.includes(id)) assoc.push(id);
            }
          }
          for (const bar of dupWarnNodes(row!.p, assoc)) card.append(bar);
        }
        // 「采纳后会发生什么」汇总行（纠正后数值如实）。
        const will = el(doc, 'div', 'am-cand-will', whatHappensGenerateLine(plan.features, plan.flowEdges, plan.tasks));
        will.dataset.role = 'cand-will';
        card.append(will);
        const prev = el(doc, 'ul', 'am-cand-ev');
        prev.dataset.role = 'sub-preview';
        for (const line of generatePreviewLines(parsed)) prev.append(el(doc, 'li', '', line));
        card.append(prev);
        // 功能列表（就地编辑区）。
        const featsBox = el(doc, 'div', 'am-gen-feats');
        featsBox.dataset.role = 'gen-features';
        plan.features.forEach((f, i) => {
          const line = el(doc, 'div', 'am-gen-feat');
          line.dataset.role = 'gen-feature';
          line.dataset.featIdx = String(i);
          const nm = el(doc, 'span', 'am-gen-fname', f.name);
          nm.dataset.role = 'gen-fname';
          nm.contentEditable = 'true';
          nm.spellcheck = false;
          nm.title = '点字即改：功能名';
          nm.addEventListener('blur', () => {
            const v = (nm.textContent ?? '').trim();
            const e = ensureEdits(state.candidateEdits, s.id);
            const orig = parsed.features[i]?.name ?? '';
            const cur = e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
            if (v && v !== orig) e.features[String(i)] = { name: v, description: cur.description, removedFiles: cur.removedFiles, addedFiles: cur.addedFiles };
            else if (cur.name !== undefined) {
              delete cur.name;
              if (!cur.description && !cur.removedFiles.length && !cur.addedFiles.length) delete e.features[String(i)];
            }
            syncGenWillLine(card, parsed, e);
          });
          line.append(nm);
          if (f.description) {
            const ds = el(doc, 'span', 'am-gen-fdesc', f.description);
            ds.dataset.role = 'gen-fdesc';
            ds.contentEditable = 'true';
            ds.spellcheck = false;
            ds.title = '点字即改：描述';
            ds.addEventListener('blur', () => {
              const v = (ds.textContent ?? '').trim();
              const e = ensureEdits(state.candidateEdits, s.id);
              const orig = parsed.features[i]?.description ?? '';
              const cur = e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
              if (v !== orig) e.features[String(i)] = { name: cur.name, description: v, removedFiles: cur.removedFiles, addedFiles: cur.addedFiles };
              else if (cur.description !== undefined) {
                delete cur.description;
                if (cur.name === undefined && !cur.removedFiles.length && !cur.addedFiles.length) delete e.features[String(i)];
              }
              syncGenWillLine(card, parsed, e);
            });
            line.append(ds);
          }
          line.append(el(doc, 'span', 'am-gen-fcount', `${f.files.length} 文件`));
          featsBox.append(line);
          // 文件清单（勾选=保留在功能里；取消勾=移出）。
          const chips = el(doc, 'div', 'am-gen-chips');
          chips.dataset.role = 'gen-chips';
          for (const file of f.files) {
            const chip = el(doc, 'label', 'am-gen-chip');
            chip.dataset.file = file;
            const cb = el(doc, 'input') as HTMLInputElement;
            cb.type = 'checkbox';
            cb.checked = true;
            cb.dataset.role = 'gen-filechk';
            cb.title = '勾选 = 保留在这个功能；取消勾选 = 从功能里移出';
            cb.addEventListener('change', () => {
              const e = ensureEdits(state.candidateEdits, s.id);
              const cur = e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
              const removedSet = new Set(cur.removedFiles);
              if (cb.checked) removedSet.delete(file);
              else removedSet.add(file);
              e.features[String(i)] = { name: cur.name, description: cur.description, removedFiles: [...removedSet], addedFiles: cur.addedFiles };
              chip.classList.toggle('cut', !cb.checked);
              syncGenWillLine(card, parsed, e);
            });
            chip.append(cb);
            chip.append(el(doc, 'span', '', file));
            chips.append(chip);
          }
          featsBox.append(chips);
        });
        card.append(featsBox);
        // 流程边列表（划掉=落库时不要这条边；可恢复）。
        if (parsed.flowEdges.length) {
          const edgesBox = el(doc, 'div', 'am-gen-edges');
          edgesBox.dataset.role = 'gen-edges';
          edgesBox.append(el(doc, 'div', 'am-ish2', `流程边 ${plan.flowEdges.length}/${parsed.flowEdges.length}`));
          parsed.flowEdges.forEach((e, i) => {
            const cut = edits.droppedEdges.includes(i);
            const line = el(doc, 'div', `am-gen-edge${cut ? ' cut' : ''}`);
            line.dataset.role = 'gen-edge';
            line.dataset.edgeIdx = String(i);
            line.append(el(doc, 'span', '', `${e.label || '流程'}：${e.from} → ${e.to}`));
            const tg = button(cut ? '恢复' : '划掉', () => {
              const ed = ensureEdits(state.candidateEdits, s.id);
              if (ed.droppedEdges.includes(i)) ed.droppedEdges = ed.droppedEdges.filter((x) => x !== i);
              else ed.droppedEdges = [...ed.droppedEdges, i];
              void renderInboxView();
            });
            tg.dataset.role = 'gen-edge-toggle';
            line.append(tg);
            edgesBox.append(line);
          });
          card.append(edgesBox);
        }
        if (parsed.parseError) {
          card.append(el(doc, 'div', 'am-warn', `AI 原文解析失败（${parsed.parseError}）——原文如下，逐条核对后再采纳。`));
          if (parsed.raw) {
            const raw = el(doc, 'pre', 'am-gen-raw', parsed.raw.length > 2000 ? `${parsed.raw.slice(0, 2000)}\n…（原文超 2000 字符已截断）` : parsed.raw);
            raw.dataset.role = 'gen-raw';
            card.append(raw);
          }
        }
        if (problems.length) {
          const warn = el(doc, 'div', 'am-warn', `这份候选暂不能直接采纳（先就地改或忽略后让它重新生成）：${problems[0]}`);
          card.append(warn);
        }
        card.append(el(doc, 'div', 'am-note', `提交方 ${s.by || 'agent'} · ${s.at.replace('T', ' ').slice(0, 16)}`
          + (editsCount(edits) ? ` · 已纠正 ${editsCount(edits)} 处（采纳时按纠正落库）` : '')));
        const acts = el(doc, 'div', 'am-acts');
        if (row) {
          const pvBtn = button('画布预览', () => openInboxPreview(row.p, s), true);
          pvBtn.dataset.role = 'inbox-preview';
          pvBtn.title = '功能候选先以半透明叠加层铺在画布上：拖文件换归属、划掉流程边、圈文件进功能，提交纠正并采纳一次完成（不动真库）。';
          acts.append(pvBtn);
          const adoptBtn = button(problems.length ? '直接采纳（先修上面的问题）' : '直接采纳（不预览）', () => void adoptGenerateCandidate(row.p, s), true);
          adoptBtn.dataset.role = 'inbox-adopt-generate';
          acts.append(adoptBtn);
        }
        const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, {
          id: s.id, type: s.type, title: s.title, suggest: '', evidence: [], project: '', adopt: null,
        }));
        dismissBtn.dataset.role = 'inbox-dismiss';
        acts.append(dismissBtn);
        card.append(acts);
        listEl.append(card);
      }
    }
    // 会话采收卡（M3 R6b，D30-1；P4 条目子卡化）：逐条目行（类型徽标决策/坑/待办 + 原行 +
    // 摘要 + 采纳去向=「采纳后会发生什么」）+ 整包采纳 + 逐条采纳 + 忽略。逐条采纳的「已归档」
    // 标记是会话内状态（防止本次会话里重复点同一条）；整包采纳只跑还没归档的条目，全部归档
    // 后清理暂存引用（与 spec 采纳流第 ④ 步同款）。
    if (harvestSubs.length) {
      listEl.append(el(doc, 'div', 'am-ish', `会话采收 ${harvestSubs.length}`));
      for (const s of harvestSubs) {
        const row = rows.find((r) => r.p.id === ((s as { project?: string }).project || r.p.id) && (r.result.submitted ?? []).some((x) => x.id === s.id));
        const parsed = parseHarvestPayload(s.payload);
        const adoptedSet = state.harvestAdopted.get(s.id) ?? new Set<number>();
        const card = el(doc, 'div', 'am-cand harvest');
        card.dataset.role = 'inbox-sub';
        card.dataset.candId = s.id;
        card.dataset.candType = s.type;
        const hd = el(doc, 'div', 'am-cand-h');
        hd.append(el(doc, 'span', `am-pill tone-${inboxTypeTone(s.type)}`, inboxTypeName(s.type)));
        hd.append(el(doc, 'span', 't', s.title));
        if (row && state.active.length > 1) {
          const p = row.p;
          const dot = el(doc, 'span', 'am-pdot');
          dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
          hd.append(dot);
        }
        card.append(hd);
        card.append(el(doc, 'div', 'am-cand-s', SUBMITTED_TYPE_HINT[s.type]
          ?? 'agent 提交的候选，逐项确认后生效；不需要可忽略并重新起草。'));
        card.append(inboxBaselineNote(row!.p, s.at));
        const stale = inboxStaleBanner(row!.p, s.at);
        if (stale) card.append(stale);
        const prev = el(doc, 'ul', 'am-cand-ev');
        prev.dataset.role = 'sub-preview';
        for (const line of harvestPreviewLines(parsed)) prev.append(el(doc, 'li', '', line));
        card.append(prev);
        const items = el(doc, 'div', 'am-hvitems');
        items.dataset.role = 'harvest-items';
        parsed.items.forEach((it, i) => {
          const line = el(doc, 'div', 'am-hvrow');
          line.dataset.role = 'harvest-item';
          line.dataset.idx = String(i);
          line.dataset.kind = it.kind || 'unknown';
          if (it.kind) {
            // 类型徽标（P4 子卡化：决策/坑/待办）——徽标在原行前面，原行文本保持连续
            //（「决策「…」→ 记入项目知识（记忆库）」等既有断言子串不受扰动）。
            line.append(el(doc, 'span', `am-pill ${it.kind === 'pit' ? 'tone-err' : it.kind === 'decision' ? 'tone-info' : 'tone-ok'} am-hvpill`,
              HARVEST_KIND_LABEL[it.kind] ?? it.kind));
          }
          const txt = el(doc, 'span', 'am-hvtext', harvestItemLine(it));
          line.append(txt);
          if (it.kind && (it.body?.trim() || it.why?.trim())) {
            const abs = el(doc, 'div', 'am-hvabs', (it.kind === 'pit' ? it.why : it.body)?.trim() ?? '');
            abs.dataset.role = 'harvest-abs';
            line.append(abs);
          }
          if (!parsed.error && it.kind && !adoptedSet.has(i) && row) {
            const one = button('采纳这条', () => void adoptHarvestCandidate(row.p, s, i));
            one.dataset.role = 'harvest-adopt-one';
            one.title = `${HARVEST_DEST_LABEL[it.kind]}——只落这一条，其余条目留着再看`;
            line.append(one);
          } else if (adoptedSet.has(i)) {
            const done = el(doc, 'span', 'am-pill tone-ok am-hvdone', '已归档');
            done.title = '这条在本轮会话里已采纳落库；刷新页面后标记会重置（按库里的清单核对，别重复采纳）';
            line.append(done);
          }
          items.append(line);
        });
        card.append(items);
        if (parsed.error) {
          const warn = el(doc, 'div', 'am-warn', `这份候选包不完整，暂不能采纳（可忽略后让它重新采收）：${parsed.error}`);
          card.append(warn);
        }
        card.append(el(doc, 'div', 'am-note', `提交方 ${s.by || 'agent'} · ${s.at.replace('T', ' ').slice(0, 16)}`
          + ` · 已归档 ${adoptedSet.size}/${parsed.items.length}`));
        const acts = el(doc, 'div', 'am-acts');
        const remaining = parsed.items.length - adoptedSet.size;
        const adoptBtn = button(parsed.error ? '整包采纳（先修上面的问题）'
          : `整包采纳（${remaining} 条）`, () => void adoptHarvestCandidate(row!.p, s, null), true);
        adoptBtn.dataset.role = 'inbox-adopt-harvest';
        acts.append(adoptBtn);
        // 这次改动的结构变化（P7 收件箱入口）：采收包=一轮活的收尾，对照它动工以来的结构变化。
        if (row) {
          const diffBtn = button('看这次改动的结构变化', () => void openDiffDialog(row.p, { before: s.at }), true);
          diffBtn.dataset.role = 'inbox-diff';
          diffBtn.title = '改动前后对照一张图：绿=新加的联系，红=断掉的联系。';
          acts.append(diffBtn);
        }
        const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, {
          id: s.id, type: s.type, title: s.title, suggest: '', evidence: [], project: '', adopt: null,
        }));
        dismissBtn.dataset.role = 'inbox-dismiss';
        acts.append(dismissBtn);
        card.append(acts);
        listEl.append(card);
      }
    }
    // 画布意图卡（0.2.0 P5 画布批注）：你在画布上圈着对象写的一句话意图（kind=canvas-note）。
    // 逐条「意图原文 + 绑定对象名（可点跳对象详情）」；开成任务 / 忽略走既有分诊流（采纳 =
    // task/create 组合既有写端点，与 harvest 待办同款映射；agent 侧「意图→任务书」富起草流
    // 留 /spyhop skill 后续增强）。意图是人写的当下意见，不带「基于哪次扫描 / 仓库已变」
    // 生成系提示（那两行只属于现算/生成类候选）。
    if (noteSubs.length) {
      listEl.append(el(doc, 'div', 'am-ish', `画布意图 ${noteSubs.length}`));
      for (const s of noteSubs) {
        const row = rows.find((r) => r.p.id === ((s as { project?: string }).project || r.p.id) && (r.result.submitted ?? []).some((x) => x.id === s.id));
        const parsed = parseCanvasNotePayload(s.payload);
        const adoptedSet = state.noteAdopted.get(s.id) ?? new Set<number>();
        const card = el(doc, 'div', 'am-cand note');
        card.dataset.role = 'inbox-sub';
        card.dataset.candId = s.id;
        card.dataset.candType = s.type;
        const hd = el(doc, 'div', 'am-cand-h');
        hd.append(el(doc, 'span', `am-pill tone-${inboxTypeTone(s.type)}`, inboxTypeName(s.type)));
        hd.append(el(doc, 'span', 't', s.title));
        if (row && state.active.length > 1) {
          const p = row.p;
          const dot = el(doc, 'span', 'am-pdot');
          dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
          hd.append(dot);
        }
        card.append(hd);
        card.append(el(doc, 'div', 'am-cand-s', SUBMITTED_TYPE_HINT[s.type]
          ?? '画布上针对选中对象记录的想法；确认后可转为任务'));
        const items = el(doc, 'div', 'am-note-items');
        items.dataset.role = 'note-items';
        parsed.notes.forEach((n, i) => {
          const line = el(doc, 'div', 'am-note-item');
          line.dataset.role = 'note-item';
          line.dataset.idx = String(i);
          const txt = el(doc, 'span', 'am-note-text', n.text);
          txt.dataset.role = 'note-text';
          line.append(txt);
          const refsEl = el(doc, 'span', 'am-note-refs');
          for (const r of n.refs) {
            const b = el(doc, 'button', 'am-note-ref', noteRefLabel(row?.p, r));
            b.type = 'button';
            b.dataset.role = 'note-ref';
            b.dataset.ref = r;
            b.title = `${r}——点击查看详情`;
            b.addEventListener('click', () => {
              if (row) mgOnNode(row.p)(r);
            });
            refsEl.append(b);
          }
          line.append(refsEl);
          if (!parsed.error && !adoptedSet.has(i) && row) {
            const one = button('开成任务', () => void adoptNoteCandidate(row.p, s, i));
            one.dataset.role = 'note-adopt-one';
            one.title = '把这条意图开成任务（任务库）——只落这一条，其余条目留着再看';
            line.append(one);
          } else if (adoptedSet.has(i)) {
            const done = el(doc, 'span', 'am-pill tone-ok am-hvdone', '已开成任务');
            done.title = '这条在本轮会话里已开成任务；刷新页面后标记会重置（按任务库清单核对，别重复开）';
            line.append(done);
          }
          items.append(line);
        });
        card.append(items);
        if (parsed.error) {
          card.append(el(doc, 'div', 'am-warn', `这份批注包不完整，暂不能开成任务（可忽略后在画布上重写）：${parsed.error}`));
        }
        card.append(el(doc, 'div', 'am-note', `提交方 ${s.by || 'agent'} · ${s.at.replace('T', ' ').slice(0, 16)}`
          + ` · 已开成任务 ${adoptedSet.size}/${parsed.notes.length}`));
        const acts = el(doc, 'div', 'am-acts');
        const remaining = parsed.notes.length - adoptedSet.size;
        const adoptBtn = button(parsed.error ? '全部开成任务（先修上面的问题）'
          : `全部开成任务（${remaining} 条）`, () => void adoptNoteCandidate(row!.p, s, null), true);
        adoptBtn.dataset.role = 'inbox-adopt-note';
        acts.append(adoptBtn);
        const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, {
          id: s.id, type: s.type, title: s.title, suggest: '', evidence: [], project: '', adopt: null,
        }));
        dismissBtn.dataset.role = 'inbox-dismiss';
        acts.append(dismissBtn);
        card.append(acts);
        listEl.append(card);
      }
    }
    // 模型复核参考卡（0.2.0 P8 第二意见）：换个模型对这次改动给的参考意见（同意/顾虑/建议
    // 三段），卡上逐字标注「模型复核参考·不是验收依据」——可选辅助，绝不参与验收判定。
    // 「建议开成任务」/「忽略」走既有分诊流（task/create 同款映射 + inbox/dismiss）。
    if (reviewSubs.length) {
      listEl.append(el(doc, 'div', 'am-ish', `模型复核参考 ${reviewSubs.length}`));
      for (const s of reviewSubs) {
        const row = rows.find((r) => r.p.id === ((s as { project?: string }).project || r.p.id) && (r.result.submitted ?? []).some((x) => x.id === s.id));
        const parsed = parseReviewPayload(s.payload);
        const card = el(doc, 'div', 'am-cand review');
        card.dataset.role = 'inbox-sub';
        card.dataset.candId = s.id;
        card.dataset.candType = s.type;
        const hd = el(doc, 'div', 'am-cand-h');
        hd.append(el(doc, 'span', `am-pill tone-${inboxTypeTone(s.type)}`, inboxTypeName(s.type)));
        hd.append(el(doc, 'span', 't', s.title));
        if (row && state.active.length > 1) {
          const dot = el(doc, 'span', 'am-pdot');
          dot.style.setProperty('--am-pc', `var(--am-p${row.p.color})`);
          hd.append(dot);
        }
        card.append(hd);
        card.append(el(doc, 'div', 'am-cand-s', SUBMITTED_TYPE_HINT[s.type]
          ?? '另一模型对本次改动的参考意见（同意/顾虑/建议）；不作为验收依据'));
        // 固定标注（逐字断言面）：模型复核参考·不是验收依据。
        const notice = el(doc, 'div', 'am-rev-notice', REVIEW_NOTICE);
        notice.dataset.role = 'review-notice';
        notice.title = '这是模型给的参考意见，不是验收依据——验收以测试复跑为准';
        card.append(notice);
        // 三段（同意/顾虑/建议）逐字呈现；某段没提就如实「（这一段没提）」。
        const items = el(doc, 'div', 'am-rev-items');
        items.dataset.role = 'review-items';
        const sections: { key: 'agree' | 'concerns' | 'suggestions'; label: string }[] = [
          { key: 'agree', label: '同意' },
          { key: 'concerns', label: '顾虑' },
          { key: 'suggestions', label: '建议' },
        ];
        for (const sec of sections) {
          const line = el(doc, 'div', 'am-rev-sec');
          line.dataset.role = 'review-sec';
          line.dataset.sec = sec.key;
          line.append(el(doc, 'span', 'am-rev-label', sec.label));
          const text = el(doc, 'span', 'am-rev-text', parsed.opinion[sec.key].trim() || '（这一段没提）');
          text.dataset.role = 'review-text';
          line.append(text);
          items.append(line);
        }
        card.append(items);
        if (parsed.parseFailed) {
          card.append(el(doc, 'div', 'am-warn', '模型未按三段格式返回（原文附下，可重试）'));
          const raw = el(doc, 'pre', 'am-gen-raw', (parsed.raw ?? '').slice(0, 2000));
          raw.dataset.role = 'review-raw';
          card.append(raw);
        }
        // 「意见基于当时的材料」行（交叉复核对标补强）：读的人看得出这份意见是对着哪一版证据说的——
        // 任务后来重新提交过证据的话，这行和详情里的证据对不上，一眼看得出意见该重新要一份。
        if (parsed.basis) {
          const basisLine = el(doc, 'div', 'am-note', reviewBasisLine(parsed.basis));
          basisLine.dataset.role = 'review-basis';
          basisLine.title = '意见基于提交时的材料；任务变更后可重新请求复核';
          card.append(basisLine);
        }
        const fromLine = reviewChannelLine(parsed);
        if (fromLine) card.append(el(doc, 'div', 'am-note', fromLine));
        card.append(el(doc, 'div', 'am-note', `提交方 ${s.by || 'agent'} · ${s.at.replace('T', ' ').slice(0, 16)}`));
        const acts = el(doc, 'div', 'am-acts');
        const draft = reviewTaskDraft(parsed);
        if (row) {
          const adoptBtn = button(draft ? '建议开成任务' : '建议开成任务（建议段是空的）', () => void adoptReviewCandidate(row.p, s), true);
          adoptBtn.dataset.role = 'review-adopt';
          adoptBtn.disabled = !draft;
          adoptBtn.title = '将建议转为任务，参考意见全文保留在任务正文；不需要可忽略';
          acts.append(adoptBtn);
        }
        const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, {
          id: s.id, type: s.type, title: s.title, suggest: '', evidence: [], project: '', adopt: null,
        }));
        dismissBtn.dataset.role = 'inbox-dismiss';
        acts.append(dismissBtn);
        card.append(acts);
        listEl.append(card);
      }
    }
    // 已忽略区（折叠）：dismiss 落盘的指纹快照，只读展示。
    if (agg.dismissed.length) {
      const det = el(doc, 'details', 'am-inbox-dism');
      det.dataset.role = 'inbox-dismissed';
      det.append(el(doc, 'summary', '', `已忽略 ${agg.dismissed.length}`));
      for (const d of agg.dismissed) {
        det.append(el(doc, 'div', 'am-inbox-dism-row', dismissedLine(d)));
      }
      listEl.append(det);
    }
    // 待分诊区：tri<2 任务 + 快捷分诊（写回走 task/update 真链路）。
    // 候选区（0.2.1 从页首挪到此处）：类型标识 / 建议标题 / 证据行 / 三动作（taskstall 无「采纳」直达，如实缺省）。
    // conflict 卡（P4 六类卡之「冲突预警」）带「采纳后会发生什么」汇总行——采纳=复检该功能。
    listEl.append(el(doc, 'div', 'am-ish', `候选 ${agg.candidates.length}`));
    if (!agg.candidates.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      if (inboxHealthy(agg)) {
        empty.append(el(doc, 'p', '', '暂无待分诊事项。'));
        empty.append(el(doc, 'p', 'am-sub', '候选由项目数据自动生成：文件未归属、引用失效、坑未验证、任务停滞时出现。'));
      } else {
        empty.append(el(doc, 'p', '', '候选都处理完了。'));
      }
      listEl.append(empty);
    }
    for (const c of agg.candidates) {
      const row = rows.find((r) => r.p.id === (c.project || r.p.id) && r.result.candidates.some((x) => x.id === c.id));
      const card = el(doc, 'div', 'am-cand');
      card.dataset.role = 'inbox-cand';
      card.dataset.candId = c.id;
      card.dataset.candType = c.type;
      const hd = el(doc, 'div', 'am-cand-h');
      const pill = el(doc, 'span', `am-pill tone-${inboxTypeTone(c.type)}`, inboxTypeName(c.type));
      hd.append(pill, el(doc, 'span', 't', c.title));
      card.append(hd);
      if (row && state.active.length > 1) {
        const p = row.p;
        const dot = el(doc, 'span', 'am-pdot');
        dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
        hd.append(dot);
      }
      card.append(el(doc, 'div', 'am-cand-s', c.suggest));
      if (c.type === 'conflict') {
        // 「采纳后会发生什么」汇总行（P4 六类卡）：采纳 = 复检该功能——通过后基准前移。
        const fid = c.id.startsWith('conflict:') ? c.id.slice('conflict:'.length) : '';
        const fname = row?.p.graph.features.find((f) => f.id === fid)?.name ?? '';
        const will = el(doc, 'div', 'am-cand-will', whatHappensConflictLine(fid, fname));
        will.dataset.role = 'cand-will';
        card.append(will);
      }
      if (c.evidence.length) {
        const ev = el(doc, 'ul', 'am-cand-ev');
        for (const line of c.evidence) ev.append(el(doc, 'li', '', line));
        card.append(ev);
      }
      const acts = el(doc, 'div', 'am-acts');
      if (adoptable(c)) {
        const adoptBtn = button('采纳', () => void adoptCandidate(row!.p, c), true);
        adoptBtn.dataset.role = 'inbox-adopt';
        acts.append(adoptBtn);
      }
      const refineBtn = button('改后采纳', () => refineCandidate(row!.p, c));
      refineBtn.dataset.role = 'inbox-refine';
      acts.append(refineBtn);
      const dismissBtn = button('忽略', () => void dismissCandidate(row!.p, c));
      dismissBtn.dataset.role = 'inbox-dismiss';
      acts.append(dismissBtn);
      card.append(acts);
      listEl.append(card);
    }
    listEl.append(el(doc, 'div', 'am-ish', `待分诊 ${agg.triage.length}`));
    if (!agg.triage.length) {
      const triEmpty = el(doc, 'div', 'am-empty-inline');
      triEmpty.append(el(doc, 'p', '', '分诊队列清空。'));
      listEl.append(triEmpty);
    }
    for (const t of agg.triage) {
      const row = rows.find((r) => r.p.id === ((t as { project?: string }).project || r.p.id) && r.result.triage.some((x) => x.id === t.id));
      const card = el(doc, 'div', 'am-cand tri');
      card.dataset.role = 'inbox-triage';
      card.dataset.taskId = t.id;
      const hd = el(doc, 'div', 'am-cand-h');
      const ttl = el(doc, 'span', 't', t.title || t.id);
      if (row && state.active.length > 1) {
        const p = row.p;
        const dot = el(doc, 'span', 'am-pdot');
        dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
        hd.append(dot);
      }
      hd.append(ttl, el(doc, 'span', 'am-pill', t.agent));
      card.append(hd);
      card.append(el(doc, 'div', 'am-cand-s', `阶段：${t.stage} · 计划影响：${t.planned.length ? t.planned.join('、') : '未指'}`));
      const acts = el(doc, 'div', 'am-acts');
      for (const a of TRIAGE_ACTIONS) {
        const b = button(a.label, () => void quickTriage(row!.p, t.id, a.tri));
        b.dataset.tri = a.tri;
        acts.append(b);
      }
      card.append(acts);
      listEl.append(card);
    }
    view.replaceChildren(head, desc, listEl);
    // 预览层如果在画布页（用户从预览直接回到收件箱改卡后采纳），收件箱重渲染后候选若已
    // 消失由 previewCandidate 兜底收层；这里不做画布渲染（页面不在此处）。
  }

  /** 需求包卡「采纳后会发生什么」行（纠正后数值）。dataset.role 固定 cand-will——就地纠正
   *  同步重建时 role 不丢（冒烟定位器与读屏语义都钉在这一个锚点上）。 */
  function specWillLine(parsed: ReturnType<typeof parseSpecPayload>, edits: CandidateEdits | null): HTMLElement {
    const removed = new Set(edits?.removedAcc ?? []);
    const acc = parsed.acceptance.filter((_, i) => !removed.has(i));
    const elx = el(doc, 'div', 'am-cand-will',
      whatHappensSpecLine(1, acc, parsed.tasks.length));
    elx.dataset.role = 'cand-will';
    return elx;
  }

  /** 就地纠正后同步需求包卡的汇总行（blur/勾选时就地更新，不整卡重渲——保编辑焦点）。 */
  function syncSpecWillLine(card: HTMLElement, parsed: ReturnType<typeof parseSpecPayload>, edits: CandidateEdits): void {
    const will = card.querySelector('[data-role="cand-will"]');
    const fresh = specWillLine(parsed, edits);
    if (will) will.replaceWith(fresh);
  }

  /** 就地纠正后同步功能候选卡的汇总行（同上，就地更新不重渲）。fresh 补上 cand-will role——
   *  首跑冒烟定位：重建后 role 丢失，后续就地编辑的汇总行定位失效。 */
  function syncGenWillLine(card: HTMLElement, parsed: ParsedGeneratePayload, edits: CandidateEdits): void {
    const will = card.querySelector('[data-role="cand-will"]');
    const plan = applyGenerateEdits(parsed, edits);
    const fresh = el(doc, 'div', 'am-cand-will', whatHappensGenerateLine(plan.features, plan.flowEdges, plan.tasks));
    fresh.dataset.role = 'cand-will';
    if (will) will.replaceWith(fresh);
  }


  // ---- 时间线页（M2 第 3 轮，PLAN M2-R7）：泳道（按项目 / 按事件类型）+ 里程碑标记 +
  // 「今天」高亮 + 条目详情与 ⌖ 跳画布联动 + 时间范围筛选。数据源 = GET /api/events 契约端点
  // （只读项目恒空——协议口径）；筛选状态独立于画布图层（原型 :1920 口径）。 ----

  /** 事件 → 时间线行（补项目名；events Map 在装载与 refreshEvents 时填充）。
   *  只取激活项目（与任务/坑库页同口径——未激活的项目不进泳道）。 */
  function timelineRowsFor(): TimelineRow[] {
    const out: TimelineRow[] = [];
    for (const p of activeProjects()) {
      const events = state.events.get(p.id) ?? [];
      events.forEach((event, i) => {
        out.push({ projectId: p.id, projectName: p.name, seq: i, event });
      });
    }
    return out;
  }

  async function renderTimelineView() {
    const view = ui.timelineView;
    if (!state.projects.length) {
      view.replaceChildren(el(doc, 'div', 'am-ph', '时间线'), el(doc, 'div', 'am-pd', '尚未打开项目，请先在工具条点「打开项目」'));
      return;
    }
    // 事件未就绪（initialized 项目还没有事件缓存——?view=timeline 直达时 setPage 先于
    // refreshEvents 跑）等一轮刷新；已有数据直接渲染。
    const pendingEvents = state.projects.some((p) => p.mode === 'initialized' && !state.events.has(p.id));
    if (pendingEvents) await refreshEvents();
    // 回收站数据（M2 第 5 轮·后半）：进场强制重读（不使用缓存——deleted_now 是磁盘现算口径，
    // 删除/恢复可能发生在别页；只读项目端点空表 200，开销一次本地请求）。
    await Promise.all(activeProjects().map((p) => reloadHistoryLists(p.id)));
    if (state.page !== 'timeline') return;
    // 巡视（M3 R5c D28）：时间线页侧栏入口同源现算——缺结果就现算一次（打开页面现算口径）。
    if (!state.reportLoading && !state.reportFailed && !reportUpToDate()) void refreshReport();
    const f = state.timelineFilter;
    // 回放（M3 R5a D26「历史事件标记」）：回放中只显示 at ≤ 时刻的事件（同一过滤纯函数）。
    const at = state.replay?.at ?? null;
    const all = at ? timelineRowsFor().filter((r) => eventAtOrBefore(r.event, at)) : timelineRowsFor();
    const now = Date.now();
    const shown = filterTimeline(all, f, now);
    const milestoneCount = shown.filter((r) => isMilestone(r.event)).length;
    const head = el(doc, 'div', 'am-ph', '时间线');
    const desc = el(doc, 'div', 'am-pd',
      `打开项目之后发生过的操作，按时间排列；加粗的行是里程碑（建功能、修坑、记知识这类改变项目状态的动作）。`
        + ` · 里程碑 ${milestoneCount} / 全部 ${shown.length} 条`
        + `${state.replay ? ` · 回放中：只显示 ${batchClock(state.replay.data.effective_at ?? state.replay.at)} 之前的事件` : ''}`
        + `${state.active.length > 1 && f.mode === 'project' ? ` · 显示 ${state.active.map((id) => find(id)?.name ?? id).join('、')}` : ''}`);
    // 顶部筛选栏：泳道模式 + 时间范围 + 只看里程碑 + 泳道 chips。
    const bar = el(doc, 'div', 'am-dbar am-tlbar');
    const seg = el(doc, 'span', 'am-seg am-tl-mode');
    for (const [key, label] of [['project', '按项目'] as const, ['kind', '按事件类型'] as const]) {
      const b = el(doc, 'button', '', label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(f.mode === key));
      b.dataset.tlmode = key;
      b.addEventListener('click', () => {
        state.timelineFilter = { ...f, mode: key, lane: null };
        renderTimelineView();
      });
      seg.append(b);
    }
    bar.append(seg);
    const rangeSel = el(doc, 'select', 'am-dlg-input am-tl-range') as HTMLSelectElement;
    for (const r of TIME_RANGES) {
      const o = el(doc, 'option', '', r.label) as HTMLOptionElement;
      o.value = r.key;
      if (f.range === r.key) o.selected = true;
      rangeSel.append(o);
    }
    rangeSel.addEventListener('change', () => {
      state.timelineFilter = { ...f, range: rangeSel.value as typeof f.range };
      renderTimelineView();
    });
    bar.append(rangeSel);
    // 回放时刻选择器（D26「时间线页与画布工具条加时刻选择器」；与工具条同一状态源）。
    const repSel = el(doc, 'select', 'am-dlg-input am-tl-replay') as HTMLSelectElement;
    repSel.dataset.role = 'replay-at-tl';
    repSel.setAttribute('aria-label', '回放时刻');
    repSel.addEventListener('change', () => onReplayChange(repSel.value));
    bar.append(repSel);
    fillReplaySelect(repSel);
    const msBtn = el(doc, 'button', `am-chipf${f.milestoneOnly ? ' on' : ''}`, '只看里程碑');
    msBtn.type = 'button';
    msBtn.setAttribute('aria-pressed', String(f.milestoneOnly));
    msBtn.dataset.tlms = '1';
    msBtn.addEventListener('click', () => {
      state.timelineFilter = { ...f, milestoneOnly: !f.milestoneOnly };
      renderTimelineView();
    });
    bar.append(msBtn);
    bar.append(el(doc, 'span', 'am-dcount', `${timelineLanes(shown, f.mode).length} 条泳道`));
    const chipsWrap = el(doc, 'span', 'am-dchips');
    if (f.lane !== null) {
      const laneInfo = timelineLanes(shown, f.mode).find((l) => l.key === f.lane);
      const b = el(doc, 'button', 'am-chipf', `${laneInfo ? laneInfo.label : f.lane} ×`);
      b.type = 'button';
      b.addEventListener('click', () => {
        state.timelineFilter = { ...state.timelineFilter, lane: null };
        renderTimelineView();
      });
      chipsWrap.append(b);
      bar.append(chipsWrap);
    }
    // 泳道主体 / 空态。
    const bodyEl = el(doc, 'div', 'am-tl');
    if (!shown.length) {
      const empty = el(doc, 'div', 'am-empty-inline');
      const readonlyOnly = activeProjects().every((p) => p.mode !== 'initialized');
      if (readonlyOnly && all.length === 0) {
        empty.append(
          el(doc, 'p', '', '时间线还没有内容。'),
          el(doc, 'p', 'am-sub', '打开项目后的扫描、建功能、保存布局等操作会记录在这里；只读打开的项目不记录事件。'),
        );
      } else {
        empty.append(el(doc, 'p', '', '没有匹配的事件。'));
        empty.append(button('清除筛选', () => {
          state.timelineFilter = { ...INITIAL_TIMELINE_FILTER };
          renderTimelineView();
        }));
      }
      bodyEl.append(empty);
    } else {
      // 绿红转折点（M2 第 5 轮，PLAN §11.9 §4）：同一功能相邻体检结论翻转处标转折，
      // 标记挂在该事件行上；点开抽屉按 (功能, 时刻) 对齐记录看「转折区间改动」。
      const turns = checkTurns(shown);
      const turnBySeq = new Map<number, CheckTurn>(turns.map((t) => [t.seq, t]));
      for (const group of laneGroups(shown, f.mode)) {
        const lane = el(doc, 'div', 'am-tl-lane');
        lane.dataset.lane = group.key;
        const lh = el(doc, 'div', `am-tl-lh${f.lane === group.key ? ' on' : ''}`);
        lh.title = f.lane === group.key ? '点击取消本道过滤' : '点击只看这条泳道';
        const proj = find(group.key);
        if (f.mode === 'project' && proj) lh.append(projDot(proj));
        lh.append(el(doc, 'span', 'lb', group.label));
        lh.append(el(doc, 'em', '', String(group.rows.length)));
        lh.addEventListener('click', () => {
          state.timelineFilter = { ...f, lane: f.lane === group.key ? null : group.key };
          renderTimelineView();
        });
        lane.append(lh);
        const todayIdx = firstTodayIndex(group.rows, now);
        group.rows.forEach((r, i) => {
          if (i === todayIdx) {
            const marker = el(doc, 'div', 'am-tl-now');
            marker.textContent = '↓ 今天';
            marker.dataset.tlnow = '1';
            lane.append(marker);
          }
          lane.append(timelineItem(r, now, turnBySeq.get(r.seq)));
        });
        bodyEl.append(lane);
      }
    }
    const wrap = el(doc, 'div', 'am-tlwrap');
    wrap.append(bodyEl);
    const trashBox = trashBoxFor();
    const reportBox = reportBoxFor();
    view.replaceChildren(head, desc, bar, reportBox, trashBox, wrap);
  }

  /** 巡视入口（M3 R5c D28「时间线页侧栏入口两处可见」）：与总览「巡视」卡同一渲染函数
   *  （renderReportPanel——四件摘要 + 逐件明细 + 「重新盘点」），摘要数字 = 问题件总数。 */
  function reportBoxFor(): HTMLElement {
    const det = el(doc, 'details', 'am-rbox');
    det.dataset.role = 'timeline-report';
    const sum = el(doc, 'summary', '');
    const agg = aggregateReport();
    sum.append(
      el(doc, 'span', '', '巡视'),
      el(doc, 'em', '', agg ? String(problemTotal(agg)) : '·'),
    );
    sum.title = REPORT_CARD_NOTE;
    det.append(sum);
    det.append(renderReportPanel(doc, {
      report: agg,
      loading: state.reportLoading,
      at: state.reportAt,
      scope: reportTargets().length,
      nameOf: (id) => find(id)?.name ?? id,
      onRefresh: () => void refreshReport(),
    }));
    return det;
  }

  /** 回收站（M2 第 5 轮·后半，PLAN §11.10 / D19）：从 history 反查已删对象（deleted_now
   *  现算口径）+ 一键恢复。放时间线页侧栏（历史域视图同域就近）；条目恢复后自动退出。 */
  function trashBoxFor(): HTMLElement {
    const det = el(doc, 'details', 'am-trash');
    det.dataset.role = 'trash';
    const entries: { p: ProjectView; entry: TrashEntry }[] = [];
    for (const p of activeProjects()) {
      const hist = state.historyLists.get(p.id);
      for (const entry of trashOf(p.name, hist?.batches ?? [])) {
        entries.push({ p, entry });
      }
    }
    const sum = el(doc, 'summary', '');
    const title = el(doc, 'span', '', '回收站');
    sum.append(title, el(doc, 'em', '', String(entries.length)));
    sum.title = '从项目档案的历史里反查：删除过、还没找回的对象都在这里，点「恢复」一键找回。';
    det.append(sum);
    if (!entries.length) {
      const empty = el(doc, 'div', 'am-note', '回收站为空。');
      empty.dataset.role = 'trash-empty';
      det.append(empty);
      return det;
    }
    // 回放（M3 R5a）：恢复是写操作——回放中入口禁用（写端点另有传输层闸，双保险）。
    const replaying = Boolean(state.replay);
    for (const { p, entry } of entries) {
      const r = el(doc, 'div', `am-row${replaying ? '' : ' click'} am-trash-row`);
      r.dataset.role = 'trash-item';
      r.dataset.trashpath = entry.file.path;
      r.append(
        el(doc, 'span', '', fileLabel(entry.file.path)),
        el(doc, 'span', 'sub', `${p.name} · ${opLabel(entry.batch.op)} · ${batchClock(entry.batch.at)}`),
      );
      if (replaying) {
        r.title = '回放中不能恢复——点工具条「回放」的「当前」退出回放后再恢复';
        r.setAttribute('aria-disabled', 'true');
      } else {
        r.title = '点击恢复这个对象（恢复前会自动留一份现在的底）';
        r.addEventListener('click', () => void restoreHistory(
          p, entry.batch.id, fileLabel(entry.file.path), [entry.file.path],
          '恢复会把这份档案找回原位；如果原位置后来建了同名对象，会被这一版覆盖。',
        ));
      }
      det.append(r);
    }
    return det;
  }

  /** 时间线条目：里程碑 ◆ 标记 + 时间 + 类型 pill + 摘要 +（类型泳道下的项目色标）+ 今天高亮。
   *  体检条目（M2 第 5 轮）pill 绿/红按结论着色；绿红转折行附「由绿转红/由红转绿」标记。
   *  M3 R4：条目级体检 pill 标「验收 A<n>」、豁免条目 pill 标「豁免」（三色与既有体检条目
   *  同款渲染复用——绿/红 + 豁免独立档）。 */
  function timelineItem(r: TimelineRow, now: number, turn?: CheckTurn): HTMLElement {
    const ev = r.event;
    const ts = Date.parse(ev.at);
    const today = Number.isFinite(ts) && isToday(ts, now);
    const mark = checkMarkOf(ev);
    const accId = checkAcceptanceOf(ev);
    const waiveAcc = waiveAcceptanceOf(ev);
    const isWaive = ev.kind === 'waive';
    const item = el(doc, 'button', `am-tl-row${isMilestone(ev) ? ' milestone' : ''}${today ? ' today' : ''}`);
    item.type = 'button';
    item.dataset.tlev = String(r.seq);
    item.dataset.tlproj = r.projectId;
    if (mark) item.dataset.tlcheck = mark;
    if (accId) item.dataset.tlacc = accId;
    if (isWaive) item.dataset.tlwaive = '1';
    const clock = el(doc, 'span', 'am-tl-clock', eventClock(ev, now));
    item.append(clock);
    if (isMilestone(ev)) item.append(el(doc, 'span', 'am-tl-ms')); // ◆ 走 CSS ::before（不进 inner_text）
    if (f_mode_is_kind()) {
      const p = find(r.projectId);
      if (p) item.append(projDot(p));
    }
    const pillText = isWaive
      ? (waiveAcc ? `验收 ${waiveAcc} 豁免` : '豁免')
      : accId ? `验收 ${accId}` : eventKindLabel(ev.kind);
    const pillCls = mark ? ` check ${mark}` : isWaive ? ' check waived' : '';
    item.append(el(doc, 'span', `am-pill type${pillCls}`, pillText));
    const sum = el(doc, 'span', 'am-tl-sum', ev.sum || '（无摘要）');
    if (ev.sum) sum.title = ev.sum; // 截断纪律：两行截断处悬浮必给全文
    item.append(sum);
    if (turn) {
      const t = el(doc, 'span', `am-tl-turn ${turn.to === 'fail' ? 'to-fail' : 'to-pass'}`, turnLabel(turn));
      t.title = turn.to === 'fail'
        ? '这次体检由通过转为失败——点击查看「从上次通过到这次失败之间动了什么」。'
        : '这次体检由失败转回通过——问题已解决。';
      item.append(t);
    }
    if (today) item.append(el(doc, 'span', 'am-tl-todaytag', '今天'));
    item.addEventListener('click', () => openTimelineDrawer(r));
    return item;

    function f_mode_is_kind() {
      return state.timelineFilter.mode === 'kind';
    }
  }

  /** 条目详情抽屉：时间 / 类型 / 项目 / 摘要 / 关联对象 / ⌖ 跳画布（refs 里有功能/文件/目录时）。
   *  体检条目（M2 第 5 轮）追加：结论徽标 + 体检命令 + 「转折区间改动」清单——按 (功能, 时刻)
   *  对齐 GET /api/checks 的记录取 changed（绿→红即「从上次通过到这次失败之间动了什么」）。 */
  function openTimelineDrawer(r: TimelineRow) {
    const ev = r.event;
    const nodes: Node[] = [];
    nodes.push(section('事件详情'));
    nodes.push(row('时间', eventClock(ev, Date.now())));
    nodes.push(row('类型', eventKindLabel(ev.kind)));
    nodes.push(row('项目', r.projectName));
    nodes.push(row('来自', ev.actor || '—'));
    nodes.push(section('摘要'));
    nodes.push(el(doc, 'div', 'am-note', ev.sum || '（无摘要）'));
    const refObj = eventRefObject(ev);
    if (refObj) {
      nodes.push(section('关联对象'));
      nodes.push(row(refObj.label, refObj.id));
    }
    // 体检条目段（绿红转折抽屉）：结论 + 命令 + 转折区间改动清单。
    const mark = checkMarkOf(ev);
    if (mark) {
      const featureId = checkFeatureOf(ev);
      const accId = checkAcceptanceOf(ev);
      const recs = (state.checksLists.get(r.projectId)?.checks ?? [])
        .filter((x) => x.feature === featureId);
      const rec = recs.find((x) => x.at === ev.at);
      const turn = checkTurns(timelineRowsFor()).find((x) => x.projectId === r.projectId && x.seq === r.seq);
      nodes.push(section('体检'));
      if (accId) nodes.push(row('验收条目', accId)); // 条目级运行（M3 R4）：点名的是哪条验收
      nodes.push(row('结论', mark === 'pass' ? '通过' : '失败'));
      if (rec) {
        nodes.push(row('体检命令', rec.cmd));
        if (rec.exit !== null) nodes.push(row('退出码', String(rec.exit)));
        if (rec.timeout) nodes.push(row('终止原因', `超过时限被终止（结果按失败记录）`));
      }
      if (turn && turn.to === 'fail') {
        nodes.push(section('转折区间改动（从上次通过到这次）'));
        const changed = rec?.changed ?? [];
        if (changed.length) {
          const p = find(r.projectId);
          for (const c of changed.slice(0, 10)) {
            nodes.push(row(c, undefined, () => p && selectCard(p.id, `file:${c}`)));
          }
          if (changed.length > 10) nodes.push(el(doc, 'div', 'am-note', `…还有 ${changed.length - 10} 个。`));
        } else {
          nodes.push(el(doc, 'div', 'am-note', '这条记录没有附带改动清单——可能是演示数据，或命令退出时引擎没能从版本历史算出改动。'));
        }
      } else if (turn && turn.to === 'pass') {
        nodes.push(el(doc, 'div', 'am-note', '这次体检由失败转回通过——问题已解决。'));
      }
    }
    // 豁免条目段（M3 R1a D33，R4 呈现）：签字放行的明细（理由/谁/何时/被放行的红灯）。
    if (ev.kind === 'waive') {
      const rec = (state.checksLists.get(r.projectId)?.checks ?? [])
        .find((x) => x.kind === 'waiver' && x.at === ev.at);
      nodes.push(section('体检放行'));
      nodes.push(row('结论', '已豁免（不改绿——之后有改动会重新体检）'));
      const acc = waiveAcceptanceOf(ev);
      if (acc) nodes.push(row('验收条目', acc));
      if (rec?.waiver) {
        nodes.push(row('放行理由', rec.waiver.reason));
        nodes.push(row('签字人', rec.waiver.by));
        nodes.push(row('签字时刻', rec.at.replace('T', ' ').slice(0, 16)));
        if (rec.ref) nodes.push(row('被放行的红灯', rec.ref.replace('T', ' ').slice(0, 16)));
      }
    }
    const target = eventCanvasTarget(ev);
    nodes.push(section('操作'));
    const acts = el(doc, 'div', 'am-acts');
    if (target) {
      const p = find(r.projectId);
      if (p) {
        acts.append(button('⌖ 在画布上定位', () => locateOnCanvas(p.id, target)));
      }
    } else {
      nodes.push(el(doc, 'div', 'am-note', '这条事件没有可定位的画布对象。'));
    }
    nodes.push(acts);
    openDrawer(ev.sum ? ev.sum.slice(0, 24) + (ev.sum.length > 24 ? '…' : '') : '事件详情', nodes);
  }

  /** 画布卡抽屉的「归属的坑」段（M2 第 3 轮联动）：未修红色置顶（sortPits 保证），行点击跳坑库页开详情。
   *  有未修坑时先出一条触达提示（原型 :1157「这条路径上有 N 个已知坑」同款语义）；
   *  D29 ②（M3 R6a）：触达未修坑时同时提示同类已解坑的解法摘要（确定性现算，≤3 条）。 */
  function mountedPitsSection(p: ProjectView, key: string, nodes: Node[]) {
    const pits = pitsOnCard(state.pitLists.get(p.id) ?? [], key);
    if (!pits.length) return;
    const unfixed = pits.filter((x) => x.state === '未修').length;
    if (unfixed > 0) {
      nodes.push(el(doc, 'div', 'am-warn', `注意：这里挂着 ${pits.length} 个坑，其中 ${unfixed} 个未修——动手前先看红色那条。`));
      const all = state.pitLists.get(p.id) ?? [];
      const seen = new Set<string>();
      const hits: PitItem[] = [];
      for (const pit of pits) {
        if (pit.state !== '未修') continue;
        for (const h of similarSolutions(all, { id: pit.id, title: pit.title, mounts: pit.mounts })) {
          if (seen.has(h.pit.id)) continue;
          seen.add(h.pit.id);
          hits.push(h.pit);
        }
      }
      if (hits.length) {
        const wrap = el(doc, 'div', 'am-similar am-similar-touch');
        wrap.dataset.role = 'pit-touch-solutions';
        wrap.append(el(doc, 'p', 'am-simhead', '类似坑的既有解法'));
        for (const hit of hits.slice(0, 3)) {
          const row = el(doc, 'button', 'am-simrow');
          row.type = 'button';
          row.dataset.pit = hit.id;
          row.append(el(doc, 'span', 'am-simname', `${hit.title || hit.id}（${hit.state}）`));
          row.append(el(doc, 'span', 'am-simhow', hit.how));
          row.addEventListener('click', () => {
            setPage('pits');
            openPitDrawer(p, hit);
          });
          wrap.append(row);
        }
        nodes.push(wrap);
      }
    }
    nodes.push(section(`归属的坑（${pits.length}）`));
    for (const pit of pits) {
      const r = el(doc, 'div', `am-row click am-pitref${pit.state === '未修' ? ' unfixed' : ''}`);
      r.append(el(doc, 'span', '', pit.title || pit.id));
      r.append(el(doc, 'span', `sub am-pstat ${pit.state === '已修' ? 'ok' : pit.state === '未修' ? 'err' : 'warn'}`, pit.state));
      r.addEventListener('click', () => {
        setPage('pits');
        openPitDrawer(p, pit);
      });
      nodes.push(r);
    }
  }

  // ---- 四本账（P5 账本挂节点切片，需求正典 F2「点功能→出任务/文档/坑」+ N4 决策记忆）----
  // 账已记在任务库/文档库/坑库/记忆页（「躺左侧页面」），功能抽屉按「归属这个功能」拉齐成
  // 四组：任务书 / 文档 / 坑 / 决策记忆——拼装口径在 ledger.ts 纯函数（与区域图、坑库归属
  // 桶同一套），每组行可点跳对应详情页；数据缓存缺时异步补齐后填充（段体先给占位）。

  /** 缺口胶囊（三态逐字，矩阵行与图例共用；title 白话——第一次打开的人能看懂缺口在说什么）。 */
  function gapPill(gap: AcceptanceGap): HTMLElement {
    const pill = el(doc, 'span', `am-gap-pill ${gapTone(gap)}`, ACCEPTANCE_GAP_LABELS[gap]);
    pill.dataset.role = 'acc-gap';
    pill.dataset.gap = gap;
    pill.title = ACCEPTANCE_GAP_TITLES[gap];
    return pill;
  }

  /** 缺口图例（三态计数恒三键零也出；title 随胶囊白话）。 */
  function gapLegend(rows: GapRow[]): HTMLElement {
    const legend = el(doc, 'div', 'am-gap-legend');
    legend.dataset.role = 'gap-legend';
    const counts = gapCounts(rows);
    for (const key of ['red-open', 'not-rerun', 'no-evidence'] as const) {
      const s = el(doc, 'span', `am-gap-pill ${gapTone(key)}`, `${ACCEPTANCE_GAP_LABELS[key]} ${counts[key]}`);
      s.title = ACCEPTANCE_GAP_TITLES[key];
      legend.append(s);
    }
    return legend;
  }

  /** 功能抽屉的「四本账」段（异步填充）：任务书 / 文档 / 坑 / 决策记忆。坑组复用
   *  mountedPitsSection（未修触达提示 + 类似坑解法入口 D29 + 未修置顶清单）；空组给一句
   *  白话（不装空、不误导——第一次打开的人知道这里会记什么）。 */
  function ledgerSection(p: ProjectView, feat: { id: string }, card: CardSpec, nodes: Node[]) {
    nodes.push(section('该功能的任务、文档、坑与记忆'));
    const box = el(doc, 'div', '');
    box.dataset.role = 'feature-ledger';
    box.append(el(doc, 'div', 'am-note', '正在加载…'));
    nodes.push(box);
    void (async () => {
      if (p.mode === 'initialized') {
        await ensureTaskLists();
        await ensureDocLists();
        await ensurePitLists();
        await ensureMemoryLists();
      }
      if (!box.isConnected) return;
      const fid = feat.id;
      const parts: Node[] = [];
      // ① 任务书：计划/实际影响它、或覆盖它的验收条目的任务（+阶段与来源标注）。
      const tasks = featureLedgerTasks(fid, state.taskLists.get(p.id) ?? []);
      parts.push(section(`任务书（${tasks.length}）`));
      if (!tasks.length) {
        parts.push(el(doc, 'div', 'am-note', '还没有任务指向这个功能——任务库里的任务计划改它、实际改了它、或覆盖它的验收条目时会记到这里。'));
      }
      for (const { t, how } of tasks) {
        const r = el(doc, 'div', 'am-row click');
        r.dataset.role = 'ledger-task';
        r.dataset.task = t.id;
        r.append(el(doc, 'span', '', t.title || t.id));
        r.append(el(doc, 'span', 'sub', `${t.stage} · ${how.map((h) => LEDGER_HOW_LABELS[h]).join('、')}`));
        r.title = '点击查看任务详情（任务书正文、分诊与阶段、覆盖的验收）。';
        r.addEventListener('click', () => {
          if (state.page !== 'tasks') setPage('tasks');
          openTaskDrawer(p, t);
        });
        parts.push(r);
      }
      // ② 文档：归属它的文档（+需求类型标注），点行跳阅读页。
      const docs = featureLedgerDocs(fid, state.docLists.get(p.id)?.list.docs ?? []);
      parts.push(section(`文档（${docs.length}）`));
      if (!docs.length) {
        parts.push(el(doc, 'div', 'am-note', '还没有文档归属这个功能——文档库里的文档挂到它名下时会列在这里。'));
      }
      for (const d of docs) {
        const r = el(doc, 'div', 'am-row click');
        r.dataset.role = 'ledger-doc';
        r.dataset.path = d.path;
        r.append(el(doc, 'span', '', d.title || d.path.split('/').pop() || d.path));
        r.append(el(doc, 'span', 'sub', `${d.type || '未标'} · ${d.status || '未标状态'}`));
        r.title = '点开阅读这篇文档。';
        r.addEventListener('click', () => {
          state.docReader = { project: p.id, path: d.path };
          setPage('docs');
        });
        parts.push(r);
      }
      // ③ 坑：未修触达提示 + 类似坑解法入口 + 未修置顶清单（mountedPitsSection 同款，
      //  段名「归属的坑（N）」由它给出）；空表时这里给段名与白话空态。
      const pits = featureLedgerPits(fid, state.pitLists.get(p.id) ?? []);
      if (!pits.length) {
        parts.push(section('归属的坑（0）'));
        parts.push(el(doc, 'div', 'am-note', '这个功能名下没有挂坑——踩过的问题与绕过/修复办法记到坑库时会挂到这里。'));
      } else {
        mountedPitsSection(p, card.key, parts);
      }
      // ④ 决策记忆：项目知识里挂它的条目（遗忘态不进账），点行跳记忆页详情。
      const memories = featureLedgerMemories(fid, state.memoryLists.get(p.id)?.project ?? []);
      parts.push(section(`决策记忆（${memories.length}）`));
      if (!memories.length) {
        parts.push(el(doc, 'div', 'am-note', '还没有项目记忆挂到这个功能——为什么这么做、有什么约束沉淀到记忆页后会记到这里。'));
      }
      for (const m of memories) {
        const r = el(doc, 'div', 'am-row click');
        r.dataset.role = 'ledger-memory';
        r.dataset.mid = m.id;
        r.append(el(doc, 'span', '', m.title || m.id));
        r.append(el(doc, 'span', 'sub', `${m.kind}${m.sub ? ` · ${m.sub}` : ''}`));
        r.title = '点击查看这条记忆详情（为什么/怎么用/生命周期）。';
        r.addEventListener('click', () => {
          if (state.page !== 'memory') setPage('memory');
          openMemoryDrawer(p, 'project', m);
        });
        parts.push(r);
      }
      parts.push(el(doc, 'div', 'am-note', '汇总该功能的任务、文档、坑与决策记忆'));
      box.replaceChildren(...parts);
    })();
  }

  /** 功能抽屉的「体检」段（M2 第 5 轮，PLAN §11.9 §7）：三态结论 + 最近一次运行结果 +
   *  「运行体检」按钮真链路（POST /api/checks/run）+ 自上次通过以来改动清单。命令编辑不做
   *  UI 输入框（安全配置人手编协议文件，PLAN §11.9 备选 G），段内给白话指引。 */
  function checkSection(p: ProjectView, feat: { id: string; name: string; check?: string }, card: CardSpec, nodes: Node[]) {
    nodes.push(section('体检'));
    if (!feat.check) {
      nodes.push(el(doc, 'div', 'am-note', '这个功能还没有配体检命令——在项目档案里给它写上 check 字段后，这里就能一键体检。'));
      return;
    }
    const ck = state.checksLists.get(p.id);
    const h = ck?.features.find((x) => x.feature === feat.id);
    // 功能级记录子流（D32：条目级记录不混进功能结论——同功能且 `acceptance` 为空的行才是功能级）。
    const stream = (ck?.checks ?? []).filter((x) => x.feature === feat.id && (x.acceptance ?? null) === null);
    const last = [...stream].reverse().find((x) => x.kind !== 'waiver') ?? null;
    if (h) {
      const b = healthBadge(h);
      const badge = el(doc, 'span', `am-bdg am-healthbdg ${b.tone}`, b.label);
      badge.title = b.title;
      const head = el(doc, 'div', 'am-row');
      head.append(el(doc, 'span', '', '健康'), badge);
      nodes.push(head);
      // D33 可见面：已豁免态显示理由/谁/何时（定稿表 #5 整句在徽标 title 里，这里给明细）。
      if (h.waiver) {
        const w = h.waiver;
        const wl = el(doc, 'div', 'am-note',
          `已豁免：${w.by} 于 ${w.at.replace('T', ' ').slice(0, 16)} 签字放行（理由：${w.reason}）。之后有改动会重新体检。`);
        wl.dataset.role = 'feature-waiver';
        nodes.push(wl);
      }
      // D27 可见面（M3 R5b）：冲突预警说明行——与画布黄条/收件箱候选同一推导（GET /api/checks
      //  的 conflict 字段），黄条是叠加信号不改上面的健康结论。
      if (h.conflict) {
        const cl = el(doc, 'div', 'am-note am-conflict-note', conflictDrawerNote(h.conflict));
        cl.dataset.role = 'feature-conflict';
        nodes.push(cl);
      }
    }
    nodes.push(row('体检命令', feat.check));
    if (last) {
      nodes.push(row('最近一次', `${last.ok ? '通过' : last.timeout ? '超时终止' : '失败'} · ${eventTime(last.at)}${last.exit !== null ? ` · 退出码 ${last.exit}` : ''}`));
    } else {
      nodes.push(row('最近一次', '还没运行过'));
    }
    const changed = h?.changed ?? [];
    if (changed.length) {
      nodes.push(section(`自上次通过以来改动（${changed.length}）`));
      for (const c of changed.slice(0, 10)) {
        nodes.push(row(c, undefined, () => selectCard(p.id, `file:${c}`)));
      }
      if (changed.length > 10) nodes.push(el(doc, 'div', 'am-note', `…还有 ${changed.length - 10} 个，运行体检后这里会更新。`));
    }
    const runBtn = button('运行体检', () => void runCheck());
    runBtn.dataset.role = 'check-run';
    const acts = el(doc, 'div', 'am-acts');
    acts.append(runBtn);
    nodes.push(acts);
    nodes.push(el(doc, 'div', 'am-note', '点「运行体检」会实际运行这条命令并记录结果；绿 = 通过，琥珀 = 通过之后有改动还没复检，红 = 最近一次失败。'));

    async function runCheck() {
      if (runBtn.disabled) return;
      runBtn.disabled = true;
      runBtn.textContent = '体检中…';
      try {
        const r: CheckRunResult = await api.runChecks(p.id, feat.id);
        void refreshGraphMeta(p); // checks.jsonl 是新文件 → 未提交数变化
        await refreshChecksLists(p.id);
        void refreshEvents(); // 时间线的体检条目实时跟上
        if (state.page === 'canvas') renderCanvas(); // 画布徽标/冲突黄条即时跟上（refreshPitLists 同款惯例）
        const res = r.results[0];
        if (res?.ok) toast(`体检通过：「${feat.name}」`);
        else if (res?.timeout) toast(`体检超时被终止：「${feat.name}」（结果已记录）`, 'err');
        else toast(`体检失败：「${feat.name}」${res?.stderr ? `——${res.stderr.slice(0, 120)}` : '（结果已记录）'}`, 'err');
        openCardDrawer(card); // 重开抽屉：健康徽标与最近一次结果跟上
      } catch (e) {
        toast(`运行体检失败：${describeError(e)}`, 'err');
        runBtn.disabled = false;
        runBtn.textContent = '运行体检';
      }
    }
  }

  /** 功能抽屉的「验收条目」段（M3 R4，D32/D33）：条目清单 + 逐条结论五态 + 逐条「运行体检」
   *  真链路（POST /api/checks/run 点名条目）+ 红灯条目的「复核后放行」豁免入口
   *  （POST /api/checks/waive，理由必填）+ 已豁免徽标明细（理由/谁/何时，D33 不复绿）。
   *  P5 起随带缺口视图：图例三态计数 + 逐条缺口胶囊（gap.ts 现算，与结论矩阵同一数据源）。 */
  function acceptanceSection(p: ProjectView, feat: { id: string; name: string; acceptance?: AcceptanceEntry[] }, card: CardSpec, nodes: Node[]) {
    const list = feat.acceptance ?? [];
    nodes.push(section(`验收条目（${list.length}）`));
    if (!list.length) {
      nodes.push(el(doc, 'div', 'am-note', '这个功能还没有验收条目——需求采纳或编辑功能后，验收标准会列在这里。'));
      return;
    }
    const ck = state.checksLists.get(p.id);
    const featureStale = ck?.features.find((x) => x.feature === feat.id)?.state === 'stale';
    const gaps = gapRowsOf(feat, ck?.checks ?? [], feat.id, featureStale);
    nodes.push(gapLegend(gaps));
    const grid = el(doc, 'div', 'am-acc');
    grid.dataset.role = 'feature-acceptance';
    list.forEach((a, gi) => {
      const hasCheck = !!a.check?.trim();
      const records = acceptanceStreamOf(p.id, feat.id, a.id);
      const st = acceptanceState(records, hasCheck);
      const row = el(doc, 'div', 'am-acc-row');
      row.dataset.role = 'acc-row';
      row.dataset.aid = `${feat.id}:${a.id}`;
      row.append(el(doc, 'span', 'am-acc-id', `${feat.id} · ${a.id}`));
      row.append(el(doc, 'span', 'am-acc-text', a.text));
      row.append(el(doc, 'span', hasCheck ? 'am-acc-check' : 'am-acc-check manual', hasCheck ? `可体检：${a.check}` : '人工验收'));
      const foot = el(doc, 'div', 'am-acc-foot');
      foot.append(accStatePill(st));
      const gap = gaps[gi]?.gap ?? null;
      if (gap) foot.append(gapPill(gap));
      const acts = el(doc, 'div', 'am-acc-acts');
      // 只读项目没有项目档案，跑不了体检也不落豁免（引擎同拒 403）——入口不渲染。
      const canAct = p.mode === 'initialized';
      if (hasCheck && canAct) {
        const runBtn = button('运行体检', () => void runAcceptance(a.id));
        runBtn.dataset.role = 'acc-run';
        runBtn.dataset.aid = a.id;
        acts.append(runBtn);
      }
      if (st === 'fail' && canAct) {
        const wv = button('复核后放行', () => void waiveAcceptance(a.id));
        wv.dataset.role = 'acc-waive';
        wv.dataset.aid = a.id;
        wv.classList.add('danger');
        acts.append(wv);
      }
      foot.append(acts);
      row.append(foot);
      const last = lastRunRecord(records);
      if (last) {
        const line = el(doc, 'div', 'am-note', `最近一次：${runRecordSummary(last)}`);
        line.dataset.role = 'acc-last-run';
        row.append(line);
      }
      if (st === 'waived') {
        const w = activeWaiver(records);
        if (w) {
          const line = el(doc, 'div', 'am-note',
            `已豁免：${w.by} 于 ${w.at.replace('T', ' ').slice(0, 16)} 签字放行（理由：${w.reason}）。之后有改动会重新体检，复检通过才算绿。`);
          line.dataset.role = 'acc-waiver';
          row.append(line);
        }
      }
      grid.append(row);
    });
    nodes.push(grid);
    nodes.push(el(doc, 'div', 'am-note',
      '点「运行体检」会真的跑这条验收的体检命令并记录结果；红灯可以「复核后放行」——放行必须写理由，'
      + '是对这一次结论的签字，不改绿灯（之后有改动会重新体检，复检通过才算绿）。'));
    nodes.push(el(doc, 'div', 'am-note',
      '缺口标签说的是证据覆盖：有声明无证据 = 写了体检命令还没跑过；有证据未复跑 = 通过之后这个功能又有改动；'
      + '红灯未豁免 = 最近一次失败还没人签字放行。人工验收与已豁免的条目不算缺口。'));

    /** 逐条运行真链路：点名条目跑它的体检命令（checks/run acceptance），刷新后重开抽屉。 */
    async function runAcceptance(aid: string) {
      try {
        const r: CheckRunResult = await api.runChecks(p.id, feat.id, { acceptance: aid });
        void refreshGraphMeta(p); // checks.jsonl 是新文件 → 未提交数变化
        await refreshChecksLists(p.id);
        void refreshEvents(); // 时间线的验收条目实时跟上
        if (state.page === 'canvas') renderCanvas(); // 缺口角标即时跟上（红灯亮/灭，checkSection 同款惯例）
        const res = r.results[0];
        const label = `${feat.name} · ${aid}`;
        if (res?.ok) toast(`验收通过：「${label}」`);
        else if (res?.timeout) toast(`验收超时被终止：「${label}」（结果已记录）`, 'err');
        else toast(`验收失败：「${label}」${res?.stderr ? `——${res.stderr.slice(0, 120)}` : '（结果已记录）'}`, 'err');
        openCardDrawer(card); // 重开抽屉：结论胶囊与最近一次结果跟上
      } catch (e) {
        toast(`运行验收体检失败：${describeError(e)}`, 'err');
      }
    }

    /** 红灯签字放行真链路（D33）：理由必填（空理由不发请求、弹窗重来）、签字人可选
     *  （引擎缺省落「用户」）；成功后重开抽屉显示「已豁免」与明细（不复绿）。 */
    async function waiveAcceptance(aid: string) {
      for (;;) {
        const reasonInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
        reasonInput.placeholder = '为什么放行（必填，一句话）';
        reasonInput.dataset.role = 'waive-reason';
        const byInput = el(doc, 'input', 'am-dlg-input') as HTMLInputElement;
        byInput.placeholder = '谁签字（可留空——留空按「用户」记录）';
        byInput.dataset.role = 'waive-by';
        const dlg = openDialog(doc, ui.root, {
          title: `复核后放行 → ${feat.name} · ${aid}`,
          body: [
            el(doc, 'p', 'am-dlg-p',
              `「${aid}」最近一次体检是失败的。放行 = 你看过并签字，这条红灯不再挡着——但它不会变绿：`
              + '之后有改动会重新体检，复检通过才算绿。'),
            reasonInput,
            byInput,
          ],
          confirmText: '签字放行',
          cancelText: '再想想',
          warn: true,
        });
        reasonInput.focus();
        if ((await dlg.result) !== 'confirm') return;
        const reason = reasonInput.value.trim();
        if (!reason) {
          toast('放行理由必填——写清为什么这次可以放行', 'err');
          continue;
        }
        try {
          await api.waiveChecks(p.id, feat.id, {
            reason,
            ...(byInput.value.trim() ? { by: byInput.value.trim() } : {}),
            acceptance: aid,
          });
          await refreshChecksLists(p.id);
          void refreshEvents(); // 时间线的豁免条目实时跟上
          void refreshGraphMeta(p);
          if (state.page === 'canvas') renderCanvas(); // 缺口角标即时跟上（红灯豁免后灭）
          toast(`已签字放行：「${feat.name} · ${aid}」（不改绿，改动后会重新体检）`);
          openCardDrawer(card);
          return;
        } catch (e) {
          toast(`放行失败：${describeError(e)}`, 'err');
          return;
        }
      }
    }
  }

  /** 「关于」弹窗（S4 品牌，2026-11-13 改名双名）：立绘 + 「鲸瞰工作台 Spyhop」+ 内核版本。 */
  function openAboutDialog() {
    const body: Node[] = [];
    const hero = el(doc, 'div', 'am-about-hero');
    const img = el(doc, 'img', 'am-about-mascot');
    img.src = BRAND.serious;
    img.alt = '';
    img.draggable = false;
    hero.append(img);
    const names = el(doc, 'div', 'am-about-names');
    names.append(el(doc, 'b', '', '鲸瞰工作台 Spyhop'));
    names.append(el(doc, 'p', 'am-about-sub', opts.transport.kind === 'mock' ? 'Spyhop · 演示数据' : `服务 v${state.version || '?'}`));
    hero.append(names);
    body.push(hero);
    body.push(el(doc, 'p', 'am-dlg-p', '把仓库扫描成一张图：功能、文件与改动波及面，一眼看清。'));
    body.push(el(doc, 'p', 'am-dlg-p', `连接：${opts.transport.describe}`));
    body.push(el(doc, 'p', 'am-dlg-p am-about-fine', '鲸鱼娘形象来自 dsh 社区二创生态（CC BY-NC-SA 4.0），署名见 ui/public/brand/NOTICE.md。'));
    openDialog(doc, ui.root, {
      title: '关于',
      body,
      confirmText: '好的',
      cancelText: null,
    });
  }


  const section = (title: string) => el(doc, 'div', 'am-h', title);

  function row(label: string, sub?: string, onClick?: () => void): HTMLElement {
    const r = el(doc, 'div', onClick ? 'am-row click' : 'am-row');
    r.append(el(doc, 'span', '', label));
    if (sub !== undefined) r.append(el(doc, 'span', 'sub', sub));
    if (onClick) r.addEventListener('click', onClick);
    return r;
  }

  /**
   * 波及清单行（S3 跳数缩进 + S3-2 两列右对齐）：按跳数阶梯缩进 + 琥珀竖线；跳数列琥珀右对齐，
   * 文件波及附目录路径列（第二行右对齐，文件全路径悬停可见）——行内全部 keep-all 不再断词换行；
   * 悬停经 canvas.hover 高亮画布上对应卡（右栏与画布联动），点击跳转选中该卡（同旧行为）。
   */
  function hopRow(card: string, hop: number, label: string, dir?: string, onClick: () => void = () => {}): HTMLElement {
    const r = el(doc, 'div', 'am-row click am-hoprow');
    r.dataset.card = card;
    r.style.setProperty('--am-hop', String(hop));
    const lb = el(doc, 'span', 'am-hoplb', label);
    lb.title = label;
    const tag = el(doc, 'span', 'am-hoptag', `${hop} 层`);
    // 「层」首次出现处的白话注解（对照表 #18）：层 = 一次引用为一层。
    tag.title = '层数 = 一次引用为一层';
    r.append(lb, tag);
    if (dir) {
      const p = el(doc, 'span', 'am-hoppath', dir);
      p.title = card.slice(card.indexOf('|') + 1);
      r.append(p);
    }
    r.addEventListener('click', onClick);
    r.addEventListener('mouseenter', () => canvas.hover(card));
    r.addEventListener('mouseleave', () => canvas.hover(null));
    return r;
  }

  function button(text: string, onClick: () => void, primary = false): HTMLButtonElement {
    const b = el(doc, 'button', primary ? 'am-btn pri' : 'am-btn', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function input(value: string, placeholder: string, role: string): HTMLInputElement {
    const i = el(doc, 'input', 'am-input');
    i.type = 'text';
    i.value = value;
    i.placeholder = placeholder;
    i.dataset.role = role;
    return i;
  }

  /** 文件清单行（F4 草稿态）：路径 + 移除按钮；path 点选跳到该文件卡（同功能抽屉）。 */
  function fileRow(p: ProjectView, file: string, onRemove?: (file: string) => void): HTMLElement {
    if (!onRemove) return row(file, undefined, () => selectCard(p.id, `file:${file}`));
    const r = el(doc, 'div', 'am-row');
    const code = el(doc, 'code', '', file);
    code.addEventListener('click', () => selectCard(p.id, `file:${file}`));
    const rm = el(doc, 'button', 'am-mini', '移除');
    rm.type = 'button';
    rm.dataset.role = 'rm-file';
    rm.dataset.file = file;
    rm.addEventListener('click', () => onRemove(file));
    r.append(code, rm);
    return r;
  }

  /** 「＋ 添加文件」候选清单：项目入图文件中不在草稿里的（<details> 展开节省抽屉高度）。 */
  function addFilesBlock(p: ProjectView, draft: FeatureDraft, onChange: (d: FeatureDraft) => void): HTMLElement {
    const inDraft = new Set(draft.files);
    const rest = p.graph.nodes
      .filter((n) => n.kind === 'file' && !inDraft.has(n.key.slice('file:'.length)))
      .map((n) => n.key.slice('file:'.length));
    const det = el(doc, 'details', 'am-addfiles');
    const sum = el(doc, 'summary', '', `添加文件（候选 ${rest.length}）`);
    sum.prepend(iconEl(doc, 'plus'));
    det.append(sum);
    const list = el(doc, 'div', 'am-addlist');
    if (!rest.length) list.append(el(doc, 'div', 'am-note', '没有其他可添加的文件。'));
    for (const f of rest.slice(0, 200)) {
      const r = el(doc, 'div', 'am-row click');
      r.dataset.role = 'add-file';
      r.dataset.file = f;
      r.append(el(doc, 'code', '', f));
      r.addEventListener('click', () => onChange(reduceDraft(draft, { type: 'add-files', files: [f] })));
      list.append(r);
    }
    if (rest.length > 200) list.append(el(doc, 'div', 'am-note', `… 另 ${rest.length - 200} 个`));
    det.append(list);
    return det;
  }

  // ---- 全景追溯（0.1.1 P3，画布第四种视图态）----
  // 与 renderCanvas 同拍重建：项目 → 当前四层全量图与折叠态。波及（waveOf / 改动影响）读这份缓存，
  // 避免每次点卡重算；缺席时（渲染前的程序化调用）现算一份兜底，正确性优先。
  const traceModels = new Map<string, { model: TraceModel; folded: Set<TraceLayerName> }>();

  /** 某项目的用户折叠覆盖（会话内；保护线方案由 traceFolded 现算，用户选择叠在上面）。 */
  function foldUserOf(pid: string): { open: Set<TraceLayerName>; closed: Set<TraceLayerName> } {
    const rec = state.trace?.folded[pid];
    return { open: new Set(rec?.open ?? []), closed: new Set(rec?.closed ?? []) };
  }

  /** 点折叠卡「展开」或点层名旁「折叠」：写覆盖 + 重渲（两条入口同一个状态源）。 */
  function setTraceFold(pid: string, layer: TraceLayerName, open: boolean): void {
    if (!state.trace) return;
    const cur = foldUserOf(pid);
    if (open) {
      cur.open.add(layer);
      cur.closed.delete(layer);
    } else {
      cur.closed.add(layer);
      cur.open.delete(layer);
    }
    state.trace.folded[pid] = { open: [...cur.open], closed: [...cur.closed] };
    renderAll();
  }

  function traceOf(pid: string): { model: TraceModel; folded: Set<TraceLayerName> } | null {
    const hit = traceModels.get(pid);
    if (hit) return hit;
    const p = find(pid);
    if (!p || !state.trace) return null;
    const model = collectTraceGraph({
      project: pid,
      graph: graphForOwner(p.graph, state.ownerFilter),
      tasks: state.taskLists.get(pid) ?? [],
      specs: state.docLists.get(pid)?.specs ?? [],
    });
    const folded = traceFolded(model, foldUserOf(pid));
    traceModels.set(pid, { model, folded });
    return { model, folded };
  }

  /** 亮灯波及（F3；D34 入边闭包）：选中功能 → 引用它的功能；选中文件 → 引用它的文件；目录卡不波及。
   *  全景追溯（0.1.1 P3）：四层全图上的卡跨层贯穿（文件 → 功能 → 任务 → 需求，折叠卡代整层亮）。 */
  function waveOf(card: CardSpec): Map<string, number> | null {
    const p = find(card.project);
    if (!p) return null;
    if (state.trace && card.layer) {
      const t = traceOf(card.project);
      return t ? traceWaveOf(t.model, card.key, t.folded) : null;
    }
    if (card.kind === 'feature') {
      const id = card.key.slice('feature:'.length);
      const hops = featureDownstream(p.graph, id);
      return new Map([...hops].map(([fid, hop]) => [cardId(card.project, featureKey(fid)), hop]));
    }
    if (card.kind === 'file') {
      const rel = card.key.slice('file:'.length);
      const hops = fileDownstream(p.graph, rel);
      return new Map([...hops].map(([f, hop]) => [cardId(card.project, `file:${f}`), hop]));
    }
    return null;
  }

  /** 功能波及 fitView 的缩放下限（S3）：保持当前语义分级（文件级 ≥1.2 / 模块级 ≥0.7），跨级会让场景重排。
   *  文件波及不走此下限（S3-2 改聚焦布局 + 亮灯冻结分级），渲染层按 WAVE_FIT 处理。 */
  const waveZoomFloor = () => waveMinZ(state.detail, state.mode, state.codeLayer);

  /** 选中卡片（用户点击、⌖ 定位与 devbridge 同一路径）：选中 + 亮灯波及 + 详情抽屉。
   *  `opts.wave=false` 只选中不亮灯（区域图互跳取景参数；缺省亮灯不变）。返回是否命中。 */
  function selectCard(project: string, key: string, opts?: { wave?: boolean }): boolean {
    const id = cardId(project, key);
    const card = currentCards().find((c) => c.id === id) ?? null;
    canvas.select(card ? id : null);
    canvas.applyWave(card && opts?.wave !== false ? waveOf(card) : null, { minZ: waveZoomFloor() });
    if (card) openCardDrawer(card);
    syncWsDot();
    return card !== null;
  }

  function projectSection(p: ProjectView): Node[] {
    const nodes: Node[] = [section('项目'), row(p.name, p.mode === 'initialized' ? '已初始化' : '只读', () => openProjectDrawer(p))];
    if (p.mode !== 'initialized') {
      nodes.push(el(doc, 'div', 'am-warn', '只读打开：拖动只在本次会话有效，不写入该目录。'));
    }
    return nodes;
  }

  /** 橡皮筋框选 → 建功能（F4，PLAN §6）：命中文件卡后转交 openCreateFeatureDraft（同一抽屉）。 */
  function openCreateFeatureDrawer(hits: string[]) {
    const specs = hits.map((id) => currentCards().find((c) => c.id === id)).filter((c): c is CardSpec => Boolean(c));
    const projects = [...new Set(specs.map((c) => c.project))];
    if (projects.length !== 1) {
      toast('框选跨了多个项目：建功能只能在单个项目内，请缩小框选范围后重选。', 'err');
      return;
    }
    const p = find(projects[0]);
    if (!p) return;
    openCreateFeatureDraft(p, specs.map((c) => c.key.slice('file:'.length)), '');
  }

  /** 建功能抽屉（F4 框选与收件箱聚簇候选「改后采纳」共用）：草稿态可改名（预填建议名）、
   *  填归属人（M2 第 10 轮 D15，可选）、增删文件（预填候选文件集）；提交走 feature/create 写回 features.json。 */
  function openCreateFeatureDraft(proj: ProjectView, files: string[], presetName: string) {
    const p = proj; // 闭包内 TS 不保留收窄，取 const 副本
    let draft = initDraft(presetName, files);
    let busy = false;
    const nameInput = input(presetName, '功能名称（必填）', 'feature-name');
    const ownerInput = input('', '归属人（可选，如：张三）', 'feature-owner');
    const filesWrap = el(doc, 'div');
    const acts = el(doc, 'div', 'am-acts');
    const create = button(`创建功能（${draft.files.length} 文件）`, () => void submit(), true);
    create.dataset.role = 'feature-create';

    function renderDynamic() {
      create.textContent = `创建功能（${draft.files.length} 文件）`;
      create.disabled = busy || !draftNameOk(draft);
      const fw = el(doc, 'div');
      fw.append(section(`文件（${draft.files.length}）`));
      for (const f of draft.files) {
        fw.append(fileRow(proj, f, (file) => {
          draft = reduceDraft(draft, { type: 'remove-file', file });
          renderDynamic();
        }));
      }
      fw.append(addFilesBlock(proj, draft, (d) => {
        draft = d;
        renderDynamic();
      }));
      filesWrap.replaceChildren(...fw.childNodes);
    }

    async function submit() {
      if (busy || !draftNameOk(draft)) return;
      busy = true;
      create.disabled = true;
      create.textContent = '创建中…';
      const name = nameInput.value.trim();
      const owner = ownerInput.value.trim();
      const files = draft.files;
      try {
        const res = await api.createFeature(proj.id, name, files, undefined, owner || undefined);
        if (res.initialized) proj.mode = 'initialized';
        await refreshProject(proj.id);
        void refreshInboxData(); // 新功能改变归属 → 聚簇候选与徽标实时跟上
        toast(`已创建功能「${name}」（${res.id}，${files.length} 文件）${owner ? `，归属 ${owner}` : ''}${res.initialized ? '，并在该目录建立了项目档案' : ''}`);
        selectCard(proj.id, featureKey(res.id));
      } catch (e) {
        toast(`创建功能失败：${describeError(e)}`, 'err');
        busy = false;
        renderDynamic();
      }
    }

    const body: Node[] = [section('从框选建功能'), row('项目', proj.name)];
    if (p.mode !== 'initialized') {
      body.push(el(doc, 'div', 'am-warn', '该目录还没有项目档案：创建功能将写入项目档案数据文件（功能映射等）。'));
    }
    body.push(section('名称'), nameInput, section('归属（可选）'), ownerInput, filesWrap, acts);
    acts.append(create, button('取消', closeDrawer));
    renderDynamic();
    openDrawer('新建功能', body);
    nameInput.addEventListener('input', () => {
      draft = reduceDraft(draft, { type: 'set-name', name: nameInput.value });
      renderDynamic();
    });
    nameInput.focus();
  }

  // ---- 画布批注（0.2.0 P5「画布批注：意图发给 agent」，画布第四手势）：批注模式下点选/
  //      框选节点 → 组件化弹窗写一句话意图（连写多条、可查看删除）→「发给 agent」进收件箱
  //      （kind=canvas-note，「画布意图」卡）。与 Shift+框选建功能手势互斥（互斥判定只走
  //      marqueeRouteOf 一处）；agent 侧「意图→任务书」富起草流是 /spyhop skill 后续增强。 ----

  /** 批注引用的显示名（画布意图卡对象名 / 弹窗选中清单）：功能给名称、任务给标题、文件给
   *  相对路径；查不到就原样显示稳定 ID（不臆造）。 */
  function noteRefLabel(p: ProjectView | null | undefined, ref: string): string {
    if (!p) return ref;
    if (ref.startsWith('feature:')) {
      return p.graph.features.find((f) => featureKey(f.id) === ref)?.name ?? ref;
    }
    if (ref.startsWith('task:')) {
      const t = (state.taskLists.get(p.id) ?? []).find((x) => `task:${x.id}` === ref);
      return t?.title || ref;
    }
    return ref.startsWith('file:') ? ref.slice('file:'.length) : ref;
  }

  /** 批注模式开合（工具条「画布批注」与快捷键 A 同一条链路；Esc 退出）。与 Shift+框选建功能
   *  手势互斥：批注开着时橡皮筋命中三类卡且路由到批注弹窗，绝不进建功能流程；关着时一切照旧。
   *  回放只读不进批注。进出都换状态条提示、光标态与橡皮筋命中集；不写回相机（程序行为）。 */
  function switchAnnotate(next: boolean) {
    if (next === state.annotate) return;
    if (next && state.replay) {
      toast('回放中为只读，不能写批注；请先退出回放', 'err');
      return;
    }
    state.annotate = next;
    ui.annotateBtn.setAttribute('aria-pressed', String(next));
    ui.hint.textContent = next ? CANVAS_HINT_ANNOTATE : CANVAS_HINT_DEFAULT;
    ui.body.classList.toggle('am-annotate', next);
    canvas.setMarqueeKinds(marqueeKindsFor(next));
    if (!next) {
      // Esc 退出 / 关按钮：输入弹窗随之关（没记下的输入不残留——已写条目留在队列可继续发）。
      state.annotateDlg?.close('cancel');
      canvas.select(null);
    } else {
      toast('已进入批注模式：点选节点或框选对象，输入想法后发送给 agent。');
    }
    syncWsDot();
  }
  on(ui.annotateBtn, 'click', () => switchAnnotate(!state.annotate));
  // Esc 退出批注模式（无论输入弹窗开没开）：捕获阶段注册在弹窗组件的 Esc 处理之前
  //（同节点同相位按注册序触发——先退模式并顺手关弹窗，弹窗组件的 Esc 处理后到是幂等 no-op）。
  const onAnnotateEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && state.annotate) switchAnnotate(false);
  };
  doc.addEventListener('keydown', onAnnotateEsc, true);
  cleanups.push(() => doc.removeEventListener('keydown', onAnnotateEsc, true));

  /** 批注模式下的节点圈选（点选单卡 / 框选若干，卡片 id 集）→ 组件化输入弹窗。
   *  弹窗里可连写多条意图（每条绑定这次圈的对象）、查看与删除已写条目、发给 agent。 */
  function openAnnotateDialog(cardIds: string[]) {
    const specs: CardSpec[] = [];
    for (const id of cardIds) {
      const c = currentCards().find((x) => x.id === id);
      if (c && ANNOTATE_KINDS.includes(c.kind)) specs.push(c);
    }
    if (!specs.length) return;
    const projects = [...new Set(specs.map((c) => c.project))];
    if (projects.length !== 1) {
      toast('批注涉及多个项目，请分项目发送', 'err');
      return;
    }
    const found = find(projects[0]);
    if (!found) return;
    const p: ProjectView = found; // 闭包内 TS 不保留收窄，取 const 副本
    state.annotateDlg?.close('cancel'); // 防御：同刻叠两层弹窗（正常手势时序到不了这里）
    const keys = noteRefsOf(specs.map((c) => c.key));
    const selNames = specs.map((c) => noteRefLabel(p, c.key));

    const intro = el(doc, 'p', 'am-dlg-p',
      '针对选中对象输入想法，点「记一条」保存；可写多条后一并发送给 agent。');
    const sel = el(doc, 'div', 'am-note-sel', `当前选中 ${specs.length} 个：${selNames.join('、')}`);
    sel.dataset.role = 'note-sel';
    const noteIn = input('', '一句话想法，如：这里加导出', 'note-input');
    noteIn.spellcheck = false;
    const addBtn = button('记一条', () => addNote(), true);
    addBtn.dataset.role = 'note-add';
    addBtn.disabled = true; // 无输入不允许记（「记一条」与「发给 agent」都按此口径禁用）
    const counter = el(doc, 'div', 'am-note-count');
    counter.dataset.role = 'note-count';
    const list = el(doc, 'div', 'am-note-list');
    list.dataset.role = 'note-list';
    const body: Node[] = [intro, sel, noteIn, addBtn, counter, list];
    if (p.mode !== 'initialized') {
      body.splice(2, 0, el(doc, 'div', 'am-warn',
        '该目录还没有项目档案：发送将写入收件箱等数据文件。'));
    }
    const dlg = openDialog(doc, ui.root, {
      title: '画布批注',
      body,
      confirmText: '发给 agent（0 条）',
      cancelText: '关闭',
    });
    state.annotateDlg = dlg;
    const confirmBtn = dlg.mask.querySelector('[data-role="dialog-confirm"]') as HTMLButtonElement;
    confirmBtn.dataset.role = 'note-send';

    function addNote() {
      const entry = assembleNote(noteIn.value, keys, p.id);
      if (!entry) return;
      state.annotateNotes = [...state.annotateNotes, entry];
      noteIn.value = '';
      renderList();
      noteIn.focus();
    }
    function renderList() {
      const n = state.annotateNotes.length;
      counter.textContent = n
        ? `已写 ${n} 条，将随发送提交`
        : '暂无条目，请输入内容';
      const rowsEls: Node[] = [];
      state.annotateNotes.forEach((e, i) => {
        const rowEl = el(doc, 'div', 'am-note-row');
        rowEl.dataset.role = 'note-row';
        rowEl.dataset.idx = String(i);
        rowEl.append(el(doc, 'span', 'am-note-text', e.text));
        const refsEl = el(doc, 'span', 'am-note-refs');
        for (const r of e.refs) refsEl.append(el(doc, 'span', 'am-note-ref', noteRefLabel(find(e.project), r)));
        rowEl.append(refsEl);
        const del = button('删除', () => {
          state.annotateNotes = state.annotateNotes.filter((_, j) => j !== i);
          renderList();
        });
        del.dataset.role = 'note-del';
        rowEl.append(del);
        rowsEls.push(rowEl);
      });
      list.replaceChildren(...rowsEls);
      confirmBtn.textContent = `发给 agent（${n} 条）`;
      confirmBtn.disabled = n === 0;
      addBtn.disabled = !noteIn.value.trim();
    }
    noteIn.addEventListener('input', renderList);
    noteIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addNote();
      }
    });
    renderList();
    noteIn.focus();
    void dlg.result.then((r) => {
      if (state.annotateDlg === dlg) state.annotateDlg = null;
      if (r === 'confirm') void sendNotes();
    });
  }

  /** 「发给 agent」：已写条目按项目分组，一组一条画布意图候选（POST /api/inbox/submit
   *  kind=canvas-note，by=「你」）；失败即停，没发出去的条目留在队列可再发。 */
  async function sendNotes(): Promise<void> {
    const groups = groupNotesByProject(state.annotateNotes);
    let sent = 0;
    const where: string[] = [];
    for (const [projectId, entries] of groups) {
      const p = find(projectId);
      if (!p) continue;
      try {
        await api.submitCanvasNote(projectId, canvasNoteTitle(entries.length), canvasNotePayload(entries));
        sent += entries.length;
        where.push(p.name);
        state.annotateNotes = state.annotateNotes.filter((e) => e.project !== projectId);
      } catch (e) {
        toast(`发给 agent 失败：${describeError(e)}，批注已保留，可重试。`, 'err');
        break;
      }
    }
    if (!sent) return;
    toast(`已发给 agent：${sent} 条画布批注进了「${where.join('、')}」的收件箱。`);
    await refreshInboxData(true);
    updateInboxBadge();
    if (state.page === 'inbox') await renderInboxView();
  }

  /** 画布意图候选「开成任务」（0.2.0 P5）：一条意图 → task/create（与 harvest 待办采纳同款
   *  映射与纪律：不预设分诊阶段、失败即停逐条报；全部开完 → dismiss 移出待分诊）。
   *  agent 侧「意图→任务书」富起草流（上下文包 / 验收草稿）留 /spyhop skill 后续增强。 */
  async function adoptNoteCandidate(p: ProjectView, cand: SubmittedCandidate, onlyIndex: number | null, quiet = false)
    : Promise<{ steps: AdoptStep[]; stopped: string | null }> {
    const steps: AdoptStep[] = [];
    if (p.mode !== 'initialized') {
      toast('这个项目是只读打开：只读项目不写数据。先初始化项目档案，再回来开成任务。', 'err');
      return { steps, stopped: '只读项目不写数据' };
    }
    const parsed = parseCanvasNotePayload(cand.payload);
    if (parsed.error) {
      const step: AdoptStep = { step: '意图条目完整性检查', ok: false, detail: parsed.error };
      if (!quiet) openAdoptReportDialog('开成任务前检查没有通过（还没有写入任何数据）', [step], null);
      return { steps: [step], stopped: null };
    }
    const adoptedSet = new Set(state.noteAdopted.get(cand.id) ?? []);
    const indices = onlyIndex !== null
      ? (adoptedSet.has(onlyIndex) ? [] : [onlyIndex])
      : parsed.notes.map((_, i) => i).filter((i) => !adoptedSet.has(i));
    let stopped: string | null = null;
    for (const i of indices) {
      const note = parsed.notes[i]!;
      try {
        const r = await api.createTask(p.id, noteTaskDraft(note));
        steps.push({ step: `意图「${note.text.trim()}」开成任务（${r.id}）`, ok: true, detail: '' });
        adoptedSet.add(i);
      } catch (e) {
        steps.push({ step: `意图「${note.text.trim()}」（前 ${steps.filter((x) => x.ok).length} 条已落库）`, ok: false, detail: describeError(e) });
        stopped = '为保护已写入的数据，后面的条目没有执行';
        break;
      }
    }
    state.noteAdopted.set(cand.id, adoptedSet);
    if (!stopped && adoptedSet.size === parsed.notes.length) {
      try {
        await api.dismissInbox(p.id, cand.id, cand.type, cand.title);
        steps.push({ step: '收件箱候选处理完（移出待分诊）', ok: true, detail: '' });
      } catch (e) {
        steps.push({ step: '收件箱候选处理', ok: false, detail: describeError(e) });
        stopped = '候选还留在收件箱，可稍后忽略';
      }
    }
    await Promise.all([refreshTaskLists(p.id), refreshInboxData()]);
    void refreshGraphMeta(p);
    void refreshEvents();
    updateInboxBadge();
    if (state.page === 'inbox') await renderInboxView();
    const okCount = steps.filter((s) => s.ok).length;
    if (quiet) return { steps, stopped };
    if (stopped) {
      openAdoptReportDialog(`开成任务在第 ${okCount + 1} 步停下——已完成的条目如实列出`, steps, stopped);
      toast('开成任务失败即停：已写部分如实保留，详见弹窗清单。', 'err');
    } else if (onlyIndex !== null && adoptedSet.size < parsed.notes.length) {
      toast(`已开成任务 1 条（还剩 ${parsed.notes.length - adoptedSet.size} 条待处理）。`);
    } else if (onlyIndex !== null) {
      openAdoptReportDialog('开成任务完成——最后一条已落库', steps, null);
    } else {
      openAdoptReportDialog('开成任务完成——画布意图已按序落库', steps, null);
    }
    return { steps, stopped };
  }

  function openCardDrawer(card: CardSpec) {
    const p = find(card.project);
    if (!p) return;
    const g = p.graph;
    const nodes: Node[] = [];
    // 折叠卡（0.1.1 P3）：点按 = 展开那一层（onSelect 已拦，这里防御——折叠卡不出抽屉）。
    if (card.kind === 'fold') return;
    // 全景追溯的需求 / 任务卡（0.1.1 P3）：与区域图同一套导航（需求 → 阅读页、任务 → 任务详情），
    // 抽屉行为零变化（mgOnNode 内部的页面切换与抽屉打开都是既有路径）。
    if (card.kind === 'spec' || card.kind === 'task') {
      mgOnNode(p)(card.key);
      return;
    }
    if (card.kind === 'feature') {
      const f = g.features.find((x) => featureKey(x.id) === card.key);
      if (!f) return;
      // 影响链横条卡（P5 账本挂节点切片：抽屉顶部反向区域图）：上游=哪些需求/任务指向本功能，
      // 下游=本功能覆盖文件+入边闭包波及——与任务抽屉同一 mgBar 组件（同一图引擎同一数据，
      // 导航纲领「区域内再点再展开」）。sub 白话说清方向语义（其余锚点缺省不出这行）。
      nodes.push(mgBar(p, { kind: 'feature', id: f.id }, {
        sub: '上游：关联的需求与任务；下游：覆盖的文件与受影响的引用方',
      }));
      nodes.push(section('功能'), row('id', f.id), row('归属', f.owner ?? '未设置'));
      if (f.note) nodes.push(el(doc, 'div', '', f.note));

      // ---- 编辑与删除（F4）：草稿态改名称/归属人/增删文件，保存走 feature/update，删除走 feature/delete。 ----
      const feat = f; // 闭包内 TS 不保留收窄，取 const 副本
      const proj = p;
      const base = initDraft(feat.name, [...new Set(feat.files)], feat.owner ?? '');
      let draft = base;
      let busy = false;
      const nameInput = input(feat.name, '功能名称', 'feature-name');
      const ownerInput = input(feat.owner ?? '', '归属人（可留空 = 未设置）', 'feature-owner');
      const filesWrap = el(doc, 'div');
      const acts = el(doc, 'div', 'am-acts');
      const save = button('保存修改', () => void saveDraft(), true);
      save.dataset.role = 'feature-save';
      const del = button('删除功能', () => void deleteFeature());
      del.dataset.role = 'feature-delete';
      del.classList.add('danger');

      function renderDynamic() {
        save.disabled = busy || !draftNameOk(draft) || !draftDirty(base, draft);
        save.textContent = draftDirty(base, draft) ? '保存修改' : '无改动';
        const fw = el(doc, 'div');
        fw.append(section(`文件（${draft.files.length}）`));
        for (const file of draft.files) {
          fw.append(fileRow(proj, file, (x) => {
            draft = reduceDraft(draft, { type: 'remove-file', file: x });
            renderDynamic();
          }));
        }
        fw.append(addFilesBlock(proj, draft, (d) => {
          draft = d;
          renderDynamic();
        }));
        filesWrap.replaceChildren(...fw.childNodes);
      }

      async function saveDraft() {
        if (busy || !draftNameOk(draft) || !draftDirty(base, draft)) return;
        busy = true;
        save.disabled = true;
        save.textContent = '保存中…';
        try {
          await api.updateFeature(proj.id, feat.id, draftPayload(base, draft));
          await refreshProject(proj.id);
          void refreshInboxData(); // 归属变化 → 聚簇候选与徽标实时跟上
          toast(`已更新功能「${draft.name.trim()}」（${draft.files.length} 文件）`);
          openCardDrawer(card); // 重开抽屉：展示更新后的名称与清单（流向/波及随之刷新）
        } catch (e) {
          toast(`更新功能失败：${describeError(e)}`, 'err');
          busy = false;
          renderDynamic();
        }
      }

      async function deleteFeature() {
        if (busy) return;
        // 自研确认弹窗（S4 禁原生 confirm）：危险操作红色主按钮 + 警示图标。
        const ok = await confirmDialog(doc, ui.root, {
          title: '删除功能',
          message: [
            el(doc, 'p', 'am-dlg-p', `删除功能「${feat.name}」（${feat.id}）？`),
            el(doc, 'p', 'am-dlg-p', `将把它从 ${proj.name} 的项目档案中移除；画布上遗留的位置数据会被自动忽略，不会报错。`),
          ],
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        busy = true;
        del.disabled = true;
        try {
          await api.deleteFeature(proj.id, feat.id);
          await refreshProject(proj.id);
          void refreshInboxData(); // 归属变化 → 聚簇候选与徽标实时跟上
          canvas.select(null);
          closeDrawer();
          toast(`已删除功能「${feat.name}」（${feat.id}）`);
        } catch (e) {
          toast(`删除功能失败：${describeError(e)}`, 'err');
          busy = false;
          del.disabled = false;
        }
      }

      nodes.push(section('编辑'), nameInput, section('归属（可选）'), ownerInput, filesWrap, acts);
      acts.append(save, del);
      renderDynamic();
      nameInput.addEventListener('input', () => {
        draft = reduceDraft(draft, { type: 'set-name', name: nameInput.value });
        renderDynamic();
      });
      ownerInput.addEventListener('input', () => {
        draft = reduceDraft(draft, { type: 'set-owner', owner: ownerInput.value });
        renderDynamic();
      });
      const flows = featureFlows(g);
      const name = (id: string) => g.features.find((x) => x.id === id)?.name ?? id;
      const outs = flows.filter((x) => x.from === f.id);
      const ins = flows.filter((x) => x.to === f.id);
      if (outs.length || ins.length) {
        nodes.push(section('功能间引用（由 import 关系分析得出）'));
        for (const x of outs) nodes.push(row(`→ ${name(x.to)}`, `${x.count} 处引用`, () => selectCard(p.id, featureKey(x.to))));
        for (const x of ins) nodes.push(row(`← ${name(x.from)}`, `${x.count} 处引用`, () => selectCard(p.id, featureKey(x.from))));
      }
      // 亮灯波及清单（原型 openFeature :1239-1244「如果改这里，会波及谁」，按跳数排序；S3 跳数缩进行）。
      const hops = featureDownstream(g, f.id);
      if (hops.size) {
        nodes.push(section(`改动波及范围（${hops.size}）`));
        for (const [id, hop] of [...hops].sort((a, b) => a[1] - b[1])) {
          nodes.push(hopRow(cardId(p.id, featureKey(id)), hop, `${hopLabel(hop)} → ${name(id)}`, undefined, () => selectCard(p.id, featureKey(id))));
        }
      }
      // 四本账（P5 账本挂节点切片，需求正典 F2「点功能→出任务/文档/坑」+ N4 决策记忆）：
      // 账已记在各账本页面，这里按「归属这个功能」拉齐——每组行可点跳对应详情页。
      ledgerSection(p, feat, card, nodes);
      checkSection(p, feat, card, nodes);
      acceptanceSection(p, feat, card, nodes);
      // 历史（M2 第 5 轮·后半，PLAN §11.10）：项目档案 features.json 的版本列表（功能与
      // 其他功能同住一份文件，恢复按文件版本回退——弹窗里如实说明）。
      if (p.mode === 'initialized') {
        historySection(p, '.archmap/features.json', nodes);
      }
      nodes.push(...projectSection(p));
      openDrawer(f.name, nodes);
      return;
    }
    if (card.kind === 'file') {
      const path = card.key.slice('file:'.length);
      // 影响链横条卡（0.1.1 P2：文件也是图节点——所属功能 + 引用方 + 关联任务与坑）。与功能卡
      // 抽屉同一张 mgBar：引用方折叠/展开同款，「在画布中查看」定位到这个文件并亮灯波及。
      nodes.push(mgBar(p, { kind: 'file', id: path }, {
        sub: '所属功能、引用它的文件、相关任务与关联坑',
      }));
      nodes.push(section('文件'), el(doc, 'code', '', path));
      const own = owners(g.features).get(path) ?? [];
      nodes.push(section(`归属功能（${own.length} 个）`));
      for (const fid of own) {
        const f = g.features.find((x) => x.id === fid);
        nodes.push(row(f?.name ?? fid, fid, () => selectCard(p.id, featureKey(fid))));
      }
      mountedPitsSection(p, card.key, nodes);
      const outs = g.edges.filter((e) => e.kind === 'import' && e.from === card.key);
      const ins = g.edges.filter((e) => e.kind === 'import' && e.to === card.key);
      const ext = g.edges.filter((e) => (e.kind === 'import' || e.kind === 'inject') && e.from === card.key && e.to.startsWith('module:')).length;
      nodes.push(section('import'), row('引用其他文件', String(outs.length)), row('被其他文件引用', String(ins.length)), row('外部依赖（第三方包）', String(ext)));
      const hops = fileDownstream(g, path);
      if (hops.size) {
        nodes.push(section(`改动波及范围（${hops.size}）`));
        const list = [...hops].sort((a, b) => a[1] - b[1]);
        for (const [file, hop] of list.slice(0, 10)) {
          // 目录路径列右对齐（S3-2）：文件名已在标签里，第二行给目录上下文；悬停行任意处见完整路径。
          const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : undefined;
          nodes.push(hopRow(cardId(p.id, `file:${file}`), hop, `${hopLabel(hop)} → ${file.split('/').pop() ?? file}`, dir, () => selectCard(p.id, `file:${file}`)));
        }
        if (list.length > 10) nodes.push(row(`… 另 ${list.length - 10} 个`));
      }
      nodes.push(...projectSection(p));
      openDrawer(card.title, nodes);
      return;
    }
    // 目录卡：模块级 = 该顶层目录的全部入图文件；文件级 = 未归属文件汇总。
    mountedPitsSection(p, card.key, nodes);
    const files = card.files ?? [];
    nodes.push(section(`目录文件（${files.length}）`));
    for (const f of files.slice(0, 50)) nodes.push(row(f));
    if (files.length > 50) nodes.push(row(`… 另 ${files.length - 50} 个`));
    nodes.push(...projectSection(p));
    openDrawer(card.title, nodes);
  }

  function openProjectDrawer(p: ProjectView) {
    const s = graphStats(p.graph);
    const nodes: Node[] = [section('项目'), el(doc, 'code', '', p.id), row('模式', p.mode === 'initialized' ? '已初始化' : '只读（无项目档案）')];
    if (p.exclude.length) nodes.push(row('本次打开排除的目录', p.exclude.join(' ')));
    nodes.push(section('图'), row('功能', String(s.features)), row('文件', String(s.files)), row('目录', String(s.dirs)), row('外部依赖（第三方包）', String(s.modules)), row('连线（引用）', String(s.edges)));
    const saved = Object.keys(state.positions.get(p.id) ?? {}).length;
    nodes.push(row(p.mode === 'initialized' ? '已保存的位置' : '本次会话的位置（尚未保存）', String(saved)));
    const acts = el(doc, 'div', 'am-acts');
    if (p.mode !== 'initialized') acts.append(button('初始化项目档案', () => void initProject(p), true));
    const rescanBtn = button('重新扫描', () => void rescan([p.id]));
    rescanBtn.prepend(iconEl(doc, 'refresh'));
    acts.append(rescanBtn);
    if (state.active.length > 1 && state.active.includes(p.id)) {
      const focusBtn = button('聚焦', () => canvas.focusFrame(p.id));
      focusBtn.prepend(iconEl(doc, 'focus'));
      acts.append(focusBtn);
    }
    nodes.push(acts);
    nodes.push(diffSection(p));
    openDrawer(p.name, nodes);
  }

  // ---- 改动影响（M2-R9，PLAN D14 / 契约 §diff；方向反转 D34）：改动集 → 受影响闭包，复用亮灯渲染 ----
  // 点亮集合的来源从「用户选中」换成「改动集」，渲染层零新发明：同一 canvas.applyWave，
  // hold 让改动集亮灯在没有选中卡时跨重渲染（LOD/分级切换）保留；点选卡片 / Esc / 点空白照旧清场。
  // 边界（D14 + D34 定稿）：只标受影响面（谁引用改动文件谁亮，依赖不标）；跨仓不做；
  // 动态调用不在静态引用图内；只在点按钮时算一次。
  let diffBusy = false;

  /** 端点响应 → 亮灯（diffWaveMap：改动集本体 0 层、受影响文件按端点层数）。
   *  全景追溯（0.1.1 P3）：同一改动集沿层间连边向上传——改文件 → 亮功能 → 亮任务 → 亮需求。 */
  function lightDiffWave(project: string, res: DiffAffectedResult) {
    const t = state.trace ? traceOf(project) : null;
    canvas.applyWave(
      t ? traceDiffWave(t.model, res, t.folded) : diffWaveMap(project, res),
      { hold: true, minZ: waveZoomFloor() },
    );
  }

  /** 跑一次改动影响分析（显式触发，D14 边界④：无后台自动计算）。成功且无改动 → 白话提示；
   *  有改动 → 端点要求重扫时先重读图（新文件入图后才有卡可亮）→ 点亮 → 回画布页。 */
  async function runDiff(
    p: ProjectView,
    opts: { mode: 'worktree' | 'commits'; from?: string; to?: string },
    buttons: HTMLButtonElement[],
  ) {
    if (diffBusy) return;
    diffBusy = true;
    for (const b of buttons) b.disabled = true;
    try {
      const res = await api.diffAffected(
        p.id,
        opts.mode === 'commits' ? { mode: 'commits', from: opts.from, to: opts.to } : undefined,
      );
      if (diffEmpty(res)) {
        toast(opts.mode === 'commits' ? '该提交范围没有改动' : '工作区没有改动');
        return;
      }
      if (res.rescan) await refreshProject(p.id);
      // 先取消选中再点亮：改动集亮灯不是选中语境（无源头卡），hold 只在无选中时成立；
      // select(null) 同时把点开抽屉时的选中波及清场，画面只讲改动影响的故事。
      canvas.select(null);
      lightDiffWave(p.id, res);
      closeDrawer();
      if (state.page !== 'canvas') setPage('canvas');
      if (res.changed_offgraph.length) {
        toast(`有 ${res.changed_offgraph.length} 个改动文件不在图内（未扫描或已排除），未标记`);
      }
    } catch (e) {
      toast(`改动影响分析失败：${describeError(e)}`, 'err');
    } finally {
      diffBusy = false;
      for (const b of buttons) b.disabled = false;
    }
  }

  /** 项目抽屉的「改动影响」节：说明（含 D14 边界白话）+ 「分析工作区改动」 + 提交范围表单。 */
  function diffSection(p: ProjectView): HTMLElement {
    const box = el(doc, 'div');
    box.append(section('改动影响'));
    if (p.mode !== 'initialized') {
      box.append(el(doc, 'div', 'am-note', '这个项目是只读打开（还没有项目档案），改动影响分析不可用。'));
      return box;
    }
    const note = el(doc, 'div', 'am-note',
      '分析一次改动会影响哪些文件：沿引用关系找引用了改动文件的卡（直接或间接引用都算），把受影响的卡点亮。'
      + '只标受影响面——改动文件引用的依赖不标；运行中的动态调用（比如 HTTP 请求）不在静态引用图里，推导不到。'
      + '分析只在你点按钮时算一次，不会自动刷新。');
    box.append(note);
    const actions = el(doc, 'div', 'am-acts');
    const worktreeBtn = button('分析工作区改动', () => void runDiff(p, { mode: 'worktree' }, [worktreeBtn, commitBtn]));
    worktreeBtn.dataset.role = 'diff-worktree';
    actions.append(worktreeBtn);
    const from = input('', '起点：提交 hash 或分支名', 'diff-from');
    const to = input('', '终点：提交 hash 或分支名', 'diff-to');
    const commitBtn = button('按提交范围分析', () => {
      if (!diffRangeReady(from.value, to.value)) {
        toast('先填起点和终点（提交 hash 或分支名），两者不能相同');
        return;
      }
      void runDiff(p, { mode: 'commits', from: from.value.trim(), to: to.value.trim() }, [worktreeBtn, commitBtn]);
    });
    commitBtn.dataset.role = 'diff-commits';
    const form = el(doc, 'div', 'am-diff-form');
    from.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitBtn.click(); });
    to.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitBtn.click(); });
    form.append(from, to, commitBtn);
    box.append(actions, form);
    return box;
  }

  // ---- 重锚横幅（F5；原型 banner :421/:180） ----
  // 接线口径：引擎 meta 说了算——graph.reanchor=true（或 K8 起给出的失效比例 ≥ 30%）才显示；
  // 失效检测在引擎（K8），前端不推算。确认把引擎给的 mappings 原样回传 reanchor/confirm，确认后才改写。
  let reanchorBusy = false;

  function hideBanner() {
    ui.banner.classList.remove('show');
    ui.banner.replaceChildren();
  }

  function showBanner(project: string, mappings: ReanchorMapping[], text: string) {
    const confirmBtn = el(doc, 'button', '', '应用改名并修复布局');
    confirmBtn.type = 'button';
    confirmBtn.dataset.role = 'reanchor-confirm';
    confirmBtn.addEventListener('click', () => void confirmReanchor(project, mappings));
    const skipBtn = el(doc, 'button', 'ghost', '忽略');
    skipBtn.type = 'button';
    skipBtn.dataset.role = 'reanchor-dismiss';
    skipBtn.addEventListener('click', () => {
      state.reanchorDismissed.add(project);
      hideBanner();
    });
    // 警示改 SVG 图标（S4 禁 emoji；文案本身不再带 ⚠️ 字符，bannerText 保持纯文字语义）。
    ui.banner.replaceChildren(iconEl(doc, 'warn'), doc.createTextNode(text), confirmBtn, skipBtn);
    ui.banner.classList.add('show');
  }

  async function confirmReanchor(project: string, mappings: ReanchorMapping[]) {
    if (reanchorBusy) return;
    reanchorBusy = true;
    try {
      const payload = confirmPayload(project, mappings);
      await api.confirmReanchor(payload.project, payload.mappings);
      const p = find(project);
      toast(`已按 ${mappings.length} 处改名修正「${p?.name ?? project}」的卡片位置`);
      // 先清 busy 再重读：refreshProject → renderAll → syncReanchorBanner 要能按新 meta 收横幅。
      reanchorBusy = false;
      await refreshProject(project); // meta 变了（reanchor=false）→ 横幅随 renderAll 收起
    } catch (e) {
      toast(`改名布局修复失败：${describeError(e)}`, 'err');
      reanchorBusy = false;
    }
  }

  /** 扫描全部项目的 graph meta：失效项目按选中顺序取第一个显示；无候选就收横幅。 */
  function syncReanchorBanner() {
    const order = [...state.active, ...state.projects.map((p) => p.id)];
    for (const id of order) {
      if (state.reanchorDismissed.has(id)) continue;
      const p = find(id);
      if (!p) continue;
      const meta = bannerOf(p.graph);
      if (meta) {
        showBanner(id, meta.mappings, bannerText(p.name, meta));
        return;
      }
    }
    hideBanner();
  }

  // ---- 写回 ----
  let pendingSaves = 0;
  async function persist(task: () => Promise<unknown>, what: string) {
    pendingSaves += 1;
    root.dataset.pendingSaves = String(pendingSaves);
    try {
      await task();
    } catch (e) {
      toast(`${what}写回失败：${describeError(e)}`, 'err');
    } finally {
      pendingSaves -= 1;
      root.dataset.pendingSaves = String(pendingSaves);
    }
  }

  /**
   * 拖动落下。项目第一次被拖时把当前整幅布局（画布上全部卡片的位置）一起钉进 layout.json，
   * 之后只写被拖的那一张——否则「有已存坐标」会让其余未存坐标的卡改走挂邻居规则而整体跳动。
   * 此后只有重扫新出现的节点才按「挂到连接最多的已定位邻居旁」放置（PLAN D6）。
   */
  function moveCard(project: string, key: string, local: Pos) {
    if (state.replay) return; // 回放只读（M3 R5a）：画布手势层已不产生拖动，这里是第二道闸
    const p = find(project);
    if (!p) return;
    const saved = state.positions.get(project) ?? {};
    const updates: Record<string, Pos> = Object.keys(saved).length ? {} : canvas.localPositions(project);
    updates[key] = local;
    Object.assign(saved, updates);
    state.positions.set(project, saved);
    renderCanvas();
    // 渲染层的重叠下推（M2-R1a 样式走查 #5/#6 declutter）可能在本次渲染中修正拖动落点：写盘
    // 以渲染后真值（declutter 后的 home）为准、仍只写被拖的那一张（最小写盘纪律不变）——
    // 否则磁盘与画布 style 脱钩（e2e_desktop「落盘坐标 = 画布 style（拖动写回同源）」逐值口径）。
    const settled = canvas.localPositions(project)[key];
    if (settled) {
      updates[key] = settled;
      Object.assign(saved, updates);
      state.positions.set(project, saved);
    }
    if (p.mode !== 'initialized') {
      if (!state.noticed.has(project)) {
        state.noticed.add(project);
        toast(`「${p.name}」是只读打开的：拖动只在本次会话有效，不写入该目录；要保存请在项目详情里「初始化项目档案」。`);
      }
      return;
    }
    void persist(() => api.saveLayout(project, updates), '布局');
  }

  let cameraTimer: ReturnType<typeof setTimeout> | null = null;
  function cancelCameraSave() {
    if (cameraTimer) clearTimeout(cameraTimer);
    cameraTimer = null;
  }
  /** 相机写回只在单项目、已初始化时进行；切项目或不满足条件时必须清掉旧定时器，避免旧相机晚到覆盖新视图。 */
  function scheduleCameraSave(cam: Camera) {
    cancelCameraSave();
    syncWsDot(); // 相机动了 → 现场可能脏（基线之后的变化立刻反映到 rail 小圆点）
    if (state.replay) return; // 回放只读：视角只看不存（写端点也被传输层闸拦）
    if (state.active.length !== 1) return;
    const p = find(state.active[0]);
    if (!p || p.mode !== 'initialized') return;
    cameraTimer = setTimeout(() => {
      cameraTimer = null;
      if (state.active.length !== 1 || state.active[0] !== p.id) return;
      if (state.trace) return; // 全景追溯的相机是临时视图（退出时重新适应），不写回项目相机
      const tidy = { x: round(cam.x, 1), y: round(cam.y, 1), z: round(cam.z, 4) };
      // 期间没再动过相机，才把画布同步成取整后的相机：看到的与 layout.json 存的一致，重载不漂移。
      if (sameCamera(canvas.camera(), cam)) canvas.setCamera(tidy);
      if (sameCamera(state.cameras.get(p.id) ?? null, tidy)) return;
      state.cameras.set(p.id, tidy);
      void persist(() => api.saveLayout(p.id, {}, tidy), '画布视角');
    }, CAMERA_SAVE_MS);
  }

  async function initProject(p: ProjectView) {
    // 自研确认弹窗（S4 禁原生 confirm）：写操作前明示要创建的数据文件（对照表 #12：不称「协议文件」）。
    const ok = await confirmDialog(doc, ui.root, {
      title: '初始化项目档案',
      message: [
        el(doc, 'p', 'am-dlg-p', `将在该目录创建项目档案：功能映射、布局、来源、事件四类数据文件，外加任务/坑/记忆子目录。`),
        el(doc, 'code', '', p.id),
        el(doc, 'p', 'am-dlg-p', '这是写操作，确定继续？'),
      ],
      confirmText: '初始化',
    });
    if (!ok) return;
    try {
      await api.initProject(p.id);
      p.mode = 'initialized';
      const session = state.positions.get(p.id) ?? {};
      const n = Object.keys(session).length;
      if (n) await persist(() => api.saveLayout(p.id, session), '布局');
      toast(`已初始化「${p.name}」${n ? `，已保存 ${n} 张卡片的位置` : ''}`);
      renderAll();
      openProjectDrawer(p);
    } catch (e) {
      toast(`初始化失败：${describeError(e)}`, 'err');
    }
  }

  // ---- 项目 ----
  async function fetchProject(id: string, mode: ProjectView['mode']) {
    const graph = await api.graph(id);
    const layout = mode === 'initialized' ? await api.layout(id) : null;
    return { graph, layout };
  }

  /** 重读一个项目的图与布局（feature 写操作后调用；rescan 是它带 toast 的入口）。 */
  async function refreshProject(id: string): Promise<boolean> {
    const p = find(id);
    if (!p) return false;
    const { graph, layout } = await fetchProject(id, p.mode);
    p.graph = graph;
    if (layout) {
      state.positions.set(id, { ...layout.positions });
      state.cameras.set(id, layout.camera);
    }
    // 事件流可能因写操作新增：清缓存让 refreshEvents 重读（mode 由只读转已初始化也覆盖）。
    state.events.delete(id);
    // 任务/文档列表同样可能被外部（手编文件/写端点）改变：失效缓存，切页时重读。
    // 坑列表与图同源重读（await 在 renderAll 之前）：画布「归属的坑」角标吃新数据；
    // 不做 post-ready 补渲染——异步补渲会在卡片尺寸过渡期重排版式，画布与落盘坐标分叉
    // （e2e_desktop 场景④「拖动写回同源」实响）。
    state.taskLists.delete(id);
    state.docLists.delete(id);
    // 挂载集可能变化（feature 写操作）：体检三态的「挂载集快照比对」基准变了，失效缓存重读。
    await refreshChecksLists(id);
    await reloadPitLists(id);
    renderAll();
    void refreshEvents();
    return true;
  }

  // ---- 扫描进度（P8 桌面批）：阶段文案（打开→扫描中 N 文件已过→完成）+ 完成自动跳画布 ----
  /** 多窗口占用的路径归一（壳侧自洽即可，与桌面壳 occupancy::normalize_project 同规则）：
   *  小写、`/`→`\`、去 `\\?\` 前缀、去尾分隔符（盘符根保留）。 */
  function normPathKey(p: string): string {
    let s = p.trim().replace(/\//g, '\\').toLowerCase();
    if (s.startsWith('\\\\?\\')) s = s.slice(4);
    while (s.endsWith('\\') && s.length > 3) s = s.slice(0, -1);
    return s;
  }
  /** 进行中的轮询句柄（一次只有一个：重复打开排队时后来者接管显示）。 */
  let scanPollTimer: ReturnType<typeof setInterval> | null = null;

  /** 进度条文案（右下角固定浮条；boot 的空态「正在扫描项目…」保持不动，两者并存）。 */
  function showScanProgress(text: string) {
    ui.scanprog.hidden = false;
    ui.scanprogText.textContent = text;
  }

  function hideScanProgress() {
    ui.scanprog.hidden = true;
    if (scanPollTimer !== null) {
      clearInterval(scanPollTimer);
      scanPollTimer = null;
    }
  }

  /**
   * 打开项目全程的进度阶段：①「正在打开…」②open 落地后轮询 GET /api/scan/progress
   * （P8 内核增补端点）→「扫描中 N 文件已过（共 M）」；端点不可用（mock/旧内核）首轮
   * 失败即停轮询、文案停在「扫描中…」——如实无 N，不编数字。③graph 返回 = 扫描完成 →
   * 「扫描完成：N 个文件已过」停 0.9s 让人看清再收条（终值来自进度端点保留态；端点缺席
   * 时退化为不带 N 的「扫描完成」）。
   */
  function beginScanProgress(project: string, name: string): () => void {
    showScanProgress(`正在打开「${name}」…`);
    if (scanPollTimer !== null) clearInterval(scanPollTimer);
    if (scanProgressAvailable) {
      scanPollTimer = setInterval(() => {
        api.scanProgress(project).then((p) => {
          showScanProgress(p.scanning || p.total > 0
            ? `扫描中 ${p.seen} 文件已过（共 ${p.total}）…`
            : '扫描中…');
        }).catch(() => {
          // 端点缺席（mock 轨 / 旧内核）：如实降级为无数字的「扫描中…」，本轮起停轮询。
          scanProgressAvailable = false;
          if (scanPollTimer !== null) {
            clearInterval(scanPollTimer);
            scanPollTimer = null;
          }
          showScanProgress('扫描中…');
        });
      }, 150);
    }
    let doneTimer: ReturnType<typeof setTimeout> | null = null;
    return () => {
      if (scanPollTimer !== null) {
        clearInterval(scanPollTimer);
        scanPollTimer = null;
      }
      // 终值现查（快扫时轮询首拍可能没来得及跑）：progress 端点在扫描结束保留终值——
      // 拿得到 N 就补「N 个文件已过」，端点缺席（mock/旧内核）保持不带数字的「扫描完成」。
      showScanProgress('扫描完成');
      api.scanProgress(project).then((p) => {
        if (p.total > 0) showScanProgress(`扫描完成：${p.total} 个文件已过`);
      }).catch(() => { /* 端点缺席：保持「扫描完成」 */ });
      if (doneTimer !== null) clearTimeout(doneTimer);
      doneTimer = setTimeout(hideScanProgress, 900);
    };
  }

  async function addProject(path: string, exclude?: string[]): Promise<ProjectView | null> {
    const label = projectName(path);
    let finishScan: (() => void) | null = null;
    try {
      const opened = await api.openProject(path, exclude);
      finishScan = beginScanProgress(opened.project, label);
      const { graph, layout } = await fetchProject(opened.project, opened.mode);
      const existing = find(opened.project);
      const view: ProjectView = {
        id: opened.project,
        name: projectName(opened.project),
        mode: opened.mode,
        exclude: opened.exclude,
        graph,
        color: existing ? existing.color : state.projects.length % PROJECT_COLORS,
      };
      if (existing) state.projects[state.projects.indexOf(existing)] = view;
      else state.projects.push(view);
      if (layout) {
        state.positions.set(view.id, { ...layout.positions });
        state.cameras.set(view.id, layout.camera);
      } else if (!state.positions.has(view.id)) {
        state.positions.set(view.id, {});
      }
      finishScan();
      return view;
    } catch (e) {
      hideScanProgress();
      toast(`打开项目失败：${describeError(e)}`, 'err');
      return null;
    }
  }

  /** 重扫：重新读取图与布局。已初始化项目以 layout.json 为准；只读项目保留会话内坐标。 */
  async function rescan(ids: string[]) {
    let ok = 0;
    // busy 态（样式走查 #8）：rescan 期间禁用按钮并挂 dataset 标记，结束后恢复。
    ui.rescan.disabled = true;
    root.dataset.scanning = '1';
    try {
      for (const id of ids) {
        try {
          if (await refreshProject(id)) ok += 1;
        } catch (e) {
          const p = find(id);
          toast(`重新扫描「${p?.name ?? id}」失败：${describeError(e)}`, 'err');
        }
      }
    } finally {
      root.dataset.scanning = '0';
      ui.rescan.disabled = Boolean(state.replay);
    }
    if (ok) toast(`已重新读取 ${ok} 个项目的图与布局`);
    // 扫描会改文件集：聚簇候选与画布同源（会话缓存），重读收件箱让徽标/候选跟上。
    void refreshInboxData(true);
  }

  function renderProjectChips() {
    const chips = state.projects.map((p) => {
      const b = el(doc, 'button', 'am-pchip');
      b.type = 'button';
      b.dataset.project = p.id;
      b.title = `${p.id}（${p.mode === 'initialized' ? '已初始化' : '只读'}）`;
      b.setAttribute('aria-pressed', String(state.active.includes(p.id)));
      const dot = el(doc, 'span', 'am-pdot');
      dot.style.setProperty('--am-pc', `var(--am-p${p.color})`);
      b.append(dot, doc.createTextNode(p.name));
      b.addEventListener('click', () => {
        const r = toggleActive(state.projects.map((x) => x.id), state.active, p.id);
        if (r.refused) {
          toast('至少保留一个选中项目');
          return;
        }
        state.active = r.active;
        state.needsView = true;
        cancelCameraSave();
        canvas.select(null);
        closeDrawer();
        renderAll();
      });
      return b;
    });
    ui.projs.replaceChildren(...chips);
  }

  // ---- 画布 ----
  /** 语义缩放分级（F3）：徽章模式/代码图层关 = 功能级；无功能项目保底模块级（拉远不致空画布）。
   *  S3-2 起亮灯期间冻结：文件波及的聚焦布局会把相机带出「文件」级阈值区（z < 1.2），锁级保证
   *  归拢的波及卡不凭空消失；退出波及相机还原，冻结自然解除。 */
  function currentDetail(z: number): DetailLevel {
    if (state.trace) return 'feature'; // 全景追溯（0.1.1 P3）：四层全图恒功能级，细节由色块档 LOD 接管
    if (canvas.waveLevel() === 'file') return 'file';
    const floor = activeProjects().some((p) => p.graph.features.length === 0) ? 'module' : 'feature';
    return detailOfZ(z, state.mode, state.codeLayer, floor);
  }

  const canvas = createCanvas(ui, {
    onMove: moveCard,
    onSelect: (card) => {
      if (!card) {
        closeDrawer();
        return;
      }
      // 全景追溯的折叠卡（0.1.1 P3）：点按 = 展开这一层（层名旁的「折叠」负责收起）；不出抽屉、
      // 不亮波及（折叠卡是整层的替身，展开后由真正的节点接手）。
      if (card.kind === 'fold') {
        if (card.layer) setTraceFold(card.project, card.layer, true);
        return;
      }
      // 画布批注（0.2.0 P5）：批注模式下点节点 = 圈对象写意图（功能/文件/任务三类可批注；
      // 其余卡种如实提示写在哪三类上）。批注模式接管点选，不出详情抽屉不亮波及。
      if (state.annotate) {
        if (ANNOTATE_KINDS.includes(card.kind)) {
          openAnnotateDialog([card.id]);
          return;
        }
        toast('批注写在功能、文件或任务卡上：点这三类卡就能写想法。');
        return;
      }
      dismissOffscreenHint();
      canvas.applyWave(waveOf(card), { minZ: waveZoomFloor() });
      openCardDrawer(card);
    },
    onTraceFold: (project, layer) => setTraceFold(project, layer, false),
    onProject: (id) => {
      const p = find(id);
      if (p) openProjectDrawer(p);
    },
    onCamera: scheduleCameraSave,
    onZoom: (cam) => {
      // 语义分级或 LOD 档变化都要重建场景（卡片内容/集合不同，需重新量尺寸布局）；
      // 不跨档的相机变化做视野兜底检查（对照表 #6：滚轮/缩放后内容全出视口就拉回来）。
      if (currentDetail(cam.z) !== state.detail || lodOfZ(cam.z) !== state.lod) renderCanvas();
      else ensureCardsVisible();
    },
    onMarquee: (hits) => {
      if (state.replay) return; // 回放只读（M3 R5a）：不进建功能流程（手势层已不产生橡皮筋）
      // 手势互斥（0.2.0 P5，唯一路由判定点）：批注模式开着 → 框选交批注（绝不进建功能流程）；
      // 关着 → 交建功能（既有手势零变化）。命中集另一半在 canvas.setMarqueeKinds。
      if (marqueeRouteOf(state.annotate) === 'annotate') {
        openAnnotateDialog(hits);
        return;
      }
      openCreateFeatureDrawer(hits);
    },
  });
  cleanups.push(() => canvas.destroy());

  let lastCards: CardSpec[] = [];
  const currentCards = () => lastCards;

  /** 扫描进行中的空态（样式走查 #8）：spinner + 一句话，不再是一片空点阵。 */
  function showScanning() {
    const body = el(doc, 'div', 'am-empty-body');
    body.append(el(doc, 'span', 'am-spin'));
    body.append(el(doc, 'p', '', '正在扫描项目…'));
    ui.empty.replaceChildren(body);
    ui.empty.hidden = false;
  }

  /** 画布空状态（S4 品牌化）：未开项目时立绘点缀 + P7 首次动线双按钮（主 CTA 打开演示项目）；
   *  其余空态（服务未连/无功能）保持纯文案。 */
  function showEmpty(text: string) {
    ui.empty.classList.remove('am-guide');
    const body = el(doc, 'div', 'am-empty-body');
    for (const line of text.split('\n')) body.append(el(doc, 'p', '', line));
    if (state.projects.length === 0) {
      const img = el(doc, 'img', 'am-empty-mascot');
      img.src = BRAND.portrait;
      img.alt = '';
      img.draggable = false;
      // 与总览页空态同款双按钮（P7 首次动线）：主 CTA 一键打开演示项目，次按钮走统一打开链路。
      const row = el(doc, 'div', 'am-empty-btns');
      const demoBtn = button('打开演示项目', () => void openDemoProject(), true);
      demoBtn.dataset.role = 'canvas-open-demo';
      const folderBtn = button('打开我的项目文件夹', () => void openProjectFlow());
      folderBtn.dataset.role = 'canvas-open-folder';
      row.append(demoBtn, folderBtn);
      body.append(row);
      ui.empty.replaceChildren(img, body);
    } else {
      ui.empty.replaceChildren(body);
    }
    ui.empty.hidden = false;
  }

  /** 空功能态引导卡（快修③，2026-11-21 首轮实机反馈；0.1.0 画布翻转按 REQUIREMENTS F1 升级）：
   *  功能流程视图无功能 = 画布全空，主按钮「生成功能图」显式触发 AI 起草第一稿（拍板：不自动跑），
   *  另两条路径（结构模式框选 / 收件箱采纳）保持直达。
   *  文案按 PLAN §13.2 定稿词表口径，不出现协议路径；「Shift+拖空白框选」与状态条提示同词。 */
  function showGuideEmpty() {
    ui.empty.classList.add('am-guide');
    const body = el(doc, 'div', 'am-empty-body');
    body.append(el(doc, 'p', 'am-guide-t', '这个项目还没有功能。'));
    body.append(el(doc, 'p', 'am-guide-d',
      '功能流程图从功能开始：点「生成功能图」让 AI 起草第一稿（生成后你来纠正）；也可以切到结构模式，'
        + 'Shift+拖空白框选几个文件建功能，或打开收件箱采纳功能建议。'));
    const row = el(doc, 'div', 'am-guide-btns');
    const genBtn = button('生成功能图', () => void startGenerate(), true);
    genBtn.dataset.role = 'gen-start';
    row.append(
      genBtn,
      button('切到结构模式', () => {
        ui.empty.classList.remove('am-guide');
        setCodeLayer(true);
      }),
      button('打开收件箱', () => setPage('inbox')),
    );
    body.append(row);
    ui.empty.replaceChildren(body);
    ui.empty.hidden = false;
    syncGenButtons();
  }

  /** 功能层引导横幅（快修③）：唯一活跃项目本身没有功能、且当前在结构模式（目录/文件卡可见，
   *  即「文件堆」场景）时，画布顶部指路框选建功能或收件箱采纳。回放态不弹（只读历史口径）；
   *  重锚横幅在显时不抢位；模块级提示先拉近到文件级（框选原料是文件卡），文件级直接说框选。
   *  「知道了」关闭后本次会话不再弹。 */
  function syncGuideBanner(active: ProjectView[], rep: unknown) {
    const show = !rep && !state.trace && !state.guideDismissed && active.length === 1 && state.mode === 'work'
      && active[0].graph.features.length === 0 && !ui.banner.classList.contains('show');
    if (!show) {
      ui.guideBanner.hidden = true;
      return;
    }
    const lead = state.detail === 'file' ? '' : '拉近到文件级（滚轮或 ＋）后';
    const know = el(doc, 'button', 'ghost', '知道了');
    know.type = 'button';
    know.addEventListener('click', () => {
      state.guideDismissed = true;
      ui.guideBanner.hidden = true;
    });
    ui.guideBanner.replaceChildren(
      doc.createTextNode(`当前为结构模式。${lead}Shift+拖空白框选几个文件建功能，或打开收件箱采纳功能建议。`),
      button('打开收件箱', () => setPage('inbox')),
      know,
    );
    ui.guideBanner.hidden = false;
  }

  function renderCanvas() {
    const active = activeProjects();
    const prevDetail = state.detail;
    state.detail = currentDetail(canvas.camera().z);
    state.lod = lodOfZ(canvas.camera().z);
    // 回放态（M3 R5a D26 v1）：功能层 only——代码层不回放（扫描态是引擎缓存无历史），
    // 层级显示与场景推导都按功能级走；退出回放即随当前相机恢复。
    const rep = state.replay && active.length === 1 && active[0].id === state.replay.project
      ? state.replay.data
      : null;
    // 全景追溯（0.1.1 P3，画布第四种视图态）：开着时画布 = 「需求 → 任务 → 功能 → 文件」四层全图。
    // 与回放互斥（enterReplay 进场即退出全景追溯），rep 在此恒 null。
    const trace = state.trace && !rep ? state.trace : null;
    // 功能层引导横幅（快修③）：与场景渲染同拍刷新（显示条件内部自理，幂等）。
    syncGuideBanner(active, rep);
    ui.zoomLevel.textContent = trace ? '层级：全景追溯' : `层级：${DETAIL_NAMES[rep ? 'feature' : state.detail]}`;
    ui.root.dataset.lod = state.lod;
    traceModels.clear(); // 波及（waveOf / 改动影响）读这份缓存：与 lastCards 同拍重建
    const scene: SceneProject[] = active.map((p) => {
      if (trace) {
        // 全景追溯场景：四层全量图（零新端点：graph + 任务 + 需求既有缓存）→ traceProjectSpec
        // 卡片集 → layoutTrace 分层布局（渲染层量完尺寸后）。坐标是派生的：saved 给空、不写回。
        const model = collectTraceGraph({
          project: p.id,
          // 按人过滤同口径（纯视图，D15）：只保留该归属人的功能进图，原图与协议文件恒不动。
          graph: graphForOwner(p.graph, state.ownerFilter),
          tasks: state.taskLists.get(p.id) ?? [],
          specs: state.docLists.get(p.id)?.specs ?? [],
        });
        const folded = traceFolded(model, {
          open: new Set(trace.folded[p.id]?.open ?? []),
          closed: new Set(trace.folded[p.id]?.closed ?? []),
        });
        traceModels.set(p.id, { model, folded });
        return {
          spec: traceProjectSpec(model, {
            lod: state.lod,
            mode: state.mode,
            codeLayer: state.codeLayer,
            pitCounts: pitCountsForCanvas(p.id),
            pitLayer: state.pitLayer,
            healths: healthsForCanvas(p.id),
            gaps: gapsForCanvas(p.id, p.graph),
            heats: heatsForCanvas(p.id),
            folded,
          }),
          name: p.name,
          color: p.color,
          mode: p.mode,
          saved: {},
          lod: state.lod,
          trace: { foldable: model.total > TRACE_NODE_MAX },
        };
      }
      if (rep && p.id === state.replay?.project) {
        // 回放场景：历史 features/layout + 历史三态徽标 + 历史坑计数（同一 buildProjectSpec
        // 渲染管线，只是数据换成回放态——与编辑态的区分在横幅与只读手势）。
        return {
          spec: buildProjectSpec(p.id, replayGraph(rep), 'badge', false, 'feature', state.lod,
            pitCountsByFeature(rep.pits.map(pitOf)), state.pitLayer, replayHealthMap(rep),
            // 回放缺口角标按历史态现算（历史 features 的验收条目 + 历史 checks 记录）；
            // 无留档（features null）不给——绝不打假覆盖（回放缺口原则同 replayHealthMap）。
            rep.features ? gapBadgesByFeature(rep.features, rep.checks) : undefined),
          name: p.name,
          color: p.color,
          mode: p.mode,
          saved: rep.layout?.positions ?? {},
          lod: state.lod,
        };
      }
      return {
        // 按人过滤（M2 第 10 轮 D15，纯视图）：以「只保留该归属人功能」的图副本做场景推导——
        // 原图与 features.json 恒不动；owner 为空 = 原图全量。
        // 活动热度（0.2.0 P4）随图给值（heat.ts 现算聚合 + 缓存）；回放态不给——历史视图不掺当下热度。
        spec: buildProjectSpec(p.id, graphForOwner(p.graph, state.ownerFilter), state.mode, state.codeLayer, state.detail, state.lod, pitCountsForCanvas(p.id), state.pitLayer, healthsForCanvas(p.id), gapsForCanvas(p.id, p.graph), heatsForCanvas(p.id)),
        name: p.name,
        color: p.color,
        mode: p.mode,
        saved: state.positions.get(p.id) ?? {},
        lod: state.lod,
      };
    });
    lastCards = scene.flatMap((s) => allCards(s.spec));
    canvas.render(scene);
    if (!active.length) {
      showEmpty('尚未打开项目；可先查看演示项目，或通过工具条「打开项目」添加。');
      return;
    }
    if (!lastCards.length) {
      // 全景追溯空态：四层里一个节点都没有（没建档的项目）——如实说明缺什么，不指路协议路径。
      if (trace) {
        showEmpty('该项目暂无可追溯内容；请先创建任务、需求或功能');
        return;
      }
      // 回放态空画布：先按回放口径如实说明（缺口原因在横幅，这里只说画面为什么空）。
      if (rep) {
        showEmpty(rep.features === null
          ? '该时刻无功能留档，原因见上方回放提示'
          : '这个时刻项目里还没有标注功能。');
        return;
      }
      // 按人过滤开着且没有命中：白话说明 + 指路清除过滤（对照表口径，不出现协议路径）。
      if (state.ownerFilter) {
        showEmpty(`按人过滤已开启，当前无归属「${state.ownerFilter}」的功能；将「按人过滤」选回「全部功能」可恢复。`);
        return;
      }
      // 空态（对照表 #5/#24）：不出现协议路径。功能流程视图无功能 = 画布全空：空功能态引导卡
      // （快修③，2026-11-21 首轮实机反馈——第一条路 Shift+框选建功能、第二条路收件箱采纳，
      // 各带直达按钮）；详细模式的同类空态保持原兜底文案（级名按实际 state.detail 取，不硬编码）。
      if (state.mode === 'badge') {
        showGuideEmpty();
        return;
      }
      showEmpty(`画布当前只显示${DETAIL_NAMES[state.detail]}卡。拉近（滚轮或 ＋）可查看目录与文件。`);
      return;
    }
    if (state.needsView) {
      state.needsView = false;
      if (trace) {
        // 全景追溯：每次进来/切项目都按四层全图重新适应（全景的坐标与原布局无关，恢复旧相机
        // 可能落在空白区；退出时 needsView 再适应回原视图，现场的相机记忆不写盘也不丢）。
        if (active.length > 1) canvas.overview(false);
        else canvas.fit(false);
        ui.empty.hidden = true;
        return;
      }
      const cam = active.length === 1 ? state.cameras.get(active[0].id) : null;
      if (cam) canvas.setCamera(cam);
      else if (active.length > 1) canvas.overview(false);
      else canvas.fit(false);
      // 取景路径同样收起空态层：空态分支（无卡）先于本分支 return，needsView 会残留到
      // 「空态 → 有卡」的切换（快修③引导卡「切到详细模式」实测残留）——原来依赖 fit 跨级
      // 触发 onZoom 递归 renderCanvas 兜底，z 不跨级时空态层留在卡片上。setCamera/fit 会经
      // onZoom 再进 renderCanvas，卡片全出界的兜底提示仍可再显示。
      ui.empty.hidden = true;
      return;
    }
    // 语义分级变化先把新级内容平移居中（样式走查 #2「拉远到功能级画布全空」）：fitLevel 只平移
    // 不改 z（分级切换已把 z 带进新级阈值带，不产生「fit 又跨级」的振荡）。居中后内容中心必在
    // 视口内——大仓里「放大看某个区域」不会被误判为内容丢失。
    if (prevDetail !== state.detail && canvas.waveLevel() === null) {
      canvas.fitLevel(false);
    }
    // 视野兜底（对照表 #6）：同级渲染下卡片全部出界（平移跑丢/旧相机残留）才自动回中 + 提示；
    // 提示粘性挂起（见 ensureCardsVisible），用户显式导航时经 dismissOffscreenHint 收起。
    if (!ensureCardsVisible()) {
      if (!offscreenHintShown) ui.empty.hidden = true;
    }
  }

  /** 视野兜底（对照表 #6 / 样式走查 #2/#3）：卡片存在但全在视野外——自动 fit + 一句白话提示，
   *  用户不再误以为项目是空的或程序坏了。渲染时机（renderCanvas）与相机变化时机（onZoom）都检查；
   *  波及聚焦布局有自己的取景，不打扰。返回是否触发了兜底。 */
  /** 当前「层级 × LOD」的缩放阈值带：兜底回中用它钳制 fit 的 z——回中不换档，跨档重渲染会把
   *  兜底提示立刻隐藏（并产生 fit↔布局在阈值上的拉锯）。 */
  function levelBand(): { min: number; max: number } {
    const EPS = 0.001;
    // 全景追溯（0.1.1 P3）：四层全图自适应，不按语义分级钳缩放（结构细节由色块档 LOD 接管）。
    if (state.trace) return { min: ZOOM_MIN, max: ZOOM_MAX };
    let min = ZOOM_MIN;
    let max = ZOOM_MAX;
    if (state.lod === 'full') min = LOD_FULL_Z;
    else if (state.lod === 'compact') {
      min = LOD_BLOCK_Z;
      max = LOD_FULL_Z - EPS;
    } else max = LOD_BLOCK_Z - EPS;
    if (state.mode === 'work' && state.codeLayer) {
      if (state.detail === 'file') min = Math.max(min, FILE_Z);
      else if (state.detail === 'module') max = Math.min(max, FILE_Z - EPS);
      else max = Math.min(max, MODULE_Z - EPS);
    }
    return { min, max };
  }

  /** 提示是**粘性**的：自动回中之后它继续挂着（「刚才内容跑丢了」的说明），直到用户显式导航
   *  （缩放按钮/Esc/点卡片/切页）才收起——否则跨 LOD 的重渲染会立刻把提示吞掉。 */
  let offscreenHintShown = false;
  function dismissOffscreenHint() {
    if (!offscreenHintShown) return;
    offscreenHintShown = false;
    ui.empty.hidden = true;
  }
  function ensureCardsVisible(): boolean {
    if (state.page !== 'canvas' || canvas.waveLevel() !== null) return false;
    if (!lastCards.length || !canvas.allCardsOffscreen()) return false;
    canvas.fitClamped(false, levelBand());
    showEmpty('当前视野无卡片；点工具条「适应画布」恢复显示');
    offscreenHintShown = true;
    return true;
  }

  // ---- 状态条图例折叠（S3-2）：图例放不下折行时收成单个「图例」弹层，回到宽视口自动展开 ----
  /** 展开（退出折叠）的视口宽度下限：折行实测发生在 ~1560px 以下，取更大值留迟滞带防抖动。 */
  const LEGEND_LEAN_EXIT_W = 1680;
  function syncLegendLean() {
    const wrapped = ui.conn.offsetTop > 10; // flex-wrap 折行后 conn 掉到第二行（.am-sb relative，offsetTop 含 padding）
    if (wrapped) ui.sb.classList.add('am-lean');
    else if (doc.defaultView && doc.defaultView.innerWidth >= LEGEND_LEAN_EXIT_W) ui.sb.classList.remove('am-lean');
    if (ui.sb.classList.contains('am-lean')) ui.legend.open = false;
  }
  const win = doc.defaultView;
  /** 视口尺寸变化超过该阈值才重新 fit（走查 #3 的 ±120px 口径），避免软键盘/滚动条抖动反复拉回。 */
  const RESIZE_FIT_PX = 120;
  let lastViewportW = win?.innerWidth ?? 0;
  let lastViewportH = win?.innerHeight ?? 0;
  /** 重新取景（样式走查 #1/#3）：fit 可能跨 LOD/分级阈值触发重排（卡片尺寸变化、内容变深/变浅），
   *  两轮「渲染→fit」收敛到稳定档（FIT 的 minZ=0.7 钳制是稳定落点），最后渲染 + 只平移居中收尾。 */
  function refitView() {
    if (state.active.length > 1) {
      canvas.overview(false);
      return;
    }
    for (let i = 0; i < 2; i++) {
      renderCanvas();
      canvas.fitAll(false);
    }
    renderCanvas();
    canvas.fitLevel(false);
  }
  if (win) {
    const onResize = () => {
      syncLegendLean();
      // 样式走查 #1/#3（whale-11/06/07）：窗口尺寸变化后重算画布视口并对当前内容重新 fit/overview，
      // 内容不再停在旧宽度里（白竖条、卡片切半）。波及聚焦布局有自己的取景，不打扰。
      const w = win.innerWidth;
      const h = win.innerHeight;
      if (Math.abs(w - lastViewportW) < RESIZE_FIT_PX && Math.abs(h - lastViewportH) < RESIZE_FIT_PX) return;
      lastViewportW = w;
      lastViewportH = h;
      if (state.page !== 'canvas' || canvas.waveLevel() !== null) return;
      refitView();
    };
    win.addEventListener('resize', onResize);
    cleanups.push(() => win.removeEventListener('resize', onResize));
    // 样式走查 #1（M2-R1 监督整改实测定位）：root 是 overflow:hidden 的滚动容器，多项目
    // 加入/瞬时溢出会把 root.scrollLeft 顶到非 0 且没有滚动条可拖回——整版内容（顶栏/画布/
    // 状态条）左移 ~300px、右侧露出 root 外白带（whale-11 物理 resize 复拍实测 .am-tb.x=-332，
    // scroll 停在 292-332 无人复位）。滚动一旦发生立即吸回原点，任何路径不留卡死位。
    const snapRootScroll = () => {
      if (ui.root.scrollLeft !== 0 || ui.root.scrollTop !== 0) ui.root.scrollTo(0, 0);
    };
    ui.root.addEventListener('scroll', snapRootScroll);
    cleanups.push(() => ui.root.removeEventListener('scroll', snapRootScroll));
  }
  // 「图例」弹层点外部收起。
  on(doc, 'pointerdown', (e) => {
    if (ui.legend.open && !ui.legend.contains(e.target as Node)) ui.legend.open = false;
  });

  function renderAll() {
    // 回放只针对单项目：激活集一变就退出回放（避免多项目「回放/当前」混画的误导画面）。
    if (state.replay && !(state.active.length === 1 && state.active[0] === state.replay.project)) {
      exitReplay();
      return; // exitReplay 内部已重入 renderAll 一次，这里不再重复渲染
    }
    renderProjectChips();
    syncOwnerFilterOptions(); // 按人过滤选项随项目集/图数据变化刷新（D15）
    syncReplaySelectors(); // 回放选择器选项随项目集/历史列表变化刷新（M3 R5a）
    syncCalendar(); // 回放日历按钮态与面板随项目集/回放态刷新（P6 日历时间线）
    renderCanvas();
    renderDashboardView();
    // 激活项目组合变化时同步各页（各自只在当前页时渲染）。
    if (state.page === 'tasks') void renderTasksView();
    if (state.page === 'docs') renderDocsView();
    if (state.page === 'pits') void renderPitsView();
    if (state.page === 'timeline') void renderTimelineView();
    if (state.page === 'memory') void renderMemoryView();
    if (state.page === 'inbox') void renderInboxView();
    // 收件箱徽标用缓存同步（数据重读由 refreshInboxData 在装载/写操作后负责）。
    updateInboxBadge();
    syncReanchorBanner();
    syncLegendLean();
    syncWsDot();
    syncUncommitted(); // 「有 N 项未提交」提示（D20）：从各项目 graph meta 缓存现算
  }

  // ---- 工作区（S5）：命名现场快照（.archmap/workspace/<name>.json，契约 §workspace）----
  // 保存 = 当前项目组合 + 相机 + 图层/模式 + 选中；切换 = 重开项目组 + 恢复现场。
  // 纪律：切换只在会话内存恢复（从不调 layout/save / 不触发任何写仓）；写只发生在
  // 显式「保存/删除」，走 workspace/save|delete（写白名单 + 惰性建骨架语义在引擎侧）。
  function sceneNow() {
    return {
      active: [...state.active],
      camera: canvas.camera(),
      mode: state.mode,
      codeLayer: state.codeLayer,
      selected: canvas.selected(),
    };
  }

  /** 现场相对基线是否有未保存改动（项目组合/相机/图层/模式/选中任一变化）。 */
  function wsDirty(): boolean {
    const baseline = state.ws.baseline;
    return baseline !== null && !sameSnapshot(baseline, captureWorkspace('', sceneNow()));
  }

  function syncWsDot() {
    ui.wsDot.hidden = !wsDirty();
  }

  const isWsMenuOpen = () => !ui.wsMenu.hidden;

  function closeWsMenu() {
    ui.wsMenu.hidden = true;
    ui.wsMenu.replaceChildren();
    ui.wsBtn.setAttribute('aria-expanded', 'false');
  }

  /** savedAt → 紧凑时刻（RFC 3339 的 月-日 时:分；解析不动原样回显，完整值在行 title）。 */
  function wsTime(at: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at);
    return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : at;
  }

  /** 保存宿主：选中项目里第一个已初始化的，没有则第一个选中的（避免无谓地在只读仓建 .archmap/）。 */
  function wsHostForSave() {
    const active = activeProjects();
    return active.find((p) => p.mode === 'initialized') ?? active[0] ?? null;
  }

  /** 工作区选择器菜单：聚合全部已打开项目的工作区（按保存时间倒序），行内可切换/删除。 */
  async function openWsMenu() {
    ui.wsMenu.hidden = false;
    ui.wsBtn.setAttribute('aria-expanded', 'true');
    ui.wsMenu.replaceChildren(
      el(doc, 'div', 'am-wsm-h', '工作区'),
      el(doc, 'div', 'am-wsm-sub', '项目组合 · 画布视角 · 图层 · 选中的现场快照'),
      el(doc, 'div', 'am-wsm-note', '读取已打开项目的工作区…'),
    );
    const rows: (ReturnType<typeof sortEntries>[number])[] = [];
    for (const p of state.projects) {
      try {
        const r = await api.listWorkspaces(p.id);
        for (const w of r.workspaces) rows.push({ ...w, host: p.id });
      } catch {
        // 单个项目读取失败不拖垮菜单：其余项目照常列出（错误如实提示）。
        toast(`读取「${p.name}」的工作区列表失败`, 'err');
      }
    }
    if (ui.wsMenu.hidden) return; // 读取期间被关掉（点外部/Esc/再点按钮）
    const listEl = el(doc, 'div', 'am-wsm-list');
    if (!rows.length) {
      listEl.append(el(doc, 'div', 'am-wsm-empty', '还没有保存的工作区。\n调好现场后点下方「保存当前现场」。'));
    } else {
      for (const w of sortEntries(rows)) {
        const hostView = find(w.host);
        const cur = state.ws.current?.host === w.host && state.ws.current.name === w.name;
        const row = el(doc, 'div', cur ? 'am-wsm-row cur' : 'am-wsm-row');
        row.dataset.role = 'ws-row';
        row.dataset.wsHost = w.host;
        row.dataset.wsName = w.name;
        const open = el(doc, 'button', 'am-wsm-open');
        open.type = 'button';
        open.title = `${w.name}（${w.projects} 个项目，保存于 ${w.savedAt}）——点击切换`;
        const nameEl = el(doc, 'span', 'am-wsm-name', w.name);
        if (cur) nameEl.append(el(doc, 'span', 'am-wsm-cur', '当前'));
        open.append(nameEl, el(doc, 'span', 'am-wsm-meta', `${hostView?.name ?? w.host} · ${w.projects} 项目 · ${wsTime(w.savedAt)}`));
        open.addEventListener('click', () => void switchWorkspace(w.host, w.name));
        const del = el(doc, 'button', 'am-wsm-del');
        del.type = 'button';
        del.dataset.role = 'ws-del';
        del.dataset.wsHost = w.host;
        del.dataset.wsName = w.name;
        del.title = `删除工作区「${w.name}」`;
        del.append(iconEl(doc, 'trash'));
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          void deleteWorkspaceFlow(w.host, w.name);
        });
        row.append(open, del);
        listEl.append(row);
      }
    }
    const acts = el(doc, 'div', 'am-wsm-acts');
    const saveBtn = el(doc, 'button', 'am-btn pri am-wsm-save');
    saveBtn.type = 'button';
    saveBtn.dataset.role = 'ws-save';
    saveBtn.append(iconEl(doc, 'save'), doc.createTextNode('保存当前现场'));
    saveBtn.addEventListener('click', () => void saveWorkspaceFlow());
    acts.append(saveBtn);
    ui.wsMenu.replaceChildren(el(doc, 'div', 'am-wsm-h', '工作区'), el(doc, 'div', 'am-wsm-sub', '项目组合 · 画布视角 · 图层 · 选中的现场快照'), listEl, acts);
  }

  /** 保存当前现场：dialog 命名（S4 promptDialog）→ 同名覆盖确认 → workspace/save。 */
  async function saveWorkspaceFlow() {
    const host = wsHostForSave();
    if (!host) {
      toast('先打开并选中至少一个项目，再保存工作区。', 'err');
      return;
    }
    const cur = state.ws.current;
    const sameHost = cur !== null && cur.host === host.id;
    const raw = await promptDialog(doc, ui.root, {
      title: '保存工作区',
      message: host.mode === 'initialized'
        ? `保存到 ${host.name} 的项目档案（${state.active.length} 个项目的现场）`
        : `保存到 ${host.name} 的项目档案（该目录尚未建档，保存将写入数据文件）`,
      value: sameHost ? cur.name : '',
      placeholder: '工作区名称（如：发布巡检）',
      confirmText: '保存',
    });
    if (raw === null) return;
    const name = raw.trim();
    const nameErr = workspaceNameError(name);
    if (nameErr) {
      toast(`保存工作区失败：${nameErr}`, 'err');
      return;
    }
    const selfUpdate = sameHost && cur.name.toLowerCase() === name.toLowerCase();
    if (!selfUpdate) {
      let exists = false;
      try {
        const r = await api.listWorkspaces(host.id);
        exists = r.workspaces.some((w) => w.name.toLowerCase() === name.toLowerCase());
      } catch (e) {
        toast(`读取工作区列表失败：${describeError(e)}`, 'err');
        return;
      }
      if (exists) {
        const ok = await confirmDialog(doc, ui.root, {
          title: '覆盖工作区',
          message: `已存在同名工作区「${name}」，保存将覆盖（原内容自动备份，可在时间线页回收站恢复）。`,
          confirmText: '覆盖保存',
        });
        if (!ok) return;
      }
    }
    try {
      const res = await api.saveWorkspace(host.id, captureWorkspace(name, sceneNow()));
      if (res.initialized) host.mode = 'initialized';
      state.ws.current = { host: host.id, name: res.name };
      state.ws.baseline = captureWorkspace(res.name, sceneNow());
      syncWsDot();
      closeWsMenu();
      toast(`已保存工作区「${res.name}」（${res.initialized ? '并在该目录建立了项目档案，' : ''}${state.active.length} 个项目的现场）`);
      void refreshRecentEntry(); // 首个保存出现历史 → 「最近打开」入口出现
    } catch (e) {
      toast(`保存工作区失败：${describeError(e)}`, 'err');
    }
  }

  /** 切换工作区：未保存改动先确认（S4 confirmDialog）→ load → 重开项目组 → 恢复现场。 */
  async function switchWorkspace(host: string, name: string) {
    if (wsDirty()) {
      const cur = state.ws.current;
      const msg = cur
        ? `工作区「${cur.name}」保存后，现场又有了未保存的改动（项目组合、画布视角、图层或选中）。`
        : '当前现场尚未保存为工作区，切换将丢弃未保存的改动（项目组合、画布视角、图层或选中）。';
      const ok = await confirmDialog(doc, ui.root, {
        title: '切换工作区',
        message: [
          el(doc, 'p', 'am-dlg-p', msg),
          el(doc, 'p', 'am-dlg-p', `切换到「${name}」后这些改动无法找回；先「保存当前现场」可保留。`),
        ],
        confirmText: '放弃并切换',
        danger: true,
      });
      if (!ok) return;
    }
    closeWsMenu();
    let ws: WorkspaceData;
    try {
      ws = await api.loadWorkspace(host, name);
    } catch (e) {
      toast(`读取工作区失败：${describeError(e)}`, 'err');
      return;
    }
    const plan = restorePlan(ws);
    canvas.select(null);
    closeDrawer();
    cancelCameraSave();
    const openedIds: string[] = [];
    for (const path of plan.paths) {
      const v = await addProject(path);
      if (v && !openedIds.includes(v.id)) openedIds.push(v.id);
    }
    if (!openedIds.length) {
      toast(`工作区「${ws.name}」里的项目都未能打开，现场未切换。`, 'err');
      return;
    }
    state.active = openedIds;
    // 恢复模式/图层：restorePlan 已按不变式归一（旧快照 work+代码关 → 概要+代码关），
    // applyMode 保证「详细模式 ⇔ 代码图层开启」两侧按钮同步。
    applyMode(plan.mode);
    state.needsView = true;
    if (openedIds.length === 1 && plan.camera) state.cameras.set(openedIds[0]!, plan.camera);
    renderAll();
    if (plan.camera) canvas.setCamera(plan.camera);
    if (plan.selection) selectCard(plan.selection.project, plan.selection.key);
    if (plan.camera) canvas.setCamera(plan.camera); // 选中会触发波及 fitView：钉回保存时的取景
    state.ws.current = { host, name: ws.name };
    state.ws.baseline = captureWorkspace(ws.name, sceneNow());
    syncWsDot();
    const failed = plan.paths.length - openedIds.length;
    toast(`已切换到工作区「${ws.name}」（${openedIds.length} 个项目${failed > 0 ? `，${failed} 个未能打开` : ''}）`);
  }

  async function deleteWorkspaceFlow(host: string, name: string) {
    const hostView = find(host);
    const ok = await confirmDialog(doc, ui.root, {
      title: '删除工作区',
      message: [
        el(doc, 'p', 'am-dlg-p', `删除工作区「${name}」？`),
        el(doc, 'p', 'am-dlg-p', `将移除 ${hostView?.name ?? host} 的这份现场快照。删除前会自动留一份底，可在时间线页的回收站找回。`),
      ],
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteWorkspace(host, name);
      if (state.ws.current?.host === host && state.ws.current.name === name) state.ws.current = null;
      const hv = find(host);
      if (hv) void reloadHistoryLists(hv.id); // 删除入史 → 回收站态跟上
      toast(`已删除工作区「${name}」`);
      await openWsMenu(); // 菜单还开着：刷新列表
    } catch (e) {
      toast(`删除工作区失败：${describeError(e)}`, 'err');
    }
    void refreshRecentEntry(); // 删除可能清空最后一个工作区：入口显隐跟上（无历史不残留假按钮）
  }

  // ---- 最近打开（F8 门面批第二项）：内核 workspace 数据聚合的历史项目组合，两壳同源 ----
  // 数据只在 .archmap/workspace/（内核侧），UI 不造第二份存储；无任何历史时入口 hidden
  //（不出假按钮）。菜单行点击 = 复用切换工作区全链路（未保存改动确认 → 重开项目组 → 恢复现场）。

  const isRecentMenuOpen = () => !ui.recentMenu.hidden;

  function closeRecentMenu() {
    ui.recentMenu.hidden = true;
    ui.recentMenu.replaceChildren();
    ui.recentBtn.setAttribute('aria-expanded', 'false');
  }

  /** 入口显隐刷新：任一已打开项目存在工作区 → 显示；全无 → 隐藏。
   *  只做轻量 list（快照展开推迟到开菜单时）；异步调用不阻塞 UI。 */
  async function refreshRecentEntry() {
    let any = false;
    for (const p of state.projects) {
      try {
        const r = await api.listWorkspaces(p.id);
        if (r.workspaces.length) {
          any = true;
          break;
        }
      } catch {
        // 单个项目读取失败不算「有历史」：入口保持现状（开菜单时会如实报错）。
      }
    }
    ui.recentBtn.hidden = !any;
  }

  /** 最近打开菜单：聚合全部已打开项目的 workspace 快照（savedAt 倒序、同一组合只留最近一次）。 */
  async function openRecentMenu() {
    ui.recentMenu.hidden = false;
    ui.recentBtn.setAttribute('aria-expanded', 'true');
    ui.recentMenu.replaceChildren(
      el(doc, 'div', 'am-wsm-h', '最近打开'),
      el(doc, 'div', 'am-wsm-sub', '已保存的工作区，一键重开那批项目'),
      el(doc, 'div', 'am-wsm-note', '读取历史记录…'),
    );
    const items: { host: string; snapshot: WorkspaceLike }[] = [];
    for (const p of state.projects) {
      try {
        const r = await api.listWorkspaces(p.id);
        for (const w of r.workspaces) {
          try {
            items.push({ host: p.id, snapshot: await api.loadWorkspace(p.id, w.name) });
          } catch {
            // 单条快照读不出来（文件可能被外部改动）：跳过不拖垮菜单，如实提示。
            toast(`读取工作区「${w.name}」失败`, 'err');
          }
        }
      } catch {
        toast(`读取「${p.name}」的工作区列表失败`, 'err');
      }
    }
    if (ui.recentMenu.hidden) return; // 读取期间被关掉（点外部/Esc/再点按钮）
    const entries = recentEntries(items);
    const listEl = el(doc, 'div', 'am-wsm-list');
    if (!entries.length) {
      // 兜底（入口显隐已挡空态，这里防并发清空后出白板）。
      listEl.append(el(doc, 'div', 'am-wsm-empty', '还没有可重开的历史记录。'));
    } else {
      for (const e of entries) {
        const hostView = find(e.host);
        const row = el(doc, 'div', 'am-wsm-row');
        const open = el(doc, 'button', 'am-wsm-open');
        open.type = 'button';
        open.dataset.role = 'recent-row';
        const names = e.paths.map((path) => projectName(path)).join('、');
        open.title = `${e.paths.join('\n')}\n保存于 ${e.savedAt}——点击重开这 ${e.paths.length} 个项目`;
        open.append(
          el(doc, 'span', 'am-wsm-name', names),
          el(doc, 'span', 'am-wsm-meta', `${hostView?.name ?? e.host} · ${e.paths.length} 项目 · ${wsTime(e.savedAt)}`),
        );
        open.addEventListener('click', () => {
          closeRecentMenu();
          void switchWorkspace(e.host, e.name);
        });
        row.append(open);
        listEl.append(row);
      }
    }
    ui.recentMenu.replaceChildren(
      el(doc, 'div', 'am-wsm-h', '最近打开'),
      el(doc, 'div', 'am-wsm-sub', '已保存的工作区，一键重开那批项目'),
      listEl,
    );
  }

  /** 打开项目统一链路（F8 门面批第二项，两轨合一）：
   *  - 桌面壳（探测到 `window.__TAURI__.dialog.open`，tauri-plugin-dialog 前端 API，与启动链路
   *    lib.rs 同一条插件接线）→ 原生文件夹选择器，选完直接走 openProject 全链路（排除目录由
   *    内核按项目档案默认值决定，与 ?project= 装载同口径）；
   *  - web 壳（浏览器 / dsh 插件页，无文件系统对话框）→ 保持手输路径弹窗不变。
   *  两条路汇入同一 addProject（graph/layout 装载 + 激活 + 渲染 + 事件/收件箱刷新）。 */
  async function openProjectFlow() {
    const dialogOpen = findTauriDialogOpen(doc.defaultView);
    let path: string | null;
    if (dialogOpen) {
      path = await pickProjectFolder(dialogOpen, '选择要打开的项目文件夹');
      if (!path) return; // 取消选择：不动现场
    } else {
      // 自研输入弹窗（S4 禁原生 prompt）：路径输入 + Enter 提交。
      const raw = await promptDialog(doc, ui.root, {
        title: '打开项目',
        message: '项目文件夹的绝对路径（只读打开，不会写入该目录）',
        placeholder: 'D:\\path\\to\\repo',
        confirmText: '打开',
      });
      path = raw?.trim() ?? null;
      if (!path) return;
    }
    const view = await addProject(path);
    if (view && !state.active.includes(view.id)) {
      state.active = [...state.active, view.id];
      state.needsView = true;
    }
    renderAll();
    // P8 桌面批「完成自动跳画布」：手动打开项目，扫描完成后直达画布看图（demo CTA 同款链路）。
    if (view) setPage('canvas');
    void refreshEvents();
    void refreshInboxData();
    void refreshRecentEntry(); // 新宿主可能带工作区历史：最近打开入口跟上
  }

  /** P7 首次动线：演示项目路径解析——① URL `?demoProject=<绝对路径>`（冒烟与直达链接用，
   *  与 ?kernel= / ?project= 同一参数带约定）；② 壳侧装载前注入的 window.__spyhopDemoProject
   *  （dsh host / 桌面壳接线位）。两处都没有 → 返回空串，调用方给白话提示、不硬造路径。 */
  function resolveDemoPath(): string {
    const fromParam = params.get('demoProject')?.trim();
    if (fromParam) return fromParam;
    const injected = (doc.defaultView as unknown as { __spyhopDemoProject?: unknown } | null)
      ?.__spyhopDemoProject;
    return typeof injected === 'string' && injected.trim() ? injected.trim() : '';
  }

  /** 一键打开仓内演示项目（demo/whale-notes）：打开后直达画布看图（打开演示项目的目的一眼见）。
   *  走与项目卡导航同一链路（单项目激活 + needsView 适应 + 事件/收件箱刷新）。 */
  async function openDemoProject() {
    const path = resolveDemoPath();
    if (!path) {
      toast('当前环境无演示项目，请用「打开我的项目文件夹」选择仓库', 'info');
      return;
    }
    const view = await addProject(path); // 失败（路径不存在/服务未连）由 addProject 给提示
    if (!view) return;
    if (!state.active.includes(view.id)) {
      state.active = [...state.active, view.id];
      state.needsView = true;
    }
    cancelCameraSave();
    canvas.select(null);
    closeDrawer();
    setPage('canvas');
    renderAll();
    void refreshEvents();
    void refreshInboxData();
    void refreshRecentEntry();
  }

  // ---- 入口双模式 + 设置页（0.1.0 画布翻转：canvas|overview，localStorage 记忆）----
  /** 当前生效的入口偏好（内存态；写入经 writeEntryMode 落 localStorage，工具条/设置页/首启问询三处共用）。 */
  let entryPref: EntryMode = entryMode;
  /** 工具条「入口」按钮文案随偏好同步（按钮即状态：显示当前记住的默认入口）。 */
  function syncEntryBtn() {
    ui.entryBtn.textContent = entryPref === 'canvas' ? '入口：画布' : '入口：总览';
  }
  syncEntryBtn();
  /** 改入口偏好：写 localStorage + 同步按钮；`jump` = 立刻切到该入口页（工具条一键切换语义）。
   *  只读 localStorage 失败时偏好仍在本会话内存生效（writeEntryMode 静默兜底）。 */
  function setEntryPref(mode: EntryMode, jump = true) {
    if (entryPref !== mode) {
      entryPref = mode;
      writeEntryMode(doc.defaultView, mode);
      syncEntryBtn();
      toast(mode === 'canvas'
        ? '已把打开时的默认入口改为画布：下次打开直接看功能流程图。'
        : '已把打开时的默认入口改为总览：下次打开先看仪表盘。');
    }
    if (jump) setPage(mode === 'canvas' ? 'canvas' : 'dashboard');
  }
  // 工具条一键切换（拍板三入口之一）：点了就改偏好并跳过去，再点改回。
  on(ui.entryBtn, 'click', () => setEntryPref(entryPref === 'canvas' ? 'overview' : 'canvas'));
  /** 设置页（0.1.0）：入口双模式的设置面。单选项即时保存（无保存按钮），文案说清记在哪、
   *  首次启动问一次的关系。页面只承载这一项设置——其余偏好（主题等）未入范围不画假开关。 */
  /** 设置页（0.1.0；P8 桌面批扩为四节，两壳共用；P9 扩为五节）：①入口双模式（既有）②本地服务（状态/
   *  手动地址/一键重启）③生成模型（降级链状态 + 桌面检测列表/手填表单/测试连接）④自动更新
   *  （启动静默检查开关 + 检查更新/安装）⑤使用说明安装（P9：/spyhop skill 在四家 AI 工具技能
   *  目录的安装状态与安装/更新）。能力按 shellBridge 分发：缺能力 = 白话说明 +
   *  不出假控件；「设置只保存在这台设备里」口径不变。单选项即时保存（无保存按钮），文案说清
   *  记在哪、首次启动问一次的关系。 */
  function renderSettingsView() {
    const head = el(doc, 'div', 'am-ph', '设置');
    const desc = el(doc, 'div', 'am-pd', '设置只保存在这台浏览器里：不写进项目文件，也不会同步到别的设备。');
    const box = el(doc, 'div', 'am-set');
    // ---- ①入口双模式（既有，零改动）----
    box.append(el(doc, 'div', 'am-set-h', '打开应用时的默认页面'));
    box.append(el(doc, 'p', 'am-set-n',
      '「画布」打开就是功能流程图；「总览」打开先落在总览仪表盘（项目卡与最近动态）。'
        + '首次启动会询问一次，之后按此设置；工具条右侧「入口」按钮可随时切换。'));
    const opts = el(doc, 'div', 'am-set-opts');
    const mk = (value: EntryMode, label: string, sub: string) => {
      const lab = el(doc, 'label', 'am-set-opt');
      const input = doc.createElement('input');
      input.type = 'radio';
      input.name = 'am-entry';
      // value 走 attribute（DOM property 不反射，冒烟按 [value=…] 选择器点名）；
      // checked 用 property（当前态是运行时事实，不该进初始 HTML 序列化）。
      input.setAttribute('value', value);
      input.dataset.role = 'entry-radio';
      input.checked = entryPref === value;
      input.addEventListener('change', () => {
        if (input.checked) setEntryPref(value, false);
      });
      const txt = el(doc, 'span', 'am-set-opt-t');
      txt.append(el(doc, 'b', '', label), el(doc, 'span', 'am-set-opt-s', sub));
      lab.append(input, txt);
      return lab;
    };
    opts.append(
      mk('canvas', '直接进画布', '打开就是功能流程图'),
      mk('overview', '先看总览', '打开先落在总览仪表盘'),
    );
    box.append(opts);
    // ---- ②本地服务（P8）----
    box.append(renderKernelSection());
    // ---- ③生成模型（P8）----
    box.append(renderLlmSection());
    // ---- ④自动更新（P8）----
    box.append(renderUpdateSection());
    // ---- ⑤使用说明安装（P9）----
    box.append(renderSkillSection());
    ui.settingsView.replaceChildren(head, desc, box);
  }

  /** 设置节骨架（标题 + 状态行 + 说明段 + 控件行）。 */
  function settingsSection(title: string, role: string): { sec: HTMLElement; status: HTMLElement } {
    const sec = el(doc, 'div', 'am-set-sec');
    sec.append(el(doc, 'div', 'am-set-h', title));
    const status = el(doc, 'p', 'am-set-status', '正在检测…');
    status.dataset.role = role;
    sec.append(status);
    return { sec, status };
  }

  /** ②本地服务：桥有 kernelStatus → 现查状态 + 失联态「重启服务」按钮；桥有 kernelSetUrl →
   *  手动地址行（loopback only，Rust 校验）；无桥 → 用 transport 事实说明（地址由环境决定）。
   *  内核节打开期间每 2s 轮询刷新（2026-11-23 B4②修复：不再只查一次——内核被强杀后状态行
   *  如实转红字失联态并出现「重启服务」，不用往返页面碰运气）。 */
  function renderKernelSection(): HTMLElement {
    const { sec, status } = settingsSection('本地服务', 'kernel-status');
    const apply = (k: KernelStatusView) => {
      status.textContent = k.message;
      status.classList.toggle('am-set-bad', !k.healthy);
      // 失联态才出「重启服务」（P8：按钮即状态，不画常驻假按钮）。
      const existing = sec.querySelector('[data-role="kernel-restart"]');
      if (!k.healthy && !existing) {
        const b = button('重启服务', async () => {
          b.disabled = true;
          b.textContent = '正在重启…';
          try {
            const after = await (shell?.kernelRestart?.() ?? Promise.reject(new Error('重启能力缺席')));
            apply(after);
            applyKernelWatch(after);
            if (after.healthy) void reopenProjectsAfterKernelRestart();
            toast(after.healthy ? '服务已重新连接。' : '重启失败，请查看状态行说明');
          } catch (e) {
            toast(`重启服务失败：${describeError(e)}`, 'err');
          } finally {
            b.disabled = false;
            b.textContent = '重启服务';
          }
        });
        b.dataset.role = 'kernel-restart';
        sec.append(b);
      } else if (k.healthy && existing) {
        existing.remove();
      }
    };
    if (shell?.kernelStatus) {
      void shell.kernelStatus().then(apply).catch((e) => {
        status.textContent = `检测失败：${describeError(e)}`;
        status.classList.add('am-set-bad');
      });
      // 设置页停留期间的轮询（2s）：重启进行中跳过本轮（别把「正在重启…」按钮态刷掉）；
      // 节元素已不在文档（切页重建视图）即停表，不留孤儿定时器。
      const statusApi = shell.kernelStatus.bind(shell);
      const timer = doc.defaultView?.setInterval(() => {
        if (!sec.isConnected) {
          doc.defaultView?.clearInterval(timer);
          return;
        }
        if (sec.querySelector('[data-role="kernel-restart"]:disabled')) return;
        void statusApi().then(apply).catch(() => { /* 单轮失败等下一轮，不刷错误串 */ });
      }, 2000);
      if (timer !== undefined) cleanups.push(() => doc.defaultView?.clearInterval(timer));
    } else {
      status.classList.remove('am-set-bad');
      status.textContent = state.version
        ? `已连接本地服务（服务 v${state.version}）。连接方式：${opts.transport.describe}。`
        : `服务未连接。连接方式：${opts.transport.describe}。`;
    }
    if (shell?.kernelSetUrl) {
      sec.append(el(doc, 'p', 'am-set-n',
        '服务地址手动指定：只接受本机回环地址（http://127.0.0.1:端口 或 http://localhost:端口）。保存后立即按新地址重新探测。'));
      const row = el(doc, 'div', 'am-set-row');
      const urlInput = input('', 'http://127.0.0.1:8791', 'kernel-url-input');
      const saveBtn = button('保存并重新连接', async () => {
        const v = urlInput.value.trim();
        if (!v) {
          toast('先填服务地址（http://127.0.0.1:端口）。', 'err');
          return;
        }
        saveBtn.disabled = true;
        try {
          const after = await shell.kernelSetUrl!(v);
          apply(after);
          applyKernelWatch(after);
          // 如实口径（2026-11-23 B4③修复）：端口被占时内核会自动退让到别的端口——toast 必须
          // 说「你填的端口被占、实际生效的是哪个地址」，不能再说「已生效」掩盖退让；输入框
          // 同步回填实际地址（所见即所连）。端口一致（含写法差异 localhost/127.0.0.1）才报「已生效」。
          const filledPort = loopbackPortOf(v);
          const actualPort = loopbackPortOf(after.url ?? '');
          if (after.healthy && filledPort !== null && actualPort !== null && filledPort !== actualPort) {
            urlInput.value = after.url ?? '';
            toast(`你填的端口（${filledPort}）已被占用，内置服务已自动改用 ${after.url} 连接，配置已更新。`, 'err');
          } else if (after.healthy) {
            toast('服务地址已生效。');
          } else {
            toast('地址已保存，但尚未连接，请查看状态行说明');
          }
          // 手动地址保存=内核重启链（停旧进程拉新进程）：项目会话随旧进程丢失，恢复后重开。
          if (after.healthy) void reopenProjectsAfterKernelRestart();
        } catch (e) {
          toast(`保存服务地址失败：${describeError(e)}`, 'err');
        } finally {
          saveBtn.disabled = false;
        }
      });
      saveBtn.dataset.role = 'kernel-save-url';
      row.append(urlInput, saveBtn);
      sec.append(row);
    } else {
      sec.append(el(doc, 'p', 'am-set-n',
        '本环境的服务地址由运行方式决定：浏览器直开用本机缺省端口，dsh 里走同源代理。手动改地址与一键重启在桌面版里提供。'));
    }
    return sec;
  }

  // ---- 内核失联监督（桌面壳，2026-11-23 B4②修复）：任意页面都能第一时间得知失联 ----
  /** 内核失联监督现状：null=首轮查询前；true=失联（横幅在场）；false=已连接（横幅撤）。
   *  只认 state==='down'（失联终态）；starting 是启动中，不弹横幅打扰。 */
  let kernelWatchDown: boolean | null = null;
  /** 内核重启后的项目重开进行中标志（防三处恢复入口与监督恢复边沿并发重跑）。 */
  let reopenBusy = false;
  /** 内核重启后的项目重开（B4②/B4③ 恢复连续性）：一键重启与手动地址保存都会**停掉旧内核、
   *  拉起全新进程**——此前打开的项目会话（内核内存态）随旧进程一起没了，不重开的话此后一切
   *  读端点都 404「项目未打开」（第五轮 e2e 实证：generate/seed 404 project_not_open）。
   *  按初始装载同一条 addProject 链路重开（内核重新 open+扫描，ui 数据整体刷新，已有项目
   *  原位替换），完成后白话提示；部分失败如实报数并指路「重新扫描」。 */
  async function reopenProjectsAfterKernelRestart(): Promise<void> {
    if (reopenBusy) return;
    const ids = state.projects.map((p) => p.id);
    if (ids.length === 0) {
      toast('内置服务已恢复连接。');
      return;
    }
    reopenBusy = true;
    try {
      let ok = 0;
      for (const id of ids) {
        const v = await addProject(id).catch(() => null);
        if (v) ok++;
      }
      if (ok < ids.length) {
        toast(`内置服务已连接。项目重新载入完成 ${ok}/${ids.length} 个——没载入的选中该项目点工具条「重新扫描」再试。`, 'err');
      } else {
        toast(ids.length === 1 ? '内置服务已连接，项目已重新载入。' : `内置服务已连接，${ids.length} 个项目已重新载入。`);
      }
      renderAll();
    } finally {
      reopenBusy = false;
    }
  }
  /** 失联横幅渲染：白话一句话（Rust 侧 message）+「重启服务」一键自救（横幅上直接给，
   *  不用先找设置页）。同一次失联期间重复调用只刷新文案，不重复弹 toast（由 applyKernelWatch 管）。 */
  function renderKernelDownBanner(k: KernelStatusView) {
    ui.kernelDown.replaceChildren();
    ui.kernelDown.append(el(doc, 'span', 'am-kdown-t', k.message || '内置服务已失联。'));
    const b = button('重启服务', async () => {
      b.disabled = true;
      b.textContent = '正在重启…';
      try {
        const after = await (shell?.kernelRestart?.() ?? Promise.reject(new Error('重启能力缺席')));
        applyKernelWatch(after);
        if (after.healthy) void reopenProjectsAfterKernelRestart();
        toast(after.healthy ? '服务已重新连接。' : '重启失败，请到「设置」页查看状态行说明');
      } catch (e) {
        toast(`重启服务失败：${describeError(e)}`, 'err');
      } finally {
        b.disabled = false;
        b.textContent = '重启服务';
      }
    });
    b.dataset.role = 'kernel-down-restart';
    ui.kernelDown.append(b);
    ui.kernelDown.hidden = false;
  }
  /** 失联/恢复的边沿状态机：进入失联弹横幅+一次性 toast；恢复撤横幅+恢复 toast（并重开项目
   *  ——内核进程换新后旧会话全丢，见 reopenProjectsAfterKernelRestart）；首轮落位静默。 */
  function applyKernelWatch(k: KernelStatusView) {
    const down = k.state === 'down';
    if (kernelWatchDown === down) {
      if (down) renderKernelDownBanner(k); // 失联持续中只刷新文案
      return;
    }
    const wasDown = kernelWatchDown;
    kernelWatchDown = down;
    if (down) {
      renderKernelDownBanner(k);
      toast('内置服务没有响应了：图还能看，但刷新与保存会失败。点顶部横幅的「重启服务」一键恢复。', 'err');
    } else if (wasDown === true) {
      ui.kernelDown.hidden = true;
      ui.kernelDown.replaceChildren();
      void reopenProjectsAfterKernelRestart();
    }
  }
  // 轮询驱动（仅桌面壳有 kernelStatus 能力；每 3s 现查一次——Rust 侧探活带防抖，本轮询零状态）。
  if (shell?.kernelStatus) {
    const watchApi = shell.kernelStatus.bind(shell);
    void watchApi().then(applyKernelWatch).catch(() => { /* 首轮失败等下一轮 */ });
    const kTimer = doc.defaultView?.setInterval(() => {
      void watchApi().then(applyKernelWatch).catch(() => { /* 单轮失败等下一轮 */ });
    }, 3000);
    if (kTimer !== undefined) cleanups.push(() => doc.defaultView?.clearInterval(kTimer));
  }

  /** ③生成模型：链状态（桌面=生效链单级；dsh=宿主三级链）+ 桌面检测列表/手填表单/测试连接。
   *  key 只存环境变量名不落明文——文案明说，输入框也不收 key 明文（收 env 名）。 */
  function renderLlmSection(): HTMLElement {
    const { sec, status } = settingsSection('生成模型（AI 功能图的第一稿通道）', 'llm-status');
    const CHAIN_LABEL: Record<string, string> = {
      'host-service': '宿主模型服务',
      direct: '直连模型',
      config: '插件专属配置',
      unavailable: '不可用',
    };
    const renderChain = (c: LlmChainView) => {
      const ok = c.via !== 'unavailable';
      // 状态行所有权：桌面轨（llmDesktop 在）由 applyDesktop 写「生效连接/原因」——这里只出
      // 链列表，不抢状态行；dsh/浏览器轨（无 llmDesktop）状态行归链判定。
      if (!shell?.llmDesktop) {
        status.textContent = ok
          ? `生成通道可用：${CHAIN_LABEL[c.via] ?? c.via}。`
          : '生成通道当前不可用——AI 生成暂不能用（画布与档案功能不受影响）。';
        status.classList.toggle('am-set-bad', !ok);
      }
      // 逐级原因链（宿主三级链原样列出；桌面单级链只有一行）。
      const list = el(doc, 'ul', 'am-set-chain');
      for (const lv of c.levels) {
        const li = el(doc, 'li', 'am-set-chain-li');
        li.textContent = `${CHAIN_LABEL[lv.level] ?? lv.level}：${lv.ok ? '可用' : `不可用${lv.reason ? `——${lv.reason}` : ''}`}`;
        list.append(li);
      }
      const old = sec.querySelector('[data-role="llm-chain"]');
      old?.remove();
      if (c.levels.length > 0) {
        list.dataset.role = 'llm-chain';
        sec.insertBefore(list, status.nextSibling);
      }
    };
    if (shell?.llmChain) {
      void shell.llmChain().then(renderChain).catch((e) => {
        status.textContent = `状态读取失败：${describeError(e)}`;
        status.classList.add('am-set-bad');
      });
    } else {
      status.textContent = '本环境没有接入生成通道：AI 生成不可用（画布与档案功能不受影响）。';
      status.classList.add('am-set-bad');
    }
    if (shell?.llmDesktop && shell?.llmSaveDesktop && shell?.llmTestDesktop) {
      sec.append(el(doc, 'p', 'am-set-n',
        '自动检测 dsh 的模型配置，或手动填写。API key 只认环境变量名——名字保存在本机配置里，key 明文不进鲸瞰工作台。'));
      const body = el(doc, 'div', 'am-set-llm');
      const profiles = el(doc, 'div', 'am-set-opts');
      profiles.dataset.role = 'llm-profiles';
      body.append(profiles);
      // 手动填写表单（P8 拍板三件套：baseURL / model / apiKey env 名）。
      const form = el(doc, 'div', 'am-set-form');
      const bURL = input('', '服务地址，如 https://api.example.com/v1', 'llm-baseurl');
      const bModel = input('', '模型名，如 deepseek-chat', 'llm-model');
      const bKey = input('', 'API key 的环境变量名（留空 = 无鉴权直连）', 'llm-keyenv');
      for (const i of [bURL, bModel, bKey]) form.append(i);
      const saveBtn = button('保存手动配置', async () => {
        const base = bURL.value.trim();
        const model = bModel.value.trim();
        if (!base || !model) {
          toast('手动配置要填服务地址和模型名两项（环境变量名可留空）。', 'err');
          return;
        }
        saveBtn.disabled = true;
        try {
          const after = await shell.llmSaveDesktop!({ mode: 'manual', base_url: base, model, api_key_env: bKey.value.trim() || undefined });
          applyDesktop(after);
          toast(after.effective ? '手动配置已保存并生效。' : '已保存，但还没有生效的连接——看状态行说明。');
        } catch (e) {
          toast(`保存失败：${describeError(e)}`, 'err');
        } finally {
          saveBtn.disabled = false;
        }
      });
      saveBtn.dataset.role = 'llm-save-manual';
      form.append(saveBtn);
      body.append(form);
      // 测试连接：真发一次最小请求（Rust 侧直连）。
      const testResult = el(doc, 'p', 'am-set-status', '');
      testResult.dataset.role = 'llm-test-result';
      testResult.hidden = true;
      const testRow = el(doc, 'div', 'am-set-row');
      const testBtn = button('测试连接', async () => {
        testBtn.disabled = true;
        testBtn.textContent = '正在连接…';
        try {
          const r = await shell.llmTestDesktop!();
          testResult.textContent = r.message;
          testResult.classList.toggle('am-set-bad', !r.ok);
          testResult.hidden = false;
        } catch (e) {
          testResult.textContent = `测试失败：${describeError(e)}`;
          testResult.classList.add('am-set-bad');
          testResult.hidden = false;
        } finally {
          testBtn.disabled = false;
          testBtn.textContent = '测试连接';
        }
      });
      testBtn.dataset.role = 'llm-test';
      testRow.append(testBtn, testResult);
      body.append(testRow);
      sec.append(body);
      /** 桌面状态落位：状态行/检测列表/表单预填（已存手填回填）。 */
      const applyDesktop = (s: LlmDesktopStatus) => {
        if (s.effective) {
          const src = s.effective.source === 'manual' ? '手动配置' : `自动检测（${s.effective.profile}）`;
          const key = s.effective.api_key_env
            ? `key 来源：${s.effective.key_source === 'credentials' ? 'dsh 凭据库' : s.effective.key_source === 'env' ? '环境变量' : '未找到'}`
            : '无鉴权直连';
          status.textContent = `生效连接：${s.effective.model}（${src}，${key}）。`;
          status.classList.remove('am-set-bad');
        } else {
          status.textContent = s.note ?? '还没有生效的模型连接。';
          status.classList.add('am-set-bad');
        }
        // 检测列表（多 profile 让用户选+记住选择；无默认模型的 profile 如实标注不可直连）。
        profiles.replaceChildren();
        if (s.detected.length === 0) {
          const p = el(doc, 'p', 'am-set-n', `没有检测到 dsh 模型配置（检测目录：${s.dsh_home}）。`);
          profiles.append(p);
        }
        for (const pf of s.detected) {
          const lab = el(doc, 'label', 'am-set-opt');
          const radio = doc.createElement('input');
          radio.type = 'radio';
          radio.name = 'am-llm-profile';
          radio.setAttribute('value', pf.name);
          radio.dataset.role = 'llm-profile';
          const usable = Boolean(pf.default_model && pf.default_provider);
          radio.disabled = !usable;
          radio.checked = s.saved?.mode === 'detected' && s.saved.profile === pf.name;
          radio.addEventListener('change', () => {
            if (!radio.checked) return;
            void shell.llmSaveDesktop!({ mode: 'detected', profile: pf.name }).then((after) => {
              applyDesktop(after);
              toast(`已记住使用 dsh 配置「${pf.name}」。`);
            }).catch((e) => toast(`保存选择失败：${describeError(e)}`, 'err'));
          });
          const keyMark = pf.key_env_set ? '环境变量里有 key' : pf.key_creds ? '凭据库里有 key' : usable ? 'key 未找到' : '不可直连';
          const txt = el(doc, 'span', 'am-set-opt-t');
          txt.append(
            el(doc, 'b', '', `${pf.name}（${pf.default_model ?? '无默认模型'}）`),
            el(doc, 'span', 'am-set-opt-s', usable ? `默认 provider ${pf.default_provider} · ${keyMark}` : '该配置没有可直接连接的模型'),
          );
          lab.append(radio, txt);
          profiles.append(lab);
        }
        // 手填回填（已存 manual 才回填；空表单不造数据）。
        if (s.saved?.mode === 'manual') {
          bURL.value = s.saved.base_url ?? '';
          bModel.value = s.saved.model ?? '';
          bKey.value = s.saved.api_key_env ?? '';
        }
        // 保存/切换生效链后立即重跑生成入口门控（2026-11-23 B6②修复）：此前 llmConfigured
        // 只在启动时装载一次，用户照指路在设置页配好模型后画布入口仍置灰、必须重启应用——
        // 现在保存链直接刷新门控判据，画布的「生成功能图」即刻解灰。
        void shell.llmChain?.().then((c) => {
          llmConfigured = c.via !== 'unavailable';
          syncGenButtons();
        }).catch(() => { /* 查询失败保持现值（未知口径，不误灰不误亮） */ });
      };
      void shell.llmDesktop().then(applyDesktop).catch((e) => {
        status.textContent = `桌面模型配置读取失败：${describeError(e)}`;
        status.classList.add('am-set-bad');
      });
    } else if (shell?.llmChain) {
      sec.append(el(doc, 'p', 'am-set-n',
        '本环境的生成通道由 dsh 宿主的模型降级链决定（宿主模型服务 → 直连模型 → 插件专属配置），跟随 dsh 设置实时变化；手动填写与测试连接在桌面版里提供。'));
    }
    return sec;
  }

  /** ④自动更新：启动静默检查开关（localStorage）+ 检查更新/立即安装（桌面桥才有）。 */
  function renderUpdateSection(): HTMLElement {
    const { sec, status } = settingsSection('自动更新', 'update-status');
    status.textContent = shell?.updateCheck
      ? '启动时按下面的开关静默检查更新；发现新版本只提醒，不自动下载。'
      : '自动更新由桌面版（Spyhop.exe）提供：dsh 页面随宿主更新，这里没有可检查的更新源。';
    status.classList.remove('am-set-bad');
    const autoLab = el(doc, 'label', 'am-set-opt am-set-opt-slim');
    const autoChk = doc.createElement('input');
    autoChk.type = 'checkbox';
    autoChk.dataset.role = 'update-auto';
    autoChk.checked = readAutoUpdateCheck(doc.defaultView);
    autoChk.addEventListener('change', () => {
      writeAutoUpdateCheck(doc.defaultView, autoChk.checked);
      toast(autoChk.checked ? '已开启启动时静默检查更新。' : '已关闭启动时静默检查更新。');
    });
    autoLab.append(autoChk, el(doc, 'span', 'am-set-opt-t', '启动时静默检查更新（可关）'));
    sec.append(autoLab);
    if (shell?.updateCheck && shell?.updateInstall) {
      const row = el(doc, 'div', 'am-set-row');
      const checkBtn = button('检查更新', async () => {
        checkBtn.disabled = true;
        checkBtn.textContent = '正在检查…';
        status.classList.remove('am-set-bad');
        try {
          const r: UpdateCheckView = await shell.updateCheck!();
          if (r.available && r.version) {
            status.textContent = `发现新版本 v${r.version}（当前 v${r.current}）${r.error ? `。${r.error}` : ''}。`;
            installBtn.hidden = false;
          } else if (r.error) {
            status.textContent = `检查失败：${r.error}`;
            status.classList.add('am-set-bad');
            installBtn.hidden = true;
          } else {
            status.textContent = `已是最新版本 v${r.current}。`;
            installBtn.hidden = true;
          }
        } catch (e) {
          status.textContent = `检查失败：${describeError(e)}`;
          status.classList.add('am-set-bad');
        } finally {
          checkBtn.disabled = false;
          checkBtn.textContent = '检查更新';
        }
      });
      checkBtn.dataset.role = 'update-check';
      const installBtn = button('立即更新', async () => {
        installBtn.disabled = true;
        status.textContent = '正在下载并安装更新——安装版会静默升级，便携版替换后自动重启…';
        try {
          const r = await shell.updateInstall!();
          status.textContent = r.message;
        } catch (e) {
          status.textContent = `更新失败：${describeError(e)}`;
          status.classList.add('am-set-bad');
          installBtn.disabled = false;
        }
      });
      installBtn.dataset.role = 'update-install';
      installBtn.hidden = true;
      row.append(checkBtn, installBtn);
      sec.append(row);
      sec.append(el(doc, 'p', 'am-set-n',
        '安装版走静默升级（新安装包验签后自动装）；便携版下载新主程序验签后原子替换、重启生效——内核程序不随便携替换（内核更新用安装版）。'));
    }
    return sec;
  }
  // ---- ⑤使用说明安装（0.2.0 P9）：/spyhop skill 在四家 AI 工具技能目录的安装状态与安装/更新 ----
  /** 「内置技能包」块（2026-11-28 补强，拍板「管理+内置精选」）：清单小标题（带条数）+ 每个包
   *  一张卡（标题 / 元信息行：来源 · 许可 · 版本标识 · N 个文件）+ 首版边界注记（清单恰一条且是
   *  自带的才出）。小标题用 .am-set-sub——节标题 .am-set-h 的计数是冒烟断言钉死的 5，不占位。
   *  数据全部来自内核 status 的 packages[]（旧内核缺键时 normalizeSkillStatus 已兜底成一条）。 */
  function renderSkillPacks(packs: SkillPackage[]): HTMLElement {
    const box = el(doc, 'div', 'am-set-packs');
    box.dataset.role = 'skill-packs';
    box.append(el(doc, 'div', 'am-set-sub', skillPacksTitle(packs.length)));
    for (const p of packs) {
      const card = el(doc, 'div', 'am-set-pack');
      card.dataset.role = 'skill-pack';
      card.dataset.pack = p.id;
      card.append(el(doc, 'b', '', skillPackTitle(p)));
      const meta = el(doc, 'p', '', skillPackMeta(p));
      meta.dataset.role = 'skill-pack-meta';
      meta.title = SKILL_VERSION_HINT; // 「版本标识」是什么、拿它干什么，悬浮可见
      card.append(meta);
      box.append(card);
    }
    const boundary = skillBoundaryNote(packs);
    if (boundary) {
      const note = el(doc, 'p', 'am-set-n', boundary);
      note.dataset.role = 'skill-pack-note';
      box.append(note);
    }
    return box;
  }
  /** 五节里唯一不问壳桥能力的一节：数据来自内核 GET /api/skill/status（四目标固定顺序
   *  claude,zcode,dsh,agents），装/更新走 POST /api/skill/install。旧内核/mock 缺端点或响应
   *  不合形状 → 状态行如实「读取安装状态失败：」+ 原因，不出假面板。口径：not_installed 直接
   *  装（不确认）；outdated 先弹覆盖确认框（本地改动会丢）；installed / no_parent 无按钮
   *  （按钮即状态，不画假按钮）。请求在飞按钮置灰防重复；完成后用响应里的 target 条目原地
   *  刷新该行（不整节重绘）。
   *  2026-11-28 补强：说明段之后、四行目标之前多一块「内置技能包」（见 renderSkillPacks）；
   *  位置上已有残留同名文件时「安装」也先弹覆盖确认（needConfirm 同一判定）；行内按状态多
   *  一行说明（skillNote：可更新给两个版本标识 / 残留给个数），装完或更新完随之收起。 */
  function renderSkillSection(): HTMLElement {
    const { sec, status } = settingsSection('使用说明安装', 'skill-status');
    const current = new Map<string, SkillTarget>();
    const rows = new Map<string, HTMLElement>();
    let builtinFingerprint = ''; // 软件自带那一版的标识（行内说明用），状态取到后填
    const applyNote = (row: HTMLElement, entry: SkillTarget) => {
      const text = skillNote(entry, builtinFingerprint);
      let note = row.querySelector<HTMLElement>('[data-role="skill-note"]');
      if (!text) {
        note?.remove(); // 没有要说的话就不留这一行
        return;
      }
      if (!note) {
        note = el(doc, 'p', 'am-set-n am-set-note');
        note.dataset.role = 'skill-note';
        row.append(note); // 行内顺序固定：…状态 → 按钮 → 说明（按钮位置不因说明出没而跳）
      }
      note.textContent = text;
    };
    const applyTarget = (entry: SkillTarget) => {
      current.set(entry.id, entry);
      const row = rows.get(entry.id);
      if (!row) return;
      const stateP = row.querySelector<HTMLElement>('[data-role="skill-state"]');
      if (stateP) stateP.textContent = skillStateText(entry);
      applyNote(row, entry);
      const btn = row.querySelector<HTMLButtonElement>('[data-role="skill-btn"]');
      const action = skillAction(entry);
      if (!action) {
        btn?.remove(); // installed（活已干完）/ no_parent（装不了）：按钮就地收起
        return;
      }
      if (btn) {
        btn.textContent = action.label;
        btn.disabled = false;
      } else {
        const b = button(action.label, () => void runInstall(entry.id));
        b.dataset.role = 'skill-btn';
        const note = row.querySelector('[data-role="skill-note"]');
        if (note) note.before(b); else row.append(b);
      }
    };
    const runInstall = async (id: string) => {
      const entry = current.get(id);
      if (!entry) return;
      if (!skillAction(entry)) return;
      if (needConfirm(entry)) {
        const cp = confirmCopy(entry);
        const ok = await confirmDialog(doc, ui.root, { title: cp.title, message: cp.body, confirmText: cp.confirmText });
        if (!ok) return;
      }
      const btn = rows.get(id)?.querySelector<HTMLButtonElement>('[data-role="skill-btn"]');
      if (!btn || btn.disabled) return; // 在飞防重复
      btn.disabled = true;
      try {
        const r = await api.skillInstall(id);
        applyTarget(r.target);
        toast(`${SKILL_DONE} ${r.target.path}`);
      } catch (e) {
        toast(`${SKILL_FAIL}${describeError(e)}`, 'err');
        btn.disabled = false; // 失败可重试
      }
    };
    api.skillStatus().then((r) => {
      const norm = normalizeSkillStatus(r);
      if (!norm) throw new Error('服务返回的安装状态不是约定的形状');
      status.classList.remove('am-set-bad');
      status.textContent = SKILL_INTRO;
      builtinFingerprint = norm.fingerprint;
      // 内置技能包（清单 + 版本标识 + 首版边界注记）排在四行工具目标之前；小标题不占节标题位。
      sec.append(renderSkillPacks(norm.packages));
      const targetsTitle = el(doc, 'div', 'am-set-sub', SKILL_TARGETS_TITLE);
      targetsTitle.dataset.role = 'skill-targets-title';
      sec.append(targetsTitle);
      for (const t of norm.targets) {
        const row = el(doc, 'div', 'am-set-row');
        row.dataset.role = 'skill-row';
        row.dataset.target = t.id;
        const lab = el(doc, 'label', '');
        lab.append(el(doc, 'b', '', skillLabel(t.id)));
        const path = el(doc, 'p', 'am-set-n', t.path);
        path.dataset.role = 'skill-path';
        const stateP = el(doc, 'p', 'am-set-status');
        stateP.dataset.role = 'skill-state';
        row.append(lab, path, stateP);
        rows.set(t.id, row);
        sec.append(row);
        applyTarget(t);
      }
    }).catch((e) => {
      status.textContent = `${SKILL_LOAD_FAIL}${describeError(e)}`;
      status.classList.add('am-set-bad');
    });
    return sec;
  }
  /** 首次启动问一次（拍板三入口之一）：localStorage 没有记忆、且 URL 没显式指定 view/project
   *  时弹一次。确认槽 = 画布（推荐）；正文的「先看总览」按钮经 picked 带出选择；
   *  Esc/关闭 = 这次不选（保持缺省画布，记忆不写，下次启动再问一次）。
   *  `?view=`（e2e 直达/分享链接）与 `?project=`（桌面 --project 显式开项目）是明确意图，不打扰。 */
  async function askEntryModeOnce() {
    if (paramView || params.get('project') || readEntryMode(doc.defaultView)) return;
    let picked: EntryMode | null = null;
    const pick = (mode: EntryMode) => {
      picked = mode;
      dlg.close();
    };
    const overviewBtn = el(doc, 'button', 'am-btn', '先看总览仪表盘');
    overviewBtn.type = 'button';
    overviewBtn.addEventListener('click', () => pick('overview'));
    const dlg = openDialog(doc, ui.root, {
      title: '欢迎使用鲸瞰工作台',
      body: [
        el(doc, 'p', 'am-dlg-p', '以后打开鲸瞰工作台，先落到哪一页？（之后可在左侧「设置」页或工具条「入口」按钮里改）'),
        overviewBtn,
      ],
      confirmText: '直接进画布（推荐）',
      cancelText: null,
    });
    const result = await dlg.result;
    const chosen = picked ?? (result === 'confirm' ? 'canvas' : null);
    if (!chosen) return;
    entryPref = chosen;
    writeEntryMode(doc.defaultView, chosen);
    syncEntryBtn();
    setPage(chosen === 'canvas' ? 'canvas' : 'dashboard');
  }

  // ---- 生成功能图（0.1.0 主菜 F1：显式触发 + 进度/取消/完成提示壳；路由 seam 见 generate.ts）----
  /** 桌面未配置 LLM 的置灰提示（P8 拍板：未检测未手填→生成按钮置灰提示；兜底手动框选仍在）。
   *  文案白话、给指路（设置页），不出现协议路径。 */
  const GEN_GATE_HINT = '生成功能图需要先配置模型：到左侧「设置」页自动检测或手动填写（key 只存环境变量名，不落明文）。也可以先切结构模式框选建功能。';
  /** 生成通道不可用终态（2026-11-23 实机验收修复）：宿主没有可用模型服务时 produce/llmstatus 回
   *  503 结构化 llm_unavailable / llm_off——面板给中文一句话 + 指路按钮（去设置/重试/关闭）+
   *  面板下方指路提示行。口径：第一次打开的人能看懂，无英文内部术语、无协议路径。 */
  const GEN_UNAVAILABLE_TITLE = '生成通道当前不可用';
  const GEN_UNAVAILABLE_TEXT = '生成通道当前不可用——AI 生成暂不能用，画布与档案功能不受影响。';
  const GEN_UNAVAILABLE_HINT = '到左侧「设置」页的「生成模型」一节配好模型，回到这里点「重试」即可。';
  /** 桌面壳且已确认未配置（llmConfigured===false）才置灰；查询中（null）与无桥环境不置灰。 */
  function genGated(): boolean {
    return shell?.llmComplete != null && llmConfigured === false;
  }
  /** 入口按钮态同步：生成中禁重复点（拍板「按钮态=生成中禁重复点」），文案带进行中提示；
   *  P8 起桌面未配置 LLM 时置灰并在按钮下方给指路提示行（data-role=gen-gate）。 */
  function syncGenButtons() {
    const btn = ui.empty.querySelector<HTMLButtonElement>('[data-role="gen-start"]');
    if (btn) {
      btn.disabled = state.gen.busy || genGated();
      btn.textContent = state.gen.busy ? '生成中…' : '生成功能图';
      // 门控解除时同步清掉置灰期的提示 title（B6②同款：按钮态与解释文案不脱钩）。
      if (genGated()) btn.title = GEN_GATE_HINT;
      else btn.removeAttribute('title');
    }
    const existing = ui.empty.querySelector('[data-role="gen-gate"]');
    if (genGated() && !existing) {
      const note = el(doc, 'p', 'am-sub', GEN_GATE_HINT);
      note.dataset.role = 'gen-gate';
      btn?.parentElement?.after(note);
    } else if (!genGated() && existing) {
      existing.remove();
    }
  }
  function hideGenPanel() {
    ui.genPanel.hidden = true;
    ui.genPanel.querySelector('[data-role="gen-unavailable-hint"]')?.remove();
  }
  function genCancelBtn(): HTMLButtonElement {
    const b = button('取消', () => state.gen.ctrl?.abort());
    b.dataset.role = 'gen-cancel';
    return b;
  }
  async function startGenerate() {
    if (state.gen.busy || genGated()) return;
    const target = state.active.length === 1 ? find(state.active[0]) : null;
    if (!target) {
      toast('先在画布上选中要生成功能图的项目（单项目激活时可用）。', 'err');
      return;
    }
    // 路由解析（P8 桌面批加第④通道）：注入/插件同源通道优先（现状不变）；都没有且桌面桥
    // 带 llmComplete 且已配置 → 桌面单轮直连编排（gendesktop.ts）。
    const route = resolveGenerateRoute(doc.defaultView, opts.generateRoute)
      ?? (shell?.llmComplete && llmConfigured !== false ? desktopGenerateRoute(shell, api) : null);
    if (!route) {
      // 通道未接线（切片2 落壳侧路由）：如实提示，不假装生成、不出「即将上线」式空话——
      // 指到当下就能用的两条建功能路径。
      toast('生成功能图的 AI 通道还没有接好：可以先切到结构模式框选建功能，或打开收件箱采纳建议。', 'err');
      return;
    }
    state.gen.busy = true;
    state.gen.project = target.id;
    const ctrl = new AbortController();
    state.gen.ctrl = ctrl;
    syncGenButtons();
    ui.genPanel.hidden = false;
    ui.genPanel.querySelector('[data-role="gen-unavailable-hint"]')?.remove();
    ui.genTitle.textContent = '正在生成功能图…';
    ui.genNote.textContent = `AI 正在根据「${target.name}」的文件起草功能与流程（第一稿）。`;
    ui.genFill.style.width = '0%';
    ui.genBtns.replaceChildren(genCancelBtn());
    try {
      const outcome = await route(target.id, {
        signal: ctrl.signal,
        onProgress: (p) => {
          const pct = Math.max(0, Math.min(100, Math.round(p.pct)));
          ui.genFill.style.width = `${pct}%`;
          ui.genNote.textContent = p.note;
        },
      });
      if (ctrl.signal.aborted) {
        // 路由忽略了取消、直接成功返回：以取消为准收场（用户意图优先），生成物待下次生成覆盖。
        toast('已取消生成。');
        hideGenPanel();
        return;
      }
      // 切片2：候选全量进收件箱（AI 绝不直写库）——toast 如实报计数；解析失败原文也在收件箱，不静默丢弃。
      if (outcome.parseFailed) {
        toast('AI 返回内容解析失败，原文已存入收件箱，请人工查看', 'err');
      } else {
        toast(`${outcome.features} 个功能候选 + ${outcome.flowEdges} 条流程边已进收件箱`);
      }
      // 生成落库后重读该项目的图与布局（与 rescan 同一条重读链路）：新功能/流程边立刻上画。
      const refreshed = await refreshProject(target.id).catch(() => false);
      if (!refreshed) toast('生成结果已保存，但画面刷新失败：点工具条「重新扫描」即可载入。', 'err');
      ui.genFill.style.width = '100%';
      ui.genTitle.textContent = '生成完成，可前往收件箱纠正';
      // 结果条附 via/降级路径（路由上报了才显示）；解析失败注明原文已附候选。
      ui.genNote.textContent = `本次生成 ${outcome.features} 个功能、${outcome.flowEdges} 条流程边。${describeGenerateChannel(outcome)}${outcome.parseFailed ? 'AI 返回解析失败，原文已附在收件箱候选里。' : ''}AI 仅生成第一稿，请到收件箱逐条确认或修改后采纳。`;
      const go = button('去收件箱纠正', () => {
        hideGenPanel();
        setPage('inbox');
      });
      go.dataset.role = 'gen-go-inbox';
      ui.genBtns.replaceChildren(go, button('先看画布', hideGenPanel));
    } catch (e) {
      if (isAbortError(e) || state.gen.ctrl?.signal.aborted) {
        toast('已取消生成。');
        hideGenPanel();
      } else if (isGenerateUnavailable(e)) {
        // 通道不可用终态（host 半 503 结构化体，2026-11-23 实机验收修复）：中文一句话 +
        // 指路按钮三键（去设置/重试/关闭）+ 面板下方指路提示行。绝不把宿主 reason 链当页面文案直出。
        ui.genTitle.textContent = GEN_UNAVAILABLE_TITLE;
        ui.genNote.textContent = GEN_UNAVAILABLE_TEXT;
        ui.genFill.style.width = '0%';
        const goSettings = button('去设置', () => {
          hideGenPanel();
          setPage('settings');
        });
        goSettings.dataset.role = 'gen-go-settings';
        const retryGen = button('重试', () => {
          hideGenPanel();
          void startGenerate();
        });
        retryGen.dataset.role = 'gen-retry';
        const closeGen = button('关闭', hideGenPanel);
        closeGen.dataset.role = 'gen-close';
        ui.genBtns.replaceChildren(goSettings, retryGen, closeGen);
        if (!ui.genPanel.querySelector('[data-role="gen-unavailable-hint"]')) {
          const hint = el(doc, 'p', 'am-gen-hint', GEN_UNAVAILABLE_HINT);
          hint.dataset.role = 'gen-unavailable-hint';
          ui.genPanel.append(hint);
        }
      } else {
        ui.genTitle.textContent = '生成没有完成';
        ui.genNote.textContent = describeError(e);
        ui.genFill.style.width = '0%';
        const retry = button('重试', () => {
          hideGenPanel();
          void startGenerate();
        });
        ui.genBtns.replaceChildren(retry, button('关闭', hideGenPanel));
      }
    } finally {
      state.gen.busy = false;
      state.gen.ctrl = null;
      state.gen.project = null;
      syncGenButtons();
    }
  }

  // ---- 工具条 / rail ----
  /** 全景追溯（0.1.1 P3）的开合：工具条「全景追溯」与快捷键 3 同一条链路。与概要 / 详细两档互斥
   *  （切模式即退出全景追溯）；进出都清选中、重新适应画布；进场补齐任务与需求缓存（既有惰性装载，
   *  零新端点）。程序行为，不写回相机。 */
  function switchTrace(next: boolean) {
    if (next === !!state.trace) return;
    cancelCameraSave();
    canvas.select(null);
    closeDrawer();
    if (next) {
      state.trace = { folded: {} };
      syncTraceButton();
      toast(`已切到${TRACE_LABEL}：需求 → 任务 → 功能 → 文件四层影响链一张图画全。点击节点可查看波及范围。`);
      void ensureTraceData().then(() => {
        if (!state.trace) return; // 等待期间已切走：不重渲
        state.needsView = true;
        renderAll();
      });
      return;
    }
    state.trace = null;
    syncTraceButton();
    state.needsView = true;
    renderAll();
  }

  /** 全景追溯的数据补齐：任务与需求列表（区域图 / 列表页同款惰性装载；只读项目任务空表、需求恒空）。 */
  async function ensureTraceData(): Promise<void> {
    const active = activeProjects();
    const jobs: Promise<unknown>[] = [];
    if (active.some((p) => p.mode === 'initialized' && !state.taskLists.has(p.id))) jobs.push(ensureTaskLists());
    if (active.some((p) => !state.docLists.has(p.id))) jobs.push(ensureDocLists());
    await Promise.all(jobs);
  }

  function syncTraceButton() {
    ui.traceBtn.setAttribute('aria-pressed', String(!!state.trace));
  }
  on(ui.traceBtn, 'click', () => switchTrace(!state.trace));

  /** 切视图模式（工具条两键与 1/2 快捷键共用同一条链路）：模式不变式在 applyMode 内保证，
   *  切换后清选中并重新适应画布（原型 setMode，canvas-workbench-proto.html :2684）；程序行为，不写回相机。 */
  function switchMode(next: ViewMode) {
    if (state.trace) switchTrace(false); // 互斥：全景追溯与概要/详细两档不共存
    applyMode(next);
    cancelCameraSave();
    canvas.select(null);
    closeDrawer();
    renderCanvas();
    syncWsDot();
    if (state.page === 'canvas') {
      if (state.active.length > 1) canvas.overview(false);
      else canvas.fit(false);
    }
  }
  for (const b of ui.modeButtons) {
    on(b, 'click', () => switchMode(b.dataset.mode === 'work' ? 'work' : 'badge'));
  }
  // rail：已实装页走 setPage；其余 M2 入口只提示（0.1.0 画布翻转起缺省入口是画布，见入口双模式）。
  // 收件箱入口（M2 第 4 轮转正）与工具条收件箱按钮同一去处（rail 徽标见 updateInboxBadge）。
  on(ui.inbox, 'click', () => setPage('inbox'));
  for (const b of ui.railButtons) {
    on(b, 'click', () => {
      const nav = b.dataset.nav;
      if (nav && PAGES.includes(nav as PageName)) setPage(nav as PageName);
    });
  }
  on(ui.about, 'click', openAboutDialog);
  // 工作区选择器（S5）：rail 底部按钮开合；点菜单外关闭。
  on(ui.wsBtn, 'click', () => {
    if (isWsMenuOpen()) closeWsMenu();
    else void openWsMenu();
  });
  on(doc, 'pointerdown', (e) => {
    const t = e.target as Node;
    if (!ui.wsMenu.hidden && !ui.wsMenu.contains(t) && !ui.wsBtn.contains(t)) closeWsMenu();
    // 「最近打开」菜单：点菜单外收起（同工作区菜单的收起行为）。
    if (!ui.recentMenu.hidden && !ui.recentMenu.contains(t) && !ui.recentBtn.contains(t)) closeRecentMenu();
    // 「更多图层」下拉（快修②）：点菜单外收起（summary 原生 toggle 之外的对齐行为，同工作区菜单）。
    if (ui.layerMore.open && !ui.layerMore.contains(t)) ui.layerMore.open = false;
  });
  // 规划中画布叠加层（快修②）：菜单项可点但只 toast 指路——真页面（任务/文档）在左侧导航，
  // 画布上没有这些图层；消除「同名灰显按钮」与 rail 页面的歧义（2026-11-21 首轮实机反馈）。
  for (const b of ui.overlayButtons) {
    on(b, 'click', () => {
      toast(OVERLAY_NOTE);
      ui.layerMore.open = false;
    });
  }
  /** 模式状态（R1a 定稿不变式「结构模式（详细）⇔ 代码图层开启」，PLAN §11.4 M2-R1a；0.1.0 画布翻转只改名不改协议值）：
   *  正向——切结构模式自动开启代码图层（点「结构模式」画面必须有可见变化）；
   *  反向——结构模式下手动关闭代码图层 → 模式回弹功能流程视图（按钮态与画面永不脱钩）。 */
  function applyMode(next: ViewMode) {
    state.mode = next;
    state.codeLayer = next === 'work';
    for (const x of ui.modeButtons) x.setAttribute('aria-pressed', String(x.dataset.mode === next));
    const codeBtn = ui.layerButtons.find((b) => b.dataset.layer === 'code');
    if (codeBtn) codeBtn.setAttribute('aria-pressed', String(state.codeLayer));
  }
  /** 代码图层开关（工具条与 devbridge toggle_layer 同一状态源）：与模式不变式联动——
   *  功能流程视图下开代码图层 = 进入结构模式；结构模式下关代码图层 = 回弹功能流程视图。 */
  function setCodeLayer(next: boolean) {
    applyMode(next ? 'work' : 'badge');
    renderCanvas();
    syncWsDot();
  }
  const codeBtn = ui.layerButtons.find((b) => b.dataset.layer === 'code');
  if (codeBtn) {
    on(codeBtn, 'click', () => setCodeLayer(!state.codeLayer));
  }
  /** 坑图层开关（M2 第 3 轮，PLAN M2-R5）：独立于模式不变式——开启时功能流程视图也显示归属坑角标，
   *  带未修坑的卡红色描边；坑数据的可见变化在概要与详细两档一致（按钮态与画面不脱钩）。 */
  function setPitLayer(next: boolean) {
    state.pitLayer = next;
    const pitBtn = ui.layerButtons.find((b) => b.dataset.layer === 'pit');
    if (pitBtn) pitBtn.setAttribute('aria-pressed', String(next));
    renderCanvas();
    syncWsDot();
  }
  const pitBtn = ui.layerButtons.find((b) => b.dataset.layer === 'pit');
  if (pitBtn) {
    on(pitBtn, 'click', () => setPitLayer(!state.pitLayer));
  }
  for (const b of ui.zoomButtons) {
    on(b, 'click', () => {
      dismissOffscreenHint();
      switch (b.dataset.zoom) {
        case 'in':
          canvas.zoomBy(1.15);
          break;
        case 'out':
          canvas.zoomBy(1 / 1.15);
          break;
        case 'fit':
          canvas.select(null);
          closeDrawer();
          canvas.fit(true);
          break;
        default:
          canvas.overview(true);
      }
    });
  }
  on(ui.rescan, 'click', () => void rescan([...state.active]));
  on(ui.addProject, 'click', () => void openProjectFlow());
  // 「最近打开」（F8 门面批第二项）：与工作区选择器同一交互模式（点开合 / 点外关闭 / Esc 关）。
  on(ui.recentBtn, 'click', () => {
    if (isRecentMenuOpen()) closeRecentMenu();
    else void openRecentMenu();
  });
  on(ui.drawerClose, 'click', () => {
    dismissOffscreenHint();
    canvas.select(null);
    closeDrawer();
  });
  on(doc, 'keydown', (e) => {
    if (e.key === 'Escape') {
      if (isWsMenuOpen()) {
        e.stopPropagation();
        closeWsMenu();
        return;
      }
      if (isRecentMenuOpen()) {
        e.stopPropagation();
        closeRecentMenu();
        return;
      }
      dismissOffscreenHint();
      canvas.select(null);
      closeDrawer();
      return;
    }
    // 1/2 快捷键切视图模式（0.1.0 画布翻转：1=功能流程、2=结构模式；状态条提示有写）；
    // 3 开 / 关全景追溯（0.1.1 P3，第四种视图态）；A 开 / 关画布批注（0.2.0 P5，第四手势）。
    // 打字（输入框/下拉/可编辑）与自研弹窗打开时不抢键；与工具条按键走同一条 switchMode /
    // switchTrace / switchAnnotate 链路。
    if ((e.key === '1' || e.key === '2' || e.key === '3' || e.key === 'a' || e.key === 'A') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const t = e.target instanceof HTMLElement ? e.target : null;
      const typing = Boolean(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
      if (typing || doc.querySelector('[data-role="dialog"]')) return;
      if (e.key === '3') switchTrace(!state.trace);
      else if (e.key === 'a' || e.key === 'A') switchAnnotate(!state.annotate);
      else switchMode(e.key === '1' ? 'badge' : 'work');
    }
  });

  // ---- webmcp 最小控制通道页桥（S1，契约 §dev，M1 实验性）：shell 初始化后挂载，销毁时摘除 ----
  // UI 态工具（select/focus/toggle_layer/zoom）由页桥驱动这里传入的同一状态源，不绕过 UI。
  cleanups.push(mountDevBridge(
    {
      transport, // 过回放写闸：回放中 dev 工具的写类转发同样不发请求（M3 R5a）
      canvas,
      ready: () => root.dataset.ready === '1',
      detail: () => state.detail,
      mode: () => state.mode,
      codeLayer: () => state.codeLayer,
      projects: () => state.projects.map((p) => ({ id: p.id, name: p.name, mode: p.mode })),
      active: () => state.active,
      selectCard,
      setCodeLayer,
    },
    doc.defaultView,
  ));

  // ---- mock 假流测试驱动（0.2.0 P6，仅演示轨装载）----
  // ui_smoke 用它扮演「外面的 agent」推新动态：走 mock 的同一套写通道（写动作自带事件追加、
  // 假流照真内核语义推给订阅者），断言三个消费点的实时更新与降级提示。
  if (opts.transport.kind === 'mock') {
    (doc.defaultView as unknown as { __archmapMockApi?: (path: string, body: unknown) => Promise<unknown> })
      .__archmapMockApi = (path, body) => transport.post(path, body);
  }
  cleanups.push(() => {
    for (const h of eventStreams.values()) h.close();
    eventStreams.clear();
    for (const h of pollStreams.values()) h.close();
    pollStreams.clear();
  });

  // ---- 首轮装载 ----
  async function load() {
    for (const w of opts.warnings ?? []) toast(w, 'err');
    let health: Health;
    try {
      health = await api.health();
    } catch (e) {
      ui.tag.textContent = '服务未连接';
      // 插件代理返回的 kernel_down 文案已自带「启动桌面版」引导，不重复追加。
      const msg = describeError(e);
      const hint = e instanceof KernelDown && !msg.includes('启动') ? '请先启动鲸瞰工作台桌面版，或刷新查看演示数据。' : '';
      showEmpty(`${msg}${hint ? `\n${hint}` : ''}`);
      return;
    }
    if (health.service !== 'archmap') {
      // service= 是协议字段不示人（对照表 #21）：短标签进状态条胶囊，空态一句话说清。
      ui.tag.textContent = '服务不匹配';
      showEmpty('这个地址上运行的不是鲸瞰工作台的服务。');
      return;
    }
    if (opts.transport.kind !== 'mock') ui.tag.textContent = `服务 v${health.version}`;
    state.version = health.version;
    const requested = params.getAll('project').map((p) => p.trim()).filter(Boolean);
    // `exclude=lib/,.tsc/`：随 ?project= 打开的只读项目传入会话级剪枝（契约 §4 open 的 exclude，
    // 不落盘）；e2e 与真实仓只读查看用（hippo 的 lib/ 是入库产物，见 PLAN §4.4）。
    const exclude = params.get('exclude')?.split(',').map((s) => s.trim()).filter(Boolean);
    // 首次扫描反馈（样式走查 #8）：扫描进行中给品牌化空态 + dataset 标记，工具条「重新扫描」同步进 busy 态。
    if (!state.projects.length) showScanning();
    root.dataset.scanning = '1';
    ui.rescan.disabled = true;
    const requestedIds: string[] = [];
    try {
      for (const path of requested) {
        const v = await addProject(path, exclude);
        if (v && !requestedIds.includes(v.id)) requestedIds.push(v.id);
      }
      for (const id of health.projects) {
        if (!find(id)) await addProject(id);
      }
    } finally {
      root.dataset.scanning = '0';
      ui.rescan.disabled = Boolean(state.replay);
    }
    state.active = requestedIds.length ? requestedIds : state.projects.slice(0, 1).map((p) => p.id);
    state.needsView = true;
    // 多窗口占用提示（P8）：桌面壳第二实例同项目 → ?elsewhere=<归一路径>，命中已打开项目时
    // 白话提示（两窗口看同一份数据，不阻止打开）。无命中/无参数 = 零打扰。
    const elsewhere = params.get('elsewhere')?.trim();
    if (elsewhere) {
      const hit = state.projects.find((p) => normPathKey(p.id) === normPathKey(elsewhere));
      if (hit) toast(`「${hit.name}」已在另一窗口打开，两窗口数据同步，可同时使用。`);
    }
    // 预载（坑角标 / 功能健康徽标 / 收件箱计数 / 事件流）先于首屏渲染：全部在宣告 ready 前
    // await 完成，第一次 renderAll 就有完整数据——画布徽标不依赖「交互触发重渲」的时序运气
    //（M2 第 5 轮修正：原顺序先渲染后预载，?view=canvas 直达时徽标首屏缺席）。
    // 绝不 post-ready 补渲染：会在卡片尺寸过渡期重排版式，画布与落盘坐标分叉
    //（e2e_desktop 场景④「拖动写回同源」实响）。
    await ensurePitLists();
    await ensureChecksLists();
    await refreshInboxData();
    await refreshEvents(); // 事件流并入总览页后再宣告 ready：首屏即完整（冒烟不与时序竞态）
    setPage(state.page); // 初始页（0.1.0 画布翻转：缺省画布；入口偏好=总览落总览；?view= 直达）
    renderAll();
    // 取景互跳参数（导航纲领取景③）：?focus=<节点key>&focusProject=<项目路径>[&wave=0]——
    // 装载完成后大画布按 id 定位该节点 + 亮灯影响面（与区域图「在画布中查看」同一链路）；
    // `wave=0` 只定位不亮灯（影响面高亮参数可关）。缺省项目 = 首个激活项目。
    const focusKey = params.get('focus');
    if (focusKey) {
      const fp = params.get('focusProject') ?? '';
      const proj = (fp ? find(fp) : null) ?? activeProjects()[0] ?? state.projects[0];
      if (proj) locateOnCanvas(proj.id, focusKey, { wave: params.get('wave') !== '0' });
    }
    // 装载完成后的现场即工作区脏检测基线（此后任何项目组合/相机/图层/模式/选中变化都算「未保存改动」）。
    state.ws.baseline = captureWorkspace('', sceneNow());
    syncWsDot();
    // 桌面 LLM 配置查询（P8）：落定后重跑生成按钮态（置灰/解灰即时机）；查询失败按未知处理。
    if (shell?.llmComplete) {
      shell.llmChain?.().then((c) => {
        llmConfigured = c.via !== 'unavailable';
        syncGenButtons();
      }).catch(() => { llmConfigured = null; });
    }
    // 启动静默检查更新（P8，可关）：偏好开（缺省开）才查；发现新版本 toast 指到设置页，
    // 失败静默（端点未配/断网不该打扰启动）。
    if (shell?.updateCheck && readAutoUpdateCheck(doc.defaultView)) {
      shell.updateCheck().then((u) => {
        if (u.available && u.version) toast(`发现新版本 v${u.version}，请到「设置」页安装。`);
      }).catch(() => { /* 静默：检查是后台善意提醒，不是必达任务 */ });
    }
    void refreshRecentEntry(); // 装载完判一次「有没有历史」：最近打开入口显隐跟上（异步不阻塞首屏）
    void askEntryModeOnce(); // 首次启动问一次入口偏好（有记忆/URL 显式指定时静默，见函数内守卫）
  }

  const ready = load().finally(() => {
    root.dataset.ready = '1';
  });

  return {
    ready,
    destroy() {
      cancelCameraSave();
      state.gen.ctrl?.abort(); // 生成中销毁：通知壳侧路由收尾（UI 即将卸载，面板随之消失）
      for (const c of cleanups) c();
      root.remove();
    },
  };
}
