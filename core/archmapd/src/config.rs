//! 启动配置：命令行参数、应用数据目录（ARCHMAP_HOME）、端口绑定与退让、config.json 写回（PLAN D10）。

use std::ffi::OsString;
use std::io;
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener};
use std::path::{Path, PathBuf};

use archmap_core::fsutil::write_atomic;
use serde_json::{Map, Value};

/// 缺省端口（避开 3080/8155 禁区与 8790/8139/5173/3180/52155 已知占用）。
pub const DEFAULT_PORT: u16 = 8791;
pub const CONFIG_FILE: &str = "config.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Options {
    pub port: u16,
}

pub fn parse_args(args: &[String]) -> Result<Options, String> {
    let mut port = DEFAULT_PORT;
    let mut it = args.iter().skip(1);
    while let Some(arg) = it.next() {
        if arg == "--port" {
            let v = it.next().ok_or("--port 缺少取值")?;
            port = parse_port(v)?;
        } else if let Some(v) = arg.strip_prefix("--port=") {
            port = parse_port(v)?;
        } else {
            return Err(format!("未知参数：{arg}"));
        }
    }
    Ok(Options { port })
}

fn parse_port(v: &str) -> Result<u16, String> {
    v.parse::<u16>().map_err(|_| format!("端口非法：{v}"))
}

/// 应用数据根目录：`ARCHMAP_HOME`（非空）优先，否则 `%APPDATA%/archmap`。
/// 只做路径解析，不读环境变量（由调用方传入），便于测试且避免并行测试改环境变量的竞态。
pub fn resolve_home(
    archmap_home: Option<OsString>,
    appdata: Option<OsString>,
) -> Result<PathBuf, String> {
    let chosen = match (
        archmap_home.filter(|h| !h.is_empty()),
        appdata.filter(|a| !a.is_empty()),
    ) {
        (Some(h), _) => PathBuf::from(h),
        (None, Some(a)) => PathBuf::from(a).join("archmap"),
        (None, None) => return Err("未设置 ARCHMAP_HOME，且无法取得 %APPDATA%".into()),
    };
    std::path::absolute(&chosen).map_err(|e| format!("无法解析数据目录 {}：{e}", chosen.display()))
}

/// 个人记忆目录（M2 第 3 轮，PLAN §10-6 / §11.8-5 默认口径）：`ARCHMAP_USER_MEMORY`（非空）优先，
/// 否则 `%USERPROFILE%/.archmap/memory`（原型 :2162 同款「跟人走」目录）。
/// 只做路径解析，不读环境变量（由调用方传入，同 resolve_home 的测试友好口径）。
pub fn resolve_user_memory(
    user_memory_env: Option<OsString>,
    userprofile: Option<OsString>,
) -> Result<PathBuf, String> {
    let chosen = match (
        user_memory_env.filter(|h| !h.is_empty()),
        userprofile.filter(|a| !a.is_empty()),
    ) {
        (Some(h), _) => PathBuf::from(h),
        (None, Some(a)) => PathBuf::from(a).join(".archmap").join("memory"),
        (None, None) => return Err("未设置 ARCHMAP_USER_MEMORY，且无法取得 %USERPROFILE%".into()),
    };
    std::path::absolute(&chosen)
        .map_err(|e| format!("无法解析个人记忆目录 {}：{e}", chosen.display()))
}

/// skill 安装基准目录（0.2.0 P9）：`ARCHMAP_SKILL_HOME`（非空）优先，否则 `%USERPROFILE%`。
/// 各家工具的技能目录（`.claude`/`.zcode`/`.dsh`/`.agents`）从这里解析——测试注入临时目录
/// 隔离真写，缺省跟用户主目录走。只做路径解析，不读环境变量（由调用方传入，同上口径）。
pub fn resolve_skill_home(
    skill_home_env: Option<OsString>,
    userprofile: Option<OsString>,
) -> Result<PathBuf, String> {
    let chosen = match (
        skill_home_env.filter(|h| !h.is_empty()),
        userprofile.filter(|a| !a.is_empty()),
    ) {
        (Some(h), _) => PathBuf::from(h),
        (None, Some(a)) => PathBuf::from(a),
        (None, None) => return Err("未设置 ARCHMAP_SKILL_HOME，且无法取得 %USERPROFILE%".into()),
    };
    std::path::absolute(&chosen)
        .map_err(|e| format!("无法解析 skill 安装基准目录 {}：{e}", chosen.display()))
}

