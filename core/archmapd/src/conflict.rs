//! 冲突预警推导纯函数（M3 R5b，PLAN §13.2-D27 / §13.3-R5b）。
//!
//! 规则（D27 拍板原文）：功能 F 的归属文档集（文档库索引 mounts 含 F）中存在 **≥2 份**
//! 文档 mtime > F 最近一次体检通过记录时刻 → 冲突信号。推导纯函数进内核，cargo 单测 +
//! contract 双守门（三态推导同款纪律）。
//!
//! 与既有三态判据③（任一归属文档改动 → 待复检）的关系（D27 定稿）：③不动，冲突黄条是
//! ③的**叠加信号**——1 份文档改动只是待复检（判据③），≥2 份同时改动才升级为「结论可能
//! 已过期」的预警；本模块不参与 [`crate::checks::derive_health`] 的任何状态判定。
//!
//! 一处实现两处消费（D27「同一推导输出双消费」）：`GET /api/checks` 的 features[]
//! `conflict` 字段（画布功能卡黄条 + 功能抽屉说明的数据源）与收件箱 `conflict` 候选
//!（可 dismiss，[`crate::inbox`] 规则⑥）都读 [`doc_conflicts`] 的同一次输出——端点侧
//! 各自调用本函数，规则只有这一份。

use std::collections::BTreeMap;

use archmap_core::protocol::checks::{entries_for, CheckEntry};
use archmap_core::protocol::features::Feature;

use crate::inbox::rfc3339_secs;

/// 出冲突信号的归属文档份数下限（D27 拍板：≥2 份才警；1 份只算判据③的待复检）。
pub const CONFLICT_MIN_DOCS: usize = 2;

/// 一个功能的冲突预警产物（`GET /api/checks` features[].conflict 与收件箱 conflict
/// 候选同源；文案白话 = D27「体检通过后有两份相关文档被改动——结论可能已过期」）。
#[derive(Debug, Clone, PartialEq)]
pub struct DocConflict {
    pub feature: String,
    pub name: String,
    /// 通过时刻之后被改动的归属文档（跨文档去重，字典序——确定性）。
    pub docs: Vec<String>,
    /// 基准 = 最近一次**功能级**体检通过记录时刻（RFC 3339 原文；复检通过后基准前移，
    /// 之前的改动不再计——「复检归零」的机制所在）。
    pub base_at: String,
}

/// 最近一次**功能级**通过记录（epoch 秒, RFC 3339 原文）：记录子流（[`entries_for`]
/// 切流，`acceptance=None` = 功能级）内最后一条 ok 运行记录。无通过记录 → None——
/// 从未通过的功能没有「结论可能已过期」可言，不警（与判据③无基准时清单为空同口径）。
fn last_pass(records: &[CheckEntry]) -> Option<(i64, String)> {
    records
        .iter()
        .rev()
        .find_map(|e| e.run().filter(|r| r.ok))
        .map(|r| (rfc3339_secs(&r.at).unwrap_or(0), r.at.clone()))
}

