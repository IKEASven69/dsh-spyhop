//! 显式 init 骨架（PLAN §4.1）：`tasks/ pits/ memory/` 三个目录 + 四个协议文件。
//! 只允许由显式写操作（`/api/project/init`）调用；open/scan/graph 从不调用。

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

use super::features::{save_features, FeaturesFile};
use super::layout::{save_layout, LayoutFile};
use super::sources::{save_sources, SourcesFile};
use super::{
    invalid, io_error, ProtocolError, ARCHMAP_DIR, EVENTS_FILE, FEATURES_FILE, LAYOUT_FILE,
    SOURCES_FILE,
};

pub const LIB_DIRS: [&str; 3] = ["tasks", "pits", "memory"];
pub const PROTOCOL_FILES: [&str; 4] = [FEATURES_FILE, LAYOUT_FILE, SOURCES_FILE, EVENTS_FILE];

/// 项目是否已初始化（以 `.archmap/features.json` 存在为准）。只读。
pub fn is_initialized(root: &Path) -> bool {
    root.join(ARCHMAP_DIR).join(FEATURES_FILE).is_file()
}

/// 在 `root` 下创建 `.archmap/` 骨架，`exclude` 落进 sources.json。
/// 四个协议文件任一已存在即拒绝且不写任何东西；中途失败回滚本次创建的文件与目录。
/// features.json 最后写——它是「已初始化」的标记。返回本次创建的相对路径（POSIX 风格）。
pub fn init_skeleton(root: &Path, exclude: &[String]) -> Result<Vec<String>, ProtocolError> {
    let dir = root.join(ARCHMAP_DIR);
    for name in PROTOCOL_FILES {
        let p = dir.join(name);
        if p.exists() {
            return Err(ProtocolError::AlreadyInitialized { path: p });
        }
    }
    let sources = SourcesFile::with_exclude(exclude.to_vec());
    sources
        .validate()
        .map_err(|m| invalid(&dir.join(SOURCES_FILE), m))?;

    let mut created = Created::default();
    match build(&dir, &sources, &mut created) {
        Ok(()) => {
            let mut out: Vec<String> = PROTOCOL_FILES
                .iter()
                .map(|f| format!("{ARCHMAP_DIR}/{f}"))
                .collect();
            out.extend(
                LIB_DIRS
                    .iter()
                    .filter(|d| created.dirs.contains(&dir.join(d)))
                    .map(|d| format!("{ARCHMAP_DIR}/{d}/")),
            );
            Ok(out)
        }
        Err(e) => {
            created.rollback();
            Err(e)
        }
    }
}

fn build(dir: &Path, sources: &SourcesFile, created: &mut Created) -> Result<(), ProtocolError> {
    created.mkdir(dir)?;
    for d in LIB_DIRS {
        created.mkdir(&dir.join(d))?;
    }
    let sources_path = dir.join(SOURCES_FILE);
    save_sources(&sources_path, sources)?;
    created.files.push(sources_path);

    let layout_path = dir.join(LAYOUT_FILE);
    save_layout(&layout_path, &LayoutFile::default())?;
    created.files.push(layout_path);

    let events_path = dir.join(EVENTS_FILE);
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&events_path)
        .map_err(|e| io_error(&events_path, e))?;
    created.files.push(events_path);

    let features_path = dir.join(FEATURES_FILE);
    save_features(&features_path, &FeaturesFile::default())?;
    created.files.push(features_path);
    Ok(())
}

/// 本次 init 新建的目录与文件，失败时逆序删除（只删自己建的）。
#[derive(Default)]
struct Created {
    dirs: Vec<PathBuf>,
    files: Vec<PathBuf>,
}

impl Created {
    fn mkdir(&mut self, p: &Path) -> Result<(), ProtocolError> {
        if p.is_dir() {
            return Ok(());
        }
        fs::create_dir(p).map_err(|e| io_error(p, e))?;
        self.dirs.push(p.to_path_buf());
        Ok(())
    }

    fn rollback(&self) {
        for f in self.files.iter().rev() {
            let _ = fs::remove_file(f);
        }
        for d in self.dirs.iter().rev() {
            let _ = fs::remove_dir(d);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::events::read_events_since;
    use crate::protocol::features::load_features;
    use crate::protocol::layout::load_layout;
    use crate::protocol::sources::load_sources;

    fn tree(root: &Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                if p.is_dir() {
                    out.push(format!("{rel}/"));
                    stack.push(p);
                } else {
                    out.push(rel);
                }
            }
        }
        out.sort();
        out
    }

