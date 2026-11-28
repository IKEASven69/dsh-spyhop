//! sources.json —— 各库绑定的目录 + 按仓剪枝（PLAN §4.4）。
//! `exclude` 是在引擎默认剪枝清单之上**追加**的按仓配置（默认清单不含 `lib/`）。

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{check_version, invalid, load_json, save_json, ProtocolError};
use crate::PROTOCOL_VERSION;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourcesFile {
    pub version: u32,
    #[serde(default)]
    pub libs: BTreeMap<String, String>,
    #[serde(default)]
    pub exclude: Vec<String>,
}

impl Default for SourcesFile {
    fn default() -> Self {
        let libs = [
            ("docs", "docs/"),
            ("tasks", ".archmap/tasks/"),
            ("pits", ".archmap/pits/"),
            ("memory", ".archmap/memory/"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        Self {
            version: PROTOCOL_VERSION,
            libs,
            exclude: Vec::new(),
        }
    }
}

impl SourcesFile {
    pub fn with_exclude(exclude: Vec<String>) -> Self {
        Self {
            exclude,
            ..Self::default()
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        check_version(self.version)?;
        for (lib, dir) in &self.libs {
            validate_relative(dir).map_err(|m| format!("libs.{lib}：{m}"))?;
        }
        validate_exclude(&self.exclude)
    }
}

/// exclude 每项必须是相对项目根的路径：非空、非绝对、不含 `..`。
pub fn validate_exclude(list: &[String]) -> Result<(), String> {
    for e in list {
        validate_relative(e).map_err(|m| format!("exclude「{e}」：{m}"))?;
    }
    Ok(())
}

/// 相对项目根的路径（libs.* 与 exclude 共用，source/bind 的 dir 同款）：
/// 非空、非绝对（无前导 /、无盘符）、POSIX 风格（禁反斜杠——剪枝与 docs 扫描都按
/// `/` 段对齐，带 `\` 的条目永远匹配不上）、不含 `..` 段。
pub fn validate_relative(p: &str) -> Result<(), String> {
    let t = p.trim();
    if t.is_empty() {
        return Err("不能为空".into());
    }
    if t.starts_with('/') || t.contains(':') {
        return Err("必须是相对项目根的路径".into());
    }
    if t.contains('\\') {
        return Err("必须是 POSIX 风格正斜杠路径".into());
    }
    if t.split('/').any(|seg| seg == "..") {
        return Err("不允许包含 ..".into());
    }
    Ok(())
}

pub fn load_sources(path: &Path) -> Result<SourcesFile, ProtocolError> {
    let file: SourcesFile = load_json(path)?;
    file.validate().map_err(|m| invalid(path, m))?;
    Ok(file)
}

pub fn save_sources(path: &Path, file: &SourcesFile) -> Result<(), ProtocolError> {
    file.validate().map_err(|m| invalid(path, m))?;
    save_json(path, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL: &str = r#"{
  "version": 0,
  "libs": {
    "docs": "docs/",
    "memory": ".archmap/memory/",
    "pits": ".archmap/pits/",
    "tasks": ".archmap/tasks/"
  },
  "exclude": [
    ".tmp/",
    "out/"
  ]
}
"#;

    #[test]
    fn canonical_file_round_trips_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sources.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_sources(&path).unwrap();
        assert_eq!(loaded, SourcesFile::with_exclude(vec![".tmp/".into(), "out/".into()]));
        save_sources(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
    }

    #[test]
    fn default_libs_match_protocol() {
        let d = SourcesFile::default();
        assert_eq!(d.libs["docs"], "docs/");
        assert_eq!(d.libs["tasks"], ".archmap/tasks/");
        assert_eq!(d.libs["pits"], ".archmap/pits/");
        assert_eq!(d.libs["memory"], ".archmap/memory/");
        assert!(d.exclude.is_empty());
    }

    #[test]
    fn bind_lib_overrides_deterministically() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sources.json");
        // P2 source/bind 语义：libs 同名覆盖，exclude 等其余字段原样保留。
        let mut file = SourcesFile::with_exclude(vec![".tmp/".into()]);
        file.libs.insert("docs".into(), "vault/".into());
        save_sources(&path, &file).unwrap();
        let loaded = load_sources(&path).unwrap();
        assert_eq!(loaded.libs.get("docs").unwrap(), "vault/");
        assert_eq!(loaded.exclude, vec![".tmp/".to_string()]);
        // 再绑同名 lib 恢复协议缺省值后，文件与骨架初值逐字节一致（BTreeMap 键序确定）。
        let mut again = loaded;
        again.libs.insert("docs".into(), "docs/".into());
        save_sources(&path, &again).unwrap();
        let mut want = SourcesFile::with_exclude(vec![".tmp/".into()]);
        assert_eq!(load_sources(&path).unwrap(), want);
        want.libs.insert("guide".into(), "guide/".into());
        save_sources(&path, &want).unwrap();
        let canon = r#"{
  "version": 0,
  "libs": {
    "docs": "docs/",
    "guide": "guide/",
    "memory": ".archmap/memory/",
    "pits": ".archmap/pits/",
    "tasks": ".archmap/tasks/"
  },
  "exclude": [
    ".tmp/"
  ]
}
"#;
        assert_eq!(std::fs::read_to_string(&path).unwrap(), canon);
    }

    #[test]
    fn exclude_validation() {
        assert!(validate_exclude(&["lib/".into(), ".tsc/".into(), "web/dist/".into()]).is_ok());
        for bad in ["", "  ", "/abs", "\\abs", "C:/x", "a/../b", ".."] {
            assert!(validate_exclude(&[bad.to_string()]).is_err(), "{bad:?}");
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sources.json");
        std::fs::write(&path, r#"{"version":0,"libs":{},"exclude":["../x"]}"#).unwrap();
        assert!(load_sources(&path).is_err());
    }
}
