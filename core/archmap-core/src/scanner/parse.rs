//! JS/TS 解析（K4，D4 决策：tree-sitter Rust bindings）。
//!
//! 抓三类依赖边源（全部方言共用一套语法层）：
//! - 静态 `import … from 'spec'` / `import 'spec'` / `export … from 'spec'`（re-export）；
//! - 动态 `import('spec')`（hippo src 有 300+ 处）；
//! - CommonJS `require('spec')`（whale-scout 的 `__ModuleLoader__` 自注册 client.js
//!   不是 ESM，但 factory 体内有 `require('react')`）。
//!
//! 解析是容错的：语法树有 ERROR 也照常提取能识别的边（D4：解析不了的文件降级为
//! 无边节点并计数，不崩）。`ok=false` 只在文件读不出或不是合法 UTF-8 时出现。

use std::path::Path;

use serde::{Deserialize, Serialize};
use tree_sitter::{Node, Parser};

/// 按扩展名选择的语法（方言差异在路径解析层处理，语法层只有三种）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    JavaScript,
    TypeScript,
    Tsx,
}

/// 解析范围：JS/TS 家族扩展名。其余扩展（资产/配置/文档）不解析，只建文件节点。
pub fn lang_for_ext(ext: &str) -> Option<Lang> {
    match ext {
        "js" | "mjs" | "cjs" | "jsx" => Some(Lang::JavaScript),
        "ts" | "mts" | "cts" => Some(Lang::TypeScript),
        "tsx" => Some(Lang::Tsx),
        _ => None,
    }
}

/// 单文件解析结果。`ok=false` → 降级为无边文件节点（计入 unparsed）。
/// K8：派生 Serialize/Deserialize——解析产物进磁盘缓存（mtime/hash 命中时跳过重解析）。
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileImports {
    /// 依出现顺序去重后的 specifier。
    pub specs: Vec<String>,
    pub ok: bool,
}

/// 解析一个文件。文件读不出或非 UTF-8 → `ok=false`。
pub fn parse_file(path: &Path, lang: Lang) -> FileImports {
    match std::fs::read(path) {
        Ok(b) => parse_bytes(&b, lang),
        Err(_) => FileImports { specs: Vec::new(), ok: false },
    }
}

/// 解析已读入的字节（K8：扫描缓存层先读字节算 hash，再交给这里，避免二次读盘）。
pub fn parse_bytes(bytes: &[u8], lang: Lang) -> FileImports {
    let Ok(mut src) = String::from_utf8(bytes.to_vec()) else {
        return FileImports { specs: Vec::new(), ok: false };
    };
    // UTF-8 BOM：合法 UTF-8 但会干扰首 token，剥掉。
    if src.starts_with('\u{feff}') {
        src.replace_range(0..'\u{feff}'.len_utf8(), "");
    }
    parse_source(&src, lang)
}

/// 解析源码文本（测试夹具直接走这里）。
pub fn parse_source(src: &str, lang: Lang) -> FileImports {
    let mut parser = Parser::new();
    let language = match lang {
        Lang::JavaScript => tree_sitter_javascript::LANGUAGE,
        Lang::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT,
        Lang::Tsx => tree_sitter_typescript::LANGUAGE_TSX,
    };
    if parser.set_language(&language.into()).is_err() {
        return FileImports { specs: Vec::new(), ok: false };
    }
    let Some(tree) = parser.parse(src, None) else {
        return FileImports { specs: Vec::new(), ok: false };
    };
    let mut specs = Vec::new();
    visit(tree.root_node(), src, &mut specs);
    FileImports { specs, ok: true }
}

/// DFS 语法树，抓 import/export/动态 import/require 的字符串 specifier。
fn visit(node: Node, src: &str, out: &mut Vec<String>) {
    match node.kind() {
        // import 语句 / re-export：source 字段是模块说明符。
        "import_statement" | "export_statement" => {
            if let Some(spec) = node.child_by_field_name("source").and_then(|s| string_value(s, src))
            {
                push_unique(out, spec);
            }
            // import 子句里没有别的依赖边，不必深入。
            return;
        }
        "call_expression" => {
            if let Some(fn_node) = node.child_by_field_name("function") {
                let is_import_call = fn_node.kind() == "import";
                let is_require = fn_node.kind() == "identifier"
                    && fn_node.utf8_text(src.as_bytes()).is_ok_and(|t| t == "require");
                if is_import_call || is_require {
                    if let Some(args) = node.child_by_field_name("arguments") {
                        // 第一实参是字符串字面量（模板字符串带插值时放弃）。
                        if let Some(arg) = args.named_child(0).and_then(|a| string_value(a, src)) {
                            push_unique(out, arg);
                        }
                    }
                }
            }
        }
        _ => {}
    }
    let mut cursor = node.walk();
    if cursor.goto_first_child() {
        loop {
            visit(cursor.node(), src, out);
            if !cursor.goto_next_sibling() {
                break;
            }
        }
    }
}

