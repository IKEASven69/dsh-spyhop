//! mod 树构建与 Rust 路径解析（K5）。
//!
//! 每个 Cargo 编译目标（一个 crate）独立建一棵 mod 树：根 = 目标根文件，子模块按
//! Rust 参考的文件解析规则落位（目录属主、`#[path]` 优先、非 `mod.rs` 风格的内联子目录）。
//! mod 声明边即依赖边（声明者文件 → 子模块文件），cfg 文本（声明处合取）随边携带。
//!
//! cfg 求值（对 Windows 宿主）决定**外部文件模块是否属于 mod 树**：`#[cfg(not(windows))]`
//! 的 `mod x;` 跳过（不出现在树与边里）；内联 mod 即使 cfg 为假也保留（cfg 假时编译器不去
//! 读外部文件，但内联体就在宿主文件里）。属性宏展开可能改变 cfg，此处不做（K5 边界）。
//!
//! 路径解析（use / 限定路径 / 宏 token 里的 `a::b`，见 `syntax`）：
//! - `crate::…`（宏里 `$crate` 同义）：本目标的树；
//! - `self::…` 当前模块、`super::…` 上跳；
//! - 2018+ 首段标识符 / 前导 `::`：crate 名——本地 path 依赖 → 对方 lib 树，包自己的 lib 名
//!   → 自引用（集成测试 / bin 自动链到本包 lib，Cargo 语义），其余 → 外部 crate 节点；
//! - 2015 首段标识符相对 crate 根。
//! 边到 **mod 级**（调研拍板）：先按完整路径找模块；找不到则剥掉最后一段（类型/函数/常量名）
//! 再找；单段路径剥空 = crate 根文件。解析失败不建边，计入 unresolved（D4：写 evidence 不算崩溃）。

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use super::cargo::{self, CargoModel, DepTarget, Manifest, TargetKind};
use super::syntax::{self, PathRef, Scope};

/// 一个模块节点：mod 树里一个入图的 .rs 文件。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ModNode {
    /// 模块名路径（从 crate 根数起，如 `adapters::claude`；根模块为空）。
    pub path: Vec<String>,
    pub file: String,
    /// 条件编译谓词原文（文件级 `#![cfg]` 与声明处 `#[cfg]` 的合取；恒真为 None）。
    pub cfg: Option<String>,
}

/// mod 声明边：声明者文件 → 子模块文件。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
pub struct ModEdge {
    pub from: String,
    pub to: String,
    /// 声明处合取后的 cfg 原文；同一对文件多条声明合并时取 None（无条件）。
    pub cfg: Option<String>,
}

/// 一个 crate 的 mod 树。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CrateTree {
    pub name: String,
    /// 根文件（POSIX 相对项目根）。
    pub root: String,
    /// 目标种类（bin / test 与 lib 的 `crate::` 同名不同树）。
    pub kind: TargetKind,
    /// 所属包（`CargoModel::packages` 下标）。
    pub package: usize,
    /// 模块路径（`a::b`）→ 节点；根模块（空路径）在树建好后补入。
    pub mods: BTreeMap<Vec<String>, ModNode>,
    /// mod 声明边（有序去重）。
    pub edges: Vec<ModEdge>,
}

/// 读项目内全部 Cargo 清单（入图文件集合里的 `Cargo.toml`）。读不出/不合法的跳过（orphan 由 stats 记）。
pub fn read_manifests(files: &BTreeMap<String, PathBuf>) -> Vec<Manifest> {
    files
        .iter()
        .filter(|(rel, _)| rel.ends_with(cargo::MANIFEST))
        .filter_map(|(rel, abs)| cargo::read_manifest(rel, abs))
        .collect()
}

/// 由 Cargo 模型构建全部目标的 mod 树。`parsed` = 调用方已解析的 .rs 语法结果
/// （键 = POSIX 相对路径；未解析的文件会被跳过成为 orphan）。
pub fn build_crates(
    model: &CargoModel,
    files: &BTreeSet<String>,
    parsed: &BTreeMap<String, syntax::RustSyntax>,
) -> Vec<CrateTree> {
    let file_set: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    model
        .targets
        .iter()
        .map(|t| {
            let mut tree = CrateTree {
                name: t.name.clone(),
                root: t.root.clone(),
                kind: t.kind,
                package: t.package,
                mods: BTreeMap::new(),
                edges: Vec::new(),
            };
            if let Some(s) = parsed.get(&t.root).filter(|s| s.ok) {
                walk_mods(&mut tree, Vec::new(), &t.root, &s.scope, &s.inner_cfg, None, &file_set, &parsed);
            }
            // 根模块节点（空路径）。
            tree.mods.insert(
                Vec::new(),
                ModNode { path: Vec::new(), file: t.root.clone(), cfg: None },
            );
            tree.edges.sort();
            tree.edges.dedup();
            tree
        })
        .collect()
}

