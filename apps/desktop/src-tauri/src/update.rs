//! 自动更新（P8 桌面批，拍板翻案=必做）：tauri-plugin-updater 接入 + 分安装形态的更新。
//!
//! - 检查：插件 Updater API（`updater_builder().endpoints(...).build()?.check()`）——端点
//!   缺省取 tauri.conf.json `plugins.updater.endpoints[0]`，`ARCHMAP_UPDATE_ENDPOINT` 环境变量
//!   可覆盖（本地 mock/自检用）。远端是 `latest.json`（静态清单：version/pub_date/notes/
//!   platforms.{target}.{url,signature}），新版本判定（semver 大于当前）由插件做。
//! - 安装形态：**NSIS 安装版**（exe 目录有 `Uninstall*.exe`）走插件原生路径
//!   `download_and_install`（下载+验签+静默跑安装器；`windows.installMode=passive`）；
//!   **便携版**走自实现：读 latest.json 的 `windows-x86_64-portable` 条目 → 下载 →
//!   minisign 验签（同一把公钥，算法与插件 verify_signature 一致）→ 当前 exe 重命名为
//!   `.old`、新 exe 原子就位 → 拉起新 exe → 旧进程退出（下次启动清理 `.old`）。
//!   边界如实：便携替换只换主程序 Spyhop.exe，同目录 archmapd.exe 内核不在替换范围
//!   （内核更新走安装版或手动）。
//! - 测试隔离：模式判定/清单解析/原子替换文件步全是带参纯函数（tempfile 单测）；
//!   网络与安装动作只在命令层真发。`ARCHMAP_UPDATE_MODE` 可强制指定形态（e2e 用）。

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// 当前版本（Cargo 包版本 = tauri.conf version，0.1.0 首发线）。
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// 更新检查结果（设置页「检查更新」与启动静默检查共用）。
#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckView {
    pub available: bool,
    pub current: String,
    /// 远端新版本号（available=false 时 None）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    /// 本机安装形态：nsis | portable。
    pub mode: String,
    /// 当前形态对应的下载地址（UI 展示用）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// 检查失败原因（端点未配/网络失败/清单不合法）；available=false 且有值时 UI 显示它。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// tauri.conf `plugins.updater` 里的 pubkey 与首个端点（app.config() 运行时读取）。
fn updater_conf(app: &AppHandle) -> (Option<String>, Option<String>) {
    let plugins = &app.config().plugins.0;
    let Some(u) = plugins.get("updater") else { return (None, None) };
    let pubkey = u.get("pubkey").and_then(|v| v.as_str()).map(|s| s.to_string());
    let endpoint = u
        .get("endpoints")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    (pubkey, endpoint)
}

/// 本机安装形态判定：exe 同目录有 `Uninstall*.exe` = NSIS 安装版；否则便携版。
/// `ARCHMAP_UPDATE_MODE` 显式指定（nsis|portable）时以它为准（e2e/自检用）。
pub fn detect_install_mode(exe_dir: &Path, env_get: &dyn Fn(&str) -> Option<String>) -> String {
    if let Some(m) = env_get("ARCHMAP_UPDATE_MODE") {
        let m = m.trim().to_ascii_lowercase();
        if m == "nsis" || m == "portable" {
            return m;
        }
    }
    nsis_marker(exe_dir).map(|_| "nsis".to_string()).unwrap_or_else(|| "portable".to_string())
}

/// exe 目录里的 NSIS 卸载器（`Uninstall*.exe`）；没有 = 便携。
fn nsis_marker(exe_dir: &Path) -> Option<PathBuf> {
    let rd = std::fs::read_dir(exe_dir).ok()?;
    rd.flatten()
        .find(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            name.starts_with("uninstall") && name.ends_with(".exe")
        })
        .map(|e| e.path())
}

/// latest.json 里本机形态对应条目的解析（纯函数）：
/// nsis → 顶层 `windows-x86_64`；portable → 优先 `windows-x86_64-portable`，缺省回退
/// `windows-x86_64`（回退形态如实报 fallback=true，调用方提示「将转入安装版更新」）。
fn platform_entry(
    platforms: &Value,
    mode: &str,
) -> Option<(String, String, bool)> {
    let get = |key: &str| -> Option<(String, String)> {
        let e = platforms.get(key)?;
        let url = e.get("url")?.as_str()?.to_string();
        let sig = e.get("signature")?.as_str()?.to_string();
        (!url.is_empty() && !sig.is_empty()).then_some((url, sig))
    };
    match mode {
        "portable" => match get("windows-x86_64-portable") {
            Some((url, sig)) => Some((url, sig, false)),
            None => get("windows-x86_64").map(|(url, sig)| (url, sig, true)),
        },
        _ => get("windows-x86_64").map(|(url, sig)| (url, sig, false)),
    }
}

