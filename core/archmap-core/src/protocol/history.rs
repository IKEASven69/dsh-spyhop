//! `.archmap/history/` —— 版本管理快照（M2 第 5 轮·后半，PLAN §11.10 / D17-D19）。
//!
//! 快照纪律（D17）：一批一个目录 `.archmap/history/<批次id>/`，批次 id = UTC 微秒紧凑
//! 时间戳（同刻冲突追加 `-2` 后缀）；目录内文件按去掉 `.archmap/` 前缀的相对布局存放，
//! 并写 `manifest.json`（version / at / op / files[]）。**只追加**：引擎不改写已有批次、
//! 绝不清理；`history/` 缺失视为空（人工删除整个目录 = 放弃版本历史，按空处理不重建）。
//! 内容去重：目标文件内容与该项目 history 中该文件最近一次快照一致时跳过。
//!
//! 恢复语义（D18）由调用方（archmapd 的 restore 端点）执行：恢复前对当前将被覆盖的
//! 文件再快照一批（`op:"history/restore"`，防误恢复），再把快照全文写回原路径。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::events::now_rfc3339;
use super::{io_error, invalid, ProtocolError, ARCHMAP_DIR};
use crate::PROTOCOL_VERSION;

pub const HISTORY_DIR: &str = "history";
pub const MANIFEST_FILE: &str = "manifest.json";

/// 一批快照的清单（引擎写入、人可读）。`files[]` = 项目根相对路径（`.archmap/…`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryManifest {
    pub version: u64,
    /// RFC 3339 UTC（快照时刻，与批次 id 同一瞬间）。
    pub at: String,
    /// 触发快照的写端点名（如 `feature/update`；恢复防误快照为 `history/restore`）。
    pub op: String,
    pub files: Vec<String>,
}

/// 历史查询/读取的错误（api 层映射：Bad* → 400 bad_param，NotFound → 404 history_not_found，
/// Protocol → 422/500 protocol_error）。
#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("批次 id 不合法：{0}")]
    BadId(String),
    #[error("路径不合法：{0}")]
    BadPath(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Protocol(#[from] ProtocolError),
}

/// `.archmap/history/` 路径。
pub fn history_dir(root: &Path) -> PathBuf {
    root.join(ARCHMAP_DIR).join(HISTORY_DIR)
}

/// 批次 id：UTC 微秒紧凑时间戳（字典序 = 时间序；同刻冲突由调用方追加 `-<n>` 后缀消解）。
pub fn batch_id_at(t: SystemTime) -> String {
    let d = t.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs() as i64;
    let micros = d.subsec_micros();
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, dd) = civil_from_days(days);
    format!(
        "{y:04}{m:02}{dd:02}T{:02}{:02}{:02}{micros:06}Z",
        sod / 3600,
        sod % 3600 / 60,
        sod % 60
    )
}

/// 自 1970-01-01 起的天数 → (年, 月, 日)（Howard Hinnant civil_from_days，events.rs 同款）。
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

/// 快照文件在批次目录内的相对布局：`.archmap/` 前缀剥掉（`features.json`、`tasks/t1.md`）。
/// 非法路径（不在 `.archmap/` 下、含 `..` 段）返回 None——调用方给的 target 必须在档案内。
fn rel_inside_archmap(root: &Path, target: &Path) -> Option<String> {
    let rel = target.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    let rest = rel.strip_prefix(".archmap/")?;
    if rest.is_empty() || rest.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return None;
    }
    Some(rest.to_string())
}

/// 该文件在既有历史里最近一次快照的内容（批次按 id 降序找第一个含该文件的批次）。
/// 找不到 → None。读快照失败按内容不等处理（宁多拍不漏拍）。
fn latest_snapshot_of(root: &Path, rel_in_batch: &str) -> Option<Vec<u8>> {
    let hist = history_dir(root);
    let mut ids: Vec<String> = fs::read_dir(&hist)
        .ok()?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    ids.sort();
    ids.reverse();
    for id in ids {
        let p = hist.join(&id).join(rel_in_batch);
        if let Ok(bytes) = fs::read(&p) {
            return Some(bytes);
        }
    }
    None
}

