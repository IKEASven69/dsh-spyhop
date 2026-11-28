//! 收件箱候选生成（M2 第 4 轮，PLAN M2-R8 / D13）。
//!
//! 候选一律**现算、无状态**：GET /api/inbox 每次从既有协议数据（扫描文件集、features.json、
//! tasks/*.md、pits/*.md、sources.json、events.jsonl、checks.jsonl+文档库索引）按确定性规则
//! 生成，不落任何候选文件。
//! 唯一落盘的是用户显式「忽略」的候选指纹（`.archmap/inbox.json`，见 protocol::inbox）。
//!
//! provider 抽象（D13）：候选生成走 [`InboxProvider`] 接口，M2 自带确定性规则实现
//! [`RuleProvider`]，**不依赖任何模型**；LLM provider 只留接口扩展位不实装（PLAN §11.8-6
//! 默认拍板）——将来接入 = 另写一个实现并在 [`provider_for`] 按配置切换，端点契约不变
//! （响应 `provider` 字段标识当前实现）。
//!
//! 规则阈值（本轮在 docs/api-contract.md §inbox 定稿；PLAN 未给定数值）：
//! - 未归属文件聚簇：同目录 ≥ [`CLUSTER_MIN_FILES`]（3）个未归属文件才成候选；
//! - 未修坑验证提醒：距最近一次记录 > [`PIT_VERIFY_STALE_DAYS`]（14）天；
//! - 任务停滞：可派发/进行中距最近一次记录 > [`TASK_STALL_DAYS`]（7）天。
//! 「最近一次记录」= events.jsonl 里最后一条指向该对象的记录（refs 命中）；没有事件记录时
//! 退回对象文件的修改时刻（手编文件也有确定性时刻）。

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use archmap_core::protocol::events::format_rfc3339_utc;
use archmap_core::protocol::features::Feature;
use archmap_core::protocol::pit::Pit;
use archmap_core::protocol::tasks::Task;

/// 聚簇阈值：同目录未归属文件数达到该值才出「建功能」候选（3 个以下视为噪声）。
pub const CLUSTER_MIN_FILES: usize = 3;
/// 未修坑「超 N 天未记验证」的 N（天）。
pub const PIT_VERIFY_STALE_DAYS: i64 = 14;
/// 任务停滞「可派发/进行中超 N 天无事件」的 N（天）。
pub const TASK_STALL_DAYS: i64 = 7;
/// 证据行上限（超出折叠为一行「还有 N 个」；候选采纳 payload 不截断）。
const EVIDENCE_CAP: usize = 10;
const DAY_SECS: i64 = 86_400;

/// 候选的「采纳」直达方式：前端组合**既有**显式写端点完成落库（本切片不新增采纳端点）。
#[derive(Debug, Clone, PartialEq)]
pub struct AdoptPlan {
    pub endpoint: &'static str,
    pub body: Value,
}

/// 一条候选：类型 / 建议标题 / 理由（怎么处理）/ 证据行（引用来源数据：哪些文件、哪条事件）。
#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    /// 确定性指纹（`类型:对象`），忽略记录按它匹配。
    pub id: String,
    /// 类型标识：cluster | docbind | docref | pitverify | taskstall | conflict。
    pub kind: &'static str,
    pub title: String,
    pub suggest: String,
    pub evidence: Vec<String>,
    /// 「采纳」直达调用；None = 该类型没有确定性的直接落库动作（卡上只有改后采纳与忽略）。
    pub adopt: Option<AdoptPlan>,
    /// 「超 N 天」规则的年龄（epoch 秒差，= 同一次判定里的 `age`；只有 pitverify /
    /// taskstall 这两条带阈值的规则给值，其余 None）。巡视周报（M3 R5c D28）的
    /// 「最近 7 天新增」窗口直接读它——同一次推导的产物，不另起第二份时刻判定。
    pub age_secs: Option<i64>,
}

impl Candidate {
    /// 响应 JSON（`project` 由端点统一补：多项目聚合时前端按它分卡）。
    pub fn to_value(&self, project: &str) -> Value {
        let mut v = json!({
            "id": self.id,
            "type": self.kind,
            "title": self.title,
            "suggest": self.suggest,
            "evidence": self.evidence,
            "project": project,
        });
        v["adopt"] = match &self.adopt {
            Some(a) => json!({ "endpoint": a.endpoint, "body": a.body }),
            None => Value::Null,
        };
        v
    }
}

