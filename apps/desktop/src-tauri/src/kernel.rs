//! 内核监督（PLAN D11）：壳自起 archmapd、health 校验、invoke 代理、退出停内核。
//!
//! - 数据目录（ARCHMAP_HOME）解析复用 `archmapd::config::resolve_home`——语义唯一权威在内核，
//!   壳不另写一份；环境已有 `ARCHMAP_HOME`（如 e2e 指向临时目录）时原样透传给子进程。
//! - 端口发现（D10）：先探测 `$ARCHMAP_HOME/config.json` 的 `kernel_url` 与缺省 8791；
//!   端口上已是健康 archmap 内核（`service:"archmap"` 且 `data_dir` 是本应用数据目录）则直接
//!   接管使用并标记「非己拉起」，退出时不停它；否则 spawn `archmapd --port <期望端口>`
//!   （内核被占时自行退让 127.0.0.1:0 并把实际地址写回 config.json），壳轮询 config.json
//!   与缺省端口直到 health 通过。
//! - 退出纪律：只 kill 自己 spawn 的 `Child`（handle 在手，不扫进程表）；接管的内核不动。
//! - 代理命令 `kernel_get` / `kernel_post` 是 ui tauri transport 的既定约定
//!   （ui/src/transport/tauri.ts，契约 §1「两个壳经各自的代理转发」）：resolve
//!   `{status, body}`（4xx/5xx 也 resolve，由前端按契约解析错误体），连不上 reject → 前端 KernelDown。

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use ureq::Agent;

/// 缺省端口（与 archmapd 一致，PLAN D10）。
const DEFAULT_PORT: u16 = 8791;
/// spawn 后等待内核就绪（health 通过）的期限；invoke 等待 boot 落地沿用同一期限。
const READY_TIMEOUT: Duration = Duration::from_secs(20);
/// 单次 health 探测的超时：内核就绪预算 ≤300ms（验收 5），探测期给 2s 余量。
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// invoke 代理的请求超时（graph 惰性首扫可能数秒）。
const PROXY_TIMEOUT: Duration = Duration::from_secs(60);

/// boot 状态机：窗口先开（D2 首帧不阻塞），内核在后台线程 spawn+health；
/// invoke 早于 boot 落地时在 [`with_supervisor`] 里等状态离开 `Pending`。
enum BootState {
    Pending,
    Ready(Option<Supervisor>),
}

/// 全局监督句柄：boot 线程落位，invoke 代理与退出钩子共用。
static SUPERVISOR: OnceLock<Arc<(Mutex<BootState>, Condvar)>> = OnceLock::new();

fn cell() -> &'static Arc<(Mutex<BootState>, Condvar)> {
    SUPERVISOR.get_or_init(|| Arc::new((Mutex::new(BootState::Pending), Condvar::new())))
}

/// 内核监督句柄。`child` 为 `Some` 表示内核由本壳拉起（退出时负责停止）。
pub struct Supervisor {
    base: String,
    agent: Agent,
    /// 探活专用短超时 agent（status 视图现查 health；与代理 agent 分开，超时口径不同）。
    probe: Agent,
    child: Option<std::process::Child>,
    /// 接管的既有内核（非己拉起），仅用于日志与界面说明。
    adopted: bool,
    /// 探活连续失败计数（成功清零；连续 2 次失败才判失联——防瞬时抖动误报）。
    misses: u32,
}

