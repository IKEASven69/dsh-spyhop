//! 体检与健康层（M2 第 5 轮·体检与健康层，PLAN §11.9 / D16；M3 R1a 增第四态，D33）。
//!
//! 命令执行面收窄（安全约束六条，PLAN §11.9 §2）：运行哪条命令完全由 features.json
//! 该功能的 `check`（或验收条目的 `acceptance[].check`）决定，端点不收命令串；禁 shell
//! 组合注入形态（元字符黑名单 + 空白切分直接 spawn，不经任何 shell）；非交互
//! （stdin 关闭）+ 超时强杀；输出不落盘，只随当次响应截断回传。
//!
//! 健康推导（纯函数 [`derive_health`]，功能级三态 + 已豁免第四态，PLAN §11.9 §3 /
//! §13.2-D33 判定表，按序先命中先定）：最近记录是豁免 → 无新改动 = 已豁免 / 有新改动 =
//! 待复检；最近记录是运行记录 → 失败（ok:false）/ 通过（ok:true 且无改动）/ 待复检
//! （有改动或从未体检）；「改动」三判据 = ① git 改动集 ∩ 挂载文件（非 git / 无基准退回
//! mtime）② 挂载集快照变化（仅运行记录分支）③ 归属文档 mtime。豁免分支的基准 =
//! 被豁免那条红灯记录（`ref` 指向）：其后挂载文件/归属文档出现新改动即回待复检——
//! 豁免是对一次结论的人工背书，不是对未来的免责（D33 备选 D）。

use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::inbox::rfc3339_secs;
use archmap_core::protocol::checks::CheckEntry;

/// 命令串禁止出现的字符（shell 组合注入形态：反引号 / 变量与命令替换 / 管道 /
/// 逻辑与物理串接 / 重定向 / 换行）。命中即拒绝——声明层与运行层两端共用的闸门。
const FORBIDDEN_CHARS: &[char] = &['`', '$', '|', '&', ';', '<', '>', '\n', '\r'];

/// 超时缺省与上限（秒；POST /api/checks/run 的 `timeout_secs` 可带 1–600）。
pub const DEFAULT_TIMEOUT_SECS: u64 = 60;
pub const MAX_TIMEOUT_SECS: u64 = 600;

/// 失败输出随响应回传的截断上限：stdout/stderr 各自保留**尾部**这么多字节（不落盘）。
pub const OUTPUT_TAIL_BYTES: usize = 2048;

/// 安全校验（声明时 feature/create·update 与运行前 checks/run 两端共用）：
/// trim 后非空、不含 shell 组合元字符。通过返回 trim 后的声明值。
pub fn validate_check_cmd(raw: &str) -> Result<String, String> {
    let cmd = raw.trim();
    if cmd.is_empty() {
        return Err("体检命令为空".into());
    }
    if let Some(ch) = cmd.chars().find(|c| FORBIDDEN_CHARS.contains(c)) {
        return Err(format!(
            "体检命令含禁止字符（shell 组合元字符）：{ch:?}"
        ));
    }
    Ok(cmd.to_string())
}

/// 命令串切分为程序名 + 参数表（按空白切分；引号不是语法——含空格参数写进脚本文件再调用）。
fn split_cmd(cmd: &str) -> (String, Vec<String>) {
    let mut it = cmd.split_whitespace();
    let prog = it.next().unwrap_or_default().to_string();
    (prog, it.map(str::to_string).collect())
}

/// 一次子进程执行的结果（ok = 退出码 0；超时 / 无法启动按失败）。
#[derive(Debug, Clone)]
pub struct RunOutcome {
    pub ok: bool,
    pub timeout: bool,
    pub exit: Option<i32>,
    /// stdout 尾部截断（≤[`OUTPUT_TAIL_BYTES`]；只随当次响应回传，不落盘）。
    pub stdout: String,
    pub stderr: String,
}

