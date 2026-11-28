//! 桌面壳 LLM 配置与直连生成（P8 桌面批，需求正典 F1 的桌面侧通道）。
//!
//! 两个来源、一条生效链（拍板：自动检测 dsh 配置 或 手动填写）：
//! - **自动检测**：扫 `%USERPROFILE%/.dsh/profiles/*/cordis.patch.yml`——`agent-default-model`
//!   条目（provider/model）+ `llm-pi-ai` 条目的 providers 节（baseURL/api/apiKeyEnv），
//!   key 只按 env 名解析（进程环境变量优先、`~/.dsh/.credentials.yaml` 的 `refs:` 段兜底），
//!   **明文 key 永不出本进程**（状态面只报 key 是否解析到、来自哪级）。
//! - **手动填写**：baseURL / model / apiKeyEnv 三件套存 `ARCHMAP_HOME/llm.json`（同样只存
//!   env 名不落明文）；api 协议未显式给时按 baseURL 含 "anthropic" 推断。
//!
//! 直连配方 = 插件 `src/llm.ts` 降级链② direct 的移植（hippo providerDirectComplete 同款）：
//! anthropic-messages → `POST <base>/v1/messages`（x-api-key + anthropic-version + thinking
//! 预算块，拼接 text 块）；其余按 openai 兼容 → `POST <base>/chat/completions`（Bearer，
//! 正文 content 空时兜底 reasoning_content）。桌面壳没有宿主 llm 服务（无①级），
//! 生成链路只有这一级：未检测未手填 → effective 为 None，UI 侧生成按钮置灰。
//!
//! 测试隔离：解析与生效链全部是纯函数/带参函数（fixture dsh 目录 + 注入 env 取值器），
//! 绝不读真实 `~/.dsh`；HTTP 只在命令层真发（本机单测不发网）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// 直连缺省 max_tokens（llm.ts DIRECT_DEFAULT_MAX_TOKENS 同款）。
const DIRECT_DEFAULT_MAX_TOKENS: u32 = 8192;
/// 直连缺省超时（llm.ts DEFAULT_LLM_TIMEOUT_MS 同款 120s；测试连接单独给短时限）。
const DIRECT_TIMEOUT: Duration = Duration::from_secs(120);
const TEST_TIMEOUT: Duration = Duration::from_secs(30);
/// 保存的 LLM 配置文件名（ARCHMAP_HOME 下；key 只存 env 名）。
const CONFIG_FILE: &str = "llm.json";

// ---------------------------------------------------------------- 状态视图（invoke 返回面）

/// 检测到的一个 provider 连接描述（cordis.patch.yml `llm-pi-ai.providers.<名>`）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DetectedProvider {
    pub name: String,
    /// 缺省 = 该 provider 没写 baseURL（宿主适配器专用，桌面壳无法直连）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key_env: Option<String>,
}

/// 检测到的一个 dsh profile（一个 cordis.patch.yml）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DetectedProfile {
    pub name: String,
    /// `agent-default-model` 条目的 provider/model（没有该条目 = None）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    pub providers: Vec<DetectedProvider>,
    /// 默认 provider 的 key 是否在进程环境变量里（检测时刻现值）。
    pub key_env_set: bool,
    /// 默认 provider 的 key 是否在 .credentials.yaml 的 refs: 段里（只报有无，不报值）。
    pub key_creds: bool,
}

/// 手动填写/记住的选择（llm.json 落盘形态；绝不含 key 明文）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SavedConfig {
    /// "detected"（用记住的 profile）| "manual"（手填三件套）。
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
}

/// 生效连接（直连要用的全部参数 + key 解析来源；无 key 明文）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct EffectiveConn {
    /// "detected"（自动检测唯一命中 / 记住的 profile）| "manual"（手填）。
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    pub base_url: String,
    pub model: String,
    /// 归一后的协议：anthropic-messages | openai-completions。
    pub api: String,
    pub api_key_env: String,
    /// key 是否解析到（env 或 credentials refs）。
    pub key_resolved: bool,
    /// "env" | "credentials" | None（未声明 apiKeyEnv = 无鉴权直连，本地网关场景）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_source: Option<String>,
}