/// 任务 + 停滞/失联判定所需的数据与时间证据。
#[derive(Debug, Clone)]
pub struct TaskRef {
    pub task: Task,
    /// 项目根（docs 引用的存在性按它判）。
    pub root: PathBuf,
    /// 任务 md 文件的修改时刻（epoch 秒；不可得为 0）。
    pub mtime_secs: i64,
    /// (事件时刻 epoch 秒, 事件 sum)：events 里最后一条 refs.task 命中。
    pub last_event: Option<(i64, String)>,
}

/// 坑 + 验证提醒判定所需的数据与时间证据（字段语义同 [`TaskRef`]）。
#[derive(Debug, Clone)]
pub struct PitRef {
    pub pit: Pit,
    pub mtime_secs: i64,
    pub last_event: Option<(i64, String)>,
}

/// 一次候选生成的全部输入（端点侧装配；只读项目根本不走这里——端点直接返回空表）。
pub struct InboxInput<'a> {
    /// 扫描出的仓内代码文件全集（K4 口径，协议目录与剪枝目录不在内）。
    pub files: &'a [String],
    pub features: &'a [Feature],
    /// 显式绑定的 docs 目录且**目录已不在磁盘上**时为 Some((lib, dir))；
    /// 未绑定 / 缺省绑定 / 目录健在均为 None（缺省绑定没人真正绑过，不算失联）。
    pub docs_binding_lost: Option<(&'a str, &'a str)>,
    /// 「最近一次指向该库的 source 记录」：lib 名 → (epoch 秒, sum)。
    pub lib_events: &'a std::collections::BTreeMap<String, (i64, String)>,
    pub tasks: &'a [TaskRef],
    pub pits: &'a [PitRef],
    /// 冲突预警推导结果（M3 R5b，D27：feature id → [`DocConflict`]）——端点装配层用
    /// [`crate::conflict::doc_conflicts`] 算好传入，本模块只做候选呈现（判定不复制第二份）。
    pub doc_conflicts: &'a std::collections::BTreeMap<String, crate::conflict::DocConflict>,
    /// 当前时刻（epoch 秒）。
    pub now_secs: i64,
}

/// 候选生成器接口（D13）。M2 的 shape 是同步确定性；将来 LLM provider 若需要异步/可失败
/// 调用，届时按实际形态扩接口（契约纪律只加不改）。
pub trait InboxProvider {
    fn name(&self) -> &'static str;
    fn collect(&self, input: &InboxInput) -> Vec<Candidate>;
}

/// 当前生效的 provider。M2 只有规则实现；LLM 位留空（下行注释即扩展点）。
pub fn provider_for() -> Box<dyn InboxProvider> {
    Box::new(RuleProvider)
    // LLM 扩展位（不实装，PLAN §11.8-6）：配置开启且模型可用时在此返回 LLM 实现并切换
    // `provider` 字段；候选 schema 与端点契约不变。
}

pub struct RuleProvider;

impl InboxProvider for RuleProvider {
    fn name(&self) -> &'static str {
        "rules"
    }

    fn collect(&self, input: &InboxInput) -> Vec<Candidate> {
        let mut out = Vec::new();
        out.extend(cluster_candidates(input));
        out.extend(docbind_candidates(input));
        out.extend(docref_candidates(input));
        out.extend(pitverify_candidates(input));
        out.extend(taskstall_candidates(input));
        out.extend(conflict_candidates(input));
        out
    }
}

/// 规则 ①：未挂载文件聚簇——不属于任何功能的文件按所在目录聚类，满 [`CLUSTER_MIN_FILES`]
/// 个出「建议框选建功能」候选（建议名取目录名；项目根候选建议名「根目录文件」）。
/// 采纳 = feature/create（建议名 + 文件集）；改后采纳 = 去画布调整框选范围。
fn cluster_candidates(input: &InboxInput) -> Vec<Candidate> {
    let mounted: std::collections::BTreeSet<&str> = input
        .features
        .iter()
        .flat_map(|f| f.files.iter().map(|s| s.as_str()))
        .collect();
    let mut groups: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
    for f in input.files {
        if mounted.contains(f.as_str()) {
            continue;
        }
        let dir = match f.rsplit_once('/') {
            Some((d, _)) => d.to_string(),
            None => String::new(),
        };
        groups.entry(dir).or_default().push(f.clone());
    }
    let mut clusters: Vec<(String, Vec<String>)> = groups
        .into_iter()
        .filter(|(_, files)| files.len() >= CLUSTER_MIN_FILES)
        .collect();
    // 稳定序：文件多者优先，同数按目录名字典序。
    clusters.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(&b.0)));
    clusters
        .into_iter()
        .map(|(dir, files)| {
            let label = if dir.is_empty() { "项目根" } else { &dir };
            let name = if dir.is_empty() {
                "根目录文件".to_string()
            } else {
                dir.rsplit('/').next().unwrap_or(&dir).to_string()
            };
            let mut evidence: Vec<String> = files
                .iter()
                .take(EVIDENCE_CAP)
                .map(|f| format!("{f}（未归属任何功能）"))
                .collect();
            if files.len() > EVIDENCE_CAP {
                evidence.push(format!("…还有 {} 个文件", files.len() - EVIDENCE_CAP));
            }
            // 项目根（无目录段）的指纹段用 `.`，避免空段产生 `cluster:`。
            let id_dir = if dir.is_empty() { "." } else { dir.as_str() };
            Candidate {
                id: format!("cluster:{id_dir}"),
                kind: "cluster",
                title: format!("{label} 下有 {} 个文件还没有归属功能", files.len()),
                suggest: format!(
                    "建议把这组文件归成一个功能（建议名「{name}」）；如需调整范围，用「改后采纳」在画布修改。"
                ),
                evidence,
                adopt: Some(AdoptPlan {
                    endpoint: "/api/feature/create",
                    body: json!({ "name": name, "files": files }),
                }),
                age_secs: None,
            }
        })
        .collect()
}

