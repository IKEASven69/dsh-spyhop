//! events.jsonl —— 只追加事件流（PLAN §4.5），每行一个 JSON 对象。
//! 引擎从不改写已有行；读取时 `kind` 保留原文，兼容将来新增的事件种类。

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{io_error, ProtocolError};

/// v0 事件种类枚举。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    Scan,
    Feature,
    Layout,
    Source,
    Reanchor,
    Struct,
    /// 工作区保存/删除（第 5 轮 S5，契约 §workspace）。
    Workspace,
    /// 任务创建/更新/删除（M2 协议扩版 D12-3，契约 §task）。
    Task,
    /// 坑创建/更新/删除（M2 协议扩版 D12-3，契约 §pit）。
    Pit,
    /// 记忆创建/更新/删除与暂停学习/暂停注入开关变更（M2 协议扩版 D12-3，契约 §memory）。
    Memory,
    /// 收件箱忽略候选（M2 第 4 轮，契约 §inbox；refs.candidate = 候选指纹）。
    Inbox,
    /// 功能体检运行（M2 第 5 轮·体检与健康层，PLAN §11.9；refs.feature = 功能 id、
    /// refs.result = "pass"|"fail"）。命令全文只在 checks.jsonl 记录里，事件只带结论。
    Check,
    /// 体检红灯签字放行（M3 R1a，D33，PLAN §13.2；refs.feature = 功能 id、refs.by =
    /// 签字人、refs.ref = 被豁免红灯记录的 at、条目级豁免另有 refs.acceptance）。
    /// 豁免明细（reason 等）在 checks.jsonl 豁免记录里，事件带摘要。
    Waive,
    /// 需求创建/更新/删除（M3 R1b，D22，PLAN §13.2；refs.spec = 需求 id）。
    /// 候选进收件箱走既有 `inbox` kind（D22：事件复用，当时不新增第 15 个）。
    Spec,
    /// 功能流程边批量变更（0.1.0 主菜，需求正典 F1；第 15 个）：一次
    /// `POST /api/features/flow` 请求一条事件（批量 upsert+delete 一条带
    /// refs 计数的批次事件——形态对齐 workspace/save 批次惯例，逐条事件会让
    /// LLM 批量生成刷屏时间线）。refs.upserts/deletes = 本批条数、refs.ids =
    /// 本批涉及的边 id（请求序）。
    Flow,
    /// agent 干活中间态上报（0.2.0 P6，需求正典 §六⑤；第 16 个）：`POST /api/events/progress`
    /// 轻量追加——sum = 一句状态，refs.task（可选）= 关联工单 id、refs.files（可选）= 这步
    /// 改了哪些文件。只记录不判定（进度不是完工证据，完工仍走 task/submit 证据复跑）。
    Progress,
}

impl EventKind {
    pub const ALL: [EventKind; 16] = [
        EventKind::Scan,
        EventKind::Feature,
        EventKind::Layout,
        EventKind::Source,
        EventKind::Reanchor,
        EventKind::Struct,
        EventKind::Workspace,
        EventKind::Task,
        EventKind::Pit,
        EventKind::Memory,
        EventKind::Inbox,
        EventKind::Check,
        EventKind::Waive,
        EventKind::Spec,
        EventKind::Flow,
        EventKind::Progress,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            EventKind::Scan => "scan",
            EventKind::Feature => "feature",
            EventKind::Layout => "layout",
            EventKind::Source => "source",
            EventKind::Reanchor => "reanchor",
            EventKind::Struct => "struct",
            EventKind::Workspace => "workspace",
            EventKind::Task => "task",
            EventKind::Pit => "pit",
            EventKind::Memory => "memory",
            EventKind::Inbox => "inbox",
            EventKind::Check => "check",
            EventKind::Waive => "waive",
            EventKind::Spec => "spec",
            EventKind::Flow => "flow",
            EventKind::Progress => "progress",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// RFC 3339 时间戳。
    pub at: String,
    pub kind: String,
    pub actor: String,
    pub sum: String,
    #[serde(default)]
    pub refs: BTreeMap<String, Value>,
}

impl Event {
    pub fn new(kind: EventKind, actor: &str, sum: &str, refs: BTreeMap<String, Value>) -> Self {
        Self {
            at: now_rfc3339(),
            kind: kind.as_str().to_string(),
            actor: actor.to_string(),
            sum: sum.to_string(),
            refs,
        }
    }
}

/// 追加一行（文件不存在则创建）。只允许由显式写操作调用；只接受 v0 枚举内的 kind。
pub fn append_event(path: &Path, event: &Event) -> Result<(), ProtocolError> {
    if !EventKind::ALL.iter().any(|k| k.as_str() == event.kind) {
        return Err(super::invalid(path, format!("事件 kind 不在 v0 枚举内：{}", event.kind)));
    }
    let mut line = serde_json::to_string(event).map_err(|source| ProtocolError::Json {
        path: path.to_path_buf(),
        source,
    })?;
    line.push('\n');
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| io_error(path, e))?;
    f.write_all(line.as_bytes()).map_err(|e| io_error(path, e))
}

