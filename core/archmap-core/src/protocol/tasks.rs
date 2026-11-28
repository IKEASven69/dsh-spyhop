//! tasks/*.md —— 任务库协议（PLAN §4.6 + D12 扩版）。md + YAML frontmatter，页面只是视图。
//!
//! 读取：缺字段按缺省值兜底（`tri` 缺 = 待分诊、`stage` 缺 = 未开工，0.1.0 生成的旧文件
//! 零迁移可读，D12-2）；未知字段原样保留由 [`super::md::MdDoc`] 保证。
//! 写出（仅显式写端点）：新建走 [`compose_task`]（确定性字节）；更新只改已知字段行
//! （[`apply_update`]），注释、未知字段、正文、行尾与 BOM 逐字节保留。
//! 五态分诊 `tri` 与执行五阶段 `stage` 的取值白名单只在**写端点**校验；读取容忍手编的
//! 其他值（原样展示，引擎不擅自改写用户数据）。

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::md::{self, MdDoc};
use super::{io_error, ProtocolError, ARCHMAP_DIR};

/// 任务库目录（PLAN §4.1 骨架之一）。
pub const TASKS_DIR: &str = "tasks";

/// 「待验收」阶段值（D31 反收据）：只能由 R3a 的 task/submit 证据复跑全过触发——
/// task/create·task/update 对该值一律 `bad_param` 拒绝手工置态；读取容忍与 GET stage
/// 过滤仍接受本值（写侧提交、读侧展示不受影响）。
pub const STAGE_PENDING_REVIEW: &str = "待验收";
/// 执行阶段白名单（PLAN §4.6 五阶段 + M3 R1b（D24）增补「待验收」一个值——加值不改名，
/// 0.1.0/0.2.0 旧文件零迁移，读取本就容忍任意值；「待验收」由 R3a 的 task/submit 证据
/// 复跑全过触发，本切片只扩白名单）。写端点白名单；读取容忍任意值。
pub const STAGES: &[&str] =
    &["未开工", "设计中", "实现中", STAGE_PENDING_REVIEW, "验证中", "已归档"];
/// 分诊五态（PLAN §11.0 M2-2 定稿，原型 :661 `TRI` 同款）。写端点白名单；读取容忍任意值。
pub const TRIS: &[&str] = &["待分诊", "等信息", "可派发", "需人工", "不修"];

/// `tri` 缺省（D12-2：缺字段按缺省兜底）。
pub const TRI_DEFAULT: &str = "待分诊";
/// `stage` 缺省。
pub const STAGE_DEFAULT: &str = "未开工";
/// `agent` 缺省（原型 :525 同款）。
pub const AGENT_DEFAULT: &str = "待派发";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Task {
    pub id: String,
    pub title: String,
    /// frontmatter 的 `type`（任务种类：实现/修复/重构/…，自由文本）。
    #[serde(rename = "type")]
    pub task_type: String,
    pub stage: String,
    pub tri: String,
    /// 计划影响的功能 id（原型 planned）。
    pub planned: Vec<String>,
    /// 实际改动的功能 id（原型 actual.path）。
    pub actual: Vec<String>,
    /// 仓内相对路径（POSIX 风格）。
    pub files: Vec<String>,
    pub agent: String,
    /// 相关文档（相对项目根的 md 路径）。
    pub docs: Vec<String>,
    /// 交付声称覆盖的验收条目（M3 R1a，D32）：可选 `covers:` 列表，成员格式
    /// `<功能id>:<验收条目id>`（如 `F1:A2`）。缺省 = 未声明（不落该键，0.2.0 旧文件
    /// 零迁移可读）。写端点校验成员格式合法且引用存在（引用不存在 → bad_param）；
    /// 人手直编绕过端点不受限——读侧容忍失联引用、原样返回（「条目已不存在」的
    /// 标注在呈现面做）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub covers: Option<Vec<String>>,
    /// 完工证据最终清单（M3 R3a，D31）：可选 `evidence:` 列表，只由 `task/submit`
    /// 证据复跑**全过**时落档（引擎认识字段的确定性写路径）。每条 = 单行紧凑 JSON
    /// 对象字符串，键序固定 `cmd/exit/at/ref/note`（exit = 引擎复跑退出码——以引擎
    /// 为准，申报值的比对留痕在响应与 check 事件 sum；ref = `<功能id>` 或
    /// `<功能id>:<验收条目id>`）。缺省 = 未声明（不落该键，0.2.0 旧文件零迁移可读）；
    /// 读侧容忍手编任意字符串原样返回（呈现面解析，坏条目如实标注）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<Vec<String>>,
    /// frontmatter 之后的正文（自由 markdown，原样）。
    pub body: String,
}

