//! Rust 源文件语法抽取（K5，D4 主路线：tree-sitter-rust 0.24）。
//!
//! 只抽建图要用的语法事实，**不做名字解析**（哪条路径指向哪个模块文件，由上层按 mod 树解析）：
//! - `mod` 声明：外部文件 `mod x;` 与内联 `mod x { … }`，连同其 `#[cfg(…)]`、`#[path = "…"]` 属性；
//!   文件级内部属性 `#![cfg(…)]`；
//! - `use` 声明展开后的每条路径（`as` 别名、`{self, …}` 列表、`*` 通配、嵌套列表、前导 `::`）
//!   与 `extern crate`；
//! - 正文里的限定路径：表达式 / 类型 / 模式 / 属性 / 宏名里的 `a::b`，以及宏参数与 macro_rules
//!   右侧 token 流里的 `a::b`（`crate::util::x()`、`fn() -> crate::message::Parsed`、`$crate::m::f`）。
//!
//! 解析容错：语法树有 ERROR 也照常抽取能识别的部分（D4）；`ok=false` 只在文件读不出或
//! 不是合法 UTF-8 时出现（降级为无边文件节点，计入 unparsed）。

use std::path::Path;

use serde::{Deserialize, Serialize};
use tree_sitter::{Node, Parser};

/// 一个 .rs 文件的抽取结果。
/// K8：派生 Serialize/Deserialize——解析产物进磁盘缓存（mtime/hash 命中时跳过重解析）。
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct RustSyntax {
    pub ok: bool,
    /// 文件级内部属性 `#![cfg(…)]` 的条件文本（整个文件模块的条件编译）。
    pub inner_cfg: Vec<String>,
    /// 文件顶层模块作用域。
    pub scope: Scope,
}

/// 一个模块作用域（文件顶层，或内联 `mod x { … }` 的体）。
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct Scope {
    pub mods: Vec<ModDecl>,
    /// 本作用域内出现的路径。函数体 / impl 体里的 `use` 与限定路径归所在模块（它们不构成模块作用域）；
    /// 内联子模块体里的路径归子模块。
    pub paths: Vec<PathRef>,
}

/// `mod` 声明。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModDecl {
    /// 模块名（原始标识符 `r#x` 已剥成 `x`）。
    pub name: String,
    /// 声明上的 `#[cfg(…)]` 条件文本（括号内，空白归一）；多个按出现顺序。
    pub cfg: Vec<String>,
    /// `#[path = "…"]` 的值（转义已还原）。
    pub path_attr: Option<String>,
    /// 内联模块体；`None` = 外部文件模块（`mod x;`）。
    pub inline: Option<Scope>,
}

/// 一条路径引用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathRef {
    /// 路径段。首段可能是 `crate` / `self` / `super` / `$crate` / 标识符；
    /// 首段为空串表示前导 `::`（全局路径）。
    pub segs: Vec<String>,
    /// 是否来自 `use` / `extern crate` 声明。
    pub from_use: bool,
    /// `use` 引入作用域的名字（`as` 别名或末段；通配与 `as _` 为 None）。
    pub binding: Option<String>,
    /// `use …::*` 通配导入。
    pub glob: bool,
}

/// 读文件并抽取。读不出或非 UTF-8 → `ok=false`。
pub fn parse_file(path: &Path) -> RustSyntax {
    match std::fs::read(path) {
        Ok(b) => parse_bytes(&b),
        Err(_) => RustSyntax::default(),
    }
}

/// 抽取已读入的字节（K8：扫描缓存层先读字节算 hash，再交给这里，避免二次读盘）。
pub fn parse_bytes(bytes: &[u8]) -> RustSyntax {
    let Ok(mut src) = String::from_utf8(bytes.to_vec()) else {
        return RustSyntax::default();
    };
    if src.starts_with('\u{feff}') {
        src.replace_range(0..'\u{feff}'.len_utf8(), "");
    }
    parse_source(&src)
}