/// `llm_status` 完整视图（设置页 LLM 区的数据源）。
#[derive(Debug, Clone, Serialize)]
pub struct LlmStatusView {
    /// 检测根（诊断用；UI 白话展示目录名即可）。
    pub dsh_home: String,
    pub detected: Vec<DetectedProfile>,
    pub saved: Option<SavedConfig>,
    pub effective: Option<EffectiveConn>,
    /// 白话提示：无生效连接 = 原因；有生效连接 = 可选警告（如 key 未解析）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

// ---------------------------------------------------------------- dsh 配置解析（纯函数，fixture 单测）

/// `agent-default-model` 条目里的 provider/model（条目边界 = 下一个顶层 `- ` 行或文末）。
pub fn read_default_model(text: &str) -> Option<(String, String)> {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.iter().position(|l| l.trim_start().starts_with("- id: agent-default-model"))?;
    let end = entry_end(&lines, start);
    let mut provider = None;
    let mut model = None;
    for l in &lines[start..end] {
        let t = l.trim();
        if let Some(v) = t.strip_prefix("provider:") {
            provider.get_or_insert(v.trim().to_string());
        } else if let Some(v) = t.strip_prefix("model:") {
            model.get_or_insert(v.trim().to_string());
        }
    }
    match (provider, model) {
        (Some(p), Some(m)) if !p.is_empty() && !m.is_empty() => Some((p, m)),
        _ => None,
    }
}

/// 顶层条目（`- ` 开头）的结束行号（不含）：从 start+1 起第一个顶层 `- ` 行。
fn entry_end(lines: &[&str], start: usize) -> usize {
    lines
        .iter()
        .enumerate()
        .skip(start + 1)
        .find(|(_, l)| l.starts_with("- "))
        .map(|(i, _)| i)
        .unwrap_or(lines.len())
}

/// `llm-pi-ai` 条目里的 providers 节：`    providers:`（缩进4）起，缩进6且只有键名的行开新
/// provider，缩进8的 `key: value` 归当前 provider；缩进 ≤4 的非 providers 行退出该节
/// （models 列表在更深缩进，自然忽略）。容忍缺 baseURL/api/apiKeyEnv（宿主适配器专用 provider）。
pub fn read_providers(text: &str) -> Vec<DetectedProvider> {
    let lines: Vec<&str> = text.lines().collect();
    let Some(start) = lines.iter().position(|l| l.trim_start().starts_with("- id: llm-pi-ai"))
    else {
        return Vec::new();
    };
    let end = entry_end(&lines, start);
    let mut out: Vec<DetectedProvider> = Vec::new();
    let mut in_providers = false;
    for l in &lines[start..end] {
        if l.trim().is_empty() || l.trim_start().starts_with('#') {
            continue;
        }
        let indent = l.len() - l.trim_start().len();
        let t = l.trim();
        if indent == 4 && t.starts_with("providers:") {
            in_providers = true;
            continue;
        }
        if !in_providers {
            continue;
        }
        if indent <= 4 {
            // providers 节结束（同条目后续的其它 config 字段）。
            in_providers = false;
            continue;
        }
        if indent == 6 && t.ends_with(':') && !t.contains(' ') {
            out.push(DetectedProvider { name: t.trim_end_matches(':').to_string(), base_url: None, api: None, api_key_env: None });
            continue;
        }
        if indent == 8 {
            let Some(cur) = out.last_mut() else { continue };
            let Some((k, v)) = t.split_once(':') else { continue };
            let v = v.trim();
            match k.trim() {
                "baseURL" if !v.is_empty() => cur.base_url = Some(v.to_string()),
                "api" if !v.is_empty() => cur.api = Some(v.to_string()),
                "apiKeyEnv" if !v.is_empty() => cur.api_key_env = Some(v.to_string()),
                _ => {}
            }
        }
    }
    out
}

/// `.credentials.yaml` 的 `refs:` 段里有没有这个 env 名（只判存在，不取值）。
/// 行形态 `  ENV_NAME: <值>`（缩进 ≥1）；env 名按字面整键匹配。
pub fn creds_has_ref(creds_text: &str, env_name: &str) -> bool {
    if env_name.is_empty() {
        return false;
    }
    creds_text.lines().any(|l| {
        let t = l.trim_start();
        if l.len() - t.len() == 0 {
            return false; // 顶层键（version:/refs:/records:）不算 ref
        }
        match t.split_once(':') {
            Some((k, v)) => k.trim() == env_name && !v.trim().is_empty(),
            None => false,
        }
    })
}

/// 环境取值器（单测注入；命令层用进程环境）。
pub type EnvGet<'a> = &'a dyn Fn(&str) -> Option<String>;

/// 扫 dsh 家目录的全部 profile（目录名序）；单个文件读失败/解析为空照样列出（如实空配置）。
pub fn detect_in(dsh_home: &Path, env_get: EnvGet) -> Vec<DetectedProfile> {
    let mut names: Vec<String> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dsh_home.join("profiles")) {
        for e in rd.flatten() {
            if e.path().join("cordis.patch.yml").is_file() {
                if let Some(n) = e.file_name().to_str() {
                    names.push(n.to_string());
                }
            }
        }
    }
    names.sort();
    let creds = std::fs::read_to_string(dsh_home.join(".credentials.yaml")).unwrap_or_default();
    names
        .into_iter()
        .map(|name| {
            let text = std::fs::read_to_string(dsh_home.join("profiles").join(&name).join("cordis.patch.yml"))
                .unwrap_or_default();
            let (default_provider, default_model) = match read_default_model(&text) {
                Some((p, m)) => (Some(p), Some(m)),
                None => (None, None),
            };
            let providers = read_providers(&text);
            let def_env = default_provider
                .as_ref()
                .and_then(|dp| providers.iter().find(|p| &p.name == dp))
                .and_then(|p| p.api_key_env.clone())
                .unwrap_or_default();
            DetectedProfile {
                key_env_set: !def_env.is_empty() && env_get(&def_env).is_some_and(|v| !v.is_empty()),
                key_creds: creds_has_ref(&creds, &def_env),
                name,
                default_provider,
                default_model,
                providers,
            }
        })
        .collect()
}

