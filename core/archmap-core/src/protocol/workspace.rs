//! workspace/<name>.json —— 工作区现场快照（第 5 轮 S5）：项目组合 + 每项目相机/图层/模式/选中，
//! 一键切换即恢复。同一项目目录可共存多个工作区，**文件按 name 索引**：`.archmap/workspace/<name>.json`。
//!
//! 写仓纪律（docs/api-contract.md §workspace）：`load_workspace` / `list_workspaces` / `find_workspace`
//! 只读；`save_workspace` 只允许由显式写操作（`workspace/save`）调用，删除文件只允许 `workspace/delete`。

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::layout::Camera;
use super::{check_version, io_error, load_json, save_json, ProtocolError, WORKSPACE_DIR};

/// 工作区名称长度上限（字符数；名称即文件名 stem，留足 Windows 路径段余量）。
pub const MAX_NAME_LEN: usize = 64;
/// 单个工作区可记录的项目数上限。
pub const MAX_PROJECTS: usize = 64;
/// 项目路径长度上限（与 feature files[] 的 MAX_TEXT_LEN 同级）。
const MAX_PATH_LEN: usize = 4096;
/// 选中节点 key 长度上限（与 layout/save 的 MAX_KEY_LEN 同值）。
const MAX_KEY_LEN: usize = 4096;
/// 图层枚举（与 graph 查询参数 `layers` 同一套；M2 新图层加入时在此扩列，属加字段）。
pub const WORKSPACE_LAYERS: &[&str] = &["feature", "code"];
/// 视图模式枚举（与前端工具条「徽章模式/工作模式」一致）。
pub const WORKSPACE_MODES: &[&str] = &["badge", "work"];
/// 选中项只允许画布上的节点 key（与 layout/save 的 NODE_KEY_PREFIXES 同口径；module: 不上画布）。
const WORKSPACE_KEY_PREFIXES: &[&str] = &["feature:", "file:", "dir:"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProject {
    /// 项目绝对路径（open 口径的归一路径；引擎不要求此刻仍存在——工作区允许引用暂时打不开的项目）。
    pub path: String,
    pub camera: Camera,
    pub layers: Vec<String>,
    pub mode: String,
    /// 该项目里被选中的节点 key（`feature:F1` / `file:<relpath>` / `dir:<relpath>`）；无选中不落该键。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    pub version: u32,
    pub name: String,
    pub projects: Vec<WorkspaceProject>,
    /// 保存时刻（RFC 3339，引擎在 workspace/save 落盘时盖章）。
    pub saved_at: String,
}

/// Windows 保留设备名（文件名 stem 不允许，大小写不敏感）。
const RESERVED_STEMS: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// 工作区名称校验：trim 后非空；≤ MAX_NAME_LEN 字符；不得是 `.`/`..`；不得含路径分隔符与
/// Windows 文件名保留字符（`< > : " / \ | ? *`）与控制字符；不得是保留设备名。
/// 返回 trim 后的规范名（调用方落盘前以它为准，保证「文件按 name 索引」的 name 与文件名一致）。
pub fn validate_workspace_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("工作区名称不能为空".into());
    }
    if name.chars().count() > MAX_NAME_LEN {
        return Err(format!("工作区名称超过 {MAX_NAME_LEN} 字符"));
    }
    if name == "." || name == ".." {
        return Err(format!("工作区名称不允许「{name}」"));
    }
    for ch in name.chars() {
        if ch.is_control() {
            return Err(format!("工作区名称含控制字符（U+{:04X}）", ch as u32));
        }
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            return Err(format!("工作区名称含文件名保留字符：{ch}"));
        }
    }
    let lower = name.to_lowercase();
    if RESERVED_STEMS.contains(&lower.as_str()) {
        return Err(format!("工作区名称是 Windows 保留设备名：{name}"));
    }
    Ok(name.to_string())
}