/// 抽取源码文本（测试夹具直接走这里）。
pub fn parse_source(src: &str) -> RustSyntax {
    let mut parser = Parser::new();
    if parser.set_language(&tree_sitter_rust::LANGUAGE.into()).is_err() {
        return RustSyntax::default();
    }
    let Some(tree) = parser.parse(src, None) else {
        return RustSyntax::default();
    };
    let mut inner_cfg = Vec::new();
    let scope = collect_scope(tree.root_node(), src, Some(&mut inner_cfg));
    RustSyntax { ok: true, inner_cfg, scope }
}

/// 收集一个模块作用域：逐个条目处理，外部属性（`#[…]`）挂到紧随其后的条目上。
fn collect_scope(container: Node, src: &str, mut inner_cfg: Option<&mut Vec<String>>) -> Scope {
    let mut scope = Scope::default();
    let mut attrs: Vec<Node> = Vec::new();
    let mut cursor = container.walk();
    let children: Vec<Node> = container.named_children(&mut cursor).collect();
    for child in children {
        match child.kind() {
            // 注释夹在属性与条目之间时不打断属性归属。
            "line_comment" | "block_comment" => continue,
            "attribute_item" => {
                collect_paths(child, src, &mut scope); // `#[derive(serde::Serialize)]`、`#[tauri::command]`
                attrs.push(child);
                continue;
            }
            "inner_attribute_item" => {
                if let Some(cfg) = inner_cfg.as_mut() {
                    if let Some(c) = attr_cfg(child, src) {
                        cfg.push(c);
                    }
                }
                collect_paths(child, src, &mut scope);
                continue;
            }
            "mod_item" => {
                if let Some(name) = child.child_by_field_name("name") {
                    let mut cfg = Vec::new();
                    let mut path_attr = None;
                    for a in &attrs {
                        if let Some(c) = attr_cfg(*a, src) {
                            cfg.push(c);
                        }
                        if let Some(p) = attr_path(*a, src) {
                            path_attr = Some(p);
                        }
                    }
                    let inline = child
                        .child_by_field_name("body")
                        .map(|body| collect_scope(body, src, None));
                    scope.mods.push(ModDecl {
                        name: strip_raw(text(name, src)),
                        cfg,
                        path_attr,
                        inline,
                    });
                }
            }
            _ => collect_paths(child, src, &mut scope),
        }
        attrs.clear();
    }
    scope
}

/// DFS 抓路径：`use` / `extern crate` 声明、限定路径节点、宏 token 流。
fn collect_paths(node: Node, src: &str, scope: &mut Scope) {
    match node.kind() {
        "use_declaration" => {
            if let Some(arg) = node.child_by_field_name("argument") {
                flatten_use(arg, src, &[], scope);
            }
            return;
        }
        "extern_crate_declaration" => {
            if let Some(name) = node.child_by_field_name("name") {
                let name = strip_raw(text(name, src));
                let alias = node
                    .child_by_field_name("alias")
                    .map(|a| strip_raw(text(a, src)));
                if name != "self" {
                    scope.paths.push(PathRef {
                        segs: vec![name.clone()],
                        from_use: true,
                        binding: Some(alias.unwrap_or(name)).filter(|b| b != "_"),
                        glob: false,
                    });
                }
            }
            return;
        }
        // 宏参数 / macro_rules 右侧：没有语法结构，按 token 序列找 `a::b`。
        "token_tree" => {
            scan_tokens(node, src, scope);
            return;
        }
        // macro_rules 左侧描述输入形状，不是引用；`pub(in crate::x)` 是可见性，不是依赖。
        "token_tree_pattern" | "visibility_modifier" => return,
        "scoped_identifier" | "scoped_type_identifier" => {
            // 只记最长路径：作为更长路径前缀的内层节点跳过（外层会带上它）。
            if !is_path_prefix(node) {
                if let Some(segs) = flatten_path(node, src) {
                    if segs.iter().filter(|s| !s.is_empty()).count() >= 2 {
                        scope.paths.push(PathRef {
                            segs,
                            from_use: false,
                            binding: None,
                            glob: false,
                        });
                    }
                }
            }
        }
        _ => {}
    }
    let mut cursor = node.walk();
    let children: Vec<Node> = node.named_children(&mut cursor).collect();
    for child in children {
        collect_paths(child, src, scope);
    }
}

