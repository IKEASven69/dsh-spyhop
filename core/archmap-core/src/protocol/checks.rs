//! `.archmap/checks.jsonl` —— 只追加体检记录（M2 第 5 轮·体检与健康层，PLAN §11.9 / D16；
//! M3 R1a 增验收条目级记录与豁免记录，D32/D33，PLAN §13.2）。
//!
//! events.jsonl 同款纪律：只追加、引擎不改写已有行；损坏行读取显式 protocol_error
//! （引擎管理的协议库损坏必须暴露）。每次 POST /api/checks/run 对每个被点名的体检对象
//! （功能级或验收条目级）追加一条运行记录；豁免经 POST /api/checks/waive 追加一条豁免
//! 记录（与运行记录同源同文件）。命令本身不落运行记录的语义由字段表表达——运行哪条
//! 命令完全由 features.json 的 `check`（功能级）或 `acceptance[].check`（条目级）决定
//! （安全约束「显式声明」）。
//!
//! `kind` 字段（D33，只加字段不改名）：缺省 `"run"`（0.2.0 旧记录无此键零迁移 = run），
//! `"waiver"` = 红灯豁免记录；其余 kind 读取显式 `protocol_error`（未知 kind 是协议面
//! 损坏，必须暴露，绝不静默跳过）。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{io_error, ProtocolError, ARCHMAP_DIR};

pub const CHECKS_FILE: &str = "checks.jsonl";

/// 运行记录的 kind 缺省值（D33：旧记录无此键 = run，零迁移）。
pub const KIND_RUN: &str = "run";
/// 红灯豁免记录的 kind（D33）。
pub const KIND_WAIVER: &str = "waiver";

/// `.archmap/checks.jsonl` 路径。
pub fn checks_path(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(CHECKS_FILE)
}

/// 一条体检运行记录（PLAN §11.9 §1 字段表；M3 R1a 增 `kind`/`acceptance` 两可选字段）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckRecord {
    /// RFC 3339 UTC（引擎盖章，体检完成时刻；同一次运行的事件与记录共享同一 at）。
    pub at: String,
    /// 功能 id。
    pub feature: String,
    /// 体检命令原文（features.json `check` 或 `acceptance[].check` 声明值快照）。
    pub cmd: String,
    /// 通过（退出码 0）/ 失败（非 0、超时、进程未能启动）。
    pub ok: bool,
    /// 是否超时被杀。
    pub timeout: bool,
    /// 退出码；超时或进程未能启动为 null。
    pub exit: Option<i32>,
    /// 运行时的项目 git HEAD（40 位全 hash；非 git 仓 / 无提交为 null）。
    #[serde(default)]
    pub commit: Option<String>,
    /// 自该体检对象上一次通过记录以来的改动清单（引擎现算；无基准 → 空数组）。
    #[serde(default)]
    pub changed: Vec<String>,
    /// 本次运行时该功能的挂载文件快照（「挂载集变化」的确定性比对基准）。
    #[serde(default)]
    pub files: Vec<String>,
    /// 记录种类（M3 R1a D33，只加字段不改名）：缺省 `"run"`；旧记录无此键零迁移可读。
    #[serde(default = "default_kind")]
    pub kind: String,
    /// 验收条目 id（M3 R1a D32）：条目级记录点名条目；功能级运行无此键（不落该键）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceptance: Option<String>,
}

fn default_kind() -> String {
    KIND_RUN.to_string()
}

/// 豁免签字（D33）：`reason` 必填非空（为什么放行）、`by` 必填非空（谁签字）。
/// `by` 端点缺省或空白时由引擎落档「用户」（引擎不认证、如实记录）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaiverSignature {
    /// 为什么放行（必填非空）。
    pub reason: String,
    /// 谁签字（必填非空；缺省「用户」）。
    pub by: String,
}

