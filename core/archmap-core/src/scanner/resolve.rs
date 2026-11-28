//! 模块说明符 → 仓内文件映射（K4）。一个统一解析器覆盖四方言（试点仓勘察结论）：
//!
//! | 方言 | 形态 | 命中路径 |
//! |---|---|---|
//! | whale-scout | `.mjs` 显式后缀 ESM | 原样命中 |
//! | hippo src（NodeNext） | `.js` 后缀写法映射回 `.ts` | 后缀替换链 |
//! | hippo web/src（vite） | 无后缀 | 追加后缀链 / 目录 index |
//! | anyfind 插件 | 显式 `.ts` 后缀 | 原样命中 |
//!
//! 裸说明符（`react`、`node:fs`、`@scope/pkg`）不做文件解析，交给调用方建 module 节点；
//! 相对说明符全部候选未命中 → `Unresolved`（缺边计数进 evidence，不建边）。

/// 相对说明符解析结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    /// 命中仓内文件（POSIX 相对路径）。
    File(String),
    /// 裸说明符（外部包 / node 内置），值为原样说明符。
    Module(String),
    /// 相对说明符未命中任何仓内文件。
    Unresolved(String),
}

/// NodeNext 的后缀替换链（`.js` 写法映射回 TS 实文件）；.ts/.tsx 写法原样命中。
const REPLACEMENT_SUFFIXES: &[(&str, &[&str])] = &[
    (".js", &[".ts", ".tsx", ".jsx"]),
    (".mjs", &[".mts"]),
    (".cjs", &[".cts"]),
];

/// 无后缀说明符的追加链（vite 风格；显式后缀方言不受影响——原样候选在前）。
const APPEND_SUFFIXES: &[&str] = &[".ts", ".tsx", ".js", ".mjs", ".jsx", ".cjs", ".mts", ".cts"];

/// 解析相对说明符 `spec`（`./x`、`../y/z`）到 `files`（仓内 POSIX 相对路径集合）中的文件。
/// `from` 是发起文件的 POSIX 相对路径。
pub fn resolve_relative(spec: &str, from: &str, files: &std::collections::BTreeSet<String>) -> Resolved {
    if !spec.starts_with("./") && !spec.starts_with("../") {
        return Resolved::Module(spec.to_string());
    }
    let Some(base_dir) = parent_dir(from) else {
        return Resolved::Unresolved(spec.to_string());
    };
    // 剥 URL 尾巴（vite 的 ?query / #hash）。
    let spec = spec.split(['?', '#']).next().unwrap_or(spec);
    let joined = join_posix(&base_dir, spec);
    let Some(mut candidate) = joined else {
        return Resolved::Unresolved(spec.to_string());
    };
    // Windows 风格反斜杠说明符（少见）统一成 POSIX。
    candidate = candidate.replace('\\', "/");
    for c in candidates(&candidate) {
        if files.contains(&c) {
            return Resolved::File(c);
        }
    }
    Resolved::Unresolved(candidate)
}

/// 文件的父目录（POSIX 相对路径；根下文件返回 Some("")）。
fn parent_dir(from: &str) -> Option<String> {
    match from.rfind('/') {
        Some(i) => Some(from[..i].to_string()),
        None => Some(String::new()),
    }
}

/// POSIX join + `.`/`..` 段归一化；越出项目根（`..` 顶穿）返回 None（丢弃）。
fn join_posix(base: &str, spec: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for seg in base.split('/').chain(spec.split('/')) {
        match seg {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return None;
                }
            }
            s => parts.push(s),
        }
    }
    Some(parts.join("/"))
}

