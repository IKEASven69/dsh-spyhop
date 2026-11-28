//! `GET /api/replay`（M3 R5a，PLAN §13.2-D26）：按时刻重建历史态——只读零写入。
//!
//! 素材三件（D26 拍板原文）：①`.archmap/history/` 写前快照批次（manifest 有 at/op、
//! 文件全文快照即历史字节）重建 features.json / layout.json / specs / tasks / pits /
//! memory 的对象状态；②`checks.jsonl` 按 `at ≤ t` 过滤后跑同一健康推导纯函数
//! （`derive_health`）得历史三态；③`events.jsonl` 按 `at ≤ t` 过滤渲染时间线。
//!
//! 批次选择口径（D26「含该文件的最晚 ≤at 快照批次」逐字落地）：对每个文件取
//! `manifest.at ≤ at` 的最新批次；同秒多批次取批次 id 较大者（id 内嵌微秒 = 更晚）。
//! 快照是**写前快照**（D17：批次内容 = 触发那次改动之前的内容），因此响应必附
//! `effective_at`（实际采用的快照时刻，恒 ≤ at）与写前快照口径的 notes——界面按
//! `effective_at` 显示「正在查看 <时刻> 的历史状态」，绝不把 at 之后的素材猜补进来。
//!
//! 缺素材如实标注（D26 / §13.6-25，绝不猜测补全）：某文件该时刻无快照 → 不显示并在
//! `gaps[]` 注明口径；`at` 早于该维度最早快照（如 history 出现之前的早期时段）→
//! `no_material`「该时段无留档」。快照覆盖不到的维度（代码层扫描态是引擎缓存无历史，
//! D5 口径）走 `notes[]` 如实说明。
//!
//! 确定性（契约「同 at 两次调用逐字节一致」）：全部输入来自快照字节与只追加文件的
//! `at ≤ t` 过滤；健康推导传历史挂载集 + 空 git/文档/mtime 素材（当时的改动证据没有
//! 留档——如实给空输入，不借用当前盘面状态），响应不含任何「当前时刻」字段。

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use archmap_core::protocol::checks::{entries_for, read_entries, CheckEntry, CHECKS_FILE};
use archmap_core::protocol::events::{read_events_since, Event};
use archmap_core::protocol::features::{Feature, FeaturesFile};
use archmap_core::protocol::history::{history_dir, read_batches, MANIFEST_FILE};
use archmap_core::protocol::layout::LayoutFile;
use archmap_core::protocol::memory::Memory;
use archmap_core::protocol::md::MdDoc;
use archmap_core::protocol::pit::Pit;
use archmap_core::protocol::specs::Spec;
use archmap_core::protocol::tasks::Task;
use archmap_core::protocol::{
    ProtocolError, ARCHMAP_DIR, EVENTS_FILE, FEATURES_FILE, LAYOUT_FILE,
};

use crate::checks::{derive_health, FeatureHealth, FeatureRef, HealthInput};
use crate::inbox::rfc3339_secs;

/// 缺口条目（响应 `gaps[]` 一项）。`code`：`no_material` = 该时段无留档（维度级）；
/// `no_snapshot` = 逐对象无快照（对象级，按口径不显示）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayGap {
    pub scope: String,
    pub code: String,
    pub message: String,
}

/// 一个可选批次（候选列表按 `at` 升序、同秒按批次 id 升序）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchPick {
    pub id: String,
    pub at: String,
    pub at_secs: i64,
}

/// 纯函数：候选（升序）里最晚 `≤ at_secs` 的批次。None = 该时刻无留档。
/// 同秒多批次靠升序遍历取最后一个（id 升序 = 微秒更晚）。
pub fn latest_le(cands: &[BatchPick], at_secs: i64) -> Option<&BatchPick> {
    cands.iter().filter(|c| c.at_secs <= at_secs).last()
}

/// 纯函数：条目时刻是否 ≤ at（`checks`/`events` 的 `at ≤ t` 过滤口径）。
/// 时间无法解析的条目**保留**（引擎写出的时刻恒可解析；手编无法定位的条目不静默丢素材）。
pub fn keep_at(entry_at: &str, at_secs: i64) -> bool {
    rfc3339_secs(entry_at).map_or(true, |s| s <= at_secs)
}