/// 管道读线程的产物：滚动保留尾部 [`OUTPUT_TAIL_BYTES`] 字节（体量失控的输出不留全量在内存）。
fn drain_tail(mut pipe: impl Read, stop: &dyn Fn() -> bool) -> String {
    let mut tail: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 512];
    while !stop() {
        match pipe.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                tail.extend_from_slice(&chunk[..n]);
                if tail.len() > OUTPUT_TAIL_BYTES * 2 {
                    let cut = tail.split_off(tail.len() - OUTPUT_TAIL_BYTES);
                    tail = cut;
                }
            }
            Err(_) => break,
        }
    }
    if tail.len() > OUTPUT_TAIL_BYTES {
        let cut = tail.split_off(tail.len() - OUTPUT_TAIL_BYTES);
        tail = cut;
    }
    String::from_utf8_lossy(&tail).into_owned()
}

/// 执行一条体检命令：cwd = 项目根、stdin 关闭（非交互）、不经任何 shell；
/// 超过 `timeout_secs` 强杀并按失败记录。spawn 失败（程序不存在等）同样按失败返回
///（exit=null，stderr 带系统错误信息）——体检如实失败，不冒充通过。
pub fn run_check_command(root: &Path, cmd: &str, timeout_secs: u64) -> RunOutcome {
    let (prog, args) = split_cmd(cmd);
    let child = Command::new(&prog)
        .args(&args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => {
            return RunOutcome {
                ok: false,
                timeout: false,
                exit: None,
                stdout: String::new(),
                stderr: format!("无法启动：{e}"),
            }
        }
    };
    // 管道读线程：输出体积不可控，滚动只留尾部；进程结束后 join 收尾。
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let pipes: Vec<(&str, Option<Box<dyn Read + Send>>)> = vec![
        ("stdout", child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>)),
        ("stderr", child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)),
    ];
    let readers = pipes
        .into_iter()
        .filter_map(|(name, pipe)| {
            let p = pipe?;
            let flag = std::sync::Arc::clone(&done);
            Some((
                name,
                std::thread::spawn(move || {
                    let out = drain_tail(p, &|| flag.load(std::sync::atomic::Ordering::Relaxed));
                    (name.to_string(), out)
                }),
            ))
        })
        .collect::<Vec<_>>();
    let deadline = Instant::now() + Duration::from_secs(timeout_secs.max(1));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) if Instant::now() >= deadline => {
                timed_out = true;
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(e) => {
                done.store(true, std::sync::atomic::Ordering::Relaxed);
                return RunOutcome {
                    ok: false,
                    timeout: false,
                    exit: None,
                    stdout: String::new(),
                    stderr: format!("等待进程失败：{e}"),
                };
            }
        }
    };
    if timed_out {
        let _ = child.kill();
        let _ = child.wait();
    }
    done.store(true, std::sync::atomic::Ordering::Relaxed);
    let mut stdout = String::new();
    let mut stderr = String::new();
    for (_name, handle) in readers {
        if let Ok((name, text)) = handle.join() {
            if name == "stdout" {
                stdout = text;
            } else {
                stderr = text;
            }
        }
    }
    let exit = status.and_then(|s| s.code());
    let ok = !timed_out && exit == Some(0);
    RunOutcome { ok, timeout: timed_out, exit: if timed_out { None } else { exit }, stdout, stderr }
}

/// 健康四态（PLAN §11.9 §3 三态 + §13.2-D33 第四态）。state：`pass` / `stale` / `fail`
/// / `waived`（「已豁免」，视觉独立档位、非绿非红——**不复绿**：绿灯语义只属于真实通过）。
pub const HEALTH_PASS: &str = "pass";
pub const HEALTH_STALE: &str = "stale";
pub const HEALTH_FAIL: &str = "fail";
pub const HEALTH_WAIVED: &str = "waived";

