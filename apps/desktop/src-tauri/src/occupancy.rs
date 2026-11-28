//! 多窗口占用提示（P8 桌面批）：第二实例打开同一项目 →「已在另一窗口打开」。
//!
//! 机制：`ARCHMAP_HOME/open_windows.json` 登记表（`[{path, pid}]`）。启动时：清掉死 pid
//! 与自身旧条目 → 对本次 `--project` 逐一按归一路径比对其他存活实例的条目 → 命中 =
//! elsewhere（随启动查询串带给 UI 提示）→ 写入自身条目；退出（RunEvent::Exit）移除自身
//! 条目。pid 存活用 sysinfo 单进程刷新（已是依赖，main.rs 僵尸清理同款）。
//!
//! 边界如实：只在**启动装载**时判定（工具条手输/工作区打开不经壳，登记不到）；登记表
//! 读写失败静默降级（提示位直接不出现，绝不阻塞打开项目）。

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OccupantEntry {
    /// 归一化后的项目绝对路径。
    pub path: String,
    pub pid: u32,
}

/// 路径归一（提示比对用，壳侧自洽即可，不与内核的归一耦合）：小写、`/`→`\`、去尾分隔符、
/// 去 `\\?\` 前缀。
pub fn normalize_project(p: &str) -> String {
    let mut s = p.trim().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        s = rest.to_string();
    }
    let mut s = s.replace('/', "\\").to_lowercase();
    while s.ends_with('\\') && s.len() > 3 {
        s.pop();
    }
    s
}

pub fn read_registry(path: &Path) -> Vec<OccupantEntry> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(_) => return Vec::new(),
    };
    serde_json::from_slice::<Vec<OccupantEntry>>(&bytes).unwrap_or_default()
}

pub fn write_registry(path: &Path, entries: &[OccupantEntry]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建数据目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    std::fs::write(path, format!("{text}\n")).map_err(|e| format!("写登记表失败：{e}"))
}

/// 启动登记：返回本次 projects 里「已被其他存活实例打开」的归一路径列表。
/// `is_alive` 注入（单测喂假表；命令层用 sysinfo 现查）。登记表不可写 → 只报 elsewhere，
/// 自身条目写失败不阻塞（下次启动死条目会被清掉）。
pub fn claim(
    registry_path: &Path,
    own_pid: u32,
    projects: &[String],
    is_alive: &dyn Fn(u32) -> bool,
) -> Vec<String> {
    let mut entries = read_registry(registry_path);
    entries.retain(|e| e.pid != own_pid && is_alive(e.pid));
    let mut elsewhere: Vec<String> = Vec::new();
    for p in projects {
        let key = normalize_project(p);
        if !key.is_empty() && entries.iter().any(|e| e.path == key) && !elsewhere.contains(&key) {
            elsewhere.push(key);
        }
    }
    for p in projects {
        let key = normalize_project(p);
        if !key.is_empty() {
            entries.push(OccupantEntry { path: key, pid: own_pid });
        }
    }
    if write_registry(registry_path, &entries).is_err() {
        eprintln!("[archmap] 多窗口登记表写入失败（占用提示降级）");
    }
    elsewhere
}

/// 退出释放：移除自身 pid 的全部条目。失败静默（死条目由下次启动清理兜底）。
pub fn release(registry_path: &Path, own_pid: u32) {
    let mut entries = read_registry(registry_path);
    let before = entries.len();
    entries.retain(|e| e.pid != own_pid);
    if entries.len() != before {
        let _ = write_registry(registry_path, &entries);
    }
}

/// sysinfo 活性查询（命令层注入 claim 用）。
pub fn pid_alive(pid: u32) -> bool {
    let mut sys = sysinfo::System::new();
    sys.refresh_process(sysinfo::Pid::from_u32(pid));
    sys.process(sysinfo::Pid::from_u32(pid)).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alive_of(live: &[u32]) -> impl Fn(u32) -> bool + '_ {
        move |pid| live.contains(&pid)
    }

    #[test]
    fn 归一_大小写斜杠与尾分隔符() {
        assert_eq!(normalize_project(r"D:\Repo\Proj"), normalize_project("d:/repo/proj/"));
        assert_eq!(normalize_project(r"\\?\C:\x\y"), normalize_project(r"c:\x\y"));
        assert_eq!(normalize_project("  "), "");
        // 盘符根不剥尾分隔符（C:\ 的尾是盘符的一部分）。
        assert_eq!(normalize_project(r"C:\"), r"c:\");
    }

    #[test]
    fn 登记_命中elsewhere_死条目清掉_自身条目写入() {
        let fx = tempfile::tempdir().unwrap();
        let reg = fx.path().join("open_windows.json");
        // 预置：pid 111 活着开过 d:\repo\proj；pid 222 已死。
        write_registry(
            &reg,
            &[
                OccupantEntry { path: normalize_project("D:/Repo/Proj"), pid: 111 },
                OccupantEntry { path: normalize_project("D:/other"), pid: 222 },
            ],
        )
        .unwrap();
        let elsewhere = claim(&reg, 7, &[r"D:\REPO\proj".to_string(), r"D:\fresh".to_string()], &alive_of(&[111]));
        assert_eq!(elsewhere, vec![normalize_project("D:/Repo/Proj")], "归一后命中其他实例");
        let after = read_registry(&reg);
        assert!(!after.iter().any(|e| e.pid == 222), "死条目清掉");
        assert_eq!(after.iter().filter(|e| e.pid == 7).count(), 2, "自身两个项目都登记");
        assert!(after.iter().any(|e| e.pid == 111), "别人的条目保留");
        // release：自身条目移除，别人的不动。
        release(&reg, 7);
        let after2 = read_registry(&reg);
        assert_eq!(after2, vec![OccupantEntry { path: normalize_project("D:/Repo/Proj"), pid: 111 }]);
    }

    #[test]
    fn 同实例重复项目不重复报_空路径跳过() {
        let fx = tempfile::tempdir().unwrap();
        let reg = fx.path().join("open_windows.json");
        write_registry(&reg, &[]).unwrap();
        let dup = normalize_project("D:/same");
        write_registry(&reg, &[OccupantEntry { path: dup.clone(), pid: 9 }]).unwrap();
        let elsewhere = claim(&reg, 7, &["D:/same".into(), "D:/SAME/".into(), " ".into()], &alive_of(&[9]));
        assert_eq!(elsewhere, vec![dup], "同项目两个写法只报一次");
        assert_eq!(read_registry(&reg).iter().filter(|e| e.pid == 7).count(), 2, "空路径不登记，重复项目登记两条（释放按 pid 整体清）");
    }

    #[test]
    fn 登记表损坏按空表兜底() {
        let fx = tempfile::tempdir().unwrap();
        let reg = fx.path().join("open_windows.json");
        std::fs::write(&reg, "{broken").unwrap();
        assert!(read_registry(&reg).is_empty());
        let elsewhere = claim(&reg, 5, &["D:/x".into()], &alive_of(&[]));
        assert!(elsewhere.is_empty());
        assert_eq!(read_registry(&reg).len(), 1, "损坏后重写恢复");
    }
}