/// 项目路径校验：trim 后非空、绝对路径、无控制字符。不要求目录此刻存在（工作区允许引用
/// 暂时不可用的项目；恢复时打开失败的项目跳过并如实提示）。
pub fn validate_workspace_path(raw: &str) -> Result<String, String> {
    let p = raw.trim();
    if p.is_empty() {
        return Err("projects 条目缺少 path".into());
    }
    if p.len() > MAX_PATH_LEN {
        return Err(format!("projects 的 path 超过 {MAX_PATH_LEN} 字符"));
    }
    if p.chars().any(char::is_control) {
        return Err("projects 的 path 含控制字符".into());
    }
    if !Path::new(p).is_absolute() {
        return Err(format!("projects 的 path 必须是绝对路径：{p}"));
    }
    Ok(p.to_string())
}

fn check_camera(camera: &Camera) -> Result<(), String> {
    if !camera.x.is_finite() || !camera.y.is_finite() || !camera.z.is_finite() || camera.z <= 0.0 {
        return Err("camera 必须为有限数且 z > 0".into());
    }
    Ok(())
}

impl WorkspaceFile {
    /// 校验：version 正确；name 合法；每个项目 path/camera/layers/mode/selected 合法；
    /// projects ≤ MAX_PROJECTS；savedAt 非空。
    pub fn validate(&self) -> Result<(), String> {
        check_version(self.version)?;
        let name = validate_workspace_name(&self.name)?;
        if name != self.name {
            return Err("name 必须是 trim 后的规范形式".into());
        }
        if self.projects.len() > MAX_PROJECTS {
            return Err(format!("projects 超过 {MAX_PROJECTS} 个项目"));
        }
        for (i, p) in self.projects.iter().enumerate() {
            let label = |m: String| format!("projects[{}]：{}", i, m);
            validate_workspace_path(&p.path).map_err(label)?;
            check_camera(&p.camera).map_err(label)?;
            if p.layers.is_empty() {
                return Err(label("layers 不能为空".into()));
            }
            let mut seen = std::collections::BTreeSet::new();
            for l in &p.layers {
                if !WORKSPACE_LAYERS.contains(&l.as_str()) {
                    return Err(label(format!("layers 含非法取值：{l}（可选 {}）", WORKSPACE_LAYERS.join(","))));
                }
                if !seen.insert(l.as_str()) {
                    return Err(label(format!("layers 含重复项：{l}")));
                }
            }
            if !WORKSPACE_MODES.contains(&p.mode.as_str()) {
                return Err(label(format!("mode 非法：{}（可选 {}）", p.mode, WORKSPACE_MODES.join(","))));
            }
            if let Some(sel) = &p.selected {
                if sel.is_empty() || sel.len() > MAX_KEY_LEN {
                    return Err(label("selected 长度非法".into()));
                }
                if !WORKSPACE_KEY_PREFIXES.iter().any(|pre| sel.starts_with(pre)) {
                    return Err(label(format!("selected 必须以 {} 开头：{sel}", WORKSPACE_KEY_PREFIXES.join("/"))));
                }
            }
        }
        if self.saved_at.is_empty() || self.saved_at.len() > 64 {
            return Err("savedAt 必须是非空短文本".into());
        }
        Ok(())
    }
}

/// `.archmap/workspace/` 目录（root = 项目根）。
pub fn workspace_dir(root: &Path) -> PathBuf {
    root.join(super::ARCHMAP_DIR).join(WORKSPACE_DIR)
}

/// name → 协议文件路径（文件按 name 索引）。
pub fn workspace_path(root: &Path, name: &str) -> PathBuf {
    workspace_dir(root).join(format!("{name}.json"))
}

/// 读一个工作区文件：协议头校验 + 内容校验 + **name 与文件名 stem 一致**（索引不变式）。
pub fn load_workspace(path: &Path) -> Result<WorkspaceFile, ProtocolError> {
    let file: WorkspaceFile = load_json(path)?;
    file.validate().map_err(|m| super::invalid(path, m))?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| super::invalid(path, "文件名不是合法 UTF-8".into()))?;
    if stem != file.name {
        return Err(super::invalid(
            path,
            format!("name（{}）与文件名（{}）不一致：工作区文件按 name 索引", file.name, stem),
        ));
    }
    Ok(file)
}

/// 写一个工作区文件（显式写操作专用）：先校验再原子写（2 空格缩进 + 末尾换行的确定性字节）。
pub fn save_workspace(path: &Path, file: &WorkspaceFile) -> Result<(), ProtocolError> {
    file.validate().map_err(|m| super::invalid(path, m))?;
    save_json(path, file)
}

