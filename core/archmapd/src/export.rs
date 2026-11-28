//! Aegis 兼容导出（M3 R6d，D30-3，PLAN §13.2/§13.3）。
//!
//! 概念对齐三段映射（D30-3 拍板原文）：`owners`（features[].owner）、
//! `contracts`（features[].acceptance[] 的 id/text/check）、`boundaries`
//!（features[].files 与 specs/planned 挂载）。Aegis 是外部 MIT 方法包——本模块
//! **不读 Aegis 文件、不引 Aegis 代码依赖**（D30-3 拍板），只做概念对齐与导出约定；
//! 字段映射表（Aegis 概念语义对照、消费方式）见 docs/aegis-mapping.md。
//!
//! 单向导出（v1）：只读现算，无落盘快照——数据永远新鲜（D23「现算派生视图」同款
//! 纪律），两次调用同输入逐字节一致（排序全部来自确定性输入序：features.json 数组序
//! + specs/tasks 目录字典序）。只加字段不改名的协议纪律在此不涉（导出格式是新格式，
//! 不回写、不参与 features.json 协议版本）。
//!
//! 一处实现：装配只有 [`assemble_aegis_export`] 一份，`GET /api/export/aegis`
//!（api.rs）与 cargo 单测同源消费——端点侧不可能与映射约定分叉。

use archmap_core::protocol::features::FeaturesFile;
use archmap_core::protocol::specs::Spec;
use archmap_core::protocol::tasks::Task;
use serde_json::{json, Value};

/// Aegis 导出装配（纯函数，现算无状态）。
///
/// 三段映射（D30-3 定稿口径，逐值不解释不改写）：
/// - `owners`：**有主功能**各一条 `{ feature, owner }`——owner 是协议可选字段
///（0.2.0 起加字段不改名，`skip_serializing_if` 纪律），无主功能不落该键，也不进
/// owners 段（消费方不必处理 null）。序 = features.json 数组序。
/// - `contracts`：验收条目各一条 `{ feature, id, text, check? }`——id/text/check 是
/// D30-3 定稿三字段，外加 `feature` 归属键（acceptance[] 是功能的属性，条目脱离
/// 功能无法定位）。条目无 check（人工验收条目）**不落 check 键**（与协议
/// `skip_serializing_if` 同款纪律——「只在特定态出现」）。`source` 是 archmap 内部
/// 字段，不在 D30-3 定稿清单，不导出。序 = features.json 序 × acceptance[] 数组序
///（条目 id 是功能内编号，跨功能可重复——feature 键消歧）。
/// - `boundaries`：挂载范围三来源段，条目形状按键自描述（不另设 kind 字段）：
///   ①features 段——每功能一条 `{ feature, files }`（`files` 空数组也是边界声明
///   「该功能声明零文件」，如实映射不裁剪）；②specs 段——每条需求一条
///   `{ spec, mounts }`，挂载键原样透传（`feature:`/`file:`/`dir:` 前缀与手编值
///   引擎不解释——D22「读取容忍」口径，导出是映射不是改写）；③tasks 段——每条
///   任务一条 `{ task, planned }`，planned 功能 id 原样（引用存在性不校验，失联
///   引用如实导出——covers/planned 读侧容忍的既有口径）。序 = features.json 序 →
///   specs 目录字典序 → tasks 目录字典序（`load_specs`/`load_tasks` 已排序）。
pub fn assemble_aegis_export(features: &FeaturesFile, specs: &[Spec], tasks: &[Task]) -> Value {
    let owners: Vec<Value> = features
        .features
        .iter()
        .filter_map(|f| {
            f.owner.as_ref().map(|o| json!({ "feature": f.id, "owner": o }))
        })
        .collect();
    let contracts: Vec<Value> = features
        .features
        .iter()
        .flat_map(|f| {
            f.acceptance
                .iter()
                .flatten()
                .map(move |a| match &a.check {
                    Some(cmd) => json!({ "feature": f.id, "id": a.id, "text": a.text, "check": cmd }),
                    None => json!({ "feature": f.id, "id": a.id, "text": a.text }),
                })
        })
        .collect();
    let mut boundaries: Vec<Value> = features
        .features
        .iter()
        .map(|f| json!({ "feature": f.id, "files": f.files }))
        .collect();
    boundaries.extend(specs.iter().map(|s| json!({ "spec": s.id, "mounts": s.mounts })));
    boundaries.extend(tasks.iter().map(|t| json!({ "task": t.id, "planned": t.planned })));
    json!({ "owners": owners, "contracts": contracts, "boundaries": boundaries })
}

#[cfg(test)]
mod tests {
    use super::*;
    use archmap_core::protocol::features::{Acceptance, Feature};

    fn feature(id: &str, owner: Option<&str>, files: &[&str], acceptance: Option<Vec<Acceptance>>) -> Feature {
        Feature {
            id: id.into(),
            name: format!("功能{id}"),
            note: None,
            files: files.iter().map(|s| s.to_string()).collect(),
            check: None,
            owner: owner.map(str::to_string),
            acceptance,
        }
    }

    fn acceptance(id: &str, text: &str, check: Option<&str>) -> Acceptance {
        Acceptance {
            id: id.into(),
            text: text.into(),
            source: ".archmap/specs/s1.md#验收-1".into(),
            check: check.map(str::to_string),
            level: None,
        }
    }

