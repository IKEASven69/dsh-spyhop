//! 最小 HTTP/1.1 服务层（std::net，零第三方依赖）：每连接一线程 + keep-alive + 空闲超时 + 连接上限，
//! 外加 Host / Origin / Content-Type 守卫（防 DNS rebinding 与浏览器跨站写请求）。
//! 选型理由见 docs/PLAN.md D2「实现补充」。

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use archmap_core::protocol::events::{read_events_since, Event};

use crate::api::{self, Reply};
use crate::state::AppState;

pub const MAX_HEADER_BYTES: usize = 64 * 1024;
pub const MAX_HEADERS: usize = 100;
pub const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
pub const MAX_CONNECTIONS: usize = 64;
/// SSE 事件文件轮询间隔（0.2.0 P6）：新增事件 ~0–250ms 内转发出去。
pub const SSE_POLL: Duration = Duration::from_millis(250);
/// SSE 心跳注释间隔：保活 + 探测死连接（写失败即收流）。
pub const SSE_HEARTBEAT: Duration = Duration::from_secs(15);

#[derive(Debug)]
pub struct Request {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub keep_alive: bool,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Debug)]
pub enum ReadError {
    /// 对端关闭、空闲超时或请求中途断开：静默断开。
    Closed,
    /// 请求不合法：回这个错误响应后断开。
    Reject(Reply),
}

fn bad_request(message: &str) -> ReadError {
    ReadError::Reject(Reply::error(400, "bad_request", message))
}

/// 接受连接并逐连接服务，永不返回。accept 出错只记日志继续监听
/// （tiny_http 0.12 遇 accept 错误即永久退出监听，Windows 的 accept 文档列有 WSAECONNRESET）。
/// `allowed_origins`：额外放行的浏览器来源（`ARCHMAP_ALLOW_ORIGINS`），内核自身来源始终放行。
pub fn serve(listener: TcpListener, port: u16, allowed_origins: Vec<String>, state: Arc<AppState>) {
    let guard = Arc::new(Guard::new(port, &allowed_origins));
    let active = Arc::new(AtomicUsize::new(0));
    for conn in listener.incoming() {
        let stream = match conn {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[archmapd] accept 失败，继续监听：{e}");
                std::thread::sleep(Duration::from_millis(5));
                continue;
            }
        };
        let Some(slot) = ConnSlot::acquire(&active) else {
            drop(stream);
            continue;
        };
        let (state, guard) = (Arc::clone(&state), Arc::clone(&guard));
        let spawned = std::thread::Builder::new()
            .name("archmapd-conn".into())
            .spawn(move || {
                let _slot = slot;
                handle_connection(stream, &state, &guard);
            });
        if let Err(e) = spawned {
            eprintln!("[archmapd] 无法创建连接线程：{e}");
        }
    }
}

/// 活动连接计数槽：线程结束（含 panic、线程创建失败）时自动归还。
struct ConnSlot(Arc<AtomicUsize>);

impl ConnSlot {
    fn acquire(active: &Arc<AtomicUsize>) -> Option<Self> {
        if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            active.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(ConnSlot(Arc::clone(active)))
    }
}

impl Drop for ConnSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn handle_connection(stream: TcpStream, state: &AppState, guard: &Guard) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(IDLE_TIMEOUT));
    let Ok(mut writer) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(stream);
    loop {
        let request = match read_request(&mut reader, &mut writer) {
            Ok(r) => r,
            Err(ReadError::Closed) => return,
            Err(ReadError::Reject(reply)) => {
                let _ = write_response(&mut writer, &reply, false, &[]);
                return;
            }
        };
        // SSE 事件流（0.2.0 P6，契约 §事件推送）：GET /api/events/stream 是新的响应形态
        //（text/event-stream 长连接流、无 Content-Length = close-delimited body），在普通
        // JSON 分发之前拦截。守卫与既有端点同口径（Host 照常拦；GET 不做 Content-Type/Origin
        // 要求）；一条流占一条连接槽 + 一个连接线程直到断开（计入 MAX_CONNECTIONS 上限）。
        if request.method == "GET" && is_event_stream_target(&request.target) {
            let extra = guard.cors_headers(&request);
            if let Some(rejection) = guard.check(&request) {
                let _ = write_response(&mut writer, &rejection, request.keep_alive, &extra);
                if !request.keep_alive {
                    return;
                }
                continue;
            }
            let opened = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                api::event_stream_open(state, &request.target, request.header("last-event-id"))
            }));
            match opened {
                Ok(Ok(spec)) => {
                    let _ = writer.set_write_timeout(Some(IDLE_TIMEOUT));
                    let _ = run_event_stream(&mut writer, &spec, &extra);
                    return; // 流结束 = 连接结束（不复用）
                }
                Ok(Err(reply)) => {
                    let _ = write_response(&mut writer, &reply, request.keep_alive, &extra);
                    if !request.keep_alive {
                        return;
                    }
                    continue;
                }
                Err(_) => {
                    let _ = write_response(
                        &mut writer,
                        &Reply::error(500, "internal", "处理请求时发生内部错误"),
                        false,
                        &[],
                    );
                    return;
                }
            }
        }
        let (reply, headers) = if request.method == "OPTIONS" {
            guard.preflight(&request)
        } else {
            let reply = guard
                .check(&request)
                .unwrap_or_else(|| dispatch(state, &request));
            (reply, guard.cors_headers(&request))
        };
        if write_response(&mut writer, &reply, request.keep_alive, &headers).is_err()
            || !request.keep_alive
        {
            return;
        }
    }
}

