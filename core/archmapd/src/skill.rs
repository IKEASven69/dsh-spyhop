//! skill（/spyhop 使用说明）安装面（0.2.0 P9，需求 F11）。
//!
//! 把仓库 `skill/` 目录的自有文件（SKILL.md / spyhop.py / README.md）在编译期嵌入内核，
//! 按固定四目标安装到用户主目录下各家工具的技能目录：`~/.claude`、`~/.zcode`、`~/.dsh`、
//! `~/.agents`（各家约定的标准位，目标 id 枚举固定，调用方不能指定任意路径）。
//!
//! 状态判定三件：工具目录（父目录）不存在 = 指引态（不静默建工具目录）；技能目录缺
//! SKILL.md = 未装；指纹一致 = 已装（版本一致）；不一致 = 可更新。指纹是 FNV-1a-64 对
//! 三件文件名+内容的摘要——「版本」指内容指纹，不引入版本号字段。
//!
//! 写盘只落 `skill_home` 之下（缺省 `%USERPROFILE%`，`ARCHMAP_SKILL_HOME` 测试隔离），
//! 与项目写白名单（`ARCHMAP_WRITE_ALLOWLIST`）正交：名单管项目仓写入，这里不写项目。
//!
//! 内容以编译期嵌入为准（`include_str!`）：仓库 skill/ 改动须重建内核才会反映到安装内容，
//! 安装面不读仓库磁盘。
//!
//! 内置技能包清单（`PACKAGES`，2026-11-28 拍板「skill 面板=管理+内置精选」）：**首版只内置
//! 自有的 `/spyhop` 一个**，不打包第三方包——第三方包要等实施时逐个核对过许可才入表，避免
//! 许可风险进首发。每个内置包必须带许可名；`GET /api/skill/status` 的 `packages[]` 把清单
//! （含内容指纹=面板显示的「版本标识」）原样透给界面。
//!
//! 标准位口径：第四个目标 `agents` 落 `~/.agents/skills/spyhop`（**复数**）——跨工具通用的
//! 技能目录约定（agentskills.io 实现者指南列为 "cross-client interoperability" 位）；`.agent`
//! 单数写法出自 OpenSpec #689 的标题，该提案结案时采用的是复数。

use std::path::Path;

/// 嵌入的使用说明三件（与仓库 `skill/` 同源；安装面唯一内容源）。
pub const SKILL_FILES: &[(&str, &str)] = &[
    ("SKILL.md", include_str!("../../../skill/SKILL.md")),
    ("spyhop.py", include_str!("../../../skill/spyhop.py")),
    ("README.md", include_str!("../../../skill/README.md")),
];

/// 内置技能包（精选清单）的一条。
pub struct SkillPackage {
    /// 包 id（= 安装目录名 = SKILL.md 头部的 name）。
    pub id: &'static str,
    /// 用户面名字（斜杠命令），如 `/spyhop`。
    pub name: &'static str,
    /// 来源：`self` = 鲸瞰工作台自带；`third_party` 预留给核对过许可的第三方包。
    pub origin: &'static str,
    /// 许可（SPDX 名）。每个内置包必须带——与仓库 LICENSE 的一致性由单测钉住。
    pub license: &'static str,
    /// 包内容（文件名, 内容），编译期嵌入。
    pub files: &'static [(&'static str, &'static str)],
}

impl SkillPackage {
    /// 包内容指纹（面板显示的「版本标识」基准）。
    pub fn fingerprint(&self) -> u64 {
        let files: Vec<(&str, &[u8])> = self.files.iter().map(|(n, c)| (*n, c.as_bytes())).collect();
        fingerprint_of(&files)
    }
}

/// 内置技能包清单（精选）。当前恰一条：自有的 `/spyhop`。
/// 安装/状态路径装的就是这一条（内容同一份 `SKILL_FILES`）；清单再加条目时，
/// `builtin_packages_is_exactly_own_spyhop` 会提醒把安装路径一并教会上多包。
pub const PACKAGES: &[SkillPackage] = &[SkillPackage {
    id: "spyhop",
    name: "/spyhop",
    origin: "self",
    license: "Apache-2.0",
    files: SKILL_FILES,
}];

