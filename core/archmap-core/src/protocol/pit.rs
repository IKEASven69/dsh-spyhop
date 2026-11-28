//! pits/*.md —— 坑库协议（PLAN §4.7 + D12 扩版）。md + YAML frontmatter，页面只是视图。
//!
//! 读取：缺字段按缺省值兜底（`state` 缺 = 未修、`life` 缺 = 试用、`verify` 缺 = 0，
//! 0.1.0 生成的旧文件零迁移可读，D12-2）；未知字段原样保留由 [`super::md::MdDoc`] 保证。
//! 写出（仅显式写端点）：新建走 [`compose_pit`]（确定性字节）；更新只改已知字段行
//! （[`apply_update`]），注释、未知字段、正文、行尾与 BOM 逐字节保留。
//! 三态 `state` 与可信度 `life` 的取值白名单只在**写端点**校验；读取容忍手编的其他值
//! （原样展示，引擎不擅自改写用户数据）。
//!
//! `mounts` 挂载 key 口径（PLAN §11.8-3 默认拍板）：与 layout.json 节点 key 约定一致——
//! `dir:<relpath>`（模块/目录）、`file:<relpath>`（文件），可选 `feature:<id>`（挂功能）。
//! 写端点校验这三种前缀形态；读取容忍手编的其他值（含 0.1.0/原型口径的裸功能 id，
//! 原样返回，前端按功能引用展示），引擎不擅自改写用户数据。

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::md::{self, MdDoc};
use super::{io_error, ProtocolError, ARCHMAP_DIR};

/// 坑库目录（PLAN §4.1 骨架之一）。
pub const PITS_DIR: &str = "pits";

/// 三态（PLAN §4.7 `state` 注释定稿）。写端点白名单；读取容忍任意值。
pub const PIT_STATES: &[&str] = &["未修", "已绕过", "已修"];
/// 可信度（PLAN §4.7 `life` 注释定稿）。写端点白名单；读取容忍任意值。
pub const PIT_LIFES: &[&str] = &["试用", "已确认", "已强制"];

/// `state` 缺省（D12-2：缺字段按缺省兜底；未标注的坑按未修对待，不默认「已解决」）。
pub const STATE_DEFAULT: &str = "未修";
/// `life` 缺省（与记忆条目一致的保守缺省：试用）。
pub const LIFE_DEFAULT: &str = "试用";
/// `verify` 缺省（无验证记录）。
pub const VERIFY_DEFAULT: u64 = 0;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Pit {
    pub id: String,
    pub title: String,
    /// 三态：未修 | 已绕过 | 已修。
    pub state: String,
    /// 挂载节点 key 列表（`dir:<relpath>` / `file:<relpath>` / 可选 `feature:<id>`）。
    pub mounts: Vec<String>,
    /// 来源（一句话，自由文本：会话标记 / git 提交 / 复盘……）。
    pub src: String,
    /// 被验证次数（写端点校验非负；读取容忍手编非数字，按 0 计）。
    pub verify: u64,
    /// 可信度：试用 | 已确认 | 已强制。
    pub life: String,
    /// 现象/原因（为什么踩坑）。
    pub why: String,
    /// 绕过方案或解法（怎么绕开 / 怎么修）。
    pub how: String,
    /// 可选验证命令（null = 无）。
    pub vcmd: Option<String>,
    /// frontmatter 之后的正文（证据与经过，自由 markdown，原样）。
    pub body: String,
}

impl Pit {
    /// 从一份已解析的 md 文档读坑（缺字段按缺省兜底；`id` 缺省由调用方给文件名 stem）。
    pub fn from_doc(doc: &MdDoc, fallback_id: &str) -> Pit {
        Pit {
            id: doc.id().unwrap_or_else(|| fallback_id.to_string()),
            title: doc.title().unwrap_or_default(),
            state: doc.get_str("state").unwrap_or_else(|| STATE_DEFAULT.to_string()),
            mounts: doc.get_list("mounts").unwrap_or_default(),
            src: doc.get_str("src").unwrap_or_default(),
            verify: doc
                .get_str("verify")
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(VERIFY_DEFAULT),
            life: doc.get_str("life").unwrap_or_else(|| LIFE_DEFAULT.to_string()),
            why: doc.get_str("why").unwrap_or_default(),
            how: doc.get_str("how").unwrap_or_default(),
            vcmd: doc.get_str("vcmd"),
            body: doc.body().to_string(),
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
            ("state", scalar(&self.state)),
            ("mounts", list(&self.mounts)),
            ("src", scalar(&self.src)),
            ("verify", self.verify.to_string()),
            ("life", scalar(&self.life)),
            ("why", scalar(&self.why)),
            ("how", scalar(&self.how)),
            ("vcmd", self.vcmd.as_deref().map(scalar).unwrap_or_else(|| "null".into())),
        ]
    }
}

