//! 代码扫描（K4）：JS/TS 方言解析 + import 边组装 + 宿主注入补边 + 双层剪枝 + 全链路计时。
//!
//! 写仓纪律：`scan_project` 只读目标仓（遍历 + 读文件），不创建、不修改任何文件；
//! 扫描态只驻调用方内存（archmapd 的会话），缓存归 K8 的 `$ARCHMAP_HOME/cache/`。

pub mod inject;
pub mod parse;
pub mod resolve;
pub mod rust;
pub mod walk;

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::Instant;

use serde::Serialize;

use crate::cache::{self, CacheEntry};

/// 粗粒度计时（毫秒；K9 回填预算表）。与契约 `/api/scan`、`/api/graph` 的 timings 对齐。
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct ScanTimings {
    pub scan_ms: f64,
    pub parse_ms: f64,
    pub graph_ms: f64,
    pub total_ms: f64,
}

/// 扫描计数（evidence 与剪枝核对口径）。
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct ScanStats {
    /// 入图文件总数（含非代码文件——它们是无边节点）。
    pub files: usize,
    /// 入图目录数。
    pub dirs: usize,
    /// 外部模块说明符数（裸 import + 注入清单去重）。
    pub modules: usize,
    /// 尝试解析的 JS/TS 文件数。
    pub parsed: usize,
    /// 解析失败（读不出/非 UTF-8）降级为无边节点的文件数。
    pub unparsed: usize,
    /// 相对说明符未命中的次数（缺边数，D4：写入 evidence 不算崩溃；JS/TS + Rust 合计）。
    pub unresolved: usize,
    /// import 边数（静态 + 动态 + require；Rust 的 use/限定路径边也计入）。
    pub import_edges: usize,
    /// 宿主注入边数（dsh.client.inject 补边）。
    pub inject_edges: usize,
    /// 被默认清单剪掉的目录数。
    pub pruned_default: usize,
    /// 被按仓 exclude 剪掉的目录数。
    pub pruned_exclude: usize,
    // —— K5（Rust 方言）细分计数 ——
    /// Rust mod 声明边数（声明者 → 子模块文件）。
    pub mod_edges: usize,
    /// 尝试解析的 .rs 文件数。
    pub rs_parsed: usize,
    /// 解析失败（读不出/非 UTF-8）降级的 .rs 文件数。
    pub rs_unparsed: usize,
    /// 入图 .rs 总数。
    pub rs_files: usize,
    /// Cargo 编译目标（crate）数。
    pub crates: usize,
    /// 不属于任何 crate mod 树的 .rs（清单缺失/损坏、目标被剪枝、非目标文件）。
    pub orphan_rs: usize,
    /// cfg 谓词含 windows 的模块数（Windows 宿主上存在、条件编译，调研口径）。
    pub cfg_windows_mods: usize,
    /// 跨 crate 指向项目内的边数（本地 path 依赖）。
    pub local_dep_edges: usize,
    /// 指向外部 crate 的边数。
    pub external_dep_edges: usize,
}

