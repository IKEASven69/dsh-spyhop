//! 保鲜：git rename 跟随与重锚检测（K8，PLAN §6 / D6 决策）。
//!
//! 区间级映射：HEAD 变化时 `git -C <仓> diff --name-status -M --diff-filter=R <old> <new>`
//! 一次性取整个区间的 old→new 改名映射（取代逐提交叠加——区间一条命令，天然免掉
//! 中间提交间 A→B→C 的传递闭包问题）。所有 git 调用只读、一律 `git -C <目标仓>`。
//!
//! 应用分层（契约 §3/§4，写仓纪律——open/scan/graph 严格只读）：
//! - **检测**：任何一次扫描（scan 端点或 graph 惰性首扫）发现 HEAD 变化就做区间 diff，
//!   映射并入引擎缓存的 `pending`（跨内核重启存续；只写引擎自己的缓存目录，不写目标仓）。
//! - **视图跟随**（失效比例 ≤30%）：graph 的 features files[] 与 `layout?merge=1` 合并视图
//!   在**内存里**套映射——功能挂到新路径、旧坐标保留在新 key 上；磁盘上的
//!   features.json / layout.json 保持旧键、字节不变。无需打扰用户。
//! - **重锚确认**（失效比例 >30%）：视图不跟随（如实呈现失效），graph meta 报
//!   `reanchor=true + reanchor_ratio + reanchor_mappings`（F5 横幅消费）。
//! - **落盘**：唯一路径是显式写端点 `POST /api/reanchor/confirm`（任何比例下都可调用）；
//!   `apply_to_files` / `apply_to_positions` 是它与视图跟随共用的纯函数内核。
//!
//! 失效口径（与 F5 mock 演示对齐）：引用集 = features.json 各 files[] ∪ layout.json 的
//! `file:` key；失效 = 引用不在当前扫描文件集；ratio = 失效数 / 引用总数。

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::process::Command;

use crate::cache::RenamePair;
use crate::protocol::layout::Pos;

/// 重锚阈值：失效比例**严格大于**该值触发（PLAN D6「映射失效超 30%」）。
/// 前端 `ui/src/reanchor.ts` 的 REANCHOR_SHOW_RATIO（>= 0.3 显示）是双保险；
/// 引擎在视图已跟随时报的 `reanchor_ratio` 是跟随后的**剩余**失效比例，
/// 所以可跟随的改名不会在 30% 边界上被前端误弹横幅。
pub const REANCHOR_THRESHOLD: f64 = 0.3;

/// 一条 git 改名记录（R<similarity> 行解析结果）。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Rename {
    pub from: String,
    pub to: String,
    /// git 相似度百分比（R100 = 纯改名，R072 = 移动中还有内容修改）。
    pub similarity: u8,
}

impl From<&Rename> for RenamePair {
    fn from(r: &Rename) -> Self {
        Self { from: r.from.clone(), to: r.to.clone() }
    }
}

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").arg("-C").arg(root).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 当前 HEAD（40 位全 hash）。不是 git 仓 / git 不可用 / 无提交 → None。
pub fn git_head(root: &Path) -> Option<String> {
    let head = git(root, &["rev-parse", "HEAD"])?.trim().to_string();
    (!head.is_empty()).then_some(head)
}