/// 递归落位一个作用域声明的全部 mod（含内联模块体）。
fn walk_mods(
    tree: &mut CrateTree,
    prefix: Vec<String>,
    file: &str,
    scope: &Scope,
    file_cfg: &[String],
    owner_cfg: Option<&str>,
    file_set: &BTreeSet<&str>,
    parsed: &BTreeMap<String, syntax::RustSyntax>,
) {
    for decl in &scope.mods {
        let mut cfg = file_cfg.to_vec();
        if let Some(o) = owner_cfg {
            cfg.push(o.to_string());
        }
        cfg.extend(decl.cfg.iter().cloned());
        let cfg_text = (!cfg.is_empty()).then(|| cfg.join(" && "));
        let mut path = prefix.clone();
        path.push(decl.name.clone());
        match &decl.inline {
            Some(inner) => {
                // 内联模块：本体就在宿主文件；cfg 为假也保留（见模块文档）。
                tree.mods.insert(
                    path.clone(),
                    ModNode { path: path.clone(), file: file.to_string(), cfg: cfg_text.clone() },
                );
                if file != tree.root {
                    // 指向内联模块的边：声明者 → 宿主文件（非根时才有意义）。
                    push_edge(tree, file, file, cfg_text.clone());
                }
                walk_mods(tree, path, file, inner, file_cfg, cfg_text.as_deref(), file_set, parsed);
            }
            None => {
                // cfg 对 Windows 宿主为假的外部模块：不入树、不出边。
                if cfg_text.as_deref().is_some_and(|c| !eval_cfg(c)) {
                    continue;
                }
                let Some(target) = resolve_mod_file(file, &decl.name, decl.path_attr.as_deref(), file_set)
                else {
                    continue; // 目标文件不在图（被剪枝 / 不存在）：不出边
                };
                let sub = parsed.get(target.as_str()).filter(|s| s.ok);
                // 节点 cfg = 声明处合取 ∧ 目标文件自身的 #![cfg]（文件级条件属于该文件节点；
                // 与声明处相同谓词不重复记）。
                let mut node_cfg = cfg.clone();
                if let Some(s) = sub {
                    for c in &s.inner_cfg {
                        if !node_cfg.contains(c) {
                            node_cfg.push(c.clone());
                        }
                    }
                }
                let node_cfg = (!node_cfg.is_empty()).then(|| node_cfg.join(" && "));
                tree.mods.insert(
                    path.clone(),
                    ModNode { path: path.clone(), file: target.clone(), cfg: node_cfg.clone() },
                );
                push_edge(tree, file, &target, cfg_text.clone());
                if let Some(s) = sub {
                    let file_cfg = s.inner_cfg.clone();
                    // 子模块的声明条件 = 声明处 cfg（不含目标文件自身 #![cfg]，避免重复合取）。
                    walk_mods(tree, path, &target, &s.scope, &file_cfg, cfg_text.as_deref(), file_set, parsed);
                }
            }
        }
    }
}

fn push_edge(tree: &mut CrateTree, from: &str, to: &str, cfg: Option<String>) {
    if from == to {
        return; // 内联模块指向宿主自身：文件图上无意义
    }
    if let Some(e) = tree.edges.iter_mut().find(|e| e.from == from && e.to == to) {
        e.cfg = None; // 同一对文件多条声明（不同 cfg）：合并为无条件
    } else {
        tree.edges.push(ModEdge { from: from.to_string(), to: to.to_string(), cfg });
    }
}

/// 文件是否「目录属主」：mod.rs / crate 根（lib.rs、main.rs）/ 根目录单文件。
fn is_dir_owner(file: &str) -> bool {
    let stem = file.rsplit('/').next().unwrap_or(file);
    let stem = stem.strip_suffix(".rs").unwrap_or(stem);
    stem == "mod" || stem == "lib" || stem == "main" || !file.contains('/')
}

/// Rust 参考的模块文件解析（只认图内文件）：`#[path]` 优先（相对声明文件所在目录）；
/// 属主文件 → `<dir>/<name>.rs` 或 `<dir>/<name>/mod.rs`；非属主（foo.rs）→ `foo/<name>.rs` 或
/// `foo/<name>/mod.rs`。
fn resolve_mod_file(
    file: &str,
    name: &str,
    path_attr: Option<&str>,
    file_set: &BTreeSet<&str>,
) -> Option<String> {
    let dir = file.rfind('/').map(|i| &file[..i]).unwrap_or("");
    let join = |d: &str, rel: &str| -> Option<String> {
        let rel = rel.replace('\\', "/");
        let mut parts: Vec<&str> = Vec::new();
        for seg in d.split('/').chain(rel.split('/')) {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop()?;
                }
                s => parts.push(s),
            }
        }
        Some(parts.join("/"))
    };
    if let Some(p) = path_attr {
        return join(dir, p).filter(|c| file_set.contains(c.as_str()));
    }
    let stem = file.rsplit('/').next().unwrap_or(file);
    let stem = stem.strip_suffix(".rs").unwrap_or(stem);
    let candidates: Vec<String> = if is_dir_owner(file) {
        vec![format!("{name}.rs"), format!("{name}/mod.rs")]
    } else {
        vec![format!("{stem}/{name}.rs"), format!("{stem}/{name}/mod.rs")]
    };
    candidates
        .into_iter()
        .filter_map(|c| join(dir, &c))
        .find(|c| file_set.contains(c.as_str()))
}