/// 纯函数：维度缺口分类（D26 缺口标注）。
/// - `missing` 空 → 无缺口；
/// - 全部缺失 且 该维度存在晚于 at 的快照 → `no_material`「该时段无留档」（早期时段口径）；
/// - 其余（部分缺失 / 该维度从未快照）→ `no_snapshot` 逐路径列明「按口径不显示」。
pub fn gap_for(
    scope: &str,
    label: &str,
    known: &[String],
    missing: &[String],
    has_later: bool,
) -> Option<ReplayGap> {
    if missing.is_empty() {
        return None;
    }
    if missing.len() >= known.len() && has_later {
        return Some(ReplayGap {
            scope: scope.into(),
            code: "no_material".into(),
            message: format!(
                "该时段无留档：{label}在所选时刻没有可用快照（对象多为该时刻之后创建或改动），不显示、不猜测补全"
            ),
        });
    }
    let strip = format!("{ARCHMAP_DIR}/");
    let list = missing
        .iter()
        .map(|p| p.strip_prefix(&strip).unwrap_or(p).to_string())
        .collect::<Vec<_>>()
        .join("、");
    Some(ReplayGap {
        scope: scope.into(),
        code: "no_snapshot".into(),
        message: format!(
            "以下对象在所选时刻没有留档快照（多为该时刻之后创建或改动），按口径不显示：{list}"
        ),
    })
}

/// 一次回放的重建产物（端点侧序列化成响应 JSON）。
#[derive(Debug)]
pub struct ReplayOutcome {
    /// 实际采用的快照时刻（全部选取批次里最晚者；无选取 → None）。
    pub effective_at: Option<String>,
    /// 对应的批次 id（与 `effective_at` 同批）。
    pub batch: Option<String>,
    /// 历史功能（features.json 快照字节重建；该时刻无快照 → None = 不显示）。
    pub features: Option<Vec<Feature>>,
    /// 历史布局（layout.json 快照字节重建；该时刻无快照 → None）。
    pub layout: Option<LayoutFile>,
    pub tasks: Vec<Task>,
    pub specs: Vec<Spec>,
    pub pits: Vec<Pit>,
    pub memory: Vec<Memory>,
    /// 历史三态（`at ≤ t` 的记录子流跑同一 `derive_health`；见模块头空输入口径）。
    pub health: Vec<FeatureHealth>,
    /// `at ≤ t` 的全部检查记录（旧→新；响应侧按 `CHECKS_TAIL_LIMIT` 取尾）。
    pub checks: Vec<CheckEntry>,
    /// `at ≤ t` 的全部事件（旧→新）。
    pub events: Vec<Event>,
    pub gaps: Vec<ReplayGap>,
    pub notes: Vec<String>,
}

/// 快照字节 → UTF-8 文本。批次声明了却读不到 = 协议库损坏，显式暴露（R1 口径）。
fn snapshot_text(root: &Path, batch_id: &str, rel_in_batch: &str) -> Result<String, ProtocolError> {
    let path = history_dir(root).join(batch_id).join(rel_in_batch);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Err(ProtocolError::Invalid {
                path,
                message: format!("批次内快照文件缺失：{batch_id}/{rel_in_batch}"),
            });
        }
        Err(e) => return Err(ProtocolError::Io { path, source: e }),
    };
    String::from_utf8(bytes).map_err(|_| ProtocolError::Invalid {
        path,
        message: "快照内容不是 UTF-8 文本".into(),
    })
}

/// md 快照 → 解析（格式错误显式暴露，行号沿用快照文本行号）。
fn parse_md(root: &Path, batch_id: &str, rel_in_batch: &str, text: &str) -> Result<MdDoc, ProtocolError> {
    let path = history_dir(root).join(batch_id).join(rel_in_batch);
    MdDoc::parse(text).map_err(|e| ProtocolError::Format { path, line: e.line, message: e.message })
}

/// 目录下当前磁盘的 `.md` 文件（项目根相对 `.archmap/…` 形态；目录缺失 → 空）。
fn current_md_paths(root: &Path, dir: &str) -> Vec<String> {
    let d = root.join(ARCHMAP_DIR).join(dir);
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(d) else { return out };
    for e in rd.filter_map(|e| e.ok()) {
        let p = e.path();
        if p.is_file() && p.extension().is_some_and(|x| x == "md") {
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                out.push(format!("{ARCHMAP_DIR}/{dir}/{name}"));
            }
        }
    }
    out
}

