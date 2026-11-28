//! 扫描缓存（K8）：mtime/hash/HEAD 三样增量态。
//!
//! 位置：`ARCHMAP_CACHE_HOME`（非空）优先，缺省 `<用户主目录>/.archmap/cache/`
//! （`%USERPROFILE%`，非 Windows 回退 `$HOME`）；
//! 每个项目一份 `<缓存根>/<项目路径哈希>/cache.json`（FNV-1a 64 哈希，ASCII 文件名安全）。
//! 缓存**不属于任何用户仓**（D5：删了即可重建，不丢数据）；一切测试用临时目录设
//! `ARCHMAP_CACHE_HOME`，绝不写缺省目录。
//!
//! 增量语义：`mode=incremental` 时逐文件比对 mtime+size——一致则直接复用缓存里的
//! 解析产物（不读盘、不重解析）；不一致再读文件算内容 hash（FNV-1a 64），hash 相同
//! 仍复用（touch 场景）。`mode=full` 不吃缓存产物（重新解析全部），但会把新产物写回
//! 缓存。两种模式的 ScanResult 除 timings 外逐字段一致（`incremental_matches_full` 回归）。
//!
//! 所有缓存 IO 失败一律静默降级（当无缓存、全量重扫）——缓存是加速器，不是数据源。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::scanner::parse::FileImports;
use crate::scanner::rust::syntax::RustSyntax;

/// 缺省缓存根：`<用户主目录>/.archmap/cache`。主目录取 `%USERPROFILE%`，非 Windows
/// 回退 `$HOME`；两者都缺时退相对目录 `.archmap/cache`（服务化运行请显式设
/// `ARCHMAP_CACHE_HOME`）。与 `config` 的个人记忆/技能目录同一「跟人走」口径。
pub fn default_cache_root() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .filter(|h| !h.is_empty())
        .or_else(|| std::env::var_os("HOME").filter(|h| !h.is_empty()));
    match home {
        Some(h) => PathBuf::from(h).join(".archmap").join("cache"),
        None => PathBuf::from(".archmap").join("cache"),
    }
}

/// cache.json 的结构版本（不符即整份丢弃重建）。
pub const CACHE_VERSION: u32 = 1;

/// 缓存文件名。
pub const CACHE_FILE: &str = "cache.json";

/// 单个已解析文件的缓存条目：指纹（mtime/size/hash）+ 解析产物。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheEntry {
    /// 上次扫描时的 mtime（UNIX Epoch 毫秒）。
    pub mtime_ms: u64,
    /// 上次扫描时的文件字节数。
    pub size: u64,
    /// 内容 FNV-1a 64（十六进制小写）——mtime 变了内容没变（touch）时免重解析。
    pub hash: String,
    /// JS/TS 解析产物（.js/.mjs/.cjs/.jsx/.ts/.mts/.cts/.tsx）。
    pub js: Option<FileImports>,
    /// Rust 解析产物（.rs）。
    pub rs: Option<RustSyntax>,
}

/// 待确认的改名映射（重锚横幅的引擎侧数据源，跨内核重启存续）。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct RenamePair {
    pub from: String,
    pub to: String,
}

/// 一份完整的项目扫描缓存。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheData {
    pub version: u32,
    /// 上次扫描时的 git HEAD（全 40 位；仓不是 git 或读取失败为 None）。
    /// HEAD 变化是 rename 区间检测（freshness）的触发器。
    pub head: Option<String>,
    /// 失效比例 >30% 而未确认的改名映射（reanchor 横幅回传源；confirm 应用后清除）。
    #[serde(default)]
    pub pending: Vec<RenamePair>,
    /// 已解析文件：POSIX 相对路径 → 条目。非代码文件（资产等）不解析、不进缓存。
    pub files: BTreeMap<String, CacheEntry>,
}

impl Default for CacheData {
    fn default() -> Self {
        Self {
            version: CACHE_VERSION,
            head: None,
            pending: Vec::new(),
            files: BTreeMap::new(),
        }
    }
}

/// 缓存根目录：`ARCHMAP_CACHE_HOME`（非空）优先，否则 [`default_cache_root`]。
/// 与 `config::resolve_home` 同风格：只做纯解析，环境变量由调用方传入。
pub fn cache_root(archmap_cache_home: Option<std::ffi::OsString>) -> PathBuf {
    match archmap_cache_home.filter(|h| !h.is_empty()) {
        Some(h) => PathBuf::from(h),
        None => default_cache_root(),
    }
}

/// 项目的缓存目录：`<根>/<路径哈希>/`。哈希取 canonicalize 归一后的项目绝对路径
/// （canonicalize 失败按原文），保证同一项目只命中同一份缓存。
pub fn project_cache_dir(root: &Path, cache_root: &Path) -> PathBuf {
    let canon = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let key = to_hex(fnv1a64(canonical_text(&canon).as_bytes()));
    cache_root.join(key)
}