/// 一棵树里某文件的模块路径（最短 = 最外层；crate 根文件返回空）。
fn mod_path_of(tree: &CrateTree, file: &str) -> Option<Vec<String>> {
    if tree.root == file {
        return Some(Vec::new());
    }
    let mut best: Option<&Vec<String>> = None;
    for (path, node) in &tree.mods {
        if node.file == file {
            if best.is_none() || path.len() < best.unwrap().len() {
                best = Some(path);
            }
        }
    }
    best.cloned()
}

/// 路径引用 → 项目内文件或外部 crate 的完整解析器。
pub struct CrateGraph<'a> {
    pub model: &'a CargoModel,
    pub trees: &'a [CrateTree],
    /// lib 树按 crate 名索引（跨 crate 引用的落点）。
    lib_trees: BTreeMap<&'a str, usize>,
    /// 文件 → 含它的树下标（任一即可定位 mod 位置；bin 与 lib 同名树并存时 lib 优先）。
    file_trees: BTreeMap<&'a str, Vec<usize>>,
}

/// 路径解析结果。
#[derive(Debug, Clone, PartialEq)]
pub enum Resolved {
    /// 命中项目内模块文件。
    File(String),
    /// 外部 crate：值为 crate 名（代码里的名字）。
    External(String),
    Unresolved,
}

/// Rust 扫描的附加结果（`ScanResult::rust`，evidence 检视用）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RustScan {
    /// 全部编译目标的 mod 树（cfg 谓词在节点与 mod 边上）。
    pub trees: Vec<CrateTree>,
    /// 不属于任何 mod 树的 .rs（清单缺失/损坏、编译目标未入图、非目标文件）。
    pub orphans: Vec<String>,
}

impl<'a> CrateGraph<'a> {
    pub fn new(model: &'a CargoModel, trees: &'a [CrateTree]) -> Self {
        let mut lib_trees = BTreeMap::new();
        let mut file_trees: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (i, t) in trees.iter().enumerate() {
            if t.kind == TargetKind::Lib {
                lib_trees.insert(t.name.as_str(), i);
            }
            for node in t.mods.values() {
                let list = file_trees.entry(node.file.as_str()).or_default();
                if !list.contains(&i) {
                    list.push(i);
                }
            }
            let root = file_trees.entry(t.root.as_str()).or_default();
            if !root.contains(&i) {
                root.push(i);
            }
        }
        // 文件同时属于 lib 与同名 bin 树时，lib 在前（crate:: 语义更常用）。
        for list in file_trees.values_mut() {
            list.sort_by_key(|i| (trees[*i].kind != TargetKind::Lib, *i));
        }
        Self { model, trees, lib_trees, file_trees }
    }

    /// 文件所属树下标（lib 优先；不属于任何树 → None）。用于「跨 crate」边的判定。
    pub fn tree_index_of(&self, file: &str) -> Option<usize> {
        self.file_trees.get(file).and_then(|l| l.first()).copied()
    }

    /// 解析一条文件顶层的路径引用。`from` = 发起文件。
    pub fn resolve(&self, path: &PathRef, from: &str) -> Resolved {
        self.resolve_in(path, from, &[])
    }

    /// 解析一条路径引用：`inline` = 路径所在的内联模块链（相对 `from` 的文件模块，见 `all_paths`）。
    pub fn resolve_in(&self, path: &PathRef, from: &str, inline: &[String]) -> Resolved {
        let Some(first) = path.segs.first() else {
            return Resolved::Unresolved;
        };
        // orphan 文件（不在任何 mod 树）：crate 相对与 crate 名引用都无法定位。
        let Some(&tree_idx) = self.file_trees.get(from).and_then(|l| l.first()) else {
            return Resolved::Unresolved;
        };
        let tree = &self.trees[tree_idx];
        let package = &self.model.packages[tree.package];
        // 宏里的 `$crate` 与 `crate` 同义。
        let first = if first == "$crate" { "crate" } else { first.as_str() };

        let mod_path: Vec<String> = match first {
            "crate" => path.segs[1..].to_vec(),
            "self" => {
                let mut p = mod_path_of(tree, from).unwrap_or_default();
                p.extend(inline.iter().cloned());
                p.extend(path.segs[1..].iter().cloned());
                p
            }
            "super" => {
                let Some(mut p) = mod_path_of(tree, from) else {
                    return Resolved::Unresolved;
                };
                p.extend(inline.iter().cloned());
                if p.pop().is_none() {
                    return Resolved::Unresolved; // crate 根之上：非法路径
                }
                for seg in &path.segs[1..] {
                    if seg == "super" {
                        if p.pop().is_none() {
                            return Resolved::Unresolved;
                        }
                    } else {
                        p.push(seg.clone());
                    }
                }
                p
            }
            // 前导 `::`（2018+）：crate 名。
            "" => return self.resolve_by_crate_name(&path.segs[1..], tree),
            _ if !package.edition_2015 => return self.resolve_by_crate_name(&path.segs, tree),
            // 2015：首段相对 crate 根。
            _ => path.segs.clone(),
        };
        self.resolve_mod_path(tree, &mod_path)
    }

