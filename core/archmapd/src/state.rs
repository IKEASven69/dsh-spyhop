//! 内存态：已注册的项目会话。health 只读这里，不碰磁盘。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use archmap_core::scanner::ScanResult;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// 项目没有 `.archmap/`：只读打开，会话参数只存内存。
    Readonly,
    /// 项目已有 `.archmap/`（以 features.json 存在为准）。
    Initialized,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Readonly => "readonly",
            Mode::Initialized => "initialized",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Session {
    pub root: PathBuf,
    pub mode: Mode,
    pub exclude: Vec<String>,
    /// 最近一次代码扫描结果（K4：只驻内存；磁盘缓存与增量是 K8）。
    pub scan: Option<ScanResult>,
    /// 项目 git HEAD（K8 保鲜：open 时读一次，扫描后随 do_scan 刷新）。
    /// 非 git 仓 / git 不可用 → None（响应恒 null）。
    pub head: Option<String>,
}

/// 扫描进度快照（P8 桌面批，GET /api/scan/progress）：do_scan 期间随解析循环逐文件刷新，
/// 扫描结束保留终值（`scanning=false`，seen/total = 末次回调）——未扫过的项目无条目，
/// 读侧按 default（全 0 / false）兜底。
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
pub struct ScanProgress {
    pub scanning: bool,
    pub seen: usize,
    pub total: usize,
}

pub struct AppState {
    pub home: PathBuf,
    pub kernel_url: String,
    /// 扫描缓存根（K8）：`ARCHMAP_CACHE_HOME` 或缺省 `<用户主目录>/.archmap/cache`
    /// （PLAN §10-3 拍板）。每项目一份 `<根>/<路径哈希>/cache.json`，删了即重建。
    pub cache_home: PathBuf,
    /// 个人记忆目录（M2 第 3 轮，PLAN §10-6 / §11.8-5 默认口径 `~/.archmap/memory/`，
    /// 环境变量 `ARCHMAP_USER_MEMORY` 覆盖——测试隔离纪律：e2e/契约一律指临时目录）。
    pub user_memory: PathBuf,
    /// skill 安装基准目录（0.2.0 P9）：缺省 `%USERPROFILE%`，`ARCHMAP_SKILL_HOME` 覆盖
    /// （测试隔离纪律同上：契约/e2e 一律指临时目录，绝不写真实 `~/.claude` 等工具目录）。
    pub skill_home: PathBuf,
    /// 写白名单（`ARCHMAP_WRITE_ALLOWLIST`，分号分隔的项目绝对路径）；
    /// `None` = 未设置，不限制；`Some(list)` = 只有名单内的项目允许显式写操作。
    pub write_allowlist: Option<Vec<String>>,
    sessions: Mutex<BTreeMap<String, Session>>,
    /// 扫描进度表（键同 sessions）。与会话表分锁：扫描期间进度高频刷新，不阻塞读会话的请求。
    scan_progress: Mutex<BTreeMap<String, ScanProgress>>,
}

impl AppState {
    pub fn new(
        home: PathBuf,
        kernel_url: String,
        cache_home: PathBuf,
        user_memory: PathBuf,
        skill_home: PathBuf,
        write_allowlist: Option<Vec<String>>,
    ) -> Self {
        Self {
            home,
            kernel_url,
            cache_home,
            user_memory,
            skill_home,
            write_allowlist,
            sessions: Mutex::new(BTreeMap::new()),
            scan_progress: Mutex::new(BTreeMap::new()),
        }
    }

    /// 会话表（键 = 归一化后的项目绝对路径）。处理函数 panic 导致锁中毒时照常取用。
    pub fn sessions(&self) -> MutexGuard<'_, BTreeMap<String, Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 扫描进度表（键同 sessions；P8 桌面批）。锁中毒同样照常取用。
    pub fn scan_progress(&self) -> MutexGuard<'_, BTreeMap<String, ScanProgress>> {
        self.scan_progress.lock().unwrap_or_else(|e| e.into_inner())
    }
}
