//! 文档库只读索引（PLAN §4.9 + D12-4）：sources.json `libs.docs` 绑定目录里的既有 md，
//! 加「原型」类 html 登记（M3 R6c，D30-2——只登记不解析）。
//!
//! 只读纪律：本模块对绑定目录**零写入**（不回写、不移动、不改 mtime——mtime 只经
//! `metadata()` 读取）；`libs.docs` 绑定缺失时不扫描（未绑定 → 空索引）。
//! frontmatter 认 `title/type/status/mounts`，缺字段按文件名与目录推断（原型 :2329 口径）：
//! `title` 缺 → 文件名 stem；`type` 缺 → 绑定目录下第一级子目录名（无子目录 → 未标）；
//! `status` 缺 → 生效（原型 docStatus 同款）；`mounts` 缺 → 空（全局，不挂功能）。
//! 单文件损坏不进索引、不断链（绑定目录是外部内容，跳过并在列表端点计数）；
//! 阅读端点（读单文件）损坏则显式报错——用户正打开这一篇。
//! 原型识别（D30-2 定稿口径）：绑定目录内扩展名 `.html`/`.htm` 且文件名含 `proto`
//! （各自大小写不敏感）的文件只读识别为类型「原型」——**不读内容不解析**（规避任意
//! html 执行面；字节内容与本索引无关，二进制/损坏 html 照样登记），字段全部推断：
//! `title` = 去扩展名文件名、`status` = 生效缺省、`mounts` = 空、`inferred` = true。

use std::fs;
use std::path::Path;

use serde::Serialize;

use super::md::MdDoc;
use super::sources::{load_sources, validate_relative, SourcesFile};
use super::{io_error, ProtocolError, ARCHMAP_DIR, SOURCES_FILE};

/// 绑定目录下的 md 文件条目（索引视图）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocEntry {
    /// 相对项目根的 POSIX 路径（与画布 `file:<relpath>` 节点 key 的内容段同口径，⌖ 联动直接可用）。
    pub path: String,
    /// 相对绑定目录的父目录全路径（多级保持完整如 `guide/ops`；`""` = 绑定目录根部）。
    pub dir: String,
    pub title: String,
    #[serde(rename = "type")]
    pub doc_type: String,
    pub status: String,
    /// 挂载的功能 id（frontmatter `mounts`）。
    pub mounts: Vec<String>,
    /// 文件修改时刻（Unix 秒；前端「按更新时间」排序用）。
    pub mtime: u64,
    /// `type`/`status` 等字段是否为推断值（缺 frontmatter 字段时 true）。
    pub inferred: bool,
}

/// 单篇文档（阅读视图：索引字段 + 正文原文）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocDetail {
    pub path: String,
    pub title: String,
    #[serde(rename = "type")]
    pub doc_type: String,
    pub status: String,
    pub mounts: Vec<String>,
    pub body: String,
}

/// `status` 缺省（原型 docStatus：`d.status || '生效'`）。
pub const STATUS_DEFAULT: &str = "生效";
/// `type` 无子目录可推断时的占位。
pub const TYPE_UNTAGGED: &str = "未标";
/// 文档库「原型」类型名（M3 R6c，D30-2）：绑定目录内 `.html`/`.htm` 且文件名含 `proto`
/// 的文件只读登记为这个类型；html 内容不读不解析（前端阅读面=文件信息+外部打开指引）。
pub const PROTO_DOC_TYPE: &str = "原型";
/// 协议缺省绑定（sources.json 骨架初值 / 缺失兜底口径，`SourcesFile::default` 的 libs.docs）。
/// 收件箱失联判定用它区分「骨架默认值」与「用户显式改绑」——缺省绑定不算失联。
pub const DEFAULT_DOCS_BIND: &str = "docs/";