    /// 首段是 crate 名（2018+）：本地依赖 / 本包 lib 自引用 → 对方树；否则外部。
    fn resolve_by_crate_name(&self, segs: &[String], tree: &CrateTree) -> Resolved {
        let Some(name) = segs.first() else {
            return Resolved::Unresolved;
        };
        let package = &self.model.packages[tree.package];
        let lib_name = package.lib.map(|i| self.model.targets[i].name.as_str());
        let dep = package.deps.get(name);
        let target_tree = match dep {
            Some(DepTarget::Local(pkg)) => self.model.packages[*pkg]
                .lib
                .and_then(|i| self.lib_trees.get(self.model.targets[i].name.as_str()).copied()),
            // 本包 lib 名自引用（集成测试 / bin 自动链接本包 lib，Cargo 语义）。
            None if Some(name.as_str()) == lib_name => self.lib_trees.get(name.as_str()).copied(),
            _ => None,
        };
        match target_tree {
            Some(i) => self.resolve_mod_path(&self.trees[i], &segs[1..]),
            None if dep.is_some() || Some(name.as_str()) == lib_name => {
                Resolved::External(name.clone()) // 本地依赖无 lib 目标：按外部处理
            }
            None => Resolved::External(name.clone()),
        }
    }

    /// 模块路径 → 文件：从完整路径开始逐段剥掉尾部（类型/函数/常量项名），最长命中优先
    /// （`a::b::Type::method` → `a::b`）；剥空 = crate 根。crate 相对路径最差落在 crate 根，
    /// 不算 unresolved——同 crate 依赖到根模块在 mod 级口径下总是成立的。
    fn resolve_mod_path(&self, tree: &CrateTree, mod_path: &[String]) -> Resolved {
        for len in (0..=mod_path.len()).rev() {
            if len == 0 {
                return Resolved::File(tree.root.clone());
            }
            if let Some(node) = tree.mods.get(&mod_path[..len]) {
                return Resolved::File(node.file.clone());
            }
        }
        unreachable!()
    }
}

/// 极小 cfg 求值（Windows 宿主）：`windows` / `unix` / `test`（恒假，扫描生产代码）/
/// `feature("…")`（恒假，无 feature 集）与 `all` / `any` / `not` 嵌套；未知谓词保守假。
pub fn eval_cfg(cfg: &str) -> bool {
    let tokens = tokenize_cfg(cfg);
    eval_tokens(&tokens)
}

fn tokenize_cfg(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '(' | ')' | ',' => {
                if !cur.trim().is_empty() {
                    out.push(cur.trim().to_string());
                }
                cur.clear();
                out.push(c.to_string());
            }
            '"' => {
                cur.push('"');
                for c2 in chars.by_ref() {
                    cur.push(c2);
                    if c2 == '"' {
                        break;
                    }
                }
            }
            c if c.is_whitespace() => {
                if !cur.trim().is_empty() {
                    out.push(cur.trim().to_string());
                }
                cur.clear();
            }
            _ => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn eval_tokens(tokens: &[String]) -> bool {
    // <head> <args…>：args 只到与本 head 匹配的闭括号。
    let Some((head, rest)) = tokens.split_first() else {
        return false;
    };
    let (args, _) = split_args(rest);
    match head.as_str() {
        "all" => args.iter().all(|a| eval_tokens(a)),
        "any" => args.iter().any(|a| eval_tokens(a)),
        "not" => args.len() == 1 && !eval_tokens(&args[0]),
        "windows" => cfg!(windows) && args.is_empty(),
        "unix" => cfg!(unix) && args.is_empty(),
        "test" => false,
        "debug_assertions" => false,
        _ => false, // feature("x") / target_os = "…" / 未知谓词：保守假
    }
}

/// 把 token 流按顶层逗号切成若干参数组（忽略首层括号本身）。
fn split_args(tokens: &[String]) -> (Vec<Vec<String>>, usize) {
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut cur: Vec<String> = Vec::new();
    let mut depth = 0usize;
    let mut consumed = 0usize;
    for (i, t) in tokens.iter().enumerate() {
        match t.as_str() {
            "(" => {
                depth += 1;
                if depth == 1 {
                    consumed = i + 1;
                    continue; // 参数列表的开括号
                }
                cur.push(t.clone());
            }
            ")" => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                    }
                    consumed = i + 1;
                    return (out, consumed); // 只取第一组参数
                }
                cur.push(t.clone());
            }
            _ if depth >= 1 => {
                if t == "," && depth == 1 {
                    if !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(t.clone());
                }
            }
            _ => break, // head 后面不是括号：不是参数
        }
    }
    (out, consumed)
}