/// base64 包的 minisign 签名验签（与 tauri-plugin-updater verify_signature 同算法：
/// latest.json 的 signature 字段与 config 的 pubkey 都是 base64 包着的 minisign 文本，
/// base64 解码后是 `minisign.pub` / 签名文件的原始文本，两行制）。
pub fn verify_signature(data: &[u8], signature_b64: &str, pubkey_b64: &str) -> Result<(), String> {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let pub_text = b64
        .decode(pubkey_b64.trim())
        .map_err(|e| format!("公钥不是合法 base64：{e}"))?;
    let pub_text = std::str::from_utf8(&pub_text).map_err(|_| "公钥不是合法 UTF-8".to_string())?;
    let pub_key = minisign_verify::PublicKey::decode(pub_text)
        .map_err(|e| format!("公钥解析失败（minisign 格式）：{e}"))?;
    let sig_text = b64
        .decode(signature_b64.trim())
        .map_err(|e| format!("签名不是合法 base64：{e}"))?;
    let sig_text = std::str::from_utf8(&sig_text).map_err(|_| "签名不是合法 UTF-8".to_string())?;
    let sig = minisign_verify::Signature::decode(sig_text)
        .map_err(|e| format!("签名解析失败（minisign 格式）：{e}"))?;
    pub_key
        .verify(data, &sig, true)
        .map_err(|_| "更新包签名校验失败——文件与发布签名不匹配，已放弃替换。".to_string())
}

/// 便携版原子替换的文件步（纯 fs，spawn 在调用方）：新内容写 `*.exe.new` → 当前 exe
/// 改名 `*.exe.old`（Windows 允许改名运行中的映像）→ `.new` 原子就位 → 留 `.old` 待
/// 下次启动清理。任何一步失败都尽量回滚（`.new` 删除），原 exe 不受损。
pub fn apply_portable_files(new_bytes: &[u8], exe: &Path) -> Result<(), String> {
    let new_path = exe.with_extension("exe.new");
    let old_path = exe.with_extension("exe.old");
    std::fs::write(&new_path, new_bytes).map_err(|e| format!("写新版本失败（{}）：{e}", new_path.display()))?;
    match std::fs::rename(exe, &old_path) {
        Ok(()) => {}
        Err(e) => {
            let _ = std::fs::remove_file(&new_path);
            return Err(format!("当前程序改名失败（{} → {}）：{e}", exe.display(), old_path.display()));
        }
    }
    if let Err(e) = std::fs::rename(&new_path, exe) {
        // 回滚：把 .old 改回原名，尽量不留残局。
        let _ = std::fs::rename(&old_path, exe);
        let _ = std::fs::remove_file(&new_path);
        return Err(format!("新版本就位失败：{e}"));
    }
    Ok(())
}

/// 启动清理：上一次便携更新留下的 `Spyhop.exe.old` / `.new` 残骸（失败不阻塞启动）。
pub fn cleanup_stale_portable(exe: &Path) {
    for p in [exe.with_extension("exe.old"), exe.with_extension("exe.new")] {
        if p.is_file() {
            let _ = std::fs::remove_file(&p);
        }
    }
}

async fn run_check(app: &AppHandle) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let (_, configured) = updater_conf(app);
    let endpoint = std::env::var("ARCHMAP_UPDATE_ENDPOINT")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or(configured)
        .ok_or_else(|| "未配置更新端点——先在 tauri.conf.json plugins.updater.endpoints 里指向发布源（或用 ARCHMAP_UPDATE_ENDPOINT 临时指定）。".to_string())?;
    let url = url::Url::parse(endpoint.trim()).map_err(|e| format!("更新端点不是合法 URL：{e}"))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| format!("检查更新失败：{e}"))
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateCheckView, String> {
    let exe = std::env::current_exe().map_err(|e| format!("定位当前程序失败：{e}"))?;
    let env_get = |k: &str| std::env::var(k).ok();
    let mode = detect_install_mode(exe.parent().unwrap_or(Path::new(".")), &env_get);
    let base = UpdateCheckView { available: false, current: CURRENT_VERSION.to_string(), version: None, notes: None, mode: mode.clone(), url: None, error: None };
    match run_check(&app).await {
        Err(e) => Ok(UpdateCheckView { error: Some(e), ..base }),
        Ok(None) => Ok(base),
        Ok(Some(update)) => {
            let (url, fallback) = match platform_entry(&update.raw_json.get("platforms").cloned().unwrap_or(Value::Null), &mode) {
                Some((u, _sig, fb)) => (Some(u), fb),
                None => (None, false),
            };
            Ok(UpdateCheckView {
                available: true,
                current: update.current_version.clone(),
                version: Some(update.version.clone()),
                notes: update.body.clone(),
                mode,
                url,
                error: fallback.then(|| "更新源没有便携版条目——将改用安装版产物（NSIS 安装器）。".to_string()),
            })
        }
    }
}