fn is_event_stream_target(target: &str) -> bool {
    target.split('?').next() == Some("/api/events/stream")
}

/// SSE 一帧：`id: <游标>\ndata: <事件 JSON>\n\n`。id = 事件在事件文件里的序号（= 已消费
/// 条数），断连续读用（since / Last-Event-ID = 上次收到的 id）；data 与 GET /api/events
/// 条目同形（at/kind/actor/sum/refs）。
fn sse_frame(id: usize, event: &Event) -> String {
    let data = serde_json::to_string(event).unwrap_or_else(|_| "{}".to_string());
    format!("id: {id}\ndata: {data}\n\n")
}

/// 流式转发事件（0.2.0 P6）：先回放 since 之后的存量，再按游标轮询事件文件转发新事件，
/// 心跳注释保活。选型 = **轮询内部事件文件游标转发**（纯读扩展零写入改动；新增事件
/// ~0–250ms（SSE_POLL）内可达）。事件行被外部写坏时不推进游标、结束本流（客户端按上次
/// id 重连续读）；写失败（对端断开）返回 Err 由调用方收连接。
fn run_event_stream<W: Write>(
    writer: &mut W,
    spec: &api::EventStreamSpec,
    extra: &[(String, String)],
) -> io::Result<()> {
    let mut head = String::from(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n",
    );
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    writer.write_all(head.as_bytes())?;
    writer.flush()?;
    let mut cursor = spec.since;
    // 文件字节长度当变更门（events.jsonl 只追加、total 只增不减——契约游标纪律）：
    // 长度没变不重读整个文件，变了才按游标取尾。
    let mut last_len: Option<u64> = None;
    let mut last_beat = Instant::now();
    loop {
        if !spec.muted {
            let len = std::fs::metadata(&spec.events_path).map(|m| m.len()).ok();
            if len != last_len {
                last_len = len;
                match read_events_since(&spec.events_path, cursor) {
                    Ok(page) => {
                        for (i, ev) in page.events.iter().enumerate() {
                            let id = cursor + i + 1;
                            if spec.kind.as_deref().map_or(true, |k| ev.kind == k) {
                                writer.write_all(sse_frame(id, ev).as_bytes())?;
                            }
                        }
                        if !page.events.is_empty() {
                            writer.flush()?;
                        }
                        // 游标 = 文件内总条数；文件被外部缩短（异常）时随返回的 total 回拨，
                        // 不重放已推送过的条目（同 GET /api/events 游标纪律第 4 条口径）。
                        cursor = page.total;
                    }
                    Err(_) => {
                        let _ = writer.write_all(b": events file unreadable, closing stream\n\n");
                        let _ = writer.flush();
                        return Ok(());
                    }
                }
            }
        }
        if last_beat.elapsed() >= SSE_HEARTBEAT {
            writer.write_all(b": ping\n\n")?;
            writer.flush()?;
            last_beat = Instant::now();
        }
        std::thread::sleep(SSE_POLL);
    }
}

fn dispatch(state: &AppState, request: &Request) -> Reply {
    let call = std::panic::AssertUnwindSafe(|| {
        api::route(state, &request.method, &request.target, &request.body)
    });
    std::panic::catch_unwind(call)
        .unwrap_or_else(|_| Reply::error(500, "internal", "处理请求时发生内部错误"))
}

/// 读一个完整请求（请求行 + 头 + Content-Length 定长 body）。
pub fn read_request<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
) -> Result<Request, ReadError> {
    let mut budget = MAX_HEADER_BYTES;
    let request_line = loop {
        match read_line(reader, &mut budget)? {
            None => return Err(ReadError::Closed),
            Some(line) if line.is_empty() => continue,
            Some(line) => break line,
        }
    };
    let mut parts = request_line.split(' ');
    let (method, target, version) = match (parts.next(), parts.next(), parts.next(), parts.next())
    {
        (Some(m), Some(t), Some(v), None) if !m.is_empty() && t.starts_with('/') => {
            (m.to_string(), t.to_string(), v)
        }
        _ => return Err(bad_request("请求行格式错误")),
    };
    let http11 = match version {
        "HTTP/1.1" => true,
        "HTTP/1.0" => false,
        _ => return Err(bad_request("只支持 HTTP/1.0 与 HTTP/1.1")),
    };
    let mut headers = Vec::new();
    loop {
        let Some(line) = read_line(reader, &mut budget)? else {
            return Err(ReadError::Closed);
        };
        if line.is_empty() {
            break;
        }
        if line.starts_with([' ', '\t']) {
            return Err(bad_request("不支持折叠请求头"));
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(bad_request("请求头格式错误"));
        };
        if name.is_empty() || name.contains([' ', '\t']) {
            return Err(bad_request("请求头名称非法"));
        }
        headers.push((name.to_string(), value.trim().to_string()));
        if headers.len() > MAX_HEADERS {
            return Err(bad_request("请求头过多"));
        }
    }
    let mut request = Request {
        method,
        target,
        headers,
        body: Vec::new(),
        keep_alive: false,
    };
    if request.header("transfer-encoding").is_some() {
        return Err(bad_request("不支持 Transfer-Encoding，请使用 Content-Length"));
    }
    let content_length = content_length(&request)?;
    if content_length > MAX_BODY_BYTES {
        return Err(ReadError::Reject(Reply::error(
            413,
            "payload_too_large",
            format!("body 超过上限 {MAX_BODY_BYTES} 字节"),
        )));
    }
    if content_length > 0
        && request
            .header("expect")
            .is_some_and(|v| v.eq_ignore_ascii_case("100-continue"))
    {
        writer
            .write_all(b"HTTP/1.1 100 Continue\r\n\r\n")
            .and_then(|_| writer.flush())
            .map_err(|_| ReadError::Closed)?;
    }
    let mut body = vec![0u8; content_length];
    reader.read_exact(&mut body).map_err(|_| ReadError::Closed)?;
    request.body = body;
    request.keep_alive = keep_alive(&request, http11);
    Ok(request)
}