/// 一个文件的全部路径引用（含内联模块作用域；use 与限定路径都在内），附所在内联模块链
/// （相对文件模块，文件顶层为空）——`self::` / `super::` 必须从路径真正所在的模块起算：
/// `mod tests { use super::*; }` 里的 `super` 是文件模块本身，不是文件模块的父模块。
pub fn all_paths(scope: &Scope) -> Vec<(Vec<String>, &PathRef)> {
    let mut out = Vec::new();
    collect_all(scope, &mut Vec::new(), &mut out);
    out
}

fn collect_all<'s>(scope: &'s Scope, prefix: &mut Vec<String>, out: &mut Vec<(Vec<String>, &'s PathRef)>) {
    for p in &scope.paths {
        out.push((prefix.clone(), p));
    }
    for m in &scope.mods {
        if let Some(inner) = &m.inline {
            prefix.push(m.name.clone());
            collect_all(inner, prefix, out);
            prefix.pop();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::super::cargo::discover;
    use super::*;

    fn write(root: &Path, rel: &str, content: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content).unwrap();
    }

    /// 夹具：core 工作区（包 a：lib + cfg(windows) 模块 + 嵌套 + 集成测试；包 b：bin 引 a）
    /// + workspace 外独立 crate app（lib+bin+build）。
    fn project(root: &Path) {
        write(root, "core/Cargo.toml", "[workspace]\nmembers = [\"a\", \"b\"]\n");
        write(
            root,
            "core/a/Cargo.toml",
            "[package]\nname = \"a\"\nedition = \"2021\"\n[[test]]\nname = \"it\"\n",
        );
        write(root, "core/a/src/lib.rs", "pub mod mft;\npub mod deep;\n#[cfg(not(windows))]\nmod unixonly;\nmod inline;\n");
        write(root, "core/a/src/mft.rs", "#![cfg(windows)]\npub fn f() {}\n");
        write(root, "core/a/src/unixonly.rs", "pub fn never() {}\n");
        write(root, "core/a/src/deep/mod.rs", "pub mod leaf;\n");
        write(root, "core/a/src/deep/leaf.rs", "pub fn g() {}\n");
        write(root, "core/a/src/inline.rs", "pub mod sub;\npub fn h() {}\n");
        write(root, "core/a/src/inline/sub.rs", "pub fn i() {}\n");
        write(root, "core/a/tests/it.rs", "use a::mft;\n");
        write(
            root,
            "core/b/Cargo.toml",
            "[package]\nname = \"b\"\nedition = \"2021\"\n[dependencies]\na = { path = \"../a\" }\nserde = \"1\"\n",
        );
        write(root, "core/b/src/main.rs", "fn main() {}\n");
        write(root, "core/b/src/helper.rs", "pub fn h() {}\n");
        write(root, "app/Cargo.toml", "[package]\nname = \"app\"\nedition = \"2021\"\n");
        write(root, "app/src/lib.rs", "pub fn libf() {}\n");
        write(root, "app/src/main.rs", "fn main() {}\n");
        write(root, "app/build.rs", "fn main() {}\n");
    }

    struct Fixture {
        model: CargoModel,
        trees: Vec<CrateTree>,
    }

    fn build(root: &Path) -> Fixture {
        // 从临时目录真实读文件（build_crates 只读，不写）。
        let mut files: BTreeMap<String, PathBuf> = BTreeMap::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    stack.push(p);
                } else {
                    files.insert(
                        p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"),
                        p,
                    );
                }
            }
        }
        let manifests = read_manifests(&files);
        let model = discover(&manifests, &files.keys().cloned().collect());
        let parsed: BTreeMap<String, super::syntax::RustSyntax> = files
            .iter()
            .filter(|(rel, _)| rel.ends_with(".rs"))
            .map(|(rel, abs)| (rel.clone(), super::syntax::parse_file(abs)))
            .collect();
        let trees = build_crates(&model, &files.keys().cloned().collect(), &parsed);
        Fixture { model, trees }
    }

    #[test]
    fn cfg_eval_on_windows_host() {
        assert!(eval_cfg("windows"));
        assert!(eval_cfg("any(unix, windows)"));
        assert!(eval_cfg("not(unix)"));
        assert!(!eval_cfg("not(windows)"));
        assert!(!eval_cfg("all(windows, unix)"));
        assert!(eval_cfg("all(windows, not(feature(\"usn\")))"));
        assert!(!eval_cfg("test"));
        assert!(eval_cfg("all(windows, any(unix, windows), not(unix))"));
        assert!(!eval_cfg("all(windows, any(unix, test), not(unix))"), "any(unix,test) 在 Windows 为假");
        assert!(!eval_cfg("target_os = \"linux\""), "未知形式保守假");
        assert!(!eval_cfg("not(windows), unix"), "head 只吃第一组参数");
    }

    #[test]
    fn mod_tree_layout_and_edges() {
        let dir = tempfile::tempdir().unwrap();
        project(dir.path());
        let f = build(dir.path());
        let a_lib = f.trees.iter().find(|t| t.name == "a" && t.kind == TargetKind::Lib).unwrap();
        fn node<'a>(t: &'a CrateTree, p: &str) -> &'a ModNode {
            let key: Vec<String> = if p.is_empty() {
                Vec::new()
            } else {
                p.split("::").map(String::from).collect()
            };
            t.mods.get(&key).unwrap()
        }
        assert_eq!(node(a_lib, "").file, "core/a/src/lib.rs");
        assert_eq!(node(a_lib, "mft").file, "core/a/src/mft.rs");
        assert_eq!(node(a_lib, "mft").cfg.as_deref(), Some("windows"), "文件级 #![cfg(windows)] 记进节点");
        assert_eq!(node(a_lib, "deep").file, "core/a/src/deep/mod.rs");
        assert_eq!(node(a_lib, "deep::leaf").file, "core/a/src/deep/leaf.rs");
        assert_eq!(node(a_lib, "inline::sub").file, "core/a/src/inline/sub.rs", "非属主文件的子目录规则");
        assert!(a_lib.mods.get(&vec!["unixonly".to_string()]).is_none(), "cfg(not(windows)) 外部模块不入树");
        // 边：lib.rs → mft.rs（cfg windows）、lib.rs → deep/mod.rs、deep/mod.rs → leaf.rs、
        // lib.rs → inline.rs、inline.rs → inline/sub.rs。
        let has = |from: &str, to: &str| a_lib.edges.iter().any(|e| e.from == from && e.to == to);
        assert!(has("core/a/src/lib.rs", "core/a/src/mft.rs"));
        // mft 的 windows 是文件级 #![cfg]：记在节点上，lib.rs 的声明边本身无条件。
        assert!(a_lib
            .edges
            .iter()
            .find(|e| e.from == "core/a/src/lib.rs" && e.to == "core/a/src/mft.rs")
            .unwrap()
            .cfg
            .is_none());
        assert!(has("core/a/src/lib.rs", "core/a/src/deep/mod.rs"));
        assert!(has("core/a/src/deep/mod.rs", "core/a/src/deep/leaf.rs"));
        assert!(has("core/a/src/lib.rs", "core/a/src/inline.rs"));
        assert!(has("core/a/src/inline.rs", "core/a/src/inline/sub.rs"));
        assert!(!has("core/a/src/lib.rs", "core/a/src/unixonly.rs"), "cfg 假的外部模块不出边");
        // 集成测试 / 独立 crate（workspace 外）/ build 脚本各成一棵树。
        assert!(f.trees.iter().any(|t| t.name == "it" && t.root == "core/a/tests/it.rs"));
        assert!(f.trees.iter().any(|t| t.name == "app" && t.root == "app/src/lib.rs"));
        assert!(f.trees.iter().any(|t| t.name == "app" && t.root == "app/src/main.rs"));
        assert!(f.trees.iter().any(|t| t.name == "build_script_build" && t.root == "app/build.rs"));
        assert!(f.trees.iter().any(|t| t.name == "b" && t.root == "core/b/src/main.rs"));
    }

    #[test]
    fn resolve_paths_all_kinds() {
        let dir = tempfile::tempdir().unwrap();
        project(dir.path());
        // 在各文件里补路径引用，再解析。
        write(dir.path(), "core/a/src/lib.rs", "pub mod mft;\npub mod deep;\nmod inline;\n#[cfg(not(windows))]\nmod unixonly;\n");
        write(dir.path(), "core/a/src/deep/mod.rs", "pub mod leaf;\npub fn helper() {}\n");
        write(dir.path(), "core/a/src/deep/leaf.rs", "use crate::mft::Entry;\nuse super::helper;\nuse super::leaf::green;\nuse self::x::Y;\nfn f() { crate::inline::h(); anyfind_missing::q(); }\n");
        write(dir.path(), "core/b/src/main.rs", "use a::mft::Entry;\nfn main() { app_missing::z(); a::deep::helper(); }\n");
        write(dir.path(), "core/b/src/helper.rs", "pub fn h() {}\n");
        write(dir.path(), "core/a/tests/it.rs", "use a::deep;\n#[test] fn t() { a::mft::Entry::default(); }\n");
        write(dir.path(), "app/src/main.rs", "fn main() { app::libf(); }\n");
        write(dir.path(), "app/orphan.rs", "use crate::whatever::X;\nuse serde::Serialize;\n");
        let f = build(dir.path());
        let g = CrateGraph::new(&f.model, &f.trees);

        // leaf.rs 里的四类 crate 相对路径。
        let pr = |src: &str| {
            let s = super::super::syntax::parse_source(src);
            s.scope.paths.into_iter().next().unwrap()
        };
        let from_leaf = "core/a/src/deep/leaf.rs";
        assert_eq!(g.resolve(&pr("use crate::mft::Entry;"), from_leaf), Resolved::File("core/a/src/mft.rs".into()), "crate:: + 项段剥离");
        assert_eq!(g.resolve(&pr("use super::helper;"), from_leaf), Resolved::File("core/a/src/deep/mod.rs".into()), "super:: 同目录模块");
        assert_eq!(g.resolve(&pr("use super::leaf::green;"), from_leaf), Resolved::File("core/a/src/deep/leaf.rs".into()), "super::leaf 剥项段回到自身");
        // 迭代剥项段：self::x::Y 的 x 不存在 → 剥到自身模块（边 from==to，无意义但不误指别处）。
        assert_eq!(g.resolve(&pr("use self::x::Y;"), from_leaf), Resolved::File("core/a/src/deep/leaf.rs".into()));
        assert_eq!(g.resolve(&pr("fn f() { crate::inline::h(); }"), from_leaf), Resolved::File("core/a/src/inline.rs".into()), "限定路径 + 剥项段");
        assert_eq!(g.resolve(&pr("fn f() { anyfind_missing::q(); }"), from_leaf), Resolved::External("anyfind_missing".into()), "未知 crate 名 → 外部");
        assert_eq!(g.resolve(&pr("use serde::Serialize;"), from_leaf), Resolved::External("serde".into()), "依赖表里的外部 crate");
        assert_eq!(g.resolve(&pr("use std::io::Read;"), from_leaf), Resolved::External("std".into()), "std 不是依赖表项也按外部");

        // b（bin）引用本地依赖 a 的 lib。
        let from_b = "core/b/src/main.rs";
        assert_eq!(g.resolve(&pr("use a::mft::Entry;"), from_b), Resolved::File("core/a/src/mft.rs".into()), "本地 path 依赖 → 对方 lib 树");
        assert_eq!(g.resolve(&pr("fn main() { a::deep::helper(); }"), from_b), Resolved::File("core/a/src/deep/mod.rs".into()));
        assert_eq!(g.resolve(&pr("fn main() { app_missing::z(); }"), from_b), Resolved::External("app_missing".into()));

        // 集成测试自引用本包 lib；`a::deep` 整路径即模块（不剥）。
        let from_it = "core/a/tests/it.rs";
        assert_eq!(g.resolve(&pr("use a::deep;"), from_it), Resolved::File("core/a/src/deep/mod.rs".into()), "lib 名自引用");
        assert_eq!(g.resolve(&pr("fn t() { a::mft::Entry::default(); }"), from_it), Resolved::File("core/a/src/mft.rs".into()), "多层项段（Type::method）迭代剥离");

        // bin 引用本包 lib（src-tauri main.rs → anyfind_desktop_lib::run() 的形态）。
        let from_app = "app/src/main.rs";
        assert_eq!(g.resolve(&pr("fn main() { app::libf(); }"), from_app), Resolved::File("app/src/lib.rs".into()), "bin → 本包 lib 根（单段剥空）");

        // orphan 文件：crate 相对解析不出；crate 名仍可给外部节点？——按实现：全部 Unresolved/外部。
        assert_eq!(g.resolve(&pr("use crate::whatever::X;"), "app/orphan.rs"), Resolved::Unresolved, "orphan 无树归属");
        assert_eq!(g.resolve(&pr("use serde::Serialize;"), "app/orphan.rs"), Resolved::Unresolved, "orphan 无包归属，crate 名也解析不出");
    }

    #[test]
    fn path_attr_and_inline_cfg_shapes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Cargo.toml", "[package]\nname = \"p\"\nedition = \"2021\"\n");
        write(root, "src/lib.rs", "#[path = \"platform/win.rs\"]\n#[cfg(windows)]\nmod platform;\n#[cfg(unix)]\nmod unix_mod;\npub mod inline_win;\n");
        write(root, "src/platform/win.rs", "pub fn w() {}\n");
        write(root, "src/platform/unix.rs", "pub fn u() {}\n");
        write(root, "src/inline_win.rs", "#![cfg(windows)]\npub mod deep;\n");
        write(root, "src/inline_win/deep.rs", "pub fn d() {}\n");
        write(root, "src/inline_win/deep/mod.rs", "// 同名目录 mod.rs 不该被 mod 树用上\n");
        let f = build(root);
        let t = f.trees.iter().find(|t| t.kind == TargetKind::Lib).unwrap();
        assert_eq!(t.mods[&vec!["platform".into()]].file, "src/platform/win.rs", "#[path] 优先");
        assert_eq!(t.mods[&vec!["platform".into()]].cfg.as_deref(), Some("windows"));
        assert!(t.mods.get(&vec!["unix_mod".into()]).is_none(), "cfg(unix) 假：不入树");
        // inline_win.rs 是属主（lib 根的直接子模块落 src/inline_win.rs；其子 deep 落 src/inline_win/deep.rs）。
        assert_eq!(t.mods[&vec!["inline_win".into()]].file, "src/inline_win.rs");
        assert_eq!(t.mods[&vec!["inline_win".into(), "deep".into()]].file, "src/inline_win/deep.rs");
    }

    #[test]
    fn manifest_parse_failure_yields_orphans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Cargo.toml", "[package\nname = broken"); // 不合法 TOML
        write(root, "src/lib.rs", "pub mod m;\n");
        write(root, "src/m.rs", "pub fn m() {}\n");
        let f = build(root);
        // 无有效清单 → 无包无目标 → 全部文件 orphan，但 build_crates 不崩。
        assert!(f.trees.is_empty());
        let g = CrateGraph::new(&f.model, &f.trees);
        assert_eq!(g.resolve(&super::super::syntax::parse_source("use crate::m;").scope.paths[0], "src/lib.rs"), Resolved::Unresolved);
    }

    #[test]
    fn mod_path_lookup_prefers_shortest() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Cargo.toml", "[package]\nname = \"p\"\nedition = \"2021\"\n");
        write(root, "src/lib.rs", "pub mod a;\n");
        write(root, "src/a.rs", "pub mod b;\n");
        write(root, "src/a/b.rs", "use self::c::C;\npub mod c;\n");
        write(root, "src/a/b/c.rs", "pub fn c() {}\n");
        let f = build(root);
        let g = CrateGraph::new(&f.model, &f.trees);
        // a/b.rs 同时是 `a::b`；self:: 从最外层（a::b）出发 → a::b::c。
        assert_eq!(
            g.resolve(&super::super::syntax::parse_source("use self::c::C;").scope.paths[0], "src/a/b.rs"),
            Resolved::File("src/a/b/c.rs".into())
        );
    }

    #[test]
    fn edition_2015_bare_paths_from_crate_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Cargo.toml", "[package]\nname = \"old\"\n"); // 无 edition = 2015
        write(root, "src/lib.rs", "pub mod m;\n");
        write(root, "src/m.rs", "pub fn f() {}\n");
        write(root, "src/main.rs", "fn main() { m::f(); }\n");
        let f = build(root);
        let g = CrateGraph::new(&f.model, &f.trees);
        let lib = f.trees.iter().find(|t| t.kind == TargetKind::Lib).unwrap();
        let path = super::super::syntax::parse_source("fn main() { m::f(); }").scope.paths[0].clone();
        assert_eq!(g.resolve(&path, &lib.root), Resolved::File("src/m.rs".into()), "2015 首段相对 crate 根");
    }

    #[test]
    fn super_inside_inline_module_starts_from_inline_scope() {
        // anyfind 实况：crate 根 main.rs / lib.rs 的 `mod tests { use super::{…}; }`，
        // 以及非根文件 util.rs 的 `mod tests { use super::*; }`。
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "Cargo.toml", "[package]
name = \"p\"
edition = \"2021\"
");
        write(root, "src/lib.rs", "pub mod util;
fn h() {}
#[cfg(test)]
mod tests { use super::h; }
");
        write(root, "src/util.rs", "pub fn u() {}
#[cfg(test)]
mod tests { use super::*; mod deeper { use super::super::u; } }
");
        let f = build(root);
        let g = CrateGraph::new(&f.model, &f.trees);
        let lib = super::super::syntax::parse_file(&root.join("src/lib.rs"));
        let util = super::super::syntax::parse_file(&root.join("src/util.rs"));
        let lib_paths = all_paths(&lib.scope);
        assert_eq!(lib_paths.len(), 1);
        assert_eq!(lib_paths[0].0, vec!["tests".to_string()]);
        // crate 根里的 tests::super = 根本身（自边），而不是「根之上」的 Unresolved。
        assert_eq!(g.resolve_in(lib_paths[0].1, "src/lib.rs", &lib_paths[0].0), Resolved::File("src/lib.rs".into()));
        assert_eq!(g.resolve(lib_paths[0].1, "src/lib.rs"), Resolved::Unresolved, "不带内联链则越过根");
        // 非根文件：util::tests::super = util（自边），不得指到 lib.rs。
        let util_paths = all_paths(&util.scope);
        let (inline, p) = &util_paths[0];
        assert_eq!(inline, &vec!["tests".to_string()]);
        assert_eq!(g.resolve_in(p, "src/util.rs", inline), Resolved::File("src/util.rs".into()));
        // util::tests::deeper 的 super::super = util。
        let (inline2, p2) = &util_paths[1];
        assert_eq!(inline2, &vec!["tests".to_string(), "deeper".to_string()]);
        assert_eq!(g.resolve_in(p2, "src/util.rs", inline2), Resolved::File("src/util.rs".into()));
    }

    #[test]
    fn split_args_nested() {
        let (args, used) = split_args(&["(".into(), "all".into(), "(".into(), "windows".into(), ")".into(), ",".into(), "unix".into(), ")".into(), "extra".into()]);
        assert_eq!(used, 8);
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], vec!["all", "(", "windows", ")"]);
    }
}

