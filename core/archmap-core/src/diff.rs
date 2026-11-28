//! 改动影响（M2 第 9 轮，PLAN D14；方向反转 2026-11-21 用户拍板，PLAN §13.2-D34）：
//! diff 改动集收集（只读 git）+ 沿 import/mod 边的**受影响闭包** BFS。
//! 语义（D34 反转定稿）：改动文件点亮**直接或间接 import 它的文件**（入边闭包——谁依赖我
//! 谁受影响），层数 = 最短引用链长。BFS 与画布亮灯波及共用同一套语义——`affected_closure`
//! 逐条对齐 `ui/src/canvas/scene.ts` 的 `downstreamHops`（同一反转后的实现）：跳数从 1 起、
//! 起点自身与已在起点的目标不计、先到先定（结果确定，成环安全）；边集只取 import/mod 且
//! 两端都是仓内文件的边（inject 补边与指向外部模块的边不参与）。端点输出与 UI 渲染层
//! 都不另写第二套遍历；e2e（tools/e2e_desktop.py）用 python 同语义镜像逐值互核。
//! （M2-R9 初版沿出边「点亮它引用的文件」，与「改 engine → 引用 engine 的 main 受影响」
//! 直觉相反——round-m2-6 §八-5 观察在案，2026-11-21 拍板反转，三处消费方一并改并互核。）
//!
//! git 纪律（D6/D14）：所有调用只读、一律 `git -C <目标仓>`；带引号的非 ASCII 路径行
//! （core.quotepath）无法静态还原，跳过（freshness 同款口径）。

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;
use std::process::Command;

use crate::protocol::ARCHMAP_DIR;
use crate::scanner::{EdgeTarget, ScanEdge, ScanEdgeKind};

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").arg("-C").arg(root).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 提交范围 / 引用名的安全形态（flag 注入闸门）：`from`/`to` 直接作为 git 参数，
/// 以 `-` 开头会被 git 当作命令行选项（如 `--output=<file>` 会写文件——只读纪律的
/// 逃逸口），含空白/控制字符则根本不是合法引用名。长度上限 256 防呆。
pub fn valid_ref(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && !s.starts_with('-')
        && s.chars().all(|c| !c.is_whitespace() && !c.is_control())
}

/// 路径行 → 仓内 POSIX 相对路径（`\` 归一 `/`）；空行、带引号行（quotepath）与
/// `.archmap/`（引擎数据目录——扫描默认剪枝同口径：它永不入图，收进改动集只会制造
/// 永久 offgraph 与无谓重扫）跳过。
fn norm_path(line: &str) -> Option<String> {
    let p = line.trim();
    if p.is_empty() || p.contains('"') {
        return None;
    }
    let norm = p.replace('\\', "/");
    if norm.split('/').next() == Some(ARCHMAP_DIR) {
        return None;
    }
    Some(norm)
}

/// 提交范围改动集：`git diff --name-only <from> <to>`（只读）。范围无效 / 非 git 仓 /
/// git 不可用 → None（端点转为 bad_param / diff_no_git，不在本层吞错）。
pub fn commit_range_files(root: &Path, from: &str, to: &str) -> Option<BTreeSet<String>> {
    if !valid_ref(from) || !valid_ref(to) {
        return None;
    }
    let text = git(root, &["diff", "--name-only", from, to])?;
    let mut out = BTreeSet::new();
    for line in text.lines() {
        if let Some(p) = norm_path(line) {
            out.insert(p);
        }
    }
    Some(out)
}