/// 判据①（挂载文件内容改动）：改动证据 = git 改动集（diff 基准..HEAD ∪ 工作区脏）命中该文件
/// **且** 文件 mtime 晚于基准记录时刻——mtime 给「通过之后才动过」定序：通过前已脏、通过后
/// 没动过的文件不算改动（复检归绿的关键）；touch（mtime 新但 git 说没变）同样不算。
/// 无 git 基准（commit null / git 不可用）→ 纯 mtime 口径：晚于基准时刻即算。
pub fn file_changes_since(
    files: &[String],
    git_changes: Option<&BTreeSet<String>>,
    file_mtimes: &BTreeMap<String, u64>,
    base_secs: u64,
) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for f in files {
        let m = file_mtimes.get(f).copied().unwrap_or(0);
        if m <= base_secs {
            continue;
        }
        match git_changes {
            None => {
                out.insert(f.clone());
            }
            Some(set) => {
                if set.contains(f.as_str()) {
                    out.insert(f.clone());
                }
            }
        }
    }
    out
}

/// [`derive_health`] 的输入装配（端点侧按项目算好一次，逐体检对象复用）。
/// `records` = 被点名对象的记录子流（[`archmap_core::protocol::checks::entries_for`]）：
/// 功能级推导传该功能全部记录，条目级推导传该条目的记录——判定表同一份（D33）。
pub struct HealthInput<'a> {
    /// 该对象的记录（旧→新；checks.jsonl 文件序 = 时间序，含豁免记录）。
    pub records: &'a [CheckEntry],
    /// 当前挂载文件（features.json files[]，已去重保序；条目级推导用所属功能的挂载集）。
    pub files: &'a [String],
    /// git 改动集（自基准 commit）；`None` = 无基准或 git 不可用（口径①退回 mtime）。
    /// 基准取法见 [`health_base_commit`]（运行记录分支 = 最近一次通过；豁免分支 =
    /// 被豁免红灯记录的 commit）。
    pub git_changes: Option<&'a BTreeSet<String>>,
    /// 归属文档（文档库 mounts 含该功能 id）：(相对路径, mtime 秒)。
    pub docs: &'a [(String, u64)],
    /// 挂载文件 mtime（秒；不可得 0）——口径①无 git 基准时用。
    pub file_mtimes: &'a BTreeMap<String, u64>,
}

/// 生效豁免的呈现数据（D33 可见面：抽屉体检段显示豁免理由/谁/何时）。
#[derive(Debug, Clone, PartialEq)]
pub struct WaiverView {
    /// 豁免记录时刻（=签字时刻）。
    pub at: String,
    /// 谁签字（引擎不认证、如实记录；缺省「用户」）。
    pub by: String,
    /// 为什么放行。
    pub reason: String,
    /// 条目级豁免的条目 id（功能级豁免 None）。
    pub acceptance: Option<String>,
}

/// 一个功能的健康推导产物（GET /api/checks 的 features[] 条目本体）。
#[derive(Debug, Clone, PartialEq)]
pub struct FeatureHealth {
    pub feature: String,
    pub name: String,
    /// `pass` | `stale` | `fail` | `waived`。
    pub state: &'static str,
    /// 最近一条记录时刻（无记录 null；已豁免 = 豁免记录时刻）。
    pub last_at: Option<String>,
    /// 最近一条记录结论（无记录 null；已豁免 = null——豁免记录无运行结论）。
    pub last_ok: Option<bool>,
    /// 自最近一次**通过**记录以来的改动清单（①∪③ 现算；无通过记录 → 空）。
    /// 已豁免态 = 自被豁免红灯记录以来的改动清单（同口径判据①③）。
    pub changed: Vec<String>,
    /// 生效豁免（state = `waived` 时携带；其余态 None——豁免被复检接管后不再展示）。
    pub waiver: Option<WaiverView>,
}