// ---------------------------------------------------------------- 生效链（纯函数）

/// 协议推断（手填没给 api 时）：baseURL 含 "anthropic" → anthropic-messages，否则 openai 兼容。
pub fn infer_api(base_url: &str) -> String {
    if base_url.to_ascii_lowercase().contains("anthropic") {
        "anthropic-messages".to_string()
    } else {
        "openai-completions".to_string()
    }
}

/// 归一协议名：只有 anthropic-messages / anthropic 算 anthropic，其余按 openai 兼容。
pub fn is_anthropic(api: &str) -> bool {
    matches!(api, "anthropic-messages" | "anthropic")
}

/// 某 profile 的直连接要素（默认模型 + 默认 provider 带 baseURL 才齐）。
struct ReadyConn {
    base_url: String,
    model: String,
    api: String,
    key_env: String,
    key_resolved: bool,
    key_source: Option<String>,
}

/// 某 profile 能否直连；能则给出生效连接要素（key 只判解析来源，值不带出——
/// 值在 resolve_keyed 现取给 HTTP 层，绝不进状态视图）。
fn profile_effective(profile: &DetectedProfile, env_get: EnvGet, creds: &str) -> Option<ReadyConn> {
    let provider_name = profile.default_provider.as_ref()?;
    let model = profile.default_model.clone()?;
    let prov = profile.providers.iter().find(|p| &p.name == provider_name)?;
    let base_url = prov.base_url.clone()?;
    let api = prov.api.clone().unwrap_or_else(|| infer_api(&base_url));
    let key_env = prov.api_key_env.clone().unwrap_or_default();
    let (key_resolved, key_source) = if key_env.is_empty() {
        (true, None) // 未声明 apiKeyEnv = 无鉴权直连（本地网关场景）
    } else if env_get(&key_env).is_some_and(|v| !v.is_empty()) {
        (true, Some("env".to_string()))
    } else if creds_ref_value(creds, &key_env).is_some() {
        (true, Some("credentials".to_string()))
    } else {
        (false, None)
    };
    Some(ReadyConn { base_url, model, api, key_env, key_resolved, key_source })
}

/// 从 credentials 文本里取某个 env 名的值（只给 HTTP 层用，不进任何返回面）。
fn creds_ref_value(creds_text: &str, env_name: &str) -> Option<String> {
    if env_name.is_empty() {
        return None;
    }
    creds_text.lines().find_map(|l| {
        let t = l.trim_start();
        if l.len() - t.len() == 0 {
            return None;
        }
        let (k, v) = t.split_once(':')?;
        if k.trim() == env_name {
            let v = v.trim().trim_matches(['\'', '"']).to_string();
            (!v.is_empty()).then_some(v)
        } else {
            None
        }
    })
}