/// 由坑构造一份新 md 文档（引擎新建文件的唯一路径：同一份坑恒产出同样的字节）。
pub fn compose_pit(pit: &Pit) -> MdDoc {
    MdDoc::compose(&pit.fields(), &pit.body)
}

/// 把更新套进一份已解析文档：只改坑已知字段，其余行（注释/未知字段）与正文原样。
pub fn apply_update(doc: &mut MdDoc, pit: &Pit) {
    for (key, value) in pit.fields() {
        if key == "id" {
            continue; // id 是身份，update 不改
        }
        if key == "mounts" {
            doc.set_list(key, &pit.mounts);
        } else if key == "vcmd" {
            match &pit.vcmd {
                Some(v) => doc.set_str(key, v),
                None => doc.set_null(key),
            }
        } else if key == "verify" {
            doc.set_str(key, &pit.verify.to_string());
        } else {
            doc.set_str(key, &value);
        }
    }
}

/// `.archmap/pits/` 目录路径。
pub fn pits_dir(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(PITS_DIR)
}

/// 坑 id 是否可安全用作文件名 stem（引擎编的 `p<n>`；update/delete 按 id 找文件时的防御）。
fn safe_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|x| x.is_ascii_alphanumeric() || *x == b'-' || *x == b'_')
}

/// 单个坑文件的路径（`<id>.md`；id 含路径非法字符时返回 None——引擎编的 id 恒安全）。
pub fn pit_file_path(root: &Path, id: &str) -> Option<PathBuf> {
    safe_id(id).then(|| pits_dir(root).join(format!("{id}.md")))
}

/// 列出坑库全部坑：扫 `*.md`（坑库是平目录），按文件名字典序。
/// 单文件损坏（非 UTF-8 / frontmatter 未闭合）→ `protocol_error`（引擎管理的协议库，
/// 损坏必须显式暴露）；目录不存在 → 空表。
pub fn load_pits(root: &Path) -> Result<Vec<Pit>, ProtocolError> {
    let dir = pits_dir(root);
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
        out.push(Pit::from_doc(&doc, &stem));
    }
    Ok(out)
}