/// 规则 ②a：绑定目录文档失联——sources.json **显式**绑定（缺省绑定不算）的 docs 目录
/// 在磁盘上不存在（被删除或改名且绑定未跟随）。存在性由端点装配层判定
///（[`InboxInput::docs_binding_lost`]）。「采纳」= 解除这条失联绑定（清理，source/bind
/// dir=null）；「重新归属」（重新绑定到新位置）需要人指目录，走「改后采纳」去文档库页处理。
fn docbind_candidates(input: &InboxInput) -> Vec<Candidate> {
    let Some((lib, bind)) = input.docs_binding_lost else {
        return Vec::new();
    };
    let mut evidence = vec![format!("绑定：{lib} → {bind}")];
    evidence.push("这个目录在项目里已不存在（可能被改名或删除）".to_string());
    if let Some((secs, sum)) = input.lib_events.get(lib) {
        evidence.push(format!("最近一次相关记录：{}（{sum}）", rfc3339_of(*secs)));
    }
    vec![Candidate {
        id: format!("docbind:{lib}"),
        kind: "docbind",
        title: format!("文档库绑定的目录 {bind} 不在磁盘上"),
        suggest: "重新绑定到现在的目录（「改后采纳」去文档库页处理），或解除这条失联的绑定（采纳=解除绑定）。".to_string(),
        evidence,
        adopt: Some(AdoptPlan {
            endpoint: "/api/source/bind",
            body: json!({ "lib": lib, "dir": Value::Null }),
        }),
        age_secs: None,
    }]
}

/// 规则 ②b：任务引用的文档失联——task 的 docs 引用指向磁盘上已不存在的文件
/// （文档改名未跟随）。采纳 = 清理失联引用（task/update 只保留现存引用）；
/// 重新归属 = 改后采纳去任务库把引用改到新位置。
fn docref_candidates(input: &InboxInput) -> Vec<Candidate> {
    let mut out = Vec::new();
    for t in input.tasks {
        let exists = |rel: &String| t.root.join(rel).is_file();
        let missing: Vec<String> = t.task.docs.iter().filter(|d| !exists(d)).cloned().collect();
        if missing.is_empty() {
            continue;
        }
        let surviving: Vec<String> = t.task.docs.iter().filter(|d| exists(d)).cloned().collect();
        let mut evidence: Vec<String> = missing
            .iter()
            .take(EVIDENCE_CAP)
            .map(|d| format!("{d}（文件已不存在）"))
            .collect();
        if missing.len() > EVIDENCE_CAP {
            evidence.push(format!("…还有 {} 篇", missing.len() - EVIDENCE_CAP));
        }
        evidence.push(format!("现存引用 {} 篇 · 失联 {} 篇", surviving.len(), missing.len()));
        out.push(Candidate {
            id: format!("docref:{}", t.task.id),
            kind: "docref",
            title: format!("任务「{}」引用的文档有 {} 篇已找不到", t.task.title, missing.len()),
            suggest: "把引用改到文档的新位置（「改后采纳」去任务库改），或清理失联引用（采纳=清理）。".to_string(),
            evidence,
            adopt: Some(AdoptPlan {
                endpoint: "/api/task/update",
                body: json!({ "id": t.task.id, "docs": surviving }),
            }),
            age_secs: None,
        });
    }
    out
}

