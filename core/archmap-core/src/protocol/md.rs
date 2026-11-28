//! tasks/pits/memory 的 md + YAML frontmatter（PLAN §4.6-4.8）。
//!
//! 只解析 frontmatter 的顶层 `key: value` 行；引擎只改自己认识的字段，
//! **未知字段、注释、空行、正文逐字节保留**（含 CRLF 行尾与 UTF-8 BOM），
//! 改已知字段时连该行的行尾注释与对齐空白也保留。
//! 支持的值写法：普通标量、单/双引号标量、null/~/空、流式列表 `[a, b]`、
//! 块列表（下一行起 `- item`）、块标量 `|` / `>`（读取）。写出时标量按需加双引号，列表写成流式。

use std::fs;
use std::path::Path;

use super::{io_error, ProtocolError};
use crate::fsutil::write_atomic;

/// tasks/*.md 的已知字段（原型任务模型 :523-528；D12 扩版增 `tri` 五态分诊）。
pub const TASK_FIELDS: &[&str] = &[
    "id", "title", "type", "stage", "tri", "planned", "actual", "files", "agent", "docs",
];
/// pits/*.md 的已知字段（原型 :549-551）。
pub const PIT_FIELDS: &[&str] = &[
    "id", "title", "state", "mounts", "src", "verify", "life", "why", "how", "vcmd",
];
/// memory/*.md 的已知字段（原型 :591-598 + D12-2 扩版补 `src/verify/vcmd/ver/prev/was` 与
/// `inj`；`was` 为软删/回滚字段——遗忘前的生命周期值）。
pub const MEMORY_FIELDS: &[&str] = &[
    "id", "title", "kind", "sub", "why", "how", "life", "auth", "inj", "mounts", "src", "verify",
    "vcmd", "ver", "prev", "was",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MdError {
    pub line: usize,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MdDoc {
    bom: bool,
    front: Option<Front>,
    body: String,
}

/// frontmatter：开/闭围栏与其间各行，每行带原始行尾。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Front {
    open: String,
    lines: Vec<String>,
    close: String,
}

impl Front {
    fn empty(eol: &str) -> Self {
        Self {
            open: format!("---{eol}"),
            lines: Vec::new(),
            close: format!("---{eol}"),
        }
    }

    fn eol(&self) -> &str {
        match eol(&self.open) {
            "" => "\n",
            e => e,
        }
    }
}

impl MdDoc {
    pub fn parse(text: &str) -> Result<Self, MdError> {
        let (bom, text) = match text.strip_prefix('\u{feff}') {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        let mut lines = text.split_inclusive('\n');
        let Some(first) = lines.next().filter(|l| is_fence(l)) else {
            return Ok(Self {
                bom,
                front: None,
                body: text.to_string(),
            });
        };
        let mut consumed = first.len();
        let mut fm = Vec::new();
        for line in lines {
            consumed += line.len();
            if is_fence(line) {
                return Ok(Self {
                    bom,
                    front: Some(Front {
                        open: first.to_string(),
                        lines: fm,
                        close: line.to_string(),
                    }),
                    body: text[consumed..].to_string(),
                });
            }
            fm.push(line.to_string());
        }
        Err(MdError {
            line: 1,
            message: "frontmatter 缺少闭合的 ---".into(),
        })
    }

    pub fn to_text(&self) -> String {
        let mut out = String::new();
        if self.bom {
            out.push('\u{feff}');
        }
        if let Some(f) = &self.front {
            out.push_str(&f.open);
            for l in &f.lines {
                out.push_str(l);
            }
            out.push_str(&f.close);
        }
        out.push_str(&self.body);
        out
    }

    pub fn has_frontmatter(&self) -> bool {
        self.front.is_some()
    }

    pub fn body(&self) -> &str {
        &self.body
    }

    /// frontmatter 顶层键（按出现顺序）。
    pub fn keys(&self) -> Vec<String> {
        self.front
            .as_ref()
            .map(|f| f.lines.iter().filter_map(|l| key_of(l).map(str::to_string)).collect())
            .unwrap_or_default()
    }

    pub fn unknown_keys(&self, known: &[&str]) -> Vec<String> {
        self.keys()
            .into_iter()
            .filter(|k| !known.contains(&k.as_str()))
            .collect()
    }

    pub fn id(&self) -> Option<String> {
        self.get_str("id")
    }

    pub fn title(&self) -> Option<String> {
        self.get_str("title")
    }

    /// 标量取值：引号去掉并反转义、行尾注释去掉；null/~/空 → `None`；块标量按 `|`/`>` 拼接。
    pub fn get_str(&self, key: &str) -> Option<String> {
        let (inline, cont) = self.value_parts(key)?;
        if let Some(indicator) = block_scalar_indicator(&inline) {
            return Some(read_block_scalar(indicator, &cont));
        }
        if inline.is_empty() && !cont.is_empty() {
            return None;
        }
        parse_scalar(&inline)
    }

    /// 列表取值：流式 `[a, b]` 或块列表；null/空 → 空列表；标量 → `None`。
    pub fn get_list(&self, key: &str) -> Option<Vec<String>> {
        let (inline, cont) = self.value_parts(key)?;
        if inline.starts_with('[') {
            return Some(parse_flow_list(&inline));
        }
        if inline.is_empty() || inline == "~" || inline.eq_ignore_ascii_case("null") {
            let items = cont
                .iter()
                .filter_map(|l| {
                    let c = content(l).trim_start();
                    if c == "-" {
                        Some(String::new())
                    } else {
                        c.strip_prefix("- ")
                            .map(|rest| parse_scalar(strip_comment(rest)).unwrap_or_default())
                    }
                })
                .collect();
            return Some(items);
        }
        None
    }

    pub fn set_str(&mut self, key: &str, value: &str) {
        self.set_value(key, &format_scalar(value));
    }

    pub fn set_list(&mut self, key: &str, items: &[String]) {
        let parts: Vec<String> = items.iter().map(|i| format_item(i)).collect();
        self.set_value(key, &format!("[{}]", parts.join(", ")));
    }

    pub fn set_null(&mut self, key: &str) {
        self.set_value(key, "null");
    }

    /// 正文整体替换（只在引擎新建协议文件时使用；改既有文件的正文属于改写用户内容，
    /// 引擎从不这么做）。追加字段行放到 frontmatter 末尾与正文开头之间。
    pub fn set_body(&mut self, body: &str) {
        self.body = normalize_body(body);
    }

    /// 由已知字段直接构造一份新 md 文档（引擎新建 tasks/*.md 用）：
    /// frontmatter 行按 `fields` 顺序逐行 `key: value`（标量按需加引号、列表流式），
    /// 正文原样（保证不以空行开头）。同一份数据恒产出同样的字节（确定性写盘）。
    pub fn compose(fields: &[(&str, String)], body: &str) -> Self {
        let front = fields
            .iter()
            .map(|(k, v)| format!("{k}: {v}\n"))
            .collect::<Vec<_>>()
            .join("");
        let text = format!("---\n{front}---\n{}", normalize_body(body));
        // compose 的字节是本函数自己拼的，parse 必然成功；unwrap 只是防御未来改动。
        MdDoc::parse(&text).expect("compose 生成的 md 必须能被 parse 回读")
    }

    fn value_parts(&self, key: &str) -> Option<(String, Vec<String>)> {
        let front = self.front.as_ref()?;
        let (idx, last) = find_field(&front.lines, key)?;
        let c = content(&front.lines[idx]);
        let (s, e) = value_span(c, key.len());
        Some((c[s..e].to_string(), front.lines[idx + 1..last + 1].to_vec()))
    }

    /// 改写（或追加）一个字段：只替换该行的值区间，删掉它原有的块续行；其余行不动。
    fn set_value(&mut self, key: &str, value: &str) {
        debug_assert!(is_plain_key(key), "非法字段名：{key}");
        let eol_style = if self.body.contains("\r\n") { "\r\n" } else { "\n" };
        let front = self.front.get_or_insert_with(|| Front::empty(eol_style));
        match find_field(&front.lines, key) {
            Some((idx, last)) => {
                let new_line = rewrite_line(&front.lines[idx], key.len(), value);
                front.lines.splice(idx..last + 1, std::iter::once(new_line));
            }
            None => {
                let eol = front.eol().to_string();
                front.lines.push(format!("{key}: {value}{eol}"));
            }
        }
    }
}

pub fn read_md(path: &Path) -> Result<MdDoc, ProtocolError> {
    let bytes = fs::read(path).map_err(|e| io_error(path, e))?;
    let text = String::from_utf8(bytes).map_err(|_| ProtocolError::Format {
        path: path.to_path_buf(),
        line: 0,
        message: "不是合法 UTF-8".into(),
    })?;
    MdDoc::parse(&text).map_err(|e| ProtocolError::Format {
        path: path.to_path_buf(),
        line: e.line,
        message: e.message,
    })
}

pub fn write_md(path: &Path, doc: &MdDoc) -> Result<(), ProtocolError> {
    write_atomic(path, doc.to_text().as_bytes()).map_err(|e| io_error(path, e))
}

// ---- 行级工具 ----

fn content(line: &str) -> &str {
    match line.strip_suffix('\n') {
        Some(l) => l.strip_suffix('\r').unwrap_or(l),
        None => line,
    }
}

fn eol(line: &str) -> &str {
    &line[content(line).len()..]
}

fn is_fence(line: &str) -> bool {
    content(line).trim_end() == "---"
}

fn is_plain_key(key: &str) -> bool {
    let b = key.as_bytes();
    !b.is_empty()
        && (b[0].is_ascii_alphanumeric() || b[0] == b'_')
        && b.iter().all(|x| x.is_ascii_alphanumeric() || *x == b'_' || *x == b'-')
}

/// 顶层 `key:` 行的键名（键后须为空白或行尾）。缩进行、注释、列表项都不是键行。
fn key_of(line: &str) -> Option<&str> {
    let c = content(line);
    let b = c.as_bytes();
    if b.is_empty() || !(b[0].is_ascii_alphanumeric() || b[0] == b'_') {
        return None;
    }
    let n = b
        .iter()
        .take_while(|x| x.is_ascii_alphanumeric() || **x == b'_' || **x == b'-')
        .count();
    if b.get(n) != Some(&b':') {
        return None;
    }
    match b.get(n + 1) {
        None | Some(b' ') | Some(b'\t') => Some(&c[..n]),
        _ => None,
    }
}

/// 块续行：缩进行或 `- ` 列表项（YAML 允许映射值的序列与键同列）。
fn is_continuation(line: &str) -> bool {
    let c = content(line);
    c.starts_with([' ', '\t']) || c == "-" || c.starts_with("- ")
}

/// 字段所在行与其块续行的范围 `(键行, 最后一条续行)`；夹在续行之间的空行算续行，尾随空行不算。
fn find_field(lines: &[String], key: &str) -> Option<(usize, usize)> {
    let idx = lines.iter().position(|l| key_of(l) == Some(key))?;
    let mut last = idx;
    for (j, line) in lines.iter().enumerate().skip(idx + 1) {
        if content(line).trim().is_empty() {
            continue;
        }
        if !is_continuation(line) {
            break;
        }
        last = j;
    }
    Some((idx, last))
}

/// 值在行内容中的字节区间（不含行尾注释及其前空白）。
fn value_span(c: &str, key_len: usize) -> (usize, usize) {
    let b = c.as_bytes();
    let mut i = key_len + 1;
    while i < b.len() && (b[i] == b' ' || b[i] == b'\t') {
        i += 1;
    }
    (i, value_end(b, i))
}

fn value_end(b: &[u8], start: usize) -> usize {
    match b.get(start) {
        None => start,
        Some(b'"') => scan_double(b, start),
        Some(b'\'') => scan_single(b, start),
        Some(b'[') => scan_flow(b, start),
        Some(b'#') => start,
        Some(_) => scan_plain(b, start),
    }
}

fn scan_double(b: &[u8], i: usize) -> usize {
    let mut j = i + 1;
    while j < b.len() {
        match b[j] {
            b'\\' => j += 2,
            b'"' => return j + 1,
            _ => j += 1,
        }
    }
    b.len()
}

fn scan_single(b: &[u8], i: usize) -> usize {
    let mut j = i + 1;
    while j < b.len() {
        if b[j] == b'\'' {
            if b.get(j + 1) == Some(&b'\'') {
                j += 2;
                continue;
            }
            return j + 1;
        }
        j += 1;
    }
    b.len()
}

fn scan_flow(b: &[u8], i: usize) -> usize {
    let mut j = i + 1;
    while j < b.len() {
        match b[j] {
            b'"' => j = scan_double(b, j),
            b'\'' => j = scan_single(b, j),
            b']' => return j + 1,
            _ => j += 1,
        }
    }
    b.len()
}

/// 普通标量：遇到「空白 + #」即注释开始；结尾空白不计入。
fn scan_plain(b: &[u8], i: usize) -> usize {
    let mut end = i;
    let mut j = i;
    while j < b.len() {
        if (b[j] == b' ' || b[j] == b'\t') && b.get(j + 1) == Some(&b'#') {
            break;
        }
        if b[j] != b' ' && b[j] != b'\t' {
            end = j + 1;
        }
        j += 1;
    }
    end
}

fn strip_comment(s: &str) -> &str {
    let t = s.trim_start();
    &t[..value_end(t.as_bytes(), 0)]
}

/// 只替换值区间；保留键、分隔空白、行尾注释与原行尾。
fn rewrite_line(line: &str, key_len: usize, value: &str) -> String {
    let c = content(line);
    let e = eol(line);
    let (s, t) = value_span(c, key_len);
    let mut prefix = c[..s].to_string();
    if !prefix.ends_with([' ', '\t']) {
        prefix.push(' ');
    }
    let suffix = &c[t..];
    let sep = if suffix.is_empty() || suffix.starts_with([' ', '\t']) {
        ""
    } else {
        " "
    };
    format!("{prefix}{value}{sep}{suffix}{e}")
}

// ---- 值解析 ----

fn parse_scalar(v: &str) -> Option<String> {
    let v = v.trim();
    if v.is_empty() || v == "~" || v.eq_ignore_ascii_case("null") {
        return None;
    }
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        return Some(unescape_double(&v[1..v.len() - 1]));
    }
    if v.len() >= 2 && v.starts_with('\'') && v.ends_with('\'') {
        return Some(v[1..v.len() - 1].replace("''", "'"));
    }
    Some(v.to_string())
}

fn unescape_double(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('0') => out.push('\0'),
            Some('"') => out.push('"'),
            Some('\\') => out.push('\\'),
            Some('/') => out.push('/'),
            Some('u') => {
                let hex: String = chars.by_ref().take(4).collect();
                match u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                    Some(ch) => out.push(ch),
                    None => {
                        out.push_str("\\u");
                        out.push_str(&hex);
                    }
                }
            }
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn parse_flow_list(t: &str) -> Vec<String> {
    let inner = t.strip_prefix('[').unwrap_or(t);
    let inner = inner.strip_suffix(']').unwrap_or(inner);
    let b = inner.as_bytes();
    let mut raw_items = Vec::new();
    let (mut start, mut j) = (0, 0);
    while j < b.len() {
        match b[j] {
            b'"' => j = scan_double(b, j),
            b'\'' => j = scan_single(b, j),
            b',' => {
                raw_items.push(&inner[start..j]);
                j += 1;
                start = j;
            }
            _ => j += 1,
        }
    }
    raw_items.push(&inner[start.min(inner.len())..]);
    raw_items
        .into_iter()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_scalar(s).unwrap_or_default())
        .collect()
}