/// 现有 `p<数字>` 形态 id 的最大 n + 1（无则 p1）。单调递增不复活已删除的 id
/// （与 feature/task 编号同纪律：events.jsonl 只追加，复活 id 会让历史歧义）。
pub fn next_pit_id(pits: &[Pit]) -> String {
    let max = pits
        .iter()
        .filter_map(|t| t.id.strip_prefix('p').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("p{}", max + 1)
}

/// 按 id 找坑文件：先试 `<id>.md`（正名），再扫全目录匹配 frontmatter 的 id
/// （兼容用户改过文件名的手编文件）。找到返回（路径，解析后的文档）。
pub fn find_pit(root: &Path, id: &str) -> Result<Option<(PathBuf, MdDoc)>, ProtocolError> {
    if let Some(path) = pit_file_path(root, id) {
        if path.is_file() {
            let doc = super::md::read_md(&path)?;
            if doc.id().as_deref() == Some(id) {
                return Ok(Some((path, doc)));
            }
        }
    }
    let dir = pits_dir(root);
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

    /// PLAN §4.7 的定稿样例（注释原样）。
    const CANONICAL: &str = "---\nid: p1\ntitle: dsh web 热重载建假家\nstate: 已绕过\nmounts: [feature:F6, dir:ops]\nsrc: 会话「坑=」标记\nverify: 2\nlife: 已确认\nwhy: 热重载会另建一份假 profile\nhow: junction 一律锚定真实 profile 目录\nvcmd: null\n---\n（证据与经过，自由 markdown）\n";

    fn sample() -> Pit {
        Pit {
            id: "p1".into(),
            title: "dsh web 热重载建假家".into(),
            state: "已绕过".into(),
            mounts: vec!["feature:F6".into(), "dir:ops".into()],
            src: "会话「坑=」标记".into(),
            verify: 2,
            life: "已确认".into(),
            why: "热重载会另建一份假 profile".into(),
            how: "junction 一律锚定真实 profile 目录".into(),
            vcmd: None,
            body: "（证据与经过，自由 markdown）\n".into(),
        }
    }

    #[test]
    fn compose_is_deterministic_and_round_trips() {
        let a = compose_pit(&sample()).to_text();
        let b = compose_pit(&sample()).to_text();
        assert_eq!(a, b, "同一份坑两次 compose 字节一致");
        assert_eq!(a, CANONICAL);
        let back = MdDoc::parse(&a).unwrap();
        let t = Pit::from_doc(&back, "p9");
        assert_eq!(t, sample());
    }

    #[test]
    fn compose_with_vcmd_and_tricky_values() {
        let mut t = sample();
        t.vcmd = Some("! grep -nE 'link:[A-Za-z]:/' package.json".into());
        t.title = "带: 冒号与 # 注释".into();
        t.mounts = vec!["file:lib/a, b.md".into()];
        let text = compose_pit(&t).to_text();
        assert!(text.contains("vcmd: \"! grep -nE 'link:[A-Za-z]:/' package.json\"\n"), "{}", text);
        let back = Pit::from_doc(&MdDoc::parse(&text).unwrap(), "x");
        assert_eq!(back.title, t.title);
        assert_eq!(back.vcmd.as_deref(), Some("! grep -nE 'link:[A-Za-z]:/' package.json"));
        assert_eq!(back.mounts, t.mounts);
    }

    /// D12-2 兼容夹具：0.1.0 生成的旧坑文件（骨架期只有 id/title 的手编件）缺字段按缺省兜底，
    /// 未知字段与正文逐字节保留；裸功能 id（原型口径 `mounts: [F6]`）读取容忍、原样返回。
    #[test]
    fn legacy_0_1_0_file_reads_with_defaults_and_preserves_unknowns() {
        let legacy = "---\nid: p1\ntitle: 旧坑\nmounts: [F6]\ncustom-x: keepme\n---\n旧正文\n";
        let doc = MdDoc::parse(legacy).unwrap();
        let t = Pit::from_doc(&doc, "p1");
        assert_eq!(t.state, STATE_DEFAULT);
        assert_eq!(t.life, LIFE_DEFAULT);
        assert_eq!(t.verify, VERIFY_DEFAULT);
        assert_eq!(t.mounts, vec!["F6".to_string()]);
        assert_eq!(t.src, "");
        assert_eq!(t.vcmd, None);
        // 更新套上去后：新字段追加、未知字段与正文原样、裸 id 原样保留（引擎不改写用户数据）。
        let mut updated = doc.clone();
        let mut next = t.clone();
        next.state = "已修".into();
        next.verify = 3;
        next.vcmd = Some("npm test".into());
        apply_update(&mut updated, &next);
        let text = updated.to_text();
        assert!(text.contains("state: 已修\n"));
        assert!(text.contains("verify: 3\n"));
        assert!(text.contains("life: 试用\n"));
        assert!(text.contains("vcmd: npm test\n"));
        assert!(text.contains("mounts: [F6]\n"));
        assert!(text.contains("custom-x: keepme\n"));
        assert!(text.ends_with("---\n旧正文\n"));
    }

    #[test]
    fn update_preserves_comments_and_body_byte_exact() {
        let src = "---\nid: p2\ntitle: 手编坑          # 行尾注释\nstate: 未修          # 未修|已绕过|已修\nmounts: [dir:lib]\nsrc: git 记录\nverify: 1\nlife: 试用\nwhy: 旧现象\nhow: 旧方案\nvcmd: null\n# 整行注释不许丢\nuser-field: 1\n---\n正文不动\n";
        let doc = MdDoc::parse(src).unwrap();
        let mut next = Pit::from_doc(&doc, "p2");
        next.state = "已绕过".into();
        next.how = "新方案".into();
        next.mounts = vec!["dir:lib".into(), "feature:F4".into()];
        let mut updated = doc;
        apply_update(&mut updated, &next);
        let out = updated.to_text();
        assert!(out.contains("state: 已绕过          # 未修|已绕过|已修\n"));
        assert!(out.contains("how: 新方案\n"));
        assert!(out.contains("mounts: [dir:lib, feature:F4]\n"));
        assert!(out.contains("title: 手编坑          # 行尾注释\n"));
        assert!(out.contains("# 整行注释不许丢\n"));
        assert!(out.contains("user-field: 1\n"));
        assert!(out.ends_with("---\n正文不动\n"));
    }

    #[test]
    fn verify_read_tolerates_non_numeric_and_writes_number() {
        let doc = MdDoc::parse("---\nid: p3\nverify: 手编了非数字\n---\n").unwrap();
        assert_eq!(Pit::from_doc(&doc, "p3").verify, 0);
        let mut t = sample();
        t.verify = 7;
        let back = Pit::from_doc(&MdDoc::parse(&compose_pit(&t).to_text()).unwrap(), "x");
        assert_eq!(back.verify, 7);
    }

    #[test]
    fn id_whitelist_and_next_id() {
        assert!(pit_file_path(Path::new("/x"), "p1").is_some());
        assert!(pit_file_path(Path::new("/x"), "../evil").is_none());
        assert!(pit_file_path(Path::new("/x"), "a/b").is_none());
        assert!(pit_file_path(Path::new("/x"), "").is_none());
        let empty: Vec<Pit> = Vec::new();
        assert_eq!(next_pit_id(&empty), "p1");
        let mut ps = vec![sample()];
        ps[0].id = "p3".into();
        assert_eq!(next_pit_id(&ps), "p4");
        ps[0].id = "自定义".into(); // 非 p<数字> 形态不参与编号
        assert_eq!(next_pit_id(&ps), "p1");
    }

    #[test]
    fn load_pits_sorts_and_defaults_missing_fields() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let pdir = pits_dir(root);
        fs::create_dir_all(&pdir).unwrap();
        fs::write(pdir.join("b.md"), "---\nid: p2\ntitle: 乙\nstate: 已修\n---\n").unwrap();
        fs::write(pdir.join("a.md"), "---\nid: p1\ntitle: 甲\nstate: 未修\nverify: 1\n---\n").unwrap();
        fs::write(pdir.join("notes.txt"), "不是坑").unwrap();
        let ps = load_pits(root).unwrap();
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[0].id, "p1");
        assert_eq!(ps[0].verify, 1);
        assert_eq!(ps[1].id, "p2");
        assert_eq!(ps[1].state, "已修");
        assert_eq!(ps[1].life, LIFE_DEFAULT);
        assert_eq!(ps[1].verify, VERIFY_DEFAULT);
        // 无目录 → 空
        let empty = tempfile::tempdir().unwrap();
        assert!(load_pits(empty.path()).unwrap().is_empty());
    }

    #[test]
    fn load_pits_rejects_broken_frontmatter() {
        let dir = tempfile::tempdir().unwrap();
        let pdir = pits_dir(dir.path());
        fs::create_dir_all(&pdir).unwrap();
        fs::write(pdir.join("p1.md"), "---\nid: p1\n没有闭合\n").unwrap();
        assert!(matches!(load_pits(dir.path()), Err(ProtocolError::Format { .. })));
    }

    #[test]
    fn find_pit_prefers_canonical_then_scans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let pdir = pits_dir(root);
        fs::create_dir_all(&pdir).unwrap();
        // 正名文件
        fs::write(pdir.join("p1.md"), "---\nid: p1\ntitle: 甲\n---\n").unwrap();
        let (p, doc) = find_pit(root, "p1").unwrap().unwrap();
        assert!(p.ends_with("p1.md"));
        assert_eq!(doc.id().as_deref(), Some("p1"));
        // 改名文件（frontmatter id 仍在）：正名不存在时扫描命中
        fs::rename(pdir.join("p1.md"), pdir.join("renamed.md")).unwrap();
        let (p, doc) = find_pit(root, "p1").unwrap().unwrap();
        assert!(p.ends_with("renamed.md"));
        assert_eq!(doc.id().as_deref(), Some("p1"));
        assert!(find_pit(root, "nope").unwrap().is_none());
    }
}