/// 全库冲突推导（纯函数，现算无状态；输出按 feature id 字典序——确定性）。
///
/// 输入 = features.json 全表、checks.jsonl 全量记录、归属文档表（`doc_map` = 端点侧
/// `scan_docs` + `docs_by_feature` 的产物，判据③同款来源）。只判**配置了 check** 的功能
/// （无命令的功能不可能有体检通过记录，无基准不警）。「改动」= mtime **严格大于**基准秒
/// （与判据③同款秒精度口径：同秒按「没动」计）；mtime 不可得（0）不算改动。
pub fn doc_conflicts(
    features: &[Feature],
    entries: &[CheckEntry],
    doc_map: &BTreeMap<String, Vec<(String, u64)>>,
) -> BTreeMap<String, DocConflict> {
    let mut out = BTreeMap::new();
    for f in features.iter().filter(|f| f.check.is_some()) {
        let records_f = entries_for(entries, &f.id, None);
        let Some((base_secs, base_at)) = last_pass(&records_f) else {
            continue;
        };
        let base_u = base_secs.max(0) as u64;
        let mut changed: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        if let Some(docs) = doc_map.get(&f.id) {
            for (path, mtime) in docs {
                if *mtime > base_u {
                    changed.insert(path.clone());
                }
            }
        }
        if changed.len() >= CONFLICT_MIN_DOCS {
            out.insert(
                f.id.clone(),
                DocConflict {
                    feature: f.id.clone(),
                    name: f.name.clone(),
                    docs: changed.into_iter().collect(),
                    base_at,
                },
            );
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use archmap_core::protocol::checks::CheckRecord;
    use archmap_core::protocol::features::Feature;

    const T0: &str = "2026-11-14T08:00:00Z"; // epoch 1_794_643_200
    const T0_SECS: u64 = 1_794_643_200;

    fn feature(id: &str, check: Option<&str>) -> Feature {
        Feature {
            id: id.into(),
            name: format!("功能{id}"),
            note: None,
            files: vec![],
            check: check.map(str::to_string),
            owner: None,
            acceptance: None,
        }
    }

    fn run(at: &str, feature: &str, ok: bool, acceptance: Option<&str>) -> CheckEntry {
        CheckEntry::Run(CheckRecord {
            at: at.into(),
            feature: feature.into(),
            cmd: "git --version".into(),
            ok,
            timeout: false,
            exit: if ok { Some(0) } else { Some(1) },
            commit: None,
            changed: vec![],
            files: vec![],
            kind: "run".into(),
            acceptance: acceptance.map(str::to_string),
        })
    }

    fn doc_map_of(fid: &str, docs: &[(&str, u64)]) -> BTreeMap<String, Vec<(String, u64)>> {
        BTreeMap::from([(
            fid.to_string(),
            docs.iter().map(|(p, m)| (p.to_string(), *m)).collect(),
        )])
    }

    /// D27 正反例（R5b 切片验证口径①）：1 份不警 / 2 份警 / 复检归零。
    #[test]
    fn one_doc_keeps_quiet_two_docs_warn_and_recheck_clears() {
        let feats = vec![feature("F1", Some("git --version"))];
        let entries = vec![run(T0, "F1", true, None)];
        // 1 份归属文档在通过之后被改 → 无冲突（只算判据③的待复检，不警）。
        let one = doc_map_of("F1", &[("docs/a.md", T0_SECS + 10)]);
        assert!(doc_conflicts(&feats, &entries, &one).is_empty(), "1 份不警");
        // 2 份 → 冲突信号：docs 字典序、base_at = 通过记录原文。
        let two = doc_map_of("F1", &[("docs/b.md", T0_SECS + 5), ("docs/a.md", T0_SECS + 10)]);
        let got = doc_conflicts(&feats, &entries, &two);
        assert_eq!(got.len(), 1, "{got:?}");
        let c = &got["F1"];
        assert_eq!(c.docs, vec!["docs/a.md".to_string(), "docs/b.md".to_string()], "字典序");
        assert_eq!(c.base_at, T0);
        assert_eq!((c.feature.as_str(), c.name.as_str()), ("F1", "功能F1"));
        // 其中 1 份改回通过之前（mtime ≤ 基准，秒精度同秒按「没动」计）→ 回到 1 份，不警。
        let back = doc_map_of("F1", &[("docs/a.md", T0_SECS), ("docs/b.md", T0_SECS + 5)]);
        assert!(doc_conflicts(&feats, &entries, &back).is_empty(), "同秒不算改动");
        // 复检归零：新的通过记录时刻晚于全部文档 mtime → 基准前移，两份改动都不再计。
        let later = vec![run(T0, "F1", true, None), run("2026-11-14T12:00:00Z", "F1", true, None)];
        assert!(
            doc_conflicts(&feats, &later, &two).is_empty(),
            "复检通过后基准前移 → 冲突归零"
        );
    }

    /// 无基准不警：从未体检 / 只有失败记录 / 未配置 check 的功能（豁免行也无运行结论）。
    #[test]
    fn no_pass_record_or_no_check_never_warns() {
        let docs = doc_map_of("F1", &[
            ("docs/a.md", T0_SECS + 10),
            ("docs/b.md", T0_SECS + 10),
        ]);
        // 从未体检（无记录）。
        assert!(doc_conflicts(&[feature("F1", Some("git --version"))], &[], &docs).is_empty());
        // 只有失败记录（无通过基准）。
        let fails = vec![run(T0, "F1", false, None)];
        assert!(doc_conflicts(&[feature("F1", Some("git --version"))], &fails, &docs).is_empty());
        // 未配置 check 的功能不可能有体检记录，天然不警。
        assert!(doc_conflicts(&[feature("F1", None)], &[run(T0, "F1", true, None)], &docs).is_empty());
        // 条目级通过记录不作功能级基准（entries_for acceptance=None 切流口径）：
        // 功能级只有旧通过 T0，条目级 A1 的晚通过不前移基准 → 两份晚于 T0 的文档照警。
        let mixed = vec![
            run(T0, "F1", true, None),
            run("2026-11-14T12:00:00Z", "F1", true, Some("A1")),
        ];
        assert_eq!(doc_conflicts(&[feature("F1", Some("git --version"))], &mixed, &docs).len(), 1);
    }

    /// 与三判据的关系（R5b 切片验证口径②）：冲突是判据③的叠加信号，不改变三态推导——
    /// 同一输入 1 份 / 2 份改动下 `derive_health` 恒判 stale，冲突只决定黄条有无。
    #[test]
    fn conflict_is_additive_signal_not_touching_state_derivation() {
        use crate::checks::{derive_health, FeatureRef, HealthInput, HEALTH_STALE};
        let feats = vec![feature("F1", Some("git --version"))];
        let entries = vec![run(T0, "F1", true, None)];
        let fr = FeatureRef { id: "F1", name: "功能F1", check: "git --version" };
        let files: Vec<String> = vec![];
        let no_mtime = BTreeMap::new();
        let cases: [Vec<(&str, u64)>; 2] = [
            vec![("docs/a.md", T0_SECS + 10)],                                // 1 份
            vec![("docs/a.md", T0_SECS + 10), ("docs/b.md", T0_SECS + 10)],  // 2 份
        ];
        for docs in cases {
            let dm: Vec<(String, u64)> = docs.iter().map(|(p, m)| (p.to_string(), *m)).collect();
            let h = derive_health(
                &fr,
                &HealthInput {
                    records: &entries,
                    files: &files,
                    git_changes: None,
                    docs: &dm,
                    file_mtimes: &no_mtime,
                },
            );
            assert_eq!(h.state, HEALTH_STALE, "判据③照常接管：改动即待复检");
            let map = doc_map_of("F1", &docs);
            assert_eq!(
                doc_conflicts(&feats, &entries, &map).len(),
                if docs.len() >= CONFLICT_MIN_DOCS { 1 } else { 0 },
                "黄条只随份数出现，状态恒 stale——叠加不改变"
            );
        }
    }

    /// 不叠加（R5b 切片验证口径③）：≥2 份是布尔阈值不是计数器——3 份 / 5 份仍是一个
    /// 信号一份清单（每功能一条候选一个黄条，不按仂数叠加）；多功能各自独立成条。
    #[test]
    fn three_docs_still_one_signal_per_feature() {
        let feats = vec![feature("F1", Some("git --version")), feature("F2", Some("git --version"))];
        let entries = vec![run(T0, "F1", true, None), run(T0, "F2", true, None)];
        let five: Vec<(String, u64)> = (0..5)
            .map(|i| (format!("docs/f{i}.md"), T0_SECS + 10))
            .collect();
        let mut map = BTreeMap::from([("F1".to_string(), five)]);
        map.insert(
            "F2".to_string(),
            vec![("docs/x.md".to_string(), T0_SECS + 10), ("docs/y.md".to_string(), T0_SECS + 10)],
        );
        let got = doc_conflicts(&feats, &entries, &map);
        assert_eq!(got.len(), 2, "两个功能各一条：{got:?}");
        assert_eq!(got["F1"].docs.len(), 5, "清单如实列全，但信号仍是一个");
        assert_eq!(got["F2"].docs.len(), 2);
        // 同一文档挂两个功能：各功能的判定互不影响（归属文档集按功能取用）。
        let shared = BTreeMap::from([
            ("F1".to_string(), vec![("docs/shared.md".to_string(), T0_SECS + 10)]),
            ("F2".to_string(), vec![("docs/shared.md".to_string(), T0_SECS + 10)]),
        ]);
        assert!(doc_conflicts(&feats, &entries, &shared).is_empty(), "每功能各 1 份，都不警");
        // mtime 不可得（0）不算改动。
        let zero = doc_map_of("F1", &[
            ("docs/a.md", T0_SECS + 10),
            ("docs/zero.md", 0),
            ("docs/b.md", T0_SECS + 10),
        ]);
        assert_eq!(doc_conflicts(&feats, &entries, &zero)["F1"].docs.len(), 2, "0 不入清单");
        // 确定性：同输入两次逐字段一致。
        assert_eq!(doc_conflicts(&feats, &entries, &map), got);
    }
}