/// 「内置包清单」条目（`GET /api/skill/status` 的 `packages[]` 成员）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageStatus {
    pub id: String,
    pub name: String,
    pub origin: String,
    pub license: String,
    /// 内容指纹（16 位十六进制）。
    pub fingerprint: String,
    pub files: Vec<String>,
}

/// 内置包清单全表（固定顺序，按 PACKAGES）。
pub fn packages_all() -> Vec<PackageStatus> {
    PACKAGES
        .iter()
        .map(|p| PackageStatus {
            id: p.id.to_string(),
            name: p.name.to_string(),
            origin: p.origin.to_string(),
            license: p.license.to_string(),
            fingerprint: format!("{:016x}", p.fingerprint()),
            files: p.files.iter().map(|(n, _)| n.to_string()).collect(),
        })
        .collect()
}

/// 固定安装目标：id → 工具目录名（相对 skill_home）。只加不改名。
pub struct SkillTarget {
    pub id: &'static str,
    /// 工具目录（skill_home 之下），如 `.claude`。
    pub tool_dir: &'static str,
}

pub const TARGETS: &[SkillTarget] = &[
    SkillTarget { id: "claude", tool_dir: ".claude" },
    SkillTarget { id: "zcode", tool_dir: ".zcode" },
    SkillTarget { id: "dsh", tool_dir: ".dsh" },
    SkillTarget { id: "agents", tool_dir: ".agents" },
];

/// 单目标的安装状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillState {
    /// 工具目录不存在——指引态，安装不静默建工具目录。
    NoParent,
    /// 技能目录不存在（SKILL.md 缺席）。
    NotInstalled,
    /// 已装且内容指纹与本体内嵌一致。
    Installed,
    /// 已装但内容与本体内嵌不一致（旧版或被改动）。
    Outdated,
}

impl SkillState {
    pub fn as_str(self) -> &'static str {
        match self {
            SkillState::NoParent => "no_parent",
            SkillState::NotInstalled => "not_installed",
            SkillState::Installed => "installed",
            SkillState::Outdated => "outdated",
        }
    }
}

/// 一个目标的现状（API 响应条目）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TargetStatus {
    pub id: String,
    pub tool_dir: String,
    /// 工具目录绝对路径（父目录）。
    pub parent: String,
    /// 技能安装目录绝对路径（`<工具目录>/skills/spyhop`）。
    pub path: String,
    pub state: SkillState,
    /// 已装内容指纹（16 位十六进制）；未装/指引态为 None。
    pub fingerprint: Option<String>,
    /// 安装目录里已存在的同名文件数（安装会覆盖它们；目录不存在为 0；无关文件不计）。
    /// 界面据此在「未装但位置上已有同名文件」时也先确认——写入前不静默盖掉任何东西。
    pub existing: usize,
}

/// FNV-1a 64 位摘要的延续步进。
fn fnv1a64(bytes: &[u8], h: &mut u64) {
    for b in bytes {
        *h ^= *b as u64;
        *h = h.wrapping_mul(0x100000001b3);
    }
}

/// 对「（文件名，内容）」序列求指纹——文件名与内容都参与，换名或换内容都变。
pub fn fingerprint_of(files: &[(&str, &[u8])]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for (name, content) in files {
        fnv1a64(name.as_bytes(), &mut h);
        fnv1a64(&[0xff], &mut h); // 分隔符，防拼接歧义
        fnv1a64(content, &mut h);
        fnv1a64(&[0xff], &mut h);
    }
    h
}

/// 本体内嵌内容的指纹（安装内容的「版本」基准）。
pub fn embedded_fingerprint() -> u64 {
    let files: Vec<(&str, &[u8])> = SKILL_FILES.iter().map(|(n, c)| (*n, c.as_bytes())).collect();
    fingerprint_of(&files)
}

/// 已装目录的指纹：三件都在才算有指纹；缺任何一件返回 None（内容不完整 → 可更新）。
fn installed_fingerprint(dest: &Path) -> Option<u64> {
    let mut files: Vec<(&str, &[u8])> = Vec::new();
    let mut owned: Vec<Vec<u8>> = Vec::new();
    for (name, _) in SKILL_FILES {
        let bytes = std::fs::read(dest.join(name)).ok()?;
        owned.push(bytes);
    }
    for ((name, _), bytes) in SKILL_FILES.iter().zip(owned.iter()) {
        files.push((name, bytes.as_slice()));
    }
    Some(fingerprint_of(&files))
}

