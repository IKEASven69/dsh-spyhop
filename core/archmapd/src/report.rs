//! 巡视周报聚合纯函数（M3 R5c，PLAN §13.2-D28 / §13.3-R5c）。
//!
//! `GET /api/report` 是收件箱规则与体检汇总的**同源聚合面**，不是新规则：
//! - ②陈旧文档盘点的「失联」半边、③坑复核提醒、④任务停滞清单三件的判定**全部来自
//!   [`crate::inbox`] 规则 provider 的同一次推导**（端点侧调 `provider_for().collect` 后按
//!   kind 取件——本模块不复制任何阈值判定）；本模块只补 D28 定稿的**新阈值**（归属文档
//!   mtime 超 30 天，[`DOC_STALE_DAYS`] v1 定稿）与纯汇总/窗口计算。
//! - ①体检汇总 = 端点侧用与 `GET /api/checks` 同一份 `derive_health` 装配产出的四态结果，
//!   这里只做计数、失败清单与「最近通过/失败时刻」提取。
//!
//! 触发口径（D28 定稿）：打开页面现算 + 手动「重新盘点」——本模块与端点均**零定时器、
//! 零后台线程、零落盘**；响应不含墙钟字段（两次调用逐字节可比对，确定性断言的前提）。

use std::collections::{BTreeMap, BTreeSet};

use crate::checks::{HEALTH_FAIL, HEALTH_PASS, HEALTH_WAIVED};

/// 归属文档「距今超 N 天没动」的 N（天）——D28 v1 定稿阈值（30 天）。
pub const DOC_STALE_DAYS: i64 = 30;
/// 「最近 N 天新增」窗口的 N（天）：D28「周的呈现 = 最近 7 天新增 / 现存全部」。
pub const RECENT_WINDOW_DAYS: i64 = 7;
pub const DAY_SECS: i64 = 86_400;

/// ①体检汇总产物（四态计数 + 失败清单 + 最近通过/失败时刻）。
#[derive(Debug, Clone, PartialEq)]
pub struct ReportHealth {
    pub pass: usize,
    pub fail: usize,
    pub stale: usize,
    pub waived: usize,
    /// 配了体检命令却还没跑过记录的补计？不——`no_check` = **没有配置**体检命令的功能数
    /// （有命令没记录的按 `derive_health` 计 stale，与 GET /api/checks 同口径）。
    pub no_check: usize,
    /// 失败功能清单（features.json 序；(id, 名称)）。
    pub failed: Vec<(String, String)>,
    /// 全库最近一次体检通过时刻（功能级运行记录；无 → None）。
    pub last_pass_at: Option<String>,
    /// 全库最近一次体检失败时刻（同上；无 → None）。
    pub last_fail_at: Option<String>,
}

/// ①体检汇总（纯计数）。
///
/// `states` = 配置了 check 的功能逐个 (id, 名, 状态)（features.json 序）；`no_check` =
/// 未配置 check 的功能数；`runs` = **功能级**运行记录 (ok, at)（旧→新；豁免记录与条目级
/// 记录不入——汇总与功能健康徽标同一语义）。「最近」= 流内最后一条命中（文件序 = 时间序）。
pub fn summarize_health(
    states: &[(String, String, &str)],
    no_check: usize,
    runs: &[(bool, String)],
) -> ReportHealth {
    let mut h = ReportHealth {
        pass: 0,
        fail: 0,
        stale: 0,
        waived: 0,
        no_check,
        failed: Vec::new(),
        last_pass_at: None,
        last_fail_at: None,
    };
    for (id, name, state) in states {
        match *state {
            HEALTH_PASS => h.pass += 1,
            HEALTH_FAIL => {
                h.fail += 1;
                h.failed.push((id.clone(), name.clone()));
            }
            HEALTH_WAIVED => h.waived += 1,
            _ => h.stale += 1,
        }
    }
    for (ok, at) in runs {
        if *ok {
            h.last_pass_at = Some(at.clone());
        } else {
            h.last_fail_at = Some(at.clone());
        }
    }
    h
}