fn block_scalar_indicator(inline: &str) -> Option<&str> {
    ["|", "|-", "|+", ">", ">-", ">+"]
        .into_iter()
        .find(|ind| *ind == inline)
}

fn read_block_scalar(indicator: &str, cont: &[String]) -> String {
    let lines: Vec<&str> = cont.iter().map(|l| content(l)).collect();
    let indent = lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.len() - l.trim_start_matches(' ').len())
        .min()
        .unwrap_or(0);
    let stripped: Vec<&str> = lines
        .iter()
        .map(|l| if l.len() >= indent { &l[indent..] } else { "" })
        .collect();
    let mut text = if indicator.starts_with('>') {
        let mut out = String::new();
        let mut prev_blank = true;
        for l in &stripped {
            if l.trim().is_empty() {
                out.push('\n');
                prev_blank = true;
            } else {
                if !prev_blank {
                    out.push(' ');
                }
                out.push_str(l);
                prev_blank = false;
            }
        }
        out
    } else {
        stripped.join("\n")
    };
    while text.ends_with('\n') {
        text.pop();
    }
    if !indicator.ends_with('-') {
        text.push('\n');
    }
    text
}

// ---- 值写出 ----

/// 正文规范化（compose/set_body 用）：保证以单个换行结尾（空正文保持为空）。
fn normalize_body(body: &str) -> String {
    if body.is_empty() {
        return String::new();
    }
    let mut out = body.trim_end_matches('\n').to_string();
    out.push('\n');
    out
}