/// 区间改名映射：`git diff --name-status -M --diff-filter=R old new`。
/// 输出行 `R100\told\tnew`；带引号的路径（非 ASCII，core.quotepath）无法静态还原，跳过。
/// 命令失败（bad revision 等）→ 空表（保鲜降级，不崩）。
pub fn git_renames(root: &Path, old: &str, new: &str) -> Vec<Rename> {
    let Some(text) = git(root, &["diff", "--name-status", "-M", "--diff-filter=R", old, new])
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in text.lines() {
        let mut parts = line.split('\t');
        let (Some(status), Some(from), Some(to)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Some(similarity) = status.strip_prefix('R').and_then(|s| s.parse::<u8>().ok()) else {
            continue;
        };
        if from.is_empty() || to.is_empty() || from.contains('"') || to.contains('"') {
            continue;
        }
        out.push(Rename { from: from.into(), to: to.into(), similarity });
    }
    out.sort();
    out
}

/// 自基准提交以来的改动集（M2 第 5 轮体检三态口径①，PLAN §11.9；全部只读 git）：
/// `git diff --name-only <base> HEAD` ∪ `git status --porcelain`（含未跟踪 `??` 与
/// 改名行的 from/to）。git 不可用 / 非 git 仓 / 基准失效（命令失败）→ None
/// （调用方退回 mtime 口径——降级不崩，D6 保鲜降级同一逻辑）；带引号的非 ASCII
/// 路径行跳过（core.quotepath，与 git_renames 同款口径）。
pub fn git_changes_since(root: &Path, base: &str) -> Option<BTreeSet<String>> {
    let diff = git(root, &["diff", "--name-only", base, "HEAD"])?;
    let mut out = BTreeSet::new();
    for line in diff.lines() {
        let p = line.trim();
        if !p.is_empty() && !p.contains('"') {
            out.insert(p.replace('\\', "/"));
        }
    }
    let status = git(root, &["status", "--porcelain"])?;
    for line in status.lines() {
        // porcelain 行 = 两位状态 + 空格 + 路径（`XY path`）；改名/复制为 `XY from -> to`。
        if line.len() <= 3 {
            continue;
        }
        let body = &line[3..];
        if body.contains('"') {
            continue;
        }
        if let Some((from, to)) = body.split_once(" -> ") {
            for p in [from.trim(), to.trim()] {
                if !p.is_empty() {
                    out.insert(p.replace('\\', "/"));
                }
            }
        } else {
            let p = body.trim();
            if !p.is_empty() {
                out.insert(p.replace('\\', "/"));
            }
        }
    }
    Some(out)
}

/// 项目仓当前未提交条目数（M2 第 5 轮·后半 D20，PLAN §11.10）：`git status --porcelain`
/// 非空行数（每行算一项，含带引号路径行——计数不需还原路径）。引擎只读 git、绝不自动
/// 提交；非 git 仓 / git 不可用 → None（界面不显示）。
pub fn git_status_count(root: &Path) -> Option<usize> {
    let text = git(root, &["status", "--porcelain"])?;
    Some(text.lines().filter(|l| !l.trim().is_empty()).count())
}

/// 合并待确认映射：旧 pending 先经新区间映射链式改写（旧 a→b 遇新 b→c ⇒ a→c），
/// 再并入新区间映射本身（b→c 也保留，供直接引用 b 的条目）。同一 from 以新区间为准；
/// from == to（改回原名）丢弃。结果按 from 字典序，确定性。
pub fn merge_pending(old: &[RenamePair], fresh: &[Rename]) -> Vec<RenamePair> {
    let step: BTreeMap<&str, &str> =
        fresh.iter().map(|r| (r.from.as_str(), r.to.as_str())).collect();
    let mut merged: BTreeMap<String, String> = BTreeMap::new();
    for p in old {
        let to = step.get(p.to.as_str()).copied().unwrap_or(p.to.as_str());
        merged.insert(p.from.clone(), to.to_string());
    }
    for r in fresh {
        merged.insert(r.from.clone(), r.to.clone());
    }
    merged
        .into_iter()
        .filter(|(from, to)| from != to)
        .map(|(from, to)| RenamePair { from, to })
        .collect()
}

/// 改名映射应用到 files[]（原地替换路径，保序；返回替换次数）。
/// 视图跟随（内存副本）与 reanchor/confirm（落盘）共用。
pub fn apply_to_files(files: &mut [String], mappings: &[RenamePair]) -> usize {
    let map: BTreeMap<&str, &str> =
        mappings.iter().map(|r| (r.from.as_str(), r.to.as_str())).collect();
    let mut n = 0;
    for f in files.iter_mut() {
        if let Some(to) = map.get(f.as_str()) {
            *f = (*to).to_string();
            n += 1;
        }
    }
    n
}

/// 改名映射应用到布局坐标表：`file:<from>` 的 key 迁移为 `file:<to>`，坐标原样保留
/// （返回迁移条数）。`to` 已有自己的坐标时不覆盖既有坐标（以 to 为准，from 条目移除）。
/// 非 `file:` 前缀的 key（feature:/dir:）不参与改名跟随。
pub fn apply_to_positions(positions: &mut BTreeMap<String, Pos>, mappings: &[RenamePair]) -> usize {
    let mut n = 0;
    for r in mappings {
        let from_key = format!("file:{}", r.from);
        let Some(pos) = positions.remove(&from_key) else { continue };
        let to_key = format!("file:{}", r.to);
        // 已有 to 坐标：保留 to（用户后来摆过位），丢弃迁移。
        positions.entry(to_key).or_insert(pos);
        n += 1;
    }
    n
}

pub fn stale_ratio(stale: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        stale as f64 / total as f64
    }
}

