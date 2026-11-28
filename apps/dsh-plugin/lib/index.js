// dsh-spyhop host 半：由 scripts/build.mjs 用 esbuild 从 src/ 打包（自包含，只外置 node:* 与惰性 @deepseek-ai/*），勿手改。

// src/index.ts
import { existsSync as existsSync2 } from "node:fs";
import { dirname, join as join3 } from "node:path";
import { fileURLToPath } from "node:url";

// src/http.ts
function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text)),
    "cache-control": "no-store"
  });
  response.end(text);
}
function sendError(response, status, code, message) {
  sendJson(response, status, { error: { code, message } });
}
var BodyTooLarge = class extends Error {
};
function readBody(request, limit) {
  return new Promise((resolve2, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    request.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new BodyTooLarge(`请求体超过 ${limit} 字节`));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!done) {
        done = true;
        resolve2(Buffer.concat(chunks));
      }
    });
    request.on("error", (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
  });
}
function sameOrigin(request) {
  const { origin, host } = request.headers;
  if (origin === void 0 || host === void 0) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
function admitRequest(host, request, response) {
  const conn = host.get("connection");
  if (conn !== void 0 && conn !== null && typeof conn.admit === "function") {
    const admission = conn.admit(request);
    if ("rejection" in admission) {
      const unauth = admission.rejection === 401;
      sendError(response, admission.rejection, unauth ? "unauthenticated" : "forbidden", unauth ? "未认证的浏览器会话" : "请求来源不受信任");
      return false;
    }
    return true;
  }
  if (request.method === "GET" || request.method === "HEAD") return true;
  if (!sameOrigin(request)) {
    sendError(response, 403, "forbidden", "仅接受同源写请求");
    return false;
  }
  return true;
}
function splitUrl(url) {
  const raw = url ?? "/";
  const i = raw.indexOf("?");
  return i < 0 ? { pathname: raw, search: "" } : { pathname: raw.slice(0, i), search: raw.slice(i) };
}

// src/kernel.ts
import { spawn as spawnProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
var DEFAULT_KERNEL_URL = "http://127.0.0.1:8791";
var DEFAULT_KERNEL_PORT = Number(new URL(DEFAULT_KERNEL_URL).port);
var LOOPBACK = /* @__PURE__ */ new Set(["127.0.0.1", "localhost", "[::1]"]);
var DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
var IDLE_SOCKET_MS = 25e3;
function normalizeKernelUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname)) return null;
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/" && u.pathname !== "") return null;
  return `http://${u.host}`;
}
function configPath(env) {
  const home = env.ARCHMAP_HOME?.trim() || (env.APPDATA?.trim() ? join(env.APPDATA.trim(), "archmap") : "");
  return home ? join(home, "config.json") : null;
}
function discoverKernel(env, read = (p) => readFileSync(p, "utf8")) {
  const notes = [];
  const fromEnv = env.ARCHMAP_KERNEL_URL;
  if (fromEnv !== void 0 && fromEnv.trim() !== "") {
    const url = normalizeKernelUrl(fromEnv);
    if (url) return { url, source: "env", notes };
    notes.push(`ARCHMAP_KERNEL_URL 不是 http://<回环地址>:<端口>，已忽略：${fromEnv}`);
  }
  const cfg = configPath(env);
  if (cfg) {
    try {
      const data = JSON.parse(read(cfg));
      const raw = typeof data === "object" && data !== null ? data.kernel_url : void 0;
      const url = normalizeKernelUrl(raw);
      if (url) return { url, source: "config", notes };
      notes.push(`${cfg} 的 kernel_url 不是 http://<回环地址>:<端口>，已忽略`);
    } catch (e) {
      const code = e.code;
      if (code !== "ENOENT") notes.push(`读取 ${cfg} 失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { url: DEFAULT_KERNEL_URL, source: "default", notes };
}
var delay = (ms) => new Promise((resolve2) => setTimeout(resolve2, ms));
function probeKernelHealth(url, timeoutMs) {
  return new Promise((resolve2) => {
    let settled = false;
    const done = (p) => {
      if (!settled) {
        settled = true;
        resolve2(p);
      }
    };
    try {
      const u = new URL("/api/health", url);
      const r = http.get(
        { hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port || 80, path: u.pathname, timeout: timeoutMs },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            let service;
            let version = null;
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              service = data.service;
              if (typeof data.version === "string") version = data.version;
            } catch {
              service = void 0;
            }
            done({ healthy: res.statusCode === 200 && service === "archmap", version });
          });
          res.on("error", () => done({ healthy: false, version: null }));
        }
      );
      r.on("timeout", () => {
        r.destroy();
        done({ healthy: false, version: null });
      });
      r.on("error", () => done({ healthy: false, version: null }));
    } catch {
      done({ healthy: false, version: null });
    }
  });
}
function portAvailable(port) {
  return new Promise((resolve2) => {
    const s = net.createServer();
    s.once("error", () => resolve2(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve2(true)));
  });
}
function pickFreePort() {
  return new Promise((resolve2, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve2(port));
    });
  });
}
var BUNDLED_KERNEL_WINDOWS_ONLY_HINT = "内置内核仅限 Windows，请设置 ARCHMAP_KERNEL_URL 连接远程内核或自行编译。";
async function acquireKernel(env, opts) {
  const log = opts.log ?? (() => {
  });
  const platform = opts.platform ?? process.platform;
  const target = discoverKernel(env);
  if (opts.spawnDisabled) {
    log("内置内核自动拉起已被 ARCHMAP_KERNEL_SPAWN=0 禁用。");
    return {
      kind: "none",
      target,
      note: "内置内核自动拉起已被 ARCHMAP_KERNEL_SPAWN=0 禁用——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。"
    };
  }
  const probe = await probeKernelHealth(target.url, opts.probeTimeoutMs ?? 2e3);
  if (probe.healthy) {
    log(`复用外部内核 ${target.url}${probe.version ? `（v${probe.version}）` : ""}（来源：${SOURCE_LABEL[target.source]}）。`);
    return { kind: "external", target };
  }
  if (platform !== "win32") {
    return { kind: "none", target, note: BUNDLED_KERNEL_WINDOWS_ONLY_HINT };
  }
  if (!existsSync(opts.vendorExe)) {
    const note = `未找到内置内核（${opts.vendorExe} 缺失）——请设置 ARCHMAP_KERNEL_URL 连接远程内核或自行编译。`;
    log(note, "error");
    return { kind: "none", target, note };
  }
  const defaultFree = await portAvailable(DEFAULT_KERNEL_PORT);
  const port = defaultFree ? DEFAULT_KERNEL_PORT : await pickFreePort();
  log(
    defaultFree ? `无健康外部内核，拉起插件内置内核（缺省端口 ${DEFAULT_KERNEL_PORT} 空闲）。` : `无健康外部内核，缺省端口 ${DEFAULT_KERNEL_PORT} 被其他服务占用，自动改用空闲端口拉起插件内置内核。`
  );
  let child;
  try {
    child = spawnProcess(opts.vendorExe, ["--port", String(port)], { stdio: "ignore", windowsHide: true });
  } catch (e) {
    const note = `内置内核拉起失败（${e instanceof Error ? e.message : String(e)}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
    log(note, "error");
    return { kind: "none", target, note };
  }
  let spawnError = null;
  child.once("error", (e) => {
    spawnError = e;
  });
  const url = `http://127.0.0.1:${port}`;
  const readyTimeoutMs = opts.readyTimeoutMs ?? 15e3;
  const deadline = Date.now() + readyTimeoutMs;
  for (; ; ) {
    const se = spawnError;
    if (se) {
      const note = `内置内核拉起失败（${se.message}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, "error");
      return { kind: "none", target, note };
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      const note = `内置内核进程启动即退出（exit=${child.exitCode ?? child.signalCode}）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, "error");
      return { kind: "none", target, note };
    }
    const ready = await probeKernelHealth(url, 1e3);
    if (ready.healthy) {
      log(`插件内置内核就绪 ${url}${ready.version ? `（v${ready.version}）` : ""}——生命周期跟随本服务，dsh 停止即退出。`);
      return { kind: "bundled", url, port, child };
    }
    if (Date.now() > deadline) {
      child.kill();
      const note = `内置内核拉起超时（${readyTimeoutMs}ms 内 /api/health 未就绪）——请启动鲸瞰工作台桌面版或设置 ARCHMAP_KERNEL_URL 连接远程内核。`;
      log(note, "error");
      return { kind: "none", target, note };
    }
    await delay(100);
  }
}
var STATUS = {
  kernel_down: 502,
  kernel_mismatch: 502,
  kernel_timeout: 504,
  kernel_response_too_large: 502
};
var KernelProxyError = class extends Error {
  code;
  status;
  target;
  constructor(code, message, target) {
    super(message);
    this.name = "KernelProxyError";
    this.code = code;
    this.status = STATUS[code];
    this.target = target;
  }
};
var SOURCE_LABEL = {
  env: "环境变量 ARCHMAP_KERNEL_URL",
  config: "$ARCHMAP_HOME/config.json",
  default: "缺省地址",
  bundled: "插件内置拉起内核"
};
var KERNEL_DOWN_HINT = "请先启动鲸瞰工作台桌面版，再回到本页重试。";
function createKernelClient(opts) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 16, timeout: IDLE_SOCKET_MS });
  const timeoutMs = opts.timeoutMs ?? 6e4;
  const healthTimeoutMs = opts.healthTimeoutMs ?? 3e3;
  const maxBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  let cached = null;
  function send(base, req, timeout) {
    return new Promise((resolve2, reject) => {
      const u = new URL(req.path, base);
      const headers = { accept: "application/json" };
      if (req.body) {
        if (req.contentType) headers["content-type"] = req.contentType;
        headers["content-length"] = String(req.body.length);
      }
      const r = http.request(
        {
          hostname: u.hostname.replace(/^\[|\]$/g, ""),
          port: u.port || 80,
          path: u.pathname + u.search,
          method: req.method,
          headers,
          agent,
          timeout
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on("data", (c) => {
            size += c.length;
            if (size > maxBytes) {
              const e = Object.assign(new Error(`内核响应超过 ${maxBytes} 字节`), { code: "ERESPONSETOOLARGE" });
              r.destroy();
              reject(e);
              return;
            }
            chunks.push(c);
          });
          res.on(
            "end",
            () => resolve2({
              status: res.statusCode ?? 502,
              body: Buffer.concat(chunks),
              contentType: String(res.headers["content-type"] ?? "application/json; charset=utf-8")
            })
          );
          res.on("error", reject);
        }
      );
      r.on("timeout", () => {
        const e = Object.assign(new Error(`请求超时（${timeout}ms）`), { code: "ETIMEDOUT" });
        r.destroy();
        reject(e);
      });
      r.on("error", reject);
      r.end(req.body);
    });
  }
  async function verify(t) {
    const res = await send(t.url, { method: "GET", path: "/api/health" }, healthTimeoutMs);
    let service;
    try {
      service = JSON.parse(res.body.toString("utf8")).service;
    } catch {
      service = void 0;
    }
    if (res.status !== 200 || service !== "archmap") {
      throw new KernelProxyError(
        "kernel_mismatch",
        `${t.url}（来源：${SOURCE_LABEL[t.source]}）上运行的不是鲸瞰工作台的服务（HTTP ${res.status}）。`,
        t
      );
    }
  }
  async function forward(req) {
    if (opts.waitReady) await opts.waitReady();
    for (let attempt = 0; ; attempt++) {
      const c = cached ?? (cached = { target: opts.discover(), verified: false, verifying: null });
      const t = c.target;
      let phase = "verify";
      try {
        if (!c.verified) {
          c.verifying ??= verify(t).then(() => {
            c.verified = true;
          });
          await c.verifying;
        }
        phase = "send";
        return await send(t.url, req, timeoutMs);
      } catch (e) {
        if (cached === c) cached = null;
        if (e instanceof KernelProxyError) throw e;
        const err = e;
        const where = `${t.url}（来源：${SOURCE_LABEL[t.source]}${t.notes.length ? `；${t.notes.join("；")}` : ""}）`;
        const timeout = phase === "verify" ? healthTimeoutMs : timeoutMs;
        if (err.code === "ETIMEDOUT") {
          throw new KernelProxyError("kernel_timeout", `鲸瞰工作台服务 ${where} 在 ${timeout}ms 内没有响应。`, t);
        }
        if (err.code === "ERESPONSETOOLARGE") {
          throw new KernelProxyError("kernel_response_too_large", `鲸瞰工作台服务 ${where} 的响应超过 ${maxBytes} 字节上限。`, t);
        }
        const safe = phase === "verify" || req.method === "GET" || err.code === "ECONNREFUSED";
        if (attempt === 0 && safe) continue;
        const reason = err.code === "ECONNRESET" ? "连接被重置" : err.code ?? err.message;
        const stage = phase === "verify" ? "（发生在 /api/health 校验阶段）" : "";
        throw new KernelProxyError("kernel_down", `连不上鲸瞰工作台服务 ${where}：${reason}${stage}。${KERNEL_DOWN_HINT}`, t);
      }
    }
  }
  function sendStream(base, req, timeout) {
    return new Promise((resolve2, reject) => {
      const u = new URL(req.path, base);
      const headers = { accept: "text/event-stream" };
      let settled = false;
      const r = http.request(
        {
          hostname: u.hostname.replace(/^\[|\]$/g, ""),
          port: u.port || 80,
          path: u.pathname + u.search,
          method: req.method,
          headers,
          agent,
          timeout
        },
        (res) => {
          settled = true;
          const contentType = String(res.headers["content-type"] ?? "text/event-stream");
          const status = res.statusCode ?? 502;
          if (status >= 400) {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve2({ status, contentType, stream: Readable.from([Buffer.concat(chunks)]) }));
            res.on("error", reject);
            return;
          }
          resolve2({ status, contentType, stream: res });
        }
      );
      r.on("timeout", () => {
        if (settled) return;
        const e = Object.assign(new Error(`请求超时（${timeout}ms）`), { code: "ETIMEDOUT" });
        r.destroy();
        reject(e);
      });
      r.on("error", (e) => settled ? void 0 : reject(e));
      r.end(req.body);
    });
  }
  async function forwardStream(req) {
    if (opts.waitReady) await opts.waitReady();
    for (let attempt = 0; ; attempt++) {
      const c = cached ?? (cached = { target: opts.discover(), verified: false, verifying: null });
      const t = c.target;
      let phase = "verify";
      try {
        if (!c.verified) {
          c.verifying ??= verify(t).then(() => {
            c.verified = true;
          });
          await c.verifying;
        }
        phase = "send";
        return await sendStream(t.url, req, timeoutMs);
      } catch (e) {
        if (cached === c) cached = null;
        if (e instanceof KernelProxyError) throw e;
        const err = e;
        const where = `${t.url}（来源：${SOURCE_LABEL[t.source]}${t.notes.length ? `；${t.notes.join("；")}` : ""}）`;
        const timeout = phase === "verify" ? healthTimeoutMs : timeoutMs;
        if (err.code === "ETIMEDOUT") {
          throw new KernelProxyError("kernel_timeout", `鲸瞰工作台服务 ${where} 在 ${timeout}ms 内没有响应。`, t);
        }
        const safe = phase === "verify" || err.code === "ECONNREFUSED";
        if (attempt === 0 && safe) continue;
        const reason = err.code === "ECONNRESET" ? "连接被重置" : err.code ?? err.message;
        const stage = phase === "verify" ? "（发生在 /api/health 校验阶段）" : "";
        throw new KernelProxyError("kernel_down", `连不上鲸瞰工作台服务 ${where}：${reason}${stage}。${KERNEL_DOWN_HINT}`, t);
      }
    }
  }
  return {
    forward,
    forwardStream,
    current: () => cached?.target ?? null,
    close: () => agent.destroy()
  };
}