/// 写前快照（D17）。调用方必须已持写锁；在**任何文件落盘/删除之前**调用。
/// `targets` = 本次即将整体改写或删除的文件绝对路径；不存在（新建类）或内容与最近一次
/// 快照一致的条目跳过。全部跳过 → 不建批次、返回 `Ok(None)`。
/// 快照失败按 `ProtocolError` 返回——写前失败安全：零落盘（本次写也不应继续）。
pub fn snapshot_before(root: &Path, op: &str, targets: &[PathBuf]) -> Result<Option<String>, ProtocolError> {
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for t in targets {
        let Some(rel) = rel_inside_archmap(root, t) else { continue };
        let Ok(bytes) = fs::read(t) else { continue }; // 文件不存在（新建类）→ 无内容可保
        if latest_snapshot_of(root, &rel).is_some_and(|old| old == bytes) {
            continue; // 内容去重（D17）
        }
        entries.push((rel, bytes));
    }
    if entries.is_empty() {
        return Ok(None);
    }
    let hist = history_dir(root);
    let base = batch_id_at(SystemTime::now());
    let mut id = base.clone();
    let mut n = 1usize;
    while hist.join(&id).exists() {
        n += 1;
        id = format!("{base}-{n}");
    }
    let batch = hist.join(&id);
    fs::create_dir_all(&batch).map_err(|e| io_error(&batch, e))?;
    for (rel, bytes) in &entries {
        let dest = batch.join(rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| io_error(parent, e))?;
        }
        fs::write(&dest, bytes).map_err(|e| io_error(&dest, e))?;
    }
    let manifest = HistoryManifest {
        version: u64::from(PROTOCOL_VERSION),
        at: now_rfc3339(),
        op: op.to_string(),
        files: entries.into_iter().map(|(rel, _)| format!(".archmap/{rel}")).collect(),
    };
    let manifest_path = batch.join(MANIFEST_FILE);
    let bytes = serde_json::to_vec_pretty(&manifest).map_err(|source| ProtocolError::Json {
        path: manifest_path.clone(),
        source,
    })?;
    fs::write(&manifest_path, bytes).map_err(|e| io_error(&manifest_path, e))?;
    Ok(Some(id))
}

/// 读取批次清单；批次目录或 manifest 缺失 → NotFound。
fn read_manifest(root: &Path, id: &str) -> Result<HistoryManifest, HistoryError> {
    validate_batch_id(id)?;
    let path = history_dir(root).join(id).join(MANIFEST_FILE);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(HistoryError::NotFound(format!("历史批次不存在：{id}")));
        }
        Err(e) => return Err(HistoryError::Protocol(io_error(&path, e))),
    };
    let manifest: HistoryManifest = serde_json::from_slice(&bytes).map_err(|e| ProtocolError::Json {
        path: path.clone(),
        source: e,
    })?;
    if manifest.version != u64::from(PROTOCOL_VERSION) {
        return Err(HistoryError::Protocol(ProtocolError::UnsupportedVersion {
            path,
            version: manifest.version,
        }));
    }
    for f in &manifest.files {
        if rel_inside_archmap(root, &root.join(f.replace('\\', "/"))).is_none() {
            return Err(HistoryError::Protocol(invalid(
                &path,
                format!("manifest 的 files 条目不在项目档案内：{f}"),
            )));
        }
    }
    Ok(manifest)
}

/// 批次 id 校验：仅允许字母数字与 `T`/`Z`/`-`（紧凑时间戳形态），禁路径分隔符与 `..`。
fn validate_batch_id(id: &str) -> Result<(), HistoryError> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && !id.contains("..")
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(HistoryError::BadId(id.to_string()))
    }
}

/// 回收站/版本列表的一条：manifest 声明的文件 + 当前磁盘状态（D19 现算，非持久标记）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryFileEntry {
    /// 项目根相对路径（`.archmap/…`）。
    pub path: String,
    /// 当前磁盘上是否已不存在（true = 处于回收站态）。
    pub deleted_now: bool,
}

/// 一个历史批次（列表视图）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryBatch {
    pub id: String,
    pub at: String,
    pub op: String,
    pub files: Vec<HistoryFileEntry>,
}