/// 节点是否是外层限定路径的 `path` 部分（含 `generic_type` 包一层的情形，如 `crate::W::<T>::new`）。
fn is_path_prefix(node: Node) -> bool {
    let Some(parent) = node.parent() else {
        return false;
    };
    match parent.kind() {
        "scoped_identifier" | "scoped_type_identifier" => parent
            .child_by_field_name("path")
            .is_some_and(|p| p.id() == node.id()),
        "generic_type" | "generic_type_with_turbofish" => {
            parent
                .child_by_field_name("type")
                .is_some_and(|t| t.id() == node.id())
                && is_path_prefix(parent)
        }
        _ => false,
    }
}

/// 限定路径 → 段序列。`<T as Trait>::x` 之类类型相对路径不是模块路径，返回 None。
fn flatten_path(node: Node, src: &str) -> Option<Vec<String>> {
    match node.kind() {
        "scoped_identifier" | "scoped_type_identifier" => {
            let mut segs = match node.child_by_field_name("path") {
                Some(p) => flatten_path(p, src)?,
                None => vec![String::new()], // 前导 `::`
            };
            let name = node.child_by_field_name("name")?;
            segs.push(strip_raw(text(name, src)));
            Some(segs)
        }
        "generic_type" | "generic_type_with_turbofish" => {
            flatten_path(node.child_by_field_name("type")?, src)
        }
        "identifier" | "type_identifier" | "crate" | "self" | "super" | "metavariable"
        | "primitive_type" => Some(vec![strip_raw(text(node, src))]),
        _ => None,
    }
}

/// 展开 use 树：每条叶子路径一个 PathRef（前缀 + 叶子）。
fn flatten_use(node: Node, src: &str, prefix: &[String], scope: &mut Scope) {
    match node.kind() {
        "use_list" => {
            let mut cursor = node.walk();
            let kids: Vec<Node> = node.named_children(&mut cursor).collect();
            for child in kids {
                flatten_use(child, src, prefix, scope);
            }
        }
        "scoped_use_list" => {
            let mut p = prefix.to_vec();
            match node.child_by_field_name("path") {
                Some(path) => match flatten_path(path, src) {
                    Some(s) => p.extend(s),
                    None => return,
                },
                // `use ::{a, b}`：前导 `::` 直接接列表。
                None => p.push(String::new()),
            }
            if let Some(list) = node.child_by_field_name("list") {
                flatten_use(list, src, &p, scope);
            }
        }
        "use_as_clause" => {
            let Some(path) = node.child_by_field_name("path") else {
                return;
            };
            let alias = node
                .child_by_field_name("alias")
                .map(|a| strip_raw(text(a, src)))
                .filter(|a| a != "_");
            if let Some(segs) = join_use(prefix, path, src) {
                push_use(scope, segs, alias, false);
            }
        }
        "use_wildcard" => {
            let mut segs = prefix.to_vec();
            let mut cursor = node.walk();
            let path = node
                .named_children(&mut cursor)
                .find(|n| !matches!(n.kind(), "line_comment" | "block_comment"));
            if let Some(path) = path {
                match flatten_path(path, src) {
                    Some(s) => segs.extend(s),
                    None => return,
                }
            }
            push_use(scope, segs, None, true);
        }
        "line_comment" | "block_comment" => {}
        _ => {
            // identifier / scoped_identifier / self / crate / super / metavariable
            if let Some(segs) = join_use(prefix, node, src) {
                let binding = segs
                    .last()
                    .filter(|s| !matches!(s.as_str(), "" | "crate" | "self" | "super" | "$crate"))
                    .cloned();
                push_use(scope, segs, binding, false);
            }
        }
    }
}

fn push_use(scope: &mut Scope, segs: Vec<String>, binding: Option<String>, glob: bool) {
    if !segs.is_empty() {
        scope.paths.push(PathRef {
            segs,
            from_use: true,
            binding,
            glob,
        });
    }
}