/// 边端点：仓内文件（POSIX 相对路径）或外部模块（原样说明符）。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(tag = "target", rename_all = "snake_case")]
pub enum EdgeTarget {
    File(String),
    Module(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanEdgeKind {
    /// import / 动态 import() / require；Rust 的 use / 限定路径边同用（目标到 mod 级）。
    Import,
    /// dsh.client.inject 宿主注入补边。
    Inject,
    /// Rust `mod x;` 声明边（声明者文件 → 子模块文件）。
    Mod,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ScanEdge {
    pub from: String,
    pub to: EdgeTarget,
    pub kind: ScanEdgeKind,
    /// mod 边携带的 `#[cfg]` 谓词原文（K5；非 mod 边恒 None）。
    pub cfg: Option<String>,
}

/// 一次全量扫描的结果（自包含，archmapd 存进会话内存）。
#[derive(Debug, Clone, Serialize)]
pub struct ScanResult {
    /// 入图文件（POSIX 相对路径，有序）。
    pub files: Vec<String>,
    /// 入图目录（POSIX 相对路径，有序）。
    pub dirs: Vec<String>,
    /// 外部模块说明符（有序去重；Rust 仓里是外部 crate 名）。
    pub modules: Vec<String>,
    /// import / inject / mod 边（from 去重后有序）。
    pub edges: Vec<ScanEdge>,
    /// Rust 方言（K5）：crate mod 树（cfg 谓词挂在节点与 mod 边上，evidence 检视用）。
    pub rust: rust::modtree::RustScan,
    pub stats: ScanStats,
    pub timings: ScanTimings,
}

/// 缓存命中统计（K8；`/api/scan` 响应的 `cache` 对象）。三项之和 = 可解析文件总数
/// （JS/TS + .rs；读盘失败的文件计入 `parsed`——它们每轮重试）。
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
pub struct CacheStats {
    /// mtime+size 命中、直接复用缓存产物的文件数（未读盘、未解析）。
    pub reused: usize,
    /// mtime/size 变了但内容 hash 未变、复用产物的文件数（读盘算 hash，未解析）。
    pub rehashed: usize,
    /// 本轮真正解析的文件数。
    pub parsed: usize,
}

/// 带缓存扫描的产出（K8）。
#[derive(Debug, Clone)]
pub struct ScanOutput {
    pub result: ScanResult,
    /// 本轮全部可解析文件的新缓存条目（调用方写回磁盘缓存）。
    pub cache_files: BTreeMap<String, CacheEntry>,
    pub cache_stats: CacheStats,
}

/// 全量扫描一个项目根（无缓存）。`exclude` 为按仓配置（sources.json 或 open 会话参数）。
/// 只读；任何 IO 问题都以计数降级，不返回 Err。
pub fn scan_project(root: &Path, exclude: &[String]) -> ScanResult {
    scan_project_cached(root, exclude, None, false).result
}

/// 带缓存的扫描（K8）。`prev` 是上次的缓存条目表；`incremental=true` 时逐文件比对
/// mtime+size，一致即复用缓存里的解析产物（不读盘），不一致再读盘比内容 hash；
/// `incremental=false`（full）无视缓存产物、全部重新解析，但同样产出新条目表。
/// 组装层（说明符解析/注入/Rust mod 树）两种模式共用同一份代码，结果除 timings 外一致。
/// 只读目标仓：缓存由调用方写到引擎自己的缓存目录，不在这里落盘。
pub fn scan_project_cached(
    root: &Path,
    exclude: &[String],
    prev: Option<&BTreeMap<String, CacheEntry>>,
    incremental: bool,
) -> ScanOutput {
    scan_project_cached_with_progress(root, exclude, prev, incremental, &|_, _| {})
}

/// 同 [`scan_project_cached`]，另带进度回调（P8 桌面批·扫描进度）：walk 完成时报
/// `(0, 总文件数)`，解析循环每过一个文件报 `(已过数, 总文件数)`——总文件数 = walk 落进
/// `files` 的全部条目（含不解析的扩展名），「已过」逐条递增不跳号。回调只观察不改结果。
pub fn scan_project_cached_with_progress(
    root: &Path,
    exclude: &[String],
    prev: Option<&BTreeMap<String, CacheEntry>>,
    incremental: bool,
    on_progress: &dyn Fn(usize, usize),
) -> ScanOutput {
    let t0 = Instant::now();

    // ① 遍历 + 剪枝。
    let walked = walk::walk(root, exclude);
    let scan_ms = ms_since(t0);
    let progress_total = walked.files.len();
    on_progress(0, progress_total);
    let mut progress_seen = 0usize;

    // ② 解析层：JS/TS 与 .rs 统一过缓存（其余扩展名只建节点、不解析）。
    // K8 起 .rs 的读盘+解析也计入 parse_ms（此前计在 graph_ms，与契约「parse_ms = 读文件+解析」
    // 的字面不符；graph_ms 回归纯「说明符解析+建图」）。
    let t1 = Instant::now();
    let file_set: BTreeSet<String> = walked.files.keys().cloned().collect();
    let mut js_products: BTreeMap<String, parse::FileImports> = BTreeMap::new();
    let mut rust_parsed: BTreeMap<String, rust::syntax::RustSyntax> = BTreeMap::new();
    let mut cache_files: BTreeMap<String, CacheEntry> = BTreeMap::new();
    let mut cache_stats = CacheStats::default();
    for (rel, abs) in &walked.files {
        progress_seen += 1;
        on_progress(progress_seen, progress_total);
        let ext = rel.rsplit('.').next().unwrap_or("");
        let lang = parse::lang_for_ext(ext);
        let is_rs = lang.is_none() && ext == "rs";
        if lang.is_none() && !is_rs {
            continue;
        }
        let fp = cache::fingerprint(abs);
        let old = if incremental { prev.and_then(|p| p.get(rel)) } else { None };
        // 缓存产物的种类必须与当前扩展名一致（同路径换了后缀家族的极端情形不误用）。
        let old = old.filter(|e| if is_rs { e.rs.is_some() } else { e.js.is_some() });
        // 快速路径：mtime+size 未变 → 复用产物，不读盘。
        if let (Some(e), Some((mtime_ms, size))) = (old, fp) {
            if e.mtime_ms == mtime_ms && e.size == size {
                put_product(rel, e, &mut js_products, &mut rust_parsed);
                cache_files.insert(rel.clone(), e.clone());
                cache_stats.reused += 1;
                continue;
            }
        }
        // 慢路径：读盘算 hash；内容未变（touch）仍复用产物，只刷新指纹。
        let Ok(bytes) = std::fs::read(abs) else {
            // 读不出：降级为无边节点（计入 unparsed），不进缓存——下轮重试。
            if is_rs {
                rust_parsed.insert(rel.clone(), rust::syntax::RustSyntax::default());
            } else {
                js_products.insert(rel.clone(), parse::FileImports { specs: Vec::new(), ok: false });
            }
            cache_stats.parsed += 1;
            continue;
        };
        let hash = cache::to_hex(cache::fnv1a64(&bytes));
        if let (Some(e), Some((mtime_ms, size))) = (old, fp) {
            if e.hash == hash {
                let mut e = e.clone();
                e.mtime_ms = mtime_ms;
                e.size = size;
                put_product(rel, &e, &mut js_products, &mut rust_parsed);
                cache_files.insert(rel.clone(), e);
                cache_stats.rehashed += 1;
                continue;
            }
        }
        cache_stats.parsed += 1;
        let (js, rs) = match lang {
            Some(l) => (Some(parse::parse_bytes(&bytes, l)), None),
            None => (None, Some(rust::syntax::parse_bytes(&bytes))),
        };
        // 指纹不可得（metadata 失败）：产物照用，但不进缓存。
        if let Some((mtime_ms, size)) = fp {
            cache_files.insert(
                rel.clone(),
                CacheEntry { mtime_ms, size, hash, js: js.clone(), rs: rs.clone() },
            );
        }
        if let Some(j) = js {
            js_products.insert(rel.clone(), j);
        }
        if let Some(r) = rs {
            rust_parsed.insert(rel.clone(), r);
        }
    }
    let parsed: Vec<(&String, &parse::FileImports)> = js_products.iter().collect();
    let unparsed = parsed.iter().filter(|(_, i)| !i.ok).count();
    let parse_ms = ms_since(t1);

    // ③ 说明符解析 + 注入补边 + Rust 方言（K5）+ 组装。
    let t2 = Instant::now();
    let mut modules = BTreeSet::new();
    let mut edge_set: BTreeSet<(String, EdgeTarget, ScanEdgeKind, Option<String>)> = BTreeSet::new();
    let mut unresolved = 0usize;
    for (rel, imports) in &parsed {
        for spec in &imports.specs {
            match resolve::resolve_relative(spec, rel, &file_set) {
                resolve::Resolved::File(to) => {
                    edge_set.insert(((*rel).clone(), EdgeTarget::File(to), ScanEdgeKind::Import, None));
                }
                resolve::Resolved::Module(m) => {
                    modules.insert(m.clone());
                    edge_set.insert(((*rel).clone(), EdgeTarget::Module(m), ScanEdgeKind::Import, None));
                }
                resolve::Resolved::Unresolved(_) => unresolved += 1,
            }
        }
    }
    let inject_info = inject::read_inject(root, &file_set);
    let mut inject_edges = 0usize;
    if let Some(entry) = &inject_info.entry {
        for spec in &inject_info.specs {
            // 注入清单与代码内裸 import 同名时共享同一 module 节点（BTreeSet 去重）。
            modules.insert(spec.clone());
            if edge_set.insert((
                entry.clone(),
                EdgeTarget::Module(spec.clone()),
                ScanEdgeKind::Inject,
                None,
            )) {
                inject_edges += 1;
            }
        }
    }

    // Rust（K5）：Cargo 清单发现 → 每个 crate 一棵 mod 树 → mod 声明边 + 路径边（mod 级）。
    let rs_files: Vec<&String> = file_set.iter().filter(|f| f.ends_with(".rs")).collect();
    let rs_unparsed = rust_parsed.values().filter(|s| !s.ok).count();
    let manifests = rust::modtree::read_manifests(&walked.files);
    let cargo_model = rust::cargo::discover(&manifests, &file_set);
    let trees = rust::modtree::build_crates(&cargo_model, &file_set, &rust_parsed);
    for tree in &trees {
        for e in &tree.edges {
            edge_set.insert((
                e.from.clone(),
                EdgeTarget::File(e.to.clone()),
                ScanEdgeKind::Mod,
                e.cfg.clone(),
            ));
        }
    }
    let resolver = rust::modtree::CrateGraph::new(&cargo_model, &trees);
    let mut local_dep_edges = 0usize;
    let mut external_dep_edges = 0usize;
    for (rel, s) in &rust_parsed {
        if !s.ok {
            continue;
        }
        for (inline, p) in rust::modtree::all_paths(&s.scope) {
            match resolver.resolve_in(p, rel, &inline) {
                rust::modtree::Resolved::File(to) => {
                    // 自环（lib.rs 里的 `crate::X`、内联 tests 的 `super::*`）不是依赖边：丢弃，不计缺边。
                    if to == *rel {
                        continue;
                    }
                    // 跨 crate（本地 path 依赖）的边单列计数。
                    let same_pkg = match (resolver.tree_index_of(rel), resolver.tree_index_of(&to)) {
                        (Some(a), Some(b)) => trees[a].package == trees[b].package,
                        _ => true, // 目标不属于任何树（极端情形）：不算跨 crate
                    };
                    if !same_pkg {
                        local_dep_edges += 1;
                    }
                    edge_set.insert((rel.clone(), EdgeTarget::File(to), ScanEdgeKind::Import, None));
                }
                rust::modtree::Resolved::External(name) => {
                    modules.insert(name.clone());
                    external_dep_edges += 1;
                    edge_set.insert((rel.clone(), EdgeTarget::Module(name), ScanEdgeKind::Import, None));
                }
                rust::modtree::Resolved::Unresolved => unresolved += 1,
            }
        }
    }
    // orphan .rs：不在任何 mod 树（不含各树根——根不经过声明，但属于树）。
    let mut in_tree: BTreeSet<&str> = trees.iter().map(|t| t.root.as_str()).collect();
    for t in &trees {
        for node in t.mods.values() {
            in_tree.insert(node.file.as_str());
        }
    }
    let orphans: Vec<String> = rs_files
        .iter()
        .map(|f| f.as_str())
        .filter(|f| !in_tree.contains(f))
        .map(str::to_string)
        .collect();
    let cfg_windows_mods = trees
        .iter()
        .flat_map(|t| t.mods.values())
        .filter(|n| n.cfg.as_deref().is_some_and(|c| c.contains("windows")))
        .count();
    let rust_scan = rust::modtree::RustScan { trees, orphans: orphans.clone() };

    let edges: Vec<ScanEdge> = edge_set
        .into_iter()
        .map(|(from, to, kind, cfg)| ScanEdge { from, to, kind, cfg })
        .collect();
    let graph_ms = ms_since(t2);
    let mod_edge_count = edges.iter().filter(|e| e.kind == ScanEdgeKind::Mod).count();
    let import_edges = edges.len() - inject_edges - mod_edge_count;
    let dirs: Vec<String> = walked.dirs.into_iter().collect();
    let modules: Vec<String> = modules.into_iter().collect();

    let result = ScanResult {
        files: walked.files.keys().cloned().collect(),
        dirs: dirs.clone(),
        modules: modules.clone(),
        edges,
        rust: rust_scan,
        stats: ScanStats {
            files: file_set.len(),
            dirs: dirs.len(),
            modules: modules.len(),
            parsed: parsed.len(),
            unparsed,
            unresolved,
            import_edges,
            inject_edges,
            pruned_default: walked.pruned_default,
            pruned_exclude: walked.pruned_exclude,
            mod_edges: mod_edge_count,
            rs_parsed: rust_parsed.len() - rs_unparsed,
            rs_unparsed,
            rs_files: rs_files.len(),
            crates: cargo_model.targets.len(),
            orphan_rs: orphans.len(),
            cfg_windows_mods,
            local_dep_edges,
            external_dep_edges,
        },
        timings: ScanTimings {
            scan_ms,
            parse_ms,
            graph_ms,
            total_ms: ms_since(t0),
        },
    };
    ScanOutput { result, cache_files, cache_stats }
}

/// 把缓存条目里的产物放进组装层的数据源。
fn put_product(
    rel: &str,
    entry: &CacheEntry,
    js_products: &mut BTreeMap<String, parse::FileImports>,
    rust_parsed: &mut BTreeMap<String, rust::syntax::RustSyntax>,
) {
    if let Some(j) = &entry.js {
        js_products.insert(rel.to_string(), j.clone());
    }
    if let Some(r) = &entry.rs {
        rust_parsed.insert(rel.to_string(), r.clone());
    }
}

fn ms_since(t: Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 1000.0 * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// P8 桌面批·扫描进度：回调首报 (0,total)、seen 逐条单调不跳号、末报 seen==total。
    #[test]
    fn progress回调逐条单调且收尾齐平() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for rel in ["a.ts", "b.ts", "c.mjs", "README.md"] {
            let p = root.join(rel);
            fs::write(p, "export const x = 1;\n").unwrap();
        }
        let calls: std::sync::Mutex<Vec<(usize, usize)>> = std::sync::Mutex::new(Vec::new());
        let out = scan_project_cached_with_progress(root, &[], None, false, &|seen, total| {
            calls.lock().unwrap().push((seen, total));
        });
        let calls = calls.into_inner().unwrap();
        assert_eq!(calls.first(), Some(&(0, 4)), "首报必须是 (0, 总数)：{calls:?}");
        assert!(calls.windows(2).all(|w| w[1].0 >= w[0].0 && w[1].1 == w[0].1), "seen 单调不减、total 恒定：{calls:?}");
        assert_eq!(calls.last().map(|(s, t)| (*s, *t)), Some((4, 4)), "末报必须齐平：{calls:?}");
        assert_eq!(out.result.files.len(), 4, "总数 = walk 落进 files 的条目数");
    }

    /// 四方言 + 动态 import + inject + 剪枝的整仓夹具（PLAN §7：方言夹具）。
    fn dialect_project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let files: &[(&str, &str)] = &[
            // whale-scout 方言：.mjs 显式后缀 ESM + __ModuleLoader__ 自注册 client。
            (
                "package.json",
                r#"{"name":"fixture","exports":{".":"./index.js","./client":"./client.js"},
                    "dsh":{"client":{"inject":["@deepseek-ai/dsh-client-connection","host-thing"]}}}"#,
            ),
            (
                "index.js",
                "import { state } from './lib/state.mjs';\nconst late = () => import('./lib/late.mjs');\n",
            ),
            ("client.js", "window.__ModuleLoader__.load({ id:'f', factory:(require)=>{ const R = require('react') } });"),
            ("lib/state.mjs", "import { sources } from './sources.mjs';\nexport const state = 1;\n"),
            ("lib/sources.mjs", "export const sources = [];\n"),
            ("lib/late.mjs", "export const late = 2;\n"),
            // hippo src 方言：NodeNext `.js` 后缀映射回 `.ts`。
            ("src/main.ts", "import { b } from './b.js';\nimport { c } from './c.js';\nexport const m = 1;\n"),
            ("src/b.ts", "export const b = 1;\n"),
            ("src/c.ts", "export const c = 2;\n"),
            // hippo web/src 方言：无后缀 vite 风格 + 目录 index + 外部包。
            ("web/src/main.tsx", "import Row from './ui/Row';\nimport { api } from './api';\nimport { lib } from './lib';\n"),
            ("web/src/ui/Row.tsx", "import { useState } from 'react';\nexport const Row = 1;\n"),
            ("web/src/api.ts", "export const api = 1;\n"),
            ("web/src/lib/index.ts", "export const lib = 1;\n"),
            // anyfind 方言：显式 .ts 后缀。
            ("apps/plug/client.ts", "import { hit } from './core.ts';\n"),
            ("apps/plug/core.ts", "export type Hit = 1;\n"),
            // 资产文件：入图、无边、不计 unparsed。
            ("assets/logo.svg", "<svg/>"),
            // 解析失败降级：非 UTF-8 的 .js。
            ("broken/blob.js", "\u{feff}ok"),
        ];
        for (rel, content) in files {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, content).unwrap();
        }
        // 非法 UTF-8 的 JS：解析降级（unparsed）。
        fs::write(root.join("broken/blob.js"), [0xFF, 0xFE, b'x']).unwrap();
        // 该剪的：默认清单 + 按仓 exclude（.zcode/ 为 M2 候选池 #3 增补的 ZCode 工作流产物）。
        for rel in ["node_modules/react/index.js", "out/report.html", ".tmp-foo/c.json", ".zcode/workflow-runs/dwfrun-1.mjs", "gen/g.js"] {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"x").unwrap();
        }
        dir
    }

    #[test]
    fn full_project_scan_dialects_dynamic_import_and_inject() {
        let dir = dialect_project();
        let result = scan_project(dir.path(), &["gen/".to_string()]);

        // 文件集合：方言文件 + 资产全入图；默认清单与 exclude 目录零入图。
        let expect_files = [
            "apps/plug/client.ts",
            "apps/plug/core.ts",
            "assets/logo.svg",
            "broken/blob.js",
            "client.js",
            "index.js",
            "lib/late.mjs",
            "lib/sources.mjs",
            "lib/state.mjs",
            "package.json",
            "src/b.ts",
            "src/c.ts",
            "src/main.ts",
            "web/src/api.ts",
            "web/src/lib/index.ts",
            "web/src/main.tsx",
            "web/src/ui/Row.tsx",
        ];
        assert_eq!(result.files, expect_files, "{:?}", result.files);
        assert_eq!(result.stats.files, expect_files.len());
        assert_eq!(result.stats.pruned_default, 4, "node_modules/out/.tmp-foo/.zcode");
        assert_eq!(result.stats.pruned_exclude, 1, "gen/");

        // 边（去重）：四方言的静态 import + 动态 import + require + 注入补边。
        let find = |from: &str, to: &EdgeTarget, kind: ScanEdgeKind| {
            result.edges.iter().any(|e| {
                e.from == from
                    && &e.to == to
                    && e.kind == kind
            })
        };
        // K5：夹具无 .rs，Rust 细分计数应为零。
        assert_eq!(result.stats.rs_files, 0);
        assert_eq!(result.stats.mod_edges, 0);
        assert_eq!(result.stats.crates, 0);
        // whale-scout 方言 + 动态 import。
        assert!(find("index.js", &EdgeTarget::File("lib/state.mjs".into()), ScanEdgeKind::Import));
        assert!(find("index.js", &EdgeTarget::File("lib/late.mjs".into()), ScanEdgeKind::Import));
        assert!(find("lib/state.mjs", &EdgeTarget::File("lib/sources.mjs".into()), ScanEdgeKind::Import));
        // NodeNext：.js 写法命中 .ts 实文件。
        assert!(find("src/main.ts", &EdgeTarget::File("src/b.ts".into()), ScanEdgeKind::Import));
        assert!(find("src/main.ts", &EdgeTarget::File("src/c.ts".into()), ScanEdgeKind::Import));
        // vite 无后缀：组件 + 目录 index。
        assert!(find("web/src/main.tsx", &EdgeTarget::File("web/src/ui/Row.tsx".into()), ScanEdgeKind::Import));
        assert!(find("web/src/main.tsx", &EdgeTarget::File("web/src/api.ts".into()), ScanEdgeKind::Import));
        assert!(find("web/src/main.tsx", &EdgeTarget::File("web/src/lib/index.ts".into()), ScanEdgeKind::Import));
        // anyfind 显式 .ts。
        assert!(find("apps/plug/client.ts", &EdgeTarget::File("apps/plug/core.ts".into()), ScanEdgeKind::Import));
        // __ModuleLoader__ 脚本内的 require 与宿主注入补边。
        assert!(find("client.js", &EdgeTarget::Module("react".into()), ScanEdgeKind::Import));
        assert!(find("client.js", &EdgeTarget::Module("@deepseek-ai/dsh-client-connection".into()), ScanEdgeKind::Inject));
        assert!(find("client.js", &EdgeTarget::Module("host-thing".into()), ScanEdgeKind::Inject));
        assert_eq!(result.stats.inject_edges, 2);

        // 外部模块去重集合（react + 两个注入）。
        assert_eq!(
            result.modules,
            vec!["@deepseek-ai/dsh-client-connection", "host-thing", "react"]
        );

        // 解析失败降级：非 UTF-8 文件仍在图（无边节点）、计入 unparsed。
        assert!(result.files.contains(&"broken/blob.js".to_string()));
        assert_eq!(result.stats.unparsed, 1);
        assert_eq!(result.stats.unresolved, 0, "夹具全部相对说明符应命中");
        // 解析范围：14 个可解析源文件 + 1 个非 UTF-8 降级文件。
        assert_eq!(result.stats.parsed, 15);

        // 目录节点。
        assert_eq!(
            result.dirs,
            vec![
                "apps", "apps/plug", "assets", "broken", "lib",
                "src", "web", "web/src", "web/src/lib", "web/src/ui",
            ]
        );
        assert_eq!(result.stats.dirs, 10);
    }

    #[test]
    fn timings_are_reported() {
        let dir = dialect_project();
        let result = scan_project(dir.path(), &[]);
        let t = result.timings;
        assert!(t.scan_ms >= 0.0 && t.parse_ms >= 0.0 && t.graph_ms >= 0.0);
        assert!(t.total_ms >= t.scan_ms + t.parse_ms + t.graph_ms - 0.01);
    }

    /// Rust 整仓夹具（K5）：core 工作区 + workspace 外独立 crate（anyfind src-tauri 形态）。
    fn rust_project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let files: &[(&str, &str)] = &[
            // core 工作区（anyfind core/ 形态）：成员包 a（lib + bin + 集成测试）+ binonly。
            ("core/Cargo.toml", "[workspace]\nmembers = [\"a\", \"binonly\"]\n"),
            ("core/a/Cargo.toml", concat!(
                "[package]\nname = \"a\"\nedition = \"2021\"\n[[bin]]\nname = \"acli\"\npath = \"src/bin/acli.rs\"\n",
                "[dependencies]\nwalkdir = \"2\"\n[target.'cfg(windows)'.dependencies]\nwindows-sys = \"0.61\"\n",
            )),
            ("core/a/src/lib.rs",
             "pub mod adapters;\n#[cfg(windows)]\npub mod mft;\n#[cfg(not(windows))]\nmod unixonly;\npub mod util;\n"),
            ("core/a/src/adapters/mod.rs",
             "pub mod claude;\npub mod dsh;\nuse crate::message::Parsed;\nfn t() { crate::util::helper(); }\n"),
            ("core/a/src/adapters/claude.rs", "use crate::message::*;\nuse super::dsh::parse;\nuse crate::adapters;\n"),
            ("core/a/src/adapters/dsh.rs", "use super::claude::discover;\nuse self::items::Item;\nuse walkdir::WalkDir;\npub mod items;\n"),
            ("core/a/src/adapters/dsh/items.rs", "pub struct Item;\n"),
            ("core/a/src/mft.rs", "#![cfg(windows)]\nuse windows::Win32::Storage::FileSystem::CreateFileW;\n"),
            ("core/a/src/unixonly.rs", "pub fn never() {}\n"),
            ("core/a/src/util.rs", "pub fn helper() {}\n#[cfg(test)]\nmod tests { use super::*; }\n"),
            ("core/a/src/bin/acli.rs", "use a::adapters::claude::discover;\nfn main() {}\n"),
            ("core/a/tests/it.rs", "use a::mft::Entry;\n#[test] fn t() {}\n"),
            ("core/binonly/Cargo.toml", "[package]\nname = \"binonly\"\nedition = \"2021\"\n"),
            ("core/binonly/src/main.rs", "fn main() {}\n"),
            // workspace 外独立 crate（anyfind apps/desktop/src-tauri 形态）：lib 改名 + bin + build.rs。
            ("app/Cargo.toml", concat!(
                "[package]\nname = \"app-desktop\"\nedition = \"2021\"\n[lib]\nname = \"app_desktop_lib\"\n",
                "[dependencies]\na = { path = \"../core/a\" }\nserde = \"1\"\n[target.'cfg(windows)'.dependencies]\nwindows-sys = \"0.61\"\n",
            )),
            ("app/src/lib.rs", "pub fn run() {}\npub mod storage;\nuse serde::Serialize;\n"),
            ("app/src/storage.rs", "use crate::run;\nuse a::util::helper;\nfn f() { app_desktop_lib::run(); helper(); }\n"),
            ("app/src/main.rs", "fn main() { app_desktop_lib::run(); }\n#[cfg(windows)]\nfn k() { use windows_sys::Win32::Foundation::CloseHandle; }\n"),
            ("app/build.rs", "fn main() {}\n"),
            ("app/orphan.rs", "pub fn orphan() {}\n"),
        ];
        for (rel, content) in files {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, content).unwrap();
        }
        // 非 UTF-8 的 .rs：解析降级（rs_unparsed）。
        fs::write(root.join("core/a/src/broken.rs"), [0xFF, 0xFE, b'm']).unwrap();
        dir
    }

    #[test]
    fn full_project_scan_rust_mod_tree_and_use_edges() {
        let dir = rust_project();
        let result = scan_project(dir.path(), &[]);

        // 夹具 .rs：17 个（含 broken 与 unixonly）全入图。
        let rs: Vec<&String> = result.files.iter().filter(|f| f.ends_with(".rs")).collect();
        assert_eq!(rs.len(), 17, "{rs:?}");
        assert_eq!(result.stats.rs_files, 17);
        assert_eq!(result.stats.rs_parsed, 16);
        assert_eq!(result.stats.rs_unparsed, 1);
        // cfg(not(windows)) 的外部模块 unixonly：文件入图但不进 mod 树 → 不出 mod 边。
        assert!(!result
            .edges
            .iter()
            .any(|e| matches!(&e.to, EdgeTarget::File(f) if f == "core/a/src/unixonly.rs")));

        // mod 边（cfg 随边）：lib.rs → adapters/mod.rs → claude.rs / dsh.rs → items.rs。
        let has_edge = |from: &str, to: &str, kind: ScanEdgeKind| {
            result
                .edges
                .iter()
                .any(|e| e.from == from && e.to == EdgeTarget::File(to.into()) && e.kind == kind)
        };
        assert!(has_edge("core/a/src/lib.rs", "core/a/src/adapters/mod.rs", ScanEdgeKind::Mod));
        assert!(has_edge("core/a/src/adapters/mod.rs", "core/a/src/adapters/claude.rs", ScanEdgeKind::Mod));
        assert!(has_edge("core/a/src/adapters/mod.rs", "core/a/src/adapters/dsh.rs", ScanEdgeKind::Mod));
        assert!(has_edge("core/a/src/adapters/dsh.rs", "core/a/src/adapters/dsh/items.rs", ScanEdgeKind::Mod));
        let mft_edge = result
            .edges
            .iter()
            .find(|e| e.from == "core/a/src/lib.rs" && e.to == EdgeTarget::File("core/a/src/mft.rs".into()))
            .expect("lib.rs → mft.rs mod 边");
        assert_eq!(mft_edge.kind, ScanEdgeKind::Mod);
        assert_eq!(mft_edge.cfg.as_deref(), Some("windows"));
        assert!(has_edge("app/src/lib.rs", "app/src/storage.rs", ScanEdgeKind::Mod));
        // crates：a(lib+bin+test)、binonly(bin)、app(lib+build+bin)。
        assert_eq!(
            result.stats.crates, 7,
            "{:?}",
            result.rust.trees.iter().map(|t| (&t.name, t.kind)).collect::<Vec<_>>()
        );

        // use / 限定路径边（mod 级）。
        assert!(has_edge("core/a/src/adapters/mod.rs", "core/a/src/util.rs", ScanEdgeKind::Import), "crate::util::helper() 剥项段");
        assert!(has_edge("core/a/src/adapters/claude.rs", "core/a/src/adapters/mod.rs", ScanEdgeKind::Import), "use super::dsh::parse");
        assert!(has_edge("core/a/src/adapters/dsh.rs", "core/a/src/adapters/claude.rs", ScanEdgeKind::Import), "use super::claude::discover");
        assert!(has_edge("core/a/src/adapters/dsh.rs", "core/a/src/adapters/dsh/items.rs", ScanEdgeKind::Import), "use self::items::Item");
        assert!(has_edge("core/a/src/adapters/claude.rs", "core/a/src/lib.rs", ScanEdgeKind::Import), "crate::message::* 剥空到 crate 根");
        assert!(has_edge("core/a/src/adapters/claude.rs", "core/a/src/adapters/mod.rs", ScanEdgeKind::Import), "use crate::adapters");
        // 集成测试自引用本包 lib；bin 引用本包 lib 的模块（acli → a 的 lib 树）。
        assert!(has_edge("core/a/tests/it.rs", "core/a/src/mft.rs", ScanEdgeKind::Import));
        assert!(has_edge("core/a/src/bin/acli.rs", "core/a/src/adapters/claude.rs", ScanEdgeKind::Import));
        // workspace 外 crate：bin → 自家 lib 根（anyfind src-tauri main.rs 形态）。
        assert!(has_edge("app/src/main.rs", "app/src/lib.rs", ScanEdgeKind::Import));
        assert!(has_edge("app/src/storage.rs", "app/src/lib.rs", ScanEdgeKind::Import));
        // 跨 crate 本地依赖：app → core/a（path 依赖）落到对方 lib 树的模块。
        assert!(has_edge("app/src/storage.rs", "core/a/src/util.rs", ScanEdgeKind::Import));
        assert!(result.stats.local_dep_edges >= 1, "app 依赖 a 的跨 crate 边");

        // 外部 crate → module 节点（依赖键归一 windows-sys → windows_sys）。
        let mods = &result.modules;
        for expect in ["walkdir", "windows_sys", "serde", "windows"] {
            assert!(mods.contains(&expect.to_string()), "缺 module:{expect}，{mods:?}");
        }
        assert!(result.edges.iter().any(|e| e.from == "core/a/src/mft.rs"
            && e.to == EdgeTarget::Module("windows".into())
            && e.kind == ScanEdgeKind::Import));
        assert!(result.stats.external_dep_edges >= 4);

        // cfg(windows) 模块计数（调研口径：Windows 宿主上存在）。
        assert!(result.stats.cfg_windows_mods >= 1);
        // orphan：app/orphan.rs（非目标文件）+ broken.rs（解析失败）+ unixonly.rs
        // （cfg(not(windows)) 在 Windows 宿主上被排除出 mod 树）。
        assert_eq!(result.stats.orphan_rs, 3, "{:?}", result.rust.orphans);
        assert!(result.rust.orphans.contains(&"app/orphan.rs".to_string()));
        assert!(result.rust.orphans.contains(&"core/a/src/broken.rs".to_string()));
        assert!(result.rust.orphans.contains(&"core/a/src/unixonly.rs".to_string()));
        // 内联 tests 模块的 super:: 从内联模块起算：util.rs 不得出现指向 lib.rs 的伪边。
        assert!(!has_edge("core/a/src/util.rs", "core/a/src/lib.rs", ScanEdgeKind::Import));
        // Rust 自环边（文件指向自身）一律丢弃。
        assert!(
            !result.edges.iter().any(|e| e.to == EdgeTarget::File(e.from.clone())),
            "不应有自环边"
        );
        // Rust 路径全解析：夹具内无 unresolved（crate 相对最差落 crate 根）。
        assert_eq!(result.stats.unresolved, 0, "Rust 夹具不应有缺边");
    }

    #[test]
    fn rust_scan_only_reads_target_repo() {
        // 写仓纪律（验收 6 的前提）：Rust 扫描同样只读——Cargo.toml 与 .rs 只读打开。
        let dir = rust_project();
        let snap = |root: &std::path::Path| -> BTreeMap<String, Vec<u8>> {
            let mut out: BTreeMap<String, Vec<u8>> = BTreeMap::new();
            let mut stack = vec![root.to_path_buf()];
            while let Some(d) = stack.pop() {
                for e in fs::read_dir(&d).unwrap() {
                    let p = e.unwrap().path();
                    if p.is_dir() {
                        stack.push(p);
                    } else {
                        out.insert(p.to_string_lossy().into_owned(), fs::read(&p).unwrap());
                    }
                }
            }
            out
        };
        let before = snap(dir.path());
        let _ = scan_project(dir.path(), &[]);
        assert_eq!(snap(dir.path()), before, "Rust 扫描只读，不得写目标仓");
    }

    #[test]
    fn scan_never_writes_target_repo() {
        use std::collections::BTreeMap;
        let dir = dialect_project();
        let mut before: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut stack = vec![dir.path().to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    stack.push(p);
                } else {
                    before.insert(p.to_string_lossy().into_owned(), fs::read(&p).unwrap());
                }
            }
        }
        let _ = scan_project(dir.path(), &[]);
        let mut after: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut stack = vec![dir.path().to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    stack.push(p);
                } else {
                    after.insert(p.to_string_lossy().into_owned(), fs::read(&p).unwrap());
                }
            }
        }
        assert_eq!(before, after, "扫描只读，不得写目标仓");
    }

    /// 可比较的扫描结果（timings 天然漂移，比较其余全部字段）。
    fn comparable(r: &ScanResult) -> (Vec<String>, Vec<String>, Vec<String>, Vec<ScanEdge>, usize) {
        (r.files.clone(), r.dirs.clone(), r.modules.clone(), r.edges.clone(), r.stats.files)
    }

    #[test]
    fn incremental_matches_full_and_only_reparses_changed_files() {
        let dir = rust_js_mix(); // JS + Rust 混合夹具：两种方言产物都过缓存。
        let root = dir.path();
        // 首轮（full）：全部解析、产出缓存条目（main.rs/util.rs/a.ts/util.ts 共 4 个可解析文件）。
        let first = scan_project_cached(root, &[], None, false);
        assert_eq!(first.cache_stats, CacheStats { reused: 0, rehashed: 0, parsed: 4 });
        assert_eq!(first.cache_files.len(), 4);
        let full_ref = comparable(&first.result);

        // 无变化增量：mtime+size 全命中 → 全部复用，不解析（毫秒级路径）。
        let second = scan_project_cached(root, &[], Some(&first.cache_files), true);
        assert_eq!(second.cache_stats, CacheStats { reused: 4, rehashed: 0, parsed: 0 });
        assert_eq!(comparable(&second.result), full_ref);

        // 单文件增量（K8 收口 K4 的「incremental 等效 full」缺口）：只改 a.ts → 只重解析 a.ts，
        // 图正确反映新边；其余文件复用缓存。
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.join("a.ts"), "import { u } from './util.ts';\nexport const a = 1;\n").unwrap();
        let third = scan_project_cached(root, &[], Some(&second.cache_files), true);
        assert_eq!(third.cache_stats, CacheStats { reused: 3, rehashed: 0, parsed: 1 });
        assert!(
            third
                .result
                .edges
                .iter()
                .any(|e| e.from == "a.ts" && e.to == EdgeTarget::File("util.ts".into()))
        );
        // 缓存条目被刷新（a.ts 的新 hash 与新产物）。
        let a_entry = &third.cache_files["a.ts"];
        assert_eq!(a_entry.js.as_ref().unwrap().specs, vec!["./util.ts".to_string()]);

        // touch 场景：内容不变、mtime 变 → 读盘算 hash 命中，不重解析。
        std::thread::sleep(std::time::Duration::from_millis(20));
        let content = fs::read(root.join("a.ts")).unwrap();
        fs::write(root.join("a.ts"), &content).unwrap();
        let fourth = scan_project_cached(root, &[], Some(&third.cache_files), true);
        assert_eq!(fourth.cache_stats, CacheStats { reused: 3, rehashed: 1, parsed: 0 });
        assert_eq!(comparable(&fourth.result), comparable(&third.result));

        // full 忽略缓存产物（重新解析）但产出等价结果与可用缓存。
        let fifth = scan_project_cached(root, &[], Some(&fourth.cache_files), false);
        assert_eq!(fifth.cache_stats, CacheStats { reused: 0, rehashed: 0, parsed: 4 });
        assert_eq!(comparable(&fifth.result), comparable(&third.result));
    }

    #[test]
    fn incremental_with_garbage_prev_degrades_to_full() {
        // 上一份缓存条目指纹对不上（mtime+hash 都不符，如外部篡改）：增量全部重解析，
        // 结果仍与全量一致。指纹一致而内容 hash 相同的条目会被信任（产物是内容的函数）。
        let dir = dialect_project();
        let exclude = ["gen/".to_string()];
        let full = scan_project_cached(dir.path(), &exclude, None, false);
        let mut poisoned = full.cache_files.clone();
        for e in poisoned.values_mut() {
            e.mtime_ms = 0; // mtime 必 miss
            e.hash = "0".repeat(16); // 内容指纹也对不上 → 不得复用产物
            e.js = Some(parse::FileImports { specs: vec!["./bogus.js".into()], ok: true });
        }
        let inc = scan_project_cached(dir.path(), &exclude, Some(&poisoned), true);
        assert_eq!(inc.cache_stats.parsed, 15, "全部 miss → 全部重解析");
        assert_eq!(comparable(&inc.result), comparable(&full.result));
    }

    /// JS + Rust 混合的最小夹具（增量测试专用；方言细节见 dialect_project/rust_project）。
    fn rust_js_mix() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();
        for (rel, content) in [
            ("Cargo.toml", "[package]\nname = \"m\"\nedition = \"2021\"\n"),
            ("src/main.rs", "mod util;\nfn main() { m::f(); }\n"),
            ("src/util.rs", "pub fn f() {}\n"),
            ("a.ts", "export const a = 1;\n"),
            ("util.ts", "export const u = 2;\n"),
        ] {
            fs::write(root.join(rel), content).unwrap();
        }
        dir
    }
}
