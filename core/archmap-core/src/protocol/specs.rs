//! specs/*.md —— 需求库协议（M3 R1b，D22，PLAN §13.2）。md + YAML frontmatter，
//! 页面只是视图；与 tasks/pits/memory 同款纪律。
//!
//! 读取：缺字段按缺省值兜底（`type`/`status` 自由文本缺 = 空串、`mounts` 缺 = 空列表，
//! 0.2.0 及更早的项目没有本目录——specs 是 0.2.1 新目录，零迁移问题不存在）；未知字段
//! 原样保留由 [`super::md::MdDoc`] 保证。写端点不对 `type`/`status` 做取值白名单
//!（D22 只定字段名：需求种类与状态都是自由文本，白名单属 R2 呈现面拍板后再议）。
//! 写出（仅显式写端点）：新建走 [`compose_spec`]（确定性字节）；更新只改已知字段行
//!（[`apply_update`]），注释、未知字段、正文、行尾与 BOM 逐字节保留。
//!
//! `mounts` 挂载 key 口径（D22「同 pit 口径三前缀形态」）：`dir:<relpath>` / `file:<relpath>`
//! / 可选 `feature:<id>`（挂功能）。写端点校验三种前缀形态（api 侧 [`crate::protocol::pit`]
//! 同款函数语义）；读取容忍手编的其他值（含裸功能 id），引擎不擅自改写用户数据。
//!
//! 目录 `.archmap/specs/` **不进 init 骨架**（0.2.1 新目录；骨架形态与 0.2.0 逐字节一致，
//! `project/init` 的 created 清单不变）——首个 spec/create 时由端点惰性创建目录（与
//! inbox.json/memory.json 惰性创建同款先例）。读取端目录缺失 = 空表。

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::md::{self, MdDoc};
use super::{io_error, ProtocolError, ARCHMAP_DIR};

/// 需求库目录（D22 定稿路径 `.archmap/specs/`）。
pub const SPECS_DIR: &str = "specs";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Spec {
    pub id: String,
    pub title: String,
    /// frontmatter 的 `type`（需求种类：自由文本，D22）。
    #[serde(rename = "type")]
    pub spec_type: String,
    /// 状态（自由文本，D22 未定枚举；写端点不做白名单）。
    pub status: String,
    /// 挂载节点 key 列表（`dir:<relpath>` / `file:<relpath>` / 可选 `feature:<id>`，同 pit 口径）。
    pub mounts: Vec<String>,
    /// frontmatter 之后的正文（需求陈述，自由 markdown，原样）。
    pub body: String,
    /// 文件修改时刻（Unix 秒；M3 R2 加字段不改名——GET /api/specs 呈现面排序与阅读页
    /// 修改时刻用；compose/apply_update 不写它，协议文件字节不含该键。测试构造无盘文件
    /// 时为 0 = 未知）。
    pub mtime: u64,
}

impl Spec {
    /// 从一份已解析的 md 文档读需求（缺字段按缺省兜底；`id` 缺省由调用方给文件名 stem；
    /// `mtime` 由调用方 stat 文件得到，测试/无盘场景传 0）。
    pub fn from_doc(doc: &MdDoc, fallback_id: &str, mtime: u64) -> Spec {
        Spec {
            id: doc.id().unwrap_or_else(|| fallback_id.to_string()),
            title: doc.title().unwrap_or_default(),
            spec_type: doc.get_str("type").unwrap_or_default(),
            status: doc.get_str("status").unwrap_or_default(),
            mounts: doc.get_list("mounts").unwrap_or_default(),
            body: doc.body().to_string(),
            mtime,
        }
    }

    /// 写入 frontmatter 的已知字段（顺序 = compose 的字段顺序；update 走 [`apply_update`]）。
    fn fields(&self) -> Vec<(&'static str, String)> {
        let scalar = |v: &str| md::format_scalar(v);
        let list = |items: &[String]| {
            format!("[{}]", items.iter().map(|i| md::format_item(i)).collect::<Vec<_>>().join(", "))
        };
        vec![
            ("id", scalar(&self.id)),
            ("title", scalar(&self.title)),
            ("type", scalar(&self.spec_type)),
            ("status", scalar(&self.status)),
            ("mounts", list(&self.mounts)),
        ]
    }
}

/// 由需求构造一份新 md 文档（引擎新建文件的唯一路径：同一份需求恒产出同样的字节）。
pub fn compose_spec(spec: &Spec) -> MdDoc {
    MdDoc::compose(&spec.fields(), &spec.body)
}

/// 把更新套进一份已解析文档：只改需求已知字段，其余行（注释/未知字段）与正文原样。
/// 标量走 [`md::MdDoc::set_str`]（原始值单次格式化；id 是身份不改）。
pub fn apply_update(doc: &mut MdDoc, spec: &Spec) {
    doc.set_str("title", &spec.title);
    doc.set_str("type", &spec.spec_type);
    doc.set_str("status", &spec.status);
    doc.set_list("mounts", &spec.mounts);
}