/// 规则 ③：未修坑超 [`PIT_VERIFY_STALE_DAYS`] 天未记验证 →「记一次验证」候选。
/// 最近一次记录 = events 里最后一条 refs.pit 命中；没有事件记录时按坑文件时刻起算。
/// 采纳 = pit/update verify+1（坑库页「记一次验证」同一动作）。
fn pitverify_candidates(input: &InboxInput) -> Vec<Candidate> {
    let mut out = Vec::new();
    for p in input.pits {
        if p.pit.state != "未修" {
            continue;
        }
        let Some((last_secs, sum, from_event)) = last_record(p.last_event.clone(), p.mtime_secs) else {
            continue;
        };
        let age = input.now_secs - last_secs;
        if age <= PIT_VERIFY_STALE_DAYS * DAY_SECS {
            continue;
        }
        let days = age / DAY_SECS;
        let mut evidence = vec!["状态：未修".to_string()];
        evidence.push(if from_event {
            format!("最近一次记录：{}（{sum}）", rfc3339_of(last_secs))
        } else {
            format!("没有任何记录，按文件时刻 {} 起算", rfc3339_of(last_secs))
        });
        evidence.push(format!("已验证 {} 次", p.pit.verify));
        out.push(Candidate {
            id: format!("pitverify:{}", p.pit.id),
            kind: "pitverify",
            title: format!("坑「{}」未修，已 {} 天没有记过验证", p.pit.title, days),
            suggest: "确认仍未修则记一次验证（采纳=记一次验证）；如已修复或已绕过，到坑库改状态。".to_string(),
            evidence,
            adopt: Some(AdoptPlan {
                endpoint: "/api/pit/update",
                body: json!({ "id": p.pit.id, "verify": p.pit.verify + 1 }),
            }),
            age_secs: Some(age),
        });
    }
    out
}

/// 规则 ④：任务停滞——可派发 / 进行中（设计·实现·验证中）超 [`TASK_STALL_DAYS`] 天无事件
/// →「跟进」候选。待分诊/等信息的任务归「待分诊」区（收件箱计数口径，原型 :725），不出
/// 停滞候选；已归档不提醒。「跟进」是人的动作（派发/改分诊/归档），没有确定性的直接落库
/// 含义，因此本类型**不提供「采纳」**（候选卡只有改后采纳与忽略）——如实缺省，不硬造写动作。
fn taskstall_candidates(input: &InboxInput) -> Vec<Candidate> {
    const ACTIVE_STAGES: [&str; 3] = ["设计中", "实现中", "验证中"];
    let mut out = Vec::new();
    for t in input.tasks {
        if t.task.stage == "已归档" {
            continue;
        }
        let dispatchable = t.task.tri == "可派发";
        let in_flight = ACTIVE_STAGES.contains(&t.task.stage.as_str());
        if !dispatchable && !in_flight {
            continue;
        }
        let Some((last_secs, sum, from_event)) = last_record(t.last_event.clone(), t.mtime_secs) else {
            continue;
        };
        let age = input.now_secs - last_secs;
        if age <= TASK_STALL_DAYS * DAY_SECS {
            continue;
        }
        let days = age / DAY_SECS;
        let where_at = if in_flight { &t.task.stage } else { &t.task.tri };
        let mut evidence = vec![format!(
            "分诊：{} · 阶段：{} · 负责人：{}",
            t.task.tri, t.task.stage, t.task.agent
        )];
        evidence.push(if from_event {
            format!("最近一次记录：{}（{sum}）", rfc3339_of(last_secs))
        } else {
            format!("没有任何记录，按文件时刻 {} 起算", rfc3339_of(last_secs))
        });
        evidence.push(format!("已停滞 {days} 天"));
        out.push(Candidate {
            id: format!("taskstall:{}", t.task.id),
            kind: "taskstall",
            title: format!("任务「{}」停在「{}」已 {} 天没有动静", t.task.title, where_at, days),
            suggest: "去任务库跟进这条任务：派发、改分诊或归档（「改后采纳」直达）。".to_string(),
            evidence,
            adopt: None,
            age_secs: Some(age),
        });
    }
    out
}