/// 路径 → 稳定文本：剥 verbatim 前缀（canonicalize 在 Windows 产出 `\\?\D:\…`）、
/// 小写盘符 + `/` 分隔——同一项目不同写法（含 canonicalize 前后）命中同一哈希。
fn canonical_text(p: &Path) -> String {
    let raw = p.to_string_lossy();
    let stripped: &str = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|_| "\\\\") // UNC canonicalize 形态退回原文（本地项目仓不会出现）
        .or_else(|| raw.strip_prefix(r"\\?\"))
        .unwrap_or(&raw);
    let s = stripped.replace('\\', "/");
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() && s.len() > 1 && s.as_bytes()[1] == b':' => {
            format!("{}{}", c.to_ascii_lowercase(), chars.as_str())
        }
        _ => s,
    }
}

/// FNV-1a 64 位内容哈希（hex 小写 16 位）。无碰撞担保，只用于「mtime 变了内容
/// 是否也变了」的快速判定——哈希碰撞的最坏后果是多解析一次（正确性不受影响）。
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

pub fn to_hex(v: u64) -> String {
    format!("{v:016x}")
}

/// 读项目缓存。不存在 / 损坏 / 版本不符 → None（调用方当无缓存，全量）。
pub fn load_cache(dir: &Path) -> Option<CacheData> {
    let bytes = fs::read(dir.join(CACHE_FILE)).ok()?;
    let data: CacheData = serde_json::from_slice(&bytes).ok()?;
    (data.version == CACHE_VERSION).then_some(data)
}

/// 写项目缓存（建目录 + 2 空格缩进 + 末尾换行）。失败静默——缓存只是加速器。
pub fn save_cache(dir: &Path, data: &CacheData) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let Ok(mut text) = serde_json::to_string_pretty(data) else { return };
    text.push('\n');
    let _ = fs::write(dir.join(CACHE_FILE), text);
}

/// 取文件的 (mtime_ms, size)；不可得则 None（该文件本轮不进缓存，下次重解析）。
pub fn fingerprint(abs: &Path) -> Option<(u64, u64)> {
    let meta = fs::metadata(abs).ok()?;
    let mtime = meta.modified().ok()?;
    let ms = mtime
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some((ms, meta.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn cache_root_env_overrides_default() {
        // 缺省跟随用户主目录（%USERPROFILE% / $HOME）；测试环境不一定有主目录，
        // 这里只判形状（末段 .archmap/cache），不绑具体盘符。
        let d = cache_root(None);
        assert!(d.ends_with(Path::new(".archmap").join("cache")), "{d:?}");
        assert_eq!(cache_root(Some("".into())), d);
        assert_eq!(cache_root(Some("X:/tmp/c".into())), PathBuf::from("X:/tmp/c"));
    }

    #[test]
    fn same_project_path_variants_share_one_cache_dir() {
        let root = PathBuf::from("E:/demo/hippo");
        let base = project_cache_dir(&root, Path::new("C:/c"));
        // 反斜杠、大写盘符、verbatim 前缀外的等价写法命中同一目录。
        assert_eq!(project_cache_dir(&PathBuf::from("e:/demo\\hippo"), Path::new("C:/c")), base);
        // 不同项目不同目录（不会撞出同一条目）。
        assert_ne!(project_cache_dir(&PathBuf::from("E:/demo/find"), Path::new("C:/c")), base);
        // 目录名是 16 位 hex。
        let name = base.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name.len(), 16);
        assert!(name.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn cache_round_trip_and_version_guard() {
        let dir = tempfile::tempdir().unwrap();
        let mut data = CacheData::default();
        data.head = Some("a".repeat(40));
        data.pending = vec![RenamePair { from: "a/x.ts".into(), to: "b/x.ts".into() }];
        data.files.insert(
            "a/x.ts".into(),
            CacheEntry {
                mtime_ms: 1,
                size: 2,
                hash: to_hex(3),
                js: Some(FileImports { specs: vec!["./y.ts".into()], ok: true }),
                rs: None,
            },
        );
        save_cache(dir.path(), &data);
        assert_eq!(load_cache(dir.path()), Some(data));
        // 版本不符 / 损坏 → None，不 panic。
        fs::write(dir.path().join(CACHE_FILE), "{\"version\":99}").unwrap();
        assert_eq!(load_cache(dir.path()), None);
        fs::write(dir.path().join(CACHE_FILE), "not json").unwrap();
        assert_eq!(load_cache(dir.path()), None);
        assert_eq!(load_cache(&dir.path().join("missing")), None);
    }

    #[test]
    fn save_cache_never_panics_on_unwritable_root() {
        // 缓存根指向一个**文件**路径之下：create_dir_all 失败 → 静默返回。
        let dir = tempfile::tempdir().unwrap();
        let blocker = dir.path().join("blocker");
        fs::write(&blocker, b"x").unwrap();
        save_cache(&blocker.join("sub"), &CacheData::default());
    }

    #[test]
    fn fnv_known_vectors() {
        // FNV-1a 64 标准向量（https://datatracker.ietf.org/doc/html/draft-eastlake-fnv）。
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(fnv1a64(b"foobar"), 0x85944171f73967e8);
    }

    #[test]
    fn fingerprint_tracks_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.js");
        fs::write(&p, b"12345").unwrap();
        let (m1, s1) = fingerprint(&p).unwrap();
        assert_eq!(s1, 5);
        fs::write(&p, b"123456").unwrap();
        let (m2, s2) = fingerprint(&p).unwrap();
        assert_eq!(s2, 6);
        assert!(m2 >= m1);
        assert_eq!(fingerprint(&dir.path().join("missing")), None);
    }
}