/// 读项目的文档库绑定目录（sources.json 的 `libs.docs`）。sources.json 缺失按协议缺省
/// 绑定（`docs/`，与 open 的「缺失按缺省值」同口径）；返回 None = 项目显式未绑定 docs。
pub fn docs_bind_dir(root: &Path) -> Result<Option<String>, ProtocolError> {
    let path = root.join(ARCHMAP_DIR).join(SOURCES_FILE);
    let file: SourcesFile = match load_sources(&path) {
        Ok(s) => s,
        Err(e) if e.is_not_found() => SourcesFile::default(),
        Err(e) => return Err(e),
    };
    Ok(file.libs.get("docs").cloned())
}

/// 原型识别口径（D30-2）：扩展名 `.html`/`.htm` 且文件名含 `proto`（各自大小写不敏感）。
/// 只看文件名——内容不读不解析（任意 html 不进执行面，二进制/损坏照样登记）。
fn is_proto_html(name: &str) -> bool {
    let lower = name.to_lowercase();
    (lower.ends_with(".html") || lower.ends_with(".htm")) && lower.contains("proto")
}

/// 递归收集目录下的全部 `.md` 文件与原型 html（相对 `base` 的 POSIX 路径），按路径字典序。
/// 跳过符号链接（不跟随出绑定目录）与隐藏目录（`.` 开头）。
fn collect_md(base: &Path, dir: &Path, out: &mut Vec<String>, protos: &mut Vec<String>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let p = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if name.starts_with('.') {
                continue;
            }
            collect_md(base, &p, out, protos)?;
        } else if p.extension().is_some_and(|x| x == "md") {
            let rel = rel_posix(base, &p);
            out.push(rel);
        } else if is_proto_html(&name) {
            let rel = rel_posix(base, &p);
            protos.push(rel);
        }
    }
    Ok(())
}

fn rel_posix(base: &Path, p: &Path) -> String {
    p.strip_prefix(base)
        .unwrap_or(p)
        .to_string_lossy()
        .replace('\\', "/")
}