/// 读取全部批次（新→旧；批次 id 字典序 = 时间序）。`history/` 缺失视为空。
/// manifest 损坏（含人手改坏）显式暴露为 protocol_error（引擎管理的协议库损坏必须暴露）。
pub fn read_batches(root: &Path) -> Result<Vec<HistoryBatch>, ProtocolError> {
    let hist = history_dir(root);
    let mut ids: Vec<String> = match fs::read_dir(&hist) {
        Ok(rd) => rd
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(&hist, e)),
    };
    ids.sort();
    ids.reverse();
    let mut out = Vec::new();
    for id in ids {
        let manifest = match read_manifest(root, &id) {
            Ok(m) => m,
            Err(HistoryError::NotFound(_)) => continue, // 无 manifest 的目录不算批次
            Err(HistoryError::Protocol(e)) => return Err(e),
            Err(e @ (HistoryError::BadId(_) | HistoryError::BadPath(_))) => {
                return Err(invalid(&hist.join(&id), e.to_string()))
            }
        };
        out.push(HistoryBatch {
            id: id.clone(),
            at: manifest.at,
            op: manifest.op,
            files: manifest
                .files
                .into_iter()
                .map(|f| {
                    let deleted_now = !root.join(f.replace('\\', "/")).exists();
                    HistoryFileEntry { path: f, deleted_now }
                })
                .collect(),
        });
    }
    Ok(out)
}

/// 读某版内容（D19 item）：快照正文 + 当前磁盘正文（文件已删为 None）。
#[derive(Debug)]
pub struct HistorySnapshot {
    /// 批次 id（原样回传）。
    pub id: String,
    pub at: String,
    pub op: String,
    /// 项目根相对路径（`.archmap/…`）。
    pub path: String,
    /// 快照全文（文本协议文件；非 UTF-8 显式报错）。
    pub content: String,
    /// 当前磁盘全文；文件已删除 → None。
    pub current: Option<String>,
}

/// 校验 path 形态：项目根相对、必须以 `.archmap/` 开头、禁 `..` 段与反斜杠。
/// （是否真的在该批次 manifest 内，由调用方比对 files[] 判定——这里只挡穿越形态。）
fn validate_path_shape(path: &str) -> Result<String, HistoryError> {
    let norm = path.replace('\\', "/");
    if norm.len() > 4096 || rel_inside_archmap(Path::new(""), Path::new(&norm)).is_none() {
        return Err(HistoryError::BadPath(path.to_string()));
    }
    Ok(norm)
}

/// 读某版内容。`path` 必须在该批次 manifest 的 files 内（禁读取批次外的任何文件）。
pub fn read_snapshot(root: &Path, id: &str, path: &str) -> Result<HistorySnapshot, HistoryError> {
    validate_batch_id(id)?;
    let path = validate_path_shape(path)?;
    let manifest = read_manifest(root, id)?;
    if !manifest.files.iter().any(|f| f.replace('\\', "/") == path) {
        return Err(HistoryError::NotFound(format!(
            "路径不在该批次内：{id} 不含 {path}"
        )));
    }
    let rel = path.strip_prefix(".archmap/").unwrap_or(&path).to_string();
    let snap_path = history_dir(root).join(id).join(&rel);
    let bytes = fs::read(&snap_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            HistoryError::NotFound(format!("批次内快照文件缺失：{id}/{rel}"))
        } else {
            HistoryError::Protocol(io_error(&snap_path, e))
        }
    })?;
    let content = String::from_utf8(bytes).map_err(|_| {
        HistoryError::Protocol(invalid(&snap_path, "快照内容不是 UTF-8 文本".into()))
    })?;
    let current_path = root.join(&path);
    let current = match fs::read_to_string(&current_path) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(HistoryError::Protocol(io_error(&current_path, e))),
    };
    Ok(HistorySnapshot { id: id.to_string(), at: manifest.at, op: manifest.op, path, content, current })
}