/// 规则 ⑥（M3 R5b，D27）：冲突预警——功能 F 的归属文档集中 **≥2 份**在最近一次体检通过
/// 之后被改动 →「结论可能已过期」候选。判定在 [`crate::conflict::doc_conflicts`]（同一份
/// 推导同时喂 `GET /api/checks` 的 `conflict` 字段——画布黄条/抽屉说明/收件箱候选同源），
/// 本函数只做候选文案。采纳 = 重新体检该功能（冲突的确定性解法：复检通过后基准前移，
/// 若无 ≥2 份新改动即归零）。
fn conflict_candidates(input: &InboxInput) -> Vec<Candidate> {
    let mut out = Vec::new();
    for c in input.doc_conflicts.values() {
        let n = c.docs.len();
        let mut evidence: Vec<String> = c
            .docs
            .iter()
            .take(EVIDENCE_CAP)
            .map(|d| format!("{d}（体检通过之后被改动）"))
            .collect();
        if n > EVIDENCE_CAP {
            evidence.push(format!("…还有 {} 份", n - EVIDENCE_CAP));
        }
        evidence.push(format!("最近一次体检通过：{}", rfc3339_of(rfc3339_secs(&c.base_at).unwrap_or(0))));
        out.push(Candidate {
            id: format!("conflict:{}", c.feature),
            kind: "conflict",
            title: format!("功能「{}」体检通过后有 {} 份相关文档被改动", c.name, n),
            suggest: format!(
                "体检通过后有 {} 份相关文档被改动——结论可能已过期。重新跑一次体检确认。", n
            ),
            evidence,
            adopt: Some(AdoptPlan {
                endpoint: "/api/checks/run",
                body: json!({ "feature": c.feature }),
            }),
            age_secs: None,
        });
    }
    out
}

/// 最近一次记录：有事件用事件时刻；否则退回文件时刻。返回 (epoch 秒, sum, 是否来自事件)。
fn last_record(last_event: Option<(i64, String)>, mtime_secs: i64) -> Option<(i64, String, bool)> {
    match last_event {
        Some((secs, sum)) => Some((secs, sum, true)),
        None if mtime_secs > 0 => Some((mtime_secs, String::new(), false)),
        None => None,
    }
}

/// 证据行里的时刻：RFC 3339 UTC（秒精度）；无时刻（0）显示「未知时刻」。
fn rfc3339_of(epoch_secs: i64) -> String {
    if epoch_secs <= 0 {
        return "未知时刻".to_string();
    }
    format_rfc3339_utc(UNIX_EPOCH + std::time::Duration::from_secs(epoch_secs as u64))
}

/// 文件修改时刻 → epoch 秒（不可得返回 0，调用方按「无时刻」处理）。
pub fn mtime_secs_of(p: &Path) -> i64 {
    p.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 当前 epoch 秒。
pub fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 宽容解析 RFC 3339 时刻为 epoch 秒（`Z` / `±HH:MM` / `±HHMM`；解析不了返回 None，
/// 调用方退回文件时刻）。events.jsonl 引擎盖章恒为 `Z` 结尾；手写行允许带偏移。
pub fn rfc3339_secs(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { s.get(r).and_then(|x| x.parse::<i64>().ok()) };
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(sec)) =
        (num(0..4), num(5..7), num(8..10), num(11..13), num(14..16), num(17..19))
    else {
        return None;
    };
    let days = days_from_civil(y, mo, d)?;
    let mut secs = days * DAY_SECS + h * 3_600 + mi * 60 + sec;
    let rest = s[19..].trim();
    if rest.is_empty() || rest.eq_ignore_ascii_case("z") {
        return Some(secs);
    }
    let tz = rest.as_bytes();
    let (sign, off) = match tz[0] {
        b'+' => (1i64, &rest[1..]),
        b'-' => (-1i64, &rest[1..]),
        _ => return None,
    };
    let (oh, om) = match off.split_once(':') {
        Some((a, c)) => (a.parse::<i64>().ok()?, c.parse::<i64>().ok()?),
        None if off.len() == 4 => (off[..2].parse::<i64>().ok()?, off[2..].parse::<i64>().ok()?),
        None => return None,
    };
    secs -= sign * (oh * 3_600 + om * 60);
    Some(secs)
}