/// 一条红灯豁免记录（M3 R1a，D33）：与运行记录同源同文件（独立 waivers.json 已否决——
/// 两处事实源），只追加纪律不变。豁免是历史事件（何时/谁/为什么）不是配置态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaiverRecord {
    /// RFC 3339 UTC（引擎盖章；同一次豁免的事件与记录共享同一 at）。
    pub at: String,
    /// 功能 id。
    pub feature: String,
    /// 恒为 `"waiver"`。
    pub kind: String,
    /// 被豁免的验收条目 id；功能级豁免为 null（显式落 null，与 D33 记录形态一致）。
    #[serde(default)]
    pub acceptance: Option<String>,
    /// 豁免签字：reason（为什么放行）+ by（谁签字），均必填非空。
    pub waiver: WaiverSignature,
    /// 被豁免那条红灯记录的 at（可审计——指向 checks.jsonl 内的运行记录）。
    #[serde(rename = "ref")]
    pub reference: String,
}

impl WaiverRecord {
    /// 读侧结构完整性：reason / by / ref 必填非空（引擎写出的记录恒满足；
    /// 手编缺空即协议损坏显式暴露——豁免审计字段缺空会让「为什么/谁」失真）。
    pub fn validate(&self) -> Result<(), String> {
        if self.waiver.reason.trim().is_empty() {
            return Err("豁免记录缺少 reason（为什么放行）".into());
        }
        if self.waiver.by.trim().is_empty() {
            return Err("豁免记录缺少 by（谁签字）".into());
        }
        if self.reference.trim().is_empty() {
            return Err("豁免记录缺少 ref（被豁免的红灯记录）".into());
        }
        if self.kind != KIND_WAIVER {
            return Err(format!("豁免记录 kind 非法：{}", self.kind));
        }
        Ok(())
    }
}

/// checks.jsonl 的一行（运行记录或豁免记录，文件序 = 时间序）。
/// 序列化不分标签：每行就是记录本体（`kind` 字段区分）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CheckEntry {
    Run(CheckRecord),
    Waiver(WaiverRecord),
}

impl CheckEntry {
    /// 该行的时间戳（at 是两形态共有的寻址键：豁免 ref 即指向这里）。
    pub fn at(&self) -> &str {
        match self {
            CheckEntry::Run(r) => &r.at,
            CheckEntry::Waiver(w) => &w.at,
        }
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            CheckEntry::Run(_) => KIND_RUN,
            CheckEntry::Waiver(_) => KIND_WAIVER,
        }
    }

    pub fn feature(&self) -> &str {
        match self {
            CheckEntry::Run(r) => &r.feature,
            CheckEntry::Waiver(w) => &w.feature,
        }
    }

    /// 条目级记录的验收条目 id（功能级记录 / 功能级豁免 → None）。
    pub fn acceptance(&self) -> Option<&str> {
        match self {
            CheckEntry::Run(r) => r.acceptance.as_deref(),
            CheckEntry::Waiver(w) => w.acceptance.as_deref(),
        }
    }

    pub fn run(&self) -> Option<&CheckRecord> {
        match self {
            CheckEntry::Run(r) => Some(r),
            _ => None,
        }
    }

    pub fn waiver(&self) -> Option<&WaiverRecord> {
        match self {
            CheckEntry::Waiver(w) => Some(w),
            _ => None,
        }
    }
}

/// 解析一行：先探 `kind`（缺省 / `"run"` → 运行记录；`"waiver"` → 豁免记录并做结构
/// 校验；其余 → 显式损坏）。探针失败回传原始 serde 错误（缺字段等）。
fn parse_entry(line: &str, path: &Path, line_no: usize) -> Result<CheckEntry, ProtocolError> {
    let fmt = |message: String| ProtocolError::Format {
        path: path.to_path_buf(),
        line: line_no,
        message,
    };
    let value: serde_json::Value = serde_json::from_str(line).map_err(|e| fmt(e.to_string()))?;
    let kind = value.get("kind").and_then(|k| k.as_str()).unwrap_or(KIND_RUN);
    match kind {
        KIND_RUN => {
            let r: CheckRecord =
                serde_json::from_value(value).map_err(|e| fmt(e.to_string()))?;
            Ok(CheckEntry::Run(r))
        }
        KIND_WAIVER => {
            let w: WaiverRecord =
                serde_json::from_value(value).map_err(|e| fmt(e.to_string()))?;
            w.validate().map_err(fmt)?;
            Ok(CheckEntry::Waiver(w))
        }
        other => Err(fmt(format!("checks.jsonl 记录 kind 未知：{other}"))),
    }
}

