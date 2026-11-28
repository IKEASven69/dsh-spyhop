//! memory/*.md —— 记忆协议（PLAN §4.8 + D12 扩版定稿）。md + YAML frontmatter，页面只是视图。
//!
//! 两层目录：项目知识 `.archmap/memory/`（PLAN §4.1 骨架之一）；个人记忆 `~/.archmap/memory/`
//! （PLAN §10-6 / §11.8-5 默认口径；进程侧可用环境变量 `ARCHMAP_USER_MEMORY` 覆盖——测试
//! 隔离纪律要求，绝不写真实用户主目录）。两层同一份字段协议，前端按「跟仓走 / 跟人走」分列。
//!
//! 读取：缺字段按缺省值兜底（`kind` 缺 = 项目策略、`life` 缺 = 试用、`auth` 缺 = 用户、
//! `inj` 缺 = 按需、`verify`/`ver` 缺 = 0/1，0.1.0 生成的旧文件零迁移可读，D12-2）；
//! 未知字段原样保留由 [`super::md::MdDoc`] 保证。写端点白名单校验；读取容忍手编任意值
//! （原样返回，引擎不擅自改写用户数据）。
//!
//! 生命周期与软删/回滚（D12-2「遗忘 = 软删 + 可回滚」，原型 HD3 审批门语义的确定性简化）：
//! 遗忘 = 更新 `life` 为「已作废」，引擎同时把遗忘前的 `life` 记进 `was`（软删字段）——
//! 文件保留在磁盘，随时可回滚；恢复 = 更新 `life` 为其他值，引擎自动清 `was`（落 null）。
//! `ver` 版本号：内容字段（title/kind/sub/why/how/mounts）被更新改动时引擎 +1（api 层装配），
//! 状态类改动（life/auth/inj/src/verify/vcmd/was）不动版本；`prev` 自由文本（替代链说明，
//! 用户可写，引擎不改写——A 替代 B 时可在 A.prev 记 B 的 id）。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::md::{self, MdDoc};
use super::{io_error, ProtocolError, ARCHMAP_DIR};

/// 记忆库目录名（PLAN §4.1 骨架之一；项目层 = `.archmap/memory/`，个人层 = `<user>/memory/`）。
pub const MEMORY_DIR: &str = "memory";
/// `.archmap/memory.json`（PLAN §11.8-4 默认拍板：暂停学习/暂停注入开关与偏好，
/// 仅存开关与偏好，记忆内容仍在 md；不进 init 骨架——首次设置时惰性创建）。
pub const MEMORY_PREFS_FILE: &str = "memory.json";

/// 类别（PLAN §4.8 `kind` 注释定稿）。写端点白名单；读取容忍任意值。
pub const MEMORY_KINDS: &[&str] = &["画像", "协作策略", "项目策略", "项目模型", "经历"];
/// 生命周期（原型 :591 五态）。写端点白名单；读取容忍任意值。
pub const MEMORY_LIFES: &[&str] = &["试用", "已确认", "已强制", "已替代", "已作废"];
/// 权威来源（原型 :591 `auth`）。写端点白名单；读取容忍任意值。
pub const MEMORY_AUTHS: &[&str] = &["用户", "仓库", "AI 推断"];
/// 注入策略（原型 `inj`：常驻注入 / 按需注入）。写端点白名单；读取容忍任意值。
pub const MEMORY_INJS: &[&str] = &["常驻", "按需"];

/// `kind` 缺省（手编文件未标注时的兜底口径：与 pit/task 同款取白名单内中性值，展示层可见可改）。
pub const KIND_DEFAULT: &str = "项目策略";
/// `life` 缺省（保守缺省：未经确认的记忆按试用对待，与 pit 一致）。
pub const LIFE_DEFAULT: &str = "试用";
/// `auth` 缺省（手编文件视为用户手记）。
pub const AUTH_DEFAULT: &str = "用户";
/// `inj` 缺省（按需注入：不默认常驻打扰 agent）。
pub const INJ_DEFAULT: &str = "按需";
/// `verify` 缺省（无验证记录）。
pub const VERIFY_DEFAULT: u64 = 0;
/// `ver` 缺省（首版）。
pub const VER_DEFAULT: u64 = 1;