/// git 改动集的基准 commit 取法（端点侧据此算 `git_changes_since` 传给推导）：
/// 最近记录是豁免 → 被豁免红灯记录（`ref` 指向）的 commit（查无此记录 → None，纯
/// mtime 口径）；最近记录是运行记录 → 最近一次**通过**记录的 commit（同现状）。
pub fn health_base_commit(records: &[CheckEntry]) -> Option<String> {
    match records.last() {
        Some(CheckEntry::Waiver(w)) => records.iter().rev().find_map(|e| match e {
            CheckEntry::Run(r) if r.at == w.reference => r.commit.clone(),
            _ => None,
        }),
        _ => records
            .iter()
            .rev()
            .find_map(|e| e.run().filter(|r| r.ok))
            .and_then(|r| r.commit.clone()),
    }
}

/// 健康推导（纯函数；D33 判定表按序先命中先定）。
/// 豁免分支的改动基准 = 被豁免红灯记录（`ref` 指向；查无此记录 → 退回豁免记录时刻，
/// git 基准由 [`health_base_commit`] 的同款查法定为 None——两处查法一致，口径自洽）。
pub fn derive_health(feature: &FeatureRef<'_>, input: &HealthInput<'_>) -> FeatureHealth {
    let last = input.records.last();
    let (mut state, last_at, last_ok) = match last {
        None => (HEALTH_STALE, None, None),
        Some(CheckEntry::Waiver(w)) => (HEALTH_WAIVED, Some(w.at.clone()), None),
        Some(CheckEntry::Run(r)) if !r.ok => (HEALTH_FAIL, Some(r.at.clone()), Some(false)),
        Some(CheckEntry::Run(r)) => (HEALTH_PASS, Some(r.at.clone()), Some(true)),
    };
    // 改动清单基准：运行记录分支 = 最近一次**通过**记录（失败态也给出——「从上次绿
    // 到现在红了，动了什么」）；豁免分支 = 被豁免那条红灯记录（其后改动即回待复检；
    // 查无此记录 → 退回豁免记录时刻、挂载快照按空表，纯 mtime 口径，确定性不猜测）。
    let base: Option<(String, Vec<String>)> = match last {
        Some(CheckEntry::Waiver(w)) => Some(match input
            .records
            .iter()
            .rev()
            .find_map(|e| e.run().filter(|r| r.at == w.reference))
        {
            Some(r) => (r.at.clone(), r.files.clone()),
            None => (w.at.clone(), Vec::new()),
        }),
        _ => input
            .records
            .iter()
            .rev()
            .find_map(|e| e.run().filter(|r| r.ok))
            .map(|r| (r.at.clone(), r.files.clone())),
    };
    let mut changed: BTreeSet<String> = BTreeSet::new();
    let mut stale = false;
    if let Some((base_at, base_files)) = base {
        let base_secs = rfc3339_secs(&base_at).unwrap_or(0).max(0) as u64;
        // ① 挂载文件内容改动（git 命中 + mtime 定序；无 git 基准 → 纯 mtime 退回）。
        changed.extend(file_changes_since(input.files, input.git_changes, input.file_mtimes, base_secs));
        // ③ 归属文档改动：mtime > 基准时刻（绑定目录可能非 git 仓，只读 mtime 比较）。
        for (path, m) in input.docs {
            if *m > base_secs {
                changed.insert(path.clone());
            }
        }
        // ② 挂载集变化（仅运行记录分支——豁免记录无 files 快照，D33 判定表口径①③）：
        // 集合比较（顺序重排不算）；触发待复检但不进清单。
        if last.map(|e| e.run().is_some()).unwrap_or(false) {
            let now_set: BTreeSet<&str> = input.files.iter().map(String::as_str).collect();
            let base_set: BTreeSet<&str> = base_files.iter().map(String::as_str).collect();
            if now_set != base_set {
                stale = true;
            }
        }
        if state == HEALTH_PASS && (!changed.is_empty() || stale) {
            state = HEALTH_STALE;
        }
        if state == HEALTH_WAIVED && !changed.is_empty() {
            // 豁免分支新改动（判据①③，无②）：正常推导接管回待复检（不复绿、不复豁免）。
            state = HEALTH_STALE;
        }
    }
    let waiver = match (state, last) {
        (HEALTH_WAIVED, Some(CheckEntry::Waiver(w))) => Some(WaiverView {
            at: w.at.clone(),
            by: w.waiver.by.clone(),
            reason: w.waiver.reason.clone(),
            acceptance: w.acceptance.clone(),
        }),
        _ => None,
    };
    FeatureHealth {
        feature: feature.id.to_string(),
        name: feature.name.to_string(),
        state,
        last_at,
        last_ok,
        changed: changed.into_iter().collect(),
        waiver,
    }
}