/// 单文件维度（features/layout）的已知路径：出现在任一 manifest 或当前磁盘存在。
fn known_singleton(root: &Path, all_files: &BTreeSet<String>, name: &str) -> Vec<String> {
    let path = format!("{ARCHMAP_DIR}/{name}");
    if all_files.contains(&path) || root.join(&path).is_file() {
        vec![path]
    } else {
        Vec::new()
    }
}

/// md 文件的 stem（`tasks/t1.md` → `t1`）。
fn stem_of(path: &str) -> String {
    path.rsplit('/')
        .next()
        .unwrap_or("")
        .trim_end_matches(".md")
        .to_string()
}

/// 选取状态：`effective` = (secs, 批次 id, 批次 at)，恒取最晚的选取批次。
fn take_effective(
    cands: &BTreeMap<String, Vec<BatchPick>>,
    path: &str,
    at_secs: i64,
    effective: &mut Option<(i64, String, String)>,
) -> Option<(String, String)> {
    let pick = latest_le(cands.get(path)?, at_secs)?;
    let key = (pick.at_secs, pick.id.clone(), pick.at.clone());
    match effective {
        None => *effective = Some(key),
        Some(cur) if key > *cur => *effective = Some(key),
        _ => {}
    }
    let rel = path.strip_prefix(&format!("{ARCHMAP_DIR}/")).unwrap_or(path).to_string();
    Some((pick.id.clone(), rel))
}

/// 是否存在晚于 at 的该路径快照（缺口分类用）。
fn has_later(cands: &BTreeMap<String, Vec<BatchPick>>, path: &str, at_secs: i64) -> bool {
    cands.get(path).is_some_and(|l| l.iter().any(|c| c.at_secs > at_secs))
}

/// 集合维度（tasks/specs/pits/memory）的选取：已知路径 = manifest 声明 ∪ 当前磁盘。
#[allow(clippy::too_many_arguments)]
fn pick_md_scope(
    root: &Path,
    dir: &str,
    scope: &str,
    label: &str,
    cands: &BTreeMap<String, Vec<BatchPick>>,
    all_files: &BTreeSet<String>,
    at_secs: i64,
    effective: &mut Option<(i64, String, String)>,
    gaps: &mut Vec<ReplayGap>,
) -> Result<Vec<(String, String, String)>, ProtocolError> {
    let prefix = format!("{ARCHMAP_DIR}/{dir}/");
    let mut known: BTreeSet<String> = BTreeSet::new();
    for f in all_files {
        if f.starts_with(&prefix) && f.ends_with(".md") {
            known.insert(f.clone());
        }
    }
    for p in current_md_paths(root, dir) {
        known.insert(p);
    }
    let known: Vec<String> = known.into_iter().collect();
    let mut missing = Vec::new();
    let mut picked = Vec::new();
    let mut any_later = false;
    for p in &known {
        if has_later(cands, p, at_secs) {
            any_later = true;
        }
        match take_effective(cands, p, at_secs, effective) {
            Some((id, rel)) => picked.push((p.clone(), id, rel)),
            None => missing.push(p.clone()),
        }
    }
    if let Some(g) = gap_for(scope, label, &known, &missing, any_later) {
        gaps.push(g);
    }
    // 路径序输出（确定性）。
    picked.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(picked)
}