/// `.archmap/specs/` 目录路径。
pub fn specs_dir(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(SPECS_DIR)
}

/// 需求 id 是否可安全用作文件名 stem（引擎编的 `s<n>`；update/delete 按 id 找文件时的防御）。
fn safe_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|x| x.is_ascii_alphanumeric() || *x == b'-' || *x == b'_')
}

/// 单个需求文件的路径（`<id>.md`；id 含路径非法字符时返回 None——引擎编的 id 恒安全）。
pub fn spec_file_path(root: &Path, id: &str) -> Option<PathBuf> {
    safe_id(id).then(|| specs_dir(root).join(format!("{id}.md")))
}

/// 文件修改时刻（Unix 秒；stat 失败按 0 = 未知，绝不因此报错）。
fn mtime_secs(p: &Path) -> u64 {
    p.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 列出需求库全部需求：扫 `*.md`（平目录），按文件名字典序。
/// 单文件损坏（非 UTF-8 / frontmatter 未闭合）→ `protocol_error`（引擎管理的协议库，
/// 损坏必须显式暴露）；目录不存在（未建目录 / 0.2.0 旧项目）→ 空表。
pub fn load_specs(root: &Path) -> Result<Vec<Spec>, ProtocolError> {
    let dir = specs_dir(root);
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
        out.push(Spec::from_doc(&doc, &stem, mtime_secs(&path)));
    }
    Ok(out)
}