/// 目录列表项（name / 保存时刻 / 项目数），按 name 字典序。
#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceEntry {
    pub name: String,
    pub saved_at: String,
    pub projects: usize,
}

/// 列出目录下全部工作区（`*.json`，逐个完整加载校验；目录不存在视为空）。按 name 排序。
pub fn list_workspaces(dir: &Path) -> Result<Vec<WorkspaceEntry>, ProtocolError> {
    let mut out = Vec::new();
    for path in workspace_json_files(dir)? {
        let ws = load_workspace(&path)?;
        out.push(WorkspaceEntry { name: ws.name, saved_at: ws.saved_at, projects: ws.projects.len() });
    }
    out.sort_by(|a, b| match a.name.cmp(&b.name) {
        std::cmp::Ordering::Equal => a.saved_at.cmp(&b.saved_at),
        o => o,
    });
    Ok(out)
}

/// 按 name 找工作区文件：文件名 stem 精确相等优先，其次大小写折叠相等
/// （Windows 文件系统大小写不敏感，保存侧已保证同一折叠类只有一个文件；读取侧对齐口径）。
pub fn find_workspace(dir: &Path, name: &str) -> Result<Option<PathBuf>, ProtocolError> {
    let mut fallback: Option<PathBuf> = None;
    for path in workspace_json_files(dir)? {
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        if stem == name {
            return Ok(Some(path));
        }
        if fallback.is_none() && stem.to_lowercase() == name.to_lowercase() {
            fallback = Some(path);
        }
    }
    Ok(fallback)
}