/// 读取全部记录（旧→新）与文件内总条数（空行不计）。文件缺失视为空。
pub fn read_entries(path: &Path) -> Result<(Vec<CheckEntry>, usize), ProtocolError> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok((Vec::new(), 0));
        }
        Err(e) => return Err(io_error(path, e)),
    };
    let mut entries = Vec::new();
    let mut total = 0usize;
    for (idx, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        total += 1;
        entries.push(parse_entry(line, path, idx + 1)?);
    }
    Ok((entries, total))
}

/// 某个体检对象（功能级 `acceptance=None`，或某验收条目级 `acceptance=Some(id)`）的
/// 记录子流（旧→新）：健康推导与豁免前置判定对「被点名对象」跑同一判定表（D33），
/// 功能级与条目级记录互不混流（条目级结论只由条目级记录表达，D32）。
pub fn entries_for(
    entries: &[CheckEntry],
    feature: &str,
    acceptance: Option<&str>,
) -> Vec<CheckEntry> {
    entries
        .iter()
        .filter(|e| e.feature() == feature && e.acceptance() == acceptance)
        .cloned()
        .collect()
}

/// 只取运行记录（旧→新；豁免行滤除）——改动基线（自上次**通过**以来）只在运行记录上算。
pub fn runs_of(entries: &[CheckEntry]) -> Vec<CheckRecord> {
    entries.iter().filter_map(|e| e.run().cloned()).collect()
}