impl Task {
    /// 从一份已解析的 md 文档读任务（缺字段按缺省兜底；`id` 缺省由调用方给文件名 stem）。
    pub fn from_doc(doc: &MdDoc, fallback_id: &str) -> Task {
        Task {
            id: doc.id().unwrap_or_else(|| fallback_id.to_string()),
            title: doc.title().unwrap_or_default(),
            task_type: doc.get_str("type").unwrap_or_default(),
            stage: doc.get_str("stage").unwrap_or_else(|| STAGE_DEFAULT.to_string()),
            tri: doc.get_str("tri").unwrap_or_else(|| TRI_DEFAULT.to_string()),
            planned: doc.get_list("planned").unwrap_or_default(),
            actual: doc.get_list("actual").unwrap_or_default(),
            files: doc.get_list("files").unwrap_or_default(),
            agent: doc.get_str("agent").unwrap_or_else(|| AGENT_DEFAULT.to_string()),
            docs: doc.get_list("docs").unwrap_or_default(),
            covers: doc.get_list("covers").filter(|v| !v.is_empty()),
            evidence: doc.get_list("evidence").filter(|v| !v.is_empty()),
            body: doc.body().to_string(),
        }
    }

    /// 写入 frontmatter 的已知字段（顺序 = compose 的字段顺序；update 走 [`apply_update`]）。
    /// `covers` 为 Some（非空）才落该键——未声明不落键（字节兼容 0.2.0 旧文件）。
    fn fields(&self) -> Vec<(&'static str, String)> {
        let scalar = |v: &str| md::format_scalar(v);
        let list = |items: &[String]| {
            format!("[{}]", items.iter().map(|i| md::format_item(i)).collect::<Vec<_>>().join(", "))
        };
        let mut out: Vec<(&'static str, String)> = vec![
            ("id", scalar(&self.id)),
            ("title", scalar(&self.title)),
            ("type", scalar(&self.task_type)),
            ("stage", scalar(&self.stage)),
            ("tri", scalar(&self.tri)),
            ("planned", list(&self.planned)),
            ("actual", list(&self.actual)),
            ("files", list(&self.files)),
            ("agent", scalar(&self.agent)),
            ("docs", list(&self.docs)),
        ];
        if let Some(covers) = &self.covers {
            if !covers.is_empty() {
                out.push(("covers", list(covers)));
            }
        }
        if let Some(evidence) = &self.evidence {
            if !evidence.is_empty() {
                out.push(("evidence", list(evidence)));
            }
        }
        out
    }
}

/// 由任务构造一份新 md 文档（引擎新建文件的唯一路径：同一份任务恒产出同样的字节）。
pub fn compose_task(task: &Task) -> MdDoc {
    MdDoc::compose(&task.fields(), &task.body)
}

/// 把更新套进一份已解析文档：只改任务已知字段，其余行（注释/未知字段）与正文原样。
/// `covers` 为 None 时该行原样保留（未声明 ≠ 清除；显式清除由端点另行置 null）。
pub fn apply_update(doc: &mut MdDoc, task: &Task) {
    for (key, value) in task.fields() {
        if key == "id" {
            continue; // id 是身份，update 不改
        }
        // 列表字段 set_list、标量字段 set_str：md 层保留行尾注释与对齐空白。
        if matches!(key, "planned" | "actual" | "files" | "docs" | "covers" | "evidence") {
            let items: Vec<String> = task_field_list(task, key);
            doc.set_list(key, &items);
        } else {
            doc.set_str(key, &value);
        }
    }
}

fn task_field_list(task: &Task, key: &str) -> Vec<String> {
    match key {
        "planned" => task.planned.clone(),
        "actual" => task.actual.clone(),
        "files" => task.files.clone(),
        "docs" => task.docs.clone(),
        "covers" => task.covers.clone().unwrap_or_default(),
        "evidence" => task.evidence.clone().unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// `.archmap/tasks/` 目录路径。
pub fn tasks_dir(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(TASKS_DIR)
}

/// 任务 id 是否可安全用作文件名 stem（引擎编的 `t<n>`；update/delete 按 id 找文件时的防御）。
fn safe_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|x| x.is_ascii_alphanumeric() || *x == b'-' || *x == b'_')
}

