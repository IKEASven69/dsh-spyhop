//! `.archmap/inbox.json` —— 收件箱忽略记录 + agent 候选暂存（M2 第 4 轮，PLAN M2-R8；
//! M3 R1b（D22-2）扩为「忽略记录 + 候选暂存」——加字段不改名，0.2.0 旧文件零迁移可读）。
//!
//! 与 `memory.json` 同款的项目级协议小文件。两段内容：
//! ① 忽略记录（dismissed）：只存「用户点过忽略」的候选指纹，规则候选本身永远现算、
//!    不落盘（GET /api/inbox 无状态）。
//! ② agent 候选暂存（candidates，R1b 新增）：宿主 agent 经 POST /api/inbox/submit 送进的
//!    起草/采收候选包——「AI 不直写库」纪律的唯一入口面：候选不是库内事实（人审采纳后才
//!    经既有显式写端点落库），payload 只存展示与采纳所需结构（引擎不解释内部键）。
//! 文件缺失 = 空表兜底；首次 dismiss/submit 惰性创建。引擎整体重写（JSON 协议文件纪律）。
//! `candidates` 为空时不落该键（dismiss-only 的旧文件字节零变化）；候选条目损坏读取显式
//! `protocol_error`（id/kind/title 缺空、kind 不在 [`SUBMIT_KINDS`] 白名单内、payload 非
//! 对象——引擎写出的恒满足，手编损坏不静默吞）。

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{io_error, invalid, load_json, save_json, ProtocolError, ARCHMAP_DIR};

pub const INBOX_FILE: &str = "inbox.json";

/// 候选两类（D22-2 定稿）+ 生成候选（0.1.0 主菜，F1/F12）+ 画布意图（0.2.0 P5）+ 模型复核
/// 参考（0.2.0 P8 第二意见）：
/// `spec` = 需求起草包（澄清问题/需求稿/验收草稿/任务拆解草稿四件）；`harvest` = 会话采收包
///（D30：决策/坑/待办逐条目）；`generate` = LLM 功能生成候选包（可选 features[]/flowEdges[]
/// /tasks[] 三个数组——「AI 不直写库」同款纪律：候选不是库内事实，采纳由宿主侧组合既有显式写
/// 端点完成）；`canvas-note` = 画布批注意图包（notes 逐条：text 一句话意图 + refs 对象引用
/// feature:/file:/task: 稳定 ID，供 agent 起草时定位——引擎不解释内部键，同 spec/harvest）；
/// `review` = 模型复核参考包（第二意见三段 agree/concerns/suggestions + notice 标注——
/// 「模型复核参考·不是验收依据」，引擎不解释内部键，同 spec/harvest）。
/// 读取/写入都只认这五类（只加不改名）。
pub const SUBMIT_KINDS: &[&str] = &["spec", "harvest", "generate", "canvas-note", "review"];

/// `.archmap/inbox.json` 路径。
pub fn inbox_path(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(INBOX_FILE)
}

/// 一条忽略记录：`id` 是候选的确定性指纹（`类型:对象`，如 `cluster:lib` / `pitverify:p4`），
/// 同 id 的候选不再进候选列表；`type`/`title` 是忽略时刻的快照（已忽略列表展示用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DismissRecord {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    /// RFC 3339（引擎盖章，dismiss 时刻）。
    pub at: String,
}

/// 一条 agent 候选暂存（M3 R1b，D22-2）。`id` 是引擎编的确定性指纹
///（`spec:<n>` / `harvest:<n>`，各类独立单调递增）——忽略与采纳后清理按它匹配。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmittedCandidate {
    pub id: String,
    /// 候选种类之一（[`SUBMIT_KINDS`]）。
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    /// 自由结构对象（引擎不解释内部键：spec 四件 / harvest 逐条目的形态指引在 skill
    /// 文档；引擎只校验它是对象——缺失读作 Null，同落「不是对象」的结构损坏）。
    #[serde(default)]
    pub payload: Value,
    /// 提交方自报标识（引擎不认证、如实记录；缺省「agent」）。
    pub by: String,
    /// RFC 3339（引擎盖章，提交时刻）。
    pub at: String,
}

