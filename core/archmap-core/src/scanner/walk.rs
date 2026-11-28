//! 文件遍历与剪枝（K4）。只读：绝不写目标仓。
//!
//! 两层剪枝（PLAN §4.4；M2 第 1 轮按 §11.5 候选池 #3 增 `.zcode*`）：
//! - **默认清单**只放与项目无关的生成物，按目录名匹配、任意层级递归生效：
//!   `node_modules/ target/ dist/ out/ .git/ .tmp*/ .zcode*/`（`.tmp*`、`.zcode*` 为前缀
//!   匹配；`.zcode*` 是 ZCode 工作流的草稿/运行产物目录，自带 `.gitignore: *`、随工作流
//!   活动漂移，内容与项目代码无关——whale-scout 实测见 evidence round-m2-1 候选池节；
//!   不含 `lib/`——同名目录在不同仓性质相反，按仓 exclude 处理）。
//! - **按仓 exclude**（sources.json 或 open 会话参数）：相对项目根的路径前缀（段对齐），
//!   如 `lib/`、`web/dist/`。
//!
//! 跳过符号链接（避免环与跨出项目根）；目录遍历结果排序，保证确定性。

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

/// 默认剪枝目录名（任意层级，精确匹配）。
/// `.archmap` 是本引擎的协议数据目录（K4 增补）：引擎自身产物不进代码图，
/// 否则首个写操作（如 layout/save 惰性建骨架）就会改变图的形状。
pub const DEFAULT_PRUNE_DIRS: &[&str] =
    &["node_modules", "target", "dist", "out", ".git", ".archmap"];

/// 默认剪枝目录名前缀（任意层级，`.tmp*`、`.zcode*`）。
pub const DEFAULT_PRUNE_PREFIXES: &[&str] = &[".tmp", ".zcode"];

#[derive(Debug, Default)]
pub struct Walked {
    /// 入图文件：POSIX 风格相对路径 → 绝对路径（BTreeMap 保证顺序确定）。
    pub files: BTreeMap<String, PathBuf>,
    /// 入图目录：POSIX 风格相对路径（含中间目录，不含项目根）。
    pub dirs: BTreeSet<String>,
    /// 被默认清单剪掉的目录数（evidence 口径：该剪的剪了几个）。
    pub pruned_default: usize,
    /// 被按仓 exclude 剪掉的目录数。
    pub pruned_exclude: usize,
}

/// 目录名是否命中默认剪枝清单（`.tmp*` 前缀 + 精确名）。
pub fn default_pruned(name: &str) -> bool {
    DEFAULT_PRUNE_DIRS.contains(&name) || DEFAULT_PRUNE_PREFIXES.iter().any(|p| name.starts_with(p))
}

/// 根相对路径（POSIX）是否被按仓 exclude 条目覆盖（条目是它的路径段前缀）。
/// 条目形如 `lib/`、`web/dist/`；尾斜杠可选。
pub fn excluded(rel: &str, exclude: &[String]) -> bool {
    let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return false;
    }
    exclude.iter().any(|e| {
        let e = e.trim_end_matches('/');
        if e.is_empty() {
            return false;
        }
        let esegs: Vec<&str> = e.split('/').filter(|s| !s.is_empty()).collect();
        esegs.len() <= segs.len() && esegs == segs[..esegs.len()]
    })
}

/// 相对路径 → POSIX 风格（`\\` → `/`）。
pub fn to_posix(rel: &Path) -> String {
    rel.to_string_lossy().replace('\\', "/")
}

/// 遍历项目根：应用两层剪枝，返回入图文件与目录集合。
pub fn walk(root: &Path, exclude: &[String]) -> Walked {
    let mut out = Walked::default();
    // 栈存绝对路径 + 根相对 POSIX 路径。根相对路径用于 exclude 匹配与结果键。
    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue; // 不可读目录：整个跳过（不崩，不让扫描失败）
        };
        // 排序保证遍历顺序确定（不同机器/文件系统一致）。
        let mut entries: Vec<_> = entries.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let child_rel = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if ft.is_dir() {
                if default_pruned(&name) {
                    out.pruned_default += 1;
                    continue;
                }
                if excluded(&child_rel, exclude) {
                    out.pruned_exclude += 1;
                    continue;
                }
                out.dirs.insert(child_rel.clone());
                stack.push((entry.path(), child_rel));
            } else if ft.is_file() {
                if excluded(&child_rel, exclude) {
                    continue;
                }
                out.files.insert(child_rel, entry.path());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(root: &Path, rel: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    #[test]
    fn default_prune_list_matches_plan() {
        for name in ["node_modules", "target", "dist", "out", ".git", ".archmap", ".tmp", ".tmp-x"] {
            assert!(default_pruned(name), "{name} 应被默认清单剪掉");
        }
        // M2 第 1 轮增补：ZCode 工作流产物目录（候选池 #3）。
        for name in [".zcode", ".zcode-x"] {
            assert!(default_pruned(name), "{name} 应被默认清单剪掉");
        }
        // 同名两仓性质相反的 lib 不在默认清单（PLAN §4.4）。
        assert!(!default_pruned("lib"));
        assert!(!default_pruned("src"));
    }

    #[test]
    fn exclude_matches_root_relative_prefix() {
        let ex = vec!["lib/".to_string(), "web/dist/".to_string(), ".tsc".to_string()];
        assert!(excluded("lib", &ex));
        assert!(excluded("lib/x/y.ts", &ex));
        assert!(excluded("web/dist", &ex));
        assert!(!excluded("web", &ex));
        assert!(!excluded("weblib", &ex), "段对齐，不做字符串前缀");
        assert!(excluded(".tsc/x.d.ts", &ex), "无尾斜杠条目按段前缀");
        assert!(!excluded("", &ex));
    }

    #[test]
    fn walk_prunes_default_and_exclude() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for f in [
            "index.js",
            "lib/state.mjs",
            "web/src/a.ts",
            "web/dist/bundled.js",
            "node_modules/react/index.js",
            "out/report.html",
            ".tmp-foo/cache.json",
            ".zcode/workflow-runs/dwfrun-1.mjs",
            "dist/app.js",
            "staging/built.js",
        ] {
            touch(root, f);
        }
        let w = walk(root, &["staging/".to_string()]);
        let files: Vec<&String> = w.files.keys().collect();
        assert_eq!(
            files,
            vec!["index.js", "lib/state.mjs", "web/src/a.ts"],
            "{files:?}"
        );
        assert_eq!(w.dirs, BTreeSet::from(["lib".to_string(), "web".into(), "web/src".into()]));
        // web/dist 被默认清单按目录名剪（任意层级），不占 exclude 计数。
        assert_eq!(w.pruned_default, 6, "node_modules/out/.tmp-foo/.zcode/dist/web/dist");
        assert_eq!(w.pruned_exclude, 1, "staging/");
    }

    #[test]
    fn walk_skips_symlinks_and_missing_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(root, "real.js");
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(root.join("real.js"), root.join("link.js")).ok();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("real.js"), root.join("link.js")).ok();
        let w = walk(root, &[]);
        assert_eq!(w.files.keys().collect::<Vec<_>>(), vec!["real.js"]);
        // 不存在的根：空结果不崩。
        let w2 = walk(&root.join("missing"), &[]);
        assert!(w2.files.is_empty());
    }
}
