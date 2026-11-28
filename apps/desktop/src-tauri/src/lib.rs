//! archmap 独立版壳（Tauri 2，PLAN D1/D11 + P8 桌面批）：
//! - 窗口加载 `ui/dist/web`（frontendDist，构建脚本 tools/build_desktop.py 先产 web 产物）；
//! - `--project <路径>`（可重复）→ 编进窗口初始 URL 的 `?project=` 查询（ui 已支持，自动 open）；
//!   第二实例同项目 → 追加 `?elsewhere=`（ui 落「已在另一窗口打开」提示，occupancy 登记）；
//! - 无参启动弹原生文件夹选择对话框（tauri-plugin-dialog；e2e 用 `--project` 绕开，D11）；
//! - demo 演示项目：`window.__spyhopDemoProject` 经 initialization_script 在页面脚本前注入
//!   （P7 留的双注入位之一，解析序见 [`resolve_demo_path`]）；缺位不注入，ui 给白话提示；
//! - 内核监督见 [`kernel`]（起 / health 校验 / invoke 代理 / 退出停内核）；
//! - LLM 配置与直连见 [`llm`]（dsh profile 检测 / 手填 / 测试连接 / 生成单轮直连）；
//! - 自动更新见 [`update`]（tauri-plugin-updater + NSIS/便携分路径）。

pub mod kernel;
pub mod llm;
pub mod occupancy;
pub mod update;

use std::path::{Path, PathBuf};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

/// 窗口 label（tauri.conf.json 未声明窗口，由代码创建以便初始 URL 携带查询参数）。
const MAIN: &str = "main";