// src/llm.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { homedir } from "node:os";
import { join as join2 } from "node:path";
var DSH_LLM_MODULE = "@deepseek-ai/dsh-llm";
var DSH_SETTINGS_PATH = join2(homedir(), ".dsh", "settings.yaml");
var DSH_CREDENTIALS_PATH = join2(homedir(), ".dsh", ".credentials.yaml");
var DEFAULT_LLM_TIMEOUT_MS = 12e4;
var DIRECT_DEFAULT_MAX_TOKENS = 8192;
var INJECT_FUSE_MS = 5e3;
var LlmUnavailable = class extends Error {
  stage;
  reason;
  constructor(stage, reason) {
    super(reason);
    this.name = "LlmUnavailable";
    this.stage = stage;
    this.reason = reason;
  }
};
function msg(e) {
  return e instanceof Error ? e.message : String(e);
}
function trimNonEmpty(v) {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}
function llmDisabled() {
  return process.env.ARCHMAP_LLM === "0";
}
function peekService(ctx, name2) {
  try {
    const reflect = ctx.reflect;
    if (reflect && typeof reflect.get === "function") {
      return reflect.get(name2, true);
    }
  } catch {
    return void 0;
  }
  try {
    return ctx[name2];
  } catch {
    return void 0;
  }
}
function runInInject(ctx, names, fn) {
  return new Promise((resolve2, reject) => {
    let settled = false;
    let started = false;
    const settle = (run) => {
      if (settled) return;
      settled = true;
      clearTimeout(fuse);
      run();
    };
    const fuse = setTimeout(() => {
      if (!started) {
        settle(() => reject(new LlmUnavailable("service-missing", `宿主生成服务未在 ${INJECT_FUSE_MS}ms 内就绪（服务瞬态缺席）`)));
      }
    }, INJECT_FUSE_MS);
    fuse.unref?.();
    try {
      const fiber = ctx.inject(names, (scope) => {
        started = true;
        fn(scope).then((v) => settle(() => resolve2(v)), (e) => settle(() => reject(e)));
      });
      Promise.resolve(fiber).then(void 0, (e) => settle(() => reject(e)));
    } catch (e) {
      settle(() => reject(e));
    }
  });
}
function toUnavailable(e) {
  if (e instanceof LlmUnavailable) return e;
  const text = msg(e);
  const name2 = e?.name;
  const code = e?.code;
  const failureCode = e?.failure?.code;
  if (name2 === "TimeoutError" || name2 === "AbortError") {
    return new LlmUnavailable("timeout", `生成超时：${text}`);
  }
  if (code === "NO_ADAPTER" || failureCode === "NO_ADAPTER" || text.includes("NO_ADAPTER")) {
    return new LlmUnavailable("no-adapter", `宿主未注册该模型的生成通道（NO_ADAPTER）：${text}`);
  }
  if (text.includes("INVALID_PREPARED_CALL")) {
    return new LlmUnavailable("invalid-prepared-call", `生成请求被宿主校验拒绝（INVALID_PREPARED_CALL）：${text}`);
  }
  if (text.includes("ERR_MODULE_NOT_FOUND") || text.includes("Cannot find module") || text.includes("Failed to resolve import")) {
    return new LlmUnavailable("import-failed", `宿主模型组件缺失（@deepseek-ai/dsh-llm 未随宿主安装）：${text}`);
  }
  return new LlmUnavailable("stream-failed", text);
}
function readDefaultModelFromSettings(yamlText) {
  const start = yamlText.indexOf("agent-default-model:");
  if (start === -1) return null;
  const end = yamlText.indexOf("\n\n", start);
  const section = yamlText.slice(start, end === -1 ? void 0 : end);
  const provider = section.match(/^\s+provider:\s*(\S+)/m)?.[1];
  const model = section.match(/^\s+model:\s*(\S+)/m)?.[1];
  return provider && model ? { provider, model } : null;
}
function readProviderConnection(yamlText, provider) {
  const provHeader = "  " + provider + ":";
  const provStart = yamlText.indexOf(provHeader);
  if (provStart === -1) return null;
  const rest = yamlText.slice(provStart + provHeader.length);
  const nextProv = rest.search(/\n    \S[^:\n]*:/);
  const sect = nextProv === -1 ? rest : rest.slice(0, nextProv);
  const baseURL = sect.match(/baseURL:\s*(\S+)/)?.[1];
  const api = sect.match(/api:\s*(\S+)/)?.[1];
  const apiKeyEnv = sect.match(/apiKeyEnv:\s*(\S+)/)?.[1];
  if (baseURL === void 0) return null;
  return { baseURL, api, apiKeyEnv: apiKeyEnv ?? "" };
}
function resolveApiKey(apiKeyEnv, env, credentialsPath) {
  if (apiKeyEnv === "") return "";
  let key = env[apiKeyEnv] ?? "";
  if (key === "") {
    try {
      const creds = readFileSync2(credentialsPath, "utf8");
      const esc = apiKeyEnv.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = new RegExp(esc + `:\\s*['"]?([^'"\\s]+)`).exec(creds);
      if (m) key = m[1];
    } catch {
    }
  }
  return key === "" ? null : key;
}
function peekLlm(ctx) {
  const svc = peekService(ctx, "llm");
  return typeof svc?.prepareCall === "function" ? svc : null;
}
function peekDefaultRoute(ctx) {
  try {
    const adm = peekService(ctx, "agentDefaultModel");
    const sel = adm?.currentSelection?.();
    if (sel && trimNonEmpty(sel.provider) && trimNonEmpty(sel.model)) {
      const route = { provider: sel.provider, model: sel.model };
      if (trimNonEmpty(sel.reasoningEffort)) route.reasoningEffort = sel.reasoningEffort;
      return { route };
    }
    return { route: null, reason: "宿主未配置默认模型" };
  } catch (e) {
    return { route: null, reason: "宿主默认模型读取失败（不影响宿主模型服务与其他通道）" };
  }
}
async function hostServiceComplete(ctx, llm, route, input, timeoutMs) {
  return runInInject(ctx, ["llm"], async (scope) => {
    const svc = scope.llm ?? llm;
    const mod = await import(DSH_LLM_MODULE);
    const createUserMessage = mod.createUserMessage;
    const signal = AbortSignal.timeout(timeoutMs);
    const callConfig = {
      provider: route.provider,
      model: route.model,
      ...route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {},
      ...input.maxTokens !== void 0 ? { maxTokens: input.maxTokens } : {}
    };
    const prepared = await svc.prepareCall(callConfig, signal);
    let out = "";
    let failure = null;
    const request = {
      ...prepared.config,
      system: input.system,
      messages: [createUserMessage({ content: [{ type: "text", text: input.prompt }], source: { kind: "user" } })],
      signal
    };
    for await (const chunk of prepared.stream(request)) {
      if (chunk.type === "text-delta") out += chunk.text;
      else if (chunk.type === "finish" && (chunk.reason.kind === "error" || chunk.reason.kind === "aborted")) {
        failure = `${chunk.reason.kind}: ${JSON.stringify(chunk.reason.failure?.message ?? "")}`;
      }
    }
    if (out === "" && failure !== null) throw new LlmUnavailable("stream-failed", `宿主生成流中断（${failure}）`);
    return out;
  });
}
async function directComplete(route, conn, key, input, timeoutMs) {
  const isAnthropic = conn.api === "anthropic-messages" || conn.api === "anthropic";
  const url = conn.baseURL.replace(/\/$/, "") + (isAnthropic ? "/v1/messages" : "/chat/completions");
  const headers = { "Content-Type": "application/json" };
  const maxTokens = input.maxTokens ?? DIRECT_DEFAULT_MAX_TOKENS;
  let body;
  if (isAnthropic) {
    if (key !== null) {
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    }
    const budgetTokens = Math.min(2048, maxTokens - 1);
    body = {
      model: route.model,
      max_tokens: maxTokens,
      thinking: { type: "enabled", budget_tokens: budgetTokens },
      system: input.system,
      messages: [{ role: "user", content: input.prompt }]
    };
  } else {
    if (key !== null) headers["Authorization"] = `Bearer ${key}`;
    body = {
      model: route.model,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.prompt }
      ],
      max_tokens: maxTokens
    };
  }
  let resp;
  try {
    resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw toUnavailable(e);
  }
  if (!resp.ok) {
    throw new LlmUnavailable("stream-failed", `provider ${resp.status}: ${await resp.text().catch(() => "")}`.slice(0, 200));
  }
  const d = await resp.json();
  if ("content" in d && Array.isArray(d.content)) {
    return d.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  }
  const m = d.choices?.[0]?.message;
  const content = m?.content;
  return content !== void 0 && content.trim() !== "" ? content : m?.reasoning_content ?? "";
}
function resolveChain(ctx, duty, opts) {
  const levels = [];
  const peek = peekDefaultRoute(ctx);
  const llm = peekLlm(ctx);
  const hsReasons = [];
  if (peek.reason) hsReasons.push(peek.reason);
  if (!llm) hsReasons.push("宿主模型服务未加载（本环境没有可用的模型服务）");
  levels.push({
    level: "host-service",
    ok: Boolean(peek.route && llm),
    ...peek.route && llm ? { route: peek.route } : {},
    ...hsReasons.length > 0 ? { reason: hsReasons.join("；") } : {}
  });
  try {
    const yamlText = readFileSync2(opts.settingsPath ?? DSH_SETTINGS_PATH, "utf8");
    const route = readDefaultModelFromSettings(yamlText);
    if (!route) {
      levels.push({ level: "direct", ok: false, reason: "settings.yaml 无 agent-default-model 行" });
    } else {
      const conn = readProviderConnection(yamlText, route.provider);
      if (!conn) {
        levels.push({ level: "direct", ok: false, reason: `settings 无 provider 节或缺 baseURL：${route.provider}` });
      } else {
        const key = resolveApiKey(conn.apiKeyEnv, process.env, opts.credentialsPath ?? DSH_CREDENTIALS_PATH);
        levels.push(key === null ? { level: "direct", ok: false, reason: `key 未配置（${conn.apiKeyEnv || "无 apiKeyEnv"}）` } : { level: "direct", ok: true, route, conn, key });
      }
    }
  } catch (e) {
    console.error("[spyhop] llm 直连级：宿主设置读取失败", opts.settingsPath ?? DSH_SETTINGS_PATH, String(e));
    levels.push({ level: "direct", ok: false, reason: "宿主设置文件不可读，直连级不可用（宿主模型服务不受影响）" });
  }
  const dutyBaseURL = trimNonEmpty(duty.dutyBaseURL);
  const dutyModel = trimNonEmpty(duty.dutyModel);
  if (!dutyBaseURL || !dutyModel) {
    levels.push({ level: "config", ok: false, reason: "插件 config 未配置 dutyBaseURL/dutyModel（留空则不启用 config 级）" });
  } else {
    const apiKeyEnv = trimNonEmpty(duty.dutyApiKeyEnv) ?? "";
    let key;
    try {
      key = resolveApiKey(apiKeyEnv, process.env, opts.credentialsPath ?? DSH_CREDENTIALS_PATH);
    } catch (e) {
      levels.push({ level: "config", ok: false, reason: `插件 config 的 key 读取失败（dutyApiKeyEnv=${apiKeyEnv}）` });
      return levels;
    }
    levels.push(key === null ? { level: "config", ok: false, reason: `duty key 未配置（dutyApiKeyEnv=${apiKeyEnv}）` } : {
      level: "config",
      ok: true,
      route: { provider: trimNonEmpty(duty.dutyProvider) ?? "duty", model: dutyModel },
      conn: { baseURL: dutyBaseURL, api: trimNonEmpty(duty.dutyApi) ?? void 0, apiKeyEnv },
      key
    });
  }
  return levels;
}
function createLlmGateway(ctx, config, opts = {}) {
  const duty = {
    dutyProvider: config?.dutyProvider,
    dutyModel: config?.dutyModel,
    dutyBaseURL: config?.dutyBaseURL,
    dutyApiKeyEnv: config?.dutyApiKeyEnv,
    dutyApi: config?.dutyApi
  };
  async function executeLevel(lvl, input, timeoutMs) {
    const route = lvl.route;
    return lvl.level === "host-service" ? await hostServiceComplete(ctx, peekLlm(ctx), route, input, timeoutMs) : await directComplete(route, lvl.conn, lvl.key ?? null, input, timeoutMs);
  }
  async function generateText(input) {
    const timeoutMs = input.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    if (llmDisabled()) {
      return { via: "unavailable", degradation: ["switch-off: ARCHMAP_LLM=0——LLM 通道层整体关闭"] };
    }
    const levels = resolveChain(ctx, duty, opts);
    const degradation = [];
    for (const lvl of levels) {
      if (!lvl.ok) {
        degradation.push(`${lvl.level}: ${lvl.reason}`);
        continue;
      }
      const route = lvl.route;
      try {
        const text = await executeLevel(lvl, input, timeoutMs);
        if (text.trim() !== "") return { text, provider: route.provider, model: route.model, via: lvl.level };
        degradation.push(`${lvl.level}: 空响应`);
      } catch (e) {
        const u = toUnavailable(e);
        degradation.push(`${lvl.level}: [${u.stage}] ${u.reason}`);
      }
    }
    return { via: "unavailable", degradation };
  }
  async function generateTextVia(level, input) {
    const timeoutMs = input.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    if (llmDisabled()) {
      return { via: "unavailable", degradation: ["switch-off: ARCHMAP_LLM=0——LLM 通道层整体关闭"] };
    }
    const levels = resolveChain(ctx, duty, opts);
    const lvl = levels.find((l) => l.level === level);
    if (!lvl) {
      return { via: "unavailable", degradation: [`${level}: 未知通道级`] };
    }
    if (!lvl.ok) {
      return { via: "unavailable", degradation: [`${level}: ${lvl.reason ?? "该级不可用"}`] };
    }
    const route = lvl.route;
    try {
      const text = await executeLevel(lvl, input, timeoutMs);
      if (text.trim() === "") return { via: "unavailable", degradation: [`${level}: 空响应`] };
      return { text, provider: route.provider, model: route.model, via: lvl.level };
    } catch (e) {
      const u = toUnavailable(e);
      return { via: "unavailable", degradation: [`${level}: [${u.stage}] ${u.reason}`] };
    }
  }
  function llmStatus() {
    if (llmDisabled()) {
      return { enabled: false, via: "unavailable", route: null, levels: [], reasons: ["ARCHMAP_LLM=0——LLM 通道层整体关闭"] };
    }
    const levels = resolveChain(ctx, duty, opts);
    const first = levels.find((l) => l.ok);
    return {
      enabled: true,
      via: first?.level ?? "unavailable",
      route: first?.route ?? null,
      levels: levels.map(({ level, ok, reason, route }) => ({
        level,
        ok,
        ...reason !== void 0 ? { reason } : {},
        ...route !== void 0 ? { route } : {}
      })),
      reasons: levels.filter((l) => !l.ok && l.reason !== void 0).map((l) => `${l.level}: ${l.reason}`)
    };
  }
  return { generateText, generateTextVia, llmStatus };
}