/// 单目标现状。`skill_home` 为解析后的安装基准目录。
fn status_of(skill_home: &Path, target: &SkillTarget) -> TargetStatus {
    let parent = skill_home.join(target.tool_dir);
    let dest = parent.join("skills").join("spyhop");
    let (state, fingerprint) = if !parent.is_dir() {
        (SkillState::NoParent, None)
    } else if !dest.join("SKILL.md").is_file() {
        (SkillState::NotInstalled, None)
    } else {
        match installed_fingerprint(&dest) {
            Some(fp) if fp == embedded_fingerprint() => (SkillState::Installed, Some(fp)),
            other => (SkillState::Outdated, other),
        }
    };
    let existing = SKILL_FILES
        .iter()
        .filter(|(name, _)| dest.join(name).is_file())
        .count();
    TargetStatus {
        id: target.id.to_string(),
        tool_dir: target.tool_dir.to_string(),
        parent: parent.display().to_string(),
        path: dest.display().to_string(),
        state,
        fingerprint: fingerprint.map(|fp| format!("{fp:016x}")),
        existing,
    }
}

/// 四目标现状全表（固定顺序，按 TARGETS）。
pub fn status_all(skill_home: &Path) -> Vec<TargetStatus> {
    TARGETS.iter().map(|t| status_of(skill_home, t)).collect()
}

/// 安装失败原因。
#[derive(Debug, PartialEq, Eq)]
pub enum InstallError {
    /// 目标 id 不在枚举里。
    UnknownTarget(String),
    /// 工具目录不存在——不静默建工具目录，给指引。
    NoParent { id: String, parent: String },
    /// 文件系统写入失败。
    Io(String),
}

impl InstallError {
    /// 错误码（契约错误码表）。
    pub fn code(&self) -> &'static str {
        match self {
            InstallError::UnknownTarget(_) => "bad_param",
            InstallError::NoParent { .. } => "skill_parent_missing",
            InstallError::Io(_) => "internal",
        }
    }
}