fn content_length(request: &Request) -> Result<usize, ReadError> {
    let mut found: Option<usize> = None;
    for (k, v) in &request.headers {
        if !k.eq_ignore_ascii_case("content-length") {
            continue;
        }
        if v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()) {
            return Err(bad_request("Content-Length 非法"));
        }
        let n: usize = v.parse().map_err(|_| bad_request("Content-Length 非法"))?;
        if found.is_some_and(|prev| prev != n) {
            return Err(bad_request("Content-Length 重复且不一致"));
        }
        found = Some(n);
    }
    Ok(found.unwrap_or(0))
}

fn keep_alive(request: &Request, http11: bool) -> bool {
    let tokens: Vec<String> = request
        .headers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("connection"))
        .flat_map(|(_, v)| v.split(',').map(|t| t.trim().to_ascii_lowercase()))
        .collect();
    if tokens.iter().any(|t| t == "close") {
        return false;
    }
    http11 || tokens.iter().any(|t| t == "keep-alive")
}

/// 读一行（去掉 CRLF/LF），计入请求头字节预算。`Ok(None)` = 干净 EOF。
fn read_line<R: BufRead>(reader: &mut R, budget: &mut usize) -> Result<Option<String>, ReadError> {
    let mut buf = Vec::new();
    let n = reader
        .by_ref()
        .take(*budget as u64)
        .read_until(b'\n', &mut buf)
        .map_err(|_| ReadError::Closed)?;
    if n == 0 {
        return if *budget == 0 {
            Err(bad_request("请求头过大"))
        } else {
            Ok(None)
        };
    }
    if buf.last() != Some(&b'\n') {
        return if n >= *budget {
            Err(bad_request("请求头过大"))
        } else {
            Err(ReadError::Closed)
        };
    }
    *budget -= n;
    buf.pop();
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    String::from_utf8(buf)
        .map(Some)
        .map_err(|_| bad_request("请求头不是合法 UTF-8"))
}

/// 写 JSON 响应。`extra` 为附加响应头（CORS 等）；值来自本进程或已去掉 CRLF 的请求头。
pub fn write_response<W: Write>(
    writer: &mut W,
    reply: &Reply,
    keep_alive: bool,
    extra: &[(String, String)],
) -> io::Result<()> {
    let body = serde_json::to_vec(&reply.body).map_err(io::Error::other)?;
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: {}\r\n",
        reply.status,
        reason_phrase(reply.status),
        body.len(),
        if keep_alive { "keep-alive" } else { "close" }
    );
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let mut out = head.into_bytes();
    out.extend_from_slice(&body);
    writer.write_all(&out)?;
    writer.flush()
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        422 => "Unprocessable Content",
        500 => "Internal Server Error",
        _ => "Unknown",
    }
}

/// 传输层守卫（docs/api-contract.md §1）。
pub struct Guard {
    allowed_hosts: Vec<String>,
    allowed_origins: Vec<String>,
}

impl Guard {
    /// `extra_origins` 为 `ARCHMAP_ALLOW_ORIGINS` 白名单；内核自身来源（同源页面）始终放行。
    pub fn new(port: u16, extra_origins: &[String]) -> Self {
        let mut allowed_origins = vec![
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ];
        allowed_origins.extend(extra_origins.iter().cloned());
        Self {
            allowed_hosts: vec![format!("127.0.0.1:{port}"), format!("localhost:{port}")],
            allowed_origins,
        }
    }

    fn origin_allowed(&self, origin: &str) -> bool {
        self.allowed_origins
            .iter()
            .any(|o| o.eq_ignore_ascii_case(origin.trim()))
    }

    fn host_rejection(&self, request: &Request) -> Option<Reply> {
        let host = request.header("host")?;
        if self
            .allowed_hosts
            .iter()
            .any(|h| h.eq_ignore_ascii_case(host.trim()))
        {
            return None;
        }
        Some(Reply::error(403, "forbidden", format!("Host 不在允许范围：{host}")))
    }

