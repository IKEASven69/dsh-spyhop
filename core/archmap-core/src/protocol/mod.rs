//! `.archmap/` 文件协议 v0（PLAN §4）：features/layout/sources 三个引擎可整体重写的 JSON、
//! 只追加的 events.jsonl、tasks/pits/memory 的 md + frontmatter，以及显式 init 骨架。
//!
//! 写仓纪律（docs/api-contract.md §3）：`load_*` / `read_*` 只读；`save_*` / `append_*` /
//! `write_*` / `init_skeleton` 只允许由显式写操作调用。

pub mod checks;
pub mod docsindex;
pub mod events;
pub mod features;
pub mod history;
pub mod inbox;
pub mod layout;
pub mod md;
pub mod memory;
pub mod pit;
pub mod skeleton;
pub mod sources;
pub mod specs;
pub mod tasks;
pub mod workspace;

use std::io;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::fsutil::write_atomic;
use crate::PROTOCOL_VERSION;

pub const ARCHMAP_DIR: &str = ".archmap";
pub const FEATURES_FILE: &str = "features.json";
pub const LAYOUT_FILE: &str = "layout.json";
pub const SOURCES_FILE: &str = "sources.json";
pub const EVENTS_FILE: &str = "events.jsonl";
/// 工作区子目录（`.archmap/workspace/`，第 5 轮 S5）：一个 name 一个 `<name>.json`。
pub const WORKSPACE_DIR: &str = "workspace";

#[derive(Debug, thiserror::Error)]
pub enum ProtocolError {
    #[error("读写 {} 失败：{source}", .path.display())]
    Io {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("解析 {} 失败：{source}", .path.display())]
    Json {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },
    #[error("{} 第 {} 行格式错误：{}", .path.display(), .line, .message)]
    Format {
        path: PathBuf,
        line: usize,
        message: String,
    },
    #[error("{} 内容不合法：{}", .path.display(), .message)]
    Invalid { path: PathBuf, message: String },
    #[error("{} 的协议版本 {} 不受支持（本引擎只认 {}）", .path.display(), .version, crate::PROTOCOL_VERSION)]
    UnsupportedVersion { path: PathBuf, version: u64 },
    #[error("项目已初始化：{} 已存在", .path.display())]
    AlreadyInitialized { path: PathBuf },
}

impl ProtocolError {
    pub fn is_not_found(&self) -> bool {
        matches!(self, ProtocolError::Io { source, .. } if source.kind() == io::ErrorKind::NotFound)
    }
}

pub(crate) fn io_error(path: &Path, source: io::Error) -> ProtocolError {
    ProtocolError::Io {
        path: path.to_path_buf(),
        source,
    }
}

pub(crate) fn invalid(path: &Path, message: String) -> ProtocolError {
    ProtocolError::Invalid {
        path: path.to_path_buf(),
        message,
    }
}

/// 读协议 JSON：先核对 `version`（不符则拒读，避免旧引擎按旧格式改写新数据），再反序列化。
/// 未知字段读取时忽略；这三个文件由引擎整体重写，未知字段不保留（PLAN §4 原则）。
pub(crate) fn load_json<T: DeserializeOwned>(path: &Path) -> Result<T, ProtocolError> {
    let bytes = std::fs::read(path).map_err(|e| io_error(path, e))?;
    let json_err = |source| ProtocolError::Json {
        path: path.to_path_buf(),
        source,
    };
    let raw: serde_json::Value = serde_json::from_slice(&bytes).map_err(json_err)?;
    match raw.get("version").and_then(|v| v.as_u64()) {
        Some(v) if v == u64::from(PROTOCOL_VERSION) => {}
        Some(v) => {
            return Err(ProtocolError::UnsupportedVersion {
                path: path.to_path_buf(),
                version: v,
            })
        }
        None => return Err(invalid(path, "缺少数值型 version 字段".into())),
    }
    serde_json::from_value(raw).map_err(json_err)
}

/// 写协议 JSON：2 空格缩进 + 末尾换行，原子写。同一份数据总是产出同样的字节。
pub(crate) fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<(), ProtocolError> {
    let mut text = serde_json::to_string_pretty(value).map_err(|source| ProtocolError::Json {
        path: path.to_path_buf(),
        source,
    })?;
    text.push('\n');
    write_atomic(path, text.as_bytes()).map_err(|e| io_error(path, e))
}

pub(crate) fn check_version(version: u32) -> Result<(), String> {
    if version == PROTOCOL_VERSION {
        Ok(())
    } else {
        Err(format!("version 必须为 {PROTOCOL_VERSION}，实际 {version}"))
    }
}