/// 标量写出格式化（`compose` 调用方用：值按需加双引号，保证回读一致）。
pub fn needs_quotes(v: &str) -> bool {
    let Some(first) = v.chars().next() else {
        return true;
    };
    if v.trim() != v || "-?:,[]{}#&*!|>'\"%@`".contains(first) {
        return true;
    }
    if v.contains(": ") || v.contains(" #") || v.ends_with(':') || v.chars().any(char::is_control) {
        return true;
    }
    matches!(
        v.to_ascii_lowercase().as_str(),
        "null" | "~" | "true" | "false" | "yes" | "no" | "on" | "off"
    )
}

fn quote_double(v: &str) -> String {
    let mut out = String::from("\"");
    for c in v.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            c if c.is_control() => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// 标量值 → 写出行里的字面量（`compose` 调用方用；引号规则同 `set_str`）。
pub fn format_scalar(v: &str) -> String {
    if needs_quotes(v) {
        quote_double(v)
    } else {
        v.to_string()
    }
}

/// 列表项 → 流式列表里的字面量（`compose` 调用方用；引号规则同 `set_list`）。
pub fn format_item(v: &str) -> String {
    if needs_quotes(v) || v.contains([',', '[', ']', '{', '}']) {
        quote_double(v)
    } else {
        v.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PLAN §4.6 的任务样例（含行尾注释），外加未知字段、整行注释、块列表、块标量、空行。
    const TASK: &str = "---
id: t1
title: 分诊阈值热更新
type: 实现            # 实现|修复|重构|加固|设计|…
stage: 未开工          # 未开工|设计中|实现中|验证中|已归档
planned: [F2, F3]
files: []
agent: 待派发
docs: []
# 整行注释：引擎不认识，也不许丢
custom-x: keepme  # 用户自定义字段
extra:
  - a
  - b

why: |
  第一行

  第二行
---
（正文自由 markdown）

- 列表
---
正文里的分隔线不是 frontmatter
";

    fn lines_except(text: &str, skip: &[&str]) -> Vec<String> {
        text.lines()
            .filter(|l| !skip.iter().any(|s| l.starts_with(s)))
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn parse_and_serialize_is_byte_exact() {
        let doc = MdDoc::parse(TASK).unwrap();
        assert_eq!(doc.to_text(), TASK);
        assert!(doc.has_frontmatter());
        assert!(doc.body().starts_with("（正文自由 markdown）"));
        assert!(doc.body().contains("正文里的分隔线不是 frontmatter"));
    }

    #[test]
    fn reads_known_fields() {
        let doc = MdDoc::parse(TASK).unwrap();
        assert_eq!(doc.id().as_deref(), Some("t1"));
        assert_eq!(doc.title().as_deref(), Some("分诊阈值热更新"));
        assert_eq!(doc.get_str("type").as_deref(), Some("实现"));
        assert_eq!(doc.get_str("stage").as_deref(), Some("未开工"));
        assert_eq!(doc.get_list("planned"), Some(vec!["F2".to_string(), "F3".to_string()]));
        assert_eq!(doc.get_list("files"), Some(vec![]));
        assert_eq!(doc.get_list("extra"), Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!(doc.get_str("why").as_deref(), Some("第一行\n\n第二行\n"));
        assert_eq!(doc.get_str("custom-x").as_deref(), Some("keepme"));
        assert_eq!(doc.get_str("missing"), None);
        assert_eq!(doc.get_list("title"), None);
        assert_eq!(doc.unknown_keys(TASK_FIELDS), vec!["custom-x", "extra", "why"]);
    }

    #[test]
    fn editing_known_fields_preserves_everything_else() {
        let mut doc = MdDoc::parse(TASK).unwrap();
        doc.set_str("stage", "实现中");
        doc.set_str("title", "分诊阈值热更新（v2）");
        doc.set_list("planned", &["F2".into(), "F3".into(), "F9".into()]);
        let out = doc.to_text();
        assert!(out.contains("\nstage: 实现中          # 未开工|设计中|实现中|验证中|已归档\n"));
        assert!(out.contains("\ntitle: 分诊阈值热更新（v2）\n"));
        assert!(out.contains("\nplanned: [F2, F3, F9]\n"));
        let skip = ["stage:", "title:", "planned:"];
        assert_eq!(lines_except(&out, &skip), lines_except(TASK, &skip));
        let back = MdDoc::parse(&out).unwrap();
        assert_eq!(back.get_str("stage").as_deref(), Some("实现中"));
        assert_eq!(back.get_list("extra"), Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!(back.get_str("why").as_deref(), Some("第一行\n\n第二行\n"));
    }

    #[test]
    fn appends_missing_field_before_closing_fence() {
        let mut doc = MdDoc::parse("---\nid: t9\nx-unknown: 1\n---\n正文\n").unwrap();
        doc.set_list("actual", &["F1".into()]);
        assert_eq!(doc.to_text(), "---\nid: t9\nx-unknown: 1\nactual: [F1]\n---\n正文\n");
    }

    #[test]
    fn replacing_block_value_removes_its_continuation_only() {
        let src = "---\nid: t2\nplanned:\n  - F1\n  - F2\ncustom: keep\nwhy: |\n  旧原因\n  第二行\nhow: 不动\n---\n";
        let mut doc = MdDoc::parse(src).unwrap();
        assert_eq!(doc.get_list("planned"), Some(vec!["F1".to_string(), "F2".to_string()]));
        doc.set_list("planned", &["F3".into()]);
        doc.set_str("why", "新原因");
        assert_eq!(
            doc.to_text(),
            "---\nid: t2\nplanned: [F3]\ncustom: keep\nwhy: 新原因\nhow: 不动\n---\n"
        );
    }

    #[test]
    fn crlf_and_bom_are_preserved() {
        let src = "\u{feff}---\r\nid: m1\r\nkind: 项目策略         # 画像|协作策略\r\nfoo: bar\r\n---\r\n正文\r\n";
        let mut doc = MdDoc::parse(src).unwrap();
        assert_eq!(doc.to_text(), src);
        assert_eq!(doc.id().as_deref(), Some("m1"));
        assert_eq!(doc.get_str("kind").as_deref(), Some("项目策略"));
        doc.set_str("kind", "协作策略");
        doc.set_str("life", "试用");
        assert_eq!(
            doc.to_text(),
            "\u{feff}---\r\nid: m1\r\nkind: 协作策略         # 画像|协作策略\r\nfoo: bar\r\nlife: 试用\r\n---\r\n正文\r\n"
        );
    }

    #[test]
    fn documents_without_frontmatter() {
        let mut doc = MdDoc::parse("# 只有正文\n\n内容\n").unwrap();
        assert!(!doc.has_frontmatter());
        assert_eq!(doc.id(), None);
        assert_eq!(doc.to_text(), "# 只有正文\n\n内容\n");
        doc.set_str("id", "t3");
        assert_eq!(doc.to_text(), "---\nid: t3\n---\n# 只有正文\n\n内容\n");
        assert!(MdDoc::parse("---\nid: t1\n没有闭合\n").is_err());
        let no_trailing_newline = "---\nid: t4\n---";
        assert_eq!(MdDoc::parse(no_trailing_newline).unwrap().to_text(), no_trailing_newline);
    }

    #[test]
    fn pit_and_memory_samples() {
        let pit = "---\nid: p1\ntitle: dsh web 热重载建假家\nstate: 已绕过          # 未修|已绕过|已修\nmounts: [F6]           # 挂到哪些功能（原型字段 to）\nsrc: 会话「坑=」标记\nverify: 2\nlife: 已确认           # 试用|已确认|已强制\nwhy: 热重载会另建一份假 profile\nhow: junction 一律锚定真实 profile 目录\nvcmd: null             # 可选验证命令\n---\n（证据与经过，自由 markdown）\n";
        let doc = MdDoc::parse(pit).unwrap();
        assert_eq!(doc.to_text(), pit);
        assert_eq!(doc.id().as_deref(), Some("p1"));
        assert_eq!(doc.get_str("state").as_deref(), Some("已绕过"));
        assert_eq!(doc.get_list("mounts"), Some(vec!["F6".to_string()]));
        assert_eq!(doc.get_str("verify").as_deref(), Some("2"));
        assert_eq!(doc.get_str("vcmd"), None);
        assert!(doc.unknown_keys(PIT_FIELDS).is_empty());

        let memory = "---\nid: m1\ntitle: 改 ops/ 前先跑 doctor --dry-run\nkind: 项目策略         # 画像|协作策略|项目策略|项目模型|经历\nsub: 流程\nwhy: 夜班链路脆弱\nhow: ops/ 下文件改动前执行 dry-run\nlife: 试用             # 试用|已确认|已强制|已替代|已作废\nauth: 用户             # 用户|仓库|AI 推断\nmounts: [F6]\nscope: 全局\n---\n";
        let doc = MdDoc::parse(memory).unwrap();
        assert_eq!(doc.to_text(), memory);
        assert_eq!(doc.title().as_deref(), Some("改 ops/ 前先跑 doctor --dry-run"));
        assert_eq!(doc.get_str("auth").as_deref(), Some("用户"));
        assert_eq!(doc.unknown_keys(MEMORY_FIELDS), vec!["scope"]);
    }

    #[test]
    fn tricky_values_round_trip() {
        let values = [
            "", " 前导空格", "尾随空格 ", "null", "Null", "~", "true", "no", "a: b", "x #y", "C#",
            "#开头", "- 破折号", "[括号]", "{花}", "'单引号'", "\"双引号\"", "中\"间\"引号",
            "反斜杠 \\ 路径 C:\\x", "换行\n第二行", "制表\t符", "结尾冒号:", "123", "普通值",
        ];
        for v in values {
            let mut doc = MdDoc::parse("---\nid: t1\n---\n").unwrap();
            doc.set_str("title", v);
            let back = MdDoc::parse(&doc.to_text()).unwrap();
            assert_eq!(back.get_str("title").as_deref(), Some(v), "标量 {v:?} → {}", doc.to_text());
        }
        let items: Vec<String> = ["F1", "带,逗号", "", "[x]", "null", "空 格", "\"q\""]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let mut doc = MdDoc::parse("---\nid: t1\n---\n").unwrap();
        doc.set_list("planned", &items);
        let back = MdDoc::parse(&doc.to_text()).unwrap();
        assert_eq!(back.get_list("planned"), Some(items));
        doc.set_list("planned", &[]);
        assert_eq!(MdDoc::parse(&doc.to_text()).unwrap().get_list("planned"), Some(vec![]));
        doc.set_null("planned");
        assert!(doc.to_text().contains("\nplanned: null\n"));
    }

    #[test]
    fn quoted_and_folded_reading() {
        let src = "---\na: \"转义 \\\" \\n \\u9CB8\"   # 注释\nb: 'it''s'\nc: >\n  折叠\n  一行\n\n  新段\nd: |-\n  无尾换行\ne: [ \"x, y\" , 'z' ]  # 列表注释\n---\n";
        let doc = MdDoc::parse(src).unwrap();
        assert_eq!(doc.get_str("a").as_deref(), Some("转义 \" \n 鲸"));
        assert_eq!(doc.get_str("b").as_deref(), Some("it's"));
        assert_eq!(doc.get_str("c").as_deref(), Some("折叠 一行\n新段\n"));
        assert_eq!(doc.get_str("d").as_deref(), Some("无尾换行"));
        assert_eq!(doc.get_list("e"), Some(vec!["x, y".to_string(), "z".to_string()]));
    }

    #[test]
    fn file_level_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t1.md");
        std::fs::write(&path, TASK).unwrap();
        let mut doc = read_md(&path).unwrap();
        write_md(&path, &doc).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), TASK);
        doc.set_str("agent", "已派发");
        write_md(&path, &doc).unwrap();
        let back = read_md(&path).unwrap();
        assert_eq!(back.get_str("agent").as_deref(), Some("已派发"));
        assert_eq!(back.get_str("custom-x").as_deref(), Some("keepme"));
        std::fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        assert!(matches!(read_md(&path), Err(ProtocolError::Format { .. })));
    }
}