    fn spec(id: &str, mounts: &[&str]) -> Spec {
        Spec {
            id: id.into(),
            title: format!("需求{id}"),
            spec_type: String::new(),
            status: String::new(),
            mounts: mounts.iter().map(|s| s.to_string()).collect(),
            body: String::new(),
            mtime: 0,
        }
    }

    fn task(id: &str, planned: &[&str]) -> Task {
        Task {
            id: id.into(),
            title: format!("任务{id}"),
            task_type: String::new(),
            stage: String::new(),
            tri: String::new(),
            planned: planned.iter().map(|s| s.to_string()).collect(),
            actual: vec![],
            files: vec![],
            agent: String::new(),
            docs: vec![],
            covers: None,
            evidence: None,
            body: String::new(),
        }
    }

    fn empty_features() -> FeaturesFile {
        FeaturesFile { version: 0, features: vec![], flow_edges: None }
    }

    /// 三段映射逐值正反例（R6d 切片验证口径：映射正确性）——有主进 owners/无主不进；
    /// 契约条目 id/text/check 三字段+feature 归属、无 check 不落键、序 = features 序×
    /// 条目序（跨功能条目 id 可重复，feature 键消歧）；边界三来源段序与空集如实、
    /// specs 挂载键原样透传、tasks planned 原样（失联引用不校验照导）。
    #[test]
    fn aegis_export_maps_owners_contracts_boundaries() {
        let feats = FeaturesFile {
            version: 0,
            features: vec![
                feature("F1", Some("阿鲸"), &["lib/a.ts", "lib/b.ts"], Some(vec![
                    acceptance("A1", "构建参数固定 UTF-8 输出", Some("git --version")),
                    acceptance("A2", "人工确认的条目", None),
                ])),
                // 反例：无主功能不进 owners；无 acceptance 不产契约条目；files 照进边界。
                feature("F2", None, &["c.ts"], None),
                // 反例：空文件集的功能边界如实空数组；acceptance 照产契约条目（功能内独立编号 A1）。
                feature("F3", None, &[], Some(vec![acceptance("A1", "F3 的人工条目", None)])),
            ],
            flow_edges: None,
        };
        let specs = vec![
            spec("s1", &["feature:F1", "file:lib/a.ts"]),
            spec("s2", &[]),
        ];
        let tasks = vec![task("t1", &["F1"]), task("t2", &["F9"])]; // F9 失联引用：原样导出不校验
        let out = assemble_aegis_export(&feats, &specs, &tasks);

        assert_eq!(
            out["owners"],
            json!([{ "feature": "F1", "owner": "阿鲸" }]),
            "owners 只含有主功能：{out}"
        );
        assert_eq!(
            out["contracts"],
            json!([
                { "feature": "F1", "id": "A1", "text": "构建参数固定 UTF-8 输出", "check": "git --version" },
                { "feature": "F1", "id": "A2", "text": "人工确认的条目" },
                { "feature": "F3", "id": "A1", "text": "F3 的人工条目" },
            ]),
            "契约条目三字段+归属，无 check 不落键：{out}"
        );
        // 无 check 条目确无 check 键（不是 null——「只在特定态出现」纪律）。
        assert!(out["contracts"][1].get("check").is_none(), "无 check 条目无 check 键");
        assert_eq!(
            out["boundaries"],
            json!([
                { "feature": "F1", "files": ["lib/a.ts", "lib/b.ts"] },
                { "feature": "F2", "files": ["c.ts"] },
                { "feature": "F3", "files": [] },
                { "spec": "s1", "mounts": ["feature:F1", "file:lib/a.ts"] },
                { "spec": "s2", "mounts": [] },
                { "task": "t1", "planned": ["F1"] },
                { "task": "t2", "planned": ["F9"] },
            ]),
            "边界三来源段：features 序 → specs 序 → tasks 序，空集如实、挂载原样：{out}"
        );
    }

    /// 空项目空结构（R6d 切片验证口径）：空 features 表 + 无 specs/tasks 目录 →
    /// 三段全空数组（不是缺键、不是 null）。
    #[test]
    fn aegis_export_empty_inputs_give_empty_sections() {
        let out = assemble_aegis_export(&empty_features(), &[], &[]);
        assert_eq!(out, json!({ "owners": [], "contracts": [], "boundaries": [] }), "{out}");
    }

    /// 导出确定性（R6d 切片验证口径）：同输入两次装配逐字节一致——纯函数现算无时间戳。
    #[test]
    fn aegis_export_is_deterministic() {
        let feats = FeaturesFile {
            version: 0,
            features: vec![
                feature("F1", Some("张三"), &["a.ts"], Some(vec![acceptance("A1", "断言", None)])),
                feature("F2", None, &["b.ts"], None),
            ],
            flow_edges: None,
        };
        let specs = vec![spec("s1", &["feature:F1"])];
        let tasks = vec![task("t1", &["F1", "F2"])];
        let first = assemble_aegis_export(&feats, &specs, &tasks);
        let second = assemble_aegis_export(&feats, &specs, &tasks);
        assert_eq!(first, second, "同输入两次装配逐字段一致");
        // 序列化字节也一致（端点响应逐字节确定性的机制所在）。
        assert_eq!(
            serde_json::to_string(&first).unwrap(),
            serde_json::to_string(&second).unwrap()
        );
    }
}