// src/orchestrate.ts
import { Buffer as Buffer2 } from "node:buffer";
var GENERATE_PRODUCE_KERNEL_PATH = "/api/generate/produce";
var MAX_FEATURES = 64;
var MAX_FLOW_EDGES = 128;
var RAW_TEXT_LIMIT = 2e4;
var OrchestrateHttpError = class extends Error {
  status;
  code;
  body;
  constructor(status, code, message, body) {
    super(message);
    this.name = "OrchestrateHttpError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
};
function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str(v) {
  return typeof v === "string" ? v : "";
}
function asSeed(data) {
  return isRecord(data) ? data : {};
}
var EDGE_FROM_KEY = ["f", "r", "o", "m"].join("");
var EDGE_TO_KEY = "to";
function buildGenerateSystem() {
  return [
    "你是仓库功能建模助手：把给定的项目结构种子（文件树、现有功能档案、流程边、文档、坑、验收条目）归纳成「功能聚簇 + 功能流程」提案。",
    "先给种子判型（主线工作流 / 组件协作 / 数据流转，取最贴切的一种），再按该型的自然先后顺序排布功能与流程边。",
    "粒度标准：一个功能 = 用户可感知的一个完整行为闭环（从用户的一个动作到看得见的结果）；不要把单个函数或一行代码当功能，也不要把互不相干的闭环捆成一个功能。",
    "组织原则：一条主线闭环优先，功能数量宁精勿滥（以 8-12 个为宜）；支线功能挂在最相关的功能旁；每条流程边写白话 label 表达真实的先后或触发关系；不确定的不要编。",
    "硬规则：",
    "- features[].files 只能从种子给出的文件树路径里选，绝不发明路径；",
    "- flowEdges 的 from/to 写功能名（新功能）或现有功能的 id/名称，端点必须是真实存在的功能；",
    "- 只输出一个 JSON 对象，不要输出解释、注释或 markdown 围栏。JSON 形状：",
    `{"features":[{"name":"功能名","description":"一句话说明这个闭环","files":["相对路径"]}],"flowEdges":[{"${EDGE_FROM_KEY}":"功能名或现有功能id","${EDGE_TO_KEY}":"功能名或现有功能id","label":"白话先后关系"}],"rationale":"一两句聚簇理由"}`
  ].join("\n");
}
function buildGeneratePrompt(seed) {
  const lines = [];
  lines.push(`项目：${str(seed.project) || "（未知）"}（initialized=${seed.initialized === true ? "true" : "false"}）`);
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const entries = Array.isArray(tree.entries) ? tree.entries : [];
  lines.push(`文件树（共 ${str(tree.totalFiles) || "?"} 个文件 / ${str(tree.totalDirs) || "?"} 个目录，深度上限 ${str(tree.maxDepth) || "?"}、条目上限 ${str(tree.maxEntries) || "?"}${tree.truncated === true ? "；已截断，下面列表不完整" : ""}）：`);
  for (const e of entries) {
    const p = str(e?.path);
    if (p === "") continue;
    lines.push(`  ${e?.kind === "dir" ? "[目录] " : ""}${p}`);
  }
  const feats = Array.isArray(seed.features) ? seed.features : [];
  if (feats.length > 0) {
    lines.push("现有功能档案（id｜名称｜挂载文件｜说明）：");
    for (const f of feats) {
      const files = Array.isArray(f?.files) ? f.files.filter((x) => typeof x === "string").join("、") : "";
      lines.push(`  ${str(f?.id)}｜${str(f?.name)}｜${files || "（无）"}｜${str(f?.note)}`);
    }
  } else {
    lines.push("现有功能档案：无（这是一个还没有功能档案的项目，请从文件树归纳第一稿）。");
  }
  const edges = Array.isArray(seed.flowEdges) ? seed.flowEdges : [];
  if (edges.length > 0) {
    lines.push(`现有流程边：${edges.map((e) => `${str(e?.from) || "?"}→${str(e?.to) || "?"}`).join("；")}`);
  }
  const docs = Array.isArray(seed.docs) ? seed.docs : [];
  if (docs.length > 0) {
    lines.push(`相关文档：${docs.map((d) => `${str(d?.title)}（${str(d?.type)}，归属 ${Array.isArray(d?.features) ? d.features.join("/") : ""}）`).join("；")}`);
  }
  const pits = Array.isArray(seed.pits) ? seed.pits : [];
  if (pits.length > 0) {
    lines.push(`在册的坑：${pits.map((p) => `${str(p?.id)} ${str(p?.title)}（${str(p?.state)}）`).join("；")}`);
  }
  const acc = Array.isArray(seed.acceptance) ? seed.acceptance : [];
  if (acc.length > 0) {
    lines.push(`验收条目：${acc.map((a) => `[${str(a?.feature)}] ${str(a?.text)}（${str(a?.level)}）`).join("；")}`);
  }
  lines.push("请按系统提示的粒度标准与 JSON 形状，输出这份项目的功能聚簇与功能流程提案。");
  return lines.join("\n");
}
function repairTruncatedJson(text) {
  const start = text.indexOf("{");
  if (start < 0) return null;
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let p = start; p < text.length; p++) {
    const c = text[p];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") {
      if (stack[stack.length - 1] !== c) return null;
      stack.pop();
    }
  }
  let out = text.slice(start);
  if (inStr) out += '"';
  while (stack.length > 0) out += stack.pop();
  return out;
}
function parseLlmJson(raw) {
  const text = raw.trim();
  if (text === "") return { ok: false, reason: "LLM 返回空文本" };
  const fence = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  const attempts = [text];
  if (fence) attempts.push(fence[1].trim());
  const i = text.indexOf("{");
  const j = text.lastIndexOf("}");
  if (i >= 0 && j > i) attempts.push(text.slice(i, j + 1));
  if (fence) {
    const fi = fence[1].indexOf("{");
    const fj = fence[1].lastIndexOf("}");
    if (fi >= 0 && fj > fi) attempts.push(fence[1].slice(fi, fj + 1));
  }
  for (const a of attempts) {
    try {
      return { ok: true, value: JSON.parse(a) };
    } catch {
    }
  }
  const repaired = repairTruncatedJson(text);
  if (repaired !== null) {
    try {
      return { ok: true, value: JSON.parse(repaired) };
    } catch {
    }
  }
  return { ok: false, reason: "返回文本不是可解析的 JSON（已尝试去除 markdown 围栏、截取 JSON 段、截断补平）" };
}
function validateGenerateDraft(value, seed) {
  const fileIndex = /* @__PURE__ */ new Set();
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const entries = Array.isArray(tree.entries) ? tree.entries : [];
  for (const e of entries) {
    if (isRecord(e) && e.kind === "file" && typeof e.path === "string" && e.path !== "") fileIndex.add(e.path);
  }
  const endpoints = /* @__PURE__ */ new Set();
  const feats = Array.isArray(seed.features) ? seed.features : [];
  for (const f of feats) {
    if (isRecord(f)) {
      if (typeof f.id === "string" && f.id !== "") endpoints.add(f.id);
      if (typeof f.name === "string" && f.name.trim() !== "") endpoints.add(f.name.trim());
    }
  }
  const validation = { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 };
  const out = { features: [], flowEdges: [], rationale: null, validation };
  if (!isRecord(value)) return out;
  const rawFeatures = Array.isArray(value.features) ? value.features : [];
  for (const item of rawFeatures) {
    if (out.features.length >= MAX_FEATURES) {
      validation.droppedFeatures++;
      continue;
    }
    if (!isRecord(item) || typeof item.name !== "string" || item.name.trim() === "") {
      validation.droppedFeatures++;
      continue;
    }
    const rawFiles = Array.isArray(item.files) ? item.files : [];
    const files = [];
    const seen = /* @__PURE__ */ new Set();
    for (const f of rawFiles) {
      if (typeof f !== "string" || f.trim() === "" || !fileIndex.has(f.trim()) || seen.has(f.trim())) {
        validation.droppedFiles++;
        continue;
      }
      seen.add(f.trim());
      files.push(f.trim());
    }
    out.features.push({
      name: item.name.trim(),
      description: typeof item.description === "string" ? item.description.trim() : "",
      files
    });
  }
  for (const f of out.features) endpoints.add(f.name);
  const rawEdges = Array.isArray(value.flowEdges) ? value.flowEdges : [];
  const edgeSeen = /* @__PURE__ */ new Set();
  for (const item of rawEdges) {
    if (out.flowEdges.length >= MAX_FLOW_EDGES) {
      validation.droppedEdges++;
      continue;
    }
    if (!isRecord(item)) {
      validation.droppedEdges++;
      continue;
    }
    const from = typeof item.from === "string" ? item.from.trim() : "";
    const to = typeof item.to === "string" ? item.to.trim() : "";
    if (from === "" || to === "" || !endpoints.has(from) || !endpoints.has(to)) {
      validation.droppedEdges++;
      continue;
    }
    const key = `${from}\0${to}`;
    if (edgeSeen.has(key)) {
      validation.droppedEdges++;
      continue;
    }
    edgeSeen.add(key);
    const label = typeof item.label === "string" ? item.label.trim().slice(0, 4096) : "";
    out.flowEdges.push(label !== "" ? { from, to, label } : { from, to });
  }
  if (typeof value.rationale === "string" && value.rationale.trim() !== "") out.rationale = value.rationale.trim();
  return out;
}
function expectKernelJson(res, what) {
  let data;
  try {
    data = JSON.parse(res.body.toString("utf8"));
  } catch {
    data = void 0;
  }
  if (res.status >= 200 && res.status < 300 && isRecord(data)) return data;
  const err = isRecord(data) && isRecord(data.error) ? data.error : null;
  const code = err && typeof err.code === "string" ? err.code : "kernel_error";
  const message = err && typeof err.message === "string" ? err.message : `内核 ${what} 返回 HTTP ${res.status}`;
  throw new OrchestrateHttpError(res.status, code, message);
}
async function orchestrateGenerate(deps, input) {
  const status = deps.gateway.llmStatus();
  if (!status.enabled) {
    throw new OrchestrateHttpError(
      503,
      "llm_off",
      "LLM 通道已关闭：本次以 ARCHMAP_LLM=0 启动，全部 AI 生成路径已停用（引擎与画布的确定性功能不受影响）。要恢复生成，请在 dsh 启动环境去掉该设置后重启。",
      { via: "unavailable", reasons: ["ARCHMAP_LLM=0——LLM 通道层整体关闭"] }
    );
  }
  if (status.via === "unavailable") {
    throw new OrchestrateHttpError(
      503,
      "llm_unavailable",
      `LLM 通道当前不可用（模型解析三级降级链全败）：${status.reasons.join("；")}`,
      { via: "unavailable", reasons: status.reasons }
    );
  }
  const seedRes = await deps.kernel.forward({ method: "GET", path: `/api/generate/seed?project=${encodeURIComponent(input.project)}` });
  const seed = asSeed(expectKernelJson(seedRes, "generate/seed"));
  const system = buildGenerateSystem();
  const prompt = buildGeneratePrompt(seed);
  const gen = await deps.gateway.generateText({
    system,
    prompt,
    ...input.timeoutMs !== void 0 ? { timeoutMs: input.timeoutMs } : {}
  });
  if (gen.via === "unavailable" || gen.text === void 0) {
    const chain = gen.degradation ?? [];
    throw new OrchestrateHttpError(
      503,
      "llm_unavailable",
      `LLM 生成失败（降级链逐级尝试后仍无产出）：${chain.join("；")}`,
      { via: "unavailable", reasons: chain }
    );
  }
  const parsed = parseLlmJson(gen.text);
  const draft = parsed.ok ? validateGenerateDraft(parsed.value, seed) : { features: [], flowEdges: [], rationale: null, validation: { droppedFeatures: 0, droppedFiles: 0, droppedEdges: 0 } };
  const tree = isRecord(seed.tree) ? seed.tree : {};
  const title = parsed.ok ? `AI 功能图候选：${draft.features.length} 个功能 + ${draft.flowEdges.length} 条流程边` : "AI 功能图候选（解析失败，原文附后待人工查看）";
  const rawText = gen.text;
  const raw = rawText.length > RAW_TEXT_LIMIT ? `${rawText.slice(0, RAW_TEXT_LIMIT)}
…（原文超 ${RAW_TEXT_LIMIT} 字符已截断）` : rawText;
  const payload = {
    features: draft.features,
    flowEdges: draft.flowEdges,
    ...draft.rationale !== null ? { rationale: draft.rationale } : {},
    ...parsed.ok ? {} : { parseError: parsed.reason, raw },
    meta: {
      source: "dsh-spyhop/generate-produce",
      via: gen.via,
      ...gen.provider !== void 0 ? { provider: gen.provider } : {},
      ...gen.model !== void 0 ? { model: gen.model } : {},
      validation: draft.validation,
      seedTruncated: tree.truncated === true
    }
  };
  const subRes = await deps.kernel.forward({
    method: "POST",
    path: "/api/inbox/submit",
    body: Buffer2.from(JSON.stringify({ project: input.project, kind: "generate", title, payload, by: "dsh-spyhop" }), "utf8"),
    contentType: "application/json"
  });
  const sub = expectKernelJson(subRes, "inbox/submit");
  const candidateId = typeof sub.id === "string" ? sub.id : null;
  return {
    ok: true,
    project: input.project,
    candidateId,
    features: draft.features.length,
    flowEdges: draft.flowEdges.length,
    via: gen.via,
    ...gen.model !== void 0 ? { model: gen.model } : {},
    ...status.reasons.length > 0 ? { degradation: status.reasons } : {},
    parseFailed: !parsed.ok,
    ...parsed.ok ? {} : { parseError: parsed.reason }
  };
}