#[derive(Debug, Clone, PartialEq)]
pub struct EventsPage {
    /// 第 `since` 条之后的事件。
    pub events: Vec<Event>,
    /// 文件内事件总条数（空行不计）。
    pub total: usize,
}

/// 读取第 `since` 条之后的事件（`since` = 已消费条数）。文件不存在视为空。
/// 只解析需要返回的行：前面的坏行不妨碍读尾部。
pub fn read_events_since(path: &Path, since: usize) -> Result<EventsPage, ProtocolError> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(EventsPage { events: Vec::new(), total: 0 })
        }
        Err(e) => return Err(io_error(path, e)),
    };
    let mut events = Vec::new();
    let mut total = 0;
    for (idx, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        total += 1;
        if total <= since {
            continue;
        }
        let ev: Event = serde_json::from_str(line).map_err(|e| ProtocolError::Format {
            path: path.to_path_buf(),
            line: idx + 1,
            message: e.to_string(),
        })?;
        events.push(ev);
    }
    Ok(EventsPage { events, total })
}

pub fn now_rfc3339() -> String {
    format_rfc3339_utc(SystemTime::now())
}

/// UTC RFC 3339（秒精度，`Z` 结尾）。
pub fn format_rfc3339_utc(t: SystemTime) -> String {
    let secs = match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_secs() as i64,
        Err(e) => -(e.duration().as_secs() as i64),
    };
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        sod / 3600,
        sod % 3600 / 60,
        sod % 60
    )
}