    #[test]
    fn creates_full_skeleton_with_defaults() {
        let repo = tempfile::tempdir().unwrap();
        std::fs::write(repo.path().join("index.js"), "x").unwrap();
        assert!(!is_initialized(repo.path()));
        let created = init_skeleton(repo.path(), &[".tmp/".into(), "out/".into()]).unwrap();
        assert_eq!(
            created,
            vec![
                ".archmap/features.json",
                ".archmap/layout.json",
                ".archmap/sources.json",
                ".archmap/events.jsonl",
                ".archmap/tasks/",
                ".archmap/pits/",
                ".archmap/memory/",
            ]
        );
        assert!(is_initialized(repo.path()));
        assert_eq!(
            tree(repo.path()),
            vec![
                ".archmap/",
                ".archmap/events.jsonl",
                ".archmap/features.json",
                ".archmap/layout.json",
                ".archmap/memory/",
                ".archmap/pits/",
                ".archmap/sources.json",
                ".archmap/tasks/",
                "index.js",
            ]
        );
        let dir = repo.path().join(ARCHMAP_DIR);
        assert_eq!(load_features(&dir.join(FEATURES_FILE)).unwrap(), FeaturesFile::default());
        assert_eq!(load_layout(&dir.join(LAYOUT_FILE)).unwrap(), LayoutFile::default());
        assert_eq!(
            load_sources(&dir.join(SOURCES_FILE)).unwrap().exclude,
            vec![".tmp/".to_string(), "out/".to_string()]
        );
        assert_eq!(std::fs::read(dir.join(EVENTS_FILE)).unwrap(), b"");
        assert_eq!(read_events_since(&dir.join(EVENTS_FILE), 0).unwrap().total, 0);
        assert_eq!(std::fs::read_to_string(repo.path().join("index.js")).unwrap(), "x");
    }

    #[test]
    fn refuses_when_any_protocol_file_exists_and_touches_nothing() {
        for existing in PROTOCOL_FILES {
            let repo = tempfile::tempdir().unwrap();
            let dir = repo.path().join(ARCHMAP_DIR);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join(existing), "USER DATA").unwrap();
            let before = tree(repo.path());
            let err = init_skeleton(repo.path(), &[]).unwrap_err();
            assert!(matches!(err, ProtocolError::AlreadyInitialized { .. }), "{existing}: {err:?}");
            assert_eq!(tree(repo.path()), before, "{existing}");
            assert_eq!(fs::read_to_string(dir.join(existing)).unwrap(), "USER DATA");
        }
    }

    #[test]
    fn keeps_preexisting_lib_dirs_and_their_files() {
        let repo = tempfile::tempdir().unwrap();
        let tasks = repo.path().join(ARCHMAP_DIR).join("tasks");
        fs::create_dir_all(&tasks).unwrap();
        fs::write(tasks.join("t1.md"), "---\nid: t1\n---\n").unwrap();
        let created = init_skeleton(repo.path(), &[]).unwrap();
        assert!(!created.contains(&".archmap/tasks/".to_string()));
        assert!(created.contains(&".archmap/pits/".to_string()));
        assert_eq!(fs::read_to_string(tasks.join("t1.md")).unwrap(), "---\nid: t1\n---\n");
    }

    #[test]
    fn failure_midway_rolls_back_only_what_it_created() {
        let repo = tempfile::tempdir().unwrap();
        let dir = repo.path().join(ARCHMAP_DIR);
        fs::create_dir(&dir).unwrap();
        // pits 被一个同名文件占住：tasks 建成后 pits 建目录失败 → 回滚 tasks，保留用户原有文件。
        fs::write(dir.join("pits"), "occupied").unwrap();
        let err = init_skeleton(repo.path(), &[]).unwrap_err();
        assert!(matches!(err, ProtocolError::Io { .. }), "{err:?}");
        assert_eq!(tree(repo.path()), vec![".archmap/", ".archmap/pits"]);
        assert!(!is_initialized(repo.path()));
    }

    #[test]
    fn rejects_invalid_exclude_before_writing() {
        let repo = tempfile::tempdir().unwrap();
        assert!(init_skeleton(repo.path(), &["../escape".into()]).is_err());
        assert!(tree(repo.path()).is_empty());
    }
}