// src/review.ts
import { Buffer as Buffer3 } from "node:buffer";
var REVIEW_PRODUCE_KERNEL_PATH = "/api/review/produce";
var REVIEW_NOTICE = "模型复核参考·不是验收依据";
var REVIEW_BY = "模型复核";
var RAW_TEXT_LIMIT2 = 2e4;
var REVIEW_SINGLE_MSG = "当前只有一个可用模型通道，没法换模型给意见";
var REVIEW_BUSY_MSG = "上一条模型复核请求仍在执行，请待其完成后再发起";
var CRITERIA_LIMIT = 64;
var CRITERION_TEXT_LIMIT = 2e3;
var CHANGED_FILES_LIMIT = 200;
function isRecord2(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str2(v) {
  return typeof v === "string" ? v : "";
}
function strList(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x !== "") : [];
}
function optStr(v) {
  return typeof v === "string" && v.trim() !== "" ? v : void 0;
}
function normalizeCriteria(v) {
  if (!Array.isArray(v)) return void 0;
  const rows = v.filter(isRecord2);
  const kept = rows.slice(0, CRITERIA_LIMIT).map((c) => {
    const check = optStr(c.check);
    const note = optStr(c.note);
    const rawText = str2(c.text);
    return {
      ref: str2(c.ref),
      text: rawText.length > CRITERION_TEXT_LIMIT ? `${rawText.slice(0, CRITERION_TEXT_LIMIT)}…（原文超长已截断）` : rawText,
      level: str2(c.level),
      ...check !== void 0 ? { check } : {},
      state: str2(c.state),
      ...note !== void 0 ? { note } : {}
    };
  });
  return { rows: kept, extra: Math.max(0, rows.length - CRITERIA_LIMIT) };
}
function normalizeReviewContent(raw) {
  const rec = isRecord2(raw) ? raw : {};
  const progress = Array.isArray(rec.progress) ? rec.progress.filter(isRecord2).map((p) => ({
    at: str2(p.at),
    actor: str2(p.actor),
    sum: str2(p.sum),
    files: strList(p.files)
  })) : [];
  const evidence = Array.isArray(rec.evidence) ? rec.evidence.filter(isRecord2).map((e) => {
    const ref = optStr(e.ref);
    return {
      cmd: str2(e.cmd),
      exit: typeof e.exit === "number" && Number.isFinite(e.exit) ? e.exit : null,
      at: str2(e.at),
      note: str2(e.note),
      ...ref !== void 0 ? { ref } : {}
    };
  }) : [];
  const change = isRecord2(rec.change) ? { summary: str2(rec.change.summary), added: strList(rec.change.added), removed: strList(rec.change.removed) } : null;
  const criteria = normalizeCriteria(rec.criteria);
  const agent = optStr(rec.agent);
  const allFiles = Array.isArray(rec.changedFiles) ? strList(rec.changedFiles) : void 0;
  const changedFiles = allFiles === void 0 ? void 0 : allFiles.slice(0, CHANGED_FILES_LIMIT);
  const filesExtra = allFiles === void 0 ? 0 : Math.max(0, allFiles.length - CHANGED_FILES_LIMIT);
  return {
    taskId: str2(rec.taskId),
    taskTitle: str2(rec.taskTitle),
    taskBody: str2(rec.taskBody),
    progress,
    evidence,
    change,
    ...agent !== void 0 ? { agent } : {},
    ...Array.isArray(rec.planned) ? { planned: strList(rec.planned) } : {},
    ...Array.isArray(rec.actual) ? { actual: strList(rec.actual) } : {},
    ...criteria ? { criteria: criteria.rows } : {},
    ...criteria && criteria.extra > 0 ? { criteriaExtra: criteria.extra } : {},
    ...changedFiles !== void 0 ? { changedFiles } : {},
    ...filesExtra > 0 ? { changedFilesExtra: filesExtra } : {}
  };
}
function reviewBasisOf(content) {
  const last = content.evidence[content.evidence.length - 1];
  return {
    evidence: content.evidence.length,
    progress: content.progress.length,
    criteria: (content.criteria?.length ?? 0) + (content.criteriaExtra ?? 0),
    files: (content.changedFiles?.length ?? 0) + (content.changedFilesExtra ?? 0),
    structural: content.change !== null,
    evidenceAt: last ? last.at : ""
  };
}
function pickReviewChannel(status) {
  if (!status.enabled || status.via === "unavailable") return null;
  const active = status.route;
  const alts = status.levels.filter((l) => l.ok && l.level !== status.via && l.route !== void 0);
  for (const l of alts) {
    const r = l.route;
    if (active === null || r.provider !== active.provider || r.model !== active.model) {
      return { level: l.level, route: r };
    }
  }
  return null;
}
function buildReviewSystem() {
  return [
    "你是软件改动的复核助手：对一次待验收的改动给「第二意见」——这是参考意见，不是验收结论（验收由测试复跑判定，不由你决定）。",
    "读完用户给的材料（任务正文、证据清单、改动摘要）后，输出恰好三段的 JSON 对象：",
    '{"agree":"同意的部分：哪些证据站得住、哪些改动方向对","concerns":"顾虑的部分：证据缺口、风险、说不清的地方","suggestions":"建议的部分：具体可执行的跟进动作；拿不准就写拿不准"}',
    "硬规则：",
    "- 三段都用中文白话写，每段一到五句话；读的人是做这单活的人和验收的人；",
    "- 只依据给定材料发言，材料里没有的不要编；看不出来就如实说看不出来；",
    "- 材料里列了验收条目时，逐条对照：证据清单和改动有没有覆盖到每一条；没覆盖到、或条目现在不是「通过」的，在顾虑段点名是哪一条（编号照抄）；",
    "- 计划影响的功能和实际影响的功能对不上的，在顾虑段指出来；",
    "- 不下验收结论（不说「通过」「不通过」这类判定，也不逐条判验收条目过没过），只给参考意见；",
    "- 只输出一个 JSON 对象，不要输出解释、注释或 markdown 围栏。"
  ].join("\n");
}
function buildReviewPrompt(content) {
  const lines = [];
  lines.push(`任务：${content.taskTitle || "（没给标题）"}（编号 ${content.taskId || "（没给编号）"}）`);
  if (content.agent !== void 0) lines.push(`经办：${content.agent}`);
  if (content.planned !== void 0 && content.planned.length > 0) {
    lines.push(`计划影响的功能：${content.planned.join("、")}`);
  }
  if (content.actual !== void 0 && content.actual.length > 0) {
    lines.push(`实际影响的功能：${content.actual.join("、")}`);
  }
  lines.push("任务正文：");
  lines.push(content.taskBody.trim() !== "" ? content.taskBody : "（任务书正文为空）");
  lines.push("");
  if (content.criteria !== void 0) {
    const total = content.criteria.length + (content.criteriaExtra ?? 0);
    lines.push(`这单活要覆盖的验收条目（共 ${total} 条——交付要对得上每一条）：`);
    if (total === 0) {
      lines.push("  （这单活没有声明要覆盖的验收条目）");
    } else {
      for (const c of content.criteria) {
        if (c.text === "") {
          lines.push(`  - ${c.ref || "（没给编号）"}：${c.note || "条目原文读不到（如实标注）"}`);
          continue;
        }
        const parts = [`${c.ref || "（没给编号）"}（${c.level || "单元级"}）：${c.text}`];
        if (c.check !== void 0) parts.push(`体检命令：${c.check}`);
        parts.push(`现在的结论：${c.state || "读不到"}`);
        lines.push(`  - ${parts.join(" ｜ ")}`);
      }
      if ((content.criteriaExtra ?? 0) > 0) {
        lines.push(`  - （还有 ${content.criteriaExtra} 条没列出——材料封顶 ${CRITERIA_LIMIT} 条，如实标注）`);
      }
    }
    lines.push("");
  }
  lines.push(`证据清单一 · 干活进度上报流（共 ${content.progress.length} 条，过程记录不是完工证据）：`);
  if (content.progress.length > 0) {
    for (const p of content.progress) {
      const at = p.at.replace("T", " ").slice(0, 16);
      const files = p.files.length > 0 ? `，改了这些文件：${p.files.join("、")}` : "";
      lines.push(`  - ${at} · ${p.actor || "（没署名）"} · ${p.sum}${files}`);
    }
  } else {
    lines.push("  （这次没有实时上报）");
  }
  lines.push(`证据清单二 · 提交的完工证据（共 ${content.evidence.length} 条，机器逐条复跑全过才落档）：`);
  if (content.evidence.length > 0) {
    for (const e of content.evidence) {
      const exit = e.exit === null ? "无" : String(e.exit);
      const ref = e.ref !== void 0 ? `对应声明 ${e.ref}；` : "";
      lines.push(`  - ${e.cmd}（${ref}复跑退出码 ${exit}，运行记录引用：${e.note || "（没给引用）"}）`);
    }
  } else {
    lines.push("  （还没有落档的完工证据）");
  }
  if (content.changedFiles !== void 0 && content.changedFiles.length + (content.changedFilesExtra ?? 0) > 0) {
    const total = content.changedFiles.length + (content.changedFilesExtra ?? 0);
    const extra = (content.changedFilesExtra ?? 0) > 0 ? `（另有 ${content.changedFilesExtra} 个没列出——材料封顶 ${CHANGED_FILES_LIMIT} 个，如实标注）` : "";
    lines.push(`改动文件（共 ${total} 个）：${content.changedFiles.join("、")}${extra}`);
  }
  lines.push("改动摘要（这次改动的结构变化——「改动前→改动后」联系对照）：");
  if (content.change !== null) {
    lines.push(`  ${content.change.summary || "（没有摘要）"}`);
    if (content.change.added.length > 0) lines.push(`  新加的联系：${content.change.added.join("；")}`);
    if (content.change.removed.length > 0) lines.push(`  断掉的联系：${content.change.removed.join("；")}`);
  } else {
    lines.push("  （这次改动的结构对照没取到，按任务正文与证据判断）");
  }
  lines.push("请按系统提示的 JSON 形状给出三段参考意见（agree/concerns/suggestions）。");
  return lines.join("\n");
}
function validateReviewDraft(value) {
  const out = { agree: "", concerns: "", suggestions: "" };
  if (!isRecord2(value)) return out;
  const pick = (k) => {
    const v = value[k];
    if (typeof v === "string") out[k] = v.trim().slice(0, 8e3);
  };
  pick("agree");
  pick("concerns");
  pick("suggestions");
  return out;
}
var inFlight = /* @__PURE__ */ new Set();
function expectKernelJson2(res, what) {
  let data;
  try {
    data = JSON.parse(res.body.toString("utf8"));
  } catch {
    data = void 0;
  }
  if (res.status >= 200 && res.status < 300 && isRecord2(data)) return data;
  const err = isRecord2(data) && isRecord2(data.error) ? data.error : null;
  const code = err && typeof err.code === "string" ? err.code : "kernel_error";
  const message = err && typeof err.message === "string" ? err.message : `内核 ${what} 返回 HTTP ${res.status}`;
  throw new OrchestrateHttpError(res.status, code, message);
}
async function orchestrateReview(deps, input) {
  const key = `${input.project} ${input.task}`;
  if (inFlight.has(key)) {
    throw new OrchestrateHttpError(409, "review_busy", REVIEW_BUSY_MSG);
  }
  inFlight.add(key);
  try {
    const status = deps.gateway.llmStatus();
    if (!status.enabled) {
      throw new OrchestrateHttpError(
        503,
        "llm_off",
        "模型通道已关闭：本次启动停用了全部模型功能，没法换模型给意见（看板与档案等其余功能不受影响）。",
        { via: "unavailable", reasons: ["ARCHMAP_LLM=0——LLM 通道层整体关闭"] }
      );
    }
    const choice = pickReviewChannel(status);
    if (choice === null) {
      throw new OrchestrateHttpError(503, "single_channel", REVIEW_SINGLE_MSG, {
        via: status.via,
        reasons: status.reasons
      });
    }
    const system = buildReviewSystem();
    const prompt = buildReviewPrompt(input.content);
    const gen = await deps.gateway.generateTextVia(choice.level, {
      system,
      prompt,
      ...input.timeoutMs !== void 0 ? { timeoutMs: input.timeoutMs } : {}
    });
    if (gen.via === "unavailable" || gen.text === void 0) {
      const chain = gen.degradation ?? [];
      throw new OrchestrateHttpError(
        503,
        "llm_unavailable",
        `另一模型本次未产出意见：${chain.join("；")}。可重试。`,
        { via: "unavailable", reasons: chain }
      );
    }
    const parsed = parseLlmJson(gen.text);
    const draft = parsed.ok ? validateReviewDraft(parsed.value) : { agree: "", concerns: "", suggestions: "" };
    const parseFailed = !parsed.ok;
    const raw = gen.text.length > RAW_TEXT_LIMIT2 ? `${gen.text.slice(0, RAW_TEXT_LIMIT2)}
…（原文超 ${RAW_TEXT_LIMIT2} 字符已截断）` : gen.text;
    const taskTitle = input.content.taskTitle || input.task;
    const payload = {
      notice: REVIEW_NOTICE,
      task: input.task,
      taskTitle,
      opinion: draft,
      ...parseFailed ? { parseFailed: true, raw } : {},
      meta: {
        channel: gen.via,
        ...gen.provider !== void 0 ? { provider: gen.provider } : {},
        ...gen.model !== void 0 ? { model: gen.model } : {}
      },
      // 意见基于当时的材料（交叉复核对标补强，只加）：读的人看得出意见是对着哪一版证据说的。
      basis: reviewBasisOf(input.content)
    };
    const subRes = await deps.kernel.forward({
      method: "POST",
      path: "/api/inbox/submit",
      body: Buffer3.from(JSON.stringify({
        project: input.project,
        kind: "review",
        title: `第二意见：${taskTitle}`,
        payload,
        by: REVIEW_BY
      }), "utf8"),
      contentType: "application/json"
    });
    const sub = expectKernelJson2(subRes, "inbox/submit");
    return {
      ok: true,
      project: input.project,
      task: input.task,
      candidateId: typeof sub.id === "string" ? sub.id : null,
      channel: gen.via,
      ...gen.model !== void 0 ? { model: gen.model } : {},
      parseFailed,
      notice: REVIEW_NOTICE
    };
  } finally {
    inFlight.delete(key);
  }
}