/// 「已作废」态的字面量（遗忘 = life 落此值；`was` 记遗忘前的值）。
pub const LIFE_FORGOTTEN: &str = "已作废";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Memory {
    pub id: String,
    pub title: String,
    /// 类别：画像 | 协作策略 | 项目策略 | 项目模型 | 经历。
    pub kind: String,
    /// 子类一句话（语言与环境 / 工具 / 流程 / 拓扑 / 约束……自由文本）。
    pub sub: String,
    /// 为什么值得记。
    pub why: String,
    /// 怎么用（具体做法）。
    pub how: String,
    /// 生命周期：试用 | 已确认 | 已强制 | 已替代 | 已作废。
    pub life: String,
    /// 权威：用户 | 仓库 | AI 推断。
    pub auth: String,
    /// 注入策略：常驻 | 按需。
    pub inj: String,
    /// 挂载节点 key 列表（与 pit `mounts` 同口径：`dir:` / `file:` / `feature:`）。
    pub mounts: Vec<String>,
    /// 来源一句话（自由文本：用户手记 / 仓库文件 / 会话观察 / 文档……）。
    pub src: String,
    /// 被验证次数（写端点校验非负；读取容忍手编非数字按 0 计）。
    pub verify: u64,
    /// 可选验证命令（null = 无）。
    pub vcmd: Option<String>,
    /// 版本号（≥1；内容字段被更新改动时引擎 +1）。
    pub ver: u64,
    /// 替代链说明（自由文本可选；A 替代 B 时可在 A.prev 记 B 的 id。引擎不改写）。
    pub prev: Option<String>,
    /// 遗忘前的生命周期值（软删字段：遗忘时引擎写入，恢复时引擎清 null）。
    pub was: Option<String>,
    /// frontmatter 之后的正文（证据与经过，自由 markdown，原样）。
    pub body: String,
}

impl Memory {
    /// 从一份已解析的 md 文档读记忆（缺字段按缺省兜底；`id` 缺省由调用方给文件名 stem）。
    pub fn from_doc(doc: &MdDoc, fallback_id: &str) -> Memory {
        Memory {
            id: doc.id().unwrap_or_else(|| fallback_id.to_string()),
            title: doc.title().unwrap_or_default(),
            kind: doc.get_str("kind").unwrap_or_else(|| KIND_DEFAULT.to_string()),
            sub: doc.get_str("sub").unwrap_or_default(),
            why: doc.get_str("why").unwrap_or_default(),
            how: doc.get_str("how").unwrap_or_default(),
            life: doc.get_str("life").unwrap_or_else(|| LIFE_DEFAULT.to_string()),
            auth: doc.get_str("auth").unwrap_or_else(|| AUTH_DEFAULT.to_string()),
            inj: doc.get_str("inj").unwrap_or_else(|| INJ_DEFAULT.to_string()),
            mounts: doc.get_list("mounts").unwrap_or_default(),
            src: doc.get_str("src").unwrap_or_default(),
            verify: doc
                .get_str("verify")
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(VERIFY_DEFAULT),
            vcmd: doc.get_str("vcmd"),
            ver: doc
                .get_str("ver")
                .and_then(|v| v.trim().parse::<u64>().ok())
                .filter(|v| *v >= 1)
                .unwrap_or(VER_DEFAULT),
            prev: doc.get_str("prev"),
            was: doc.get_str("was"),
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
            ("kind", scalar(&self.kind)),
            ("sub", scalar(&self.sub)),
            ("why", scalar(&self.why)),
            ("how", scalar(&self.how)),
            ("life", scalar(&self.life)),
            ("auth", scalar(&self.auth)),
            ("inj", scalar(&self.inj)),
            ("mounts", list(&self.mounts)),
            ("src", scalar(&self.src)),
            ("verify", self.verify.to_string()),
            ("vcmd", self.vcmd.as_deref().map(scalar).unwrap_or_else(|| "null".into())),
            ("ver", self.ver.to_string()),
            ("prev", self.prev.as_deref().map(scalar).unwrap_or_else(|| "null".into())),
            ("was", self.was.as_deref().map(scalar).unwrap_or_else(|| "null".into())),
        ]
    }
}

/// 由记忆构造一份新 md 文档（引擎新建文件的唯一路径：同一份记忆恒产出同样的字节）。
pub fn compose_memory(m: &Memory) -> MdDoc {
    MdDoc::compose(&m.fields(), &m.body)
}