/// `ARCHMAP_ALLOW_ORIGINS`：逗号分隔的浏览器来源白名单（如 `http://127.0.0.1:5173`），供 ui 浏览器直连
/// （`?kernel=`）使用；缺省为空。每项须为 `http(s)://host[:port]`，不带路径；不支持通配。
pub fn parse_allowed_origins(raw: Option<OsString>) -> Result<Vec<String>, String> {
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    let raw = raw
        .into_string()
        .map_err(|_| "ARCHMAP_ALLOW_ORIGINS 不是合法 UTF-8".to_string())?;
    let mut out = Vec::new();
    for item in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let item = item.trim_end_matches('/');
        let rest = item
            .strip_prefix("http://")
            .or_else(|| item.strip_prefix("https://"))
            .ok_or_else(|| format!("ARCHMAP_ALLOW_ORIGINS 项必须以 http:// 或 https:// 开头：{item}"))?;
        if rest.is_empty() || rest.contains(['/', '?', '#', ' ', '*']) {
            return Err(format!(
                "ARCHMAP_ALLOW_ORIGINS 项只能是 scheme://host[:port]：{item}"
            ));
        }
        out.push(item.to_ascii_lowercase());
    }
    Ok(out)
}

/// `ARCHMAP_WRITE_ALLOWLIST`：分号分隔的项目绝对路径白名单（写仓纪律的引擎侧闸门）。
/// 未设置或全为空白 → `None`（不限制）；否则只有名单内的项目允许显式写操作
/// （project/init、feature/*、layout/save 等），名单外一律 403 `write_forbidden`、零写入。
/// 路径须为绝对路径；比对在 api 层经 canonicalize 归一（大小写/分隔符差异不敏感）。
pub fn parse_write_allowlist(raw: Option<OsString>) -> Result<Option<Vec<String>>, String> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let raw = raw
        .into_string()
        .map_err(|_| "ARCHMAP_WRITE_ALLOWLIST 不是合法 UTF-8".to_string())?;
    let list: Vec<String> = raw
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if list.is_empty() {
        return Ok(None);
    }
    for item in &list {
        if !Path::new(item).is_absolute() {
            return Err(format!("ARCHMAP_WRITE_ALLOWLIST 项必须是绝对路径：{item}"));
        }
    }
    Ok(Some(list))
}

pub struct Bound {
    pub listener: TcpListener,
    pub port: u16,
    /// 期望端口不可用时的原因；`None` 表示按期望端口（或 0 = 系统分配）直接绑定成功。
    pub fallback_reason: Option<String>,
}

/// 绑定 `127.0.0.1:<desired>`；失败（被占、或落在系统保留端口段）则退让 `127.0.0.1:0` 由系统分配。
/// 先由标准库绑定再交给服务层，没有「探测后再绑定」的竞态窗口。
pub fn bind_with_fallback(desired: u16) -> io::Result<Bound> {
    let bind = |port: u16| TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
    let (listener, fallback_reason) = match bind(desired) {
        Ok(l) => (l, None),
        Err(e) if desired != 0 => (bind(0)?, Some(e.to_string())),
        Err(e) => return Err(e),
    };
    let port = listener.local_addr()?.port();
    Ok(Bound {
        listener,
        port,
        fallback_reason,
    })
}