impl Supervisor {
    /// 探测 → 接管或拉起 → health 校验。失败时窗口照常打开，前端显示 KernelDown 引导
    /// （ui/src/app.ts 装载流程已有）；此处只返回 Err 并写 stderr 诊断。
    pub fn start() -> Result<Supervisor, String> {
        let home = archmapd::config::resolve_home(
            std::env::var_os("ARCHMAP_HOME"),
            std::env::var_os("APPDATA"),
        )
        .map_err(|e| format!("解析应用数据目录失败：{e}"))?;

        // 接管优先（D11）：候选 = config.json 的 kernel_url → 缺省 8791；
        // spawn 的期望端口沿用配置值（内核被占时自行退让并写回 config.json，D10）。
        let configured = read_configured_url(&home);
        let preferred = configured.as_deref().and_then(loopback_port);
        let mut candidates = Vec::new();
        if let Some(url) = &configured {
            candidates.push(url.clone());
        }
        candidates.push(format!("http://127.0.0.1:{DEFAULT_PORT}"));
        // 端口 0 不是可探测地址（D2 实测：ureq 对 :0 不快速失败，每次探测吃满 PROBE_TIMEOUT 2s
        // ——config.json 残留 `--port 0` 写回前的值时，探测期+轮询期各吃 2s，冷启动白增 4s）。
        candidates.retain(|b| loopback_port(b).map(|p| p != 0).unwrap_or(false));
        start_with(home, candidates, preferred)
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub fn adopted(&self) -> bool {
        self.adopted
    }

    /// 停内核：只停自己拉起的（D11「壳退出时只停自己拉起的 archmapd」）。
    pub fn shutdown(&mut self) {
        if let Some(mut child) = self.child.take() {
            let pid = child.id();
            let _ = child.kill();
            let _ = child.wait();
            eprintln!("[archmap] 已停止自拉起的内核（pid {pid}）");
        }
    }

    /// GET 代理：`Ok({status, body})`；连不上内核 → `Err`（前端映射 KernelDown）。
    pub fn get(&self, path: &str) -> Result<Value, String> {
        let resp = self
            .agent
            .get(&format!("{}{}", self.base, path))
            .call()
            .map_err(|e| format!("内核请求失败：{e}"))?;
        response_json(resp)
    }

    /// POST 代理：同 [`get`]。
    pub fn post(&self, path: &str, body: Value) -> Result<Value, String> {
        let resp = self
            .agent
            .post(&format!("{}{}", self.base, path))
            .send_json(body)
            .map_err(|e| format!("内核请求失败：{e}"))?;
        response_json(resp)
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn start_with(
    home: PathBuf,
    candidates: Vec<String>,
    preferred: Option<u16>,
) -> Result<Supervisor, String> {
    let t0 = Instant::now();
    let boot_debug = std::env::var_os("ARCHMAP_BOOT_DEBUG").is_some();
    let agent = probe_agent();
    for base in &candidates {
        if tcp_alive(base) && health_is_ours(&agent, base, &home) {
            eprintln!("[archmap] 端口上已有健康内核，接管使用：{base}");
            return Ok(Supervisor {
                base: base.clone(),
                agent: proxy_agent(),
                probe: probe_agent(),
                child: None,
                adopted: true,
                misses: 0,
            });
        }
    }
    if boot_debug {
        eprintln!("[archmap:boot] 候选探测耗时 {}ms（candidates={candidates:?}）", t0.elapsed().as_millis());
    }
    let port = preferred.unwrap_or(DEFAULT_PORT);
    let exe = kernel_exe_path().ok_or_else(|| "未找到 archmapd.exe（先构建内核：cargo build -p archmapd）".to_string())?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("--port").arg(port.to_string())
        .env("ARCHMAP_HOME", &home)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("archmapd 启动失败（{}）：{e}", exe.display()))?;
    eprintln!("[archmap] 已拉起 archmapd（pid {}，期望端口 {port}）", child.id());
    if boot_debug {
        eprintln!("[archmap:boot] spawn 返回 {}ms", t0.elapsed().as_millis());
    }

    // 内核自行退让端口后会把实际地址写回 config.json；轮询「缺省端口 + config.json 实时值」。
    // :0 候选同样跳过（同上，探测 :0 会吃满 2s 超时拖慢每轮轮询）。
    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        let mut try_bases = vec![format!("http://127.0.0.1:{DEFAULT_PORT}")];
        if let Some(configured) = read_configured_url(&home) {
            try_bases.insert(0, configured);
        }
        try_bases.retain(|b| loopback_port(b).map(|p| p != 0).unwrap_or(false));
        for base in &try_bases {
            if tcp_alive(base) && health_is_ours(&agent, base, &home) {
                if boot_debug {
                    eprintln!("[archmap:boot] health 通过 {}ms（try_bases={try_bases:?}）", t0.elapsed().as_millis());
                }
                return Ok(Supervisor {
                    base: base.clone(),
                    agent: proxy_agent(),
                    probe: probe_agent(),
                    child: Some(child),
                    adopted: false,
                    misses: 0,
                });
            }
        }
        if Instant::now() >= deadline {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("内核就绪超时（{READY_TIMEOUT:?}），已停止子进程"));
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}

/// 解析壳进程同目录的 archmapd.exe；debug 构建回退到 workspace 的 target/debug（AnyFind 同款）。
fn kernel_exe_path() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar = dir.join("archmapd.exe");
            if sidecar.is_file() {
                return Some(sidecar);
            }
        }
    }
    #[cfg(debug_assertions)]
    {
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../core/target/debug/archmapd.exe");
        if dev.is_file() {
            return Some(dev);
        }
    }
    None
}