/// 恢复用的批次路径解析：`path` 给定 → 必须在批次内；缺省 → 批次内全部文件。
/// 返回（批次内相对布局, 项目根相对路径）对，顺序保持 manifest 声明序。
pub fn resolve_restore(root: &Path, id: &str, path: Option<&str>) -> Result<Vec<(String, String)>, HistoryError> {
    validate_batch_id(id)?;
    let manifest = read_manifest(root, id)?;
    let files: Vec<(String, String)> = manifest
        .files
        .iter()
        .map(|f| {
            let norm = f.replace('\\', "/");
            let rel = norm.strip_prefix(".archmap/").unwrap_or(&norm).to_string();
            (rel, norm)
        })
        .collect();
    match path.map(validate_path_shape).transpose()? {
        Some(p) => {
            if let Some((rel, norm)) = files.iter().find(|(_, norm)| *norm == p) {
                Ok(vec![(rel.clone(), norm.clone())])
            } else {
                Err(HistoryError::NotFound(format!(
                    "路径不在该批次内：{id} 不含 {p}"
                )))
            }
        }
        None => Ok(files),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(root: &Path, rel: &str, content: &str) -> PathBuf {
        let p = root.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&p, content).unwrap();
        p
    }

    #[test]
    fn snapshot_creates_batch_manifest_and_dedups_identical_content() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let f = touch(root, ".archmap/features.json", "{\"v\":1}\n");
        // 写前快照：批次落盘、manifest 四字段、文件按剥前缀布局存放。
        let id1 = snapshot_before(root, "feature/create", &[f.clone()]).unwrap().unwrap();
        assert!(id1.starts_with('2'), "批次 id 以年份开头：{id1}");
        assert!(id1.ends_with('Z'));
        let manifest: HistoryManifest = serde_json::from_str(
            &fs::read_to_string(history_dir(root).join(&id1).join(MANIFEST_FILE)).unwrap(),
        )
        .unwrap();
        assert_eq!(manifest.op, "feature/create");
        assert_eq!(manifest.files, vec![".archmap/features.json".to_string()]);
        assert_eq!(manifest.version, u64::from(PROTOCOL_VERSION));
        assert_eq!(
            fs::read_to_string(history_dir(root).join(&id1).join("features.json")).unwrap(),
            "{\"v\":1}\n"
        );
        // 内容未变再快照 → 去重，无新批次。
        let id2 = snapshot_before(root, "feature/update", &[f.clone()]).unwrap();
        assert_eq!(id2, None, "内容与最近一次快照一致 → 不建批次");
        // 内容变化 → 新批次。
        fs::write(&f, "{\"v\":2}\n").unwrap();
        let id3 = snapshot_before(root, "feature/update", &[f.clone()]).unwrap().unwrap();
        assert_ne!(id1, id3);
        // 不存在的目标（新建类）→ 不建批次。
        assert_eq!(
            snapshot_before(root, "task/create", &[root.join(".archmap/tasks/t9.md")]).unwrap(),
            None
        );
    }

    #[test]
    fn snapshot_ignores_targets_outside_archmap_and_reports_none() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        touch(root, "src/a.ts", "code");
        // 项目源码不在 `.archmap/` 内：引擎不改写用户代码，快照范围外 → None。
        assert_eq!(snapshot_before(root, "x", &[root.join("src/a.ts")]).unwrap(), None);
        // 越界路径（`..` 段）同样不入史。
        let outside = root.join(".archmap/../../escape");
        assert_eq!(snapshot_before(root, "x", &[outside]).unwrap(), None);
    }

    #[test]
    fn read_batches_lists_newest_first_with_deleted_now() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        // 空：目录缺失视为空。
        assert_eq!(read_batches(root).unwrap(), Vec::new());
        let f = touch(root, ".archmap/tasks/t1.md", "第一版\n");
        let id1 = snapshot_before(root, "task/create", &[f.clone()]).unwrap().unwrap();
        fs::write(&f, "第二版\n").unwrap();
        let id2 = snapshot_before(root, "task/update", &[f.clone()]).unwrap().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        fs::write(&f, "第三版\n").unwrap();
        let id3 = snapshot_before(root, "task/update", &[f.clone()]).unwrap().unwrap();
        let batches = read_batches(root).unwrap();
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0].id, id3, "新→旧");
        assert_eq!(batches[1].id, id2);
        assert_eq!(batches[2].id, id1);
        assert!(batches.iter().all(|b| !b.files[0].deleted_now));
        // 删除文件 → deleted_now 翻 true（回收站口径 D19）。
        fs::remove_file(&f).unwrap();
        let batches = read_batches(root).unwrap();
        assert!(batches.iter().all(|b| b.files[0].deleted_now));
    }

    #[test]
    fn read_snapshot_returns_content_and_current() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let f = touch(root, ".archmap/tasks/t1.md", "第一版\n");
        let id = snapshot_before(root, "task/create", &[f.clone()]).unwrap().unwrap();
        fs::write(&f, "第二版\n").unwrap();
        let snap = read_snapshot(root, &id, ".archmap/tasks/t1.md").unwrap();
        assert_eq!(snap.content, "第一版\n");
        assert_eq!(snap.current.as_deref(), Some("第二版\n"));
        assert_eq!(snap.op, "task/create");
        // 文件已删 → current None；批次内容仍在。
        fs::remove_file(&f).unwrap();
        let snap = read_snapshot(root, &id, ".archmap/tasks/t1.md").unwrap();
        assert_eq!(snap.current, None);
        // 路径不在批次内 → NotFound；穿越形态 → BadPath。
        let err = read_snapshot(root, &id, ".archmap/tasks/t9.md").unwrap_err();
        assert!(matches!(err, HistoryError::NotFound(_)), "{err:?}");
        let err = read_snapshot(root, &id, "../../escape").unwrap_err();
        assert!(matches!(err, HistoryError::BadPath(_)), "{err:?}");
        // 批次 id 穿越形态 → BadId。
        let err = read_snapshot(root, "../x", ".archmap/tasks/t1.md").unwrap_err();
        assert!(matches!(err, HistoryError::BadId(_)), "{err:?}");
        // 不存在的批次 → NotFound。
        let err = read_snapshot(root, "20991231T000000000000Z", ".archmap/tasks/t1.md").unwrap_err();
        assert!(matches!(err, HistoryError::NotFound(_)), "{err:?}");
    }

    #[test]
    fn resolve_restore_all_or_single_and_guards() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let a = touch(root, ".archmap/tasks/t1.md", "t1\n");
        let b = touch(root, ".archmap/pits/p1.md", "p1\n");
        let id = snapshot_before(root, "x", &[a, b]).unwrap().unwrap();
        // 缺省 = 批次内全部（manifest 声明序）。
        let all = resolve_restore(root, &id, None).unwrap();
        assert_eq!(
            all,
            vec![
                ("tasks/t1.md".to_string(), ".archmap/tasks/t1.md".to_string()),
                ("pits/p1.md".to_string(), ".archmap/pits/p1.md".to_string()),
            ]
        );
        // 点名 = 单文件。
        let one = resolve_restore(root, &id, Some(".archmap/pits/p1.md")).unwrap();
        assert_eq!(one, vec![("pits/p1.md".to_string(), ".archmap/pits/p1.md".to_string())]);
        // 不在批次内 / 穿越形态 / 坏 id。
        assert!(resolve_restore(root, &id, Some(".archmap/tasks/t9.md")).is_err());
        assert!(resolve_restore(root, &id, Some("..")).is_err());
        assert!(resolve_restore(root, "a/b", None).is_err());
    }

    #[test]
    fn batch_id_matches_wall_clock_utc() {
        // 墙钟一致性：批次 id 的日期段 = 当前 UTC 日期（年份分量错误的回归夹具）。
        let now = now_rfc3339();
        let id = batch_id_at(SystemTime::now());
        let ymd = &now[..10].replace('-', "");
        assert!(id.starts_with(&ymd.as_str()), "批次 id {id} 与 UTC 日期 {now} 不符");
    }

    #[test]
    fn same_microsecond_writes_get_distinct_batch_ids() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let f = touch(root, ".archmap/features.json", "a\n");
        let id1 = snapshot_before(root, "op", &[f.clone()]).unwrap().unwrap();
        fs::write(&f, "b\n").unwrap();
        let id2 = snapshot_before(root, "op", &[f.clone()]).unwrap().unwrap();
        assert_ne!(id1, id2, "同微秒冲突由 -2 后缀消解");
    }

    #[test]
    fn corrupted_manifest_is_explicit_protocol_error() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        let f = touch(root, ".archmap/features.json", "a\n");
        let id = snapshot_before(root, "op", &[f]).unwrap().unwrap();
        fs::write(history_dir(root).join(&id).join(MANIFEST_FILE), "not json").unwrap();
        let err = read_batches(root).unwrap_err();
        assert!(matches!(err, ProtocolError::Json { .. }), "{err:?}");
        let err = read_snapshot(root, &id, ".archmap/features.json").unwrap_err();
        assert!(matches!(err, HistoryError::Protocol(ProtocolError::Json { .. })), "{err:?}");
        // 越界 files 条目（手改 manifest 指向档案外）→ Invalid。
        let manifest = format!(
            "{{\"version\":{},\"at\":\"t\",\"op\":\"op\",\"files\":[\"src/evil.ts\"]}}",
            u64::from(PROTOCOL_VERSION)
        );
        fs::write(history_dir(root).join(&id).join(MANIFEST_FILE), manifest).unwrap();
        let err = read_batches(root).unwrap_err();
        assert!(matches!(err, ProtocolError::Invalid { .. }), "{err:?}");
    }
}