/// use 树里的一条具体路径：前缀 + 本段；列表里的 `self` 指前缀模块本身。
fn join_use(prefix: &[String], node: Node, src: &str) -> Option<Vec<String>> {
    let tail = flatten_path(node, src)?;
    if tail.len() == 1 && tail[0] == "self" && !prefix.is_empty() {
        return Some(prefix.to_vec());
    }
    let mut segs = prefix.to_vec();
    segs.extend(tail);
    Some(segs)
}

/// 宏 token 流里找 `seg :: seg (:: seg)*`（至少两段）。嵌套 token_tree / 重复组递归。
/// 宏调用里的 `$crate` 被切成 `$` + `crate` 两个 token，按 `crate` 处理（同指本 crate 根）。
fn scan_tokens(tt: Node, src: &str, scope: &mut Scope) {
    let mut cursor = tt.walk();
    let kids: Vec<Node> = tt.children(&mut cursor).collect();
    let mut i = 0;
    while i < kids.len() {
        let k = kids[i];
        if matches!(k.kind(), "token_tree" | "token_repetition") {
            scan_tokens(k, src, scope);
            i += 1;
            continue;
        }
        if !is_seg_token(k) {
            i += 1;
            continue;
        }
        let mut segs = vec![strip_raw(text(k, src))];
        let mut j = i + 1;
        while j + 1 < kids.len() && kids[j].kind() == "::" && is_seg_token(kids[j + 1]) {
            segs.push(strip_raw(text(kids[j + 1], src)));
            j += 2;
        }
        if segs.len() >= 2 {
            scope.paths.push(PathRef {
                segs,
                from_use: false,
                binding: None,
                glob: false,
            });
        }
        i = j;
    }
}

fn is_seg_token(n: Node) -> bool {
    matches!(n.kind(), "identifier" | "crate" | "self" | "super" | "metavariable")
}

/// attribute_item / inner_attribute_item → (属性路径名, attribute 节点)。
fn attr_parts<'t>(item: Node<'t>, src: &str) -> Option<(String, Node<'t>)> {
    let mut cursor = item.walk();
    let attr = item
        .named_children(&mut cursor)
        .find(|n| n.kind() == "attribute")?;
    let path = attr.named_child(0)?;
    Some((text(path, src).to_string(), attr))
}

/// `#[cfg(…)]` → 括号内文本（空白归一）；其他属性 → None。
fn attr_cfg(item: Node, src: &str) -> Option<String> {
    let (name, attr) = attr_parts(item, src)?;
    if name != "cfg" {
        return None;
    }
    let args = text(attr.child_by_field_name("arguments")?, src);
    let inner = args.strip_prefix('(')?.strip_suffix(')')?;
    let norm = inner.split_whitespace().collect::<Vec<_>>().join(" ");
    (!norm.is_empty()).then_some(norm)
}

/// `#[path = "…"]` → 路径字符串；其他属性 → None。
fn attr_path(item: Node, src: &str) -> Option<String> {
    let (name, attr) = attr_parts(item, src)?;
    if name != "path" {
        return None;
    }
    string_value(attr.child_by_field_name("value")?, src)
}

/// 字符串字面量取值：普通串还原常见转义；原始串 `r"…"` 原样。
fn string_value(node: Node, src: &str) -> Option<String> {
    if !matches!(node.kind(), "string_literal" | "raw_string_literal") {
        return None;
    }
    let mut out = String::new();
    let mut cursor = node.walk();
    for part in node.named_children(&mut cursor) {
        match part.kind() {
            "string_content" => out.push_str(text(part, src)),
            "escape_sequence" => {
                let esc = text(part, src);
                match esc {
                    "\\\\" => out.push('\\'),
                    "\\\"" => out.push('"'),
                    "\\'" => out.push('\''),
                    "\\n" => out.push('\n'),
                    "\\t" => out.push('\t'),
                    "\\r" => out.push('\r'),
                    "\\0" => out.push('\0'),
                    other => out.push_str(other), // \u{…} / \x.. 在路径里不会出现，原样保留
                }
            }
            _ => {}
        }
    }
    Some(out)
}

fn text<'s>(node: Node, src: &'s str) -> &'s str {
    node.utf8_text(src.as_bytes()).unwrap_or("")
}