/// `.archmap/inbox.json` 内容。dismissed 按 id 去重保序（后 dismiss 的同 id 覆盖前者）；
/// candidates 按提交顺序追加（只追加语义，引擎不改写已有条目）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InboxFile {
    pub version: u32,
    #[serde(default)]
    pub dismissed: Vec<DismissRecord>,
    /// agent 候选暂存（M3 R1b 加字段；空表不落键——dismiss-only 文件字节零变化）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidates: Vec<SubmittedCandidate>,
}

impl Default for InboxFile {
    fn default() -> Self {
        Self { version: crate::PROTOCOL_VERSION, dismissed: Vec::new(), candidates: Vec::new() }
    }
}

impl InboxFile {
    /// 记录一条忽略：同 id 幂等（覆盖原记录，保持首次出现的位置）。
    pub fn dismiss(&mut self, record: DismissRecord) {
        if let Some(slot) = self.dismissed.iter_mut().find(|d| d.id == record.id) {
            *slot = record;
            return;
        }
        self.dismissed.push(record);
    }

    pub fn is_dismissed(&self, id: &str) -> bool {
        self.dismissed.iter().any(|d| d.id == id)
    }

    /// 某类候选的下一个编号 id（`<kind>:<n>`，n = 现有同类最大 n + 1；单调递增不复活）。
    pub fn next_candidate_id(&self, kind: &str) -> String {
        let prefix = format!("{kind}:");
        let max = self
            .candidates
            .iter()
            .filter_map(|c| c.id.strip_prefix(&prefix).and_then(|rest| rest.parse::<u64>().ok()))
            .max()
            .unwrap_or(0);
        format!("{prefix}{}", max + 1)
    }

    /// 暂存一条候选（只追加；调用方先用 [`InboxFile::next_candidate_id`] 编 id）。
    pub fn submit(&mut self, candidate: SubmittedCandidate) {
        self.candidates.push(candidate);
    }

    /// 候选条目结构校验（读取时逐条执行：损坏显式暴露，绝不静默跳过——引擎写出的恒
    /// 满足，手编损坏在读取面显式报）。返回 Err(message) = 第一处损坏的描述。
    fn validate_candidates(&self) -> Result<(), String> {
        for c in &self.candidates {
            if c.id.trim().is_empty() {
                return Err(format!("候选 id 为空：{}", c.id));
            }
            if !SUBMIT_KINDS.contains(&c.kind.as_str()) {
                return Err(format!(
                    "候选 kind 不在 {} 之内：{}（id {}）",
                    SUBMIT_KINDS.join("/"),
                    c.kind,
                    c.id
                ));
            }
            if c.title.trim().is_empty() {
                return Err(format!("候选 title 为空（id {}）", c.id));
            }
            if !c.payload.is_object() {
                return Err(format!("候选 payload 不是对象（id {}）", c.id));
            }
            if c.by.trim().is_empty() {
                return Err(format!("候选 by 为空（id {}）", c.id));
            }
            if c.at.trim().is_empty() {
                return Err(format!("候选 at 为空（id {}）", c.id));
            }
        }
        Ok(())
    }
}

/// 读取忽略记录 + 候选暂存（缺失文件 → 空表；损坏 / 版本不符 / 候选条目损坏 →
/// protocol_error）。
pub fn load_inbox_file(root: &Path) -> Result<InboxFile, ProtocolError> {
    match load_json::<InboxFile>(&inbox_path(root)) {
        Ok(f) => {
            f.validate_candidates()
                .map_err(|m| invalid(&inbox_path(root), m))?;
            Ok(f)
        }
        Err(e) if e.is_not_found() => Ok(InboxFile::default()),
        Err(e) => Err(e),
    }
}

/// 写忽略记录（引擎整体重写；调用方负责写白名单与写锁）。`.archmap/` 缺失时补建
/// （项目按写仓纪律惰性建骨架后才走到这里，此处兜底直写不炸）。
pub fn save_inbox_file(root: &Path, file: &InboxFile) -> Result<(), ProtocolError> {
    let dir = root.join(ARCHMAP_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| io_error(&dir, e))?;
    save_json(&inbox_path(root), file)
}

