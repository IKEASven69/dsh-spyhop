//! layout.json —— 布局覆盖层（PLAN §4.3）：人拖出来的坐标，唯一布局事实源。
//! 节点 key 约定：`feature:<id>` / `file:<relpath>` / `dir:<relpath>`。

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize, Serializer};

use super::{check_version, invalid, load_json, save_json, ProtocolError};
use crate::PROTOCOL_VERSION;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutFile {
    pub version: u32,
    #[serde(default)]
    pub positions: BTreeMap<String, Pos>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<Camera>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pos {
    #[serde(serialize_with = "ser_num")]
    pub x: f64,
    #[serde(serialize_with = "ser_num")]
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Camera {
    #[serde(serialize_with = "ser_num")]
    pub x: f64,
    #[serde(serialize_with = "ser_num")]
    pub y: f64,
    #[serde(serialize_with = "ser_num")]
    pub z: f64,
}

impl Default for LayoutFile {
    fn default() -> Self {
        Self {
            version: PROTOCOL_VERSION,
            positions: BTreeMap::new(),
            camera: Some(Camera { x: 0.0, y: 0.0, z: 1.0 }),
        }
    }
}

/// 整数值坐标写成整数（`296` 而不是 `296.0`），保持人写文件的样子与 git diff 干净。
fn ser_num<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    const MAX_SAFE: f64 = 9_007_199_254_740_992.0; // 2^53
    if v.is_finite() && v.fract() == 0.0 && v.abs() < MAX_SAFE {
        s.serialize_i64(*v as i64)
    } else {
        s.serialize_f64(*v)
    }
}

impl LayoutFile {
    /// 校验：version 正确；坐标与相机为有限数；相机缩放 > 0。
    pub fn validate(&self) -> Result<(), String> {
        check_version(self.version)?;
        for (key, p) in &self.positions {
            if !p.x.is_finite() || !p.y.is_finite() {
                return Err(format!("节点 {key} 的坐标不是有限数"));
            }
        }
        if let Some(c) = &self.camera {
            if !c.x.is_finite() || !c.y.is_finite() || !c.z.is_finite() || c.z <= 0.0 {
                return Err("camera 必须为有限数且 z > 0".into());
            }
        }
        Ok(())
    }
}

pub fn load_layout(path: &Path) -> Result<LayoutFile, ProtocolError> {
    let file: LayoutFile = load_json(path)?;
    file.validate().map_err(|m| invalid(path, m))?;
    Ok(file)
}

pub fn save_layout(path: &Path, file: &LayoutFile) -> Result<(), ProtocolError> {
    file.validate().map_err(|m| invalid(path, m))?;
    save_json(path, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL: &str = r#"{
  "version": 0,
  "positions": {
    "dir:lib": {
      "x": 240,
      "y": 420
    },
    "feature:F1": {
      "x": 296,
      "y": 170
    },
    "file:lib/state.mjs": {
      "x": -12.5,
      "y": 300.25
    }
  },
  "camera": {
    "x": 0,
    "y": 0,
    "z": 1
  }
}
"#;

    #[test]
    fn canonical_file_round_trips_byte_exact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout.json");
        std::fs::write(&path, CANONICAL).unwrap();
        let loaded = load_layout(&path).unwrap();
        assert_eq!(loaded.positions["feature:F1"], Pos { x: 296.0, y: 170.0 });
        assert_eq!(loaded.positions["file:lib/state.mjs"], Pos { x: -12.5, y: 300.25 });
        save_layout(&path, &loaded).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), CANONICAL);
    }

    #[test]
    fn default_has_unit_camera_and_camera_is_optional() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout.json");
        save_layout(&path, &LayoutFile::default()).unwrap();
        let back = load_layout(&path).unwrap();
        assert_eq!(back.camera, Some(Camera { x: 0.0, y: 0.0, z: 1.0 }));
        std::fs::write(&path, r#"{"version":0,"positions":{"feature:F1":{"x":1,"y":2}}}"#).unwrap();
        let no_cam = load_layout(&path).unwrap();
        assert_eq!(no_cam.camera, None);
        save_layout(&path, &no_cam).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("camera"));
    }

    #[test]
    fn rejects_non_finite_or_bad_camera() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout.json");
        let mut bad = LayoutFile::default();
        bad.positions.insert("feature:F1".into(), Pos { x: f64::NAN, y: 0.0 });
        assert!(save_layout(&path, &bad).is_err());
        let mut bad_cam = LayoutFile::default();
        bad_cam.camera = Some(Camera { x: 0.0, y: 0.0, z: 0.0 });
        assert!(save_layout(&path, &bad_cam).is_err());
        assert!(!path.exists());
        std::fs::write(&path, r#"{"version":0,"camera":{"x":0,"y":0,"z":-1}}"#).unwrap();
        assert!(load_layout(&path).is_err());
    }
}