/// 原始标识符 `r#type` → `type`。
fn strip_raw(s: &str) -> String {
    s.strip_prefix("r#").unwrap_or(s).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(p: &PathRef) -> String {
        p.segs.join("::")
    }

    /// (路径, 绑定名, 是否通配)。
    fn uses(scope: &Scope) -> Vec<(String, Option<String>, bool)> {
        scope
            .paths
            .iter()
            .filter(|p| p.from_use)
            .map(|p| (joined(p), p.binding.clone(), p.glob))
            .collect()
    }

    fn body(scope: &Scope) -> Vec<String> {
        scope.paths.iter().filter(|p| !p.from_use).map(joined).collect()
    }

    fn u(path: &str, binding: Option<&str>, glob: bool) -> (String, Option<String>, bool) {
        (path.to_string(), binding.map(str::to_string), glob)
    }

    #[test]
    fn use_trees_flatten_with_bindings() {
        let src = r#"
            use crate::message::*;
            use crate::dsl::{self, DateRange, Filter as F};
            use super::{parse_session_filename, inner::{deep, other::*}};
            use self::local::Thing;
            use std::io::{self as stdio, Read};
            use ::serde_json::Value;
            use r#async::r#type;
            use anyfind_core::{db, name_index::NameIndex};
            use foo as _;
            pub(crate) use crate::util;
            extern crate alloc;
            extern crate rusqlite as sql;
        "#;
        let s = parse_source(src);
        assert!(s.ok);
        assert_eq!(
            uses(&s.scope),
            vec![
                u("crate::message", None, true),
                u("crate::dsl", Some("dsl"), false),
                u("crate::dsl::DateRange", Some("DateRange"), false),
                u("crate::dsl::Filter", Some("F"), false),
                u("super::parse_session_filename", Some("parse_session_filename"), false),
                u("super::inner::deep", Some("deep"), false),
                u("super::inner::other", None, true),
                u("self::local::Thing", Some("Thing"), false),
                u("std::io", Some("stdio"), false),
                u("std::io::Read", Some("Read"), false),
                u("::serde_json::Value", Some("Value"), false),
                u("async::type", Some("type"), false),
                u("anyfind_core::db", Some("db"), false),
                u("anyfind_core::name_index::NameIndex", Some("NameIndex"), false),
                u("foo", None, false),
                u("crate::util", Some("util"), false),
                u("alloc", Some("alloc"), false),
                u("rusqlite", Some("sql"), false),
            ]
        );
        assert!(body(&s.scope).is_empty(), "use 内部路径不重复记为正文路径：{:?}", body(&s.scope));
    }

    #[test]
    fn mod_decls_with_cfg_path_and_inline_bodies() {
        let src = r#"
            #![cfg(windows)]
            //! 模块文档
            pub mod adapters;
            #[cfg(windows)]
            pub mod mft;
            #[cfg(all(windows, feature = "usn"))]
            // 注释不打断属性归属
            #[allow(dead_code)]
            mod usn;
            #[path = "platform\\win.rs"]
            mod platform;
            #[path = r"raw\x.rs"]
            mod raw;
            pub fn f() {}
            mod plain;
            #[cfg(test)]
            mod tests {
                use super::*;
                mod fixtures;
                #[path = "data.rs"] mod data;
                fn t() { crate::util::helper(); }
            }
        "#;
        let s = parse_source(src);
        assert_eq!(s.inner_cfg, vec!["windows"]);
        let names: Vec<&str> = s.scope.mods.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, vec!["adapters", "mft", "usn", "platform", "raw", "plain", "tests"]);
        let m = |n: &str| s.scope.mods.iter().find(|m| m.name == n).unwrap();
        assert!(m("adapters").cfg.is_empty() && m("adapters").inline.is_none());
        assert_eq!(m("mft").cfg, vec!["windows"]);
        assert_eq!(m("usn").cfg, vec![r#"all(windows, feature = "usn")"#]);
        assert_eq!(m("platform").path_attr.as_deref(), Some(r"platform\win.rs"));
        assert_eq!(m("raw").path_attr.as_deref(), Some(r"raw\x.rs"));
        // `pub fn f()` 隔开后，属性不会串到 plain 上。
        assert!(m("plain").cfg.is_empty() && m("plain").path_attr.is_none());
        let tests = m("tests");
        assert_eq!(tests.cfg, vec!["test"]);
        let inner = tests.inline.as_ref().unwrap();
        assert_eq!(
            inner.mods.iter().map(|m| (m.name.as_str(), m.path_attr.as_deref())).collect::<Vec<_>>(),
            vec![("fixtures", None), ("data", Some("data.rs"))]
        );
        // 内联模块体的路径归内联模块，不归文件顶层。
        assert_eq!(uses(inner), vec![u("super", None, true)]);
        assert_eq!(body(inner), vec!["crate::util::helper"]);
        assert!(s.scope.paths.is_empty(), "{:?}", s.scope.paths);
    }

    #[test]
    fn qualified_paths_in_expressions_types_patterns_and_attributes() {
        let src = r#"
            #[derive(Debug, serde::Serialize)]
            #[tauri::command]
            pub fn run(p: fn(&Path) -> crate::message::Parsed, v: Vec<crate::mft::Entry>) -> std::io::Result<()> {
                let names = anyfind_core::name_index::NameIndex::load_from_db(&conn).unwrap();
                let w = crate::W::<u8>::new();
                let m = crate::message::Message { role: 1 };
                match c {
                    anyfind_core::usn::Change::Upsert(e) => {}
                    _ => {}
                }
                let x = <crate::A as crate::B>::f();
                let n = u64::MAX;
                let s = "crate::not::a::path";
                // crate::commented::out
                serde_json::json!({ "k": super::helpers::v() });
            }
            pub(in crate::outer) struct Hidden;
            impl crate::Trait for Hidden where T: crate::Bound {}
        "#;
        let s = parse_source(src);
        let b = body(&s.scope);
        for want in [
            "serde::Serialize",
            "tauri::command",
            "crate::message::Parsed",
            "crate::mft::Entry",
            "std::io::Result",
            "anyfind_core::name_index::NameIndex::load_from_db",
            "crate::W::new",
            "crate::message::Message",
            "anyfind_core::usn::Change::Upsert",
            "crate::A",
            "crate::B",
            "u64::MAX",
            "serde_json::json",
            "super::helpers::v",
            "crate::Trait",
            "crate::Bound",
        ] {
            assert!(b.iter().any(|p| p == want), "缺 {want}：{b:?}");
        }
        // 只记最长路径，前缀不重复出现；字符串、注释、可见性不算路径。
        for absent in ["anyfind_core::name_index", "crate::message", "crate::W", "crate::not::a::path",
                       "crate::commented::out", "crate::outer"] {
            assert!(!b.iter().any(|p| p == absent), "不应有 {absent}：{b:?}");
        }
    }

    #[test]
    fn macro_token_streams_and_macro_rules() {
        let src = r#"
            fn f() {
                format!("{}", crate::util::x());
                vec![super::a::b(), self::c::d];
                assert_eq!(x, other_crate::K);
            }
            macro_rules! m {
                ($a:ident, crate::ignored::pattern) => { $crate::inner::f($a); $a::not_resolvable() };
            }
        "#;
        let s = parse_source(src);
        assert_eq!(
            body(&s.scope),
            vec![
                "crate::util::x",
                "super::a::b",
                "self::c::d",
                "other_crate::K",
                "$crate::inner::f",
                "$a::not_resolvable",
            ]
        );
    }

    #[test]
    fn degrade_on_bad_utf8_and_tolerate_syntax_errors() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("bad.rs");
        std::fs::write(&p, [0xFF, 0xFE, b'm']).unwrap();
        assert!(!parse_file(&p).ok);
        assert!(!parse_file(&dir.path().join("missing.rs")).ok);
        // BOM 剥掉；语法错误照常抽取能识别的部分。
        std::fs::write(&p, "\u{feff}mod a;\nuse crate::a::X;\nfn broken( {\n").unwrap();
        let s = parse_file(&p);
        assert!(s.ok);
        assert_eq!(s.scope.mods.len(), 1);
        assert_eq!(uses(&s.scope), vec![u("crate::a::X", Some("X"), false)]);
    }
}