/// `$ARCHMAP_HOME/config.json` 的 `kernel_url`（文件缺失/损坏 → None，不阻塞启动）。
fn read_configured_url(home: &std::path::Path) -> Option<String> {
    let bytes = std::fs::read(home.join("config.json")).ok()?;
    let url = serde_json::from_slice::<Value>(&bytes).ok()?.get("kernel_url")?.as_str()?.to_string();
    loopback_port(&url).map(|_| url)
}

/// 只认 loopback 地址（`http://127.0.0.1:n` / `http://localhost:n`），返回端口。
fn loopback_port(base: &str) -> Option<u16> {
    base.strip_prefix("http://127.0.0.1:")
        .or_else(|| base.strip_prefix("http://localhost:"))
        .and_then(|p| p.parse().ok())
}

/// 端口上有没有 TCP 监听（300ms 连接超时）。
/// D2 实测：ureq 对本机 refused 端口不快速失败（一次探测吃满 2s PROBE_TIMEOUT，候选期+轮询期
/// 各一次就把冷启动拖慢 ~4s）；std 层 connect 对 RST 是即时的，先用它预筛，再对真有监听的
/// 候选走 [`health_is_ours`]。附带效果：端口 0 永远连不上，天然的候选过滤。
fn tcp_alive(base: &str) -> bool {
    let Some(port) = loopback_port(base) else { return false };
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn probe_agent() -> Agent {
    ureq::AgentBuilder::new().timeout(PROBE_TIMEOUT).build()
}

fn proxy_agent() -> Agent {
    ureq::AgentBuilder::new().timeout(PROXY_TIMEOUT).build()
}

fn response_json(resp: ureq::Response) -> Result<Value, String> {
    let status = resp.status();
    let body: Value = resp
        .into_string()
        .map_err(|e| format!("读内核响应失败：{e}"))
        .and_then(|text| serde_json::from_str(&text).map_err(|e| format!("内核响应不是 JSON：{e}")))?;
    Ok(json!({ "status": status, "body": body }))
}

/// health 三样校验（D10）：`service:"archmap"` + `ok` + `data_dir` 是本应用数据目录。
/// data_dir 归一比较（大小写与斜杠方向不敏感），防把端口上别的服务误当内核。
fn health_is_ours(agent: &Agent, base: &str, home: &std::path::Path) -> bool {
    let Ok(resp) = agent.get(&format!("{base}/api/health")).call() else {
        return false;
    };
    let Ok(v) = resp.into_json::<Value>() else {
        return false;
    };
    let ok = v.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let service = v.get("service").and_then(Value::as_str).unwrap_or("");
    let data_dir = v.get("data_dir").and_then(Value::as_str).unwrap_or("");
    ok && service == "archmap" && norm_path(data_dir) == norm_path(&home.to_string_lossy())
}

fn norm_path(p: &str) -> String {
    p.to_lowercase().replace('/', "\\")
}

/* ============ invoke 代理命令（ui tauri transport 的既定约定） ============ */

fn with_supervisor<T>(f: impl FnOnce(&Supervisor) -> Result<T, String>) -> Result<T, String> {
    let (lock, cv) = &**cell();
    let guard = lock.lock().map_err(|_| "内核监督锁中毒".to_string())?;
    let guard = if matches!(*guard, BootState::Pending) {
        // 首帧不阻塞：窗口先开、内核后台起；invoke 到达早于 boot 落地时在此等它（上限同 READY_TIMEOUT）。
        let (guard, _timed_out) = cv
            .wait_timeout_while(guard, READY_TIMEOUT, |s| matches!(*s, BootState::Pending))
            .map_err(|_| "内核监督锁中毒".to_string())?;
        guard
    } else {
        guard
    };
    match &*guard {
        BootState::Ready(Some(sup)) => f(sup),
        BootState::Ready(None) => {
            Err("服务未启动（启动失败或已退出）。请重启鲸瞰工作台，或手动运行 archmapd。".to_string())
        }
        BootState::Pending => Err(format!(
            "内核启动超时（{READY_TIMEOUT:?}）。请重启鲸瞰工作台，或手动运行 archmapd。"
        )),
    }
}

#[tauri::command]
pub async fn kernel_get(path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || with_supervisor(|sup| sup.get(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kernel_post(path: String, body: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || with_supervisor(|sup| sup.post(&path, body)))
        .await
        .map_err(|e| e.to_string())?
}

/* ============ 设置页内核面（P8 桌面批：状态 / 一键重启 / 手动地址） ============ */

/// 内核状态视图（设置页「内核地址」区数据源）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct KernelStatusView {
    /// starting（boot 线程还在探/拉）| up | down。
    pub state: String,
    /// 实际生效地址（down/starting 时 None）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// true = 端口上是别人的健康内核被本壳接管（退出时不停它）。
    pub adopted: bool,
    pub healthy: bool,
    /// 白话一句话（UI 直接显示；不出现协议字段）。
    pub message: String,
}

/// 非阻塞现查（不等 boot 落地——starting 是合法状态，设置页显示「检测中」）。
/// Ready(Some) 时做真实探活（2026-11-23 实机验收 B4②修复）：不再拿「boot 时成功过」当
/// 「现在还活着」——子内核被强杀后壳侧如实转失联态，设置页给出「重启服务」自救入口。
fn status_now() -> KernelStatusView {
    let (lock, _cv) = &**cell();
    let mut guard = match lock.lock() {
        Ok(g) => g,
        Err(_) => {
            return KernelStatusView {
                state: "down".into(),
                url: None,
                adopted: false,
                healthy: false,
                message: "内核状态未知（监督锁不可用）——重启鲸瞰工作台。".into(),
            }
        }
    };
    match &mut *guard {
        BootState::Pending => KernelStatusView {
            state: "starting".into(),
            url: None,
            adopted: false,
            healthy: false,
            message: "正在检测/启动内置服务…".into(),
        },
        BootState::Ready(Some(sup)) => sup.status_view(),
        BootState::Ready(None) => KernelStatusView {
            state: "down".into(),
            url: None,
            adopted: false,
            healthy: false,
            message: "服务未启动（启动失败或已退出）——点「重启服务」再试一次。".into(),
        },
    }
}

impl Supervisor {
    /// 探活 + 状态视图（status_now 与单测共用）：
    /// ① 己拉起的子进程先查 `try_wait`（外部 taskkill 后立即 Some——最强证据，不等 health 抖动）；
    /// ② 其余（接管的内核 / 进程还在但口不应答）health 现探，连续 2 次失败才判失联（防瞬时抖动）。
    /// health 探测最长 PROBE_TIMEOUT，调用方必须在锁外或 spawn_blocking 里（本方法不持监督锁时安全）。
    pub fn status_view(&mut self) -> KernelStatusView {
        if let Some(child) = self.child.as_mut() {
            if child.try_wait().map(|s| s.is_some()).unwrap_or(false) {
                self.misses = 0;
                return KernelStatusView {
                    state: "down".into(),
                    url: None,
                    adopted: self.adopted,
                    healthy: false,
                    message: "内置服务已停止运行——点「重启服务」一键重新启动。".into(),
                };
            }
        }
        let alive = health_ok(&self.probe, &self.base);
        self.misses = if alive { 0 } else { self.misses.saturating_add(1) };
        if self.misses >= 2 {
            return KernelStatusView {
                state: "down".into(),
                url: None,
                adopted: self.adopted,
                healthy: false,
                message: "内置服务暂时不应答（服务没有响应）——点「重启服务」再试一次。".into(),
            };
        }
        KernelStatusView {
            state: "up".into(),
            url: Some(self.base.clone()),
            adopted: self.adopted,
            healthy: true,
            message: format!(
                "已连接 {}（{}）",
                self.base,
                if self.adopted { "接管已在运行的内核，关闭本窗口不会停它" } else { "本窗口拉起，关闭窗口会一并停止" }
            ),
        }
    }
}

/// health 现探（探活口径：`ok:true` 即算活着；不校验 data_dir——失联检测关心的是「还在不在」，
/// 不是「是不是我的」）。连接被拒（进程死了）即时 false；假死端口吃满 PROBE_TIMEOUT 后 false。
fn health_ok(agent: &Agent, base: &str) -> bool {
    let Ok(resp) = agent.get(&format!("{base}/api/health")).call() else {
        return false;
    };
    let Ok(v) = resp.into_json::<Value>() else {
        return false;
    };
    v.get("ok").and_then(Value::as_bool).unwrap_or(false)
}

/// 内核检测状态：探活含网络等待（最长 PROBE_TIMEOUT），放 spawn_blocking——不冻主线程。
#[tauri::command]
pub async fn kernel_status() -> KernelStatusView {
    tauri::async_runtime::spawn_blocking(status_now)
        .await
        .unwrap_or_else(|_| KernelStatusView {
            state: "down".into(),
            url: None,
            adopted: false,
            healthy: false,
            message: "内核状态查询失败——重启鲸瞰工作台。".into(),
        })
}

/// 停当前监督（只停自己拉起的子进程；接管的内核不动）→ 置 Pending → 重新 boot。
/// boot 失败时状态落 Ready(None)，前端拿到 down + 白话。
fn restart_blocking() -> Result<KernelStatusView, String> {
    {
        let (lock, cv) = &**cell();
        let guard = lock.lock().map_err(|_| "内核监督锁中毒".to_string());
        match guard {
            Ok(mut g) => {
                let taken = std::mem::replace(&mut *g, BootState::Pending);
                drop(g);
                cv.notify_all(); // 唤醒还在等 boot 的 invoke：看到 Pending 继续等新一轮
                if let BootState::Ready(Some(mut sup)) = taken {
                    sup.shutdown();
                }
            }
            Err(e) => return Err(e),
        }
    }
    boot();
    Ok(status_now())
}

/// 「内核一键重启」（设置页，失联态显示）：停己拉内核 → 重走探测/接管/拉起全链。
/// 接管的内核不会被停（退出纪律不变）——重启它等于重新探测接管同一份。
#[tauri::command]
pub async fn kernel_restart() -> Result<KernelStatusView, String> {
    tauri::async_runtime::spawn_blocking(restart_blocking)
        .await
        .map_err(|e| e.to_string())?
}

/// `$ARCHMAP_HOME/config.json` 写回 `kernel_url`（保留其余键；目录不存在则建）。
fn write_configured_url(home: &std::path::Path, url: &str) -> Result<(), String> {
    let path = home.join("config.json");
    let mut root: Value = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
        Err(_) => json!({}),
    };
    root["kernel_url"] = json!(url);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建数据目录失败：{e}"))?;
    }
    std::fs::write(&path, serde_json::to_string_pretty(&root).map_err(|e| e.to_string())? + "\n")
        .map_err(|e| format!("写 config.json 失败：{e}"))
}

