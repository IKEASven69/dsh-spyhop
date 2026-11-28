//! archmapd：archmap 内核守护（loopback HTTP）。
//!
//! 契约见 docs/api-contract.md。写仓纪律：health/open/graph 从不写目标仓；
//! 守护自身只写 `$ARCHMAP_HOME/config.json`（应用数据目录，不属于任何用户仓）。

pub mod api;
pub mod checks;
pub mod config;
pub mod conflict;
pub mod export;
pub mod fixture;
pub mod http;
pub mod inbox;
pub mod replay;
pub mod report;
pub mod skill;
pub mod state;

use std::sync::Arc;
use std::time::Instant;

/// 进程入口：解析参数 → 解析 ARCHMAP_HOME → 绑定端口（被占退让 127.0.0.1:0）
/// → 写回 config.json → 服务。返回进程退出码。
pub fn run(args: &[String]) -> i32 {
    let started = Instant::now();
    let opts = match config::parse_args(args) {
        Ok(o) => o,
        Err(msg) => {
            eprintln!("[archmapd] {msg}");
            eprintln!(
                "用法：archmapd [--port <端口>]（缺省 {}；0 = 由系统分配）",
                config::DEFAULT_PORT
            );
            return 2;
        }
    };
    let home = match config::resolve_home(
        std::env::var_os("ARCHMAP_HOME"),
        std::env::var_os("APPDATA"),
    ) {
        Ok(h) => h,
        Err(msg) => {
            eprintln!("[archmapd] {msg}");
            return 2;
        }
    };
    let allowed_origins =
        match config::parse_allowed_origins(std::env::var_os("ARCHMAP_ALLOW_ORIGINS")) {
            Ok(o) => o,
            Err(msg) => {
                eprintln!("[archmapd] {msg}");
                return 2;
            }
        };
    let write_allowlist =
        match config::parse_write_allowlist(std::env::var_os("ARCHMAP_WRITE_ALLOWLIST")) {
            Ok(w) => w,
            Err(msg) => {
                eprintln!("[archmapd] {msg}");
                return 2;
            }
        };
    // K8 扫描缓存根：ARCHMAP_CACHE_HOME 或缺省 <用户主目录>/.archmap/cache。
    let cache_home = archmap_core::cache::cache_root(std::env::var_os("ARCHMAP_CACHE_HOME"));
    // M2 个人记忆目录（PLAN §10-6 / §11.8-5 默认口径）：ARCHMAP_USER_MEMORY 或缺省 ~/.archmap/memory。
    let user_memory = match config::resolve_user_memory(
        std::env::var_os("ARCHMAP_USER_MEMORY"),
        std::env::var_os("USERPROFILE"),
    ) {
        Ok(h) => h,
        Err(msg) => {
            eprintln!("[archmapd] {msg}");
            return 2;
        }
    };
    // P9 skill 安装基准目录：ARCHMAP_SKILL_HOME 或缺省 %USERPROFILE%（测试一律注入临时目录）。
    let skill_home = match config::resolve_skill_home(
        std::env::var_os("ARCHMAP_SKILL_HOME"),
        std::env::var_os("USERPROFILE"),
    ) {
        Ok(h) => h,
        Err(msg) => {
            eprintln!("[archmapd] {msg}");
            return 2;
        }
    };
    let bound = match config::bind_with_fallback(opts.port) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("[archmapd] 无法监听 127.0.0.1：{e}");
            return 1;
        }
    };
    if let Some(reason) = &bound.fallback_reason {
        eprintln!(
            "[archmapd] 端口 {} 不可用（{reason}），已退让到 127.0.0.1:{}",
            opts.port, bound.port
        );
    }
    let kernel_url = format!("http://127.0.0.1:{}", bound.port);
    if let Err(e) = config::write_config(&home, &kernel_url) {
        eprintln!("[archmapd] 写回配置失败（{}）：{e}", home.display());
        return 1;
    }
    let state = Arc::new(state::AppState::new(
        home.clone(),
        kernel_url.clone(),
        cache_home,
        user_memory,
        skill_home,
        write_allowlist,
    ));
    let allowlist_text = match &state.write_allowlist {
        None => "-".to_string(),
        Some(list) => list.join(";"),
    };
    eprintln!(
        "[archmapd] ready {:.1}ms url={kernel_url} data_dir={} fallback={} allow_origins={} write_allowlist={}",
        started.elapsed().as_secs_f64() * 1000.0,
        home.display(),
        bound.fallback_reason.is_some(),
        if allowed_origins.is_empty() { "-".to_string() } else { allowed_origins.join(",") },
        allowlist_text,
    );
    http::serve(bound.listener, bound.port, allowed_origins, state);
    0
}
