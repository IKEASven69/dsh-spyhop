//! features.json —— 功能到代码的映射（PLAN §4.2）。

use std::collections::BTreeSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{check_version, invalid, load_json, save_json, ProtocolError};
use crate::PROTOCOL_VERSION;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeaturesFile {
    pub version: u32,
    #[serde(default)]
    pub features: Vec<Feature>,
    /// 功能流程边（0.1.0 主菜，F1）：可选顶层数组（协议键 `flowEdges`，条目键
    /// `id/from/to/label/source` 同题面），缺省/无边不落该键（0.1.0 旧文件零迁移可读，
    /// 读写回不添键——字节兼容同 acceptance 先例）。
    #[serde(default, rename = "flowEdges", skip_serializing_if = "Option::is_none")]
    pub flow_edges: Option<Vec<FlowEdge>>,
}

/// 一条验收条目（M3 R1a，D32，PLAN §13.2）：需求即体检——需求断言 ID 化。
/// 条目是功能的属性（与 files/check 同级；独立 acceptance.json 已否决——两处事实源）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Acceptance {
    /// 功能内唯一 `A<n>`：引擎生成单调递增、人可改、引擎只保证唯一（features[].id 同款惯例）。
    pub id: String,
    /// 验收条目断言正文（非空）。
    pub text: String,
    /// 指回需求原文位置 `<路径>#<锚点>`（需求文档 = specs md 或登记的原型文件）。
    /// 格式校验只在**写端点**（非空、恰一个 `#`、两段各自非空 → 否则 bad_param）；
    /// 读侧容忍手编值、不校验磁盘存在（引用可先于目标文件建立，失联在呈现面如实标注）。
    pub source: String,
    /// 可选体检命令；缺省 = 人工验收条目（无自动化）。声明时过与 features[].check
    /// 同款命令安全校验；只在显式点名时运行（checks/run `acceptance` 参数），
    /// 不进健康三态推导（功能级 check 分工，D32 备选 C 已否决）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<String>,
    /// 验收两级制（0.1.0 主菜，需求正典 P7，2026-11-21 用户补拍板）：可选
    /// `scenario`（场景级——用户视角操作链路，e2e/真浏览器复跑，验收主依据）
    /// 或 `unit`（单元级——代码测试命令，辅助）。缺省/旧数据无此键 = unit
    /// （零迁移可读，写回不添键——round-trip 字节兼容，与 check/owner 同款纪律）。
    /// 纯分类标签：checks/run·waive 语义完全不变（level 不参与寻址与判定）；
    /// 写端点只认两值，非法 → bad_param；读侧容忍手编任意值（原样透传呈现面）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
}

/// 一条功能流程边（0.1.0 主菜，需求正典 F1：画布第一眼=功能流程，LLM 生成+用户纠正）。
/// features.json 可选顶层 `flowEdges[]` 的条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowEdge {
    /// 项目内唯一（flowEdges[] 内唯一）：点名寻址机制（按 id delete/覆盖），空/重复 =
    /// 结构损坏（读侧显式 Invalid，同 acceptance 条目 id 口径）。
    pub id: String,
    /// 起点功能 id。**写侧**校验必须指向现有 feature（不存在 → bad_param）；
    /// **读侧**容忍失联引用（后续 feature/delete 不回改本数组），派生视图如实标注。
    pub from: String,
    /// 终点功能 id（同 `from` 口径）。
    pub to: String,
    /// 可选边上说明；空白 = 不落该键（同 note/owner 归一口径）。读侧容忍任意文本。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// 可选来源：`llm`（LLM 生成第一稿）| `manual`（用户手画/纠正）。
    /// 写端点白名单校验（缺省 = 不落该键）；读侧容忍手编任意值（原样透传，呈现面自辩）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// 写端点 `source` 白名单（读侧不校验——容忍手编值）。