/// 现有 `s<数字>` 形态 id 的最大 n + 1（无则 s1）。单调递增不复活已删除的 id
///（与 feature/task/pit 编号同纪律：events.jsonl 只追加，复活 id 会让历史歧义）。
pub fn next_spec_id(specs: &[Spec]) -> String {
    let max = specs
        .iter()
        .filter_map(|t| t.id.strip_prefix('s').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("s{}", max + 1)
}

/// 按 id 找需求文件：先试 `<id>.md`（正名），再扫全目录匹配 frontmatter 的 id
///（兼容用户改过文件名的手编文件）。找到返回（路径，解析后的文档）。
pub fn find_spec(root: &Path, id: &str) -> Result<Option<(PathBuf, MdDoc)>, ProtocolError> {
    if let Some(path) = spec_file_path(root, id) {
        if path.is_file() {
            let doc = super::md::read_md(&path)?;
            if doc.id().as_deref() == Some(id) {
                return Ok(Some((path, doc)));
            }
        }
    }
    let dir = specs_dir(root);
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

    /// D22 定稿字段集的确定性 compose 样例（id/title/type/status/mounts + 正文）。
    const CANONICAL: &str = "---\nid: s1\ntitle: 需求进站自动化\ntype: 需求\nstatus: 草稿\nmounts: [feature:F2, dir:ops]\n---\n（需求陈述，自由 markdown）\n";

    fn sample() -> Spec {
        Spec {
            id: "s1".into(),
            title: "需求进站自动化".into(),
            spec_type: "需求".into(),
            status: "草稿".into(),
            mounts: vec!["feature:F2".into(), "dir:ops".into()],
            body: "（需求陈述，自由 markdown）\n".into(),
            mtime: 0,
        }
    }

    #[test]
    fn compose_is_deterministic_and_round_trips() {
        let a = compose_spec(&sample()).to_text();
        let b = compose_spec(&sample()).to_text();
        assert_eq!(a, b, "同一份需求两次 compose 字节一致");
        assert_eq!(a, CANONICAL);
        let back = MdDoc::parse(&a).unwrap();
        let s = Spec::from_doc(&back, "s9", 0);
        assert_eq!(s, sample());
    }

    #[test]
    fn compose_with_tricky_values_round_trips() {
        let mut t = sample();
        t.title = "带: 冒号与 # 注释".into();
        t.spec_type = "\"引号\"".into();
        t.mounts = vec!["file:lib/a, b.md".into(), "feature:F1".into()];
        let text = compose_spec(&t).to_text();
        let back = Spec::from_doc(&MdDoc::parse(&text).unwrap(), "x", 0);
        assert_eq!(back.title, t.title);
        assert_eq!(back.spec_type, t.spec_type);
        assert_eq!(back.mounts, t.mounts);
    }

    /// 手编容错夹具：缺字段按缺省兜底（type/status 空、mounts 空），未知字段与正文
    /// 逐字节保留；裸功能 id 挂载原样返回（引擎不改写用户数据）。
    #[test]
    fn legacy_handmade_file_reads_with_defaults_and_preserves_unknowns() {
        let legacy = "---\nid: s1\ntitle: 旧需求\nmounts: [F2]\ncustom-x: keepme\n---\n旧正文\n";
        let doc = MdDoc::parse(legacy).unwrap();
        let s = Spec::from_doc(&doc, "s1", 0);
        assert_eq!(s.spec_type, "");
        assert_eq!(s.status, "");
        assert_eq!(s.mounts, vec!["F2".to_string()], "裸功能 id 原样返回");
        // 更新套上去后：新字段追加、未知字段与正文原样。
        let mut updated = doc.clone();
        let mut next = s.clone();
        next.status = "草稿".into();
        next.mounts = vec!["feature:F2".into()];
        apply_update(&mut updated, &next);
        let text = updated.to_text();
        assert!(text.contains("status: 草稿\n"));
        assert!(text.contains("type: \"\"\n") || text.contains("type: \n"), "{text}");
        assert!(text.contains("mounts: [feature:F2]\n"));
        assert!(text.contains("custom-x: keepme\n"));
        assert!(text.ends_with("---\n旧正文\n"));
    }

    #[test]
    fn update_preserves_comments_and_body_byte_exact() {
        let src = "---\nid: s2\ntitle: 手编需求          # 行尾注释\ntype: 需求\nstatus: 评审中\nmounts: []\n# 整行注释不许丢\nuser-field: 1\n---\n正文不动\n";
        let doc = MdDoc::parse(src).unwrap();
        let mut next = Spec::from_doc(&doc, "s2", 0);
        next.status = "已采纳".into();
        next.mounts = vec!["feature:F4".into()];
        let mut updated = doc;
        apply_update(&mut updated, &next);
        let out = updated.to_text();
        assert!(out.contains("status: 已采纳\n"));
        assert!(out.contains("mounts: [feature:F4]\n"));
        assert!(out.contains("title: 手编需求          # 行尾注释\n"));
        assert!(out.contains("# 整行注释不许丢\n"));
        assert!(out.contains("user-field: 1\n"));
        assert!(out.ends_with("---\n正文不动\n"));
    }

    #[test]
    fn id_whitelist_and_next_id() {
        assert!(spec_file_path(Path::new("/x"), "s1").is_some());
        assert!(spec_file_path(Path::new("/x"), "../evil").is_none());
        assert!(spec_file_path(Path::new("/x"), "a/b").is_none());
        assert!(spec_file_path(Path::new("/x"), "").is_none());
        let empty: Vec<Spec> = Vec::new();
        assert_eq!(next_spec_id(&empty), "s1");
        let mut ss = vec![sample()];
        ss[0].id = "s3".into();
        assert_eq!(next_spec_id(&ss), "s4");
        ss[0].id = "自定义".into(); // 非 s<数字> 形态不参与编号
        assert_eq!(next_spec_id(&ss), "s1");
    }

    #[test]
    fn load_specs_sorts_defaults_and_empty_without_dir() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sdir = specs_dir(root);
        fs::create_dir_all(&sdir).unwrap();
        fs::write(sdir.join("b.md"), "---\nid: s2\ntitle: 乙\nstatus: 评审中\n---\n").unwrap();
        fs::write(sdir.join("a.md"), "---\nid: s1\ntitle: 甲\ntype: 需求\n---\n").unwrap();
        fs::write(sdir.join("notes.txt"), "不是需求").unwrap();
        let ss = load_specs(root).unwrap();
        assert_eq!(ss.len(), 2);
        assert_eq!(ss[0].id, "s1");
        assert_eq!(ss[0].status, "");
        assert_eq!(ss[1].id, "s2");
        assert_eq!(ss[1].spec_type, "");
        // M3 R2 加字段：mtime = 磁盘文件修改时刻（Unix 秒，>0；只随 GET 透出，不写协议文件）。
        assert!(ss[0].mtime > 0, "真文件 mtime 应取到（Unix 秒）");
        // 无目录（0.2.0 旧项目 / 首个 create 前）→ 空表不报错。
        let empty = tempfile::tempdir().unwrap();
        assert!(load_specs(empty.path()).unwrap().is_empty());
        assert!(find_spec(empty.path(), "s1").unwrap().is_none());
    }

    #[test]
    fn load_specs_rejects_broken_frontmatter() {
        let dir = tempfile::tempdir().unwrap();
        let sdir = specs_dir(dir.path());
        fs::create_dir_all(&sdir).unwrap();
        fs::write(sdir.join("s1.md"), "---\nid: s1\n没有闭合\n").unwrap();
        assert!(matches!(load_specs(dir.path()), Err(ProtocolError::Format { .. })));
    }

    #[test]
    fn find_spec_prefers_canonical_then_scans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sdir = specs_dir(root);
        fs::create_dir_all(&sdir).unwrap();
        // 正名文件
        fs::write(sdir.join("s1.md"), "---\nid: s1\ntitle: 甲\n---\n").unwrap();
        let (p, doc) = find_spec(root, "s1").unwrap().unwrap();
        assert!(p.ends_with("s1.md"));
        assert_eq!(doc.id().as_deref(), Some("s1"));
        // 改名文件（frontmatter id 仍在）：正名不存在时扫描命中
        fs::rename(sdir.join("s1.md"), sdir.join("renamed.md")).unwrap();
        let (p, doc) = find_spec(root, "s1").unwrap().unwrap();
        assert!(p.ends_with("renamed.md"));
        assert_eq!(doc.id().as_deref(), Some("s1"));
        assert!(find_spec(root, "nope").unwrap().is_none());
    }
}