/// 内核地址手动填写（设置页）：必须是 loopback（壳的探测/接管语义只认本机回环）；
/// 写进 config.json 后立即走一遍重启链生效。实际生效地址以返回的状态为准——
/// 旧内核若被接管且仍在旧地址，重启后状态如实显示旧地址（接管不杀别人的内核）。
#[tauri::command]
pub async fn kernel_set_url(url: String) -> Result<KernelStatusView, String> {
    let cleaned = url.trim().trim_end_matches('/').to_string();
    if loopback_port(&cleaned).is_none() {
        return Err(format!("内核地址必须是本机回环 http://127.0.0.1:端口 或 http://localhost:端口（收到：{url}）"));
    }
    let home = archmapd::config::resolve_home(std::env::var_os("ARCHMAP_HOME"), std::env::var_os("APPDATA"))
        .map_err(|e| format!("解析应用数据目录失败：{e}"))?;
    write_configured_url(&home, &cleaned)?;
    tauri::async_runtime::spawn_blocking(restart_blocking)
        .await
        .map_err(|e| e.to_string())?
}

/* ============ setup / 退出钩子 ============ */

/// 启动监督并落位全局句柄（D2 起在后台线程执行，窗口创建不等它）；
/// 失败不阻塞窗口（invoke 醒来得到 KernelDown 引导）。
pub fn boot() {
    let sup = Supervisor::start();
    match &sup {
        Ok(s) => eprintln!(
            "[archmap] 内核就绪：{}（{}）",
            s.base(),
            if s.adopted() { "接管既有内核，退出时不停止" } else { "本壳拉起，退出时停止" }
        ),
        Err(e) => eprintln!("[archmap] {e}"),
    }
    let (lock, cv) = &**cell();
    if let Ok(mut guard) = lock.lock() {
        *guard = BootState::Ready(sup.ok());
        cv.notify_all();
    }
}