/// 自 1970-01-01 起的天数 → (年, 月, 日)（Howard Hinnant 的 civil_from_days）。
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn at(secs: u64) -> String {
        format_rfc3339_utc(UNIX_EPOCH + Duration::from_secs(secs))
    }

    #[test]
    fn timestamp_formatting() {
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_794_096_000), "2026-11-08T00:00:00Z");
        assert_eq!(at(1_794_096_000 + 12 * 3600 + 34 * 60 + 56), "2026-11-08T12:34:56Z");
        let now = now_rfc3339();
        assert_eq!(now.len(), 20);
        assert!(now.ends_with('Z'));
    }

    #[test]
    fn append_then_read_since() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        assert_eq!(read_events_since(&path, 0).unwrap().total, 0);
        let mut refs = BTreeMap::new();
        refs.insert("project".to_string(), Value::from("whale"));
        refs.insert("feature".to_string(), Value::from("F1"));
        append_event(&path, &Event::new(EventKind::Feature, "你", "创建功能「watchlist 采集」挂 2 文件", refs)).unwrap();
        append_event(&path, &Event::new(EventKind::Scan, "engine", "全量扫描", BTreeMap::new())).unwrap();

        let all = read_events_since(&path, 0).unwrap();
        assert_eq!(all.total, 2);
        assert_eq!(all.events.len(), 2);
        assert_eq!(all.events[0].kind, "feature");
        assert_eq!(all.events[0].refs["feature"], "F1");
        assert_eq!(all.events[1].actor, "engine");

        let tail = read_events_since(&path, 1).unwrap();
        assert_eq!((tail.total, tail.events.len()), (2, 1));
        assert_eq!(tail.events[0].kind, "scan");
        let past_end = read_events_since(&path, 9).unwrap();
        assert_eq!((past_end.total, past_end.events.len()), (2, 0));

        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 2);
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn append_only_never_rewrites_existing_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        let first = "{\"at\":\"2026-11-08T12:00:00+08:00\",\"kind\":\"scan\",\"actor\":\"engine\",\"sum\":\"手写行\",\"refs\":{},\"extra\":1}\n";
        std::fs::write(&path, first).unwrap();
        append_event(&path, &Event::new(EventKind::Layout, "你", "拖动 3 个节点", BTreeMap::new())).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(first));
        assert_eq!(read_events_since(&path, 0).unwrap().events[0].at, "2026-11-08T12:00:00+08:00");
    }

    #[test]
    fn tolerant_reading_and_strict_appending() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        std::fs::write(
            &path,
            "{\"at\":\"t\",\"kind\":\"future-kind\",\"actor\":\"a\",\"sum\":\"s\"}\r\n\r\nnot json\n{\"at\":\"t\",\"kind\":\"scan\",\"actor\":\"a\",\"sum\":\"s\"}\n",
        )
        .unwrap();
        let err = read_events_since(&path, 0).unwrap_err();
        assert!(matches!(err, ProtocolError::Format { line: 3, .. }), "{err:?}");
        let tail = read_events_since(&path, 2).unwrap();
        assert_eq!((tail.total, tail.events.len()), (3, 1));
        let first = read_events_since(&path, 0);
        assert!(first.is_err());
        let mut bogus = Event::new(EventKind::Scan, "a", "s", BTreeMap::new());
        bogus.kind = "bogus".into();
        assert!(append_event(&path, &bogus).is_err());
    }

    /// 0.1.0 主菜：kind 15 `flow` 可追加可读回（事件流只追加，读取容忍未知 kind——
    /// 手写 future kind 照读）。
    #[test]
    fn flow_kind_appends_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        let mut refs = BTreeMap::new();
        refs.insert("upserts".to_string(), Value::from(2));
        refs.insert("deletes".to_string(), Value::from(1));
        refs.insert("ids".to_string(), Value::from(["e1", "e3"]));
        append_event(&path, &Event::new(EventKind::Flow, "你", "功能流程边变更 +2/-1", refs)).unwrap();
        let all = read_events_since(&path, 0).unwrap();
        assert_eq!(all.total, 1);
        assert_eq!(all.events[0].kind, "flow");
        assert_eq!(all.events[0].refs["upserts"], 2);
        assert_eq!(all.events[0].refs["ids"], Value::from(["e1", "e3"]));
    }

    /// 0.2.0 P6：kind 16 `progress`（agent 干活中间态上报）可追加可读回，refs 带
    /// task（可选）与 files（可选）；kind 白名单扩值只加不改（枚举终值 16）。
    #[test]
    fn progress_kind_appends_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        let mut refs = BTreeMap::new();
        refs.insert("task".to_string(), Value::from("t1"));
        refs.insert("files".to_string(), Value::from(["lib/a.mjs", "lib/b.mjs"]));
        append_event(&path, &Event::new(EventKind::Progress, "agent", "正在改雷达去重逻辑", refs)).unwrap();
        let all = read_events_since(&path, 0).unwrap();
        assert_eq!(all.total, 1);
        assert_eq!(all.events[0].kind, "progress");
        assert_eq!(all.events[0].actor, "agent");
        assert_eq!(all.events[0].sum, "正在改雷达去重逻辑");
        assert_eq!(all.events[0].refs["task"], "t1");
        assert_eq!(all.events[0].refs["files"], Value::from(["lib/a.mjs", "lib/b.mjs"]));
        assert_eq!(EventKind::ALL.len(), 16);
        assert_eq!(EventKind::Progress.as_str(), "progress");
    }
}