/// ②陈旧文档盘点：归属文档（文档库 mounts 含功能 id）mtime 距今超 [`DOC_STALE_DAYS`] 天。
#[derive(Debug, Clone, PartialEq)]
pub struct StaleDoc {
    pub path: String,
    /// age 秒数（now - mtime；mtime 不可得的条目不进清单——无时刻不臆断陈旧）。
    pub age_secs: i64,
    /// 归属功能 id（去重字典序）。
    pub features: Vec<String>,
}

/// 归属文档 → 陈旧清单：输入 = `docs_by_feature` 同款表（feature id → [(路径, mtime 秒)]）。
/// 跨功能同一路径按路径去重（mtime 取最新 =「文件最后改动时刻」——同一次扫描下必然同值，
/// 不同来源的记录出现分歧时以最近动过的为准，不臆造更老的陈旧判定），结果按路径字典序
/// （确定性）。「超 30 天」= 严格大于（恰 30 天不计——与 inbox 两条「超 N 天」规则同款严格口径）。
pub fn stale_docs(
    doc_map: &BTreeMap<String, Vec<(String, u64)>>,
    now_secs: i64,
) -> Vec<StaleDoc> {
    // path → (mtime 最大值, 归属功能集合)。
    let mut by_path: BTreeMap<String, (u64, BTreeSet<String>)> = BTreeMap::new();
    for (fid, docs) in doc_map {
        for (path, mtime) in docs {
            let slot = by_path.entry(path.clone()).or_insert((0, BTreeSet::new()));
            slot.0 = slot.0.max(*mtime);
            slot.1.insert(fid.clone());
        }
    }
    let mut out = Vec::new();
    for (path, (mtime, feats)) in by_path {
        if mtime == 0 {
            continue; // 时刻不可得：如实不计（不猜「陈旧」）。
        }
        let age = now_secs.saturating_sub(mtime as i64);
        if age > DOC_STALE_DAYS * DAY_SECS {
            out.push(StaleDoc { path, age_secs: age, features: feats.into_iter().collect() });
        }
    }
    out
}

/// 「最近 7 天新增」窗口判定（D28 两层呈现的「新增」层）：问题 onset = 阈值时刻，
/// onset 落在 (now-7d, now] 内 → 最近新增。输入 age 秒数与该规则的阈值天数——
/// 阈值判定（是否成问题）已在规则侧完成，这里只回答「多新」。
pub fn within_recent7(age_secs: i64, threshold_days: i64) -> bool {
    age_secs > threshold_days * DAY_SECS && age_secs <= (threshold_days + RECENT_WINDOW_DAYS) * DAY_SECS
}