/// 目录下全部 `*.json` 文件路径（目录不存在 = 空；非目录项跳过）。
fn workspace_json_files(dir: &Path) -> Result<Vec<PathBuf>, ProtocolError> {
    let read = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error(dir, e)),
    };
    let mut out = Vec::new();
    for entry in read {
        let entry = entry.map_err(|e| io_error(dir, e))?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") || !path.is_file() {
            continue;
        }
        out.push(path);
    }
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PROTOCOL_VERSION;

    fn sample(name: &str) -> WorkspaceFile {
        WorkspaceFile {
            version: PROTOCOL_VERSION,
            name: name.to_string(),
            projects: vec![
                WorkspaceProject {
                    path: "E:/demo/scout-demo".into(),
                    camera: Camera { x: -120.5, y: 40.0, z: 0.8 },
                    layers: vec!["feature".into(), "code".into()],
                    mode: "work".into(),
                    selected: Some("feature:F1".into()),
                },
                WorkspaceProject {
                    path: "E:/demo/plugins/hippo-demo".into(),
                    camera: Camera { x: 0.0, y: 0.0, z: 1.0 },
                    layers: vec!["feature".into()],
                    mode: "badge".into(),
                    selected: None,
                },
            ],
            saved_at: "2026-11-11T08:30:00Z".into(),
        }
    }

    const CANONICAL: &str = r#"{
  "version": 0,
  "name": "发布巡检",
  "projects": [
    {
      "path": "E:/demo/scout-demo",
      "camera": {
        "x": -120.5,
        "y": 40,
        "z": 0.8
      },
      "layers": [
        "feature",
        "code"
      ],
      "mode": "work",
      "selected": "feature:F1"
    },
    {
      "path": "E:/demo/plugins/hippo-demo",
      "camera": {
        "x": 0,
        "y": 0,
        "z": 1
      },
      "layers": [
        "feature"
      ],
      "mode": "badge"
    }
  ],
  "savedAt": "2026-11-11T08:30:00Z"
}
"#;

    #[test]
    fn canonical_file_round_trips_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("发布巡检.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_workspace(&path).unwrap();
        assert_eq!(loaded, sample("发布巡检"));
        assert_eq!(loaded.projects[0].camera, Camera { x: -120.5, y: 40.0, z: 0.8 });
        assert_eq!(loaded.projects[1].selected, None);
        // camelCase 键落盘：savedAt（不是 saved_at）；无 selected 的项目不落该键。
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"savedAt\""), "{text}");
        assert!(!text.contains("saved_at"), "{text}");
        save_workspace(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
    }

    #[test]
    fn rejects_version_and_name_stem_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.json");
        std::fs::write(&path, r#"{"version":1,"name":"a","projects":[],"savedAt":"t"}"#).unwrap();
        assert!(matches!(
            load_workspace(&path).unwrap_err(),
            ProtocolError::UnsupportedVersion { version: 1, .. }
        ));
        std::fs::write(&path, r#"{"name":"a","projects":[],"savedAt":"t"}"#).unwrap();
        assert!(load_workspace(&path).is_err(), "缺 version 必须拒读");
        std::fs::write(
            dir.path().join("other.json"),
            r#"{"version":0,"name":"a","projects":[],"savedAt":"t"}"#,
        )
        .unwrap();
        let err = load_workspace(&dir.path().join("other.json")).unwrap_err();
        assert!(err.to_string().contains("与文件名"), "{err}");
    }

    #[test]
    fn name_validation_rules() {
        assert_eq!(validate_workspace_name(" 发布巡检 ").unwrap(), "发布巡检");
        assert_eq!(validate_workspace_name("demo v2").unwrap(), "demo v2");
        for bad in [
            "", "   ", ".", "..", "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b",
            "con", "NUL", "com1", "Lpt2",
        ] {
            assert!(validate_workspace_name(bad).is_err(), "应拒绝：{bad}");
        }
        assert!(validate_workspace_name(&"长".repeat(MAX_NAME_LEN + 1)).is_err());
        assert!(validate_workspace_name(&"长".repeat(MAX_NAME_LEN)).is_ok());
    }

    #[test]
    fn path_camera_layers_mode_selected_validation() {
        let mut ws = sample("ok");
        ws.projects[0].path = "relative/path".into();
        assert!(ws.validate().unwrap_err().contains("绝对路径"));
        ws = sample("ok");
        ws.projects[0].camera.z = 0.0;
        assert!(ws.validate().unwrap_err().contains("z > 0"));
        ws = sample("ok");
        ws.projects[0].layers = vec!["feature".into(), "task".into()];
        assert!(ws.validate().unwrap_err().contains("layers"));
        ws = sample("ok");
        ws.projects[0].layers.clear();
        assert!(ws.validate().unwrap_err().contains("layers 不能为空"));
        ws = sample("ok");
        ws.projects[0].mode = "focus".into();
        assert!(ws.validate().unwrap_err().contains("mode"));
        ws = sample("ok");
        ws.projects[0].selected = Some("module:react".into());
        assert!(ws.validate().unwrap_err().contains("selected"));
        ws = sample("ok");
        ws.projects = vec![ws.projects[0].clone(); MAX_PROJECTS + 1];
        assert!(ws.validate().unwrap_err().contains("超过"));
        assert!(sample("ok").validate().is_ok());
    }

    #[test]
    fn list_sorted_and_find_case_insensitive() {
        let root = tempfile::tempdir().unwrap();
        // 目录不存在 → 空列表、find None（只读项目没有 .archmap/ 时的常态）。
        assert!(list_workspaces(&workspace_dir(root.path())).unwrap().is_empty());
        assert!(find_workspace(&workspace_dir(root.path()), "x").unwrap().is_none());
        // 协议层 save 不建父目录（写仓纪律：目录由端点层 create_dir_all）——测试同构先建。
        fs::create_dir_all(workspace_dir(root.path())).unwrap();
        for name in ["beta", "alpha", "Alpha2"] {
            save_workspace(&workspace_path(root.path(), name), &sample(name)).unwrap();
        }
        // 非 .json 文件不进列表（工作目录只收 name 索引文件）。
        std::fs::write(workspace_dir(root.path()).join("notes.txt"), "x").unwrap();
        let list = list_workspaces(&workspace_dir(root.path())).unwrap();
        // 按 name 字节序：大写 'A'(0x41) 排在小写 'a'(0x61) 之前。
        assert_eq!(
            list.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            ["Alpha2", "alpha", "beta"]
        );
        assert_eq!(list[0].projects, 2);
        assert_eq!(list[0].saved_at, "2026-11-11T08:30:00Z");
        assert_eq!(
            find_workspace(&workspace_dir(root.path()), "ALPHA").unwrap().unwrap(),
            workspace_path(root.path(), "alpha")
        );
        assert!(find_workspace(&workspace_dir(root.path()), "gamma").unwrap().is_none());
    }
}