fn mtime_secs(p: &Path) -> u64 {
    p.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn stem_of(rel: &str) -> String {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.strip_suffix(".md").unwrap_or(name).to_string()
}

/// 单篇 md → 索引字段（含缺字段推断；`inferred` = 是否有字段靠推断得出）。
fn entry_from_doc(rel: &str, bind: &str, doc: &MdDoc, mtime: u64) -> DocEntry {
    let rest = rel.strip_prefix(bind).unwrap_or(rel);
    // dir = 相对绑定目录的父目录全路径（多级保持完整，如 `guide/ops`；根部文档 = ""）。
    // type 推断只看第一级子目录（缺 frontmatter `type` 时的兜底口径）。
    let (dir, first_seg) = match rest.rsplit_once('/') {
        Some((parents, _file)) => (Some(parents), Some(rest.split('/').next().unwrap_or(rest))),
        None => (None, None),
    };
    let (title, t1, status, mounts) = (doc.title(), doc.get_str("type"), doc.get_str("status"), doc.get_list("mounts"));
    let doc_type = t1.clone().unwrap_or_else(|| {
        first_seg.map(str::to_string).unwrap_or_else(|| TYPE_UNTAGGED.to_string())
    });
    let inferred =
        title.is_none() || t1.is_none() || status.is_none() || mounts.is_none();
    DocEntry {
        path: rel.to_string(),
        dir: dir.unwrap_or("").to_string(),
        title: title.unwrap_or_else(|| stem_of(rel)),
        inferred,
        doc_type,
        status: status.unwrap_or_else(|| STATUS_DEFAULT.to_string()),
        mounts: mounts.unwrap_or_default(),
        mtime,
    }
}

/// 原型 html → 索引条目（不读内容：字段全部按 D30-2 口径推断登记）。
fn proto_entry(full: &str, bind: &str, mtime: u64) -> DocEntry {
    let rest = full.strip_prefix(bind).unwrap_or(full);
    let dir = match rest.rsplit_once('/') {
        Some((parents, _)) => parents.to_string(),
        None => String::new(),
    };
    let name = rest.rsplit('/').next().unwrap_or(rest);
    let stem = name.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or_else(|| name.to_string());
    DocEntry {
        path: full.to_string(),
        dir,
        title: stem,
        inferred: true,
        doc_type: PROTO_DOC_TYPE.to_string(),
        status: STATUS_DEFAULT.to_string(),
        mounts: Vec::new(),
        mtime,
    }
}

/// 扫描绑定目录建索引：按路径字典序（md 与原型 html 混排同一字典序）。绑定缺失 /
/// 目录不存在 → 空（total 0）。返回（条目，损坏跳过数——只有 md 会损坏跳过，
/// 原型 html 不读内容，永不计入 skipped）。
pub fn scan_docs(root: &Path) -> Result<(Vec<DocEntry>, usize), ProtocolError> {
    let Some(bind) = docs_bind_dir(root)? else {
        return Ok((Vec::new(), 0));
    };
    // 绑定目录统一补尾 `/` 后再拼（libs.docs 允许 "docs" 或 "docs/" 两种写法）。
    let bind_slash = format!("{}/", bind.trim_end_matches('/'));
    let base = root.join(&bind_slash);
    let mut rels: Vec<String>;
    let mut protos: Vec<String> = Vec::new();
    match fs::read_dir(&base) {
        Ok(_) => {
            let mut v = Vec::new();
            collect_md(&base, &base, &mut v, &mut protos).map_err(|e| io_error(&base, e))?;
            rels = v;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((Vec::new(), 0)),
        Err(e) => return Err(io_error(&base, e)),
    }
    for rel in &protos {
        rels.push(rel.clone());
    }
    rels.sort();
    let proto_set: std::collections::HashSet<&str> = protos.iter().map(|x| x.as_str()).collect();
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for rel in rels {
        let full = format!("{bind_slash}{rel}");
        let p = base.join(&rel);
        let mtime = mtime_secs(&p);
        if proto_set.contains(rel.as_str()) {
            // 原型：只读 metadata 登记，内容不读不解析。
            out.push(proto_entry(&full, &bind_slash, mtime));
            continue;
        }
        match fs::read_to_string(&p) {
            Ok(text) => match MdDoc::parse(&text) {
                Ok(doc) => out.push(entry_from_doc(&full, &bind_slash, &doc, mtime)),
                Err(_) => skipped += 1,
            },
            Err(_) => skipped += 1,
        }
    }
    Ok((out, skipped))
}

/// 读单篇文档正文。`path` 必须落在绑定目录内（相对项目根、POSIX 风格、段对齐前缀），
/// 越界 → `bad path`（调用方转 bad_param）；文件损坏显式报错（用户正打开这一篇）。
pub fn read_doc(root: &Path, path: &str) -> Result<DocDetail, ReadDocError> {
    let bind = docs_bind_dir(root)
        .map_err(ReadDocError::Protocol)?
        .ok_or(ReadDocError::Unbound)?;
    let rel = path.trim();
    validate_relative(rel).map_err(|m| ReadDocError::BadPath(m))?;
    let prefix = bind.trim_end_matches('/');
    let ok_prefix = rel.len() > prefix.len() + 1 && rel.starts_with(&format!("{prefix}/"));
    if !ok_prefix {
        return Err(ReadDocError::BadPath(format!(
            "路径必须落在文档库绑定目录（{bind}）内：{rel}"
        )));
    }
    let p = root.join(rel);
    let text = fs::read_to_string(&p).map_err(|e| ReadDocError::Protocol(io_error(&p, e)))?;
    let doc =
        MdDoc::parse(&text).map_err(|e| ReadDocError::Protocol(super::ProtocolError::Format {
            path: p,
            line: e.line,
            message: e.message,
        }))?;
    Ok(DocDetail {
        path: rel.to_string(),
        title: doc.title().unwrap_or_else(|| stem_of(rel)),
        doc_type: doc.get_str("type").unwrap_or_else(|| TYPE_UNTAGGED.to_string()),
        status: doc.get_str("status").unwrap_or_else(|| STATUS_DEFAULT.to_string()),
        mounts: doc.get_list("mounts").unwrap_or_default(),
        body: doc.body().to_string(),
    })
}

/// `read_doc` 的错误面（HTTP 层映射：BadPath → 400 bad_param，Unbound → 404
/// docs_unbound，Protocol → protocol_error/422 或 internal/500）。
#[derive(Debug)]
pub enum ReadDocError {
    BadPath(String),
    Unbound,
    Protocol(ProtocolError),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, content: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content).unwrap();
    }

    fn init_sources(root: &Path, bind: &str) {
        let dir = root.join(ARCHMAP_DIR);
        std::fs::create_dir_all(&dir).unwrap();
        let mut s = SourcesFile::default();
        s.libs.insert("docs".into(), bind.into());
        super::super::sources::save_sources(&dir.join(SOURCES_FILE), &s).unwrap();
    }

    #[test]
    fn indexes_bound_dir_with_inference_and_sorts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init_sources(root, "docs/");
        write(root, "docs/adr/001-junction.md", "---\ntitle: NTFS junction 决策\ntype: ADR\nstatus: 生效\nmounts: [F4]\n---\n正文\n");
        write(root, "docs/runbook/夜班.md", "---\nstatus: 草稿\n---\n夜班手册\n");
        write(root, "docs/guide/ops/checklist.md", "多级子目录：dir=父目录全路径，type 推断仍按第一级\n");
        write(root, "docs/README.md", "# 无 frontmatter\n\n内容\n");
        write(root, "docs/.hidden/x.md", "隐藏目录不进索引\n");
        write(root, "outside.md", "绑定目录外不进索引\n");
        let (docs, skipped) = scan_docs(root).unwrap();
        assert_eq!(skipped, 0);
        assert_eq!(docs.len(), 4, "{docs:?}");
        // 字典序：README.md < adr/… < guide/… < runbook/…
        assert_eq!(docs[0].path, "docs/README.md");
        assert_eq!(docs[0].doc_type, TYPE_UNTAGGED, "绑定根部的 md 无子目录可推断");
        assert_eq!(docs[0].title, "README");
        assert_eq!(docs[0].status, STATUS_DEFAULT);
        assert!(docs[0].inferred);
        assert_eq!(docs[1].path, "docs/adr/001-junction.md");
        assert_eq!(docs[1].dir, "adr");
        assert_eq!(docs[1].title, "NTFS junction 决策");
        assert_eq!(docs[1].doc_type, "ADR");
        assert_eq!(docs[1].mounts, vec!["F4".to_string()]);
        assert!(!docs[1].inferred);
        assert_eq!(docs[2].path, "docs/guide/ops/checklist.md");
        assert_eq!(docs[2].dir, "guide/ops", "dir = 父目录全路径（多级树筛选可用）");
        assert_eq!(docs[2].doc_type, "guide", "缺 type 推断仍按第一级子目录");
        assert_eq!(docs[2].title, "checklist");
        assert_eq!(docs[3].path, "docs/runbook/夜班.md");
        assert_eq!(docs[3].doc_type, "runbook", "缺 type 按一级子目录推断");
        assert_eq!(docs[3].status, "草稿");
        assert_eq!(docs[3].title, "夜班", "缺 title 按文件名 stem 兜底");
        assert!(docs[3].inferred);
    }

    #[test]
    fn unbound_or_missing_dir_is_empty_and_broken_files_are_skipped() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // 显式未绑定
        std::fs::create_dir_all(root.join(ARCHMAP_DIR)).unwrap();
        super::super::sources::save_sources(
            &root.join(ARCHMAP_DIR).join(SOURCES_FILE),
            &SourcesFile::default(),
        )
        .unwrap();
        // 缺省绑定 = docs/，目录不存在 → 空
        assert_eq!(scan_docs(root).unwrap(), (Vec::new(), 0));
        // 坏文件跳过、好文件照常
        write(root, "docs/broken.md", "---\nid: x\n没有闭合\n");
        write(root, "docs/ok.md", "---\ntitle: 好\n---\n");
        std::fs::write(root.join("docs").join("binary.md"), [0xffu8, 0xfe, 0x00]).unwrap();
        let (docs, skipped) = scan_docs(root).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].title, "好");
        assert_eq!(skipped, 2);
    }

    #[test]
    fn custom_bind_dir_is_respected() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init_sources(root, "handbook/");
        write(root, "handbook/ops.md", "---\ntitle: 运维手册\ntype: runbook\n---\n");
        write(root, "docs/别的.md", "缺省绑定不在扫描范围\n");
        let (docs, _) = scan_docs(root).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].path, "handbook/ops.md");
    }

    #[test]
    fn proto_html_files_are_registered_without_parsing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init_sources(root, "docs/");
        write(root, "docs/proto/canvas-proto.html", "<html><body>交互稿</body></html>\n");
        // 大小写不敏感：扩展名 .HTM 与文件名 PROTO 大写都认。
        std::fs::create_dir_all(root.join("docs/wire")).unwrap();
        std::fs::write(root.join("docs/wire/PROTO-Wide.HTM"), b"<html></html>").unwrap();
        // 反例 1：html 但文件名不含 proto → 不登记。
        std::fs::write(root.join("docs/other.html"), b"<html></html>").unwrap();
        // 反例 2：含 proto 但不是 html 扩展名 → 不登记（md 照常走 md 解析）。
        write(root, "docs/proto-notes.md", "---\ntitle: 原型笔记\ntype: 手记\n---\n正文\n");
        // 内容不读不解析：二进制 html 照样登记、不计 skipped。
        std::fs::write(root.join("docs/proto/binary-proto.html"), [0xffu8, 0xfe, 0x00, 0x01]).unwrap();
        let (docs, skipped) = scan_docs(root).unwrap();
        let protos: Vec<&DocEntry> = docs.iter().filter(|d| d.doc_type == PROTO_DOC_TYPE).collect();
        assert_eq!(skipped, 0, "原型不读内容，永不损坏跳过");
        assert_eq!(protos.len(), 3, "{docs:?}");
        assert_eq!(protos[0].path, "docs/proto/binary-proto.html");
        assert_eq!(protos[0].title, "binary-proto");
        assert_eq!(protos[0].dir, "proto");
        assert_eq!(protos[0].status, STATUS_DEFAULT);
        assert!(protos[0].mounts.is_empty());
        assert!(protos[0].inferred);
        assert_eq!(protos[1].path, "docs/proto/canvas-proto.html");
        assert_eq!(protos[1].title, "canvas-proto");
        assert_eq!(protos[2].path, "docs/wire/PROTO-Wide.HTM");
        assert_eq!(protos[2].title, "PROTO-Wide");
        // md 与原型 html 混排同一字典序（'-' 0x2D < '/' 0x2F：proto-notes.md 排在 proto/ 前）。
        let paths: Vec<&str> = docs.iter().map(|d| d.path.as_str()).collect();
        assert_eq!(
            paths,
            vec![
                "docs/proto-notes.md",
                "docs/proto/binary-proto.html",
                "docs/proto/canvas-proto.html",
                "docs/wire/PROTO-Wide.HTM",
            ]
        );
        assert_eq!(docs[0].doc_type, "手记", "md 照常按 frontmatter");
    }

    #[test]
    fn read_doc_checks_prefix_and_returns_body() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        init_sources(root, "docs/");
        write(root, "docs/adr/001.md", "---\ntitle: 决策\nmounts: [F2]\n---\n正文第一行\n\n第二行\n");
        let d = read_doc(root, "docs/adr/001.md").unwrap();
        assert_eq!(d.title, "决策");
        assert_eq!(d.body, "正文第一行\n\n第二行\n");
        assert_eq!(d.mounts, vec!["F2".to_string()]);
        // 越界路径
        for bad in ["other/x.md", "docs/../secrets.md", "docs.md", "", "C:/x.md", "docs\\x.md"] {
            assert!(matches!(read_doc(root, bad), Err(ReadDocError::BadPath(_))), "{bad:?}");
        }
        // 单篇损坏显式报错（阅读端点）
        write(root, "docs/broken.md", "---\n没有闭合\n");
        assert!(matches!(read_doc(root, "docs/broken.md"), Err(ReadDocError::Protocol(_))));
        // 不存在的文件 → Io
        assert!(matches!(read_doc(root, "docs/none.md"), Err(ReadDocError::Protocol(_))));
    }
}