/// dismiss 时刻的 RFC 3339 UTC 盖章（与 events.jsonl 同一时钟来源）。
pub fn now_stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    super::events::format_rfc3339_utc(UNIX_EPOCH + std::time::Duration::from_secs(secs.max(0) as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_round_trips_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(load_inbox_file(root).unwrap(), InboxFile::default(), "缺失文件按空表兜底");
        let mut file = InboxFile::default();
        file.dismiss(DismissRecord {
            id: "cluster:lib".into(),
            kind: "cluster".into(),
            title: "lib/ 下的未归属文件".into(),
            at: "2026-11-14T08:00:00Z".into(),
        });
        file.dismiss(DismissRecord {
            id: "pitverify:p4".into(),
            kind: "pitverify".into(),
            title: "坑验证提醒".into(),
            at: "2026-11-14T08:01:00Z".into(),
        });
        save_inbox_file(root, &file).unwrap();
        let text = std::fs::read_to_string(inbox_path(root)).unwrap();
        let want = concat!(
            "{\n  \"version\": 0,\n  \"dismissed\": [\n    {\n      \"id\": \"cluster:lib\",\n",
            "      \"type\": \"cluster\",\n      \"title\": \"lib/ 下的未归属文件\",\n",
            "      \"at\": \"2026-11-14T08:00:00Z\"\n    },\n    {\n      \"id\": \"pitverify:p4\",\n",
            "      \"type\": \"pitverify\",\n      \"title\": \"坑验证提醒\",\n",
            "      \"at\": \"2026-11-14T08:01:00Z\"\n    }\n  ]\n}\n"
        );
        assert_eq!(text, want, "确定性字节：同一份数据恒产出同样文本");
        assert_eq!(load_inbox_file(root).unwrap(), file);
    }

    #[test]
    fn dismiss_dedupes_by_id_keeping_first_position() {
        let mut file = InboxFile::default();
        file.dismiss(DismissRecord { id: "a".into(), kind: "cluster".into(), title: "一".into(), at: "t1".into() });
        file.dismiss(DismissRecord { id: "b".into(), kind: "taskstall".into(), title: "二".into(), at: "t2".into() });
        file.dismiss(DismissRecord { id: "a".into(), kind: "cluster".into(), title: "一（更新）".into(), at: "t3".into() });
        assert_eq!(file.dismissed.len(), 2);
        assert_eq!(file.dismissed[0].title, "一（更新）", "同 id 覆盖原记录");
        assert_eq!(file.dismissed[0].at, "t3");
        assert_eq!(file.dismissed[1].id, "b", "首次出现的位置保持不变");
        assert!(file.is_dismissed("a") && file.is_dismissed("b") && !file.is_dismissed("c"));
    }

    #[test]
    fn broken_file_and_wrong_version_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(ARCHMAP_DIR)).unwrap();
        let path = inbox_path(root);
        std::fs::write(&path, "{ not json").unwrap();
        assert!(matches!(load_inbox_file(root), Err(ProtocolError::Json { .. })));
        std::fs::write(&path, "{\"version\":7,\"dismissed\":[]}").unwrap();
        assert!(matches!(load_inbox_file(root), Err(ProtocolError::UnsupportedVersion { .. })));
    }

    /// M3 R1b（D22-2）：0.2.0 旧 inbox.json（仅 dismissed，无 candidates 键）零迁移可读；
    /// 只 dismiss 不落 candidates 键（dismiss-only 文件字节零变化）；首个 submit 后落键。
    #[test]
    fn legacy_dismiss_only_file_reads_and_stays_byte_compatible() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(ARCHMAP_DIR)).unwrap();
        let path = inbox_path(root);
        let legacy = concat!(
            "{\n  \"version\": 0,\n  \"dismissed\": [\n    {\n      \"id\": \"cluster:lib\",\n",
            "      \"type\": \"cluster\",\n      \"title\": \"旧忽略\",\n      \"at\": \"2026-11-14T08:00:00Z\"\n    }\n  ]\n}\n"
        );
        std::fs::write(&path, legacy).unwrap();
        let file = load_inbox_file(root).unwrap();
        assert_eq!(file.candidates.len(), 0, "无 candidates 键按空表兜底");
        assert_eq!(file.dismissed.len(), 1);
        // 再 dismiss 一次：文件不落 candidates 键（字节兼容旧形态）。
        let mut file2 = file.clone();
        file2.dismiss(DismissRecord { id: "pitverify:p4".into(), kind: "pitverify".into(), title: "新忽略".into(), at: "t2".into() });
        save_inbox_file(root, &file2).unwrap();
        let text = std::fs::read_to_string(inbox_path(root)).unwrap();
        assert!(!text.contains("candidates"), "dismiss-only 不落该键：{text}");
        // 首个 submit：落键，round-trip 保真。
        let mut file3 = load_inbox_file(root).unwrap();
        let id = file3.next_candidate_id("spec");
        assert_eq!(id, "spec:1");
        file3.submit(SubmittedCandidate {
            id,
            kind: "spec".into(),
            title: "需求进站自动化".into(),
            payload: serde_json::json!({
                "questions": ["范围含不含移动端？"],
                "spec_md": "# 需求稿",
                "acceptance": [{"text": "…", "check": "cargo test"}],
                "tasks": [{"title": "…"}]
            }),
            by: "鲸α".into(),
            at: "2026-11-15T10:00:00Z".into(),
        });
        file3.submit(SubmittedCandidate {
            id: file3.next_candidate_id("harvest"),
            kind: "harvest".into(),
            title: "会话采收".into(),
            payload: serde_json::json!({"items": [{"kind": "pit", "title": "…"}]}),
            by: "agent".into(),
            at: "2026-11-15T10:01:00Z".into(),
        });
        save_inbox_file(root, &file3).unwrap();
        let text = std::fs::read_to_string(inbox_path(root)).unwrap();
        assert!(text.contains("\"candidates\""), "首个 submit 后落键：{text}");
        assert!(text.contains("\"harvest:1\""), "{text}");
        let back = load_inbox_file(root).unwrap();
        assert_eq!(back, file3);
        // 编号按类独立单调递增。
        assert_eq!(back.next_candidate_id("spec"), "spec:2");
        assert_eq!(back.next_candidate_id("harvest"), "harvest:2");
    }

    /// 候选条目损坏读取显式 protocol_error（id/kind/title/payload/by/at 任一缺空或
    /// kind 不在两类内——引擎写出的恒满足，手编损坏不静默吞）。
    #[test]
    fn corrupt_candidate_entries_are_rejected_explicitly() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(ARCHMAP_DIR)).unwrap();
        let path = inbox_path(root);
        let base = |body: &str| format!("{{\"version\": 0, \"dismissed\": [], \"candidates\": [{body}]}}\n");
        let cases: Vec<(&str, String)> = vec![
            ("id 空", base("{\"id\": \"\", \"type\": \"spec\", \"title\": \"t\", \"payload\": {}, \"by\": \"a\", \"at\": \"t1\"}")),
            ("kind 未知", base("{\"id\": \"x:1\", \"type\": \"bogus\", \"title\": \"t\", \"payload\": {}, \"by\": \"a\", \"at\": \"t1\"}")),
            ("title 空", base("{\"id\": \"x:1\", \"type\": \"spec\", \"title\": \"  \", \"payload\": {}, \"by\": \"a\", \"at\": \"t1\"}")),
            ("payload 非对象", base("{\"id\": \"x:1\", \"type\": \"spec\", \"title\": \"t\", \"payload\": [1,2], \"by\": \"a\", \"at\": \"t1\"}")),
            ("payload 缺失", base("{\"id\": \"x:1\", \"type\": \"spec\", \"title\": \"t\", \"by\": \"a\", \"at\": \"t1\"}")),
            ("by 空", base("{\"id\": \"x:1\", \"type\": \"harvest\", \"title\": \"t\", \"payload\": {}, \"by\": \"\", \"at\": \"t1\"}")),
            ("at 空", base("{\"id\": \"x:1\", \"type\": \"harvest\", \"title\": \"t\", \"payload\": {}, \"by\": \"a\", \"at\": \"\"}")),
        ];
        for (label, text) in cases {
            std::fs::write(&path, &text).unwrap();
            let err = load_inbox_file(root).unwrap_err();
            assert!(matches!(err, ProtocolError::Invalid { .. }), "{label}: {err:?}");
        }
    }
}