pub const FLOW_EDGE_SOURCES: &[&str] = &["llm", "manual"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Feature {
    /// 项目内唯一；缺省由引擎编 `F<n>`（K6），用户可改。
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// 仓内相对路径，POSIX 风格 `/`。
    #[serde(default)]
    pub files: Vec<String>,
    /// 体检命令（M2 第 5 轮 D16，PLAN §11.9）：可选单条命令串，缺省 = 未配置
    /// （该功能不参与健康层、无徽标）。声明值须经 archmapd::checks 的安全校验
    /// （禁 shell 组合注入形态）才可运行；字段本身读侧零迁移可读（0.1.0 旧文件无此键）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<String>,
    /// 归属人（M2 第 10 轮 D15，PLAN §11.1）：可选字符串，缺省 = 无主（不落该键）。
    /// 纯加字段纪律（D12-1「只允许加字段，不允许改名」），协议 version 不跳号；
    /// 0.1.0 旧文件无此键零迁移可读。按人过滤只在前端视图层用它，引擎不做任何推导。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// 验收条目（M3 R1a，D32）：可选数组，缺省 = 无条目（0.2.0 旧文件零迁移可读，
    /// 不落该键）。条目 `check` 只在显式点名时运行，健康三态推导不纳入验收条目记录
    /// （D32 条款：徽标语义保持单一）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceptance: Option<Vec<Acceptance>>,
}

impl Default for FeaturesFile {
    fn default() -> Self {
        Self {
            version: PROTOCOL_VERSION,
            features: Vec::new(),
            flow_edges: None,
        }
    }
}

impl FeaturesFile {
    /// 校验：version 正确；id 非空且项目内唯一；name 非空；验收条目 id 非空且功能内唯一
    /// （结构完整性——条目 id 是 checks/run·waive 点名寻址的机制，歧义即损坏；
    /// text/source 内容容忍手编值，格式校验只在写端点，D32）；flowEdges 条目 id 非空且
    /// 文件内唯一、from/to 非空（结构完整性——from/to 不存在的 feature 属失联引用，
    /// 读侧容忍不校验存在性，同 covers 先例；label/source 内容容忍手编值）。
    pub fn validate(&self) -> Result<(), String> {
        check_version(self.version)?;
        let mut seen = BTreeSet::new();
        for f in &self.features {
            if f.id.trim().is_empty() {
                return Err("存在空 id 的功能".into());
            }
            if !seen.insert(f.id.as_str()) {
                return Err(format!("功能 id 重复：{}", f.id));
            }
            if f.name.trim().is_empty() {
                return Err(format!("功能 {} 缺少 name", f.id));
            }
            let mut seen_a = BTreeSet::new();
            for a in f.acceptance.iter().flatten() {
                if a.id.trim().is_empty() {
                    return Err(format!("功能 {} 存在空 id 的验收条目", f.id));
                }
                if !seen_a.insert(a.id.as_str()) {
                    return Err(format!("功能 {} 验收条目 id 重复：{}", f.id, a.id));
                }
            }
        }
        let mut seen_e = BTreeSet::new();
        for e in self.flow_edges.iter().flatten() {
            if e.id.trim().is_empty() {
                return Err("存在空 id 的流程边".into());
            }
            if !seen_e.insert(e.id.as_str()) {
                return Err(format!("流程边 id 重复：{}", e.id));
            }
            if e.from.trim().is_empty() || e.to.trim().is_empty() {
                return Err(format!("流程边 {} 的 from/to 不能为空", e.id));
            }
        }
        Ok(())
    }

    /// flowEdges 只读访问（无边 = 空切片）：派生视图与种子端点同源取用。
    pub fn flow_edges_or_empty(&self) -> &[FlowEdge] {
        self.flow_edges.as_deref().unwrap_or(&[])
    }
}

pub fn load_features(path: &Path) -> Result<FeaturesFile, ProtocolError> {
    let file: FeaturesFile = load_json(path)?;
    file.validate().map_err(|m| invalid(path, m))?;
    Ok(file)
}

pub fn save_features(path: &Path, file: &FeaturesFile) -> Result<(), ProtocolError> {
    file.validate().map_err(|m| invalid(path, m))?;
    save_json(path, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL: &str = r#"{
  "version": 0,
  "features": [
    {
      "id": "F1",
      "name": "watchlist 采集",
      "note": "微博 13 博主 · radar 兜底",
      "files": [
        "lib/state.mjs",
        "lib/sources.mjs"
      ]
    },
    {
      "id": "F2",
      "name": "无备注功能",
      "files": []
    }
  ]
}
"#;

    #[test]
    fn canonical_file_round_trips_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_features(&path).unwrap();
        assert_eq!(loaded.features.len(), 2);
        assert_eq!(loaded.features[0].note.as_deref(), Some("微博 13 博主 · radar 兜底"));
        assert_eq!(loaded.features[1].note, None);
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
        assert_eq!(load_features(&path).unwrap(), loaded);
    }

    #[test]
    fn hand_written_file_is_normalized_and_unknown_fields_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        std::fs::write(
            &path,
            r#"{"version":0,"future":1,"features":[{"id":"F1","name":"a","files":["x.js"],"extra":true}]}"#,
        )
        .unwrap();
        let loaded = load_features(&path).unwrap();
        save_features(&path, &loaded).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("future") && !text.contains("extra"));
        assert_eq!(load_features(&path).unwrap(), loaded);
    }

    #[test]
    fn check_field_round_trips_and_absent_reads_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        // 0.1.0 旧文件（无 check 键）零迁移可读：缺省 None。
        let mut file = load_features(&path).unwrap_or_else(|_| FeaturesFile::default());
        file.features.push(Feature {
            id: "F1".into(),
            name: "带体检的功能".into(),
            note: None,
            files: vec!["lib/a.ts".into()],
            check: Some("node --version".into()),
            owner: None,
            acceptance: None,
        });
        file.features.push(Feature {
            id: "F2".into(),
            name: "无体检的功能".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: None,
        });
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"check\": \"node --version\""), "{text}");
        assert!(!text.split("\"id\": \"F2\"").last().unwrap().contains("check"), "未配置不落该键");
        let loaded = load_features(&path).unwrap();
        assert_eq!(loaded.features[0].check.as_deref(), Some("node --version"));
        assert_eq!(loaded.features[1].check, None);
        // 确定性字节：同一份数据恒产出同样文本。
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    }

    #[test]
    fn owner_field_round_trips_and_absent_reads_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        // owner round-trip（M2 第 10 轮 D15）：带 owner 写回落该键；缺省/清空回无主不落键；
        // 0.1.0 旧文件（无 owner 键）零迁移可读。
        let mut file = load_features(&path).unwrap_or_else(|_| FeaturesFile::default());
        file.features.push(Feature {
            id: "F1".into(),
            name: "采集管线".into(),
            note: None,
            files: vec!["lib/a.ts".into()],
            check: None,
            owner: Some("张三".into()),
            acceptance: None,
        });
        file.features.push(Feature {
            id: "F2".into(),
            name: "无主功能".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: None,
        });
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"owner\": \"张三\""), "{text}");
        assert!(!text.split("\"id\": \"F2\"").last().unwrap().contains("owner"), "无主不落该键");
        let loaded = load_features(&path).unwrap();
        assert_eq!(loaded.features[0].owner.as_deref(), Some("张三"));
        assert_eq!(loaded.features[1].owner, None);
        // 确定性字节：同一份数据恒产出同样文本。
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        // 清空回无主：置 None 后该键从文件消失（round-trip 闭环）。
        let mut cleared = loaded;
        cleared.features[0].owner = None;
        save_features(&path, &cleared).unwrap();
        let text2 = std::fs::read_to_string(&path).unwrap();
        assert!(!text2.contains("owner"), "{text2}");
        assert_eq!(load_features(&path).unwrap(), cleared);
    }

    #[test]
    fn legacy_file_without_owner_key_reads_as_unowned() {
        // 0.1.0 旧文件（无 owner 键）零迁移可读：缺省 None，写回不添键（字节兼容）。
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_features(&path).unwrap();
        assert!(loaded.features.iter().all(|f| f.owner.is_none()));
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
    }

    #[test]
    fn rejects_bad_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let cases = [
            (r#"{"version":1,"features":[]}"#, "UnsupportedVersion"),
            (r#"{"features":[]}"#, "Invalid"),
            (r#"{"version":0,"features":[{"id":"F1","name":"a"},{"id":"F1","name":"b"}]}"#, "Invalid"),
            (r#"{"version":0,"features":[{"id":"","name":"a"}]}"#, "Invalid"),
            (r#"{"version":0,"features":[{"id":"F1","name":" "}]}"#, "Invalid"),
            (r#"{"version":0,"features":[{"id":"F1"}]}"#, "Json"),
            ("{oops", "Json"),
        ];
        for (text, want) in cases {
            std::fs::write(&path, text).unwrap();
            let err = load_features(&path).unwrap_err();
            let got = format!("{err:?}");
            assert!(got.starts_with(want), "{text} => {got}");
        }
        let missing = load_features(&dir.path().join("nope.json")).unwrap_err();
        assert!(missing.is_not_found());
    }

    #[test]
    fn save_refuses_invalid_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let dup = FeaturesFile {
            version: 0,
            features: vec![
                Feature { id: "F1".into(), name: "a".into(), note: None, files: vec![], check: None, owner: None, acceptance: None },
                Feature { id: "F1".into(), name: "b".into(), note: None, files: vec![], check: None, owner: None, acceptance: None },
            ],
            flow_edges: None,
        };
        assert!(save_features(&path, &dup).is_err());
        assert!(!path.exists());
    }

    fn acc(id: &str, text: &str, source: &str, check: Option<&str>) -> Acceptance {
        Acceptance {
            id: id.into(),
            text: text.into(),
            source: source.into(),
            check: check.map(str::to_string),
            level: None,
        }
    }

    /// M3 R1a（D32）：acceptance[] round-trip——写回落该键、无条目不落键、确定性字节。
    #[test]
    fn acceptance_round_trips_and_empty_is_absent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let mut file = FeaturesFile::default();
        file.features.push(Feature {
            id: "F1".into(),
            name: "带验收的功能".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: Some(vec![
                acc("A1", "搜索命中后高亮", "docs/specs/search.md#验收-高亮", None),
                acc("A2", "体检命令可运行", "specs/x.md#a2", Some("node --version")),
            ]),
        });
        file.features.push(Feature {
            id: "F2".into(),
            name: "无验收的功能".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: None,
        });
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"acceptance\""), "{text}");
        assert!(!text.split("\"id\": \"F2\"").last().unwrap().contains("acceptance"), "无条目不落该键");
        let a1_json = text
            .split("\"id\": \"A1\"").nth(1).unwrap()
            .split("\"id\": \"A2\"").next().unwrap();
        assert!(!a1_json.contains("check"), "条目无 check 不落该键：{a1_json}");
        let loaded = load_features(&path).unwrap();
        assert_eq!(loaded.features[0].acceptance.as_ref().unwrap()[0].source, "docs/specs/search.md#验收-高亮");
        assert_eq!(loaded.features[0].acceptance.as_ref().unwrap()[1].check.as_deref(), Some("node --version"));
        // 确定性字节：同一份数据恒产出同样文本。
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        // 清空回无条目：置 None 后该键从文件消失（round-trip 闭环）。
        let mut cleared = loaded;
        cleared.features[0].acceptance = None;
        save_features(&path, &cleared).unwrap();
        let text2 = std::fs::read_to_string(&path).unwrap();
        assert!(!text2.contains("acceptance"), "{text2}");
        assert_eq!(load_features(&path).unwrap(), cleared);
    }

    /// M3 R1a（D32 / §13.4-5）：0.2.0 旧文件（无 acceptance 键）零迁移可读，写回不添键。
    #[test]
    fn legacy_0_2_0_file_without_acceptance_reads_and_writes_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_features(&path).unwrap();
        assert!(loaded.features.iter().all(|f| f.acceptance.is_none()));
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
    }

    /// 结构完整性：条目 id 功能内重复 / 空 id → 读取显式 Invalid（条目 id 是点名寻址机制）。
    #[test]
    fn rejects_duplicate_or_blank_acceptance_ids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let cases = [
            r#"{"version":0,"features":[{"id":"F1","name":"a","acceptance":[
                {"id":"A1","text":"x","source":"p#s"},{"id":"A1","text":"y","source":"p#t"}]}]}"#,
            r#"{"version":0,"features":[{"id":"F1","name":"a","acceptance":[
                {"id":" ","text":"x","source":"p#s"}]}]}"#,
        ];
        for text in cases {
            std::fs::write(&path, text.replace('\n', " ")).unwrap();
            let err = load_features(&path).unwrap_err();
            assert!(format!("{err:?}").starts_with("Invalid"), "{text}");
        }
        // 同名不同功能各自独立编号空间：F1.A1 与 F2.A1 合法。
        std::fs::write(
            &path,
            r#"{"version":0,"features":[
                {"id":"F1","name":"a","acceptance":[{"id":"A1","text":"x","source":"p#s"}]},
                {"id":"F2","name":"b","acceptance":[{"id":"A1","text":"y","source":"p#t"}]}]}"#,
        )
        .unwrap();
        assert!(load_features(&path).is_ok());
    }

    fn edge(id: &str, from: &str, to: &str, label: Option<&str>, source: Option<&str>) -> FlowEdge {
        FlowEdge {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            label: label.map(str::to_string),
            source: source.map(str::to_string),
        }
    }

    /// 0.1.0 主菜（F1）：flowEdges[] round-trip——写回落该键、无边/空表不落键、
    /// label/source 缺省不落键、确定性字节。
    #[test]
    fn flow_edges_round_trip_and_empty_is_absent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let mut file = FeaturesFile::default();
        file.features.push(Feature {
            id: "F1".into(),
            name: "采集".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: None,
        });
        file.features.push(Feature {
            id: "F2".into(),
            name: "渲染".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: None,
        });
        // 无边：不落该键（FeaturesFile::default 与手建都一样）。
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("flowEdges"), "无边不落该键：{text}");
        // 带边：落键，label/source 各自按缺省落/不落。
        file.flow_edges = Some(vec![
            edge("e1", "F1", "F2", Some("采集完进入渲染"), Some("llm")),
            edge("e2", "F2", "F1", None, None),
        ]);
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"flowEdges\""), "{text}");
        assert!(text.contains("\"source\": \"llm\""), "{text}");
        let e2_json = text.split("\"id\": \"e2\"").nth(1).unwrap();
        assert!(!e2_json.contains("label") && !e2_json.contains("source"), "缺省不落该键：{e2_json}");
        let loaded = load_features(&path).unwrap();
        assert_eq!(loaded.flow_edges_or_empty(), file.flow_edges.as_deref().unwrap());
        // 确定性字节：同一份数据恒产出同样文本。
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        // 清空回无边：置 None 后该键从文件消失（round-trip 闭环）。
        let mut cleared = loaded;
        cleared.flow_edges = None;
        save_features(&path, &cleared).unwrap();
        let text2 = std::fs::read_to_string(&path).unwrap();
        assert!(!text2.contains("flowEdges"), "{text2}");
        assert_eq!(load_features(&path).unwrap(), cleared);
    }

    /// 0.1.0 旧文件（无 flowEdges/level 键）零迁移可读，读写回不添键（逐字节兼容夹具）。
    #[test]
    fn legacy_file_without_flow_edges_and_level_reads_and_writes_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_features(&path).unwrap();
        assert!(loaded.flow_edges.is_none(), "无 flowEdges 键按空兜底");
        assert!(loaded.features.iter().all(|f| f
            .acceptance
            .iter()
            .flatten()
            .all(|a| a.level.is_none())));
        assert_eq!(loaded.flow_edges_or_empty(), &[]);
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL, "读写回不添键（逐字节）");
    }

    /// flowEdges 结构完整性：空 id / 重复 id / 空 from·to → 读取显式 Invalid；
    /// **失联引用（from/to 指向不存在的 feature）读侧容忍不崩**（后续 feature/delete
    /// 不回改本数组——同 covers 先例，派生视图如实标注）；label/source 手编任意值容忍。
    #[test]
    fn flow_edges_structural_errors_rejected_and_dangling_refs_tolerated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let cases = [
            (r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":"e1","from":"F1","to":"F2"},{"id":"e1","from":"F2","to":"F1"}]}"#, "重复 id"),
            (r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":" ","from":"F1","to":"F1"}]}"#, "空 id"),
            (r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":"e1","from":" ","to":"F1"}]}"#, "空 from"),
            (r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":"e1","from":"F1","to":""}]}"#, "空 to"),
            (r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":"e1","from":"F1"}]}"#, "缺 to 字段（Json——serde 必填字段）"),
        ];
        for (text, label) in cases {
            std::fs::write(&path, text.replace('\n', " ")).unwrap();
            let err = load_features(&path).unwrap_err();
            let want = if label.contains("Json") { "Json" } else { "Invalid" };
            assert!(format!("{err:?}").starts_with(want), "{label}: {text} => {err:?}");
        }
        // 失联引用容忍：F99/F98 不存在照读不崩；label/source 手编任意值原样透传。
        std::fs::write(
            &path,
            r#"{"version":0,"features":[{"id":"F1","name":"a"}],"flowEdges":[
                {"id":"e1","from":"F99","to":"F98","label":"手编说明","source":"手编来源"}]}"#,
        )
        .unwrap();
        let loaded = load_features(&path).unwrap();
        let e = &loaded.flow_edges_or_empty()[0];
        assert_eq!((e.from.as_str(), e.to.as_str()), ("F99", "F98"));
        assert_eq!(e.label.as_deref(), Some("手编说明"));
        assert_eq!(e.source.as_deref(), Some("手编来源"));
    }

    /// acceptance 条目可选 level（P7 验收两级制）：写回落该键；缺省/空不落键（=unit 语义）；
    /// 确定性字节；0.1.0 旧条目（无 level 键）零迁移可读。
    #[test]
    fn acceptance_level_round_trips_and_absent_reads_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("features.json");
        let mut file = FeaturesFile::default();
        file.features.push(Feature {
            id: "F1".into(),
            name: "两级验收".into(),
            note: None,
            files: vec![],
            check: None,
            owner: None,
            acceptance: Some(vec![
                acc("A1", "场景链路断言", "docs/specs/x.md#a1", None),
                acc("A2", "单元断言", "specs/y.md#a2", None),
            ]),
        });
        file.features[0].acceptance.as_mut().unwrap()[0].level = Some("scenario".into());
        save_features(&path, &file).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"level\": \"scenario\""), "{text}");
        let a2_json = text.split("\"id\": \"A2\"").nth(1).unwrap();
        assert!(!a2_json.contains("level"), "缺省不落该键：{a2_json}");
        let loaded = load_features(&path).unwrap();
        let list = loaded.features[0].acceptance.as_ref().unwrap();
        assert_eq!(list[0].level.as_deref(), Some("scenario"));
        assert_eq!(list[1].level, None, "缺 level 键读作 None（呈现面按 unit 兜底）");
        // 确定性字节。
        save_features(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    }
}