/// 一个候选路径展开出的全部形态（按优先序）：
/// 原样 → NodeNext 后缀替换 → 追加后缀 → 目录 index（index + 两种链）。
fn candidates(path: &str) -> Vec<String> {
    let mut out = vec![path.to_string()];
    for (from, tos) in REPLACEMENT_SUFFIXES {
        if let Some(stem) = path.strip_suffix(from) {
            for to in *tos {
                out.push(format!("{stem}{to}"));
            }
        }
    }
    for suffix in APPEND_SUFFIXES {
        out.push(format!("{path}{suffix}"));
    }
    for suffix in ["index.ts", "index.tsx", "index.js", "index.mjs", "index.jsx", "index.cjs"] {
        out.push(format!("{path}/{suffix}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(list: &[&str]) -> std::collections::BTreeSet<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn dialect_explicit_mjs_suffix() {
        // whale-scout：显式 .mjs 后缀，原样命中。
        let set = files(&["index.js", "lib/state.mjs"]);
        assert_eq!(
            resolve_relative("./lib/state.mjs", "index.js", &set),
            Resolved::File("lib/state.mjs".into())
        );
    }

    #[test]
    fn dialect_node_next_js_to_ts() {
        // hippo src：`./x.js` 写法映射回 `.ts` 实文件；也兼容子目录与 .js 真实存在。
        let set = files(&["src/a.ts", "src/hippo/util.ts", "src/real.js", "src/idx.mts"]);
        assert_eq!(
            resolve_relative("./a.js", "src/main.ts", &set),
            Resolved::File("src/a.ts".into())
        );
        assert_eq!(
            resolve_relative("./hippo/util.js", "src/main.ts", &set),
            Resolved::File("src/hippo/util.ts".into())
        );
        // 真有 .js 文件时原样优先。
        assert_eq!(
            resolve_relative("./real.js", "src/main.ts", &set),
            Resolved::File("src/real.js".into())
        );
        // .mjs → .mts。
        assert_eq!(
            resolve_relative("./idx.mjs", "src/main.ts", &set),
            Resolved::File("src/idx.mts".into())
        );
    }

    #[test]
    fn dialect_vite_suffixless_and_index() {
        // hippo web/src：无后缀说明符 + 目录 index。
        let set = files(&["web/src/ui/Row.tsx", "web/src/api.ts", "web/src/lib/index.ts"]);
        assert_eq!(
            resolve_relative("./ui/Row", "web/src/main.tsx", &set),
            Resolved::File("web/src/ui/Row.tsx".into())
        );
        assert_eq!(
            resolve_relative("./api", "web/src/main.tsx", &set),
            Resolved::File("web/src/api.ts".into())
        );
        assert_eq!(
            resolve_relative("./lib", "web/src/main.tsx", &set),
            Resolved::File("web/src/lib/index.ts".into())
        );
    }

    #[test]
    fn dialect_explicit_ts_suffix() {
        // anyfind 插件：显式 .ts 后缀，原样命中；父目录相对上跳。
        let set = files(&["apps/dsh-plugin/src/core.ts", "apps/dsh-plugin/src/client.ts"]);
        assert_eq!(
            resolve_relative("./core.ts", "apps/dsh-plugin/src/client.ts", &set),
            Resolved::File("apps/dsh-plugin/src/core.ts".into())
        );
        assert_eq!(
            resolve_relative("../src/core.ts", "apps/dsh-plugin/src/client.ts", &set),
            Resolved::File("apps/dsh-plugin/src/core.ts".into())
        );
    }

    #[test]
    fn bare_specifiers_are_modules() {
        let set = files(&["a.ts"]);
        for spec in ["react", "node:fs", "@deepseek-ai/cordis", "node:assert/strict"] {
            assert_eq!(resolve_relative(spec, "a.ts", &set), Resolved::Module(spec.into()));
        }
    }

    #[test]
    fn missing_and_escaping_targets_are_unresolved() {
        let set = files(&["a.ts"]);
        assert_eq!(
            resolve_relative("./ghost.js", "a.ts", &set),
            Resolved::Unresolved("ghost.js".into())
        );
        // `..` 顶穿项目根：丢弃（Unresolved 保留原说明符，便于 evidence 归因）。
        assert_eq!(
            resolve_relative("../../outside.js", "a.ts", &set),
            Resolved::Unresolved("../../outside.js".into())
        );
        // vite query 尾巴剥掉后命中。
        assert_eq!(
            resolve_relative("./a.ts?v=1", "a.ts", &set),
            Resolved::File("a.ts".into())
        );
    }
}