/// 推导用的功能视图（避免整只 Feature 的所有权牵扯）。
pub struct FeatureRef<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub check: &'a str,
}

#[cfg(test)]
mod tests {
    use super::*;
    use archmap_core::protocol::checks::{CheckRecord, WaiverRecord, WaiverSignature};

    fn record(at: &str, ok: bool, files: &[&str]) -> CheckRecord {
        CheckRecord {
            at: at.into(),
            feature: "F1".into(),
            cmd: "node --version".into(),
            ok,
            timeout: false,
            exit: if ok { Some(0) } else { Some(1) },
            commit: None,
            changed: vec![],
            files: files.iter().map(|s| s.to_string()).collect(),
            kind: "run".into(),
            acceptance: None,
        }
    }

    fn waiver(at: &str, ref_at: &str) -> WaiverRecord {
        WaiverRecord {
            at: at.into(),
            feature: "F1".into(),
            kind: "waiver".into(),
            acceptance: None,
            waiver: WaiverSignature { reason: "外部依赖临时不可用".into(), by: "张三".into() },
            reference: ref_at.into(),
        }
    }

    /// 记录子流传入推导（端点侧用 entries_for 切流后传同一形态）。
    fn input<'a>(
        records: &'a [CheckEntry],
        files: &'a [String],
        git: Option<&'a BTreeSet<String>>,
        docs: &'a [(String, u64)],
        mtimes: &'a BTreeMap<String, u64>,
    ) -> HealthInput<'a> {
        HealthInput { records, files, git_changes: git, docs, file_mtimes: mtimes }
    }

    fn runs(records: &[CheckRecord]) -> Vec<CheckEntry> {
        records.iter().map(|r| CheckEntry::Run(r.clone())).collect()
    }

    const T0: &str = "2026-11-14T08:00:00Z"; // epoch 1_794_643_200
    const T1: &str = "2026-11-14T09:00:00Z";

    fn fref() -> FeatureRef<'static> {
        FeatureRef { id: "F1", name: "功能一", check: "node --version" }
    }

    #[test]
    fn validate_rejects_shell_composition_and_blank() {
        assert!(validate_check_cmd("node --version").is_ok());
        assert_eq!(validate_check_cmd("  cargo test  ").unwrap(), "cargo test");
        for bad in [
            "a && b", "a | b", "a; b", "a > out", "a < in", "echo `x`", "echo $(x)",
            "a\nb", "a\r\nb", "a & b", "  ", "",
        ] {
            assert!(validate_check_cmd(bad).is_err(), "{bad:?} 应被拒");
        }
    }

    #[test]
    fn health_states_follow_last_record_and_change_criteria() {
        let files: Vec<String> = vec!["lib/a.ts".into()];
        let fr = fref();
        let no_git: Option<&BTreeSet<String>> = None;
        let no_docs: Vec<(String, u64)> = vec![];
        let no_mtime: BTreeMap<String, u64> = BTreeMap::new();
        // 从未体检 → 待复检（无记录档）。
        let recs: Vec<CheckRecord> = vec![];
        let entries = runs(&recs);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &no_mtime));
        assert_eq!((h.state, h.last_ok, h.changed.is_empty()), (HEALTH_STALE, None, true));

        // 通过 + 无改动 → pass。
        let recs = vec![record(T0, true, &["lib/a.ts"])];
        let entries = runs(&recs);
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_500_000u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_PASS, "{h:?}");

        // ① mtime 退回：挂载文件在通过之后被改 → stale，changed 命中。
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_654_400u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE);
        assert_eq!(h.changed, vec!["lib/a.ts".to_string()]);

        // ① git 口径：改动证据 = git 命中 且 mtime 晚于基准（mtime 给「通过之后才动过」定序）。
        let recs = vec![CheckRecord { commit: Some("c0".into()), ..record(T0, true, &["lib/a.ts"]) }];
        let entries = runs(&recs);
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_654_400u64)]);
        let git = BTreeSet::from(["other.ts".to_string()]);
        let h = derive_health(&fr, &input(&entries, &files, Some(&git), &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_PASS, "git 集不命中挂载 → pass（touch：mtime 新但 git 说没变）");
        let git = BTreeSet::from(["lib/a.ts".to_string()]);
        let h = derive_health(&fr, &input(&entries, &files, Some(&git), &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE, "git 命中且 mtime 晚于基准 → 待复检");
        assert_eq!(h.changed, vec!["lib/a.ts".to_string()]);
        // 通过前已脏、通过后没动过（mtime ≤ 基准）→ 不算改动（复检归绿）。
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_500_000u64)]);
        let h = derive_health(&fr, &input(&entries, &files, Some(&git), &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_PASS, "脏在通过之前（mtime 定序）不算改动");

        // ② 挂载集变化（快照比对）：成员增删触发 stale，但不进 changed 清单。
        let recs = vec![record(T0, true, &["lib/a.ts"])];
        let entries = runs(&recs);
        let files2: Vec<String> = vec!["lib/a.ts".into(), "lib/b.ts".into()];
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1u64), ("lib/b.ts".to_string(), 1u64)]);
        let h = derive_health(&fr, &input(&entries, &files2, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE, "挂载集变化 → 待复检");
        assert!(h.changed.is_empty(), "②是集合差异，不进改动清单");

        // ③ 归属文档 mtime 晚于通过时刻 → stale 并入清单。
        let docs = vec![("docs/runbook.md".to_string(), 1_794_654_400u64)];
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE);
        assert_eq!(h.changed, vec!["docs/runbook.md".to_string()]);

        // 最近记录失败 → fail（无论改动与否）；changed 相对最近一次**通过**记录照算。
        let recs = vec![
            CheckRecord { commit: Some("c0".into()), ..record(T0, true, &["lib/a.ts"]) },
            record(T1, false, &["lib/a.ts"]),
        ];
        let entries = runs(&recs);
        let git = BTreeSet::from(["lib/a.ts".to_string()]);
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_654_400u64)]);
        let h = derive_health(&fr, &input(&entries, &files, Some(&git), &no_docs, &mtimes));
        assert_eq!((h.state, h.last_ok), (HEALTH_FAIL, Some(false)));
        assert_eq!(h.changed, vec!["lib/a.ts".to_string()], "失败态的清单相对上次通过");

        // 只有失败记录（无通过基准）→ fail、清单为空。
        let recs = vec![record(T0, false, &[])];
        let entries = runs(&recs);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &no_mtime));
        assert_eq!((h.state, h.changed.is_empty()), (HEALTH_FAIL, true));
    }

    /// M3 R1a（D33 判定表）：第四态 `waived` ——最近记录是豁免 → 无新改动 = 已豁免
    /// （非绿非红不复绿）/ 有新改动（①③，豁免分支无②）= 待复检；最近记录回到运行
    /// 记录 → 原三态接管。豁免基准 = 被豁免那条红灯记录（`ref` 指向）。
    #[test]
    fn waived_state_binds_to_the_referred_red_light() {
        let files: Vec<String> = vec!["lib/a.ts".into()];
        let fr = fref();
        let no_docs: Vec<(String, u64)> = vec![];
        let no_mtime: BTreeMap<String, u64> = BTreeMap::new();

        // 红灯 T1 被豁免（ref=T1），无新改动 → waived；last_ok=null；waiver 携带签字摘要。
        let recs = vec![record(T0, true, &["lib/a.ts"]), record(T1, false, &["lib/a.ts"])];
        let mut entries = runs(&recs);
        entries.push(CheckEntry::Waiver(waiver("2026-11-14T10:00:00Z", T1)));
        let no_git: Option<&BTreeSet<String>> = None;
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &no_mtime));
        assert_eq!(h.state, HEALTH_WAIVED, "{h:?}");
        assert_eq!(h.last_at.as_deref(), Some("2026-11-14T10:00:00Z"), "已豁免 last_at = 豁免记录时刻");
        assert_eq!(h.last_ok, None, "豁免记录无运行结论");
        let w = h.waiver.as_ref().expect("waived 态携带生效豁免");
        assert_eq!(
            (w.by.as_str(), w.reason.as_str(), w.acceptance.as_deref()),
            ("张三", "外部依赖临时不可用", None)
        );

        // git 基准 = 被豁免红灯记录的 commit（health_base_commit 豁免分支）。
        let recs2 = vec![
            CheckRecord { commit: Some("c0".into()), ..record(T0, true, &["lib/a.ts"]) },
            CheckRecord { commit: Some("c1".into()), ..record(T1, false, &["lib/a.ts"]) },
        ];
        let mut entries2 = runs(&recs2);
        entries2.push(CheckEntry::Waiver(waiver("2026-11-14T10:00:00Z", T1)));
        assert_eq!(health_base_commit(&entries2).as_deref(), Some("c1"), "豁免分支基准 = ref 的 commit");
        assert_eq!(health_base_commit(&entries).as_deref(), None, "ref 无 commit → None（mtime 退回）");
        let recs3 = vec![record(T0, true, &["lib/a.ts"])];
        assert_eq!(
            health_base_commit(&runs(&recs3)).as_deref(),
            None,
            "运行记录分支 = 最近一次通过记录的 commit"
        );

        // 豁免后的新改动（判据① mtime 晚于红灯时刻）→ 待复检（正常推导接管、不复绿不复豁免）。
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_700_000u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE, "豁免后挂载文件有新改动 → 回待复检");
        assert_eq!(h.changed, vec!["lib/a.ts".to_string()]);
        assert_eq!(h.waiver, None, "豁免被接管后不再展示");
        // 改动在红灯之前（mtime 定序）→ 不算新改动，豁免仍生效。
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_600_000u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_WAIVED, "红灯之前的脏不算「其后改动」");

        // 判据③：归属文档 mtime 晚于红灯时刻 → 回待复检。
        let docs = vec![("docs/runbook.md".to_string(), 1_794_700_000u64)];
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_600_000u64)]);
        let h = derive_health(&fr, &input(&entries, &files, no_git, &docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE, "豁免后归属文档被改 → 回待复检");

        // 复检又红灯（最近记录 = 运行失败）→ 原三态接管回 fail（需重新签字才能再豁免）。
        let mut entries3 = entries.clone();
        entries3.push(CheckEntry::Run(record("2026-11-14T11:00:00Z", false, &["lib/a.ts"])));
        let h = derive_health(&fr, &input(&entries3, &files, no_git, &no_docs, &no_mtime));
        assert_eq!((h.state, h.last_ok), (HEALTH_FAIL, Some(false)), "复检红灯 → 回 fail");
        assert_eq!(h.waiver, None, "旧豁免不再生效");
        // 复检通过 → 绿。
        let mut entries4 = entries;
        entries4.push(CheckEntry::Run(record("2026-11-14T11:00:00Z", true, &["lib/a.ts"])));
        let h = derive_health(&fr, &input(&entries4, &files, no_git, &no_docs, &no_mtime));
        assert_eq!(h.state, HEALTH_PASS, "复检通过 → 归绿");

        // 条目级豁免走同一判定表（entries_for 切流后传入）：条目子流内的豁免生效，
        // 功能级记录不掺入条目推导。
        let mut entry_run = record(T1, false, &["lib/a.ts"]);
        entry_run.acceptance = Some("A1".into());
        let mut entry_waiver = waiver("2026-11-14T10:00:00Z", T1);
        entry_waiver.acceptance = Some("A1".into());
        let stream = vec![CheckEntry::Run(entry_run), CheckEntry::Waiver(entry_waiver)];
        let h = derive_health(&fr, &input(&stream, &files, no_git, &no_docs, &no_mtime));
        assert_eq!(h.state, HEALTH_WAIVED, "条目级豁免同一判定表");
        assert_eq!(h.waiver.as_ref().unwrap().acceptance.as_deref(), Some("A1"));

        // ref 查无此记录（手编缺坏）：退回豁免记录时刻为基准（mtime 口径），确定性不猜测。
        // 豁免时刻 10:00:00Z = epoch 1_794_650_400；晚于它的 mtime 才算新改动。
        let entries5 = vec![CheckEntry::Waiver(waiver("2026-11-14T10:00:00Z", "2026-01-01T00:00:00Z"))];
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_650_401u64)]);
        let h = derive_health(&fr, &input(&entries5, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_STALE, "ref 失联退回豁免时刻为基准，其后改动回待复检");
        let mtimes = BTreeMap::from([("lib/a.ts".to_string(), 1_794_650_400u64)]);
        let h = derive_health(&fr, &input(&entries5, &files, no_git, &no_docs, &mtimes));
        assert_eq!(h.state, HEALTH_WAIVED, "同秒按「没动」计（秒精度口径）");
    }

    #[test]
    fn run_check_command_reports_exit_timeout_and_spawn_failure() {
        // 本仓库测试基准环境是 Windows（git/ping 直接是 exe）；非 Windows 跳过真进程断言。
        if cfg!(not(windows)) {
            eprintln!("skip: 真进程断言按 Windows 基准环境写");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // 通过：git 直接是 exe，退出码 0。
        let out = run_check_command(root, "git --version", 30);
        assert!(out.ok && !out.timeout && out.exit == Some(0), "{out:?}");
        // 失败：git 未知子命令退出非 0。
        let out = run_check_command(root, "git definitively-not-a-subcommand", 30);
        assert!(!out.ok && !out.timeout, "{out:?}");
        assert_ne!(out.exit, Some(0));
        // 超时：ping 拖 60s，1s 强杀 → ok=false、timeout=true、exit=null。
        let out = run_check_command(root, "ping -n 60 127.0.0.1", 1);
        assert!(!out.ok && out.timeout && out.exit.is_none(), "{out:?}");
        // 无法启动：程序不存在 → ok=false、exit=null、stderr 带原因。
        let out = run_check_command(root, "definitely-not-a-program-8f2a", 30);
        assert!(!out.ok && !out.timeout && out.exit.is_none());
        assert!(out.stderr.contains("无法启动"), "{}", out.stderr);
        // 工作目录 = 项目根：把临时目录 init 成 git 仓后跑 `git status --porcelain`
        //（cwd 若不是项目根/仓，git 会退出 128）。
        let run = |args: &[&str]| Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
        run(&["init", "-q"]);
        let out = run_check_command(root, "git status --porcelain", 30);
        assert!(out.ok, "cwd=项目根时 git status 应成功：{out:?}");
        // 输出尾部截断由 drain_tail 保证（单元级）：4096 字节 → 尾部 2048。
        let big = "x".repeat(4096);
        let tail = drain_tail(big.as_bytes(), &|| false);
        assert_eq!(tail.chars().count(), OUTPUT_TAIL_BYTES);
        assert!(tail.ends_with(&big[big.len() - OUTPUT_TAIL_BYTES..]));
    }
}