/// 退出时停内核（RunEvent::Exit 钩子调用；幂等）。
pub fn shutdown_all() {
    let (lock, cv) = &**cell();
    if let Ok(mut guard) = lock.lock() {
        let taken = std::mem::replace(&mut *guard, BootState::Ready(None));
        if let BootState::Ready(Some(mut sup)) = taken {
            sup.shutdown();
        }
        cv.notify_all(); // 唤醒仍在等待 boot 的 invoke：看到 Ready(None) 立即报 KernelDown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_port_只认_127_0_0_1_与_localhost() {
        assert_eq!(loopback_port("http://127.0.0.1:8791"), Some(8791));
        assert_eq!(loopback_port("http://localhost:9"), Some(9));
        assert_eq!(loopback_port("http://example.com:80"), None);
        assert_eq!(loopback_port("http://127.0.0.1:x"), None);
        // :0 能解析但不可探测——候选过滤用 `p != 0` 剔除（D2：探测 :0 吃满 PROBE_TIMEOUT）。
        assert_eq!(loopback_port("http://127.0.0.1:0"), Some(0));
    }

    #[test]
    fn tcp_alive_预筛_refused_端口与端口_0() {
        assert!(!tcp_alive("http://127.0.0.1:0")); // 端口 0：不可连（候选过滤）
        assert!(!tcp_alive("http://example.com:80")); // 非 loopback：直接 false
        // 本机随机无监听端口：refused 即时返回 false（不挂 PROBE_TIMEOUT）
        assert!(!tcp_alive("http://127.0.0.1:9"), "9 端口通常无监听（discard）");
        // 有监听的端口：临时 bind 一个，必须判真（接管路径依赖它）
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(tcp_alive(&format!("http://127.0.0.1:{port}")));
    }

    #[test]
    fn norm_path_大小写与斜杠不敏感() {
        assert_eq!(norm_path("C:/a/B"), norm_path("c:\\a\\b"));
    }

    /// 构造探活测试用的监督句柄（base 指向无监听端口：health 立即 refused）。
    fn probe_sup(child: Option<std::process::Child>) -> Supervisor {
        Supervisor {
            base: "http://127.0.0.1:9".into(),
            agent: proxy_agent(),
            probe: probe_agent(),
            child,
            adopted: false,
            misses: 0,
        }
    }

    #[test]
    fn status_探活_子进程已退出立即报失联() {
        // 外部强杀的替身：spawn 一个立即退出的子进程（B4② 回归：壳不能再拿「boot 时成功过」
        // 当「现在还活着」——设置页必须转失联态给自救入口）。
        let mut child = std::process::Command::new("cmd").args(["/C", "exit 0"]).spawn().unwrap();
        let mut exited = false;
        for _ in 0..100 {
            if child.try_wait().map(|s| s.is_some()).unwrap_or(false) {
                exited = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(exited, "测试子进程应已退出");
        let mut sup = probe_sup(Some(child));
        let v = sup.status_view();
        assert_eq!(v.state, "down");
        assert!(!v.healthy);
        assert!(v.url.is_none());
        assert!(v.message.contains("重启服务"), "失联白话必须给自救入口（got: {}）", v.message);
    }

    #[test]
    fn status_探活_健康health_保持up_连续失败两次才判失联() {
        let mut sup = probe_sup(None);
        // 第一次探测失败（127.0.0.1:9 refused）：防抖不误报，仍 up。
        let v1 = sup.status_view();
        assert!(v1.healthy, "单次探活失败不该立即报失联（防瞬时抖动）");
        // 第二次仍失败：如实判失联。
        let v2 = sup.status_view();
        assert_eq!(v2.state, "down");
        assert!(!v2.healthy);
        // 探活成功清零计数：恢复后回到 up。
        sup.misses = 1;
        // 用一个真监听的端口演「恢复」：bind 临时 listener。
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        sup.base = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        // TCP 通但不是 archmap health → health_ok=false（仍是失联口径，如实）。
        let v3 = sup.status_view();
        assert!(!v3.healthy, "只有 health ok:true 才算活着（got: {}）", v3.message);
    }

    #[test]
    fn status_探活_真内核_spawn_强杀后转失联() {
        // 真链路：拉起同款 archmapd（dev 路径），health 通 → up；外部 kill → 立即 down。
        let Some(exe) = kernel_exe_path() else {
            eprintln!("[skip] 未找到 archmapd.exe（先 cargo build -p archmapd）——真内核探活链路跳过");
            return;
        };
        let home = tempfile::tempdir().unwrap();
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let mut cmd = std::process::Command::new(&exe);
        cmd.arg("--port").arg(port.to_string())
            .env("ARCHMAP_HOME", home.path())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let child = cmd.spawn().expect("archmapd 应能拉起");
        let base = format!("http://127.0.0.1:{port}");
        let mut sup = Supervisor {
            base: base.clone(),
            agent: proxy_agent(),
            probe: probe_agent(),
            child: Some(child),
            adopted: false,
            misses: 0,
        };
        // 等 health 就绪（≤10s），随后 status_view 必须 up。
        let agent = probe_agent();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut ready = false;
        while Instant::now() < deadline {
            if health_ok(&agent, &base) {
                ready = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        assert!(ready, "archmapd（:{port}）应在 10s 内 health 就绪");
        let up = sup.status_view();
        assert!(up.healthy && up.state == "up", "健康内核应报 up（got: {}）", up.message);
        assert_eq!(up.url.as_deref(), Some(base.as_str()));
        // 外部强杀（taskkill 同款）：child.handle 失效由 try_wait 捕获——立即转失联。
        let pid = sup.child.as_ref().unwrap().id();
        subprocess_kill(pid);
        let mut killed = false;
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            let v = sup.status_view();
            if !v.healthy {
                assert_eq!(v.state, "down");
                assert!(v.message.contains("重启服务"), "失联白话给自救入口（got: {}）", v.message);
                killed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        assert!(killed, "强杀后 status_view 应转失联态");
    }

    /// 测试内杀进程（TerminateProcess；与外部 taskkill /F 同效，只收本测试 spawn 的 pid）。
    fn subprocess_kill(pid: u32) {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).output();
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
        }
    }
}