/// 追加一行（文件不存在则创建）。只允许由显式写端点（POST /api/checks/run·waive）调用；
/// 调用方负责写白名单、写锁与事件追加。checks.jsonl 只追加、不进写前快照（D17 惯例）。
pub fn append_entry(path: &Path, entry: &CheckEntry) -> Result<(), ProtocolError> {
    let mut line = serde_json::to_string(entry).map_err(|source| ProtocolError::Json {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn record(feature: &str, ok: bool) -> CheckRecord {
        CheckRecord {
            at: "2026-11-14T08:00:00Z".into(),
            feature: feature.into(),
            cmd: "node --version".into(),
            ok,
            timeout: false,
            exit: ok.then_some(0),
            commit: None,
            changed: vec![],
            files: vec!["lib/a.ts".into()],
            kind: KIND_RUN.into(),
            acceptance: None,
        }
    }

    fn waiver(feature: &str, acceptance: Option<&str>, ref_at: &str) -> WaiverRecord {
        WaiverRecord {
            at: "2026-11-14T09:00:00Z".into(),
            feature: feature.into(),
            kind: KIND_WAIVER.into(),
            acceptance: acceptance.map(str::to_string),
            waiver: WaiverSignature { reason: "外部依赖临时不可用".into(), by: "张三".into() },
            reference: ref_at.into(),
        }
    }

    #[test]
    fn append_read_round_trip_and_missing_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checks.jsonl");
        let (entries, total) = read_entries(&path).unwrap();
        assert_eq!((entries.len(), total), (0, 0), "缺失文件视为空");
        append_entry(&path, &CheckEntry::Run(record("F1", true))).unwrap();
        append_entry(&path, &CheckEntry::Run(record("F2", false))).unwrap();
        let (entries, total) = read_entries(&path).unwrap();
        assert_eq!((entries.len(), total), (2, 2));
        assert_eq!(entries[0].feature(), "F1");
        assert!(entries[0].run().unwrap().ok);
        assert_eq!(entries[1].run().unwrap().exit, None, "失败记录 exit=null（本条为无法启动形态）");
        assert_eq!(entries[0].kind_str(), "run");
        assert_eq!(entries[0].acceptance(), None);
        // 只追加：旧字节是前缀，追加不改写已有行。
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 2);
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn deterministic_bytes_and_null_fields_survive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checks.jsonl");
        let mut r = record("F1", true);
        r.commit = Some("a".repeat(40));
        r.changed = vec!["lib/b.ts".into(), "docs/x.md".into()];
        append_entry(&path, &CheckEntry::Run(r.clone())).unwrap();
        // kind/acceptance 追加在行尾（加字段不改名）；功能级运行无 acceptance 键。
        let want = concat!(
            "{\"at\":\"2026-11-14T08:00:00Z\",\"feature\":\"F1\",\"cmd\":\"node --version\",",
            "\"ok\":true,\"timeout\":false,\"exit\":0,\"commit\":\"",
        );
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(want), "{text}");
        assert!(text.contains("\"changed\":[\"lib/b.ts\",\"docs/x.md\"]"));
        assert!(text.contains("\"kind\":\"run\"}"), "kind 落行尾：{text}");
        assert!(!text.contains("acceptance"), "功能级运行无 acceptance 键：{text}");
        let (back, _) = read_entries(&path).unwrap();
        assert_eq!(back[0], CheckEntry::Run(r));

        // 条目级记录：acceptance 落该键。
        let mut a = record("F1", true);
        a.acceptance = Some("A1".into());
        append_entry(&path, &CheckEntry::Run(a)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"acceptance\":\"A1\""), "{text}");
    }

    /// M3 R1a（D33）：豁免记录 round-trip + 确定性字节（字段序固定、功能级显式落
    /// `"acceptance":null`、ref 指向被豁免红灯记录的 at）。
    #[test]
    fn waiver_record_round_trips_deterministic_and_validates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checks.jsonl");
        let w = waiver("F1", None, "2026-11-14T08:00:00Z");
        append_entry(&path, &CheckEntry::Waiver(w.clone())).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let want = concat!(
            "{\"at\":\"2026-11-14T09:00:00Z\",\"feature\":\"F1\",\"kind\":\"waiver\",",
            "\"acceptance\":null,\"waiver\":{\"reason\":\"外部依赖临时不可用\",\"by\":\"张三\"},",
            "\"ref\":\"2026-11-14T08:00:00Z\"}\n"
        );
        assert_eq!(text, want, "豁免记录字节确定性（D33 记录形态）");
        let (entries, _) = read_entries(&path).unwrap();
        assert_eq!(entries[0], CheckEntry::Waiver(w));
        assert_eq!(entries[0].kind_str(), "waiver");
        assert_eq!(entries[0].waiver().unwrap().waiver.by, "张三");
        assert_eq!(entries[0].acceptance(), None, "功能级豁免 acceptance 读侧 None");
        // 条目级豁免：acceptance 落条目 id。
        let w2 = waiver("F1", Some("A1"), "2026-11-14T08:00:00Z");
        append_entry(&path, &CheckEntry::Waiver(w2.clone())).unwrap();
        let (entries, _) = read_entries(&path).unwrap();
        assert_eq!(entries[1].acceptance(), Some("A1"));
        assert_eq!(entries[1], CheckEntry::Waiver(w2));
    }

    /// 混合子流切分：entries_for 按功能与条目双维过滤，功能级与条目级互不混流。
    #[test]
    fn entries_for_partitions_feature_and_acceptance_streams() {
        let mut a = record("F1", false);
        a.acceptance = Some("A1".into());
        let entries = vec![
            CheckEntry::Run(record("F1", false)),
            CheckEntry::Run(a.clone()),
            CheckEntry::Waiver(waiver("F1", None, "2026-11-14T08:00:00Z")),
            CheckEntry::Waiver(waiver("F1", Some("A1"), "2026-11-14T08:00:00Z")),
            CheckEntry::Run(record("F2", true)),
        ];
        let feature_level = entries_for(&entries, "F1", None);
        assert_eq!(feature_level.len(), 2, "功能级：运行 + 功能级豁免");
        assert!(feature_level.iter().all(|e| e.acceptance().is_none()));
        let entry_level = entries_for(&entries, "F1", Some("A1"));
        assert_eq!(entry_level.len(), 2, "条目级：条目运行 + 条目豁免");
        assert_eq!(entry_level.last().unwrap().kind_str(), "waiver");
        assert!(entries_for(&entries, "F2", Some("A1")).is_empty());
        assert_eq!(runs_of(&feature_level).len(), 1, "runs_of 滤除豁免行");
    }

    /// 0.2.0 旧记录（无 kind / acceptance 键）零迁移可读：缺省 kind=run。
    #[test]
    fn legacy_record_without_kind_reads_as_run() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checks.jsonl");
        // 0.2.0 定版形态：九字段、行尾无 kind。
        let legacy = "{\"at\":\"2026-11-14T08:00:00Z\",\"feature\":\"F1\",\"cmd\":\"git status --porcelain\",\"ok\":true,\"timeout\":false,\"exit\":0,\"commit\":null,\"changed\":[],\"files\":[\"lib/a.ts\"]}\n";
        std::fs::write(&path, legacy).unwrap();
        let (entries, total) = read_entries(&path).unwrap();
        assert_eq!((entries.len(), total), (1, 1));
        assert_eq!(entries[0].run().unwrap().kind, "run");
        assert_eq!(entries[0].run().unwrap().acceptance, None);
        // 同样缺 kind 的失败记录（exit=null 形态）照读。
        let legacy_fail = "{\"at\":\"2026-11-14T09:00:00Z\",\"feature\":\"F1\",\"cmd\":\"git status --porcelain\",\"ok\":false,\"timeout\":true,\"exit\":null,\"commit\":null,\"changed\":[],\"files\":[]}\n";
        std::fs::write(&path, format!("{legacy}{legacy_fail}")).unwrap();
        let (entries, _) = read_entries(&path).unwrap();
        assert_eq!(entries[1].run().unwrap().timeout, true);
    }

    #[test]
    fn broken_line_and_unknown_kind_are_explicit_format_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checks.jsonl");
        let good = serde_json::to_string(&CheckEntry::Run(record("F1", true))).unwrap();
        std::fs::write(&path, format!("{good}\nnot json\n")).unwrap();
        let err = read_entries(&path).unwrap_err();
        assert!(matches!(err, ProtocolError::Format { line: 2, .. }), "{err:?}");
        // 未知 kind：显式损坏（绝不静默跳过）。
        std::fs::write(
            &path,
            format!("{good}\n{{\"at\":\"t\",\"kind\":\"future\",\"feature\":\"F1\"}}\n"),
        )
        .unwrap();
        let err = read_entries(&path).unwrap_err();
        assert!(matches!(err, ProtocolError::Format { line: 2, .. }), "{err:?}");
        // 豁免记录缺 reason / by / ref：显式损坏（审计字段缺空即损坏）。
        let bad_waivers = [
            r#"{"at":"t","feature":"F1","kind":"waiver","acceptance":null,"waiver":{"reason":" ","by":"张三"},"ref":"x"}"#,
            r#"{"at":"t","feature":"F1","kind":"waiver","acceptance":null,"waiver":{"reason":"r","by":""},"ref":"x"}"#,
            r#"{"at":"t","feature":"F1","kind":"waiver","acceptance":null,"waiver":{"reason":"r","by":"张三"},"ref":""}"#,
        ];
        for bad in bad_waivers {
            std::fs::write(&path, format!("{good}\n{bad}\n")).unwrap();
            let err = read_entries(&path).unwrap_err();
            assert!(matches!(err, ProtocolError::Format { line: 2, .. }), "{bad}");
        }
    }
}