/// 安装：NSIS = 插件 download_and_install（验签+静默安装器，随后进程退出由安装器重启）；
/// 便携 = 下载 portable 条目 → 验签 → 原子替换 → 拉起新 exe → 本进程退出。
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|e| format!("定位当前程序失败：{e}"))?;
    let env_get = |k: &str| std::env::var(k).ok();
    let mode = detect_install_mode(exe.parent().unwrap_or(Path::new(".")), &env_get);
    let Some(update) = run_check(&app).await? else {
        return Err(format!("已是最新版本 v{CURRENT_VERSION}，没有可安装的更新。"));
    };
    let (pubkey, _) = updater_conf(&app);
    let pubkey = std::env::var("ARCHMAP_UPDATE_PUBKEY").ok().filter(|s| !s.is_empty()).or(pubkey);
    let platforms = update.raw_json.get("platforms").cloned().unwrap_or(Value::Null);

    if mode == "nsis" {
        // 插件原生路径：下载（内部验签，公钥来自 plugins.updater.pubkey）→ 静默跑 NSIS。
        // install 内部 std::process::exit(0)：本命令不会正常返回——UI 按「即将退出」对待。
        if pubkey.is_none() {
            return Err("未配置更新公钥（先运行 tools/gen_update_keys.py 写入 tauri.conf.json）。".into());
        }
        let (_url, fallback) = platform_entry(&platforms, "nsis").map(|(u, _s, f)| (u, f)).unwrap_or((String::new(), false));
        if fallback {
            return Err("更新源缺少 NSIS 安装版条目（windows-x86_64），无法安装版升级。".into());
        }
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| format!("下载或运行安装器失败：{e}"))?;
        // 到不了这里（install 内部退出）；防御性返回。
        return Ok(serde_json::json!({ "ok": true, "message": "安装器已启动，应用即将退出。" }));
    }

    // 便携版：下载 portable 条目 → 自验签 → 原子替换 → 拉起新 exe → 退出。
    let Some((url, sig, _fallback)) = platform_entry(&platforms, "portable") else {
        return Err("更新源没有可用的 Windows 条目，便携版升级中止。".into());
    };
    let Some(pubkey) = pubkey else {
        return Err("未配置更新公钥（先运行 tools/gen_update_keys.py 写入 tauri.conf.json）。".into());
    };
    let download_url = url.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(600))
            .build()
            .map_err(|e| format!("HTTP 客户端构建失败：{e}"))?;
        let resp = client
            .get(&download_url)
            .header("Accept", "application/octet-stream")
            .send()
            .map_err(|e| format!("下载新版本失败（{download_url}）：{e}"))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(format!("下载新版本失败：HTTP {status}"));
        }
        let total = resp.content_length();
        let mut buf: Vec<u8> = Vec::with_capacity(total.unwrap_or(0).max(0) as usize);
        use std::io::Read as _;
        let mut resp = resp;
        resp.read_to_end(&mut buf).map_err(|e| format!("读取下载内容失败：{e}"))?;
        Ok(buf)
    })
    .await
    .map_err(|e| e.to_string())??;
    verify_signature(&bytes, &sig, &pubkey)?;
    apply_portable_files(&bytes, &exe)?;
    // 拉起新 exe（透传当前命令行参数）；拉不起来不回滚——旧映像仍在跑，提示手动启动。
    let args: Vec<String> = std::env::args().skip(1).collect();
    let spawn_note = match std::process::Command::new(&exe).args(&args).spawn() {
        Ok(_) => "新版本已启动".to_string(),
        Err(e) => format!("新版本已替换，但自动重启失败（{e}）——请手动启动"),
    };
    let message = format!("{spawn_note}（便携版更新只替换主程序；内核 archmapd.exe 不在替换范围，随安装版更新）。正在退出旧进程…");
    let payload = serde_json::json!({ "ok": true, "message": message, "version": update.version });
    app.exit(0); // RunEvent::Exit → 停自拉内核 → 进程退出
    Ok(payload)
}