/// 按保存态 + 检测结果算生效连接（纯函数）：resolved 给 HTTP 层，view 给 UI。
fn resolve_effective(
    saved: Option<&SavedConfig>,
    detected: &[DetectedProfile],
    env_get: EnvGet,
    creds: &str,
) -> (Option<EffectiveConn>, Option<String>) {
    // 手填优先（拍板：自动检测 或 手动填，手动是用户的明确意图）。
    if let Some(s) = saved.filter(|s| s.mode == "manual") {
        let base = s.base_url.as_deref().unwrap_or("").trim().to_string();
        let model = s.model.as_deref().unwrap_or("").trim().to_string();
        if base.is_empty() || model.is_empty() {
            return (None, Some("手动填写不完整（baseURL 与模型名必填）——补齐后再测试连接。".to_string()));
        }
        let api = s.api.clone().filter(|a| !a.is_empty()).unwrap_or_else(|| infer_api(&base));
        let key_env = s.api_key_env.clone().unwrap_or_default();
        let (key_resolved, key_source) = if key_env.is_empty() {
            (true, None) // 无 apiKeyEnv = 无鉴权直连
        } else if env_get(&key_env).is_some_and(|v| !v.is_empty()) {
            (true, Some("env".to_string()))
        } else if creds_ref_value(creds, &key_env).is_some() {
            (true, Some("credentials".to_string()))
        } else {
            (false, None)
        };
        // env 名不是秘密，原因行里点名 env 名（值永不出本进程）。
        let note = (!key_resolved).then(|| {
            format!("API key 未找到：环境变量 {key_env} 与凭据库都没有——把 key 放进环境变量或 dsh 凭据库再测。")
        });
        let view = EffectiveConn {
            source: "manual".into(),
            profile: None,
            base_url: base,
            model,
            api,
            api_key_env: key_env,
            key_resolved,
            key_source,
        };
        return (Some(view), note);
    }

    // 检测链：记住的 profile 优先；没记住就要求唯一命中（多命中让人选，不瞎猜）。
    let candidates: Vec<&DetectedProfile> = if let Some(s) = saved.filter(|s| s.mode == "detected") {
        match s.profile.as_deref() {
            Some(want) => {
                let hit: Vec<&DetectedProfile> = detected.iter().filter(|p| p.name == want).collect();
                if hit.is_empty() {
                    return (
                        None,
                        Some(format!("记住的 profile「{want}」已不存在（dsh 配置可能重建）——在列表里重选一个。")),
                    );
                }
                hit
            }
            None => detected.iter().collect(),
        }
    } else {
        detected.iter().collect()
    };

    let ready: Vec<(&DetectedProfile, ReadyConn)> = candidates
        .iter()
        .filter_map(|p| Some((*p, profile_effective(p, env_get, creds)?)))
        .collect();

    match ready.len() {
        0 => {
            if candidates.is_empty() {
                (None, Some("没有检测到 dsh 模型配置（profiles/*/cordis.patch.yml 里没有 agent-default-model + provider baseURL）——手动填写即可用。".into()))
            } else {
                (None, Some("检测到的 profile 没有可直连的模型：需要 agent-default-model，且其 provider 写了 baseURL（宿主适配器专用的 provider 桌面壳连不了）——手动填写 baseURL 即可。".into()))
            }
        }
        1 => {
            let (p, rc) = ready.into_iter().next().unwrap();
            let note = if rc.key_env.is_empty() {
                None
            } else if !rc.key_resolved {
                Some(format!("{} 的 key 未解析（环境变量 {} 与凭据库都没有）——测试连接会失败。", p.name, rc.key_env))
            } else {
                None
            };
            (
                Some(EffectiveConn {
                    source: "detected".into(),
                    profile: Some(p.name.clone()),
                    base_url: rc.base_url,
                    model: rc.model,
                    api: rc.api,
                    api_key_env: rc.key_env,
                    key_resolved: rc.key_resolved,
                    key_source: rc.key_source,
                }),
                note,
            )
        }
        _ => {
            let names: Vec<&str> = ready.iter().map(|(p, _)| p.name.as_str()).collect();
            (
                None,
                Some(format!(
                    "检测到多个可用 profile（{}）——选一个记住选择，或手动填写。",
                    names.join("、")
                )),
            )
        }
    }
}

// ---------------------------------------------------------------- 直连请求（llm.ts ②级配方移植）

/// 端点 URL：base 尾斜杠归一 + 分协议路径。
pub fn endpoint_url(base_url: &str, api: &str) -> String {
    let base = base_url.trim_end_matches('/');
    format!("{base}{}", if is_anthropic(api) { "/v1/messages" } else { "/chat/completions" })
}

/// anthropic-messages 请求体（thinking 预算块钳制 = llm.ts 同款：budget < max，固定 2048 在
/// max ≤ 2048 时被服务端整单拒——钳到 min(2048, max-1)；test 模式不带 thinking）。
pub fn anthropic_body(model: &str, system: &str, prompt: &str, max_tokens: u32, thinking: bool) -> Value {
    let mut body = json!({
        "model": model,
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{"role": "user", "content": prompt}],
    });
    if thinking {
        let budget = std::cmp::min(2048u32, max_tokens.saturating_sub(1));
        body["thinking"] = json!({"type": "enabled", "budget_tokens": budget});
    }
    body
}

/// openai 兼容请求体（Bearer 在 header；正文 system+user 双消息）。
pub fn openai_body(model: &str, system: &str, prompt: &str, max_tokens: u32) -> Value {
    json!({
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": prompt},
        ],
        "max_tokens": max_tokens,
    })
}

/// 解析直连响应：anthropic 拼 content 里 text 块；openai 取 choices[0].message.content，
/// 空正文兜底 reasoning_content（llm.ts 同款）。
pub fn parse_direct_response(api: &str, d: &Value) -> String {
    if is_anthropic(api) {
        if let Some(arr) = d.get("content").and_then(|c| c.as_array()) {
            return arr
                .iter()
                .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("");
        }
        return String::new();
    }
    let msg = d.get("choices").and_then(|c| c.get(0)).and_then(|c| c.get("message"));
    let content = msg.and_then(|m| m.get("content")).and_then(|c| c.as_str()).unwrap_or("");
    if !content.trim().is_empty() {
        return content.to_string();
    }
    msg.and_then(|m| m.get("reasoning_content")).and_then(|c| c.as_str()).unwrap_or("").to_string()
}