    /// 返回 `Some(拒绝响应)` 表示拦截。
    pub fn check(&self, request: &Request) -> Option<Reply> {
        if let Some(rejection) = self.host_rejection(request) {
            return Some(rejection);
        }
        let is_write = !matches!(request.method.as_str(), "GET" | "HEAD" | "OPTIONS");
        if is_write {
            if let Some(origin) = request.header("origin") {
                if !self.origin_allowed(origin) {
                    return Some(Reply::error(
                        403,
                        "forbidden",
                        format!("拒绝不在白名单内的浏览器跨源写请求（Origin: {origin}）"),
                    ));
                }
            }
            let mime = request
                .header("content-type")
                .and_then(|ct| ct.split(';').next())
                .map(str::trim)
                .unwrap_or("");
            if !mime.eq_ignore_ascii_case("application/json") {
                return Some(Reply::error(
                    415,
                    "unsupported_media_type",
                    "写请求必须使用 Content-Type: application/json",
                ));
            }
        }
        None
    }

    /// 白名单来源的跨源响应头；非浏览器请求或来源不在白名单时为空。
    pub fn cors_headers(&self, request: &Request) -> Vec<(String, String)> {
        match request.header("origin") {
            Some(origin) if self.origin_allowed(origin) => vec![
                ("Access-Control-Allow-Origin".into(), origin.trim().to_string()),
                ("Vary".into(), "Origin".into()),
            ],
            _ => Vec::new(),
        }
    }