// ---------------------------------------------------------------- 单测（纯函数面）

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn 安装形态判定_卸载器即nsis_否则便携() {
        let fx = tempfile::tempdir().unwrap();
        assert_eq!(detect_install_mode(fx.path(), &no_env), "portable");
        fs::write(fx.path().join("Uninstall Spyhop.exe"), b"x").unwrap();
        assert_eq!(detect_install_mode(fx.path(), &no_env), "nsis");
        // 显式覆盖最高优先（大小写不敏感）；非法值忽略。
        let env = |k: &str| (k == "ARCHMAP_UPDATE_MODE").then(|| "PORTABLE".to_string());
        assert_eq!(detect_install_mode(fx.path(), &env), "portable");
        let bad = |k: &str| (k == "ARCHMAP_UPDATE_MODE").then(|| "bogus".to_string());
        assert_eq!(detect_install_mode(fx.path(), &bad), "nsis");
    }

    #[test]
    fn 平台条目解析_便携优先回退安装版() {
        let platforms = serde_json::json!({
            "windows-x86_64": {"signature": "sigA", "url": "https://x/setup.exe"},
            "windows-x86_64-portable": {"signature": "sigB", "url": "https://x/portable.exe"},
        });
        assert_eq!(platform_entry(&platforms, "nsis"), Some(("https://x/setup.exe".into(), "sigA".into(), false)));
        assert_eq!(platform_entry(&platforms, "portable"), Some(("https://x/portable.exe".into(), "sigB".into(), false)));
        // 无 portable 条目 → 回退安装版并标 fallback。
        let only_setup = serde_json::json!({ "windows-x86_64": {"signature": "s", "url": "u"} });
        assert_eq!(platform_entry(&only_setup, "portable"), Some(("u".into(), "s".into(), true)));
        // 缺 signature/空值一律不算条目。
        let broken = serde_json::json!({ "windows-x86_64": {"url": "u"} });
        assert_eq!(platform_entry(&broken, "nsis"), None);
        assert_eq!(platform_entry(&serde_json::Value::Null, "nsis"), None);
    }

    #[test]
    fn 验签_坏base64与坏公钥如实报错() {
        assert!(verify_signature(b"x", "!!not-base64!!", "YWJj").is_err());
        assert!(verify_signature(b"x", "YWJj", "!!not-base64!!").is_err());
        // 合法 base64 但不是 minisign 公钥 → 解析失败（不 panic）。
        assert!(verify_signature(b"x", "YWJj", "YWJj").is_err());
    }

    #[test]
    fn 原子替换文件步_新旧就位与失败回滚() {
        let fx = tempfile::tempdir().unwrap();
        let exe = fx.path().join("Spyhop.exe");
        fs::write(&exe, b"old-image").unwrap();
        apply_portable_files(b"new-image", &exe).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"new-image", "新版本已就位");
        assert_eq!(fs::read(exe.with_extension("exe.old")).unwrap(), b"old-image", "旧映像留 .old 待启动清理");
        assert!(!exe.with_extension("exe.new").exists());
        // 再替换一轮（.old 被覆盖为上一次的新映像）。
        apply_portable_files(b"newer-image", &exe).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"newer-image");
        // 目标目录不存在 → 写新失败，原 exe 不动。
        let missing = fx.path().join("no-such-dir").join("Spyhop.exe");
        assert!(apply_portable_files(b"x", &missing).is_err());
    }

    #[test]
    fn 启动清理_残骸文件删除() {
        let fx = tempfile::tempdir().unwrap();
        let exe = fx.path().join("Spyhop.exe");
        fs::write(&exe, b"cur").unwrap();
        fs::write(exe.with_extension("exe.old"), b"stale").unwrap();
        fs::write(exe.with_extension("exe.new"), b"partial").unwrap();
        cleanup_stale_portable(&exe);
        assert!(exe.is_file());
        assert!(!exe.with_extension("exe.old").exists());
        assert!(!exe.with_extension("exe.new").exists());
    }
}