/// 把更新套进一份已解析文档：只改记忆已知字段，其余行（注释/未知字段）与正文原样。
pub fn apply_update(doc: &mut MdDoc, m: &Memory) {
    for (key, value) in m.fields() {
        if key == "id" {
            continue; // id 是身份，update 不改
        }
        match key {
            "mounts" => doc.set_list(key, &m.mounts),
            // vcmd / prev / was 三态：Some 设置、None 落 null（清除）。
            "vcmd" => match &m.vcmd {
                Some(v) => doc.set_str(key, v),
                None => doc.set_null(key),
            },
            "prev" => match &m.prev {
                Some(v) => doc.set_str(key, v),
                None => doc.set_null(key),
            },
            "was" => match &m.was {
                Some(v) => doc.set_str(key, v),
                None => doc.set_null(key),
            },
            "verify" | "ver" => doc.set_str(key, &value),
            _ => doc.set_str(key, &value),
        }
    }
}

/// 项目层 `.archmap/memory/` 目录路径。
pub fn memory_dir(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(MEMORY_DIR)
}

/// `.archmap/memory.json` 路径。
pub fn memory_prefs_path(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(MEMORY_PREFS_FILE)
}

/// 暂停学习/暂停注入开关（PLAN §11.8-4 默认拍板：项目级协议小文件，仅存开关与偏好）。
/// 缺失文件按「都不暂停」兜底；引擎整体重写（JSON 协议文件，version 头同款纪律）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryPrefs {
    pub version: u32,
    /// 暂停从工作学习（界面白话口径）：true = 学习暂停。
    pub learn_paused: bool,
    /// 暂停向 agent 提供（界面白话口径）：true = 注入暂停。
    pub inject_paused: bool,
}

impl Default for MemoryPrefs {
    fn default() -> Self {
        Self { version: crate::PROTOCOL_VERSION, learn_paused: false, inject_paused: false }
    }
}

/// 读取开关（缺失文件 → 缺省都不暂停；损坏/版本不符 → protocol_error）。
pub fn load_memory_prefs(root: &Path) -> Result<MemoryPrefs, ProtocolError> {
    let path = memory_prefs_path(root);
    match super::load_json::<MemoryPrefs>(&path) {
        Ok(p) => Ok(p),
        Err(e) if e.is_not_found() => Ok(MemoryPrefs::default()),
        Err(e) => Err(e),
    }
}

/// 写开关（引擎整体重写；调用方负责写白名单与写锁）。`.archmap/` 缺失时补建
/// （项目已按写仓纪律惰性建骨架后才走到这里，此处兜底直写不炸）。
pub fn save_memory_prefs(root: &Path, prefs: &MemoryPrefs) -> Result<(), ProtocolError> {
    let dir = root.join(ARCHMAP_DIR);
    fs::create_dir_all(&dir).map_err(|e| io_error(&dir, e))?;
    super::save_json(&memory_prefs_path(root), prefs)
}

/// 记忆 id 是否可安全用作文件名 stem（与 pit `safe_id` 同款防御）。
fn safe_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 128
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|x| x.is_ascii_alphanumeric() || *x == b'-' || *x == b'_')
}

/// 单个记忆文件的路径（`<id>.md`；id 含路径非法字符时返回 None——引擎编的 id 恒安全）。
pub fn memory_file_path(dir: &Path, id: &str) -> Option<PathBuf> {
    safe_id(id).then(|| dir.join(format!("{id}.md")))
}

/// 列出一个记忆目录的全部条目：扫 `*.md`（平目录），按文件名字典序。
/// 单文件损坏 → `protocol_error`（引擎管理的协议库，损坏必须显式暴露）；目录不存在 → 空表。
pub fn load_memories_in(dir: &Path) -> Result<Vec<Memory>, ProtocolError> {
    let mut files: Vec<PathBuf> = match fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "md"))
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(dir, e)),
    };
    files.sort();
    let mut out = Vec::new();
    for path in files {
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let doc = super::md::read_md(&path)?;
        out.push(Memory::from_doc(&doc, &stem));
    }
    Ok(out)
}

/// 列出项目知识层（`.archmap/memory/`）。
pub fn load_project_memories(root: &Path) -> Result<Vec<Memory>, ProtocolError> {
    load_memories_in(&memory_dir(root))
}

/// 现有 `m<数字>` 形态 id 的最大 n + 1（无则 m1）。单调递增不复活已删除的 id
/// （与 task/pit 编号同纪律：events.jsonl 只追加，复活 id 会让历史歧义）。
pub fn next_memory_id(items: &[Memory]) -> String {
    let max = items
        .iter()
        .filter_map(|t| t.id.strip_prefix('m').and_then(|rest| rest.parse::<u64>().ok()))
        .max()
        .unwrap_or(0);
    format!("m{}", max + 1)
}