/// 按 `at` 重建项目历史态（只读零写入）。`at` 已由调用方解析为 `at_secs`
/// （解析失败属参数错误，不进本函数）。损坏 manifest / 快照缺失 / 解析失败 →
/// `ProtocolError` 显式暴露（引擎管理的协议库损坏必须暴露，R1 口径）。
pub fn build_replay(root: &Path, at_secs: i64) -> Result<ReplayOutcome, ProtocolError> {
    let batches = read_batches(root)?; // 新→旧；manifest 损坏在此显式报出
    // 批次升序（(at 秒, 批次 id)）；manifest.at 无法解析 = 损坏（引擎恒写 RFC 3339）。
    let mut ordered: Vec<(i64, String, String, Vec<String>)> = Vec::new();
    for b in &batches {
        let secs = rfc3339_secs(&b.at).ok_or_else(|| ProtocolError::Invalid {
            path: history_dir(root).join(&b.id).join(MANIFEST_FILE),
            message: format!("manifest 的 at 不是 RFC 3339 时刻：{}", b.at),
        })?;
        ordered.push((secs, b.id.clone(), b.at.clone(), b.files.iter().map(|f| f.path.clone()).collect()));
    }
    ordered.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));

    let mut cands: BTreeMap<String, Vec<BatchPick>> = BTreeMap::new();
    let mut all_files: BTreeSet<String> = BTreeSet::new();
    for (secs, id, at_s, files) in &ordered {
        for f in files {
            all_files.insert(f.clone());
            cands.entry(f.clone()).or_default().push(BatchPick {
                id: id.clone(),
                at: at_s.clone(),
                at_secs: *secs,
            });
        }
    }

    let mut effective: Option<(i64, String, String)> = None;
    let mut gaps: Vec<ReplayGap> = Vec::new();

    // ---- features / layout（单文件维度）----
    let feat_known = known_singleton(root, &all_files, FEATURES_FILE);
    let mut feat_missing = Vec::new();
    let mut feat_pick = None;
    for p in &feat_known {
        match take_effective(&cands, p, at_secs, &mut effective) {
            Some(x) => feat_pick = Some(x),
            None => feat_missing.push(p.clone()),
        }
    }
    let feat_later = feat_known.first().is_some_and(|p| has_later(&cands, p, at_secs));
    if let Some(g) = gap_for("features", "功能", &feat_known, &feat_missing, feat_later) {
        gaps.push(g);
    }
    let features = match &feat_pick {
        None => None,
        Some((id, rel)) => {
            let text = snapshot_text(root, id, rel)?;
            let path = history_dir(root).join(id).join(rel);
            let file: FeaturesFile =
                serde_json::from_str(&text).map_err(|e| ProtocolError::Json { path: path.clone(), source: e })?;
            file.validate().map_err(|m| ProtocolError::Invalid { path, message: m })?;
            Some(file.features)
        }
    };

    let lay_known = known_singleton(root, &all_files, LAYOUT_FILE);
    let mut lay_missing = Vec::new();
    let mut lay_pick = None;
    for p in &lay_known {
        match take_effective(&cands, p, at_secs, &mut effective) {
            Some(x) => lay_pick = Some(x),
            None => lay_missing.push(p.clone()),
        }
    }
    let lay_later = lay_known.first().is_some_and(|p| has_later(&cands, p, at_secs));
    if let Some(g) = gap_for("layout", "布局", &lay_known, &lay_missing, lay_later) {
        gaps.push(g);
    }
    let layout = match &lay_pick {
        None => None,
        Some((id, rel)) => {
            let text = snapshot_text(root, id, rel)?;
            let path = history_dir(root).join(id).join(rel);
            let file: LayoutFile =
                serde_json::from_str(&text).map_err(|e| ProtocolError::Json { path: path.clone(), source: e })?;
            file.validate().map_err(|m| ProtocolError::Invalid { path, message: m })?;
            Some(file)
        }
    };

    // ---- 集合维度（tasks / specs / pits / memory）----
    let task_picks = pick_md_scope(
        root, "tasks", "tasks", "任务", &cands, &all_files, at_secs, &mut effective, &mut gaps,
    )?;
    let spec_picks = pick_md_scope(
        root, "specs", "specs", "需求", &cands, &all_files, at_secs, &mut effective, &mut gaps,
    )?;
    let pit_picks = pick_md_scope(
        root, "pits", "pits", "坑", &cands, &all_files, at_secs, &mut effective, &mut gaps,
    )?;
    let mem_picks = pick_md_scope(
        root, "memory", "memory", "项目知识", &cands, &all_files, at_secs, &mut effective, &mut gaps,
    )?;

    let mut tasks = Vec::new();
    for (path, id, rel) in task_picks {
        let text = snapshot_text(root, &id, &rel)?;
        let doc = parse_md(root, &id, &rel, &text)?;
        tasks.push(Task::from_doc(&doc, &stem_of(&path)));
    }
    let mut specs = Vec::new();
    for (path, id, rel) in spec_picks {
        let text = snapshot_text(root, &id, &rel)?;
        let doc = parse_md(root, &id, &rel, &text)?;
        // mtime：快照没有盘上时刻（0 = 未知，Spec::from_doc 同款测试口径）。
        specs.push(Spec::from_doc(&doc, &stem_of(&path), 0));
    }
    let mut pits = Vec::new();
    for (path, id, rel) in pit_picks {
        let text = snapshot_text(root, &id, &rel)?;
        let doc = parse_md(root, &id, &rel, &text)?;
        pits.push(Pit::from_doc(&doc, &stem_of(&path)));
    }
    let mut memory = Vec::new();
    for (path, id, rel) in mem_picks {
        let text = snapshot_text(root, &id, &rel)?;
        let doc = parse_md(root, &id, &rel, &text)?;
        memory.push(Memory::from_doc(&doc, &stem_of(&path)));
    }

    // ---- checks：at ≤ t 过滤 → 同一健康推导纯函数（历史三态）----
    let dir = root.join(ARCHMAP_DIR);
    let (entries, _total) = read_entries(&dir.join(CHECKS_FILE))?;
    let filtered: Vec<CheckEntry> = entries
        .into_iter()
        .filter(|e| keep_at(e.at(), at_secs))
        .collect();
    let mut health = Vec::new();
    if let Some(feats) = &features {
        let empty_docs: Vec<(String, u64)> = Vec::new();
        let empty_mtimes: BTreeMap<String, u64> = BTreeMap::new();
        for f in feats.iter().filter(|f| f.check.is_some()) {
            let records = entries_for(&filtered, &f.id, None);
            // 历史三态空输入口径（D26「同一健康推导纯函数」+ 模块头确定性纪律）：
            // 当时的 git 改动集 / 归属文档 mtime / 挂载文件 mtime 没有留档 → 一律空，
            // 不借用当前盘面（既非历史事实又破坏确定性）。挂载集变化判据②由记录内
            // files 快照与历史挂载集比对，照常生效。
            health.push(derive_health(
                &FeatureRef { id: &f.id, name: &f.name, check: f.check.as_deref().unwrap_or("") },
                &HealthInput {
                    records: &records,
                    files: &f.files,
                    git_changes: None,
                    docs: &empty_docs,
                    file_mtimes: &empty_mtimes,
                },
            ));
        }
    }

    // ---- events：at ≤ t 过滤 ----
    let page = read_events_since(&dir.join(EVENTS_FILE), 0)?;
    let events: Vec<Event> = page.events.into_iter().filter(|e| keep_at(&e.at, at_secs)).collect();

    // ---- notes（固定文案；D26 写前快照口径 + 代码层不回放口径如实说明）----
    let mut notes = vec![
        "画布回放只显示功能层：目录与文件的扫描结果没有历史留档，不猜测补全".to_string(),
        "体检的历史结论按当时的体检记录推导；当时的文件改动证据没有留档，改动清单不回放".to_string(),
    ];
    let (effective_at, batch) = match effective {
        None => (None, None),
        Some((secs, id, at_s)) => {
            if secs < at_secs {
                notes.push(
                    "所选时刻之后没有更近的留档，按最晚可用留档时刻重建（留档是写前快照，记录的是触发那次改动之前的内容）"
                        .to_string(),
                );
            }
            (Some(at_s), Some(id))
        }
    };

    Ok(ReplayOutcome {
        effective_at,
        batch,
        features,
        layout,
        tasks,
        specs,
        pits,
        memory,
        health,
        checks: filtered,
        events,
        gaps,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checks::HEALTH_PASS;
    use archmap_core::protocol::checks::{append_entry, CheckRecord};
    use archmap_core::protocol::events::append_event;
    use archmap_core::protocol::history::snapshot_before;
    use serde_json::{json, Value};
    use std::path::PathBuf;

    // ---- 纯函数 ----

    #[test]
    fn latest_le_picks_boundary_and_ties() {
        let c = vec![
            BatchPick { id: "20261118T100000000001Z".into(), at: "2026-11-18T10:00:00Z".into(), at_secs: 100 },
            BatchPick { id: "20261118T100000000002Z".into(), at: "2026-11-18T10:00:00Z".into(), at_secs: 100 },
            BatchPick { id: "20261118T110000000001Z".into(), at: "2026-11-18T11:00:00Z".into(), at_secs: 200 },
        ];
        // 早于首批次 → None（该时段无留档）。
        assert!(latest_le(&c, 99).is_none());
        // 恰好等于首批次时刻 → 取到该秒内的最后一批（同秒取 id 较大者）。
        assert_eq!(latest_le(&c, 100).unwrap().id, "20261118T100000000002Z");
        // 两批之间 → 最晚 ≤ at 的那批。
        assert_eq!(latest_le(&c, 150).unwrap().id, "20261118T100000000002Z");
        // 晚于最新批次 → 最新批次（effective_at ≤ at）。
        assert_eq!(latest_le(&c, 999).unwrap().id, "20261118T110000000001Z");
    }

    #[test]
    fn keep_at_filters_and_keeps_unparseable() {
        let base = rfc3339_secs("2026-11-18T10:00:00Z").unwrap();
        assert!(keep_at("2026-11-18T10:00:00Z", base));
        assert!(!keep_at("2026-11-18T10:00:01Z", base));
        assert!(keep_at("2026-11-18T09:59:59Z", base));
        // 无法解析的时刻保留（不静默丢素材）。
        assert!(keep_at("时间未知", base));
    }

    #[test]
    fn gap_classification_covers_three_cases() {
        let known = vec![".archmap/tasks/t1.md".to_string(), ".archmap/tasks/t2.md".to_string()];
        // 无缺失 → None。
        assert!(gap_for("tasks", "任务", &known, &[], false).is_none());
        // 全缺失 + 有更晚快照 → no_material「该时段无留档」。
        let g = gap_for("tasks", "任务", &known, &known, true).unwrap();
        assert_eq!(g.code, "no_material");
        assert!(g.message.contains("该时段无留档"), "{}", g.message);
        // 部分缺失 → no_snapshot 逐路径列明（剥 .archmap/ 前缀，协议路径不直出）。
        let g = gap_for("tasks", "任务", &known, &known[1..], true).unwrap();
        assert_eq!(g.code, "no_snapshot");
        assert!(g.message.contains("tasks/t2.md") && !g.message.contains(".archmap/"), "{}", g.message);
        // 全缺失但从未快照（has_later=false）→ 同样 no_snapshot 列路径。
        let g = gap_for("tasks", "任务", &known, &known, false).unwrap();
        assert_eq!(g.code, "no_snapshot");
    }

    // ---- 重建夹具（tempdir + 真实快照批次）----

    fn touch(root: &Path, rel: &str, content: &str) -> PathBuf {
        let p = root.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&p, content).unwrap();
        p
    }

    fn features_json(features: &[(&str, &str, &[&str])]) -> String {
        let arr: Vec<Value> = features
            .iter()
            .map(|(id, name, files)| json!({ "id": id, "name": name, "files": files, "check": "git --version" }))
            .collect();
        serde_json::to_string_pretty(&json!({ "version": 0, "features": arr })).unwrap() + "\n"
    }

    /// 把批次 manifest 的 at 钉到互不相同的固定时刻（墙钟同秒会让「最晚 ≤at」退化，
    /// 夹具必须确定性——本仓测试不靠 sleep 对齐秒边界）。
    fn pin_manifest_at(root: &Path, id: &str, at: &str) {
        let path = history_dir(root).join(id).join(MANIFEST_FILE);
        let mut m: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        m["at"] = Value::from(at);
        fs::write(&path, serde_json::to_string_pretty(&m).unwrap()).unwrap();
    }

    /// 素材时间线：init（无批次）→ task/create（新文件无批次）→ feature/create（B1
    /// 快照 = 空 features）→ task/update（B2 快照 = t1 初版）→ feature/update
    /// （B3 快照 = F1 原名）。返回（tmp, root, [b1, b2, b3]，各自 at）。
    fn fixture() -> (tempfile::TempDir, PathBuf, Vec<String>, Vec<&'static str>) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        touch(&root, ".archmap/features.json", &features_json(&[]));
        touch(&root, ".archmap/layout.json", "{\"version\":0,\"positions\":{}}\n");
        let t1 = touch(&root, ".archmap/tasks/t1.md", "---\nid: t1\ntitle: 初版\n---\n");
        let f = root.join(".archmap/features.json");
        // 真实写端点顺序（D17 写前快照）：先快照（保旧字节）再写新内容。
        let b1 = snapshot_before(&root, "feature/create", &[f.clone()]).unwrap().unwrap();
        fs::write(&f, features_json(&[("F1", "巡检", &["lib/a.ts"])])).unwrap();
        let b2 = snapshot_before(&root, "task/update", &[t1.clone()]).unwrap().unwrap();
        fs::write(&t1, "---\nid: t1\ntitle: 第二版\n---\n").unwrap();
        let b3 = snapshot_before(&root, "feature/update", &[f.clone()]).unwrap().unwrap();
        fs::write(&f, features_json(&[("F1", "巡检（改）", &["lib/a.ts"])])).unwrap();
        let ats = ["2026-11-18T10:00:00Z", "2026-11-18T11:00:00Z", "2026-11-18T12:00:00Z"];
        for (id, at) in [&b1, &b2, &b3].iter().zip(ats) {
            pin_manifest_at(&root, id, at);
        }
        (tmp, root, vec![b1, b2, b3], ats.to_vec())
    }

    #[test]
    fn replay_reconstructs_per_file_latest_le_and_gaps() {
        let (_tmp, root, ids, ats) = fixture();
        let (a1, a3) = (ats[0], ats[2]);
        let s1 = rfc3339_secs(a1).unwrap();
        let s3 = rfc3339_secs(a3).unwrap();

        // at = 首批次：features = 写前快照（空 features，B1 时刻内容）；tasks 该时段无留档。
        let r = build_replay(&root, s1).unwrap();
        assert_eq!(r.effective_at.as_deref(), Some(a1));
        assert_eq!(r.batch.as_deref(), Some(ids[0].as_str()));
        assert_eq!(r.features.as_ref().unwrap().len(), 0, "B1 = feature/create 写前快照（空表）");
        assert!(r.tasks.is_empty());
        let g = r.gaps.iter().find(|g| g.scope == "tasks").expect("tasks 缺口");
        assert_eq!(g.code, "no_material");
        assert!(g.message.contains("该时段无留档"), "{}", g.message);
        // layout 存在但从未留档（无批次含它）→ no_snapshot 列路径。
        let lg = r.gaps.iter().find(|g| g.scope == "layout").expect("layout 缺口");
        assert_eq!(lg.code, "no_snapshot");
        assert!(lg.message.contains("layout.json"), "{}", lg.message);

        // at = 最新批次：features = F1 原名（B3 写前内容）；tasks = B2 写前内容（t1 初版）。
        let r = build_replay(&root, s3).unwrap();
        assert_eq!(r.effective_at.as_deref(), Some(a3));
        assert_eq!(r.batch.as_deref(), Some(ids[2].as_str()));
        let feats = r.features.as_ref().unwrap();
        assert_eq!(feats.len(), 1);
        assert_eq!(feats[0].name, "巡检", "写前快照 = 该次改动之前的内容");
        assert_eq!(r.tasks.len(), 1);
        assert_eq!(r.tasks[0].title, "初版");
        assert!(!r.gaps.iter().any(|g| g.scope == "tasks"), "tasks 有 ≤at 快照 → 无缺口");

        // at 晚于最新批次 → effective = 最新批次 + 写前快照口径 note。
        let far = "2099-01-01T00:00:00Z";
        let r = build_replay(&root, rfc3339_secs(far).unwrap()).unwrap();
        assert_eq!(r.effective_at.as_deref(), Some(a3));
        assert_eq!(r.batch.as_deref(), Some(ids[2].as_str()));
        assert!(r.notes.iter().any(|n| n.contains("写前快照")), "{:?}", r.notes);

        // at 早于首批次 → 全维度无留档（features null + no_material），不造数据。
        let early = "2000-01-01T00:00:00Z";
        let r = build_replay(&root, rfc3339_secs(early).unwrap()).unwrap();
        assert!(r.effective_at.is_none() && r.batch.is_none());
        assert!(r.features.is_none() && r.layout.is_none());
        assert!(r.tasks.is_empty() && r.pits.is_empty() && r.specs.is_empty() && r.memory.is_empty());
        assert!(r.gaps.iter().any(|g| g.code == "no_material" && g.scope == "features"));
        assert!(r.gaps.iter().any(|g| g.code == "no_material" && g.scope == "tasks"));
    }

    #[test]
    fn replay_filters_checks_and_events_by_at_deterministically() {
        let (_tmp, root, _ids, _ats) = fixture();
        let dir = root.join(ARCHMAP_DIR);
        let mk = |at: &str, ok: bool| CheckRecord {
            at: at.into(),
            feature: "F1".into(),
            cmd: "git --version".into(),
            ok,
            timeout: false,
            exit: Some(if ok { 0 } else { 1 }),
            commit: None,
            changed: vec![],
            files: vec!["lib/a.ts".into()],
            kind: "run".into(),
            acceptance: None,
        };
        append_entry(&dir.join(CHECKS_FILE), &CheckEntry::Run(mk("2026-01-01T00:00:00Z", true))).unwrap();
        append_entry(&dir.join(CHECKS_FILE), &CheckEntry::Run(mk("2099-01-01T00:00:00Z", false))).unwrap();
        let mut refs = BTreeMap::new();
        refs.insert("feature".to_string(), Value::from("F1"));
        append_event(
            &dir.join(EVENTS_FILE),
            &Event { at: "2026-01-01T00:00:00Z".into(), kind: "feature".into(), actor: "你".into(), sum: "建功能".into(), refs },
        )
        .unwrap();
        append_event(
            &dir.join(EVENTS_FILE),
            &Event { at: "2099-01-01T00:00:00Z".into(), kind: "task".into(), actor: "你".into(), sum: "建任务".into(), refs: BTreeMap::new() },
        )
        .unwrap();

        // at 晚于三批次、早于未来记录/事件：只留 at ≤ t 的一侧。
        let at = "2026-12-01T00:00:00Z";
        let secs = rfc3339_secs(at).unwrap();
        let r1 = build_replay(&root, secs).unwrap();
        assert_eq!(r1.checks.len(), 1);
        assert_eq!(r1.checks[0].at(), "2026-01-01T00:00:00Z");
        // 历史三态按该子流推导（有通过记录 → pass；空 git/mtime 输入下改动清单为空、不翻 stale）。
        let h = r1.health.iter().find(|h| h.feature == "F1").expect("F1 历史三态");
        assert_eq!(h.state, HEALTH_PASS, "{h:?}");
        assert_eq!(r1.events.len(), 1);
        assert_eq!(r1.events[0].sum, "建功能");

        // 确定性：同 at 两次调用，全部输入逐字段一致。
        let r2 = build_replay(&root, secs).unwrap();
        let enc = |o: &ReplayOutcome| -> String {
            serde_json::to_string(&json!({
                "effective_at": o.effective_at, "batch": o.batch,
                "features": o.features, "layout": o.layout,
                "tasks": o.tasks, "specs": o.specs, "pits": o.pits, "memory": o.memory,
                "health": o.health.iter().map(|h| (&h.feature, h.state, &h.last_at)).collect::<Vec<_>>(),
                "checks": o.checks, "events": o.events,
                "gaps": o.gaps.iter().map(|g| (&g.scope, &g.code, &g.message)).collect::<Vec<_>>(),
                "notes": o.notes,
            }))
            .unwrap()
        };
        assert_eq!(enc(&r1), enc(&r2), "同 at 两次调用逐字节一致");
    }

    #[test]
    fn replay_exposes_corrupted_manifest_and_reads_zero_writes() {
        let (_tmp, root, ids, _ats) = fixture();
        let before = dir_snapshot(&root);
        let at = "2026-11-18T13:00:00Z";
        build_replay(&root, rfc3339_secs(at).unwrap()).unwrap();
        assert_eq!(dir_snapshot(&root), before, "回放零写入");

        // 损坏 manifest → 显式 protocol_error（R1 口径：引擎管理的协议库损坏必须暴露）。
        let man = history_dir(&root).join(&ids[1]).join(MANIFEST_FILE);
        let good = fs::read_to_string(&man).unwrap();
        fs::write(&man, "not json").unwrap();
        let err = build_replay(&root, rfc3339_secs(at).unwrap()).unwrap_err();
        assert!(matches!(err, ProtocolError::Json { .. }), "{err:?}");
        fs::write(&man, good).unwrap();
        build_replay(&root, rfc3339_secs(at).unwrap()).unwrap();
    }

    fn dir_snapshot(root: &Path) -> Vec<(String, u64)> {
        let mut out = Vec::new();
        fn walk(base: &Path, dir: &Path, out: &mut Vec<(String, u64)>) {
            let Ok(rd) = fs::read_dir(dir) else { return };
            for e in rd.filter_map(|e| e.ok()) {
                let p = e.path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else {
                    out.push((
                        p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"),
                        fs::metadata(&p).unwrap().len(),
                    ));
                }
            }
        }
        walk(root, root, &mut out);
        out.sort();
        out
    }
}