/// 单个任务文件的路径（`<id>.md`；id 含路径非法字符时返回 None——引擎编的 id 恒安全）。
pub fn task_file_path(root: &Path, id: &str) -> Option<PathBuf> {
    safe_id(id).then(|| tasks_dir(root).join(format!("{id}.md")))
}

/// 列出任务库全部任务：扫 `*.md`（递归一层都不做——任务库是平目录），按文件名字典序。
/// 单文件损坏（非 UTF-8 / frontmatter 未闭合）→ `protocol_error`（引擎管理的协议库，
/// 损坏必须显式暴露）；目录不存在 → 空表。
pub fn load_tasks(root: &Path) -> Result<Vec<Task>, ProtocolError> {
    let dir = tasks_dir(root);
    let mut files: Vec<PathBuf> = match fs::read_dir(&dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "md"))
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(&dir, e)),
    };
    files.sort();
    let mut out = Vec::new();
    for path in files {
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let doc = super::md::read_md(&path)?;
        out.push(Task::from_doc(&doc, &stem));
    }
    Ok(out)
}

/// 现有 `t<数字>` 形态 id 的最大 n + 1（无则 t1）。单调递增不复活已删除的 id
/// （与 feature 编号同纪律：events.jsonl 只追加，复活 id 会让历史歧义）。
pub fn next_task_id(tasks: &[Task]) -> String {
    let max = tasks
        .iter()
        .filter_map(|t| t.id.strip_prefix('t').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("t{}", max + 1)
}

/// 按 id 找任务文件：先试 `<id>.md`（正名），再扫全目录匹配 frontmatter 的 id
/// （兼容用户改过文件名的手编文件）。找到返回（路径，解析后的文档）。
pub fn find_task(root: &Path, id: &str) -> Result<Option<(PathBuf, MdDoc)>, ProtocolError> {
    if let Some(path) = task_file_path(root, id) {
        if path.is_file() {
            let doc = super::md::read_md(&path)?;
            if doc.id().as_deref() == Some(id) {
                return Ok(Some((path, doc)));
            }
        }
    }
    let dir = tasks_dir(root);
    let mut files: Vec<PathBuf> = match fs::read_dir(&dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "md"))
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_error(&dir, e)),
    };
    files.sort();
    for path in files {
        let doc = super::md::read_md(&path)?;
        if doc.id().as_deref() == Some(id) {
            return Ok(Some((path, doc)));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PLAN §4.6 的定稿样例 + D12 扩版 `tri` 字段。
    const CANONICAL: &str = "---\nid: t1\ntitle: 分诊阈值热更新\ntype: 实现\nstage: 未开工\ntri: 待分诊\nplanned: [F2, F3]\nactual: []\nfiles: []\nagent: 待派发\ndocs: []\n---\n（正文自由 markdown）\n";

    fn sample() -> Task {
        Task {
            id: "t1".into(),
            title: "分诊阈值热更新".into(),
            task_type: "实现".into(),
            stage: "未开工".into(),
            tri: "待分诊".into(),
            planned: vec!["F2".into(), "F3".into()],
            actual: vec![],
            files: vec![],
            agent: "待派发".into(),
            docs: vec![],
            covers: None,
            evidence: None,
            body: "（正文自由 markdown）\n".into(),
        }
    }

    #[test]
    fn compose_is_deterministic_and_round_trips() {
        let a = compose_task(&sample()).to_text();
        let b = compose_task(&sample()).to_text();
        assert_eq!(a, b, "同一份任务两次 compose 字节一致");
        assert_eq!(a, CANONICAL);
        let back = MdDoc::parse(&a).unwrap();
        let t = Task::from_doc(&back, "t9");
        assert_eq!(t, sample());
    }

    #[test]
    fn quote_round_trip_on_tricky_values() {
        let mut t = sample();
        t.title = "带: 冒号与 # 注释".into();
        t.task_type = "\"引号\"".into();
        t.planned = vec!["F1".into(), "带,逗号".into()];
        let text = compose_task(&t).to_text();
        let back = Task::from_doc(&MdDoc::parse(&text).unwrap(), "x");
        assert_eq!(back.title, t.title);
        assert_eq!(back.task_type, t.task_type);
        assert_eq!(back.planned, t.planned);
    }

    /// D12-2 兼容夹具：0.1.0 生成的旧任务文件没有 `tri`/`actual`，缺字段按缺省兜底，
    /// 未知字段与正文逐字节保留。
    #[test]
    fn legacy_0_1_0_file_reads_with_defaults_and_preserves_unknowns() {
        let legacy = "---\nid: t1\ntitle: 旧任务\ntype: 修复\nstage: 实现中\nplanned: [F2]\nfiles: []\nagent: 鲸α\ndocs: []\ncustom-x: keepme\n---\n旧正文\n";
        let doc = MdDoc::parse(legacy).unwrap();
        let t = Task::from_doc(&doc, "t1");
        assert_eq!(t.tri, TRI_DEFAULT);
        assert_eq!(t.stage, "实现中");
        assert_eq!(t.actual, Vec::<String>::new());
        // 更新套上去后：新字段追加、未知字段与正文原样。
        let mut updated = doc.clone();
        let mut next = t.clone();
        next.tri = "可派发".into();
        next.actual = vec!["F2".into()];
        apply_update(&mut updated, &next);
        let text = updated.to_text();
        assert!(text.contains("tri: 可派发\n"));
        assert!(text.contains("actual: [F2]\n"));
        assert!(text.contains("custom-x: keepme\n"));
        assert!(text.ends_with("---\n旧正文\n"));
    }

    #[test]
    fn update_preserves_comments_and_body_byte_exact() {
        let src = "---\nid: t2\ntitle: 手编任务          # 行尾注释\ntype: 设计\nstage: 未开工\ntri: 待分诊\nplanned: []\nactual: []\nfiles: []\nagent: 待派发\ndocs: []\n# 整行注释不许丢\nuser-field: 1\n---\n正文不动\n";
        let doc = MdDoc::parse(src).unwrap();
        let mut next = Task::from_doc(&doc, "t2");
        next.stage = "实现中".into();
        next.tri = "需人工".into();
        let mut updated = doc;
        apply_update(&mut updated, &next);
        let out = updated.to_text();
        assert!(out.contains("stage: 实现中\n"));
        assert!(out.contains("tri: 需人工\n"));
        assert!(out.contains("title: 手编任务          # 行尾注释\n"));
        assert!(out.contains("# 整行注释不许丢\n"));
        assert!(out.contains("user-field: 1\n"));
        assert!(out.ends_with("---\n正文不动\n"));
    }

    #[test]
    fn id_whitelist_and_next_id() {
        assert!(task_file_path(Path::new("/x"), "t1").is_some());
        assert!(task_file_path(Path::new("/x"), "../evil").is_none());
        assert!(task_file_path(Path::new("/x"), "a/b").is_none());
        assert!(task_file_path(Path::new("/x"), "").is_none());
        let empty: Vec<Task> = Vec::new();
        assert_eq!(next_task_id(&empty), "t1");
        let mut ts = vec![sample()];
        ts[0].id = "t3".into();
        assert_eq!(next_task_id(&ts), "t4");
        ts[0].id = "自定义".into(); // 非 t<数字> 形态不参与编号
        assert_eq!(next_task_id(&ts), "t1");
    }

    #[test]
    fn load_tasks_sorts_and_defaults_missing_fields() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let tdir = tasks_dir(root);
        fs::create_dir_all(&tdir).unwrap();
        fs::write(tdir.join("b.md"), "---\nid: t2\ntitle: 乙\n---\n").unwrap();
        fs::write(tdir.join("a.md"), "---\nid: t1\ntitle: 甲\ntri: 可派发\n---\n").unwrap();
        fs::write(tdir.join("notes.txt"), "不是任务").unwrap();
        let ts = load_tasks(root).unwrap();
        assert_eq!(ts.len(), 2);
        assert_eq!(ts[0].id, "t1");
        assert_eq!(ts[0].tri, "可派发");
        assert_eq!(ts[1].id, "t2");
        assert_eq!(ts[1].tri, TRI_DEFAULT);
        assert_eq!(ts[1].stage, STAGE_DEFAULT);
        // 无目录 → 空
        let empty = tempfile::tempdir().unwrap();
        assert!(load_tasks(empty.path()).unwrap().is_empty());
    }

    #[test]
    fn load_tasks_rejects_broken_frontmatter() {
        let dir = tempfile::tempdir().unwrap();
        let tdir = tasks_dir(dir.path());
        fs::create_dir_all(&tdir).unwrap();
        fs::write(tdir.join("t1.md"), "---\nid: t1\n没有闭合\n").unwrap();
        assert!(matches!(load_tasks(dir.path()), Err(ProtocolError::Format { .. })));
    }

    #[test]
    fn find_task_prefers_canonical_then_scans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let tdir = tasks_dir(root);
        fs::create_dir_all(&tdir).unwrap();
        // 正名文件
        fs::write(tdir.join("t1.md"), "---\nid: t1\ntitle: 甲\n---\n").unwrap();
        let (p, doc) = find_task(root, "t1").unwrap().unwrap();
        assert!(p.ends_with("t1.md"));
        assert_eq!(doc.id().as_deref(), Some("t1"));
        // 改名文件（frontmatter id 仍在）：正名不存在时扫描命中
        fs::rename(tdir.join("t1.md"), tdir.join("renamed.md")).unwrap();
        let (p, doc) = find_task(root, "t1").unwrap().unwrap();
        assert!(p.ends_with("renamed.md"));
        assert_eq!(doc.id().as_deref(), Some("t1"));
        assert!(find_task(root, "nope").unwrap().is_none());
    }

    /// M3 R1a（D32）：covers round-trip——写回落该键、未声明不落键、确定性字节、
    /// 0.2.0 旧任务文件（无 covers 键）零迁移可读且更新不添键。
    #[test]
    fn covers_round_trips_and_legacy_file_reads_none() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let tdir = tasks_dir(root);
        fs::create_dir_all(&tdir).unwrap();
        // 0.2.0 旧任务文件：无 covers 键 → 读侧 None；apply_update（未提 covers）不添键。
        let legacy = "---