/// 把实际内核地址写进 `$ARCHMAP_HOME/config.json`（目录不存在则创建）；保留文件里的其他字段。
pub fn write_config(home: &Path, kernel_url: &str) -> io::Result<PathBuf> {
    std::fs::create_dir_all(home)?;
    let path = home.join(CONFIG_FILE);
    let mut obj = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_else(Map::new);
    obj.insert("kernel_url".into(), Value::String(kernel_url.into()));
    let mut text = serde_json::to_string_pretty(&Value::Object(obj)).map_err(io::Error::other)?;
    text.push('\n');
    write_atomic(&path, text.as_bytes())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("archmapd")
            .chain(list.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn default_port_is_8791() {
        assert_eq!(parse_args(&args(&[])).unwrap().port, 8791);
        assert_eq!(DEFAULT_PORT, 8791);
    }

    #[test]
    fn parse_args_variants() {
        assert_eq!(parse_args(&args(&["--port", "0"])).unwrap().port, 0);
        assert_eq!(parse_args(&args(&["--port=1234"])).unwrap().port, 1234);
        assert!(parse_args(&args(&["--port"])).is_err());
        assert!(parse_args(&args(&["--port", "x"])).is_err());
        assert!(parse_args(&args(&["--port", "70000"])).is_err());
        assert!(parse_args(&args(&["--bogus"])).is_err());
    }

    #[test]
    fn resolve_home_precedence() {
        let explicit = std::env::temp_dir().join("archmap-home-explicit");
        let appdata = std::env::temp_dir().join("appdata-fake");
        assert_eq!(
            resolve_home(Some(explicit.clone().into()), Some(appdata.clone().into())).unwrap(),
            explicit
        );
        assert_eq!(
            resolve_home(Some(OsString::new()), Some(appdata.clone().into())).unwrap(),
            appdata.join("archmap")
        );
        assert!(resolve_home(None, None).is_err());
        assert!(resolve_home(Some("relative-home".into()), None)
            .unwrap()
            .is_absolute());
    }

    #[test]
    fn resolve_skill_home_precedence() {
        let explicit = std::env::temp_dir().join("archmap-skill-home-explicit");
        let profile = std::env::temp_dir().join("profile-fake");
        assert_eq!(
            resolve_skill_home(Some(explicit.clone().into()), Some(profile.clone().into())).unwrap(),
            explicit
        );
        // 空串按缺省走：取用户主目录原样（工具目录从主目录下解析，不再拼一层）。
        assert_eq!(
            resolve_skill_home(Some(OsString::new()), Some(profile.clone().into())).unwrap(),
            profile
        );
        assert!(resolve_skill_home(None, None).is_err());
        assert!(resolve_skill_home(Some("relative-skill".into()), None)
            .unwrap()
            .is_absolute());
    }

    #[test]
    fn occupied_port_falls_back_to_ephemeral() {
        let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
        let occupied = blocker.local_addr().unwrap().port();
        let bound = bind_with_fallback(occupied).unwrap();
        assert!(bound.fallback_reason.is_some());
        assert_ne!(bound.port, occupied);
        assert_ne!(bound.port, 0);
        assert_eq!(bound.listener.local_addr().unwrap().port(), bound.port);
    }

    #[test]
    fn port_zero_binds_without_fallback() {
        let bound = bind_with_fallback(0).unwrap();
        assert!(bound.fallback_reason.is_none());
        assert_ne!(bound.port, 0);
    }

    #[test]
    fn allowed_origins_parsing() {
        assert_eq!(parse_allowed_origins(None).unwrap(), Vec::<String>::new());
        assert!(
            parse_allowed_origins(Some("http://127.0.0.1:5173,HTTP://LOCALHOST:5173".into())).is_err(),
            "大写 scheme 不被接受"
        );
        assert_eq!(
            parse_allowed_origins(Some(" http://127.0.0.1:5173/ , https://Example.test:8443 ,".into()))
                .unwrap(),
            vec!["http://127.0.0.1:5173".to_string(), "https://example.test:8443".to_string()]
        );
        for bad in ["127.0.0.1:5173", "http://", "http://a/b", "http://*", "ftp://x", "http://a?x"] {
            assert!(parse_allowed_origins(Some(bad.into())).is_err(), "{bad}");
        }
    }

    #[test]
    fn write_config_creates_home_and_preserves_other_keys() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("nested").join("home");
        let path = write_config(&home, "http://127.0.0.1:1111").unwrap();
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(v["kernel_url"], "http://127.0.0.1:1111");

        std::fs::write(&path, r#"{"kernel_url":"old","keep":1}"#).unwrap();
        write_config(&home, "http://127.0.0.1:2222").unwrap();
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(v["kernel_url"], "http://127.0.0.1:2222");
        assert_eq!(v["keep"], 1);
    }
}
