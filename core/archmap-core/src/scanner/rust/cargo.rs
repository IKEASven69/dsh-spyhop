//! Cargo 清单发现（K5）：只读项目内全部 `Cargo.toml`，产出包、编译目标（crate 根）与依赖表。
//!
//! - **按清单逐个发现包**，不依赖 workspace 成员表：workspace 外的独立 crate（如 anyfind 的
//!   `apps/desktop/src-tauri`，不在 `core/Cargo.toml` 的 members 里）同样被发现、独立建 mod 树。
//! - 编译目标按 Cargo 的自动发现规则：lib（`[lib] path` 或 `src/lib.rs`，名字取 `[lib] name`
//!   或包名 `-`→`_`）、build 脚本（`package.build` 或 `build.rs`）、bin / example / test / bench
//!   （显式表 + `src/main.rs`、`src/bin/*`、`examples/*`、`tests/*`、`benches/*` 推断；
//!   `auto* = false` 关闭推断；edition 2015 有显式表时不再追加推断目标——与 Cargo 一致）。
//!   根文件必须真实入图（被剪枝/exclude 的不建目标）。
//! - 依赖：`[dependencies]` / `[dev-dependencies]` / `[build-dependencies]` 及 `target.<cfg>.*`
//!   下的同名表全部合并（cfg 不求值，全平台视为存在）；`path` 依赖指向项目内的包 → 本地 crate
//!   （跨 crate 边落到文件），其余 → 外部 crate（`module:<依赖键>` 节点）；`workspace = true`
//!   继承工作区根 `[workspace.dependencies]` 的同名条目；`package = "…"` 改名时代码里用依赖键。
//! - 工作区根：`package.workspace` 显式指定，否则自清单目录向上找第一个带 `[workspace]` 的清单
//!   （含自身）；用于 `workspace = true` 依赖与 `edition.workspace = true`。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use toml::{Table, Value};

/// 清单文件名。
pub const MANIFEST: &str = "Cargo.toml";

/// 一个已解析的清单。
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    /// 清单所在目录（POSIX 相对项目根；项目根为空串）。
    pub dir: String,
    pub table: Table,
}

/// 读取一个清单。读不出 / 非 UTF-8 / TOML 不合法 → None（其 crate 的 .rs 将成为 orphan，计数可见）。
pub fn read_manifest(rel: &str, abs: &Path) -> Option<Manifest> {
    let text = std::fs::read_to_string(abs).ok()?;
    parse_manifest(rel, &text)
}

