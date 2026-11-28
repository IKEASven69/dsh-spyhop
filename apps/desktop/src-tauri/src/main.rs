// 隐藏 release 模式下的控制台窗口（Windows）。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    {
        let t0 = std::time::Instant::now();
        kill_zombie_webviews();
        // ARCHMAP_BOOT_DEBUG=1 时向 stderr 打冷启动分解时刻（D2 e2e 归因用；平时零输出）。
        if std::env::var_os("ARCHMAP_BOOT_DEBUG").is_some() {
            eprintln!("[archmap:boot] 僵尸清理耗时 {}ms", t0.elapsed().as_millis());
        }
    }
    archmap_desktop_lib::run()
}

/// 启动前清理本应用 profile 的僵尸 WebView2 进程（AnyFind main.rs 先例，PLAN 风险 10）。
/// 背景：异常退出可能留下持有 WebView2 用户数据目录（EBWebView）锁的孤儿 msedgewebview2，
/// 新实例创建 webview 时报 0x800700AA（资源使用中）崩溃。仅在无任何本应用实例运行时清理
/// （有实例则这些 webview 属于它，不能动）。
#[cfg(windows)]
fn kill_zombie_webviews() {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "archmap-desktop-zombie-guard\0".encode_utf16().collect();
    let h = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
    if h.is_null() {
        return;
    }
    // 互斥体已被持有 = 另一个实例正在运行 → 它的 webview 不是僵尸
    let already_running = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    if already_running {
        unsafe { CloseHandle(h) };
        return;
    }

    let mut sys = sysinfo::System::new();
    // 只刷新本清理需要的字段（name 恒取 + cmd）：全量刷新在进程多的机器上要几百毫秒，
    // 这段在窗口创建之前串行跑——直接吃进冷启动（D2 计时口径 spawn→CDP 就绪）。
    sys.refresh_processes_specifics(
        sysinfo::ProcessRefreshKind::new()
            .with_cmd(sysinfo::UpdateKind::Always)
            .without_memory()
            .without_cwd()
            .without_root()
            .without_environ()
            .without_exe(),
    );
    let mut killed = 0u32;
    for (_pid, p) in sys.processes() {
        if !p.name().eq_ignore_ascii_case("msedgewebview2.exe") {
            continue;
        }
        // WebView2 用户数据目录以 identifier（app.archmap.desktop）命名，只清自己的 profile。
        if p.cmd().join(" ").contains("app.archmap.desktop") && p.kill() {
            killed += 1;
        }
    }
    if killed > 0 {
        eprintln!("[archmap] 清理僵尸 WebView2 进程 {killed} 个");
    }
    // 注意：不 CloseHandle —— HANDLE 是裸指针（无 Drop），只要不显式关闭，
    // 互斥体就持有到进程退出，防止后启动的第二实例把本实例的活跃 webview 误当僵尸清理。
}