/// 安装（或覆盖安装）到指定目标：建 `skills/spyhop/` 目录、三件文件原样落盘。
/// 覆盖确认是界面层的事（写入本身幂等）；工具目录不存在时报错不建。
pub fn install(skill_home: &Path, target_id: &str) -> Result<TargetStatus, InstallError> {
    let target = TARGETS
        .iter()
        .find(|t| t.id == target_id)
        .ok_or_else(|| InstallError::UnknownTarget(target_id.to_string()))?;
    let parent = skill_home.join(target.tool_dir);
    if !parent.is_dir() {
        return Err(InstallError::NoParent {
            id: target.id.to_string(),
            parent: parent.display().to_string(),
        });
    }
    let dest = parent.join("skills").join("spyhop");
    std::fs::create_dir_all(&dest)
        .map_err(|e| InstallError::Io(format!("无法创建 {}：{e}", dest.display())))?;
    for (name, content) in SKILL_FILES {
        std::fs::write(dest.join(name), content)
            .map_err(|e| InstallError::Io(format!("无法写入 {name}：{e}")))?;
    }
    Ok(status_of(skill_home, target))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fp_hex() -> String {
        format!("{:016x}", embedded_fingerprint())
    }

    #[test]
    fn fingerprint_is_deterministic_and_content_sensitive() {
        let a = fingerprint_of(&[("SKILL.md", b"x")]);
        let b = fingerprint_of(&[("SKILL.md", b"x")]);
        assert_eq!(a, b, "同内容同指纹");
        assert_ne!(a, fingerprint_of(&[("SKILL.md", b"y")]), "换内容指纹变");
        assert_ne!(a, fingerprint_of(&[("README.md", b"x")]), "换文件名指纹变");
        assert_ne!(a, fingerprint_of(&[("SKILL.md", b"x"), ("README.md", b"y")]), "增文件指纹变");
        // 拼接歧义防护：分隔符让 ("a","bc") 与 ("ab","c") 不同。
        assert_ne!(
            fingerprint_of(&[("a", b"bc")]),
            fingerprint_of(&[("ab", b"c")]),
            "文件名/内容边界不混淆"
        );
    }

    #[test]
    fn embedded_matches_repo_skill_bytes() {
        // 嵌入内容与仓库 skill/ 逐字节一致（安装面唯一内容源的自证）。
        for (name, content) in SKILL_FILES {
            let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
                .join("skill")
                .join(name);
            let disk = std::fs::read_to_string(&repo)
                .unwrap_or_else(|e| panic!("读仓库 {} 失败：{e}", repo.display()));
            assert_eq!(*content, disk.as_str(), "嵌入与仓库 {name} 不一致（重建内核？）");
        }
    }

    #[test]
    fn status_walks_all_four_states() {
        let home = tempfile::tempdir().unwrap();
        let skill_home = home.path();
        // 父目录全缺 → 四目标全是指引态。
        let all = status_all(skill_home);
        assert_eq!(all.len(), 4);
        assert!(all.iter().all(|s| s.state == SkillState::NoParent));
        assert!(all.iter().all(|s| s.fingerprint.is_none()));

        // 建 .claude → 未装。
        std::fs::create_dir_all(skill_home.join(".claude")).unwrap();
        let s = status_of(skill_home, &TARGETS[0]);
        assert_eq!(s.state, SkillState::NotInstalled, "{s:?}");
        assert_eq!(s.fingerprint, None);
        assert!(s.path.ends_with(r"skills\spyhop") || s.path.ends_with("skills/spyhop"));

        // 装 → 已装（版本一致），指纹 = 嵌入指纹。
        let after = install(skill_home, "claude").unwrap();
        assert_eq!(after.state, SkillState::Installed, "{after:?}");
        assert_eq!(after.fingerprint.as_deref(), Some(fp_hex().as_str()));

        // 改一个字 → 可更新；重装 → 回到已装。
        let dest = skill_home.join(".claude").join("skills").join("spyhop");
        std::fs::write(dest.join("SKILL.md"), "# 被改过的说明\n").unwrap();
        let s2 = status_of(skill_home, &TARGETS[0]);
        assert_eq!(s2.state, SkillState::Outdated, "{s2:?}");
        let again = install(skill_home, "claude").unwrap();
        assert_eq!(again.state, SkillState::Installed, "{again:?}");
    }

    #[test]
    fn install_writes_all_three_files_byte_exact() {
        let home = tempfile::tempdir().unwrap();
        let skill_home = home.path();
        std::fs::create_dir_all(skill_home.join(".agents")).unwrap();
        let st = install(skill_home, "agents").unwrap();
        assert_eq!(st.state, SkillState::Installed);
        let dest = skill_home.join(".agents").join("skills").join("spyhop");
        for (name, content) in SKILL_FILES {
            let disk = std::fs::read_to_string(dest.join(name)).unwrap();
            assert_eq!(disk.as_str(), *content, "{name} 落盘内容与嵌入不一致");
        }
        // 幂等：再装一遍内容不变、状态照旧。
        let again = install(skill_home, "agents").unwrap();
        assert_eq!(again.state, SkillState::Installed);
    }

    #[test]
    fn install_refuses_missing_parent_and_unknown_target() {
        let home = tempfile::tempdir().unwrap();
        let skill_home = home.path();
        // 工具目录不存在 → 指引态错误，且零写入（连 skills/ 也不建）。
        let err = install(skill_home, "zcode").unwrap_err();
        match &err {
            InstallError::NoParent { id, parent } => {
                assert_eq!(id, "zcode");
                assert!(parent.ends_with(".zcode"), "{parent}");
            }
            other => panic!("应为 NoParent，实得 {other:?}"),
        }
        assert_eq!(err.code(), "skill_parent_missing");
        assert!(!skill_home.join(".zcode").exists(), "不得静默建工具目录");

        // 未知目标 → bad_param。
        let err = install(skill_home, "vim").unwrap_err();
        assert_eq!(err.code(), "bad_param");
        assert!(matches!(err, InstallError::UnknownTarget(_)));
    }

    /// 内置技能包清单：首版恰一条、自有的 /spyhop、带许可；清单内容与安装面同一份
    /// （加第二个包时本测试会提醒把安装路径一并教会上多包）。
    #[test]
    fn builtin_packages_is_exactly_own_spyhop() {
        assert_eq!(PACKAGES.len(), 1, "首版只内置自有 /spyhop 一个（拍板：不打包第三方包）");
        let p = &PACKAGES[0];
        assert_eq!((p.id, p.name, p.origin, p.license), ("spyhop", "/spyhop", "self", "Apache-2.0"));
        // 清单条目的内容 = 安装面装的 SKILL_FILES：指纹、文件数、逐件内容都同一份。
        assert_eq!(p.fingerprint(), embedded_fingerprint(), "清单与安装面必须是同一份内容");
        assert_eq!(p.files.len(), SKILL_FILES.len());
        for ((n1, c1), (n2, c2)) in p.files.iter().zip(SKILL_FILES.iter()) {
            assert_eq!((n1, c1), (n2, c2));
        }
        let all = packages_all();
        assert_eq!(all.len(), 1);
        assert_eq!(
            all[0],
            PackageStatus {
                id: "spyhop".into(),
                name: "/spyhop".into(),
                origin: "self".into(),
                license: "Apache-2.0".into(),
                fingerprint: fp_hex(),
                files: vec!["SKILL.md".into(), "spyhop.py".into(), "README.md".into()],
            }
        );
        // 包 id = SKILL.md 头部 name（Agent Skills 规范：name 必须等于所在目录名，安装目录名即包 id）。
        let skill_md = SKILL_FILES[0].1;
        assert!(skill_md.starts_with("---\nname: spyhop\n"), "SKILL.md 头部 name 应为 spyhop");
        // 许可名与仓库 LICENSE 对得上（Apache License 2.0 文件头）：换许可须同步改这里。
        let lic = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("LICENSE"),
        )
        .unwrap();
        assert!(
            lic.contains("Apache License") && lic.contains("Version 2.0, January 2004"),
            "仓库 LICENSE 不是 Apache-2.0 文件头——内置包许可名须同步"
        );
    }

    /// existing（安装目录里已有的同名文件数）：fresh 0；位置上有残留（缺 SKILL.md）如实报数、
    /// 状态仍是未装；无关文件不计；装完三件齐为 3 且残留被原样内容覆盖、无关文件不动。
    #[test]
    fn existing_counts_same_named_files_left_in_dest() {
        let home = tempfile::tempdir().unwrap();
        let skill_home = home.path();
        // 无工具目录 → 0。
        assert_eq!(status_of(skill_home, &TARGETS[0]).existing, 0);
        std::fs::create_dir_all(skill_home.join(".claude")).unwrap();
        // 工具目录在、没装过 → 0。
        let fresh = status_of(skill_home, &TARGETS[0]);
        assert_eq!((fresh.state, fresh.existing), (SkillState::NotInstalled, 0));

        // 位置上留两个同名残留（缺 SKILL.md）+ 一个无关文件。
        let dest = skill_home.join(".claude").join("skills").join("spyhop");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("README.md"), "残留").unwrap();
        std::fs::write(dest.join("spyhop.py"), "# 残留\n").unwrap();
        std::fs::write(dest.join("notes.txt"), "无关").unwrap();
        let s = status_of(skill_home, &TARGETS[0]);
        assert_eq!((s.state, s.existing), (SkillState::NotInstalled, 2), "{s:?}");
        assert_eq!(s.fingerprint, None, "未装不报指纹");

        // 装完：已装、三件齐 existing=3；残留两个同名文件被原样内容覆盖，无关文件不动。
        let after = install(skill_home, "claude").unwrap();
        assert_eq!((after.state, after.existing), (SkillState::Installed, 3), "{after:?}");
        assert_eq!(std::fs::read_to_string(dest.join("README.md")).unwrap(), SKILL_FILES[2].1);
        assert_eq!(std::fs::read_to_string(dest.join("spyhop.py")).unwrap(), SKILL_FILES[1].1);
        assert_eq!(std::fs::read_to_string(dest.join("notes.txt")).unwrap(), "无关", "无关文件不动");
    }
}