/// 解析清单文本（测试夹具直接走这里）。`rel` 是清单的 POSIX 相对路径。
pub fn parse_manifest(rel: &str, text: &str) -> Option<Manifest> {
    let table = text.trim_start_matches('\u{feff}').parse::<Table>().ok()?;
    let dir = match rel.rfind('/') {
        Some(i) => rel[..i].to_string(),
        None => String::new(),
    };
    Some(Manifest { dir, table })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
pub enum TargetKind {
    Lib,
    Bin,
    Example,
    Test,
    Bench,
    Build,
}

/// 一个编译目标（一个 crate，一棵 mod 树）。
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub kind: TargetKind,
    /// crate 名。只有 lib 的名字参与路径解析（其他目标用 `<lib 名>::…` 引用本包的 lib）。
    pub name: String,
    /// crate 根文件（POSIX 相对项目根）。
    pub root: String,
    /// 所属包（`CargoModel::packages` 下标）。
    pub package: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DepTarget {
    /// 项目内带 lib 目标的 path 依赖（包下标）。
    Local(usize),
    /// 项目外或 registry 依赖；值为展示名（Cargo.toml 里的依赖键）。
    External(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Package {
    pub name: String,
    pub dir: String,
    /// edition 2015：`use` 路径与前导 `::` 相对 crate 根（2018 起为外部 crate）。
    pub edition_2015: bool,
    /// lib 目标（`CargoModel::targets` 下标）。
    pub lib: Option<usize>,
    /// 代码里可用的外部 crate 名（依赖键 `-`→`_`，或本地 lib 名）→ 依赖。
    pub deps: BTreeMap<String, DepTarget>,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct CargoModel {
    pub packages: Vec<Package>,
    pub targets: Vec<Target>,
}

/// 由全部清单发现包、目标与依赖。`files` 是入图文件集合（POSIX 相对路径）。确定性：按清单目录排序处理。
pub fn discover(manifests: &[Manifest], files: &BTreeSet<String>) -> CargoModel {
    let mut sorted: Vec<&Manifest> = manifests.iter().collect();
    sorted.sort_by(|a, b| a.dir.cmp(&b.dir));
    let by_dir: BTreeMap<&str, &Manifest> = sorted.iter().map(|m| (m.dir.as_str(), *m)).collect();

    // ① 包与目标。
    let mut model = CargoModel::default();
    let mut pkg_manifests: Vec<&Manifest> = Vec::new();
    for m in &sorted {
        let Some(pkg) = m.table.get("package").and_then(Value::as_table) else {
            continue; // 虚拟清单（只有 [workspace]）
        };
        let Some(name) = pkg.get("name").and_then(Value::as_str) else {
            continue;
        };
        let ws = workspace_root(m, &by_dir);
        let edition_2015 = edition_of(pkg, ws) == "2015";
        let idx = model.packages.len();
        model.packages.push(Package {
            name: name.to_string(),
            dir: m.dir.clone(),
            edition_2015,
            lib: None,
            deps: BTreeMap::new(),
        });
        pkg_manifests.push(m);
        for t in discover_targets(idx, m, pkg, name, edition_2015, files) {
            if t.kind == TargetKind::Lib {
                model.packages[idx].lib = Some(model.targets.len());
            }
            model.targets.push(t);
        }
    }

    // ② 依赖（需要全部包已知，才能把 path 依赖对上项目内的包）。
    let pkg_by_dir: BTreeMap<String, usize> = model
        .packages
        .iter()
        .enumerate()
        .map(|(i, p)| (p.dir.clone(), i))
        .collect();
    for (idx, m) in pkg_manifests.iter().enumerate() {
        let ws = workspace_root(m, &by_dir);
        let mut deps = BTreeMap::new();
        for table in dep_tables(&m.table) {
            for (key, val) in table {
                let (path, renamed) = dep_spec(key, val, &m.dir, ws);
                let local = path
                    .and_then(|p| pkg_by_dir.get(&p).copied())
                    .filter(|l| model.packages[*l].lib.is_some());
                let code = match (local, renamed) {
                    (Some(l), false) => {
                        let lib = model.packages[l].lib.expect("filtered above");
                        model.targets[lib].name.clone()
                    }
                    _ => snake(key),
                };
                let dep = match local {
                    Some(l) => DepTarget::Local(l),
                    None => DepTarget::External(key.clone()),
                };
                deps.entry(code).or_insert(dep);
            }
        }
        model.packages[idx].deps = deps;
    }
    model
}

/// 一个包的全部编译目标（根文件去重，显式在前）。
fn discover_targets(
    pkg_idx: usize,
    m: &Manifest,
    pkg: &Table,
    pkg_name: &str,
    edition_2015: bool,
    files: &BTreeSet<String>,
) -> Vec<Target> {
    let dir = m.dir.as_str();
    let mut out: Vec<Target> = Vec::new();
    let mut seen_roots: BTreeSet<String> = BTreeSet::new();
    let mut push = |kind: TargetKind, name: String, root: Option<String>| {
        if let Some(root) = root {
            if files.contains(&root) && seen_roots.insert(root.clone()) {
                out.push(Target { kind, name, root, package: pkg_idx });
            }
        }
    };

    // lib。
    let lib = m.table.get("lib").and_then(Value::as_table);
    let lib_path = lib
        .and_then(|l| l.get("path"))
        .and_then(Value::as_str)
        .unwrap_or("src/lib.rs");
    let lib_name = lib
        .and_then(|l| l.get("name"))
        .and_then(Value::as_str)
        .map(snake)
        .unwrap_or_else(|| snake(pkg_name));
    push(TargetKind::Lib, lib_name, join_rel(dir, lib_path));

    // build 脚本：build = "路径" | false | 缺省（有 build.rs 就是）。
    match pkg.get("build") {
        Some(Value::String(p)) => push(TargetKind::Build, "build_script_build".into(), join_rel(dir, p)),
        Some(Value::Boolean(false)) => {}
        _ => push(TargetKind::Build, "build_script_build".into(), join_rel(dir, "build.rs")),
    }

    // bin / example / test / bench：显式表 + 推断。
    for (kind, key, auto_key, base) in [
        (TargetKind::Bin, "bin", "autobins", "src/bin"),
        (TargetKind::Example, "example", "autoexamples", "examples"),
        (TargetKind::Test, "test", "autotests", "tests"),
        (TargetKind::Bench, "bench", "autobenches", "benches"),
    ] {
        let mut inferred = inferred_targets(dir, base, files);
        if kind == TargetKind::Bin {
            if let Some(main) = join_rel(dir, "src/main.rs").filter(|p| files.contains(p)) {
                inferred.insert(0, (pkg_name.to_string(), main));
            }
        }
        let autodiscover = pkg.get(auto_key).and_then(Value::as_bool);
        match m.table.get(key).and_then(Value::as_array) {
            None => {
                if autodiscover != Some(false) {
                    for (name, root) in inferred {
                        push(kind, name, Some(root));
                    }
                }
            }
            Some(explicit) => {
                let mut names = BTreeSet::new();
                for t in explicit.iter().filter_map(Value::as_table) {
                    let name = t.get("name").and_then(Value::as_str).unwrap_or("");
                    let root = match t.get("path").and_then(Value::as_str) {
                        Some(p) => join_rel(dir, p),
                        None => infer_named(dir, base, name, kind == TargetKind::Bin && name == pkg_name, files),
                    };
                    names.insert(name.to_string());
                    push(kind, name.to_string(), root);
                }
                // 显式表存在时：2018+ 缺省继续追加未列出的推断目标，2015 缺省不追加（Cargo 行为）。
                if autodiscover.unwrap_or(!edition_2015) {
                    for (name, root) in inferred {
                        if !names.contains(&name) {
                            push(kind, name, Some(root));
                        }
                    }
                }
            }
        }
    }
    out
}

/// `<base>/*.rs` 与 `<base>/*/main.rs` 推断目标：(名字, 根文件)，按路径有序。
fn inferred_targets(dir: &str, base: &str, files: &BTreeSet<String>) -> Vec<(String, String)> {
    let Some(base) = join_rel(dir, base) else {
        return Vec::new();
    };
    let prefix = format!("{base}/");
    let mut out = Vec::new();
    for f in files.range(prefix.clone()..) {
        let Some(rest) = f.strip_prefix(&prefix) else {
            break;
        };
        if let Some(stem) = rest.strip_suffix(".rs").filter(|s| !s.contains('/')) {
            out.push((stem.to_string(), f.clone()));
        } else if let Some(name) = rest.strip_suffix("/main.rs").filter(|s| !s.contains('/')) {
            out.push((name.to_string(), f.clone()));
        }
    }
    out
}

/// 显式目标没写 path 时按名字推断：`<base>/<name>.rs` → `<base>/<name>/main.rs`（bin 同名包另认 `src/main.rs`）。
fn infer_named(
    dir: &str,
    base: &str,
    name: &str,
    try_main: bool,
    files: &BTreeSet<String>,
) -> Option<String> {
    if name.is_empty() {
        return None;
    }
    let mut cands = vec![format!("{base}/{name}.rs"), format!("{base}/{name}/main.rs")];
    if try_main {
        cands.insert(0, "src/main.rs".to_string());
    }
    cands
        .into_iter()
        .filter_map(|c| join_rel(dir, &c))
        .find(|c| files.contains(c))
}

/// 全部依赖表（normal / dev / build，含已弃用的下划线写法；`target.<cfg>.*` 不求值一并收入）。
fn dep_tables(t: &Table) -> Vec<&Table> {
    const NAMES: &[&str] = &[
        "dependencies",
        "dev-dependencies",
        "dev_dependencies",
        "build-dependencies",
        "build_dependencies",
    ];
    let mut out = Vec::new();
    for n in NAMES {
        if let Some(x) = t.get(*n).and_then(Value::as_table) {
            out.push(x);
        }
    }
    if let Some(targets) = t.get("target").and_then(Value::as_table) {
        for (_cfg, v) in targets {
            if let Some(tt) = v.as_table() {
                for n in NAMES {
                    if let Some(x) = tt.get(*n).and_then(Value::as_table) {
                        out.push(x);
                    }
                }
            }
        }
    }
    out
}

/// 依赖条目 → (path 依赖的项目内目录, 是否改名)。`workspace = true` 继承工作区根的同名条目。
fn dep_spec(key: &str, val: &Value, dir: &str, ws: Option<&Manifest>) -> (Option<String>, bool) {
    let Some(t) = val.as_table() else {
        return (None, false); // "1.0" 版本串
    };
    let renamed = t
        .get("package")
        .and_then(Value::as_str)
        .is_some_and(|p| p != key);
    if t.get("workspace").and_then(Value::as_bool) == Some(true) {
        let Some(ws) = ws else {
            return (None, renamed);
        };
        let Some(entry) = ws
            .table
            .get("workspace")
            .and_then(|w| w.get("dependencies"))
            .and_then(|d| d.get(key))
        else {
            return (None, renamed);
        };
        let (path, r) = dep_spec(key, entry, &ws.dir, None);
        return (path, renamed || r);
    }
    let path = t
        .get("path")
        .and_then(Value::as_str)
        .and_then(|p| join_rel(dir, p));
    (path, renamed)
}

/// 包的工作区根清单（见模块文档）。
fn workspace_root<'a>(m: &'a Manifest, by_dir: &BTreeMap<&str, &'a Manifest>) -> Option<&'a Manifest> {
    let is_ws = |w: &&Manifest| w.table.contains_key("workspace");
    let explicit = m
        .table
        .get("package")
        .and_then(|p| p.get("workspace"))
        .and_then(Value::as_str);
    if let Some(ws) = explicit {
        let dir = join_rel(&m.dir, ws)?;
        return by_dir.get(dir.as_str()).copied().filter(is_ws);
    }
    let mut dir = Some(m.dir.as_str());
    while let Some(d) = dir {
        if let Some(w) = by_dir.get(d).copied().filter(is_ws) {
            return Some(w);
        }
        dir = parent_dir(d);
    }
    None
}

/// `package.edition`：字符串原样；`{ workspace = true }` 取工作区根 `[workspace.package] edition`
/// （取不到按 2021）；缺省 2015（Cargo 语义）。
fn edition_of(pkg: &Table, ws: Option<&Manifest>) -> String {
    match pkg.get("edition") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Table(t)) if t.get("workspace").and_then(Value::as_bool) == Some(true) => ws
            .and_then(|w| w.table.get("workspace"))
            .and_then(|w| w.get("package"))
            .and_then(|p| p.get("edition"))
            .and_then(Value::as_str)
            .unwrap_or("2021")
            .to_string(),
        Some(_) => "2021".to_string(),
        None => "2015".to_string(),
    }
}

fn snake(s: &str) -> String {
    s.replace('-', "_")
}

/// 父目录（`a/b` → `a`，`a` → 根 `""`，根 → None）。
pub(crate) fn parent_dir(d: &str) -> Option<&str> {
    if d.is_empty() {
        return None;
    }
    Some(d.rfind('/').map_or("", |i| &d[..i]))
}

/// 目录 + 相对路径 → 归一化 POSIX 相对路径（`\`→`/`，处理 `.`/`..`）；顶穿项目根 → None。
pub(crate) fn join_rel(dir: &str, rel: &str) -> Option<String> {
    let rel = rel.replace('\\', "/");
    if rel.starts_with('/') || rel.get(1..2) == Some(":") {
        return None; // 绝对路径不在项目内
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in dir.split('/').chain(rel.split('/')) {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    Some(parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(list: &[&str]) -> BTreeSet<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn man(rel: &str, text: &str) -> Manifest {
        parse_manifest(rel, text).unwrap_or_else(|| panic!("{rel} 不是合法 TOML"))
    }

    fn roots(model: &CargoModel, pkg: &str) -> Vec<(TargetKind, String, String)> {
        let idx = model.packages.iter().position(|p| p.name == pkg).unwrap();
        model
            .targets
            .iter()
            .filter(|t| t.package == idx)
            .map(|t| (t.kind, t.name.clone(), t.root.clone()))
            .collect()
    }

    #[test]
    fn helpers_join_and_parent() {
        assert_eq!(join_rel("core/anyfindd", "../anyfind-core").as_deref(), Some("core/anyfind-core"));
        assert_eq!(join_rel("", "src\\lib.rs").as_deref(), Some("src/lib.rs"));
        assert_eq!(join_rel("a", "./b/../c.rs").as_deref(), Some("a/c.rs"));
        assert_eq!(join_rel("a", "../../x"), None, "顶穿项目根");
        assert_eq!(join_rel("a", "C:/abs"), None);
        assert_eq!(join_rel("a", "/abs"), None);
        assert_eq!(parent_dir("a/b"), Some("a"));
        assert_eq!(parent_dir("a"), Some(""));
        assert_eq!(parent_dir(""), None);
        assert!(parse_manifest("Cargo.toml", "[package\nname=").is_none());
        assert_eq!(man("x/y/Cargo.toml", "").dir, "x/y");
    }

    #[test]
    fn target_auto_discovery_matches_cargo_rules() {
        let files = set(&[
            "core/anyfind-core/Cargo.toml",
            "core/anyfind-core/src/lib.rs",
            "core/anyfind-core/src/db.rs",
            "core/anyfind-core/tests/adapters_malformed.rs",
            "core/anyfind-core/tests/search_filters.rs",
            "core/anyfind-core/tests/common/mod.rs",
            "core/anyfind-core/benches/latency.rs",
            "core/bench-engine/Cargo.toml",
            "core/bench-engine/src/main.rs",
            "core/bench-engine/src/bin/tool.rs",
            "core/bench-engine/src/bin/multi/main.rs",
            "core/bench-engine/examples/discover.rs",
            "core/bench-engine/examples/nested/main.rs",
            "core/bench-engine/examples/nested/helper.rs",
            "app/Cargo.toml",
            "app/build.rs",
            "app/src/lib.rs",
            "app/src/main.rs",
        ]);
        let manifests = vec![
            man(
                "core/anyfind-core/Cargo.toml",
                "[package]\nname = \"anyfind-core\"\nedition = \"2021\"\n[[bench]]\nname = \"latency\"\nharness = false\n",
            ),
            man("core/bench-engine/Cargo.toml", "[package]\nname = \"bench-engine\"\nedition = \"2021\"\n"),
            man(
                "app/Cargo.toml",
                "[package]\nname = \"anyfind-desktop\"\nedition = \"2021\"\n[lib]\nname = \"anyfind_desktop_lib\"\ncrate-type = [\"rlib\"]\n",
            ),
        ];
        let model = discover(&manifests, &files);
        use TargetKind::*;
        assert_eq!(
            roots(&model, "anyfind-core"),
            vec![
                (Lib, "anyfind_core".into(), "core/anyfind-core/src/lib.rs".into()),
                // tests/common/mod.rs 既不是 tests/*.rs 也不是 tests/*/main.rs：不是测试目标。
                (Test, "adapters_malformed".into(), "core/anyfind-core/tests/adapters_malformed.rs".into()),
                (Test, "search_filters".into(), "core/anyfind-core/tests/search_filters.rs".into()),
                // 显式 [[bench]] 无 path → 按名字推断 benches/latency.rs；推断表同名项去重。
                (Bench, "latency".into(), "core/anyfind-core/benches/latency.rs".into()),
            ]
        );
        assert_eq!(
            roots(&model, "bench-engine"),
            vec![
                (Bin, "bench-engine".into(), "core/bench-engine/src/main.rs".into()),
                (Bin, "multi".into(), "core/bench-engine/src/bin/multi/main.rs".into()),
                (Bin, "tool".into(), "core/bench-engine/src/bin/tool.rs".into()),
                (Example, "discover".into(), "core/bench-engine/examples/discover.rs".into()),
                (Example, "nested".into(), "core/bench-engine/examples/nested/main.rs".into()),
            ]
        );
        // workspace 外的独立 crate：[lib] name 改名 + 同名 bin + build.rs。
        assert_eq!(
            roots(&model, "anyfind-desktop"),
            vec![
                (Lib, "anyfind_desktop_lib".into(), "app/src/lib.rs".into()),
                (Build, "build_script_build".into(), "app/build.rs".into()),
                (Bin, "anyfind-desktop".into(), "app/src/main.rs".into()),
            ]
        );
        let app = model.packages.iter().find(|p| p.name == "anyfind-desktop").unwrap();
        assert_eq!(model.targets[app.lib.unwrap()].name, "anyfind_desktop_lib");
        assert!(!app.edition_2015);
    }

    #[test]
    fn explicit_paths_auto_flags_and_build_false() {
        let files = set(&[
            "Cargo.toml",
            "lib/core.rs",
            "src/main.rs",
            "src/bin/extra.rs",
            "cli/entry.rs",
            "tools/gen.rs",
            "build.rs",
            "tests/it.rs",
        ]);
        let m = man(
            "Cargo.toml",
            r#"
            [package]
            name = "root-pkg"
            edition = "2018"
            build = "tools/gen.rs"
            autotests = false
            [lib]
            path = "lib/core.rs"
            [[bin]]
            name = "entry"
            path = "cli/entry.rs"
            [[bin]]
            name = "missing"
            path = "cli/missing.rs"
            "#,
        );
        let model = discover(&[m], &files);
        use TargetKind::*;
        assert_eq!(
            roots(&model, "root-pkg"),
            vec![
                (Lib, "root_pkg".into(), "lib/core.rs".into()),
                (Build, "build_script_build".into(), "tools/gen.rs".into()),
                (Bin, "entry".into(), "cli/entry.rs".into()),
                // 2018+：显式 [[bin]] 之外继续追加推断目标；根文件不存在的显式目标不建。
                (Bin, "root-pkg".into(), "src/main.rs".into()),
                (Bin, "extra".into(), "src/bin/extra.rs".into()),
            ],
            "autotests=false 关闭 tests/ 推断；build 指定路径后不再认 build.rs"
        );

        // edition 缺省 = 2015：显式 [[bin]] 存在时不追加推断目标；build = false 不建 build 脚本。
        let m = man(
            "Cargo.toml",
            "[package]\nname = \"old\"\nbuild = false\n[[bin]]\nname = \"entry\"\npath = \"cli/entry.rs\"\n",
        );
        let model = discover(&[m], &files);
        assert!(model.packages[0].edition_2015);
        assert_eq!(
            roots(&model, "old"),
            vec![(Bin, "entry".into(), "cli/entry.rs".into()), (Test, "it".into(), "tests/it.rs".into())]
        );
        // 虚拟清单与缺 name 的清单不产生包。
        let model = discover(&[man("Cargo.toml", "[workspace]\nmembers = []\n")], &files);
        assert!(model.packages.is_empty());
        let model = discover(&[man("Cargo.toml", "[package]\nversion = \"1\"\n")], &files);
        assert!(model.packages.is_empty());
    }

    #[test]
    fn deps_local_path_workspace_inherit_rename_and_target_cfg() {
        let files = set(&[
            "core/Cargo.toml",
            "core/anyfind-core/Cargo.toml",
            "core/anyfind-core/src/lib.rs",
            "core/anyfindd/Cargo.toml",
            "core/anyfindd/src/main.rs",
            "core/helper/Cargo.toml",
            "core/helper/src/lib.rs",
            "core/binonly/Cargo.toml",
            "core/binonly/src/main.rs",
        ]);
        let manifests = vec![
            man(
                "core/Cargo.toml",
                r#"
                [workspace]
                members = ["anyfind-core", "anyfindd", "helper", "binonly"]
                [workspace.package]
                edition = "2021"
                [workspace.dependencies]
                serde = { version = "1", features = ["derive"] }
                helper = { path = "helper", package = "helper-impl" }
                "#,
            ),
            man(
                "core/anyfind-core/Cargo.toml",
                r#"
                [package]
                name = "anyfind-core"
                edition.workspace = true
                [dependencies]
                serde = { workspace = true }
                rusqlite = { workspace = true }
                tiny_http = "0.12"
                [target.'cfg(windows)'.dependencies]
                windows-sys = { version = "0.61", features = ["Win32_Foundation"] }
                [dev-dependencies]
                tempfile = "3"
                "#,
            ),
            man(
                "core/anyfindd/Cargo.toml",
                r#"
                [package]
                name = "anyfindd"
                edition = "2021"
                [dependencies]
                anyfind-core = { path = "../anyfind-core" }
                core2 = { path = "../anyfind-core", package = "anyfind-core" }
                helper = { workspace = true }
                bin-only = { path = "../binonly" }
                outside = { path = "../../../elsewhere" }
                [build-dependencies]
                cc = "1"
                "#,
            ),
            man("core/helper/Cargo.toml", "[package]\nname = \"helper-impl\"\nedition = \"2021\"\n"),
            man("core/binonly/Cargo.toml", "[package]\nname = \"binonly\"\nedition = \"2021\"\n"),
        ];
        let model = discover(&manifests, &files);
        let pkg = |n: &str| model.packages.iter().find(|p| p.name == n).unwrap();
        let idx = |n: &str| model.packages.iter().position(|p| p.name == n).unwrap();
        assert!(!pkg("anyfind-core").edition_2015, "edition.workspace = true 继承 2021");
        let ext = |s: &str| DepTarget::External(s.to_string());
        assert_eq!(
            pkg("anyfind-core").deps,
            BTreeMap::from([
                ("rusqlite".to_string(), ext("rusqlite")),
                ("serde".to_string(), ext("serde")),
                ("tempfile".to_string(), ext("tempfile")),
                ("tiny_http".to_string(), ext("tiny_http")),
                ("windows_sys".to_string(), ext("windows-sys")),
            ])
        );
        assert_eq!(
            pkg("anyfindd").deps,
            BTreeMap::from([
                // 本地 path 依赖：代码名 = 对方 lib 名。
                ("anyfind_core".to_string(), DepTarget::Local(idx("anyfind-core"))),
                // 改名依赖：代码名 = 依赖键。
                ("core2".to_string(), DepTarget::Local(idx("anyfind-core"))),
                // workspace = true 继承根表的 path（相对工作区根）与改名。
                ("helper".to_string(), DepTarget::Local(idx("helper-impl"))),
                // 对方没有 lib 目标 / path 指到项目外：按外部依赖。
                ("bin_only".to_string(), ext("bin-only")),
                ("outside".to_string(), ext("outside")),
                ("cc".to_string(), ext("cc")),
            ])
        );
    }

    #[test]
    fn workspace_root_lookup_explicit_ancestor_and_self() {
        let by: Vec<Manifest> = vec![
            man("Cargo.toml", "[package]\nname = \"root\"\n[workspace]\n[workspace.package]\nedition = \"2018\"\n"),
            man("crates/a/Cargo.toml", "[package]\nname = \"a\"\nedition.workspace = true\n"),
            man("tools/ws/Cargo.toml", "[workspace]\n[workspace.package]\nedition = \"2024\"\n"),
            man("apps/b/Cargo.toml", "[package]\nname = \"b\"\nworkspace = \"../../tools/ws\"\nedition.workspace = true\n"),
        ];
        let map: BTreeMap<&str, &Manifest> = by.iter().map(|m| (m.dir.as_str(), m)).collect();
        assert_eq!(workspace_root(&by[0], &map).unwrap().dir, "", "包自身即工作区根");
        assert_eq!(workspace_root(&by[1], &map).unwrap().dir, "", "向上找祖先");
        assert_eq!(workspace_root(&by[3], &map).unwrap().dir, "tools/ws", "package.workspace 显式指定");
        let pkg = |i: usize| by[i].table["package"].as_table().unwrap().clone();
        assert_eq!(edition_of(&pkg(1), workspace_root(&by[1], &map)), "2018");
        assert_eq!(edition_of(&pkg(3), workspace_root(&by[3], &map)), "2024");
        assert_eq!(edition_of(&pkg(0), None), "2015");
    }
}