/// 自 1970-01-01 起的天数（Howard Hinnant days_from_civil；月份/日期越界返回 None）。
fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let yy = if m <= 2 { y - 1 } else { y };
    let era = if yy >= 0 { yy } else { yy - 399 } / 400;
    let yoe = yy - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feature(id: &str, files: &[&str]) -> Feature {
        Feature {
            id: id.into(),
            name: format!("功能{id}"),
            note: None,
            files: files.iter().map(|s| s.to_string()).collect(),
            check: None,
            owner: None,
            acceptance: None,
        }
    }

    fn task(id: &str, tri: &str, stage: &str, docs: &[&str], root: PathBuf) -> TaskRef {
        TaskRef {
            task: Task {
                id: id.into(),
                title: format!("任务{id}"),
                task_type: String::new(),
                stage: stage.into(),
                tri: tri.into(),
                planned: vec![],
                actual: vec![],
                files: vec![],
                agent: "待派发".into(),
                docs: docs.iter().map(|s| s.to_string()).collect(),
                covers: None,
                evidence: None,
                body: String::new(),
            },
            root,
            mtime_secs: 0,
            last_event: None,
        }
    }

    fn pit(id: &str, state: &str, verify: u64) -> PitRef {
        PitRef {
            pit: Pit {
                id: id.into(),
                title: format!("坑{id}"),
                state: state.into(),
                mounts: vec![],
                src: String::new(),
                verify,
                life: "试用".into(),
                why: String::new(),
                how: String::new(),
                vcmd: None,
                body: String::new(),
            },
            mtime_secs: 0,
            last_event: None,
        }
    }

    fn owned(files: &[&str]) -> Vec<String> {
        files.iter().map(|s| s.to_string()).collect()
    }

    fn collect<'a>(
        files: &'a [String],
        features: &'a [Feature],
        docs_lost: Option<(&'a str, &'a str)>,
        tasks: &'a [TaskRef],
        pits: &'a [PitRef],
        now: i64,
    ) -> Vec<Candidate> {
        provider_for().collect(&InboxInput {
            files,
            features,
            docs_binding_lost: docs_lost,
            lib_events: &std::collections::BTreeMap::new(),
            tasks,
            pits,
            doc_conflicts: &std::collections::BTreeMap::new(),
            now_secs: now,
        })
    }

    const NOW: i64 = 1_800_000_000; // 2027-01-15T06:40:00Z（固定基准，不依赖真实时钟）

    #[test]
    fn provider_is_rules_and_cluster_threshold_boundary_holds() {
        let feats = [feature("F1", &["lib/a.mjs"])];
        let empty: Vec<TaskRef> = vec![];
        let no_pits: Vec<PitRef> = vec![];
        // 2 个未归属文件（阈值 3 以下）→ 无聚簇候选。
        let files = owned(&["lib/a.mjs", "lib/b.mjs", "lib/c.mjs"]);
        assert_eq!(collect(&files, &feats, None, &empty, &no_pits, NOW).len(), 0);
        // 第 4 个文件落进同目录（3 个未归属）→ 候选出现，文件集与采纳建议正确。
        let files = owned(&["lib/a.mjs", "lib/b.mjs", "lib/c.mjs", "lib/d.mjs"]);
        let got = collect(&files, &feats, None, &empty, &no_pits, NOW);
        assert_eq!(got.len(), 1, "{got:?}");
        let c = &got[0];
        assert_eq!(c.id, "cluster:lib");
        assert_eq!(c.kind, "cluster");
        assert!(c.title.contains("3 个文件"), "{}", c.title);
        let adopt = c.adopt.as_ref().unwrap();
        assert_eq!(adopt.endpoint, "/api/feature/create");
        assert_eq!(adopt.body["name"], "lib");
        assert_eq!(adopt.body["files"], json!(["lib/b.mjs", "lib/c.mjs", "lib/d.mjs"]));
        // 分属两个目录：各成候选（≥3），按文件数降序。
        let files = owned(&[
            "lib/a.mjs", "lib/b.mjs", "lib/c.mjs", "lib/d.mjs",
            "ops/x.js", "ops/y.js", "ops/z.js",
        ]);
        let got = collect(&files, &feats, None, &empty, &no_pits, NOW);
        assert_eq!(got.iter().filter(|c| c.kind == "cluster").count(), 2);
        assert_eq!(got[0].id, "cluster:lib", "文件多者优先");
        // 项目根聚簇（无目录段）id 用 `.`，建议名「根目录文件」。
        let files = owned(&["a.js", "b.js", "c.js", "lib/a.mjs"]);
        let got = collect(&files, &feats, None, &empty, &no_pits, NOW);
        let root = got.iter().find(|c| c.kind == "cluster").unwrap();
        assert_eq!(root.id, "cluster:.");
        assert_eq!(root.adopt.as_ref().unwrap().body["name"], "根目录文件");
    }

    #[test]
    fn pitverify_and_taskstall_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let feats: Vec<Feature> = vec![];
        let empty: Vec<TaskRef> = vec![];
        let day: i64 = DAY_SECS;
        // 未修坑：文件时刻 15 天前 → 出候选；13 天前 → 不出（14 天阈值两侧）；已修老坑 → 不出。
        let mut pits = vec![pit("p1", "未修", 0)];
        pits[0].mtime_secs = NOW - 15 * day;
        let got = collect(&[], &feats, None, &empty, &pits, NOW);
        assert_eq!(got.iter().filter(|c| c.kind == "pitverify").count(), 1, "{got:?}");
        let c = got.iter().find(|c| c.kind == "pitverify").unwrap();
        assert!(c.title.contains("15 天"), "{}", c.title);
        let adopt = c.adopt.as_ref().unwrap();
        assert_eq!(adopt.endpoint, "/api/pit/update");
        assert_eq!(adopt.body, json!({ "id": "p1", "verify": 1 }), "采纳 = verify+1");
        pits[0].mtime_secs = NOW - 13 * day;
        assert_eq!(collect(&[], &feats, None, &empty, &pits, NOW).len(), 0);
        pits[0].pit.state = "已修".to_string();
        pits[0].mtime_secs = NOW - 30 * day;
        assert_eq!(collect(&[], &feats, None, &empty, &pits, NOW).len(), 0, "已修/已绕过不出验证提醒");
        // 事件记录优先于文件时刻：坑文件很老但昨天刚记过 → 不出候选。
        let mut pits = vec![pit("p2", "未修", 3)];
        pits[0].mtime_secs = NOW - 30 * day;
        pits[0].last_event = Some((NOW - day, "验证坑p2".into()));
        assert_eq!(collect(&[], &feats, None, &empty, &pits, NOW).len(), 0);
        // 任务停滞：可派发 8 天 → 出；恰好 7 天 → 不出（「超 N 天」为严格大于）；进行中 8 天 → 出；
        // 待分诊老任务 → 不出（归待分诊区）；已归档 → 不出；两天前有事件 → 不出。
        let mut tasks = vec![task("t1", "可派发", "未开工", &[], dir.path().to_path_buf())];
        tasks[0].mtime_secs = NOW - 8 * day;
        let got = collect(&[], &feats, None, &tasks, &[], NOW);
        assert_eq!(got.iter().filter(|c| c.kind == "taskstall").count(), 1, "{got:?}");
        let c = got.iter().find(|c| c.kind == "taskstall").unwrap();
        assert!(c.title.contains("停在「可派发」"), "{}", c.title);
        assert!(c.adopt.is_none(), "跟进没有确定性写动作，不提供采纳");
        assert_eq!(c.id, "taskstall:t1");
        tasks[0].mtime_secs = NOW - 7 * day;
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0);
        tasks[0].task.stage = "实现中".into();
        tasks[0].mtime_secs = NOW - 8 * day;
        let got = collect(&[], &feats, None, &tasks, &[], NOW);
        assert_eq!(got.iter().filter(|c| c.kind == "taskstall").count(), 1);
        assert!(got[0].title.contains("停在「实现中」"));
        tasks[0].task.stage = "未开工".into();
        tasks[0].task.tri = "待分诊".into();
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0, "待分诊任务归待分诊区");
        tasks[0].task.tri = "可派发".into();
        tasks[0].task.stage = "已归档".into();
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0, "已归档不提醒");
        tasks[0].task.stage = "验证中".into();
        tasks[0].mtime_secs = NOW - 30 * day;
        tasks[0].last_event = Some((NOW - 2 * day, "更新任务任务t1".into()));
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0, "有近期记录不算停滞");
    }

    #[test]
    fn docref_needs_existing_files_and_lists_missing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::write(root.join("docs").join("ok.md"), "# 好\n").unwrap();
        let feats: Vec<Feature> = vec![];
        let tasks = vec![task("t1", "待分诊", "未开工", &["docs/ok.md", "docs/gone.md"], root.to_path_buf())];
        let got = collect(&[], &feats, None, &tasks, &[], NOW);
        assert_eq!(got.len(), 1, "{got:?}");
        let c = &got[0];
        assert_eq!(c.id, "docref:t1");
        let adopt = c.adopt.as_ref().unwrap();
        assert_eq!(adopt.endpoint, "/api/task/update");
        assert_eq!(adopt.body, json!({ "id": "t1", "docs": ["docs/ok.md"] }), "采纳 = 清理失联引用");
        assert!(c.evidence.iter().any(|l| l.contains("docs/gone.md")), "{:?}", c.evidence);
        assert!(c.evidence.iter().any(|l| l.contains("现存引用 1 篇 · 失联 1 篇")));
        // 引用全部健在 → 无候选。
        let tasks = vec![task("t2", "待分诊", "未开工", &["docs/ok.md"], root.to_path_buf())];
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0);
        // 没有任何 docs 引用 → 无候选。
        let tasks = vec![task("t3", "待分诊", "未开工", &[], root.to_path_buf())];
        assert_eq!(collect(&[], &feats, None, &tasks, &[], NOW).len(), 0);
    }

    #[test]
    fn docbind_only_fires_for_lost_dir_and_adopts_unbind() {
        // 目录健在 → 不出候选（docs_binding_lost 由装配层判定，None 直接空表）。
        assert!(collect(&[], &[], None, &[], &[], NOW).is_empty());
        let mut libs = std::collections::BTreeMap::new();
        libs.insert("docs".to_string(), (1_700_000_000i64, "绑定 docs → docs/".to_string()));
        let input = InboxInput {
            files: &[],
            features: &[],
            docs_binding_lost: Some(("docs", "docs/")),
            lib_events: &libs,
            tasks: &[],
            pits: &[],
            doc_conflicts: &std::collections::BTreeMap::new(),
            now_secs: NOW,
        };
        let got = provider_for().collect(&input);
        assert_eq!(got.len(), 1, "{got:?}");
        let c = &got[0];
        assert_eq!(c.id, "docbind:docs");
        assert!(c.evidence.iter().any(|l| l.contains("已不存在")), "{:?}", c.evidence);
        assert!(c.evidence.iter().any(|l| l.contains("绑定 docs → docs/")), "证据行引用来源记录");
        let adopt = c.adopt.as_ref().unwrap();
        assert_eq!(adopt.endpoint, "/api/source/bind");
        assert_eq!(adopt.body, json!({ "lib": "docs", "dir": Value::Null }), "采纳 = 解除绑定");
    }

    #[test]
    fn conflict_candidates_render_d27_wording_and_adopt_recheck() {
        // 规则 ⑥（M3 R5b，D27）：判定由 doc_conflicts 装配层给入（conflict.rs 单测守判定），
        // 这里守候选呈现——id/type/D27 白话文案/证据行/采纳=复检该功能。
        let mut conflicts = std::collections::BTreeMap::new();
        conflicts.insert(
            "F1".to_string(),
            crate::conflict::DocConflict {
                feature: "F1".into(),
                name: "巡检".into(),
                docs: vec!["docs/a.md".into(), "docs/b.md".into()],
                base_at: "2026-11-14T08:00:00Z".into(),
            },
        );
        let input = InboxInput {
            files: &[],
            features: &[],
            docs_binding_lost: None,
            lib_events: &std::collections::BTreeMap::new(),
            tasks: &[],
            pits: &[],
            doc_conflicts: &conflicts,
            now_secs: NOW,
        };
        let got = provider_for().collect(&input);
        assert_eq!(got.len(), 1, "{got:?}");
        let c = &got[0];
        assert_eq!((c.id.as_str(), c.kind), ("conflict:F1", "conflict"));
        assert_eq!(c.title, "功能「巡检」体检通过后有 2 份相关文档被改动");
        assert_eq!(
            c.suggest,
            "体检通过后有 2 份相关文档被改动——结论可能已过期。重新跑一次体检确认。"
        );
        assert!(c.evidence.iter().any(|l| l.contains("docs/a.md（体检通过之后被改动）")), "{:?}", c.evidence);
        assert!(c.evidence.iter().any(|l| l.contains("最近一次体检通过：2026-11-14T08:00:00Z")));
        let adopt = c.adopt.as_ref().unwrap();
        assert_eq!(adopt.endpoint, "/api/checks/run");
        assert_eq!(adopt.body, json!({ "feature": "F1" }), "采纳 = 复检该功能");
        assert_eq!(c.age_secs, None, "规则是份数阈值不是天数，无年龄");
    }

    #[test]
    fn rfc3339_parsing_handles_offsets_and_garbage() {
        // 基准：1794096000 = 2026-11-08T00:00:00Z（events.rs 同款锚点）。
        assert_eq!(rfc3339_secs("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(rfc3339_secs("2026-11-08T00:00:00Z"), Some(1_794_096_000));
        assert_eq!(rfc3339_secs("2026-11-08T12:00:00+08:00"), Some(1_794_096_000 + 4 * 3_600), "12:00+08:00 = 04:00Z");
        assert_eq!(rfc3339_secs("2026-11-08T00:00:00-04:00"), Some(1_794_096_000 + 4 * 3_600), "00:00-04:00 = 04:00Z");
        assert_eq!(rfc3339_secs("2026-11-08T12:00:00+0800"), Some(1_794_096_000 + 4 * 3_600), "紧凑偏移同义");
        assert_eq!(rfc3339_secs("2026-11-08T12:00:00"), Some(1_794_096_000 + 12 * 3_600), "无时区按 UTC");
        assert_eq!(rfc3339_secs("不行"), None);
        assert_eq!(rfc3339_secs("2026-13-08T12:00:00Z"), None, "月份越界拒收");
        assert_eq!(rfc3339_of(0), "未知时刻");
        assert_eq!(rfc3339_of(1_794_096_000), "2026-11-08T00:00:00Z");
    }
}