/// 一个项目当前的保鲜视图判定（纯函数产物；graph meta 与视图跟随的唯一依据）。
#[derive(Debug, Clone, PartialEq)]
pub struct ViewState {
    /// 磁盘原始引用的失效比例是否超阈值（>30%）。true = 视图不跟随、等用户确认。
    pub reanchor: bool,
    /// **当前视图下**仍失效的引用比例：`reanchor=true` 时是磁盘原始比例；
    /// `reanchor=false`（视图已跟随）时是跟随后的剩余比例。
    pub ratio: f64,
    /// 待确认映射：pending 中 from 是失效引用、且 to 存活于当前扫描的条目
    /// （`reanchor_mappings`；confirm 原样回传）。
    pub mappings: Vec<RenamePair>,
    /// 视图应在内存里套用的映射：`reanchor=false` 时等于 `mappings`，否则为空。
    pub follow: Vec<RenamePair>,
}

/// 保鲜视图判定。`refs` = 磁盘原始引用集（features files[] ∪ layout 的 `file:` key 路径），
/// `live` = 当前扫描文件集，`pending` = 缓存里的未确认改名映射。
pub fn view_state(refs: &BTreeSet<String>, live: &BTreeSet<String>, pending: &[RenamePair]) -> ViewState {
    let stale: BTreeSet<&str> =
        refs.iter().map(String::as_str).filter(|r| !live.contains(*r)).collect();
    let raw = stale_ratio(stale.len(), refs.len());
    // 只有「from 确实失联、to 确实存活」的映射才有意义（跟随到不存在的路径等于没跟随）。
    let mappings: Vec<RenamePair> = pending
        .iter()
        .filter(|p| stale.contains(p.from.as_str()) && live.contains(&p.to))
        .cloned()
        .collect();
    if raw > REANCHOR_THRESHOLD {
        return ViewState { reanchor: true, ratio: raw, mappings, follow: Vec::new() };
    }
    // 视图跟随后的剩余失效：引用集套映射（from/to 同在引用集时合并为一条）再比对。
    let map: BTreeMap<&str, &str> =
        mappings.iter().map(|p| (p.from.as_str(), p.to.as_str())).collect();
    let followed: BTreeSet<&str> =
        refs.iter().map(|r| map.get(r.as_str()).copied().unwrap_or(r.as_str())).collect();
    let remaining = followed.iter().filter(|r| !live.contains(**r)).count();
    ViewState {
        reanchor: false,
        ratio: stale_ratio(remaining, followed.len()),
        follow: mappings.clone(),
        mappings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::layout::Pos;
    use std::fs;

    fn pos(x: f64, y: f64) -> Pos {
        Pos { x, y }
    }

    /// git 不可用时跳过（保鲜测试依赖 git CLI；开发机与 CI 基准环境都有）。
    fn git_absent() -> bool {
        Command::new("git").arg("--version").output().map(|o| !o.status.success()).unwrap_or(true)
    }

    /// 临时 git 仓：首提交 [a/x.ts, a/y.ts, keep.ts] → 改名提交（git mv a/x.ts → b/x.ts，
    /// 再改点内容制造 R<100；a/y.ts 纯移动保持 R100）。
    fn rename_repo() -> (tempfile::TempDir, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let run = |args: &[&str]| Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "user.name", "t"]);
        fs::create_dir_all(root.join("a")).unwrap();
        // x.ts 用重复行垫高体量，移动时只追加一行注释——相似度保持高位（R0xx 形态，
        // 与 hippo 0023749 的 R072 同类：移动伴随少量内容修改）。
        let x_base = "export const x = 1;\nexport const pad = 0;\n".repeat(20);
        fs::write(root.join("a/x.ts"), &x_base).unwrap();
        fs::write(root.join("a/y.ts"), "export const y = 2;\n").unwrap();
        fs::write(root.join("keep.ts"), "export const k = 3;\n").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "base"]);
        let old = git_head(root).unwrap();
        fs::create_dir_all(root.join("b")).unwrap();
        fs::rename(root.join("a/x.ts"), root.join("b/x.ts")).unwrap();
        fs::write(root.join("b/x.ts"), format!("{x_base}// moved\n")).unwrap();
        fs::rename(root.join("a/y.ts"), root.join("b/y.ts")).unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "rename"]);
        let new = git_head(root).unwrap();
        (dir, old, new)
    }

    #[test]
    fn git_head_and_renames_from_real_repo() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, old, new) = rename_repo();
        let head = git_head(dir.path()).unwrap();
        assert_eq!(head.len(), 40);
        assert_eq!(head, new);
        let renames = git_renames(dir.path(), &old, &new);
        // 相似度具体值随 git 版本微调，不硬编码：断言映射对与取值域
        //（b/x.ts 移动中还改了内容 → 相似度 <100 但过 -M 默认阈值）。
        assert_eq!(renames.len(), 2, "{renames:?}");
        assert_eq!(renames[0], Rename { from: "a/x.ts".into(), to: "b/x.ts".into(), similarity: renames[0].similarity });
        assert_eq!(renames[1], Rename { from: "a/y.ts".into(), to: "b/y.ts".into(), similarity: 100 });
        assert!((50..100).contains(&renames[0].similarity), "{renames:?}");
        // 非 git 目录 → head None、renames 空，不 panic。
        let bare = tempfile::tempdir().unwrap();
        assert_eq!(git_head(bare.path()), None);
        assert!(git_renames(bare.path(), &old, &new).is_empty());
        // 坏 ref → 空（降级）。
        assert!(git_renames(dir.path(), "deadbeef", &new).is_empty());
    }

    fn pair(from: &str, to: &str) -> RenamePair {
        RenamePair { from: from.into(), to: to.into() }
    }

    fn set(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn changes_since_base_includes_diff_status_and_untracked() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, old, new) = rename_repo();
        let root = dir.path();
        // 干净基准（HEAD==new 且工作区干净）→ 空集。
        let changes = git_changes_since(root, &new).unwrap();
        assert!(changes.is_empty(), "{changes:?}");
        // 工作区改 keep.ts 内容 + 新增未跟踪 fresh.ts：diff 与 porcelain（含未跟踪）两形态都进集。
        std::fs::write(root.join("keep.ts"), "export const k = 999;\n").unwrap();
        std::fs::write(root.join("fresh.ts"), "export const n = 1;\n").unwrap();
        let changes = git_changes_since(root, &new).unwrap();
        assert!(changes.contains("keep.ts"), "{changes:?}");
        assert!(changes.contains("fresh.ts"), "未跟踪文件入改动集");
        // 相对 old：已提交的改名 to 路径也在 diff 集内。
        let changes = git_changes_since(root, &old).unwrap();
        assert!(changes.contains("b/x.ts") && changes.contains("b/y.ts"), "{changes:?}");
        assert!(changes.contains("keep.ts") && changes.contains("fresh.ts"));
        // 坏基准 → None（mtime 口径由调用方退回）。
        assert_eq!(git_changes_since(root, "deadbeef"), None);
        // 非 git 目录 → None。
        let bare = tempfile::tempdir().unwrap();
        assert_eq!(git_changes_since(bare.path(), &old), None);
    }

    #[test]
    fn git_status_count_counts_porcelain_lines() {
        if git_absent() {
            eprintln!("skip: git 不可用");
            return;
        }
        let (dir, _, new) = rename_repo();
        let root = dir.path();
        // 干净工作区 → 0。
        assert_eq!(git_status_count(root), Some(0));
        // 改一个已跟踪文件 + 新增未跟踪 = 2 行。
        std::fs::write(root.join("keep.ts"), "export const k = 42;\n").unwrap();
        std::fs::write(root.join("fresh.ts"), "x\n").unwrap();
        assert_eq!(git_status_count(root), Some(2), "porcelain 行数（含未跟踪）");
        let _ = new;
        // 非 git 目录 → None。
        let bare = tempfile::tempdir().unwrap();
        assert_eq!(git_status_count(bare.path()), None);
    }

    #[test]
    fn apply_mappings_to_files_and_positions() {
        let mappings = vec![pair("a/x.ts", "b/x.ts"), pair("gone.ts", "moved.ts")];
        let mut files = vec!["a/x.ts".to_string(), "keep.ts".to_string(), "a/x.ts".to_string()];
        assert_eq!(apply_to_files(&mut files, &mappings), 2);
        assert_eq!(files, vec!["b/x.ts", "keep.ts", "b/x.ts"]);

        let mut positions = BTreeMap::from([
            ("file:a/x.ts".to_string(), pos(10.0, 20.0)),
            ("file:keep.ts".to_string(), pos(1.0, 2.0)),
            ("feature:F1".to_string(), pos(5.0, 5.0)),
        ]);
        assert_eq!(apply_to_positions(&mut positions, &mappings), 1);
        assert_eq!(positions["file:b/x.ts"], pos(10.0, 20.0), "坐标原样保留");
        assert_eq!(positions["file:keep.ts"], pos(1.0, 2.0));
        assert_eq!(positions["feature:F1"], pos(5.0, 5.0), "非 file: key 不动");
        assert!(!positions.contains_key("file:a/x.ts"));

        // to 已有坐标：保留 to 的，不覆盖。
        let mut positions = BTreeMap::from([
            ("file:a/x.ts".to_string(), pos(10.0, 20.0)),
            ("file:b/x.ts".to_string(), pos(99.0, 99.0)),
        ]);
        assert_eq!(apply_to_positions(&mut positions, &mappings), 1);
        assert_eq!(positions["file:b/x.ts"], pos(99.0, 99.0));
        assert_eq!(positions.len(), 1);

        // 幂等：同一组映射再应用一次是空操作（confirm 幂等的内核保证）。
        let before = positions.clone();
        assert_eq!(apply_to_positions(&mut positions, &mappings), 0);
        assert_eq!(positions, before);
        assert_eq!(apply_to_files(&mut files, &mappings), 0);
    }

    #[test]
    fn merge_pending_chains_and_dedups() {
        let r = |from: &str, to: &str| Rename { from: from.into(), to: to.into(), similarity: 100 };
        // 旧 a→b 未确认，新区间 b→c：链式改写为 a→c，同时保留 b→c（供直接引用 b 的条目）。
        let merged = merge_pending(&[pair("a.ts", "b.ts")], &[r("b.ts", "c.ts")]);
        assert_eq!(merged, vec![pair("a.ts", "c.ts"), pair("b.ts", "c.ts")]);
        // 无新区间：旧 pending 原样存活（未确认映射不因再次扫描而丢失）。
        assert_eq!(merge_pending(&[pair("a.ts", "b.ts")], &[]), vec![pair("a.ts", "b.ts")]);
        // 改回原名（a→b 后 b→a）：a→a 丢弃，只剩 b→a。
        assert_eq!(merge_pending(&[pair("a.ts", "b.ts")], &[r("b.ts", "a.ts")]), vec![pair("b.ts", "a.ts")]);
        // 同一 from 以新区间为准；结果按 from 字典序。
        let merged = merge_pending(&[pair("x.ts", "old.ts")], &[r("x.ts", "new.ts"), r("a.ts", "z.ts")]);
        assert_eq!(merged, vec![pair("a.ts", "z.ts"), pair("x.ts", "new.ts")]);
        assert!(merge_pending(&[], &[]).is_empty());
    }

    #[test]
    fn view_follows_below_threshold_without_reanchor() {
        // 10 个引用里 2 个被改名（20% ≤ 30%）：视图跟随，剩余失效 0，不弹横幅。
        let mut refs = set(&["old/a.ts", "old/b.ts"]);
        let mut live = set(&["new/a.ts", "new/b.ts"]);
        for i in 0..8 {
            refs.insert(format!("keep/{i}.ts"));
            live.insert(format!("keep/{i}.ts"));
        }
        let pending = vec![pair("old/a.ts", "new/a.ts"), pair("old/b.ts", "new/b.ts")];
        let v = view_state(&refs, &live, &pending);
        assert!(!v.reanchor);
        assert_eq!(v.ratio, 0.0, "跟随后无剩余失效");
        assert_eq!(v.follow, pending);
        assert_eq!(v.mappings, pending);
    }

    #[test]
    fn view_reanchors_above_threshold_and_does_not_follow() {
        // 6 个引用 2 个失效 = 33.3%（F5 mock 演示口径）：重锚，视图不跟随，映射等确认。
        let refs = set(&["old/a.ts", "old/b.ts", "k1.ts", "k2.ts", "k3.ts", "k4.ts"]);
        let live = set(&["new/a.ts", "new/b.ts", "k1.ts", "k2.ts", "k3.ts", "k4.ts"]);
        let pending = vec![pair("old/a.ts", "new/a.ts"), pair("old/b.ts", "new/b.ts")];
        let v = view_state(&refs, &live, &pending);
        assert!(v.reanchor);
        assert!((v.ratio - 2.0 / 6.0).abs() < 1e-9);
        assert!(v.follow.is_empty(), "超阈值不自动跟随");
        assert_eq!(v.mappings, pending);
    }

    #[test]
    fn view_threshold_boundary_and_unexplained_staleness() {
        // 恰好 30%（3/10）：不超阈值 → 跟随；可跟随的改名跟随后比例归零，前端双保险不误弹。
        let mut refs = set(&["o1.ts", "o2.ts", "o3.ts"]);
        let mut live = set(&["n1.ts", "n2.ts", "n3.ts"]);
        for i in 0..7 {
            refs.insert(format!("k{i}.ts"));
            live.insert(format!("k{i}.ts"));
        }
        let pending = vec![pair("o1.ts", "n1.ts"), pair("o2.ts", "n2.ts"), pair("o3.ts", "n3.ts")];
        let v = view_state(&refs, &live, &pending);
        assert!(!v.reanchor);
        assert_eq!(v.ratio, 0.0);
        // 同样 30% 但没有映射（纯删除）：不重锚，剩余比例如实为 0.3。
        let v = view_state(&refs, &live, &[]);
        assert!(!v.reanchor);
        assert!((v.ratio - 0.3).abs() < 1e-9);
        assert!(v.follow.is_empty() && v.mappings.is_empty());
        // 映射的 to 不存活、或 from 并未失联：不算有效映射。
        let v = view_state(&refs, &live, &[pair("o1.ts", "ghost.ts"), pair("k0.ts", "n1.ts")]);
        assert!(v.mappings.is_empty());
        // 引用集为空（只读项目）：恒不触发。
        let v = view_state(&BTreeSet::new(), &live, &pending);
        assert_eq!((v.reanchor, v.ratio), (false, 0.0));
        assert!(v.mappings.is_empty());
        // from 与 to 同在引用集：跟随后合并为一条，分母随之收缩。
        let refs2 = set(&["o1.ts", "n1.ts", "k0.ts", "k1.ts"]);
        let v = view_state(&refs2, &live, &[pair("o1.ts", "n1.ts")]);
        assert!(!v.reanchor);
        assert_eq!(v.ratio, 0.0);
        // stale_ratio 的零分母保护。
        assert_eq!(stale_ratio(2, 0), 0.0);
    }
}