// src/static.ts
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};
function injectDemoScript(html, demoPathJson) {
  const tag = `<script>window.__spyhopDemoProject=${demoPathJson};</script>`;
  const i = html.toLowerCase().indexOf("</head>");
  return i === -1 ? tag + html : html.slice(0, i) + tag + html.slice(i);
}
function resolveStatic(webDir, rel) {
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const parts = decoded.split("/").filter((p) => p !== "");
  if (parts.some((p) => p === "." || p === ".." || p.includes(":"))) return null;
  const root = resolve(webDir);
  const file = resolve(root, parts.length ? parts.join("/") : "index.html");
  if (!file.startsWith(root + sep)) return null;
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime) return null;
  return { file, mime, immutable: parts[0] === "assets" };
}
async function serveStatic(request, response, webDir, rel, demoPath) {
  const hit = resolveStatic(webDir, rel);
  if (!hit) {
    sendError(response, 404, "not_found", `ui 资源不存在：${rel}`);
    return;
  }
  let body;
  try {
    body = await readFile(hit.file);
  } catch {
    sendError(response, 404, "not_found", `ui 资源不存在：${rel}`);
    return;
  }
  if (demoPath && hit.file.endsWith("index.html") && request.method !== "HEAD") {
    body = Buffer.from(injectDemoScript(body.toString("utf8"), JSON.stringify(demoPath)), "utf8");
  }
  response.writeHead(200, {
    "content-type": hit.mime,
    "content-length": String(body.length),
    "cache-control": hit.immutable ? "public, max-age=31536000, immutable" : "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(request.method === "HEAD" ? void 0 : body);
}

// src/index.ts
var name = "dsh-spyhop";
var APP_PREFIX = "/dsh-spyhop/app";
var API_PREFIX = "/dsh-spyhop/api";
var APP_API_PREFIX = `${APP_PREFIX}/api`;
var MAX_BODY_BYTES = 16 * 1024 * 1024;
var LLM_STATUS_KERNEL_PATH = "/api/generate/llmstatus";
var EVENT_STREAM_KERNEL_PATH = "/api/events/stream";
function pluginRoot() {
  return join3(dirname(fileURLToPath(import.meta.url)), "..");
}
function resolveDemoProjectPath(env = process.env) {
  const candidates = [
    env.ARCHMAP_DEMO_PROJECT,
    join3(pluginRoot(), "..", "..", "demo", "whale-notes")
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim() !== "" && existsSync2(join3(c.trim(), ".archmap", "features.json"))) {
      return c.trim();
    }
  }
  return null;
}
var latestBundledPid = null;
function spawnedKernelPid() {
  return latestBundledPid;
}
function underPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}
function kernelPath(pathname, prefix = API_PREFIX) {
  let u;
  try {
    u = new URL(`/api${pathname.slice(prefix.length)}`, "http://kernel.invalid");
  } catch {
    return null;
  }
  return u.pathname === "/api" || u.pathname.startsWith("/api/") ? u.pathname : null;
}
function handleApp(host, kernel, gateway, request, response) {
  const { pathname, search } = splitUrl(request.url);
  if (underPrefix(pathname, APP_API_PREFIX)) {
    runApi(host, kernel, gateway, request, response, APP_API_PREFIX);
    return;
  }
  if (!admitRequest(host, request, response)) return;
  if (!underPrefix(pathname, APP_PREFIX)) {
    sendError(response, 404, "not_found", `未知路径：${pathname}`);
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendError(response, 405, "method_not_allowed", `${APP_PREFIX} 只接受 GET/HEAD`);
    return;
  }
  if (pathname === APP_PREFIX) {
    response.writeHead(301, { location: `${APP_PREFIX}/${search}`, "cache-control": "no-store" });
    response.end();
    return;
  }
  void serveStatic(request, response, join3(pluginRoot(), "web"), pathname.slice(APP_PREFIX.length), resolveDemoProjectPath()).catch((e) => {
    console.error(`[dsh-spyhop] 静态资源未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    if (!response.headersSent) sendError(response, 500, "internal", "页面资源读取失败：请刷新重试；若反复出现，请把 dsh 服务端日志带给维护者。");
  });
}
function parseGenerateProduceBody(body) {
  let data;
  try {
    data = JSON.parse((body ?? Buffer.alloc(0)).toString("utf8"));
  } catch {
    throw new OrchestrateHttpError(400, "bad_json", "生成编排请求体不是合法 JSON");
  }
  const rec = typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
  const project = typeof rec.project === "string" ? rec.project.trim() : "";
  if (project === "") {
    throw new OrchestrateHttpError(400, "bad_param", "缺少 project：生成编排需要指明要生成功能图的项目路径");
  }
  const t = rec.timeoutMs;
  return {
    project,
    ...typeof t === "number" && Number.isFinite(t) && t > 0 ? { timeoutMs: t } : {}
  };
}
async function handleGenerateProduce(kernel, gateway, body, response) {
  try {
    const input = parseGenerateProduceBody(body);
    const result = await orchestrateGenerate({ kernel, gateway }, input);
    sendJson(response, 200, result);
  } catch (e) {
    if (e instanceof OrchestrateHttpError) {
      sendJson(response, e.status, { error: { code: e.code, message: e.message }, ...e.body ?? {} });
    } else if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 生成编排未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      sendError(response, 500, "internal", "生成编排遇到内部错误：请重试一次；若反复出现，请把 dsh 服务端日志带给维护者。");
    }
  }
}
function parseReviewProduceBody(body) {
  let data;
  try {
    data = JSON.parse((body ?? Buffer.alloc(0)).toString("utf8"));
  } catch {
    throw new OrchestrateHttpError(400, "bad_json", "第二意见请求体不是合法 JSON");
  }
  const rec = typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
  const project = typeof rec.project === "string" ? rec.project.trim() : "";
  if (project === "") {
    throw new OrchestrateHttpError(400, "bad_param", "缺少 project：第二意见需要指明任务所在的项目路径");
  }
  const task = typeof rec.task === "string" ? rec.task.trim() : "";
  if (task === "") {
    throw new OrchestrateHttpError(400, "bad_param", "缺少 task：第二意见需要指明是哪张工单的改动");
  }
  const t = rec.timeoutMs;
  return {
    project,
    task,
    content: normalizeReviewContent(rec.content),
    ...typeof t === "number" && Number.isFinite(t) && t > 0 ? { timeoutMs: t } : {}
  };
}
async function handleReviewProduce(kernel, gateway, body, response) {
  try {
    const input = parseReviewProduceBody(body);
    const result = await orchestrateReview({ kernel, gateway }, input);
    sendJson(response, 200, result);
  } catch (e) {
    if (e instanceof OrchestrateHttpError) {
      sendJson(response, e.status, { error: { code: e.code, message: e.message }, ...e.body ?? {} });
    } else if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 第二意见编排未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      sendError(response, 500, "internal", "第二意见遇到内部错误：请重试一次；若反复出现，请把 dsh 服务端日志带给维护者。");
    }
  }
}
async function handleEventStream(kernel, response, path) {
  let up;
  try {
    up = await kernel.forwardStream({ method: "GET", path });
  } catch (e) {
    if (e instanceof KernelProxyError) {
      sendError(response, e.status, e.code, e.message);
    } else {
      console.error(`[dsh-spyhop] 事件流代理未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      sendError(response, 500, "internal", "事件推送连接失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。");
    }
    return;
  }
  if (up.status >= 400) {
    const chunks = [];
    for await (const c of up.stream) chunks.push(c);
    const body = Buffer.concat(chunks);
    response.writeHead(up.status, {
      "content-type": up.contentType,
      "content-length": String(body.length),
      "cache-control": "no-store"
    });
    response.end(body);
    return;
  }
  response.writeHead(up.status, { "content-type": up.contentType, "cache-control": "no-store" });
  up.stream.on("error", () => response.end());
  response.on("close", () => up.stream.destroy());
  up.stream.pipe(response);
}
function handleLlmStatus(gateway, response) {
  let status;
  try {
    status = gateway.llmStatus();
  } catch (e) {
    console.error(`[dsh-spyhop] llmstatus 未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    sendError(response, 500, "internal", "生成通道状态读取失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。");
    return;
  }
  if (!status.enabled) {
    sendJson(response, 503, {
      error: { code: "llm_off", message: "生成通道已关闭：本次启动停用了全部 AI 生成路径（画布与档案等其余功能不受影响）。" },
      ...status
    });
    return;
  }
  if (status.via === "unavailable") {
    sendJson(response, 503, {
      error: { code: "llm_unavailable", message: "生成通道当前不可用：尚无可用模型服务，请在设置中配置模型后重试（画布与档案等其余功能不受影响）。" },
      ...status
    });
    return;
  }
  sendJson(response, 200, status);
}
async function handleApi(host, kernel, gateway, request, response, prefix) {
  if (!admitRequest(host, request, response)) return;
  const { pathname, search } = splitUrl(request.url);
  const kpath = underPrefix(pathname, prefix) ? kernelPath(pathname, prefix) : null;
  if (!kpath) {
    sendError(response, 404, "not_found", `未知路径：${pathname}`);
    return;
  }
  const method = request.method;
  if (method !== "GET" && method !== "POST") {
    sendError(response, 405, "method_not_allowed", `${API_PREFIX} 只代理 GET/POST`);
    return;
  }
  let body;
  if (method === "POST") {
    try {
      body = await readBody(request, MAX_BODY_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) sendError(response, 413, "payload_too_large", e.message);
      else sendError(response, 400, "bad_request", `读取请求体失败：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
  }
  if (method === "POST" && kpath === GENERATE_PRODUCE_KERNEL_PATH) {
    await handleGenerateProduce(kernel, gateway, body, response);
    return;
  }
  if (method === "POST" && kpath === REVIEW_PRODUCE_KERNEL_PATH) {
    await handleReviewProduce(kernel, gateway, body, response);
    return;
  }
  if (method === "GET" && kpath === LLM_STATUS_KERNEL_PATH) {
    handleLlmStatus(gateway, response);
    return;
  }
  if (method === "GET" && kpath === EVENT_STREAM_KERNEL_PATH) {
    await handleEventStream(kernel, response, `${kpath}${search}`);
    return;
  }
  const ct = request.headers["content-type"];
  try {
    const res = await kernel.forward({
      method,
      path: `${kpath}${search}`,
      body,
      contentType: typeof ct === "string" ? ct : void 0
    });
    response.writeHead(res.status, {
      "content-type": res.contentType,
      "content-length": String(res.body.length),
      "cache-control": "no-store"
    });
    response.end(res.body);
  } catch (e) {
    if (e instanceof KernelProxyError) sendError(response, e.status, e.code, e.message);
    else {
      console.error(`[dsh-spyhop] 代理未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      sendError(response, 500, "internal", "代理内核请求失败：本机鲸瞰服务可能没有在运行，请重试；若反复出现，请把 dsh 服务端日志带给维护者。");
    }
  }
}
function runApi(host, kernel, gateway, request, response, prefix) {
  handleApi(host, kernel, gateway, request, response, prefix).catch((e) => {
    console.error(`[dsh-spyhop] api 路由未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    if (!response.headersSent) sendError(response, 500, "internal", "页面请求处理失败：请重试；若反复出现，请把 dsh 服务端日志带给维护者。");
  });
}
function apply(ctx, config) {
  ctx.inject(["webServer"], (host) => {
    host.effect(() => {
      const gateway = createLlmGateway(ctx, config, {
        ...process.env.ARCHMAP_DSH_SETTINGS ? { settingsPath: process.env.ARCHMAP_DSH_SETTINGS } : {},
        ...process.env.ARCHMAP_DSH_CREDENTIALS ? { credentialsPath: process.env.ARCHMAP_DSH_CREDENTIALS } : {}
      });
      let bundled = null;
      let noneNote = null;
      let disposed = false;
      const log = (line, level = "info") => (level === "error" ? console.error : console.log)(`[dsh-spyhop] ${line}`);
      const chain = acquireKernel(process.env, {
        vendorExe: join3(pluginRoot(), "vendor", "archmapd.exe"),
        spawnDisabled: process.env.ARCHMAP_KERNEL_SPAWN === "0",
        log
      }).then((r) => {
        if (disposed) {
          if (r.kind === "bundled") r.child.kill();
          return;
        }
        if (r.kind === "bundled") {
          bundled = { url: r.url, child: r.child };
          latestBundledPid = r.child.pid ?? null;
          r.child.once("exit", () => {
            if (bundled?.child === r.child) {
              bundled = null;
              latestBundledPid = null;
              noneNote = "插件内置内核进程已退出——请重启 dsh、启动鲸瞰工作台桌面版，或设置 ARCHMAP_KERNEL_URL 连接远程内核。";
              log("插件内置内核进程已退出。", "error");
            }
          });
        } else if (r.kind === "none") {
          noneNote = r.note;
        }
      }).catch((e) => {
        log(`内核获取链异常：${e instanceof Error ? e.message : String(e)}`, "error");
      });
      const kernel = createKernelClient({
        discover: () => {
          if (bundled) return { url: bundled.url, source: "bundled", notes: [] };
          const base = discoverKernel(process.env);
          return noneNote ? { ...base, notes: [...base.notes, noneNote] } : base;
        },
        waitReady: () => chain
      });
      const disposers = [
        host.webServer.register({
          kind: "prefix",
          path: APP_PREFIX,
          handler: (request, response) => {
            try {
              handleApp(host, kernel, gateway, request, response);
            } catch (e) {
              console.error(`[dsh-spyhop] ui 路由未知异常：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
              if (!response.headersSent) sendError(response, 500, "internal", "页面请求处理失败：请刷新重试；若反复出现，请把 dsh 服务端日志带给维护者。");
            }
          }
        }),
        host.webServer.register({
          kind: "prefix",
          path: API_PREFIX,
          handler: (request, response) => runApi(host, kernel, gateway, request, response, API_PREFIX)
        })
      ];
      return () => {
        disposed = true;
        for (const d of disposers) d();
        kernel.close();
        if (bundled) {
          bundled.child.kill();
          bundled = null;
        }
        latestBundledPid = null;
      };
    }, "dsh-spyhop: http routes");
  });
}
export {
  API_PREFIX,
  APP_API_PREFIX,
  APP_PREFIX,
  BUNDLED_KERNEL_WINDOWS_ONLY_HINT,
  DEFAULT_KERNEL_PORT,
  DEFAULT_KERNEL_URL,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  EVENT_STREAM_KERNEL_PATH,
  GENERATE_PRODUCE_KERNEL_PATH,
  IDLE_SOCKET_MS,
  LLM_STATUS_KERNEL_PATH,
  LlmUnavailable,
  MAX_BODY_BYTES,
  OrchestrateHttpError,
  REVIEW_BUSY_MSG,
  REVIEW_NOTICE,
  REVIEW_PRODUCE_KERNEL_PATH,
  REVIEW_SINGLE_MSG,
  acquireKernel,
  apply,
  buildGeneratePrompt,
  buildGenerateSystem,
  buildReviewPrompt,
  buildReviewSystem,
  configPath,
  createKernelClient,
  createLlmGateway,
  discoverKernel,
  injectDemoScript,
  kernelPath,
  name,
  normalizeKernelUrl,
  normalizeReviewContent,
  orchestrateGenerate,
  orchestrateReview,
  parseLlmJson,
  pickFreePort,
  pickReviewChannel,
  pluginRoot,
  portAvailable,
  probeKernelHealth,
  readDefaultModelFromSettings,
  readProviderConnection,
  resolveApiKey,
  resolveDemoProjectPath,
  resolveStatic,
  reviewBasisOf,
  spawnedKernelPid,
  validateGenerateDraft,
  validateReviewDraft
};