id: t1
title: 旧任务
type: 实现
stage: 未开工
tri: 待分诊
planned: [F1]
actual: []
files: []
agent: 待派发
docs: []
---
旧正文
";
        fs::write(tdir.join("t1.md"), legacy).unwrap();
        let doc = super::super::md::read_md(&tdir.join("t1.md")).unwrap();
        let mut t = Task::from_doc(&doc, "t1");
        assert_eq!(t.covers, None);
        t.stage = "实现中".into();
        let mut updated = doc;
        apply_update(&mut updated, &t);
        let text = updated.to_text();
        assert!(!text.contains("covers"), "未声明不落该键：{text}");
        assert!(text.ends_with("---
旧正文
"));

        // 声明 covers：compose 落键、round-trip 保真、确定性字节。
        let mut declared = sample();
        declared.covers = Some(vec!["F1:A1".into(), "F2:A3".into()]);
        let text_a = compose_task(&declared).to_text();
        let text_b = compose_task(&declared).to_text();
        assert_eq!(text_a, text_b, "同一份任务两次 compose 字节一致");
        assert!(text_a.contains("covers: [F1:A1, F2:A3]
"), "{text_a}");
        let back = Task::from_doc(&MdDoc::parse(&text_a).unwrap(), "x");
        assert_eq!(back.covers.as_ref().unwrap(), &vec!["F1:A1".to_string(), "F2:A3".to_string()]);
        // update 走 apply_update：covers 值重写、其余行与正文原样。
        let src = "---
id: t2
title: 手编任务          # 行尾注释
type: 设计
stage: 未开工
tri: 待分诊
planned: []
actual: []
files: []
agent: 待派发
docs: []
# 整行注释不许丢
---
正文不动
";
        let doc = MdDoc::parse(src).unwrap();
        let mut next = Task::from_doc(&doc, "t2");
        next.covers = Some(vec!["F1:A2".into()]);
        let mut updated = doc;
        apply_update(&mut updated, &next);
        let out = updated.to_text();
        assert!(out.contains("covers: [F1:A2]
"), "{out}");
        assert!(out.contains("# 整行注释不许丢
"));
        assert!(out.ends_with("---
正文不动
"));
        // 读侧容忍失联引用（手编引用不存在的条目 → 原样返回）。
        fs::write(tdir.join("t9.md"), "---
id: t9
title: 失联
covers: [F99:A9]
---
").unwrap();
        let ts = load_tasks(root).unwrap();
        let t9 = ts.iter().find(|t| t.id == "t9").unwrap();
        assert_eq!(t9.covers.as_ref().unwrap(), &vec!["F99:A9".to_string()]);
    }

    /// 显式清除：set_null 落 `covers: null`，读侧归一为 None（空/缺省同口径）。
    #[test]
    fn covers_clear_reads_none() {
        let src = "---
id: t1
title: 甲
covers: null
---
";
        let t = Task::from_doc(&MdDoc::parse(src).unwrap(), "t1");
        assert_eq!(t.covers, None, "null 读侧 = 未声明");
        let empty = "---
id: t1
title: 甲
covers: []
---
";
        let t = Task::from_doc(&MdDoc::parse(empty).unwrap(), "t1");
        assert_eq!(t.covers, None, "空列表读侧 = 未声明");
    }

    /// M3 R3a（D31）：evidence 完工证据清单 round-trip——单行 JSON 对象字符串是列表项
    /// （引号/逗号/花括号过 format_item 引号转义后回读一致）、未声明不落键、0.2.0 旧
    /// 文件零迁移、手编坏条目原样返回（读侧容忍）。
    #[test]
    fn evidence_round_trips_and_legacy_file_reads_none() {
        let item = r#"{"cmd":"git --version","exit":0,"at":"2026-11-16T08:00:00Z","ref":"F1:A1","note":"会话日志 line 12"}"#;
        let mut t = sample();
        t.evidence = Some(vec![item.to_string()]);
        let text_a = compose_task(&t).to_text();
        let text_b = compose_task(&t).to_text();
        assert_eq!(text_a, text_b, "同一份任务两次 compose 字节一致");
        assert!(text_a.contains("evidence: [\"{\\\"cmd\\\""), "{text_a}");
        let back = Task::from_doc(&MdDoc::parse(&text_a).unwrap(), "x");
        assert_eq!(back.evidence.as_ref().unwrap(), &vec![item.to_string()], "JSON 串列表项回读逐字节一致");

        // 0.2.0 旧任务文件（无 evidence 键）→ 未声明；claim/submit 之外的 update 不添键。
        let dir = tempfile::tempdir().unwrap();
        let tdir = tasks_dir(dir.path());
        fs::create_dir_all(&tdir).unwrap();
        let legacy = "---\nid: t1\ntitle: 旧任务\nstage: 未开工\ntri: 待分诊\n---\n旧正文\n";
        fs::write(tdir.join("t1.md"), legacy).unwrap();
        let doc = super::super::md::read_md(&tdir.join("t1.md")).unwrap();
        let mut old = Task::from_doc(&doc, "t1");
        assert_eq!(old.evidence, None);
        old.agent = "鲸α".into();
        let mut updated = doc;
        apply_update(&mut updated, &old);
        let text = updated.to_text();
        assert!(!text.contains("evidence"), "未声明不落该键：{text}");

        // 手编坏条目（非 JSON 字符串）读侧原样返回，不解析不报错（呈现面标注）。
        fs::write(tdir.join("t8.md"), "---\nid: t8\ntitle: 手编\nevidence: [随手写的条目]\n---\n").unwrap();
        let ts = load_tasks(dir.path()).unwrap();
        let t8 = ts.iter().find(|x| x.id == "t8").unwrap();
        assert_eq!(t8.evidence.as_ref().unwrap(), &vec!["随手写的条目".to_string()]);
    }

    /// M3 R1b（D24）：stage 写端点白名单增补「待验收」一个值——加值不改名，
    /// 既有五值原样保留（读取本就容忍任意值，白名单只在写端点生效）。
    #[test]
    fn stage_whitelist_gains_pending_review_value_only() {
        assert_eq!(
            STAGES,
            &["未开工", "设计中", "实现中", "待验收", "验证中", "已归档"],
            "加值不改名：原五值不变、待验收插在验证中之前（生命周期顺序）"
        );
        // 写侧确定性：stage 落「待验收」的任务 compose 与读回一致。
        let mut t = sample();
        t.stage = "待验收".into();
        let text = compose_task(&t).to_text();
        assert!(text.contains("stage: 待验收\n"), "{text}");
        let back = Task::from_doc(&MdDoc::parse(&text).unwrap(), "t1");
        assert_eq!(back.stage, "待验收");
    }
}