/// 真发一次直连请求（阻塞；命令层放 spawn_blocking）。`max_tokens` 小 = 测试连接。
fn direct_complete_blocking(
    conn: &EffectiveConn,
    key: &str,
    system: &str,
    prompt: &str,
    max_tokens: u32,
    timeout: Duration,
    thinking: bool,
) -> Result<String, String> {
    let url = endpoint_url(&conn.base_url, &conn.api);
    let client = reqwest::blocking::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| format!("HTTP 客户端构建失败：{e}"))?;
    let body = if is_anthropic(&conn.api) {
        anthropic_body(&conn.model, system, prompt, max_tokens, thinking)
    } else {
        openai_body(&conn.model, system, prompt, max_tokens)
    };
    let mut req = client.post(&url).json(&body);
    if !key.is_empty() {
        req = if is_anthropic(&conn.api) {
            req.header("x-api-key", key).header("anthropic-version", "2023-06-01")
        } else {
            req.header("Authorization", format!("Bearer {key}"))
        };
    }
    let resp = req.send().map_err(|e| format!("连不上模型服务（{url}）：{e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().unwrap_or_default();
        // 空响应体不带悬空冒号（2026-11-23 实机验收 B6 环境注记：系统代理替死端口答空体 502 时，
        // 「模型服务返回 502 Bad Gateway：」的冒号后面什么都没有——如实说「没有返回内容」）。
        let snippet: String = text.chars().take(200).collect();
        return Err(if snippet.trim().is_empty() {
            format!("模型服务返回 {status}（没有返回内容）")
        } else {
            format!("模型服务返回 {status}：{snippet}")
        });
    }
    let d: Value = resp.json().map_err(|e| format!("模型响应不是 JSON：{e}"))?;
    let text = parse_direct_response(&conn.api, &d);
    if text.trim().is_empty() {
        return Err("模型返回了空正文（choices/content 都没有可取的文本）".into());
    }
    Ok(text)
}

// ---------------------------------------------------------------- 配置读写（ARCHMAP_HOME/llm.json）

fn home_dir() -> Result<PathBuf, String> {
    archmapd::config::resolve_home(std::env::var_os("ARCHMAP_HOME"), std::env::var_os("APPDATA"))
        .map_err(|e| format!("解析应用数据目录失败：{e}"))
}

fn dsh_home() -> PathBuf {
    if let Some(p) = std::env::var_os("ARCHMAP_DSH_HOME") {
        return PathBuf::from(p);
    }
    let base = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join(".dsh")
}

fn load_saved(home: &Path) -> Option<SavedConfig> {
    let bytes = std::fs::read(home.join(CONFIG_FILE)).ok()?;
    serde_json::from_slice::<SavedConfig>(&bytes).ok()
}

fn save_saved(home: &Path, saved: &SavedConfig) -> Result<(), String> {
    std::fs::create_dir_all(home).map_err(|e| format!("写配置目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(saved).map_err(|e| e.to_string())?;
    std::fs::write(home.join(CONFIG_FILE), format!("{text}\n")).map_err(|e| format!("写 {CONFIG_FILE} 失败：{e}"))
}

/// 组装状态视图（命令层与测试共用；env 取进程环境、creds 现读文件）。
fn build_status_with(dsh_home: &Path, saved: Option<SavedConfig>, env_get: EnvGet) -> LlmStatusView {
    let detected = detect_in(dsh_home, env_get);
    let creds = std::fs::read_to_string(dsh_home.join(".credentials.yaml")).unwrap_or_default();
    let (effective, note) = resolve_effective(saved.as_ref(), &detected, env_get, &creds);
    LlmStatusView {
        dsh_home: dsh_home.display().to_string(),
        detected,
        saved,
        effective,
        note,
    }
}

/// 生效连接 + key 明文（只给 HTTP 层；key 从 env/credentials 现取，绝不落盘绝不进视图）。
fn resolve_keyed(dsh_home: &Path, saved: Option<&SavedConfig>) -> Result<(EffectiveConn, String), String> {
    let env_get: EnvGet = &|k: &str| std::env::var(k).ok();
    let detected = detect_in(dsh_home, env_get);
    let creds = std::fs::read_to_string(dsh_home.join(".credentials.yaml")).unwrap_or_default();
    let (view, note) = resolve_effective(saved, &detected, env_get, &creds);
    let conn = view.ok_or_else(|| note.unwrap_or_else(|| "LLM 未配置——先在设置页检测或手动填写。".into()))?;
    let key = if conn.api_key_env.is_empty() {
        String::new()
    } else if let Some(v) = std::env::var(&conn.api_key_env).ok().filter(|v| !v.is_empty()) {
        v
    } else {
        creds_ref_value(&creds, &conn.api_key_env)
            .ok_or_else(|| format!("API key 未找到：环境变量 {} 与凭据库都没有（key 只认 env 名，不落明文）。", conn.api_key_env))?
    };
    Ok((conn, key))
}

// ---------------------------------------------------------------- tauri 命令

#[tauri::command]
pub fn llm_status() -> Result<LlmStatusView, String> {
    let home = home_dir()?;
    let dsh = dsh_home();
    let env_get: EnvGet = &|k: &str| std::env::var(k).ok();
    let saved = load_saved(&home);
    Ok(build_status_with(&dsh, saved, env_get))
}

#[derive(Debug, Deserialize)]
pub struct LlmSaveRequest {
    /// "detected" | "manual"。
    pub mode: String,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
    #[serde(default)]
    pub api: Option<String>,
}

/// 保存选择/手填（只落 env 名与地址，绝不存 key 明文）。mode 非法 → bad_param 口径报错。
#[tauri::command]
pub fn llm_save(req: LlmSaveRequest) -> Result<LlmStatusView, String> {
    if req.mode != "detected" && req.mode != "manual" {
        return Err(format!("mode 只认 detected / manual（收到 {}）", req.mode));
    }
    let home = home_dir()?;
    let saved = SavedConfig {
        mode: req.mode,
        profile: req.profile.filter(|p| !p.trim().is_empty()),
        base_url: req.base_url.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
        model: req.model.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
        api_key_env: req.api_key_env.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
        api: req.api.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
    };
    save_saved(&home, &saved)?;
    llm_status()
}

/// 「测试连接」：真发一次最小请求（max_tokens=16，不带 thinking——anthropic thinking 预算
/// 下限 1024，测试请求不值得开）。async + spawn_blocking：同步命令跑在主线程，30s 网络
/// 等待会冻住窗口。成功/失败都回白话 JSON，不抛崩设置页。
#[tauri::command]
pub async fn llm_test() -> Result<Value, String> {
    let home = home_dir()?;
    let dsh = dsh_home();
    let saved = load_saved(&home);
    let (conn, key) = resolve_keyed(&dsh, saved.as_ref())?;
    let brief_model = conn.model.clone();
    let brief_api = conn.api.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        direct_complete_blocking(&conn, &key, "你是连通性测试助手。", "只回复 ok 两个字母。", 16, TEST_TIMEOUT, false)
    })
    .await
    .map_err(|e| format!("测试线程异常：{e}"))?;
    match outcome {
        Ok(text) => Ok(json!({
            "ok": true,
            "message": format!(
                "连接成功：{brief_model}（{brief_api}）——模型回了「{}」",
                text.chars().take(40).collect::<String>()
            ),
        })),
        Err(e) => Ok(json!({ "ok": false, "message": format!("连接失败：{e}") })),
    }
}