/// 工作区改动集：`git status --porcelain`（含暂存/未暂存/未跟踪 `??`/改名行的 from+to；
/// 一条命令覆盖全部未提交形态——`git diff HEAD` 不含未跟踪文件）。非 git 仓 / git 不可用
/// → None。与 `freshness::git_changes_since` 的 porcelain 段同解析。
pub fn worktree_changes(root: &Path) -> Option<BTreeSet<String>> {
    let status = git(root, &["status", "--porcelain"])?;
    let mut out = BTreeSet::new();
    for line in status.lines() {
        // porcelain 行 = 两位状态 + 空格 + 路径（`XY path`）；改名/复制为 `XY from -> to`。
        if line.len() <= 3 {
            continue;
        }
        let body = &line[3..];
        if let Some((from, to)) = body.split_once(" -> ") {
            for p in [from.trim(), to.trim()] {
                if let Some(n) = norm_path(p) {
                    out.insert(n);
                }
            }
        } else if let Some(n) = norm_path(body) {
            out.insert(n);
        }
    }
    Some(out)
}

/// 受影响闭包（同语义 BFS，D14 + D34 方向反转）：`sources` = 改动文件集（仓内相对路径），
/// `edges` = 会话当前扫描的边——与亮灯波及同一份图数据。沿**入边**（谁 import 我）BFS：
/// 改动文件点亮直接或间接引用它的文件，返回 `路径 → 层数`（1 = 直接引用方；不含起点
/// 自身；sources 之间互为引用方时先到先定）。只取 import/mod 且两端都是仓内文件的边
/// （inject 是宿主注入补边、module 是外部包——都不参与静态推导，与 ui fileDownstream
/// 同口径）。
pub fn affected_closure(sources: &BTreeSet<String>, edges: &[ScanEdge]) -> BTreeMap<String, usize> {
    // 入边邻接：to ← [引用 to 的 from]（import 边 from→to 表示 from 引用 to）。
    let mut adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for e in edges {
        if !matches!(e.kind, ScanEdgeKind::Import | ScanEdgeKind::Mod) {
            continue;
        }
        // e.from 恒为仓内文件路径（ScanEdge::from: String）；只有 to 是 File 才入图推导。
        let EdgeTarget::File(to) = &e.to else {
            continue;
        };
        let from = e.from.as_str();
        if from == to {
            continue;
        }
        let list = adj.entry(to.as_str()).or_default();
        if !list.contains(&from) {
            list.push(from);
        }
    }
    let mut out: BTreeMap<String, usize> = BTreeMap::new();
    let mut queue: VecDeque<(&str, usize)> = sources.iter().map(|s| (s.as_str(), 0)).collect();
    while let Some((cur, d)) = queue.pop_front() {
        for nx in adj.get(cur).map(|v| v.as_slice()).unwrap_or(&[]) {
            if sources.contains(*nx) || out.contains_key(*nx) {
                continue;
            }
            out.insert((*nx).to_string(), d + 1);
            queue.push_back((nx, d + 1));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git_absent() -> bool {
        Command::new("git").arg("--version").output().map(|o| !o.status.success()).unwrap_or(true)
    }

    fn f(from: &str, to: &str, kind: ScanEdgeKind) -> ScanEdge {
        ScanEdge { from: from.into(), to: EdgeTarget::File(to.into()), kind, cfg: None }
    }

    fn set(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    fn hops_map(pairs: &[(&str, usize)]) -> BTreeMap<String, usize> {
        pairs.iter().map(|(p, h)| (p.to_string(), *h)).collect()
    }

    #[test]
    fn affected_chain_and_boundaries() {
        // 链 a→b→c（a 引用 b、b 引用 c）：改动 c 点亮 b(1)、a(2)；改动 b 只点亮 a(1)——
        // 入边闭包（谁引用我谁受影响，D34）；改动文件引用的依赖（改 a 时它引用的 b）不亮。
        let edges = [
            f("a.ts", "b.ts", ScanEdgeKind::Import),
            f("b.ts", "c.ts", ScanEdgeKind::Import),
        ];
        assert_eq!(affected_closure(&set(&["c.ts"]), &edges), hops_map(&[("b.ts", 1), ("a.ts", 2)]));
        assert_eq!(affected_closure(&set(&["b.ts"]), &edges), hops_map(&[("a.ts", 1)]));
        assert_eq!(affected_closure(&set(&["a.ts"]), &edges), hops_map(&[]), "顶层无引用方");
    }

    #[test]
    fn affected_multi_source_first_come_and_shared() {
        // 双源头共享引用方：a.ts、b.ts 同时引用 c（c 被两者 import），层数取最小（先到先定，
        // 同 ui 语义）；c 引用的 d 不受改动影响（出边不传播）。
        let edges = [
            f("a.ts", "c.ts", ScanEdgeKind::Import),
            f("b.ts", "c.ts", ScanEdgeKind::Import),
            f("c.ts", "d.ts", ScanEdgeKind::Import),
        ];
        assert_eq!(affected_closure(&set(&["c.ts"]), &edges), hops_map(&[("a.ts", 1), ("b.ts", 1)]));
        assert_eq!(affected_closure(&set(&["d.ts"]), &edges), hops_map(&[("c.ts", 1), ("a.ts", 2), ("b.ts", 2)]));
    }

    #[test]
    fn affected_cycle_safe_and_sources_excluded() {
        // 环 a→b→a（互引）：成环安全，结果不含起点；起点互指时互不点亮（同 downstreamHops 的
        // src 排除）。
        let edges = [
            f("a.ts", "b.ts", ScanEdgeKind::Import),
            f("b.ts", "a.ts", ScanEdgeKind::Import),
        ];
        assert_eq!(affected_closure(&set(&["a.ts"]), &edges), hops_map(&[("b.ts", 1)]));
        assert_eq!(affected_closure(&set(&["a.ts", "b.ts"]), &edges), hops_map(&[]));
    }

    #[test]
    fn affected_edge_kinds_and_targets() {
        // mod 边参与（K5）；inject 边、指向外部 module 的 import 边与自环边不参与
        // （D14 边界③：静态 import/mod 图）。
        let edges = [
            f("a.rs", "b.rs", ScanEdgeKind::Mod),
            f("idx.ts", "self.ts", ScanEdgeKind::Inject),
            ScanEdge { from: "app.ts".into(), to: EdgeTarget::Module("lodash".into()), kind: ScanEdgeKind::Import, cfg: None },
            f("self.ts", "self.ts", ScanEdgeKind::Import),
        ];
        assert_eq!(affected_closure(&set(&["b.rs"]), &edges), hops_map(&[("a.rs", 1)]), "mod 边参与（引用方点亮）");
        assert_eq!(affected_closure(&set(&["idx.ts"]), &edges), hops_map(&[]), "inject 边不参与");
        assert_eq!(affected_closure(&set(&["app.ts"]), &edges), hops_map(&[]), "module 边不参与（外部包不是引用方）");
        assert_eq!(affected_closure(&set(&["self.ts"]), &edges), hops_map(&[]), "自环不参与");
    }

    #[test]
    fn affected_unknown_source_is_quiet() {
        // 改动文件不在图内（被剪枝/未扫描到）：作为起点无入边 → 空闭包，不 panic。
        let edges = [f("a.ts", "b.ts", ScanEdgeKind::Import)];
        assert_eq!(affected_closure(&set(&["ghost.ts"]), &edges), hops_map(&[]));
        assert_eq!(affected_closure(&set(&[]), &edges), hops_map(&[]));
    }

    /// git 夹具仓：首提交 a.ts→b.ts→c.ts 链 + keep.ts，干净工作区。
    fn chain_repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let run = |args: &[&str]| Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "t"]);
        fs::write(root.join("a.ts"), "import { b } from './b.ts';\nexport const a = 1;\n").unwrap();
        fs::write(root.join("b.ts"), "import { c } from './c.ts';\nexport const b = 2;\n").unwrap();
        fs::write(root.join("c.ts"), "export const c = 3;\n").unwrap();
        fs::write(root.join("keep.ts"), "export const k = 4;\n").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "base"]);
        let base = git(root, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        (dir, base)
    }

    #[test]
    fn worktree_changes_include_untracked_and_staged() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, _base) = chain_repo();
        let root = dir.path();
        // 干净工作区 → 空集（不是 None）。
        assert_eq!(worktree_changes(root).unwrap(), set(&[]));
        // 未暂存改 keep.ts + 未跟踪加 new.ts + 暂存改 a.ts：三种形态全进集。
        fs::write(root.join("keep.ts"), "export const k = 99;\n").unwrap();
        fs::write(root.join("new.ts"), "export const n = 1;\n").unwrap();
        fs::write(root.join("a.ts"), "import { b } from './b.ts';\nexport const a = 42;\n").unwrap();
        Command::new("git").arg("-C").arg(root).args(["add", "a.ts"]).output().unwrap();
        let changes = worktree_changes(root).unwrap();
        assert_eq!(changes, set(&["a.ts", "keep.ts", "new.ts"]), "{changes:?}");
        // 非 git 目录 → None。
        let bare = tempfile::tempdir().unwrap();
        assert_eq!(worktree_changes(bare.path()), None);
    }

    #[test]
    fn changes_exclude_archmap_dir() {
        // 引擎数据目录 .archmap/ 不进改动集（扫描默认剪枝同口径——相机写回 layout.json 等
        // 协议文件的改动不是代码改动；它永不入图，收进集里只会制造永久 offgraph 与无谓重扫）。
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, base) = chain_repo();
        let root = dir.path();
        fs::create_dir_all(root.join(".archmap")).unwrap();
        fs::write(root.join("keep.ts"), "export const k = 77;\n").unwrap();
        fs::write(root.join(".archmap/layout.json"), "{\"positions\":{}}\n").unwrap();
        let changes = worktree_changes(root).unwrap();
        assert_eq!(changes, set(&["keep.ts"]), "{changes:?}");
        // 提交范围同口径（.archmap 的增删不进集）。
        Command::new("git").arg("-C").arg(root).args(["add", "-A"]).output().unwrap();
        Command::new("git").arg("-C").arg(root).args(["commit", "-qm", "with archmap"]).output().unwrap();
        let head = git(root, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        assert_eq!(commit_range_files(root, &base, &head).unwrap(), set(&["keep.ts"]));
    }

    #[test]
    fn commit_range_files_and_ref_guard() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, base) = chain_repo();
        let root = dir.path();
        // 同一提交自比 → 空集（干净而非错误）。
        assert_eq!(commit_range_files(root, &base, &base).unwrap(), set(&[]));
        // 提交后续改动后，base..HEAD 含改动文件。
        fs::write(root.join("c.ts"), "export const c = 33;\n").unwrap();
        Command::new("git").arg("-C").arg(root).args(["add", "-A"]).output().unwrap();
        Command::new("git").arg("-C").arg(root).args(["commit", "-qm", "edit c"]).output().unwrap();
        let head = git(root, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        assert_eq!(commit_range_files(root, &base, &head).unwrap(), set(&["c.ts"]));
        // 坏引用 → None（端点转 bad_param）。
        assert_eq!(commit_range_files(root, "deadbeef", &head), None);
        // flag 注入形态：valid_ref 拒绝（防 --output= 类写文件选项逃逸只读纪律）。
        assert!(!valid_ref("--output=/tmp/evil"));
        assert!(!valid_ref("-M"));
        assert!(!valid_ref(""));
        assert!(!valid_ref("a b"));
        assert!(!valid_ref("a\tb"));
        assert!(!valid_ref(&"x".repeat(257)));
        assert!(valid_ref(&base));
        assert!(valid_ref("HEAD"));
        assert!(valid_ref("main"));
        assert_eq!(commit_range_files(root, "--output=/tmp/evil", &head), None);
        // 非 git 目录 → None。
        let bare = tempfile::tempdir().unwrap();
        assert_eq!(commit_range_files(bare.path(), &base, &head), None);
    }
}