/// 字符串字面量取值：拼接全部 string_fragment；遇到模板插值（动态拼接的路径）放弃。
/// escape_sequence 按原文保留（模块说明符里罕见转义，不还原语义）。
fn string_value(node: Node, src: &str) -> Option<String> {
    if node.kind() != "string" && node.kind() != "template_string" {
        return None;
    }
    let mut out = String::new();
    let mut cursor = node.walk();
    if cursor.goto_first_child() {
        loop {
            match cursor.node().kind() {
                "string_fragment" => {
                    out.push_str(cursor.node().utf8_text(src.as_bytes()).ok()?);
                }
                "escape_sequence" => {
                    out.push_str(cursor.node().utf8_text(src.as_bytes()).ok()?);
                }
                // 模板插值：`./x${name}` 无法静态定值。
                // JS grammar 叫 template_substitution，TS grammar 叫 interpolation，一并拦下。
                "template_substitution" | "interpolation" => return None,
                _ => {}
            }
            if !cursor.goto_next_sibling() {
                break;
            }
        }
    }
    Some(out)
}

fn push_unique(out: &mut Vec<String>, spec: String) {
    if !spec.is_empty() && !out.iter().any(|s| *s == spec) {
        out.push(spec);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_import_and_reexport() {
        let src = r#"
            import { a } from './x.js';
            import defaultExport, { b } from "../lib/state.mjs";
            import './side-effect.ts';
            export { c } from './re.js';
            export * from './all.js';
        "#;
        let f = parse_source(src, Lang::TypeScript);
        assert_eq!(
            f.specs,
            vec!["./x.js", "../lib/state.mjs", "./side-effect.ts", "./re.js", "./all.js"]
        );
    }

    #[test]
    fn dynamic_import_and_require_anywhere() {
        // whale-scout client.js 形态：__ModuleLoader__ factory 体内的 require。
        let src = r#"
            window.__ModuleLoader__.load({
                id: 'dsh-whale-scout',
                factory: (require) => {
                    const React = require('react')
                    const lazy = () => import('./panel/lazy.js')
                    const dyn = await import(`./panels/${name}`)
                }
            });
        "#;
        let f = parse_source(src, Lang::JavaScript);
        assert_eq!(f.specs, vec!["react", "./panel/lazy.js"]);
    }

    #[test]
    fn strings_and_comments_do_not_leak() {
        let src = r#"
            const s = "import x from './fake.js'";
            const t = `require('./also-fake.ts')`;
            // import './commented.js'
            /* export { y } from './blocked.js' */
            const obj = { require: 1, import: 2 };
            foo.require('./member-not-counted.js');
        "#;
        let f = parse_source(src, Lang::JavaScript);
        assert_eq!(f.specs, Vec::<String>::new());
    }

    #[test]
    fn tsx_and_type_only_imports() {
        let src = r#"
            import type { Context } from '@deepseek-ai/cordis';
            import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
            import { useState } from "react";
            import { Hit } from './core.ts';
        "#;
        let f = parse_source(src, Lang::Tsx);
        assert_eq!(
            f.specs,
            vec!["@deepseek-ai/cordis", "@deepseek-ai/dsh-client-ui-renderer/client", "react", "./core.ts"]
        );
    }

    #[test]
    fn tsx_jsx_syntax_parses() {
        let src = r#"
            import Row from './row.tsx';
            export function App() {
                return <div className="x"><Row label={"./not-a-dep.js"} /></div>;
            }
        "#;
        let f = parse_source(src, Lang::Tsx);
        assert_eq!(f.specs, vec!["./row.tsx"]);
    }

    #[test]
    fn syntax_errors_degrade_to_partial() {
        // 语法树有 ERROR 也照常提取能识别的边（容错解析，D4）。
        let src = "import { a } from './ok.js';\nfunction broken( {\n";
        let f = parse_source(src, Lang::JavaScript);
        assert!(f.ok);
        assert_eq!(f.specs, vec!["./ok.js"]);
    }

    #[test]
    fn non_module_script_still_yields_requires() {
        // whale-scout client.js 是自注册脚本（非 ESM），整体仍是合法 JS 表达式语句。
        let src = "window.__ModuleLoader__.load({ id: 'p', factory: (require) => { const R = require('react') } });";
        let f = parse_source(src, Lang::JavaScript);
        assert!(f.ok);
        assert_eq!(f.specs, vec!["react"]);
    }
}