/// 生成链路的单轮直连（桌面壳无宿主 llm 服务——P8 拍板走 Rust reqwest 分协议直连）。
/// 返回 `{text, model, api}`；未配置/网络失败 → Err 白话（UI 原样提示）。
#[tauri::command]
pub async fn llm_complete(system: String, prompt: String) -> Result<Value, String> {
    let home = home_dir()?;
    let dsh = dsh_home();
    let saved = load_saved(&home);
    let (conn, key) = resolve_keyed(&dsh, saved.as_ref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let text = direct_complete_blocking(
            &conn,
            &key,
            &system,
            &prompt,
            DIRECT_DEFAULT_MAX_TOKENS,
            DIRECT_TIMEOUT,
            is_anthropic(&conn.api),
        )?;
        Ok(json!({ "text": text, "model": conn.model, "api": conn.api, "profile": conn.profile }))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- 单测（fixture dsh 目录，零真实配置）

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const WEB_YAML: &str = r#"- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: minimax-cn
    model: MiniMax-M3.1-Flash
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      minimax-cn:
        displayName: MiniMax Token Plan
        apiKeyEnv: MINIMAX_CN_API_KEY
        api: anthropic-messages
        baseURL: https://api.minimaxi.com/anthropic
        models:
          - id: MiniMax-M3.1-Flash
            contextWindow: 1000000
      ollama-local:
        apiKeyEnv: OLLAMA_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:11434/v1
        models:
          - id: qwen3.5:9b
      bare-cn:
        apiKeyEnv: BARE_KEY
    afterField: value
- id: ui-theme
  config:
    preference: system
"#;

    const EMPTY_YAML: &str = "- id: ui-theme\n  config:\n    preference: system\n";

    fn env_map(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let m: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k: &str| m.get(k).cloned()
    }

    #[test]
    fn 默认模型条目解析与条目边界() {
        assert_eq!(read_default_model(WEB_YAML), Some(("minimax-cn".into(), "MiniMax-M3.1-Flash".into())));
        assert_eq!(read_default_model(EMPTY_YAML), None);
        // 条目边界：default-model 不能越界吃到下一个条目的字段。
        let crossed = "- id: agent-default-model\n  config:\n- id: other\n  config:\n    model: nope\n";
        assert_eq!(read_default_model(crossed), None);
    }

    #[test]
    fn providers_节解析容忍缺字段与节尾() {
        let ps = read_providers(WEB_YAML);
        let names: Vec<&str> = ps.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["minimax-cn", "ollama-local", "bare-cn"], "缩进4的 afterField 结束 providers 节，不新开 provider");
        let mm = &ps[0];
        assert_eq!(
            (mm.base_url.as_deref(), mm.api.as_deref(), mm.api_key_env.as_deref()),
            (Some("https://api.minimaxi.com/anthropic"), Some("anthropic-messages"), Some("MINIMAX_CN_API_KEY"))
        );
        // 宿主适配器专用 provider：无 baseURL 如实为 None。
        assert_eq!(ps[2].base_url, None);
        assert_eq!(ps[2].api_key_env.as_deref(), Some("BARE_KEY"));
        assert!(read_providers(EMPTY_YAML).is_empty());
    }

    #[test]
    fn credentials_refs_只判存在且顶层键不算() {
        let creds = "version: 1\nrefs:\n  MINIMAX_CN_API_KEY: sk-secret\n  OLLAMA_API_KEY: 'local'\nrecords:\n";
        assert!(creds_has_ref(creds, "MINIMAX_CN_API_KEY"));
        assert!(creds_has_ref(creds, "OLLAMA_API_KEY"));
        assert!(!creds_has_ref(creds, "refs"), "顶层键名不算 ref");
        assert!(!creds_has_ref(creds, "MISSING_KEY"));
        assert!(!creds_has_ref(creds, ""));
    }

    fn fixture_dsh(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (rel, content) in files {
            let p = dir.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, content).unwrap();
        }
        dir
    }

    #[test]
    fn 检测两_profile_键来源_env_优先于凭据() {
        let fx = fixture_dsh(&[
            ("profiles/web/cordis.patch.yml", WEB_YAML),
            ("profiles/headless/cordis.patch.yml", EMPTY_YAML),
            (".credentials.yaml", "version: 1\nrefs:\n  MINIMAX_CN_API_KEY: sk-x\n"),
        ]);
        let env = env_map(&[("MINIMAX_CN_API_KEY", "from-env")]);
        let got = detect_in(fx.path(), &env);
        assert_eq!(got.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["headless", "web"], "目录名排序");
        let web = got.iter().find(|p| p.name == "web").unwrap();
        assert_eq!(web.default_provider.as_deref(), Some("minimax-cn"));
        assert_eq!(web.default_model.as_deref(), Some("MiniMax-M3.1-Flash"));
        assert!(web.key_env_set, "进程环境里有 MINIMAX…");
        assert!(web.key_creds, "credentials refs 里也有");
        let headless = got.iter().find(|p| p.name == "headless").unwrap();
        assert!(!headless.key_env_set && !headless.key_creds);
        // 缺 dsh 目录 → 空检测不 panic。
        assert!(detect_in(Path::new("Z:/definitely/missing/dsh"), &env).is_empty());
    }

    #[test]
    fn 生效链_唯一命中自动生效_多命中要选() {
        let fx = fixture_dsh(&[
            ("profiles/a/cordis.patch.yml", WEB_YAML),
            (".credentials.yaml", "refs:\n  MINIMAX_CN_API_KEY: sk-x\n"),
        ]);
        let env = env_map(&[]);
        let detected = detect_in(fx.path(), &env);
        let creds = std::fs::read_to_string(fx.path().join(".credentials.yaml")).unwrap();
        // 无保存：唯一命中 → detected 生效，key 走 credentials。
        let (eff, note) = resolve_effective(None, &detected, &env, &creds);
        let eff = eff.expect("唯一命中应生效");
        assert_eq!(eff.source, "detected");
        assert_eq!(eff.profile.as_deref(), Some("a"));
        assert_eq!(eff.api, "anthropic-messages");
        assert!(eff.key_resolved && eff.key_source.as_deref() == Some("credentials"));
        assert!(note.is_none());
        // 两个可用 profile 且没记住选择 → 不瞎猜。
        let fx2 = fixture_dsh(&[
            ("profiles/a/cordis.patch.yml", WEB_YAML),
            ("profiles/b/cordis.patch.yml", WEB_YAML),
        ]);
        let detected2 = detect_in(fx2.path(), &env);
        let (eff2, note2) = resolve_effective(None, &detected2, &env, "");
        assert!(eff2.is_none());
        assert!(note2.unwrap().contains("多个可用 profile"));
        // 记住选择后单命中。
        let saved = SavedConfig { mode: "detected".into(), profile: Some("b".into()), ..Default::default() };
        let (eff3, _) = resolve_effective(Some(&saved), &detected2, &env, "");
        assert_eq!(eff3.unwrap().profile.as_deref(), Some("b"));
    }

    #[test]
    fn 生效链_无默认模型或无baseURL_如实给原因() {
        let fx = fixture_dsh(&[("profiles/h/cordis.patch.yml", EMPTY_YAML)]);
        let env = env_map(&[]);
        let detected = detect_in(fx.path(), &env);
        let (eff, note) = resolve_effective(None, &detected, &env, "");
        assert!(eff.is_none() && note.unwrap().contains("没有可直连的模型"));
        // 有默认模型但 provider 无 baseURL（宿主适配器专用）→ 同一原因。
        let no_base = "- id: agent-default-model\n  config:\n    provider: p\n    model: m\n- id: llm-pi-ai\n  config:\n    providers:\n      p:\n        apiKeyEnv: K\n";
        let fx2 = fixture_dsh(&[("profiles/x/cordis.patch.yml", no_base)]);
        let detected2 = detect_in(fx2.path(), &env);
        let (eff2, note2) = resolve_effective(None, &detected2, &env, "");
        assert!(eff2.is_none() && note2.unwrap().contains("baseURL"));
    }

    #[test]
    fn 手填生效_协议推断与key缺失原因() {
        let env = env_map(&[]);
        let saved = SavedConfig {
            mode: "manual".into(),
            base_url: Some("https://api.anthropic.com".into()),
            model: Some("claude-x".into()),
            api_key_env: Some("NOPE_KEY".into()),
            ..Default::default()
        };
        let (eff, note) = resolve_effective(Some(&saved), &[], &env, "");
        let eff = eff.unwrap();
        assert_eq!(eff.source, "manual");
        assert_eq!(eff.api, "anthropic-messages", "baseURL 含 anthropic → 推断协议");
        assert!(!eff.key_resolved);
        assert!(note.unwrap().contains("NOPE_KEY"), "原因里报 env 名（不是值）");
        // 无 apiKeyEnv = 无鉴权直连（本地网关）→ key_resolved=true。
        let saved2 = SavedConfig {
            mode: "manual".into(),
            base_url: Some("http://127.0.0.1:11434/v1".into()),
            model: Some("q".into()),
            ..Default::default()
        };
        let (eff2, note2) = resolve_effective(Some(&saved2), &[], &env, "");
        assert!(eff2.unwrap().key_resolved && note2.is_none());
        // 不完整手填 → 拒绝生效。
        let bad = SavedConfig { mode: "manual".into(), base_url: Some(" ".into()), ..Default::default() };
        let (eff3, note3) = resolve_effective(Some(&bad), &[], &env, "");
        assert!(eff3.is_none() && note3.unwrap().contains("不完整"));
    }

    #[test]
    fn 保存态读写往返() {
        let fx = tempfile::tempdir().unwrap();
        let saved = SavedConfig { mode: "detected".into(), profile: Some("web".into()), ..Default::default() };
        save_saved(fx.path(), &saved).unwrap();
        assert_eq!(load_saved(fx.path()), Some(saved));
        // 损坏文件 → None（不 panic），再存覆盖。
        std::fs::write(fx.path().join(CONFIG_FILE), "{broken").unwrap();
        assert!(load_saved(fx.path()).is_none());
        let m = SavedConfig { mode: "manual".into(), base_url: Some("http://x".into()), model: Some("m".into()), ..Default::default() };
        save_saved(fx.path(), &m).unwrap();
        assert_eq!(load_saved(fx.path()), Some(m));
        let raw = std::fs::read_to_string(fx.path().join(CONFIG_FILE)).unwrap();
        assert!(!raw.to_ascii_lowercase().contains("sk-"), "配置文件绝不落 key 明文");
    }

    #[test]
    fn 直连_URL_分协议与尾斜杠归一() {
        assert_eq!(endpoint_url("https://api.minimaxi.com/anthropic", "anthropic-messages"), "https://api.minimaxi.com/anthropic/v1/messages");
        assert_eq!(endpoint_url("http://127.0.0.1:11434/v1/", "openai-completions"), "http://127.0.0.1:11434/v1/chat/completions");
        assert_eq!(endpoint_url("http://h/base", "anthropic"), "http://h/base/v1/messages");
    }

    #[test]
    fn 请求体_budget钳制与响应解析() {
        // max_tokens=8192 → budget 2048；max_tokens=2048 → budget 2047（< max，服务端不整单拒）。
        let b = anthropic_body("m", "sys", "p", 8192, true);
        assert_eq!(b["thinking"]["budget_tokens"], 2048);
        let b2 = anthropic_body("m", "sys", "p", 2048, true);
        assert_eq!(b2["thinking"]["budget_tokens"], 2047);
        let b3 = anthropic_body("m", "sys", "p", 16, false);
        assert!(b3.get("thinking").is_none(), "测试连接不带 thinking");
        assert_eq!(b3["max_tokens"], 16);
        let ob = openai_body("m", "sys", "p", 100);
        assert_eq!(ob["messages"][0]["role"], "system");
        // anthropic 响应拼 text 块（thinking 块跳过）。
        let a = json!({"content":[{"type":"thinking","thinking":".."},{"type":"text","text":"你好"},{"type":"text","text":"世界"}]});
        assert_eq!(parse_direct_response("anthropic-messages", &a), "你好世界");
        // openai 响应 content，空正文兜底 reasoning_content。
        let o = json!({"choices":[{"message":{"content":"正文"}}]});
        assert_eq!(parse_direct_response("openai-completions", &o), "正文");
        let r = json!({"choices":[{"message":{"content":"","reasoning_content":"思考"}}]});
        assert_eq!(parse_direct_response("openai-completions", &r), "思考");
        assert_eq!(parse_direct_response("anthropic-messages", &json!({})), "");
    }
}
