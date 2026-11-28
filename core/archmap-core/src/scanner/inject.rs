//! 宿主注入边（K4，D4）：读项目根 package.json 的 `dsh.client.inject` 补边。
//!
//! whale-scout 的 client bundle 是 `__ModuleLoader__` 自注册脚本，宿主把
//! `dsh.client.inject` 列出的模块当 client 依赖注入——这些模块在代码中不以
//! require/import 出现，标准解析必漏，因此按清单补边：client 入口文件 → `module:<spec>`。
//!
//! 入口发现顺序：`exports["./client"]`（字符串或 `{default}`）→ 缺省 `client.js`；
//! 入口文件必须真实入图（在 `files` 中），否则不建边（`entry=None`，计数留给调用方）。

use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Default, PartialEq)]
pub struct InjectInfo {
    /// client 入口文件的 POSIX 相对路径（入图才返回）。
    pub entry: Option<String>,
    /// `dsh.client.inject` 的模块说明符清单（原样）。
    pub specs: Vec<String>,
}

/// 读 `<root>/package.json`（不存在或损坏 → 空；损坏不崩，计 unparsed 由调用方处理）。
pub fn read_inject(root: &Path, files: &BTreeSet<String>) -> InjectInfo {
    let Some(raw) = std::fs::read_to_string(root.join("package.json")).ok() else {
        return InjectInfo::default();
    };
    let Ok(pkg) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return InjectInfo::default();
    };
    let specs: Vec<String> = pkg
        .pointer("/dsh/client/inject")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.as_str().map(str::to_string))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let entry = client_entry(&pkg).filter(|e| files.contains(e));
    InjectInfo { entry, specs }
}

/// client 入口：`exports["./client"]`（字符串或 `{default}`，`./x.js` 归一为 `x.js`）；
/// 没有就退 `client.js`。键含 `/`，不能用 JSON pointer（`~1` 只转义路径段内的斜杠），直接 get。
fn client_entry(pkg: &serde_json::Value) -> Option<String> {
    let client = pkg.get("exports").and_then(|e| e.get("./client"));
    let exported = match client {
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(serde_json::Value::Object(o)) => {
            o.get("default").and_then(|v| v.as_str()).map(str::to_string)
        }
        _ => None,
    };
    let raw = exported.unwrap_or_else(|| "client.js".to_string());
    let norm = raw.trim_start_matches("./");
    if norm.is_empty() || norm.starts_with('/') {
        return None;
    }
    Some(norm.replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(pkg_json: &str, files: &[&str]) -> (tempfile::TempDir, BTreeSet<String>) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), pkg_json).unwrap();
        (dir, files.iter().map(|s| s.to_string()).collect())
    }

    const PKG: &str = r#"{
        "name": "dsh-whale-scout",
        "exports": { ".": "./index.js", "./client": "./client.js" },
        "dsh": { "client": { "platform": "web", "inject": [
            "@deepseek-ai/dsh-client-connection",
            "@deepseek-ai/dsh-client-runtime"
        ] } }
    }"#;

    #[test]
    fn reads_inject_and_entry_from_exports() {
        let (dir, files) = setup(PKG, &["index.js", "client.js"]);
        let info = read_inject(dir.path(), &files);
        assert_eq!(info.entry.as_deref(), Some("client.js"));
        assert_eq!(
            info.specs,
            vec!["@deepseek-ai/dsh-client-connection", "@deepseek-ai/dsh-client-runtime"]
        );
    }

    #[test]
    fn entry_missing_from_graph_yields_none() {
        let (dir, files) = setup(PKG, &["index.js"]);
        let info = read_inject(dir.path(), &files);
        assert_eq!(info.entry, None, "client.js 未入图就不建注入边");
        assert_eq!(info.specs.len(), 2, "清单照读");
    }

    #[test]
    fn default_entry_and_object_export() {
        // 无 exports：退 client.js。
        let (dir, files) = setup(r#"{"dsh":{"client":{"inject":["a"]}}}"#, &["client.js"]);
        assert_eq!(read_inject(dir.path(), &files).entry.as_deref(), Some("client.js"));
        // exports["./client"] 是对象：取 default。
        let (dir, files) = setup(
            r#"{"exports":{"./client":{"default":"./web/client.bundle.js"}},"dsh":{"client":{"inject":["a"]}}}"#,
            &["web/client.bundle.js"],
        );
        assert_eq!(
            read_inject(dir.path(), &files).entry.as_deref(),
            Some("web/client.bundle.js")
        );
    }

    #[test]
    fn missing_or_broken_package_json_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        let files = BTreeSet::from(["client.js".to_string()]);
        assert_eq!(read_inject(dir.path(), &files), InjectInfo::default());
        std::fs::write(dir.path().join("package.json"), "{broken").unwrap();
        assert_eq!(read_inject(dir.path(), &files), InjectInfo::default());
    }
}