/// 同一输入两次装配出的汇总结构逐字段相等（确定性；端点响应不含墙钟字段）。
pub fn health_eq(a: &ReportHealth, b: &ReportHealth) -> bool {
    a == b
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checks::HEALTH_STALE;

    const NOW: i64 = 1_800_000_000;

    fn state(id: &str, name: &str, s: &'static str) -> (String, String, &'static str) {
        (id.to_string(), name.to_string(), s)
    }

    #[test]
    fn summarize_counts_four_states_and_keeps_failed_order() {
        let states = [
            state("F1", "采集", HEALTH_PASS),
            state("F2", "打包", HEALTH_FAIL),
            state("F3", "台账", HEALTH_STALE),
            state("F4", "豁免", HEALTH_WAIVED),
            state("F5", "又红", HEALTH_FAIL),
        ];
        let runs = vec![
            (false, "2026-11-01T00:00:00Z".to_string()),
            (true, "2026-11-02T00:00:00Z".to_string()),
            (false, "2026-11-03T00:00:00Z".to_string()),
        ];
        let h = summarize_health(&states, 2, &runs);
        assert_eq!((h.pass, h.fail, h.stale, h.waived, h.no_check), (1, 2, 1, 1, 2));
        // 失败清单按 features 序（F2 在 F5 前）。
        assert_eq!(
            h.failed,
            vec![
                ("F2".to_string(), "打包".to_string()),
                ("F5".to_string(), "又红".to_string()),
            ]
        );
        // 「最近」= 流内最后一条命中（不是字典序最大，是最后发生）。
        assert_eq!(h.last_pass_at.as_deref(), Some("2026-11-02T00:00:00Z"));
        assert_eq!(h.last_fail_at.as_deref(), Some("2026-11-03T00:00:00Z"));
        // 空输入四件全零（空项目边界）。
        let empty = summarize_health(&[], 0, &[]);
        assert_eq!((empty.pass, empty.fail, empty.stale, empty.waived, empty.no_check), (0, 0, 0, 0, 0));
        assert!(empty.failed.is_empty() && empty.last_pass_at.is_none() && empty.last_fail_at.is_none());
        // 无失败记录 → last_fail_at 为 None（不是空串）。
        let only_pass = summarize_health(&[], 0, &[(true, "2026-11-01T00:00:00Z".into())]);
        assert!(only_pass.last_fail_at.is_none());
        // 确定性：同输入两次逐字段一致。
        assert!(health_eq(&h, &summarize_health(&states, 2, &runs)));
    }

    #[test]
    fn stale_docs_thirty_day_boundary_and_dedup() {
        let mut doc_map: BTreeMap<String, Vec<(String, u64)>> = BTreeMap::new();
        // 恰 30 天：不计（严格大于）。
        doc_map.insert("F1".into(), vec![("docs/exact.md".into(), (NOW - 30 * DAY_SECS) as u64)]);
        // 30 天 + 1 秒：计入。
        doc_map.insert("F2".into(), vec![("docs/over.md".into(), (NOW - 30 * DAY_SECS - 1) as u64)]);
        // 29 天：不计。
        doc_map.get_mut("F1").unwrap().push(("docs/fresh.md".into(), (NOW - 29 * DAY_SECS) as u64));
        // 跨功能共享路径去重（age 取较大者、features 并集）。
        doc_map.insert("F3".into(), vec![("docs/over.md".into(), (NOW - 40 * DAY_SECS) as u64)]);
        // mtime 不可得（0）：不臆断。
        doc_map.insert("F4".into(), vec![("docs/zero.md".into(), 0)]);

        let got = stale_docs(&doc_map, NOW);
        assert_eq!(got.len(), 1, "恰 30 天/29 天/mtime 不可得都不计，只有 over.md：{got:?}");
        // 按路径字典序输出，跨功能共享路径去重（mtime 取最新 = 文件最后改动时刻）。
        assert_eq!(got[0].path, "docs/over.md");
        assert_eq!(got[0].age_secs, 30 * DAY_SECS + 1, "去重后 age = now − 最新 mtime");
        assert_eq!(got[0].features, vec!["F2".to_string(), "F3".to_string()], "归属去重按字典序");
        // 确定性：两次同输入逐字段一致。
        assert_eq!(stale_docs(&doc_map, NOW), got);
    }

    #[test]
    fn recent7_window_boundaries() {
        // 阈值 14 天（坑）：age=14 天整不成问题（规则侧已挡）→ 这里恒 false；
        // 14 天 + 1 秒 → 新增；14+7 天整 → 新增（含端点）；再多 1 秒 → 不算新增。
        assert!(!within_recent7(14 * DAY_SECS, 14));
        assert!(within_recent7(14 * DAY_SECS + 1, 14));
        assert!(within_recent7(21 * DAY_SECS, 14));
        assert!(!within_recent7(21 * DAY_SECS + 1, 14));
        // 阈值 7 天（任务停滞）与 30 天（文档）同款。
        assert!(within_recent7(7 * DAY_SECS + 1, 7));
        assert!(!within_recent7(14 * DAY_SECS + 1, 7));
        assert!(within_recent7(30 * DAY_SECS + 1, 30));
        assert!(!within_recent7(37 * DAY_SECS + 1, 30));
    }
}