pub fn run() {
    // 便携更新残骸清理（.old/.new；上一轮原子替换遗留，失败不阻塞启动）。
    if let Ok(exe) = std::env::current_exe() {
        update::cleanup_stale_portable(&exe);
    }

    let projects = collect_projects();
    let demo_script = resolve_demo_path()
        .map(|p| format!("window.__spyhopDemoProject={};", serde_json::to_string(&p.display().to_string()).unwrap_or_else(|_| "\"\"".into())));
    // 多窗口占用（P8）：登记本次项目并找出「已在另一窗口打开」的（登记表在 ARCHMAP_HOME）。
    let elsewhere = claim_elsewhere(&projects);
    let boot_query = with_elsewhere(query_of(&projects), elsewhere.first());

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // updater 2.10.1 无 init() 导出：Builder::new().build() 同语义（注册 + config 读入 + 命令面）。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            kernel::kernel_get,
            kernel::kernel_post,
            kernel::kernel_status,
            kernel::kernel_restart,
            kernel::kernel_set_url,
            llm::llm_status,
            llm::llm_save,
            llm::llm_test,
            llm::llm_complete,
            update::update_check,
            update::update_install,
        ])
        .setup(move |app| {
            // 内核监督：后台线程探测/接管/拉起（D2 首帧不阻塞——窗口创建（WebView2 初始化，
            // 冷启动的大头）不等内核；invoke 早于 boot 落地时在 kernel_get/post 内等待）。
            if std::env::var_os("ARCHMAP_BOOT_DEBUG").is_some() {
                eprintln!("[archmap:boot] setup 开始（线程即将拉起）");
            }
            std::thread::spawn(kernel::boot);

            // --project 直接编进初始 URL（WebviewUrl::App 经 url.join 拼接，query 原样保留）：
            // 前端 main.ts 读 location.search 自动 open，无二次加载。
            let url = match &boot_query {
                Some(q) => WebviewUrl::App(format!("index.html?{q}").into()),
                None => WebviewUrl::App("index.html".into()),
            };
            let mut builder = WebviewWindowBuilder::new(app, MAIN, url)
                .title("鲸瞰工作台 Spyhop")
                .inner_size(1600.0, 1000.0)
                .min_inner_size(1100.0, 720.0);
            // demo 注入（P8 收尾 P7 接线位）：initialization_script 在每次导航的页面脚本前执行，
            // 早于 ui 的 resolveDemoPath 读取——「打开演示项目」主 CTA 直达仓内种子仓。
            if let Some(script) = &demo_script {
                builder = builder.initialization_script(script.clone());
            }
            builder.build()?;

            if boot_query.is_none() {
                // 无参启动：弹原生文件夹选择；选完带查询导航（D11：人工用 dialog，e2e 用参数）。
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    use tauri_plugin_dialog::DialogExt;
                    let picked = handle
                        .dialog()
                        .file()
                        .blocking_pick_folder()
                        .and_then(|f| f.as_path().map(|p| p.to_path_buf()));
                    if let Some(dir) = picked {
                        if let Some(q) = query_of(&[dir.to_string_lossy().into_owned()]) {
                            navigate(&handle, &q);
                        }
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("archmap 桌面壳启动失败")
        .run(|_app, event| {
            if let RunEvent::Exit = event {
                kernel::shutdown_all();
                release_elsewhere();
            }
        });
}

/// 收集 `--project <路径>`（可重复；`--project=<路径>` 同义）。其余参数忽略（Tauri/WebView2 自用）。
fn collect_projects() -> Vec<String> {
    collect_projects_from(&std::env::args().skip(1).collect::<Vec<String>>())
}

fn collect_projects_from(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if let Some(v) = arg.strip_prefix("--project=") {
            out.push(v.to_string());
        } else if arg == "--project" {
            if let Some(v) = it.next() {
                out.push(v.clone());
            }
        }
    }
    out.into_iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
}

/// `?project=<enc>`（ui 的装载参数，app.ts `params.getAll('project')`）。
fn query_of(projects: &[String]) -> Option<String> {
    if projects.is_empty() {
        return None;
    }
    Some(
        projects
            .iter()
            .map(|p| format!("project={}", percent_encode(p)))
            .collect::<Vec<_>>()
            .join("&"),
    )
}

/// elsewhere 提示参数（P8）：`&elsewhere=<归一项目路径>`（取首个命中；ui 打开该项目时提示）。
fn with_elsewhere(query: Option<String>, elsewhere: Option<&String>) -> Option<String> {
    match (query, elsewhere) {
        (Some(q), Some(e)) => Some(format!("{q}&elsewhere={}", percent_encode(e))),
        (None, Some(e)) => Some(format!("elsewhere={}", percent_encode(e))),
        (q, None) => q,
    }
}

/// 文件夹对话框选完后带查询导航（页面此时早已加载完成）。
/// 幂等：页面已带查询时不动作。
fn navigate(handle: &tauri::AppHandle, query: &str) {
    if let Some(win) = handle.get_webview_window(MAIN) {
        let _ = win.eval(&format!(
            "if(!location.search) location.replace('index.html?{query}')"
        ));
    }
}

/// URL 查询百分号编码：保留 `A-Za-z0-9-_.~`（RFC 3986 非保留字符），其余 `%XX` 大写。
fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ---------------------------------------------------------------- demo 注入（P8 收尾 P7 接线位）

/// demo 种子仓判据：目录下有 `.archmap/features.json`（P7 预置协议全套）。
fn is_demo_repo(p: &Path) -> bool {
    p.join(".archmap").join("features.json").is_file()
}

/// 解析序（纯函数面 [`demo_candidates`]）：① `ARCHMAP_DEMO_PROJECT` 环境变量；② exe 同目录
/// `demo/whale-notes`（安装版 resources 布局）；③ dev 布局 `core/target/release → 仓根/demo`。
/// 三处都判种子仓标记，都没有 → None（不注入，ui 白话提示兜底）。
pub fn resolve_demo_path() -> Option<PathBuf> {
    let env_get = |k: &str| std::env::var(k).ok().map(PathBuf::from);
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    demo_candidates(&env_get, exe_dir.as_deref()).into_iter().find(|p| is_demo_repo(p))
}

fn demo_candidates(env_get: &dyn Fn(&str) -> Option<PathBuf>, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(p) = env_get("ARCHMAP_DEMO_PROJECT") {
        out.push(p);
    }
    if let Some(dir) = exe_dir {
        out.push(dir.join("demo").join("whale-notes"));
        // dev 布局：core/target/release/Spyhop.exe → 仓根 demo（三级向上）。
        out.push(dir.join("..").join("..").join("..").join("demo").join("whale-notes"));
    }
    out
}

// ---------------------------------------------------------------- 多窗口登记（P8）

/// 启动时登记本次项目；返回「已在另一窗口打开」的归一路径（首个命中进 ?elsewhere=）。
fn claim_elsewhere(projects: &[String]) -> Vec<String> {
    if projects.is_empty() {
        return Vec::new();
    }
    let home = match archmapd::config::resolve_home(std::env::var_os("ARCHMAP_HOME"), std::env::var_os("APPDATA")) {
        Ok(h) => h,
        Err(_) => return Vec::new(),
    };
    occupancy::claim(&home.join("open_windows.json"), std::process::id(), projects, &occupancy::pid_alive)
}

/// 退出释放自身登记（RunEvent::Exit；失败静默，死条目由下次启动清理）。
fn release_elsewhere() {
    if let Ok(home) = archmapd::config::resolve_home(std::env::var_os("ARCHMAP_HOME"), std::env::var_os("APPDATA")) {
        occupancy::release(&home.join("open_windows.json"), std::process::id());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_参数可重复且支持等号形态() {
        assert!(collect_projects_from(&[]).is_empty());
        assert_eq!(
            collect_projects_from(&["--project".into(), "D:\\a".into(), "--project=D:\\b".into(), "--other".into()]),
            vec!["D:\\a", "D:\\b"]
        );
        assert!(collect_projects_from(&["--project".into(), "  ".into(), "--project=".into()]).is_empty());
        assert_eq!(query_of(&[]), None);
        assert_eq!(
            query_of(&["D:\\a b\\c".into(), "D:\\x".into()]).unwrap(),
            format!("project={}&project={}", percent_encode("D:\\a b\\c"), percent_encode("D:\\x"))
        );
    }

    #[test]
    fn percent_encode_保留非保留字符() {
        assert_eq!(percent_encode("Az09-_.~"), "Az09-_.~");
        assert_eq!(percent_encode("D:\\a b"), "D%3A%5Ca%20b");
        assert_eq!(percent_encode("中文"), "%E4%B8%AD%E6%96%87");
    }

    #[test]
    fn elsewhere_参数只带首个命中且与_project_共存() {
        let e = occupancy::normalize_project("D:/Repo/P");
        assert_eq!(
            with_elsewhere(Some("project=x".into()), Some(&e)),
            Some(format!("project=x&elsewhere={}", percent_encode(&e)))
        );
        assert_eq!(with_elsewhere(None, Some(&e)), Some(format!("elsewhere={}", percent_encode(&e))));
        assert_eq!(with_elsewhere(Some("project=x".into()), None), Some("project=x".into()));
        assert_eq!(with_elsewhere(None, None), None);
    }

    #[test]
    fn demo_注入序_env_与两级布局_缺位不硬造() {
        let mk = |root: &Path| {
            let d = root.join("demo").join("whale-notes");
            std::fs::create_dir_all(d.join(".archmap")).unwrap();
            std::fs::write(d.join(".archmap").join("features.json"), "{}").unwrap();
            d
        };
        let fx = tempfile::tempdir().unwrap();
        let installed = mk(fx.path());
        let exe_dir = fx.path().join("app");
        std::fs::create_dir_all(&exe_dir).unwrap();
        let env = |k: &str| (k == "ARCHMAP_DEMO_PROJECT").then(|| installed.clone());
        let got = demo_candidates(&env, Some(&exe_dir));
        assert_eq!(got[0], installed, "env 最高优先");
        assert_eq!(got[1], exe_dir.join("demo").join("whale-notes"), "安装版 resources 布局候选在列");
        assert_eq!(got[2], exe_dir.join("..").join("..").join("..").join("demo").join("whale-notes"));
        // 就位布局②命中（exe 同目录 demo/whale-notes）。
        std::fs::create_dir_all(exe_dir.join("demo")).unwrap();
        let d2 = mk(&exe_dir);
        let _ = d2;
        assert_eq!(
            demo_candidates(&|_| None, Some(&exe_dir)).into_iter().find(|p| is_demo_repo(p)),
            Some(exe_dir.join("demo").join("whale-notes"))
        );
        // 全缺位 → None（不硬造路径）。
        let empty = tempfile::tempdir().unwrap();
        assert!(demo_candidates(&|_| None, Some(empty.path())).into_iter().find(|p| is_demo_repo(p)).is_none());
        assert!(demo_candidates(&|_| None, None).is_empty());
    }
}
