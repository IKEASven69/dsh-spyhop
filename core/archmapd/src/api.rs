//! 路由与处理函数（docs/api-contract.md §4）。纯函数：输入方法/请求目标/body，输出状态码 + JSON。
//!
//! 写仓纪律：health/open/graph/scan/events/layout 读取只读文件系统；只有显式写操作
//!（`project/init`、`feature/*`、`layout/save`、`source/bind`、`reanchor/confirm`、
//! `workspace/save`、`workspace/delete`、`task/*`、`pit/*`、`memory/*`、`inbox/dismiss`、
//! `inbox/submit`、`spec/*`、`checks/run`、`checks/waive`）
//! 会在目标仓创建或修改 `.archmap/`（memory/update·delete 的 `scope:"personal"` 与个人记忆层例外：写的是
//! 引擎自己的个人记忆目录 `ARCHMAP_USER_MEMORY`，不属于任何用户仓）。
//! K8 的扫描缓存写在引擎自己的缓存目录（ARCHMAP_CACHE_HOME），不属于目标仓。
//! 例外（M2 第 5 轮）：`checks/run` 对只读会话**不**惰性建骨架——体检记录落盘是体检的
//! 产物而非用户显式建档案的意图，只读项目直接 403 `check_readonly` 拒绝运行（PLAN §11.9 §2-5）。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use archmap_core::cache::{load_cache, project_cache_dir, save_cache, CacheData, RenamePair};
use archmap_core::diff;
use archmap_core::freshness::{
    apply_to_files, apply_to_positions, git_head, git_renames, git_status_count, merge_pending,
    view_state, Rename, ViewState,
};
use archmap_core::layout::{merge_overlay, LiveGraph};
use archmap_core::protocol::docsindex::{self, ReadDocError};
use archmap_core::protocol::events::{
    append_event, now_rfc3339, read_events_since, Event, EventKind,
};
use archmap_core::protocol::features::{
    load_features, save_features, Acceptance, Feature, FeaturesFile, FlowEdge, FLOW_EDGE_SOURCES,
};
use archmap_core::protocol::inbox::{
    load_inbox_file, save_inbox_file, DismissRecord, SubmittedCandidate, SUBMIT_KINDS,
};
use archmap_core::protocol::layout::{load_layout, save_layout, Camera, LayoutFile, Pos};
use archmap_core::protocol::memory::{
    apply_update as apply_memory_update, compose_memory, find_memory_in, load_memories_in,
    load_memory_prefs, load_project_memories, memory_dir, next_memory_id, save_memory_prefs,
    Memory, MemoryPrefs, MEMORY_AUTHS, MEMORY_INJS, MEMORY_KINDS, MEMORY_LIFES, LIFE_FORGOTTEN,
    VERIFY_DEFAULT, VER_DEFAULT,
};
use archmap_core::protocol::pit::{
    apply_update as apply_pit_update, compose_pit, find_pit, load_pits, next_pit_id,
    pit_file_path, Pit, PIT_LIFES, PIT_STATES,
};
use archmap_core::protocol::skeleton::{init_skeleton, is_initialized};
use archmap_core::protocol::sources::{
    load_sources, save_sources, validate_exclude, validate_relative, SourcesFile,
};
use archmap_core::protocol::specs::{
    apply_update as apply_spec_update, compose_spec, find_spec, load_specs, next_spec_id,
    spec_file_path, specs_dir, Spec,
};
use archmap_core::protocol::tasks::{
    apply_update, compose_task, find_task, load_tasks, next_task_id, task_file_path, Task, TRIS,
    STAGE_PENDING_REVIEW, STAGES,
};
use crate::inbox::{
    mtime_secs_of, now_epoch_secs, provider_for, rfc3339_secs, InboxInput, PitRef, TaskRef,
    Candidate, PIT_VERIFY_STALE_DAYS, TASK_STALL_DAYS,
};
use crate::report::{stale_docs, summarize_health, within_recent7, DOC_STALE_DAYS, DAY_SECS};
use crate::replay::build_replay;
use crate::checks::{
    derive_health, health_base_commit, run_check_command, validate_check_cmd, FeatureHealth,
    FeatureRef, HealthInput, RunOutcome, DEFAULT_TIMEOUT_SECS, MAX_TIMEOUT_SECS,
};
use archmap_core::protocol::checks::{
    append_entry, entries_for, read_entries, runs_of, CheckEntry, CheckRecord, WaiverRecord,
    WaiverSignature, CHECKS_FILE,
};
use archmap_core::protocol::history::{
    read_batches, read_snapshot, resolve_restore, snapshot_before as snap_before, HistoryError,
};
use archmap_core::freshness::git_changes_since;
use archmap_core::protocol::docsindex::{scan_docs, DocEntry};
use archmap_core::protocol::workspace::{
    find_workspace, list_workspaces, load_workspace, save_workspace, validate_workspace_name,
    validate_workspace_path, workspace_dir, workspace_path, WorkspaceFile, WorkspaceProject,
};
use archmap_core::protocol::{
    ProtocolError, ARCHMAP_DIR, EVENTS_FILE, FEATURES_FILE, LAYOUT_FILE, SOURCES_FILE,
};
use archmap_core::PROTOCOL_VERSION;
use archmap_core::scanner::{
    scan_project_cached_with_progress, EdgeTarget, ScanEdgeKind, ScanOutput, ScanResult,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::fixture;
use crate::state::{AppState, Mode, ScanProgress, Session};

pub const SERVICE: &str = "archmap";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// 已实装端点；路径命中但方法不符 → 405。
const ROUTES: &[(&str, &str)] = &[
    ("GET", "/api/health"),
    ("POST", "/api/project/open"),
    ("POST", "/api/project/init"),
    ("GET", "/api/graph"),
    ("POST", "/api/scan"),
    ("GET", "/api/scan/progress"),
    ("POST", "/api/feature/create"),
    ("POST", "/api/feature/update"),
    ("POST", "/api/feature/delete"),
    ("POST", "/api/features/flow"),
    ("GET", "/api/events"),
    ("GET", "/api/events/stream"),
    ("POST", "/api/events/progress"),
    ("GET", "/api/layout"),
    ("POST", "/api/layout/save"),
    ("POST", "/api/source/bind"),
    ("POST", "/api/reanchor/confirm"),
    ("GET", "/api/workspace/list"),
    ("POST", "/api/workspace/save"),
    ("POST", "/api/workspace/load"),
    ("POST", "/api/workspace/delete"),
    ("POST", "/api/dev/tool"),
    ("GET", "/api/tasks"),
    ("POST", "/api/task/create"),
    ("POST", "/api/task/update"),
    ("POST", "/api/task/delete"),
    ("GET", "/api/task/workorder"),
    ("POST", "/api/task/claim"),
    ("POST", "/api/task/submit"),
    ("GET", "/api/specs"),
    ("POST", "/api/spec/create"),
    ("POST", "/api/spec/update"),
    ("POST", "/api/spec/delete"),
    ("GET", "/api/docs"),
    ("GET", "/api/doc"),
    ("GET", "/api/pits"),
    ("POST", "/api/pit/create"),
    ("POST", "/api/pit/update"),
    ("POST", "/api/pit/delete"),
    ("GET", "/api/memory"),
    ("POST", "/api/memory/create"),
    ("POST", "/api/memory/update"),
    ("POST", "/api/memory/delete"),
    ("POST", "/api/memory/prefs"),
    ("GET", "/api/inbox"),
    ("POST", "/api/inbox/dismiss"),
    ("POST", "/api/inbox/submit"),
    ("GET", "/api/checks"),
    ("POST", "/api/checks/run"),
    ("POST", "/api/checks/waive"),
    ("POST", "/api/diff/affected"),
    ("GET", "/api/history"),
    ("GET", "/api/history/item"),
    ("POST", "/api/history/restore"),
    ("GET", "/api/replay"),
    ("GET", "/api/report"),
    ("GET", "/api/export/aegis"),
    ("GET", "/api/generate/seed"),
    ("GET", "/api/skill/status"),
    ("POST", "/api/skill/install"),
];

const LAYERS: &[&str] = &["feature", "code"];
const DETAILS: &[&str] = &["dir", "file"];
const NODE_KEY_PREFIXES: &[&str] = &["feature:", "file:", "dir:"];
const MAX_KEY_LEN: usize = 4096;
/// 功能字段（name/note/files 路径）的长度上限。
const MAX_TEXT_LEN: usize = 4096;

/// GET /api/generate/seed 文件树两条硬上限（0.1.0 主菜，F1）：目录深度与展示条目数，
/// 超限截断并在响应 `truncated` 如实标注——LLM 输入包按预算装配，大仓不为种子端点失控
///（全量计数仍如实回报，截断不瞒报）。
const SEED_TREE_MAX_DEPTH: usize = 6;
const SEED_TREE_MAX_ENTRIES: usize = 500;

/// POST /api/inbox/submit kind=generate 负载数组上限（0.1.0 主菜，防滥用）：
/// features[] / flowEdges[] / tasks[] 各自独立封顶，超限 → bad_param 零写入。
const GENERATE_MAX_FEATURES: usize = 64;
const GENERATE_MAX_FLOW_EDGES: usize = 128;
const GENERATE_MAX_TASKS: usize = 64;

/// 目标仓写操作在进程内串行：避免两个并发 init 同时通过「协议文件不存在」检查后双写，
/// 也避免两个 layout/save 读改写交错丢更新。
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Value,
}

impl Reply {
    pub fn ok(body: Value) -> Self {
        Self { status: 200, body }
    }

    pub fn error(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self {
            status,
            body: json!({ "error": { "code": code, "message": message.into() } }),
        }
    }

    fn bad_param(message: impl Into<String>) -> Self {
        Self::error(400, "bad_param", message)
    }

    fn protocol(e: ProtocolError) -> Self {
        match &e {
            ProtocolError::AlreadyInitialized { .. } => {
                Self::error(409, "already_initialized", e.to_string())
            }
            ProtocolError::Io { .. } => Self::error(500, "internal", e.to_string()),
            _ => Self::error(422, "protocol_error", e.to_string()),
        }
    }
}

pub fn route(state: &AppState, method: &str, target: &str, body: &[u8]) -> Reply {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let with_query = |f: fn(&AppState, &BTreeMap<String, String>) -> Reply| match parse_query(query)
    {
        Ok(q) => f(state, &q),
        Err(m) => Reply::bad_param(m),
    };
    match (method, path) {
        ("GET", "/api/health") => health(state),
        ("POST", "/api/project/open") => project_open(state, body),
        ("POST", "/api/project/init") => project_init(state, body),
        ("GET", "/api/graph") => with_query(graph),
        ("POST", "/api/scan") => scan(state, body),
        ("GET", "/api/scan/progress") => with_query(scan_progress),
        ("POST", "/api/feature/create") => feature_create(state, body),
        ("POST", "/api/feature/update") => feature_update(state, body),
        ("POST", "/api/feature/delete") => feature_delete(state, body),
        ("POST", "/api/features/flow") => features_flow(state, body),
        ("GET", "/api/events") => with_query(events),
        ("GET", "/api/events/stream") => event_stream_describe(state, target),
        ("POST", "/api/events/progress") => events_progress(state, body),
        ("GET", "/api/layout") => with_query(layout_get),
        ("POST", "/api/layout/save") => layout_save(state, body),
        ("POST", "/api/source/bind") => source_bind(state, body),
        ("POST", "/api/reanchor/confirm") => reanchor_confirm(state, body),
        ("GET", "/api/workspace/list") => with_query(workspace_list),
        ("POST", "/api/workspace/save") => workspace_save(state, body),
        ("POST", "/api/workspace/load") => workspace_load(state, body),
        ("POST", "/api/workspace/delete") => workspace_delete(state, body),
        ("POST", "/api/dev/tool") => dev_tool(state, body),
        ("GET", "/api/tasks") => with_query(tasks_list),
        ("POST", "/api/task/create") => task_create(state, body),
        ("POST", "/api/task/update") => task_update(state, body),
        ("POST", "/api/task/delete") => task_delete(state, body),
        ("GET", "/api/task/workorder") => with_query(task_workorder),
        ("POST", "/api/task/claim") => task_claim(state, body),
        ("POST", "/api/task/submit") => task_submit(state, body),
        ("GET", "/api/specs") => with_query(specs_list),
        ("POST", "/api/spec/create") => spec_create(state, body),
        ("POST", "/api/spec/update") => spec_update(state, body),
        ("POST", "/api/spec/delete") => spec_delete(state, body),
        ("GET", "/api/docs") => with_query(docs_list),
        ("GET", "/api/doc") => with_query(doc_read),
        ("GET", "/api/pits") => with_query(pits_list),
        ("POST", "/api/pit/create") => pit_create(state, body),
        ("POST", "/api/pit/update") => pit_update(state, body),
        ("POST", "/api/pit/delete") => pit_delete(state, body),
        ("GET", "/api/memory") => with_query(memory_list),
        ("POST", "/api/memory/create") => memory_create(state, body),
        ("POST", "/api/memory/update") => memory_update(state, body),
        ("POST", "/api/memory/delete") => memory_delete(state, body),
        ("POST", "/api/memory/prefs") => memory_prefs(state, body),
        ("GET", "/api/inbox") => with_query(inbox_get),
        ("POST", "/api/inbox/dismiss") => inbox_dismiss(state, body),
        ("POST", "/api/inbox/submit") => inbox_submit(state, body),
        ("GET", "/api/checks") => with_query(checks_get),
        ("POST", "/api/checks/run") => checks_run(state, body),
        ("POST", "/api/checks/waive") => checks_waive(state, body),
        ("POST", "/api/diff/affected") => diff_affected(state, body),
        ("GET", "/api/history") => with_query(history_get),
        ("GET", "/api/history/item") => with_query(history_item),
        ("POST", "/api/history/restore") => history_restore(state, body),
        ("GET", "/api/replay") => with_query(replay_get),
        ("GET", "/api/report") => with_query(report_get),
        ("GET", "/api/export/aegis") => with_query(export_aegis),
        ("GET", "/api/generate/seed") => with_query(generate_seed),
        ("GET", "/api/skill/status") => skill_status(state),
        ("POST", "/api/skill/install") => skill_install(state, body),
        _ if ROUTES.iter().any(|(_, p)| *p == path) => {
            Reply::error(405, "method_not_allowed", format!("{path} 不支持 {method}"))
        }
        _ => Reply::error(404, "not_found", format!("未知路径：{path}")),
    }
}

fn health(state: &AppState) -> Reply {
    let projects: Vec<String> = state.sessions().keys().cloned().collect();
    Reply::ok(json!({
        "ok": true,
        "service": SERVICE,
        "version": VERSION,
        "data_dir": path_string(&state.home),
        "projects": projects,
    }))
}

#[derive(Debug, Deserialize)]
struct ProjectRequest {
    path: Option<String>,
    exclude: Option<Vec<String>>,
}

fn project_open(state: &AppState, body: &[u8]) -> Reply {
    let req: ProjectRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(raw) = req.path.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 path");
    };
    let root = match normalize_project_path(&raw) {
        Ok(p) => p,
        Err(m) => return Reply::bad_param(m),
    };
    let requested = req.exclude.unwrap_or_default();
    if let Err(m) = validate_exclude(&requested) {
        return Reply::bad_param(m);
    }
    let (mode, exclude) = if is_initialized(&root) {
        // 有 .archmap/：exclude 以 sources.json 为准，请求里的 exclude 忽略。open 只读不写。
        let dir = root.join(ARCHMAP_DIR);
        if let Err(e) = load_features(&dir.join(FEATURES_FILE)) {
            return Reply::protocol(e);
        }
        let exclude = match load_sources(&dir.join(SOURCES_FILE)) {
            Ok(s) => s.exclude,
            Err(e) if e.is_not_found() => Vec::new(),
            Err(e) => return Reply::protocol(e),
        };
        (Mode::Initialized, exclude)
    } else {
        (Mode::Readonly, requested)
    };
    let key = path_string(&root);
    // K8 保鲜：open 时读一次 HEAD（只读 git rev-parse；非 git 仓为 null）。
    let head = git_head(&root);
    state.sessions().insert(
        key.clone(),
        Session {
            root,
            mode,
            exclude: exclude.clone(),
            scan: None,
            head: head.clone(),
        },
    );
    Reply::ok(json!({
        "project": key,
        "mode": mode.as_str(),
        "exclude": exclude,
        "head": head,
        "dirty": false,
    }))
}

/// 显式写操作：建 `.archmap/` 骨架。exclude 取请求值；缺省取该项目只读会话的 exclude（落进 sources.json）。
fn project_init(state: &AppState, body: &[u8]) -> Reply {
    let req: ProjectRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(raw) = req.path.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 path");
    };
    if !Path::new(raw.trim()).is_absolute() {
        return Reply::bad_param(format!("path 必须是绝对路径：{raw}"));
    }
    let root = match normalize_project_path(&raw) {
        Ok(p) => p,
        Err(m) => return Reply::error(404, "path_not_found", m),
    };
    if let Err(reply) = write_guard(state, &root) {
        return reply;
    }
    let key = path_string(&root);
    let exclude = match req.exclude {
        Some(list) => list,
        None => state
            .sessions()
            .get(&key)
            .map(|s| s.exclude.clone())
            .unwrap_or_default(),
    };
    if let Err(m) = validate_exclude(&exclude) {
        return Reply::bad_param(m);
    }
    let created = {
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        match init_skeleton(&root, &exclude) {
            Ok(c) => c,
            Err(e) => return Reply::protocol(e),
        }
    };
    state.sessions().insert(
        key.clone(),
        Session {
            head: git_head(&root),
            root,
            mode: Mode::Initialized,
            exclude,
            scan: None,
        },
    );
    Reply::ok(json!({ "project": key, "created": created }))
}

/// 会话扫描结果：有缓存直接用；没有则惰性首扫（结果写回会话；do_scan 只写引擎自己的
/// 缓存目录，从不写目标仓）。返回（扫描结果，本请求应报告的 head：惰性扫时以本轮为准）。
/// graph 的 code 层与 dev 工具（get_state/get_nodes）共用，保证两条路径看到同一份图。
fn ensure_scan(state: &AppState, session: &Session) -> (ScanResult, Option<String>) {
    if let Some(s) = &session.scan {
        return (s.clone(), session.head.clone());
    }
    let outcome = do_scan(state, session, false);
    let head = outcome.head.clone();
    state.sessions().insert(
        path_string(&session.root),
        Session { scan: Some(outcome.output.result.clone()), head: head.clone(), ..session.clone() },
    );
    (outcome.output.result, head)
}

fn graph(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let layers = match parse_choice(q.get("layers"), LAYERS, "layers") {
        Ok(v) => v,
        Err(m) => return Reply::bad_param(m),
    };
    let detail = match parse_choice(q.get("detail"), DETAILS, "detail") {
        Ok(v) => v,
        Err(m) => return Reply::bad_param(m),
    };
    if project == fixture::DEMO_PROJECT {
        return Reply::ok(fixture::demo_graph(&layers, &detail));
    }
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    // feature 层每次从 features.json 读（文件协议是唯一数据源，用户手改也能即时反映）。
    let mut features_file = match session.mode {
        Mode::Readonly => FeaturesFile::default(),
        Mode::Initialized => {
            match load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
                Ok(f) => f,
                Err(e) if e.is_not_found() => FeaturesFile::default(),
                Err(e) => return Reply::protocol(e),
            }
        }
    };
    let mut features = std::mem::take(&mut features_file.features);
    // code 层：会话里有缓存就用缓存；没有则惰性首扫（K4；只读目标仓）。
    // K8：惰性扫走 do_scan（磁盘缓存增量 + HEAD 区间 rename 检测）——检测只读 git、
    // 只写引擎自己的缓存目录，不写目标仓。
    let mut timings = zero_timings();
    let mut scan_result: Option<ScanResult> = None;
    // head：open 时读的会话值；惰性扫（本请求首次扫描）时以本轮结果为准。
    let mut head = session.head.clone();
    if layers.iter().any(|l| l == "code") {
        let (scan, h) = ensure_scan(state, &session);
        head = h;
        timings = serde_json::to_value(scan.timings).unwrap_or_else(|_| zero_timings());
        scan_result = Some(scan);
    }
    // K8 保鲜视图（契约 §4 graph meta）：失效 ≤30% 视图自动跟随（内存套映射，磁盘不动），
    // >30% 不跟随、报 reanchor。判定需要 live 集（会话扫描）；没有扫描（如 layers=feature
    // 且从未扫过）时不判定，原样输出磁盘引用。
    let mut view = ViewState { reanchor: false, ratio: 0.0, mappings: Vec::new(), follow: Vec::new() };
    if let Some(scan) = &scan_result {
        view = view_state(&reference_set(&session), &live_file_set(scan), &pending_of(state, &session));
        for f in &mut features {
            apply_to_files(&mut f.files, &view.follow);
        }
    }
    let (mut nodes, mut edges, mounts) = feature_layer(&features);
    if let Some(scan) = &scan_result {
        let (code_nodes, code_edges) = code_layer(scan, &detail);
        nodes.extend(code_nodes);
        edges.extend(code_edges);
    }
    // 节点按 key 去重（feature 层的 file 节点可能与 code 层重合）并保序输出。
    let mut seen = BTreeSet::new();
    nodes.retain(|n| seen.insert(n["key"].as_str().unwrap_or("").to_string()));
    let mut seen_e = BTreeSet::new();
    edges.retain(|e| {
        seen_e.insert((e["from"].as_str().unwrap_or("").to_string(), e["to"].as_str().unwrap_or("").to_string()))
    });
    // 功能流程边派生视图（0.1.0 主菜 F1）：features.json 的 flowEdges[] 原样透出 +
    // 失联标注——from/to 指向的功能 id 已不存在（写侧校验后 feature 又被删除）时
    // 带 `missing` 键（["from"]/["to"]/两者）。同 covers 读侧容忍先例：不崩、不改写
    // 用户数据，派生视图如实标注；无边 = 空数组（不是缺键不是 null）。
    let feature_ids: BTreeSet<&str> = features.iter().map(|f| f.id.as_str()).collect();
    let flow_edges_view: Vec<Value> = features_file
        .flow_edges_or_empty()
        .iter()
        .map(|e| {
            let mut v = serde_json::to_value(e).unwrap_or_else(|_| json!({}));
            let missing: Vec<&str> = [
                (!feature_ids.contains(e.from.as_str())).then_some("from"),
                (!feature_ids.contains(e.to.as_str())).then_some("to"),
            ]
            .into_iter()
            .flatten()
            .collect();
            if !missing.is_empty() {
                v["missing"] = json!(missing);
            }
            v
        })
        .collect();
    Reply::ok(json!({
        "project": path_string(&session.root),
        "layers": layers,
        "detail": detail,
        "features": features,
        "flowEdges": flow_edges_view,
        "nodes": nodes,
        "edges": edges,
        "mounts": mounts,
        "head": head,
        "dirty": false,
        "uncommitted": git_status_count(&session.root),
        "reanchor": view.reanchor,
        "reanchor_ratio": view.ratio,
        "reanchor_mappings": view.mappings.iter()
            .map(|p| json!({ "from": p.from, "to": p.to })).collect::<Vec<_>>(),
        "timings": timings,
    }))
}

/// code 层（K4）：目录/文件/模块节点 + import/inject 边。
/// `detail` 过滤语义（契约 §4 graph）：含 `file` → 文件 + 模块节点 + 全部边；
/// 含 `dir` → 目录节点（目录与文件的从属关系由 key 的路径前缀表达，不建包含边）。
fn code_layer(scan: &ScanResult, detail: &[String]) -> (Vec<Value>, Vec<Value>) {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    if detail.iter().any(|d| d == "dir") {
        for d in &scan.dirs {
            let label = d.rsplit('/').next().unwrap_or(d);
            nodes.push(json!({ "key": format!("dir:{d}"), "kind": "dir", "label": label }));
        }
    }
    if detail.iter().any(|d| d == "file") {
        for f in &scan.files {
            let label = f.rsplit('/').next().unwrap_or(f);
            nodes.push(json!({ "key": format!("file:{f}"), "kind": "file", "label": label }));
        }
        for m in &scan.modules {
            nodes.push(json!({ "key": format!("module:{m}"), "kind": "module", "label": m }));
        }
        for e in &scan.edges {
            let to = match &e.to {
                EdgeTarget::File(rel) => format!("file:{rel}"),
                EdgeTarget::Module(spec) => format!("module:{spec}"),
            };
            let kind = match e.kind {
                ScanEdgeKind::Import => "import",
                ScanEdgeKind::Inject => "inject",
                ScanEdgeKind::Mod => "mod",
            };
            // K5：mod 边携带 #[cfg] 谓词原文（可选字段；非 mod 边不带该键）。
            let cfg = e.cfg.as_ref().map(|c| json!(c));
            let mut edge = json!({
                "from": format!("file:{}", e.from),
                "to": to,
                "kind": kind,
            });
            if let Some(c) = cfg {
                edge["cfg"] = c;
            }
            edges.push(edge);
        }
    }
    (nodes, edges)
}

#[derive(Debug, Deserialize)]
struct ScanRequest {
    project: Option<String>,
    mode: Option<String>,
}

/// ---- K8：保鲜与增量 ----

/// 一次扫描的全部保鲜产出（`do_scan` 返回；scan 端点与 graph 惰性扫共用）。
#[derive(Debug)]
struct ScanOutcome {
    output: ScanOutput,
    /// 本轮扫描时的 git HEAD（非 git 仓为 None）。
    head: Option<String>,
    /// 本轮区间检测到的改名映射（HEAD 相对上次扫描变化时才有）。
    renames: Vec<Rename>,
    /// 本轮判定是否处于重锚态（失效 >30%：视图不跟随、等确认）。
    reanchor: bool,
    /// 写入缓存的 pending 映射（graph meta 与 confirm 的数据源；应用后清除）。
    pending: Vec<RenamePair>,
}

/// 扫描 + 保鲜主流程（K8；scan 端点与 graph 惰性首扫共用）。
/// - 走项目磁盘缓存（mtime/hash 增量；`full=true` 强制重解析全部但仍刷新缓存文件表）。
/// - HEAD 相对缓存里的上次扫描变化时做区间 `git diff --name-status -M` 检测；映射并入
///   缓存 pending（链式改写旧未确认映射，见 `merge_pending`），再按磁盘引用集修剪——
///   没有任何引用指向 from 的映射无意义，不滞留。**从不写目标仓**（写仓纪律 §3）：
///   只读 git、只写引擎自己的缓存目录；features.json/layout.json 的改写唯一路径是
///   `POST /api/reanchor/confirm`。
fn do_scan(state: &AppState, session: &Session, full: bool) -> ScanOutcome {
    let dir = project_cache_dir(&session.root, &state.cache_home);
    let cache = load_cache(&dir);
    // 扫描进度（P8 桌面批）：扫描期间逐文件刷新进度表，结束翻 scanning=false 保留终值。
    // 进度表与会话表分锁，扫描中并发的 GET /api/scan/progress 不被会话锁挡住。
    let progress_key = path_string(&session.root);
    state
        .scan_progress()
        .insert(progress_key.clone(), ScanProgress { scanning: true, seen: 0, total: 0 });
    let output = scan_project_cached_with_progress(
        &session.root,
        &session.exclude,
        cache.as_ref().map(|c| &c.files),
        !full,
        &|seen, total| {
            state
                .scan_progress()
                .insert(progress_key.clone(), ScanProgress { scanning: true, seen, total });
        },
    );
    {
        let mut prog = state.scan_progress();
        match prog.get_mut(&progress_key) {
            Some(p) => p.scanning = false,
            None => {
                prog.insert(progress_key.clone(), ScanProgress::default());
            }
        }
    }
    let head = git_head(&session.root);
    let mut renames = Vec::new();
    let prev_head = cache.as_ref().and_then(|c| c.head.clone());
    if let (Some(old), Some(new)) = (&prev_head, &head) {
        if old != new {
            renames = git_renames(&session.root, old, new);
        }
    }
    let refs = reference_set(session);
    let live = live_file_set(&output.result);
    let old_pending = cache.as_ref().map(|c| c.pending.clone()).unwrap_or_default();
    let mut pending = merge_pending(&old_pending, &renames);
    // 修剪：只保留仍有磁盘引用需要它的映射（引用已跟随/从未存在 → 无意义）。
    pending.retain(|p| refs.contains(&p.from));
    let view = view_state(&refs, &live, &pending);
    save_cache(
        &dir,
        &CacheData {
            version: archmap_core::cache::CACHE_VERSION,
            head: head.clone(),
            pending: pending.clone(),
            files: output.cache_files.clone(),
        },
    );
    ScanOutcome { output, head, renames, reanchor: view.reanchor, pending }
}

/// 磁盘原始引用集：features.json 各 files[] ∪ layout.json 的 `file:` key 路径。
/// 只读项目（无 .archmap/）没有引用 → 空集，保鲜判定恒不触发。
fn reference_set(session: &Session) -> BTreeSet<String> {
    let mut refs: BTreeSet<String> = BTreeSet::new();
    if session.mode == Mode::Initialized {
        if let Ok(f) = load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
            refs.extend(f.features.into_iter().flat_map(|x| x.files));
        }
        if let Ok(l) = load_layout(&session.root.join(ARCHMAP_DIR).join(LAYOUT_FILE)) {
            refs.extend(
                l.positions.keys().filter_map(|k| k.strip_prefix("file:").map(String::from)),
            );
        }
    }
    refs
}

fn live_file_set(scan: &ScanResult) -> BTreeSet<String> {
    scan.files.iter().cloned().collect()
}

/// 缓存里的未确认改名映射（缺失/损坏 → 空）。
fn pending_of(state: &AppState, session: &Session) -> Vec<RenamePair> {
    load_cache(&project_cache_dir(&session.root, &state.cache_home))
        .map(|c| c.pending)
        .unwrap_or_default()
}

/// 显式扫描（K4 起；K8 增量与保鲜）。
/// full 全量重解析；incremental 走 mtime/hash 磁盘缓存（无缓存自然全量）。
/// HEAD 变化时做区间 rename 检测，结果只报告（changes.renamed）并记入缓存 pending；
/// 视图跟随在 graph / layout?merge=1 的内存里发生，协议文件的改写一律等
/// reanchor/confirm。**从不写目标仓**（写仓纪律 §3）：扫描态只写引擎自己的缓存目录
/// （ARCHMAP_CACHE_HOME）。
fn scan(state: &AppState, body: &[u8]) -> Reply {
    let req: ScanRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let mode = req.mode.as_deref().unwrap_or("full");
    if mode != "full" && mode != "incremental" {
        return Reply::bad_param(format!("mode 取值非法：{mode}（可选 full,incremental）"));
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let outcome = do_scan(state, &session, mode == "full");
    let result = &outcome.output.result;
    let key = path_string(&session.root);
    // changes 相对会话内上次快照（K4 内存级 diff）；renamed 报本轮区间检测映射（K8）。
    let prev: BTreeSet<String> = session
        .scan
        .as_ref()
        .map(|s| s.files.iter().cloned().collect())
        .unwrap_or_default();
    let current: BTreeSet<String> = result.files.iter().cloned().collect();
    let added: Vec<String> = current.difference(&prev).cloned().collect();
    let removed: Vec<String> = prev.difference(&current).cloned().collect();
    let timings = serde_json::to_value(result.timings).unwrap_or_else(|_| zero_timings());
    let stats = serde_json::to_value(result.stats).unwrap_or(Value::Null);
    let cache_stats: Value =
        serde_json::to_value(outcome.output.cache_stats).unwrap_or(Value::Null);
    state.sessions().insert(
        key.clone(),
        Session { scan: Some(result.clone()), head: outcome.head.clone(), ..session },
    );
    Reply::ok(json!({
        "project": key,
        "mode": mode,
        "head": outcome.head,
        "reanchor": outcome.reanchor,
        "pending": outcome.pending.iter()
            .map(|p| json!({ "from": p.from, "to": p.to })).collect::<Vec<_>>(),
        "timings": timings,
        "cache": cache_stats,
        "changes": {
            "added": added,
            "removed": removed,
            "renamed": outcome.renames.iter().map(|r| json!({ "from": r.from, "to": r.to })).collect::<Vec<_>>(),
        },
        "stats": stats,
    }))
}

/// 扫描进度（P8 桌面批，只读零写入）：`GET /api/scan/progress?project=`。
/// 项目未打开 → 404 project_not_open；已打开未扫过 → 全 0（scanning=false）；
/// 扫描中 → 逐文件现值；扫描结束保留终值（seen/total = 末次回调）。
fn scan_progress(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let p = state
        .scan_progress()
        .get(&path_string(&session.root))
        .copied()
        .unwrap_or_default();
    Reply::ok(json!({
        "project": path_string(&session.root),
        "scanning": p.scanning,
        "seen": p.seen,
        "total": p.total,
    }))
}

/// feature 节点 + 其声明文件的 file 节点 + mount 边；mounts = 每功能挂载的不同文件数。
fn feature_layer(features: &[Feature]) -> (Vec<Value>, Vec<Value>, Map<String, Value>) {
    let mut nodes = Vec::new();
    let mut file_nodes = Vec::new();
    let mut edges = Vec::new();
    let mut mounts = Map::new();
    let mut file_keys = BTreeSet::new();
    for f in features {
        let fkey = format!("feature:{}", f.id);
        nodes.push(json!({ "key": fkey, "kind": "feature", "label": f.name }));
        let mut seen = BTreeSet::new();
        for file in &f.files {
            if !seen.insert(file.as_str()) {
                continue;
            }
            let key = format!("file:{file}");
            if file_keys.insert(key.clone()) {
                let label = file.rsplit('/').next().unwrap_or(file);
                file_nodes.push(json!({ "key": key, "kind": "file", "label": label }));
            }
            edges.push(json!({ "from": fkey, "to": key, "kind": "mount" }));
        }
        mounts.insert(f.id.clone(), json!(seen.len()));
    }
    nodes.extend(file_nodes);
    (nodes, edges, mounts)
}

// ---- K6：功能映射写端点（feature create / update / delete）----

/// 写白名单守卫（`ARCHMAP_WRITE_ALLOWLIST`）：设置了名单而目标项目不在其中时，
/// 显式写操作一律 403 `write_forbidden`、零写入（写仓纪律的引擎侧闸门，契约 §3）。
/// 比对双方都过 canonicalize（大小写/分隔符归一；名单项不存在时按原文比较）。
fn write_guard(state: &AppState, root: &Path) -> Result<(), Reply> {
    let Some(list) = &state.write_allowlist else {
        return Ok(());
    };
    let hit = list.iter().any(|allowed| same_project_root(Path::new(allowed), root));
    if hit {
        Ok(())
    } else {
        Err(Reply::error(
            403,
            "write_forbidden",
            format!(
                "目标项目不在写白名单（ARCHMAP_WRITE_ALLOWLIST）内：{}",
                path_string(root)
            ),
        ))
    }
}

fn same_project_root(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        std::fs::canonicalize(p)
            .map(|c| strip_verbatim_prefix(c))
            .unwrap_or_else(|_| p.to_path_buf())
    };
    norm(a) == norm(b)
}

/// 持 WRITE_LOCK 期间调用：项目尚未初始化时惰性建骨架（exclude 取会话值），
/// 会话升级为 initialized。返回是否本次建了骨架。
fn ensure_initialized(state: &AppState, session: &Session) -> Result<bool, Reply> {
    if is_initialized(&session.root) {
        return Ok(false);
    }
    if let Err(e) = init_skeleton(&session.root, &session.exclude) {
        return Err(Reply::protocol(e));
    }
    state.sessions().insert(
        path_string(&session.root),
        Session {
            mode: Mode::Initialized,
            ..session.clone()
        },
    );
    Ok(true)
}

/// 事件缺省署名（0.1.1 铺垫·事件归因）：写端点请求体的可选 `actor` 未给或空白时落此值
/// ——不带 actor 的旧客户端写入的事件与此前逐字节同形（零破坏）。
const ACTOR_DEFAULT: &str = "你";

/// actor 归一（0.1.1 铺垫·事件归因，所有追加事件的写端点共用）：可选参数，trim；
/// 缺省或空白 → 「你」（[`ACTOR_DEFAULT`]）；超长 → bad_param（与 note/owner 同上限口径）。
/// 引擎不认证——调用方自报、如实记录（与收件箱 `by`、体检签字 `by` 同款纪律）。
/// 任何写盘之前归一，校验失败零写入零入史。
fn normalize_actor(raw: Option<String>) -> Result<String, Reply> {
    match normalize_optional_text(raw, "actor")? {
        None => Ok(ACTOR_DEFAULT.to_string()),
        Some(a) => Ok(a),
    }
}

/// 追加 feature 事件（events.jsonl 只追加，契约 §4）。`actor` = 调用方自报署名（缺省「你」）。
/// features.json 已写回后事件失败按错误返回（如实暴露，不回滚数据）。
fn append_feature_event(root: &Path, sum: &str, feature_id: &str, actor: &str) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("feature".to_string(), Value::from(feature_id));
    let event = Event::new(EventKind::Feature, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 新功能 id：现有 `F<n>` 形态 id 的最大 n + 1（无则 F1）。单调递增不复活已删除的 id
/// （events.jsonl 只追加，复活 id 会让历史与 layout 残留坐标歧义）。
fn next_feature_id(file: &FeaturesFile) -> String {
    let max = file
        .features
        .iter()
        .filter_map(|f| f.id.strip_prefix('F').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("F{}", max + 1)
}

/// name：trim 后必填非空，长度上限 MAX_TEXT_LEN。
fn normalize_name(raw: Option<String>) -> Result<String, Reply> {
    let Some(raw) = raw else {
        return Err(Reply::bad_param("缺少 name"));
    };
    let name = raw.trim().to_string();
    if name.is_empty() {
        return Err(Reply::bad_param("name 不能为空"));
    }
    if name.len() > MAX_TEXT_LEN {
        return Err(Reply::bad_param(format!("name 超过 {MAX_TEXT_LEN} 字符")));
    }
    Ok(name)
}

/// note：trim；空白视为没有备注（不落盘该键）。
fn normalize_note(raw: Option<String>) -> Option<String> {
    let note = raw?.trim().to_string();
    (!note.is_empty()).then_some(note)
}

/// owner（M2 第 10 轮 D15）：trim；空白视为无主（不落盘该键）。语义与 note 归一同款。
fn normalize_owner(raw: Option<String>) -> Option<String> {
    let owner = raw?.trim().to_string();
    (!owner.is_empty()).then_some(owner)
}

/// files：仓内相对路径，POSIX 风格 `/`；禁绝对路径、盘符、`..`/`.` 段、反斜杠与空段；
/// 长度上限 MAX_TEXT_LEN；去重保序（features.json 是确定性的唯一数据源）。
fn normalize_files(raw: Option<Vec<String>>) -> Result<Vec<String>, Reply> {
    let Some(files) = raw else {
        return Err(Reply::bad_param("缺少 files"));
    };
    let mut out: Vec<String> = Vec::new();
    for f in files {
        let f = f.trim().to_string();
        if f.is_empty() {
            return Err(Reply::bad_param("files 含空路径"));
        }
        if f.len() > MAX_TEXT_LEN {
            return Err(Reply::bad_param(format!("files 路径超过 {MAX_TEXT_LEN} 字符：{f}")));
        }
        if f.contains('\\') || f.contains(':') || Path::new(&f).is_absolute() {
            return Err(Reply::bad_param(format!(
                "files 路径必须是 POSIX 风格的仓内相对路径：{f}"
            )));
        }
        for seg in f.split('/') {
            if seg.is_empty() {
                return Err(Reply::bad_param(format!("files 路径含空段（禁止 // 与尾 /）：{f}")));
            }
            if seg == ".." || seg == "." {
                return Err(Reply::bad_param(format!("files 路径不允许 .. 或 . 段：{f}")));
            }
        }
        if !out.contains(&f) {
            out.push(f);
        }
    }
    Ok(out)
}

/// 读写 features.json 的公共入口：损坏/版本不符 → protocol_error；缺失视为空文件（用户删了就重建空表）。
fn load_features_or_default(path: &Path) -> Result<FeaturesFile, Reply> {
    match load_features(path) {
        Ok(f) => Ok(f),
        Err(e) if e.is_not_found() => Ok(FeaturesFile::default()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

#[derive(Debug, Deserialize)]
struct FeatureCreateRequest {
    project: Option<String>,
    name: Option<String>,
    note: Option<String>,
    files: Option<Vec<String>>,
    /// 体检命令（M2 第 5 轮 D16）：可选；写入前过安全校验（禁 shell 组合形态）。
    check: Option<String>,
    /// 归属人（M2 第 10 轮 D15）：可选；trim，空白视为无主（不落盘该键）。
    owner: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」，旧客户端零影响。
    actor: Option<String>,
}

/// check 字段归一（create 与 update 共用）：trim；空白视为不配置（不落该键）；
/// 含 shell 组合元字符 → bad_param（零写入）。
fn normalize_check(raw: Option<String>) -> Result<Option<String>, Reply> {
    let Some(raw) = raw else { return Ok(None) };
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    validate_check_cmd(&trimmed)
        .map(Some)
        .map_err(|m| Reply::bad_param(format!("check 字段不合法：{m}")))
}

/// 显式写操作：新建功能写回 features.json 并追加 feature 事件（契约 §4）。
/// 项目尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值，同 layout/save）。
fn feature_create(state: &AppState, body: &[u8]) -> Reply {
    let req: FeatureCreateRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let name = match normalize_name(req.name) {
        Ok(n) => n,
        Err(reply) => return reply,
    };
    let note = normalize_note(req.note);
    let files = match normalize_files(req.files) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let check = match normalize_check(req.check) {
        Ok(c) => c,
        Err(reply) => return reply,
    };
    let owner = normalize_owner(req.owner);
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // 写前快照（D17）：在惰性建骨架**之前**——首建时 features.json 不存在，无批次可建。
    let features_path = session.root.join(ARCHMAP_DIR).join(FEATURES_FILE);
    if let Err(reply) = snapshot_before(&session.root, "feature/create", &[features_path]) {
        return reply;
    }
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let path = session.root.join(ARCHMAP_DIR).join(FEATURES_FILE);
    let mut file = match load_features_or_default(&path) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let id = next_feature_id(&file);
    let sum = format!("创建功能「{name}」挂 {} 文件", files.len());
    file.features.push(Feature { id: id.clone(), name, note, files, check, owner, acceptance: None });
    if let Err(e) = save_features(&path, &file) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_feature_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "id": id, "initialized": initialized }))
}

/// 三态反序列化：字段缺省 → None（不动）；JSON null → Some(None)（清除）；值 → Some(Some(s))。
/// serde 派生的 `Option<Option<T>>` 会把 null 也归一到外层 None，须手工区分。
fn double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

/// 三态反序列化（列表版，M3 R1a）：字段缺省 → None（不动）；JSON null → Some(None)（清除）；
/// 数组 → Some(Some(数组))。
fn double_option_list<'de, D>(deserializer: D) -> Result<Option<Option<Vec<String>>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<Vec<String>>::deserialize(deserializer).map(Some)
}

/// 验收条目三态反序列化（M3 R1a D32）：字段缺省 → None（不动）；null → Some(None)（清除）；
/// 数组 → Some(Some(条目))。
fn double_option_acceptance<'de, D>(
    deserializer: D,
) -> Result<Option<Option<Vec<AcceptanceInput>>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<Vec<AcceptanceInput>>::deserialize(deserializer).map(Some)
}

/// feature/update `acceptance` 数组里的单条输入（M3 R1a D32）：`id` 可省（引擎编
/// `A<n>` 单调递增）、`text`/`source` 必填、`check` 可选（空白 = 人工验收条目）、
/// `level` 可选（0.1.0 主菜 P7 验收两级制：scenario | unit，空白 = 缺省 unit 不落键）。
#[derive(Debug, Deserialize)]
struct AcceptanceInput {
    id: Option<String>,
    text: Option<String>,
    source: Option<String>,
    check: Option<String>,
    level: Option<String>,
}

/// source 格式校验（D32 修订条款，写端点专用）：非空、恰含一个 `#`、分隔符前后两段
/// 各自非空，任一违反 → bad_param。**不校验磁盘存在**——引用可先于目标文件建立，
/// 失联在呈现面如实标注（读侧容忍手编值）。
fn validate_source_format(source: &str) -> Result<(), Reply> {
    let parts: Vec<&str> = source.split('#').collect();
    if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
        return Err(Reply::bad_param(format!(
            "acceptance source 格式非法（应为 <路径>#<锚点>，恰一个 # 且两段各自非空）：{source}"
        )));
    }
    Ok(())
}

/// 新验收条目 id：功能现有条目与本批次已用 id 里 `A<n>` 形态的最大 n + 1（无则 A1）。
/// 单调递增不复活已删除的 id（同 next_feature_id 纪律：历史与 checks.jsonl 记录里的
/// 条目引用不因编号复活而歧义）；人可改、引擎只保证唯一（D32）。
fn next_acceptance_id(feature: &Feature, extra: &BTreeSet<String>) -> String {
    let max = feature
        .acceptance
        .iter()
        .flatten()
        .map(|a| a.id.as_str())
        .chain(extra.iter().map(String::as_str))
        .filter_map(|id| id.strip_prefix('A').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("A{}", max + 1)
}

/// acceptance `level` 归一（0.1.0 主菜，P7 验收两级制，写侧）：缺省/空白 = None
///（落盘不落该键，读侧按 unit 兜底）；给出但不是 `scenario`/`unit` → bad_param
///（同 stage/tri 枚举白名单先例）。纯分类标签：checks/run·waive 语义不变。
fn normalize_acceptance_level(raw: Option<String>) -> Result<Option<String>, Reply> {
    const LEVELS: &[&str] = &["scenario", "unit"];
    let Some(raw) = raw else { return Ok(None) };
    let s = raw.trim().to_string();
    if s.is_empty() {
        return Ok(None);
    }
    if !LEVELS.contains(&s.as_str()) {
        return Err(Reply::bad_param(format!(
            "acceptance level 必须是 {} 之一：{s}",
            LEVELS.join(" / ")
        )));
    }
    Ok(Some(s))
}

/// acceptance 数组整体归一（feature/update 写侧，D32）：text 必填非空；source 必填 +
/// 格式校验（[`validate_source_format`]）；check 同 features[].check 归一（空白 = 人工
/// 验收条目、非法 → bad_param）；level 可选两级标签（0.1.0 主菜，非法 → bad_param）；
/// id 可省（引擎编 `A<n>`）或自带（trim 后非空、本批次内唯一）。整体替换语义：返回的
/// 数组就是落盘后的全部条目。
fn normalize_acceptance(raw: &[AcceptanceInput], feature: &Feature) -> Result<Vec<Acceptance>, Reply> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut out: Vec<Acceptance> = Vec::new();
    for item in raw {
        let text = item.text.as_deref().map(str::trim).unwrap_or_default().to_string();
        if text.is_empty() {
            return Err(Reply::bad_param("acceptance 条目缺少 text（验收断言正文）"));
        }
        if text.len() > MAX_TEXT_LEN {
            return Err(Reply::bad_param(format!("acceptance text 超过 {MAX_TEXT_LEN} 字符")));
        }
        let source = item.source.as_deref().map(str::trim).unwrap_or_default().to_string();
        if source.is_empty() {
            return Err(Reply::bad_param("acceptance 条目缺少 source（需求原文位置）"));
        }
        if source.len() > MAX_TEXT_LEN {
            return Err(Reply::bad_param(format!("acceptance source 超过 {MAX_TEXT_LEN} 字符")));
        }
        validate_source_format(&source)?;
        let check = normalize_check(item.check.clone())?;
        let level = normalize_acceptance_level(item.level.clone())?;
        let id = match item.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => {
                if id.len() > 128 {
                    return Err(Reply::bad_param(format!("acceptance id 超过 128 字符：{id}")));
                }
                if !seen.insert(id.to_string()) {
                    return Err(Reply::bad_param(format!("acceptance id 本批次重复：{id}")));
                }
                id.to_string()
            }
            None => {
                let id = next_acceptance_id(feature, &seen);
                seen.insert(id.clone());
                id
            }
        };
        out.push(Acceptance { id, text, source, check, level });
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
struct FeatureUpdateRequest {
    project: Option<String>,
    id: Option<String>,
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    note: Option<Option<String>>,
    files: Option<Vec<String>>,
    /// 体检命令三态（M2 第 5 轮 D16）：缺省不动 / null 或空白清除 / 字符串设置（过安全校验）。
    #[serde(default, deserialize_with = "double_option")]
    check: Option<Option<String>>,
    /// 归属人三态（M2 第 10 轮 D15）：缺省不动 / null 或空白清除（回无主）/ 字符串设置（trim）。
    #[serde(default, deserialize_with = "double_option")]
    owner: Option<Option<String>>,
    /// 验收条目三态（M3 R1a D32）：缺省不动 / null 清除（该键从文件消失）/ 数组整体替换
    /// （id 可省由引擎编 `A<n>`；text/source 必填、source 过格式校验、check 过安全校验）。
    #[serde(default, deserialize_with = "double_option_acceptance")]
    acceptance: Option<Option<Vec<AcceptanceInput>>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。不算可更新字段。
    actor: Option<String>,
}

/// 显式写操作：按 id 更新功能的 name/note/files/check/owner/acceptance 写回 features.json
/// 并追加 feature 事件。项目未初始化 ⇒ 功能必然不存在 ⇒ 直接 feature_not_found，不建骨架。
/// acceptance 三态（M3 R1a D32）：缺省不动 / null 清除 / 数组整体替换——归一在功能定位
/// 之后、写前快照之前（条目 id 生成要看现有条目；校验失败零写入零入史）。
fn feature_update(state: &AppState, body: &[u8]) -> Reply {
    let req: FeatureUpdateRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    if req.name.is_none() && req.note.is_none() && req.files.is_none() && req.check.is_none() && req.owner.is_none() && req.acceptance.is_none() {
        return Reply::bad_param("至少提供一个可更新字段（name/note/files/check/owner/acceptance）");
    }
    let name = match req.name {
        Some(n) => match normalize_name(Some(n)) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    // 三态归一：Some(None) 与 Some(Some(空白)) → 清除；Some(Some(s)) → 设置。
    let note = req.note.map(normalize_note);
    let files = match req.files {
        Some(f) => match normalize_files(Some(f)) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    // check 三态：外层 Some = 字段出现（null/空白 → 清除，值 → 安全校验后设置）。
    let check = match req.check {
        None => None,
        Some(inner) => match normalize_check(inner) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
    };
    // owner 三态（D15）：外层 Some = 字段出现（null/空白 → 清除回无主，值 → trim 设置）。
    let owner = req.owner.map(normalize_owner);
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = session.root.join(ARCHMAP_DIR).join(FEATURES_FILE);
    let mut file = match load_features_or_default(&path) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let Some(feature) = file.features.iter_mut().find(|f| f.id == id) else {
        return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
    };
    // acceptance 三态（D32）：数组整体替换在功能定位之后归一（生成 id 需要现有条目；
    // 全部校验通过才快照落盘——校验失败零写入零入史）。外层 Some(None) = 清除。
    let acceptance = match &req.acceptance {
        None => None,
        Some(inner) => Some(match inner {
            None => None,
            Some(items) => match normalize_acceptance(items, feature) {
                Ok(v) => Some(v),
                Err(reply) => return reply,
            },
        }),
    };
    if let Err(reply) = snapshot_before(&session.root, "feature/update", &[path.clone()]) {
        return reply;
    }
    if let Some(n) = name {
        feature.name = n;
    }
    if let Some(n) = note {
        feature.note = n;
    }
    if let Some(fs) = files {
        feature.files = fs;
    }
    if let Some(c) = check {
        feature.check = c;
    }
    if let Some(o) = owner {
        feature.owner = o;
    }
    if let Some(a) = acceptance {
        feature.acceptance = a;
    }
    let resolved = feature.acceptance.clone();
    let sum = format!("更新功能「{}」挂 {} 文件", feature.name, feature.files.len());
    if let Err(e) = save_features(&path, &file) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_feature_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    let mut out = json!({ "ok": true });
    // 请求带了 acceptance 才回 resolved 条目（含引擎生成的 id，采纳链路要拿它写任务 covers）。
    if req.acceptance.is_some() {
        out["acceptance"] = json!(resolved);
    }
    Reply::ok(out)
}

#[derive(Debug, Deserialize)]
struct FeatureDeleteRequest {
    project: Option<String>,
    id: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

/// 显式写操作：按 id 删除功能，写回 features.json 并追加 feature 事件。
/// 不动 layout.json（布局覆盖层允许孤儿 key，合并是 K7 的职责）。
fn feature_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: FeatureDeleteRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = session.root.join(ARCHMAP_DIR).join(FEATURES_FILE);
    if let Err(reply) = snapshot_before(&session.root, "feature/delete", &[path.clone()]) {
        return reply;
    }
    let mut file = match load_features_or_default(&path) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let Some(pos) = file.features.iter().position(|f| f.id == id) else {
        return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
    };
    let removed = file.features.remove(pos);
    if let Err(e) = save_features(&path, &file) {
        return Reply::protocol(e);
    }
    let sum = format!("删除功能「{}」", removed.name);
    if let Err(reply) = append_feature_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

// ---- 0.1.0 主菜：功能流程边（需求正典 F1——画布第一眼=功能流程，LLM 生成+用户纠正）----

/// POST /api/features/flow 请求体：批量 upsert（按 id 覆盖或追加）+ 按 id delete。
#[derive(Debug, Deserialize)]
struct FeaturesFlowRequest {
    project: Option<String>,
    /// 本批 upsert 的边（id 必填、批内唯一）；缺省/空 = 不 upsert。
    upserts: Option<Vec<FlowEdgeInput>>,
    /// 本批删除的边 id（不存在的 id 容忍跳过——删除幂等，同 feature/delete 报错口径的
    /// 反例：流程边是派生数据，删不存在的 id 不是损坏；如实报 skipped 计数）。
    deletes: Option<Vec<String>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

/// /api/features/flow `upserts[]` 里的单条输入：id/from/to 必填；label 可空（空白 = 不落键）；
/// source 可选白名单（llm | manual，缺省 = 不落键）。
#[derive(Debug, Deserialize)]
struct FlowEdgeInput {
    id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    label: Option<String>,
    source: Option<String>,
}

/// source 白名单校验（写侧）：非空白且不在 [`FLOW_EDGE_SOURCES`] → bad_param。
fn normalize_flow_source(raw: Option<String>) -> Result<Option<String>, Reply> {
    let Some(raw) = raw else { return Ok(None) };
    let s = raw.trim().to_string();
    if s.is_empty() {
        return Ok(None);
    }
    if !FLOW_EDGE_SOURCES.contains(&s.as_str()) {
        return Err(Reply::bad_param(format!(
            "flow 边 source 必须是 {} 之一：{s}",
            FLOW_EDGE_SOURCES.join(" / ")
        )));
    }
    Ok(Some(s))
}

/// label 归一（trim；空白 = 不落该键；上限同 MAX_TEXT_LEN）——语义同 note/owner。
fn normalize_flow_label(raw: Option<String>) -> Result<Option<String>, Reply> {
    match normalize_optional_text(raw, "label") {
        Ok(v) => Ok(v),
        Err(reply) => Err(reply),
    }
}

/// 追加 flow 事件（批量一条——形态对齐 workspace/save 批次惯例：一次请求一条带
/// refs 计数与 ids 的事件；逐条事件会让 LLM 批量生成刷屏时间线）。features.json 已
/// 写回后事件失败按错误返回（同 feature 事件口径）。
fn append_flow_event(root: &Path, upserts: usize, deletes: usize, ids: &[String], actor: &str) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("upserts".to_string(), Value::from(upserts as u64));
    refs.insert("deletes".to_string(), Value::from(deletes as u64));
    refs.insert("ids".to_string(), Value::from(ids.iter().cloned().collect::<Vec<_>>()));
    let sum = format!("功能流程边变更 +{upserts}/-{deletes}");
    let event = Event::new(EventKind::Flow, actor, &sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 显式写操作（0.1.0 主菜，F1）：批量 upsert + 按 id delete 功能流程边，写回
/// features.json 并追加**一条** `flow` 批次事件。全套同惯例：写白名单 / 写锁 /
/// 写前快照 / 校验失败零写入零入史。from/to 必须指向现有 feature（不存在 →
/// bad_param——写侧校验；读侧对失联引用容忍不崩，graph 派生视图如实标注，同 covers
/// 先例）。项目未初始化（features.json 缺失视为空表）⇒ 任何边都无所指 ⇒ bad_param，
/// **不建骨架**（校验失败零写入，惰性建骨架惯例不适用——没有功能的骨架没有流程）。
fn features_flow(state: &AppState, body: &[u8]) -> Reply {
    let req: FeaturesFlowRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let upserts_raw = req.upserts.unwrap_or_default();
    let deletes_raw = req.deletes.unwrap_or_default();
    if upserts_raw.is_empty() && deletes_raw.is_empty() {
        return Reply::bad_param("至少提供一个变更（upserts / deletes 任一非空）");
    }
    // 批内校验（不碰盘）：id/from/to 必填；upserts id 批内唯一（重复拒绝）；deletes
    // 批内重复容忍去重（删除幂等，契约口径）；id 不得同时在 upserts 与 deletes
    // （同一请求里又删又写同一 id 是歧义操作，拒绝而非隐定序）。
    let mut norm_upserts: Vec<FlowEdge> = Vec::with_capacity(upserts_raw.len());
    let mut upsert_seen: BTreeSet<String> = BTreeSet::new();
    for (i, item) in upserts_raw.into_iter().enumerate() {
        let missing = |field: &str| Reply::bad_param(format!("upserts[{i}] 缺少 {field}"));
        let Some(id) = item.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            return missing("id");
        };
        if id.len() > 128 {
            return Reply::bad_param(format!("upserts[{i}] id 超过 128 字符：{id}"));
        }
        let Some(from) = item.from.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            return missing("from");
        };
        let Some(to) = item.to.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            return missing("to");
        };
        let label = match normalize_flow_label(item.label) {
            Ok(v) => v,
            Err(reply) => return reply,
        };
        let source = match normalize_flow_source(item.source) {
            Ok(v) => v,
            Err(reply) => return reply,
        };
        if !upsert_seen.insert(id.clone()) {
            return Reply::bad_param(format!("flow 边 id 本批次重复：{id}"));
        }
        norm_upserts.push(FlowEdge { id, from, to, label, source });
    }
    let mut del_ids: Vec<String> = Vec::with_capacity(deletes_raw.len());
    let mut del_seen: BTreeSet<String> = BTreeSet::new();
    for raw in deletes_raw {
        let Some(id) = Some(raw).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            return Reply::bad_param("deletes 含空 id");
        };
        // 跨集合重复（upserts∩deletes）仍拒绝：歧义操作，只查 upserts 集合不查 deletes。
        if upsert_seen.contains(&id) {
            return Reply::bad_param(format!("flow 边 id 同时出现在 upserts 与 deletes：{id}"));
        }
        // deletes 批内重复：容忍去重（删除幂等），只保留首个——与 upserts 各自独立集合，
        // 重复 id 不再误触上方跨集合拦截（契约口径，api-contract.md §features/flow）。
        if del_seen.insert(id.clone()) {
            del_ids.push(id);
        }
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = session.root.join(ARCHMAP_DIR).join(FEATURES_FILE);
    let mut file = match load_features_or_default(&path) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    // 未初始化项目（features.json 不存在）+ deletes-only：空表任何边都无所指，全部
    // 计入 skipped 幂等返回——零落盘零入史不建骨架（同下方 upserts 引用校验拒绝的
    // 口径：save_features 对缺失的 .archmap/ 落盘只会 Io→500，幂等删除不得静默降级
    // 为内部错误。守卫以「文件不存在」为准而非「features 为空」——后者会误伤已初始
    // 化但 features 空而 flowEdges 非空（失联边）项目的真删除）。
    if !path.exists() && norm_upserts.is_empty() {
        return Reply::ok(json!({ "ok": true, "upserts": 0, "deletes": 0, "skipped": del_ids.len() }));
    }
    // 引用存在校验（查 features.json——惰性建骨架**之后**也不建：未初始化 = 空表 =
    // 全部失联）。校验失败零写入零入史。
    let existing: BTreeSet<&str> = file.features.iter().map(|f| f.id.as_str()).collect();
    for e in &norm_upserts {
        for (side, ref_id) in [("from", &e.from), ("to", &e.to)] {
            if !existing.contains(ref_id.as_str()) {
                return Reply::bad_param(format!(
                    "flow 边 {} 的 {side} 指向不存在的功能 id：{}",
                    e.id, ref_id
                ));
            }
        }
    }
    if let Err(reply) = snapshot_before(&session.root, "features/flow", &[path.clone()]) {
        return reply;
    }
    // 先删后写：deletes 全量剔除（不存在的 id 计入 skipped，删除幂等如实报）。
    let mut skipped = 0usize;
    if let Some(edges) = file.flow_edges.as_mut() {
        for id in &del_ids {
            match edges.iter().position(|e| &e.id == id) {
                Some(pos) => {
                    edges.remove(pos);
                }
                None => skipped += 1,
            }
        }
        if edges.is_empty() && norm_upserts.is_empty() {
            file.flow_edges = None; // 清空回无边：该键从文件消失（round-trip 闭环）
        }
    } else if !del_ids.is_empty() {
        skipped += del_ids.len(); // 无 flowEdges 键：全部删除目标都不存在
    }
    // 事件 ids = 本批涉及的全部边 id（请求序：deletes 批内序在前，upserts 批内序在后）。
    let n_up = norm_upserts.len();
    let mut event_ids: Vec<String> = del_ids.clone();
    event_ids.extend(norm_upserts.iter().map(|e| e.id.clone()));
    if !norm_upserts.is_empty() {
        let edges = file.flow_edges.get_or_insert_with(Vec::new);
        for e in norm_upserts {
            match edges.iter().position(|x| x.id == e.id) {
                Some(pos) => edges[pos] = e, // 同 id 覆盖（幂等 upsert）
                None => edges.push(e),
            }
        }
    }
    let n_del = del_ids.len() - skipped;
    if let Err(e) = save_features(&path, &file) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_flow_event(&session.root, n_up, n_del, &event_ids, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true, "upserts": n_up, "deletes": n_del, "skipped": skipped }))
}

/// 文件树装配纯函数（0.1.0 主菜，seed 端点与 cargo 单测同源）：剪枝后的全量
/// files/dirs → 预算内展示条目（按路径字典序混排，depth = 路径段数）+ 截断标注。
/// 超深度条目整支剪掉；预算内条目超 `max_entries` 截断；任一发生 → `truncated:true`，
/// 全量计数（totalFiles/totalDirs）恒如实回报不瞒报。
fn seed_tree_value(
    files: &BTreeMap<String, std::path::PathBuf>,
    dirs: &BTreeSet<String>,
    max_depth: usize,
    max_entries: usize,
) -> Value {
    let mut all: Vec<(String, &str)> = dirs.iter().map(|d| (d.clone(), "dir")).collect();
    all.extend(files.keys().map(|f| (f.clone(), "file")));
    all.sort_by(|a, b| a.0.cmp(&b.0));
    let total_files = files.len();
    let total_dirs = dirs.len();
    let in_depth: Vec<&(String, &str)> = all
        .iter()
        .filter(|(p, _)| p.split('/').count() <= max_depth)
        .take(max_entries)
        .collect();
    let truncated = in_depth.len() < all.len();
    let entries: Vec<Value> = in_depth
        .iter()
        .map(|(p, kind)| {
            json!({
                "path": p,
                "kind": kind,
                "depth": p.split('/').count(),
            })
        })
        .collect();
    json!({
        "entries": entries,
        "truncated": truncated,
        "totalFiles": total_files,
        "totalDirs": total_dirs,
        "maxDepth": max_depth,
        "maxEntries": max_entries,
    })
}

/// GET /api/generate/seed?project=（0.1.0 主菜，需求正典 F1/F12 的内核支撑；只读现算
/// **零落盘**）：LLM 功能生成的输入包——工作区摘要 + 剪枝后文件树（深度/条数上限
/// 常量，超限截断 truncated:true 如实标注）+ 现有 features（名/描述/files）+
/// flowEdges + 文档清单（标题/类型/归属功能）+ pits 摘要 + acceptance 现状（level
/// 缺省按 unit 解析）。纯派生：从不写仓、从不建骨架、从不触发扫描（文件树走
/// scanner::walk 只读遍历，与扫描同一套两层剪枝）；只读项目 200 空表（同 checks/
/// inbox 只读分支先例——生成输入不因无档案失败）。协议文件损坏 → protocol_error。
fn generate_seed(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let key = path_string(&session.root);
    let initialized = session.mode == Mode::Initialized;
    let dir = session.root.join(ARCHMAP_DIR);
    let features_file = if initialized {
        match load_features_or_default(&dir.join(FEATURES_FILE)) {
            Ok(f) => f,
            Err(reply) => return reply,
        }
    } else {
        FeaturesFile::default()
    };
    let features = &features_file.features;
    // features 投影：名/描述/files（id 是采纳链路与 flow 校验的寻址键，一并透出）。
    let feature_values: Vec<Value> = features
        .iter()
        .map(|f| {
            let mut v = json!({ "id": f.id, "name": f.name, "files": f.files });
            if let Some(n) = &f.note {
                v["note"] = json!(n);
            }
            v
        })
        .collect();
    let flow_values: Vec<Value> = features_file
        .flow_edges_or_empty()
        .iter()
        .map(|e| serde_json::to_value(e).unwrap_or_else(|_| json!({})))
        .collect();
    // acceptance 现状：逐条 {feature, id, text, level, check?}——level 缺省如实解析为
    // unit（缺省语义在响应里显形，消费方不必自带兜底）。
    let acceptance_values: Vec<Value> = features
        .iter()
        .flat_map(|f| {
            f.acceptance.iter().flatten().map(move |a| {
                let mut v = json!({
                    "feature": f.id,
                    "id": a.id,
                    "text": a.text,
                    "level": a.level.clone().unwrap_or_else(|| "unit".to_string()),
                });
                if let Some(c) = &a.check {
                    v["check"] = json!(c);
                }
                v
            })
        })
        .collect();
    // 文档清单（标题/类型/归属功能）：mounts 的 `feature:` 前缀剥掉，裸 id 同款容忍
    // 口径原样透传（不校验存在性——失联归属如实，同 docs_by_feature 口径）。
    let docs = match scan_docs(&session.root) {
        Ok((d, _skipped)) => d,
        Err(e) => return Reply::protocol(e),
    };
    let doc_values: Vec<Value> = docs
        .iter()
        .map(|d| {
            let mounts: Vec<String> = d
                .mounts
                .iter()
                .map(|m| m.strip_prefix("feature:").unwrap_or(m).to_string())
                .collect();
            json!({ "title": d.title, "type": d.doc_type, "features": mounts })
        })
        .collect();
    // pits 摘要：id/标题/三态/可信度（why/how 正文不进种子包——预算留给结构与流程）。
    let pits = match load_pits(&session.root) {
        Ok(p) => p,
        Err(e) => return Reply::protocol(e),
    };
    let pit_values: Vec<Value> = pits
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "title": p.title,
                "state": p.state,
                "life": p.life,
            })
        })
        .collect();
    // 文件树：与扫描同一套两层剪枝（默认清单 + 会话 exclude），只读遍历零落盘。
    let walked = archmap_core::scanner::walk::walk(&session.root, &session.exclude);
    let tree = seed_tree_value(&walked.files, &walked.dirs, SEED_TREE_MAX_DEPTH, SEED_TREE_MAX_ENTRIES);
    Reply::ok(json!({
        "project": key,
        "initialized": initialized,
        "exclude": session.exclude,
        "tree": tree,
        "features": feature_values,
        "flowEdges": flow_values,
        "docs": doc_values,
        "pits": pit_values,
        "acceptance": acceptance_values,
    }))
}

/// `GET /api/events?project=&since=<n>&kind=<种类>`（只读，契约 §events）。
///
/// `kind`（0.1.1 铺垫·外部消费面，纯读扩展）：可选、精确匹配的事件种类过滤——给出时只返回
/// `kind` 相等的事件；**`total` 口径不变**（仍是文件内事件总条数，即游标上界），所以带过滤
/// 轮询的消费者照旧 `since = 上次响应的 total` 续读，不会因为过滤漏掉游标推进。空白 = 不过滤。
/// 不做枚举校验（与读取容忍未来种类同口径：手写的未知种类照样能被筛出来；拼错得到空表而非
/// 报错——拿不准先不带 kind 读一次看实际拼写）。
fn events(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let since = match q.get("since").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        None => 0,
        Some(s) => match s.parse::<usize>() {
            Ok(n) => n,
            Err(_) => return Reply::bad_param(format!("since 必须是非负整数：{s}")),
        },
    };
    let kind_filter = q.get("kind").map(|s| s.trim()).filter(|s| !s.is_empty());
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if session.mode == Mode::Readonly {
        return Reply::ok(json!({ "events": [], "total": 0 }));
    }
    match read_events_since(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), since) {
        Ok(mut page) => {
            if let Some(kind) = kind_filter {
                page.events.retain(|e| e.kind == kind);
            }
            Reply::ok(json!({ "events": page.events, "total": page.total }))
        }
        Err(e) => Reply::protocol(e),
    }
}

/// SSE 事件流的接线说明（0.2.0 P6，契约 §事件推送）：`GET /api/events/stream` 的参数校验在
/// 本层完成（与 `GET /api/events` 同一套 project/since/kind 口径），流式转发由 HTTP 层执行
/// （http.rs 在 dispatch 之前拦截本路径开流——Reply 是定长 JSON 形态，装不下长连接流）。
#[derive(Debug)]
pub struct EventStreamSpec {
    pub events_path: PathBuf,
    /// 续读游标（已消费条数，与 GET /api/events 的 `since` 同义）。
    pub since: usize,
    /// kind 精确过滤（同 GET /api/events：不校验枚举、空白 = 不过滤）。
    pub kind: Option<String>,
    /// 只读项目恒无事件（与 GET /api/events「只读恒空」同口径）：开流后不回放不推送，只留心跳。
    pub muted: bool,
}

/// 校验 SSE 请求参数。`target` = 请求目标（含查询串）；`last_event_id` = EventSource 断线
/// 自动带回的 `Last-Event-ID` 头（可省）。游标续读语义与 GET /api/events 一致：`since` =
/// 已消费条数；两者都给时取较大者——宁可重推不漏推（重推由消费侧按 id 去重）。
pub fn event_stream_open(
    state: &AppState,
    target: &str,
    last_event_id: Option<&str>,
) -> Result<EventStreamSpec, Reply> {
    let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    let q = parse_query(query).map_err(Reply::bad_param)?;
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Err(Reply::bad_param("缺少 project"));
    };
    let since_q = match q.get("since").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        None => 0,
        Some(s) => match s.parse::<usize>() {
            Ok(n) => n,
            Err(_) => return Err(Reply::bad_param(format!("since 必须是非负整数：{s}"))),
        },
    };
    let since = match last_event_id.map(str::trim).filter(|s| !s.is_empty()) {
        None => since_q,
        Some(s) => match s.parse::<usize>() {
            Ok(n) => since_q.max(n),
            Err(_) => return Err(Reply::bad_param(format!("Last-Event-ID 必须是非负整数：{s}"))),
        },
    };
    let kind = q
        .get("kind")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let session = lookup_session(state, project)?;
    Ok(EventStreamSpec {
        events_path: session.root.join(ARCHMAP_DIR).join(EVENTS_FILE),
        since,
        kind,
        muted: session.mode == Mode::Readonly,
    })
}

/// 直接调 route() 时的接线说明（真正的消费走 HTTP 层的 `text/event-stream` 流，见 http.rs）。
fn event_stream_describe(state: &AppState, target: &str) -> Reply {
    match event_stream_open(state, target, None) {
        Ok(spec) => Reply::ok(json!({
            "ok": true,
            "stream": "text/event-stream",
            "since": spec.since,
            "kind": spec.kind,
            "muted": spec.muted,
        })),
        Err(r) => r,
    }
}

/// `POST /api/events/progress`（0.2.0 P6，契约 §事件推送；agent 干活中间态上报）：
/// 轻量追加一条 `kind=progress` 事件——sum = 一句状态，refs.task / refs.files 可选记录性
/// 引用（引擎不校验存在性、不解释含义）。**只记录不判定**：进度不是完工证据，完工结论仍
/// 只由 `task/submit` 的证据复跑给出。事件 `actor` 缺省「agent」（调用方是干活的 agent；
/// 与其余写端点缺省「你」的口径分开——`normalize_actor` 不适用）。
#[derive(Debug, Deserialize)]
struct ProgressRequest {
    project: Option<String>,
    sum: Option<String>,
    actor: Option<String>,
    task: Option<String>,
    files: Option<Vec<String>>,
}

/// 单次上报的 files 条数上限（防滥用；超限 bad_param 零写入）。
const PROGRESS_MAX_FILES: usize = 64;

fn events_progress(state: &AppState, body: &[u8]) -> Reply {
    let req: ProgressRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(sum) = req.sum.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 sum（一句状态）");
    };
    if sum.len() > MAX_TEXT_LEN {
        return Reply::bad_param(format!("sum 超过 {MAX_TEXT_LEN} 字符"));
    }
    // actor：调用方自报，缺省「agent」（P6 口径——上报的是干活的 agent，不是界面操作者「你」）。
    let actor = match normalize_optional_text(req.actor, "actor") {
        Ok(Some(a)) => a,
        Ok(None) => "agent".to_string(),
        Err(reply) => return reply,
    };
    let task = match normalize_optional_text(req.task, "task") {
        Ok(t) => t,
        Err(reply) => return reply,
    };
    let files = match req.files {
        None => None,
        Some(list) => {
            if list.len() > PROGRESS_MAX_FILES {
                return Reply::bad_param(format!("files 超过 {PROGRESS_MAX_FILES} 条"));
            }
            let mut out = Vec::new();
            for (i, f) in list.iter().enumerate() {
                let t = f.trim().to_string();
                if t.is_empty() {
                    return Reply::bad_param(format!("files[{i}] 不能为空"));
                }
                if t.len() > MAX_TEXT_LEN {
                    return Reply::bad_param(format!("files[{i}] 超过 {MAX_TEXT_LEN} 字符"));
                }
                out.push(t);
            }
            if out.is_empty() {
                None // 空数组与缺省同（不落 refs.files）
            } else {
                Some(out)
            }
        }
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let mut refs = BTreeMap::new();
    if let Some(t) = &task {
        refs.insert("task".to_string(), Value::from(t.clone()));
    }
    if let Some(f) = &files {
        refs.insert("files".to_string(), Value::from(f.clone()));
    }
    let event = Event::new(EventKind::Progress, &actor, &sum, refs);
    if let Err(e) = append_event(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        return Reply::protocol(e);
    }
    Reply::ok(json!({ "ok": true, "event": event, "initialized": initialized }))
}

// ---- skill 使用说明安装（0.2.0 P9，需求 F11）----
// 全局面端点：不带 project 参数；写盘只落 skill_home 之下固定位置（枚举目标，调用方不能
// 指定任意路径），与项目写白名单 ARCHMAP_WRITE_ALLOWLIST 正交——名单管项目仓写入，
// 这里不接 write_guard。

/// 单目标状态条目的 JSON 形状（status 与 install 共用）。`existing`（安装目录里已有的同名
/// 文件数）是 2026-11-28 补加的可选键——旧界面不读它零影响。
fn skill_target_json(t: &crate::skill::TargetStatus) -> Value {
    json!({
        "id": t.id,
        "tool_dir": t.tool_dir,
        "parent": t.parent,
        "path": t.path,
        "state": t.state.as_str(),
        "fingerprint": t.fingerprint,
        "existing": t.existing,
    })
}

/// `GET /api/skill/status`（0.2.0 P9）：本体内嵌使用说明的指纹 + 四目标安装现状。
/// 顶层既有键（`fingerprint` / `files` / `targets`）形状不变；`packages`（内置技能包清单，
/// 2026-11-28 补加）是只加的可选键——首版恰一条自有的 `/spyhop`。
fn skill_status(state: &AppState) -> Reply {
    let targets = crate::skill::status_all(&state.skill_home);
    let packages: Vec<Value> = crate::skill::packages_all()
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "origin": p.origin,
                "license": p.license,
                "fingerprint": p.fingerprint,
                "files": p.files,
            })
        })
        .collect();
    Reply::ok(json!({
        "ok": true,
        "fingerprint": format!("{:016x}", crate::skill::embedded_fingerprint()),
        "files": crate::skill::SKILL_FILES.iter().map(|(n, _)| *n).collect::<Vec<_>>(),
        "targets": targets.iter().map(skill_target_json).collect::<Vec<_>>(),
        "packages": packages,
    }))
}

#[derive(Debug, Deserialize)]
struct SkillInstallRequest {
    target: Option<String>,
}

/// `POST /api/skill/install`（0.2.0 P9）：把内嵌使用说明装到指定目标（覆盖安装幂等）。
fn skill_install(state: &AppState, body: &[u8]) -> Reply {
    let req: SkillInstallRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(target) = req.target.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) else {
        return Reply::bad_param("缺少 target");
    };
    match crate::skill::install(&state.skill_home, &target) {
        Ok(t) => Reply::ok(json!({ "ok": true, "target": skill_target_json(&t) })),
        Err(crate::skill::InstallError::UnknownTarget(_)) => Reply::bad_param(format!(
            "未知安装目标：{target}（可选：claude、zcode、dsh、agents）"
        )),
        Err(crate::skill::InstallError::NoParent { parent, .. }) => Reply::error(
            404,
            "skill_parent_missing",
            format!("未找到 {parent}：请先启动对应工具（或创建该目录）后再安装"),
        ),
        Err(crate::skill::InstallError::Io(msg)) => Reply::error(500, "internal", msg),
    }
}

/// 合并视图（K7）的当前图：feature 层（features.json，K8 视图跟随后的内存副本）+
/// 会话扫描缓存里的 code 层。从不触发扫描——没缓存就没有 code 部分。
/// `module:` 节点不进布局图（布局 key 白名单只有 feature:/file:/dir:，契约 layout 节），
/// 指向 module 的边随之丢弃。
fn live_graph(session: &Session, features: &[Feature]) -> Result<LiveGraph, Reply> {
    let mut live = LiveGraph::new();
    for f in features {
        let fkey = format!("feature:{}", f.id);
        live.nodes.insert(fkey.clone());
        let mut seen = BTreeSet::new();
        for file in &f.files {
            if !seen.insert(file.as_str()) {
                continue;
            }
            let key = format!("file:{file}");
            live.nodes.insert(key.clone());
            live.add_edge(&fkey, &key);
        }
    }
    if let Some(scan) = &session.scan {
        let (nodes, edges) = code_layer(scan, &["dir".to_string(), "file".to_string()]);
        for n in nodes {
            if let Some(k) = n["key"].as_str().filter(|k| !k.starts_with("module:")) {
                live.nodes.insert(k.to_string());
            }
        }
        for e in edges {
            let (Some(from), Some(to)) = (e["from"].as_str(), e["to"].as_str()) else { continue };
            if !to.starts_with("module:") {
                live.add_edge(from, to);
            }
        }
    }
    Ok(live)
}

/// 读布局覆盖层。只读项目与尚无 layout.json 的项目返回空布局；从不写仓。
/// `merge=0`：layout.json 原样（含孤儿 key；改名跟随前的旧键也原样保留）。
/// `merge=1`（K7）：合并视图——存活节点保坐标、新节点挂连接最多的已定位存活邻居旁、
/// 孤儿只报告；K8 增视图跟随：磁盘原始引用失效 ≤30% 时，saved 的 `file:<旧>` key 与
/// feature 层在**内存里**套改名映射（坐标原样迁到新 key），磁盘文件字节不动。
fn layout_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let merge = match q.get("merge").map(|s| s.as_str()) {
        None | Some("0") => false,
        Some("1") => true,
        Some(v) => return Reply::bad_param(format!("merge 取值非法：{v}（可选 0,1）")),
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let empty = |m: bool| {
        if m {
            json!({ "positions": {}, "placed": [], "orphans": [], "camera": null })
        } else {
            json!({ "positions": {}, "camera": null })
        }
    };
    if session.mode == Mode::Readonly {
        return Reply::ok(empty(merge));
    }
    // 尚无 layout.json：positions 空、camera null（不是单位相机——「没有保存过」与「保存了默认」有别）。
    let (mut saved, camera) = match load_layout(&session.root.join(ARCHMAP_DIR).join(LAYOUT_FILE)) {
        Ok(l) => (l.positions, l.camera),
        Err(e) if e.is_not_found() => (BTreeMap::new(), None),
        Err(e) => return Reply::protocol(e),
    };
    if !merge {
        return Reply::ok(json!({ "positions": saved, "camera": camera }));
    }
    // K8 视图跟随（与 graph 同一判定）：只在有会话扫描（live 集）时发生。
    let mut features = match load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
        Ok(f) => f.features,
        Err(e) if e.is_not_found() => Vec::new(),
        Err(e) => return Reply::protocol(e),
    };
    if session.scan.is_some() {
        let view = view_state(
            &reference_set(&session),
            &session.scan.as_ref().map(|s| live_file_set(s)).unwrap_or_default(),
            &pending_of(state, &session),
        );
        for f in &mut features {
            apply_to_files(&mut f.files, &view.follow);
        }
        apply_to_positions(&mut saved, &view.follow);
    }
    let live = match live_graph(&session, &features) {
        Ok(l) => l,
        Err(reply) => return reply,
    };
    let merged = merge_overlay(&saved, &live);
    Reply::ok(json!({
        "positions": merged.positions,
        "placed": merged.placed,
        "orphans": merged.orphans,
        "camera": camera,
    }))
}

#[derive(Debug, Deserialize)]
struct LayoutSaveRequest {
    project: Option<String>,
    positions: Option<BTreeMap<String, Pos>>,
    camera: Option<Camera>,
}

/// 显式写操作：把 positions 按 key 合并进 layout.json（请求里有的覆盖，没提到的保留），camera 给了就替换。
/// 项目尚无 `.archmap/` 时按契约惰性建骨架（exclude 取会话值）。
fn layout_save(state: &AppState, body: &[u8]) -> Reply {
    let req: LayoutSaveRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let positions = req.positions.unwrap_or_default();
    for (key, p) in &positions {
        if key.len() > MAX_KEY_LEN || !NODE_KEY_PREFIXES.iter().any(|pre| key.starts_with(pre)) {
            return Reply::bad_param(format!("节点 key 必须以 feature:/file:/dir: 开头：{key}"));
        }
        if !p.x.is_finite() || !p.y.is_finite() {
            return Reply::bad_param(format!("节点 {key} 的坐标不是有限数"));
        }
    }
    if let Some(c) = &req.camera {
        if !c.x.is_finite() || !c.y.is_finite() || !c.z.is_finite() || c.z <= 0.0 {
            return Reply::bad_param("camera 必须为有限数且 z > 0");
        }
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // 写前快照（D17）：惰性建骨架之前——首建时 layout.json 不存在，无批次可建。
    // 纯相机写（不带 positions）不入史：相机是画布视角不是内容，拖动画布的连写不该
    // 制造噪声批次；positions 有实际落盘才快照（拖卡片写坐标是值得版本化的数据）。
    if !positions.is_empty() {
        let layout_path = session.root.join(ARCHMAP_DIR).join(LAYOUT_FILE);
        if let Err(reply) = snapshot_before(&session.root, "layout/save", &[layout_path]) {
            return reply;
        }
    }
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let path = session.root.join(ARCHMAP_DIR).join(LAYOUT_FILE);
    let mut layout = match load_layout(&path) {
        Ok(l) => l,
        Err(e) if e.is_not_found() => LayoutFile::default(),
        Err(e) => return Reply::protocol(e),
    };
    let saved = positions.len();
    layout.positions.extend(positions);
    if let Some(c) = req.camera {
        layout.camera = Some(c);
    }
    if let Err(e) = save_layout(&path, &layout) {
        return Reply::protocol(e);
    }
    Reply::ok(json!({ "ok": true, "saved": saved, "initialized": initialized }))
}

// ---- K8：重锚确认（改名映射落盘的唯一路径）----

#[derive(Debug, Deserialize)]
struct MappingRequest {
    from: Option<String>,
    to: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReanchorConfirmRequest {
    project: Option<String>,
    mappings: Option<Vec<MappingRequest>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

/// 映射端点路径校验（与 feature files[] 同款口径：POSIX 仓内相对路径）。
fn check_mapping_path(raw: Option<String>, field: &str) -> Result<String, Reply> {
    let Some(raw) = raw else {
        return Err(Reply::bad_param(format!("mappings 条目缺少 {field}")));
    };
    let f = raw.trim().to_string();
    if f.is_empty() {
        return Err(Reply::bad_param(format!("mappings 的 {field} 不能为空")));
    }
    if f.len() > MAX_TEXT_LEN {
        return Err(Reply::bad_param(format!("mappings 的 {field} 超过 {MAX_TEXT_LEN} 字符")));
    }
    if f.contains('\\') || f.contains(':') || Path::new(&f).is_absolute() {
        return Err(Reply::bad_param(format!(
            "mappings 的 {field} 必须是 POSIX 风格的仓内相对路径：{f}"
        )));
    }
    if f.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return Err(Reply::bad_param(format!(
            "mappings 的 {field} 含空段或 ./.. 段：{f}"
        )));
    }
    Ok(f)
}

/// 显式写操作：把用户确认的改名映射落进 features.json 的 files[] 与 layout.json 的
/// `file:` key（坐标原样迁到新 key）。这是改名跟随**落盘的唯一路径**（scan/graph 只读，
/// 视图跟随只在内存）。幂等：映射的 from 已不在任何引用里 → 该条空操作；全部空操作时
/// 不写文件、不追加事件。项目未初始化（无 .archmap/）→ 无引用可改，`applied=0`，不建骨架。
fn reanchor_confirm(state: &AppState, body: &[u8]) -> Reply {
    let req: ReanchorConfirmRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(raw_mappings) = req.mappings else {
        return Reply::bad_param("缺少 mappings");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let mut mappings: Vec<RenamePair> = Vec::new();
    for m in raw_mappings {
        let from = match check_mapping_path(m.from, "from") {
            Ok(f) => f,
            Err(reply) => return reply,
        };
        let to = match check_mapping_path(m.to, "to") {
            Ok(t) => t,
            Err(reply) => return reply,
        };
        if from == to {
            return Reply::bad_param(format!("mappings 的 from 与 to 相同：{from}"));
        }
        match mappings.iter().find(|p| p.from == from) {
            Some(p) if p.to != to => {
                return Reply::bad_param(format!("mappings 对同一 from 给出了不同的 to：{from}"));
            }
            Some(_) => {} // 完全重复的条目：去重
            None => mappings.push(RenamePair { from, to }),
        }
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let done = |features: usize, layout: usize| {
        Reply::ok(json!({
            "ok": true,
            "applied": features + layout,
            "features": features,
            "layout": layout,
        }))
    };
    if mappings.is_empty() || !is_initialized(&session.root) {
        return done(0, 0);
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let arch = session.root.join(ARCHMAP_DIR);
    // 先在内存里算全部改动；任一协议文件损坏 → protocol_error，两个文件都不写。
    let mut features = match load_features(&arch.join(FEATURES_FILE)) {
        Ok(f) => Some(f),
        Err(e) if e.is_not_found() => None,
        Err(e) => return Reply::protocol(e),
    };
    let mut layout = match load_layout(&arch.join(LAYOUT_FILE)) {
        Ok(l) => Some(l),
        Err(e) if e.is_not_found() => None,
        Err(e) => return Reply::protocol(e),
    };
    let n_features: usize = features
        .as_mut()
        .map(|file| file.features.iter_mut().map(|f| apply_to_files(&mut f.files, &mappings)).sum())
        .unwrap_or(0);
    let n_layout = layout
        .as_mut()
        .map(|l| apply_to_positions(&mut l.positions, &mappings))
        .unwrap_or(0);
    if n_features + n_layout > 0 {
        // 写前快照（D17）：只对本次真正会落盘的文件（有实际落盘才快照，幂等空操作不建批次）。
        let mut snap_targets: Vec<PathBuf> = Vec::new();
        if n_features > 0 {
            snap_targets.push(arch.join(FEATURES_FILE));
        }
        if n_layout > 0 {
            snap_targets.push(arch.join(LAYOUT_FILE));
        }
        if let Err(reply) = snapshot_before(&session.root, "reanchor/confirm", &snap_targets) {
            return reply;
        }
        if n_features > 0 {
            // 同一功能内改名后与既有条目重复（from、to 都挂在同一功能上）：去重保序。
            let file = features.as_mut().expect("n_features > 0 ⇒ features.json 已读入");
            for f in &mut file.features {
                let mut seen = BTreeSet::new();
                f.files.retain(|p| seen.insert(p.clone()));
            }
            if let Err(e) = save_features(&arch.join(FEATURES_FILE), file) {
                return Reply::protocol(e);
            }
        }
        if n_layout > 0 {
            let l = layout.as_ref().expect("n_layout > 0 ⇒ layout.json 已读入");
            if let Err(e) = save_layout(&arch.join(LAYOUT_FILE), l) {
                return Reply::protocol(e);
            }
        }
        let sample = mappings
            .first()
            .map(|m| format!("（如 {} → {}）", m.from, m.to))
            .unwrap_or_default();
        let mut refs = BTreeMap::new();
        refs.insert(
            "mappings".to_string(),
            Value::Array(mappings.iter().map(|m| json!({ "from": m.from, "to": m.to })).collect()),
        );
        let event = Event::new(
            EventKind::Reanchor,
            &actor,
            &format!(
                "确认改名跟随 {} 条：features {n_features} 处、layout {n_layout} 处{sample}",
                mappings.len()
            ),
            refs,
        );
        if let Err(e) = append_event(&arch.join(EVENTS_FILE), &event) {
            return Reply::protocol(e);
        }
    }
    // 已确认的映射从缓存 pending 移除（引擎自己的缓存目录；缓存不存在则不建）。
    let dir = project_cache_dir(&session.root, &state.cache_home);
    if let Some(mut cache) = load_cache(&dir) {
        let before = cache.pending.len();
        cache.pending.retain(|p| !mappings.iter().any(|m| m.from == p.from));
        if cache.pending.len() != before {
            save_cache(&dir, &cache);
        }
    }
    done(n_features, n_layout)
}

// ---- S5（第 5 轮）：工作区现场快照（.archmap/workspace/<name>.json，契约 §workspace）----

#[derive(Debug, Deserialize)]
struct WorkspaceProjectRequest {
    path: Option<String>,
    camera: Option<Camera>,
    layers: Option<Vec<String>>,
    mode: Option<String>,
    selected: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkspaceSaveRequest {
    project: Option<String>,
    name: Option<String>,
    projects: Option<Vec<WorkspaceProjectRequest>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkspaceNameRequest {
    project: Option<String>,
    name: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：只有 workspace/delete 追加事件时消费；
    /// workspace/load 只读、无视此字段。
    actor: Option<String>,
}

fn workspace_not_found(name: &str) -> Reply {
    Reply::error(404, "workspace_not_found", format!("工作区不存在：{name}"))
}

/// 请求里的 name：必填，按协议层规则校验并归一（trim）。
fn workspace_name(raw: Option<String>) -> Result<String, Reply> {
    let Some(raw) = raw else {
        return Err(Reply::bad_param("缺少 name"));
    };
    validate_workspace_name(&raw).map_err(Reply::bad_param)
}

/// 请求体的 projects[] → 协议结构：四个必填字段缺失即 bad_param；取值合法性交给
/// `WorkspaceFile::validate`（协议层单一事实源，读写两侧同一套规则）。
fn workspace_projects(raw: Vec<WorkspaceProjectRequest>) -> Result<Vec<WorkspaceProject>, Reply> {
    let mut out = Vec::with_capacity(raw.len());
    for (i, item) in raw.into_iter().enumerate() {
        let missing = |field: &str| Reply::bad_param(format!("projects[{i}] 缺少 {field}"));
        let Some(path) = item.path else { return Err(missing("path")) };
        let path = validate_workspace_path(&path)
            .map_err(|m| Reply::bad_param(format!("projects[{i}]：{m}")))?;
        let Some(camera) = item.camera else { return Err(missing("camera")) };
        let Some(layers) = item.layers else { return Err(missing("layers")) };
        let Some(mode) = item.mode else { return Err(missing("mode")) };
        out.push(WorkspaceProject { path, camera, layers, mode, selected: item.selected });
    }
    Ok(out)
}

/// 追加 workspace 事件（events.jsonl 只追加）。文件已写回后事件失败按错误返回（同 feature 事件口径）。
fn append_workspace_event(
    root: &Path,
    sum: &str,
    name: &str,
    projects: Option<usize>,
    actor: &str,
) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("workspace".to_string(), Value::from(name));
    if let Some(n) = projects {
        refs.insert("projects".to_string(), Value::from(n));
    }
    let event = Event::new(EventKind::Workspace, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

fn workspace_io(path: &Path, source: std::io::Error) -> Reply {
    Reply::protocol(ProtocolError::Io { path: path.to_path_buf(), source })
}

/// 只读：列出宿主项目 `.archmap/workspace/` 下的全部工作区（按 name 排序）。
/// 只读项目 / 尚无该目录 → 空列表。从不写仓。
fn workspace_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    match list_workspaces(&workspace_dir(&session.root)) {
        Ok(list) => {
            let items: Vec<Value> = list
                .iter()
                .map(|e| json!({ "name": e.name, "savedAt": e.saved_at, "projects": e.projects }))
                .collect();
            Reply::ok(json!({ "workspaces": items }))
        }
        Err(e) => Reply::protocol(e),
    }
}

/// 显式写操作：把现场快照写进宿主项目的 `.archmap/workspace/<name>.json`（同名覆盖；
/// 仅大小写不同的旧文件先移除再按新拼写重建，保持「文件按 name 索引」在大小写不敏感文件系统上
/// 也成立）。`savedAt` 由引擎盖章。宿主项目尚无 `.archmap/` 时按写仓纪律惰性建骨架。
fn workspace_save(state: &AppState, body: &[u8]) -> Reply {
    let req: WorkspaceSaveRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let name = match workspace_name(req.name) {
        Ok(n) => n,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let Some(raw_projects) = req.projects else {
        return Reply::bad_param("缺少 projects");
    };
    let projects = match workspace_projects(raw_projects) {
        Ok(p) => p,
        Err(reply) => return reply,
    };
    let mut file = WorkspaceFile {
        version: PROTOCOL_VERSION,
        name: name.clone(),
        projects,
        saved_at: now_rfc3339(),
    };
    if let Err(m) = file.validate() {
        return Reply::bad_param(m);
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let dir = workspace_dir(&session.root);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return workspace_io(&dir, e);
    }
    let target = workspace_path(&session.root, &name);
    let old = match find_workspace(&dir, &name) {
        Ok(Some(old)) => Some(old),
        Ok(None) => None,
        Err(e) => return Reply::protocol(e),
    };
    // 写前快照（D17）：同名覆盖写 target、大小写变体删 old——两者都要入史。
    let mut snap_targets = vec![target.clone()];
    if let Some(old_path) = &old {
        if old_path != &target {
            snap_targets.insert(0, old_path.clone());
        }
    }
    if let Err(reply) = snapshot_before(&session.root, "workspace/save", &snap_targets) {
        return reply;
    }
    if let Some(old_path) = &old {
        if old_path != &target {
            if let Err(e) = std::fs::remove_file(old_path) {
                return workspace_io(old_path, e);
            }
        }
    }
    file.saved_at = now_rfc3339(); // 盖章取持锁后的落盘时刻
    if let Err(e) = save_workspace(&target, &file) {
        return Reply::protocol(e);
    }
    let sum = format!("保存工作区「{name}」（{} 个项目现场）", file.projects.len());
    if let Err(reply) = append_workspace_event(&session.root, &sum, &name, Some(file.projects.len()), &actor) {
        return reply;
    }
    Reply::ok(json!({
        "ok": true,
        "name": name,
        "savedAt": file.saved_at,
        "initialized": initialized,
    }))
}

/// 只读：按 name 读回一个工作区。从不写仓、不追加事件——切换幂等（同一请求恒得同一响应）。
fn workspace_load(state: &AppState, body: &[u8]) -> Reply {
    let req: WorkspaceNameRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let name = match workspace_name(req.name) {
        Ok(n) => n,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let path = match find_workspace(&workspace_dir(&session.root), &name) {
        Ok(Some(p)) => p,
        Ok(None) => return workspace_not_found(&name),
        Err(e) => return Reply::protocol(e),
    };
    match load_workspace(&path) {
        Ok(f) => Reply::ok(json!({ "name": f.name, "projects": f.projects, "savedAt": f.saved_at })),
        Err(e) => Reply::protocol(e),
    }
}

/// 显式写操作：按 name 删除一个工作区文件并追加 workspace 事件。
/// 项目未初始化（无 `.archmap/`）⇒ 工作区必然不存在 ⇒ 直接 workspace_not_found，不建骨架。
fn workspace_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: WorkspaceNameRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let name = match workspace_name(req.name) {
        Ok(n) => n,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return workspace_not_found(&name);
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = match find_workspace(&workspace_dir(&session.root), &name) {
        Ok(Some(p)) => p,
        Ok(None) => return workspace_not_found(&name),
        Err(e) => return Reply::protocol(e),
    };
    // 写前快照（D17）：删除类操作快照被删文件全文（回收站恢复的依据）。
    if let Err(reply) = snapshot_before(&session.root, "workspace/delete", &[path.clone()]) {
        return reply;
    }
    // 事件记磁盘上的规范拼写（文件名 stem），与 list 输出一致。
    let stored = path.file_stem().and_then(|s| s.to_str()).unwrap_or(&name).to_string();
    if let Err(e) = std::fs::remove_file(&path) {
        return workspace_io(&path, e);
    }
    let sum = format!("删除工作区「{stored}」");
    if let Err(reply) = append_workspace_event(&session.root, &sum, &stored, None, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

// ---- P2（第 6 轮）：库绑定 POST /api/source/bind（契约 §source/bind）----

#[derive(Debug, Deserialize)]
struct SourceBindRequest {
    project: Option<String>,
    lib: Option<String>,
    /// 三态（M2 第 4 轮起，契约 §source/bind）：缺省字段 = 缺参；null = 解除该 lib 的绑定
    /// （从 libs 移除该键，其余字段原样保留）；字符串 = 绑定（现行为不变）。
    #[serde(default, deserialize_with = "double_option")]
    dir: Option<Option<String>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」（绑定与解除绑定两条路径同款）。
    actor: Option<String>,
}

/// 请求体里的 lib 名：trim 后必填非空，长度上限 MAX_TEXT_LEN（libs 的 key 只是标签，
/// 取值不参与路径解析，不做路径字符限制——与 note 同口径）。
fn normalize_lib(raw: Option<String>) -> Result<String, Reply> {
    let Some(raw) = raw else {
        return Err(Reply::bad_param("缺少 lib"));
    };
    let lib = raw.trim().to_string();
    if lib.is_empty() {
        return Err(Reply::bad_param("lib 不能为空"));
    }
    if lib.len() > MAX_TEXT_LEN {
        return Err(Reply::bad_param(format!("lib 超过 {MAX_TEXT_LEN} 字符")));
    }
    Ok(lib)
}

/// 请求体里的 dir：trim 后按相对项目根路径校验（与 libs.*/exclude 同一套规则，
/// 协议层单一事实源 `validate_relative`：非空、非绝对、不含 `..`）。
fn normalize_bind_dir(raw: Option<String>) -> Result<String, Reply> {
    let Some(raw) = raw else {
        return Err(Reply::bad_param("缺少 dir"));
    };
    let dir = raw.trim().to_string();
    validate_relative(&dir).map_err(Reply::bad_param)?;
    Ok(dir)
}

/// 追加 source 事件（events.jsonl 只追加）。sources.json 已写回后事件失败按错误返回
/// （同 feature/workspace 事件口径：如实暴露，不回滚数据）。
fn append_source_event(root: &Path, sum: &str, lib: &str, dir: &str, actor: &str) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("lib".to_string(), Value::from(lib));
    refs.insert("dir".to_string(), Value::from(dir));
    let event = Event::new(EventKind::Source, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 显式写操作（P2）：把 `lib → dir` 的库绑定写进 sources.json 的 libs（同名覆盖；
/// exclude 等其余字段原样保留）。docs 目录扫描入图是 M2 的事，bind 现阶段只落协议数据。
/// 项目尚无 `.archmap/` 时按写仓纪律惰性建骨架（exclude 取会话值）；sources.json 在
/// open 口径下允许缺失（契约 §3：缺失按空 exclude），bind 时按「骨架初值 + 会话 exclude」补齐。
/// M2 第 4 轮增补：`dir: null` = 解除该 lib 的绑定（从 libs 移除该键；本来就没绑也照常
/// 返回 ok——幂等），收件箱「文档库绑定失联」候选的「清理」直达动作走这条路径。
fn source_bind(state: &AppState, body: &[u8]) -> Reply {
    let req: SourceBindRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let lib = match normalize_lib(req.lib) {
        Ok(l) => l,
        Err(reply) => return reply,
    };
    let Some(dir) = req.dir else {
        return Reply::bad_param("缺少 dir");
    };
    // dir 三态校验前置（快照 hook 在写锁内、任何校验通过之后——校验失败零写入零入史）。
    let dir = match dir.map(|d| normalize_bind_dir(Some(d))) {
        None => None, // null = 解除绑定
        Some(Ok(d)) => Some(d),
        Some(Err(reply)) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let path = session.root.join(ARCHMAP_DIR).join(SOURCES_FILE);
    let mut sources = match load_sources(&path) {
        Ok(s) => s,
        Err(e) if e.is_not_found() => SourcesFile::with_exclude(session.exclude.clone()),
        Err(e) => return Reply::protocol(e),
    };
    // 写前快照（D17）：校验与读盘全部通过、落盘之前——首建时文件不存在，无批次可建。
    if let Err(reply) = snapshot_before(&session.root, "source/bind", &[path.clone()]) {
        return reply;
    }
    match dir {
        Some(dir) => {
            sources.libs.insert(lib.clone(), dir.clone());
            if let Err(e) = save_sources(&path, &sources) {
                return Reply::protocol(e);
            }
            let sum = format!("绑定 {lib} → {dir}");
            if let Err(reply) = append_source_event(&session.root, &sum, &lib, &dir, &actor) {
                return reply;
            }
        }
        None => {
            // 解除绑定：libs 移除该键（其余字段原样保留）；未绑定也幂等返回。
            sources.libs.remove(&lib);
            if let Err(e) = save_sources(&path, &sources) {
                return Reply::protocol(e);
            }
            let mut refs = BTreeMap::new();
            refs.insert("lib".to_string(), Value::from(lib.clone()));
            refs.insert("dir".to_string(), Value::from(""));
            let event = Event::new(EventKind::Source, &actor, &format!("解除绑定 {lib}"), refs);
            if let Err(e) = append_event(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
                return Reply::protocol(e);
            }
        }
    }
    Reply::ok(json!({
        "ok": true,
        "libs": sources.libs,
        "initialized": initialized,
    }))
}

// ---- M2（第 2 轮）：任务库端点（契约 §task）+ 文档库只读端点（契约 §docs）----

/// 可选标量字段（type/agent）：trim；空白视为未提供 → Ok(None)；超长 bad_param。
fn normalize_optional_text(raw: Option<String>, key: &str) -> Result<Option<String>, Reply> {
    let Some(raw) = raw else { return Ok(None) };
    let t = raw.trim().to_string();
    if t.is_empty() {
        return Ok(None);
    }
    if t.len() > MAX_TEXT_LEN {
        return Err(Reply::bad_param(format!("{key} 超过 {MAX_TEXT_LEN} 字符")));
    }
    Ok(Some(t))
}

/// 枚举字段（stage/tri）：缺省 = 白名单首项（D12-2 兜底）；给出但不在白名单 → bad_param。
fn normalize_enum(raw: Option<String>, key: &str, allowed: &[&str]) -> Result<String, Reply> {
    match normalize_optional_text(raw, key)? {
        None => Ok(allowed[0].to_string()),
        Some(t) => {
            if allowed.contains(&t.as_str()) {
                Ok(t)
            } else {
                Err(Reply::bad_param(format!(
                    "{key} 必须是 {} 之一：{t}",
                    allowed.join(" / ")
                )))
            }
        }
    }
}

/// 任务写端点的 stage 归一（task/create·task/update 共用，D31 反收据）：白名单校验之外
/// 再拒「待验收」——该状态只能由 task/submit 证据复跑全过触发，引擎不提供任何跳过复跑
/// 直接置态的入口（PLAN §13.2-D31）。出「待验收」的人手改（→验证中/已归档等）照常。
fn normalize_stage_writable(raw: Option<String>) -> Result<String, Reply> {
    let stage = normalize_enum(raw, "stage", STAGES)?;
    if stage == STAGE_PENDING_REVIEW {
        return Err(Reply::bad_param(
            "stage 不能直接设为「待验收」：完工后提交完工证据，机器逐条复跑全过才会进入这个阶段",
        ));
    }
    Ok(stage)
}

/// 功能 id 引用列表（planned/actual）：非空项、≤128 字符、去重保序（引用是纯字符串，
/// 不校验功能存在性——功能随时可删，协议数据允许悬空引用，与 layout 孤儿 key 同理）。
fn normalize_feature_refs(raw: Option<Vec<String>>, key: &str) -> Result<Vec<String>, Reply> {
    let Some(items) = raw else { return Ok(Vec::new()) };
    let mut out: Vec<String> = Vec::new();
    for it in items {
        let t = it.trim().to_string();
        if t.is_empty() {
            return Err(Reply::bad_param(format!("{key} 含空项")));
        }
        if t.len() > 128 {
            return Err(Reply::bad_param(format!("{key} 项超过 128 字符：{t}")));
        }
        if !out.contains(&t) {
            out.push(t);
        }
    }
    Ok(out)
}

/// 仓内相对路径列表（files/docs）：单条校验同 files 规则（POSIX 风格仓内相对路径）。
fn normalize_rel_paths(raw: Option<Vec<String>>, key: &str) -> Result<Vec<String>, Reply> {
    match raw {
        None => Ok(Vec::new()),
        Some(items) => normalize_files(Some(items)).map_err(|r| {
            let _ = key;
            r
        }),
    }
}

/// 追加 task 事件（events.jsonl 只追加）。`actor` = 调用方自报署名（缺省「你」）。
/// `agent`（0.1.1 铺垫·事件归因）：领取事件带经办人标识进 `refs.agent`——事件 refs 本就是
/// 自由键值面（读取端 BTreeMap 原样容忍），加键不改任何既有键、零协议版本变化；非领取
/// 路径传 None 不落该键（创建/更新/删除/提交事件形态与此前逐字节同形）。
fn append_task_event(root: &Path, sum: &str, task_id: &str, actor: &str, agent: Option<&str>) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("task".to_string(), Value::from(task_id));
    if let Some(agent) = agent {
        refs.insert("agent".to_string(), Value::from(agent));
    }
    let event = Event::new(EventKind::Task, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 任务正文上限（自由 markdown；防止误传整仓文本把协议文件撑爆）。
const MAX_TASK_BODY: usize = 256 * 1024;

fn normalize_body(raw: Option<String>) -> Result<Option<String>, Reply> {
    match raw {
        None => Ok(None),
        Some(b) => {
            if b.len() > MAX_TASK_BODY {
                return Err(Reply::bad_param(format!("body 超过 {MAX_TASK_BODY} 字节")));
            }
            Ok(Some(b))
        }
    }
}

#[derive(Debug, Deserialize)]
struct TaskRequest {
    project: Option<String>,
    id: Option<String>,
    title: Option<String>,
    #[serde(rename = "type")]
    task_type: Option<String>,
    stage: Option<String>,
    tri: Option<String>,
    planned: Option<Vec<String>>,
    actual: Option<Vec<String>>,
    files: Option<Vec<String>>,
    agent: Option<String>,
    docs: Option<Vec<String>>,
    /// 覆盖声明（M3 R1a D32）：`<功能id>:<验收条目id>` 列表。update 三态：缺省不动 /
    /// null 或空数组清除 / 数组设置（成员过格式与引用存在校验）；create 缺省未声明。
    #[serde(default, deserialize_with = "double_option_list")]
    covers: Option<Option<Vec<String>>>,
    body: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。不算可更新字段。
    actor: Option<String>,
}

fn task_target(state: &AppState, req: &TaskRequest) -> Result<crate::state::Session, Reply> {
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Err(Reply::bad_param("缺少 project"));
    };
    match lookup_session(state, &project) {
        Ok(s) => Ok(s),
        Err(reply) => Err(reply),
    }
}

/// covers 成员校验（M3 R1a D32，task create·update 写端点）：非空、恰含一个 `:`、
/// 两段各自非空（`<功能id>:<验收条目id>`），且引用存在——功能 id 在 features.json 上
/// 存在、该功能上存在该验收条目 id，任一不满足 → bad_param（采纳链路由前端保证先写
/// 验收条目再写任务）。人手直编绕过端点不受限：读侧容忍失联引用（原样返回，「条目
/// 已不存在」的标注在呈现面做）；去重保序。
fn normalize_covers(raw: &[String], features: &FeaturesFile) -> Result<Vec<String>, Reply> {
    let mut out: Vec<String> = Vec::new();
    for it in raw {
        let t = it.trim().to_string();
        if t.is_empty() {
            return Err(Reply::bad_param("covers 含空项"));
        }
        if t.len() > 128 {
            return Err(Reply::bad_param(format!("covers 项超过 128 字符：{t}")));
        }
        let parts: Vec<&str> = t.split(':').collect();
        if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
            return Err(Reply::bad_param(format!(
                "covers 成员格式非法（应为 <功能id>:<验收条目id>）：{t}"
            )));
        }
        let (fid, aid) = (parts[0], parts[1]);
        let exists = features
            .features
            .iter()
            .find(|f| f.id == fid)
            .is_some_and(|f| f.acceptance.as_ref().is_some_and(|list| list.iter().any(|a| a.id == aid)));
        if !exists {
            return Err(Reply::bad_param(format!(
                "covers 引用不存在：功能 {fid} 上没有验收条目 {aid}（先写验收条目再写任务）"
            )));
        }
        if !out.contains(&t) {
            out.push(t);
        }
    }
    Ok(out)
}

/// 从请求字段装配任务（create 用；缺省字段按协议兜底）。covers 不在此装配——
/// 引用存在性校验要查 features.json（惰性建骨架后），由 create 在锁内另行归一。
fn task_from_request(req: &TaskRequest) -> Result<Task, Reply> {
    let title = match normalize_name(req.title.clone()) {
        Ok(t) => t,
        Err(reply) => return Err(reply),
    };
    let task_type = match normalize_optional_text(req.task_type.clone(), "type")? {
        None => String::new(),
        Some(t) => t,
    };
    let stage = normalize_stage_writable(req.stage.clone())?;
    let tri = normalize_enum(req.tri.clone(), "tri", TRIS)?;
    let agent = match normalize_optional_text(req.agent.clone(), "agent")? {
        None => archmap_core::protocol::tasks::AGENT_DEFAULT.to_string(),
        Some(a) => a,
    };
    let planned = normalize_feature_refs(req.planned.clone(), "planned")?;
    let actual = normalize_feature_refs(req.actual.clone(), "actual")?;
    let files = normalize_files(req.files.clone().or(Some(Vec::new())))?;
    let docs = normalize_rel_paths(req.docs.clone(), "docs")?;
    let body = normalize_body(req.body.clone())?.unwrap_or_default();
    Ok(Task {
        id: String::new(),
        title,
        task_type,
        stage,
        tri,
        planned,
        actual,
        files,
        agent,
        docs,
        covers: None,
        evidence: None,
        body,
    })
}

/// GET /api/tasks?project=&stage=&tri=（只读）：任务库列表。stage/tri 可选过滤
/// （值必须在白名单内）。只读项目 / 尚未初始化 / 目录缺失 → 空列表。
fn tasks_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let mut stage_filter: Option<&str> = None;
    if let Some(s) = q.get("stage").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !STAGES.contains(&s) {
            return Reply::bad_param(format!(
                "stage 必须是 {} 之一：{s}",
                STAGES.join(" / ")
            ));
        }
        stage_filter = Some(s);
    }
    let mut tri_filter: Option<&str> = None;
    if let Some(s) = q.get("tri").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !TRIS.contains(&s) {
            return Reply::bad_param(format!("tri 必须是 {} 之一：{s}", TRIS.join(" / ")));
        }
        tri_filter = Some(s);
    }
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let tasks = if session.mode == Mode::Initialized {
        match load_tasks(&session.root) {
            Ok(t) => t,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        Vec::new()
    };
    let tasks: Vec<Task> = tasks
        .into_iter()
        .filter(|t| stage_filter.is_none_or(|s| t.stage == s))
        .filter(|t| tri_filter.is_none_or(|s| t.tri == s))
        .collect();
    let total = tasks.len();
    // risk 字段（M3 R3b，D25）：三计数确定性现算逐任务注入——可选字段加字段不改名；
    // 只读现算零写入；协议数据损坏（features/pits/checks/docs 任一）如实 protocol_error。
    let risk_ctx = match task_risk_context(&session) {
        Ok(c) => Some(c),
        Err(reply) => return reply,
    };
    let tasks_json: Vec<Value> = tasks
        .iter()
        .map(|t| {
            let mut v = serde_json::to_value(t).unwrap_or_else(|_| json!({}));
            if let Some(ctx) = &risk_ctx {
                v["risk"] = task_risk_value(task_risk_counts(
                    t,
                    &ctx.features,
                    &ctx.pits,
                    &ctx.entries,
                    &ctx.doc_map,
                ));
            }
            v
        })
        .collect();
    Reply::ok(json!({ "tasks": tasks_json, "total": total }))
}

/// POST /api/task/create（显式写）：新建任务写 `.archmap/tasks/<id>.md` 并追加 task 事件。
/// 只读会话首个写操作惰性建骨架（同 feature/create）。
fn task_create(state: &AppState, body: &[u8]) -> Reply {
    let req: TaskRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match task_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let mut task = match task_from_request(&req) {
        Ok(t) => t,
        Err(reply) => return reply,
    };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    // covers 归一（M3 R1a D32）：create 缺省/null/空 = 未声明；数组过格式与引用存在
    // 校验（查 features.json，须在惰性建骨架之后）。校验失败零写入（任务文件未落盘）。
    task.covers = match req.covers.as_ref() {
        None | Some(None) => None,
        Some(Some(items)) if items.is_empty() => None,
        Some(Some(items)) => {
            let features = match load_features_or_default(
                &session.root.join(ARCHMAP_DIR).join(FEATURES_FILE),
            ) {
                Ok(f) => f,
                Err(reply) => return reply,
            };
            match normalize_covers(items, &features) {
                Ok(v) => (!v.is_empty()).then_some(v),
                Err(reply) => return reply,
            }
        }
    };
    let existing = match load_tasks(&session.root) {
        Ok(t) => t,
        Err(e) => return Reply::protocol(e),
    };
    task.id = next_task_id(&existing);
    let sum = format!("创建任务「{}」", task.title);
    let path = match task_file_path(&session.root, &task.id) {
        Some(p) => p,
        None => return Reply::bad_param(format!("任务 id 不能用作文件名：{}", task.id)),
    };
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &compose_task(&task)) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_task_event(&session.root, &sum, &task.id, &actor, None) {
        return reply;
    }
    Reply::ok(json!({ "id": task.id, "initialized": initialized }))
}

/// POST /api/task/update（显式写）：按 id 更新任务；给出的字段覆盖，缺省字段不动
/// （body 同理：给字符串才替换正文）。未知字段/注释/其余正文逐字节保留。
/// 项目未初始化 ⇒ 任务必然不存在 ⇒ task_not_found，不建骨架。
fn task_update(state: &AppState, body: &[u8]) -> Reply {
    let req: TaskRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match task_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    if req.title.is_none()
        && req.task_type.is_none()
        && req.stage.is_none()
        && req.tri.is_none()
        && req.planned.is_none()
        && req.actual.is_none()
        && req.files.is_none()
        && req.agent.is_none()
        && req.docs.is_none()
        && req.covers.is_none()
        && req.body.is_none()
    {
        return Reply::bad_param("至少提供一个可更新字段（title/type/stage/tri/planned/actual/files/agent/docs/covers/body）");
    }
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_task(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    // 校验全部通过后才动文档（校验失败零写入）。
    let title = match &req.title {
        Some(_) => match normalize_name(req.title.clone()) {
            Ok(t) => Some(t),
            Err(reply) => return reply,
        },
        None => None,
    };
    let task_type = match normalize_optional_text(req.task_type.clone(), "type") {
        Ok(None) => None,
        Ok(Some(t)) => Some(t),
        Err(reply) => return reply,
    };
    let stage = match &req.stage {
        Some(_) => match normalize_stage_writable(req.stage.clone()) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let tri = match &req.tri {
        Some(_) => match normalize_enum(req.tri.clone(), "tri", TRIS) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let agent = match normalize_optional_text(req.agent.clone(), "agent") {
        Ok(None) => None,
        Ok(Some(a)) => Some(a),
        Err(reply) => return reply,
    };
    let planned = match &req.planned {
        Some(_) => match normalize_feature_refs(req.planned.clone(), "planned") {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let actual = match &req.actual {
        Some(_) => match normalize_feature_refs(req.actual.clone(), "actual") {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let files = match &req.files {
        Some(_) => match normalize_files(req.files.clone()) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let docs = match &req.docs {
        Some(_) => match normalize_rel_paths(req.docs.clone(), "docs") {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    // covers 三态（M3 R1a D32）：缺省不动（现有值含失联引用也原样保留——校验只针对
    // 请求给出的成员）；null 或空数组 = 清除（set_null 落 `covers: null`，读侧归一
    // 未声明）；数组 = 设置（过格式与引用存在校验，查 features.json）。
    let covers_edit: Option<Option<Vec<String>>> = match &req.covers {
        None => None,
        Some(inner) => match inner {
            None => Some(None),
            Some(items) if items.is_empty() => Some(None),
            Some(items) => {
                let features = match load_features_or_default(
                    &session.root.join(ARCHMAP_DIR).join(FEATURES_FILE),
                ) {
                    Ok(f) => f,
                    Err(reply) => return reply,
                };
                match normalize_covers(items, &features) {
                    Ok(v) => Some((!v.is_empty()).then_some(v)),
                    Err(reply) => return reply,
                }
            }
        },
    };
    let body_text = match normalize_body(req.body.clone()) {
        Ok(None) => None,
        Ok(Some(b)) => Some(b),
        Err(reply) => return reply,
    };
    // 以现有文档为事实源装配更新后的任务（frontmatter 只改给出的字段）。
    let mut current = Task::from_doc(&doc, &id);
    if let Some(t) = title {
        current.title = t;
    }
    if let Some(t) = task_type {
        current.task_type = t;
    }
    if let Some(s) = stage {
        current.stage = s;
    }
    if let Some(s) = tri {
        current.tri = s;
    }
    if let Some(a) = agent {
        current.agent = a;
    }
    if let Some(v) = planned {
        current.planned = v;
    }
    if let Some(v) = actual {
        current.actual = v;
    }
    if let Some(v) = files {
        current.files = v;
    }
    if let Some(v) = docs {
        current.docs = v;
    }
    let mut covers_clear = false;
    if let Some(edit) = covers_edit {
        match edit {
            Some(list) => current.covers = Some(list),
            None => {
                current.covers = None;
                covers_clear = true;
            }
        }
    }
    let mut doc = doc;
    apply_update(&mut doc, &current);
    if covers_clear {
        doc.set_null("covers");
    }
    if let Some(b) = body_text {
        doc.set_body(&b);
    }
    // 写前快照（D17）：删除/改写前保原文。
    if let Err(reply) = snapshot_before(&session.root, "task/update", &[path.clone()]) {
        return reply;
    }
    let sum = format!("更新任务「{}」", current.title);
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_task_event(&session.root, &sum, &id, &actor, None) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// POST /api/task/delete（显式写）：按 id 删除任务文件并追加 task 事件。
/// 项目未初始化同 update 直接 task_not_found。
fn task_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: TaskRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match task_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_task(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let title = doc.title().unwrap_or_default();
    // 写前快照（D17）：删除类操作快照被删文件全文（回收站恢复的依据）。
    if let Err(reply) = snapshot_before(&session.root, "task/delete", &[path.clone()]) {
        return reply;
    }
    if let Err(e) = std::fs::remove_file(&path) {
        return Reply::protocol(archmap_core::protocol::ProtocolError::Io { path, source: e });
    }
    let sum = format!("删除任务「{title}」");
    if let Err(reply) = append_task_event(&session.root, &sum, &id, &actor, None) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

// ---- M3 R1b：工单上下文包（D23，契约 §task/workorder）——任务详情面板与 claim 的数据源 ----

/// 坑是否「在路上」：挂载命中任务的作用范围（D23「planned/actual 功能与 files 关联的
/// 未修坑」的确定性口径）——① `feature:<fid>`（或裸 id，坑库读侧容忍口径）命中
/// planned ∪ actual；② `file:<relpath>` 精确命中任务 files[]；③ `dir:<relpath>` 按
/// `/` 段对齐前缀命中任务 files[] 所在目录（`dir:` 空内容段 = 项目根，命中一切）。
/// 纯函数：R3b 的任务卡风险角标「N 坑」计数复用同口径（D25 同源）。
fn pit_on_task(pit_mounts: &[String], planned_actual: &[String], files: &[String]) -> bool {
    for m in pit_mounts {
        if let Some(fid) = m.strip_prefix("feature:").or_else(|| {
            // 裸功能 id（手编容忍形态）：不含前缀且不在 dir:/file: 前缀形态里的才按功能 id 认。
            let not_key = !m.contains(':');
            not_key.then_some(m)
        }) {
            if planned_actual.iter().any(|f| f == fid) {
                return true;
            }
            continue;
        }
        if let Some(rel) = m.strip_prefix("file:") {
            if files.iter().any(|f| f == rel) {
                return true;
            }
            continue;
        }
        if let Some(dir) = m.strip_prefix("dir:") {
            if dir.is_empty() || files.iter().any(|f| f == dir || f.starts_with(&format!("{dir}/"))) {
                return true;
            }
        }
    }
    false
}

/// GET /api/task/workorder?project=&id=（只读零写入，D23 现算派生视图——工单文件即接口，
/// tasks/*.md 就是工单，本端点只聚合不落盘）：工单上下文包 = 任务全文 + 相关文档
///（task docs[]，附磁盘存在性——失联如实标注）+ 路上的坑（planned/actual 功能与 files
/// 关联的未修坑，[`pit_on_task`] 口径）+ 体检基线（planned/actual 功能中配置了 check 者：
/// 命令 + 健康四态 + changed 清单，与 GET /api/checks 同一推导纯函数）。claim 响应内嵌
/// 与任务详情面板（R3a/R3b 消费）；skill context_pack 的引擎端点化落点（D23）。
/// 只读 / 未初始化项目任务必然不存在 → task_not_found，不建骨架。
fn task_workorder(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = q.get("id").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if session.mode != Mode::Initialized {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    }
    let tasks = match load_tasks(&session.root) {
        Ok(t) => t,
        Err(e) => return Reply::protocol(e),
    };
    let Some(task) = tasks.iter().find(|t| t.id == *id) else {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    };
    match workorder_value(&session, task) {
        Ok(v) => Reply::ok(v),
        Err(reply) => reply,
    }
}

/// 工单上下文包现算（D23 现算派生视图，GET /api/task/workorder 与 task/claim 响应内嵌
/// 共用同一实现——两处消费面同源零漂移）：任务全文 + docs 存在性 + 路上的坑 + 体检基线。
/// 只读零写入（不触发扫描、不落 events）。
fn workorder_value(session: &Session, task: &Task) -> Result<Value, Reply> {
    // 相关文档：task docs[] 逐条 + 磁盘存在性（失联如实标注，不静默）。
    let docs: Vec<Value> = task
        .docs
        .iter()
        .map(|d| json!({ "path": d, "exists": session.root.join(d).is_file() }))
        .collect();
    // 路上的坑：未修坑 ∩（planned ∪ actual 功能挂载 ∪ files 挂载），坑库字典序。
    let pits = match load_pits(&session.root) {
        Ok(p) => p,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let mut planned_actual = task.planned.clone();
    for a in &task.actual {
        if !planned_actual.contains(a) {
            planned_actual.push(a.clone());
        }
    }
    let pits: Vec<&Pit> = pits
        .iter()
        .filter(|p| p.state == "未修" && pit_on_task(&p.mounts, &planned_actual, &task.files))
        .collect();
    let pit_values: Vec<Value> = pits
        .iter()
        .map(|p| serde_json::to_value(p).unwrap_or_else(|_| json!({})))
        .collect();
    // 体检基线：planned ∪ actual 中配置了 check 的功能，健康推导与 GET /api/checks 同源。
    let dir = session.root.join(ARCHMAP_DIR);
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return Err(reply),
    };
    let entries = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((v, _)) => v,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let docs_scan = match scan_docs(&session.root) {
        Ok((v, _)) => v,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let doc_map = docs_by_feature(&docs_scan);
    let mut checks: Vec<Value> = Vec::new();
    for fid in &planned_actual {
        let Some(f) = features.features.iter().find(|f| &f.id == fid) else {
            continue; // 失联引用容忍（手编 planned 指向已删功能）：工单如实不列，不报错
        };
        let Some(check_cmd) = f.check.as_deref() else {
            continue; // 未配置 check 的功能不进体检基线（同 GET /api/checks 口径）
        };
        let records_f = entries_for(&entries, &f.id, None);
        let git_changes = health_base_commit(&records_f)
            .as_deref()
            .and_then(|c| git_changes_since(&session.root, c));
        let mut file_mtimes: BTreeMap<String, u64> = BTreeMap::new();
        for file in &f.files {
            let m = mtime_secs_of(&session.root.join(file)).max(0) as u64;
            file_mtimes.insert(file.clone(), m);
        }
        let empty_docs: Vec<(String, u64)> = Vec::new();
        let docs_f = doc_map.get(&f.id).unwrap_or(&empty_docs);
        let health = derive_health(
            &FeatureRef { id: &f.id, name: &f.name, check: check_cmd },
            &HealthInput {
                records: &records_f,
                files: &f.files,
                git_changes: git_changes.as_ref(),
                docs: docs_f,
                file_mtimes: &file_mtimes,
            },
        );
        // 工单包的体检行不带 conflict（D27 定稿呈现=画布黄条+功能抽屉+收件箱候选三面；
        // 工单包不是定稿消费面，不扩散字段面）。
        let mut v = health_value(&health, None);
        v["check"] = Value::from(check_cmd);
        checks.push(v);
    }
    let task_value = serde_json::to_value(task).unwrap_or_else(|_| json!({}));
    Ok(json!({
        "project": path_string(&session.root),
        "task": task_value,
        "docs": docs,
        "pits": pit_values,
        "checks": checks,
    }))
}

// ---- M3 R3b：任务卡风险预览（D25，契约 §tasks risk 字段）——三计数纯函数现算 ----

/// D25 三计数（全确定性现算、零落盘——**风险挂结构不挂意图**：波及只能从挂载文件算）：
/// **动 N 文件** = 任务 `files[]` ∪ `planned[]` 功能挂载文件（去重计数）；
/// **N 坑** = 路上的坑条数（`state=未修` 且 [`pit_on_task`] 命中 planned∪actual ∪ files
/// ——与工单包「路上的坑」同一集合同源零漂移）；
/// **N 文档过期** = `planned[]` 功能的归属文档中 mtime 晚于该功能最近一次**体检通过**
/// 记录者（跨功能按路径去重；§11.9 三判据③同款口径）——该功能**无通过记录**（未配置
/// check 或零记录）→ 按 **0 计入**（D25 定稿：「过期」= 晚于通过基线，无基线的风险由
/// 健康徽标待复检/失败态表达、不在本计数重复，角标 title 如实注明）。
/// 纯函数：输入全由端点侧装配（文档 mtime 已在 docs_by_feature 内），cargo 单测守门。
fn task_risk_counts(
    task: &Task,
    features: &[Feature],
    pits: &[Pit],
    entries: &[CheckEntry],
    docs_by_feature: &BTreeMap<String, Vec<(String, u64)>>,
) -> (usize, usize, usize) {
    // 动 N 文件：任务 files ∪ planned 功能挂载文件（BTreeSet 去重；planned 失联引用容忍
    // ——引用已删功能不炸，其挂载文件自然不计，同工单包口径）。
    let mut file_set: BTreeSet<String> = task.files.iter().cloned().collect();
    for fid in &task.planned {
        if let Some(f) = features.iter().find(|f| &f.id == fid) {
            file_set.extend(f.files.iter().cloned());
        }
    }
    // N 坑：与 workorder_value 的「路上的坑」同一集合（planned∪actual 去重 + task.files）。
    let mut planned_actual = task.planned.clone();
    for a in &task.actual {
        if !planned_actual.contains(a) {
            planned_actual.push(a.clone());
        }
    }
    let pit_count = pits
        .iter()
        .filter(|p| p.state == "未修" && pit_on_task(&p.mounts, &planned_actual, &task.files))
        .count();
    // N 文档过期：planned 功能逐个比对归属文档 mtime 与最近一次通过记录时刻。
    let mut stale: BTreeSet<String> = BTreeSet::new();
    for fid in &task.planned {
        let records = entries_for(entries, fid, None);
        let Some(base) = records.iter().rev().find_map(|e| e.run().filter(|r| r.ok)) else {
            continue; // 无通过记录：按 0 计入（D25 定稿口径，非跳过报错）
        };
        let base_secs = rfc3339_secs(&base.at).unwrap_or(0).max(0) as u64;
        if let Some(docs) = docs_by_feature.get(fid) {
            for (path, m) in docs {
                if *m > base_secs {
                    stale.insert(path.clone());
                }
            }
        }
    }
    (file_set.len(), pit_count, stale.len())
}

/// risk 响应字段（契约 §tasks：三键 files / pits / stale_docs，非负整数；只读现算零落盘）。
fn task_risk_value(counts: (usize, usize, usize)) -> Value {
    json!({ "files": counts.0, "pits": counts.1, "stale_docs": counts.2 })
}

/// 三计数输入装配（端点侧对每项目读一次，逐任务复用喂 [`task_risk_counts`] 纯函数）：
/// features.json / pits / checks.jsonl / 文档索引（归属文档含 mtime）。
struct TaskRiskContext {
    features: Vec<Feature>,
    pits: Vec<Pit>,
    entries: Vec<CheckEntry>,
    doc_map: BTreeMap<String, Vec<(String, u64)>>,
}

fn task_risk_context(session: &Session) -> Result<TaskRiskContext, Reply> {
    let dir = session.root.join(ARCHMAP_DIR);
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return Err(reply),
    };
    let pits = match load_pits(&session.root) {
        Ok(p) => p,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let entries = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((v, _)) => v,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let docs_scan = match scan_docs(&session.root) {
        Ok((v, _)) => v,
        Err(e) => return Err(Reply::protocol(e)),
    };
    Ok(TaskRiskContext {
        features: features.features,
        pits,
        entries,
        doc_map: docs_by_feature(&docs_scan),
    })
}

// ---- M3 R3a：派单流转（D24/D31，契约 §task/claim·submit）——claim/submit 状态机与完工证据复跑判定 ----

/// 领取/提交的自报执行者标识缺省值（D24：参数自报，本地单机引擎不认证、如实记录；
/// claimant 缺省或空白落此值，与收件箱候选 `by` 缺省「agent」同口径）。
const CLAIMANT_DEFAULT: &str = "agent";

#[derive(Debug, Deserialize)]
struct TaskClaimRequest {
    project: Option<String>,
    id: Option<String>,
    /// 自报执行者标识（D24：参数自报，引擎不认证、如实记录）。
    claimant: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。与 claimant 分工：
    /// claimant 是经办人（落工单 agent 字段 + 事件 `refs.agent`），actor 是这笔事件记在谁名下。
    actor: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TaskSubmitRequest {
    project: Option<String>,
    id: Option<String>,
    claimant: Option<String>,
    /// 超时秒数（单值适用清单全部条目；缺省 60、1–600，越界 bad_param，D31）。
    timeout_secs: Option<u64>,
    /// 证据声明集（D31：必带非空数组；每条 cmd/exit/note 三字段，逐条人工校验给精确
    /// bad_param——缺 note 的声明行按反收据条款拒绝）。
    evidence: Option<Vec<Value>>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。本次复跑的 check 事件
    /// 与提交 task 事件同署名。
    actor: Option<String>,
}

/// evidence 落档列表项（D31「任务 md frontmatter 增可选 evidence: 列表落档最终清单」）：
/// 单行紧凑 JSON、键序固定 cmd/exit/at/ref/note（struct 序列化保声明序 = 确定性写路径）；
/// exit = 引擎复跑退出码（以引擎为准——申报值与复跑值的比对留痕在响应与 check 事件 sum）；
/// ref = `<功能id>`（功能级）或 `<功能id>:<验收条目id>`（条目级）。
#[derive(Serialize)]
struct EvidenceItem<'a> {
    cmd: &'a str,
    exit: Option<i32>,
    at: &'a str,
    #[serde(rename = "ref")]
    ref_id: &'a str,
    note: &'a str,
}

/// POST /api/task/claim（显式写，M3 R3a，D24/D23）：领取任务——前置校验 `tri=可派发` 且
/// `agent=待派发`（或空），不满足 → 409 `task_state_conflict`（零写入）；通过则写
/// `agent=<claimant>`（缺省「agent」）+ `stage=实现中` + `task` 事件（sum「领取任务」；
/// 0.1.1 铺垫起事件带 `refs.agent` = 经办人），
/// 落盘走 task/update 同一写路径（apply_update/写前快照/事件管线，history 快照自动覆盖）。
/// 响应内嵌工单上下文包（`workorder` = GET /api/task/workorder 同一现算实现，D23 claim
/// 消费面：一次往返拿全）。项目未初始化 ⇒ 任务必然不存在 ⇒ task_not_found 不建骨架。
fn task_claim(state: &AppState, body: &[u8]) -> Reply {
    let req: TaskClaimRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let claimant = req
        .claimant
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| CLAIMANT_DEFAULT.to_string());
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_task(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let mut current = Task::from_doc(&doc, &id);
    // 前置校验（D24 状态机）：可派发且未派发才可领，不满足 → task_state_conflict（409）。
    let unassigned = current.agent.trim().is_empty() || current.agent == "待派发";
    if current.tri != "可派发" || !unassigned {
        return Reply::error(
            409,
            "task_state_conflict",
            format!(
                "任务「{}」现在不能领取：要先分诊为「可派发」且还没有经办人（当前分诊「{}」、经办「{}」）",
                current.title, current.tri, current.agent
            ),
        );
    }
    current.agent = claimant.clone();
    current.stage = "实现中".to_string();
    // 工单包先现算后写盘（现算失败 = 协议数据损坏 → 整个请求失败零写入，如实暴露）。
    let workorder = match workorder_value(&session, &current) {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    // risk 三计数同源现算（M3 R3b，D25「claim 响应内嵌」）：与 GET /api/tasks 同一纯函数
    // 同一输入装配，领取前后值一致（claim 只写 agent/stage，不动挂载结构）。
    let risk = match task_risk_context(&session) {
        Ok(ctx) => task_risk_value(task_risk_counts(
            &current,
            &ctx.features,
            &ctx.pits,
            &ctx.entries,
            &ctx.doc_map,
        )),
        Err(reply) => return reply,
    };
    let mut doc = doc;
    apply_update(&mut doc, &current);
    if let Err(reply) = snapshot_before(&session.root, "task/claim", &[path.clone()]) {
        return reply;
    }
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    let sum = format!("领取任务「{}」", current.title);
    // 领取事件带经办人（0.1.1 铺垫·事件归因）：refs.agent = claimant——外部消费者轮询 task
    // 事件即可知道「这张工单现在在谁手里」，不必再读工单文件。
    if let Err(reply) = append_task_event(&session.root, &sum, &id, &actor, Some(&claimant)) {
        return reply;
    }
    Reply::ok(json!({
        "ok": true,
        "id": id,
        "agent": claimant,
        "stage": "实现中",
        "risk": risk,
        "workorder": workorder,
    }))
}

/// D31 证据声明集：该任务 `covers` 条目的 `check`（只认现存条目——失联引用跳过，D32
/// 「submit_result 证据声明集只认现存条目」）∪ `planned[]`/`actual[]` 功能的
/// `features[].check`。返回 (命令原文, 功能 id, ref) 列表：covers 顺序在前，功能按
/// planned 再 actual 去重；清单 cmd 命中按本列表顺序取第一条（确定性）。
fn evidence_declared_set(task: &Task, features: &FeaturesFile) -> Vec<(String, String, String)> {
    let mut out: Vec<(String, String, String)> = Vec::new();
    for cover in task.covers.iter().flatten() {
        let Some((fid, aid)) = cover.split_once(':') else { continue };
        let Some(f) = features.features.iter().find(|f| f.id == fid) else { continue };
        let Some(a) = f.acceptance.as_ref().and_then(|l| l.iter().find(|a| a.id == aid)) else {
            continue;
        };
        if let Some(cmd) = a.check.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            out.push((cmd.to_string(), fid.to_string(), cover.clone()));
        }
    }
    let mut seen: Vec<&str> = Vec::new();
    for fid in task.planned.iter().chain(task.actual.iter()) {
        if seen.contains(&fid.as_str()) {
            continue;
        }
        seen.push(fid.as_str());
        let Some(f) = features.features.iter().find(|f| &f.id == fid) else { continue };
        if let Some(cmd) = f.check.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            out.push((cmd.to_string(), fid.clone(), fid.clone()));
        }
    }
    out
}

/// POST /api/task/submit（显式写，M3 R3a，D24/D31）：提交完工证据。
/// 前置校验（不满足即拒、**不进 D31 复跑**）：`stage=实现中` 且 claimant 与 `agent` 一致
/// （防误提交他人工单）→ 否则 409 `task_state_conflict`；证据清单三字段逐条校验——cmd 必须
/// 命中声明集（引擎绝不执行未声明命令）、exit 整数、note 非空（= 命令输出引用；无引用的
/// 声明行按反收据条款拒绝）；`timeout_secs` 单值 1–600；全部校验先于任何子进程启动。
/// D31 复跑判定：引擎对清单**逐条自己复跑**（复用 checks/run 全套安全闸门与超时强杀；复跑
/// 即真实体检运行——checks.jsonl 如实追加 + `check` 事件），以引擎复跑退出码判定、不采信
/// 申报值（不一致在响应与事件 sum 如实标注「以引擎为准」）；全部 ok → 写 `stage=待验收` +
/// evidence 落档 + `task` 事件（sum「提交待验收」）；有失败/未运行/超时 → 200
/// `accepted:false` 逐条如实返回，状态不动（任务留实现中、任务 md 零改动；复跑记录照常
/// 留档）。agent 不得口头宣布完成：完成只由 `stage=待验收` 表达，引擎不提供任何跳过复跑
/// 直接置态的入口。
fn task_submit(state: &AppState, body: &[u8]) -> Reply {
    let req: TaskSubmitRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let claimant = req
        .claimant
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| CLAIMANT_DEFAULT.to_string());
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let timeout_secs = match req.timeout_secs {
        None => DEFAULT_TIMEOUT_SECS,
        Some(n) if (1..=MAX_TIMEOUT_SECS).contains(&n) => n,
        Some(n) => {
            return Reply::bad_param(format!(
                "timeout_secs 必须在 1–{MAX_TIMEOUT_SECS} 秒之间：{n}"
            ))
        }
    };
    // 清单本体（D31：必带非空数组——无清单不受理，反收据）。
    let Some(raw_items) = req.evidence.filter(|v| !v.is_empty()) else {
        return Reply::bad_param(
            "缺少证据清单（evidence 非空数组）：完工证据必须逐条附体检命令、申报退出码与运行记录引用",
        );
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}"));
    }
    let dir = session.root.join(ARCHMAP_DIR);
    // 前置校验与清单校验在一个短临界区里做完（跑命令不持写锁，同 checks/run 锁纪律）。
    let entries = {
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let (_path, doc) = match find_task(&session.root, &id) {
            Ok(Some(hit)) => hit,
            Ok(None) => return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}")),
            Err(e) => return Reply::protocol(e),
        };
        let current = Task::from_doc(&doc, &id);
        // 前置校验（D24）：stage=实现中 且 claimant 与 agent 一致，不满足 → task_state_conflict。
        if current.stage != "实现中" || current.agent != claimant {
            return Reply::error(
                409,
                "task_state_conflict",
                format!(
                    "任务「{}」现在不能这样提交：要在「实现中」阶段、且由领取时的经办人提交（当前阶段「{}」、经办「{}」、本次申报「{}」）",
                    current.title, current.stage, current.agent, claimant
                ),
            );
        }
        let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
            Ok(f) => f,
            Err(reply) => return reply,
        };
        // 声明集（D31）：covers 条目 check ∪ planned/actual 功能 check；三者皆空 → bad_param。
        let declared = evidence_declared_set(&current, &features);
        let no_scope = current.covers.as_ref().map_or(true, |c| c.is_empty())
            && current.planned.is_empty()
            && current.actual.is_empty();
        if no_scope {
            return Reply::bad_param(
                "工单未声明作用范围（planned/actual 与 covers 皆空）：请先声明要影响的功能或要覆盖的验收条目",
            );
        }
        // 逐条校验清单（全部通过才启动任何子进程，同 checks/run「校验先于任何子进程启动」）。
        let mut entries: Vec<(String, String, String, i64, String)> = Vec::new();
        for (i, raw) in raw_items.iter().enumerate() {
            let no = i + 1;
            let Some(obj) = raw.as_object() else {
                return Reply::bad_param(format!(
                    "证据清单第 {no} 条必须是对象（cmd/exit/note 三字段）"
                ));
            };
            let Some(cmd) = obj.get("cmd").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
            else {
                return Reply::bad_param(format!("证据清单第 {no} 条缺 cmd（体检命令原文）"));
            };
            let Some(exit) = obj.get("exit").and_then(Value::as_i64) else {
                return Reply::bad_param(format!(
                    "证据清单第 {no} 条缺 exit（agent 申报退出码，整数——引擎只留档比对，判定以复跑为准）"
                ));
            };
            let Some(note) = obj.get("note").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
            else {
                return Reply::bad_param(format!(
                    "证据清单第 {no} 条缺 note（命令输出引用：会话日志/终端留档位置）——无输出引用的声明行不受理；命令全文留运行记录，不写入工单"
                ));
            };
            // cmd 必须命中声明集（trim 后精确匹配；声明集外命令一律拒，引擎绝不执行未声明命令）。
            let Some((dcmd, fid, ref_id)) = declared.iter().find(|(c, _, _)| c == cmd) else {
                return Reply::bad_param(format!(
                    "证据清单第 {no} 条的命令不在声明集内：{cmd}——声明集 = covers 条目的体检命令 ∪ planned/actual 功能的体检命令"
                ));
            };
            // 运行前对声明值再过安全校验（手编 features.json 绕过声明校验的，运行闸门照拦）。
            if let Err(m) = validate_check_cmd(dcmd) {
                return Reply::bad_param(format!("声明集命令不合法（功能 {fid}）：{m}"));
            }
            entries.push((dcmd.clone(), fid.clone(), ref_id.clone(), exit, note.to_string()));
        }
        entries
    };
    // D31 复跑判定：逐条引擎自己复跑（真实体检运行，checks.jsonl 照常留档）。
    let mut records: Vec<CheckEntry> = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((r, _)) => r,
        Err(e) => return Reply::protocol(e),
    };
    let docs_scan = match scan_docs(&session.root) {
        Ok((v, _)) => v,
        Err(e) => return Reply::protocol(e),
    };
    let doc_map = docs_by_feature(&docs_scan);
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let mut results: Vec<Value> = Vec::new();
    let mut archived: Vec<String> = Vec::new();
    let mut all_ok = true;
    for (cmd, fid, ref_id, declared_exit, note) in &entries {
        let Some(f) = features.features.iter().find(|f| &f.id == fid) else {
            return Reply::protocol(ProtocolError::Format {
                path: dir.join(FEATURES_FILE),
                line: 0,
                message: format!("声明集指向的功能 {fid} 在复跑期间已被移除（可能为并发改动）"),
            });
        };
        let a = ref_id.split_once(':').and_then(|(_, aid)| {
            f.acceptance.as_ref().and_then(|l| l.iter().find(|x| x.id == aid))
        });
        let (record, outcome) = match run_and_record_check(
            &session,
            &dir,
            f,
            a,
            cmd,
            timeout_secs,
            Some(*declared_exit),
            Some(&id),
            &mut records,
            &doc_map,
            &actor,
        ) {
            Ok(v) => v,
            Err(reply) => return reply,
        };
        if !outcome.ok {
            all_ok = false;
        }
        let mismatch = outcome.exit != i32::try_from(*declared_exit).ok();
        results.push(json!({
            "cmd": record.cmd,
            "ref": ref_id,
            "note": note,
            "declared_exit": declared_exit,
            "exit": outcome.exit,
            "ok": outcome.ok,
            "timeout": outcome.timeout,
            "mismatch": mismatch,
            "changed": record.changed,
            "at": record.at,
            // 输出只随当次响应回传（截断尾部），不落盘（同 checks/run）。
            "stdout": outcome.stdout,
            "stderr": outcome.stderr,
        }));
        archived.push(
            serde_json::to_string(&EvidenceItem {
                cmd: &record.cmd,
                exit: outcome.exit,
                at: &record.at,
                ref_id,
                note,
            })
            .unwrap_or_default(),
        );
    }
    if !all_ok {
        // 失败/未运行/超时：不置待验收、任务 md 零改动（复跑记录已在 checks.jsonl 留档）。
        return Reply::ok(json!({
            "ok": true,
            "accepted": false,
            "id": id,
            "stage": "实现中",
            "results": results,
        }));
    }
    // 全过才置「待验收」：evidence 落档最终清单 + stage 写回 + task 事件（D31 反收据：
    // 该状态只能由引擎复跑全过触发）。
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_task(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "task_not_found", format!("任务 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let mut next = Task::from_doc(&doc, &id);
    // 终态回写前复核（0.2.1 审查#2 中清偿）：复跑命令不持锁，期间任务可能被归档/改派/重领；
    // 状态或经办人已变就不能盖成「待验收」，按同一 409 语义拒绝（复跑结果不落档）。
    if next.stage != "实现中" || next.agent != claimant {
        return Reply::error(
            409,
            "task_state_conflict",
            format!(
                "任务「{}」在复跑期间被改动（当前阶段「{}」、经办「{}」），提交未生效——请核对后重新提交",
                next.title, next.stage, next.agent
            ),
        );
    }
    next.stage = "待验收".to_string();
    next.evidence = Some(archived);
    let mut doc = doc;
    apply_update(&mut doc, &next);
    if let Err(reply) = snapshot_before(&session.root, "task/submit", &[path.clone()]) {
        return reply;
    }
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    let sum = format!("提交待验收「{}」", next.title);
    if let Err(reply) = append_task_event(&session.root, &sum, &id, &actor, None) {
        return reply;
    }
    Reply::ok(json!({
        "ok": true,
        "accepted": true,
        "id": id,
        "stage": "待验收",
        "results": results,
    }))
}

// ---- M3 R1b：需求库 specs/*.md（D22，契约 §specs）——文档库「需求」类型的协议数据源 ----

fn append_spec_event(root: &Path, sum: &str, spec_id: &str, actor: &str) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("spec".to_string(), Value::from(spec_id));
    let event = Event::new(EventKind::Spec, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

#[derive(Debug, Deserialize)]
struct SpecRequest {
    project: Option<String>,
    id: Option<String>,
    title: Option<String>,
    #[serde(rename = "type")]
    spec_type: Option<String>,
    status: Option<String>,
    mounts: Option<Vec<String>>,
    body: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。不算可更新字段。
    actor: Option<String>,
}

fn spec_target(state: &AppState, req: &SpecRequest) -> Result<crate::state::Session, Reply> {
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Err(Reply::bad_param("缺少 project"));
    };
    match lookup_session(state, &project) {
        Ok(s) => Ok(s),
        Err(reply) => Err(reply),
    }
}

/// GET /api/specs?project=&type=&feature=（只读）：需求库列表。`type` 精确过滤（自由
/// 文本无白名单）；`feature` 按挂载过滤（mounts 含 `feature:<id>` 或裸 id，坑库同款
/// 容忍口径）。只读项目 / 尚未初始化 / 目录缺失（0.2.0 旧项目 / 首个 create 前）→ 空表。
fn specs_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let type_filter = q.get("type").map(|s| s.trim()).filter(|s| !s.is_empty());
    let feature_filter = q.get("feature").map(|s| s.trim()).filter(|s| !s.is_empty());
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let specs = if session.mode == Mode::Initialized {
        match load_specs(&session.root) {
            Ok(s) => s,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        Vec::new()
    };
    let specs: Vec<Spec> = specs
        .into_iter()
        .filter(|s| type_filter.is_none_or(|t| s.spec_type == t))
        .filter(|s| {
            feature_filter.is_none_or(|fid| {
                s.mounts.iter().any(|m| m.strip_prefix("feature:").unwrap_or(m) == fid)
            })
        })
        .collect();
    let total = specs.len();
    let body = serde_json::to_value(&specs).unwrap_or_else(|_| json!([]));
    Reply::ok(json!({ "specs": body, "total": total }))
}

/// POST /api/spec/create（显式写，D22）：新建需求写 `.archmap/specs/<id>.md` 并追加
/// `spec` 事件。写白名单 / 写锁 / 惰性建骨架 / 确定性字节全套同 task 惯例；specs 目录
/// **不进 init 骨架**（0.2.1 新目录，首个 create 惰性创建，骨架 created 清单与 0.2.0
/// 一致）；新建文件不进写前快照（D17：无内容可保）。
fn spec_create(state: &AppState, body: &[u8]) -> Reply {
    let req: SpecRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match spec_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    // 请求侧校验（不碰盘）：title 必填；type/status 自由文本（空白 = 空）；mounts 同
    // pit 口径三前缀；body 上限 256 KiB。校验全部通过才写盘（失败零写入零入史）。
    let title = match normalize_name(req.title.clone()) {
        Ok(t) => t,
        Err(reply) => return reply,
    };
    let spec_type = match normalize_optional_text(req.spec_type.clone(), "type") {
        Ok(None) => String::new(),
        Ok(Some(t)) => t,
        Err(reply) => return reply,
    };
    let status = match normalize_optional_text(req.status.clone(), "status") {
        Ok(None) => String::new(),
        Ok(Some(t)) => t,
        Err(reply) => return reply,
    };
    let mounts = match normalize_pit_mounts(req.mounts.clone()) {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let body_text = match normalize_body(req.body.clone()) {
        Ok(None) => String::new(),
        Ok(Some(b)) => b,
        Err(reply) => return reply,
    };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    // specs 目录惰性创建（骨架不含它——0.2.0 骨架形态零变化）。
    let sdir = specs_dir(&session.root);
    if let Err(e) = std::fs::create_dir_all(&sdir) {
        return Reply::protocol(ProtocolError::Io { path: sdir, source: e });
    }
    let existing = match load_specs(&session.root) {
        Ok(s) => s,
        Err(e) => return Reply::protocol(e),
    };
    let spec = Spec {
        id: next_spec_id(&existing),
        title,
        spec_type,
        status,
        mounts,
        body: body_text,
        // mtime 是 GET 读侧的呈现字段（磁盘真实 mtime 由 load_specs stat）；compose
        // 不写它，新建文件走真实 mtime，构造时 0 即可。
        mtime: 0,
    };
    let sum = format!("创建需求「{}」", spec.title);
    let path = match spec_file_path(&session.root, &spec.id) {
        Some(p) => p,
        None => return Reply::bad_param(format!("需求 id 不能用作文件名：{}", spec.id)),
    };
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &compose_spec(&spec)) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_spec_event(&session.root, &sum, &spec.id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "id": spec.id, "initialized": initialized }))
}

/// POST /api/spec/update（显式写）：按 id 更新需求；给出的字段覆盖，缺省字段不动
///（body 给字符串才替换正文）；手编文件的未知字段/注释/正文逐字节保留。点名不存在
/// 的 spec → 404 `spec_not_found`；项目未初始化 ⇒ 必然不存在 ⇒ 同码且**不建骨架**。
fn spec_update(state: &AppState, body: &[u8]) -> Reply {
    let req: SpecRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match spec_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if req.title.is_none()
        && req.spec_type.is_none()
        && req.status.is_none()
        && req.mounts.is_none()
        && req.body.is_none()
    {
        return Reply::bad_param("至少提供一个可更新字段（title/type/status/mounts/body）");
    }
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "spec_not_found", format!("需求 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_spec(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "spec_not_found", format!("需求 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    // 校验全部通过后才动文档（校验失败零写入）。
    let title = match &req.title {
        Some(_) => match normalize_name(req.title.clone()) {
            Ok(t) => Some(t),
            Err(reply) => return reply,
        },
        None => None,
    };
    let spec_type = match normalize_optional_text(req.spec_type.clone(), "type") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let status = match normalize_optional_text(req.status.clone(), "status") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let mounts = match &req.mounts {
        Some(_) => match normalize_pit_mounts(req.mounts.clone()) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let body_text = match normalize_body(req.body.clone()) {
        Ok(None) => None,
        Ok(Some(b)) => Some(b),
        Err(reply) => return reply,
    };
    // 以现有文档为事实源装配更新后的需求（frontmatter 只改给出的字段；mtime 是读侧
    // 呈现字段，更新装配不关心，传 0——compose/apply_update 都不写它）。
    let mut current = Spec::from_doc(&doc, &id, 0);
    if let Some(t) = title {
        current.title = t;
    }
    if let Some(t) = spec_type {
        current.spec_type = t;
    }
    if let Some(s) = status {
        current.status = s;
    }
    if let Some(v) = mounts {
        current.mounts = v;
    }
    let mut doc = doc;
    apply_spec_update(&mut doc, &current);
    if let Some(b) = body_text {
        doc.set_body(&b);
    }
    // 写前快照（D17）：改写前保原文（specs 是引擎管理的协议文件，有历史）。
    if let Err(reply) = snapshot_before(&session.root, "spec/update", &[path.clone()]) {
        return reply;
    }
    let sum = format!("更新需求「{}」", current.title);
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_spec_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// POST /api/spec/delete（显式写）：按 id 删除需求文件并追加 spec 事件；复删同一 id →
/// 404 `spec_not_found`（项目未初始化同 update 不建骨架）。删除类操作写前快照被删文件
/// 全文（D17 回收站恢复的依据——specs 是引擎管理的协议文件，有历史）。
fn spec_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: SpecRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match spec_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "spec_not_found", format!("需求 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_spec(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "spec_not_found", format!("需求 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let title = doc.title().unwrap_or_default();
    if let Err(reply) = snapshot_before(&session.root, "spec/delete", &[path.clone()]) {
        return reply;
    }
    if let Err(e) = std::fs::remove_file(&path) {
        return Reply::protocol(archmap_core::protocol::ProtocolError::Io { path, source: e });
    }
    let sum = format!("删除需求「{title}」");
    if let Err(reply) = append_spec_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// GET /api/docs?project=（只读）：文档库索引（sources.json `libs.docs` 绑定目录的
/// 全部 md；绑定目录零写入，PLAN §4.9）。绑定缺失 → `bind: null` + 空列表。
fn docs_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let bind = match docsindex::docs_bind_dir(&session.root) {
        Ok(b) => b,
        Err(e) => return Reply::protocol(e),
    };
    let Some(bind) = bind else {
        return Reply::ok(json!({ "bind": null, "docs": [], "total": 0, "skipped": 0 }));
    };
    let (docs, skipped) = match docsindex::scan_docs(&session.root) {
        Ok(r) => r,
        Err(e) => return Reply::protocol(e),
    };
    let total = docs.len();
    let body = serde_json::to_value(&docs).unwrap_or_else(|_| json!([]));
    Reply::ok(json!({ "bind": bind, "docs": body, "total": total, "skipped": skipped }))
}

/// GET /api/doc?project=&path=（只读）：读单篇文档正文。路径必须落在绑定目录内。
fn doc_read(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(path) = q.get("path").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 path");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    match docsindex::read_doc(&session.root, path) {
        Ok(d) => {
            let body = serde_json::to_value(&d).unwrap_or_else(|_| json!({}));
            Reply::ok(body)
        }
        Err(ReadDocError::BadPath(m)) => Reply::bad_param(m),
        Err(ReadDocError::Unbound) => Reply::error(
            404,
            "docs_unbound",
            "该项目没有绑定文档库目录：把存放 markdown 的目录绑定到项目后，这里才能读到文档。",
        ),
        Err(ReadDocError::Protocol(e)) => Reply::protocol(e),
    }
}

// ---- M2（第 3 轮）：坑库端点（契约 §pit）——.archmap/pits/*.md 读写 ----

#[derive(Debug, Deserialize)]
struct PitRequest {
    project: Option<String>,
    id: Option<String>,
    title: Option<String>,
    state: Option<String>,
    mounts: Option<Vec<String>>,
    src: Option<String>,
    verify: Option<u64>,
    life: Option<String>,
    why: Option<String>,
    how: Option<String>,
    /// 三态：缺省不动 / null 清除 / 字符串设置（update 用；create 里 null 等价缺省）。
    #[serde(default, deserialize_with = "double_option")]
    vcmd: Option<Option<String>>,
    body: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。不算可更新字段。
    actor: Option<String>,
}

fn pit_target(state: &AppState, req: &PitRequest) -> Result<crate::state::Session, Reply> {
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Err(Reply::bad_param("缺少 project"));
    };
    match lookup_session(state, &project) {
        Ok(s) => Ok(s),
        Err(reply) => Err(reply),
    }
}

fn append_pit_event(root: &Path, sum: &str, pit_id: &str, actor: &str) -> Result<(), Reply> {
    let mut refs = BTreeMap::new();
    refs.insert("pit".to_string(), Value::from(pit_id));
    let event = Event::new(EventKind::Pit, actor, sum, refs);
    match append_event(&root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 挂载节点 key（mounts）：与 layout 节点 key 约定一致——`dir:<relpath>` / `file:<relpath>`
/// （内容段走 files 同款仓内相对路径校验；`dir:` 空内容段 = 项目根，合法）/ 可选 `feature:<id>`
/// （id 引用规则同 planned/actual：非空、≤128 字符，不校验功能存在性）。去重保序。
fn normalize_pit_mounts(raw: Option<Vec<String>>) -> Result<Vec<String>, Reply> {
    const BAD_MOUNT: &str = "mounts 项必须是 dir:<路径> / file:<路径> / feature:<功能 id> 之一";
    let Some(items) = raw else { return Ok(Vec::new()) };
    let mut out: Vec<String> = Vec::new();
    for it in items {
        let t = it.trim().to_string();
        let Some((prefix, rest)) = t.split_once(':') else {
            return Err(Reply::bad_param(format!("{BAD_MOUNT}：{t}")));
        };
        match prefix {
            // `dir:`（根目录）合法；file: 空内容段不是文件，交给路径校验拒收（含空段）。
            "dir" if rest.is_empty() => {}
            "dir" | "file" => {
                normalize_files(Some(vec![rest.to_string()]))?;
            }
            "feature" => {
                if rest.trim().is_empty() {
                    return Err(Reply::bad_param(format!("mounts 项 feature: 后缺少功能 id：{t}")));
                }
                if rest.len() > 128 {
                    return Err(Reply::bad_param(format!("mounts 项超过 128 字符：{t}")));
                }
            }
            _ => return Err(Reply::bad_param(format!("{BAD_MOUNT}：{t}"))),
        }
        if !out.contains(&t) {
            out.push(t);
        }
    }
    Ok(out)
}

/// 从请求字段装配坑（create 用；缺省字段按协议兜底）。
fn pit_from_request(req: &PitRequest) -> Result<Pit, Reply> {
    let title = match normalize_name(req.title.clone()) {
        Ok(t) => t,
        Err(reply) => return Err(reply),
    };
    let state = normalize_enum(req.state.clone(), "state", PIT_STATES)?;
    let life = normalize_enum(req.life.clone(), "life", PIT_LIFES)?;
    let mounts = normalize_pit_mounts(req.mounts.clone())?;
    let src = match normalize_optional_text(req.src.clone(), "src")? {
        None => String::new(),
        Some(s) => s,
    };
    let why = match normalize_optional_text(req.why.clone(), "why")? {
        None => String::new(),
        Some(s) => s,
    };
    let how = match normalize_optional_text(req.how.clone(), "how")? {
        None => String::new(),
        Some(s) => s,
    };
    let vcmd = match req.vcmd.clone() {
        None => None,
        Some(v) => normalize_optional_text(v, "vcmd")?,
    };
    let body = normalize_body(req.body.clone())?.unwrap_or_default();
    Ok(Pit {
        id: String::new(),
        title,
        state,
        mounts,
        src,
        verify: req.verify.unwrap_or(archmap_core::protocol::pit::VERIFY_DEFAULT),
        life,
        why,
        how,
        vcmd,
        body,
    })
}

/// GET /api/pits?project=&state=（只读）：坑库列表。state 可选过滤（值必须在白名单内）。
/// 只读项目 / 尚未初始化 / 目录缺失 → 空列表。
fn pits_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let mut state_filter: Option<&str> = None;
    if let Some(s) = q.get("state").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !PIT_STATES.contains(&s) {
            return Reply::bad_param(format!(
                "state 必须是 {} 之一：{s}",
                PIT_STATES.join(" / ")
            ));
        }
        state_filter = Some(s);
    }
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let pits = if session.mode == Mode::Initialized {
        match load_pits(&session.root) {
            Ok(p) => p,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        Vec::new()
    };
    let pits: Vec<Pit> = pits
        .into_iter()
        .filter(|p| state_filter.is_none_or(|s| p.state == s))
        .collect();
    let total = pits.len();
    let body = serde_json::to_value(&pits).unwrap_or_else(|_| json!([]));
    Reply::ok(json!({ "pits": body, "total": total }))
}

/// POST /api/pit/create（显式写）：新建坑写 `.archmap/pits/<id>.md` 并追加 pit 事件。
/// 只读会话首个写操作惰性建骨架（同 task/create）。
fn pit_create(state: &AppState, body: &[u8]) -> Reply {
    let req: PitRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match pit_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let mut pit = match pit_from_request(&req) {
        Ok(p) => p,
        Err(reply) => return reply,
    };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let existing = match load_pits(&session.root) {
        Ok(p) => p,
        Err(e) => return Reply::protocol(e),
    };
    pit.id = next_pit_id(&existing);
    let sum = format!("记录坑「{}」", pit.title);
    let path = match pit_file_path(&session.root, &pit.id) {
        Some(p) => p,
        None => return Reply::bad_param(format!("坑 id 不能用作文件名：{}", pit.id)),
    };
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &compose_pit(&pit)) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_pit_event(&session.root, &sum, &pit.id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "id": pit.id, "initialized": initialized }))
}

/// POST /api/pit/update（显式写）：按 id 更新坑；给出的字段覆盖，缺省字段不动
/// （vcmd 三态：缺省不动 / null 清除 / 字符串设置；body 给字符串才替换正文）。
/// 未知字段/注释/其余正文逐字节保留。项目未初始化 ⇒ 坑必然不存在 ⇒ pit_not_found，不建骨架。
fn pit_update(state: &AppState, body: &[u8]) -> Reply {
    let req: PitRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match pit_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if req.title.is_none()
        && req.state.is_none()
        && req.mounts.is_none()
        && req.src.is_none()
        && req.verify.is_none()
        && req.life.is_none()
        && req.why.is_none()
        && req.how.is_none()
        && req.vcmd.is_none()
        && req.body.is_none()
    {
        return Reply::bad_param(
            "至少提供一个可更新字段（title/state/mounts/src/verify/life/why/how/vcmd/body）",
        );
    }
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "pit_not_found", format!("坑 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_pit(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "pit_not_found", format!("坑 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    // 校验全部通过后才动文档（校验失败零写入）。
    let title = match &req.title {
        Some(_) => match normalize_name(req.title.clone()) {
            Ok(t) => Some(t),
            Err(reply) => return reply,
        },
        None => None,
    };
    let pit_state = match &req.state {
        Some(_) => match normalize_enum(req.state.clone(), "state", PIT_STATES) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let mounts = match &req.mounts {
        Some(_) => match normalize_pit_mounts(req.mounts.clone()) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let src = match normalize_optional_text(req.src.clone(), "src") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let life = match &req.life {
        Some(_) => match normalize_enum(req.life.clone(), "life", PIT_LIFES) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let why = match normalize_optional_text(req.why.clone(), "why") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let how = match normalize_optional_text(req.how.clone(), "how") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let vcmd = match req.vcmd {
        Some(v) => match normalize_optional_text(v, "vcmd") {
            Ok(x) => Some(x),
            Err(reply) => return reply,
        },
        None => None,
    };
    let body_text = match normalize_body(req.body.clone()) {
        Ok(None) => None,
        Ok(Some(b)) => Some(b),
        Err(reply) => return reply,
    };
    // 以现有文档为事实源装配更新后的坑（frontmatter 只改给出的字段）。
    let mut current = Pit::from_doc(&doc, &id);
    if let Some(t) = title {
        current.title = t;
    }
    if let Some(s) = pit_state {
        current.state = s;
    }
    if let Some(v) = mounts {
        current.mounts = v;
    }
    if let Some(v) = src {
        current.src = v;
    }
    if let Some(v) = req.verify {
        current.verify = v;
    }
    if let Some(v) = life {
        current.life = v;
    }
    if let Some(v) = why {
        current.why = v;
    }
    if let Some(v) = how {
        current.how = v;
    }
    if let Some(inner) = vcmd {
        current.vcmd = inner; // Some(None) = 清除（落 null）
    }
    let mut doc = doc;
    apply_pit_update(&mut doc, &current);
    if let Some(b) = body_text {
        doc.set_body(&b);
    }
    // 写前快照（D17）：删除/改写前保原文。
    if let Err(reply) = snapshot_before(&session.root, "pit/update", &[path.clone()]) {
        return reply;
    }
    let sum = format!("更新坑「{}」", current.title);
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_pit_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// POST /api/pit/delete（显式写）：按 id 删除坑文件并追加 pit 事件。
/// 项目未初始化同 update 直接 pit_not_found。
fn pit_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: PitRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match pit_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    if !is_initialized(&session.root) {
        return Reply::error(404, "pit_not_found", format!("坑 id 不存在：{id}"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_pit(&session.root, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "pit_not_found", format!("坑 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let title = doc.title().unwrap_or_default();
    // 写前快照（D17）：删除类操作快照被删文件全文（回收站恢复的依据）。
    if let Err(reply) = snapshot_before(&session.root, "pit/delete", &[path.clone()]) {
        return reply;
    }
    if let Err(e) = std::fs::remove_file(&path) {
        return Reply::protocol(archmap_core::protocol::ProtocolError::Io { path, source: e });
    }
    let sum = format!("删除坑「{title}」");
    if let Err(reply) = append_pit_event(&session.root, &sum, &id, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

// ---- M2（第 3 轮）：记忆端点（契约 §memory）——两层记忆读写 + memory.json 开关 ----

/// scope（两层记忆的寻址）：`project` = `.archmap/memory/`（跟仓走，缺省）；
/// `personal` = 引擎个人记忆目录 `ARCHMAP_USER_MEMORY`（缺省 `~/.archmap/memory/`，跟人走）。
const MEMORY_SCOPES: &[&str] = &["project", "personal"];

#[derive(Debug, Deserialize)]
struct MemoryRequest {
    project: Option<String>,
    id: Option<String>,
    title: Option<String>,
    kind: Option<String>,
    sub: Option<String>,
    why: Option<String>,
    how: Option<String>,
    life: Option<String>,
    auth: Option<String>,
    inj: Option<String>,
    mounts: Option<Vec<String>>,
    src: Option<String>,
    verify: Option<u64>,
    /// 三态：缺省不动 / null 清除 / 字符串设置（update 用；create 里 null 等价缺省）。
    #[serde(default, deserialize_with = "double_option")]
    vcmd: Option<Option<String>>,
    ver: Option<u64>,
    /// 三态同 vcmd（替代链说明；update 用）。
    #[serde(default, deserialize_with = "double_option")]
    prev: Option<Option<String>>,
    scope: Option<String>,
    body: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。不算可更新字段。
    actor: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MemoryPrefsRequest {
    project: Option<String>,
    learn_paused: Option<bool>,
    inject_paused: Option<bool>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

fn memory_target(state: &AppState, req: &MemoryRequest) -> Result<crate::state::Session, Reply> {
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Err(Reply::bad_param("缺少 project"));
    };
    match lookup_session(state, &project) {
        Ok(s) => Ok(s),
        Err(reply) => Err(reply),
    }
}

/// scope 寻址：缺省 project；给出但不在白名单 → bad_param。
fn memory_scope(req: &MemoryRequest) -> Result<&'static str, Reply> {
    match req.scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok("project"),
        Some("project") => Ok("project"),
        Some("personal") => Ok("personal"),
        Some(s) => Err(Reply::bad_param(format!(
            "scope 必须是 {} 之一：{s}",
            MEMORY_SCOPES.join(" / ")
        ))),
    }
}

/// 两层记忆的寻址目录：project = `.archmap/memory/`；personal = `ARCHMAP_USER_MEMORY`。
fn memory_dir_for(state: &AppState, session: &Session, scope: &str) -> PathBuf {
    if scope == "personal" {
        state.user_memory.clone()
    } else {
        memory_dir(&session.root)
    }
}

/// 记忆事件（refs.memory = id；个人层条目额外带 refs.scope = personal——事件流跟当前项目走）。
/// 项目未初始化（无 events.jsonl）时跳过：审计事件不因个人层操作而建骨架（契约 §memory）。
fn append_memory_event(
    root: &Path,
    sum: &str,
    memory_id: &str,
    scope: &str,
    actor: &str,
) -> Result<(), Reply> {
    let path = root.join(ARCHMAP_DIR).join(EVENTS_FILE);
    if !path.is_file() {
        return Ok(());
    }
    let mut refs = BTreeMap::new();
    refs.insert("memory".to_string(), Value::from(memory_id));
    if scope == "personal" {
        refs.insert("scope".to_string(), Value::from("personal"));
    }
    let event = Event::new(EventKind::Memory, actor, sum, refs);
    match append_event(&path, &event) {
        Ok(()) => Ok(()),
        Err(e) => Err(Reply::protocol(e)),
    }
}

/// 枚举字段（kind/inj 这类缺省不在白名单首位的）：给出但不在白名单 → bad_param；
/// 缺省 = 指定兜底值（kind 缺 = 项目策略、inj 缺 = 按需，与协议缺省兜底口径一致）。
fn normalize_enum_default(raw: Option<String>, key: &str, allowed: &[&str], default: &str) -> Result<String, Reply> {
    match normalize_optional_text(raw, key)? {
        None => Ok(default.to_string()),
        Some(t) => {
            if allowed.contains(&t.as_str()) {
                Ok(t)
            } else {
                Err(Reply::bad_param(format!(
                    "{key} 必须是 {} 之一：{t}",
                    allowed.join(" / ")
                )))
            }
        }
    }
}

/// 从请求字段装配记忆（create 用；缺省字段按协议兜底）。
fn memory_from_request(req: &MemoryRequest) -> Result<Memory, Reply> {
    let title = match normalize_name(req.title.clone()) {
        Ok(t) => t,
        Err(reply) => return Err(reply),
    };
    let kind = normalize_enum_default(req.kind.clone(), "kind", MEMORY_KINDS, archmap_core::protocol::memory::KIND_DEFAULT)?;
    let life = normalize_enum(req.life.clone(), "life", MEMORY_LIFES)?;
    let auth = normalize_enum(req.auth.clone(), "auth", MEMORY_AUTHS)?;
    let inj = normalize_enum_default(req.inj.clone(), "inj", MEMORY_INJS, archmap_core::protocol::memory::INJ_DEFAULT)?;
    let mounts = normalize_pit_mounts(req.mounts.clone())?;
    let sub = match normalize_optional_text(req.sub.clone(), "sub")? {
        None => String::new(),
        Some(s) => s,
    };
    let why = match normalize_optional_text(req.why.clone(), "why")? {
        None => String::new(),
        Some(s) => s,
    };
    let how = match normalize_optional_text(req.how.clone(), "how")? {
        None => String::new(),
        Some(s) => s,
    };
    let src = match normalize_optional_text(req.src.clone(), "src")? {
        None => String::new(),
        Some(s) => s,
    };
    let vcmd = match req.vcmd.clone() {
        None => None,
        Some(v) => normalize_optional_text(v, "vcmd")?,
    };
    let prev = match req.prev.clone() {
        None => None,
        Some(v) => normalize_optional_text(v, "prev")?,
    };
    if let Some(v) = req.ver {
        if v < 1 {
            return Err(Reply::bad_param("ver 必须为 ≥1 的整数"));
        }
    }
    let body = normalize_body(req.body.clone())?.unwrap_or_default();
    Ok(Memory {
        id: String::new(),
        title,
        kind,
        sub,
        why,
        how,
        life,
        auth,
        inj,
        mounts,
        src,
        verify: req.verify.unwrap_or(VERIFY_DEFAULT),
        vcmd,
        ver: req.ver.unwrap_or(VER_DEFAULT),
        prev,
        was: None,
        body,
    })
}

/// GET /api/memory?project=（只读）：两层记忆列表 + 暂停开关。
/// 项目层只对已初始化项目读（只读/未初始化恒空）；个人层恒列（目录缺失 = 空，跟人走）。
/// prefs 缺失文件按「都不暂停」兜底。从不写盘。
fn memory_list(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let project_items = if session.mode == Mode::Initialized {
        match load_project_memories(&session.root) {
            Ok(v) => v,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        Vec::new()
    };
    let personal = match load_memories_in(&state.user_memory) {
        Ok(v) => v,
        Err(e) => return Reply::protocol(e),
    };
    let prefs = if session.mode == Mode::Initialized {
        match load_memory_prefs(&session.root) {
            Ok(p) => p,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        MemoryPrefs::default()
    };
    let total = project_items.len() + personal.len();
    Reply::ok(json!({
        "personal": personal,
        "project": project_items,
        "prefs": {
            "learn_paused": prefs.learn_paused,
            "inject_paused": prefs.inject_paused,
        },
        "total": total,
    }))
}

/// POST /api/memory/create（显式写）：新建项目知识写 `.archmap/memory/<id>.md` 并追加 memory 事件。
/// 个人记忆层不支持在此新建（`scope:"personal"` → bad_param——个人记忆由人手记 / 将来的
/// 学习器沉淀，本轮引擎不代建）；只读会话首个写操作惰性建骨架（同 task/pit）。
fn memory_create(state: &AppState, body: &[u8]) -> Reply {
    let req: MemoryRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match memory_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if memory_scope(&req) == Ok("personal") {
        return Reply::bad_param("个人记忆不支持经接口创建（请在个人记忆目录手动新建，或改记为项目知识）");
    }
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let mut memory = match memory_from_request(&req) {
        Ok(m) => m,
        Err(reply) => return reply,
    };
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let existing = match load_project_memories(&session.root) {
        Ok(v) => v,
        Err(e) => return Reply::protocol(e),
    };
    memory.id = next_memory_id(&existing);
    let sum = format!("记录项目知识「{}」", memory.title);
    let path = match archmap_core::protocol::memory::memory_file_path(
        &memory_dir(&session.root),
        &memory.id,
    ) {
        Some(p) => p,
        None => return Reply::bad_param(format!("记忆 id 不能用作文件名：{}", memory.id)),
    };
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &compose_memory(&memory)) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_memory_event(&session.root, &sum, &memory.id, "project", &actor) {
        return reply;
    }
    Reply::ok(json!({ "id": memory.id, "initialized": initialized }))
}

/// POST /api/memory/update（显式写）：按 id + scope 更新记忆。
/// 生命周期语义（D12-2 遗忘 = 软删 + 可回滚）：`life` 改为「已作废」时引擎把遗忘前的值记进
/// `was`（已处遗忘态则不动）；`life` 改回其他值时引擎清 `was`（恢复）。内容字段
/// （title/kind/sub/why/how/mounts）被改动时版本号 `ver` +1。给出的字段覆盖、缺省字段不动；
/// vcmd/prev 三态（缺省不动 / null 清除 / 字符串设置）。个人层（scope=personal）写引擎个人
/// 记忆目录（显式写操作，不属于用户仓、不受写白名单约束）；项目层项目未初始化 ⇒ 记忆必然
/// 不存在 ⇒ memory_not_found，不建骨架。
fn memory_update(state: &AppState, body: &[u8]) -> Reply {
    let req: MemoryRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match memory_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let scope = match memory_scope(&req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor.clone()) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if req.title.is_none()
        && req.kind.is_none()
        && req.sub.is_none()
        && req.why.is_none()
        && req.how.is_none()
        && req.life.is_none()
        && req.auth.is_none()
        && req.inj.is_none()
        && req.mounts.is_none()
        && req.src.is_none()
        && req.verify.is_none()
        && req.vcmd.is_none()
        && req.ver.is_none()
        && req.prev.is_none()
        && req.body.is_none()
    {
        return Reply::bad_param(
            "至少提供一个可更新字段（title/kind/sub/why/how/life/auth/inj/mounts/src/verify/vcmd/ver/prev/body）",
        );
    }
    // 个人记忆目录不是用户仓，不受写白名单约束；项目层照常受守卫。
    if scope != "personal" {
        if let Err(reply) = write_guard(state, &session.root) {
            return reply;
        }
        if !is_initialized(&session.root) {
            return Reply::error(404, "memory_not_found", format!("记忆 id 不存在：{id}"));
        }
    }
    let dir = memory_dir_for(state, &session, scope);
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_memory_in(&dir, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "memory_not_found", format!("记忆 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    // 校验全部通过后才动文档（校验失败零写入）。
    let title = match &req.title {
        Some(_) => match normalize_name(req.title.clone()) {
            Ok(t) => Some(t),
            Err(reply) => return reply,
        },
        None => None,
    };
    let kind = match &req.kind {
        Some(_) => match normalize_enum_default(req.kind.clone(), "kind", MEMORY_KINDS, archmap_core::protocol::memory::KIND_DEFAULT) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let life = match &req.life {
        Some(_) => match normalize_enum(req.life.clone(), "life", MEMORY_LIFES) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let auth = match &req.auth {
        Some(_) => match normalize_enum(req.auth.clone(), "auth", MEMORY_AUTHS) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let inj = match &req.inj {
        Some(_) => match normalize_enum_default(req.inj.clone(), "inj", MEMORY_INJS, archmap_core::protocol::memory::INJ_DEFAULT) {
            Ok(s) => Some(s),
            Err(reply) => return reply,
        },
        None => None,
    };
    let mounts = match &req.mounts {
        Some(_) => match normalize_pit_mounts(req.mounts.clone()) {
            Ok(v) => Some(v),
            Err(reply) => return reply,
        },
        None => None,
    };
    let sub = match normalize_optional_text(req.sub.clone(), "sub") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let why = match normalize_optional_text(req.why.clone(), "why") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let how = match normalize_optional_text(req.how.clone(), "how") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let src = match normalize_optional_text(req.src.clone(), "src") {
        Ok(v) => v,
        Err(reply) => return reply,
    };
    let vcmd = match req.vcmd {
        Some(v) => match normalize_optional_text(v, "vcmd") {
            Ok(x) => Some(x),
            Err(reply) => return reply,
        },
        None => None,
    };
    let prev = match req.prev {
        Some(v) => match normalize_optional_text(v, "prev") {
            Ok(x) => Some(x),
            Err(reply) => return reply,
        },
        None => None,
    };
    if let Some(v) = req.ver {
        if v < 1 {
            return Reply::bad_param("ver 必须为 ≥1 的整数");
        }
    }
    let body_text = match normalize_body(req.body.clone()) {
        Ok(None) => None,
        Ok(Some(b)) => Some(b),
        Err(reply) => return reply,
    };
    // 以现有文档为事实源装配更新后的记忆（frontmatter 只改给出的字段）。
    let mut current = Memory::from_doc(&doc, &id);
    // 版本号：内容字段被改动时引擎 +1（状态类改动不动版本）。
    let content_changed = title.is_some()
        || kind.is_some()
        || sub.is_some()
        || why.is_some()
        || how.is_some()
        || mounts.is_some();
    if content_changed {
        current.ver += 1;
    }
    if let Some(t) = title {
        current.title = t;
    }
    if let Some(v) = kind {
        current.kind = v;
    }
    if let Some(v) = sub {
        current.sub = v;
    }
    if let Some(v) = why {
        current.why = v;
    }
    if let Some(v) = how {
        current.how = v;
    }
    if let Some(v) = life {
        // 遗忘/恢复的软删语义：落「已作废」记下遗忘前的值；改回其他值清软删标记。
        if v == LIFE_FORGOTTEN {
            if current.life != LIFE_FORGOTTEN {
                current.was = Some(current.life.clone());
            }
        } else {
            current.was = None;
        }
        current.life = v;
    }
    if let Some(v) = auth {
        current.auth = v;
    }
    if let Some(v) = inj {
        current.inj = v;
    }
    if let Some(v) = mounts {
        current.mounts = v;
    }
    if let Some(v) = src {
        current.src = v;
    }
    if let Some(v) = req.verify {
        current.verify = v;
    }
    if let Some(inner) = vcmd {
        current.vcmd = inner; // Some(None) = 清除（落 null）
    }
    if let Some(v) = req.ver {
        current.ver = v;
    }
    if let Some(inner) = prev {
        current.prev = inner; // Some(None) = 清除（落 null）
    }
    let mut doc = doc;
    apply_memory_update(&mut doc, &current);
    if let Some(b) = body_text {
        doc.set_body(&b);
    }
    // 写前快照（D17）：只对项目层入史——个人记忆层在引擎自有目录，不属项目仓（D17 不快照类②）。
    if scope != "personal" {
        if let Err(reply) = snapshot_before(&session.root, "memory/update", &[path.clone()]) {
            return reply;
        }
    }
    let sum = match (scope, current.life.as_str()) {
        ("project", LIFE_FORGOTTEN) => format!("遗忘「{}」", current.title),
        _ => format!("更新记忆「{}」", current.title),
    };
    if let Err(e) = archmap_core::protocol::md::write_md(&path, &doc) {
        return Reply::protocol(e);
    }
    if let Err(reply) = append_memory_event(&session.root, &sum, &id, scope, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// POST /api/memory/delete（显式写）：按 id + scope 物理删除记忆文件并追加 memory 事件
/// （软删走 update life=已作废；这里是「永久删除」——原型 :1365 生命周期的最后一步）。
/// 项目层未初始化同 update 直接 memory_not_found。
fn memory_delete(state: &AppState, body: &[u8]) -> Reply {
    let req: MemoryRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let session = match memory_target(state, &req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let scope = match memory_scope(&req) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if scope != "personal" {
        if let Err(reply) = write_guard(state, &session.root) {
            return reply;
        }
        if !is_initialized(&session.root) {
            return Reply::error(404, "memory_not_found", format!("记忆 id 不存在：{id}"));
        }
    }
    let dir = memory_dir_for(state, &session, scope);
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (path, doc) = match find_memory_in(&dir, &id) {
        Ok(Some(hit)) => hit,
        Ok(None) => return Reply::error(404, "memory_not_found", format!("记忆 id 不存在：{id}")),
        Err(e) => return Reply::protocol(e),
    };
    let title = doc.title().unwrap_or_default();
    // 写前快照（D17）：只对项目层入史——个人记忆层在引擎自有目录，删除不可从历史恢复。
    if scope != "personal" {
        if let Err(reply) = snapshot_before(&session.root, "memory/delete", &[path.clone()]) {
            return reply;
        }
    }
    if let Err(e) = std::fs::remove_file(&path) {
        return Reply::protocol(archmap_core::protocol::ProtocolError::Io { path, source: e });
    }
    let sum = format!("删除记忆「{title}」");
    if let Err(reply) = append_memory_event(&session.root, &sum, &id, scope, &actor) {
        return reply;
    }
    Reply::ok(json!({ "ok": true }))
}

/// POST /api/memory/prefs（显式写）：暂停学习/暂停注入开关（`.archmap/memory.json`，
/// PLAN §11.8-4 默认拍板）。给出的开关覆盖、缺省不动；文件缺失按缺省兜底后合并写回
/// （首个写操作惰性建骨架，同 source/bind）。开关变更追加 memory 事件（refs.pref）。
fn memory_prefs(state: &AppState, body: &[u8]) -> Reply {
    let req: MemoryPrefsRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    if req.learn_paused.is_none() && req.inject_paused.is_none() {
        return Reply::bad_param("至少提供一个开关（learn_paused / inject_paused）");
    }
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let mut prefs = match load_memory_prefs(&session.root) {
        Ok(p) => p,
        Err(e) => return Reply::protocol(e),
    };
    // 写前快照（D17）：memory.json 整文件覆盖写，校验与读盘通过、落盘之前保原文。
    let prefs_path = archmap_core::protocol::memory::memory_prefs_path(&session.root);
    if let Err(reply) = snapshot_before(&session.root, "memory/prefs", &[prefs_path]) {
        return reply;
    }
    let mut sums: Vec<&str> = Vec::new();
    if let Some(v) = req.learn_paused {
        if prefs.learn_paused != v {
            sums.push(if v { "暂停从工作学习" } else { "恢复从工作学习" });
        }
        prefs.learn_paused = v;
    }
    if let Some(v) = req.inject_paused {
        if prefs.inject_paused != v {
            sums.push(if v { "暂停向 agent 提供" } else { "恢复向 agent 提供" });
        }
        prefs.inject_paused = v;
    }
    if let Err(e) = save_memory_prefs(&session.root, &prefs) {
        return Reply::protocol(e);
    }
    if !sums.is_empty() {
        let mut refs = BTreeMap::new();
        refs.insert("pref".to_string(), Value::from("memory"));
        let event = Event::new(EventKind::Memory, &actor, &sums.join("、"), refs);
        if let Err(e) = append_event(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
            return Reply::protocol(e);
        }
    }
    Reply::ok(json!({
        "ok": true,
        "learn_paused": prefs.learn_paused,
        "inject_paused": prefs.inject_paused,
        "initialized": initialized,
    }))
}

// ---- M2（第 4 轮）：收件箱（契约 §inbox）——候选现算 + 忽略记录 ----

#[derive(Debug, Deserialize)]
struct InboxDismissRequest {
    project: Option<String>,
    id: Option<String>,
    /// 候选类型（cluster/docbind/docref/pitverify/taskstall）；忽略记录快照展示用，不校验枚举。
    #[serde(rename = "type")]
    kind: Option<String>,
    /// 候选标题快照（已忽略列表展示用）。
    title: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

/// 收件箱空响应（只读项目 / 无候选时返回空表而非错误——契约 §inbox）。
fn empty_inbox_body(project: &str) -> Value {
    json!({
        "project": project,
        "provider": crate::inbox::provider_for().name(),
        "candidates": [],
        "submitted": [],
        "dismissed": [],
        "triage": [],
        "count": { "candidates": 0, "submitted": 0, "triage": 0, "total": 0 },
    })
}

/// refs 命中的「最后一条记录」表：事件按文件序扫描，同 id 后到覆盖先到（时间序即文件序，
/// events.jsonl 只追加）。时刻解析失败的行不算记录（宽容口径：手写坏行不把候选判老）。
fn last_record_map(events: &[Event], ref_key: &str) -> BTreeMap<String, (i64, String)> {
    let mut out: BTreeMap<String, (i64, String)> = BTreeMap::new();
    for ev in events {
        let Some(id) = ev.refs.get(ref_key).and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(secs) = rfc3339_secs(&ev.at) else {
            continue;
        };
        out.insert(id.to_string(), (secs, ev.sum.clone()));
    }
    out
}

/// 收件箱 / 巡视周报共用的候选输入装配产物（M3 R5c D28「周报是同源聚合面」的机械保证：
/// GET /api/inbox 与 GET /api/report 调同一装配函数——features/tasks/pits/events/sources/
/// 扫描文件集一次读齐，两边喂给同一次 `provider.collect`，两面不可能分叉；M3 R5b（D27）
/// 起同装配再算一份 `doc_conflicts`，收件箱 conflict 候选与 GET /api/checks 的
/// features[].conflict 读同一推导输出——黄条/抽屉/候选三面同源）。
struct InboxBundle {
    features: Vec<Feature>,
    task_refs: Vec<TaskRef>,
    pit_refs: Vec<PitRef>,
    lib_events: BTreeMap<String, (i64, String)>,
    /// 显式绑定的 docs 目录失联（(lib, 绑定路径)；None = 没失联）。
    docs_binding_lost: Option<(String, String)>,
    /// 扫描出的仓内代码文件全集（会话缓存优先，惰性首扫只写引擎缓存目录）。
    files: Vec<String>,
    /// 冲突预警推导结果（M3 R5b，D27：feature id → DocConflict；`conflict::doc_conflicts`
    /// 同一纯函数，与 checks_get 各自现算——判定只有一份，输入同源）。
    doc_conflicts: BTreeMap<String, crate::conflict::DocConflict>,
    now_secs: i64,
}

impl InboxBundle {
    /// 借用视图（collect 即时消费，不逃逸本次请求）。
    fn input(&self) -> InboxInput<'_> {
        InboxInput {
            files: &self.files,
            features: &self.features,
            docs_binding_lost: self
                .docs_binding_lost
                .as_ref()
                .map(|(lib, dir)| (lib.as_str(), dir.as_str())),
            lib_events: &self.lib_events,
            tasks: &self.task_refs,
            pits: &self.pit_refs,
            doc_conflicts: &self.doc_conflicts,
            now_secs: self.now_secs,
        }
    }
}

/// 装配候选输入（读协议文件 + 扫描文件集；只读零写入）。协议文件损坏 → protocol_error。
fn assemble_inbox(state: &AppState, session: &Session) -> Result<InboxBundle, Reply> {
    let dir = session.root.join(ARCHMAP_DIR);
    // features.json（缺席按空表；损坏显式报错——引擎管理的协议数据不静默吞）。
    let features: Vec<Feature> = match load_features(&dir.join(FEATURES_FILE)) {
        Ok(f) => f.features,
        Err(e) if e.is_not_found() => Vec::new(),
        Err(e) => return Err(Reply::protocol(e)),
    };
    let tasks: Vec<Task> = match load_tasks(&session.root) {
        Ok(t) => t,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let pits: Vec<Pit> = match load_pits(&session.root) {
        Ok(p) => p,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let events = match read_events_since(&dir.join(EVENTS_FILE), 0) {
        Ok(p) => p.events,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let task_events = last_record_map(&events, "task");
    let pit_events = last_record_map(&events, "pit");
    let lib_events = last_record_map(&events, "lib");
    // sources.json 显式绑定的 docs 目录失联判定：骨架初值（协议缺省 `docs/`）不算——
    // 没人真正改绑过就不算失联，否则每个没有 docs/ 目录的项目都会误报。
    let sources = match load_sources(&dir.join(SOURCES_FILE)) {
        Ok(s) => Some(s),
        Err(e) if e.is_not_found() => None,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let docs_binding_lost = sources.as_ref().and_then(|s| {
        s.libs
            .get("docs")
            .filter(|bind| bind.as_str() != docsindex::DEFAULT_DOCS_BIND)
            .and_then(|bind| {
                if session.root.join(bind).is_dir() {
                    None
                } else {
                    Some(("docs".to_string(), bind.clone()))
                }
            })
    });
    // 任务/坑文件时刻（无事件记录时按它起算）。
    let task_refs: Vec<TaskRef> = tasks
        .into_iter()
        .map(|t| {
            let mtime = find_task(&session.root, &t.id)
                .ok()
                .flatten()
                .map(|(p, _)| mtime_secs_of(&p))
                .unwrap_or(0);
            TaskRef { mtime_secs: mtime, last_event: task_events.get(&t.id).cloned(), root: session.root.clone(), task: t }
        })
        .collect();
    let pit_refs: Vec<PitRef> = pits
        .into_iter()
        .map(|p| {
            let mtime = find_pit(&session.root, &p.id)
                .ok()
                .flatten()
                .map(|(path, _)| mtime_secs_of(&path))
                .unwrap_or(0);
            PitRef { mtime_secs: mtime, last_event: pit_events.get(&p.id).cloned(), pit: p }
        })
        .collect();
    // 扫描文件集（会话缓存优先；没有则惰性首扫，只写引擎自己的缓存目录）。
    let (scan, _) = ensure_scan(state, session);
    // 冲突预警（M3 R5b，D27）：checks.jsonl + 文档库索引喂同一纯函数——收件箱 conflict
    // 候选的判定输入与 GET /api/checks 的 features[].conflict 同款（判定只有 conflict.rs 一份）。
    let check_entries = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((e, _)) => e,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let docs_scanned = match scan_docs(&session.root) {
        Ok((doc_entries, _skipped)) => doc_entries,
        Err(e) => return Err(Reply::protocol(e)),
    };
    let doc_map = docs_by_feature(&docs_scanned);
    let doc_conflicts = crate::conflict::doc_conflicts(&features, &check_entries, &doc_map);
    Ok(InboxBundle {
        features,
        task_refs,
        pit_refs,
        lib_events,
        docs_binding_lost,
        files: scan.files,
        doc_conflicts,
        now_secs: now_epoch_secs(),
    })
}

/// GET /api/inbox?project=（只读）：候选 + 忽略记录 + 待分诊任务，全部现算、无状态。
/// 候选由规则 provider 从既有协议数据生成（D13：确定性、无模型；LLM 只留接口位）。
/// 只读项目 / 尚未初始化 → 空表 200（不扫描、零写入）。忽略过的候选按 `.archmap/inbox.json`
/// 的指纹剔除。收件箱计数 = 候选 + 待分诊任务（tri ∈ 待分诊/等信息，原型 :725 口径）。
fn inbox_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let key = path_string(&session.root);
    if session.mode != Mode::Initialized {
        return Reply::ok(empty_inbox_body(&key));
    }
    // 候选输入装配与 GET /api/report 共用（M3 R5c）：同一份装配喂同一推导，两面不分叉。
    let bundle = match assemble_inbox(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let provider = provider_for();
    let mut candidates = provider.collect(&bundle.input());
    // 忽略记录：缺失文件按空表兜底；损坏/版本不符显式报错（协议纪律）。
    let inbox_file = match load_inbox_file(&session.root) {
        Ok(f) => f,
        Err(e) => return Reply::protocol(e),
    };
    candidates.retain(|c| !inbox_file.is_dismissed(&c.id));
    // agent 候选暂存（M3 R1b，D22-2）：GET 原样透出（payload 引擎不解释）；被忽略指纹
    // 同样从列表剔除（记录仅存于已忽略列表，与规则候选同口径）。
    let submitted_values: Vec<Value> = inbox_file
        .candidates
        .iter()
        .filter(|c| !inbox_file.is_dismissed(&c.id))
        .map(|c| serde_json::to_value(c).unwrap_or_else(|_| json!({})))
        .collect();
    let candidate_values: Vec<Value> =
        candidates.iter().map(|c| c.to_value(&key)).collect();
    // 待分诊区：tri ∈ {待分诊, 等信息}（原型 :725 口径；分诊五态见任务库）。
    let triage: Vec<&Task> = bundle
        .task_refs
        .iter()
        .map(|t| &t.task)
        .filter(|t| t.tri == "待分诊" || t.tri == "等信息")
        .collect();
    let triage_values: Vec<Value> = triage
        .iter()
        .map(|t| serde_json::to_value(t).unwrap_or_else(|_| json!({})))
        .collect();
    let dismissed: Vec<Value> = inbox_file
        .dismissed
        .iter()
        .map(|d| serde_json::to_value(d).unwrap_or_else(|_| json!({})))
        .collect();
    Reply::ok(json!({
        "project": key,
        "provider": provider.name(),
        "candidates": candidate_values,
        "submitted": submitted_values,
        "dismissed": dismissed,
        "triage": triage_values,
        "count": {
            "candidates": candidates.len(),
            "submitted": submitted_values.len(),
            "triage": triage.len(),
            "total": candidates.len() + triage.len(),
        },
    }))
}

/// POST /api/inbox/dismiss（显式写）：把候选指纹落进 `.archmap/inbox.json`（幂等去重）并追加
/// inbox 记录。候选本体不落盘——被忽略的指纹只在 GET /api/inbox 时从候选表剔除。
/// 只读会话首个写操作惰性建骨架（同 task/pit 写端点）。
fn inbox_dismiss(state: &AppState, body: &[u8]) -> Reply {
    let req: InboxDismissRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    if id.len() > 256 {
        return Reply::bad_param(format!("id 超过 256 字符"));
    }
    let kind = match normalize_optional_text(req.kind.clone(), "type") {
        Ok(None) => String::new(),
        Ok(Some(k)) => k,
        Err(reply) => return reply,
    };
    let title = match normalize_optional_text(req.title.clone(), "title") {
        Ok(None) => String::new(),
        Ok(Some(t)) => t,
        Err(reply) => return reply,
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let mut file = match load_inbox_file(&session.root) {
        Ok(f) => f,
        Err(e) => return Reply::protocol(e),
    };
    // 写前快照（D17）：inbox.json 整文件覆盖写，校验与读盘通过、落盘之前保原文。
    let inbox_path = archmap_core::protocol::inbox::inbox_path(&session.root);
    if let Err(reply) = snapshot_before(&session.root, "inbox/dismiss", &[inbox_path]) {
        return reply;
    }
    file.dismiss(DismissRecord { id: id.clone(), kind, title: title.clone(), at: archmap_core::protocol::inbox::now_stamp() });
    if let Err(e) = save_inbox_file(&session.root, &file) {
        return Reply::protocol(e);
    }
    let sum = format!("忽略候选：{}", if title.is_empty() { id.as_str() } else { title.as_str() });
    let mut refs = BTreeMap::new();
    refs.insert("candidate".to_string(), Value::from(id));
    let event = Event::new(EventKind::Inbox, &actor, &sum, refs);
    if let Err(e) = append_event(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        return Reply::protocol(e);
    }
    let dismissed: Vec<Value> = file
        .dismissed
        .iter()
        .map(|d| serde_json::to_value(d).unwrap_or_else(|_| json!({})))
        .collect();
    Reply::ok(json!({ "ok": true, "dismissed": dismissed, "initialized": initialized }))
}

#[derive(Debug, Deserialize)]
struct InboxSubmitRequest {
    project: Option<String>,
    /// 候选种类（D22-2 两类 + 0.1.0 `generate` + 0.2.0 P5 `canvas-note` + 0.2.0 P8 `review`，
    /// 只加不改名）：`spec`（需求起草包）| `harvest`（会话采收包）| `generate`（功能生成包）|
    /// `canvas-note`（画布批注意图包）| `review`（模型复核参考包，第二意见三段）。
    kind: Option<String>,
    title: Option<String>,
    /// 自由结构对象（引擎不解释内部键——spec 四件 / harvest 逐条目 / canvas-note 逐条
    /// 意图 / review 三段的形态指引在 skill 文档；无 payload 的候选没有展示与采纳依据 → bad_param）。
    payload: Option<Value>,
    /// 提交方自报标识（引擎不认证、如实记录；缺省或空白 →「agent」，与 waive 的 by
    /// 缺省「用户」同款纪律）。
    by: Option<String>,
}

/// POST /api/inbox/submit（显式写，M3 R1b，D22-2）：宿主 agent 送候选的唯一通道（0.2.0 P5
/// 起画布批注意图也走同一通道——用户在画布上圈对象写的一句话意图，经前端打包成
/// kind=canvas-note 暂存进收件箱，供 agent 起草时取件；0.2.0 P8 起模型复核参考同通道——
/// 换个模型给待验收任务的改动提第二意见，kind=review 暂存进收件箱供人参考）——
/// 「AI 不直写库」纪律的入口面。候选暂存进 `.archmap/inbox.json` 新增 `candidates`
/// 字段（加字段不改名；采纳 = 前端按 payload 组合既有显式写端点逐条执行，引擎不代
/// 采纳）。写白名单 / 写锁 / 惰性建骨架 / 写前快照（inbox.json 整文件覆盖写）/
/// `inbox` 事件全套同 dismiss 惯例；校验失败零写入零入史。
fn inbox_submit(state: &AppState, body: &[u8]) -> Reply {
    let req: InboxSubmitRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.clone().filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let kind = match req.kind.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(k) => k,
        None => return Reply::bad_param("缺少 kind"),
    };
    if !SUBMIT_KINDS.contains(&kind.as_str()) {
        return Reply::bad_param(format!(
            "kind 必须是 {} 之一：{kind}",
            SUBMIT_KINDS.join(" / ")
        ));
    }
    let title = match normalize_name(req.title.clone()) {
        Ok(t) => t,
        Err(reply) => return reply,
    };
    let Some(payload) = req.payload.clone() else {
        return Reply::bad_param("缺少 payload");
    };
    if !payload.is_object() {
        return Reply::bad_param("payload 必须是对象（展示与采纳所需的结构包）");
    }
    // kind=generate 负载轻量校验（0.1.0 主菜）：三条数组准入（超限/缺必填字段 →
    // bad_param 零写入）；spec/harvest 负载引擎不解释内部键，本校验不涉及。
    if kind == "generate" {
        if let Err(reply) = validate_generate_payload(&payload) {
            return reply;
        }
    }
    let by = match normalize_optional_text(req.by.clone(), "by") {
        Ok(None) => "agent".to_string(),
        Ok(Some(b)) => b,
        Err(reply) => return reply,
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let initialized = match ensure_initialized(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let mut file = match load_inbox_file(&session.root) {
        Ok(f) => f,
        Err(e) => return Reply::protocol(e),
    };
    let id = file.next_candidate_id(&kind);
    // 写前快照（D17）：inbox.json 整文件覆盖写，落盘之前保原文。
    let inbox_path = archmap_core::protocol::inbox::inbox_path(&session.root);
    if let Err(reply) = snapshot_before(&session.root, "inbox/submit", &[inbox_path]) {
        return reply;
    }
    let at = archmap_core::protocol::inbox::now_stamp();
    file.submit(SubmittedCandidate {
        id: id.clone(),
        kind: kind.clone(),
        title: title.clone(),
        payload,
        by: by.clone(),
        at: at.clone(),
    });
    if let Err(e) = save_inbox_file(&session.root, &file) {
        return Reply::protocol(e);
    }
    let kind_label = match kind.as_str() {
        "spec" => "需求起草",
        "generate" => "功能生成",
        "canvas-note" => "画布意图",
        "review" => "模型复核参考",
        _ => "会话采收",
    };
    let sum = format!("收到{kind_label}候选「{title}」");
    let mut refs = BTreeMap::new();
    refs.insert("candidate".to_string(), Value::from(id.clone()));
    refs.insert("kind".to_string(), Value::from(kind.clone()));
    refs.insert("by".to_string(), Value::from(by.clone()));
    let event = Event::new(EventKind::Inbox, &by, &sum, refs);
    if let Err(e) = append_event(&session.root.join(ARCHMAP_DIR).join(EVENTS_FILE), &event) {
        return Reply::protocol(e);
    }
    let submitted: Vec<Value> = file
        .candidates
        .iter()
        .map(|c| serde_json::to_value(c).unwrap_or_else(|_| json!({})))
        .collect();
    Reply::ok(json!({
        "ok": true,
        "id": id,
        "submitted": submitted,
        "initialized": initialized,
    }))
}

/// kind=generate 负载轻量校验（0.1.0 主菜，F1/F12；「AI 不直写库」同款纪律——候选
/// 不是库内事实，引擎只做结构准入不做采纳编排）：可选 features[]/flowEdges[]/tasks[]
/// 三个数组（缺数组 = 合法空包，字段缺省兜底零迁移同款精神）；features 条目 name
/// 必填、tasks 条目 title 必填、flowEdges 条目只查对象形态（轻量准入——id/from/to
/// 的完整校验属采纳时落库端点 /api/features/flow 的职责，不在收件箱重复）；各数组
/// 超 [`GENERATE_MAX_*`] 上限 → bad_param 防滥用。未知键容忍（引擎不解释内部键）。
fn validate_generate_payload(payload: &Value) -> Result<(), Reply> {
    for (key, cap, required) in [
        ("features", GENERATE_MAX_FEATURES, Some("name")),
        ("flowEdges", GENERATE_MAX_FLOW_EDGES, None),
        ("tasks", GENERATE_MAX_TASKS, Some("title")),
    ] {
        let Some(v) = payload.get(key) else { continue };
        let Value::Array(items) = v else {
            return Err(Reply::bad_param(format!("generate payload 的 {key} 必须是数组")));
        };
        if items.len() > cap {
            return Err(Reply::bad_param(format!(
                "generate payload 的 {key} 超过上限 {cap} 条（{}/{cap}）",
                items.len()
            )));
        }
        match required {
            Some(field) => {
                for (i, item) in items.iter().enumerate() {
                    let ok = item
                        .as_object()
                        .and_then(|o| o.get(field))
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    if !ok {
                        return Err(Reply::bad_param(format!(
                            "generate payload 的 {key}[{i}] 缺少非空 {field}"
                        )));
                    }
                }
            }
            None => {
                for (i, item) in items.iter().enumerate() {
                    if !item.is_object() {
                        return Err(Reply::bad_param(format!(
                            "generate payload 的 {key}[{i}] 必须是对象"
                        )));
                    }
                }
            }
        }
    }
    Ok(())
}

// ---- M2 第 5 轮：体检与健康层（PLAN §11.9 / D16，契约 §checks）----

/// GET /api/checks 响应里 checks 记录的尾部条数上限（旧→新；total 报文件内总条数）。
const CHECKS_TAIL_LIMIT: usize = 200;

/// 文档条目按功能 id 归组：mounts 含 `feature:<id>` 或裸 id 都算归属（坑库/记忆同款容忍口径）。
fn docs_by_feature(docs: &[DocEntry]) -> BTreeMap<String, Vec<(String, u64)>> {
    let mut out: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
    for d in docs {
        for m in &d.mounts {
            let id = m.strip_prefix("feature:").unwrap_or(m);
            out.entry(id.to_string()).or_default().push((d.path.clone(), d.mtime));
        }
    }
    out
}

/// 自最近一次**通过**记录以来的改动清单（PLAN §11.9 三态口径 ①∪③）：
/// ① git 改动集命中挂载文件且 mtime 晚于基准时刻（无 git 基准 → 纯 mtime）∪
/// ③ 改动的归属文档；无通过记录（无基准）→ 空。结果按路径字典序，确定性。
/// `records` = 该体检对象的运行记录子流（豁免行不入基线——通过语义只属于真实通过）。
fn changed_since_last_pass(
    root: &Path,
    records: &[CheckRecord],
    files: &[String],
    docs: &[(String, u64)],
) -> Vec<String> {
    let Some(base) = records.iter().rev().find(|r| r.ok) else {
        return Vec::new();
    };
    let base_secs = rfc3339_secs(&base.at).unwrap_or(0).max(0) as u64;
    let mut out: BTreeSet<String> = BTreeSet::new();
    let git_changes = base.commit.as_deref().and_then(|c| git_changes_since(root, c));
    let mut file_mtimes: BTreeMap<String, u64> = BTreeMap::new();
    for f in files {
        let m = mtime_secs_of(&root.join(f)).max(0) as u64;
        file_mtimes.insert(f.clone(), m);
    }
    out.extend(crate::checks::file_changes_since(files, git_changes.as_ref(), &file_mtimes, base_secs));
    for (path, m) in docs {
        if *m > base_secs {
            out.insert(path.clone());
        }
    }
    out.into_iter().collect()
}

/// GET /api/checks?project=（只读零写入）：checks.jsonl 尾部 ≤[`CHECKS_TAIL_LIMIT`] 条
/// 记录（含豁免记录，M3 R1a D33）+ 每个配置了 check 的功能一条健康推导（内核纯函数，
/// PLAN §11.9 §3 三态 + §13.2-D33 第四态 waived）。只读 / 未初始化项目 → 空表 200
///（同 inbox 口径）；协议文件损坏 → protocol_error。
fn checks_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let key = path_string(&session.root);
    if session.mode != Mode::Initialized {
        return Reply::ok(json!({ "project": key, "total": 0, "checks": [], "features": [] }));
    }
    let dir = session.root.join(ARCHMAP_DIR);
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let (entries, total) = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok(v) => v,
        Err(e) => return Reply::protocol(e),
    };
    let docs = match scan_docs(&session.root) {
        Ok((doc_entries, _skipped)) => doc_entries,
        Err(e) => return Reply::protocol(e),
    };
    let doc_map = docs_by_feature(&docs);
    // 冲突预警（M3 R5b，D27）：与 assemble_inbox 同一纯函数/同款输入——features[].conflict
    // 与收件箱 conflict 候选同源（判定只有 conflict::doc_conflicts 一份；三态推导不动）。
    let doc_conflicts = crate::conflict::doc_conflicts(&features.features, &entries, &doc_map);
    let feature_values: Vec<Value> = derive_feature_healths(&session.root, &features.features, &entries, &doc_map)
        .iter()
        .map(|h| health_value(h, doc_conflicts.get(&h.feature)))
        .collect();
    let tail_start = total.saturating_sub(CHECKS_TAIL_LIMIT);
    let checks: Vec<Value> = entries
        .iter()
        .skip(tail_start)
        .map(|r| serde_json::to_value(r).unwrap_or_else(|_| json!({})))
        .collect();
    Reply::ok(json!({
        "project": key,
        "total": total,
        "checks": checks,
        "features": feature_values,
    }))
}

/// 逐功能健康推导（GET /api/checks 与 GET /api/report 共用同一装配——M3 R5c「体检汇总
/// 同源」的机械保证：git 基准 / 文件 mtime / 归属文档表逐项同款，两个端点不可能分叉）。
/// 只推导**配置了 check** 的功能（features.json 序；未配置的由调用方按 `no_check` 计数）。
fn derive_feature_healths(
    root: &Path,
    features: &[Feature],
    entries: &[CheckEntry],
    doc_map: &BTreeMap<String, Vec<(String, u64)>>,
) -> Vec<FeatureHealth> {
    let mut out = Vec::new();
    for f in features.iter().filter(|f| f.check.is_some()) {
        let records_f = entries_for(entries, &f.id, None);
        // git 基准按推导分支取：运行记录分支 = 最近一次通过记录的 commit；豁免分支 =
        // 被豁免红灯记录（ref 指向）的 commit；git 不可用 / 基准失效 → None（mtime 退回口径）。
        let git_changes = health_base_commit(&records_f)
            .as_deref()
            .and_then(|c| git_changes_since(root, c));
        let mut file_mtimes: BTreeMap<String, u64> = BTreeMap::new();
        for file in &f.files {
            file_mtimes.insert(file.clone(), mtime_secs_of(&root.join(file)).max(0) as u64);
        }
        let empty_docs: Vec<(String, u64)> = Vec::new();
        let docs_f = doc_map.get(&f.id).unwrap_or(&empty_docs);
        out.push(derive_health(
            &FeatureRef { id: &f.id, name: &f.name, check: f.check.as_deref().unwrap_or("") },
            &HealthInput {
                records: &records_f,
                files: &f.files,
                git_changes: git_changes.as_ref(),
                docs: docs_f,
                file_mtimes: &file_mtimes,
            },
        ));
    }
    out
}

/// FeatureHealth → 响应 JSON（字段序固定，契约 §checks；`waiver` 只在已豁免态出现——
/// 其余态无该键，与契约「已豁免态增 waiver 对象」口径一致；`conflict`（M3 R5b，D27）只在
/// 冲突信号出现时携带——画布黄条/功能抽屉说明的数据源，与收件箱 conflict 候选同一次推导）。
fn health_value(h: &FeatureHealth, conflict: Option<&crate::conflict::DocConflict>) -> Value {
    let mut v = json!({
        "feature": h.feature,
        "name": h.name,
        "state": h.state,
        "last_at": h.last_at,
        "last_ok": h.last_ok,
        "changed": h.changed,
    });
    if let Some(w) = &h.waiver {
        v["waiver"] = json!({
            "at": w.at,
            "by": w.by,
            "reason": w.reason,
            "acceptance": w.acceptance,
        });
    }
    if let Some(cf) = conflict {
        v["conflict"] = json!({
            "docs": cf.docs,
            "base_at": cf.base_at,
        });
    }
    v
}

#[derive(Debug, Deserialize)]
struct ChecksRunRequest {
    project: Option<String>,
    /// 缺省 = 全部配置了 check 的功能（features.json 顺序）。
    feature: Option<String>,
    /// 点名验收条目（M3 R1a D32）：须与 `feature` 同给（条目 id 功能内唯一）；
    /// 跑该条目的 `check` 命令，记录落条目级（`acceptance` 字段）。
    acceptance: Option<String>,
    /// 超时秒数（1–[`MAX_TIMEOUT_SECS`]，缺省 [`DEFAULT_TIMEOUT_SECS`]）。
    timeout_secs: Option<u64>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。
    actor: Option<String>,
}

/// POST /api/checks/run（显式写，PLAN §11.9 §2 安全约束）：跑指定功能或全部配置了
/// check 的功能；M3 R1a（D32）增 `acceptance` 参数点名验收条目（条目级 `check` 只在
/// 显式点名时运行，不进健康三态推导）——子进程执行（不经 shell、stdin 关闭、超时强杀）
/// + checks.jsonl 确定性记录落盘 + check 事件追加。任何校验失败都发生在**任何子进程
/// 启动之前**（零运行零写入）；只读项目 403 `check_readonly`（不惰性建骨架——记录是
/// 体检的产物，不是建档案的意图）。
fn checks_run(state: &AppState, body: &[u8]) -> Reply {
    let req: ChecksRunRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let timeout_secs = match req.timeout_secs {
        None => DEFAULT_TIMEOUT_SECS,
        Some(n) if (1..=MAX_TIMEOUT_SECS).contains(&n) => n,
        Some(n) => {
            return Reply::bad_param(format!(
                "timeout_secs 必须在 1–{MAX_TIMEOUT_SECS} 秒之间：{n}"
            ))
        }
    };
    let feature_name = req.feature.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let acceptance_name = req.acceptance.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if acceptance_name.is_some() && feature_name.is_none() {
        // 条目 id 功能内唯一：单点名 acceptance 无法寻址，必须同给 feature。
        return Reply::bad_param("点名验收条目必须同时给 feature（条目 id 是功能内唯一的）");
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let dir = session.root.join(ARCHMAP_DIR);
    // 只读项目拒绝运行（含未初始化——无 .archmap/ 即只读打开）：记录是体检的产物，
    // 不是建档案的意图，惰性建骨架惯例不适用（PLAN §11.9 §2-5；先于功能查找）。
    if !is_initialized(&session.root) {
        return Reply::error(
            403,
            "check_readonly",
            "该项目是只读打开（还没有项目档案），无法运行体检——先初始化项目档案再试",
        );
    }
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    // 目标集：点名条目 →（功能，条目，条目命令）；点名功能 → 该功能（未配置 check =
    // bad_param）；缺省 → 全部配置了 check 的功能（功能级）。
    enum Target<'a> {
        Feature(&'a Feature),
        Entry(&'a Feature, &'a Acceptance),
    }
    let targets: Vec<Target> = match (feature_name, acceptance_name) {
        (Some(id), Some(aid)) => {
            let Some(f) = features.features.iter().find(|f| f.id == id) else {
                return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
            };
            let Some(a) = f.acceptance.as_ref().and_then(|list| list.iter().find(|a| a.id == aid))
            else {
                return Reply::error(
                    404,
                    "acceptance_not_found",
                    format!("功能 {id} 上不存在验收条目 {aid}"),
                );
            };
            vec![Target::Entry(f, a)]
        }
        (Some(id), None) => {
            let Some(f) = features.features.iter().find(|f| f.id == id) else {
                return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
            };
            if f.check.is_none() {
                return Reply::bad_param(format!(
                    "功能 {id} 未配置体检命令（features.json 的 check 字段），无命令可运行"
                ));
            }
            vec![Target::Feature(f)]
        }
        _ => features.features.iter().filter(|f| f.check.is_some()).map(Target::Feature).collect(),
    };
    // 运行前对当前声明值再过一遍安全校验（手编 features.json 绕过声明校验的，运行闸门照拦；
    // 任一不合法 → 整个请求 bad_param，一个子进程都不启动）。条目级命令缺省 = 人工验收
    // 条目（无自动化）→ bad_param（无命令可运行）。
    for t in &targets {
        let (fid, cmd, is_entry) = match t {
            Target::Feature(f) => (f.id.as_str(), f.check.as_deref().unwrap_or(""), false),
            Target::Entry(f, a) => {
                let Some(cmd) = a.check.as_deref().filter(|c| !c.trim().is_empty()) else {
                    return Reply::bad_param(format!(
                        "验收条目 {}:{} 未配置体检命令（人工验收条目），无命令可运行",
                        f.id, a.id
                    ));
                };
                (f.id.as_str(), cmd, true)
            }
        };
        if let Err(m) = validate_check_cmd(cmd) {
            let what = if is_entry { "验收条目" } else { "功能" };
            return Reply::bad_param(format!("{what} {fid} 的体检命令不合法：{m}"));
        }
    }
    // 归属文档表（判据③）：一次扫描，逐功能取用。
    let docs = match scan_docs(&session.root) {
        Ok((doc_entries, _skipped)) => doc_entries,
        Err(e) => return Reply::protocol(e),
    };
    let doc_map = docs_by_feature(&docs);
    // 记录读一次 + 追加后内存续接：本次运行内的基准与磁盘一致。
    let mut records: Vec<CheckEntry> = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((r, _)) => r,
        Err(e) => return Reply::protocol(e),
    };
    let mut results: Vec<Value> = Vec::new();
    for t in targets {
        let (f, a, cmd) = match &t {
            Target::Feature(f) => (*f, None, f.check.clone().unwrap_or_default()),
            Target::Entry(f, a) => (*f, Some(*a), a.check.clone().unwrap_or_default()),
        };
        let (record, outcome) = match run_and_record_check(
            &session, &dir, f, a, &cmd, timeout_secs, None, None, &mut records, &doc_map, &actor,
        ) {
            Ok(v) => v,
            Err(reply) => return reply,
        };
        results.push(json!({
            "feature": record.feature,
            "acceptance": record.acceptance,
            "cmd": record.cmd,
            "ok": record.ok,
            "timeout": record.timeout,
            "exit": record.exit,
            "changed": record.changed,
            "at": record.at,
            // 输出只随当次响应回传（截断尾部），不落盘（PLAN §11.9 备选 F）。
            "stdout": outcome.stdout,
            "stderr": outcome.stderr,
        }));
    }
    Reply::ok(json!({ "ok": true, "ran": results.len(), "results": results }))
}

/// 一次体检运行的完整落盘（checks/run 与 task/submit 复跑共用——D31「复用 checks/run
/// 全套安全闸门」的实现落点）：改动基线（该体检对象的运行记录子流，条目结论与功能结论
/// 互不混流，D32）→ 跑命令（非交互、超时强杀、输出尾部截断不落盘）→ CheckRecord 落
/// checks.jsonl + `check` 事件 → 记录续接进内存 `records`（本次运行内基准与磁盘一致）。
/// `declared_exit` = agent 申报退出码（task/submit 带；D31 留档比对——与引擎复跑值不一致
/// 时事件 sum 如实标注「以引擎为准」；checks/run 无申报值传 None）。事件 sum/refs 形态同
/// checks/run；`task_id` 给 submit 复跑补 `refs.task` 追溯（checks/run 传 None）。
/// `actor`（0.1.1 铺垫·事件归因）= 本次 check 事件的署名（调用端点归一后传入，缺省「你」）。
fn run_and_record_check(
    session: &Session,
    dir: &Path,
    f: &Feature,
    a: Option<&Acceptance>,
    cmd: &str,
    timeout_secs: u64,
    declared_exit: Option<i64>,
    task_id: Option<&str>,
    records: &mut Vec<CheckEntry>,
    doc_map: &BTreeMap<String, Vec<(String, u64)>>,
    actor: &str,
) -> Result<(CheckRecord, RunOutcome), Reply> {
    let empty_docs: Vec<(String, u64)> = Vec::new();
    let docs_f = doc_map.get(&f.id).unwrap_or(&empty_docs);
    // 改动基线 = 该体检对象的运行记录子流（条目级只看条目自己的记录，功能级只看
    // 功能级记录——条目结论与功能结论互不混流，D32）。
    let object_records = runs_of(&entries_for(records, &f.id, a.map(|x| x.id.as_str())));
    let changed = changed_since_last_pass(&session.root, &object_records, &f.files, docs_f);
    let outcome = run_check_command(&session.root, cmd, timeout_secs);
    let commit = git_head(&session.root);
    let record = CheckRecord {
        at: now_rfc3339(),
        feature: f.id.clone(),
        cmd: cmd.to_string(),
        ok: outcome.ok,
        timeout: outcome.timeout,
        exit: outcome.exit,
        commit,
        changed,
        files: f.files.clone(),
        kind: "run".into(),
        acceptance: a.map(|x| x.id.clone()),
    };
    let label = match a {
        Some(x) => format!("验收 {}·{}", x.id, f.name),
        None => f.name.clone(),
    };
    {
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = append_entry(&dir.join(CHECKS_FILE), &CheckEntry::Run(record.clone())) {
            return Err(Reply::protocol(e));
        }
        let mut sum = if outcome.ok {
            format!("体检通过「{label}」")
        } else if outcome.timeout {
            format!("体检失败「{label}」（超时 {} 秒被终止）", timeout_secs)
        } else {
            format!("体检失败「{label}」")
        };
        // D31 留档比对：申报值与引擎复跑值不一致 → sum 如实标注（以引擎为准）。
        if let Some(d) = declared_exit {
            if outcome.exit != i32::try_from(d).ok() {
                sum.push_str(&format!("（申报退出码 {d} 与引擎复跑不一致，以引擎为准）"));
            }
        }
        let mut refs = BTreeMap::new();
        refs.insert("feature".to_string(), Value::from(f.id.as_str()));
        refs.insert(
            "result".to_string(),
            Value::from(if outcome.ok { "pass" } else { "fail" }),
        );
        if let Some(x) = a {
            refs.insert("acceptance".to_string(), Value::from(x.id.as_str()));
        }
        if let Some(t) = task_id {
            refs.insert("task".to_string(), Value::from(t));
        }
        let event = Event::new(EventKind::Check, actor, &sum, refs);
        if let Err(e) = append_event(&dir.join(EVENTS_FILE), &event) {
            return Err(Reply::protocol(e));
        }
    }
    records.push(CheckEntry::Run(record.clone()));
    Ok((record, outcome))
}

#[derive(Debug, Deserialize)]
struct ChecksWaiveRequest {
    project: Option<String>,
    /// 被豁免的功能（必填）。
    feature: Option<String>,
    /// 点名验收条目级豁免（M3 R1a D33）；缺省 = 功能级豁免。
    acceptance: Option<String>,
    /// 为什么放行（必填非空）。
    reason: Option<String>,
    /// 谁签字（可选；缺省或空白 → 引擎落档「用户」；引擎不认证、如实记录）。
    by: Option<String>,
    /// 事件署名（0.1.1 铺垫·事件归因）：可选；缺省或空白 → 「你」。与签字人 `by` 分工：
    /// by 是签字人（落豁免记录 + 事件 `refs.by`），actor 是这笔事件记在谁名下。
    actor: Option<String>,
}

/// POST /api/checks/waive（显式写，M3 R1a，D33，PLAN §13.2）：红灯签字放行——
/// checks.jsonl 追加一条豁免记录（与运行记录同源同文件，只追加纪律不变，不进写前
/// 快照）+ `waive` 事件（第 13 个 kind）。前置校验 = 对被点名对象（功能级或
/// `acceptance` 点名的条目级）跑**同一健康判定表**（不另行翻找记录）：当前态失败 →
/// 允许豁免；已豁免 → `bad_param`（连续 waive 拒绝、不跳过豁免往前找旧红灯）；通过 /
/// 待复检 / 无记录 → `bad_param`（无生效红灯可豁免）；`acceptance` 点名的条目不存在 →
/// `acceptance_not_found`。只读项目 403 `check_readonly`（与 checks/run 同款：记录落盘
/// 是体检域的产物，不建骨架）。
fn checks_waive(state: &AppState, body: &[u8]) -> Reply {
    let req: ChecksWaiveRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.feature.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 feature");
    };
    let actor = match normalize_actor(req.actor) {
        Ok(a) => a,
        Err(reply) => return reply,
    };
    let Some(reason) = req.reason.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 reason（为什么放行）");
    };
    if reason.len() > MAX_TEXT_LEN {
        return Reply::bad_param(format!("reason 超过 {MAX_TEXT_LEN} 字符"));
    }
    // by 可选：缺省或空白 → 「用户」（引擎不认证、如实记录；waiver.by 必填非空由此保证）。
    let by = match req.by.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => {
            if s.len() > MAX_TEXT_LEN {
                return Reply::bad_param(format!("by 超过 {MAX_TEXT_LEN} 字符"));
            }
            s.to_string()
        }
        _ => "用户".to_string(),
    };
    let acceptance = req.acceptance.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let dir = session.root.join(ARCHMAP_DIR);
    // 只读项目拒绝（含未初始化）：豁免记录是体检域的写产物，惰性建骨架惯例不适用
    //（与 checks/run 同款先例；先于功能查找）。
    if !is_initialized(&session.root) {
        return Reply::error(
            403,
            "check_readonly",
            "该项目是只读打开（还没有项目档案），无法签字放行——先初始化项目档案再试",
        );
    }
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let Some(feature) = features.features.iter().find(|f| f.id == id) else {
        return Reply::error(404, "feature_not_found", format!("功能 id 不存在：{id}"));
    };
    if let Some(aid) = acceptance {
        let exists = feature.acceptance.as_ref().is_some_and(|list| list.iter().any(|a| a.id == aid));
        if !exists {
            return Reply::error(
                404,
                "acceptance_not_found",
                format!("功能 {id} 上不存在验收条目 {aid}"),
            );
        }
    }
    let (entries, _total) = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok(v) => v,
        Err(e) => return Reply::protocol(e),
    };
    // 对被点名对象跑同一健康判定表（功能级子流 / 条目级子流）。
    let records = entries_for(&entries, id, acceptance);
    let git_changes = health_base_commit(&records)
        .as_deref()
        .and_then(|c| git_changes_since(&session.root, c));
    let mut file_mtimes: BTreeMap<String, u64> = BTreeMap::new();
    for file in &feature.files {
        let m = mtime_secs_of(&session.root.join(file)).max(0) as u64;
        file_mtimes.insert(file.clone(), m);
    }
    let docs = match scan_docs(&session.root) {
        Ok((doc_entries, _skipped)) => doc_entries,
        Err(e) => return Reply::protocol(e),
    };
    let doc_map = docs_by_feature(&docs);
    let empty_docs: Vec<(String, u64)> = Vec::new();
    let docs_f = doc_map.get(id).unwrap_or(&empty_docs);
    let health = derive_health(
        &FeatureRef { id, name: &feature.name, check: feature.check.as_deref().unwrap_or("") },
        &HealthInput {
            records: &records,
            files: &feature.files,
            git_changes: git_changes.as_ref(),
            docs: docs_f,
            file_mtimes: &file_mtimes,
        },
    );
    // 判定：只有失败可豁免；已豁免（连续 waive 拒绝）/ 通过 / 待复检 / 无记录一律拒绝。
    // 先判健康态再取红灯：waived（连续 waive）与豁免后新改动（待复检）两态的最后一条
    // 记录都是豁免记录（derive_health 判定表），e.run() 取不到值——若先取 red 会让这两
    // 种拒绝误落「还没有任何体检记录」文案，专属文案分支沦为死代码（监督整改 M3R1）。
    match health.state {
        crate::checks::HEALTH_FAIL => {}
        crate::checks::HEALTH_WAIVED => {
            return Reply::bad_param(
                "该体检对象已有生效豁免：须复检产生新红灯后方可再次豁免",
            )
        }
        other => {
            return Reply::bad_param(format!(
                "该体检对象当前健康态是 {other}（通过/待复检/还没跑），无生效红灯可豁免"
            ))
        }
    }
    // 走到这里 state=fail：判定表上它只能由「最后一条是失败运行记录」产生，red 必然
    // 可取（=生效红灯，豁免 ref 指向它）；else 分支防御性兜底，实际不可达。
    let Some(red) = records.last().and_then(|e| e.run()) else {
        return Reply::bad_param("该体检对象还没有任何体检记录，无生效红灯可豁免");
    };
    let record = WaiverRecord {
        at: now_rfc3339(),
        feature: id.to_string(),
        kind: "waiver".into(),
        acceptance: acceptance.map(str::to_string),
        waiver: WaiverSignature { reason: reason.to_string(), by },
        reference: red.at.clone(),
    };
    {
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = append_entry(&dir.join(CHECKS_FILE), &CheckEntry::Waiver(record.clone())) {
            return Reply::protocol(e);
        }
        // waive 事件（第 13 个 kind）：sum 白话「『<功能名>』体检红灯已签字放行」，
        // refs 带功能与豁免摘要（by / ref / 条目级另有 acceptance）。
        let mut refs = BTreeMap::new();
        refs.insert("feature".to_string(), Value::from(id));
        refs.insert("by".to_string(), Value::from(record.waiver.by.as_str()));
        refs.insert("ref".to_string(), Value::from(record.reference.as_str()));
        if let Some(aid) = acceptance {
            refs.insert("acceptance".to_string(), Value::from(aid));
        }
        let event = Event::new(EventKind::Waive, &actor, &format!("『{}』体检红灯已签字放行", feature.name), refs);
        if let Err(e) = append_event(&dir.join(EVENTS_FILE), &event) {
            return Reply::protocol(e);
        }
    }
    Reply::ok(json!({
        "ok": true,
        "waiver": {
            "at": record.at,
            "feature": record.feature,
            "kind": record.kind,
            "acceptance": record.acceptance,
            "waiver": { "reason": record.waiver.reason, "by": record.waiver.by },
            "ref": record.reference,
        },
    }))
}

// ---- M2 第 9 轮：改动影响 diff（PLAN D14，契约 §diff）----

#[derive(Debug, Deserialize)]
struct DiffAffectedRequest {
    project: Option<String>,
    /// 缺省 = `"worktree"`（分析工作区改动）；`"commits"` = 提交范围 from..to。
    mode: Option<String>,
    /// commits 模式的范围起点（引用名或 40 位 hash；worktree 模式忽略）。
    from: Option<String>,
    /// commits 模式的范围终点（缺省无——必须显式给出，避免「到 HEAD」的隐含语义漂移）。
    to: Option<String>,
}

/// POST /api/diff/affected（只读零写入，PLAN D14；方向反转 2026-11-21 拍板，§13.2-D34）：
/// 改动集（提交范围或工作区改动，全部只读 git 且 `git -C <目标仓>`）+ 沿 import/mod 边
/// **入边闭包** BFS 的受影响文件/功能与层数（改动文件点亮直接或间接 import 它的文件——
/// 谁依赖我谁受影响，层数 = 最短引用链长）。BFS 与画布亮灯波及共用同一份图（会话扫描）
/// 同一套算法（`archmap_core::diff::affected_closure` 对齐 ui downstreamHops，同一反转后
/// 实现）。边界（D14 + D34 定稿）：①只标受影响面——改动文件引用的依赖不亮；②跨仓不做
/// （单项目端点）；③HTTP 契约边等动态调用边不在静态图内；④只在本端点被显式调用时计算
/// 一次，无后台自动 diff。只读项目（未建档）403 `diff_readonly` 拒绝、零写入不建骨架
/// （checks_run 同款先例：本端点的价值在功能层联动，界面入口只在已初始化项目的画布提供）；
/// 非 git 仓 400 `diff_no_git`。工作区改动含未入图文件时走既有增量扫描（do_scan，只写
/// 引擎缓存目录）把新文件带进图再推导——点亮用的图就是 UI 渲染的那份。
fn diff_affected(state: &AppState, body: &[u8]) -> Reply {
    let req: DiffAffectedRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let mode = req.mode.as_deref().unwrap_or("worktree");
    if mode != "worktree" && mode != "commits" {
        return Reply::bad_param(format!("mode 取值非法：{mode}（可选 worktree,commits）"));
    }
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if session.mode != Mode::Initialized {
        return Reply::error(
            403,
            "diff_readonly",
            "该项目是只读打开（还没有项目档案），改动影响分析不可用——先初始化项目档案再试",
        );
    }
    // 非 git 仓 / 无提交：改动语义不存在，显式报错而不是假装空集（空集专指「有仓无改动」）。
    if git_head(&session.root).is_none() {
        return Reply::error(400, "diff_no_git", "该项目不是 git 仓（或还没有提交），无法计算改动");
    }
    // 改动集（只读 git；commits 模式的范围先过 valid_ref 形态闸门再交给 git）。
    let changed: BTreeSet<String> = match mode {
        "worktree" => match diff::worktree_changes(&session.root) {
            Some(s) => s,
            // git_head 已证可用，此处 None 属异常（竞态删 .git 等）：按非 git 仓口径报。
            None => return Reply::error(400, "diff_no_git", "读取 git 状态失败，无法计算改动"),
        },
        _ => {
            let (Some(from), Some(to)) =
                (req.from.as_deref().map(str::trim), req.to.as_deref().map(str::trim))
            else {
                return Reply::bad_param("commits 模式需要 from 与 to 两个提交引用");
            };
            if !diff::valid_ref(from) || !diff::valid_ref(to) {
                return Reply::bad_param(format!("提交引用形态非法：{from}..{to}"));
            }
            match diff::commit_range_files(&session.root, from, to) {
                Some(s) => s,
                None => {
                    return Reply::bad_param(format!(
                        "提交范围无效（引用不存在或 git 读取失败）：{from}..{to}"
                    ))
                }
            }
        }
    };
    // 会话图：无扫描先惰性首扫（与 graph 同一份图）。
    let (mut scan, mut head) = ensure_scan(state, &session);
    let live: BTreeSet<String> = scan.files.iter().cloned().collect();
    // 工作区改动里未入图的文件（untracked 新文件常态）：先走既有增量扫描再点亮（D14）。
    // 提交范围模式不重扫——历史范围里的文件可能早已删除，重扫救不回来，如实报 offgraph。
    let mut rescan = false;
    let mut offgraph: BTreeSet<String> = changed.difference(&live).cloned().collect();
    if mode == "worktree" && !offgraph.is_empty() {
        let outcome = do_scan(state, &session, false);
        head = outcome.head.clone();
        scan = outcome.output.result;
        let live2: BTreeSet<String> = scan.files.iter().cloned().collect();
        offgraph = changed.difference(&live2).cloned().collect();
        rescan = true;
        state.sessions().insert(
            path_string(&session.root),
            Session { scan: Some(scan.clone()), head: head.clone(), ..session.clone() },
        );
    }
    // 受影响闭包 BFS（入边方向：谁引用我；同 ui downstreamHops 语义；改动集本身是起点，
    // 不含在结果里）。
    let affected = diff::affected_closure(&changed, &scan.edges);
    // 受影响功能：挂载文件命中改动集（0 层）或受影响闭包（其层数），取该功能最小层数。
    let features = match load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
        Ok(f) => f.features,
        Err(e) if e.is_not_found() => Vec::new(),
        Err(e) => return Reply::protocol(e),
    };
    let mut feature_hits: Vec<Value> = Vec::new();
    for f in &features {
        let mut min_hop: Option<usize> = None;
        for file in &f.files {
            let hop = if changed.contains(file) {
                Some(0)
            } else {
                affected.get(file).copied()
            };
            if let Some(h) = hop {
                min_hop = Some(match min_hop {
                    Some(m) => m.min(h),
                    None => h,
                });
            }
        }
        if let Some(hop) = min_hop {
            feature_hits.push(json!({ "id": f.id, "name": f.name, "hop": hop }));
        }
    }
    feature_hits.sort_by(|a, b| {
        (a["hop"].as_u64().unwrap_or(0), a["id"].as_str().unwrap_or(""))
            .cmp(&(b["hop"].as_u64().unwrap_or(0), b["id"].as_str().unwrap_or("")))
    });
    let changed_list: Vec<String> = changed.iter().cloned().collect();
    let off_list: Vec<String> = offgraph.iter().cloned().collect();
    // 契约口径（§diff）：affected 按层数升序、同层按路径字典序。R9 初版直接按 BTreeMap
    // 路径序返回，与契约正文不一致——旧夹具两序恰好重合未暴露，方向反转切片（D34）按
    // 契约正文对齐实现（反转后闭包 {a:2, b:1} 形态立刻分叉）。
    let mut affected_pairs: Vec<(String, usize)> =
        affected.iter().map(|(p, h)| (p.clone(), *h)).collect();
    affected_pairs.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    let affected_list: Vec<Value> = affected_pairs
        .into_iter()
        .map(|(path, hop)| json!({ "path": path, "hop": hop }))
        .collect();
    Reply::ok(json!({
        "project": path_string(&session.root),
        "mode": mode,
        "range": if mode == "commits" {
            json!({ "from": req.from.as_deref().unwrap_or(""), "to": req.to.as_deref().unwrap_or("") })
        } else {
            Value::Null
        },
        "changed": changed_list,
        "changed_offgraph": off_list,
        "rescan": rescan,
        "head": head,
        "affected": affected_list,
        "features": feature_hits,
    }))
}

// ---- M2 第 5 轮·后半：版本管理 history（PLAN §11.10 / D17-D19，契约 §history）----

/// 写前快照（D17）：把本次即将整体改写或删除的 `.archmap/` 内文件原样入史。
/// 调用方必须已持 WRITE_LOCK；返回批次 id（None = 无可快照文件——新建类或内容去重）。
/// 快照失败按 protocol_error 返回、零落盘（写前失败安全：调用方不应继续写）。
fn snapshot_before(root: &Path, op: &str, targets: &[PathBuf]) -> Result<Option<String>, Reply> {
    snap_before(root, op, targets).map_err(Reply::protocol)
}

/// HistoryError → HTTP：Bad* → 400 bad_param；NotFound → 404 history_not_found；
/// Protocol → 422/500 protocol_error。
fn history_err(e: HistoryError) -> Reply {
    match e {
        HistoryError::BadId(_) | HistoryError::BadPath(_) => Reply::bad_param(e.to_string()),
        HistoryError::NotFound(m) => Reply::error(404, "history_not_found", m),
        HistoryError::Protocol(pe) => Reply::protocol(pe),
    }
}

/// GET /api/history?project=（只读零写入，D19）：版本批次列表（新→旧，逐文件
/// deleted_now 现算回收站态）+ 批次总数。只读 / 未初始化项目 → 空表 200（`history/`
/// 缺失视为空，同 inbox/checks 口径）；manifest 损坏 → protocol_error（显式暴露）。
fn history_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let batches = match read_batches(&session.root) {
        Ok(b) => b,
        Err(e) => return Reply::protocol(e),
    };
    let total = batches.len();
    let body = serde_json::to_value(&batches).unwrap_or_else(|_| json!([]));
    Reply::ok(json!({ "project": path_string(&session.root), "total": total, "batches": body }))
}

/// GET /api/history/item?project=&id=&path=（只读零写入，D19）：读某版内容——
/// 快照全文 + 当前磁盘全文（文件已删为 null；ui 端 diff 与恢复预览共用这一份数据）。
/// path 必须在该批次 manifest 的 files 内（禁读取批次外文件）。
fn history_item(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = q.get("id").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let Some(path) = q.get("path").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 path");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let snap = match read_snapshot(&session.root, id, path) {
        Ok(s) => s,
        Err(e) => return history_err(e),
    };
    Reply::ok(json!({
        "project": path_string(&session.root),
        "id": snap.id,
        "at": snap.at,
        "op": snap.op,
        "path": snap.path,
        "content": snap.content,
        "current": snap.current,
    }))
}

#[derive(Debug, Deserialize)]
struct HistoryRestoreRequest {
    project: Option<String>,
    id: Option<String>,
    /// 缺省 = 恢复批次内全部文件；给定 = 只恢复该文件（必须在批次 manifest 的 files 内）。
    path: Option<String>,
}

/// POST /api/history/restore（显式写，D18）：把快照全文写回原路径（文件已删则重建）。
/// 走显式写全流程：会话查找 → write_guard → 写锁 → 校验 → **恢复前对当前将被覆盖的文件
/// 再快照一批**（`op:"history/restore"` 防误恢复；内容与快照一致时去重不建批次）→ 落盘。
/// 恢复粒度 = 文件版本：整文件回到快照时刻，同文件其他对象的后续改动一并回退。
/// 只读 / 未初始化项目无历史可恢复 → 404 `history_not_found` 零写入、不建骨架。
fn history_restore(state: &AppState, body: &[u8]) -> Reply {
    let req: HistoryRestoreRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(project) = req.project.filter(|p| !p.trim().is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(id) = req.id.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 id");
    };
    let session = match lookup_session(state, &project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    if let Err(reply) = write_guard(state, &session.root) {
        return reply;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // 校验批次与恢复清单（快照目录缺失 = 无历史 → NotFound，先于任何写入）。
    let targets = match resolve_restore(&session.root, &id, req.path.as_deref()) {
        Ok(t) => t,
        Err(e) => return history_err(e),
    };
    // 防误恢复（D18）：恢复前对当前将被覆盖的文件再快照一批。
    let current_paths: Vec<PathBuf> =
        targets.iter().map(|(_, norm)| session.root.join(norm.replace('\\', "/"))).collect();
    let guard_batch = match snapshot_before(&session.root, "history/restore", &current_paths) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let mut restored = Vec::new();
    for (rel, norm) in &targets {
        let snap = match read_snapshot(&session.root, &id, norm) {
            Ok(s) => s,
            Err(e) => return history_err(e),
        };
        // rel 是相对 `.archmap/` 的布局（批次内存储形态）；写回目标 = root/.archmap/<rel>。
        let dest = session.root.join(ARCHMAP_DIR).join(rel);
        if let Some(parent) = dest.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                return Reply::protocol(archmap_core::protocol::ProtocolError::Io {
                    path: parent.to_path_buf(),
                    source: e,
                });
            }
        }
        if let Err(e) = std::fs::write(&dest, snap.content.as_bytes()) {
            return Reply::protocol(archmap_core::protocol::ProtocolError::Io {
                path: dest.clone(),
                source: e,
            });
        }
        restored.push(norm.clone());
    }
    Reply::ok(json!({
        "ok": true,
        "restored": restored,
        "snapshot_id": guard_batch,
    }))
}

// ---- M3 R5a：回放 GET /api/replay（契约 §回放，PLAN §13.2-D26）----

/// GET /api/replay?project=&at=<RFC 3339 秒精度>（只读零写入，D26）：按「含该文件的
/// 最晚 ≤at 快照批次」重建 features.json / layout.json / specs / tasks / pits / memory
/// 的历史态（快照字节即历史字节，写前快照口径见 archmapd::replay 模块头）；checks 按
/// `at ≤ t` 过滤后跑同一健康推导纯函数得历史三态、events 按 `at ≤ t` 过滤得历史时间线。
/// 响应必附 `effective_at`（实际采用的快照时刻，恒 ≤ at）与 `gaps[]` 缺口标注（该时刻
/// 无快照 → 不显示并注明口径；早于该维度最早快照 →「该时段无留档」，绝不猜测补全）+
/// `notes[]`（代码层不回放等覆盖不到的维度如实说明）。只读/未初始化项目 → 全空 200；
/// manifest / 快照损坏 → protocol_error 显式暴露；`at` 非法 → bad_param。
fn replay_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let Some(at) = q.get("at").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 at");
    };
    let Some(at_secs) = rfc3339_secs(at) else {
        return Reply::bad_param(format!(
            "at 必须是 RFC 3339 时刻（秒精度，如 2026-11-18T10:00:00Z）：{at}"
        ));
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let outcome = match build_replay(&session.root, at_secs) {
        Ok(o) => o,
        Err(e) => return Reply::protocol(e),
    };
    // checks 尾部截取与 GET /api/checks 同口径（推导用全量，响应取尾部）。
    let tail_start = outcome.checks.len().saturating_sub(CHECKS_TAIL_LIMIT);
    let checks: Vec<Value> = outcome.checks[tail_start..]
        .iter()
        .map(|r| serde_json::to_value(r).unwrap_or_else(|_| json!({})))
        .collect();
    // 回放态三态走历史记录子流推导（D26 范围=功能层三态）；历史归属文档 mtime 不在快照
    // 素材里，冲突预警不进回放范围（D27 消费面=当前态三处），如实不带 conflict。
    let health: Vec<Value> = outcome.health.iter().map(|h| health_value(h, None)).collect();
    let features = outcome
        .features
        .as_ref()
        .map(|f| serde_json::to_value(f).unwrap_or_else(|_| json!([])));
    let layout = outcome.layout.as_ref().map(|l| json!({ "positions": l.positions, "camera": l.camera }));
    let gaps: Vec<Value> = outcome
        .gaps
        .iter()
        .map(|g| json!({ "scope": g.scope, "code": g.code, "message": g.message }))
        .collect();
    Reply::ok(json!({
        "project": path_string(&session.root),
        "at": at,
        "effective_at": outcome.effective_at,
        "batch": outcome.batch,
        "features": features,
        "layout": layout,
        "tasks": serde_json::to_value(&outcome.tasks).unwrap_or_else(|_| json!([])),
        "specs": serde_json::to_value(&outcome.specs).unwrap_or_else(|_| json!([])),
        "pits": serde_json::to_value(&outcome.pits).unwrap_or_else(|_| json!([])),
        "memory": serde_json::to_value(&outcome.memory).unwrap_or_else(|_| json!([])),
        "health": health,
        "checks": checks,
        "events": serde_json::to_value(&outcome.events).unwrap_or_else(|_| json!([])),
        "gaps": gaps,
        "notes": outcome.notes,
    }))
}

// ---- M3 R5c：巡视周报 GET /api/report（契约 §巡视周报，PLAN §13.2-D28 / §13.3-R5c）----

/// 只读 / 未初始化项目的四件全零响应（同 inbox/checks 口径：不扫描、零写入、不建骨架）。
fn empty_report_body(project: &str) -> Value {
    json!({
        "project": project,
        "health": {
            "pass": 0, "fail": 0, "stale": 0, "waived": 0, "no_check": 0,
            "failed": [], "last_pass_at": null, "last_fail_at": null,
        },
        "docs": { "count": 0, "recent7": 0, "items": [] },
        "pits": { "count": 0, "recent7": 0, "items": [] },
        "tasks": { "count": 0, "recent7": 0, "items": [] },
    })
}

/// GET /api/report?project=（只读零写入）：D28 巡视周报四件聚合，**打开现算 + 手动
/// 「重新盘点」**——端点只读现算，零定时器、零后台线程、零落盘（基线纪律：断言无任何
/// 定时器/常驻创建路径）；响应不含墙钟字段，两次调用逐字节一致（确定性前提）。
///
/// 四件与同源关系：①体检汇总 = 与 `GET /api/checks` 同一份 `derive_feature_healths`
/// 装配（四态计数 + 失败功能清单 + 全库最近通过/失败时刻，功能级运行记录——豁免行与
/// 条目级记录不入）；②陈旧文档盘点 = 归属文档 mtime 超 30 天（[`DOC_STALE_DAYS`]，D28
/// v1 定稿新阈值）∪ 任务引用失联（docref 规则同一次推导取件——「失联判定 docref 规则
/// 同源」）；③坑复核提醒 = pitverify 规则、④任务停滞清单 = taskstall 规则，均为
/// `provider_for().collect` 同一次推导取件（`assemble_inbox` 与 `/api/inbox` 共用装配，
/// 禁止另写第二份判定）。各问题件附 `recent7`（D28「最近 7 天新增 / 现存全部」两层的
/// 新增层 = 问题 onset 落在最近 7 天内；失联无时刻可判 → 只入现存）。
///
/// 口径注记：收件箱「忽略」的候选在周报仍如实点名——忽略是收件箱对单条建议的不再提示，
/// 周报是现存问题的时点快照（D28「现存问题不按周截断」同理）。只读 / 未初始化项目 →
/// 四件全零 200；协议文件损坏 → protocol_error。
fn report_get(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let key = path_string(&session.root);
    if session.mode != Mode::Initialized {
        return Reply::ok(empty_report_body(&key));
    }
    // ---- ②③④：收件箱规则 provider 同一次推导（同源取件，不另写判定）----
    let bundle = match assemble_inbox(state, &session) {
        Ok(b) => b,
        Err(reply) => return reply,
    };
    let provider = provider_for();
    let candidates = provider.collect(&bundle.input());
    let doc_missing: Vec<&Candidate> = candidates.iter().filter(|c| c.kind == "docref").collect();
    let pit_items_src: Vec<&Candidate> = candidates.iter().filter(|c| c.kind == "pitverify").collect();
    let task_items_src: Vec<&Candidate> = candidates.iter().filter(|c| c.kind == "taskstall").collect();
    let now = bundle.now_secs;

    // ---- ①体检汇总：与 GET /api/checks 同一份推导装配 ----
    let dir = session.root.join(ARCHMAP_DIR);
    let entries = match read_entries(&dir.join(CHECKS_FILE)) {
        Ok((e, _total)) => e,
        Err(e) => return Reply::protocol(e),
    };
    let docs = match scan_docs(&session.root) {
        Ok((doc_entries, _skipped)) => doc_entries,
        Err(e) => return Reply::protocol(e),
    };
    let doc_map = docs_by_feature(&docs);
    let healths = derive_feature_healths(&session.root, &bundle.features, &entries, &doc_map);
    let states: Vec<(String, String, &str)> = healths
        .iter()
        .map(|h| (h.feature.clone(), h.name.clone(), h.state))
        .collect();
    let no_check = bundle.features.iter().filter(|f| f.check.is_none()).count();
    // 最近通过/失败时刻 = 功能级运行记录（豁免行无运行结论、条目级不属功能徽标语义）。
    let runs: Vec<(bool, String)> = entries
        .iter()
        .filter_map(|e| e.run())
        .filter(|r| r.acceptance.is_none())
        .map(|r| (r.ok, r.at.clone()))
        .collect();
    let health = summarize_health(&states, no_check, &runs);

    // ---- ②陈旧文档盘点：归属文档 >30 天（新阈值）+ docref 失联取件 ----
    let stale = stale_docs(&doc_map, now);
    let feature_name_of = |id: &str| {
        bundle
            .features
            .iter()
            .find(|f| f.id == id)
            .map(|f| format!("{}（{id}）", f.name))
            .unwrap_or_else(|| id.to_string())
    };
    let mut doc_items: Vec<Value> = stale
        .iter()
        .map(|d| {
            let days = d.age_secs / DAY_SECS;
            let owners: Vec<String> = d.features.iter().map(|id| feature_name_of(id)).collect();
            json!({
                "kind": "stale",
                "project": key,
                "id": format!("stale:{}", d.path),
                "path": d.path,
                "days": days,
                "features": d.features,
                "title": format!("文档「{}」已 {days} 天没有改动", d.path),
                "suggest": "请查阅：内容可能已落后于代码，如已过时请更新到当前状态。",
                "evidence": [format!("归属功能：{}", owners.join("、"))],
            })
        })
        .collect();
    let recent7_docs = stale
        .iter()
        .filter(|d| within_recent7(d.age_secs, DOC_STALE_DAYS))
        .count();
    for c in &doc_missing {
        // docref 失联候选（同一次推导）：无「成问题」时刻可判 → 不入最近 7 天新增层。
        doc_items.push(json!({
            "kind": "missing",
            "project": key,
            "id": c.id,
            "path": null,
            "days": null,
            "features": [],
            "title": c.title,
            "suggest": c.suggest,
            "evidence": c.evidence,
        }));
    }
    // 失联件只入「现存全部」：无「成问题」时刻可判，不进最近 7 天新增层。

    // ---- ③④：pitverify / taskstall 候选原样带件（days = 同一次推导的 age）----
    let pit_items: Vec<Value> = pit_items_src
        .iter()
        .map(|c| {
            let mut v = c.to_value(&key);
            v["days"] = c
                .age_secs
                .map(|s| json!(s / DAY_SECS))
                .unwrap_or(Value::Null);
            v
        })
        .collect();
    let recent7_pits = pit_items_src
        .iter()
        .filter(|c| c.age_secs.is_some_and(|age| within_recent7(age, PIT_VERIFY_STALE_DAYS)))
        .count();
    let task_items: Vec<Value> = task_items_src
        .iter()
        .map(|c| {
            let mut v = c.to_value(&key);
            v["days"] = c
                .age_secs
                .map(|s| json!(s / DAY_SECS))
                .unwrap_or(Value::Null);
            v
        })
        .collect();
    let recent7_tasks = task_items_src
        .iter()
        .filter(|c| c.age_secs.is_some_and(|age| within_recent7(age, TASK_STALL_DAYS)))
        .count();

    Reply::ok(json!({
        "project": key,
        "health": {
            "pass": health.pass,
            "fail": health.fail,
            "stale": health.stale,
            "waived": health.waived,
            "no_check": health.no_check,
            "failed": health
                .failed
                .iter()
                .map(|(id, name)| json!({ "id": id, "name": name }))
                .collect::<Vec<_>>(),
            "last_pass_at": health.last_pass_at,
            "last_fail_at": health.last_fail_at,
        },
        "docs": { "count": doc_items.len(), "recent7": recent7_docs, "items": doc_items },
        "pits": { "count": pit_items.len(), "recent7": recent7_pits, "items": pit_items },
        "tasks": { "count": task_items.len(), "recent7": recent7_tasks, "items": task_items },
    }))
}

// ---- M3 R6d（D30-3）：Aegis 兼容只读导出 GET /api/export/aegis ----

/// GET /api/export/aegis?project=（只读零写入，D30-3）：Aegis 兼容单向导出——三段映射
/// `owners`（features[].owner）/ `contracts`（acceptance[] 的 id/text/check）/
/// `boundaries`（features[].files 与 specs/planned 挂载）。装配只有
/// [`crate::export::assemble_aegis_export`] 一份（cargo 单测同源，映射约定见
/// docs/aegis-mapping.md）。不读 Aegis 文件、不引 Aegis 代码依赖（D30-3 拍板）。
/// 只读项目（未初始化、无 `.archmap/`）返回 200 三空段——导出是纯读，同
/// GET /api/checks 只读分支先例，不因无档案而失败、更不因导出而建骨架。
fn export_aegis(state: &AppState, q: &BTreeMap<String, String>) -> Reply {
    let Some(project) = q.get("project").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Reply::bad_param("缺少 project");
    };
    let session = match lookup_session(state, project) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let key = path_string(&session.root);
    if session.mode != Mode::Initialized {
        return Reply::ok(
            json!({ "project": key, "owners": [], "contracts": [], "boundaries": [] }),
        );
    }
    let dir = session.root.join(ARCHMAP_DIR);
    let features = match load_features_or_default(&dir.join(FEATURES_FILE)) {
        Ok(f) => f,
        Err(reply) => return reply,
    };
    let specs = match load_specs(&session.root) {
        Ok(s) => s,
        Err(e) => return Reply::protocol(e),
    };
    let tasks = match load_tasks(&session.root) {
        Ok(v) => v,
        Err(e) => return Reply::protocol(e),
    };
    let mut body = crate::export::assemble_aegis_export(&features, &specs, &tasks);
    body["project"] = json!(key);
    Reply::ok(body)
}

// ---- S1（第 5 轮）：webmcp 最小控制通道 POST /api/dev/tool（契约 §dev，M1 实验性）----

/// UI 态工具：只由页桥驱动前端状态源（window.__archmapDevBridge，契约 §dev），
/// 内核不执行——工具名存在但不属内核执行域，对这四个名字回 400 `ui_tool`。
const UI_STATE_TOOLS: &[&str] = &["select", "focus", "toggle_layer", "zoom"];

const DEV_NODE_KINDS: &[&str] = &["feature", "file", "dir", "module"];

#[derive(Debug, Deserialize)]
struct DevToolRequest {
    name: Option<String>,
    args: Option<Value>,
}

/// 单端点分发：`{"name": "<工具名>", "args": {...}}`。
/// - 内核工具：get_state / get_nodes 在此实装；create_feature / update_feature /
///   delete_feature / reanchor_confirm / claim_task / submit_result（M3 R3a，D24 派单
///   两工具）把 args 原样转交既有端点处理函数（同一套参数校验、写白名单、写锁与事件
///   追加），响应体与错误也原样透传。
/// - UI 态工具（select/focus/toggle_layer/zoom）→ 400 ui_tool（页桥执行）。
/// - 未知工具 → 404 unknown_tool。传输层守卫照 §1，本端点无豁免。
fn dev_tool(state: &AppState, body: &[u8]) -> Reply {
    let req: DevToolRequest = match parse_body(body) {
        Ok(r) => r,
        Err(reply) => return reply,
    };
    let Some(name) = req.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) else {
        return Reply::bad_param("缺少 name");
    };
    if UI_STATE_TOOLS.contains(&name.as_str()) {
        return Reply::error(
            400,
            "ui_tool",
            format!("工具 {name} 是 UI 态工具，由页桥执行：window.__archmapDevBridge.call('{name}', args)"),
        );
    }
    let args = req.args.unwrap_or_else(|| json!({}));
    if !args.is_object() {
        return Reply::bad_param("args 必须是对象");
    }
    // 写类工具复用既有处理函数：args 已是合法 JSON 对象，原样序列化回字节即可。
    let pass_through = |f: fn(&AppState, &[u8]) -> Reply| match serde_json::to_vec(&args) {
        Ok(bytes) => f(state, &bytes),
        Err(e) => Reply::error(500, "internal", format!("args 序列化失败：{e}")),
    };
    match name.as_str() {
        "get_state" => dev_get_state(state, &args),
        "get_nodes" => dev_get_nodes(state, &args),
        "create_feature" => pass_through(feature_create),
        "update_feature" => pass_through(feature_update),
        "delete_feature" => pass_through(feature_delete),
        "reanchor_confirm" => pass_through(reanchor_confirm),
        // M3 R3a（D24）：派单两工具——与 REST /api/task/claim·submit 共用同一处理函数
        //（同一套前置校验、写白名单、写锁、写前快照与事件），响应与错误原样透传。
        "claim_task" => pass_through(task_claim),
        "submit_result" => pass_through(task_submit),
        _ => Reply::error(404, "unknown_tool", format!("未知工具：{name}")),
    }
}

/// dev 工具的项目解析：显式 args.project 优先；缺省时恰好一个已打开会话就用它，
/// 零个 → project_not_open，多个 → bad_param 要求指定（health.projects 可查）。
fn dev_session(state: &AppState, args: &Value) -> Result<Session, Reply> {
    let project = args
        .get("project")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    match project {
        Some(p) => lookup_session(state, &p),
        None => {
            let sessions = state.sessions();
            match sessions.len() {
                1 => Ok(sessions.values().next().expect("len == 1").clone()),
                0 => Err(Reply::error(404, "project_not_open", "没有已打开的项目会话")),
                n => Err(Reply::bad_param(format!(
                    "已打开 {n} 个项目，get_state/get_nodes 须用 args.project 指定（health.projects 可查）"
                ))),
            }
        }
    }
}

/// get_state：当前图 meta + 计数（不重复导出全图——没有 nodes/edges 数组）。
/// meta/计数与 graph 端点同源（ensure_scan 惰性首扫 + K8 视图跟随，磁盘字节不动）；
/// 选中态与实时缩放由页桥合并进响应的 ui 字段（内核不知道 UI 态，契约 §dev）。
fn dev_get_state(state: &AppState, args: &Value) -> Reply {
    let session = match dev_session(state, args) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let mut features = match session.mode {
        Mode::Readonly => Vec::new(),
        Mode::Initialized => {
            match load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
                Ok(f) => f.features,
                Err(e) if e.is_not_found() => Vec::new(),
                Err(e) => return Reply::protocol(e),
            }
        }
    };
    let (scan, head) = ensure_scan(state, &session);
    let view = view_state(&reference_set(&session), &live_file_set(&scan), &pending_of(state, &session));
    for f in &mut features {
        apply_to_files(&mut f.files, &view.follow);
    }
    // 计数口径与 graph 响应一致：feature 层 + code 层按 key 去重。
    let (fnodes, fedges, _) = feature_layer(&features);
    let (cnodes, _) = code_layer(&scan, &["dir".to_string(), "file".to_string()]);
    let mut kinds: BTreeMap<&str, usize> = BTreeMap::new();
    let mut seen = BTreeSet::new();
    for n in fnodes.iter().chain(cnodes.iter()) {
        if let Some(key) = n["key"].as_str() {
            if seen.insert(key) {
                let kind = key.split(':').next().unwrap_or("");
                *kinds.entry(kind).or_default() += 1;
            }
        }
    }
    let camera = if session.mode == Mode::Initialized {
        match load_layout(&session.root.join(ARCHMAP_DIR).join(LAYOUT_FILE)) {
            Ok(l) => l.camera,
            Err(e) if e.is_not_found() => None,
            Err(e) => return Reply::protocol(e),
        }
    } else {
        None
    };
    Reply::ok(json!({
        "project": path_string(&session.root),
        "mode": session.mode.as_str(),
        "head": head,
        "dirty": false,
        "reanchor": view.reanchor,
        "reanchor_ratio": view.ratio,
        "reanchor_mappings": view.mappings.iter()
            .map(|p| json!({ "from": p.from, "to": p.to })).collect::<Vec<_>>(),
        "features": kinds.get("feature").copied().unwrap_or(0),
        "files": kinds.get("file").copied().unwrap_or(0),
        "dirs": kinds.get("dir").copied().unwrap_or(0),
        "modules": kinds.get("module").copied().unwrap_or(0),
        "edges": fedges.len() + scan.edges.len(),
        "camera": camera,
        "timings": serde_json::to_value(scan.timings).unwrap_or_else(|_| zero_timings()),
    }))
}

#[derive(Debug, Deserialize)]
struct DevNodesArgs {
    kind: Option<String>,
    prefix: Option<String>,
    limit: Option<usize>,
}

/// get_nodes：列节点（按类型/前缀过滤），分页上限防大仓刷屏。
/// 节点集合与顺序和 graph 一致（feature 层在前、code 层在后，按键去重）；
/// prefix 按节点 key 的内容段（`kind:` 之后）前缀过滤，如 `src/` 命中 `file:src/…` 与 `dir:src`。
fn dev_get_nodes(state: &AppState, args: &Value) -> Reply {
    let a: DevNodesArgs = match serde_json::from_value(args.clone()) {
        Ok(v) => v,
        Err(e) => return Reply::bad_param(format!("args 类型错误：{e}")),
    };
    if let Some(k) = a.kind.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        if !DEV_NODE_KINDS.contains(&k) {
            return Reply::bad_param(format!("kind 取值非法：{k}（可选 {}）", DEV_NODE_KINDS.join(",")));
        }
    }
    let kind = a.kind.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let prefix = a.prefix.as_deref().map(str::trim).filter(|p| !p.is_empty());
    let limit = a.limit.unwrap_or(200).min(2000);
    let session = match dev_session(state, args) {
        Ok(s) => s,
        Err(reply) => return reply,
    };
    let mut features = match session.mode {
        Mode::Readonly => Vec::new(),
        Mode::Initialized => {
            match load_features(&session.root.join(ARCHMAP_DIR).join(FEATURES_FILE)) {
                Ok(f) => f.features,
                Err(e) if e.is_not_found() => Vec::new(),
                Err(e) => return Reply::protocol(e),
            }
        }
    };
    let (scan, _head) = ensure_scan(state, &session);
    let view = view_state(&reference_set(&session), &live_file_set(&scan), &pending_of(state, &session));
    for f in &mut features {
        apply_to_files(&mut f.files, &view.follow);
    }
    let (fnodes, _, _) = feature_layer(&features);
    let (cnodes, _) = code_layer(&scan, &["dir".to_string(), "file".to_string()]);
    let mut seen = BTreeSet::new();
    let mut all: Vec<Value> = Vec::new();
    for n in fnodes.into_iter().chain(cnodes.into_iter()) {
        let key = n["key"].as_str().unwrap_or("").to_string();
        if seen.insert(key) {
            all.push(n);
        }
    }
    let filtered: Vec<&Value> = all
        .iter()
        .filter(|n| {
            let key = n["key"].as_str().unwrap_or("");
            let (k, content) = match key.split_once(':') {
                Some(pair) => pair,
                None => return false,
            };
            kind.is_none_or(|want| k == want) && prefix.is_none_or(|pre| content.starts_with(pre))
        })
        .collect();
    let total = filtered.len();
    let shown = filtered.into_iter().take(limit).cloned().collect::<Vec<_>>();
    Reply::ok(json!({
        "project": path_string(&session.root),
        "total": total,
        "shown": shown.len(),
        "nodes": shown,
    }))
}

/// 按请求里的项目路径找已注册会话（取副本，不在持锁期间做文件 IO）。
fn lookup_session(state: &AppState, project: &str) -> Result<Session, Reply> {
    let not_open = || Reply::error(404, "project_not_open", format!("项目未打开：{project}"));
    let root = normalize_project_path(project).map_err(|_| not_open())?;
    let found = state.sessions().get(&path_string(&root)).cloned();
    found.ok_or_else(not_open)
}

pub fn zero_timings() -> Value {
    json!({ "scan_ms": 0, "parse_ms": 0, "graph_ms": 0, "total_ms": 0 })
}

fn parse_body<T: DeserializeOwned>(body: &[u8]) -> Result<T, Reply> {
    if body.is_empty() {
        return Err(Reply::error(400, "bad_json", "缺少 JSON body"));
    }
    serde_json::from_slice(body).map_err(|e| match e.classify() {
        serde_json::error::Category::Data => Reply::bad_param(format!("参数类型错误：{e}")),
        _ => Reply::error(400, "bad_json", format!("JSON 解析失败：{e}")),
    })
}

fn parse_choice(
    raw: Option<&String>,
    allowed: &[&str],
    name: &str,
) -> Result<Vec<String>, String> {
    let Some(raw) = raw.filter(|r| !r.trim().is_empty()) else {
        return Ok(allowed.iter().map(|s| s.to_string()).collect());
    };
    let mut out: Vec<String> = Vec::new();
    for item in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if !allowed.contains(&item) {
            return Err(format!(
                "{name} 取值非法：{item}（可选 {}）",
                allowed.join(",")
            ));
        }
        if !out.iter().any(|o| o == item) {
            out.push(item.to_string());
        }
    }
    Ok(out)
}

/// 项目路径归一化：必须是已存在目录的绝对路径；去掉 Windows `\\?\` 前缀。
pub fn normalize_project_path(raw: &str) -> Result<PathBuf, String> {
    let p = Path::new(raw.trim());
    if !p.is_absolute() {
        return Err(format!("path 必须是绝对路径：{raw}"));
    }
    let canon =
        std::fs::canonicalize(p).map_err(|e| format!("目录不存在或不可访问：{raw}（{e}）"))?;
    if !canon.is_dir() {
        return Err(format!("不是目录：{raw}"));
    }
    Ok(strip_verbatim_prefix(canon))
}

fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    let stripped = {
        let s = p.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            Some(format!(r"\\{rest}"))
        } else {
            s.strip_prefix(r"\\?\").map(str::to_string)
        }
    };
    stripped.map(PathBuf::from).unwrap_or(p)
}

pub fn path_string(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

pub fn parse_query(query: &str) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    for pair in query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        out.insert(percent_decode(k)?, percent_decode(v)?);
    }
    Ok(out)
}

/// application/x-www-form-urlencoded 解码（`+` → 空格，`%XX` → 字节），结果须为合法 UTF-8。
pub fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                let hex = bytes
                    .get(i + 1..i + 3)
                    .ok_or_else(|| format!("百分号编码不完整：{s}"))?;
                match (hex_val(hex[0]), hex_val(hex[1])) {
                    (Some(h), Some(l)) => out.push(h * 16 + l),
                    _ => return Err(format!("百分号编码非法：{s}")),
                }
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| format!("查询参数不是合法 UTF-8：{s}"))
}

fn hex_val(b: u8) -> Option<u8> {
    (b as char).to_digit(16).map(|d| d as u8)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skill;
    use std::fs;

    fn new_state() -> (tempfile::TempDir, AppState) {
        let home = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let user_memory = tempfile::tempdir().unwrap();
        let state = AppState::new(
            home.path().to_path_buf(),
            "http://127.0.0.1:1".into(),
            cache.keep(), // 测试用临时缓存目录，绝不写缺省 .cache/
            user_memory.keep(), // 测试用临时个人记忆目录，绝不写真实 ~/.archmap
            tempfile::tempdir().unwrap().keep(), // 测试用临时 skill 安装基准目录，绝不写真实 ~/.claude 等
            None,
        );
        (home, state)
    }

    fn post(state: &AppState, path: &str, body: Value) -> Reply {
        route(state, "POST", path, body.to_string().as_bytes())
    }

    fn get(state: &AppState, target: &str) -> Reply {
        route(state, "GET", target, b"")
    }

    fn enc(s: &str) -> String {
        let mut out = String::new();
        for b in s.bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    fn graph_target(project: &str, extra: &str) -> String {
        format!("/api/graph?project={}{extra}", enc(project))
    }

    fn events_target(project: &str, extra: &str) -> String {
        format!("/api/events?project={}{extra}", enc(project))
    }

    fn error_code(reply: &Reply) -> &str {
        reply.body["error"]["code"].as_str().unwrap_or("")
    }

    /// 目录树快照：相对路径 → 文件内容（目录记为 None）。
    fn snapshot(root: &Path) -> BTreeMap<String, Option<Vec<u8>>> {
        let mut out = BTreeMap::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                let rel = p.strip_prefix(root).unwrap().to_string_lossy().into_owned();
                if p.is_dir() {
                    out.insert(rel, None);
                    stack.push(p);
                } else {
                    out.insert(rel, Some(fs::read(&p).unwrap()));
                }
            }
        }
        out
    }

    #[test]
    fn health_shape() {
        let (home, state) = new_state();
        let r = get(&state, "/api/health");
        assert_eq!(r.status, 200);
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["service"], "archmap");
        assert_eq!(r.body["version"], VERSION);
        assert_eq!(r.body["data_dir"], path_string(home.path()));
        assert_eq!(r.body["projects"], json!([]));
    }

    #[test]
    fn open_readonly_registers_session_and_echoes_exclude() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let r = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": ["lib/", ".tsc/"] }),
        );
        assert_eq!(r.status, 200, "{:?}", r.body);
        assert_eq!(r.body["mode"], "readonly");
        assert_eq!(r.body["exclude"], json!(["lib/", ".tsc/"]));
        assert_eq!(r.body["head"], Value::Null);
        assert_eq!(r.body["dirty"], false);
        let key = r.body["project"].as_str().unwrap().to_string();
        assert!(!key.starts_with(r"\\?\"));
        let h = get(&state, "/api/health");
        assert_eq!(h.body["projects"], json!([key]));
    }

    #[test]
    fn read_only_endpoints_never_write_project_dir() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::write(proj.path().join("a.js"), "export const a = 1;\n").unwrap();
        let before = snapshot(proj.path());
        let r = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        assert_eq!(r.status, 200);
        let key = r.body["project"].as_str().unwrap().to_string();
        assert_eq!(get(&state, &graph_target(&key, "")).status, 200);
        assert_eq!(get(&state, &events_target(&key, "")).status, 200);
        assert_eq!(snapshot(proj.path()), before);
    }

    #[test]
    fn open_rejects_bad_input() {
        let (_home, state) = new_state();
        let missing = std::env::temp_dir().join("archmap-definitely-missing-dir-k2");
        assert_eq!(error_code(&route(&state, "POST", "/api/project/open", b"")), "bad_json");
        assert_eq!(error_code(&route(&state, "POST", "/api/project/open", b"{oops")), "bad_json");
        assert_eq!(error_code(&post(&state, "/api/project/open", json!({}))), "bad_param");
        assert_eq!(
            error_code(&post(&state, "/api/project/open", json!({ "path": 42 }))),
            "bad_param"
        );
        assert_eq!(
            error_code(&post(&state, "/api/project/open", json!({ "path": "relative/dir" }))),
            "bad_param"
        );
        assert_eq!(
            error_code(&post(&state, "/api/project/open", json!({ "path": missing }))),
            "bad_param"
        );
        let proj = tempfile::tempdir().unwrap();
        for bad in [json!(["../up"]), json!(["/abs"]), json!(["C:/x"]), json!([""])] {
            let r = post(
                &state,
                "/api/project/open",
                json!({ "path": proj.path(), "exclude": bad }),
            );
            assert_eq!(error_code(&r), "bad_param", "{bad}");
        }
        assert_eq!(state.sessions().len(), 0);
    }

    #[test]
    fn graph_demo_is_self_consistent() {
        let (_home, state) = new_state();
        let r = get(&state, "/api/graph?project=demo");
        assert_eq!(r.status, 200);
        assert_graph_consistent(&r.body);
        assert!(!r.body["nodes"].as_array().unwrap().is_empty());
        for t in ["scan_ms", "parse_ms", "graph_ms", "total_ms"] {
            assert!(r.body["timings"].get(t).is_some());
        }
    }

    fn assert_graph_consistent(b: &Value) {
        for field in [
            "project", "layers", "detail", "features", "nodes", "edges", "mounts", "head",
            "dirty", "reanchor", "timings",
        ] {
            assert!(b.get(field).is_some(), "缺字段 {field}");
        }
        let keys: Vec<&str> = b["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["key"].as_str().unwrap())
            .collect();
        for k in &keys {
            assert!(
                k.starts_with("feature:")
                    || k.starts_with("file:")
                    || k.starts_with("dir:")
                    || k.starts_with("module:"),
                "{k}"
            );
        }
        for e in b["edges"].as_array().unwrap() {
            assert!(keys.contains(&e["from"].as_str().unwrap()), "{e}");
            assert!(keys.contains(&e["to"].as_str().unwrap()), "{e}");
        }
        for f in b["features"].as_array().unwrap() {
            let id = f["id"].as_str().unwrap();
            assert_eq!(
                b["mounts"][id].as_u64().unwrap() as usize,
                f["files"].as_array().unwrap().len()
            );
        }
    }

    #[test]
    fn graph_requires_open_project() {
        let (_home, state) = new_state();
        assert_eq!(error_code(&get(&state, "/api/graph")), "bad_param");
        let proj = tempfile::tempdir().unwrap();
        let raw = path_string(proj.path());
        assert_eq!(
            error_code(&get(&state, &graph_target(&raw, ""))),
            "project_not_open"
        );
        let opened = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = opened.body["project"].as_str().unwrap().to_string();
        let r = get(&state, &graph_target(&key, ""));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["project"], key);
        assert_eq!(r.body["features"], json!([]));
        assert_eq!(r.body["nodes"], json!([]));
        assert_eq!(r.body["edges"], json!([]));
        assert_eq!(r.body["mounts"], json!({}));
    }

    #[test]
    fn graph_layers_and_detail_params() {
        let (_home, state) = new_state();
        let r = get(&state, "/api/graph?project=demo&layers=feature&detail=file,file");
        assert_eq!(r.body["layers"], json!(["feature"]));
        assert_eq!(r.body["detail"], json!(["file"]));
        let r = get(&state, "/api/graph?project=demo");
        assert_eq!(r.body["layers"], json!(["feature", "code"]));
        assert_eq!(
            error_code(&get(&state, "/api/graph?project=demo&layers=bogus")),
            "bad_param"
        );
        assert_eq!(
            error_code(&get(&state, "/api/graph?project=demo&detail=%ZZ")),
            "bad_param"
        );
    }

    #[test]
    fn unknown_path_and_method_mismatch() {
        let (_home, state) = new_state();
        let r = get(&state, "/api/nope");
        assert_eq!((r.status, error_code(&r)), (404, "not_found"));
        let r = get(&state, "/api/project/open");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
        let r = get(&state, "/api/project/init");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
        let r = route(&state, "POST", "/api/events", b"{}");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
        assert!(r.body["error"]["message"].is_string());
    }

    #[test]
    fn percent_decode_cases() {
        assert_eq!(percent_decode("a+b%20c").unwrap(), "a b c");
        assert_eq!(percent_decode("C%3A%5CUsers%5C%E9%B2%B8").unwrap(), r"C:\Users\鲸");
        assert!(percent_decode("%").is_err());
        assert!(percent_decode("%4").is_err());
        assert!(percent_decode("%GG").is_err());
        assert!(percent_decode("%FF").is_err());
        let q = parse_query("project=demo&layers=feature%2Ccode&flag").unwrap();
        assert_eq!(q["project"], "demo");
        assert_eq!(q["layers"], "feature,code");
        assert_eq!(q["flag"], "");
    }

    // ---- K3：init / open initialized / graph feature 层 / events ----

    #[test]
    fn init_creates_skeleton_and_persists_session_exclude() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::write(proj.path().join("index.js"), "x").unwrap();
        let opened = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": [".tmp/", "out/"] }),
        );
        assert_eq!(opened.body["mode"], "readonly");
        assert!(!proj.path().join(".archmap").exists(), "open 不得写仓");

        let r = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(
            r.body["created"],
            json!([
                ".archmap/features.json",
                ".archmap/layout.json",
                ".archmap/sources.json",
                ".archmap/events.jsonl",
                ".archmap/tasks/",
                ".archmap/pits/",
                ".archmap/memory/"
            ])
        );
        let dir = proj.path().join(".archmap");
        let sources: Value =
            serde_json::from_slice(&fs::read(dir.join("sources.json")).unwrap()).unwrap();
        assert_eq!(sources["exclude"], json!([".tmp/", "out/"]));
        assert_eq!(fs::read_to_string(proj.path().join("index.js")).unwrap(), "x");

        // 重新 open：mode=initialized，exclude 以 sources.json 为准（忽略请求值）。
        let again = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": ["ignored/"] }),
        );
        assert_eq!(again.body["mode"], "initialized");
        assert_eq!(again.body["exclude"], json!([".tmp/", "out/"]));
    }

    #[test]
    fn init_refuses_reinit_and_bad_paths() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        assert_eq!(post(&state, "/api/project/init", json!({ "path": proj.path() })).status, 200);
        let features = proj.path().join(".archmap").join("features.json");
        fs::write(&features, r#"{"version":0,"features":[{"id":"F1","name":"用户的"}]}"#).unwrap();
        let before = snapshot(proj.path());
        let r = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        assert_eq!((r.status, error_code(&r)), (409, "already_initialized"));
        assert_eq!(snapshot(proj.path()), before);

        let missing = std::env::temp_dir().join("archmap-definitely-missing-dir-k3");
        let r = post(&state, "/api/project/init", json!({ "path": missing }));
        assert_eq!((r.status, error_code(&r)), (404, "path_not_found"));
        let r = post(&state, "/api/project/init", json!({ "path": "relative" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let other = tempfile::tempdir().unwrap();
        let r = post(
            &state,
            "/api/project/init",
            json!({ "path": other.path(), "exclude": ["../x"] }),
        );
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        assert!(!other.path().join(".archmap").exists());
    }

    #[test]
    fn graph_serves_feature_layer_from_features_json() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let r = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();
        let empty = get(&state, &graph_target(&key, ""));
        assert_eq!(empty.body["features"], json!([]));

        fs::write(
            proj.path().join(".archmap").join("features.json"),
            r#"{"version":0,"features":[
                {"id":"F1","name":"watchlist 采集","note":"n","files":["lib/state.mjs","lib/sources.mjs"]},
                {"id":"F2","name":"共享文件","files":["lib/state.mjs"]}]}"#,
        )
        .unwrap();
        let before = snapshot(proj.path());
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.status, 200, "{}", g.body);
        assert_graph_consistent(&g.body);
        assert_eq!(g.body["mounts"], json!({ "F1": 2, "F2": 1 }));
        let keys: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["key"].as_str().unwrap())
            .collect();
        assert_eq!(
            keys,
            vec!["feature:F1", "feature:F2", "file:lib/state.mjs", "file:lib/sources.mjs"]
        );
        assert_eq!(g.body["edges"].as_array().unwrap().len(), 3);
        assert_eq!(g.body["features"][0]["note"], "n");
        assert_eq!(snapshot(proj.path()), before, "graph 不得写仓");
    }

    #[test]
    fn corrupt_protocol_files_yield_protocol_error() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let r = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();
        let features = proj.path().join(".archmap").join("features.json");
        fs::write(&features, "{broken").unwrap();
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!((g.status, error_code(&g)), (422, "protocol_error"));
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        assert_eq!((o.status, error_code(&o)), (422, "protocol_error"));
        fs::write(&features, r#"{"version":7,"features":[]}"#).unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        assert_eq!((o.status, error_code(&o)), (422, "protocol_error"));
        assert!(o.body["error"]["message"].as_str().unwrap().contains("版本"));
    }

    #[test]
    fn events_endpoint_reads_since_offset() {
        let (_home, state) = new_state();
        let readonly = tempfile::tempdir().unwrap();
        let ro = post(&state, "/api/project/open", json!({ "path": readonly.path() }));
        let ro_key = ro.body["project"].as_str().unwrap().to_string();
        let r = get(&state, &events_target(&ro_key, ""));
        assert_eq!(r.body, json!({ "events": [], "total": 0 }));

        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        assert_eq!(get(&state, &events_target(&key, "")).body["total"], 0);
        fs::write(
            proj.path().join(".archmap").join("events.jsonl"),
            concat!(
                r#"{"at":"2026-11-08T12:00:00+08:00","kind":"scan","actor":"engine","sum":"全量扫描","refs":{"project":"p"}}"#,
                "\n",
                r#"{"at":"2026-11-08T12:01:30+08:00","kind":"feature","actor":"你","sum":"创建功能","refs":{"feature":"F1"}}"#,
                "\n"
            ),
        )
        .unwrap();
        let all = get(&state, &events_target(&key, ""));
        assert_eq!(all.body["total"], 2);
        assert_eq!(all.body["events"][1]["refs"]["feature"], "F1");
        let tail = get(&state, &events_target(&key, "&since=1"));
        assert_eq!(tail.body["events"].as_array().unwrap().len(), 1);
        assert_eq!(tail.body["events"][0]["kind"], "feature");
        let past = get(&state, &events_target(&key, "&since=5"));
        assert_eq!(past.body, json!({ "events": [], "total": 2 }));
        assert_eq!(error_code(&get(&state, &events_target(&key, "&since=-1"))), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/events")), "bad_param");
        let unopened = tempfile::tempdir().unwrap();
        assert_eq!(
            error_code(&get(&state, &events_target(&path_string(unopened.path()), ""))),
            "project_not_open"
        );
    }

    /// 0.2.0 P6：POST /api/events/progress（agent 干活中间态上报）——kind=progress 落 events、
    /// actor 缺省「agent」（P6 口径，与其余写端点缺省「你」分开）、refs.task/files 记录性
    /// 透传；校验失败零写入；未初始化项目惰性建骨架（同 inbox/submit 口径）。
    #[test]
    fn events_progress_appends_kind_progress() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        // 缺 sum → bad_param 零写入。
        let r = post(&state, "/api/events/progress", json!({ "project": key }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        assert_eq!(get(&state, &events_target(&key, "")).body["total"], 0);
        // 最小上报：actor 缺省「agent」，refs 不落 task/files。
        let r = post(&state, "/api/events/progress", json!({ "project": key, "sum": "正在改雷达去重逻辑" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["event"]["kind"], "progress");
        assert_eq!(r.body["event"]["actor"], "agent");
        assert_eq!(r.body["event"]["sum"], "正在改雷达去重逻辑");
        assert_eq!(r.body["event"]["refs"], json!({}));
        // 全量上报：actor 自报（trim）+ refs.task/files（条目 trim）。
        let r = post(&state, "/api/events/progress", json!({
            "project": key, "sum": "改完去重，正在补断言", "actor": "  鲸工  ",
            "task": "t1", "files": ["lib/a.mjs", " lib/b.mjs "]}));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["event"]["actor"], "鲸工");
        assert_eq!(r.body["event"]["refs"]["task"], "t1");
        assert_eq!(r.body["event"]["refs"]["files"], json!(["lib/a.mjs", "lib/b.mjs"]));
        // 读回：kind=progress 过滤 + total 口径不变（= 文件内事件总条数）。
        let all = get(&state, &events_target(&key, ""));
        assert_eq!(all.body["total"], 2);
        let filtered = get(&state, &events_target(&key, "&kind=progress"));
        assert_eq!(filtered.body["total"], 2);
        assert_eq!(filtered.body["events"].as_array().unwrap().len(), 2);
        assert_eq!(filtered.body["events"][0]["sum"], "正在改雷达去重逻辑");
        assert_eq!(filtered.body["events"][1]["refs"]["task"], "t1");
        // 校验反例（零写入）：files 非数组 / 空条目 / 超上限、sum 空白 / 超长、缺 project。
        for body in [
            json!({ "project": key, "sum": "x", "files": "a.mjs" }),
            json!({ "project": key, "sum": "x", "files": [""] }),
            json!({ "project": key, "sum": "   " }),
            json!({ "project": key, "sum": "x".repeat(4097) }),
            json!({ "sum": "x" }),
        ] {
            let r = post(&state, "/api/events/progress", body);
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{}", r.body);
        }
        let over: Vec<String> = (0..=PROGRESS_MAX_FILES).map(|i| format!("f{i}")).collect();
        let r = post(&state, "/api/events/progress", json!({ "project": key, "sum": "x", "files": over }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        assert_eq!(get(&state, &events_target(&key, "")).body["total"], 2, "校验失败零写入");
        // 未打开项目 → project_not_open。
        let unopened = tempfile::tempdir().unwrap();
        let r = post(
            &state,
            "/api/events/progress",
            json!({ "project": path_string(unopened.path()), "sum": "x" }),
        );
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));
        // 未初始化项目：惰性建骨架后照常落 progress 事件（initialized=true）。
        let fresh = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": fresh.path() }));
        let fresh_key = o.body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/events/progress", json!({ "project": fresh_key, "sum": "第一条进度" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["initialized"], true);
        assert!(fresh.path().join(".archmap").join("events.jsonl").exists());
        let evs = get(&state, &events_target(&fresh_key, "")).body["events"].clone();
        assert_eq!(evs[0]["kind"], "progress");
        assert_eq!(evs[0]["sum"], "第一条进度");
    }

    /// 0.2.0 P6：progress 同受写白名单约束（名单外 403 write_forbidden 零写入）。
    #[test]
    fn events_progress_respects_write_allowlist() {
        let allowed = tempfile::tempdir().unwrap();
        let blocked = tempfile::tempdir().unwrap();
        let state = AppState::new(
            std::env::temp_dir(),
            "http://127.0.0.1:1".into(),
            tempfile::tempdir().unwrap().keep(), // 测试用临时缓存目录
            tempfile::tempdir().unwrap().keep(), // 测试用临时个人记忆目录
            tempfile::tempdir().unwrap().keep(), // 测试用临时 skill 安装基准目录
            Some(vec![allowed.path().to_string_lossy().into_owned()]),
        );
        let b = post(&state, "/api/project/open", json!({ "path": blocked.path() }));
        let b_key = b.body["project"].as_str().unwrap().to_string();
        let before = snapshot(blocked.path());
        let r = post(&state, "/api/events/progress", json!({ "project": b_key, "sum": "x" }));
        assert_eq!((r.status, error_code(&r)), (403, "write_forbidden"));
        assert_eq!(snapshot(blocked.path()), before, "被拒零写入");
        assert!(!blocked.path().join(".archmap").exists());
        let a = post(&state, "/api/project/open", json!({ "path": allowed.path() }));
        let a_key = a.body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/events/progress", json!({ "project": a_key, "sum": "名单内照常" }));
        assert_eq!(r.status, 200, "{}", r.body);
    }

    /// 0.2.0 P6：GET /api/events/stream 的参数校验与续读游标（流式转发在 http.rs；本层钉
    /// 与 GET /api/events 同一套 project/since/kind 口径 + Last-Event-ID 与 since 取大者 +
    /// 只读项目 muted——同「只读恒空」口径）。
    #[test]
    fn event_stream_open_validates_and_resumes_cursor() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        let target = format!("/api/events/stream?project={}", enc(&key));
        let spec = event_stream_open(&state, &target, None).unwrap();
        assert_eq!(spec.since, 0);
        assert_eq!(spec.kind, None);
        assert!(!spec.muted);
        assert!(spec.events_path.ends_with("events.jsonl"));
        // since + Last-Event-ID 取大者（宁可重推不漏推；重推由消费侧按 id 去重）。
        let spec = event_stream_open(&state, &format!("{target}&since=3"), Some("7")).unwrap();
        assert_eq!(spec.since, 7);
        let spec = event_stream_open(&state, &format!("{target}&since=9"), Some("7")).unwrap();
        assert_eq!(spec.since, 9);
        let spec = event_stream_open(&state, &target, Some("  5  ")).unwrap();
        assert_eq!(spec.since, 5);
        // kind 过滤同 GET /api/events：原样透传、不校验枚举（拼错得到空流不报错）。
        let spec = event_stream_open(&state, &format!("{target}&kind=progress"), None).unwrap();
        assert_eq!(spec.kind.as_deref(), Some("progress"));
        // 反例：缺 project / since 非法 / Last-Event-ID 非法 / 项目未打开。
        assert_eq!(
            error_code(&event_stream_open(&state, "/api/events/stream", None).unwrap_err()),
            "bad_param"
        );
        assert_eq!(
            error_code(&event_stream_open(&state, &format!("{target}&since=x"), None).unwrap_err()),
            "bad_param"
        );
        assert_eq!(
            error_code(&event_stream_open(&state, &target, Some("x")).unwrap_err()),
            "bad_param"
        );
        let unopened = tempfile::tempdir().unwrap();
        let t = format!("/api/events/stream?project={}", enc(&path_string(unopened.path())));
        assert_eq!(
            error_code(&event_stream_open(&state, &t, None).unwrap_err()),
            "project_not_open"
        );
        // 只读项目：muted（开流后不回放不推送，只留心跳——GET /api/events「只读恒空」同口径）。
        let ro = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": ro.path() }));
        let ro_key = o.body["project"].as_str().unwrap().to_string();
        let spec =
            event_stream_open(&state, &format!("/api/events/stream?project={}", enc(&ro_key)), None).unwrap();
        assert!(spec.muted);
        // route() 直调给接线说明（真正的消费走 http.rs 的 text/event-stream 流）。
        let r = get(&state, &format!("/api/events/stream?project={}", enc(&key)));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["stream"], "text/event-stream");
        assert_eq!(r.body["muted"], false);
        assert_eq!(r.body["since"], 0);
    }

    // ---- F2：layout 读取与按 key 合并写回 ----

    fn layout_target(project: &str) -> String {
        format!("/api/layout?project={}", enc(project))
    }

    #[test]
    fn layout_save_merges_by_key_and_get_reads_back() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        assert_eq!(
            get(&state, &layout_target(&key)).body,
            json!({ "positions": {}, "camera": { "x": 0, "y": 0, "z": 1 } })
        );
        let s1 = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": { "feature:F1": { "x": 296, "y": 170 }, "file:lib/a.mjs": { "x": 10.5, "y": -3 } } }),
        );
        assert_eq!(s1.body, json!({ "ok": true, "saved": 2, "initialized": false }));
        let s2 = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": { "feature:F1": { "x": 300, "y": 180 } }, "camera": { "x": -20, "y": 5, "z": 0.8 } }),
        );
        assert_eq!(s2.body["saved"], 1);
        let r = get(&state, &layout_target(&key));
        assert_eq!(
            r.body["positions"],
            json!({ "feature:F1": { "x": 300, "y": 180 }, "file:lib/a.mjs": { "x": 10.5, "y": -3 } })
        );
        assert_eq!(r.body["camera"], json!({ "x": -20, "y": 5, "z": 0.8 }));
        // 只给 camera 不动 positions；camera 为 null 不动相机。
        post(&state, "/api/layout/save", json!({ "project": key, "camera": { "x": 1, "y": 2, "z": 1.5 } }));
        post(&state, "/api/layout/save", json!({ "project": key, "positions": {}, "camera": null }));
        let r = get(&state, &layout_target(&key));
        assert_eq!(r.body["positions"].as_object().unwrap().len(), 2);
        assert_eq!(r.body["camera"], json!({ "x": 1, "y": 2, "z": 1.5 }));
        let text = fs::read_to_string(proj.path().join(".archmap").join("layout.json")).unwrap();
        assert!(text.contains("\"x\": 300,"), "整数坐标写成整数：{text}");
    }

    #[test]
    fn layout_get_is_empty_and_never_writes_for_readonly_projects() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = o.body["project"].as_str().unwrap().to_string();
        let before = snapshot(proj.path());
        assert_eq!(get(&state, &layout_target(&key)).body, json!({ "positions": {}, "camera": null }));
        assert_eq!(snapshot(proj.path()), before);
    }

    #[test]
    fn layout_save_lazily_initializes_with_session_exclude() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path(), "exclude": [".tmp/"] }));
        let key = o.body["project"].as_str().unwrap().to_string();
        let r = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": { "feature:F1": { "x": 1, "y": 2 } } }),
        );
        assert_eq!(r.body, json!({ "ok": true, "saved": 1, "initialized": true }));
        let dir = proj.path().join(".archmap");
        assert!(dir.join("features.json").is_file());
        let sources: Value = serde_json::from_slice(&fs::read(dir.join("sources.json")).unwrap()).unwrap();
        assert_eq!(sources["exclude"], json!([".tmp/"]));
        assert_eq!(
            get(&state, &layout_target(&key)).body["positions"],
            json!({ "feature:F1": { "x": 1, "y": 2 } })
        );
        assert_eq!(post(&state, "/api/project/open", json!({ "path": proj.path() })).body["mode"], "initialized");
    }

    // ---- K7：布局覆盖层合并视图（GET /api/layout?merge=1）----

    #[test]
    fn layout_merge_keeps_live_positions_places_new_nodes_and_reports_orphans() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::write(proj.path().join("lib_a.mjs"), "export const a = 1;\n").unwrap();
        fs::write(proj.path().join("lib_b.mjs"), "import { a } from './lib_a.mjs';\n").unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        fs::write(
            proj.path().join(".archmap").join("features.json"),
            r#"{"version":0,"features":[{"id":"F1","name":"采集","files":["lib_a.mjs"]}]}"#,
        )
        .unwrap();
        // 显式扫一次，会话缓存里才有 code 层（merge 视图从不自己触发扫描）。
        assert_eq!(post(&state, "/api/scan", json!({ "project": key })).status, 200);
        let s = post(
            &state,
            "/api/layout/save",
            json!({
                "project": key,
                "positions": {
                    "feature:F1": { "x": 100, "y": 80 },
                    "file:lib_a.mjs": { "x": 500, "y": 90 },
                    "file:lib/gone.mjs": { "x": 1, "y": 2 }
                },
                "camera": { "x": -8, "y": 3, "z": 1.2 }
            }),
        );
        assert_eq!(s.status, 200, "{}", s.body);
        let before = snapshot(proj.path());
        let m = get(&state, &format!("{}&merge=1", layout_target(&key)));
        assert_eq!(m.status, 200, "{}", m.body);
        // 存活节点保坐标。
        assert_eq!(m.body["positions"]["feature:F1"], json!({ "x": 100, "y": 80 }));
        assert_eq!(m.body["positions"]["file:lib_a.mjs"], json!({ "x": 500, "y": 90 }));
        // 新节点挂连接最多的已定位存活邻居旁：lib_b.mjs 只有经 import 连 lib_a.mjs → 右侧一列。
        assert_eq!(m.body["positions"]["file:lib_b.mjs"], json!({ "x": 756, "y": 90 }));
        assert_eq!(m.body["placed"], json!(["file:lib_b.mjs"]));
        // 孤儿只报告：图里没有 lib/gone.mjs，且 layout.json 原样不动。
        assert_eq!(m.body["orphans"], json!(["file:lib/gone.mjs"]));
        assert_eq!(m.body["camera"], json!({ "x": -8, "y": 3, "z": 1.2 }));
        assert_eq!(snapshot(proj.path()), before, "merge 视图不得写仓");
        let plain = get(&state, &layout_target(&key));
        assert_eq!(plain.body["positions"]["file:lib/gone.mjs"], json!({ "x": 1, "y": 2 }), "原样视图仍含孤儿 key");
        // 相机随项目持久化：重新 open 后 layout.json 仍是唯一事实源。
        assert_eq!(post(&state, "/api/project/open", json!({ "path": proj.path() })).status, 200);
        let reopened = get(&state, &layout_target(&key));
        assert_eq!(reopened.body["camera"], json!({ "x": -8, "y": 3, "z": 1.2 }));
    }

    #[test]
    fn layout_merge_without_scan_uses_feature_layer_only() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join(".archmap")).unwrap();
        fs::write(
            proj.path().join(".archmap").join("features.json"),
            r#"{"version":0,"features":[
                {"id":"F1","name":"采集","files":["lib/a.mjs"]},
                {"id":"F2","name":"渲染","files":["lib/a.mjs","lib/b.mjs"]}]}"#,
        )
        .unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = o.body["project"].as_str().unwrap().to_string();
        let s = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": { "feature:F1": { "x": 40, "y": 40 }, "file:lib/a.mjs": { "x": 500, "y": 90 } } }),
        );
        assert_eq!(s.status, 200);
        let m = get(&state, &format!("{}&merge=1", layout_target(&key)));
        assert_eq!(m.status, 200, "{}", m.body);
        // 未扫描：code 层缺席，live 图只有 feature 层（features.json 声明的节点 + mount 边）。
        // 字典序先处理 feature:F2：唯一已定位邻居 file:lib/a.mjs → 挂其右侧。
        assert_eq!(m.body["positions"]["feature:F2"], json!({ "x": 756, "y": 90 }));
        // 再处理 file:lib/b.mjs：邻居 feature:F2 本轮已定位 → 挂它右侧（链式）。
        assert_eq!(m.body["positions"]["file:lib/b.mjs"], json!({ "x": 1012, "y": 90 }));
        assert_eq!(m.body["placed"], json!(["feature:F2", "file:lib/b.mjs"]));
        assert_eq!(m.body["orphans"], json!([]));
    }

    #[test]
    fn layout_merge_param_and_error_paths() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        // init 建骨架已带默认 layout.json（单位相机）：merge 视图同款空 positions + 该相机。
        let m = get(&state, &format!("{}&merge=1", layout_target(&key)));
        assert_eq!(
            m.body,
            json!({ "positions": {}, "placed": [], "orphans": [], "camera": { "x": 0, "y": 0, "z": 1 } })
        );
        // 删掉 layout.json 才是「没保存过」：camera null（≠ 保存了默认）。
        fs::remove_file(proj.path().join(".archmap").join("layout.json")).unwrap();
        let m = get(&state, &format!("{}&merge=1", layout_target(&key)));
        assert_eq!(
            m.body,
            json!({ "positions": {}, "placed": [], "orphans": [], "camera": null })
        );
        assert_eq!(error_code(&get(&state, &format!("{}&merge=x", layout_target(&key)))), "bad_param");
        // 只读项目：merge 视图同款空形状，零写入。
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"]
            .as_str()
            .unwrap()
            .to_string();
        let before = snapshot(ro.path());
        let r = get(&state, &format!("{}&merge=1", layout_target(&ro_key)));
        assert_eq!(r.body, json!({ "positions": {}, "placed": [], "orphans": [], "camera": null }));
        assert_eq!(snapshot(ro.path()), before);
        // features.json 损坏 → protocol_error（同 graph feature 层口径）。
        fs::write(proj.path().join(".archmap").join("features.json"), "{broken").unwrap();
        assert_eq!(
            error_code(&get(&state, &format!("{}&merge=1", layout_target(&key)))),
            "protocol_error"
        );
    }

    // ---- K4：scan + graph code 层（方言 / 动态 import / inject / 剪枝 / detail 过滤） ----

    /// 四方言 + 动态 import + inject + 该剪的目录，一次备齐。
    fn scan_fixture(root: &Path) {
        fs::write(
            root.join("package.json"),
            r#"{"exports":{".":"./index.js","./client":"./client.js"},
                "dsh":{"client":{"inject":["@deepseek-ai/dsh-client-connection"]}}}"#,
        )
        .unwrap();
        // whale-scout 方言：.mjs 显式后缀 + __ModuleLoader__ require。
        fs::write(
            root.join("index.js"),
            "import { s } from './lib/state.mjs';\nimport('./lib/late.mjs');\n",
        )
        .unwrap();
        fs::write(root.join("client.js"), "load({factory:(require)=>{require('react')}});").unwrap();
        fs::create_dir_all(root.join("lib")).unwrap();
        fs::write(root.join("lib/state.mjs"), "export const s = 1;\n").unwrap();
        fs::write(root.join("lib/late.mjs"), "export const l = 1;\n").unwrap();
        // hippo src 方言：NodeNext .js → .ts。
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/main.ts"), "import { b } from './b.js';\n").unwrap();
        fs::write(root.join("src/b.ts"), "export const b = 1;\n").unwrap();
        // hippo web/src 方言：无后缀 + 目录 index + 外部包。
        fs::create_dir_all(root.join("web/src/lib")).unwrap();
        fs::write(root.join("web/src/main.tsx"), "import { l } from './lib';\nimport { u } from 'react-i18next';\n").unwrap();
        fs::write(root.join("web/src/lib/index.ts"), "export const l = 1;\n").unwrap();
        // anyfind 方言：显式 .ts。
        fs::create_dir_all(root.join("apps/plug")).unwrap();
        fs::write(root.join("apps/plug/client.ts"), "import { h } from './core.ts';\n").unwrap();
        fs::write(root.join("apps/plug/core.ts"), "export type H = 1;\n").unwrap();
        // 该剪的：默认清单 + 按仓 exclude。
        for rel in ["node_modules/x.js", "out/r.html", ".tmp-1/c.json", "gen/g.ts"] {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"x").unwrap();
        }
    }

    #[test]
    fn scan_endpoint_and_code_layer_dialects() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        scan_fixture(proj.path());
        let before = snapshot(proj.path());
        let opened = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": ["gen/"] }),
        );
        let key = opened.body["project"].as_str().unwrap().to_string();

        // graph 惰性首扫：不先 scan 也能拿到 code 层。
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.status, 200, "{}", g.body);
        assert_graph_consistent(&g.body);
        let keys: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["key"].as_str().unwrap())
            .collect();
        for expect in [
            "file:index.js",
            "file:lib/state.mjs",
            "file:lib/late.mjs",
            "file:client.js",
            "file:src/main.ts",
            "file:src/b.ts",
            "file:web/src/main.tsx",
            "file:web/src/lib/index.ts",
            "file:apps/plug/client.ts",
            "file:apps/plug/core.ts",
            "dir:lib",
            "dir:src",
            "dir:web/src/lib",
            "module:react",
            "module:react-i18next",
            "module:@deepseek-ai/dsh-client-connection",
        ] {
            assert!(keys.contains(&expect), "缺节点 {expect}：{keys:?}");
        }
        // 剪枝核对：默认清单与 exclude 目录零入图。
        for k in &keys {
            assert!(
                !k.contains("node_modules") && !k.contains("out/") && !k.contains(".tmp-1") && !k.contains("gen/"),
                "该剪未剪：{k}"
            );
        }
        let edges: Vec<&Value> = g.body["edges"].as_array().unwrap().iter().collect();
        let has = |from: &str, to: &str, kind: &str| {
            edges.iter().any(|e| {
                e["from"] == from && e["to"] == to && e["kind"] == kind
            })
        };
        // 四方言 + 动态 import + require + inject。
        assert!(has("file:index.js", "file:lib/state.mjs", "import"));
        assert!(has("file:index.js", "file:lib/late.mjs", "import"), "动态 import 边");
        assert!(has("file:src/main.ts", "file:src/b.ts", "import"), "NodeNext .js→.ts");
        assert!(has("file:web/src/main.tsx", "file:web/src/lib/index.ts", "import"), "vite 目录 index");
        assert!(has("file:web/src/main.tsx", "module:react-i18next", "import"));
        assert!(has("file:apps/plug/client.ts", "file:apps/plug/core.ts", "import"), "显式 .ts");
        assert!(has("file:client.js", "module:react", "import"), "__ModuleLoader__ 内 require");
        assert!(has("file:client.js", "module:@deepseek-ai/dsh-client-connection", "inject"), "宿主注入补边");
        assert_eq!(snapshot(proj.path()), before, "graph 惰性扫描不写仓");

        // 显式 scan：timings/changes/stats 齐全。graph 惰性首扫已建立基线 → 空图 diff。
        let s = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        assert_eq!(s.status, 200, "{}", s.body);
        for f in ["scan_ms", "parse_ms", "graph_ms", "total_ms"] {
            assert!(s.body["timings"][f].is_number(), "timings.{f}");
        }
        assert_eq!(s.body["changes"]["added"], json!([]), "{}", s.body["changes"]);
        assert_eq!(s.body["changes"]["removed"], json!([]));
        assert_eq!(s.body["stats"]["pruned_default"], 3);
        assert_eq!(s.body["stats"]["pruned_exclude"], 1);
        assert_eq!(s.body["stats"]["unparsed"], 0);
        assert_eq!(snapshot(proj.path()), before, "scan 不写仓");

        // 重扫 diff：加一个文件、删一个文件。
        fs::write(proj.path().join("added.ts"), "export const a = 1;\n").unwrap();
        fs::remove_file(proj.path().join("apps/plug/core.ts")).unwrap();
        let s2 = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        assert_eq!(s2.body["changes"]["added"], json!(["added.ts"]), "{}", s2.body);
        assert_eq!(s2.body["changes"]["removed"], json!(["apps/plug/core.ts"]));
        assert_eq!(s2.body["changes"]["renamed"], json!([]));
    }

    #[test]
    fn scan_before_graph_yields_full_added() {
        // 未访问过的项目直接 POST scan：首扫 added = 全部入图文件。
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        scan_fixture(proj.path());
        let opened = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": ["gen/"] }),
        );
        let key = opened.body["project"].as_str().unwrap().to_string();
        let s = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        assert_eq!(s.status, 200, "{}", s.body);
        let added: Vec<&str> =
            s.body["changes"]["added"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
        for f in ["index.js", "client.js", "lib/state.mjs", "src/main.ts", "apps/plug/core.ts"] {
            assert!(added.contains(&f), "added 应含 {f}：{added:?}");
        }
        assert!(!added.iter().any(|a| a.contains("node_modules") || a.contains("gen/")));
        // 之后 graph 用缓存，不再重扫（timings 与 scan 一致）。
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.body["timings"]["total_ms"], s.body["timings"]["total_ms"]);
    }

    #[test]
    fn graph_detail_filters_code_layer() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        scan_fixture(proj.path());
        let opened = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = opened.body["project"].as_str().unwrap().to_string();

        // detail=dir：只有目录节点，没有文件/模块节点与 import 边。
        let g = get(&state, &graph_target(&key, "&detail=dir"));
        assert_eq!(g.status, 200);
        let kinds: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.iter().all(|k| *k == "dir"), "{kinds:?}");
        assert_eq!(g.body["edges"], json!([]), "无 file 节点就没有 import 边");
        // detail=file：文件 + 模块节点 + 全部边，但没有目录节点。
        let g = get(&state, &graph_target(&key, "&detail=file"));
        let kinds: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.iter().all(|k| *k == "file" || *k == "module"), "{kinds:?}");
        assert!(!g.body["edges"].as_array().unwrap().is_empty());
        // layers=feature：没有 code 层节点。
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        let kinds: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.iter().all(|k| *k == "feature" || *k == "file"), "{kinds:?}");
        assert!(g.body["timings"]["total_ms"].is_number());
    }

    #[test]
    fn graph_rust_code_layer_mod_edges_and_cfg() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let root = proj.path();
        // anyfind 形态的最小 Rust 夹具：lib + cfg(windows) 模块 + 跨 crate use + 集成测试。
        fs::create_dir_all(root.join("a/src")).unwrap();
        fs::write(root.join("Cargo.toml"), "[workspace]\nmembers = [\"a\"]\n").unwrap();
        fs::write(
            root.join("a/Cargo.toml"),
            "[package]\nname = \"a\"\nedition = \"2021\"\n[dependencies]\nserde = \"1\"\n",
        )
        .unwrap();
        fs::write(root.join("a/src/lib.rs"), "#[cfg(windows)]\npub mod mft;\npub fn f() {}\n").unwrap();
        fs::write(
            root.join("a/src/mft.rs"),
            "#![cfg(windows)]\nuse serde::Serialize;\n",
        )
        .unwrap();
        let before = snapshot(root);
        let opened = post(&state, "/api/project/open", json!({ "path": root }));
        let key = opened.body["project"].as_str().unwrap().to_string();
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.status, 200, "{}", g.body);
        assert_graph_consistent(&g.body);
        let edges: Vec<&Value> = g.body["edges"].as_array().unwrap().iter().collect();
        let has = |from: &str, to: &str, kind: &str| {
            edges.iter().any(|e| e["from"] == from && e["to"] == to && e["kind"] == kind)
        };
        assert!(has("file:a/src/lib.rs", "file:a/src/mft.rs", "mod"), "mod 声明边");
        let mod_edge = edges
            .iter()
            .find(|e| e["kind"] == "mod")
            .expect("mod 边存在");
        assert_eq!(mod_edge["cfg"], "windows", "mod 边携带 cfg 谓词原文");
        // use 边：mft.rs → serde 外部 crate 节点（import）。
        assert!(has("file:a/src/mft.rs", "module:serde", "import"));
        let keys: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["key"].as_str().unwrap())
            .collect();
        assert!(keys.contains(&"module:serde"), "{keys:?}");
        // stats 新字段（契约只加字段）。
        let s = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        for f in [
            "mod_edges", "rs_parsed", "rs_unparsed", "rs_files", "crates", "orphan_rs",
            "cfg_windows_mods", "local_dep_edges", "external_dep_edges",
        ] {
            assert!(s.body["stats"].get(f).is_some(), "stats 缺 {f}");
        }
        assert_eq!(s.body["stats"]["rs_files"], 2);
        assert_eq!(s.body["stats"]["crates"], 1);
        assert_eq!(s.body["stats"]["cfg_windows_mods"], 1);
        assert_eq!(snapshot(root), before, "Rust 扫描不写仓");
    }

    #[test]
    fn scan_endpoint_errors() {
        let (_home, state) = new_state();
        assert_eq!(error_code(&route(&state, "POST", "/api/scan", b"")), "bad_json");
        assert_eq!(error_code(&post(&state, "/api/scan", json!({}))), "bad_param");
        let proj = tempfile::tempdir().unwrap();
        assert_eq!(
            error_code(&post(&state, "/api/scan", json!({ "project": proj.path() }))),
            "project_not_open"
        );
        let opened = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = opened.body["project"].as_str().unwrap().to_string();
        assert_eq!(
            error_code(&post(&state, "/api/scan", json!({ "project": key, "mode": "bogus" }))),
            "bad_param"
        );
        // mode 缺省 = full；incremental 接受但暂等效 full（K8 实装缓存）。
        assert_eq!(post(&state, "/api/scan", json!({ "project": key })).status, 200);
        let inc = post(&state, "/api/scan", json!({ "project": key, "mode": "incremental" }));
        assert_eq!(inc.status, 200);
        assert_eq!(inc.body["mode"], "incremental");
        let r = get(&state, "/api/scan");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
    }

    #[test]
    fn layout_save_validation_and_errors() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        let before = snapshot(proj.path());
        for bad in [
            json!({ "positions": {} }),
            json!({ "project": key, "positions": { "bogus:x": { "x": 1, "y": 1 } } }),
            json!({ "project": key, "positions": { "feature:F1": { "x": "a", "y": 1 } } }),
            json!({ "project": key, "positions": { "feature:F1": { "x": 1 } } }),
            json!({ "project": key, "camera": { "x": 0, "y": 0, "z": 0 } }),
            json!({ "project": key, "camera": { "x": 0, "y": 0, "z": -1 } }),
        ] {
            let r = post(&state, "/api/layout/save", bad.clone());
            assert_eq!(error_code(&r), "bad_param", "{bad}");
        }
        assert_eq!(snapshot(proj.path()), before, "非法请求零写入");
        let unopened = tempfile::tempdir().unwrap();
        let r = post(
            &state,
            "/api/layout/save",
            json!({ "project": path_string(unopened.path()), "positions": {} }),
        );
        assert_eq!(error_code(&r), "project_not_open");
        assert!(!unopened.path().join(".archmap").exists());
        assert_eq!(error_code(&get(&state, "/api/layout")), "bad_param");
        fs::write(proj.path().join(".archmap").join("layout.json"), "{broken").unwrap();
        assert_eq!(error_code(&get(&state, &layout_target(&key))), "protocol_error");
        let r = post(&state, "/api/layout/save", json!({ "project": key, "positions": {} }));
        assert_eq!(error_code(&r), "protocol_error");
        assert_eq!(
            fs::read_to_string(proj.path().join(".archmap").join("layout.json")).unwrap(),
            "{broken",
            "损坏的 layout.json 不被覆盖"
        );
        let r = get(&state, "/api/layout/save");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
        let r = route(&state, "POST", "/api/layout", b"{}");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
    }

    // ---- K6：feature create / update / delete ----

    /// 断言磁盘 features.json 与预期逐字节一致（K3 协议层的确定性输出：2 空格缩进 + 末尾换行）。
    fn assert_features_bytes(root: &Path, expected: &str) {
        assert_eq!(
            fs::read_to_string(root.join(".archmap").join("features.json")).unwrap(),
            expected
        );
    }

    #[test]
    fn feature_create_writes_features_json_and_appends_event() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("lib")).unwrap();
        fs::write(proj.path().join("lib/state.mjs"), "export const s = 1;\n").unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        let before_layout =
            fs::read_to_string(proj.path().join(".archmap").join("layout.json")).unwrap();

        let r = post(
            &state,
            "/api/feature/create",
            json!({ "project": key, "name": "  watchlist 采集 ", "note": "微博 13 博主",
                    "files": ["lib/state.mjs", "lib/sources.mjs", "lib/state.mjs"] }),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "id": "F1", "initialized": false }));
        // name/note trim、files 去重保序；字节级确定（读写两侧同一结构）。
        assert_features_bytes(
            proj.path(),
            concat!(
                "{\n",
                "  \"version\": 0,\n",
                "  \"features\": [\n",
                "    {\n",
                "      \"id\": \"F1\",\n",
                "      \"name\": \"watchlist 采集\",\n",
                "      \"note\": \"微博 13 博主\",\n",
                "      \"files\": [\n",
                "        \"lib/state.mjs\",\n",
                "        \"lib/sources.mjs\"\n",
                "      ]\n",
                "    }\n",
                "  ]\n",
                "}\n"
            ),
        );
        // feature 事件追加进 events.jsonl（kind=feature、refs.feature、sum 含功能名）。
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 1);
        assert_eq!(ev.body["events"][0]["kind"], "feature");
        assert_eq!(ev.body["events"][0]["refs"]["feature"], "F1");
        assert!(ev.body["events"][0]["sum"].as_str().unwrap().contains("watchlist 采集"));
        // 写仓纪律：建功能不动 layout.json（K7/K8 的内容）。
        assert_eq!(
            fs::read_to_string(proj.path().join(".archmap").join("layout.json")).unwrap(),
            before_layout
        );
    }

    #[test]
    fn feature_crud_round_trip_via_graph_read_side() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();

        let c1 = post(&state, "/api/feature/create", json!({
            "project": key, "name": "采集", "files": ["lib/a.mjs", "lib/b.mjs"] }));
        assert_eq!(c1.body["id"], "F1");
        let c2 = post(&state, "/api/feature/create", json!({
            "project": key, "name": "渲染", "files": [] }));
        assert_eq!(c2.body["id"], "F2");
        // id 分配：max+1，删除后不复活。
        assert_eq!(post(&state, "/api/feature/delete", json!({ "project": key, "id": "F1" })).body["ok"], true);
        let c3 = post(&state, "/api/feature/create", json!({
            "project": key, "name": "分诊", "files": ["lib/c.mjs"] }));
        assert_eq!(c3.body["id"], "F3");

        // 更新：改名 + 换 files + note 置 null 清除。
        let u = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F2", "name": "渲染管线", "note": null,
            "files": ["web/src/render.tsx"] }));
        assert_eq!(u.body, json!({ "ok": true }));
        assert_features_bytes(
            proj.path(),
            concat!(
                "{\n",
                "  \"version\": 0,\n",
                "  \"features\": [\n",
                "    {\n",
                "      \"id\": \"F2\",\n",
                "      \"name\": \"渲染管线\",\n",
                "      \"files\": [\n",
                "        \"web/src/render.tsx\"\n",
                "      ]\n",
                "    },\n",
                "    {\n",
                "      \"id\": \"F3\",\n",
                "      \"name\": \"分诊\",\n",
                "      \"files\": [\n",
                "        \"lib/c.mjs\"\n",
                "      ]\n",
                "    }\n",
                "  ]\n",
                "}\n"
            ),
        );
        // 读侧（graph feature 层）与写侧 id/结构一致。
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_graph_consistent(&g.body);
        assert_eq!(
            g.body["features"],
            json!([
                { "id": "F2", "name": "渲染管线", "files": ["web/src/render.tsx"] },
                { "id": "F3", "name": "分诊", "files": ["lib/c.mjs"] }
            ])
        );
        let keys: Vec<&str> = g.body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["key"].as_str().unwrap())
            .collect();
        assert_eq!(keys, vec!["feature:F2", "feature:F3", "file:web/src/render.tsx", "file:lib/c.mjs"]);
        assert_eq!(g.body["mounts"], json!({ "F2": 1, "F3": 1 }));

        // 删除后读侧即时反映；事件流完整记录四步。
        assert_eq!(
            post(&state, "/api/feature/delete", json!({ "project": key, "id": "F3" })).body["ok"],
            true
        );
        let g2 = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g2.body["features"].as_array().unwrap().len(), 1);
        assert_eq!(g2.body["mounts"], json!({ "F2": 1 }));
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 6);
        let sums: Vec<String> = ev.body["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["sum"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(
            sums,
            vec![
                "创建功能「采集」挂 2 文件",
                "创建功能「渲染」挂 0 文件",
                "删除功能「采集」",
                "创建功能「分诊」挂 1 文件",
                "更新功能「渲染管线」挂 1 文件",
                "删除功能「分诊」",
            ]
        );
    }

    /// 0.1.0 主菜（F1）：/api/features/flow 批量 upsert + 按 id delete——确定性字节、
    /// 一条 flow 批次事件（kind 15）、graph 派生视图失联标注、写侧引用存在校验
    /// bad_param 零写入、未初始化项目不建骨架。
    #[test]
    fn features_flow_upsert_delete_and_dangling_annotation() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let key = post(&state, "/api/project/init", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        post(&state, "/api/feature/create", json!({ "project": key, "name": "采集", "files": [] }));
        post(&state, "/api/feature/create", json!({ "project": key, "name": "渲染", "files": [] }));

        // 批量 upsert：label/source 各自按缺省落/不落键；响应计数如实。
        let r = post(
            &state,
            "/api/features/flow",
            json!({ "project": key, "upserts": [
                { "id": "e1", "from": "F1", "to": "F2", "label": "采集完进入渲染", "source": "llm" },
                { "id": "e2", "from": "F2", "to": "F1" }
            ]}),
        );
        assert_eq!(r.body, json!({ "ok": true, "upserts": 2, "deletes": 0, "skipped": 0 }), "{}", r.body);
        assert_features_bytes(
            proj.path(),
            concat!(
                "{\n",
                "  \"version\": 0,\n",
                "  \"features\": [\n",
                "    {\n",
                "      \"id\": \"F1\",\n",
                "      \"name\": \"采集\",\n",
                "      \"files\": []\n",
                "    },\n",
                "    {\n",
                "      \"id\": \"F2\",\n",
                "      \"name\": \"渲染\",\n",
                "      \"files\": []\n",
                "    }\n",
                "  ],\n",
                "  \"flowEdges\": [\n",
                "    {\n",
                "      \"id\": \"e1\",\n",
                "      \"from\": \"F1\",\n",
                "      \"to\": \"F2\",\n",
                "      \"label\": \"采集完进入渲染\",\n",
                "      \"source\": \"llm\"\n",
                "    },\n",
                "    {\n",
                "      \"id\": \"e2\",\n",
                "      \"from\": \"F2\",\n",
                "      \"to\": \"F1\"\n",
                "    }\n",
                "  ]\n",
                "}\n"
            ),
        );
        // graph 派生视图：原样透出（无 missing 键——两端都存活）。
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(
            g.body["flowEdges"],
            json!([
                { "id": "e1", "from": "F1", "to": "F2", "label": "采集完进入渲染", "source": "llm" },
                { "id": "e2", "from": "F2", "to": "F1" }
            ])
        );
        // 一条 flow 批次事件（不是逐条两条）。
        let ev = get(&state, &events_target(&key, ""));
        let flow_events: Vec<&Value> = ev.body["events"].as_array().unwrap().iter().filter(|e| e["kind"] == "flow").collect();
        assert_eq!(flow_events.len(), 1, "{}", ev.body);
        assert_eq!(flow_events[0]["refs"]["upserts"], 2);
        assert_eq!(flow_events[0]["refs"]["ids"], json!(["e1", "e2"]));

        // 同 id upsert 覆盖（幂等）；label 空白 = 清除不落键。
        let r = post(
            &state,
            "/api/features/flow",
            json!({ "project": key, "upserts": [{ "id": "e1", "from": "F1", "to": "F2", "label": "  " }] }),
        );
        assert_eq!(r.body["upserts"], 1);
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["flowEdges"][0], json!({ "id": "e1", "from": "F1", "to": "F2" }));

        // 按 id delete；删空后 flowEdges 键从文件消失（round-trip 闭环）；skipped 如实。
        let r = post(&state, "/api/features/flow", json!({ "project": key, "deletes": ["e2"] }));
        assert_eq!(r.body, json!({ "ok": true, "upserts": 0, "deletes": 1, "skipped": 0 }));
        let r = post(&state, "/api/features/flow", json!({ "project": key, "deletes": ["e1", "e2"] }));
        assert_eq!(r.body["deletes"], 1, "e1 删除、e2 已不存在幂等跳过");
        assert_eq!(r.body["skipped"], 1, "删除不存在的边幂等如实报");
        let text = fs::read_to_string(proj.path().join(".archmap").join("features.json")).unwrap();
        assert!(!text.contains("flowEdges"), "删空回无边不落该键：{text}");

        // 写侧引用存在校验：from/to 不存在 → bad_param，零写入零入史。
        let before = snapshot(proj.path());
        let bad_cases = vec![
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F9", "to": "F1" }] }),
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F1", "to": "F9" }] }),
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F1" }] }),
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F1", "to": "F2", "source": "bogus" }] }),
            json!({ "project": key, "upserts": [
                { "id": "e9", "from": "F1", "to": "F2" },
                { "id": "e9", "from": "F2", "to": "F1" }
            ]}),
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F1", "to": "F2" }], "deletes": ["e9"] }),
            json!({ "project": key }),
            json!({ "project": key, "upserts": [] }),
        ];
        for case in &bad_cases {
            let r = post(&state, "/api/features/flow", case.clone());
            assert_eq!(r.status, 400, "{case}: {}", r.body);
            assert_eq!(error_code(&r), "bad_param");
        }
        assert_eq!(before, snapshot(proj.path()), "非法 payload 零写入");
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(
            ev.body["events"].as_array().unwrap().iter().filter(|e| e["kind"] == "flow").count(),
            4,
            "校验失败不入史（四条 = 两次 upsert 成功 + delete 成功 + delete 幂等 skipped 也是显式成功请求）"
        );

        // 失联标注（读侧容忍先例）：feature/delete 不回改 flowEdges，graph 带 missing。
        post(&state, "/api/features/flow", json!({ "project": key, "upserts": [{ "id": "e5", "from": "F1", "to": "F2", "source": "manual" }] }));
        post(&state, "/api/feature/delete", json!({ "project": key, "id": "F2" }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(
            g.body["flowEdges"],
            json!([{ "id": "e5", "from": "F1", "to": "F2", "source": "manual", "missing": ["to"] }])
        );

        // 未初始化项目：bad_param 且不建骨架（校验失败零写入——惰性建骨架不适用）。
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        let r = post(&state, "/api/features/flow", json!({ "project": ro_key, "upserts": [{ "id": "e1", "from": "F1", "to": "F2" }] }));
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        assert!(!ro.path().join(".archmap").exists(), "未初始化项目不建骨架");

        // 损坏的 features.json → protocol_error，且不被覆盖。
        let am = proj.path().join(".archmap");
        fs::write(am.join("features.json"), "{broken").unwrap();
        let r = post(&state, "/api/features/flow", json!({ "project": key, "deletes": ["e5"] }));
        assert_eq!(r.status, 422);
        assert_eq!(error_code(&r), "protocol_error");
        assert_eq!(fs::read_to_string(am.join("features.json")).unwrap(), "{broken");
    }

    /// 终审修正（0.1.0 主菜A）：未初始化项目 deletes-only → 200 ok 全量 skipped，
    /// 零落盘零入史不建骨架（修复：原先一路走到 save_features 对缺失 .archmap/
    /// 落盘 → ProtocolError::Io → 500 internal，幂等删除静默降级为内部错误）；
    /// 含 upserts 的请求仍走引用校验 bad_param（既有口径不变）。
    #[test]
    fn flow_deletes_only_uninitialized_skipped_idempotent_no_write() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let key = post(&state, "/api/project/open", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        let before = snapshot(proj.path());
        let r = post(
            &state,
            "/api/features/flow",
            json!({ "project": key, "deletes": ["e1", "e2"] }),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(
            r.body,
            json!({ "ok": true, "upserts": 0, "deletes": 0, "skipped": 2 }),
            "空表任何边都无所指：全量 skipped：{}",
            r.body
        );
        assert_eq!(before, snapshot(proj.path()), "未初始化项目 deletes-only 零写入");
        assert!(!proj.path().join(".archmap").exists(), "幂等删除不建骨架");
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(
            ev.body["events"].as_array().unwrap().iter().filter(|e| e["kind"] == "flow").count(),
            0,
            "幂等 skipped 不入史：{}",
            ev.body
        );

        // 未初始化项目含 upserts 的请求仍走引用校验 bad_param（既有口径不变）。
        let r = post(
            &state,
            "/api/features/flow",
            json!({ "project": key, "upserts": [{ "id": "e9", "from": "F1", "to": "F2" }], "deletes": ["e1"] }),
        );
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        assert!(!proj.path().join(".archmap").exists(), "校验失败零写入不建骨架");
    }

    /// 终审对齐（0.1.0 主菜A 小修）：deletes 批内重复 id 容忍去重（删除幂等，契约
    /// 口径）——重复 id 只删一次生效、deletes/skipped 计数如实（此前 upserts/deletes
    /// 共用 seen 集合会误触「同时出现」拦截报错）；upserts 批内重复仍 bad_param、
    /// 跨集合重复仍 bad_param 且文案与场景相符（不变）。
    #[test]
    fn flow_deletes_batch_duplicate_deduped_cross_set_still_bad_param() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let key = post(&state, "/api/project/init", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        post(&state, "/api/feature/create", json!({ "project": key, "name": "采集", "files": [] }));
        post(&state, "/api/feature/create", json!({ "project": key, "name": "渲染", "files": [] }));
        post(&state, "/api/features/flow", json!({ "project": key, "upserts": [{ "id": "e1", "from": "F1", "to": "F2" }] }));

        // deletes 批内重复：容忍去重，重复 id 删除一次生效，计数如实（不再 bad_param）。
        let r = post(&state, "/api/features/flow", json!({ "project": key, "deletes": ["e1", "e1"] }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "ok": true, "upserts": 0, "deletes": 1, "skipped": 0 }), "{}", r.body);
        // 去重后目标不存在：重复 id 不放大 skipped 计数（删 1 次跳 1 次如实）。
        let r = post(&state, "/api/features/flow", json!({ "project": key, "deletes": ["gone", "gone"] }));
        assert_eq!(r.body, json!({ "ok": true, "upserts": 0, "deletes": 0, "skipped": 1 }), "{}", r.body);

        // upserts 批内重复仍拒绝；跨集合重复仍拒绝（文案与场景相符，不变）。
        let r = post(&state, "/api/features/flow", json!({ "project": key, "upserts": [
            { "id": "e9", "from": "F1", "to": "F2" },
            { "id": "e9", "from": "F2", "to": "F1" }
        ]}));
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        let r = post(&state, "/api/features/flow", json!({ "project": key, "upserts": [{ "id": "e2", "from": "F1", "to": "F2" }], "deletes": ["e2"] }));
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        assert_eq!(
            r.body["error"]["message"],
            json!("flow 边 id 同时出现在 upserts 与 deletes：e2"),
            "跨集合文案不变"
        );
    }

    /// 0.1.0 主菜（P7）：acceptance level 写侧（scenario/unit 白名单、缺省不落键、
    /// 非法值 bad_param 零写入）+ graph/seed 读侧透传（seed 缺省解析 unit 显形）。
    #[test]
    fn acceptance_level_write_side_and_read_passthrough() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let key = post(&state, "/api/project/init", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        post(&state, "/api/feature/create", json!({ "project": key, "name": "画布", "files": [] }));

        // level=scenario 落该键；缺省不落键。
        let r = post(
            &state,
            "/api/feature/update",
            json!({ "project": key, "id": "F1", "acceptance": [
                { "text": "用户框选建功能看到卡片", "source": "docs/specs/x.md#a1", "level": "scenario" },
                { "text": "纯函数直测", "source": "specs/y.md#a2" }
            ]}),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        let resolved = r.body["acceptance"].as_array().unwrap();
        assert_eq!(resolved[0]["level"], "scenario");
        assert!(resolved[1].get("level").is_none(), "缺省不落该键：{}", r.body);
        // graph 读侧透传 level（加字段不改名）。
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        let acc = &g.body["features"][0]["acceptance"];
        assert_eq!(acc[0]["level"], "scenario");
        assert!(acc[1].get("level").is_none());
        // seed 读侧：level 缺省如实解析为 unit。
        let seed = get(&state, &format!("/api/generate/seed?project={}", enc(&key)));
        assert_eq!(seed.status, 200, "{}", seed.body);
        let sa = seed.body["acceptance"].as_array().unwrap();
        assert_eq!(sa[0]["level"], "scenario");
        assert_eq!(sa[1]["level"], "unit", "seed 缺省解析 unit 显形");

        // 非法值 → bad_param 零写入（条目数上限内合法夹具先存，非法请求整体拒绝）。
        let before = snapshot(proj.path());
        let r = post(
            &state,
            "/api/feature/update",
            json!({ "project": key, "id": "F1", "acceptance": [
                { "text": "t", "source": "s.md#a", "level": "e2e" }
            ]}),
        );
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        assert_eq!(before, snapshot(proj.path()), "非法 level 零写入");
        // 空白 level = 缺省（unit），不落键不报错。
        let r = post(
            &state,
            "/api/feature/update",
            json!({ "project": key, "id": "F1", "acceptance": [
                { "text": "t", "source": "s.md#a", "level": "  " }
            ]}),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(r.body["acceptance"][0].get("level").is_none());

        // checks/run / checks/waive 语义不变（level 不参与寻址与判定）：scenario 条目
        // 带命令照跑——先跑出红灯再豁免（waive 前置 = 有生效红灯，语义与 level 无关）。
        let up = post(
            &state,
            "/api/feature/update",
            json!({ "project": key, "id": "F1", "acceptance": [
                { "text": "命令断言", "source": "s.md#c", "check": "git definitively-not-a-subcommand", "level": "scenario" }
            ]}),
        );
        assert_eq!(up.status, 200, "{}", up.body);
        // 引擎编号单调递增不复活（M3 R1a 既有设计）：整体替换后新条目 id 从响应
        // resolved 取，不假设 A1。
        let aid = up.body["acceptance"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(up.body["acceptance"][0]["level"], "scenario");
        let run = post(
            &state,
            "/api/checks/run",
            json!({ "project": key, "feature": "F1", "acceptance": aid }),
        );
        assert_eq!(run.status, 200, "{}", run.body);
        assert_eq!(run.body["results"][0]["acceptance"], aid);
        let results = run.body["results"].as_array().unwrap();
        assert_eq!(results[0]["ok"], false, "{}", run.body);
        let waive = post(
            &state,
            "/api/checks/waive",
            json!({ "project": key, "feature": "F1", "acceptance": aid, "reason": "外部依赖", "by": "测试" }),
        );
        assert_eq!(waive.status, 200, "{}", waive.body);
    }

    /// 0.1.0 主菜（F1）：GET /api/generate/seed——纯派生零落盘；文件树剪枝与超限
    /// 截断（常量上限经纯函数小预算直测）；features/docs/pits 摘要形态；只读项目 200。
    #[test]
    fn generate_seed_shape_and_tree_truncation() {
        // 纯函数：小预算直测截断语义（深度 + 条数 + 全量计数不瞒报）。
        let mut files = BTreeMap::new();
        for (i, p) in [
            "a.js",
            "lib/x.js",
            "lib/deep/y.js",
            "lib/deep/deeper/z.js",
            "lib/deep/deeper/deepest/w.js",
        ]
        .into_iter()
        .enumerate()
        {
            files.insert(p.to_string(), std::path::PathBuf::from(format!("/t/{i}")));
        }
        let mut dirs = BTreeSet::new();
        for d in ["lib", "lib/deep", "lib/deep/deeper", "lib/deep/deeper/deepest"] {
            dirs.insert(d.to_string());
        }
        let tree = seed_tree_value(&files, &dirs, 3, 4);
        assert_eq!(tree["maxDepth"], 3);
        assert_eq!(tree["maxEntries"], 4);
        assert_eq!(tree["totalFiles"], 5, "全量计数不瞒报");
        assert_eq!(tree["totalDirs"], 4);
        assert_eq!(tree["truncated"], true, "深度剪掉 2 条 + 条数截断 → truncated");
        let got: Vec<String> = tree["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["path"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(got, vec!["a.js", "lib", "lib/deep", "lib/deep/deeper"], "路径字典序混排 + 条数上限截断：{got:?}");
        // 不超限 → truncated false。
        let tree = seed_tree_value(&files, &dirs, 6, 100);
        assert_eq!(tree["truncated"], false);
        assert_eq!(tree["entries"].as_array().unwrap().len(), 9);

        // 端点：真夹具仓形态断言 + 零落盘。
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("lib")).unwrap();
        fs::write(proj.path().join("lib/a.ts"), "export {};\n").unwrap();
        fs::create_dir_all(proj.path().join("docs")).unwrap();
        fs::write(
            proj.path().join("docs").join("指南.md"),
            "---\ntitle: 操作指南\ntype: 指南\nmounts: [feature:F1]\n---\n正文\n",
        )
        .unwrap();
        let key = post(&state, "/api/project/init", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        post(&state, "/api/feature/create", json!({ "project": key, "name": "画布", "note": "第一眼", "files": ["lib/a.ts"] }));
        let before = snapshot(proj.path());
        let seed = get(&state, &format!("/api/generate/seed?project={}", enc(&key)));
        assert_eq!(seed.status, 200, "{}", seed.body);
        let b = &seed.body;
        for field in ["project", "initialized", "exclude", "tree", "features", "flowEdges", "docs", "pits", "acceptance"] {
            assert!(b.get(field).is_some(), "seed 缺字段 {field}");
        }
        assert_eq!(b["initialized"], true);
        assert_eq!(b["tree"]["truncated"], false);
        assert_eq!(b["tree"]["totalFiles"], 2, "lib/a.ts + README.md");
        assert_eq!(
            b["features"],
            json!([{ "id": "F1", "name": "画布", "note": "第一眼", "files": ["lib/a.ts"] }])
        );
        assert_eq!(b["flowEdges"], json!([]), "无边 = 空数组不是缺键");
        assert_eq!(b["pits"], json!([]));
        assert_eq!(b["acceptance"], json!([]));
        assert_eq!(b["docs"].as_array().unwrap().len(), 1, "docs/ 绑定目录的 md 入清单");
        assert_eq!(b["docs"][0], json!({ "title": "操作指南", "type": "指南", "features": ["F1"] }), "{}", b["docs"]);
        assert_eq!(snapshot(proj.path()), before, "seed 零落盘");

        // 只读（未初始化）项目：200 空表，不建骨架（生成输入不因无档案失败）。
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("m.js"), "1;\n").unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        let seed = get(&state, &format!("/api/generate/seed?project={}", enc(&ro_key)));
        assert_eq!(seed.status, 200, "{}", seed.body);
        assert_eq!(seed.body["initialized"], false);
        assert_eq!(seed.body["features"], json!([]));
        assert_eq!(seed.body["tree"]["totalFiles"], 1, "文件树对只读项目照走剪枝遍历");
        assert!(!ro.path().join(".archmap").exists(), "seed 不建骨架");

        // 缺参 / 未打开。
        let r = get(&state, "/api/generate/seed");
        assert_eq!(r.status, 400);
        assert_eq!(error_code(&r), "bad_param");
        let r = get(&state, &format!("/api/generate/seed?project={}", enc(proj.path().join("nope").to_string_lossy().as_ref())));
        assert_eq!(r.status, 404);
        assert_eq!(error_code(&r), "project_not_open");
    }

    /// 0.1.0 主菜（F1/F12）：inbox/submit kind=generate——三条数组轻量校验（缺 name/
    /// title → bad_param、超上限 → bad_param、flowEdges 非对象 → bad_param）、未知键
    /// 容忍、候选入库读回、零写入。
    #[test]
    fn inbox_submit_generate_kind_validation() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let key = post(&state, "/api/project/init", json!({ "path": proj.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();

        // 正例：三数组齐全 + 未知键容忍；id 按类独立编号。
        let r = post(
            &state,
            "/api/inbox/submit",
            json!({
                "project": key, "kind": "generate", "title": "功能生成第一稿", "by": "鲸α",
                "payload": {
                    "features": [ { "name": "采集", "files": ["lib/a.ts"], "future": true } ],
                    "flowEdges": [ { "id": "e1", "from": "采集", "to": "渲染" } ],
                    "tasks": [ { "title": "接骨架", "extra": 1 } ],
                    "model": "glm"
                }
            }),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["id"], "generate:1");
        let inbox = get(&state, &format!("/api/inbox?project={}", enc(&key)));
        let submitted = inbox.body["submitted"].as_array().unwrap();
        assert_eq!(submitted.len(), 1);
        assert_eq!(submitted[0]["type"], "generate");
        assert_eq!(submitted[0]["payload"]["features"][0]["name"], "采集", "payload 引擎不解释原样透传");

        // features 条目缺 name → bad_param 零写入。
        let before = snapshot(proj.path());
        let bad_cases = vec![
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "features": [ { "files": [] } ] } }),
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "features": [ { "name": "  " } ] } }),
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "tasks": [ { "note": "无标题" } ] } }),
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "flowEdges": [ "不是对象" ] } }),
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "features": "不是数组" } }),
        ];
        for case in &bad_cases {
            let r = post(&state, "/api/inbox/submit", case.clone());
            assert_eq!(r.status, 400, "{case}: {}", r.body);
            assert_eq!(error_code(&r), "bad_param");
        }
        assert_eq!(before, snapshot(proj.path()), "非法 generate 负载零写入");

        // 超上限 → bad_param（GENERATE_MAX_FEATURES = 64）。
        let many: Vec<Value> = (0..GENERATE_MAX_FEATURES + 1)
            .map(|i| json!({ "name": format!("功能{i}") }))
            .collect();
        let r = post(
            &state,
            "/api/inbox/submit",
            json!({ "project": key, "kind": "generate", "title": "t", "payload": { "features": many } }),
        );
        assert_eq!(r.status, 400, "{}", r.body);
        assert_eq!(error_code(&r), "bad_param");

        // kind 白名单错误信息列出三类（只加不改名）。
        let r = post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "bogus", "title": "t", "payload": {} }));
        assert_eq!(r.status, 400);
        assert!(r.body["error"]["message"].as_str().unwrap().contains("generate"), "{}", r.body);

        // 空包（无三数组）合法——字段缺省兜底。
        let r = post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "generate", "title": "空包", "payload": {} }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["id"], "generate:2", "编号按类独立单调递增");
    }

    #[test]
    fn feature_create_lazily_initializes_readonly_session() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let o = post(
            &state,
            "/api/project/open",
            json!({ "path": proj.path(), "exclude": [".tmp/"] }),
        );
        let key = o.body["project"].as_str().unwrap().to_string();
        let r = post(
            &state,
            "/api/feature/create",
            json!({ "project": key, "name": "首个功能", "files": ["index.js"] }),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "id": "F1", "initialized": true }));
        let dir = proj.path().join(".archmap");
        assert!(dir.join("features.json").is_file());
        let sources: Value =
            serde_json::from_slice(&fs::read(dir.join("sources.json")).unwrap()).unwrap();
        assert_eq!(sources["exclude"], json!([".tmp/"]));
        // 会话升级为 initialized（后续 open/graph 走协议读取路径）。
        assert_eq!(post(&state, "/api/project/open", json!({ "path": proj.path() })).body["mode"], "initialized");
        // 惰性建骨架也记 feature 事件。
        assert_eq!(get(&state, &events_target(&key, "")).body["total"], 1);
    }

    #[test]
    fn feature_update_note_semantics() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        post(&state, "/api/feature/create", json!({
            "project": key, "name": "a", "note": "旧备注", "files": [] }));
        // note 缺省 = 不动。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "name": "b" }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][0]["note"], "旧备注");
        // note: "新备注" 覆盖；note: null 清除；空白字符串同清除。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "note": "新备注" }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][0]["note"], "新备注");
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "note": null }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][0]["note"], Value::Null);
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "note": "   " }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][0]["note"], Value::Null);
        // 只给 project+id（无可更新字段）→ bad_param。
        let r = post(&state, "/api/feature/update", json!({ "project": key, "id": "F1" }));
        assert_eq!(error_code(&r), "bad_param");
    }

    #[test]
    fn feature_owner_semantics_round_trip() {
        // M2 第 10 轮 D15：owner 三态 round-trip——create 带 owner（trim）落该键并随 graph 透出；
        // 缺省无主不落键；update 缺省不动 / null 或空白清除回无主 / 字符串设置。
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        // create 带 owner：trim 后落盘；graph 读侧透出。
        post(&state, "/api/feature/create", json!({
            "project": key, "name": "采集", "files": [], "owner": "  张三  " }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][0]["owner"], "张三");
        assert!(fs::read_to_string(proj.path().join(".archmap").join("features.json"))
            .unwrap()
            .contains("\"owner\": \"张三\""));
        // create 缺省：无主不落该键。
        post(&state, "/api/feature/create", json!({ "project": key, "name": "无主", "files": [] }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][1]["owner"], Value::Null);
        let raw = fs::read_to_string(proj.path().join(".archmap").join("features.json")).unwrap();
        assert!(!raw.split("\"id\": \"F2\"").last().unwrap().contains("owner"));
        // update：字符串设置 → trim；缺省（不带 owner 键）不动。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F2", "owner": "李四" }));
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F2", "name": "无主二号" }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][1]["owner"], "李四");
        assert_eq!(g.body["features"][1]["name"], "无主二号");
        // update：null 与空白都清除回无主（键消失）。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F2", "owner": null }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][1]["owner"], Value::Null);
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F2", "owner": "  " }));
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.body["features"][1]["owner"], Value::Null);
        let raw = fs::read_to_string(proj.path().join(".archmap").join("features.json")).unwrap();
        assert!(!raw.split("\"id\": \"F2\"").last().unwrap().contains("owner"));
        // F1 的 owner 未被触碰（缺省不动语义）。
        assert_eq!(g.body["features"][0]["owner"], "张三");
    }

    #[test]
    fn feature_errors_and_zero_writes() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        let before = snapshot(proj.path());

        // bad_json / bad_param：缺 project、缺 name、空 name、缺 files、非法 files 项。
        assert_eq!(error_code(&route(&state, "POST", "/api/feature/create", b"{oops")), "bad_json");
        for bad in [
            json!({ "name": "n", "files": [] }),
            json!({ "project": key, "files": [] }),
            json!({ "project": key, "name": "  ", "files": [] }),
            json!({ "project": key, "name": "n" }),
            json!({ "project": key, "name": "n", "files": [""] }),
            json!({ "project": key, "name": "n", "files": ["/abs/a.js"] }),
            json!({ "project": key, "name": "n", "files": ["C:/abs/a.js"] }),
            json!({ "project": key, "name": "n", "files": ["lib\\a.mjs"] }),
            json!({ "project": key, "name": "n", "files": ["../up.mjs"] }),
            json!({ "project": key, "name": "n", "files": ["./dot.mjs"] }),
            json!({ "project": key, "name": "n", "files": ["lib//a.mjs"] }),
            json!({ "project": key, "name": "n", "files": ["lib/"] }),
            json!({ "project": key, "name": "n", "files": "lib/a.mjs" }),
            json!({ "project": key, "id": "F1" }),
            json!({ "project": key, "id": "" }),
            json!({ "project": key }),
        ] {
            let r = post(&state, "/api/feature/create", bad.clone());
            assert_eq!((error_code(&r), r.status), ("bad_param", 400), "{bad}");
        }
        for bad in [
            json!({ "project": key, "id": "F1", "files": [".."] }),
            json!({ "project": key, "id": "F1", "name": "" }),
        ] {
            let r = post(&state, "/api/feature/update", bad.clone());
            assert_eq!(error_code(&r), "bad_param", "{bad}");
        }
        assert_eq!(snapshot(proj.path()), before, "非法请求零写入");

        // feature_not_found：update/delete 不存在的 id；未初始化项目（features.json 不存在）同样 404 且不建骨架。
        for (ep, body) in [
            ("/api/feature/update", json!({ "project": key, "id": "F9", "name": "x" })),
            ("/api/feature/delete", json!({ "project": key, "id": "F9" })),
        ] {
            let r = post(&state, ep, body);
            assert_eq!((r.status, error_code(&r)), (404, "feature_not_found"));
        }
        let other = tempfile::tempdir().unwrap();
        let ro = post(&state, "/api/project/open", json!({ "path": other.path() }));
        let other_key = ro.body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/feature/update", json!({
            "project": other_key, "id": "F1", "name": "x" }));
        assert_eq!(error_code(&r), "feature_not_found");
        let r = post(&state, "/api/feature/delete", json!({ "project": other_key, "id": "F1" }));
        assert_eq!(error_code(&r), "feature_not_found");
        assert!(!other.path().join(".archmap").exists(), "404 不得建骨架");

        // project_not_open / 405。
        let unopened = tempfile::tempdir().unwrap();
        for ep in ["/api/feature/create", "/api/feature/update", "/api/feature/delete"] {
            let body = if ep.ends_with("create") {
                json!({ "project": path_string(unopened.path()), "name": "n", "files": [] })
            } else if ep.ends_with("update") {
                json!({ "project": path_string(unopened.path()), "id": "F1", "name": "x" })
            } else {
                json!({ "project": path_string(unopened.path()), "id": "F1" })
            };
            let r = post(&state, ep, body);
            assert_eq!(error_code(&r), "project_not_open");
            assert_eq!(error_code(&get(&state, ep)), "method_not_allowed");
        }

        // features.json 损坏：protocol_error 且原文件不被覆盖（update/delete/create 全部拒写）。
        fs::write(proj.path().join(".archmap").join("features.json"), "{broken").unwrap();
        for (ep, body) in [
            ("/api/feature/create", json!({ "project": key, "name": "n", "files": [] })),
            ("/api/feature/update", json!({ "project": key, "id": "F1", "name": "x" })),
            ("/api/feature/delete", json!({ "project": key, "id": "F1" })),
        ] {
            let r = post(&state, ep, body);
            assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        }
        assert_eq!(
            fs::read_to_string(proj.path().join(".archmap").join("features.json")).unwrap(),
            "{broken"
        );
    }

    #[test]
    fn write_allowlist_guards_all_write_endpoints() {
        let (_home, _) = new_state();
        let allowed = tempfile::tempdir().unwrap();
        let blocked = tempfile::tempdir().unwrap();
        let state = AppState::new(
            std::env::temp_dir(),
            "http://127.0.0.1:1".into(),
            tempfile::tempdir().unwrap().keep(),
            tempfile::tempdir().unwrap().keep(), // 测试用临时个人记忆目录
            tempfile::tempdir().unwrap().keep(), // 测试用临时 skill 安装基准目录
            Some(vec![allowed.path().to_string_lossy().into_owned()]),
        );

        // 名单内项目照常全链路。
        let a = post(&state, "/api/project/open", json!({ "path": allowed.path() }));
        let a_key = a.body["project"].as_str().unwrap().to_string();
        let c = post(&state, "/api/feature/create", json!({
            "project": a_key, "name": "ok", "files": ["a.js"] }));
        assert_eq!(c.status, 200, "{}", c.body);
        assert_eq!(c.body["id"], "F1");

        // 名单外项目：init / feature 三端点 / layout/save 全部 403 write_forbidden、零写入。
        let b = post(&state, "/api/project/open", json!({ "path": blocked.path() }));
        let b_key = b.body["project"].as_str().unwrap().to_string();
        let before = snapshot(blocked.path());
        let r = post(&state, "/api/project/init", json!({ "path": blocked.path() }));
        assert_eq!((r.status, error_code(&r)), (403, "write_forbidden"));
        for (ep, body) in [
            ("/api/feature/create", json!({ "project": b_key, "name": "x", "files": [] })),
            ("/api/feature/update", json!({ "project": b_key, "id": "F1", "name": "x" })),
            ("/api/feature/delete", json!({ "project": b_key, "id": "F1" })),
            ("/api/layout/save", json!({ "project": b_key, "positions": {} })),
            ("/api/workspace/save", json!({ "project": b_key, "name": "ws", "projects": [] })),
            ("/api/workspace/delete", json!({ "project": b_key, "name": "ws" })),
            ("/api/task/create", json!({ "project": b_key, "title": "x", "files": [] })),
            ("/api/task/update", json!({ "project": b_key, "id": "t1", "tri": "可派发" })),
            ("/api/task/delete", json!({ "project": b_key, "id": "t1" })),
            ("/api/pit/create", json!({ "project": b_key, "title": "x" })),
            ("/api/pit/update", json!({ "project": b_key, "id": "p1", "state": "已修" })),
            ("/api/pit/delete", json!({ "project": b_key, "id": "p1" })),
        ] {
            let r = post(&state, ep, body);
            assert_eq!((r.status, error_code(&r)), (403, "write_forbidden"), "{ep}");
        }
        assert_eq!(snapshot(blocked.path()), before, "被拒项目零写入");
        assert!(!blocked.path().join(".archmap").exists());

        // 只读端点不受白名单影响（open/graph/workspace list、load 本就不写仓）。
        assert_eq!(get(&state, &graph_target(&b_key, "&layers=feature")).status, 200);
        assert_eq!(
            get(&state, &format!("/api/workspace/list?project={}", enc(&b_key))).status,
            200
        );
        let r = post(&state, "/api/workspace/load", json!({ "project": b_key, "name": "ws" }));
        assert_eq!((r.status, error_code(&r)), (404, "workspace_not_found"));
    }

    // ---- M2（第 2 轮）：任务库端点（契约 §task）+ 文档库只读端点（契约 §docs）----

    fn tasks_target(project: &str, extra: &str) -> String {
        format!("/api/tasks?project={}{extra}", enc(project))
    }

    fn docs_target(project: &str, extra: &str) -> String {
        format!("/api/docs?project={}{extra}", enc(project))
    }

    /// 建一个已 init 的项目并写好 features F1/F2（任务 planned 引用用），返回 (项目 key, 根路径)。
    fn project_with_features(state: &AppState) -> (String, tempfile::TempDir) {
        let proj = tempfile::tempdir().unwrap();
        let init = post(state, "/api/project/init", json!({ "path": proj.path() }));
        let key = init.body["project"].as_str().unwrap().to_string();
        for (name, file) in [("采集", "lib/a.mjs"), ("台账", "lib/b.mjs")] {
            fs::create_dir_all(proj.path().join("lib")).unwrap();
            fs::write(proj.path().join(file), "export const x = 1;\n").unwrap();
            post(state, "/api/feature/create", json!({ "project": key, "name": name, "files": [file] }));
        }
        (key, proj)
    }

    #[test]
    fn task_create_full_flow_deterministic_bytes_and_event() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);

        // 空列表起步。
        let r = get(&state, &tasks_target(&key, ""));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "tasks": [], "total": 0 }));

        // create：字段 trim、枚举白名单、缺省兜底（type/stage/tri/agent 省略）。
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "  分诊阈值热更新 ", "type": "实现",
            "planned": ["F2", "F3", "F2"], "files": ["lib/a.mjs"],
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "id": "t1", "initialized": false }));
        let canonical = concat!(
            "---\n",
            "id: t1\n",
            "title: 分诊阈值热更新\n",
            "type: 实现\n",
            "stage: 未开工\n",
            "tri: 待分诊\n",
            "planned: [F2, F3]\n",
            "actual: []\n",
            "files: [lib/a.mjs]\n",
            "agent: 待派发\n",
            "docs: []\n",
            "---\n",
        );
        let t1_path = proj.path().join(".archmap").join("tasks").join("t1.md");
        assert_eq!(fs::read_to_string(&t1_path).unwrap(), canonical, "确定性字节");

        // 第二个任务 id 递增；给出全部字段时逐字段落盘。
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "台账 schema v2", "type": "设计", "stage": "设计中",
            "tri": "需人工", "planned": ["F3"], "actual": ["F1"], "files": [],
            "agent": "鲸α", "docs": ["docs/adr/001.md"], "body": "## 背景\n\n先写清楚。",
        }));
        assert_eq!(r.body["id"], "t2", "{}", r.body);
        let t2 = fs::read_to_string(proj.path().join(".archmap").join("tasks").join("t2.md")).unwrap();
        assert!(t2.contains("stage: 设计中\n") && t2.contains("tri: 需人工\n") && t2.contains("agent: 鲸α\n"));
        assert!(t2.ends_with("---\n## 背景\n\n先写清楚。\n"));

        // 列表读侧与写侧一致（serde 序列化字段名 = 协议字段名）。
        let r = get(&state, &tasks_target(&key, ""));
        assert_eq!(r.body["total"], 2);
        assert_eq!(r.body["tasks"][0]["id"], "t1");
        assert_eq!(r.body["tasks"][0]["tri"], "待分诊");
        assert_eq!(r.body["tasks"][0]["planned"], json!(["F2", "F3"]));
        assert_eq!(r.body["tasks"][1]["stage"], "设计中");

        // 过滤：stage/tri 白名单值命中；非法值 bad_param。
        let r = get(&state, &tasks_target(&key, "&tri=%E9%9C%80%E4%BA%BA%E5%B7%A5"));
        assert_eq!(r.body["total"], 1, "{}", r.body);
        assert_eq!(r.body["tasks"][0]["id"], "t2");
        let r = get(&state, &tasks_target(&key, "&stage=设计中"));
        assert_eq!(r.body["tasks"][0]["id"], "t2");
        assert_eq!(error_code(&get(&state, &tasks_target(&key, "&tri=bogus"))), "bad_param");
        assert_eq!(error_code(&get(&state, &tasks_target(&key, "&stage=bogus"))), "bad_param");

        // 事件：两次 create 各一条 task 事件（refs.task = id）。
        let ev = get(&state, &events_target(&key, ""));
        let kinds: Vec<&str> = ev.body["events"].as_array().unwrap()
            .iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["feature", "feature", "task", "task"]);
        assert_eq!(ev.body["events"][2]["refs"]["task"], "t1");
        assert!(ev.body["events"][2]["sum"].as_str().unwrap().contains("分诊阈值热更新"));
    }

    #[test]
    fn task_update_preserves_unknown_fields_and_body_and_delete_round_trip() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let t1 = proj.path().join(".archmap").join("tasks").join("t1.md");
        // 手编任务：行尾注释、整行注释、未知字段、正文。
        fs::write(&t1, concat!(
            "---\n",
            "id: t1\n",
            "title: 手编任务          # 行尾注释\n",
            "type: 设计\n",
            "stage: 未开工\n",
            "tri: 待分诊\n",
            "planned: []\n",
            "actual: []\n",
            "files: []\n",
            "agent: 待派发\n",
            "docs: []\n",
            "# 整行注释不许丢\n",
            "user-field: keepme\n",
            "---\n",
            "正文第一行\n\n正文第二行\n",
        )).unwrap();

        // update：分诊快捷改（tri 五态）+ stage 流转 + 换 planned；不给 body 不动正文。
        let r = post(&state, "/api/task/update", json!({
            "project": key, "id": "t1", "tri": "可派发", "stage": "实现中",
            "planned": ["F1"],
        }));
        assert_eq!(r.body, json!({ "ok": true }));
        let text = fs::read_to_string(&t1).unwrap();
        assert!(text.contains("tri: 可派发\n"), "{text}");
        assert!(text.contains("stage: 实现中\n"));
        assert!(text.contains("planned: [F1]\n"));
        assert!(text.contains("title: 手编任务          # 行尾注释\n"), "行尾注释保留");
        assert!(text.contains("# 整行注释不许丢\n"), "整行注释保留");
        assert!(text.contains("user-field: keepme\n"), "未知字段保留");
        assert!(text.ends_with("---\n正文第一行\n\n正文第二行\n"), "正文保留");

        // body 给字符串才替换正文。
        post(&state, "/api/task/update", json!({ "project": key, "id": "t1", "body": "新正文" }));
        assert!(fs::read_to_string(&t1).unwrap().ends_with("---\n新正文\n"));

        // 删除：文件消失 + 删除事件；再删同一个 id → 404 task_not_found。
        let ev_before = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        let r = post(&state, "/api/task/delete", json!({ "project": key, "id": "t1" }));
        assert_eq!(r.body, json!({ "ok": true }));
        assert!(!t1.exists());
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"].as_u64().unwrap(), ev_before + 1);
        let last = ev.body["events"].as_array().unwrap().last().unwrap();
        assert_eq!(last["kind"], "task");
        assert!(last["sum"].as_str().unwrap().contains("删除任务"));
        let r = post(&state, "/api/task/delete", json!({ "project": key, "id": "t1" }));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"));
        // 删除后编号规则 = 现有 t<数字> 最大 + 1（与 feature 同口径：盘上无任务时从 t1 起）。
        let r = post(&state, "/api/task/create", json!({ "project": key, "title": "新任务", "files": [] }));
        assert_eq!(r.body["id"], "t1");
    }

    #[test]
    fn task_errors_and_zero_writes() {
        let (_home, state) = new_state();
        let (key, _proj) = project_with_features(&state);
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();

        // bad_json / bad_param 全家福。
        assert_eq!(error_code(&route(&state, "POST", "/api/task/create", b"")), "bad_json");
        assert_eq!(error_code(&route(&state, "POST", "/api/task/create", b"{oops")), "bad_json");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({}))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "  " }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "x", "stage": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "x", "tri": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "x", "planned": [""] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "x", "files": ["../up"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": key, "title": "x", "docs": ["C:/x"] }))), "bad_param");
        // 未 open 项目 → project_not_open。
        assert_eq!(error_code(&post(&state, "/api/task/create", json!({ "project": "D:/nope", "title": "x", "files": [] }))), "project_not_open");
        // 列表/读端点缺参。
        assert_eq!(error_code(&get(&state, "/api/tasks")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/docs")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/doc?project=x")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/doc?project=x&path=a.md")), "project_not_open");

        // 只读会话：list/docs 恒空、update/delete task_not_found 且不建骨架。
        let before = snapshot(ro.path());
        let r = get(&state, &tasks_target(&ro_key, ""));
        assert_eq!(r.body, json!({ "tasks": [], "total": 0 }));
        assert_eq!(get(&state, &docs_target(&ro_key, "")).status, 200);
        let r = post(&state, "/api/task/update", json!({ "project": ro_key, "id": "t1", "tri": "可派发" }));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"));
        let r = post(&state, "/api/task/delete", json!({ "project": ro_key, "id": "t1" }));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"));
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": "tX", "tri": "可派发" }));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"));
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入");
    }

    /// D31 反收据（M3 R3 返工）：task/create·task/update 一律拒绝 `stage=待验收`——
    /// 该状态只能由 task/submit 证据复跑全过触发，写端点不提供跳过复跑直接置态的入口；
    /// 其余白名单值照常流转、出「待验收」的人手改照常、读侧容忍与 GET 过滤不受影响。
    #[test]
    fn task_stage_pending_review_rejected_on_write_endpoints() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);

        // create 拒绝置待验收（bad_param 白话指向提交完工证据 + 零写入）。
        let before = snapshot(proj.path());
        let r = post(&state, "/api/task/create", json!({ "project": key, "title": "x", "stage": "待验收" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{}", r.body);
        assert!(
            r.body["error"]["message"].as_str().unwrap().contains("提交完工证据"),
            "{}", r.body
        );
        assert_eq!(snapshot(proj.path()), before, "create 拒绝零写入");

        // update 同拒（同码同白话 + 零写入）；正常创建的任务仍可流转到其余白名单值。
        let r = post(&state, "/api/task/create", json!({ "project": key, "title": "演练任务" }));
        assert_eq!(r.status, 200, "{}", r.body);
        let id = r.body["id"].as_str().unwrap().to_string();
        let before = snapshot(proj.path());
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": id, "stage": "待验收" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{}", r.body);
        assert!(
            r.body["error"]["message"].as_str().unwrap().contains("提交完工证据"),
            "{}", r.body
        );
        assert_eq!(snapshot(proj.path()), before, "update 拒绝零写入");
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": id, "stage": "实现中" }));
        assert_eq!(r.status, 200, "其余白名单值照常流转：{}", r.body);

        // 读侧容忍 + GET 过滤：手编（等价引擎 submit 落档形态）的待验收任务照常可读可过滤。
        let path = proj.path().join(".archmap").join("tasks").join(format!("{id}.md"));
        let text = fs::read_to_string(&path).unwrap().replace("stage: 实现中", "stage: 待验收");
        fs::write(&path, text).unwrap();
        let r = get(&state, &tasks_target(&key, "&stage=%E5%BE%85%E9%AA%8C%E6%94%B6"));
        assert_eq!(r.body["total"], 1, "GET 过滤 stage=待验收 命中：{}", r.body);

        // 出「待验收」的人手改照常（D24 不受影响）。
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": id, "stage": "验证中" }));
        assert_eq!(r.status, 200, "出待验收人手改照常：{}", r.body);
        assert!(fs::read_to_string(&path).unwrap().contains("stage: 验证中\n"));
        // 白名单外仍拒绝（原口径不降）。
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": id, "stage": "bogus" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
    }

    // ---- M3 R1b（D22/D23）：需求库 specs 四端点 + 工单上下文包 workorder ----

    fn specs_target(project: &str, extra: &str) -> String {
        format!("/api/specs?project={}{extra}", enc(project))
    }

    fn workorder_target(project: &str, id: &str) -> String {
        format!("/api/task/workorder?project={}&id={}", enc(project), enc(id))
    }

    /// D23「路上的坑」命中口径纯函数：① feature:（含裸 id）命中 planned/actual；
    /// ② file: 精确命中任务 files；③ dir: 段对齐前缀（dir: 根命中一切）。
    #[test]
    fn pit_on_task_matching_matrix() {
        let planned = ["F1".to_string()];
        let files = ["lib/a.mjs".to_string(), "ops/x.js".to_string()];
        let hit = |m: &str| pit_on_task(&[m.to_string()], &planned, &files);
        assert!(hit("feature:F1"), "① feature 前缀命中");
        assert!(hit("F1"), "① 裸功能 id 容忍口径命中");
        assert!(!hit("feature:F2"));
        assert!(!hit("F2"));
        assert!(!hit("F1x"), "裸 id 全等比较不做前缀匹配");
        assert!(hit("file:lib/a.mjs"), "② file 精确命中");
        assert!(!hit("file:lib/b.mjs"));
        assert!(hit("dir:lib"), "③ dir 段对齐前缀命中");
        assert!(hit("dir:"), "③ dir 根命中一切");
        assert!(!hit("dir:libs"), "段对齐：libs ≠ lib/…");
        assert!(!hit("dir:web"));
        assert!(!pit_on_task(&[], &planned, &files));
    }

    /// D25 三计数纯函数边界（M3 R3b）：零挂载（无 planned 无 files → 0/0/0）/ 无坑
    /// （未修坑不命中或已修不计）/ 无过期（归属文档 mtime ≤ 最近通过时刻）/ **无通过记录
    /// 口径**（D25 定稿：按 0 计入，不猜基线）+ 去重（文件并集、跨功能同文档只计一次）+
    /// 「路上的坑」同源（只计未修、actual 也喂坑口径、豁免记录不充通过）。
    #[test]
    fn task_risk_counts_boundaries() {
        let feature = |id: &str, files: &[&str]| Feature {
            id: id.to_string(),
            name: format!("功能{id}"),
            note: None,
            files: files.iter().map(|s| s.to_string()).collect(),
            check: None,
            owner: None,
            acceptance: None,
        };
        let task = |planned: &[&str], actual: &[&str], files: &[&str]| Task {
            id: "t1".to_string(),
            title: "演练".to_string(),
            task_type: "实现".to_string(),
            stage: "未开工".to_string(),
            tri: "可派发".to_string(),
            planned: planned.iter().map(|s| s.to_string()).collect(),
            actual: actual.iter().map(|s| s.to_string()).collect(),
            files: files.iter().map(|s| s.to_string()).collect(),
            agent: "待派发".to_string(),
            docs: vec![],
            covers: None,
            evidence: None,
            body: String::new(),
        };
        let pit = |id: &str, state: &str, mounts: &[&str]| Pit {
            id: id.to_string(),
            title: format!("坑{id}"),
            state: state.to_string(),
            mounts: mounts.iter().map(|s| s.to_string()).collect(),
            src: "测试".to_string(),
            verify: 0,
            life: "试用".to_string(),
            why: String::new(),
            how: String::new(),
            vcmd: None,
            body: String::new(),
        };
        let run = |at: &str, fid: &str, ok: bool| {
            CheckEntry::Run(CheckRecord {
                at: at.to_string(),
                feature: fid.to_string(),
                cmd: "cmd".to_string(),
                ok,
                timeout: false,
                exit: Some(if ok { 0 } else { 1 }),
                commit: None,
                changed: vec![],
                files: vec![],
                kind: "run".to_string(),
                acceptance: None,
            })
        };
        // F1 挂 lib/a.mjs + lib/shared.mjs；F2 挂 lib/shared.mjs（并集去重素材）；F3 无挂载
        // 但归属文档最新（无通过记录素材——docs_by_feature 给了新 mtime 也不计数）。
        let features = vec![feature("F1", &["lib/a.mjs", "lib/shared.mjs"]), feature("F2", &["lib/shared.mjs"]), feature("F3", &[])];
        // F1 最近一次通过 = 200（epoch 秒）；其后另有失败记录——「最近通过」不被失败覆盖。
        let entries = vec![
            run("1970-01-01T00:01:40Z", "F1", true),
            run("1970-01-01T00:02:00Z", "F1", false),
            // F2 只有豁免记录（无运行通过）——豁免不充通过基线。
            CheckEntry::Waiver(WaiverRecord {
                at: "1970-01-01T00:02:30Z".to_string(),
                feature: "F2".to_string(),
                kind: "waiver".to_string(),
                acceptance: None,
                waiver: WaiverSignature {
                    reason: "看过放行".to_string(),
                    by: "用户".to_string(),
                },
                reference: "1970-01-01T00:02:00Z".to_string(),
            }),
        ];
        let mut doc_map: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
        doc_map.insert("F1".to_string(), vec![
            ("docs/old.md".to_string(), 100),     // 早于通过（100 < 200）→ 不过期
            ("docs/new.md".to_string(), 300),     // 晚于通过 → 过期
            ("docs/f1-again.md".to_string(), 300), // 晚于通过 → 过期
        ]);
        doc_map.insert("F2".to_string(), vec![("docs/shared.md".to_string(), 999)]);
        doc_map.insert("F3".to_string(), vec![("docs/new3.md".to_string(), 999)]);

        // ① 零挂载：无 planned 无 files → 三计数全 0。
        let (f, p, s) = task_risk_counts(&task(&[], &[], &[]), &features, &[], &entries, &doc_map);
        assert_eq!((f, p, s), (0, 0, 0), "零挂载：0/0/0");

        // ② 无坑无过期：planned F1（文件并集 2 去重）+ 坑全部已修/不命中 + 文档全不过期。
        let no_stale: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::from([(
            "F1".to_string(),
            vec![("docs/old.md".to_string(), 100)],
        )]);
        let (f, p, s) = task_risk_counts(&task(&["F1"], &[], &[]), &features, &[], &entries, &no_stale);
        assert_eq!((f, p, s), (2, 0, 0), "无坑无过期：文件并集 2（planned 挂载去重）");

        // ③ 文件并集去重：任务 files 直给 lib/shared.mjs（与 F1 挂载重叠）→ 仍 2。
        let (f, _, _) = task_risk_counts(&task(&["F1"], &[], &["lib/shared.mjs"]), &features, &[], &entries, &no_stale);
        assert_eq!(f, 2, "任务 files 与功能挂载重叠只计一次");

        // ④ 坑计数：未修且命中 planned（feature: 前缀与裸 id 同口径）；已修坑与挂别处的坑不计；
        //    actual 功能上的坑同样计入（路上的坑同源口径）。
        let pits = vec![
            pit("k1", "未修", &["feature:F1"]),
            pit("k2", "未修", &["F2"]),           // 裸 id 容忍口径命中
            pit("k3", "已绕过", &["feature:F1"]), // 已绕过 ≠ 未修，不计
            pit("k4", "未修", &["feature:F9"]),   // 失联功能，不命中
        ];
        let (f, p, s) = task_risk_counts(&task(&["F1", "F2"], &[], &[]), &features, &pits, &entries, &doc_map);
        assert_eq!((f, p, s), (2, 2, 2), "坑 2（k1+k2）· 文档过期 2（new + f1-again；F2 无通过按 0 计入，shared 不计）");

        // ⑤ 无通过记录口径（D25 定稿）：F2 只有豁免记录、F3 零记录——归属文档 mtime 再新也按 0 计入。
        let (f, p, s) = task_risk_counts(&task(&["F2", "F3"], &[], &[]), &features, &[], &entries, &doc_map);
        assert_eq!((f, p, s), (1, 0, 0), "F2/F3 无通过记录：过期 0（豁免不充通过基线；无记录不猜基线）");

        // ⑥ 无过期正例复核：F1 只挂 old.md（mtime ≤ 通过时刻）→ 0。
        let (f, p, s) = task_risk_counts(&task(&["F1"], &[], &[]), &features, &[], &entries, &doc_map);
        assert_eq!((f, p, s), (2, 0, 2), "F1 单功能：过期 2（300 > 200）· old 不计");

        // ⑦ 失联 planned 引用容忍：F9 不在 features → 只剩任务 files 计数。
        let (f, p, s) = task_risk_counts(&task(&["F9"], &[], &["lib/x.mjs"]), &features, &[], &entries, &doc_map);
        assert_eq!((f, p, s), (1, 0, 0), "失联 planned：不炸、不计挂载");

        // ⑧ 跨功能同文档去重：F1 与 F2 都归属 docs/two.md 且都晚于各自通过时刻 → 只计 1。
        let mut both: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
        both.insert("F1".to_string(), vec![("docs/two.md".to_string(), 300)]);
        both.insert("F2".to_string(), vec![("docs/two.md".to_string(), 300)]);
        let entries_pass = vec![
            run("1970-01-01T00:01:40Z", "F1", true),
            run("1970-01-01T00:01:40Z", "F2", true),
        ];
        let (_, _, s) = task_risk_counts(&task(&["F1", "F2"], &[], &[]), &features, &[], &entries_pass, &both);
        assert_eq!(s, 1, "同一文档挂两个 planned 功能只计一次");
    }

    #[test]
    fn spec_endpoints_full_flow_guards_and_skeleton_shape() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let am = proj.path().join(".archmap");

        // specs 目录不进 init 骨架（0.2.0 骨架形态零变化）；读取端目录缺失 = 空表。
        assert!(!am.join("specs").exists(), "init 骨架不含 specs/");
        let r = get(&state, &specs_target(&key, ""));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "specs": [], "total": 0 }));

        // create：缺省兜底 + 确定性字节（字段顺序 id/title/type/status/mounts）+ spec 事件。
        let r = post(&state, "/api/spec/create", json!({
            "project": key, "title": "  需求进站自动化 ", "type": "需求", "status": "草稿",
            "mounts": ["feature:F2", "dir:ops"],
            "body": "## 需求陈述\n\n澄清后定稿。",
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "id": "s1", "initialized": false }), "首个 create 才建 specs/ 目录（initialized 指骨架）");
        let canonical = concat!(
            "---\n",
            "id: s1\n",
            "title: 需求进站自动化\n",
            "type: 需求\n",
            "status: 草稿\n",
            "mounts: [feature:F2, dir:ops]\n",
            "---\n",
            "## 需求陈述\n\n澄清后定稿。\n",
        );
        let s1 = am.join("specs").join("s1.md");
        assert_eq!(fs::read_to_string(&s1).unwrap(), canonical, "确定性字节");
        // 编号递增；type/status 缺省空串、mounts 缺省空列表。
        let r = post(&state, "/api/spec/create", json!({ "project": key, "title": "台账排序" }));
        assert_eq!(r.body["id"], "s2");
        // 列表读侧与写侧一致；type / feature 过滤。
        let r = get(&state, &specs_target(&key, ""));
        assert_eq!(r.body["total"], 2);
        assert_eq!(r.body["specs"][0]["id"], "s1");
        assert_eq!(r.body["specs"][0]["mounts"], json!(["feature:F2", "dir:ops"]));
        assert_eq!(r.body["specs"][1]["type"], "", "缺省空串");
        let r = get(&state, &specs_target(&key, "&type=%E9%9C%80%E6%B1%82"));
        assert_eq!(r.body["total"], 1);
        assert_eq!(r.body["specs"][0]["id"], "s1");
        let r = get(&state, &specs_target(&key, "&feature=F2"));
        assert_eq!(r.body["total"], 1, "feature 过滤命中 feature: 前缀");
        let r = get(&state, &specs_target(&key, "&feature=F1"));
        assert_eq!(r.body["total"], 0);
        // 事件：spec 事件（refs.spec）。
        let ev = get(&state, &events_target(&key, ""));
        let last = ev.body["events"].as_array().unwrap().last().unwrap();
        assert_eq!(last["kind"], "spec");
        assert_eq!(last["refs"]["spec"], "s2");

        // update：手编未知字段/注释/正文逐字节保留 + 写前快照入史（specs 有历史）。
        fs::write(&s1, concat!(
            "---\n",
            "id: s1\n",
            "title: 手编需求          # 行尾注释\n",
            "type: 需求\n",
            "status: 草稿\n",
            "mounts: []\n",
            "# 整行注释不许丢\n",
            "user-field: keepme\n",
            "---\n",
            "正文不动\n",
        )).unwrap();
        let before = snapshot(proj.path());
        let r = post(&state, "/api/spec/update", json!({}));
        assert_eq!(error_code(&r), "bad_param", "缺 id");
        let r = post(&state, "/api/spec/update", json!({ "project": key, "id": "s1" }));
        assert_eq!(error_code(&r), "bad_param", "无可更新字段");
        let r = post(&state, "/api/spec/update", json!({ "project": key, "id": "s1", "mounts": ["bogus"] }));
        assert_eq!(error_code(&r), "bad_param");
        assert_eq!(snapshot(proj.path()), before, "校验失败零写入零入史");
        let r = post(&state, "/api/spec/update", json!({
            "project": key, "id": "s1", "status": "评审中", "mounts": ["feature:F1"],
        }));
        assert_eq!(r.body, json!({ "ok": true }));
        let text = fs::read_to_string(&s1).unwrap();
        assert!(text.contains("status: 评审中\n"), "{text}");
        assert!(text.contains("mounts: [feature:F1]\n"));
        assert!(text.contains("title: 手编需求          # 行尾注释\n"), "行尾注释保留");
        assert!(text.contains("# 整行注释不许丢\n") && text.contains("user-field: keepme\n"), "注释与未知字段保留");
        assert!(text.ends_with("---\n正文不动\n"), "正文保留");
        // 写前快照批次（spec/update op）。
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        let batches = r.body["batches"].as_array().unwrap();
        assert!(batches.iter().any(|b| b["op"] == "spec/update"), "{:?}", batches);

        // 点名不存在 → spec_not_found；只读项目 update/delete 同码且不建骨架。
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let ro_before = snapshot(ro.path());
        let r = get(&state, &specs_target(&ro_key, ""));
        assert_eq!(r.body, json!({ "specs": [], "total": 0 }), "只读项目空表");
        let r = post(&state, "/api/spec/update", json!({ "project": ro_key, "id": "s1", "status": "x" }));
        assert_eq!((r.status, error_code(&r)), (404, "spec_not_found"));
        let r = post(&state, "/api/spec/delete", json!({ "project": ro_key, "id": "s1" }));
        assert_eq!((r.status, error_code(&r)), (404, "spec_not_found"));
        assert_eq!(snapshot(ro.path()), ro_before, "只读项目零写入");
        assert!(!ro.path().join(".archmap").exists(), "不建骨架");
        let r = post(&state, "/api/spec/update", json!({ "project": key, "id": "sX", "status": "x" }));
        assert_eq!((r.status, error_code(&r)), (404, "spec_not_found"));
        let r = post(&state, "/api/spec/delete", json!({ "project": key, "id": "sX" }));
        assert_eq!((r.status, error_code(&r)), (404, "spec_not_found"));

        // delete：文件消失 + 删除事件 + 快照 op spec/delete；复删同码。
        let r = post(&state, "/api/spec/delete", json!({ "project": key, "id": "s2" }));
        assert_eq!(r.body, json!({ "ok": true }));
        assert!(!am.join("specs").join("s2.md").exists());
        let ev = get(&state, &events_target(&key, ""));
        let last = ev.body["events"].as_array().unwrap().last().unwrap();
        assert_eq!(last["kind"], "spec");
        assert!(last["sum"].as_str().unwrap().contains("删除需求"));
        let r = post(&state, "/api/spec/delete", json!({ "project": key, "id": "s2" }));
        assert_eq!((r.status, error_code(&r)), (404, "spec_not_found"));

        // create 非法 payload 零写入：title 空 / mounts 非法 / body 超限。
        let before = snapshot(proj.path());
        assert_eq!(error_code(&post(&state, "/api/spec/create", json!({ "project": key, "title": "  " }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/spec/create", json!({ "project": key, "title": "x", "mounts": ["bogus"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/spec/create", json!({ "project": key, "title": "x", "body": "x".repeat(256 * 1024 + 1) }))), "bad_param");
        assert_eq!(error_code(&route(&state, "POST", "/api/spec/create", b"")), "bad_json");
        assert_eq!(error_code(&route(&state, "GET", "/api/spec/create", b"")), "method_not_allowed");
        assert_eq!(error_code(&post(&state, "/api/spec/create", json!({ "project": "D:/nope", "title": "x" }))), "project_not_open");
        assert_eq!(error_code(&get(&state, "/api/specs")), "bad_param", "缺 project");
        assert_eq!(snapshot(proj.path()), before, "非法 payload 全家福零写入");

        // 损坏显式暴露：specs 库单文件 frontmatter 损坏 → GET protocol_error。
        fs::write(am.join("specs").join("s3.md"), "---\nid: s3\n没有闭合\n").unwrap();
        let r = get(&state, &specs_target(&key, ""));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        // 删掉坏文件恢复；编号规则 = 现有 s<数字> 最大 + 1。
        fs::remove_file(am.join("specs").join("s3.md")).unwrap();
        let r = post(&state, "/api/spec/create", json!({ "project": key, "title": "新需求" }));
        assert_eq!(r.body["id"], "s2", "编号 = 现存 s<数字> 最大 + 1（与 task/pit 同口径：盘上删了 s2 则从 s2 起）");
    }

    #[test]
    fn inbox_submit_stores_candidates_guards_and_dismiss_interplay() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let inbox_path = proj.path().join(".archmap").join("inbox.json");

        // GET 空态带 submitted 计数（加字段不改名：旧字段原样）。
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["submitted"], json!([]));
        assert_eq!(r.body["count"]["submitted"], 0);

        // submit：spec 候选（起草四件 payload 引擎不解释）→ id spec:1 + inbox 事件。
        let payload = json!({
            "questions": ["范围含不含移动端？"],
            "spec_md": "# 需求稿",
            "acceptance": [{ "text": "…", "check": "cargo test" }],
            "tasks": [{ "title": "…" }]
        });
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "spec", "title": "  需求进站自动化 ",
            "payload": payload, "by": "鲸α",
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["id"], "spec:1");
        assert_eq!(r.body["submitted"].as_array().unwrap().len(), 1);
        // 第二条 harvest 候选：by 缺省「agent」；各类编号独立。
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "harvest", "title": "会话采收",
            "payload": { "items": [{ "kind": "pit", "title": "…" }] },
        }));
        assert_eq!(r.body["id"], "harvest:1");
        assert_eq!(r.body["submitted"][1]["by"], "agent", "by 缺省落「agent」");
        // inbox.json 落 candidates 键（payload/by/at 原样）。
        let text = fs::read_to_string(&inbox_path).unwrap();
        assert!(text.contains("\"candidates\"") && text.contains("spec_md"), "{text}");
        // GET 透出 submitted；count.submitted 计数。
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["submitted"].as_array().unwrap().len(), 2);
        assert_eq!(r.body["count"]["submitted"], 2);
        assert_eq!(r.body["submitted"][0]["payload"]["questions"][0], "范围含不含移动端？");

        // 事件：inbox kind（复用，不新增第 15 个），refs.candidate/kind/by，actor=提交方。
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        let sub_ev = events.iter().rev().find(|e| e["sum"].as_str().unwrap_or("").contains("收到")).unwrap();
        assert_eq!(sub_ev["kind"], "inbox");
        assert_eq!(sub_ev["actor"], "agent");
        assert_eq!(sub_ev["refs"]["candidate"], "harvest:1");
        assert_eq!(sub_ev["refs"]["kind"], "harvest");

        // 忽略联动：dismiss spec:1 → GET 的 submitted 剔除它（记录留在已忽略列表）。
        post(&state, "/api/inbox/dismiss", json!({ "project": key, "id": "spec:1", "title": "需求进站自动化" }));
        let r = get(&state, &inbox_target(&key));
        let subs = r.body["submitted"].as_array().unwrap();
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0]["id"], "harvest:1");
        assert_eq!(r.body["dismissed"].as_array().unwrap().len(), 1);

        // 编号单调递增：再来一条 spec → spec:2（不因被忽略而复活编号）。
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "spec", "title": "第二条", "payload": {},
        }));
        assert_eq!(r.body["id"], "spec:2");

        // bad_param 全家福 + 零写入零入史。
        let before = snapshot(proj.path());
        let ev_total = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "kind": "spec", "title": "x", "payload": {} }))), "bad_param", "缺 project");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "title": "x", "payload": {} }))), "bad_param", "缺 kind");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "bogus", "title": "x", "payload": {} }))), "bad_param", "kind 不在两类内");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "payload": {} }))), "bad_param", "缺 title");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "  ", "payload": {} }))), "bad_param", "title 空白");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "x" }))), "bad_param", "缺 payload");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "x", "payload": [1] }))), "bad_param", "payload 非对象");
        assert_eq!(error_code(&route(&state, "GET", "/api/inbox/submit", b"")), "method_not_allowed");
        assert_eq!(error_code(&post(&state, "/api/inbox/submit", json!({ "project": "D:/nope", "kind": "spec", "title": "x", "payload": {} }))), "project_not_open");
        assert_eq!(snapshot(proj.path()), before, "bad_param 全家福零写入");
        assert_eq!(get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap(), ev_total, "失败零入史");

        // 只读会话首个 submit 惰性建骨架（与 dismiss 同款先例）。
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/inbox/submit", json!({
            "project": ro_key, "kind": "spec", "title": "只读会话首写", "payload": {},
        }));
        assert_eq!(r.body["initialized"], true, "{}", r.body);
        assert!(ro.path().join(".archmap").join("inbox.json").is_file());

        // 0.2.0 旧 inbox.json（仅 dismissed，无 candidates 键）零迁移可读。
        let old = proj.path().join(".archmap");
        fs::write(&inbox_path, "{\n  \"version\": 0,\n  \"dismissed\": [\n    {\n      \"id\": \"cluster:lib\",\n      \"type\": \"cluster\",\n      \"title\": \"旧忽略\",\n      \"at\": \"2026-11-14T08:00:00Z\"\n    }\n  ]\n}\n").unwrap();
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["submitted"], json!([]), "旧文件无 candidates 键按空表兜底");
        assert_eq!(r.body["dismissed"].as_array().unwrap().len(), 1);

        // 候选条目损坏读取显式 protocol_error（不静默吞）。
        fs::write(&inbox_path, "{\"version\":0,\"dismissed\":[],\"candidates\":[{\"id\":\"x:1\",\"type\":\"bogus\",\"title\":\"t\",\"payload\":{},\"by\":\"a\",\"at\":\"t1\"}]}").unwrap();
        let r = get(&state, &inbox_target(&key));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        let r = post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "x", "payload": {} }));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"), "损坏文件上 submit 拒读零写入");
        let _ = old;
    }

    /// 0.2.0 P5（画布批注）：kind 白名单增 `canvas-note`（只加不改名）——意图包 payload 引擎
    /// 不解释内部键（与 spec/harvest 同口径），id 按类独立编号，事件 sum 白话「收到画布意图
    /// 候选」，refs 对象引用原样暂存原样透出（供 agent 起草时定位）。
    #[test]
    fn inbox_submit_canvas_note_kind_whitelisted_and_sum_label() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let payload = json!({
            "notes": [
                { "text": "这几个文件拆成两个功能", "refs": ["feature:F1", "file:lib/a.mjs"] },
                { "text": "这里加导出", "refs": ["task:t3"] }
            ]
        });
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "canvas-note", "title": "画布批注 2 条", "payload": payload, "by": "你",
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["id"], "canvas-note:1", "canvas-note 按类独立编号");
        let saved = &r.body["submitted"][0]["payload"]["notes"];
        assert_eq!(saved[0]["refs"][0], "feature:F1", "refs 对象引用原样暂存");
        assert_eq!(saved[1]["text"], "这里加导出");
        // 事件：复用 inbox kind（不新增事件种类），sum 白话「收到画布意图候选」，actor=提交方。
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        let sub_ev = events.iter().rev().find(|e| e["kind"] == "inbox").unwrap();
        assert_eq!(sub_ev["sum"], "收到画布意图候选「画布批注 2 条」");
        assert_eq!(sub_ev["actor"], "你");
        assert_eq!(sub_ev["refs"]["candidate"], "canvas-note:1");
        assert_eq!(sub_ev["refs"]["kind"], "canvas-note");
        // 第二条同类独立递增；spec 编号不受影响。
        let r2 = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "canvas-note", "title": "画布批注 1 条",
            "payload": { "notes": [{ "text": "补一句", "refs": [] }] },
        }));
        assert_eq!(r2.body["id"], "canvas-note:2");
        let r3 = post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "s", "payload": {} }));
        assert_eq!(r3.body["id"], "spec:1", "各类编号独立（canvas-note 不占 spec 号段）");
        // 读取面：白名单外照旧拒读（bogus 反例口径不变），canvas-note 候选可读。
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["submitted"].as_array().unwrap().len(), 3);
        assert_eq!(r.body["count"]["submitted"], 3);
        let _ = proj;
    }

    /// 0.2.0 P8（第二意见）：kind 白名单增 `review`（只加不改名）——模型复核参考包 payload
    /// 引擎不解释内部键（与 spec/harvest/canvas-note 同口径），id 按类独立编号，事件 sum
    /// 白话「收到模型复核参考候选」，notice 标注与三段意见原样暂存原样透出。
    #[test]
    fn inbox_submit_review_kind_whitelisted_and_sum_label() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let payload = json!({
            "notice": "模型复核参考·不是验收依据",
            "task": "t5",
            "taskTitle": "采集器并发重构",
            "opinion": { "agree": "同意段", "concerns": "顾虑段", "suggestions": "建议段" },
            "meta": { "via": "config", "model": "duty-m" }
        });
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "review", "title": "第二意见：采集器并发重构",
            "payload": payload, "by": "模型复核",
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["id"], "review:1", "review 按类独立编号");
        let saved = &r.body["submitted"][0]["payload"];
        assert_eq!(saved["notice"], "模型复核参考·不是验收依据", "标注原样暂存");
        assert_eq!(saved["opinion"]["agree"], "同意段");
        assert_eq!(saved["opinion"]["concerns"], "顾虑段");
        assert_eq!(saved["opinion"]["suggestions"], "建议段");
        // 事件：复用 inbox kind（不新增事件种类），sum 白话「收到模型复核参考候选」，actor=提交方。
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        let sub_ev = events.iter().rev().find(|e| e["kind"] == "inbox").unwrap();
        assert_eq!(sub_ev["sum"], "收到模型复核参考候选「第二意见：采集器并发重构」");
        assert_eq!(sub_ev["actor"], "模型复核");
        assert_eq!(sub_ev["refs"]["candidate"], "review:1");
        assert_eq!(sub_ev["refs"]["kind"], "review");
        // 第二条同类独立递增；spec 编号不受影响（各类号段独立）。
        let r2 = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "review", "title": "又一份",
            "payload": { "opinion": {} },
        }));
        assert_eq!(r2.body["id"], "review:2");
        assert_eq!(r2.body["submitted"][1]["by"], "agent", "by 缺省落「agent」同款纪律");
        let r3 = post(&state, "/api/inbox/submit", json!({ "project": key, "kind": "spec", "title": "s", "payload": {} }));
        assert_eq!(r3.body["id"], "spec:1", "各类编号独立（review 不占 spec 号段）");
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["submitted"].as_array().unwrap().len(), 3);
        let _ = proj;
    }

    #[test]
    fn task_workorder_aggregates_docs_pits_and_check_baseline() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let am = proj.path().join(".archmap");
        // F1 配体检命令（git 直接是 exe，退出码确定）；docs 目录一篇健在一篇失联。
        fs::create_dir_all(proj.path().join("docs")).unwrap();
        fs::write(proj.path().join("docs").join("ok.md"), "---\ntitle: 相关文档\n---\n").unwrap();
        post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "check": "git --version",
        }));
        // 坑四只：feature 命中 / dir 前缀命中 / file 不命中 / 已修不进。
        post(&state, "/api/pit/create", json!({
            "project": key, "title": "坑一（feature 命中）", "mounts": ["feature:F1"],
            "why": "w", "how": "h",
        }));
        post(&state, "/api/pit/create", json!({
            "project": key, "title": "坑二（dir 命中）", "mounts": ["dir:lib"], "why": "w", "how": "h",
        }));
        post(&state, "/api/pit/create", json!({
            "project": key, "title": "坑三（不相关文件）", "mounts": ["file:lib/zz.mjs"], "why": "w", "how": "h",
        }));
        post(&state, "/api/pit/create", json!({
            "project": key, "title": "坑四（已修不进）", "state": "已修", "mounts": ["feature:F1"],
            "why": "w", "how": "h",
        }));
        // 任务：planned=[F1]、actual=[]、docs 一健在一失联、files 命中坑二。
        post(&state, "/api/task/create", json!({
            "project": key, "title": "改采集", "planned": ["F1"],
            "docs": ["docs/ok.md", "docs/gone.md"], "files": ["lib/a.mjs"],
        }));

        // 缺参 / 未 open / 不存在的任务 / 只读项目（不建骨架）。
        assert_eq!(error_code(&get(&state, "/api/task/workorder")), "bad_param", "缺 project");
        assert_eq!(error_code(&get(&state, &format!("/api/task/workorder?project={}", enc(&key)))), "bad_param", "缺 id");
        assert_eq!(error_code(&get(&state, &workorder_target("D:/nope", "t1"))), "project_not_open");
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let ro_before = snapshot(ro.path());
        let r = get(&state, &workorder_target(&ro_key, "t1"));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"), "只读项目任务必然不存在");
        assert_eq!(snapshot(ro.path()), ro_before, "只读零写入");
        assert!(!ro.path().join(".archmap").exists(), "不建骨架");
        let r = get(&state, &workorder_target(&key, "tX"));
        assert_eq!((r.status, error_code(&r)), (404, "task_not_found"));

        // 现算聚合：两次连续 GET 逐字节一致（现算确定性，零落盘零漂移）。
        let r1 = get(&state, &workorder_target(&key, "t1"));
        let r2 = get(&state, &workorder_target(&key, "t1"));
        assert_eq!(r1.status, 200, "{}", r1.body);
        assert_eq!(r1.body, r2.body, "现算确定性：两次 GET 一致");
        let body = &r1.body;
        assert_eq!(body["task"]["id"], "t1", "工单文件即接口：任务全文内嵌");
        assert_eq!(body["task"]["covers"], Value::Null, "未声明 covers 不透出该键");
        // 相关文档：exists 失联如实标注。
        let docs = body["docs"].as_array().unwrap();
        assert_eq!(docs.len(), 2);
        assert_eq!((docs[0]["path"].as_str().unwrap(), docs[0]["exists"].as_bool().unwrap()), ("docs/ok.md", true));
        assert_eq!((docs[1]["path"].as_str().unwrap(), docs[1]["exists"].as_bool().unwrap()), ("docs/gone.md", false));
        // 路上的坑：只列未修且命中的（坑一 + 坑二），按字典序。
        let pits = body["pits"].as_array().unwrap();
        let pit_ids: Vec<&str> = pits.iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert_eq!(pit_ids, vec!["p1", "p2"], "{pit_ids:?}");
        // 体检基线：F1 有命令 → 命令 + 健康态（零记录 = stale）+ changed 清单；F2 无命令不列。
        let checks = body["checks"].as_array().unwrap();
        assert_eq!(checks.len(), 1, "{}", body["checks"]);
        assert_eq!(checks[0]["feature"], "F1");
        assert_eq!(checks[0]["check"], "git --version");
        assert_eq!(checks[0]["state"], "stale");
        assert_eq!(checks[0]["last_ok"], Value::Null);
        // 零落盘：workorder 不写任何协议文件（快照前后一致，不含 events）。
        let events_before = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        let _ = get(&state, &workorder_target(&key, "t1"));
        assert_eq!(get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap(), events_before, "只读零事件");
        let _ = am;
    }

    // ---- M2（第 3 轮）：坑库端点（契约 §pit）----

    fn pits_target(project: &str, extra: &str) -> String {
        format!("/api/pits?project={}{extra}", enc(project))
    }

    #[test]
    fn pit_create_full_flow_deterministic_bytes_and_event() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);

        // 空列表起步。
        let r = get(&state, &pits_target(&key, ""));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "pits": [], "total": 0 }));

        // create：字段 trim、三态白名单、挂载 key 三形态、缺省兜底（state/life/verify/src/why/how/vcmd 省略）。
        let r = post(&state, "/api/pit/create", json!({
            "project": key, "title": "  热重载建假家 ", "state": "已绕过",
            "mounts": ["feature:F2", "dir:lib", "feature:F2"],
            "src": "  会话「坑=」标记 ", "verify": 2, "life": "已确认",
            "why": "热重载会另建一份假 profile", "how": "junction 一律锚定真实 profile 目录",
        }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body, json!({ "id": "p1", "initialized": false }));
        let canonical = concat!(
            "---\n",
            "id: p1\n",
            "title: 热重载建假家\n",
            "state: 已绕过\n",
            "mounts: [feature:F2, dir:lib]\n",
            "src: 会话「坑=」标记\n",
            "verify: 2\n",
            "life: 已确认\n",
            "why: 热重载会另建一份假 profile\n",
            "how: junction 一律锚定真实 profile 目录\n",
            "vcmd: null\n",
            "---\n",
        );
        let p1_path = proj.path().join(".archmap").join("pits").join("p1.md");
        assert_eq!(fs::read_to_string(&p1_path).unwrap(), canonical, "确定性字节");

        // 第二个坑 id 递增；file: 挂载与 vcmd 命令逐字段落盘。
        let r = post(&state, "/api/pit/create", json!({
            "project": key, "title": "pnpm 拒收盘符", "state": "已修",
            "mounts": ["file:lib/a.mjs", "dir:"], "src": "git 记录 · rename 提交",
            "verify": 3, "life": "已强制",
            "why": "pnpm 不接受带盘符的 link: 路径", "how": "link: 一律写相对路径",
            "vcmd": "! grep -nE 'link:[A-Za-z]:/' package.json", "body": "## 证据\n\nCI 拦截。",
        }));
        assert_eq!(r.body["id"], "p2", "{}", r.body);
        let p2 = fs::read_to_string(proj.path().join(".archmap").join("pits").join("p2.md")).unwrap();
        assert!(p2.contains("mounts: [file:lib/a.mjs, \"dir:\"]\n"), "{p2}");
        assert!(p2.contains("vcmd: \"! grep -nE 'link:[A-Za-z]:/' package.json\"\n"));
        assert!(p2.ends_with("---\n## 证据\n\nCI 拦截。\n"));

        // 列表读侧与写侧一致（serde 序列化字段名 = 协议字段名；vcmd null 读回 null）。
        let r = get(&state, &pits_target(&key, ""));
        assert_eq!(r.body["total"], 2);
        assert_eq!(r.body["pits"][0]["id"], "p1");
        assert_eq!(r.body["pits"][0]["state"], "已绕过");
        assert_eq!(r.body["pits"][0]["mounts"], json!(["feature:F2", "dir:lib"]));
        assert_eq!(r.body["pits"][0]["verify"], 2);
        assert_eq!(r.body["pits"][0]["vcmd"], Value::Null);
        assert_eq!(r.body["pits"][1]["life"], "已强制");

        // 过滤：state 白名单值命中；非法值 bad_param。
        let fixed = enc("已修");
        let r = get(&state, &pits_target(&key, &format!("&state={fixed}")));
        assert_eq!(r.body["total"], 1, "{}", r.body);
        assert_eq!(r.body["pits"][0]["id"], "p2");
        assert_eq!(error_code(&get(&state, &pits_target(&key, "&state=bogus"))), "bad_param");

        // 事件：两次 create 各一条 pit 事件（refs.pit = id）。
        let ev = get(&state, &events_target(&key, ""));
        let kinds: Vec<&str> = ev.body["events"].as_array().unwrap()
            .iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["feature", "feature", "pit", "pit"]);
        assert_eq!(ev.body["events"][2]["refs"]["pit"], "p1");
        assert!(ev.body["events"][2]["sum"].as_str().unwrap().contains("热重载建假家"));
    }

    #[test]
    fn pit_update_preserves_unknown_fields_and_delete_round_trip() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);
        let p1 = proj.path().join(".archmap").join("pits").join("p1.md");
        // 手编坑：行尾注释、整行注释、未知字段、正文。
        fs::write(&p1, concat!(
            "---\n",
            "id: p1\n",
            "title: 手编坑          # 行尾注释\n",
            "state: 未修          # 未修|已绕过|已修\n",
            "mounts: [dir:lib]\n",
            "src: git 记录\n",
            "verify: 1\n",
            "life: 试用\n",
            "why: 旧现象\n",
            "how: 旧方案\n",
            "vcmd: null\n",
            "# 整行注释不许丢\n",
            "user-field: keepme\n",
            "---\n",
            "正文第一行\n\n正文第二行\n",
        )).unwrap();

        // update：三态快捷改 + 换挂载 + 升可信度；不给 body 不动正文；行尾注释保留。
        let r = post(&state, "/api/pit/update", json!({
            "project": key, "id": "p1", "state": "已绕过", "how": "新方案",
            "mounts": ["dir:lib", "feature:F1"], "verify": 2, "life": "已确认",
        }));
        assert_eq!(r.body, json!({ "ok": true }));
        let text = fs::read_to_string(&p1).unwrap();
        assert!(text.contains("state: 已绕过          # 未修|已绕过|已修\n"), "{text}");
        assert!(text.contains("how: 新方案\n"));
        assert!(text.contains("mounts: [dir:lib, feature:F1]\n"));
        assert!(text.contains("verify: 2\n"));
        assert!(text.contains("life: 已确认\n"));
        assert!(text.contains("title: 手编坑          # 行尾注释\n"), "行尾注释保留");
        assert!(text.contains("# 整行注释不许丢\n"), "整行注释保留");
        assert!(text.contains("user-field: keepme\n"), "未知字段保留");
        assert!(text.ends_with("---\n正文第一行\n\n正文第二行\n"), "正文保留");

        // vcmd：字符串设置 → null 清除（三态）。
        post(&state, "/api/pit/update", json!({ "project": key, "id": "p1", "vcmd": "npm test" }));
        assert!(fs::read_to_string(&p1).unwrap().contains("vcmd: npm test\n"));
        post(&state, "/api/pit/update", json!({ "project": key, "id": "p1", "vcmd": null }));
        assert!(fs::read_to_string(&p1).unwrap().contains("vcmd: null\n"));

        // body 给字符串才替换正文。
        post(&state, "/api/pit/update", json!({ "project": key, "id": "p1", "body": "新正文" }));
        assert!(fs::read_to_string(&p1).unwrap().ends_with("---\n新正文\n"));

        // 删除：文件消失 + 删除事件；再删同一个 id → 404 pit_not_found。
        let ev_before = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        let r = post(&state, "/api/pit/delete", json!({ "project": key, "id": "p1" }));
        assert_eq!(r.body, json!({ "ok": true }));
        assert!(!p1.exists());
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"].as_u64().unwrap(), ev_before + 1);
        let last = ev.body["events"].as_array().unwrap().last().unwrap();
        assert_eq!(last["kind"], "pit");
        assert!(last["sum"].as_str().unwrap().contains("删除坑"));
        let r = post(&state, "/api/pit/delete", json!({ "project": key, "id": "p1" }));
        assert_eq!((r.status, error_code(&r)), (404, "pit_not_found"));
        // 删除后编号规则 = 现有 p<数字> 最大 + 1（盘上无坑时从 p1 起）。
        let r = post(&state, "/api/pit/create", json!({ "project": key, "title": "新坑" }));
        assert_eq!(r.body["id"], "p1");
    }

    #[test]
    fn pit_errors_and_zero_writes() {
        let (_home, state) = new_state();
        let (key, _proj) = project_with_features(&state);
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();

        // bad_json / bad_param 全家福（含挂载 key 三形态外的值）。
        assert_eq!(error_code(&route(&state, "POST", "/api/pit/create", b"")), "bad_json");
        assert_eq!(error_code(&route(&state, "POST", "/api/pit/create", b"{oops")), "bad_json");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({}))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "  " }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "state": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "life": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "mounts": ["F6"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "mounts": ["module:lib"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "mounts": ["file:"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "mounts": ["feature:"] }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": key, "title": "x", "mounts": ["dir:../up"] }))), "bad_param");
        // 未 open 项目 → project_not_open。
        assert_eq!(error_code(&post(&state, "/api/pit/create", json!({ "project": "D:/nope", "title": "x" }))), "project_not_open");
        // 列表端点缺参（过滤值校验先于会话查找，与 tasks 同序）。
        assert_eq!(error_code(&get(&state, "/api/pits")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/pits?project=x&state=bogus")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/pits?project=x")), "project_not_open");

        // 无可更新字段。
        let r = post(&state, "/api/pit/update", json!({ "project": key, "id": "p1" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));

        // 只读会话：列表恒空、update/delete pit_not_found 且不建骨架。
        let before = snapshot(ro.path());
        let r = get(&state, &pits_target(&ro_key, ""));
        assert_eq!(r.body, json!({ "pits": [], "total": 0 }));
        let r = post(&state, "/api/pit/update", json!({ "project": ro_key, "id": "p1", "state": "已修" }));
        assert_eq!((r.status, error_code(&r)), (404, "pit_not_found"));
        let r = post(&state, "/api/pit/delete", json!({ "project": ro_key, "id": "p1" }));
        assert_eq!((r.status, error_code(&r)), (404, "pit_not_found"));
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入");
    }

    // ---- M2（第 3 轮）：记忆（两层 memory/*.md + memory.json 开关）----

    fn memory_target(project: &str, extra: &str) -> String {
        format!("/api/memory?project={}{extra}", enc(project))
    }

    #[test]
    fn memory_endpoints_two_layers_write_and_forgive_rollback() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = o.body["project"].as_str().unwrap().to_string();
        let init = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        assert_eq!(init.status, 200);
        let am = proj.path().join(".archmap");
        let mdir = am.join("memory");

        // ---- 列表空态 + 缺参 + 未 open ----
        let r = get(&state, &memory_target(&key, ""));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["project"], json!([]));
        assert_eq!(r.body["personal"], json!([]));
        assert_eq!(r.body["prefs"], json!({ "learn_paused": false, "inject_paused": false }));
        assert_eq!(r.body["total"], 0);
        assert_eq!(error_code(&get(&state, "/api/memory")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/memory?project=x")), "project_not_open");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": "D:/nope", "title": "x" }))), "project_not_open");

        // ---- create：确定性字节 + 缺省兜底 + 事件 ----
        let before = snapshot(proj.path());
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "  " }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "kind": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "life": "bogus" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "auth": "机器人" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "inj": "永不" }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "ver": 0 }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/memory/create", json!({ "project": key, "title": "x", "scope": "personal" }))), "bad_param");
        assert_eq!(snapshot(proj.path()), before, "非法 payload 零写入");
        let r = post(&state, "/api/memory/create", json!({
            "project": key, "title": "  改 ops/ 前先跑体检  ", "kind": "项目策略", "sub": "流程",
            "why": "夜班链路脆弱", "how": "ops/ 下文件改动前执行 dry-run",
            "life": "试用", "auth": "用户", "inj": "按需",
            "mounts": ["feature:F1", "feature:F1"], "src": "会话观察 11-06", "verify": 2 }));
        assert_eq!(r.body, json!({ "id": "m1", "initialized": false }), "{}", r.body);
        let canonical = concat!(
            "---\nid: m1\ntitle: 改 ops/ 前先跑体检\nkind: 项目策略\nsub: 流程\nwhy: 夜班链路脆弱\n",
            "how: ops/ 下文件改动前执行 dry-run\nlife: 试用\nauth: 用户\ninj: 按需\n",
            "mounts: [feature:F1]\nsrc: 会话观察 11-06\nverify: 2\nvcmd: null\nver: 1\nprev: null\nwas: null\n---\n"
        );
        assert_eq!(fs::read_to_string(mdir.join("m1.md")).unwrap(), canonical);
        // 第二条：vcmd / prev 落值，id 单调递增。
        let r = post(&state, "/api/memory/create", json!({
            "project": key, "title": "发布前先看断言基线", "body": "证据：门禁输出。",
            "vcmd": "python -X utf8 tools/contract.py", "prev": "m0" }));
        assert_eq!(r.body["id"], "m2", "{}", r.body);
        let m2 = fs::read_to_string(mdir.join("m2.md")).unwrap();
        assert!(m2.contains("vcmd: python -X utf8 tools/contract.py\n"), "{m2}");
        assert!(m2.contains("prev: m0\n"), "{m2}");
        assert!(m2.ends_with("---\n证据：门禁输出。\n"), "{m2}");
        // kind 缺省兜底 = 项目策略；inj/auth/life 同款缺省。
        let r = post(&state, "/api/memory/create", json!({ "project": key, "title": "缺省兜底条" }));
        assert_eq!(r.body["id"], "m3");
        let m3 = fs::read_to_string(mdir.join("m3.md")).unwrap();
        assert!(m3.contains("kind: 项目策略\n") && m3.contains("life: 试用\n")
            && m3.contains("auth: 用户\n") && m3.contains("inj: 按需\n"), "{m3}");
        // 事件：kind=memory、refs.memory。
        let ev = get(&state, &events_target(&key, ""));
        let mem_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "memory").collect();
        assert_eq!(mem_events.len(), 3);
        assert_eq!(mem_events[0]["refs"]["memory"], "m1");
        assert!(mem_events[0]["sum"].as_str().unwrap().contains("记录项目知识"));

        // ---- 手编文件：缺字段兜底 + 未知字段保留（读取容忍）----
        fs::write(mdir.join("m9.md"), "---\nid: m9\ntitle: 手编记忆          # 行尾注释\nkind: 经历\nmounts: [F6]\nuser-field: keepme\n---\n手编正文\n").unwrap();
        let r = get(&state, &memory_target(&key, ""));
        assert_eq!(r.body["project"].as_array().unwrap().len(), 4);
        let hand = r.body["project"].as_array().unwrap().iter().find(|m| m["id"] == "m9").unwrap();
        assert_eq!(hand["life"], "试用");
        assert_eq!(hand["inj"], "按需");
        assert_eq!(hand["mounts"], json!(["F6"]), "裸功能 id 原样返回");

        // ---- update：ver 递增 + 遗忘/回滚软删语义 + 手编文件保留 ----
        let _m9_before = fs::read_to_string(mdir.join("m9.md")).unwrap();
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "life": "bogus" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        // 纠正内容：ver 1 → 2；未知字段/行尾注释/正文逐字节保留。
        let r = post(&state, "/api/memory/update", json!({
            "project": key, "id": "m9", "how": "新做法", "life": "已确认" }));
        assert_eq!(r.body, json!({ "ok": true }), "{}", r.body);
        let m9 = fs::read_to_string(mdir.join("m9.md")).unwrap();
        assert!(m9.contains("how: 新做法\n"), "{m9}");
        assert!(m9.contains("life: 已确认\n"), "{m9}");
        assert!(m9.contains("ver: 2\n"), "{m9}");
        assert!(m9.contains("title: 手编记忆          # 行尾注释\n"), "{m9}");
        assert!(m9.contains("user-field: keepme\n"), "{m9}");
        assert!(m9.ends_with("---\n手编正文\n"), "{m9}");
        // 只改状态（life）：ver 不动（保持 2）。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "life": "已强制" }));
        assert_eq!(r.status, 200);
        assert!(fs::read_to_string(mdir.join("m9.md")).unwrap().contains("ver: 2\n"));
        // 遗忘：life → 已作废，was 记下遗忘前的值（软删，文件仍在）。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "life": "已作废" }));
        assert_eq!(r.status, 200, "{}", r.body);
        let m9 = fs::read_to_string(mdir.join("m9.md")).unwrap();
        assert!(m9.contains("life: 已作废\n") && m9.contains("was: 已强制\n"), "{m9}");
        assert!(mdir.join("m9.md").is_file(), "遗忘是软删：文件保留");
        // 重复遗忘（已是已作废）：was 不被覆盖。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "life": "已作废" }));
        assert_eq!(r.status, 200);
        assert!(fs::read_to_string(mdir.join("m9.md")).unwrap().contains("was: 已强制\n"));
        // 回滚：恢复 life → was 清除（落 null）。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "life": "试用" }));
        assert_eq!(r.status, 200);
        let m9 = fs::read_to_string(mdir.join("m9.md")).unwrap();
        assert!(m9.contains("life: 试用\n") && m9.contains("was: null\n"), "{m9}");
        // vcmd / prev 三态。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "vcmd": "npm test" }));
        assert_eq!(r.status, 200);
        assert!(fs::read_to_string(mdir.join("m9.md")).unwrap().contains("vcmd: npm test\n"));
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m9", "vcmd": null }));
        assert_eq!(r.status, 200);
        assert!(fs::read_to_string(mdir.join("m9.md")).unwrap().contains("vcmd: null\n"));
        let ev = get(&state, &events_target(&key, ""));
        let mem_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "memory" && e["refs"]["memory"] == "m9").collect();
        assert!(mem_events.iter().any(|e| e["sum"].as_str().unwrap().contains("遗忘")), "{mem_events:?}");

        // ---- 个人记忆层（scope=personal）：读列 + 纠正 + 遗忘（写引擎个人记忆目录）----
        let user_dir = state.user_memory.clone();
        fs::create_dir_all(&user_dir).unwrap();
        fs::write(user_dir.join("profile.md"), "---\nid: m1\ntitle: 中文沟通；主力环境 Windows + Git Bash\nkind: 画像\nlife: 已确认\nauth: 用户\n---\n").unwrap();
        let r = get(&state, &memory_target(&key, ""));
        assert_eq!(r.body["personal"].as_array().unwrap().len(), 1);
        assert_eq!(r.body["personal"][0]["title"], "中文沟通；主力环境 Windows + Git Bash");
        assert_eq!(r.body["personal"][0]["kind"], "画像");
        // 个人层纠正（写个人目录；项目仓协议数据零变化，只在当前项目事件流追加一条审计）。
        let mem_before = snapshot(&mdir);
        let events_before = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        let r = post(&state, "/api/memory/update", json!({
            "project": key, "id": "m1", "scope": "personal", "why": "决定命令示例与报错文案的写法" }));
        assert_eq!(r.status, 200, "{}", r.body);
        let personal = fs::read_to_string(user_dir.join("profile.md")).unwrap();
        assert!(personal.contains("why: 决定命令示例与报错文案的写法\n"), "{personal}");
        assert!(personal.contains("kind: 画像\n"), "{personal}");
        assert_eq!(snapshot(&mdir), mem_before, "个人层操作零项目协议数据写入");
        let ev_total = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap();
        assert_eq!(ev_total, events_before + 1, "个人层操作在当前项目事件流追加一条");
        // 个人层事件带 scope=personal（落当前项目事件流留审计轨迹）。
        let ev = get(&state, &events_target(&key, ""));
        let personal_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "memory" && e["refs"]["scope"] == "personal").collect();
        assert_eq!(personal_events.len(), 1);
        assert_eq!(personal_events[0]["refs"]["memory"], "m1");
        // 个人层遗忘 + 永久删除（文件消失）。
        let r = post(&state, "/api/memory/update", json!({ "project": key, "id": "m1", "scope": "personal", "life": "已作废" }));
        assert_eq!(r.status, 200);
        let personal = fs::read_to_string(user_dir.join("profile.md")).unwrap();
        assert!(personal.contains("life: 已作废\n") && personal.contains("was: 已确认\n"), "{personal}");
        let r = post(&state, "/api/memory/delete", json!({ "project": key, "id": "m1", "scope": "personal" }));
        assert_eq!(r.body, json!({ "ok": true }));
        assert!(!user_dir.join("profile.md").exists());
        let r = post(&state, "/api/memory/delete", json!({ "project": key, "id": "m1", "scope": "personal" }));
        assert_eq!((r.status, error_code(&r)), (404, "memory_not_found"));

        // ---- delete（项目层）：文件消失 + 事件 + 复删 404 ----
        let r = post(&state, "/api/memory/delete", json!({ "project": key, "id": "m3" }));
        assert_eq!(r.body, json!({ "ok": true }));
        assert!(!mdir.join("m3.md").exists());
        let r = post(&state, "/api/memory/delete", json!({ "project": key, "id": "m3" }));
        assert_eq!((r.status, error_code(&r)), (404, "memory_not_found"));
        // 编号不复活：删了 m3 再 create 应得 m10（盘上还有 m9 手编件参与取数，max+1）。
        let r = post(&state, "/api/memory/create", json!({ "project": key, "title": "编号不复活" }));
        assert_eq!(r.body["id"], "m10", "{}", r.body);

        // ---- prefs：读写 round-trip + 惰性骨架 + 事件 + 校验 ----
        assert_eq!(error_code(&post(&state, "/api/memory/prefs", json!({ "project": key }))), "bad_param");
        let r = post(&state, "/api/memory/prefs", json!({ "project": key, "learn_paused": true }));
        assert_eq!(r.body, json!({ "ok": true, "learn_paused": true, "inject_paused": false, "initialized": false }), "{}", r.body);
        let prefs = fs::read_to_string(am.join("memory.json")).unwrap();
        assert!(prefs.contains("\"learn_paused\": true") && prefs.contains("\"inject_paused\": false"), "{prefs}");
        let r = get(&state, &memory_target(&key, ""));
        assert_eq!(r.body["prefs"], json!({ "learn_paused": true, "inject_paused": false }));
        let r = post(&state, "/api/memory/prefs", json!({ "project": key, "inject_paused": true }));
        assert_eq!(r.body["inject_paused"], true);
        assert_eq!(r.body["learn_paused"], true, "缺省开关不动");
        let ev = get(&state, &events_target(&key, ""));
        let pref_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "memory" && e["refs"]["pref"] == "memory").collect();
        assert_eq!(pref_events.len(), 2);
        assert!(pref_events[0]["sum"].as_str().unwrap().contains("暂停从工作学习"));
        assert!(pref_events[1]["sum"].as_str().unwrap().contains("暂停向 agent 提供"));

        // ---- 只读项目：项目层恒空；update/delete/prefs 未初始化不建骨架 ----
        let ro = tempfile::tempdir().unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let before = snapshot(ro.path());
        let r = get(&state, &memory_target(&ro_key, ""));
        assert_eq!(r.body["project"], json!([]));
        let r = post(&state, "/api/memory/update", json!({ "project": ro_key, "id": "m1", "life": "已确认" }));
        assert_eq!((r.status, error_code(&r)), (404, "memory_not_found"));
        let r = post(&state, "/api/memory/delete", json!({ "project": ro_key, "id": "m1" }));
        assert_eq!((r.status, error_code(&r)), (404, "memory_not_found"));
        let r = post(&state, "/api/memory/prefs", json!({ "project": ro_key, "learn_paused": true }));
        assert_eq!(r.status, 200, "prefs 走惰性建骨架（同 source/bind 口径）");
        assert_eq!(r.body["initialized"], true);
        assert!(ro.path().join(".archmap").join("memory.json").is_file());
        assert!(snapshot(ro.path()).len() > before.len(), "prefs 建了骨架");
    }

    #[test]
    fn docs_endpoints_readonly_index_read_inference_and_guards() {
        let (_home, state) = new_state();
        let (key, proj) = project_with_features(&state);

        // 绑定目录（协议缺省 docs/）放三篇：全字段 / 缺字段（推断） / 无 frontmatter。
        let write_doc = |rel: &str, content: &str| {
            let p = proj.path().join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, content).unwrap();
        };
        write_doc("docs/adr/001-junction.md", "---\ntitle: NTFS junction 决策\ntype: ADR\nstatus: 生效\nmounts: [F1]\n---\n正文A\n");
        write_doc("docs/runbook/夜班.md", "---\nstatus: 草稿\n---\n夜班手册正文\n");
        write_doc("docs/README.md", "# 纯 markdown 无 frontmatter\n");
        write_doc("outside.md", "绑定目录外\n");

        // 列表：字段推断 + 字典序 + skipped/total/bind。
        let r = get(&state, &docs_target(&key, ""));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["total"], 3);
        assert_eq!(r.body["skipped"], 0);
        assert_eq!(r.body["bind"], "docs/");
        assert_eq!(r.body["docs"][0]["path"], "docs/README.md");
        assert_eq!(r.body["docs"][0]["type"], "未标");
        assert_eq!(r.body["docs"][0]["status"], "生效");
        assert_eq!(r.body["docs"][0]["title"], "README");
        assert_eq!(r.body["docs"][1]["path"], "docs/adr/001-junction.md");
        assert_eq!(r.body["docs"][1]["dir"], "adr");
        assert_eq!(r.body["docs"][1]["type"], "ADR");
        assert_eq!(r.body["docs"][1]["mounts"], json!(["F1"]));
        assert_eq!(r.body["docs"][2]["type"], "runbook", "缺 type 按一级子目录推断");

        // 阅读：单篇正文原样。
        let r = get(&state, &format!("/api/doc?project={}&path={}", enc(&key), enc("docs/adr/001-junction.md")));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["title"], "NTFS junction 决策");
        assert_eq!(r.body["body"], "正文A\n");
        assert_eq!(r.body["mounts"], json!(["F1"]));

        // 只读纪律：索引与阅读零写入（含 mtime 不动）。
        let before = snapshot(proj.path());
        assert_eq!(get(&state, &docs_target(&key, "")).status, 200);
        assert_eq!(get(&state, &format!("/api/doc?project={}&path={}", enc(&key), enc("docs/README.md"))).status, 200);
        assert_eq!(snapshot(proj.path()), before);

        // 防越界：路径必须落在绑定目录内。
        for bad in ["other/x.md", "docs/../secrets.md", "docs.md", "lib/a.mjs"] {
            let r = get(&state, &format!("/api/doc?project={}&path={}", enc(&key), enc(bad)));
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{bad}");
        }

        // 损坏文件跳过不进列表；阅读损坏文件显式报 protocol_error。
        write_doc("docs/broken.md", "---\n没有闭合\n");
        let r = get(&state, &docs_target(&key, ""));
        assert_eq!(r.body["total"], 3);
        assert_eq!(r.body["skipped"], 1);
        let r = get(&state, &format!("/api/doc?project={}&path={}", enc(&key), enc("docs/broken.md")));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        fs::remove_file(proj.path().join("docs").join("broken.md")).unwrap();

        // 未绑定 docs 的项目：列表 bind=null 空、阅读 404 docs_unbound。
        let nb = tempfile::tempdir().unwrap();
        fs::create_dir_all(nb.path().join(".archmap")).unwrap();
        let sources = r#"{
  "version": 0,
  "libs": { "pits": ".archmap/pits/", "tasks": ".archmap/tasks/", "memory": ".archmap/memory/" },
  "exclude": []
}
"#;
        fs::write(nb.path().join(".archmap").join("sources.json"), sources).unwrap();
        let nb_key = post(&state, "/api/project/open", json!({ "path": nb.path() }))
            .body["project"].as_str().unwrap().to_string();
        let r = get(&state, &docs_target(&nb_key, ""));
        assert_eq!(r.body, json!({ "bind": null, "docs": [], "total": 0, "skipped": 0 }));
        let r = get(&state, &format!("/api/doc?project={}&path={}", enc(&nb_key), enc("docs/x.md")));
        assert_eq!((r.status, error_code(&r)), (404, "docs_unbound"));
    }

    // ---- S5：工作区（.archmap/workspace/<name>.json）----

    fn ws_project(path: &str, z: f64) -> Value {
        json!({
            "path": path,
            "camera": { "x": -120, "y": 40, "z": z },
            "layers": ["feature", "code"],
            "mode": "work",
        })
    }

    #[test]
    fn workspace_save_load_list_round_trip_and_events() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let r = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();

        // 只读会话首个 workspace/save 惰性建骨架（同 feature/create 口径）。
        let r = post(
            &state,
            "/api/workspace/save",
            json!({ "project": key, "name": " 巡检 A ", "projects": [
                ws_project(&key, 0.8),
                ws_project(&other.path().to_string_lossy(), 1.0),
            ]}),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["name"], "巡检 A");
        assert_eq!(r.body["initialized"], true);
        let saved_at = r.body["savedAt"].as_str().unwrap().to_string();
        assert!(saved_at.ends_with('Z') && saved_at.len() == 20, "{saved_at}");
        let r2 = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        assert_eq!(r2.body["mode"], "initialized");

        // round-trip：load 原样读回（name trim、camera/layers/mode 逐字段）。
        let r = post(&state, "/api/workspace/load", json!({ "project": key, "name": "巡检 A" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["name"], "巡检 A");
        assert_eq!(r.body["savedAt"], saved_at.as_str());
        assert_eq!(r.body["projects"][0]["path"], key.as_str());
        assert_eq!(r.body["projects"][0]["camera"], json!({ "x": -120, "y": 40, "z": 0.8 }));
        assert_eq!(r.body["projects"][0]["layers"], json!(["feature", "code"]));
        assert_eq!(r.body["projects"][0]["mode"], "work");
        assert_eq!(r.body["projects"][1]["selected"], Value::Null);
        let body_first = r.body.clone();

        // 切换幂等：同一 load 请求恒得同一响应；文件字节与事件总数不变。
        let before = snapshot(proj.path());
        let r = post(&state, "/api/workspace/load", json!({ "project": key, "name": "巡检 A" }));
        assert_eq!(r.body, body_first);
        assert_eq!(snapshot(proj.path()), before);
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 1);

        // 文件字节纪律：2 空格缩进 + 末尾换行 + camelCase savedAt + 无 selected 的项目不落该键。
        let text = fs::read_to_string(proj.path().join(".archmap/workspace/巡检 A.json")).unwrap();
        assert!(text.starts_with("{\n  \"version\": 0,\n  \"name\": \"巡检 A\","));
        assert!(text.ends_with("\n}\n"), "{text}");
        assert!(text.contains("\"savedAt\""));
        assert!(!text.contains("selected"));

        // 多工作区共存 + list 按 name 排序（含项目数）。
        post(&state, "/api/workspace/save", json!({ "project": key, "name": "beta", "projects": [] }));
        let r = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(
            r.body["workspaces"],
            json!([
                { "name": "beta", "savedAt": r.body["workspaces"][0]["savedAt"], "projects": 0 },
                { "name": "巡检 A", "savedAt": saved_at.as_str(), "projects": 2 },
            ])
        );

        // 事件：两次保存各追加一条 workspace 事件（refs.workspace / projects）。
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 2);
        assert_eq!(ev.body["events"][0]["kind"], "workspace");
        assert_eq!(ev.body["events"][0]["refs"]["workspace"], "巡检 A");
        assert_eq!(ev.body["events"][0]["refs"]["projects"], 2);
        assert!(ev.body["events"][0]["sum"].as_str().unwrap().contains("巡检 A"));
        assert_eq!(ev.body["events"][1]["refs"]["workspace"], "beta");

        // delete：文件移除 + 事件；再删同一名 → workspace_not_found。
        let r = post(&state, "/api/workspace/delete", json!({ "project": key, "name": "beta" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(!proj.path().join(".archmap/workspace/beta.json").exists());
        let r = post(&state, "/api/workspace/delete", json!({ "project": key, "name": "beta" }));
        assert_eq!((r.status, error_code(&r)), (404, "workspace_not_found"));
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 3);
        assert_eq!(ev.body["events"][2]["refs"]["workspace"], "beta");
        assert_eq!(ev.body["events"][2]["refs"]["projects"], Value::Null);
    }

    #[test]
    fn workspace_save_overwrites_same_name_and_case_variant() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let r = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();
        let save = |state: &AppState, name: &str, n: usize| {
            let projects: Vec<Value> = (0..n).map(|_| ws_project(&key, 1.0)).collect();
            post(
                state,
                "/api/workspace/save",
                json!({ "project": key, "name": name, "projects": projects }),
            )
        };
        save(&state, "Demo", 1).status_eq(200);
        let one = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        assert_eq!(one.body["workspaces"].as_array().unwrap().len(), 1);
        save(&state, "Demo", 2).status_eq(200);
        // 同名覆盖：仍只有一个条目，内容为最近一次（2 个项目）。
        let one = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        assert_eq!(one.body["workspaces"].as_array().unwrap().len(), 1);
        let l = post(&state, "/api/workspace/load", json!({ "project": key, "name": "Demo" }));
        assert_eq!(l.body["projects"].as_array().unwrap().len(), 2);
        // 仅大小写不同的旧文件换新拼写重建（Windows 大小写不敏感文件系统上的归一口径）。
        save(&state, "demo", 1).status_eq(200);
        let one = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        let arr = one.body["workspaces"].as_array().unwrap();
        assert_eq!(arr.len(), 1, "{arr:?}");
        assert_eq!(arr[0]["name"], "demo");
        assert!(proj.path().join(".archmap/workspace/demo.json").exists());
        let l = post(&state, "/api/workspace/load", json!({ "project": key, "name": "demo" }));
        assert_eq!(l.body["projects"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn workspace_validation_errors_and_zero_write() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let r = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();
        post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let before = snapshot(proj.path());

        for (label, body) in [
            ("缺 name", json!({ "project": key, "projects": [] })),
            ("name 含路径分隔符", json!({ "project": key, "name": "a/b", "projects": [] })),
            ("name 是保留设备名", json!({ "project": key, "name": "CON", "projects": [] })),
            ("缺 projects", json!({ "project": key, "name": "ok" })),
            ("项目缺 camera", json!({ "project": key, "name": "ok", "projects": [
                { "path": "D:/x", "layers": ["feature"], "mode": "work" }] })),
            ("camera z=0", json!({ "project": key, "name": "ok", "projects": [
                { "path": "D:/x", "camera": { "x": 0, "y": 0, "z": 0 }, "layers": ["feature"], "mode": "work" }] })),
            ("layers 非法取值", json!({ "project": key, "name": "ok", "projects": [
                { "path": "D:/x", "camera": { "x": 0, "y": 0, "z": 1 }, "layers": ["task"], "mode": "work" }] })),
            ("mode 非法", json!({ "project": key, "name": "ok", "projects": [
                { "path": "D:/x", "camera": { "x": 0, "y": 0, "z": 1 }, "layers": ["feature"], "mode": "focus" }] })),
            ("selected 前缀非法", json!({ "project": key, "name": "ok", "projects": [
                { "path": "D:/x", "camera": { "x": 0, "y": 0, "z": 1 }, "layers": ["feature"], "mode": "work",
                  "selected": "module:react" }] })),
            ("path 相对路径", json!({ "project": key, "name": "ok", "projects": [
                { "path": "relative/dir", "camera": { "x": 0, "y": 0, "z": 1 }, "layers": ["feature"], "mode": "work" }] })),
        ] {
            let r = post(&state, "/api/workspace/save", body);
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{label}: {}", r.body);
        }
        // 未打开的项目 save → project_not_open；非法 payload 零写入。
        let r = post(&state, "/api/workspace/save", json!({ "project": "D:/no/such", "name": "n", "projects": [] }));
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));
        assert_eq!(snapshot(proj.path()), before, "非法请求零写入");

        // load/delete 不存在 → 404 workspace_not_found；未初始化项目 delete 不建骨架。
        let r = post(&state, "/api/workspace/load", json!({ "project": key, "name": "ghost" }));
        assert_eq!((r.status, error_code(&r)), (404, "workspace_not_found"));
        let bare = tempfile::tempdir().unwrap();
        let bare_before = snapshot(bare.path());
        let open = post(&state, "/api/project/open", json!({ "path": bare.path() }));
        let bare_key = open.body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/workspace/delete", json!({ "project": bare_key, "name": "ghost" }));
        assert_eq!((r.status, error_code(&r)), (404, "workspace_not_found"));
        assert_eq!(snapshot(bare.path()), bare_before, "delete 不建骨架");
        let r = get(&state, &format!("/api/workspace/list?project={}", enc(&bare_key)));
        assert_eq!(r.body["workspaces"], json!([]), "无 workspace 目录 → 空列表");

        // 损坏 / name 与文件名不一致的协议文件：list 与 load 都是 protocol_error。
        let dir = proj.path().join(".archmap/workspace");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("broken.json"), "{oops").unwrap();
        let r = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        let r = post(&state, "/api/workspace/load", json!({ "project": key, "name": "broken" }));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        fs::write(
            dir.join("mismatch.json"),
            r#"{"version":0,"name":"other","projects":[],"savedAt":"t"}"#,
        )
        .unwrap();
        let r = get(&state, &format!("/api/workspace/list?project={}", enc(&key)));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"), "name ≠ 文件名按损坏处理");

        // 保存可覆盖损坏文件（save 是权威写入：同名先移除再写）。
        let r = post(&state, "/api/workspace/save", json!({ "project": key, "name": "broken", "projects": [] }));
        assert_eq!(r.status, 200, "{}", r.body);
        let r = post(&state, "/api/workspace/load", json!({ "project": key, "name": "broken" }));
        assert_eq!(r.status, 200);
    }

    // ---- P2：库绑定 source/bind ----

    #[test]
    fn source_bind_updates_libs_and_appends_event() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::write(proj.path().join("index.js"), "x").unwrap();
        let r = post(&state, "/api/project/init", json!({ "path": proj.path() }));
        let key = r.body["project"].as_str().unwrap().to_string();
        let path = proj.path().join(".archmap/sources.json");

        // bind：libs 同名覆盖语义（docs 缺省 docs/ → vault/），exclude 原样保留。
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": " docs ", "dir": "vault/" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["initialized"], false);
        assert_eq!(r.body["libs"]["docs"], "vault/");
        assert_eq!(r.body["libs"]["tasks"], ".archmap/tasks/");
        let on_disk = fs::read_to_string(&path).unwrap();
        assert_eq!(
            on_disk,
            r#"{
  "version": 0,
  "libs": {
    "docs": "vault/",
    "memory": ".archmap/memory/",
    "pits": ".archmap/pits/",
    "tasks": ".archmap/tasks/"
  },
  "exclude": []
}
"#,
            "确定性字节：2 空格缩进 + BTreeMap 键序"
        );

        // 新 lib key + 同名覆盖各一次；读侧 events 记录两条 source 事件（refs.lib/dir）。
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "guide", "dir": "guide/" }));
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": "docs/" }));
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"], 3, "init 无事件，三次 bind 各一条");
        let evs = ev.body["events"].as_array().unwrap();
        assert!(evs.iter().all(|e| e["kind"] == "source"), "{evs:?}");
        assert_eq!(evs[0]["refs"], json!({ "lib": "docs", "dir": "vault/" }));
        assert_eq!(evs[1]["refs"]["lib"], "guide");
        assert_eq!(evs[2]["refs"], json!({ "lib": "docs", "dir": "docs/" }));
        assert!(evs[2]["sum"].as_str().unwrap().contains("docs → docs/"));
        let sources = load_sources(&path).unwrap();
        assert_eq!(sources.libs.get("docs").unwrap(), "docs/");
        assert_eq!(sources.libs.get("guide").unwrap(), "guide/");
    }

    #[test]
    fn source_bind_lazy_skeleton_errors_and_zero_write() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();

        // 只读会话首个 bind 惰性建骨架（会话 exclude 落进 sources.json）。
        let r = post(&state, "/api/project/open", json!({ "path": proj.path(), "exclude": [".tmp/"] }));
        let key = r.body["project"].as_str().unwrap().to_string();
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": "vault/" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["initialized"], true);
        let sources = load_sources(&proj.path().join(".archmap/sources.json")).unwrap();
        assert_eq!(sources.libs.get("docs").unwrap(), "vault/");
        assert_eq!(sources.exclude, vec![".tmp/".to_string()]);

        // 非法 payload 一律 bad_param 且零写入（sources.json 不被触碰）。
        let before = snapshot(proj.path());
        for (label, body) in [
            ("缺 lib", json!({ "project": key, "dir": "d/" })),
            ("lib 空白", json!({ "project": key, "lib": "  ", "dir": "d/" })),
            ("缺 dir", json!({ "project": key, "lib": "docs" })),
            ("dir 空白", json!({ "project": key, "lib": "docs", "dir": " " })),
            ("dir 绝对路径", json!({ "project": key, "lib": "docs", "dir": "/abs" })),
            ("dir 盘符", json!({ "project": key, "lib": "docs", "dir": "C:/x" })),
            ("dir 含 ..", json!({ "project": key, "lib": "docs", "dir": "a/../b" })),
            ("dir 反斜杠", json!({ "project": key, "lib": "docs", "dir": "a\\b" })),
            ("lib 非字符串", json!({ "project": key, "lib": 1, "dir": "d/" })),
            ("缺 project", json!({ "lib": "docs", "dir": "d/" })),
        ] {
            let r = post(&state, "/api/source/bind", body);
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{label}: {}", r.body);
        }
        assert_eq!(snapshot(proj.path()), before, "非法 payload 零写入");

        // 未打开的项目 → project_not_open；不写任何文件。
        let bare = tempfile::tempdir().unwrap();
        let r = post(
            &state,
            "/api/source/bind",
            json!({ "project": bare.path(), "lib": "docs", "dir": "d/" }),
        );
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));
        assert!(!bare.path().join(".archmap").exists(), "未打开项目零写入");

        // sources.json 损坏 → protocol_error 且不覆盖原文件。
        fs::write(proj.path().join(".archmap/sources.json"), "{broken").unwrap();
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": "d/" }));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        assert_eq!(
            fs::read_to_string(proj.path().join(".archmap/sources.json")).unwrap(),
            "{broken",
            "损坏的 sources.json 不被覆盖"
        );

        // 路由层：GET 打写端点 → 405。
        assert_eq!((get(&state, "/api/source/bind").status), 405);
    }

    trait StatusEq {
        fn status_eq(&self, want: u16) -> &Self;
    }
    impl StatusEq for Reply {
        fn status_eq(&self, want: u16) -> &Self {
            assert_eq!(self.status, want, "{}", self.body);
            self
        }
    }

    // ---- K8：保鲜（缓存增量 / rename 视图跟随 / 重锚确认）----

    /// git 不可用时跳过（保鲜链路依赖 git CLI）。
    fn git_absent() -> bool {
        std::process::Command::new("git")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
    }

    /// 保鲜夹具仓：`keep/<i>.ts` × keep_n 存活文件 + `old/<i>.ts` × rename_n 将被改名的文件。
    fn freshness_repo(rename_n: usize, keep_n: usize) -> (tempfile::TempDir, usize, usize) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "t"]);
        fs::create_dir_all(root.join("keep")).unwrap();
        fs::create_dir_all(root.join("old")).unwrap();
        for i in 0..keep_n {
            fs::write(root.join(format!("keep/{i}.ts")), format!("export const k{i} = {i};\n")).unwrap();
        }
        for i in 0..rename_n {
            fs::write(root.join(format!("old/{i}.ts")), format!("export const o{i} = {i};\n").repeat(10)).unwrap();
        }
        run(&["add", "-A"]);
        run(&["commit", "-qm", "base"]);
        (dir, rename_n, keep_n)
    }

    /// 在夹具仓里把 old/<i>.ts 改名为 new/<i>.ts（git mv + commit）。
    fn rename_files(root: &Path, rename_n: usize) {
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
        };
        fs::create_dir_all(root.join("new")).unwrap();
        for i in 0..rename_n {
            run(&["mv", &format!("old/{i}.ts"), &format!("new/{i}.ts")]);
        }
        run(&["add", "-A"]);
        run(&["commit", "-qm", "rename"]);
    }

    fn raw_bytes(root: &Path, rel: &str) -> Vec<u8> {
        fs::read(root.join(rel)).unwrap()
    }

    #[test]
    fn scan_cache_incremental_and_rename_view_follow_below_threshold() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (_home, state) = new_state();
        // 3 改名 + 10 存活：引用 13、失效 3 ≈ 23% ≤ 30% → 视图自动跟随。
        let (dir, rename_n, keep_n) = freshness_repo(3, 10);
        let root = dir.path();
        let open = post(&state, "/api/project/open", json!({ "path": root }));
        let key = open.body["project"].as_str().unwrap().to_string();
        assert_eq!(open.body["head"].as_str().map(str::len), Some(40), "{}", open.body);
        let _ = post(&state, "/api/project/init", json!({ "path": root }));
        let mut files: Vec<String> = (0..rename_n).map(|i| format!("old/{i}.ts")).collect();
        files.extend((0..keep_n).map(|i| format!("keep/{i}.ts")));
        let _ = post(&state, "/api/feature/create", json!({ "project": key, "name": "F", "files": files }));
        let mut positions = serde_json::Map::new();
        for f in 0..rename_n {
            positions.insert(format!("file:old/{f}.ts"), json!({ "x": 100.0 + f as f64, "y": 200.0 }));
        }
        for k in 0..keep_n {
            positions.insert(format!("file:keep/{k}.ts"), json!({ "x": 300.0, "y": 40.0 + k as f64 }));
        }
        let _ = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": positions, "camera": null }),
        );
        // 首扫 full：无 rename、写缓存（head = base 提交）。
        let s1 = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        assert_eq!(s1.status, 200, "{}", s1.body);
        assert_eq!(s1.body["changes"]["renamed"].as_array().unwrap().len(), 0);
        assert!(s1.body["head"].as_str().is_some(), "git 仓应报 HEAD");
        // 改名提交。
        rename_files(root, rename_n);
        // 增量扫描：单文件增量不再等效 full（K4 缺口收口）——10 个存活文件缓存命中，
        // 3 个新路径首见重解析。
        let s2 = post(&state, "/api/scan", json!({ "project": key, "mode": "incremental" }));
        assert_eq!(s2.status, 200, "{}", s2.body);
        let renamed = s2.body["changes"]["renamed"].as_array().unwrap().clone();
        assert_eq!(renamed.len(), rename_n, "{renamed:?}");
        assert!(renamed.iter().any(|m| m["from"] == "old/0.ts" && m["to"] == "new/0.ts"));
        assert_eq!(s2.body["reanchor"], false, "23% ≤ 30% 不触发重锚");
        assert_eq!(s2.body["cache"]["reused"], 10, "{}", s2.body["cache"]);
        assert_eq!(s2.body["cache"]["parsed"], 3, "{}", s2.body["cache"]);

        // 磁盘协议文件在 scan/graph 前后字节不变（scan/graph 只读铁律）。
        let feats_disk = raw_bytes(root, ".archmap/features.json");
        let layout_disk = raw_bytes(root, ".archmap/layout.json");
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.status, 200);
        assert_eq!(g.body["head"].as_str().map(str::len), Some(40), "graph 报会话 HEAD");
        let g_files: Vec<String> = g.body["features"][0]["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert!(g_files.contains(&"new/0.ts".to_string()), "视图自动跟随到新路径：{g_files:?}");
        assert!(!g_files.iter().any(|f| f.starts_with("old/")), "{g_files:?}");
        assert_eq!(g.body["reanchor"], false);
        assert_eq!(g.body["reanchor_ratio"], 0.0, "跟随后无剩余失效");
        // 合并视图：新 key 保留旧坐标；原样视图仍是旧 key（磁盘字节未动）。
        let m = get(&state, &(layout_target(&key) + "&merge=1"));
        assert_eq!(m.status, 200, "{}", m.body);
        assert_eq!(m.body["positions"]["file:new/0.ts"], json!({ "x": 100, "y": 200 }));
        assert!(m.body["positions"].as_object().unwrap().contains_key("file:keep/0.ts"));
        assert!(m.body["positions"].get("file:old/0.ts").is_none(), "旧 key 已迁移");
        let raw_view = get(&state, &layout_target(&key));
        assert!(raw_view.body["positions"].as_object().unwrap().contains_key("file:old/0.ts"));
        assert_eq!(raw_bytes(root, ".archmap/features.json"), feats_disk, "scan/graph 不写仓");
        assert_eq!(raw_bytes(root, ".archmap/layout.json"), layout_disk);

        // confirm 落盘：features/layout 迁移、坐标保留、幂等、事件留痕。
        let mappings: Vec<Value> = renamed
            .iter()
            .map(|m| json!({ "from": m["from"], "to": m["to"] }))
            .collect();
        let c1 = post(&state, "/api/reanchor/confirm", json!({ "project": key, "mappings": mappings }));
        assert_eq!(c1.status, 200, "{}", c1.body);
        assert_eq!(c1.body["applied"], 3 + 3, "{}", c1.body);
        assert_eq!(c1.body["features"], 3);
        assert_eq!(c1.body["layout"], 3);
        let disk = fs::read_to_string(root.join(".archmap/features.json")).unwrap();
        assert!(disk.contains("\"new/0.ts\""), "{disk}");
        assert!(!disk.contains("old/"), "{disk}");
        let layout_after = fs::read_to_string(root.join(".archmap/layout.json")).unwrap();
        assert!(layout_after.contains("\"file:new/0.ts\""), "{layout_after}");
        assert!(!layout_after.contains("file:old/"), "{layout_after}");
        assert!(layout_after.contains("\"x\": 100,"), "坐标保留：{layout_after}");
        // 幂等：再 confirm 同映射 → applied 0、字节不变。
        let after_confirm = raw_bytes(root, ".archmap/features.json");
        let c2 = post(&state, "/api/reanchor/confirm", json!({ "project": key, "mappings": mappings }));
        assert_eq!(c2.body["applied"], 0, "{}", c2.body);
        assert_eq!(raw_bytes(root, ".archmap/features.json"), after_confirm);
        // 事件：一条 reanchor（actor 你）。
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap().clone();
        assert!(
            events.iter().any(|e| e["kind"] == "reanchor" && e["actor"] == "你"),
            "{events:?}"
        );
        // confirm 后 graph meta 归零。
        let g2 = get(&state, &graph_target(&key, ""));
        assert_eq!(g2.body["reanchor"], false);
        assert_eq!(g2.body["reanchor_ratio"], 0.0);
    }

    #[test]
    fn reanchor_over_threshold_waits_for_confirm() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (_home, state) = new_state();
        // 2 改名 + 1 存活：引用 3、失效 2 ≈ 66.7% > 30% → 重锚。
        let (dir, rename_n, keep_n) = freshness_repo(2, 1);
        let root = dir.path();
        let open = post(&state, "/api/project/open", json!({ "path": root }));
        let key = open.body["project"].as_str().unwrap().to_string();
        let _ = post(&state, "/api/project/init", json!({ "path": root }));
        let mut files: Vec<String> = (0..rename_n).map(|i| format!("old/{i}.ts")).collect();
        files.extend((0..keep_n).map(|i| format!("keep/{i}.ts")));
        let _ = post(&state, "/api/feature/create", json!({ "project": key, "name": "F", "files": files }));
        let _ = post(
            &state,
            "/api/layout/save",
            json!({ "project": key, "positions": {
                "file:old/0.ts": { "x": 10.0, "y": 20.0 },
                "file:old/1.ts": { "x": 30.0, "y": 40.0 },
                "file:keep/0.ts": { "x": 50.0, "y": 60.0 },
            } }),
        );
        let _ = post(&state, "/api/scan", json!({ "project": key, "mode": "full" }));
        rename_files(root, rename_n);
        let s = post(&state, "/api/scan", json!({ "project": key, "mode": "incremental" }));
        assert_eq!(s.body["reanchor"], true, "{}", s.body);
        assert_eq!(s.body["changes"]["renamed"].as_array().unwrap().len(), rename_n);

        // graph meta：reanchor=true + ratio(2/3) + mappings；视图不跟随（features 仍旧路径）。
        let g = get(&state, &graph_target(&key, ""));
        assert_eq!(g.body["reanchor"], true, "{}", g.body);
        let ratio = g.body["reanchor_ratio"].as_f64().unwrap();
        assert!((ratio - 2.0 / 3.0).abs() < 1e-9, "{ratio}");
        let mappings = g.body["reanchor_mappings"].as_array().unwrap().clone();
        assert_eq!(mappings.len(), 2, "{mappings:?}");
        let g_files = g.body["features"][0]["files"].as_array().unwrap().clone();
        assert!(g_files.iter().any(|f| f == "old/0.ts"), "超阈值不自动跟随：{g_files:?}");
        // 不确认不自动改写：磁盘字节保持旧键；再扫再查依旧。
        let feats = raw_bytes(root, ".archmap/features.json");
        let layout = raw_bytes(root, ".archmap/layout.json");
        let _ = get(&state, &graph_target(&key, ""));
        assert_eq!(raw_bytes(root, ".archmap/features.json"), feats);
        assert_eq!(raw_bytes(root, ".archmap/layout.json"), layout);

        // 确认后修复：ratio 归零、磁盘迁移、坐标保留。
        let c = post(&state, "/api/reanchor/confirm", json!({ "project": key, "mappings": mappings }));
        assert_eq!(c.body["applied"], 2 + 2, "{}", c.body);
        let g2 = get(&state, &graph_target(&key, ""));
        assert_eq!(g2.body["reanchor"], false, "{}", g2.body["reanchor_ratio"]);
        assert_eq!(g2.body["reanchor_ratio"], 0.0);
        let disk = fs::read_to_string(root.join(".archmap/layout.json")).unwrap();
        // Pos 的 ser_num 把整值坐标序列化为整数（20.0 → 20），按实际字节断言。
        assert!(disk.contains("\"file:new/0.ts\"") && disk.contains("\"y\": 20"), "{disk}");
        assert!(!disk.contains("file:old/"), "{disk}");
    }

    #[test]
    fn reanchor_confirm_validation_and_readonly_project() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (_home, state) = new_state();
        let (dir, _, _) = freshness_repo(1, 1);
        let root = dir.path();
        // 未 open → project_not_open。
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": root, "mappings": [{ "from": "a.ts", "to": "b.ts" }] }),
        );
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));
        // 只读项目（未初始化）：无引用可改 → ok applied=0，且不建 .archmap/。
        let open = post(&state, "/api/project/open", json!({ "path": root }));
        let key = open.body["project"].as_str().unwrap().to_string();
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [{ "from": "a.ts", "to": "b.ts" }] }),
        );
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["applied"], 0, "{}", r.body);
        assert!(!root.join(".archmap").exists(), "confirm 不得为只读项目建骨架");
        // 参数校验：缺 mappings / 非法路径 / from == to / 同 from 不同 to。
        let r = post(&state, "/api/reanchor/confirm", json!({ "project": key }));
        assert_eq!(error_code(&r), "bad_param");
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [{ "from": "a\\b.ts", "to": "c.ts" }] }),
        );
        assert_eq!(error_code(&r), "bad_param");
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [{ "from": "../x.ts", "to": "c.ts" }] }),
        );
        assert_eq!(error_code(&r), "bad_param");
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [{ "from": "a.ts", "to": "a.ts" }] }),
        );
        assert_eq!(error_code(&r), "bad_param");
        let r = post(
            &state,
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [
                { "from": "a.ts", "to": "b.ts" },
                { "from": "a.ts", "to": "c.ts" },
            ] }),
        );
        assert_eq!(error_code(&r), "bad_param");
        // 空映射：ok，空操作。
        let r = post(&state, "/api/reanchor/confirm", json!({ "project": key, "mappings": [] }));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["applied"], 0);
        // 405：GET 不支持。
        let r = get(&state, "/api/reanchor/confirm?project=x");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
    }

    #[test]
    fn pending_mappings_survive_kernel_restart_and_chain() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        // pending 存在引擎缓存目录：换一个内核实例（同一 cache_home）后 graph meta 仍报。
        let cache = tempfile::tempdir().unwrap();
        let (dir, _, _) = freshness_repo(2, 1);
        let root = dir.path();
        let mk_state = || {
            AppState::new(
                std::env::temp_dir(),
                "http://127.0.0.1:1".into(),
                cache.path().to_path_buf(),
                std::env::temp_dir().join("archmap-user-memory-k8"), // 保鲜用例不触记忆层
                tempfile::tempdir().unwrap().keep(), // 临时 skill 安装基准目录
                None,
            )
        };
        let state1 = mk_state();
        let open = post(&state1, "/api/project/open", json!({ "path": root }));
        let key = open.body["project"].as_str().unwrap().to_string();
        let _ = post(&state1, "/api/project/init", json!({ "path": root }));
        let _ = post(
            &state1,
            "/api/feature/create",
            json!({ "project": key, "name": "F", "files": ["old/0.ts", "old/1.ts", "keep/0.ts"] }),
        );
        let _ = post(&state1, "/api/scan", json!({ "project": key, "mode": "full" }));
        rename_files(root, 2);
        let _ = post(&state1, "/api/scan", json!({ "project": key, "mode": "incremental" }));
        drop(state1);
        // 「重启」：新 AppState、同缓存目录。
        let state2 = mk_state();
        let _ = post(&state2, "/api/project/open", json!({ "path": root }));
        // graph 惰性扫（带缓存）→ meta 仍报重锚与映射。
        let g = get(&state2, &graph_target(&key, ""));
        assert_eq!(g.body["reanchor"], true, "{}", g.body["reanchor_ratio"]);
        let mappings = g.body["reanchor_mappings"].as_array().unwrap().clone();
        assert_eq!(mappings.len(), 2, "{mappings:?}");
        // 二段改名：new/0.ts → final/0.ts。旧 pending old/0→new/0 链式改写为 old/0→final/0。
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
        };
        fs::create_dir_all(root.join("final")).unwrap();
        run(&["mv", "new/0.ts", "final/0.ts"]);
        run(&["add", "-A"]);
        run(&["commit", "-qm", "rename2"]);
        let s = post(&state2, "/api/scan", json!({ "project": key, "mode": "incremental" }));
        let renamed = s.body["changes"]["renamed"].as_array().unwrap().clone();
        assert!(renamed.iter().any(|m| m["from"] == "new/0.ts" && m["to"] == "final/0.ts"), "{renamed:?}");
        let g = get(&state2, &graph_target(&key, ""));
        let mappings = g.body["reanchor_mappings"].as_array().unwrap().clone();
        assert!(
            mappings.iter().any(|m| m["from"] == "old/0.ts" && m["to"] == "final/0.ts"),
            "链式合并：{mappings:?}"
        );
        // 链式 confirm 一步到位（该用例只建了 feature、未存 layout → 仅 features 计数）。
        let c = post(&state2, "/api/reanchor/confirm", json!({ "project": key, "mappings": mappings }));
        assert_eq!(c.body["applied"], 2, "{}", c.body); // old/0、old/1 两处 files[] 迁移
        let g = get(&state2, &graph_target(&key, ""));
        assert_eq!(g.body["reanchor"], false);
        assert_eq!(g.body["reanchor_ratio"], 0.0);
    }

    #[test]
    fn graph_without_scan_reports_no_reanchor_meta() {
        // layers=feature 且从未扫过：无 live 集，不判定（原样输出、reanchor=false）。
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join(".archmap")).unwrap();
        fs::write(
            proj.path().join(".archmap/features.json"),
            "{\n  \"version\": 0,\n  \"features\": [\n    {\n      \"id\": \"F1\",\n      \"name\": \"x\",\n      \"files\": [\n        \"gone.ts\"\n      ]\n    }\n  ]\n}\n",
        )
        .unwrap();
        fs::write(proj.path().join("a.ts"), "export const a = 1;\n").unwrap();
        let open = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = open.body["project"].as_str().unwrap().to_string();
        let g = get(&state, &graph_target(&key, "&layers=feature"));
        assert_eq!(g.status, 200);
        assert_eq!(g.body["reanchor"], false);
        assert_eq!(g.body["reanchor_ratio"], 0.0);
        assert_eq!(g.body["reanchor_mappings"].as_array().unwrap().len(), 0);
        // gone.ts 引用未被扫描判定前，features 原样输出。
        assert_eq!(g.body["features"][0]["files"][0], "gone.ts");
    }

    /// 把 events.jsonl 里指向某对象的记录回改成 N 天前（收件箱规则③④的「超 N 天」夹具：
    /// create/update 都会追加即时记录，测试里把时间戳改老以触发规则；只改 `at`，行序不动）。
    fn redate_event(root: &Path, ref_key: &str, id: &str, days: u64) {
        use std::time::{Duration, SystemTime, UNIX_EPOCH};
        let path = root.join(".archmap/events.jsonl");
        let text = fs::read_to_string(&path).unwrap();
        let old_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            .saturating_sub(days * 86_400);
        let stamp = archmap_core::protocol::events::format_rfc3339_utc(UNIX_EPOCH + Duration::from_secs(old_secs));
        let mut out = String::new();
        for line in text.lines() {
            let mut ev: Value = serde_json::from_str(line).unwrap();
            if ev["refs"][ref_key] == json!(id) {
                ev["at"] = json!(stamp);
            }
            out.push_str(&serde_json::to_string(&ev).unwrap());
            out.push('\n');
        }
        fs::write(&path, out).unwrap();
    }

    fn inbox_target(project: &str) -> String {
        format!("/api/inbox?project={}", enc(project))
    }

    fn cand<'a>(r: &'a Reply, id: &str) -> &'a Value {
        r.body["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == json!(id))
            .unwrap_or_else(|| panic!("候选 {id} 不在 {:?}", r.body))
    }

    #[test]
    fn inbox_rules_end_to_end() {
        let (_home, state) = new_state();
        let proj = tempfile::tempdir().unwrap();
        let o = post(&state, "/api/project/open", json!({ "path": proj.path() }));
        let key = o.body["project"].as_str().unwrap().to_string();
        let root = proj.path();

        // ---- 缺参 / 未 open 项目 / 405 ----
        assert_eq!(error_code(&get(&state, "/api/inbox")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/inbox?project=D:/nope")), "project_not_open");
        assert_eq!(error_code(&post(&state, "/api/inbox/dismiss", json!({ "project": key }))), "bad_param");
        assert_eq!(error_code(&post(&state, "/api/inbox/dismiss", json!({ "project": key, "id": "  " }))), "bad_param");
        let r = post(&state, "/api/health", json!({}));
        assert_eq!(r.status, 405);

        // ---- 只读项目：空表 200 而非错误，零写入 ----
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("a.ts"), "export const a = 1;\n").unwrap();
        let ro_key = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let before = snapshot(ro.path());
        let r = get(&state, &inbox_target(&ro_key));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["provider"], "rules");
        assert_eq!(r.body["candidates"], json!([]));
        assert_eq!(r.body["submitted"], json!([]), "M3 R1b 加字段：候选暂存空表");
        assert_eq!(r.body["triage"], json!([]));
        assert_eq!(r.body["count"], json!({ "candidates": 0, "submitted": 0, "triage": 0, "total": 0 }));
        assert_eq!(snapshot(ro.path()), before, "只读项目 GET inbox 零写入");

        // ---- 已初始化但干净的项目：空表 200（无候选返回空而非错误）----
        post(&state, "/api/project/init", json!({ "path": root }));
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["candidates"], json!([]));
        assert_eq!(r.body["submitted"], json!([]));
        assert_eq!(r.body["dismissed"], json!([]));
        assert_eq!(r.body["triage"], json!([]));
        assert_eq!(r.body["count"]["total"], 0);
        assert!(!root.join(".archmap/inbox.json").exists(), "GET 不落忽略文件");

        // ---- 规则 ①：未归属文件聚簇 + 阈值边界（3 个成簇，2 个不成）----
        fs::create_dir_all(root.join("lib")).unwrap();
        for name in ["lib/b.mjs", "lib/c.mjs", "lib/d.mjs", "lib/a.mjs"] {
            fs::write(root.join(name), "export const x = 1;\n").unwrap();
        }
        // 聚簇按会话扫描缓存（与画布同一份图；新文件要先「重新扫描」才进候选）。
        assert_eq!(post(&state, "/api/scan", json!({ "project": key, "mode": "full" })).status, 200);
        let r = post(&state, "/api/feature/create", json!({ "project": key, "name": "已有功能", "files": ["lib/a.mjs"] }));
        assert_eq!(r.status, 200, "{}", r.body);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["count"]["candidates"], 1, "{}", r.body);
        let c = cand(&r, "cluster:lib");
        assert_eq!(c["type"], "cluster");
        assert!(c["title"].as_str().unwrap().contains("3 个文件"), "{}", c["title"]);
        assert_eq!(c["adopt"]["endpoint"], "/api/feature/create");
        assert_eq!(c["adopt"]["body"]["files"], json!(["lib/b.mjs", "lib/c.mjs", "lib/d.mjs"]));
        assert_eq!(c["evidence"].as_array().unwrap().len(), 3);
        // 阈值下界：挂走两个后剩 2 个未归属 → 聚簇候选消失（空表返回）。
        let r = post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "files": ["lib/a.mjs", "lib/b.mjs", "lib/c.mjs"] }));
        assert_eq!(r.status, 200);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["count"]["candidates"], 0, "{}", r.body);

        // ---- 规则 ②a：显式绑定失联（目录不存在）→ 采纳=解除绑定；缺省绑定不触发 ----
        let bind = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": "gonedocs/" }));
        assert_eq!(bind.status, 200, "{}", bind.body);
        let r = get(&state, &inbox_target(&key));
        let c = cand(&r, "docbind:docs");
        assert_eq!(c["adopt"]["endpoint"], "/api/source/bind");
        assert_eq!(c["adopt"]["body"], json!({ "lib": "docs", "dir": Value::Null }));
        assert!(c["evidence"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().contains("绑定：docs → gonedocs/")));
        // 采纳走既有端点（dir=null 解除绑定）→ 候选消失。
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": Value::Null }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["libs"].as_object().unwrap().contains_key("docs"), false);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "docbind:docs"), false);
        // 现行为不回退：缺 dir 字段仍 bad_param；dir=null 幂等（再解一次也 ok）。
        assert_eq!(error_code(&post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs" }))), "bad_param");
        assert_eq!(post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": Value::Null })).status, 200);

        // ---- 规则 ②b：任务引用文档失联 → 采纳=清理引用 ----
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/ok.md"), "# 在\n").unwrap();
        let t = post(&state, "/api/task/create", json!({ "project": key, "title": "失联任务", "docs": ["docs/ok.md", "docs/gone.md"], "tri": "待分诊" }));
        assert_eq!(t.status, 200, "{}", t.body);
        let r = get(&state, &inbox_target(&key));
        let c = cand(&r, "docref:t1");
        assert_eq!(c["adopt"]["body"], json!({ "id": "t1", "docs": ["docs/ok.md"] }));
        assert_eq!(r.body["count"]["triage"], 1, "待分诊任务进计数：{}", r.body);
        assert_eq!(r.body["count"]["total"], r.body["count"]["candidates"].as_i64().unwrap() + 1);
        // 采纳（清理引用）走 task/update → 候选消失、triage 仍在。
        assert_eq!(post(&state, "/api/task/update", json!({ "project": key, "id": "t1", "docs": ["docs/ok.md"] })).status, 200);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "docref:t1"), false);

        // ---- 规则 ③：未修坑 20 天未记验证 → 采纳=记一次验证（verify+1）----
        let p = post(&state, "/api/pit/create", json!({ "project": key, "title": "老坑", "state": "未修" }));
        assert_eq!(p.body["id"], "p1", "{}", p.body);
        // create 自带即时记录 → 先把它改老（「最近一次记录」走 events 时间）。
        redate_event(root, "pit", "p1", 20);
        let r = get(&state, &inbox_target(&key));
        let c = cand(&r, "pitverify:p1");
        assert_eq!(c["adopt"]["body"], json!({ "id": "p1", "verify": 1 }));
        assert!(c["evidence"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().contains("最近一次记录：")), "{}", r.body);
        // 采纳（记一次验证）走 pit/update → 新记录是现在 → 候选消失。
        assert_eq!(post(&state, "/api/pit/update", json!({ "project": key, "id": "p1", "verify": 1 })).status, 200);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "pitverify:p1"), false, "{}", r.body);

        // ---- 规则 ④：可派发任务 8 天无事件 →「跟进」候选，无采纳直达 ----
        let t2 = post(&state, "/api/task/create", json!({ "project": key, "title": "停滞任务", "tri": "可派发", "stage": "未开工" }));
        assert_eq!(t2.body["id"], "t2");
        redate_event(root, "task", "t2", 8);
        let r = get(&state, &inbox_target(&key));
        let c = cand(&r, "taskstall:t2");
        assert_eq!(c["adopt"], Value::Null, "跟进没有确定性写动作");
        assert_eq!(r.body["count"]["triage"], 1, "可派发不进待分诊区（t1 仍在区里）：{}", r.body);
        // 待分诊任务进 triage 区、不出停滞候选；快捷分诊（tri 快捷改，真链路）后移出，
        // 且分诊动作本身是新记录 → 不出停滞候选（计数同步回落）。
        let t3 = post(&state, "/api/task/create", json!({ "project": key, "title": "排队任务", "tri": "待分诊" }));
        assert_eq!(t3.body["id"], "t3");
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "taskstall:t3"), false, "待分诊不出停滞候选");
        assert_eq!(r.body["triage"].as_array().unwrap().len(), 2, "t1（待分诊）与 t3 都在待分诊区：{}", r.body);
        assert_eq!(r.body["count"]["triage"], 2);
        assert_eq!(r.body["count"]["candidates"], 1, "{}", r.body);
        assert_eq!(post(&state, "/api/task/update", json!({ "project": key, "id": "t3", "tri": "可派发" })).status, 200);
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["triage"].as_array().unwrap().len(), 1, "t3 快捷分诊后移出（t1 仍在）：{}", r.body);
        assert_eq!(r.body["count"]["triage"], 1);
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "taskstall:t3"), false, "刚分诊过不算停滞");
        // 老事件（分诊改老）后 t3 也成停滞候选：计数 = 2（t2 + t3）。
        redate_event(root, "task", "t3", 9);
        let r = get(&state, &inbox_target(&key));
        let c = cand(&r, "taskstall:t3");
        assert!(c["title"].as_str().unwrap().contains("可派发"), "{}", r.body);
        assert_eq!(r.body["count"]["candidates"], 2, "{}", r.body);

        // ---- 忽略：inbox.json 落盘 + inbox 记录 + 候选剔除 + 幂等 ----
        let ev_before = get(&state, &events_target(&key, "")).body["total"].as_i64().unwrap();
        let r = post(&state, "/api/inbox/dismiss", json!({ "project": key, "id": "taskstall:t3", "type": "taskstall", "title": "任务「排队任务」停在「可派发」" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["dismissed"].as_array().unwrap().len(), 1);
        assert_eq!(r.body["dismissed"][0]["id"], "taskstall:t3");
        assert!(root.join(".archmap/inbox.json").exists());
        let text = fs::read_to_string(root.join(".archmap/inbox.json")).unwrap();
        assert!(text.contains("\"id\": \"taskstall:t3\""), "{text}");
        // 幂等：同 id 再忽略不叠加。
        let r = post(&state, "/api/inbox/dismiss", json!({ "project": key, "id": "taskstall:t3", "type": "taskstall", "title": " again" }));
        assert_eq!(r.body["dismissed"].as_array().unwrap().len(), 1);
        assert_eq!(r.body["dismissed"][0]["title"], "again", "同 id 覆盖快照（title 按协议 trim）");
        // GET：候选剔除、dismissed 列出、inbox 事件追加。
        let r = get(&state, &inbox_target(&key));
        assert_eq!(r.body["candidates"].as_array().unwrap().iter().any(|c| c["id"] == "taskstall:t3"), false);
        assert_eq!(r.body["dismissed"].as_array().unwrap().len(), 1);
        let ev = get(&state, &events_target(&key, ""));
        assert_eq!(ev.body["total"].as_i64().unwrap(), ev_before + 2, "两次 dismiss 各追加一条 inbox 记录");
        let inbox_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "inbox").collect();
        assert_eq!(inbox_events.len(), 2);
        assert_eq!(inbox_events[0]["refs"]["candidate"], "taskstall:t3");

        // ---- 写白名单：名单外 403 write_forbidden 零写入 ----
        let guard = tempfile::tempdir().unwrap();
        let genv = format!("ARCHMAP_WRITE_ALLOWLIST={}", key);
        // 直接在进程内装一个带名单的 state（同一套 route 入口）。
        let home2 = tempfile::tempdir().unwrap();
        let cache2 = tempfile::tempdir().unwrap();
        let um2 = tempfile::tempdir().unwrap();
        let state2 = AppState::new(
            home2.path().to_path_buf(),
            "http://127.0.0.1:1".into(),
            cache2.keep(),
            um2.keep(),
            tempfile::tempdir().unwrap().keep(), // 临时 skill 安装基准目录
            Some(vec![key.clone()]),
        );
        let gk = post(&state2, "/api/project/open", json!({ "path": guard.path() }));
        let gkey = gk.body["project"].as_str().unwrap().to_string();
        let gbefore = snapshot(guard.path());
        let r = post(&state2, "/api/inbox/dismiss", json!({ "project": gkey, "id": "cluster:x" }));
        assert_eq!((r.status, error_code(&r)), (403, "write_forbidden"));
        assert_eq!(snapshot(guard.path()), gbefore, "名单外 dismiss 零写入");
        let _ = genv;
    }

    /// git 夹具仓：init + 首提交（lib/a.ts），返回 (目录, 项目 key)。
    fn git_project() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("lib")).unwrap();
        fs::write(root.join("lib/a.ts"), "export const a = 1;\n").unwrap();
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "t"]);
        run(&["add", "-A"]);
        run(&["commit", "-qm", "base"]);
        let key = path_string(root);
        (dir, key)
    }

    #[test]
    fn checks_run_records_derive_and_guards_end_to_end() {
        let (_home, state) = new_state();
        let git_ok = std::process::Command::new("git").arg("--version").output().is_ok();
        let (dir, key) = git_project();
        let root = dir.path();
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(root).args(args).output().unwrap()
        };

        // 只读项目拒绝运行（403 check_readonly，零写入不建骨架；点名与 run-all 同拒绝）。
        let ro = tempfile::tempdir().unwrap();
        post(&state, "/api/project/open", json!({ "path": ro.path() }));
        let ro_key = path_string(ro.path());
        let before = snapshot(ro.path());
        let r = post(&state, "/api/checks/run", json!({ "project": ro_key }));
        assert_eq!((r.status, error_code(&r)), (403, "check_readonly"), "{r:?}");
        let r = post(&state, "/api/checks/run", json!({ "project": ro_key, "feature": "F1" }));
        assert_eq!((r.status, error_code(&r)), (403, "check_readonly"));
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入");

        // 初始化 + 建功能：F1 带合法 check，F2 不带。
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        let r = post(&state, "/api/feature/create", json!({
            "project": key, "name": "功能一", "files": ["lib/a.ts"]
        }));
        assert_eq!(r.status, 200);
        let r = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "check": "git status --porcelain"
        }));
        assert_eq!(r.status, 200, "{r:?}");

        // 未配置 check 的功能点名 → bad_param；不存在的功能 → feature_not_found。
        post(&state, "/api/feature/create", json!({ "project": key, "name": "功能二", "files": [] }));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F2" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F9" }));
        assert_eq!((r.status, error_code(&r)), (404, "feature_not_found"));

        // 手编 features.json 写入含元字符的 check（绕过声明校验的形态）→ 运行闸门拦截。
        let features_path = root.join(".archmap/features.json");
        let mut hand = fs::read_to_string(&features_path).unwrap();
        hand = hand.replace("git status --porcelain", "git status && echo pwned");
        fs::write(&features_path, &hand).unwrap();
        let before = snapshot(root);
        let r = post(&state, "/api/checks/run", json!({ "project": key }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "组合注入形态运行前被拒");
        assert_eq!(snapshot(root), before, "非法声明零运行零写入");
        fs::write(&features_path, hand.replace("git status && echo pwned", "git status --porcelain")).unwrap();

        // 通过：run-all → checks.jsonl 一条记录 + check 事件 + GET 三态 pass。
        let r = post(&state, "/api/checks/run", json!({ "project": key }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["ran"], 1, "只有配置了 check 的功能参与");
        assert_eq!(r.body["results"][0]["ok"], true);
        assert_eq!(r.body["results"][0]["feature"], "F1");
        let (entries, total) =
            read_entries(&root.join(".archmap/checks.jsonl")).unwrap();
        assert_eq!((entries.len(), total), (1, 1));
        assert_eq!(entries[0].run().unwrap().feature, "F1");
        assert!(entries[0].run().unwrap().changed.is_empty(), "干净仓无改动：{:?}", entries[0]);
        assert_eq!(entries[0].run().unwrap().files, vec!["lib/a.ts".to_string()]);
        if git_ok {
            assert_eq!(entries[0].run().unwrap().commit.as_deref().map(str::len), Some(40), "非 git 仓为 null");
        }
        let ev = get(&state, &events_target(&key, ""));
        let check_events: Vec<&Value> = ev.body["events"].as_array().unwrap()
            .iter().filter(|e| e["kind"] == "check").collect();
        assert_eq!(check_events.len(), 1);
        assert_eq!(check_events[0]["refs"]["result"], "pass");
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["total"], 1);
        assert_eq!(r.body["features"][0]["state"], "pass");
        assert_eq!(r.body["features"][0]["feature"], "F1");

        // 失败：声明一条必败命令（git 未知子命令）→ 记录 fail + 事件 fail + 三态 fail。
        let r = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "check": "git definitively-not-a-subcommand"
        }));
        assert_eq!(r.status, 200);
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["results"][0]["ok"], false);
        assert_ne!(r.body["results"][0]["exit"], 0);
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "fail");
        assert_eq!(r.body["total"], 2);

        // 挂载文件改动后（mtime 口径，commit 基准仍在）→ 待复检需要通过记录：先跑通再改文件。
        post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "check": "git status --porcelain"
        }));
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "pass");
        // 通过之后改动挂载文件：时间戳秒精度，睡过 1 秒保证 mtime 严格晚于记录 at。
        std::thread::sleep(std::time::Duration::from_millis(1200));
        fs::write(root.join("lib/a.ts"), "export const a = 2;\n").unwrap();
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "stale", "{:?}", r.body["features"][0]);
        assert!(!r.body["features"][0]["changed"].as_array().unwrap().is_empty());
        // ② 挂载集变化：把 fresh 文件挂进 F1（快照比对）→ 同样 stale。
        fs::write(root.join("lib/b.ts"), "export const b = 1;\n").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "b"]);
        let r = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "files": ["lib/a.ts", "lib/b.ts"]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "stale", "挂载集变化 → 待复检");

        // 超时参数越界 → bad_param（合法值 1–600；1 秒超时用 ping 真拖时间在 ui_smoke/contract 验）。
        let r = post(&state, "/api/checks/run", json!({ "project": key, "timeout_secs": 0 }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "timeout_secs": 601 }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));

        // 缺 project → bad_param；坏 checks.jsonl → protocol_error。
        let r = post(&state, "/api/checks/run", json!({}));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = get(&state, "/api/checks");
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        fs::write(root.join(".archmap/checks.jsonl"), "{ broken\n").unwrap();
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"));
        let r = post(&state, "/api/checks/run", json!({ "project": key }));
        assert_eq!((r.status, error_code(&r)), (422, "protocol_error"), "记录损坏拒绝运行");
    }

    #[test]
    fn checks_run_timeout_kills_and_records_failure() {
        // Windows 基准环境用 ping 拖时间；非 Windows 跳过。
        if cfg!(not(windows)) {
            eprintln!("skip: 超时断言按 Windows 基准环境写");
            return;
        }
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        post(&state, "/api/feature/create", json!({ "project": key, "name": "功能一", "files": [] }));
        post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1", "check": "ping -n 60 127.0.0.1"
        }));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "timeout_secs": 1 }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["results"][0]["ok"], false);
        assert_eq!(r.body["results"][0]["timeout"], true);
        assert_eq!(r.body["results"][0]["exit"], Value::Null);
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "fail", "超时按失败记录");
    }

    /// 版本管理端到端（M2 第 5 轮·后半，PLAN §11.10）：写前快照 → 批次列表 → 读项 →
    /// 回收站反查 → 恢复 → 恢复后再恢复的往返；含内容去重、只读空表、恢复 404 与
    /// 写白名单 403、graph uncommitted 字段。
    #[test]
    fn history_snapshot_list_restore_round_trip() {
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        let am = root.join(".archmap");
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));

        // ---- init 只建骨架不建批次；首建快照的是建档前的空骨架；改写建批次 ----
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["total"], 0, "init 只建骨架无改写 → 空历史");
        assert_eq!(post(&state, "/api/feature/create", json!({ "project": key, "name": "功能一", "files": [] })).status, 200);
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], 1, "{}", r.body);
        assert_eq!(r.body["batches"][0]["op"], "feature/create", "首建快照的是建档前的空 features.json");
        assert_eq!(r.body["batches"][0]["files"][0]["path"], ".archmap/features.json");
        assert_eq!(r.body["batches"][0]["files"][0]["deleted_now"], false);
        assert_eq!(post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "name": "功能一改名" })).status, 200);
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], 2, "{}", r.body);
        assert_eq!(r.body["batches"][0]["op"], "feature/update", "新→旧");

        // ---- 内容去重：幂等空改写回一致内容 → 不新增批次 ----
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "ghost", "dir": "g/" }));
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        let n2 = r.body["total"].as_u64().unwrap();
        assert_eq!(n2, 3, "bind ghost → sources.json 内容变化 → 新批次");
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "ghost", "dir": null }));
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], n2 + 1, "解除绑定 → 内容变化 → 新批次");
        // 再解除一次：当前内容（无 ghost）≠ 最近一次快照（有 ghost）→ 仍建批次（去重只对最近快照）。
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "ghost", "dir": null }));
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], n2 + 2, "与最近快照不同 → 建批次");
        // 第三次解除：当前内容与最近一次快照一致 → 去重拦下，不建批次。
        post(&state, "/api/source/bind", json!({ "project": key, "lib": "ghost", "dir": null }));
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], n2 + 2, "幂等空改被内容去重拦下，不建批次");

        // ---- 任务三版：create（无批次）→ update ×2（两批次）→ 恢复第一版的往返 ----
        assert_eq!(post(&state, "/api/task/create", json!({ "project": key, "title": "第一版" })).status, 200);
        let task_path = am.join("tasks/t1.md");
        assert!(task_path.exists());
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        assert_eq!(r.body["total"], n2 + 2, "task/create 新文件无快照可保 → 不建批次（累计仍为 5）");
        assert_eq!(post(&state, "/api/task/update", json!({ "project": key, "id": "t1", "title": "第二版" })).status, 200);
        assert_eq!(post(&state, "/api/task/update", json!({ "project": key, "id": "t1", "title": "第三版" })).status, 200);
        assert!(fs::read_to_string(&task_path).unwrap().contains("第三版"));
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        let batches = r.body["batches"].as_array().unwrap();
        // 新→旧：取最旧的一枚 task/update 批次（内容 = 第一版写入前的原文）。
        let s1 = batches.iter().rev().find(|b| b["op"] == "task/update").expect("task/update 批次").clone();
        let s1_id = s1["id"].as_str().unwrap().to_string();
        let r = get(&state, &format!(
            "/api/history/item?project={}&id={}&path={}",
            enc(&key), enc(&s1_id), enc(".archmap/tasks/t1.md")
        ));
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(r.body["content"].as_str().unwrap().contains("第一版"), "批次内容 = 写入前的旧版");
        assert!(r.body["current"].as_str().unwrap().contains("第三版"), "current = 磁盘现状");
        // 恢复第一版：防误恢复批次保住第三版（内容不同于最近快照）。
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": s1_id, "path": ".archmap/tasks/t1.md" }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["restored"], json!([".archmap/tasks/t1.md"]));
        let guard_id = r.body["snapshot_id"].as_str().expect("有现存内容且不同 → 防误批次").to_string();
        assert!(fs::read_to_string(&task_path).unwrap().contains("第一版"), "整文件回到快照版本：{}", fs::read_to_string(&task_path).unwrap());
        // 恢复后再恢复的往返：恢复防误批次（第三版）→ 文件回第三版；防误快照这次保第一版。
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": guard_id }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(fs::read_to_string(&task_path).unwrap().contains("第三版"), "往返：撤销恢复");
        let guard2 = r.body["snapshot_id"].as_str().expect("第二枚防误批次（内容=第一版）").to_string();
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": guard2 }));
        assert_eq!(r.status, 200);
        assert!(fs::read_to_string(&task_path).unwrap().contains("第一版"), "第二层往返同样成立");
        // 再恢复回第三版（后续删除断言用第三版状态）。
        post(&state, "/api/task/update", json!({ "project": key, "id": "t1", "title": "第三版" }));

        // ---- 删除任务 → 批次入回收站（deleted_now=true）；item 读回原文与 null current ----
        assert_eq!(post(&state, "/api/task/delete", json!({ "project": key, "id": "t1" })).status, 200);
        assert!(!task_path.exists());
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        let del_batch = r.body["batches"].as_array().unwrap()
            .iter().find(|b| b["op"] == "task/delete").expect("task/delete 有批次").clone();
        assert_eq!(del_batch["files"][0]["path"], ".archmap/tasks/t1.md");
        assert_eq!(del_batch["files"][0]["deleted_now"], true, "文件已删 → 回收站态现算");
        let del_id = del_batch["id"].as_str().unwrap().to_string();
        let r = get(&state, &format!(
            "/api/history/item?project={}&id={}&path={}",
            enc(&key), enc(&del_id), enc(".archmap/tasks/t1.md")
        ));
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(r.body["content"].as_str().unwrap().contains("第三版"));
        assert_eq!(r.body["current"], Value::Null, "文件已删 → current null");

        // ---- 恢复已删文件（回收站一键恢复）：文件重建；无现存可保 → 防误批次为空 ----
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": del_id }));
        assert_eq!(r.status, 200, "{}", r.body);
        assert_eq!(r.body["restored"], json!([".archmap/tasks/t1.md"]));
        assert_eq!(r.body["snapshot_id"], Value::Null, "当前无文件可保 → 防误快照去重为空批次");
        assert!(task_path.exists(), "已删文件被重建");
        assert!(fs::read_to_string(&task_path).unwrap().contains("第三版"));
        // 回收站态随之退出：deleted_now 翻 false。
        let r = get(&state, &format!("/api/history?project={}", enc(&key)));
        let del_batch = r.body["batches"].as_array().unwrap()
            .iter().find(|b| b["id"] == del_id).unwrap().clone();
        assert_eq!(del_batch["files"][0]["deleted_now"], false);

        // ---- 恢复错误路径：不存在的批次 404；路径不在批次内 404；坏 id 400 ----
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": "20991231T000000000000Z" }));
        assert_eq!((r.status, error_code(&r)), (404, "history_not_found"));
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": del_id, "path": ".archmap/tasks/t9.md" }));
        assert_eq!((r.status, error_code(&r)), (404, "history_not_found"));
        let r = post(&state, "/api/history/restore", json!({ "project": key, "id": "../escape" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = get(&state, &format!(
            "/api/history/item?project={}&id={}&path={}",
            enc(&key), enc(&del_id), enc("../escape")
        ));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));

        // ---- 只读项目：history 空表 200 零写入；restore 404 零写入 ----
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("a.ts"), "x").unwrap();
        let rk = post(&state, "/api/project/open", json!({ "path": ro.path() })).body["project"].as_str().unwrap().to_string();
        let before = snapshot(ro.path());
        let r = get(&state, &format!("/api/history?project={}", enc(&rk)));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["total"], 0);
        let r = post(&state, "/api/history/restore", json!({ "project": rk, "id": "20260101T000000000000Z" }));
        assert_eq!((r.status, error_code(&r)), (404, "history_not_found"));
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入");

        // ---- 写白名单：名单外 restore 403 零写入 ----
        let home2 = tempfile::tempdir().unwrap();
        let cache2 = tempfile::tempdir().unwrap();
        let um2 = tempfile::tempdir().unwrap();
        let state2 = AppState::new(
            home2.path().to_path_buf(),
            "http://127.0.0.1:1".into(),
            cache2.keep(),
            um2.keep(),
            tempfile::tempdir().unwrap().keep(), // 临时 skill 安装基准目录
            Some(vec![key.clone()]),
        );
        let rk2 = post(&state2, "/api/project/open", json!({ "path": ro.path() })).body["project"].as_str().unwrap().to_string();
        let before = snapshot(ro.path());
        let r = post(&state2, "/api/history/restore", json!({ "project": rk2, "id": "20260101T000000000000Z" }));
        assert_eq!((r.status, error_code(&r)), (403, "write_forbidden"));
        assert_eq!(snapshot(ro.path()), before, "名单外 restore 零写入");

        // ---- graph meta 增 uncommitted（git 仓 ≥1：.archmap/ 未跟踪）----
        let r = get(&state, &format!("/api/graph?project={}&layers=feature&detail=dir", enc(&key)));
        assert!(r.body["uncommitted"].is_u64() && r.body["uncommitted"].as_u64().unwrap() >= 1, "{}", r.body);
    }

    /// M3 R5a（D26）：GET /api/replay 参数守卫 / 只读项目空表零写入 / 已初始化项目
    /// 写前快照重建（批次边界 + 同 at 两次逐字节一致 + 零写入）。
    #[test]
    fn replay_endpoint_guards_readonly_and_reconstruct() {
        let (_home, state) = new_state();
        // 参数守卫：缺 project / 缺 at / at 非法 → bad_param；POST → 405。
        assert_eq!(error_code(&get(&state, "/api/replay")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/replay?project=x")), "bad_param");
        assert_eq!(error_code(&get(&state, "/api/replay?project=x&at=not-a-time")), "bad_param");
        let r = route(&state, "POST", "/api/replay", b"{}");
        assert_eq!(r.status, 405, "{}", r.body);
        // 未打开项目 → project_not_open。
        let r = get(
            &state,
            &format!("/api/replay?project={}&at=2026-01-01T00:00:00Z", enc("D:/definitely-not-open-replay")),
        );
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));

        // 只读项目：全空 200 + 零写入不建骨架。
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("a.ts"), "x").unwrap();
        let rk = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let before = snapshot(ro.path());
        let r = get(&state, &format!("/api/replay?project={}&at=2026-01-01T00:00:00Z", enc(&rk)));
        assert_eq!(r.status, 200, "{}", r.body);
        assert!(r.body["features"].is_null() && r.body["layout"].is_null());
        for k in ["tasks", "specs", "pits", "memory", "health", "checks", "events", "gaps"] {
            assert_eq!(r.body[k], json!([]), "{k}");
        }
        assert!(r.body["effective_at"].is_null() && r.body["batch"].is_null());
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入、不建骨架");

        // 已初始化项目：feature/create 写前快照 → 三段边界（批次时刻 / 晚于最新 / 早于首批）。
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("lib")).unwrap();
        fs::write(proj.path().join("lib/a.ts"), "export const a = 1;\n").unwrap();
        let pk = post(&state, "/api/project/open", json!({ "path": proj.path() }))
            .body["project"].as_str().unwrap().to_string();
        post(&state, "/api/project/init", json!({ "path": proj.path() }));
        post(&state, "/api/feature/create", json!({ "project": pk, "name": "巡检", "files": ["lib/a.ts"] }));
        let r = get(&state, &format!("/api/history?project={}", enc(&pk)));
        let b1 = r.body["batches"][0].clone(); // 最新批次（feature/create）
        let at = b1["at"].as_str().unwrap().to_string();
        let before = snapshot(proj.path());

        // at = 批次时刻：写前快照 = feature/create 之前的空 features；effective_at = 批次 at。
        let target = format!("/api/replay?project={}&at={}", enc(&pk), enc(&at));
        let r1 = get(&state, &target);
        assert_eq!(r1.status, 200, "{}", r1.body);
        assert_eq!(r1.body["effective_at"], json!(at));
        assert_eq!(r1.body["batch"], b1["id"]);
        assert_eq!(r1.body["features"], json!([]), "写前快照口径：该批次记录改动之前的内容");
        // 同 at 两次调用逐字节一致（契约确定性断言的内核面）。
        let r2 = get(&state, &target);
        assert_eq!(
            serde_json::to_vec(&r1.body).unwrap(),
            serde_json::to_vec(&r2.body).unwrap(),
            "同 at 两次调用逐字节一致"
        );
        // at 晚于最新批次 → effective = 最新批次 + 写前快照口径 note（绝不猜补当前内容）。
        let r = get(&state, &format!("/api/replay?project={}&at=2099-01-01T00:00:00Z", enc(&pk)));
        assert_eq!(r.body["effective_at"], json!(at));
        assert_eq!(r.body["features"], json!([]));
        assert!(r.body["notes"].as_array().unwrap().iter().any(|n| {
            n.as_str().map_or(false, |s| s.contains("写前快照"))
        }), "{}", r.body);
        // at 早于首批次 → 全空 + no_material「该时段无留档」缺口。
        let r = get(&state, &format!("/api/replay?project={}&at=2000-01-01T00:00:00Z", enc(&pk)));
        assert!(r.body["effective_at"].is_null() && r.body["features"].is_null(), "{}", r.body);
        assert!(r.body["gaps"].as_array().unwrap().iter().any(|g| g["code"] == "no_material"), "{}", r.body);
        assert_eq!(snapshot(proj.path()), before, "回放全程零写入");
    }

    /// M3 R5c（D28）：GET /api/report 参数守卫 / 只读与空项目四件全零零写入 /
    /// 已初始化四件聚合（14 天与 7 天阈值两侧各取一件 + 手钉事件时刻的 recent7 新增层 +
    /// 健康四态计数与最近通过/失败时刻 + waive 翻转）/ 三件与收件箱规则**同源逐 id 一致**
    /// / 两次调用逐字节一致 / GET 全程零写入（30 天文档边界由 report.rs 纯函数夹具 +
    /// contract 夹具双守——单测里无法回拨真实文件 mtime）。
    #[test]
    fn report_endpoint_guards_aggregates_and_determinism() {
        use archmap_core::protocol::events::format_rfc3339_utc;
        let (_home, state) = new_state();
        // ---- 参数守卫：缺 project → bad_param；POST → 405；未打开 → project_not_open ----
        assert_eq!(error_code(&get(&state, "/api/report")), "bad_param");
        let r = route(&state, "POST", "/api/report", b"{}");
        assert_eq!(r.status, 405, "{}", r.body);
        let r = get(&state, &format!("/api/report?project={}", enc("D:/definitely-not-open-report")));
        assert_eq!((r.status, error_code(&r)), (404, "project_not_open"));

        // ---- 只读项目：四件全零 200 + 零写入不建骨架 ----
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("a.ts"), "x").unwrap();
        let rk = post(&state, "/api/project/open", json!({ "path": ro.path() }))
            .body["project"].as_str().unwrap().to_string();
        let before_ro = snapshot(ro.path());
        let r = get(&state, &format!("/api/report?project={}", enc(&rk)));
        assert_eq!(r.status, 200, "{}", r.body);
        for k in ["pass", "fail", "stale", "waived", "no_check"] {
            assert_eq!(r.body["health"][k], json!(0), "只读 health.{k}");
        }
        assert!(r.body["health"]["failed"].as_array().unwrap().is_empty());
        assert!(r.body["health"]["last_pass_at"].is_null() && r.body["health"]["last_fail_at"].is_null());
        for s in ["docs", "pits", "tasks"] {
            assert_eq!(r.body[s]["count"], json!(0), "{s}.count");
            assert_eq!(r.body[s]["recent7"], json!(0), "{s}.recent7");
            assert_eq!(r.body[s]["items"], json!([]), "{s}.items");
        }
        assert_eq!(snapshot(ro.path()), before_ro, "只读项目零写入");
        assert!(!ro.path().join(".archmap").exists(), "只读项目不建骨架");

        // ---- 已初始化夹具：四功能（两过检素材/一无命令/一零记录）+ 归属文档 + 两任务两坑 ----
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("lib")).unwrap();
        fs::write(proj.path().join("lib/a.ts"), "export const a = 1;\n").unwrap();
        fs::create_dir_all(proj.path().join("docs")).unwrap();
        fs::write(
            proj.path().join("docs/Ops.md"),
            "---\ntitle: 运维手册\nmounts: [F1]\n---\n正文\n",
        )
        .unwrap();
        let pk = post(&state, "/api/project/open", json!({ "path": proj.path() }))
            .body["project"].as_str().unwrap().to_string();
        post(&state, "/api/project/init", json!({ "path": proj.path() }));
        post(&state, "/api/feature/create",
             json!({"project": pk, "name": "巡检", "files": ["lib/a.ts"], "check": "git --version"}));
        post(&state, "/api/feature/create",
             json!({"project": pk, "name": "打包", "files": [], "check": "git no-such-subcommand"}));
        post(&state, "/api/feature/create", json!({"project": pk, "name": "无体检", "files": []}));
        post(&state, "/api/feature/create",
             json!({"project": pk, "name": "没跑过", "files": [], "check": "git --version"}));

        // checks.jsonl 手钉素材（不真跑命令：纯记录推导；at 取未来 → 文件 mtime 全不判改动）。
        let checks_path = proj.path().join(".archmap/checks.jsonl");
        let rec = |at: &str, feature: &str, ok: bool, files: Vec<&str>| -> Value {
            json!({
                "at": at, "feature": feature, "cmd": "git --version", "ok": ok,
                "timeout": false, "exit": if ok { 0 } else { 1 },
                "commit": null, "changed": [],
                "files": files.into_iter().collect::<Vec<_>>(),
            })
        };
        fs::write(
            &checks_path,
            format!(
                "{}\n{}\n",
                rec("2099-01-01T00:00:00Z", "F1", true, vec!["lib/a.ts"]),
                rec("2099-01-02T00:00:00Z", "F2", false, vec![]),
            ),
        )
        .unwrap();

        // 任务 / 坑夹具（t2 引用失联文档 → docref；p3 已修老坑不提醒）。
        let write_task = |id: &str, title: &str, docs: &[&str]| {
            let docs_list = docs.iter().map(|d| format!("\"{d}\"")).collect::<Vec<_>>().join(", ");
            fs::write(
                proj.path().join(format!(".archmap/tasks/{id}.md")),
                format!(
                    "---\nid: {id}\ntitle: {title}\ntype: 实现\nstage: 未开工\ntri: 可派发\n\
                     planned: []\nactual: []\nfiles: []\nagent: 待派发\ndocs: [{docs_list}]\n---\n正文\n"
                ),
            )
            .unwrap();
        };
        write_task("t1", "夜班编排", &[]);
        write_task("t2", "台账补录", &["docs/gone.md"]);
        let write_pit = |id: &str, state_str: &str| {
            fs::write(
                proj.path().join(format!(".archmap/pits/{id}.md")),
                format!(
                    "---\nid: {id}\ntitle: 坑{id}\nstate: {state_str}\nmounts: []\nsrc: 夹具\n\
                     verify: 0\nlife: 试用\nwhy: 夹具\nhow: 夹具\nvcmd: null\n---\n正文\n"
                ),
            )
            .unwrap();
        };
        write_pit("p1", "未修");
        write_pit("p2", "未修");
        write_pit("p3", "已修");

        // 事件时刻手钉（规则以最后一条事件记录起算——14 天与 7 天阈值两侧各一件）：
        // t1 = 7 天 +1 秒（成停滞且落 recent7 新增层）/ t2 = 6 天（不成停滞）；
        // p1 = 14 天 +1 秒（成提醒且 recent7）/ p2 = 13 天（不成提醒）。
        let now = now_epoch_secs();
        let ago = |days: i64, extra: i64| -> String {
            format_rfc3339_utc(
                std::time::UNIX_EPOCH + std::time::Duration::from_secs((now - days * 86_400 - extra) as u64),
            )
        };
        let ev_line = |at: String, kind: &str, id: &str| -> String {
            let mut refs = BTreeMap::new();
            refs.insert(kind.to_string(), json!(id));
            let ev = json!({ "at": at, "kind": kind, "actor": "夹具", "sum": "夹具记录", "refs": refs });
            format!("{ev}\n")
        };
        let mut ev_text = fs::read_to_string(proj.path().join(".archmap/events.jsonl")).unwrap();
        ev_text.push_str(&ev_line(ago(7, 1), "task", "t1"));
        ev_text.push_str(&ev_line(ago(6, 0), "task", "t2"));
        ev_text.push_str(&ev_line(ago(14, 1), "pit", "p1"));
        ev_text.push_str(&ev_line(ago(13, 0), "pit", "p2"));
        fs::write(proj.path().join(".archmap/events.jsonl"), ev_text).unwrap();

        // ---- 四件聚合 + 确定性 + 同源 + 零写入 ----
        let target = format!("/api/report?project={}", enc(&pk));
        let before = snapshot(proj.path());
        let r1 = get(&state, &target);
        assert_eq!(r1.status, 200, "{}", r1.body);

        // ① 体检汇总：四态计数 + 失败清单 + 最近通过/失败时刻。
        let h = &r1.body["health"];
        assert_eq!(h["pass"], json!(1), "{h}");
        assert_eq!(h["fail"], json!(1), "{h}");
        assert_eq!(h["stale"], json!(1), "F4 零记录 → 待复检：{h}");
        assert_eq!(h["waived"], json!(0), "{h}");
        assert_eq!(h["no_check"], json!(1), "F3 未配置体检命令：{h}");
        assert_eq!(h["failed"], json!([{ "id": "F2", "name": "打包" }]), "{h}");
        assert_eq!(h["last_pass_at"], json!("2099-01-01T00:00:00Z"), "{h}");
        assert_eq!(h["last_fail_at"], json!("2099-01-02T00:00:00Z"), "{h}");

        // ② 文档：归属文档全新鲜（>30 天边界纯函数与 contract 夹具双守）+ t2 失联 1 件。
        assert_eq!(r1.body["docs"]["count"], json!(1), "{}", r1.body["docs"]);
        assert_eq!(r1.body["docs"]["recent7"], json!(0), "失联无「成问题」时刻 → 只入现存");
        assert_eq!(r1.body["docs"]["items"][0]["kind"], json!("missing"));
        assert_eq!(r1.body["docs"]["items"][0]["id"], json!("docref:t2"));
        assert!(r1.body["docs"]["items"][0]["evidence"][0]
            .as_str()
            .unwrap()
            .contains("docs/gone.md"), "{}", r1.body["docs"]["items"][0]);

        // ③ 坑复核：14 天 +1 秒成提醒（13 天不成）、days=14、落 recent7。
        assert_eq!(r1.body["pits"]["count"], json!(1), "{}", r1.body["pits"]);
        assert_eq!(r1.body["pits"]["recent7"], json!(1), "{}", r1.body["pits"]);
        assert_eq!(r1.body["pits"]["items"][0]["id"], json!("pitverify:p1"), "{}", r1.body["pits"]);
        assert_eq!(r1.body["pits"]["items"][0]["days"], json!(14), "{}", r1.body["pits"]["items"][0]);

        // ④ 任务停滞：7 天 +1 秒成停滞（6 天不成）、days=7、落 recent7。
        assert_eq!(r1.body["tasks"]["count"], json!(1), "{}", r1.body["tasks"]);
        assert_eq!(r1.body["tasks"]["recent7"], json!(1), "{}", r1.body["tasks"]);
        assert_eq!(r1.body["tasks"]["items"][0]["id"], json!("taskstall:t1"), "{}", r1.body["tasks"]);
        assert_eq!(r1.body["tasks"]["items"][0]["days"], json!(7), "{}", r1.body["tasks"]["items"][0]);

        // 同源黑盒证明：三件 id 集合与 GET /api/inbox 同规则候选逐 id 一致（复用推导）。
        let inbox = get(&state, &format!("/api/inbox?project={}", enc(&pk)));
        let mut in_ids: BTreeSet<String> = BTreeSet::new();
        for c in inbox.body["candidates"].as_array().unwrap() {
            if matches!(c["type"].as_str(), Some("pitverify" | "taskstall" | "docref")) {
                in_ids.insert(c["id"].as_str().unwrap().to_string());
            }
        }
        let mut rep_ids: BTreeSet<String> = BTreeSet::new();
        for c in r1.body["pits"]["items"].as_array().unwrap() {
            rep_ids.insert(c["id"].as_str().unwrap().to_string());
        }
        for c in r1.body["tasks"]["items"].as_array().unwrap() {
            rep_ids.insert(c["id"].as_str().unwrap().to_string());
        }
        for c in r1.body["docs"]["items"].as_array().unwrap() {
            if c["kind"] == "missing" {
                rep_ids.insert(c["id"].as_str().unwrap().to_string());
            }
        }
        assert_eq!(in_ids.len(), 3, "{in_ids:?}");
        assert_eq!(rep_ids, in_ids, "周报三件与收件箱规则同源逐 id 一致");

        // 确定性：两次调用逐字节一致（响应无墙钟字段）。
        let r2 = get(&state, &target);
        assert_eq!(
            serde_json::to_vec(&r1.body).unwrap(),
            serde_json::to_vec(&r2.body).unwrap(),
            "同参数两次调用逐字节一致"
        );
        assert_eq!(snapshot(proj.path()), before, "GET /api/report 全程零写入");

        // ---- waive 翻转（同一健康推导）：F2 签字放行 → fail 0 / waived 1 / 失败清单空 ----
        let waiver = json!({
            "at": "2099-01-03T00:00:00Z", "feature": "F2", "kind": "waiver", "acceptance": null,
            "waiver": { "reason": "夹具放行", "by": "tester" }, "ref": "2099-01-02T00:00:00Z",
        });
        let mut text = fs::read_to_string(&checks_path).unwrap();
        text.push_str(&format!("{waiver}\n"));
        fs::write(&checks_path, text).unwrap();
        let before_w = snapshot(proj.path());
        let r3 = get(&state, &target);
        assert_eq!(r3.status, 200, "{}", r3.body);
        let h3 = &r3.body["health"];
        assert_eq!(h3["fail"], json!(0), "{h3}");
        assert_eq!(h3["waived"], json!(1), "已豁免单列不算通过：{h3}");
        assert_eq!(h3["pass"], json!(1), "{h3}");
        assert_eq!(h3["failed"], json!([]), "豁免后失败清单空：{h3}");
        assert_eq!(snapshot(proj.path()), before_w, "waive 后的 GET 同样零写入");

        // ---- 空项目（已初始化、零素材）：四件全零 ----
        let empty_proj = tempfile::tempdir().unwrap();
        fs::write(empty_proj.path().join("a.ts"), "x").unwrap();
        let ek = post(&state, "/api/project/open", json!({ "path": empty_proj.path() }))
            .body["project"].as_str().unwrap().to_string();
        post(&state, "/api/project/init", json!({ "path": empty_proj.path() }));
        let re = get(&state, &format!("/api/report?project={}", enc(&ek)));
        assert_eq!(re.status, 200, "{}", re.body);
        for k in ["pass", "fail", "stale", "waived", "no_check"] {
            assert_eq!(re.body["health"][k], json!(0), "空项目 health.{k}");
        }
        for s in ["docs", "pits", "tasks"] {
            assert_eq!(re.body[s]["count"], json!(0), "空项目 {s}.count");
            assert_eq!(re.body[s]["recent7"], json!(0), "空项目 {s}.recent7");
            assert_eq!(re.body[s]["items"], json!([]), "空项目 {s}.items");
        }
    }

    /// git 夹具仓（已初始化 .archmap）：a.ts→b.ts→c.ts import 链 + keep.ts；
    /// F1「链上层」挂 a.ts+b.ts，F2「链下层」挂 c.ts（受影响功能命中的两档：0 层 / 引用方层）。
    fn diff_repo() -> (tempfile::TempDir, std::path::PathBuf, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(&root).args(args).output().unwrap()
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "t"]);
        fs::write(root.join("a.ts"), "import { b } from './b.ts';\nexport const a = 1;\n").unwrap();
        fs::write(root.join("b.ts"), "import { c } from './c.ts';\nexport const b = 2;\n").unwrap();
        fs::write(root.join("c.ts"), "export const c = 3;\n").unwrap();
        fs::write(root.join("keep.ts"), "export const k = 4;\n").unwrap();
        fs::create_dir_all(root.join(".archmap")).unwrap();
        fs::write(
            root.join(".archmap/features.json"),
            r#"{"version":0,"features":[{"id":"F1","name":"链上层","files":["a.ts","b.ts"]},{"id":"F2","name":"链下层","files":["c.ts"]}]}"#,
        )
        .unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "base"]);
        let base = std::process::Command::new("git").arg("-C").arg(&root)
            .args(["rev-parse", "HEAD"]).output().unwrap();
        let base = String::from_utf8_lossy(&base.stdout).trim().to_string();
        (dir, root, base, String::new())
    }

    #[test]
    fn diff_param_and_readonly_and_nongit_guards() {
        let (_home, state) = new_state();
        assert_eq!(error_code(&route(&state, "POST", "/api/diff/affected", b"")), "bad_json");
        assert_eq!(error_code(&post(&state, "/api/diff/affected", json!({}))), "bad_param");
        assert_eq!(
            error_code(&post(&state, "/api/diff/affected", json!({ "project": "x", "mode": "bogus" }))),
            "bad_param"
        );
        assert_eq!(error_code(&get(&state, "/api/diff/affected")), "method_not_allowed");
        let missing = std::env::temp_dir().join("archmap-diff-unopened");
        assert_eq!(
            error_code(&post(&state, "/api/diff/affected", json!({ "project": missing }))),
            "project_not_open"
        );

        // 只读项目（无 .archmap/）：403 diff_readonly、零写入、不建骨架（checks_run 同款先例）。
        let ro = tempfile::tempdir().unwrap();
        fs::write(ro.path().join("a.ts"), "export const a = 1;\n").unwrap();
        let rk = post(&state, "/api/project/open", json!({ "path": ro.path() })).body["project"]
            .as_str()
            .unwrap()
            .to_string();
        let before = snapshot(ro.path());
        let r = post(&state, "/api/diff/affected", json!({ "project": rk }));
        assert_eq!((r.status, error_code(&r)), (403, "diff_readonly"), "{:?}", r.body);
        assert_eq!(snapshot(ro.path()), before, "只读项目零写入");
        assert!(!ro.path().join(".archmap").exists(), "不建骨架");

        // 已初始化但非 git 仓：400 diff_no_git（显式报错而非假装空集）。
        let ng = tempfile::tempdir().unwrap();
        fs::write(ng.path().join("a.ts"), "export const a = 1;\n").unwrap();
        post(&state, "/api/project/open", json!({ "path": ng.path() }));
        post(&state, "/api/project/init", json!({ "path": ng.path() }));
        let nk = path_string(ng.path());
        let r = post(&state, "/api/diff/affected", json!({ "project": nk }));
        assert_eq!((r.status, error_code(&r)), (400, "diff_no_git"), "{:?}", r.body);

        // commits 模式缺 from/to → bad_param（用上面的非 git 仓会在 git 闸门先拒，这里换 git 仓形态校验由 diff_repo 用例覆盖）。
        let r = post(&state, "/api/diff/affected", json!({ "project": nk, "mode": "commits" }));
        assert_eq!(error_code(&r), "diff_no_git");
    }

    #[test]
    fn diff_worktree_and_commits_ranges() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (_dir, root, base, _) = diff_repo();
        let (_home, state) = new_state();
        let key = post(&state, "/api/project/open", json!({ "path": root })).body["project"]
            .as_str()
            .unwrap()
            .to_string();

        // ---- 干净工作区：空集 200 而非错误（契约口径）----
        let r = post(&state, "/api/diff/affected", json!({ "project": key }));
        assert_eq!(r.status, 200, "{:?}", r.body);
        assert_eq!(r.body["mode"], "worktree");
        assert_eq!(r.body["changed"], json!([]));
        assert_eq!(r.body["changed_offgraph"], json!([]));
        assert_eq!(r.body["affected"], json!([]));
        assert_eq!(r.body["features"], json!([]));
        assert_eq!(r.body["rescan"], false);

        // ---- 工作区改动：改 c.ts（被 b 引用，入边闭包可达 a）+ 新增未跟踪 d.ts（d 引用 c，
        // d 自身无引用方）——入边闭包（D34）：改 c 点亮 b(1)、a(2) ----
        fs::write(root.join("c.ts"), "export const c = 42;\n").unwrap();
        fs::write(root.join("d.ts"), "import { c } from './c.ts';\nexport const d = 5;\n").unwrap();
        let r = post(&state, "/api/diff/affected", json!({ "project": key }));
        assert_eq!(r.status, 200, "{:?}", r.body);
        assert_eq!(r.body["changed"], json!(["c.ts", "d.ts"]));
        // 未入图的 d.ts 先走既有增量扫描再点亮（D14）：rescan=true，扫描后仍不在图内的如实报 offgraph。
        assert_eq!(r.body["rescan"], true, "{:?}", r.body);
        assert_eq!(r.body["changed_offgraph"], json!([]), "d.ts 应已入图");
        // 入边闭包逐值（多源头先到先定）：c 被引用 → b(1)；b 被引用 → a(2)；d 无引用方、
        // c 引用的（改动文件的依赖）不亮。
        assert_eq!(r.body["affected"], json!([{"path": "b.ts", "hop": 1}, {"path": "a.ts", "hop": 2}]), "{:?}", r.body);
        // 受影响功能：F2 挂 c(改动集本体，0 层)、F1 挂 b(1)/a(2) 取最小 1 层；按层数升序。
        assert_eq!(
            r.body["features"],
            json!([{"id": "F2", "name": "链下层", "hop": 0}, {"id": "F1", "name": "链上层", "hop": 1}]),
            "{:?}", r.body
        );
        // 扫描确实落进会话：graph 里能看到 d.ts（UI 重读后新卡可点亮）。
        let g = get(&state, &graph_target(&key, "&layers=code&detail=file"));
        let keys: Vec<&str> = g.body["nodes"].as_array().unwrap().iter().filter_map(|n| n["key"].as_str()).collect();
        assert!(keys.contains(&"file:d.ts"), "{keys:?}");
        let _ = &g;

        // ---- 提交范围：提交上述改动后 base..HEAD = [c.ts, d.ts]，闭包同值、不重扫 ----
        let run = |args: &[&str]| {
            std::process::Command::new("git").arg("-C").arg(&root).args(args).output().unwrap()
        };
        run(&["add", "-A"]);
        run(&["commit", "-qm", "edit c + add d"]);
        let head = String::from_utf8_lossy(&run(&["rev-parse", "HEAD"]).stdout).trim().to_string();
        let r = post(
            &state,
            "/api/diff/affected",
            json!({ "project": key, "mode": "commits", "from": base, "to": head }),
        );
        assert_eq!(r.status, 200, "{:?}", r.body);
        assert_eq!(r.body["mode"], "commits");
        assert_eq!(r.body["range"], json!({ "from": base, "to": head }));
        assert_eq!(r.body["changed"], json!(["c.ts", "d.ts"]));
        assert_eq!(r.body["rescan"], false, "提交范围模式不触发重扫");
        assert_eq!(r.body["affected"], json!([{"path": "b.ts", "hop": 1}, {"path": "a.ts", "hop": 2}]));
        // 同提交自比 → 空集而非错误。
        let r = post(
            &state,
            "/api/diff/affected",
            json!({ "project": key, "mode": "commits", "from": base, "to": base }),
        );
        assert_eq!(r.status, 200);
        assert_eq!(r.body["changed"], json!([]));
        assert_eq!(r.body["affected"], json!([]));

        // ---- 坏引用与 flag 注入 → bad_param（不执行任何 git 写面）----
        for bad in [
            json!({ "project": key, "mode": "commits", "from": "deadbeef", "to": head }),
            json!({ "project": key, "mode": "commits", "from": "--output=/tmp/evil", "to": head }),
            json!({ "project": key, "mode": "commits", "from": base, "to": "-M" }),
            json!({ "project": key, "mode": "commits", "from": "a b", "to": head }),
        ] {
            let r = post(&state, "/api/diff/affected", bad.clone());
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{bad}");
        }
        assert!(!Path::new("/tmp/evil").exists(), "flag 注入没有产生文件写入");
    }

    // ==== M3 R1a（D32）：acceptance[] 与 covers 写侧 ====

    /// feature/update `acceptance` 三态：数组整体替换（id 生成/自带/重复）、source 格式
    /// 三规则、check 安全校验、null 清除、失败零写入零入史、graph 原样透出。
    #[test]
    fn feature_update_acceptance_tri_state_and_guards() {
        let (_home, state) = new_state();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        let r = post(&state, "/api/feature/create", json!({
            "project": root, "name": "功能一", "files": ["lib/a.ts"]
        }));
        assert_eq!(r.status, 200, "{r:?}");

        // 数组整体替换：id 可省（引擎编 A1、A2 单调递增）、check 过安全校验。
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [
                { "text": "搜索命中后高亮", "source": "docs/specs/search.md#验收-高亮" },
                { "id": "A2", "text": "体检命令可运行", "source": "specs/x.md#a2", "check": "node --version" }
            ]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let resolved = r.body["acceptance"].as_array().unwrap();
        assert_eq!(resolved.len(), 2, "响应回 resolved 条目（含引擎生成的 id）");
        assert_eq!(resolved[0]["id"], "A1");
        assert_eq!(resolved[1]["id"], "A2");
        assert_eq!(resolved[1]["check"], "node --version");
        assert_eq!(resolved[0]["check"], json!(null), "无自动化条目 check=null");
        let fp = root.join(".archmap/features.json");
        let file: Value = serde_json::from_str(&fs::read_to_string(&fp).unwrap()).unwrap();
        let list = file["features"][0]["acceptance"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["source"], "docs/specs/search.md#验收-高亮");
        assert!(!list[0].get("check").is_some(), "无自动化条目不落 check 键");

        // graph 原样透出 acceptance（owner 同款「features 原样返回」口径）。
        let r = get(&state, &graph_target(&path_string(root), "&layers=feature"));
        let gf = r.body["features"].as_array().unwrap();
        assert_eq!(gf[0]["acceptance"].as_array().unwrap().len(), 2);

        // 二次写入：引擎编号接着现有条目单调递增（现有人工 id A9 → 生成 A10）。
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [
                { "id": "A9", "text": "人工编号", "source": "s.md#a9" },
                { "text": "引擎接号", "source": "s.md#gen" }
            ]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let resolved = r.body["acceptance"].as_array().unwrap();
        assert_eq!((resolved[0]["id"].as_str(), resolved[1]["id"].as_str()), (Some("A9"), Some("A10")));

        // id 本批次重复 → bad_param 零写入（含入史零批次）。
        let before = snapshot(root);
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [
                { "id": "A1", "text": "x", "source": "s.md#1" },
                { "id": "A1", "text": "y", "source": "s.md#2" }
            ]
        }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "id 重复");
        assert_eq!(snapshot(root), before, "失败零写入零入史");

        // source 格式三规则（D32 修订条款）：空串 / 无 # / 空段，各 bad_param。
        for bad_source in ["", "no-hash-path.md", "s.md#", "#anchor", "a#b#c"] {
            let r = post(&state, "/api/feature/update", json!({
                "project": root, "id": "F1",
                "acceptance": [{ "text": "t", "source": bad_source }]
            }));
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "source={bad_source:?}");
        }
        // 合法格式（中文锚点、路径含点）通过；磁盘不存在的引用允许（不校验存在性）。
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [{ "text": "t", "source": "docs/proto/proto-x.html#点此交互" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        // 合法写入后的新锚点：之后的失败全部零写入零入史。
        let before = snapshot(root);
        // text 缺失 / check 非法 → bad_param。
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [{ "source": "s.md#1" }]
        }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "text 缺失");
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [{ "text": "t", "source": "s.md#1", "check": "a && b" }]
        }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "check 注入形态");
        assert_eq!(snapshot(root), before, "以上失败全部零写入零入史");

        // null 清除：键从文件消失（0.2.0 形态回归）。
        let r = post(&state, "/api/feature/update", json!({ "project": root, "id": "F1", "acceptance": null }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["acceptance"], json!(null));
        let text = fs::read_to_string(&fp).unwrap();
        assert!(!text.contains("acceptance"), "清除后不落该键：{text}");
        // 缺省不动：不传 acceptance 不改变现有条目。
        post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [{ "text": "t", "source": "s.md#1" }]
        }));
        let r = post(&state, "/api/feature/update", json!({ "project": root, "id": "F1", "note": "备注更新" }));
        assert_eq!(r.status, 200);
        assert!(!r.body.get("acceptance").is_some(), "未点名 acceptance 不回该键");
        let file: Value = serde_json::from_str(&fs::read_to_string(&fp).unwrap()).unwrap();
        assert_eq!(file["features"][0]["acceptance"].as_array().unwrap().len(), 1, "缺省不动");
        // 点名不存在的功能 → feature_not_found（acceptance 校验先于条目查找）。
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F9", "acceptance": [{ "text": "t", "source": "s.md#1" }]
        }));
        assert_eq!((r.status, error_code(&r)), (404, "feature_not_found"));
    }

    /// task create·update `covers`：格式校验、引用存在校验、三态、读侧容忍失联。
    #[test]
    fn task_covers_validation_and_tri_state() {
        let (_home, state) = new_state();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        // 先写验收条目（采纳链路纪律：先条目再任务）。
        let r = post(&state, "/api/feature/create", json!({ "project": root, "name": "功能一", "files": [] }));
        assert_eq!(r.status, 200);
        let r = post(&state, "/api/feature/update", json!({
            "project": root, "id": "F1",
            "acceptance": [{ "text": "条目一", "source": "s.md#1" }, { "text": "条目二", "source": "s.md#2" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");

        // create 带 covers（合法）→ 落键。
        let r = post(&state, "/api/task/create", json!({
            "project": root, "title": "任务一", "covers": ["F1:A1"]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let tid = r.body["id"].as_str().unwrap().to_string();
        let text = fs::read_to_string(root.join(format!(".archmap/tasks/{tid}.md"))).unwrap();
        assert!(text.contains("covers: [F1:A1]\n"), "{text}");

        // create 格式非法 / 引用不存在 → bad_param 零写入（任务文件未创建）。
        for bad in [
            json!(["F1A1"]),       // 无冒号
            json!(["F1:A1:X"]),    // 两个冒号
            json!(["F1:"]),        // 空段
            json!([""]),           // 空项
            json!(["F9:A1"]),      // 功能不存在
            json!(["F1:A9"]),      // 条目不存在
        ] {
            let r = post(&state, "/api/task/create", json!({ "project": root, "title": "坏任务", "covers": bad }));
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "covers={bad}");
            assert!(!root.join(".archmap/tasks/t2.md").exists(), "失败零写入");
        }

        // update 三态：设置 / 清除 / 缺省不动。
        let r = post(&state, "/api/task/update", json!({
            "project": root, "id": tid, "covers": ["F1:A1", "F1:A2"]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let text = fs::read_to_string(root.join(format!(".archmap/tasks/{tid}.md"))).unwrap();
        assert!(text.contains("covers: [F1:A1, F1:A2]\n"), "{text}");
        let r = post(&state, "/api/task/update", json!({ "project": root, "id": tid, "covers": null }));
        assert_eq!(r.status, 200, "{r:?}");
        let text = fs::read_to_string(root.join(format!(".archmap/tasks/{tid}.md"))).unwrap();
        assert!(text.contains("covers: null\n"), "显式清除落 covers: null：{text}");
        let r = get(&state, &format!("/api/tasks?project={}", enc(&path_string(root))));
        let tasks = r.body["tasks"].as_array().unwrap();
        assert!(tasks[0].get("covers").is_none(), "covers: null 读侧归一未声明（不透出）");
        // update 引用不存在 → bad_param 零写入。
        let before = snapshot(root);
        let r = post(&state, "/api/task/update", json!({ "project": root, "id": tid, "covers": ["F1:A9"] }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        assert_eq!(snapshot(root), before);

        // 读侧容忍失联引用：手编 covers 引用不存在的条目 → GET 原样透出。
        let tpath = root.join(format!(".archmap/tasks/{tid}.md"));
        let good = fs::read_to_string(&tpath).unwrap();
        let hand = good.replace("covers: null", "covers: [F99:A9]");
        fs::write(&tpath, hand).unwrap();
        let r = get(&state, &format!("/api/tasks?project={}", enc(&path_string(root))));
        assert_eq!(r.body["tasks"][0]["covers"], json!(["F99:A9"]), "失联引用原样返回");
    }

    // ==== M3 R1a（D32/D33）：checks/run 点名验收条目 + checks/waive 豁免 ====

    /// checks/run `acceptance` 点名：条目级记录带 acceptance 字段、事件 refs.acceptance、
    /// acceptance_not_found、条目无 check → bad_param、单点名无 feature → bad_param。
    #[test]
    fn checks_run_acceptance_naming() {
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        post(&state, "/api/feature/create", json!({ "project": key, "name": "功能一", "files": ["lib/a.ts"] }));
        let r = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1",
            "acceptance": [
                { "id": "A1", "text": "可自动验收", "source": "s.md#1", "check": "git status --porcelain" },
                { "id": "A2", "text": "人工验收", "source": "s.md#2" }
            ]
        }));
        assert_eq!(r.status, 200, "{r:?}");

        // 单点名 acceptance 无 feature → bad_param（条目 id 功能内唯一，须双点名）。
        let r = post(&state, "/api/checks/run", json!({ "project": key, "acceptance": "A1" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "acceptance 须与 feature 同给");
        // 点名不存在的条目 → acceptance_not_found；不存在的功能 → feature_not_found。
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A9" }));
        assert_eq!((r.status, error_code(&r)), (404, "acceptance_not_found"));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F9", "acceptance": "A1" }));
        assert_eq!((r.status, error_code(&r)), (404, "feature_not_found"));
        // 条目未配置 check（人工验收）→ bad_param（零运行零写入）。
        let before = snapshot(root);
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A2" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "人工验收条目无命令可运行");
        assert_eq!(snapshot(root), before);

        // 点名 A1（带 check）→ 条目级记录（acceptance=A1、cmd=条目命令）+ check 事件带
        // refs.acceptance、sum 标注「验收 A1·功能一」。
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A1" }));
        assert_eq!(r.status, 200, "{r:?}");
        let rec = &r.body["results"][0];
        assert_eq!(rec["acceptance"], "A1");
        assert_eq!(rec["cmd"], "git status --porcelain");
        assert_eq!(rec["ok"], true);
        let (entries, total) = read_entries(&root.join(".archmap/checks.jsonl")).unwrap();
        assert_eq!((entries.len(), total), (1, 1));
        assert_eq!(entries[0].run().unwrap().acceptance.as_deref(), Some("A1"));
        assert_eq!(entries[0].run().unwrap().kind, "run");
        let ev = get(&state, &events_target(&key, ""));
        let e = &ev.body["events"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(e["kind"], "check");
        assert_eq!(e["refs"]["acceptance"], "A1");
        assert!(e["sum"].as_str().unwrap().contains("验收 A1·功能一"), "{}", e["sum"]);
        // 功能级 run-all 不跑条目（条目 check 只在显式点名时运行，D32）。
        let r = post(&state, "/api/checks/run", json!({ "project": key }));
        assert_eq!(r.body["ran"], 0, "F1 功能级未配置 check、条目不参与 run-all：{:?}", r.body);
        // 手编 features.json 的条目 check 注入组合形态 → 运行闸门照拦。
        let fp = root.join(".archmap/features.json");
        let good = fs::read_to_string(&fp).unwrap();
        fs::write(&fp, good.replace("git status --porcelain", "git status; echo pwned")).unwrap();
        let before = snapshot(root);
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A1" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "条目命令运行前安全校验");
        assert_eq!(snapshot(root), before);
        fs::write(&fp, good).unwrap();
        // 失败的条目运行 → fail 记录照落（为豁免测试铺垫形态）。
        post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1",
            "acceptance": [{ "id": "A1", "text": "可自动验收", "source": "s.md#1", "check": "git definitively-not-a-subcommand" }]
        }));
        let r = post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A1" }));
        assert_eq!(r.status, 200);
        assert_eq!(r.body["results"][0]["ok"], false);
    }

    /// checks/waive 全链路（D33）：前置判定表四分支、豁免记录字节与事件、已豁免不复绿、
    /// 新改动回待复检、复检红灯可再豁免（ref 指新红灯）、失败零写入零入史、只读拒绝。
    #[test]
    fn checks_waive_preconditions_record_and_lifecycle() {
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        post(&state, "/api/feature/create", json!({ "project": key, "name": "功能一", "files": ["lib/a.ts"] }));
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git status --porcelain" }));
        let log = root.join(".archmap/checks.jsonl");

        // 缺参：缺 project / 缺 reason → bad_param。
        let r = post(&state, "/api/checks/waive", json!({}));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F1" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "reason 必填非空");
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F9", "reason": "x" }));
        assert_eq!((r.status, error_code(&r)), (404, "feature_not_found"));

        // 只读项目 → 403 check_readonly（不建骨架；点名形态同拒绝）。
        let ro = tempfile::tempdir().unwrap();
        post(&state, "/api/project/open", json!({ "path": ro.path() }));
        let ro_key = path_string(ro.path());
        let before = snapshot(ro.path());
        let r = post(&state, "/api/checks/waive", json!({ "project": ro_key, "feature": "F1", "reason": "x" }));
        assert_eq!((r.status, error_code(&r)), (403, "check_readonly"));
        assert_eq!(snapshot(ro.path()), before, "只读零写入不建骨架");

        // 无记录（还没跑）→ bad_param 零写入零入史（点名不存在的条目 → acceptance_not_found）。
        let before = snapshot(root);
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F1", "reason": "x" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "无记录无红灯");
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F1", "acceptance": "A9", "reason": "x" }));
        assert_eq!((r.status, error_code(&r)), (404, "acceptance_not_found"));
        assert_eq!(snapshot(root), before);

        // 通过 → bad_param（无生效红灯）。
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F1", "reason": "x" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "通过态无可豁免");

        // 红灯 → waive 成功：豁免记录落 checks.jsonl（D33 记录形态）+ waive 事件 +
        // GET 健康态 = waived（last_ok=null、waiver 携带 by/reason）。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git definitively-not-a-subcommand" }));
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let (entries, _) = read_entries(&log).unwrap();
        let red_at = entries.last().unwrap().at().to_string();
        let before = snapshot(root);
        let r = post(&state, "/api/checks/waive", json!({
            "project": key, "feature": "F1",
            "reason": "外部依赖临时不可用，先放行", "by": "张三"
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["waiver"]["kind"], "waiver");
        assert_eq!(r.body["waiver"]["acceptance"], json!(null), "功能级豁免显式 null");
        assert_eq!(r.body["waiver"]["waiver"]["by"], "张三");
        assert_eq!(r.body["waiver"]["ref"], red_at, "ref 指向被豁免红灯记录的 at");
        assert_ne!(snapshot(root), before, "豁免写入了 checks.jsonl 与 events.jsonl");
        // 记录字节：D33 形态逐段核对（acceptance 显式 null、waiver 内嵌、ref 落键）。
        let text = fs::read_to_string(&log).unwrap();
        let waiver_line = text.lines().last().unwrap();
        assert!(waiver_line.starts_with("{\"at\":\""), "{waiver_line}");
        assert!(waiver_line.contains("\"kind\":\"waiver\""));
        assert!(waiver_line.contains("\"acceptance\":null"));
        assert!(waiver_line.contains("\"waiver\":{\"reason\":\"外部依赖临时不可用，先放行\",\"by\":\"张三\"}"));
        assert!(waiver_line.contains(&format!("\"ref\":\"{red_at}\"")));
        // waive 事件：sum 白话 + refs 摘要。
        let ev = get(&state, &events_target(&key, ""));
        let e = &ev.body["events"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(e["kind"], "waive");
        assert_eq!(e["refs"]["feature"], "F1");
        assert_eq!(e["refs"]["by"], "张三");
        assert_eq!(e["refs"]["ref"], red_at);
        assert!(e["sum"].as_str().unwrap().contains("『功能一』体检红灯已签字放行"), "{}", e["sum"]);
        // 健康态：已豁免（不复绿）；GET 响应 features[].waiver 携带签字摘要。
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        let f = &r.body["features"][0];
        assert_eq!(f["state"], "waived", "{}", r.body);
        assert_eq!(f["last_ok"], json!(null));
        assert_eq!(f["waiver"]["by"], "张三");
        assert_eq!(f["waiver"]["reason"], "外部依赖临时不可用，先放行");

        // 连续 waive → bad_param（已有生效豁免，不跳过往前找旧红灯）。
        let r = post(&state, "/api/checks/waive", json!({ "project": key, "feature": "F1", "reason": "再放一次" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));

        // 豁免后的新改动（mtime 晚于红灯）→ 待复检（回待复检而非保持已豁免/复绿）。
        std::thread::sleep(std::time::Duration::from_millis(1200));
        fs::write(root.join("lib/a.ts"), "export const a = 2;\n").unwrap();
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "stale", "豁免后新改动 → 待复检");
        // 复检又红灯 → 回 fail，可再次豁免（新 ref 指新红灯记录）。
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "fail", "复检红灯 → 回 fail");
        let (entries, _) = read_entries(&log).unwrap();
        let red2_at = entries.last().unwrap().at().to_string();
        assert_ne!(red2_at, red_at);
        let r = post(&state, "/api/checks/waive", json!({
            "project": key, "feature": "F1", "reason": "同一原因继续放行"
            // by 缺省 → 引擎落档「用户」
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["waiver"]["waiver"]["by"], "用户", "by 缺省落「用户」");
        assert_eq!(r.body["waiver"]["ref"], red2_at, "第二次豁免绑定新红灯");
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        assert_eq!(r.body["features"][0]["state"], "waived");

        // 复检通过 → 归绿（绿灯语义只属于真实通过；豁免不再展示）。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git status --porcelain" }));
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let r = get(&state, &format!("/api/checks?project={}", enc(&key)));
        let f = &r.body["features"][0];
        assert_eq!(f["state"], "pass");
        assert!(f.get("waiver").is_none() || f["waiver"].is_null(), "复检通过后不展示旧豁免");

        // 条目级豁免（acceptance 点名）：条目红灯 → 条目级豁免记录（acceptance 落条目 id）。
        post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1",
            "acceptance": [{ "id": "A1", "text": "可自动验收", "source": "s.md#1", "check": "git definitively-not-a-subcommand" }]
        }));
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1", "acceptance": "A1" }));
        let (entries, _) = read_entries(&log).unwrap();
        let entry_red_at = entries.last().unwrap().at().to_string();
        let r = post(&state, "/api/checks/waive", json!({
            "project": key, "feature": "F1", "acceptance": "A1",
            "reason": "条目级放行", "by": "李四"
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["waiver"]["acceptance"], "A1");
        assert_eq!(r.body["waiver"]["ref"], entry_red_at);
        // 条目级豁免不影响功能级判定（功能级此刻无记录段内红灯，功能级 waive 仍按功能子流判）。
        let text = fs::read_to_string(&log).unwrap();
        assert!(text.contains("\"acceptance\":\"A1\""), "{text}");
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        let wev = events.iter().rev().find(|e| e["kind"] == "waive").unwrap();
        assert_eq!(wev["refs"]["acceptance"], "A1");
        // 空白 by → 落「用户」（缺省兜底）。
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git definitively-not-a-subcommand" }));
        post(&state, "/api/checks/run", json!({ "project": key, "feature": "F1" }));
        let r = post(&state, "/api/checks/waive", json!({
            "project": key, "feature": "F1", "reason": "  ", "by": "  "
        }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "reason 空白即缺参（by 空白才兜底）");
        let r = post(&state, "/api/checks/waive", json!({
            "project": key, "feature": "F1", "reason": "空白 by 兜底", "by": " "
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["waiver"]["waiver"]["by"], "用户");
    }

    // ==== M3 R3a（D24/D31）：claim/submit 状态机 + 完工证据严格清单与引擎复跑判定 ====

    /// claim 状态机（D24）：前置校验（tri=可派发 且 agent=待派发/空）不满足 → 409
    /// `task_state_conflict` 零写入；通过 → agent+stage=实现中 写回 + `task` 事件（sum
    /// 「领取任务」）+ 响应内嵌工单上下文包（workorder 现算字段）；重复领取与经办不一致
    /// 的提交同码拒绝；webmcp `claim_task` 转发同一处理函数。
    #[test]
    fn task_claim_state_machine_and_preconditions() {
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        assert_eq!(
            post(&state, "/api/feature/create", json!({ "project": key, "name": "采集", "files": ["lib/a.ts"] })).status,
            200
        );
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git --version" }));
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "领取演练", "tri": "可派发", "planned": ["F1"]
        }));
        let t1 = r.body["id"].as_str().unwrap().to_string();
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "待分诊任务", "tri": "待分诊", "planned": ["F1"]
        }));
        let t2 = r.body["id"].as_str().unwrap().to_string();
        let t1_path = root.join(format!(".archmap/tasks/{t1}.md"));
        let t1_before = fs::read(&t1_path).unwrap();

        // claim 前置不满足（tri≠可派发）→ task_state_conflict 零写入。
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": t2 }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "{r:?}");
        // 未领取就 submit → task_state_conflict（stage≠实现中，不进 D31 复跑）。
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": t1,
            "evidence": [{ "cmd": "git --version", "exit": 0, "note": "会话日志 line 1" }]
        }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "{r:?}");
        assert_eq!(fs::read(&t1_path).unwrap(), t1_before, "拒绝零写入");

        // claim 成功：agent+stage=实现中 写回 + 领取事件 + 响应内嵌工单包（现算同 workorder）。
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": t1, "claimant": "鲸α" }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["agent"], "鲸α");
        assert_eq!(r.body["stage"], "实现中");
        assert_eq!(r.body["workorder"]["task"]["id"], t1);
        assert_eq!(r.body["workorder"]["task"]["agent"], "鲸α", "内嵌工单包 = 现算最新态");
        let checks = r.body["workorder"]["checks"].as_array().unwrap();
        assert_eq!(checks.len(), 1, "体检基线：planned 功能 F1 配了 check");
        assert_eq!(checks[0]["check"], "git --version");
        assert_eq!(r.body["workorder"]["pits"].as_array().unwrap().len(), 0);
        let text = fs::read_to_string(&t1_path).unwrap();
        assert!(text.contains("agent: 鲸α\n") && text.contains("stage: 实现中\n"), "{text}");
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        assert_eq!(events.last().unwrap()["sum"], "领取任务「领取演练」");

        // 重复领取 / 经办不一致的提交 → 同码 task_state_conflict（D24）。
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": t1, "claimant": "鲸β" }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "已领不能再领");
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": t1, "claimant": "鲸β",
            "evidence": [{ "cmd": "git --version", "exit": 0, "note": "会话日志 line 2" }]
        }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "submit 与 claimant 不一致拒绝");

        // webmcp `claim_task` 转发同一处理函数（前置校验同一套）。
        let r = post(&state, "/api/dev/tool", json!({
            "name": "claim_task", "args": { "project": key, "id": t2, "claimant": "鲸γ" }
        }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "t2 待分诊不可领：{r:?}");
        post(&state, "/api/task/update", json!({ "project": key, "id": t2, "tri": "可派发" }));
        let r = post(&state, "/api/dev/tool", json!({
            "name": "claim_task", "args": { "project": key, "id": t2, "claimant": "鲸γ" }
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["stage"], "实现中");
        assert_eq!(r.body["workorder"]["task"]["id"], t2);
    }

    /// submit 证据清单（D31 严格清单 + 引用式 + 反收据）与引擎逐条复跑判定：清单校验反例
    /// （无清单/空清单/缺 cmd/缺 exit/exit 非整数/缺 note=无命令输出引用/声明集外命令/
    /// 非对象行/timeout 越界/无作用范围工单）全拒且零子进程零写入；复跑判定反例（失败行、
    /// 复跑超时）→ `accepted:false` 不置待验收（任务 md 零改动，checks.jsonl 真记录）；
    /// 申报与复跑不一致在 check 事件 sum 如实标注；全过 → 待验收 + evidence 落档（键序
    /// cmd/exit/at/ref/note）+ 条目级记录带 acceptance；webmcp `submit_result` 同函数。
    #[test]
    fn task_submit_evidence_validation_and_rerun_judgment() {
        // 超时断言用 ping 拖时间（Windows 基准环境）；非 Windows 跳过该段。
        let (_home, state) = new_state();
        let (dir, key) = git_project();
        let root = dir.path();
        let log = root.join(".archmap").join(CHECKS_FILE);
        post(&state, "/api/project/open", json!({ "path": root }));
        post(&state, "/api/project/init", json!({ "path": root }));
        assert_eq!(
            post(&state, "/api/feature/create", json!({ "project": key, "name": "采集", "files": ["lib/a.ts"] })).status,
            200
        );
        post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "check": "git --version" }));
        // 验收条目 A1（covers 命中）：条目级 check 同命令（声明集两行同 cmd，命中按序取第一条）。
        let r = post(&state, "/api/feature/update", json!({
            "project": key, "id": "F1",
            "acceptance": [{ "text": "条目一", "source": "s1.md#1", "check": "git --version" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        // F2 配注定失败的命令（失败行反例素材）。
        assert_eq!(
            post(&state, "/api/feature/create", json!({
                "project": key, "name": "失败功能", "files": [], "check": "git definitively-not-a-subcommand"
            })).status,
            200
        );
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "完工证据", "tri": "可派发", "planned": ["F1"], "covers": ["F1:A1"]
        }));
        let t1 = r.body["id"].as_str().unwrap().to_string();
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "失败演练", "tri": "可派发", "planned": ["F2"]
        }));
        let t3 = r.body["id"].as_str().unwrap().to_string();
        let r = post(&state, "/api/task/create", json!({ "project": key, "title": "无范围", "tri": "可派发" }));
        let t4 = r.body["id"].as_str().unwrap().to_string();
        for tid in [&t1, &t3, &t4] {
            assert_eq!(
                post(&state, "/api/task/claim", json!({ "project": key, "id": tid, "claimant": "鲸α" })).status,
                200
            );
        }
        let t1_path = root.join(format!(".archmap/tasks/{t1}.md"));
        let t3_path = root.join(format!(".archmap/tasks/{t3}.md"));
        let t1_before = fs::read(&t1_path).unwrap();
        let t3_before = fs::read(&t3_path).unwrap();
        let rows = |log: &std::path::Path| read_entries(log).unwrap().0.len();

        // ---- 清单校验反例：全拒（bad_param），零子进程（checks.jsonl 行数不变）零写入 ----
        let bad_bodies: Vec<(&str, Value)> = vec![
            ("无清单", json!({ "project": key, "id": t1, "claimant": "鲸α" })),
            ("空清单", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [] })),
            ("缺 cmd", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "exit": 0, "note": "x" }] })),
            ("缺 exit", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "cmd": "git --version", "note": "x" }] })),
            ("exit 非整数", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "cmd": "git --version", "exit": "0", "note": "x" }] })),
            ("缺 note（无命令输出引用，反收据）", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "cmd": "git --version", "exit": 0 }] })),
            ("note 空白（反收据）", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "cmd": "git --version", "exit": 0, "note": "  " }] })),
            ("声明集外命令", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": [{ "cmd": "git --versionx", "exit": 0, "note": "x" }] })),
            ("非对象行", json!({ "project": key, "id": t1, "claimant": "鲸α", "evidence": ["字符串"] })),
            ("timeout_secs 0", json!({ "project": key, "id": t1, "claimant": "鲸α", "timeout_secs": 0, "evidence": [{ "cmd": "git --version", "exit": 0, "note": "x" }] })),
            ("timeout_secs 601", json!({ "project": key, "id": t1, "claimant": "鲸α", "timeout_secs": 601, "evidence": [{ "cmd": "git --version", "exit": 0, "note": "x" }] })),
        ];
        let rows_before = rows(&log);
        for (name, body) in &bad_bodies {
            let r = post(&state, "/api/task/submit", body.clone());
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{name}: {r:?}");
        }
        // 无作用范围工单（planned/actual/covers 皆空）→ bad_param（工单必须先声明）。
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": t4, "claimant": "鲸α",
            "evidence": [{ "cmd": "git --version", "exit": 0, "note": "x" }]
        }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "无作用范围：{r:?}");
        assert_eq!(rows(&log), rows_before, "清单校验失败零子进程（checks.jsonl 零新增）");
        assert_eq!(fs::read(&t1_path).unwrap(), t1_before, "清单校验失败任务 md 零写入");

        // ---- 复跑判定反例：失败行 → accepted:false 不置待验收（任务 md 零改动、记录真留）----
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": t3, "claimant": "鲸α",
            "evidence": [{ "cmd": "git definitively-not-a-subcommand", "exit": 0, "note": "会话日志 line 9" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["accepted"], false);
        assert_eq!(r.body["stage"], "实现中", "失败不置待验收");
        assert_eq!(r.body["results"][0]["ok"], false);
        assert_eq!(r.body["results"][0]["timeout"], false);
        assert_eq!(r.body["results"][0]["mismatch"], true, "申报 0 与引擎复跑不一致");
        assert_eq!(fs::read(&t3_path).unwrap(), t3_before, "失败任务 md 零改动");
        let (entries, _) = read_entries(&log).unwrap();
        let last = entries.last().unwrap().run().unwrap();
        assert!(!last.ok && last.feature == "F2", "复跑即真实体检运行：checks.jsonl 如实追加");
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        let check_ev = events.iter().rev().find(|e| e["kind"] == "check").unwrap();
        assert!(check_ev["sum"].as_str().unwrap().contains("不一致"), "sum 如实标注：{}", check_ev["sum"]);
        assert_eq!(check_ev["refs"]["task"], t3);

        // ---- 复跑判定反例：复跑超时 → accepted:false、timeout:true 不置待验收（Windows）----
        if cfg!(windows) {
            assert_eq!(
                post(&state, "/api/feature/create", json!({
                    "project": key, "name": "超时功能", "files": [], "check": "ping -n 60 127.0.0.1"
                })).status,
                200
            );
            let r = post(&state, "/api/task/create", json!({
                "project": key, "title": "超时演练", "tri": "可派发", "planned": ["F3"]
            }));
            let t5 = r.body["id"].as_str().unwrap().to_string();
            post(&state, "/api/task/claim", json!({ "project": key, "id": t5, "claimant": "鲸α" }));
            let t5_path = root.join(format!(".archmap/tasks/{t5}.md"));
            let t5_before = fs::read(&t5_path).unwrap();
            let r = post(&state, "/api/task/submit", json!({
                "project": key, "id": t5, "claimant": "鲸α", "timeout_secs": 1,
                "evidence": [{ "cmd": "ping -n 60 127.0.0.1", "exit": 0, "note": "会话日志 line 7" }]
            }));
            assert_eq!(r.status, 200, "{r:?}");
            assert_eq!(r.body["accepted"], false);
            assert_eq!(r.body["results"][0]["timeout"], true);
            assert_eq!(r.body["results"][0]["exit"], Value::Null);
            assert_eq!(fs::read(&t5_path).unwrap(), t5_before, "超时同样不置待验收、任务 md 零改动");
        }

        // ---- 正例：全过 → 待验收 + evidence 落档（申报值只比对，判定以复跑为准）----
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": t1, "claimant": "鲸α",
            "evidence": [{ "cmd": "git --version", "exit": 5, "note": "会话日志 line 3" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        assert_eq!(r.body["accepted"], true);
        assert_eq!(r.body["stage"], "待验收");
        assert_eq!(r.body["results"][0]["ok"], true);
        assert_eq!(r.body["results"][0]["exit"], 0);
        assert_eq!(r.body["results"][0]["mismatch"], true, "申报 5 ≠ 复跑 0，如实标注不采信");
        assert_eq!(r.body["results"][0]["ref"], "F1:A1", "covers 顺序命中条目级（同 cmd 取第一条）");
        // evidence 落档最终清单（键序 cmd/exit/at/ref/note；exit = 引擎复跑值）。
        let (_p, doc) = find_task(root, &t1).unwrap().unwrap();
        let t = Task::from_doc(&doc, &t1);
        assert_eq!(t.stage, "待验收");
        let items = t.evidence.expect("evidence 落档");
        assert_eq!(items.len(), 1);
        let v: Value = serde_json::from_str(&items[0]).expect("单行 JSON");
        assert_eq!(v["cmd"], "git --version");
        assert_eq!(v["exit"], 0, "落档引擎复跑值（以引擎为准）");
        assert_eq!(v["ref"], "F1:A1");
        assert_eq!(v["note"], "会话日志 line 3");
        assert!(v["at"].as_str().unwrap().len() > 10);
        // 条目级记录带 acceptance 字段（covers 命中）。
        let (entries, _) = read_entries(&log).unwrap();
        let last = entries.last().unwrap().run().unwrap();
        assert!(last.ok && last.acceptance.as_deref() == Some("A1") && last.feature == "F1");
        let ev = get(&state, &events_target(&key, ""));
        let events = ev.body["events"].as_array().unwrap();
        assert_eq!(events.last().unwrap()["sum"], "提交待验收「完工证据」");
        let check_ev = events.iter().rev().find(|e| e["kind"] == "check").unwrap();
        assert!(check_ev["sum"].as_str().unwrap().contains("不一致"));
        // 待验收之后再 submit → task_state_conflict（stage≠实现中）；webmcp submit_result 同函数。
        let r = post(&state, "/api/dev/tool", json!({
            "name": "submit_result", "args": {
                "project": key, "id": t1, "claimant": "鲸α",
                "evidence": [{ "cmd": "git --version", "exit": 0, "note": "x" }]
            }
        }));
        assert_eq!((r.status, error_code(&r)), (409, "task_state_conflict"), "已完成态不受理再提交：{r:?}");
    }

    // ==== 0.1.1 铺垫·事件归因：写端点可选 actor + 领取事件 refs.agent + events kind 过滤 ====

    /// 末条事件（先断言 kind 与 actor 再返回，供调用方继续核对 refs/sum）。
    fn last_event_of(state: &AppState, key: &str, kind: &str, actor: &str) -> Value {
        let r = get(state, &events_target(key, ""));
        assert_eq!(r.status, 200, "{r:?}");
        let events = r.body["events"].as_array().expect("events 数组");
        let last = events.last().expect("至少一条事件").clone();
        assert_eq!(last["kind"], kind, "末条事件 kind：{last:?}");
        assert_eq!(last["actor"], actor, "末条事件 actor：{last:?}");
        last
    }

    /// 归因夹具：已初始化的 git 临时项目（F1 带体检命令与验收条目 A1、F2、F3 待删）。
    fn attribution_project(state: &AppState) -> (tempfile::TempDir, String) {
        let (dir, key) = git_project();
        let root = dir.path();
        assert_eq!(post(state, "/api/project/open", json!({ "path": root })).status, 200);
        assert_eq!(post(state, "/api/project/init", json!({ "path": root })).status, 200);
        assert_eq!(
            post(state, "/api/feature/create", json!({
                "project": key, "name": "采集", "files": ["lib/a.ts"], "check": "git --version"
            }))
            .status,
            200
        );
        assert_eq!(
            post(state, "/api/feature/update", json!({
                "project": key, "id": "F1",
                "acceptance": [{ "text": "可自动验收", "source": "s.md#1", "check": "git --version" }]
            }))
            .status,
            200
        );
        assert_eq!(
            post(state, "/api/feature/create", json!({ "project": key, "name": "导出", "files": [] })).status,
            200
        );
        assert_eq!(
            post(state, "/api/feature/create", json!({ "project": key, "name": "待删", "files": [] })).status,
            200
        );
        (dir, key)
    }

    /// 不带 actor 的旧客户端：所有追加事件的写端点仍落「你」——零破坏的底。
    #[test]
    fn write_actor_absent_still_defaults_to_you() {
        let (_home, state) = new_state();
        let (dir, key) = attribution_project(&state);
        let _root = dir.path();

        // feature / flow / workspace / source
        let r = post(&state, "/api/feature/update", json!({ "project": key, "id": "F1", "note": "旧客户端" }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "feature", "你");
        let r = post(
            &state,
            "/api/features/flow",
            json!({ "project": key, "upserts": [{ "id": "e1", "from": "F1", "to": "F2" }] }),
        );
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "flow", "你");
        let r = post(&state, "/api/workspace/save", json!({
            "project": key, "name": "旧客户端现场",
            "projects": [{ "path": key, "camera": { "x": 0.0, "y": 0.0, "z": 1.0 },
                           "layers": ["feature"], "mode": "badge" }]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "workspace", "你");
        let r = post(&state, "/api/workspace/delete", json!({ "project": key, "name": "旧客户端现场" }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "workspace", "你");
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": "docs" }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "source", "你");
        let r = post(&state, "/api/source/bind", json!({ "project": key, "lib": "docs", "dir": null }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "source", "你");

        // task：create / update / claim（refs.agent = 缺省经办「agent」）/ submit / delete
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "旧客户端任务", "tri": "可派发", "planned": ["F1"], "covers": ["F1:A1"]
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let tid = r.body["id"].as_str().unwrap().to_string();
        last_event_of(&state, &key, "task", "你");
        let r = post(&state, "/api/task/update", json!({ "project": key, "id": tid, "title": "旧客户端任务·改" }));
        assert_eq!(r.status, 200, "{r:?}");
        let ev = last_event_of(&state, &key, "task", "你");
        assert!(ev["refs"].get("agent").is_none(), "非领取事件不落 agent 键：{ev:?}");
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": tid }));
        assert_eq!(r.status, 200, "{r:?}");
        let ev = last_event_of(&state, &key, "task", "你");
        assert_eq!(ev["refs"]["agent"], "agent", "不带 claimant → 缺省经办「agent」仍进 refs.agent");
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": tid,
            "evidence": [{ "cmd": "git --version", "exit": 0, "note": "会话日志 line 1" }]
        }));
        assert_eq!(r.body["accepted"], true, "{r:?}");
        let evs = get(&state, &events_target(&key, "")).body["events"].as_array().unwrap().clone();
        let check_ev = evs.iter().rev().find(|e| e["kind"] == "check").unwrap();
        assert_eq!(check_ev["actor"], "你", "submit 复跑的 check 事件缺省署名：{check_ev:?}");
        last_event_of(&state, &key, "task", "你");
        let r = post(&state, "/api/task/delete", json!({ "project": key, "id": tid }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "task", "你");

        // spec / pit / memory / prefs / inbox / check / waive
        for (path, body, kind) in [
            ("/api/spec/create", json!({ "project": key, "title": "旧客户端需求" }), "spec"),
            ("/api/pit/create", json!({ "project": key, "title": "旧客户端坑" }), "pit"),
            ("/api/memory/create", json!({ "project": key, "title": "旧客户端记忆" }), "memory"),
            ("/api/memory/prefs", json!({ "project": key, "learn_paused": true }), "memory"),
            ("/api/inbox/dismiss", json!({ "project": key, "id": "legacy-c1", "title": "旧候选" }), "inbox"),
            ("/api/checks/run", json!({ "project": key, "feature": "F1" }), "check"),
        ] {
            let r = post(&state, path, body);
            assert_eq!(r.status, 200, "{path}：{r:?}");
            last_event_of(&state, &key, kind, "你");
        }
        // 空白 actor 与缺省同义。
        let r = post(&state, "/api/feature/delete", json!({ "project": key, "id": "F3", "actor": "   " }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "feature", "你");
        // 收件箱提交沿用既有 by（先例模板），不受影响。
        let r = post(&state, "/api/inbox/submit", json!({
            "project": key, "kind": "harvest", "title": "旧客户端采收",
            "payload": { "items": [{ "kind": "todo", "title": "x" }] }
        }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "inbox", "agent");
    }

    /// actor 透传覆盖每一个追加事件的写端点（26 个端点）：给出即落、trim、超长拒绝零写入。
    #[test]
    fn write_actor_passthrough_covers_every_event_endpoint() {
        let (_home, state) = new_state();
        let (dir, key) = attribution_project(&state);
        let root = dir.path();
        // n0 = 夹具建库产生的事件条数（那几条署名「你」）；此后每一条都必须是「阿鲸」。
        let n0 = get(&state, &events_target(&key, "")).body["total"].as_u64().unwrap() as usize;
        // say：发写请求 → 断言 200 → 断言末条事件 kind 与署名 → 回响应。
        let say = |path: &str, body: Value, kind: &str, actor: &str| -> Reply {
            let r = post(&state, path, body);
            assert_eq!(r.status, 200, "{path}：{r:?}");
            last_event_of(&state, &key, kind, actor);
            r
        };

        // feature：create / update / delete
        let r = say(
            "/api/feature/create",
            json!({ "project": key, "name": "署名演练", "files": [], "actor": "阿鲸" }),
            "feature",
            "阿鲸",
        );
        let fid = r.body["id"].as_str().unwrap().to_string();
        say(
            "/api/feature/update",
            json!({ "project": key, "id": fid, "note": "改备注", "actor": "  阿鲸  " }),
            "feature",
            "阿鲸",
        );
        say(
            "/api/feature/delete",
            json!({ "project": key, "id": fid, "actor": "阿鲸" }),
            "feature",
            "阿鲸",
        );
        // flow（一次请求一条批次事件）
        say(
            "/api/features/flow",
            json!({ "project": key, "actor": "阿鲸",
                    "upserts": [{ "id": "e1", "from": "F1", "to": "F2", "label": "采集→导出" }] }),
            "flow",
            "阿鲸",
        );
        // reanchor：磁盘改名后确认映射（有实际应用才追加事件）
        fs::rename(root.join("lib/a.ts"), root.join("lib/b.ts")).unwrap();
        say(
            "/api/reanchor/confirm",
            json!({ "project": key, "mappings": [{ "from": "lib/a.ts", "to": "lib/b.ts" }], "actor": "阿鲸" }),
            "reanchor",
            "阿鲸",
        );
        // workspace：save / delete
        say(
            "/api/workspace/save",
            json!({ "project": key, "name": "署名现场", "actor": "阿鲸",
                    "projects": [{ "path": key, "camera": { "x": 0.0, "y": 0.0, "z": 1.0 },
                                   "layers": ["feature"], "mode": "badge" }] }),
            "workspace",
            "阿鲸",
        );
        say(
            "/api/workspace/delete",
            json!({ "project": key, "name": "署名现场", "actor": "阿鲸" }),
            "workspace",
            "阿鲸",
        );
        // source：绑定与解除绑定走同一端点（dir:null 解除）
        say(
            "/api/source/bind",
            json!({ "project": key, "lib": "docs", "dir": "docs", "actor": "阿鲸" }),
            "source",
            "阿鲸",
        );
        say(
            "/api/source/bind",
            json!({ "project": key, "lib": "docs", "dir": null, "actor": "阿鲸" }),
            "source",
            "阿鲸",
        );
        // task：create / update / claim（refs.agent = 经办人）/ submit（check 与 task 同署名）/ delete
        let r = say(
            "/api/task/create",
            json!({ "project": key, "title": "署名任务", "tri": "可派发", "planned": ["F1"],
                    "covers": ["F1:A1"], "actor": "阿鲸" }),
            "task",
            "阿鲸",
        );
        let tid = r.body["id"].as_str().unwrap().to_string();
        say(
            "/api/task/update",
            json!({ "project": key, "id": tid, "title": "署名任务·改", "actor": "阿鲸" }),
            "task",
            "阿鲸",
        );
        say(
            "/api/task/claim",
            json!({ "project": key, "id": tid, "claimant": "鲸α", "actor": "阿鲸" }),
            "task",
            "阿鲸",
        );
        let claim_ev = {
            let evs = get(&state, &events_target(&key, "")).body["events"].as_array().unwrap().clone();
            evs.last().unwrap().clone()
        };
        assert_eq!(claim_ev["sum"], "领取任务「署名任务·改」");
        assert_eq!(claim_ev["refs"]["task"], tid.as_str());
        assert_eq!(claim_ev["refs"]["agent"], "鲸α", "领取事件带经办人：{claim_ev:?}");
        // webmcp 转发面同款（args 原样转交处理函数）。
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "转发任务", "tri": "可派发", "planned": ["F1"], "actor": "阿鲸"
        }));
        let tid2 = r.body["id"].as_str().unwrap().to_string();
        let r = post(&state, "/api/dev/tool", json!({
            "name": "claim_task", "args": { "project": key, "id": tid2, "claimant": "鲸β", "actor": "阿鲸" }
        }));
        assert_eq!(r.status, 200, "{r:?}");
        let ev = last_event_of(&state, &key, "task", "阿鲸");
        assert_eq!(ev["refs"]["agent"], "鲸β");
        say(
            "/api/task/delete",
            json!({ "project": key, "id": tid2, "actor": "阿鲸" }),
            "task",
            "阿鲸",
        );
        let r = post(&state, "/api/task/submit", json!({
            "project": key, "id": tid, "claimant": "鲸α", "actor": "阿鲸",
            "evidence": [{ "cmd": "git --version", "exit": 0, "note": "会话日志 line 1" }]
        }));
        assert_eq!(r.body["accepted"], true, "{r:?}");
        {
            let evs = get(&state, &events_target(&key, "")).body["events"].as_array().unwrap().clone();
            let check_ev = evs.iter().rev().find(|e| e["kind"] == "check").unwrap();
            assert_eq!(check_ev["actor"], "阿鲸", "submit 复跑的 check 事件同署名：{check_ev:?}");
            assert_eq!(check_ev["refs"]["task"], tid.as_str());
            let last = evs.last().unwrap();
            assert_eq!(
                (last["kind"].as_str(), last["actor"].as_str(), last["sum"].as_str()),
                (Some("task"), Some("阿鲸"), Some("提交待验收「署名任务·改」"))
            );
        }
        say(
            "/api/task/delete",
            json!({ "project": key, "id": tid, "actor": "阿鲸" }),
            "task",
            "阿鲸",
        );
        // spec / pit / memory：create / update / delete
        let r = say("/api/spec/create", json!({ "project": key, "title": "署名需求", "actor": "阿鲸" }), "spec", "阿鲸");
        let sid = r.body["id"].as_str().unwrap().to_string();
        say("/api/spec/update", json!({ "project": key, "id": sid, "title": "署名需求·改", "actor": "阿鲸" }), "spec", "阿鲸");
        say("/api/spec/delete", json!({ "project": key, "id": sid, "actor": "阿鲸" }), "spec", "阿鲸");
        let r = say("/api/pit/create", json!({ "project": key, "title": "署名坑", "actor": "阿鲸" }), "pit", "阿鲸");
        let pid = r.body["id"].as_str().unwrap().to_string();
        say("/api/pit/update", json!({ "project": key, "id": pid, "title": "署名坑·改", "actor": "阿鲸" }), "pit", "阿鲸");
        say("/api/pit/delete", json!({ "project": key, "id": pid, "actor": "阿鲸" }), "pit", "阿鲸");
        let r = say(
            "/api/memory/create",
            json!({ "project": key, "title": "署名记忆", "actor": "阿鲸" }),
            "memory",
            "阿鲸",
        );
        let mid = r.body["id"].as_str().unwrap().to_string();
        say(
            "/api/memory/update",
            json!({ "project": key, "id": mid, "title": "署名记忆·改", "actor": "阿鲸" }),
            "memory",
            "阿鲸",
        );
        say("/api/memory/delete", json!({ "project": key, "id": mid, "actor": "阿鲸" }), "memory", "阿鲸");
        // memory/prefs（开关真变才追加）
        say(
            "/api/memory/prefs",
            json!({ "project": key, "learn_paused": true, "actor": "阿鲸" }),
            "memory",
            "阿鲸",
        );
        // inbox/dismiss
        say(
            "/api/inbox/dismiss",
            json!({ "project": key, "id": "actor-c1", "title": "署名候选", "actor": "阿鲸" }),
            "inbox",
            "阿鲸",
        );
        // checks/run（F1 通过）与 checks/waive（F2 先跑出红灯再签字；签字人 by 与署名 actor 分工）
        say("/api/checks/run", json!({ "project": key, "feature": "F1", "actor": "阿鲸" }), "check", "阿鲸");
        say(
            "/api/feature/update",
            json!({ "project": key, "id": "F2", "check": "git definitively-not-a-subcommand", "actor": "阿鲸" }),
            "feature",
            "阿鲸",
        );
        say(
            "/api/checks/run",
            json!({ "project": key, "feature": "F2", "actor": "阿鲸" }),
            "check",
            "阿鲸",
        );
        let ev = last_event_of(&state, &key, "check", "阿鲸");
        assert_eq!(ev["refs"]["result"], "fail");
        say(
            "/api/checks/waive",
            json!({ "project": key, "feature": "F2", "reason": "署名演练放行", "by": "李四", "actor": "阿鲸" }),
            "waive",
            "阿鲸",
        );
        let evs = get(&state, &events_target(&key, "")).body["events"].as_array().unwrap().clone();
        let wev = evs.last().unwrap();
        assert_eq!(wev["refs"]["by"], "李四", "签字人照旧进 refs.by：{wev:?}");
        // 全量核对：夹具之后追加的每一条事件署名都是「阿鲸」，夹具那几条仍是「你」。
        assert!(evs.len() > n0);
        assert!(evs[..n0].iter().all(|e| e["actor"] == "你"), "{:?}", &evs[..n0]);
        assert!(evs[n0..].iter().all(|e| e["actor"] == "阿鲸"), "{:?}", &evs[n0..]);
        // 事件种类覆盖面：26 个写端点（绑定/解除绑定同端点）对应的 12 种事件 kind 全部在场。
        for kind in [
            "feature", "flow", "reanchor", "workspace", "source", "task", "spec", "pit", "memory",
            "inbox", "check", "waive",
        ] {
            assert!(evs[n0..].iter().any(|e| e["kind"] == kind), "缺 {kind} 事件的署名覆盖");
        }

        // 超长 actor → bad_param 零写入零入史（校验先于任何落盘）。
        let too_long = "长".repeat(MAX_TEXT_LEN + 1);
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "待领取", "tri": "可派发", "planned": ["F1"], "actor": "阿鲸"
        }));
        let claimable = r.body["id"].as_str().unwrap().to_string();
        let events_path = root.join(".archmap/events.jsonl");
        for (path, body) in [
            ("/api/feature/create", json!({ "project": key, "name": "超长署名", "files": [], "actor": too_long })),
            ("/api/task/create", json!({ "project": key, "title": "超长署名", "actor": too_long })),
            ("/api/task/claim", json!({ "project": key, "id": claimable, "actor": too_long })),
            ("/api/inbox/dismiss", json!({ "project": key, "id": "too-long", "actor": too_long })),
            ("/api/checks/run", json!({ "project": key, "feature": "F1", "actor": too_long })),
        ] {
            let before = snapshot(root);
            let events_before = fs::read(&events_path).unwrap();
            let r = post(&state, path, body);
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{path}：{r:?}");
            assert!(r.body["error"]["message"].as_str().unwrap().contains("actor"), "{r:?}");
            assert_eq!(snapshot(root), before, "{path} 超长 actor 零写入");
            assert_eq!(fs::read(&events_path).unwrap(), events_before, "{path} 超长 actor 零入史");
        }
        // 拒绝之后工单仍可领（前置校验没有被污染）。
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": claimable, "claimant": "鲸γ" }));
        assert_eq!(r.status, 200, "{r:?}");
        last_event_of(&state, &key, "task", "你");
        // actor 不算可更新字段：只带 actor 的 update 仍按「至少提供一个可更新字段」拒绝。
        for (path, id) in [
            ("/api/feature/update", json!("F1")),
            ("/api/task/update", json!(claimable)),
            ("/api/spec/update", json!("sX")),
            ("/api/pit/update", json!("pX")),
            ("/api/memory/update", json!("mX")),
        ] {
            let r = post(&state, path, json!({ "project": key, "id": id, "actor": "阿鲸" }));
            assert_eq!((r.status, error_code(&r)), (400, "bad_param"), "{path}：{r:?}");
            assert!(
                r.body["error"]["message"].as_str().unwrap().contains("至少提供一个可更新字段"),
                "{path}：{r:?}"
            );
        }
    }

    /// `kind` 过滤是纯读扩展：只筛 events、`total` 口径不变（游标上界）、零写入、只读项目恒空。
    #[test]
    fn events_kind_filter_is_a_pure_read_extension() {
        let (_home, state) = new_state();
        let (dir, key) = attribution_project(&state);
        let root = dir.path();
        let r = post(&state, "/api/task/create", json!({
            "project": key, "title": "游标演练", "tri": "可派发", "planned": ["F1"]
        }));
        let tid = r.body["id"].as_str().unwrap().to_string();
        let r = post(&state, "/api/task/claim", json!({ "project": key, "id": tid, "claimant": "鲸α" }));
        assert_eq!(r.status, 200, "{r:?}");

        let all = get(&state, &events_target(&key, "")).body;
        let events = all["events"].as_array().unwrap().clone();
        let total = all["total"].as_u64().unwrap();
        assert_eq!(events.len() as u64, total);
        assert!(total >= 5, "夹具至少 5 条事件：{events:?}");
        let count_of = |k: &str| events.iter().filter(|e| e["kind"] == k).count();
        assert!(count_of("task") >= 2 && count_of("feature") >= 3, "{events:?}");

        let before = snapshot(root);
        // kind=task：只回 task、与全量里的 task 子序列逐条同序同值、total 不变。
        let body = get(&state, &events_target(&key, "&kind=task")).body;
        assert_eq!(body["total"], total, "total 仍是文件内总条数（游标上界）");
        let got = body["events"].as_array().unwrap();
        assert!(got.iter().all(|e| e["kind"] == "task"));
        assert_eq!(got.len(), count_of("task"));
        let want: Vec<&Value> = events.iter().filter(|e| e["kind"] == "task").collect();
        assert!(got.iter().zip(want.iter()).all(|(a, b)| a == *b), "过滤不改事件内容与顺序");
        // 领取事件带 refs.agent——外部消费者只读 task 事件即知工单在谁手里。
        let claim = got.iter().rev().find(|e| e["sum"].as_str().unwrap().starts_with("领取任务")).unwrap();
        assert_eq!((claim["refs"]["task"].as_str(), claim["refs"]["agent"].as_str()), (Some(tid.as_str()), Some("鲸α")));

        // kind=feature 同理。
        let body = get(&state, &events_target(&key, "&kind=feature")).body;
        let got = body["events"].as_array().unwrap();
        assert_eq!(body["total"], total);
        assert_eq!(got.len(), count_of("feature"));
        assert!(got.iter().all(|e| e["kind"] == "feature"));

        // 未出现过的种类：空表、total 不变、不报错（读取容忍未来种类同口径）。
        let body = get(&state, &events_target(&key, "&kind=no-such-kind")).body;
        assert_eq!(body["events"].as_array().unwrap().len(), 0);
        assert_eq!(body["total"], total);
        // 精确匹配（区分大小写）：拼错/大小写不符 = 空表，不替调用方猜。
        let body = get(&state, &events_target(&key, "&kind=TASK")).body;
        assert_eq!(body["events"].as_array().unwrap().len(), 0);
        // 空白 = 不过滤（与缺省同形）。
        let blank = get(&state, &("/api/events?project=".to_string() + &enc(&key) + "&kind=")).body;
        assert_eq!(blank, all, "空白 kind 等价缺省");

        // since 与 kind 叠加：游标先切、过滤后筛；total 仍是全量上界 → 轮询不漏游标。
        // since = 已消费条数：消费到首个 task 事件（含）为止 → 其后的 task 事件少一条。
        let first_task = events.iter().position(|e| e["kind"] == "task").unwrap();
        let body = get(&state, &events_target(&key, &format!("&since={}&kind=task", first_task + 1))).body;
        assert_eq!(body["total"], total);
        let got = body["events"].as_array().unwrap();
        assert_eq!(got.len(), count_of("task") - 1);
        assert_eq!(got[0]["sum"], events.iter().filter(|e| e["kind"] == "task").nth(1).unwrap()["sum"]);
        let body = get(&state, &events_target(&key, &format!("&since={total}&kind=task"))).body;
        assert_eq!((body["events"].as_array().unwrap().len(), body["total"].as_u64().unwrap()), (0, total));
        // 到此为止全程只读：带过滤读取前后项目目录逐字节一致。
        assert_eq!(snapshot(root), before, "带 kind 过滤的读取零写入");

        // 游标续读闭环：带过滤轮询 since=total → 追加一条 task 事件 → 恰读到这一条。
        post(&state, "/api/task/update", json!({ "project": key, "id": tid, "title": "游标演练·续" }));
        let body = get(&state, &events_target(&key, &format!("&since={total}&kind=task"))).body;
        let got = body["events"].as_array().unwrap();
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0]["sum"], "更新任务「游标演练·续」");
        assert_eq!(body["total"], total + 1);

        // 只读项目：恒空（不建骨架）。
        let ro = tempfile::tempdir().unwrap();
        post(&state, "/api/project/open", json!({ "path": ro.path() }));
        let ro_key = path_string(ro.path());
        let ro_before = snapshot(ro.path());
        let r = get(&state, &events_target(&ro_key, "&kind=task"));
        assert_eq!((r.status, r.body["events"].as_array().unwrap().len()), (200, 0));
        assert_eq!(r.body["total"], 0);
        assert_eq!(snapshot(ro.path()), ro_before, "只读项目带过滤读取零写入");
    }

    // ---- 0.2.0 P9：skill 使用说明安装（F11）——GET /api/skill/status + POST /api/skill/install ----

    /// status 形状：四目标固定顺序、fresh skill_home 全是指引态、指纹 16 位 hex、files 三件。
    #[test]
    fn skill_status_shape_on_fresh_home() {
        let (_home, state) = new_state();
        let r = get(&state, "/api/skill/status");
        assert_eq!(r.status, 200, "{}", r.body);
        let fp = r.body["fingerprint"].as_str().unwrap();
        assert_eq!(fp.len(), 16, "指纹 16 位 hex：{fp}");
        assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
        let files: Vec<&str> = r.body["files"].as_array().unwrap()
            .iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(files, vec!["SKILL.md", "spyhop.py", "README.md"]);
        let ids: Vec<&str> = r.body["targets"].as_array().unwrap()
            .iter().map(|v| v["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["claude", "zcode", "dsh", "agents"], "四目标固定顺序");
        for t in r.body["targets"].as_array().unwrap() {
            assert_eq!(t["state"], "no_parent", "{t:?}");
            assert!(t["fingerprint"].is_null());
            assert!(t["parent"].as_str().unwrap().contains(t["tool_dir"].as_str().unwrap()));
            assert!(t["path"].as_str().unwrap().contains("skills/spyhop") || t["path"].as_str().unwrap().contains("skills") );
        }
        // 只读端点零写入：skill_home 下不建任何目录。
        let skill_home = &state.skill_home;
        assert!(!skill_home.join(".claude").exists() && !skill_home.join(".agents").exists());
    }

    /// 安装全流程：建父目录 → 安装落盘三件（字节=嵌入）→ 已装 → 改一字 → 可更新 → 重装回已装。
    #[test]
    fn skill_install_roundtrip_and_update_flow() {
        let (_home, state) = new_state();
        let base = state.skill_home.join(".claude");
        std::fs::create_dir_all(&base).unwrap();
        let r = post(&state, "/api/skill/install", json!({ "target": "claude" }));
        assert_eq!(r.status, 200, "{}", r.body);
        let t = &r.body["target"];
        assert_eq!(t["id"], "claude");
        assert_eq!(t["state"], "installed");
        assert_eq!(t["fingerprint"], get(&state, "/api/skill/status").body["fingerprint"],
            "安装后指纹与本体内嵌一致");

        // 落盘三件逐字节等于嵌入内容。
        let dest = base.join("skills").join("spyhop");
        for (name, content) in skill::SKILL_FILES {
            let disk = std::fs::read_to_string(dest.join(name)).unwrap();
            assert_eq!(*content, disk.as_str(), "{name} 落盘与嵌入不一致");
        }

        // 幂等重装：指纹不变。
        let r2 = post(&state, "/api/skill/install", json!({ "target": "claude" }));
        assert_eq!(r2.status, 200);
        assert_eq!(r2.body["target"]["state"], "installed");
        assert_eq!(r2.body["target"]["fingerprint"], t["fingerprint"]);

        // 改一字 → outdated；重装 → 回 installed 且内容恢复。
        std::fs::write(dest.join("SKILL.md"), "# 被改过
").unwrap();
        let s = get(&state, "/api/skill/status").body["targets"].as_array().unwrap()[0].clone();
        assert_eq!(s["state"], "outdated");
        assert_ne!(s["fingerprint"], t["fingerprint"], "改动后指纹不同");
        let r3 = post(&state, "/api/skill/install", json!({ "target": "claude" }));
        assert_eq!(r3.body["target"]["state"], "installed");
        let disk = std::fs::read_to_string(dest.join("SKILL.md")).unwrap();
        assert_eq!(disk, skill::SKILL_FILES[0].1, "重装恢复原内容");
    }

    /// 错误面：未知目标/缺 target → bad_param；父目录缺失 → 404 skill_parent_missing 零写入；
    /// 方法错配 → 405。
    #[test]
    fn skill_install_errors_and_method_guard() {
        let (_home, state) = new_state();
        // 缺 target。
        let r = post(&state, "/api/skill/install", json!({}));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        // 未知目标。
        let r = post(&state, "/api/skill/install", json!({ "target": "vim" }));
        assert_eq!((r.status, error_code(&r)), (400, "bad_param"));
        assert!(r.body["error"]["message"].as_str().unwrap().contains("vim"));
        // 父目录缺失：404 + 指引文案 + 零写入（连 skills/ 都不建）。
        let r = post(&state, "/api/skill/install", json!({ "target": "zcode" }));
        assert_eq!((r.status, error_code(&r)), (404, "skill_parent_missing"));
        assert!(r.body["error"]["message"].as_str().unwrap().contains(".zcode"));
        assert!(!state.skill_home.join(".zcode").exists(), "不得静默建工具目录");

        // 方法错配走 ROUTES 机制：GET 打安装 405；POST 打只读 status 405。
        let r = get(&state, "/api/skill/install");
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));
        let r = post(&state, "/api/skill/status", json!({}));
        assert_eq!((r.status, error_code(&r)), (405, "method_not_allowed"));

        // 未知路径照旧 404（skill 前缀不吞误路径）。
        let r = get(&state, "/api/skill/bogus");
        assert_eq!((r.status, error_code(&r)), (404, "not_found"));
    }

    /// 与项目写白名单正交：名单外项目写 403 不影响 skill 安装（固定 home 路径，非项目写）。
    #[test]
    fn skill_install_is_orthogonal_to_project_allowlist() {
        let allowed = tempfile::tempdir().unwrap();
        let state = AppState::new(
            std::env::temp_dir(),
            "http://127.0.0.1:1".into(),
            tempfile::tempdir().unwrap().keep(),
            tempfile::tempdir().unwrap().keep(),
            tempfile::tempdir().unwrap().keep(), // skill 安装基准：临时目录
            Some(vec![allowed.path().to_string_lossy().into_owned()]),
        );
        std::fs::create_dir_all(state.skill_home.join(".dsh")).unwrap();
        let r = post(&state, "/api/skill/install", json!({ "target": "dsh" }));
        assert_eq!(r.status, 200, "写白名单不拦技能安装：{}", r.body);
        assert_eq!(r.body["target"]["state"], "installed");
    }

    /// 内置包清单 + 残留同名文件计数（2026-11-28 对标 comet init 补强，只加键）：status 带
    /// `packages`（恰一条自有 /spyhop，带许可；指纹与文件清单=顶层那两份）与每条目标的
    /// `existing`；位置上留残留时如实报数（状态仍是未装），装完三件齐。
    #[test]
    fn skill_status_reports_packages_and_existing() {
        let (_home, state) = new_state();
        let r = get(&state, "/api/skill/status");
        assert_eq!(r.status, 200, "{}", r.body);
        let packs = r.body["packages"].as_array().unwrap();
        assert_eq!(packs.len(), 1, "首版只内置 /spyhop 一个：{packs:?}");
        let p = &packs[0];
        assert_eq!(p["id"], "spyhop");
        assert_eq!(p["name"], "/spyhop");
        assert_eq!(p["origin"], "self");
        assert_eq!(p["license"], "Apache-2.0");
        assert_eq!(p["fingerprint"], r.body["fingerprint"], "包指纹=顶层内嵌指纹（同一份内容）");
        assert_eq!(p["files"], r.body["files"], "包文件清单=顶层 files");
        // 顶层既有键形状不变（旧界面照旧读得到）。
        assert_eq!(r.body["ok"], true);
        assert_eq!(r.body["files"].as_array().unwrap().len(), 3);
        for t in r.body["targets"].as_array().unwrap() {
            assert_eq!(t["existing"], 0, "fresh：安装目录里没有同名文件");
        }

        // 位置上留两个同名残留（缺 SKILL.md）：仍 not_installed、指纹 null、existing=2；
        // 装完 installed、existing=3，残留被原样内容覆盖。
        let dest = state.skill_home.join(".dsh").join("skills").join("spyhop");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("README.md"), "残留").unwrap();
        std::fs::write(dest.join("spyhop.py"), "# 残留\n").unwrap();
        let dsh = get(&state, "/api/skill/status").body["targets"].as_array().unwrap()[2].clone();
        assert_eq!(dsh["state"], "not_installed");
        assert!(dsh["fingerprint"].is_null());
        assert_eq!(dsh["existing"], 2);
        let r2 = post(&state, "/api/skill/install", json!({ "target": "dsh" }));
        assert_eq!(r2.status, 200, "{}", r2.body);
        assert_eq!(r2.body["target"]["state"], "installed");
        assert_eq!(r2.body["target"]["existing"], 3);
        assert_eq!(
            std::fs::read_to_string(dest.join("README.md")).unwrap(),
            skill::SKILL_FILES[2].1,
            "残留被原样内容覆盖"
        );
    }
}