    /// CORS 预检（OPTIONS）：Host 合法且 Origin 在白名单内才放行，否则 403。
    pub fn preflight(&self, request: &Request) -> (Reply, Vec<(String, String)>) {
        if let Some(rejection) = self.host_rejection(request) {
            return (rejection, Vec::new());
        }
        match request.header("origin") {
            Some(origin) if self.origin_allowed(origin) => {
                let mut headers = self.cors_headers(request);
                headers.push(("Access-Control-Allow-Methods".into(), "GET, POST, OPTIONS".into()));
                headers.push(("Access-Control-Allow-Headers".into(), "Content-Type".into()));
                headers.push(("Access-Control-Max-Age".into(), "600".into()));
                (Reply::ok(serde_json::json!({ "ok": true })), headers)
            }
            _ => (
                Reply::error(403, "forbidden", "预检请求缺少 Origin 或 Origin 不在白名单内"),
                Vec::new(),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn parse(raw: &str) -> (Result<Request, ReadError>, Vec<u8>) {
        let mut reader = Cursor::new(raw.as_bytes().to_vec());
        let mut written = Vec::new();
        let r = read_request(&mut reader, &mut written);
        (r, written)
    }

    fn reject_status(r: Result<Request, ReadError>) -> u16 {
        match r {
            Err(ReadError::Reject(reply)) => reply.status,
            other => panic!("期望 Reject，实际 {other:?}"),
        }
    }

    #[test]
    fn parses_get_and_post() {
        let (r, _) = parse("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n");
        let r = r.unwrap();
        assert_eq!((r.method.as_str(), r.target.as_str()), ("GET", "/api/health"));
        assert!(r.keep_alive);
        assert!(r.body.is_empty());

        let (r, written) = parse(
            "POST /api/project/open HTTP/1.1\r\nContent-Length: 2\r\nContent-Type: application/json\r\n\r\n{}",
        );
        let r = r.unwrap();
        assert_eq!(r.body, b"{}");
        assert!(written.is_empty());
    }

    #[test]
    fn connection_semantics() {
        let (r, _) = parse("GET / HTTP/1.1\r\nConnection: close\r\n\r\n");
        assert!(!r.unwrap().keep_alive);
        let (r, _) = parse("GET / HTTP/1.0\r\n\r\n");
        assert!(!r.unwrap().keep_alive);
        let (r, _) = parse("GET / HTTP/1.0\r\nConnection: Keep-Alive\r\n\r\n");
        assert!(r.unwrap().keep_alive);
    }

    #[test]
    fn expect_continue_is_answered() {
        let (r, written) =
            parse("POST /x HTTP/1.1\r\nContent-Length: 2\r\nExpect: 100-continue\r\n\r\n{}");
        assert_eq!(r.unwrap().body, b"{}");
        assert_eq!(written, b"HTTP/1.1 100 Continue\r\n\r\n");
    }

    #[test]
    fn rejects_malformed_requests() {
        assert_eq!(reject_status(parse("GARBAGE\r\n\r\n").0), 400);
        assert_eq!(reject_status(parse("GET http://x/ HTTP/1.1\r\n\r\n").0), 400);
        assert_eq!(reject_status(parse("GET / HTTP/2\r\n\r\n").0), 400);
        assert_eq!(reject_status(parse("GET / HTTP/1.1\r\nBad Header\r\n\r\n").0), 400);
        assert_eq!(
            reject_status(parse("POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n").0),
            400
        );
        assert_eq!(
            reject_status(parse("POST / HTTP/1.1\r\nContent-Length: +5\r\n\r\n").0),
            400
        );
        assert_eq!(
            reject_status(
                parse("POST / HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n").0
            ),
            400
        );
        let huge = format!("POST / HTTP/1.1\r\nContent-Length: {}\r\n\r\n", MAX_BODY_BYTES + 1);
        assert_eq!(reject_status(parse(&huge).0), 413);
        let long_header = format!("GET / HTTP/1.1\r\nX: {}\r\n\r\n", "a".repeat(MAX_HEADER_BYTES));
        assert_eq!(reject_status(parse(&long_header).0), 400);
    }

    #[test]
    fn eof_and_truncation_close_silently() {
        assert!(matches!(parse("").0, Err(ReadError::Closed)));
        assert!(matches!(parse("GET / HTTP/1.1\r\nHost: x").0, Err(ReadError::Closed)));
        assert!(matches!(
            parse("POST / HTTP/1.1\r\nContent-Length: 10\r\n\r\n{}").0,
            Err(ReadError::Closed)
        ));
    }

    // ---- 真 socket 集成：keep-alive、守卫、Connection: close ----

    const DEV_ORIGIN: &str = "http://127.0.0.1:5999";

    fn start_server() -> (u16, tempfile::TempDir) {
        let home = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let user_memory = tempfile::tempdir().unwrap();
        let state = Arc::new(AppState::new(
            home.path().to_path_buf(),
            format!("http://127.0.0.1:{port}"),
            cache.keep(), // 测试用临时缓存目录，绝不写缺省 .cache/
            user_memory.keep(), // 测试用临时个人记忆目录，绝不写真实 ~/.archmap
            tempfile::tempdir().unwrap().keep(), // 测试用临时 skill 安装基准目录，绝不写真实 ~/.claude 等
            None,
        ));
        std::thread::spawn(move || serve(listener, port, vec![DEV_ORIGIN.to_string()], state));
        (port, home)
    }

    struct Resp {
        status: u16,
        headers: Vec<(String, String)>,
        body: serde_json::Value,
    }

    impl Resp {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.as_str())
        }
    }

    fn read_resp(reader: &mut BufReader<TcpStream>) -> Resp {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let status: u16 = line.split(' ').nth(1).unwrap().parse().unwrap();
        let mut headers = Vec::new();
        loop {
            let mut h = String::new();
            reader.read_line(&mut h).unwrap();
            let h = h.trim_end().to_string();
            if h.is_empty() {
                break;
            }
            let (k, v) = h.split_once(':').unwrap();
            headers.push((k.to_string(), v.trim().to_string()));
        }
        let len: usize = headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .unwrap()
            .1
            .parse()
            .unwrap();
        let mut body = vec![0; len];
        reader.read_exact(&mut body).unwrap();
        Resp {
            status,
            headers,
            body: serde_json::from_slice(&body).unwrap(),
        }
    }

    fn connect(port: u16) -> (TcpStream, BufReader<TcpStream>) {
        let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let r = BufReader::new(s.try_clone().unwrap());
        (s, r)
    }

    #[test]
    fn keep_alive_serves_multiple_requests_on_one_connection() {
        let (port, _home) = start_server();
        let (mut s, mut r) = connect(port);
        for _ in 0..3 {
            write!(s, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").unwrap();
            let resp = read_resp(&mut r);
            assert_eq!(resp.status, 200);
            assert_eq!(resp.header("connection"), Some("keep-alive"));
            assert_eq!(resp.body["service"], "archmap");
        }
    }

    #[test]
    fn connection_close_ends_the_connection() {
        let (port, _home) = start_server();
        let (mut s, mut r) = connect(port);
        write!(
            s,
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(resp.header("connection"), Some("close"));
        // Windows 回环口竞速：closesocket 与客户端最后 ACK 赛跑时，客户端可能收到
        // RST（10054 ConnectionReset）而非干净 FIN——serve() 注释里 accept 报
        // WSAECONNRESET 是同族回环现象，高负载下偶发。EOF 与 RST 都证明连接已被
        // 服务端终止；两种结果都不允许出现后续响应字节（防「close 后连接仍被复用」回归）。
        let mut rest = Vec::new();
        match r.read_to_end(&mut rest) {
            Ok(0) => {}
            Ok(n) => panic!("Connection: close 后又收到 {n} 字节，连接未被服务端关闭"),
            Err(e) if e.kind() == io::ErrorKind::ConnectionReset => {
                assert!(rest.is_empty(), "RST 前残留 {} 字节，疑似夹带后续响应", rest.len());
            }
            Err(e) => panic!("期望连接终止（EOF 或 RST），实际 {e}"),
        }
    }

    #[test]
    fn guard_rejects_foreign_host_origin_and_non_json_writes() {
        let (port, _home) = start_server();
        let proj = tempfile::tempdir().unwrap();
        let body = serde_json::json!({ "path": proj.path() }).to_string();
        let (mut s, mut r) = connect(port);

        write!(s, "GET /api/health HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n").unwrap();
        let resp = read_resp(&mut r);
        assert_eq!((resp.status, resp.body["error"]["code"].as_str()), (403, Some("forbidden")));

        write!(
            s,
            "POST /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(
            (resp.status, resp.body["error"]["code"].as_str()),
            (415, Some("unsupported_media_type"))
        );

        write!(
            s,
            "POST /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://evil.example\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!((resp.status, resp.body["error"]["code"].as_str()), (403, Some("forbidden")));

        // 同一连接上合规请求照常处理（被拦截的请求 body 已读完，连接可继续复用）。
        write!(
            s,
            "POST /api/project/open HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(resp.status, 200, "{}", resp.body);
        assert_eq!(resp.body["mode"], "readonly");
    }

    #[test]
    fn expect_continue_over_socket() {
        let (port, _home) = start_server();
        let proj = tempfile::tempdir().unwrap();
        let body = serde_json::json!({ "path": proj.path() }).to_string();
        let (mut s, mut r) = connect(port);
        write!(
            s,
            "POST /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nExpect: 100-continue\r\nContent-Length: {}\r\n\r\n",
            body.len()
        )
        .unwrap();
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        assert_eq!(line, "HTTP/1.1 100 Continue\r\n");
        let mut blank = String::new();
        r.read_line(&mut blank).unwrap();
        assert_eq!(blank, "\r\n");
        s.write_all(body.as_bytes()).unwrap();
        assert_eq!(read_resp(&mut r).status, 200);
    }

    fn req(method: &str, headers: &[(&str, &str)]) -> Request {
        Request {
            method: method.into(),
            target: "/api/project/open".into(),
            headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            body: Vec::new(),
            keep_alive: true,
        }
    }

    #[test]
    fn guard_origin_allowlist_and_cors_headers() {
        let g = Guard::new(1234, &[DEV_ORIGIN.to_string()]);
        let json = ("Content-Type", "application/json");
        let host = ("Host", "127.0.0.1:1234");
        // 白名单来源与内核自身来源的写请求放行，并回 CORS 头。
        for origin in [DEV_ORIGIN, "http://127.0.0.1:1234", "http://LOCALHOST:1234"] {
            let r = req("POST", &[host, json, ("Origin", origin)]);
            assert!(g.check(&r).is_none(), "{origin}");
            let h = g.cors_headers(&r);
            assert_eq!(h[0], ("Access-Control-Allow-Origin".to_string(), origin.to_string()));
            assert_eq!(h[1], ("Vary".to_string(), "Origin".to_string()));
        }
        // 白名单外来源：写请求 403，读请求放行但不给 CORS 头（浏览器读不到响应）。
        let evil = ("Origin", "http://evil.example");
        assert_eq!(g.check(&req("POST", &[host, json, evil])).unwrap().status, 403);
        assert!(g.check(&req("GET", &[host, evil])).is_none());
        assert!(g.cors_headers(&req("GET", &[host, evil])).is_empty());
        // 非浏览器请求（无 Origin）不受影响。
        assert!(g.check(&req("POST", &[host, json])).is_none());
        assert!(g.cors_headers(&req("POST", &[host, json])).is_empty());
    }

    #[test]
    fn guard_preflight() {
        let g = Guard::new(1234, &[DEV_ORIGIN.to_string()]);
        let host = ("Host", "127.0.0.1:1234");
        let (reply, headers) = g.preflight(&req(
            "OPTIONS",
            &[host, ("Origin", DEV_ORIGIN), ("Access-Control-Request-Method", "POST")],
        ));
        assert_eq!(reply.status, 200);
        let names: Vec<&str> = headers.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Access-Control-Allow-Origin",
                "Vary",
                "Access-Control-Allow-Methods",
                "Access-Control-Allow-Headers",
                "Access-Control-Max-Age"
            ]
        );
        for bad in [
            req("OPTIONS", &[host, ("Origin", "http://evil.example")]),
            req("OPTIONS", &[host]),
            req("OPTIONS", &[("Host", "evil.example"), ("Origin", DEV_ORIGIN)]),
        ] {
            let (reply, headers) = g.preflight(&bad);
            assert_eq!(reply.status, 403);
            assert!(headers.is_empty());
        }
    }

    #[test]
    fn cors_over_socket() {
        let (port, _home) = start_server();
        let proj = tempfile::tempdir().unwrap();
        let body = serde_json::json!({ "path": proj.path() }).to_string();
        let (mut s, mut r) = connect(port);
        write!(
            s,
            "OPTIONS /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {DEV_ORIGIN}\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n\r\n"
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(resp.status, 200);
        assert_eq!(resp.header("access-control-allow-origin"), Some(DEV_ORIGIN));
        assert_eq!(resp.header("access-control-allow-headers"), Some("Content-Type"));

        write!(
            s,
            "POST /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {DEV_ORIGIN}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(resp.status, 200, "{}", resp.body);
        assert_eq!(resp.header("access-control-allow-origin"), Some(DEV_ORIGIN));
        assert_eq!(resp.header("vary"), Some("Origin"));

        write!(
            s,
            "OPTIONS /api/project/open HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://evil.example\r\n\r\n"
        )
        .unwrap();
        let resp = read_resp(&mut r);
        assert_eq!(resp.status, 403);
        assert_eq!(resp.header("access-control-allow-origin"), None);
    }

    // ---- 0.2.0 P6：SSE 事件流（text/event-stream）真 socket 集成 ----

    fn enc(s: &str) -> String {
        let mut out = String::new();
        for b in s.bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    /// 打开一条 SSE 流：发 GET、吃掉状态行与响应头，返回读帧用的 reader 与状态码。
    fn sse_open(port: u16, query: &str, extra: &str) -> (BufReader<TcpStream>, u16) {
        let (mut s, mut r) = connect(port);
        write!(
            s,
            "GET /api/events/stream?{query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n"
        )
        .unwrap();
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        let status: u16 = line.split(' ').nth(1).unwrap().parse().unwrap();
        let mut content_type = String::new();
        loop {
            let mut h = String::new();
            if r.read_line(&mut h).unwrap() == 0 {
                break;
            }
            if h.trim().is_empty() {
                break;
            }
            if h.to_ascii_lowercase().starts_with("content-type:") {
                content_type = h.trim().to_string();
            }
        }
        if status == 200 {
            assert!(
                content_type.to_ascii_lowercase().contains("text/event-stream"),
                "SSE 响应头应为 text/event-stream，实际 {content_type}"
            );
        }
        (r, status)
    }

    /// 读一帧（`id:` + `data:` 块；注释块跳过）。EOF → Ok(None)；读超时按原样 Err 交还调用方判定。
    fn sse_next(r: &mut BufReader<TcpStream>) -> io::Result<Option<(usize, String)>> {
        let mut id: Option<usize> = None;
        let mut data = String::new();
        let mut has_data = false;
        loop {
            let mut line = String::new();
            let n = r.read_line(&mut line)?;
            if n == 0 {
                return Ok(None);
            }
            let line = line.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
                if has_data {
                    return Ok(Some((id.unwrap_or(0), data)));
                }
                id = None;
                data.clear();
                continue;
            }
            if let Some(rest) = line.strip_prefix(':') {
                let _ = rest; // 注释（心跳）：跳过
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "id" => id = value.parse::<usize>().ok(),
                "data" => {
                    if has_data {
                        data.push('\n');
                    }
                    data.push_str(value);
                    has_data = true;
                }
                _ => {}
            }
        }
    }

    fn post_json(s: &mut TcpStream, r: &mut BufReader<TcpStream>, port: u16, path: &str, body: &str) -> Resp {
        write!(
            s,
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        read_resp(r)
    }

    #[test]
    fn sse_frame_is_id_then_data_block() {
        let ev = Event::new(
            archmap_core::protocol::events::EventKind::Progress,
            "agent",
            "正在改雷达",
            std::collections::BTreeMap::new(),
        );
        let frame = sse_frame(7, &ev);
        let mut lines = frame.split('\n');
        assert_eq!(lines.next(), Some("id: 7"));
        let data = lines.next().unwrap();
        assert!(data.starts_with("data: {\"at\":"));
        assert!(data.contains("\"kind\":\"progress\""));
        assert!(data.contains("\"sum\":\"正在改雷达\""));
        assert_eq!(lines.next(), Some(""));
        assert_eq!(lines.next(), Some(""));
        assert_eq!(frame.matches("data: ").count(), 1);
    }

    /// P6 场景级主链路（真 socket）：连上回放存量 → 写入新事件实时收到 → 断连重连续读
    /// 不漏不重 → kind 过滤同 GET /api/events 口径（id 恒为文件序号）。
    #[test]
    fn sse_stream_replays_pushes_live_and_resumes_by_cursor() {
        let (port, _home) = start_server();
        let proj = tempfile::tempdir().unwrap();
        let (mut js, mut jr) = connect(port);
        let resp = post_json(&mut js, &mut jr, port, "/api/project/open",
            &serde_json::json!({ "path": proj.path() }).to_string());
        assert_eq!(resp.status, 200, "{}", resp.body);
        let resp = post_json(&mut js, &mut jr, port, "/api/project/init",
            &serde_json::json!({ "path": proj.path() }).to_string());
        assert_eq!(resp.status, 200, "{}", resp.body);
        let key = resp.body["project"].as_str().unwrap().to_string();
        for sum in ["正在改雷达去重逻辑", "去重改完了，开始补断言"] {
            let resp = post_json(&mut js, &mut jr, port, "/api/events/progress",
                &serde_json::json!({ "project": key, "sum": sum }).to_string());
            assert_eq!(resp.status, 200, "{}", resp.body);
        }
        let q = format!("project={}", enc(&key));

        // 连上 → 先回放 since 之后的存量（id = 文件序号）。
        let (mut sse, status) = sse_open(port, &q, "");
        assert_eq!(status, 200);
        let (id1, data1) = sse_next(&mut sse).unwrap().expect("存量第 1 帧");
        let (id2, data2) = sse_next(&mut sse).unwrap().expect("存量第 2 帧");
        assert_eq!((id1, id2), (1, 2));
        assert!(data1.contains("正在改雷达去重逻辑"), "{data1}");
        assert!(data2.contains("去重改完了，开始补断言"), "{data2}");

        // 写入新事件 → 实时收到（延迟实测入 evidence）。
        let t0 = Instant::now();
        let resp = post_json(&mut js, &mut jr, port, "/api/events/progress",
            &serde_json::json!({ "project": key, "sum": "第三步：跑体检", "task": "t1",
                                "files": ["lib/a.mjs"] }).to_string());
        assert_eq!(resp.status, 200, "{}", resp.body);
        let (id3, data3) = sse_next(&mut sse).unwrap().expect("实时第 3 帧");
        let push_ms = t0.elapsed().as_millis();
        assert_eq!(id3, 3);
        assert!(data3.contains("第三步：跑体检") && data3.contains("\"task\":\"t1\""), "{data3}");
        println!("  INFO  SSE 实时推送延迟实测：{push_ms}ms（轮询间隔 250ms）");
        assert!(push_ms < 2_000, "实时推送延迟过大：{push_ms}ms");
        drop(sse);

        // 断连重连：since=3（上次收到的 id）→ 不重放 1–3，新事件照常续读（不漏）。
        let (mut sse2, status) = sse_open(port, &format!("{q}&since=3"), "");
        assert_eq!(status, 200);
        sse2.get_mut().set_read_timeout(Some(Duration::from_millis(600))).unwrap();
        match sse_next(&mut sse2) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::TimedOut => {}
            other => panic!("since=3 不应重放已收条目：{other:?}"),
        }
        sse2.get_mut().set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let resp = post_json(&mut js, &mut jr, port, "/api/events/progress",
            &serde_json::json!({ "project": key, "sum": "第四步：提交证据" }).to_string());
        assert_eq!(resp.status, 200, "{}", resp.body);
        let (id4, data4) = sse_next(&mut sse2).unwrap().expect("重连后续读第 4 帧");
        assert_eq!(id4, 4);
        assert!(data4.contains("第四步：提交证据"), "{data4}");
        drop(sse2);

        // Last-Event-ID 头续读（EventSource 断线自动带回）：与 since 取大者，同为不漏口径。
        let (mut sse3, status) = sse_open(port, &format!("{q}&since=1"), "Last-Event-ID: 3\r\n");
        assert_eq!(status, 200);
        let (id4b, data4b) = sse_next(&mut sse3).unwrap().expect("Last-Event-ID 续读");
        assert_eq!(id4b, 4, "since=1 与 Last-Event-ID=3 取大者 → 从 3 续读");
        assert!(data4b.contains("第四步：提交证据"), "{data4b}");
        drop(sse3);

        // kind 过滤（同 GET /api/events：精确匹配、id 恒为文件序号）。
        let resp = post_json(&mut js, &mut jr, port, "/api/feature/create",
            &serde_json::json!({ "project": key, "name": "采集", "files": [] }).to_string());
        assert_eq!(resp.status, 200, "{}", resp.body);
        let (mut sse4, status) = sse_open(port, &format!("{q}&since=0&kind=feature"), "");
        assert_eq!(status, 200);
        let (id5, data5) = sse_next(&mut sse4).unwrap().expect("feature 过滤帧");
        assert_eq!(id5, 5, "过滤不改文件序号（进度帧 1–4 被过滤但游标照走）");
        assert!(data5.contains("\"kind\":\"feature\""), "{data5}");
        drop(sse4);
    }

    /// P6 守卫反例（照既有口径）：参数错/未打开/外来 Host 回 JSON 错误体（不是流）；
    /// 只读项目恒无推送（muted：手写事件文件也不放出来）。
    #[test]
    fn sse_stream_guards_and_readonly_muted() {
        let (port, _home) = start_server();
        // 参数反例（JSON 错误体：错误响应用定长 JSON，read_resp 直接解析）。
        let get_json = |query: &str, host: &str, extra: &str| -> Resp {
            let (mut s, mut r) = connect(port);
            write!(s, "GET /api/events/stream?{query} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n").unwrap();
            read_resp(&mut r)
        };
        let ok_host = format!("127.0.0.1:{port}");
        let r = get_json("", &ok_host, "");
        assert_eq!((r.status, r.body["error"]["code"].as_str()), (400, Some("bad_param")));
        let r = get_json("project=nope", &ok_host, "");
        assert_eq!((r.status, r.body["error"]["code"].as_str()), (404, Some("project_not_open")));
        let proj = tempfile::tempdir().unwrap();
        let (mut s, mut jr) = connect(port);
        let resp = post_json(&mut s, &mut jr, port, "/api/project/open",
            &serde_json::json!({ "path": proj.path() }).to_string());
        assert_eq!(resp.status, 200);
        let key = resp.body["project"].as_str().unwrap().to_string();
        let q = format!("project={}", enc(&key));
        let r = get_json(&format!("{q}&since=x"), &ok_host, "");
        assert_eq!((r.status, r.body["error"]["code"].as_str()), (400, Some("bad_param")));
        let r = get_json(&q, &ok_host, "Last-Event-ID: x\r\n");
        assert_eq!((r.status, r.body["error"]["code"].as_str()), (400, Some("bad_param")));
        // Host 守卫与既有端点同口径（403 forbidden，JSON 体）。
        let r = get_json(&q, "evil.example", "");
        assert_eq!((r.status, r.body["error"]["code"].as_str()), (403, Some("forbidden")));

        // 只读项目（无 features.json → readonly）：muted——连着也恒无推送（同「只读恒空」口径）；
        // 手写 events.jsonl 也不放出来（muted 在连接时定格）。
        let ro = tempfile::tempdir().unwrap();
        let resp = post_json(&mut s, &mut jr, port, "/api/project/open",
            &serde_json::json!({ "path": ro.path() }).to_string());
        assert_eq!(resp.status, 200);
        let ro_key = resp.body["project"].as_str().unwrap().to_string();
        std::fs::create_dir_all(ro.path().join(".archmap")).unwrap();
        std::fs::write(
            ro.path().join(".archmap").join("events.jsonl"),
            "{\"at\":\"t\",\"kind\":\"scan\",\"actor\":\"a\",\"sum\":\"手写\",\"refs\":{}}\n",
        )
        .unwrap();
        let (mut sse, status) = sse_open(port, &format!("project={}", enc(&ro_key)), "");
        assert_eq!(status, 200);
        sse.get_mut().set_read_timeout(Some(Duration::from_millis(700))).unwrap();
        match sse_next(&mut sse) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::TimedOut => {}
            other => panic!("只读项目恒无推送（muted）：{other:?}"),
        }
    }
}