/// 在一个记忆目录里按 id 找文件：先试 `<id>.md`（正名），再扫全目录匹配 frontmatter 的 id
/// （兼容用户改过文件名的手编文件）。找到返回（路径，解析后的文档）。
pub fn find_memory_in(dir: &Path, id: &str) -> Result<Option<(PathBuf, MdDoc)>, ProtocolError> {
    if let Some(path) = memory_file_path(dir, id) {
        if path.is_file() {
            let doc = super::md::read_md(&path)?;
            if doc.id().as_deref() == Some(id) {
                return Ok(Some((path, doc)));
            }
        }
    }
    let mut files: Vec<PathBuf> = match fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "md"))
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_error(dir, e)),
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

    /// PLAN §4.8 的定稿样例 + D12 补字段（含行尾注释），canonical 写出字节以此为基准。
    const CANONICAL: &str = "---\nid: m1\ntitle: 改 ops/ 前先跑 doctor --dry-run\nkind: 项目策略\nsub: 流程\nwhy: 夜班链路脆弱\nhow: ops/ 下文件改动前执行 dry-run\nlife: 试用\nauth: 用户\ninj: 按需\nmounts: [feature:F6]\nsrc: 会话观察 11-06\nverify: 2\nvcmd: null\nver: 1\nprev: null\nwas: null\n---\n（证据与经过，自由 markdown）\n";

    fn sample() -> Memory {
        Memory {
            id: "m1".into(),
            title: "改 ops/ 前先跑 doctor --dry-run".into(),
            kind: "项目策略".into(),
            sub: "流程".into(),
            why: "夜班链路脆弱".into(),
            how: "ops/ 下文件改动前执行 dry-run".into(),
            life: "试用".into(),
            auth: "用户".into(),
            inj: "按需".into(),
            mounts: vec!["feature:F6".into()],
            src: "会话观察 11-06".into(),
            verify: 2,
            vcmd: None,
            ver: 1,
            prev: None,
            was: None,
            body: "（证据与经过，自由 markdown）\n".into(),
        }
    }

    #[test]
    fn compose_is_deterministic_and_round_trips() {
        let a = compose_memory(&sample()).to_text();
        let b = compose_memory(&sample()).to_text();
        assert_eq!(a, b, "同一份记忆两次 compose 字节一致");
        assert_eq!(a, CANONICAL);
        let back = MdDoc::parse(&a).unwrap();
        assert_eq!(Memory::from_doc(&back, "m9"), sample());
    }

    #[test]
    fn compose_with_optional_values_and_tricky_scalars() {
        let mut m = sample();
        m.vcmd = Some("python -X utf8 tools/doctor.py --dry-run".into());
        m.prev = Some("m0".into());
        m.was = Some("已确认".into());
        m.sub = "带: 冒号与 # 注释".into();
        m.mounts = vec!["file:lib/a, b.md".into()];
        let text = compose_memory(&m).to_text();
        assert!(
            text.contains("vcmd: python -X utf8 tools/doctor.py --dry-run\n"),
            "{}",
            text
        );
        assert!(text.contains("prev: m0\n"), "{}", text);
        assert!(text.contains("was: 已确认\n"), "{}", text);
        let back = Memory::from_doc(&MdDoc::parse(&text).unwrap(), "x");
        assert_eq!(back.vcmd.as_deref(), Some("python -X utf8 tools/doctor.py --dry-run"));
        assert_eq!(back.prev.as_deref(), Some("m0"));
        assert_eq!(back.was.as_deref(), Some("已确认"));
        assert_eq!(back.sub, m.sub);
        assert_eq!(back.mounts, m.mounts);
    }

    /// D12-2 兼容夹具：0.1.0/骨架期手编记忆文件（PLAN §4.8 原九字段、缺 D12 新字段）缺字段按
    /// 缺省兜底；未知字段与正文逐字节保留；裸功能 id 挂载读取容忍原样返回。
    #[test]
    fn legacy_0_1_0_file_reads_with_defaults_and_preserves_unknowns() {
        let legacy = "---\nid: m1\ntitle: 旧记忆\nkind: 项目策略\nsub: 流程\nwhy: 旧原因\nhow: 旧做法\nlife: 试用\nauth: 用户\nmounts: [F6]\ncustom-x: keepme\n---\n旧正文\n";
        let doc = MdDoc::parse(legacy).unwrap();
        let m = Memory::from_doc(&doc, "m1");
        assert_eq!(m.inj, INJ_DEFAULT);
        assert_eq!(m.src, "");
        assert_eq!(m.verify, VERIFY_DEFAULT);
        assert_eq!(m.vcmd, None);
        assert_eq!(m.ver, VER_DEFAULT);
        assert_eq!(m.prev, None);
        assert_eq!(m.was, None);
        assert_eq!(m.mounts, vec!["F6".to_string()]);
        // 更新套上去后：新字段追加、未知字段与正文原样、裸 id 原样保留（引擎不改写用户数据）。
        let mut updated = doc.clone();
        let mut next = m.clone();
        next.life = LIFE_FORGOTTEN.into();
        next.was = Some("试用".into());
        apply_update(&mut updated, &next);
        let text = updated.to_text();
        assert!(text.contains("inj: 按需\n"));
        assert!(text.contains("life: 已作废\n"));
        assert!(text.contains("was: 试用\n"));
        assert!(text.contains("ver: 1\n"));
        assert!(text.contains("prev: null\n"));
        assert!(text.contains("mounts: [F6]\n"));
        assert!(text.contains("custom-x: keepme\n"));
        assert!(text.ends_with("---\n旧正文\n"));
    }

    #[test]
    fn update_preserves_comments_and_body_byte_exact() {
        let src = "---\nid: m2\ntitle: 手编记忆          # 行尾注释\nkind: 协作策略        # 画像|协作策略|项目策略|项目模型|经历\nsub: 工具\nwhy: 旧原因\nhow: 旧做法\nlife: 试用\nauth: 用户\ninj: 常驻\nmounts: [dir:ops]\nsrc: 用户手记\nverify: 1\nvcmd: null\nver: 3\nprev: null\nwas: null\n# 整行注释不许丢\nuser-field: 1\n---\n正文不动\n";
        let doc = MdDoc::parse(src).unwrap();
        let mut next = Memory::from_doc(&doc, "m2");
        next.how = "新做法".into();
        next.life = "已确认".into();
        next.mounts = vec!["dir:ops".into(), "feature:F4".into()];
        let mut updated = doc;
        apply_update(&mut updated, &next);
        let out = updated.to_text();
        assert!(out.contains("how: 新做法\n"));
        assert!(out.contains("life: 已确认\n"));
        assert!(out.contains("mounts: [dir:ops, feature:F4]\n"));
        assert!(out.contains("title: 手编记忆          # 行尾注释\n"));
        assert!(out.contains("kind: 协作策略        # 画像|协作策略|项目策略|项目模型|经历\n"));
        assert!(out.contains("# 整行注释不许丢\n"));
        assert!(out.contains("user-field: 1\n"));
        assert!(out.ends_with("---\n正文不动\n"));
    }

    #[test]
    fn numeric_reads_tolerate_non_numeric_and_ver_floor() {
        let doc = MdDoc::parse("---\nid: m3\nverify: 手编了非数字\nver: 0\n---\n").unwrap();
        let m = Memory::from_doc(&doc, "m3");
        assert_eq!(m.verify, 0);
        assert_eq!(m.ver, 1, "ver 手编 0/负值按缺省 1 兜底（版本号下限 1）");
        let mut t = sample();
        t.verify = 7;
        t.ver = 4;
        let back = Memory::from_doc(&MdDoc::parse(&compose_memory(&t).to_text()).unwrap(), "x");
        assert_eq!(back.verify, 7);
        assert_eq!(back.ver, 4);
    }

    #[test]
    fn id_whitelist_and_next_id() {
        let dir = Path::new("/x");
        assert!(memory_file_path(dir, "m1").is_some());
        assert!(memory_file_path(dir, "../evil").is_none());
        assert!(memory_file_path(dir, "a/b").is_none());
        assert!(memory_file_path(dir, "").is_none());
        let empty: Vec<Memory> = Vec::new();
        assert_eq!(next_memory_id(&empty), "m1");
        let mut ms = vec![sample()];
        ms[0].id = "m3".into();
        assert_eq!(next_memory_id(&ms), "m4");
        ms[0].id = "自定义".into(); // 非 m<数字> 形态不参与编号
        assert_eq!(next_memory_id(&ms), "m1");
    }

    #[test]
    fn load_memories_sorts_and_defaults_missing_fields() {
        let dir = tempfile::tempdir().unwrap();
        let mdir = dir.path();
        fs::write(mdir.join("b.md"), "---\nid: m2\ntitle: 乙\nlife: 已确认\n---\n").unwrap();
        fs::write(mdir.join("a.md"), "---\nid: m1\ntitle: 甲\nverify: 1\n---\n").unwrap();
        fs::write(mdir.join("notes.txt"), "不是记忆").unwrap();
        let ms = load_memories_in(mdir).unwrap();
        assert_eq!(ms.len(), 2);
        assert_eq!(ms[0].id, "m1");
        assert_eq!(ms[0].kind, KIND_DEFAULT);
        assert_eq!(ms[0].inj, INJ_DEFAULT);
        assert_eq!(ms[0].auth, AUTH_DEFAULT);
        assert_eq!(ms[0].life, LIFE_DEFAULT);
        assert_eq!(ms[1].life, "已确认");
        assert_eq!(ms[1].verify, VERIFY_DEFAULT);
        // 无目录 → 空（个人记忆目录尚未创建是常态，不算错误）
        let empty = tempfile::tempdir().unwrap();
        assert!(load_memories_in(empty.path()).unwrap().is_empty());
    }

    #[test]
    fn load_project_memories_uses_archmap_memory_dir() {
        let repo = tempfile::tempdir().unwrap();
        let mdir = memory_dir(repo.path());
        fs::create_dir_all(&mdir).unwrap();
        fs::write(mdir.join("m1.md"), "---\nid: m1\ntitle: 甲\n---\n").unwrap();
        let ms = load_project_memories(repo.path()).unwrap();
        assert_eq!(ms.len(), 1);
        assert_eq!(ms[0].id, "m1");
    }

    #[test]
    fn load_memories_rejects_broken_frontmatter() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("m1.md"), "---\nid: m1\n没有闭合\n").unwrap();
        assert!(matches!(load_memories_in(dir.path()), Err(ProtocolError::Format { .. })));
    }

    #[test]
    fn find_memory_prefers_canonical_then_scans() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("m1.md"), "---\nid: m1\ntitle: 甲\n---\n").unwrap();
        let (p, doc) = find_memory_in(dir.path(), "m1").unwrap().unwrap();
        assert!(p.ends_with("m1.md"));
        assert_eq!(doc.id().as_deref(), Some("m1"));
        // 改名文件（frontmatter id 仍在）：正名不存在时扫描命中
        fs::rename(dir.path().join("m1.md"), dir.path().join("renamed.md")).unwrap();
        let (p, doc) = find_memory_in(dir.path(), "m1").unwrap().unwrap();
        assert!(p.ends_with("renamed.md"));
        assert_eq!(doc.id().as_deref(), Some("m1"));
        assert!(find_memory_in(dir.path(), "nope").unwrap().is_none());
    }

    #[test]
    fn prefs_default_load_save_round_trip() {
        let repo = tempfile::tempdir().unwrap();
        // 缺失 → 缺省（都不暂停）；版本头 = 协议版本。
        assert_eq!(load_memory_prefs(repo.path()).unwrap(), MemoryPrefs::default());
        let mut prefs = MemoryPrefs::default();
        prefs.learn_paused = true;
        save_memory_prefs(repo.path(), &prefs).unwrap();
        let back = load_memory_prefs(repo.path()).unwrap();
        assert_eq!(back, prefs);
        assert!(back.learn_paused);
        assert!(!back.inject_paused);
        // 确定性字节：同一份偏好两次写出字节一致。
        let text_a = fs::read_to_string(memory_prefs_path(repo.path())).unwrap();
        save_memory_prefs(repo.path(), &prefs).unwrap();
        let text_b = fs::read_to_string(memory_prefs_path(repo.path())).unwrap();
        assert_eq!(text_a, text_b);
        assert!(text_a.contains("\"version\": 0"));
        assert!(text_a.contains("\"learn_paused\": true"));
    }

    #[test]
    fn prefs_rejects_broken_file_and_wrong_version() {
        let repo = tempfile::tempdir().unwrap();
        let path = memory_prefs_path(repo.path());
        fs::create_dir_all(repo.path().join(ARCHMAP_DIR)).unwrap();
        fs::write(&path, "not json").unwrap();
        assert!(matches!(load_memory_prefs(repo.path()), Err(ProtocolError::Json { .. })));
        fs::write(&path, "{\"version\": 9, \"learn_paused\": false, \"inject_paused\": false}").unwrap();
        assert!(matches!(load_memory_prefs(repo.path()), Err(ProtocolError::UnsupportedVersion { .. })));
    }
}
