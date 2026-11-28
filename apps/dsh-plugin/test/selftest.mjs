// selftest.mjs —— dsh-spyhop 自测（不启动真实 dsh、不连常驻内核、不读真实 AppData）：
//   ① 包结构：dsh 三件套、产物齐全且与 build-info 一致、零运行时 dependencies、host 半静态 import 只 node:*、
//      @deepseek-ai/* 仅惰性动态 import（optional peer，缺席降级——whale-scout 整树不激活事故守卫）；
//   ② client.js：__ModuleLoader__ 注册 id === 包名（补 AnyFind build.mjs:48 外壳 id 残留 dsh-recall、selftest 测不出的缺口）；
//   ③ 服务地址发现：ARCHMAP_KERNEL_URL → $ARCHMAP_HOME/config.json → 缺省 8791；非法 / 非回环地址被忽略并注明原因；
//   ④ 假 cordis ctx 加载 lib/index.js，捕获 webServer 注册面；外套一个真 node:http「假 dsh web」按最坏情况
//      （纯 startsWith）分发 prefix 路由，验证插件自己的边界检查；
//   ⑤ 静态 ui：裸前缀 301、index.html、hash 资源长缓存、HEAD、目录穿越拦截、方法限制；
//   ⑥ 代理：透传状态 / 体 / 查询串，只转 content-type；不透传 Host/Origin/Cookie（mock 内核按真内核守卫规则校验）；
//   ⑦ 鉴权门：connection.admit 的 401 / 403 / 放行；服务缺席时 GET 放行、写请求要求同源；
//   ⑧ 地址缓存（不逐请求重读配置）、KernelDown 重读配置重试一次、写请求已发出后不重试、端口上不是 archmap 内核；
//   ⑨ effect 注销：路由全部撤下；
//   ⑩（可选）ARCHMAP_SELFTEST_KERNEL_EXE=<archmapd 路径> 时对真内核再打 health / open / graph。
//   ⑪ 内置内核兜底拉起（装上就能用，2026-11-21 拍板）：ARCHMAP_KERNEL_SPAWN=0 禁用分支 + 非 win32 分支文案
//      直测 + vendor/archmapd.exe 真 spawn 冒烟（探活死端口→拉起→就绪/version 一致→端口进程内持有不随
//      config 漂移→宿主停子进程退出）；主段以 ARCHMAP_KERNEL_SPAWN=0 保持既有断言语境不变。
//   ⑫ LLM 通道层（0.1.0 主菜B，需求正典 F1 插件侧）：ARCHMAP_LLM=0 关闭态 + inject 不可用沙箱三级降级
//      链走到 unavailable+原因链 + 三级顺序与 ②③ 直连级（临时 settings.yaml/duty 字段 + 本地桩上游，
//      零真实 LLM 调用零外网）+ ① 级 prepare/stream 参数构造桩（call-config 与 prepared.config 一致守卫）
//      + 错误分类桩（NO_ADAPTER / INVALID_PREPARED_CALL / 超时 / inject 保险丝）；dsh 配置读面全部指到
//      临时目录，绝不读真实 ~/.dsh。沙箱 profile 无适配器（NO_ADAPTER）属预期；真 LLM 冒烟不做（无 key）。
//   ⑯ 第二意见编排（0.2.0 P8）：异通道选择（与生效模型不同的另一条通道，① 桩零触碰证明没掉回当前模型）
//      + 请求内容组装完整（任务正文/证据清单两半/改动摘要进 prompt）+ 意见卡落收件箱（kind=review，
//      标注「模型复核参考·不是验收依据」逐字）+ 单通道置灰 503 逐字 + ARCHMAP_LLM=0 隐藏 503 +
//      在飞防重 409 + 失败提示可重试 + 解析失败原文照进候选；pickReviewChannel 纯函数正反例。
//   ⑰ 交叉复核对标补强（P8 第二意见的复核材料补齐）：pickReviewChannel 边界（没报模型的备用通道不选 /
//      provider 或 model 任一不同即算换模型）+ HTTP 级通道选择（同 provider 异 model 走直连级）与单通道置灰
//      （双通道同模型 → 503 逐字）+ 输入组装（经办/计划实际/验收条目逐条/证据对应声明/改动文件；旧 UI 缺键
//      兜底、如实空、封顶标注）+ 候选落收件箱（payload.basis 如实、kind=review 与标注不变、解析失败仍带 basis）。
// 用法：node scripts/build.mjs && node test/selftest.mjs
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
    console.log(`  ✗ ${name}${d ? ` — ${d.slice(0, 400)}` : ''}`);
  }
}

// 隔离：发现逻辑只看临时 ARCHMAP_HOME，绝不读真实 %APPDATA%/archmap。
// K8 起 archmapd 还会写扫描缓存（缺省根是 archmap 仓内 .cache/）——同样隔离到临时目录。
const TMP = mkdtempSync(join(tmpdir(), 'dsh-spyhop-selftest-'));
const HOME = join(TMP, 'home');
mkdirSync(HOME);
delete process.env.ARCHMAP_KERNEL_URL;
// LLM 通道层开关基线：显式清掉外部可能带入的 ARCHMAP_LLM，⑫ 段在同进程内翻转开关态后复位。
delete process.env.ARCHMAP_LLM;
process.env.ARCHMAP_HOME = HOME;
process.env.ARCHMAP_CACHE_HOME = join(TMP, 'cache');
process.env.ARCHMAP_USER_MEMORY = join(TMP, 'user-memory');
// 主段禁用内置内核兜底拉起（⑪ 专用段移除钩子真拉起）：既有断言保持「只连 mock/外部内核」的语境不变。
process.env.ARCHMAP_KERNEL_SPAWN = '0';
// 缺省缓存根自查基线（K8）：selftest 期间绝不应创建它（0.2.0 起缺省跟用户主目录）。
const DEFAULT_CACHE = join(homedir(), '.archmap', 'cache');
const defaultCachePreexisting = existsSync(DEFAULT_CACHE);
// 个人记忆缺省根自查基线（⑪ 起 selftest 会 spawn 真内核子进程）：缺省 ~/.archmap 同样绝不应被创建。
const DEFAULT_USER_MEMORY = join(homedir(), '.archmap');
const defaultUserMemoryPreexisting = existsSync(DEFAULT_USER_MEMORY);
const writeConfig = (url) => writeFileSync(join(HOME, 'config.json'), JSON.stringify({ kernel_url: url }));

const servers = [];
function listen(server) {
  servers.push(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function shutdown(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}
async function deadPort() {
  const s = net.createServer();
  const port = await new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s.address().port)));
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/**
 * mock 内核：契约子集 + 与真内核一致的守卫（Host 必须是自己、写请求不得带 Origin、必须 application/json）。
 * 可变开关（直接改返回对象的属性）：resetAll（收到任何请求都直接断连）、resetPost（只断 POST）、
 * healthDelayMs（health 晚回，制造并发校验窗口）、bigBytes（/api/big 的响应字节数）。
 * /api/hang 收下请求永不响应（测超时）。
 */
async function mockKernel({ service = 'archmap', version = 'mock', resetPost = false, healthDelayMs = 0, bigBytes = 4096 } = {}) {
  const seen = [];
  const submits = []; // ⑬ 生成编排：POST /api/inbox/submit 收到的载荷（按序）
  const k = {
    seen,
    submits,
    resetAll: false,
    resetPost,
    healthDelayMs,
    bigBytes,
    server: null,
    url: '',
    /** 事件推送流（P6 自测）：上游流连接是否被收（客户端断开检测）。 */
    streamClosed: null,
    posts: () => seen.filter((s) => s.method === 'POST').length,
    count: (path) => seen.filter((s) => s.url.split('?')[0] === path).length,
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (k.resetAll || (k.resetPost && req.method === 'POST')) {
        req.socket.destroy();
        return;
      }
      const port = server.address().port;
      const send = (status, obj) => {
        const t = JSON.stringify(obj);
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(t) });
        res.end(t);
      };
      const host = req.headers.host;
      if (host && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403, { error: { code: 'forbidden', message: `拒绝 Host：${host}` } });
      if (req.method === 'POST') {
        if (req.headers.origin) return send(403, { error: { code: 'forbidden', message: '拒绝浏览器跨源写请求' } });
        if (!/^application\/json/i.test(req.headers['content-type'] ?? '')) return send(415, { error: { code: 'unsupported_media_type', message: '写请求必须 application/json' } });
      }
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && path === '/api/health') {
        const reply = () => send(200, { ok: true, service, version, data_dir: 'mock', projects: [] });
        if (k.healthDelayMs > 0) setTimeout(reply, k.healthDelayMs);
        else reply();
        return undefined;
      }
      if (req.method === 'GET' && path === '/api/echo') return send(200, { url: req.url, version });
      // M2 第 2 轮任务库/文档库端点（代理对新端点零特判——这里只验证透传语义照旧成立）。
      if (req.method === 'GET' && path === '/api/tasks') return send(200, { tasks: [{ id: 't1', title: '代理演示任务', tri: '可派发' }], total: 1 });
      if (req.method === 'GET' && path === '/api/docs') return send(200, { bind: 'docs/', docs: [], total: 0, skipped: 0 });
      if (req.method === 'POST' && path === '/api/task/create') return send(200, { id: 't1', initialized: false });
      // M2 第 3 轮坑库端点（同上：只验证前缀代理透传语义）。
      if (req.method === 'GET' && path === '/api/pits') return send(200, { pits: [{ id: 'p1', title: '代理演示坑', state: '未修' }], total: 1 });
      if (req.method === 'POST' && path === '/api/pit/create') return send(200, { id: 'p1', initialized: false });
      // M2 第 3 轮记忆端点（同上：只验证前缀代理透传语义）。
      if (req.method === 'GET' && path === '/api/memory') {
        return send(200, { personal: [], project: [{ id: 'm1', title: '代理演示记忆' }], prefs: { learn_paused: false, inject_paused: false }, total: 1 });
      }
      if (req.method === 'POST' && path === '/api/memory/create') return send(200, { id: 'm1', initialized: false });
      if (req.method === 'POST' && path === '/api/memory/prefs') return send(200, { ok: true, learn_paused: true, inject_paused: false, initialized: false });
      // M2 第 4 轮收件箱端点（同上：只验证前缀代理透传语义）。
      if (req.method === 'GET' && path === '/api/inbox') {
        return send(200, { project: 'D:/x', provider: 'rules', candidates: [{ id: 'cluster:lib', type: 'cluster', title: '代理演示候选' }], dismissed: [], triage: [], count: { candidates: 1, triage: 0, total: 1 } });
      }
      if (req.method === 'POST' && path === '/api/inbox/dismiss') return send(200, { ok: true, dismissed: [{ id: 'cluster:lib' }], initialized: false });
      // ⑬ 生成编排（P2 切片2）：GET /api/generate/seed（只读输入包，契约子集）+ POST /api/inbox/submit
      // （kind=generate 落点）。project=D:\ghost 时 seed 按 project_not_open 回 404（透传链路断言用）。
      if (req.method === 'GET' && path === '/api/generate/seed') {
        const project = new URL(req.url, 'http://kernel.invalid').searchParams.get('project') ?? '';
        if (project === 'D:\\ghost') return send(404, { error: { code: 'project_not_open', message: `项目未打开：${project}` } });
        return send(200, {
          project,
          initialized: true,
          exclude: [],
          tree: {
            entries: [
              { path: 'lib', kind: 'dir', depth: 0 },
              { path: 'lib/a.ts', kind: 'file', depth: 1 },
              { path: 'lib/b.ts', kind: 'file', depth: 1 },
            ],
            truncated: false,
            totalFiles: 2,
            totalDirs: 1,
            maxDepth: 6,
            maxEntries: 500,
          },
          features: [{ id: 'F1', name: '采集', note: '现有功能', files: ['lib/a.ts'] }],
          flowEdges: [],
          docs: [],
          pits: [],
          acceptance: [],
        });
      }
      if (req.method === 'POST' && path === '/api/inbox/submit') {
        // 按类独立编号（镜像真内核 next_candidate_id：同类现存最大 n+1）——generate/ review 各编各的。
        const parsed = JSON.parse(body);
        submits.push(parsed);
        const n = submits.filter((s) => s.kind === parsed.kind).length;
        return send(200, { ok: true, id: `${parsed.kind}:${n}`, submitted: [], initialized: false });
      }
      // M2 第 5 轮体检端点（同上：只验证前缀代理透传语义）。
      if (req.method === 'GET' && path === '/api/checks') {
        return send(200, { project: 'D:/x', total: 1, checks: [{ at: '2026-11-14T08:00:00Z', feature: 'F1', cmd: 'node --version', ok: true, timeout: false, exit: 0, commit: null, changed: [], files: [] }], features: [{ feature: 'F1', name: '代理演示功能', state: 'pass', last_at: '2026-11-14T08:00:00Z', last_ok: true, changed: [] }] });
      }
      if (req.method === 'POST' && path === '/api/checks/run') return send(200, { ok: true, ran: 1, results: [{ feature: 'F1', cmd: 'node --version', ok: true, timeout: false, exit: 0, changed: [], at: '2026-11-14T08:00:00Z', stdout: '', stderr: '' }] });
      // M2 第 5 轮·后半版本管理端点（同上：只验证前缀代理透传语义）。
      if (req.method === 'GET' && path === '/api/history') {
        return send(200, { project: 'D:/x', total: 1, batches: [{ id: '20261115T010000000000Z', at: '2026-11-15T01:00:00Z', op: 'task/delete', files: [{ path: '.archmap/tasks/t1.md', deleted_now: true }] }] });
      }
      if (req.method === 'GET' && path === '/api/history/item') return send(200, { project: 'D:/x', id: '20261115T010000000000Z', at: '2026-11-15T01:00:00Z', op: 'task/delete', path: '.archmap/tasks/t1.md', content: '---\nid: t1\n---', current: null });
      if (req.method === 'POST' && path === '/api/history/restore') return send(200, { ok: true, restored: ['.archmap/tasks/t1.md'], snapshot_id: null });
      if (req.method === 'GET' && path === '/api/hang') return undefined;
      // ⑮ 事件推送流（P6 自测假流）：chunked 逐帧推（间隔 60ms）；hold=1 写一帧后挂住（断开检测）；
      // 缺 project 回契约错误体（JSON 转交断言用）。
      if (req.method === 'GET' && path === '/api/events/stream') {
        const u = new URL(req.url, 'http://kernel.invalid');
        if (!u.searchParams.get('project')) {
          return send(400, { error: { code: 'bad_param', message: '缺少 project' } });
        }
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
        k.streamClosed = false;
        res.on('close', () => { k.streamClosed = true; });
        res.write('id: 1\ndata: {"at":"t","kind":"progress","actor":"agent","sum":"第一帧"}\n\n');
        if (u.searchParams.get('hold') === '1') return undefined;
        setTimeout(() => { res.write('id: 2\ndata: {"at":"t","kind":"progress","actor":"agent","sum":"第二帧"}\n\n'); }, 60);
        setTimeout(() => { res.end('id: 3\ndata: {"at":"t","kind":"progress","actor":"agent","sum":"末帧"}\n\n'); }, 130);
        return undefined;
      }
      if (req.method === 'GET' && path === '/api/big') {
        const payload = Buffer.alloc(k.bigBytes, 0x61);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
        res.end(payload);
        return undefined;
      }
      if (req.method === 'POST' && path === '/api/project/open') return send(200, { received: JSON.parse(body), version });
      return send(404, { error: { code: 'not_found', message: `未知路径：${path}` } });
    });
  });
  k.server = server;
  const port = await listen(server);
  k.url = `http://127.0.0.1:${port}`;
  return k;
}

/** 测试用 HTTP 客户端：完全控制请求头（Host 自动、Origin/Cookie 手填），不复用连接。 */
function request(base, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const r = http.request({ hostname: u.hostname, port: u.port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: buf,
          text: buf.toString('utf8'),
          json() {
            try {
              return JSON.parse(buf.toString('utf8'));
            } catch {
              return null;
            }
          },
        });
      });
    });
    r.on('error', reject);
    r.end(body);
  });
}

try {
  // ------------------------------------------------------------------ ① 包结构
  console.log('▶ 包结构（dsh 三件套 + 入库产物）：');
  check('包名 dsh-spyhop', pkg.name === 'dsh-spyhop', pkg.name);
  check('dsh.bundle.patch 指向存在的 cordis.patch.yml', pkg.dsh?.bundle?.patch === './cordis.patch.yml' && existsSync(join(ROOT, 'cordis.patch.yml')));
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8');
  check('cordis.patch.yml insert 本插件', /-\s*insert:/.test(patch) && /name:\s*'dsh-spyhop'/.test(patch), patch);
  check('dsh.client.platform === "web"（宿主 client-modules 只认 web）', pkg.dsh?.client?.platform === 'web', pkg.dsh?.client);
  check('exports["."] / ["./client"] 指向存在的产物',
    pkg.exports?.['.'] === './lib/index.js' && pkg.exports?.['./client'] === './lib/client.js'
    && existsSync(join(ROOT, 'lib', 'index.js')) && existsSync(join(ROOT, 'lib', 'client.js')), pkg.exports);
  check('零运行时 dependencies；peerDependencies 全部 optional（@deepseek-ai/* 缺席可降级——whale-scout 事故守卫）',
    !pkg.dependencies && Boolean(pkg.peerDependencies)
    && Object.keys(pkg.peerDependenciesMeta ?? {}).length === Object.keys(pkg.peerDependencies).length
    && Object.values(pkg.peerDependenciesMeta).every((m) => m?.optional === true),
    { deps: pkg.dependencies, peers: pkg.peerDependencies, meta: pkg.peerDependenciesMeta });
  const libSrc = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8');
  const specifiers = [...libSrc.matchAll(/\bfrom\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]);
  check('lib/index.js 静态 import 只有 node:* 内置模块（@deepseek-ai/* 绝不静态引入）',
    specifiers.length > 0 && specifiers.every((s) => s.startsWith('node:')), specifiers);
  check('lib/index.js 不含任何 @deepseek-ai/* 静态 import 语句（from/require 形态）',
    specifiers.every((s) => !s.startsWith('@deepseek-ai/')), specifiers.filter((s) => s.startsWith('@deepseek-ai/')));
  check('@deepseek-ai/dsh-llm 仅经惰性动态 import 触达（import(DSH_LLM_MODULE) 常量；缺席由网关降级）',
    /DSH_LLM_MODULE = "@deepseek-ai\/dsh-llm"/.test(libSrc) && libSrc.includes('import(DSH_LLM_MODULE)'));
  const info = JSON.parse(readFileSync(join(ROOT, 'web', 'build-info.json'), 'utf8'));
  const webOk = Object.entries(info.web).every(([rel, h]) => existsSync(join(ROOT, 'web', rel)) && sha256(readFileSync(join(ROOT, 'web', rel))) === h);
  check('web/ 静态产物齐全且与 build-info.json 的 sha256 一致', webOk && 'index.html' in info.web, info);
  const clientText = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');
  const clientBody = clientText.slice(clientText.indexOf('\n') + 1);
  check('lib/client.js 与 build-info 记录的 ui 产物一致（去掉头注释后 sha256 相同）', sha256(Buffer.from(clientBody, 'utf8')) === info.client_sha256);
  check('vendor/archmapd.exe 入库且 files 白名单含 vendor/（内置 Windows 内核随包分发）',
    pkg.files.includes('vendor/') && existsSync(join(ROOT, 'vendor', 'archmapd.exe')) && statSync(join(ROOT, 'vendor', 'archmapd.exe')).size > 1_000_000,
    { files: pkg.files, vendor: existsSync(join(ROOT, 'vendor', 'archmapd.exe')) });

  // ------------------------------------------------------------------ ② client.js 外壳 id
  console.log('▶ client.js：__ModuleLoader__ 注册 id === 包名：');
  const loads = [];
  vm.runInNewContext(clientText, { window: { __ModuleLoader__: { load: (m) => loads.push(m) } }, URLSearchParams });
  check('client.js 恰好注册一个模块', loads.length === 1, loads.length);
  check(`注册 id === package.json name（${pkg.name}）`, loads[0]?.id === pkg.name, loads[0]?.id);
  const required = [];
  const clientExports = loads[0]?.factory((m) => {
    required.push(m);
    throw new Error(`不应 require：${m}`);
  });
  check('factory 不 require 任何宿主模块（零依赖）', required.length === 0, required);
  check('factory 导出 embedUrl（全页 iframe 地址）', clientExports?.embedUrl?.('dark') === '/dsh-spyhop/app/?embed=1&theme=dark', clientExports?.embedUrl?.('dark'));

  // ------------------------------------------------------------------ ②b client.js 壳注册（P2：main 槽 + panellist 行）
  console.log('▶ client.js：main 槽 + sidebar.panellist 壳注册（P2）：');
  check('导出 inject = ["slots"]（cordis 服务声明）', JSON.stringify(clientExports?.inject) === JSON.stringify(['slots']), clientExports?.inject);
  const loads2 = [];
  const regs2 = [];
  const injected2 = [];
  const fakeReact = {
    createElement: (type, props = {}, ...children) => ({ type, props, children }),
    useRef: (v) => ({ current: v }),
    useEffect: () => {},
  };
  const slots2 = {
    inject: (key, cb) => { injected2.push(key); cb(); return () => {}; }, // cb：槽位物化时注册，mock 立即物化
    register: (options, component) => { regs2.push({ options, component }); return () => {}; },
  };
  const sandbox2 = {
    window: { __ModuleLoader__: { load: (m) => loads2.push(m) } },
    URLSearchParams,
    getComputedStyle: () => ({ colorScheme: 'light' }),
    document: { documentElement: {} },
  };
  vm.runInNewContext(clientText, sandbox2);
  const exports2 = loads2[0]?.factory((m) => (m === 'react' ? fakeReact : (() => { throw new Error(`意外 require：${m}`); })()));
  exports2?.apply?.({ slots: slots2 });
  check('②b apply 注入 main 与 sidebar.panellist 两条键槽', JSON.stringify(injected2) === JSON.stringify(['main', 'sidebar.panellist']), injected2);
  const mainReg2 = regs2.find((r) => r.options?.name === 'main');
  const listReg2 = regs2.find((r) => r.options?.name === 'sidebar.panellist');
  check('②b main 键槽 key=spyhop / registrant=dsh-spyhop', mainReg2?.options?.key === 'spyhop' && mainReg2?.options?.registrant === 'dsh-spyhop', mainReg2?.options);
  check('②b panellist id=spyhop（对应 main 键，2026-11-13 改名）/ label=鲸瞰工作台 / order=56',
    listReg2?.options?.id === 'spyhop' && listReg2?.options?.label?.() === '鲸瞰工作台' && listReg2?.options?.order === 56, listReg2?.options);
  const tree2 = mainReg2?.component?.();
  const iframe2 = tree2?.children?.[0];
  check('②b main 主体 iframe src=/dsh-spyhop/app/?embed=1&theme=light（宿主 react 经 require 注入生效）',
    iframe2?.type === 'iframe' && iframe2?.props?.src === '/dsh-spyhop/app/?embed=1&theme=light', iframe2?.props?.src);
  const icon2 = listReg2?.component?.({ size: 18 });
  check('②b 侧栏图标 svg 宽 18（随宿主 {size} 调用）', icon2?.type === 'svg' && icon2?.props?.width === 18, icon2?.type);
  let warned2 = '';
  exports2?.apply?.({ logger: { warn: (m) => { warned2 = m; } } });
  check('②b slots 缺席：告警降级不抛错', typeof warned2 === 'string' && warned2.includes('slots'), warned2);

  const mod = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href);

  // ------------------------------------------------------------------ ③ 服务地址发现
  console.log('▶ 服务地址发现（ARCHMAP_KERNEL_URL → $ARCHMAP_HOME/config.json → 8791）：');
  const { discoverKernel, normalizeKernelUrl, DEFAULT_KERNEL_URL } = mod;
  check('缺省地址 http://127.0.0.1:8791', DEFAULT_KERNEL_URL === 'http://127.0.0.1:8791');
  const norm = [
    ['http://127.0.0.1:8791/', 'http://127.0.0.1:8791'], ['http://localhost:9', 'http://localhost:9'], ['http://[::1]:9', 'http://[::1]:9'],
    ['https://127.0.0.1:1', null], ['http://10.0.0.5:8791', null], ['http://evil.example:8791', null], ['http://127.0.0.1:8791/api', null],
    ['http://u:p@127.0.0.1:1', null], ['not a url', null], [42, null], ['', null],
  ];
  const badNorm = norm.filter(([raw, want]) => normalizeKernelUrl(raw) !== want);
  check('normalizeKernelUrl：只接受 http://<回环地址>[:端口]，其余一律拒绝', badNorm.length === 0, badNorm);
  const dHome = join(TMP, 'discover-home');
  mkdirSync(dHome);
  const dCfg = join(dHome, 'config.json');
  writeFileSync(dCfg, JSON.stringify({ kernel_url: 'http://127.0.0.1:19321/' }));
  const env = (extra) => ({ ARCHMAP_HOME: dHome, ...extra });
  let t = discoverKernel(env({ ARCHMAP_KERNEL_URL: 'http://127.0.0.1:5555' }));
  check('① 环境变量优先', t.url === 'http://127.0.0.1:5555' && t.source === 'env', t);
  t = discoverKernel(env({ ARCHMAP_KERNEL_URL: 'http://evil.example:1' }));
  check('非法环境变量被忽略并注明，回落 config.json', t.url === 'http://127.0.0.1:19321' && t.source === 'config' && t.notes.some((n) => n.includes('ARCHMAP_KERNEL_URL')), t);
  t = discoverKernel(env({}));
  check('② 读 $ARCHMAP_HOME/config.json 的 kernel_url（内核退让后写回的端口）', t.url === 'http://127.0.0.1:19321' && t.source === 'config', t);
  writeFileSync(dCfg, '{broken');
  t = discoverKernel(env({}));
  check('config.json 损坏 → 回落缺省地址并注明', t.url === DEFAULT_KERNEL_URL && t.source === 'default' && t.notes.length === 1, t);
  writeFileSync(dCfg, JSON.stringify({ kernel_url: 'http://192.168.1.2:8791' }));
  t = discoverKernel(env({}));
  check('config.json 指向非回环地址 → 忽略（防代理被导向外部）', t.url === DEFAULT_KERNEL_URL && t.notes.length === 1, t);
  t = discoverKernel({ ARCHMAP_HOME: join(TMP, 'no-such-home') });
  check('③ 没有 config.json → 缺省地址、无告警', t.url === DEFAULT_KERNEL_URL && t.source === 'default' && t.notes.length === 0, t);
  const appdata = join(TMP, 'appdata');
  mkdirSync(join(appdata, 'archmap'), { recursive: true });
  writeFileSync(join(appdata, 'archmap', 'config.json'), JSON.stringify({ kernel_url: 'http://127.0.0.1:7777' }));
  t = discoverKernel({ APPDATA: appdata });
  check('ARCHMAP_HOME 未设置 → 读 %APPDATA%/archmap/config.json', t.url === 'http://127.0.0.1:7777' && t.source === 'config', t);

  // ------------------------------------------------------------------ ④ 注册面
  console.log('▶ 注册面（假 cordis ctx + 假 dsh web）：');
  const routes = [];
  const injected = [];
  const effects = [];
  let connection;
  let dispose = () => {};
  const scope = {
    webServer: {
      register(route) {
        if (routes.some((r) => r.kind === route.kind && r.path === route.path)) throw new Error(`重复注册 ${route.kind} ${route.path}`);
        routes.push(route);
        return () => {
          const i = routes.indexOf(route);
          if (i >= 0) routes.splice(i, 1);
        };
      },
    },
    get: (n) => (n === 'connection' ? connection : undefined),
    effect(fn, label) {
      effects.push(label);
      const d = fn();
      dispose = typeof d === 'function' ? d : () => {};
      return dispose;
    },
  };
  const ctx = {
    inject(names, cb) {
      injected.push(names);
      return cb(scope);
    },
  };
  mod.apply(ctx, {});
  check('只注入 webServer 服务（不注册工具 / 斜杠命令）', injected.length === 1 && injected[0].join() === 'webServer', injected);
  check('effect 带标签', effects[0] === 'dsh-spyhop: http routes', effects);
  check('恰好两条 prefix 路由：/dsh-spyhop/app 与 /dsh-spyhop/api',
    routes.length === 2 && routes.every((r) => r.kind === 'prefix') && routes.map((r) => r.path).sort().join() === '/dsh-spyhop/api,/dsh-spyhop/app',
    routes.map((r) => `${r.kind} ${r.path}`));
  const dsh = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    // 最坏情况的宿主前缀匹配（纯 startsWith，不看分隔符），检验插件自己的边界判断。
    const r = routes.find((rt) => (rt.kind === 'prefix' ? path.startsWith(rt.path) : path === rt.path));
    if (!r) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('no route');
      return;
    }
    r.handler(req, res);
  });
  const dshPort = await listen(dsh);
  const DSH = `http://127.0.0.1:${dshPort}`;
  const SAME_ORIGIN = { origin: DSH, 'content-type': 'application/json' };

  // ------------------------------------------------------------------ ⑤ 静态 ui
  console.log('▶ 静态 ui（/dsh-spyhop/app）：');
  let r = await request(DSH, 'GET', '/dsh-spyhop/app?embed=1&theme=dark');
  check('裸前缀 301 到带斜杠地址（保留查询串，相对资源才解析对）', r.status === 301 && r.headers.location === '/dsh-spyhop/app/?embed=1&theme=dark', [r.status, r.headers.location]);
  r = await request(DSH, 'GET', '/dsh-spyhop/app/?embed=1');
  const assetRel = (r.text.match(/src="\.\/(assets\/[^"]+\.js)"/) ?? [])[1];
  check('index.html：200 text/html、no-store、含 #app 挂载点与相对路径资源',
    r.status === 200 && r.headers['content-type'].startsWith('text/html') && r.headers['cache-control'] === 'no-store'
    && r.text.includes('<div id="app">') && Boolean(assetRel), [r.status, r.headers['content-type'], assetRel]);
  r = await request(DSH, 'GET', `/dsh-spyhop/app/${assetRel}`);
  check('hash 资源：200 text/javascript、长缓存 immutable、内容与 web/ 一致',
    r.status === 200 && r.headers['content-type'].startsWith('text/javascript') && r.headers['cache-control'].includes('immutable')
    && r.body.equals(readFileSync(join(ROOT, 'web', assetRel))), [r.status, r.headers['content-type'], r.headers['cache-control']]);
  r = await request(DSH, 'GET', '/dsh-spyhop/app/brand/whale-cheerful.webp');
  check('品牌资产（.webp）：200 image/webp——P3 真机联调补的 MIME（桌面壳不受影响、dsh 子路径曾 404）',
    r.status === 200 && r.headers['content-type'].startsWith('image/webp') && r.body.length > 0, [r.status, r.headers['content-type']]);
  r = await request(DSH, 'HEAD', '/dsh-spyhop/app/');
  check('HEAD：只回头不回体', r.status === 200 && r.body.length === 0 && Number(r.headers['content-length']) > 0, [r.status, r.body.length]);
  const traversal = ['/dsh-spyhop/app/../package.json', '/dsh-spyhop/app/%2e%2e/package.json', '/dsh-spyhop/app/..%5cpackage.json',
    '/dsh-spyhop/app/assets/..%2f..%2fpackage.json', '/dsh-spyhop/app/C:%5cWindows%5cwin.ini', '/dsh-spyhop/app/%00index.html', '/dsh-spyhop/app/%zz'];
  const leaks = [];
  for (const p of traversal) {
    const res = await request(DSH, 'GET', p);
    if (res.status !== 404 || res.text.includes('"devDependencies"')) leaks.push([p, res.status]);
  }
  check('目录穿越 / 编码绕过 / 盘符 / NUL 一律 404、不泄露包外文件', leaks.length === 0, leaks);
  r = await request(DSH, 'GET', '/dsh-spyhop/app/nope.js');
  check('不存在的资源 → 404 not_found（契约错误体）', r.status === 404 && r.json()?.error?.code === 'not_found', r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/app/', { headers: SAME_ORIGIN, body: '{}' });
  check('ui 路由只接受 GET/HEAD → 405', r.status === 405 && r.json()?.error?.code === 'method_not_allowed', [r.status, r.text]);
  r = await request(DSH, 'GET', '/dsh-spyhop/apple');
  check('前缀边界：/dsh-spyhop/apple 不当作 ui 路由 → 404', r.status === 404 && r.json()?.error?.code === 'not_found', [r.status, r.text]);

  // ------------------------------------------------------------------ ⑥ 代理
  console.log('▶ 代理（/dsh-spyhop/api/* → 内核 /api/*）：');
  const A = await mockKernel({ version: 'A' });
  writeConfig(A.url);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/health', { headers: { cookie: 'dsh-auth-x=v1.secret' } });
  check('GET health 透传（首个请求才按 D7 发现地址并校验 service:"archmap"）', r.status === 200 && r.json()?.service === 'archmap' && r.json()?.version === 'A', r.text);
  const fwd = A.seen.at(-1);
  check('转发的请求不带浏览器 Cookie / Origin，Host 是内核自己', !fwd.headers.cookie && !fwd.headers.origin && fwd.headers.host === A.url.slice(7), fwd.headers);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo?project=D%3A%5Cx&layers=feature');
  check('查询串原样透传', r.status === 200 && r.json()?.url === '/api/echo?project=D%3A%5Cx&layers=feature', r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { ...SAME_ORIGIN, cookie: 'dsh-auth-x=v1.secret' }, body: JSON.stringify({ path: 'D:\\coding\\鲸' }) });
  const post = A.seen.at(-1);
  check('POST：JSON 体与 content-type 原样转发，Origin/Cookie 被剥掉（否则真内核守卫回 403）',
    r.status === 200 && r.json()?.received?.path === 'D:\\coding\\鲸' && post.headers['content-type'] === 'application/json'
    && !post.headers.origin && !post.headers.cookie, [r.status, r.text, post.headers]);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { origin: DSH, 'content-type': 'text/plain' }, body: '{}' });
  check('content-type 原样转发：非 JSON 写请求由内核回 415', r.status === 415 && r.json()?.error?.code === 'unsupported_media_type', r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/nope');
  check('内核的错误状态与错误体原样透传', r.status === 404 && r.json()?.error?.code === 'not_found', r.text);
  r = await request(DSH, 'DELETE', '/dsh-spyhop/api/health', { headers: SAME_ORIGIN });
  check('只代理 GET/POST → 其余 405', r.status === 405 && r.json()?.error?.code === 'method_not_allowed', r.text);
  // M2 第 2 轮（任务库/文档库）：新端点走同一前缀代理，GET/POST 与查询串透传语义照旧。
  r = await request(DSH, 'GET', '/dsh-spyhop/api/tasks?project=D%3A%5Cx&tri=%E5%8F%AF%E6%B4%BE%E5%8F%91');
  check('M2 tasks 列表 GET 透传（含过滤查询串）', r.status === 200 && r.json()?.tasks?.[0]?.id === 't1'
    && A.count('/api/tasks') === 1 && A.seen.at(-1).url === '/api/tasks?project=D%3A%5Cx&tri=%E5%8F%AF%E6%B4%BE%E5%8F%91', r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/docs?project=D%3A%5Cx');
  check('M2 docs 索引 GET 透传', r.status === 200 && r.json()?.bind === 'docs/' && A.count('/api/docs') === 1, r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/task/create', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\\coding\\鲸', title: '代理建任务', files: [] }) });
  check('M2 task/create POST 透传（JSON 体原样转发）', r.status === 200 && r.json()?.id === 't1'
    && JSON.parse(A.seen.at(-1).body).title === '代理建任务', r.text);
  // M2 第 3 轮（坑库）：新端点同一前缀代理，GET/POST 与查询串透传语义照旧。
  r = await request(DSH, 'GET', '/dsh-spyhop/api/pits?project=D%3A%5Cx&state=%E5%B7%B2%E4%BF%AE');
  check('M2 pits 列表 GET 透传（含三态过滤查询串）', r.status === 200 && r.json()?.pits?.[0]?.id === 'p1'
    && A.count('/api/pits') === 1 && A.seen.at(-1).url === '/api/pits?project=D%3A%5Cx&state=%E5%B7%B2%E4%BF%AE', r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/pit/create', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\\coding\\鲸', title: '代理记坑', state: '已绕过' }) });
  check('M2 pit/create POST 透传（JSON 体原样转发）', r.status === 200 && r.json()?.id === 'p1'
    && JSON.parse(A.seen.at(-1).body).title === '代理记坑', r.text);
  // M2 第 3 轮（记忆）：同一前缀代理，GET/POST 与查询串透传语义照旧。
  r = await request(DSH, 'GET', '/dsh-spyhop/api/memory?project=D%3A%5Cx');
  check('M2 memory 两层列表 GET 透传', r.status === 200 && r.json()?.project?.[0]?.id === 'm1'
    && r.json()?.prefs?.learn_paused === false && A.count('/api/memory') === 1, r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/memory/create', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\\coding\\鲸', title: '代理记知识' }) });
  check('M2 memory/create POST 透传（JSON 体原样转发）', r.status === 200 && r.json()?.id === 'm1'
    && JSON.parse(A.seen.at(-1).body).title === '代理记知识', r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/memory/prefs', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\\coding\\鲸', learn_paused: true }) });
  check('M2 memory/prefs POST 透传（开关体原样转发）', r.status === 200 && r.json()?.learn_paused === true
    && JSON.parse(A.seen.at(-1).body).learn_paused === true, r.text);
  // M2 第 4 轮（收件箱）：同一前缀代理，GET/POST 与查询串透传语义照旧。
  r = await request(DSH, 'GET', '/dsh-spyhop/api/inbox?project=D%3A%5Cx');
  check('M2 inbox 候选 GET 透传（provider=rules 原样回传）', r.status === 200 && r.json()?.provider === 'rules'
    && r.json()?.candidates?.[0]?.id === 'cluster:lib' && A.count('/api/inbox') === 1, r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/inbox/dismiss', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\coding\鲸', id: 'cluster:lib', type: 'cluster', title: '代理演示候选' }) });
  check('M2 inbox/dismiss POST 透传（忽略体原样转发）', r.status === 200 && r.json()?.ok === true
    && r.json()?.dismissed?.[0]?.id === 'cluster:lib'
    && JSON.parse(A.seen.at(-1).body).id === 'cluster:lib', r.text);
  // M2 第 5 轮（体检）：同一前缀代理，GET/POST 与查询串透传语义照旧。
  r = await request(DSH, 'GET', '/dsh-spyhop/api/checks?project=D%3A%5Cx');
  check('M2 checks GET 透传（三态推导 features[] 原样回传）', r.status === 200 && r.json()?.total === 1
    && r.json()?.features?.[0]?.state === 'pass' && r.json()?.checks?.[0]?.cmd === 'node --version'
    && A.count('/api/checks') === 1, r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/checks/run', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\coding\鲸', feature: 'F1' }) });
  check('M2 checks/run POST 透传（点名体原样转发、结果原样回传）', r.status === 200 && r.json()?.ok === true
    && r.json()?.results?.[0]?.feature === 'F1'
    && JSON.parse(A.seen.at(-1).body).feature === 'F1', r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/apifoo');
  check('前缀边界：/dsh-spyhop/apifoo → 404', r.status === 404, [r.status, r.text]);
  const before = A.seen.length;
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: SAME_ORIGIN, body: Buffer.alloc(mod.MAX_BODY_BYTES + 1, 0x20) });
  check('请求体超过 16 MiB → 413 且不转发', r.status === 413 && r.json()?.error?.code === 'payload_too_large' && A.seen.length === before, [r.status, A.seen.length - before]);

  r = await request(DSH, 'GET', '/dsh-spyhop/api/history?project=D%3A%5Cx');
  check('M2 第 5 轮·后半 history GET 透传（批次列表与回收站态原样回传）', r.status === 200 && r.json()?.total === 1
    && r.json()?.batches?.[0]?.op === 'task/delete' && r.json()?.batches?.[0]?.files?.[0]?.deleted_now === true
    && A.count('/api/history') === 1, r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/history/item?project=D%3A%5Cx&id=20261115T010000000000Z&path=' + encodeURIComponent('.archmap/tasks/t1.md'));
  check('M2 第 5 轮·后半 history/item GET 透传（快照全文与 current 原样回传）', r.status === 200 && r.json()?.content?.includes('t1') === true
    && r.json()?.current === null, r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/history/restore', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:' + String.fromCharCode(92) + 'x', id: '20261115T010000000000Z' }) });
  check('M2 第 5 轮·后半 history/restore POST 透传（恢复体原样转发）', r.status === 200 && r.json()?.ok === true
    && Array.isArray(r.json()?.restored) && r.json()?.snapshot_id === null, r.text);
  // ------------------------------------------------------------------ ⑦ 鉴权门
  console.log('▶ 鉴权门：');
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { 'content-type': 'application/json' }, body: '{}' });
  check('无 connection 服务：写请求缺 Origin → 403', r.status === 403 && r.json()?.error?.code === 'forbidden', r.text);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' });
  check('无 connection 服务：跨源写请求 → 403', r.status === 403, r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
  check('无 connection 服务：读请求放行', r.status === 200, r.text);
  let admitted = null;
  connection = { admit: (req) => ((admitted = req.headers), { rejection: 401 }) };
  r = await request(DSH, 'GET', '/dsh-spyhop/app/', { headers: { cookie: 'dsh-auth-abc=v1.x.y' } });
  check('connection.admit 拒绝 401 → 401 unauthenticated，且 admit 拿到请求头（cookie）',
    r.status === 401 && r.json()?.error?.code === 'unauthenticated' && admitted?.cookie === 'dsh-auth-abc=v1.x.y', [r.status, r.text]);
  connection = { admit: () => ({ rejection: 403 }) };
  r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
  check('connection.admit 拒绝 403 → 403 forbidden（api 路由同样过门）', r.status === 403 && r.json()?.error?.code === 'forbidden', r.text);
  connection = { admit: () => ({ peer: { id: 'browser-1' } }) };
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'x' }) });
  check('connection.admit 放行 → 交给代理（官方鉴权替代同源栅）', r.status === 200 && r.json()?.received?.path === 'x', r.text);
  connection = undefined;

  // ------------------------------------------------------------------ ⑧ 缓存 / KernelDown 重试 / mismatch
  console.log('▶ 服务地址缓存与 KernelDown 重读重试一次：');
  writeConfig(`http://127.0.0.1:${await deadPort()}`);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('地址已缓存：配置改了也不逐请求重读（仍连 A）', r.status === 200 && r.json()?.version === 'A', r.text);
  const A2 = await mockKernel({ version: 'A2' });
  writeConfig(A2.url);
  await shutdown(A.server);
  await delay(100);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('内核换端口重启：KernelDown → 重读配置 → 连上新端口（单次请求内恢复）', r.status === 200 && r.json()?.version === 'A2', r.text);
  check('换到新地址前先校验 health', A2.seen[0]?.url === '/api/health', A2.seen.map((s) => s.url));
  const A3 = await mockKernel({ version: 'A3' });
  writeConfig(A3.url);
  await shutdown(A2.server);
  await delay(150);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: SAME_ORIGIN, body: JSON.stringify({ path: 'p' }) });
  check('写请求连接被拒（未发出）→ 重读配置重试一次并成功，新内核只收到 1 次写', r.status === 200 && r.json()?.version === 'A3' && A3.posts() === 1, [r.status, r.text, A3.posts()]);

  // 精确断言「恰好重试一次」：先让缓存落到活着的内核 R，再把 R 切成「收到任何请求都断连」——
  // 缓存地址与重读出的地址相同，每次尝试都打到 R，R 收到的请求序列就是尝试序列。
  const R = await mockKernel({ version: 'R' });
  writeConfig(R.url);
  await shutdown(A3.server);
  await delay(150);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('缓存的内核停掉、配置已指向新内核：一次请求内重读配置恢复', r.status === 200 && r.json()?.version === 'R', r.text);
  R.resetAll = true;
  const r0 = R.seen.length;
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('GET 连不上：缓存地址失败 → 重读配置重试恰好一次（新条目先校验 health）→ 502 kernel_down；R 收到 echo、health 各 1 次',
    r.status === 502 && r.json()?.error?.code === 'kernel_down' && R.seen.slice(r0).map((s) => s.url).join() === '/api/echo,/api/health',
    [r.status, R.seen.slice(r0).map((s) => s.url), r.text]);
  const r1 = R.seen.length;
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('缓存已作废的新请求：首次尝试 + 恰好一次重试（都在 health 校验阶段失败），没有第三次',
    r.status === 502 && R.seen.slice(r1).map((s) => s.url).join() === '/api/health,/api/health', R.seen.slice(r1).map((s) => s.url));
  const downMsg = r.json()?.error?.message ?? '';
  check('kernel_down 文案含服务地址、来源、失败原因与阶段、「启动桌面版」引导（R1a 对照表 #22：archmapd 不进用户面）',
    downMsg.includes(R.url) && downMsg.includes('config.json') && downMsg.includes('连接被重置')
    && downMsg.includes('/api/health 校验阶段') && downMsg.includes('启动鲸瞰工作台桌面版'), downMsg);
  await shutdown(R.server);
  writeConfig(`http://127.0.0.1:${await deadPort()}`);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/echo');
  check('配置指向无人监听的端口 → 502 kernel_down（ECONNREFUSED）', r.status === 502 && r.json()?.error?.code === 'kernel_down' && r.text.includes('ECONNREFUSED'), r.text);

  const B = await mockKernel({ service: 'other' });
  writeConfig(B.url);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
  check('端口上不是 archmap 内核（health.service ≠ archmap）→ 502 kernel_mismatch，不转发', r.status === 502 && r.json()?.error?.code === 'kernel_mismatch' && B.seen.length === 1, [r.status, r.text, B.seen.length]);

  const C = await mockKernel({ version: 'C', resetPost: true });
  writeConfig(C.url);
  r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: SAME_ORIGIN, body: JSON.stringify({ path: 'p' }) });
  check('写请求已发出后连接被重置 → 不重试（防重复写）、502 kernel_down', r.status === 502 && r.json()?.error?.code === 'kernel_down' && C.posts() === 1, [r.status, C.posts(), r.text]);

  console.log('▶ 内核客户端直测（createKernelClient：并发共用一次校验 / 超时 / 超大响应，均不重试）：');
  const U = await mockKernel({ version: 'U', healthDelayMs: 150, bigBytes: 2048 });
  let discovers = 0;
  const unit = mod.createKernelClient({
    discover: () => {
      discovers++;
      return { url: U.url, source: 'env', notes: [] };
    },
    timeoutMs: 400,
    healthTimeoutMs: 2000,
    maxResponseBytes: 1024,
  });
  const many = await Promise.all(Array.from({ length: 5 }, () => unit.forward({ method: 'GET', path: '/api/echo' })));
  check('5 个并发请求共用一次地址发现与一次 health 校验，全部成功',
    many.every((x) => x.status === 200) && discovers === 1 && U.count('/api/health') === 1 && U.count('/api/echo') === 5,
    { discovers, health: U.count('/api/health'), echo: U.count('/api/echo') });
  const hangErr = await unit.forward({ method: 'GET', path: '/api/hang' }).then(() => null, (e) => e);
  check('内核在时限内不响应 → kernel_timeout / 504，不重试（内核只收到 1 次）',
    hangErr?.code === 'kernel_timeout' && hangErr?.status === 504 && U.count('/api/hang') === 1, [hangErr?.code, hangErr?.status, U.count('/api/hang')]);
  const bigErr = await unit.forward({ method: 'GET', path: '/api/big' }).then(() => null, (e) => e);
  check('内核响应超过上限 → kernel_response_too_large / 502，不重试（内核只收到 1 次）',
    bigErr?.code === 'kernel_response_too_large' && bigErr?.status === 502 && U.count('/api/big') === 1, [bigErr?.code, bigErr?.status, U.count('/api/big')]);
  unit.close();
  await shutdown(U.server);

  console.log('▶ 代理路径归一化（.. 不得越出内核 /api 面）：');
  const E = await mockKernel({ version: 'E' });
  writeConfig(E.url);
  const escapes = ['/dsh-spyhop/api/../package.json', '/dsh-spyhop/api/%2e%2e/package.json',
    '/dsh-spyhop/api/../../etc/passwd', '/dsh-spyhop/api/x/%2E%2E/%2e%2e/app/'];
  const escaped = [];
  for (const p of escapes) {
    const res = await request(DSH, 'GET', p);
    if (res.status !== 404 || res.json()?.error?.code !== 'not_found') escaped.push([p, res.status]);
  }
  check('明文或编码的 .. 归一化后越出 /api → 插件直接 404，一个都不转发', escaped.length === 0 && E.seen.length === 0, { escaped, forwarded: E.seen.map((s) => s.url) });
  r = await request(DSH, 'GET', '/dsh-spyhop/api/x/../echo?a=1');
  check('仍在 /api 下的 .. 折叠后转发（/api/x/../echo → /api/echo，查询串保留）', r.status === 200 && r.json()?.url === '/api/echo?a=1', r.text);
  r = await request(DSH, 'GET', '/dsh-spyhop/api/..%2f..%2fpackage.json');
  check('编码斜杠 %2f 不作分隔符：整段留在 /api/ 下转发，由内核按未知路径回 404',
    r.status === 404 && E.seen.at(-1)?.url === '/api/..%2f..%2fpackage.json', [r.status, E.seen.at(-1)?.url]);

  console.log('▶ app 前缀下的同款代理入口（/dsh-spyhop/app/api/* ≡ /dsh-spyhop/api/*）：');
  r = await request(DSH, 'GET', '/dsh-spyhop/app/api/echo?a=2');
  check('/dsh-spyhop/app/api/echo → 内核 /api/echo（查询串保留）', r.status === 200 && r.json()?.url === '/api/echo?a=2', r.text);
  const eApp = E.seen.length;
  r = await request(DSH, 'GET', '/dsh-spyhop/app/api/../index.html');
  check('app 入口同样归一化：/app/api/../index.html 越出 /api → 404、不转发、也不回静态页',
    r.status === 404 && r.json()?.error?.code === 'not_found' && E.seen.length === eApp, [r.status, r.text.slice(0, 80)]);
  r = await request(DSH, 'POST', '/dsh-spyhop/app/api/project/open', { headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' });
  check('app 入口同样过鉴权门：跨源写请求 → 403、不转发', r.status === 403 && E.seen.length === eApp, [r.status, E.seen.length - eApp]);
  connection = { admit: () => ({ rejection: 401 }) };
  r = await request(DSH, 'GET', '/dsh-spyhop/app/api/echo');
  check('app 入口同样过 connection.admit：401', r.status === 401 && E.seen.length === eApp, r.status);
  connection = undefined;
  r = await request(DSH, 'POST', '/dsh-spyhop/app/api/project/open', { headers: SAME_ORIGIN, body: JSON.stringify({ path: 'q' }) });
  check('app 入口的同源写请求转发（POST 体透传）', r.status === 200 && r.json()?.received?.path === 'q', r.text);
  await shutdown(E.server);

  // ------------------------------------------------------------------ ⑨ 注销
  console.log('▶ effect 注销：');
  dispose();
  check('注销后两条路由全部撤下', routes.length === 0, routes.map((x) => x.path));

  // ------------------------------------------------------------------ ⑩ 真内核（可选）
  const exe = process.env.ARCHMAP_SELFTEST_KERNEL_EXE;
  if (exe) {
    console.log(`▶ 真内核（${exe}，临时 ARCHMAP_HOME + 系统分配端口）：`);
    const realHome = join(TMP, 'real-home');
    const proj = join(TMP, 'real-proj');
    mkdirSync(proj);
    const child = spawn(exe, ['--port', '0'], { env: { ...process.env, ARCHMAP_HOME: realHome, ARCHMAP_CACHE_HOME: join(TMP, 'cache'), ARCHMAP_KERNEL_URL: '' }, stdio: 'ignore' });
    try {
      let url = null;
      for (let i = 0; i < 300 && !url; i++) {
        try {
          url = JSON.parse(readFileSync(join(realHome, 'config.json'), 'utf8')).kernel_url;
        } catch {
          await delay(20);
        }
      }
      check('真内核启动并写回 config.json', Boolean(url), realHome);
      process.env.ARCHMAP_HOME = realHome;
      mod.apply(ctx, {});
      r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
      check('经代理 GET health → service archmap', r.status === 200 && r.json()?.service === 'archmap', r.text);
      r = await request(DSH, 'POST', '/dsh-spyhop/api/project/open', { headers: { ...SAME_ORIGIN, cookie: 'dsh-auth-x=v1.s' }, body: JSON.stringify({ path: proj }) });
      check('经代理 POST open（浏览器同源 Origin + Cookie）→ 真内核守卫放行（Host 已改写、Origin 已剥）', r.status === 200 && r.json()?.mode === 'readonly', r.text);
      r = await request(DSH, 'GET', `/dsh-spyhop/api/graph?project=${encodeURIComponent(proj)}`);
      check('经代理 GET graph', r.status === 200 && Array.isArray(r.json()?.nodes), r.text);
      check('只读打开不写仓（临时项目目录仍为空）', !existsSync(join(proj, '.archmap')));
      dispose();
    } finally {
      child.kill();
    }
  } else {
    console.log('▶ 真内核：未设置 ARCHMAP_SELFTEST_KERNEL_EXE，跳过（可选段）');
  }

  // ------------------------------------------------------------------ ⑪ 内置内核兜底拉起（装上就能用，2026-11-21 拍板）
  const vendorExe = join(ROOT, 'vendor', 'archmapd.exe');
  if (process.platform !== 'win32') {
    console.log('▶ 内置内核兜底拉起：非 win32 平台跳过 spawn 冒烟（③ 分支文案断言照跑）');
  } else if (!existsSync(vendorExe)) {
    failed++;
    console.log(`  ✗ 内置内核兜底拉起：vendor/archmapd.exe 缺失（${vendorExe}），「内置内核随包分发」不成立`);
  } else {
    console.log('▶ 内置内核兜底拉起（隔离临时 HOME + 死端口探活，子进程测毕退出）：');
    let smokeDispose = () => {};
    try {
      // ③ 非 win32：不拉起，提示文案与拍板口径逐字一致（platform 注入直测获取链，探活指向死端口保证确定性）。
      const noneResult = await mod.acquireKernel(
        { ARCHMAP_KERNEL_URL: `http://127.0.0.1:${await deadPort()}`, ARCHMAP_HOME: join(TMP, 'acquire-none-home') },
        { vendorExe, platform: 'linux' },
      );
      check('③ 非 win32 不拉起，页面提示与拍板口径逐字一致',
        noneResult.kind === 'none' && noneResult.note === '内置内核仅限 Windows，请设置 ARCHMAP_KERNEL_URL 连接远程内核或自行编译。',
        noneResult.kind === 'none' ? noneResult.note : noneResult.kind);
      // ARCHMAP_KERNEL_SPAWN=0：禁用兜底拉起，回落现状行为（D7 发现 + kernel_down），提示带禁用说明。
      const hookHome = join(TMP, 'hook-home');
      mkdirSync(hookHome);
      process.env.ARCHMAP_HOME = hookHome;
      process.env.ARCHMAP_KERNEL_URL = `http://127.0.0.1:${await deadPort()}`;
      process.env.ARCHMAP_KERNEL_SPAWN = '0';
      mod.apply(ctx, {});
      smokeDispose = dispose;
      r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
      check('ARCHMAP_KERNEL_SPAWN=0：禁用兜底拉起，kernel_down 提示含禁用说明（回到只连外部内核的现状行为）',
        r.status === 502 && r.json()?.error?.code === 'kernel_down' && r.text.includes('ARCHMAP_KERNEL_SPAWN=0'),
        [r.status, r.text.slice(0, 220)]);
      smokeDispose();
      check('hook 段注销后路由撤下', routes.length === 0, routes.length);
      // ② 主链路：移除钩子 + env 指向死端口（探活必失败）→ apply → 兜底 spawn vendor/archmapd.exe → 就绪。
      const spawnHome = join(TMP, 'spawn-home');
      mkdirSync(spawnHome);
      delete process.env.ARCHMAP_KERNEL_SPAWN;
      process.env.ARCHMAP_HOME = spawnHome;
      process.env.ARCHMAP_CACHE_HOME = join(TMP, 'cache');
      process.env.ARCHMAP_USER_MEMORY = join(TMP, 'user-memory');
      mod.apply(ctx, {});
      smokeDispose = dispose;
      let health = null;
      for (let i = 0; i < 300 && !health; i++) {
        const res = await request(DSH, 'GET', '/dsh-spyhop/api/health').catch(() => null);
        if (res?.status === 200) health = res.json();
        else await delay(100);
      }
      check('② 兜底拉起：/api/health 经代理就绪（service archmap）', health?.service === 'archmap', health);
      check(`② 内置内核 version 与包版本一致（${pkg.version}）`, health?.version === pkg.version, [health?.version, pkg.version]);
      const pid = mod.spawnedKernelPid();
      check('② 自拉起子进程在案（pid 非 null、非宿主进程）', typeof pid === 'number' && pid > 0 && pid !== process.pid, pid);
      // 端口进程内持有：内核按 D10 自写 $ARCHMAP_HOME/config.json；把配置改钉到死端口后，代理仍走拉起地址。
      writeFileSync(join(spawnHome, 'config.json'), JSON.stringify({ kernel_url: `http://127.0.0.1:${await deadPort()}` }));
      r = await request(DSH, 'GET', '/dsh-spyhop/api/health');
      check('② 端口进程内持有：config.json 改写为死端口后请求仍成功（自拉起地址不随 config 漂移）',
        r.status === 200 && r.json()?.version === pkg.version, [r.status, r.text.slice(0, 120)]);
      // 生命周期跟随宿主：宿主停（effect 注销）→ 自拉起子进程退出。
      smokeDispose();
      let exited = false;
      for (let i = 0; i < 100 && !exited; i++) {
        try {
          process.kill(pid, 0);
          await delay(50);
        } catch {
          exited = true;
        }
      }
      check('② 宿主停 → 自拉起子进程退出、spawnedKernelPid 归零',
        exited && mod.spawnedKernelPid() === null, { pid, exited, latest: mod.spawnedKernelPid() });
    } finally {
      smokeDispose();
    }
  }

  // ------------------------------------------------------------------ ⑫ LLM 通道层（0.1.0 主菜B，需求正典 F1 插件侧）
  {
    console.log('▶ ⑫ LLM 通道层（关闭开关 / 沙箱降级链 / 三级解析 / prepare 桩 / 错误分类；真 LLM 冒烟不做——沙箱无 key，NO_ADAPTER 属预期）：');
    const restoreLlm = process.env.ARCHMAP_LLM;
    const restoreKey = process.env.SPYHOP_TEST_KEY;
    const llmEnvRestore = () => {
      if (restoreLlm === undefined) delete process.env.ARCHMAP_LLM; else process.env.ARCHMAP_LLM = restoreLlm;
      if (restoreKey === undefined) delete process.env.SPYHOP_TEST_KEY; else process.env.SPYHOP_TEST_KEY = restoreKey;
    };
    const {
      DEFAULT_LLM_TIMEOUT_MS,
      LlmUnavailable,
      createLlmGateway,
      readDefaultModelFromSettings,
      readProviderConnection,
      resolveApiKey,
    } = mod;
    // inject 不可用沙箱：任何 inject 调用都算设计失误（读面 peek 优先——cordis 缺服务时回调永不执行）
    const emptyCtx = { inject(names) { throw new Error(`inject 不应被调用：${names.join(',')}`); } };
    const settings = join(TMP, 'dsh-settings.yaml');
    const creds = join(TMP, 'dsh-credentials.yaml');
    const llmOpts = { settingsPath: settings, credentialsPath: creds };

    // ① 关闭开关态（ARCHMAP_LLM=0，照 ARCHMAP_KERNEL_SPAWN=0 先例）
    process.env.ARCHMAP_LLM = '0';
    const off = await createLlmGateway(emptyCtx, {}, llmOpts).generateText({ system: 's', prompt: 'p' });
    check('⑫① ARCHMAP_LLM=0：generateText 关闭态 unavailable + switch-off 原因链、inject 零触碰',
      off.via === 'unavailable' && off.text === undefined && off.provider === undefined && off.model === undefined
      && off.degradation?.length === 1 && off.degradation[0].startsWith('switch-off:'), off);
    const offStatus = createLlmGateway(emptyCtx, {}, llmOpts).llmStatus();
    check('⑫① llmStatus 关闭态：enabled=false / via=unavailable / levels 空',
      offStatus.enabled === false && offStatus.via === 'unavailable' && offStatus.levels.length === 0, offStatus);
    delete process.env.ARCHMAP_LLM;

    // ② inject 不可用沙箱：三级全败 → unavailable + 原因链（绝不抛崩宿主）
    const dead = createLlmGateway(emptyCtx, {}, llmOpts);
    const sand = await dead.generateText({ system: 's', prompt: 'p' });
    check('⑫② 沙箱（无宿主服务/无 settings/无 duty）：降级链走满三级 → via=unavailable + 原因链三级同序',
      sand.via === 'unavailable' && sand.text === undefined && sand.degradation?.length === 3
      && sand.degradation[0].startsWith('host-service:') && sand.degradation[1].startsWith('direct:')
      && sand.degradation[2].startsWith('config:'), sand);
    const sandStatus = dead.llmStatus();
    check('⑫② llmStatus 诊断：enabled=true / via=unavailable / route=null / 三级 levels 全败 + reasons 同序',
      sandStatus.enabled === true && sandStatus.via === 'unavailable' && sandStatus.route === null
      && sandStatus.levels.map((l) => l.level).join() === 'host-service,direct,config'
      && sandStatus.levels.every((l) => l.ok === false) && sandStatus.reasons.length === 3, sandStatus);
    check('⑫② 缺省时限 120s（hippo dshLlmComplete 同款）', DEFAULT_LLM_TIMEOUT_MS === 120_000, DEFAULT_LLM_TIMEOUT_MS);

    // ③ 三级顺序与 ②③ 级解析（纯解析函数 + 临时 settings/creds + 本地桩上游，零真实 LLM 零外网）
    const yaml = [
      'someOther:',
      '  provider: x',
      'agent-default-model:',
      '  provider: spytest',
      '  model: spy-model-9',
      'llm:',
      '  providers:',
      '    spytest:',
      '      baseURL: https://api.example.test/v1',
      '      api: anthropic-messages',
      '      apiKeyEnv: SPYHOP_TEST_KEY',
      '    otherp:',
      '      baseURL: https://n.example.test',
      '  root: 1',
    ].join('\n');
    check('⑫③ readDefaultModelFromSettings：agent-default-model 行 → 路由（无行 → null）',
      readDefaultModelFromSettings(yaml)?.provider === 'spytest' && readDefaultModelFromSettings(yaml)?.model === 'spy-model-9'
      && readDefaultModelFromSettings('no such key:') === null, readDefaultModelFromSettings(yaml));
    check('⑫③ readProviderConnection：provider 节切到下一同级节（baseURL/api/apiKeyEnv）+ 缺节 null',
      readProviderConnection(yaml, 'spytest')?.baseURL === 'https://api.example.test/v1'
      && readProviderConnection(yaml, 'spytest')?.api === 'anthropic-messages'
      && readProviderConnection(yaml, 'spytest')?.apiKeyEnv === 'SPYHOP_TEST_KEY'
      && readProviderConnection(yaml, 'ghost') === null, readProviderConnection(yaml, 'spytest'));
    check('⑫③ resolveApiKey：env 优先 → 凭证库兜底 → 都无 null；未声明 env = 无鉴权空串',
      resolveApiKey('SPYHOP_TEST_KEY', { SPYHOP_TEST_KEY: 'k-env' }, creds) === 'k-env'
      && resolveApiKey('SPYHOP_TEST_KEY', {}, creds) === null
      && resolveApiKey('', {}, creds) === '', 'creds 不存在时不应抛错');
    writeFileSync(creds, "SPYHOP_TEST_KEY: 'k-creds'\n");
    check('⑫③ resolveApiKey：凭证库兜底读取', resolveApiKey('SPYHOP_TEST_KEY', {}, creds) === 'k-creds');

    // ③ 级 config 直连桩上游（openai 兼容）：生成真走该级 + reasoning_content 兜底
    const seen = [];
    const openaiUp = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body: JSON.parse(b) });
        const empty = seen.length === 2; // 第二次：content 空 → reasoning_content 兜底
        const t = JSON.stringify({ choices: [{ message: empty ? { content: '', reasoning_content: '思考通道兜底' } : { content: '桩响应-ok' } }] });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
        res.end(t);
      });
    });
    const upPort = await listen(openaiUp);
    const upUrl = `http://127.0.0.1:${upPort}`;
    process.env.SPYHOP_TEST_KEY = 'k-env';
    const dutyRes = await createLlmGateway(emptyCtx, {
      dutyProvider: 'duty-p', dutyModel: 'duty-model-x', dutyBaseURL: upUrl, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'openai-completions',
    }, llmOpts).generateText({ system: 'sys-text', prompt: 'user-text' });
    check('⑫③ duty 直连桩上游：via=config / 文本聚合 / Bearer key / system+user 消息形',
      dutyRes.via === 'config' && dutyRes.provider === 'duty-p' && dutyRes.model === 'duty-model-x' && dutyRes.text === '桩响应-ok'
      && seen[0]?.headers.authorization === 'Bearer k-env'
      && seen[0]?.body.model === 'duty-model-x' && seen[0]?.body.max_tokens === 8192
      && seen[0]?.body.messages[0].role === 'system' && seen[0]?.body.messages[0].content === 'sys-text'
      && seen[0]?.body.messages[1].role === 'user' && seen[0]?.body.messages[1].content === 'user-text', { dutyRes, seen: seen[0] });
    const dutyFallback = await createLlmGateway(emptyCtx, {
      dutyModel: 'm', dutyBaseURL: upUrl, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'openai-completions',
    }, llmOpts).generateText({ system: 's', prompt: 'p', maxTokens: 123 });
    check('⑫③ 思考模型 reasoning_content 兜底（content 空时）+ maxTokens 透传（hippo 同款）',
      dutyFallback.text === '思考通道兜底' && dutyFallback.via === 'config' && seen[1]?.body.max_tokens === 123, dutyFallback);
    delete process.env.SPYHOP_TEST_KEY;
    const dutyNoKey = await createLlmGateway(emptyCtx, { dutyModel: 'm', dutyBaseURL: upUrl, dutyApiKeyEnv: 'SPYHOP_NOPE_KEY' }, llmOpts)
      .generateText({ system: 's', prompt: 'p' });
    check('⑫③ duty key 未配置：config 级不可用，原因链点名 dutyApiKeyEnv、桩零触碰',
      dutyNoKey.via === 'unavailable' && dutyNoKey.degradation.some((d) => d.startsWith('config:') && d.includes('SPYHOP_NOPE_KEY'))
      && seen.length === 2, dutyNoKey);

    // ③ 级 anthropic-messages 分协议直连：/v1/messages + x-api-key + text 块拼接
    const seenAnth = [];
    const anthUp = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seenAnth.push({ url: req.url, headers: req.headers, body: JSON.parse(b) });
        const t = JSON.stringify({ content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'A' }, { type: 'text', text: 'B' }] });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
        res.end(t);
      });
    });
    const anthPort = await listen(anthUp);
    process.env.SPYHOP_TEST_KEY = 'k-anth';
    const anthRes = await createLlmGateway(emptyCtx, {
      dutyModel: 'claude-x', dutyBaseURL: `http://127.0.0.1:${anthPort}`, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'anthropic-messages',
    }, llmOpts).generateText({ system: 's', prompt: 'p', maxTokens: 100 });
    check('⑫③ anthropic-messages 分协议直连：/v1/messages + x-api-key + text 块拼接（thinking 块分开）',
      anthRes.via === 'config' && anthRes.text === 'AB'
      && seenAnth[0]?.url.endsWith('/v1/messages') && seenAnth[0]?.headers['x-api-key'] === 'k-anth'
      && seenAnth[0]?.headers['anthropic-version'] === '2023-06-01'
      && seenAnth[0]?.body.system === 's' && seenAnth[0]?.body.max_tokens === 100
      && Boolean(seenAnth[0]?.body.thinking?.budget_tokens), { anthRes, seen: seenAnth[0] });
    // 债修复断言（0.1.0 P2）：budget_tokens 钳 min(2048, maxTokens-1)——固定 2048 在 maxTokens ≤ 2048 时
    // 会被 anthropic 以 budget ≥ max_tokens 整单拒绝；maxTokens 3000 → 2048、maxTokens 100 → 99。
    await createLlmGateway(emptyCtx, {
      dutyModel: 'claude-x', dutyBaseURL: `http://127.0.0.1:${anthPort}`, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'anthropic-messages',
    }, llmOpts).generateText({ system: 's', prompt: 'p', maxTokens: 3000 });
    check('⑫③ 债修复：budget_tokens 钳 min(2048, maxTokens-1)（3000→2048、100→99，恒 < max_tokens）',
      seenAnth[1]?.body.max_tokens === 3000 && seenAnth[1]?.body.thinking?.budget_tokens === 2048
      && seenAnth[0]?.body.max_tokens === 100 && seenAnth[0]?.body.thinking?.budget_tokens === 99,
      { b0: seenAnth[0]?.body.thinking, b1: seenAnth[1]?.body.thinking });
    llmEnvRestore();

    // ④ ① 级 prepare/stream 参数构造桩（@deepseek-ai/dsh-llm 的真实 createUserMessage）+ 错误分类桩
    const dshLlmMod = await import('@deepseek-ai/dsh-llm');
    let preparedCalls = 0;
    let dispatches = 0;
    const streamRequests = [];
    const stubLlm = {
      async prepareCall(config) {
        preparedCalls++;
        return {
          config,
          async *stream(request) {
            dispatches++;
            streamRequests.push(request);
            yield { type: 'text-delta', index: 0, text: '你好' };
            yield { type: 'text-delta', index: 0, text: '，鲸瞰' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    };
    const richCtx = {
      llm: stubLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p1', model: 'm1', reasoningEffort: 'high' }) },
      inject(names, cb) { return cb({ llm: stubLlm }); },
    };
    const richGw = createLlmGateway(richCtx, {}, llmOpts);
    const hs = await richGw.generateText({ system: 'SYS', prompt: 'USER', maxTokens: 777, timeoutMs: 5000 });
    check('⑫④ host-service：text-delta 聚合完整文本 + via/provider/model 落 ① 级路由',
      hs.text === '你好，鲸瞰' && hs.via === 'host-service' && hs.provider === 'p1' && hs.model === 'm1' && hs.degradation === undefined, hs);
    check('⑫④ prepare 恰一次、单次 dispatch；call-config 与 prepared.config 完全一致（INVALID_PREPARED_CALL 守卫）+ maxTokens 进 prepare',
      preparedCalls === 1 && dispatches === 1
      && streamRequests[0].provider === 'p1' && streamRequests[0].model === 'm1' && streamRequests[0].maxTokens === 777
      && streamRequests[0].system === 'SYS', { preparedCalls, dispatches, req: streamRequests[0] });
    const um = streamRequests[0].messages[0];
    check('⑫④ createUserMessage 形态（hippo 同款）：role user / text 块 / source kind user / AbortSignal 可配',
      um.role === 'user' && um.content[0].type === 'text' && um.content[0].text === 'USER'
      && um.source?.kind === 'user' && streamRequests[0].signal instanceof AbortSignal, { um, sig: streamRequests[0]?.signal });
    const richStatus = richGw.llmStatus();
    check('⑫④ llmStatus 富沙箱：链走 ① host-service + route p1/m1',
      richStatus.via === 'host-service' && richStatus.route?.provider === 'p1' && richStatus.route?.model === 'm1'
      && richStatus.levels[0].ok === true, richStatus);

    const mkErrCtx = (llm) => ({
      llm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p1', model: 'm1' }) },
      inject(names, cb) { return cb({ llm }); },
    });
    const noAdapter = { async prepareCall() { const e = new Error('no adapter registered for provider p1'); e.code = 'NO_ADAPTER'; throw e; } };
    const er = await createLlmGateway(mkErrCtx(noAdapter), {}, llmOpts).generateText({ system: 's', prompt: 'p', timeoutMs: 1000 });
    check('⑫④ 错误分类 NO_ADAPTER：降级原因 [no-adapter] 并继续走后续级（不抛崩）',
      er.via === 'unavailable' && er.degradation.some((d) => d.startsWith('host-service:') && d.includes('[no-adapter]')), er);
    check('⑫④ 债修复：原因链按真实降级顺序单遍记录（① 动态失败在链首，②③ 静态失败按链序随其后——主菜B 原实现静态集齐在前、动态失败被挤链尾失真）',
      er.via === 'unavailable' && er.degradation?.length === 3
      && er.degradation[0].startsWith('host-service: [no-adapter]')
      && er.degradation[1].startsWith('direct:')
      && er.degradation[2].startsWith('config:'), er.degradation);
    const invalid = { async prepareCall() { return { config: {}, async *stream() { throw new Error('INVALID_PREPARED_CALL: config changed before adapter dispatch'); } }; } };
    const ip = await createLlmGateway(mkErrCtx(invalid), {}, llmOpts).generateText({ system: 's', prompt: 'p', timeoutMs: 1000 });
    check('⑫④ 错误分类 INVALID_PREPARED_CALL：降级原因 [invalid-prepared-call]',
      ip.via === 'unavailable' && ip.degradation.some((d) => d.startsWith('host-service:') && d.includes('[invalid-prepared-call]')), ip);
    const timedOut = {
      async prepareCall(config) {
        return { config, async *stream() { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; } };
      },
    };
    const to = await createLlmGateway(mkErrCtx(timedOut), {}, llmOpts).generateText({ system: 's', prompt: 'p', timeoutMs: 50 });
    check('⑫④ 错误分类 超时：AbortSignal 路径 [timeout]',
      to.via === 'unavailable' && to.degradation.some((d) => d.startsWith('host-service:') && d.includes('[timeout]')), to);
    const hangCtx = {
      llm: stubLlm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      inject() { /* 服务瞬态缺席：回调永不启动 */ },
    };
    const t0 = Date.now();
    const fr = await createLlmGateway(hangCtx, {}, llmOpts).generateText({ system: 's', prompt: 'p' });
    check('⑫④ inject 保险丝：回调未启动 → [service-missing] 降级（≈5s 兜底，不挂死）',
      fr.via === 'unavailable' && fr.degradation.some((d) => d.startsWith('host-service:') && d.includes('[service-missing]'))
      && Date.now() - t0 < 9000, { fr, ms: Date.now() - t0 });
    check('⑫④ LlmUnavailable 可导出复用（stage 语义稳定）',
      new LlmUnavailable('no-adapter', 'x') instanceof Error && new LlmUnavailable('no-adapter', 'x').stage === 'no-adapter');
    console.log('  ℹ 真 LLM 冒烟不做（沙箱无 key；沙箱 profile 无适配器 NO_ADAPTER 属预期）——见 evidence 注记');
  }

  // ------------------------------------------------------------------ ⑬ 生成编排路由（0.1.0 P2 切片2）
  {
    console.log('▶ ⑬ 生成编排路由（POST /dsh-spyhop/api/generate/produce：seed 拉取 → prompt → LLM 桩 → 解析容错 → 校验 → inbox/submit kind=generate；全桩不真调 LLM）：');
    const restore13 = {
      url: process.env.ARCHMAP_KERNEL_URL,
      home: process.env.ARCHMAP_HOME,
      spawn: process.env.ARCHMAP_KERNEL_SPAWN,
      llm: process.env.ARCHMAP_LLM,
      key: process.env.SPYHOP_TEST_KEY,
      dshSettings: process.env.ARCHMAP_DSH_SETTINGS,
      dshCreds: process.env.ARCHMAP_DSH_CREDENTIALS,
    };
    const restore13Env = () => {
      for (const [k, v] of Object.entries(restore13)) {
        const name = { url: 'ARCHMAP_KERNEL_URL', home: 'ARCHMAP_HOME', spawn: 'ARCHMAP_KERNEL_SPAWN', llm: 'ARCHMAP_LLM', key: 'SPYHOP_TEST_KEY', dshSettings: 'ARCHMAP_DSH_SETTINGS', dshCreds: 'ARCHMAP_DSH_CREDENTIALS' }[k];
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    };
    // 隔离：direct 级的 dsh 配置读面经 env 钩子指到临时目录（绝不读真实 ~/.dsh）；LLM 上游为本地桩。
    process.env.ARCHMAP_DSH_SETTINGS = join(TMP, 'dsh-settings-13.yaml'); // 不存在 → ② direct 级如实失败
    process.env.ARCHMAP_DSH_CREDENTIALS = join(TMP, 'dsh-creds-13.yaml');
    process.env.SPYHOP_TEST_KEY = 'k-13';
    delete process.env.ARCHMAP_LLM;
    const upstreamBodies = [];
    let upstreamScript = []; // 每次上游请求弹出一个 {status?, text}；缺省回合法空提案
    const upstream = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        upstreamBodies.push(JSON.parse(b));
        const next = upstreamScript.shift() ?? { status: 200, text: '{"features":[],"flowEdges":[],"rationale":""}' };
        const t = JSON.stringify({ choices: [{ message: { content: next.text } }] });
        res.writeHead(next.status ?? 200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
        res.end(t);
      });
    });
    const up13Port = await listen(upstream);
    const duty13 = {
      dutyProvider: 'duty-p', dutyModel: 'duty-m',
      dutyBaseURL: `http://127.0.0.1:${up13Port}`, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'openai-completions',
    };
    const G = await mockKernel({});
    process.env.ARCHMAP_KERNEL_URL = G.url;
    process.env.ARCHMAP_HOME = join(TMP, 'home-13');
    mkdirSync(process.env.ARCHMAP_HOME);
    process.env.ARCHMAP_KERNEL_SPAWN = '0';
    const PRODUCE = '/dsh-spyhop/api/generate/produce';
    const post13 = (payload) => request(DSH, 'POST', PRODUCE, { headers: SAME_ORIGIN, body: JSON.stringify(payload) });
    let dispose13 = () => {}; // 每次 apply 后由 scope.effect 赋最新注销函数（finally 里统一撤本轮路由）
    try {
      // ---- ① 主链路：seed 拉取 + prompt 快照 + 解析 + 校验拒绝坏 files/坏端点/空名 + submit kind=generate 载荷 ----
      mod.apply(ctx, { ...duty13 });
      dispose13 = dispose;
      upstreamScript = [{
        text: JSON.stringify({
          features: [
            { name: '解析种子', description: '读取并解析项目文件', files: ['lib/a.ts', 'lib/ghost.ts'] },
            { name: '   ', description: '空白名应被拒', files: [] },
            { name: '渲染画布', description: '把解析结果画到画布', files: ['lib/b.ts'] },
          ],
          flowEdges: [
            { from: '解析种子', to: '渲染画布', label: '解析完进入渲染' },
            { from: '解析种子', to: '不存在的功能', label: '坏端点应被拒' },
          ],
          rationale: '按文件聚簇成两个闭环',
        }),
      }];
      const seedsBefore = G.count('/api/generate/seed');
      const ok13 = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      const okBody = ok13.json();
      check('⑬① 编排路由 200：候选计数/via/candidateId/降级链透传（config 级成功，前面两级静态跳过按真实顺序）',
        ok13.status === 200 && okBody?.ok === true && okBody.features === 2 && okBody.flowEdges === 1
        && okBody.via === 'config' && okBody.candidateId === 'generate:1' && okBody.parseFailed === false
        && Array.isArray(okBody.degradation) && okBody.degradation.length === 2
        && okBody.degradation[0].startsWith('host-service:') && okBody.degradation[1].startsWith('direct:'), okBody);
      check('⑬① seed 拉取：内核恰收到 1 次 GET /api/generate/seed?project=<URL 编码项目路径>',
        G.count('/api/generate/seed') === seedsBefore + 1
        && G.seen.find((s) => s.url.startsWith('/api/generate/seed'))?.url.includes(encodeURIComponent('D:\\x')),
        G.seen.filter((s) => s.url.startsWith('/api/generate/seed')).map((s) => s.url));
      const up0 = upstreamBodies[0];
      check('⑬① prompt 快照（system=功能聚簇规则）：粒度标准拍板句 + JSON 输出形状 + 绝不发明路径/端点须真实存在',
        up0?.messages?.[0]?.role === 'system'
        && up0.messages[0].content.includes('完整行为闭环')
        && up0.messages[0].content.includes('flowEdges')
        && up0.messages[0].content.includes('rationale')
        && up0.messages[0].content.includes('绝不发明路径')
        && up0.messages[0].content.includes('JSON'), up0?.messages?.[0]?.content?.slice(0, 120));
      check('⑬① prompt 快照（user=种子投喂）：文件树路径 + 现有功能 id/名称 + 项目路径全部在场',
        up0?.messages?.[1]?.content.includes('lib/a.ts') && up0.messages[1].content.includes('lib/b.ts')
        && up0.messages[1].content.includes('F1') && up0.messages[1].content.includes('采集')
        && up0.messages[1].content.includes('D:\\x') && up0.messages[1].content.includes('initialized=true'),
        up0?.messages?.[1]?.content?.slice(0, 200));
      check('⑬① LLM 桩上游按直连配方收到 openai 兼容请求（duty 模型 / max_tokens 缺省 8192 / system+user 两消息）',
        up0?.model === 'duty-m' && up0?.max_tokens === 8192
        && up0?.messages?.[0]?.role === 'system' && up0?.messages?.[1]?.role === 'user',
        up0 && { model: up0.model, max: up0.max_tokens });
      const sub0 = G.submits[0];
      check('⑬① submit kind=generate 载荷正确：kind/by/title + features 坏 files 剔除（ghost 不在）+ 空名功能整条拒',
        sub0?.kind === 'generate' && sub0?.by === 'dsh-spyhop'
        && sub0?.title.includes('2 个功能') && sub0?.title.includes('1 条流程边')
        && sub0?.payload?.features?.length === 2
        && sub0.payload.features[0].name === '解析种子'
        && JSON.stringify(sub0.payload.features[0].files) === '["lib/a.ts"]'
        && sub0.payload.features[1].name === '渲染画布'
        && sub0.payload.meta?.validation?.droppedFeatures === 1
        && sub0.payload.meta?.validation?.droppedFiles === 1, sub0);
      check('⑬① 校验拒绝坏 flow 端点：seed 里不存在的端点整条剔除（好边原样保留 + label 白话透传）',
        sub0?.payload?.flowEdges?.length === 1
        && sub0.payload.flowEdges[0].from === '解析种子' && sub0.payload.flowEdges[0].to === '渲染画布'
        && sub0.payload.flowEdges[0].label === '解析完进入渲染'
        && sub0.payload.meta?.validation?.droppedEdges === 1
        && sub0.payload.rationale === '按文件聚簇成两个闭环'
        && sub0.payload.meta?.via === 'config', sub0?.payload);
      const badJson = await request(DSH, 'POST', PRODUCE, { headers: SAME_ORIGIN, body: '{broken' });
      const noProject = await request(DSH, 'POST', PRODUCE, { headers: SAME_ORIGIN, body: '{}' });
      check('⑬① 请求体坏 JSON → 400 bad_json；缺 project → 400 bad_param（白话指缺什么）',
        badJson.status === 400 && badJson.json()?.error?.code === 'bad_json'
        && noProject.status === 400 && noProject.json()?.error?.code === 'bad_param'
        && noProject.json()?.error?.message.includes('project'), [badJson.status, noProject.json()]);

      // ---- ② 解析容错三例（围栏 / 前后杂讯 / 截断补平），三连发各进一条候选 ----
      upstreamScript = [
        { text: '```json\n{"features":[{"name":"围栏甲","description":"d","files":["lib/a.ts"]}],"flowEdges":[{"from":"围栏甲","to":"F1","label":"接现有采集"}],"rationale":"r1"}\n```' },
        { text: '好的，提案如下：\n{"features":[{"name":"杂讯乙","description":"d","files":["lib/b.ts"]}],"flowEdges":[],"rationale":"r2"}\n以上就是全部内容。' },
        { text: '{"features":[{"name":"截断丙","description":"d","files":["lib/a.ts"' },
      ];
      const tol = [];
      for (let i = 0; i < 3; i++) tol.push(await post13({ project: 'D:\\x', timeoutMs: 4000 }));
      check('⑬② 解析容错三例全 200（markdown 围栏 / 前后杂讯截取 / 截断补平）且各进一条候选',
        tol.every((x) => x.status === 200 && x.json()?.ok === true && x.json().features === 1)
        && tol[0].json().flowEdges === 1 && tol[1].json().flowEdges === 0 && tol[2].json().flowEdges === 0
        && G.submits.length === 4
        && G.submits[1]?.payload?.features?.[0]?.name === '围栏甲'
        && G.submits[2]?.payload?.features?.[0]?.name === '杂讯乙'
        && G.submits[3]?.payload?.features?.[0]?.name === '截断丙', G.submits.map((s) => s?.payload?.features?.[0]?.name));
      check('⑬② 围栏例的流程边连到现有功能 id（端点校验放行 seed 既有 id）',
        G.submits[1]?.payload?.flowEdges?.[0]?.to === 'F1' && G.submits[1]?.payload?.flowEdges?.[0]?.from === '围栏甲',
        G.submits[1]?.payload?.flowEdges);

      // ---- ③ ARCHMAP_LLM=0 关闭态：503 llm_off，不拉种子不碰上游不进收件箱 ----
      const seedsOff = G.count('/api/generate/seed');
      const subsOff = G.submits.length;
      const upsOff = upstreamBodies.length;
      process.env.ARCHMAP_LLM = '0';
      const off13 = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      process.env.ARCHMAP_LLM = undefined;
      delete process.env.ARCHMAP_LLM;
      check('⑬③ ARCHMAP_LLM=0：明确不可用态 503 llm_off（「LLM 通道已关闭」白话文案），内核/上游/收件箱全零触碰',
        off13.status === 503 && off13.json()?.error?.code === 'llm_off'
        && off13.json().error.message.includes('LLM 通道已关闭')
        && G.count('/api/generate/seed') === seedsOff && upstreamBodies.length === upsOff && G.submits.length === subsOff,
        off13.json());

      // ---- ④ LLM 不可用降级态（静态三级全败）：503 llm_unavailable + 原因链三级透传 ----
      dispose13();
      mod.apply(ctx, {});
      dispose13 = dispose;
      const unavail = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      check('⑬④ LLM 不可用（无宿主服务/无 settings/无 duty）：503 llm_unavailable + reasons 三级同序透传，内核/上游零触碰',
        unavail.status === 503 && unavail.json()?.error?.code === 'llm_unavailable'
        && Array.isArray(unavail.json().reasons) && unavail.json().reasons.length === 3
        && unavail.json().reasons[0].startsWith('host-service:') && unavail.json().reasons[1].startsWith('direct:')
        && unavail.json().reasons[2].startsWith('config:')
        && G.count('/api/generate/seed') === seedsOff && upstreamBodies.length === upsOff, unavail.json());

      // ---- ⑤ LLM 动态失败（duty 级静态可用但桩上游 500）：降级链走全 → llm_unavailable 带动态原因 ----
      dispose13();
      mod.apply(ctx, { ...duty13 });
      dispose13 = dispose;
      upstreamScript = [{ status: 500, text: 'nope' }];
      const dynFail = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      check('⑬⑤ LLM 动态失败（上游 500）：503 llm_unavailable + reasons 链含 [stream-failed] 与上游状态码',
        dynFail.status === 503 && dynFail.json()?.error?.code === 'llm_unavailable'
        && Array.isArray(dynFail.json().reasons) && dynFail.json().reasons.length === 3
        && dynFail.json().reasons[2].includes('[stream-failed]') && dynFail.json().reasons[2].includes('500'),
        dynFail.json());

      // ---- ⑥ 解析失败绝不静默丢弃：原文附进收件箱候选 ----
      upstreamScript = [{ text: '第一卷：这完全不是 JSON 的散文内容。' }];
      const badParse = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      const bp = G.submits[G.submits.length - 1];
      check('⑬⑥ 解析失败：路由仍 200 且 parseFailed 如实标注，原文与失败原因附进收件箱候选（绝不静默丢弃）',
        badParse.status === 200 && badParse.json()?.ok === true && badParse.json().parseFailed === true
        && badParse.json().features === 0 && badParse.json().flowEdges === 0
        && typeof badParse.json().parseError === 'string' && badParse.json().parseError.includes('不是可解析的 JSON')
        && bp?.payload?.parseError?.includes('不是可解析的 JSON')
        && bp?.payload?.raw?.includes('完全不是 JSON')
        && bp?.title.includes('解析失败') && bp?.payload?.features?.length === 0,
        { resp: badParse.json(), sub: bp });

      // ---- ⑦ 内核错误透传：seed project_not_open 原样回传；GET 不拦（内核面照走代理）----
      const subsBeforeGhost = G.submits.length;
      const ghost = await post13({ project: 'D:\\ghost', timeoutMs: 4000 });
      check('⑬⑦ 内核 seed 404 project_not_open：状态/错误码/白话信息原样透传，收件箱零新增',
        ghost.status === 404 && ghost.json()?.error?.code === 'project_not_open'
        && ghost.json().error.message.includes('D:\\ghost') && G.submits.length === subsBeforeGhost,
        ghost.json());
      const subBeforeGet = G.submits.length;
      const getProduce = await request(DSH, 'GET', `${PRODUCE}?project=${encodeURIComponent('D:\\x')}`);
      check('⑬⑦ GET produce 不被编排拦（宿主只拦 POST）：照走代理由内核回 404（内核 /api 面不收编）',
        getProduce.status === 404 && getProduce.json()?.error?.code === 'not_found' && G.submits.length === subBeforeGet,
        getProduce.json());

      // ---- ⑧ app 前缀同一编排入口（/dsh-spyhop/app/api/* ≡ /dsh-spyhop/api/*）----
      upstreamScript = [{ text: '{"features":[{"name":"入口丁","description":"d","files":["lib/a.ts"]}],"flowEdges":[],"rationale":"r"}' }];
      const viaApp = await request(DSH, 'POST', '/dsh-spyhop/app/api/generate/produce', { headers: SAME_ORIGIN, body: JSON.stringify({ project: 'D:\\x', timeoutMs: 4000 }) });
      check('⑬⑧ app 前缀同层入口：同一编排代码路径可达（200 ok + 候选计数）',
        viaApp.status === 200 && viaApp.json()?.ok === true && viaApp.json().features === 1
        && G.submits.at(-1)?.payload?.features?.[0]?.name === '入口丁', viaApp.json());

      // ---- ⑨ 实机验收修复（2026-11-23）：不可用态四情形 + produce/llmstatus 两路由结构化（桩，不真调模型）----
      // 背景：真实 dsh 沙箱（无模型）里 produce/llmstatus 曾双双 500，页面裸露英文内部术语
      // 「cannot get property "llm" without inject」。根因：cordis ctx 是 Proxy，服务未由在位 fiber
      // 提供时属性读 ctx.llm 是**抛错**语义而非 undefined（src/llm.ts peekService 注解有源码行号与
      // 实测矩阵）；修复=服务探测改走 ctx.reflect.get(name, true)（cordis 官方无 inject 要求的读）。
      const LLMSTATUS = '/dsh-spyhop/api/generate/llmstatus';
      const getLlmStatus = () => request(DSH, 'GET', LLMSTATUS);
      // ① 宿主模型服务缺失 / ④ 降级链全不可用（cordis 代理形 ctx：属性读抛错——修复前这里直接 500）。
      const proxyLikeCtx = {
        get llm() { throw new Error('cannot get property "llm" without inject'); },
        get agentDefaultModel() { throw new Error('cannot get property "agentDefaultModel" without inject'); },
        inject(names, cb) { return cb(names.includes('llm') ? { llm: undefined } : scope); },
      };
      dispose13();
      mod.apply(proxyLikeCtx, {});
      dispose13 = dispose;
      const seedsP9 = G.count('/api/generate/seed');
      const subsP9 = G.submits.length;
      const upsP9 = upstreamBodies.length;
      const unavailP9 = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      const up9 = unavailP9.json();
      check('⑬⑨① cordis 代理形 ctx（属性读抛错）：produce 503 + 结构化 llm_unavailable（code/中文 message/via/降级原因链三级同序），内核/上游/收件箱零触碰',
        unavailP9.status === 503 && up9?.error?.code === 'llm_unavailable'
        && typeof up9.error.message === 'string' && up9.error.message.length > 0
        && up9.via === 'unavailable' && Array.isArray(up9.reasons) && up9.reasons.length === 3
        && up9.reasons[0].startsWith('host-service:') && up9.reasons[1].startsWith('direct:') && up9.reasons[2].startsWith('config:')
        && G.count('/api/generate/seed') === seedsP9 && upstreamBodies.length === upsP9 && G.submits.length === subsP9,
        up9);
      const stP9 = await getLlmStatus();
      const stj9 = stP9.json();
      check('⑬⑨① llmstatus 同形：503 + llm_unavailable + via/levels/reasons 结构化（修复前 500 英文裸露）',
        stP9.status === 503 && stj9?.error?.code === 'llm_unavailable' && stj9.via === 'unavailable'
        && stj9.enabled === true && Array.isArray(stj9.levels) && stj9.levels.length === 3
        && Array.isArray(stj9.reasons) && stj9.reasons.length === 3, stj9);
      check('⑬⑨① llmstatus 503 体错误包中文 message 不带英文内部术语（cannot/inject/llm 字样零出现）',
        typeof stj9?.error?.message === 'string' && !/cannot|inject|\bllm\b/i.test(stj9.error.message), stj9?.error?.message);
      // 同一代理形 ctx + duty 桩（③ config 级可用）：属性读抛错误不得毒化降级链——produce 照常 200（回归守卫）。
      dispose13();
      mod.apply(proxyLikeCtx, { ...duty13 });
      dispose13 = dispose;
      upstreamScript = [{ text: '{"features":[{"name":"链毒化丁","description":"d","files":["lib/a.ts"]}],"flowEdges":[],"rationale":"r"}' }];
      const stillOk = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      check('⑬⑨① 属性读抛错误不毒化链路：①② 级如实缺席、③ duty 桩照常成功 → produce 200 + via=config（修复前 500）',
        stillOk.status === 200 && stillOk.json()?.ok === true && stillOk.json().via === 'config', stillOk.json());
      const stOk9 = await getLlmStatus();
      check('⑬⑨① llmstatus 通道可用时行为不变：200 + enabled/via=config/route=duty-m/levels 三级全量',
        stOk9.status === 200 && stOk9.json()?.enabled === true && stOk9.json().via === 'config'
        && stOk9.json().route?.model === 'duty-m' && stOk9.json().levels?.length === 3, stOk9.json());

      // ② 适配器缺失：宿主 llm 服务在位（桩）但 provider 无适配器（NO_ADAPTER 动态失败——静态链走通、
      // 生成时降级）→ produce 503 llm_unavailable 带原因链；种子已拉（动态失败晚于静态短路）但收件箱零触碰。
      const seedsP9b = G.count('/api/generate/seed'); // 基线现取（上面 stillOk 案例拉过一次种子）
      const upsP9b = upstreamBodies.length; // 同理现取（stillOk 案例打过一次桩上游）
      const subsP9b = G.submits.length; // 同理现取（stillOk 案例成功提交过一次候选）
      const noAdapterStub = {
        async prepareCall() {
          const e = new Error('no adapter registered for provider p1');
          e.code = 'NO_ADAPTER';
          throw e;
        },
      };
      const noAdapterCtx = {
        llm: noAdapterStub,
        agentDefaultModel: { currentSelection: () => ({ provider: 'p1', model: 'm1' }) },
        inject(names, cb) { return cb(names.includes('llm') ? { llm: noAdapterStub } : scope); },
      };
      dispose13();
      mod.apply(noAdapterCtx, {});
      dispose13 = dispose;
      const adaptP9 = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      check('⑬⑨② 适配器缺失（NO_ADAPTER）：produce 503 llm_unavailable + via + 原因链 [no-adapter] 在 ① 级且链序①②③，收件箱/上游零触碰（种子恰多拉 1 次）',
        adaptP9.status === 503 && adaptP9.json()?.error?.code === 'llm_unavailable' && adaptP9.json().via === 'unavailable'
        && Array.isArray(adaptP9.json().reasons) && adaptP9.json().reasons.length === 3
        && adaptP9.json().reasons[0].includes('[no-adapter]')
        && adaptP9.json().reasons[1].startsWith('direct:') && adaptP9.json().reasons[2].startsWith('config:')
        && G.submits.length === subsP9b && upstreamBodies.length === upsP9b
        && G.count('/api/generate/seed') === seedsP9b + 1, adaptP9.json());

      // ③ ARCHMAP_LLM=0 关闭：produce 与 llmstatus 都 503 llm_off（结构化体带 via 与原因链）。
      const seedsP9c = G.count('/api/generate/seed');
      const upsP9c = upstreamBodies.length;
      process.env.ARCHMAP_LLM = '0';
      const offP9 = await post13({ project: 'D:\\x', timeoutMs: 4000 });
      const offStatP9 = await getLlmStatus();
      delete process.env.ARCHMAP_LLM;
      check('⑬⑨③ ARCHMAP_LLM=0：produce 与 llmstatus 都 503 llm_off + via=unavailable + 原因链（不拉种子不碰上游）',
        offP9.status === 503 && offP9.json()?.error?.code === 'llm_off' && offP9.json().via === 'unavailable'
        && Array.isArray(offP9.json().reasons) && offP9.json().reasons.length >= 1
        && offStatP9.status === 503 && offStatP9.json()?.error?.code === 'llm_off'
        && offStatP9.json().enabled === false && offStatP9.json().via === 'unavailable'
        && G.count('/api/generate/seed') === seedsP9c && upstreamBodies.length === upsP9c,
        { off: offP9.json(), stat: offStatP9.json() });
    } finally {
      dispose13?.();
      restore13Env();
      await shutdown(G.server);
      await shutdown(upstream);
    }
  }

  // ------------------------------------------------------------------ ⑭ P8 桌面批：demo 注入 + LLM 状态端点面
  {
    console.log('▶ ⑭ P8 桌面批（demo 注入桩 / demo 路径解析序 / LLM 状态端点常量）：');
    const { injectDemoScript, resolveDemoProjectPath, LLM_STATUS_KERNEL_PATH } =
      await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href);
    check('⑭① injectDemoScript：插进 </head> 前（页面脚本运行前已就位）',
      injectDemoScript('<html><head><title>t</title></head><body></body></html>', '"D:/d/w"')
        === '<html><head><title>t</title><script>window.__spyhopDemoProject="D:/d/w";</script></head><body></body></html>');
    check('⑭① injectDemoScript：无 head 时插最前（模板恒有 head，防御位）',
      injectDemoScript('<html><body></body></html>', '"x"').startsWith('<script>window.__spyhopDemoProject="x";</script><html>'));
    check('⑭① injectDemoScript：反斜杠路径经 JSON 转义安全（调用方 JSON.stringify 契约）',
      injectDemoScript('<html><head></head></html>', JSON.stringify('D:\\路\\径'))
        .includes('<script>window.__spyhopDemoProject="D:\\\\路\\\\径";</script>'));
    // demo 路径解析：env 优先（临时夹具判种子仓标记）；env 缺席/失效 → 仓内布局命中（in-repo
    // selftest 环境）或如实 null（独立成仓布局）——两态都合法，绝不硬造路径。
    const fx14 = mkdtempSync(join(tmpdir(), 'dsh-spyhop-demo14-'));
    try {
      mkdirSync(join(fx14, '.archmap'), { recursive: true });
      writeFileSync(join(fx14, '.archmap', 'features.json'), '{}');
      check('⑭② demo 解析：ARCHMAP_DEMO_PROJECT 优先且按种子仓标记命中',
        resolveDemoProjectPath({ ARCHMAP_DEMO_PROJECT: fx14 }) === fx14, resolveDemoProjectPath({ ARCHMAP_DEMO_PROJECT: fx14 }));
      check('⑭② env 指向不存在路径：回退仓内布局或如实 null（不硬造）', (() => {
        const r = resolveDemoProjectPath({ ARCHMAP_DEMO_PROJECT: join(fx14, 'no-such') });
        return r === null || (r.includes('demo') && r.includes('whale-notes') && existsSync(join(r, '.archmap', 'features.json')));
      })());
      check('⑭② env 未设：仓内布局命中 demo/whale-notes（in-repo）或 null（独立成仓）', (() => {
        const r = resolveDemoProjectPath({});
        return r === null || (r.includes('whale-notes') && existsSync(join(r, '.archmap', 'features.json')));
      })());
    } finally {
      rmSync(fx14, { recursive: true, force: true });
    }
    check('⑭③ LLM 状态端点常量（宿主自有路径，与 produce 同层协调点口径；内核面未定义同名端点）',
      LLM_STATUS_KERNEL_PATH === '/api/generate/llmstatus', LLM_STATUS_KERNEL_PATH);
  }

  // ------------------------------------------------------------------ ⑮ 事件推送流（0.2.0 P6）
  {
    console.log('▶ ⑮ 事件推送流（text/event-stream 逐块透传 / 契约错误体转交 / 断开收上游）：');
    const { EVENT_STREAM_KERNEL_PATH } = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href);
    check('⑮① 事件流路径常量（与内核契约 §事件推送 一致）',
      EVENT_STREAM_KERNEL_PATH === '/api/events/stream', EVENT_STREAM_KERNEL_PATH);
    // 独立一段路由 + 环境（⑬ 已注销并还原 env；这里只连假内核 S，绝不兜底拉起真内核）。
    const restore15 = {
      ARCHMAP_KERNEL_URL: process.env.ARCHMAP_KERNEL_URL,
      ARCHMAP_KERNEL_SPAWN: process.env.ARCHMAP_KERNEL_SPAWN,
    };
    const S = await mockKernel({ version: 'S' });
    process.env.ARCHMAP_KERNEL_URL = S.url;
    process.env.ARCHMAP_KERNEL_SPAWN = '0';
    mod.apply(ctx, {});
    /** 流式读取：逐块记录到达时刻与内容（不缓冲断言的关键证据）。 */
    const streamRequest = (path) => {
      const u = new URL(DSH);
      const t0 = Date.now();
      const chunks = [];
      let settle;
      const done = new Promise((resolve) => { settle = resolve; });
      const req = http.request({ hostname: u.hostname, port: u.port, path, method: 'GET', agent: false }, (res) => {
        res.on('data', (c) => chunks.push({ at: Date.now() - t0, text: c.toString('utf8') }));
        res.on('end', () => settle({ status: res.statusCode, headers: res.headers, chunks, endAt: Date.now() - t0 }));
      });
      req.on('error', () => settle({ status: 0, headers: {}, chunks, endAt: Date.now() - t0, aborted: true }));
      req.end();
      return { req, done };
    };
    const s1 = streamRequest('/dsh-spyhop/api/events/stream?project=demo');
    const r1 = await s1.done;
    const texts1 = r1.chunks.map((c) => c.text).join('');
    check('⑮② 逐块透传不缓冲：首帧在流结束前到达（首帧时刻 < 结束时刻 − 40ms）且三帧逐字都在',
      r1.status === 200 && String(r1.headers['content-type']).includes('text/event-stream')
      && texts1.includes('第一帧') && texts1.includes('第二帧') && texts1.includes('末帧')
      && r1.chunks.length > 0 && r1.chunks[0].at < r1.endAt - 40,
      { status: r1.status, chunks: r1.chunks.map((c) => c.at), endAt: r1.endAt, headers: r1.headers });
    const s2 = streamRequest('/dsh-spyhop/api/events/stream');
    const r2 = await s2.done;
    let body2 = null;
    try { body2 = JSON.parse(r2.chunks.map((c) => c.text).join('')); } catch { /* 保持 null */ }
    check('⑮③ 契约错误体照常 JSON 转交（缺 project → 400 bad_param，定长体）',
      r2.status === 400 && body2?.error?.code === 'bad_param' && r2.headers['content-length'] !== undefined,
      { status: r2.status, body2, headers: r2.headers });
    const s3 = streamRequest('/dsh-spyhop/api/events/stream?project=demo&hold=1');
    await delay(80);
    s3.req.destroy(); // 浏览器关页：客户端断开
    await delay(150);
    check('⑮④ 客户端断开即收上游连接（不留挂流）', S.streamClosed === true, S.streamClosed);
    dispose();
    for (const [name, v] of Object.entries(restore15)) {
      if (v === undefined) delete process.env[name];
      else process.env[name] = v;
    }
    await shutdown(S.server);
  }

  // ------------------------------------------------------------------ ⑯ 第二意见编排（0.2.0 P8）
  {
    console.log('▶ ⑯ 第二意见编排（POST /dsh-spyhop/api/review/produce：异通道选择 → prompt → LLM 桩 → 三段 → inbox/submit kind=review；全桩不真调模型）：');
    const restore16 = {
      ARCHMAP_KERNEL_URL: process.env.ARCHMAP_KERNEL_URL,
      ARCHMAP_HOME: process.env.ARCHMAP_HOME,
      ARCHMAP_KERNEL_SPAWN: process.env.ARCHMAP_KERNEL_SPAWN,
      ARCHMAP_LLM: process.env.ARCHMAP_LLM,
      SPYHOP_TEST_KEY: process.env.SPYHOP_TEST_KEY,
      ARCHMAP_DSH_SETTINGS: process.env.ARCHMAP_DSH_SETTINGS,
      ARCHMAP_DSH_CREDENTIALS: process.env.ARCHMAP_DSH_CREDENTIALS,
    };
    const restore16Env = () => {
      for (const [name, v] of Object.entries(restore16)) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    };
    // 隔离：direct 级配置读面指到不存在的临时文件（② 级如实缺席）；LLM 上游为本地桩。
    process.env.ARCHMAP_DSH_SETTINGS = join(TMP, 'dsh-settings-16.yaml');
    process.env.ARCHMAP_DSH_CREDENTIALS = join(TMP, 'dsh-creds-16.yaml');
    process.env.SPYHOP_TEST_KEY = 'k-16';
    delete process.env.ARCHMAP_LLM;
    const up16Bodies = [];
    let up16Script = []; // 每次上游请求弹出一个 {status?, text, delayMs?}；缺省回三段意见
    const up16 = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        up16Bodies.push(JSON.parse(b));
        const next = up16Script.shift() ?? {
          text: '{"agree":"同意段原文","concerns":"顾虑段原文","suggestions":"建议段原文"}',
        };
        const reply = () => {
          const t = JSON.stringify({ choices: [{ message: { content: next.text } }] });
          res.writeHead(next.status ?? 200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
          res.end(t);
        };
        if (next.delayMs) setTimeout(reply, next.delayMs);
        else reply();
      });
    });
    const up16Port = await listen(up16);
    const duty16 = {
      dutyProvider: 'duty-p', dutyModel: 'duty-m2',
      dutyBaseURL: `http://127.0.0.1:${up16Port}`, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'openai-completions',
    };
    const G = await mockKernel({});
    process.env.ARCHMAP_KERNEL_URL = G.url;
    process.env.ARCHMAP_HOME = join(TMP, 'home-16');
    mkdirSync(process.env.ARCHMAP_HOME);
    process.env.ARCHMAP_KERNEL_SPAWN = '0';
    const REVIEW = '/dsh-spyhop/api/review/produce';
    const post16 = (payload) => request(DSH, 'POST', REVIEW, { headers: SAME_ORIGIN, body: JSON.stringify(payload) });
    // ① 级桩（host-service）：计数 dispatch——异通道断言的关键证据（选了异通道就绝不该打到它）。
    let stub16Calls = 0;
    const stub16 = {
      async prepareCall(config) {
        return {
          config,
          async *stream() {
            stub16Calls++;
            yield { type: 'text-delta', index: 0, text: '{"agree":"当前模型的话（不该出现）"}' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    };
    const rich16Ctx = {
      llm: stub16,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p1', model: 'm1-当前模型' }) },
      inject(names, cb) { return cb(names.includes('llm') ? { llm: stub16 } : scope); },
    };
    const content16 = {
      taskId: 't5',
      taskTitle: '采集器并发重构',
      taskBody: '任务书正文标记-甲',
      progress: [{ at: '2026-11-26T10:05:00Z', actor: 'agent', sum: '进度上报标记-丁', files: ['lib/watchlist.mjs'] }],
      evidence: [{ cmd: 'node --version', exit: 0, at: '2026-11-26T10:30:00Z', note: '会话日志 line 12' }],
      change: { summary: '改动摘要标记-丙', added: ['功能 F1 → 文件 lib/state.mjs'], removed: ['功能 F1 → 文件 lib/fetch.mjs'] },
    };
    let dispose16 = () => {};
    try {
      // ---- ① 异通道选择 + 请求内容组装完整 + 意见卡落收件箱（标注逐字）----
      mod.apply(rich16Ctx, { ...duty16 });
      dispose16 = dispose;
      up16Script = [{ text: '{"agree":"同意段原文","concerns":"顾虑段原文","suggestions":"建议段原文"}' }];
      const subs0 = G.submits.length;
      const ok16 = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      const okBody = ok16.json();
      check('⑯① 异通道选择：生效=宿主模型服务（p1/m1-当前模型），复核走 config 级 duty-m2（不是当前模型）+ 200 结果体',
        ok16.status === 200 && okBody?.ok === true && okBody.channel === 'config' && okBody.model === 'duty-m2'
        && okBody.candidateId === 'review:1' && okBody.notice === '模型复核参考·不是验收依据', okBody);
      check('⑯① 异通道铁证：① 级桩（当前生效模型）零触碰，只打到异通道的本地桩上游恰 1 次',
        stub16Calls === 0 && up16Bodies.length === 1 && up16Bodies[0].model === 'duty-m2',
        { stub16Calls, ups: up16Bodies.map((b) => b.model) });
      const up0 = up16Bodies[0];
      check('⑯① 请求内容组装完整：prompt 里任务正文/证据清单两半（上报流+完工证据）/改动摘要四件齐全',
        up0?.messages?.[1]?.content.includes('任务书正文标记-甲')
        && up0.messages[1].content.includes('进度上报标记-丁')
        && up0.messages[1].content.includes('lib/watchlist.mjs')
        && up0.messages[1].content.includes('node --version')
        && up0.messages[1].content.includes('会话日志 line 12')
        && up0.messages[1].content.includes('改动摘要标记-丙')
        && up0.messages[1].content.includes('新加的联系：功能 F1 → 文件 lib/state.mjs')
        && up0.messages[1].content.includes('断掉的联系：功能 F1 → 文件 lib/fetch.mjs'), up0?.messages?.[1]?.content?.slice(0, 240));
      check('⑯① system 提示词要求三段（同意/顾虑/建议）+ 参考意见不是验收结论',
        up0?.messages?.[0]?.content.includes('同意') && up0.messages[0].content.includes('顾虑')
        && up0.messages[0].content.includes('建议') && up0.messages[0].content.includes('不是验收结论')
        && up0.messages[0].content.includes('agree') && up0.messages[0].content.includes('concerns')
        && up0.messages[0].content.includes('suggestions'), up0?.messages?.[0]?.content?.slice(0, 160));
      const sub0 = G.submits[G.submits.length - 1];
      check('⑯① 意见卡落收件箱：kind=review + 标注「模型复核参考·不是验收依据」逐字 + 三段原文逐字 + 提交方「模型复核」',
        G.submits.length === subs0 + 1
        && sub0?.kind === 'review' && sub0?.by === '模型复核'
        && sub0?.title === '第二意见：采集器并发重构'
        && sub0?.payload?.notice === '模型复核参考·不是验收依据'
        && sub0?.payload?.opinion?.agree === '同意段原文'
        && sub0?.payload?.opinion?.concerns === '顾虑段原文'
        && sub0?.payload?.opinion?.suggestions === '建议段原文'
        && sub0?.payload?.task === 't5' && sub0?.payload?.meta?.channel === 'config'
        && sub0?.payload?.meta?.model === 'duty-m2', sub0);

      // ---- ② 在飞防重（同任务第二条 409）+ 完成后放行可重试 ----
      up16Script = [{ delayMs: 400, text: '{"agree":"甲","concerns":"乙","suggestions":"丙"}' }];
      const first = post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      await delay(80); // 第一条已进入在飞集合
      const subsBusy = G.submits.length;
      const busy = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      check('⑯② 在飞防重：同任务第二条 409 review_busy + 白话提示逐字（请求期间防重复点击的服务端守卫）',
        busy.status === 409 && busy.json()?.error?.code === 'review_busy'
        && busy.json()?.error?.message === '上一条模型复核请求仍在执行，请待其完成后再发起'
        && G.submits.length === subsBusy, busy.json());
      const firstRes = await first;
      check('⑯② 第一条不受防重影响照常 200；结束后放行（新请求成功=可重试）',
        firstRes.status === 200 && firstRes.json()?.ok === true, firstRes.json());
      up16Script = [{ text: '{"agree":"再试成功","concerns":"","suggestions":""}' }];
      const retry = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      check('⑯② 防重只圈在飞请求：结束后同任务再来一条照常受理（200 + 新候选）',
        retry.status === 200 && retry.json()?.ok === true
        && G.submits[G.submits.length - 1]?.payload?.opinion?.agree === '再试成功', retry.json());

      // ---- ③ 失败提示可重试：上游 500 → 503 白话 + 收件箱零新增；修好再来一条成功 ----
      up16Script = [{ status: 500, text: 'nope' }];
      const subsFail = G.submits.length;
      const fail16 = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      check('⑯③ 失败提示：503 llm_unavailable 白话「另一模型本次未产出意见…可重试」+ 收件箱零新增',
        fail16.status === 503 && fail16.json()?.error?.code === 'llm_unavailable'
        && fail16.json()?.error?.message.includes('另一模型本次未产出意见')
        && fail16.json()?.error?.message.includes('可重试')
        && !/\bvia\b|unavailable|degradation/i.test(fail16.json()?.error?.message)
        && G.submits.length === subsFail, fail16.json());

      // ---- ④ 解析失败原文照进候选（绝不静默丢弃）----
      up16Script = [{ text: '这回模型只写了散文，没有三段 JSON。' }];
      const rawRes = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      const rawSub = G.submits[G.submits.length - 1];
      check('⑯④ 解析失败：200 parseFailed 如实标注 + 原文照进候选（绝不静默丢弃）+ 三段空',
        rawRes.status === 200 && rawRes.json()?.parseFailed === true
        && rawSub?.payload?.parseFailed === true
        && rawSub?.payload?.raw?.includes('只写了散文')
        && rawSub?.payload?.opinion?.agree === ''
        && rawSub?.payload?.notice === '模型复核参考·不是验收依据',
        { resp: rawRes.json(), sub: rawSub });

      // ---- ⑤ 单通道置灰口径：只有 ③ 级一条通道 → 503 single_channel 逐字 ----
      dispose16();
      mod.apply(ctx, { ...duty16 });
      dispose16 = dispose;
      const upsSingle = up16Bodies.length;
      const single = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      check('⑯⑤ 单通道：503 single_channel + 置灰文案逐字「当前只有一个可用模型通道，没法换模型给意见」，上游零触碰',
        single.status === 503 && single.json()?.error?.code === 'single_channel'
        && single.json()?.error?.message === '当前只有一个可用模型通道，没法换模型给意见'
        && up16Bodies.length === upsSingle, single.json());

      // ---- ⑥ 总开关关闭：503 llm_off（UI 侧同判据隐藏入口）----
      process.env.ARCHMAP_LLM = '0';
      const off16 = await post16({ project: 'D:\\x', task: 't5', content: content16, timeoutMs: 4000 });
      delete process.env.ARCHMAP_LLM;
      check('⑯⑥ ARCHMAP_LLM=0：503 llm_off（开关关闭口径——UI 同判据隐藏入口），上游/收件箱零触碰',
        off16.status === 503 && off16.json()?.error?.code === 'llm_off'
        && up16Bodies.length === upsSingle && G.submits.length === subsFail + 1, off16.json());

      // ---- ⑦ pickReviewChannel 纯函数正反例（选异模型通道 / 同模型不选 / 不可用不选）----
      const { pickReviewChannel } = mod;
      const stMix = {
        enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' },
        levels: [
          { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
          { level: 'direct', ok: true, route: { provider: 'p1', model: 'm1' } },
          { level: 'config', ok: true, route: { provider: 'duty-p', model: 'duty-m2' } },
        ],
      };
      const pick1 = pickReviewChannel(stMix);
      check('⑯⑦ pickReviewChannel：跳过同模型的 direct，选模型不同的 config（provider+model 都不同才算换模型）',
        pick1?.level === 'config' && pick1?.route?.model === 'duty-m2', pick1);
      const stSame = {
        enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' },
        levels: [
          { level: 'host-service', ok: true, route: { provider: 'p1', model: 'm1' } },
          { level: 'direct', ok: true, route: { provider: 'p1', model: 'm1' } },
        ],
      };
      check('⑯⑦ pickReviewChannel 反例：双通道同模型 → null（换模型是核心，同模型不算第二意见）',
        pickReviewChannel(stSame) === null);
      check('⑯⑦ pickReviewChannel 反例：开关关闭 / 单通道 / 全不可用 → null',
        pickReviewChannel({ enabled: false, via: 'unavailable', route: null, levels: [] }) === null
        && pickReviewChannel({
          enabled: true, via: 'config', route: { provider: 'duty-p', model: 'duty-m2' },
          levels: [{ level: 'config', ok: true, route: { provider: 'duty-p', model: 'duty-m2' } }],
        }) === null
        && pickReviewChannel({
          enabled: true, via: 'unavailable', route: null,
          levels: [{ level: 'host-service', ok: false }, { level: 'direct', ok: false }],
        }) === null);
    } finally {
      dispose16?.();
      restore16Env();
      await shutdown(G.server);
      await shutdown(up16);
    }
  }

  // ------------------------------------------------------------------ ⑰ 交叉复核对标补强（复核材料 + basis + 通道选择边界）
  {
    console.log('▶ ⑰ 交叉复核对标补强（验收条目/经办/计划实际/改动文件进复核材料 + 意见卡 basis + 通道选择边界；全桩不真调模型）：');
    const restore17 = {
      ARCHMAP_KERNEL_URL: process.env.ARCHMAP_KERNEL_URL,
      ARCHMAP_HOME: process.env.ARCHMAP_HOME,
      ARCHMAP_KERNEL_SPAWN: process.env.ARCHMAP_KERNEL_SPAWN,
      ARCHMAP_LLM: process.env.ARCHMAP_LLM,
      SPYHOP_TEST_KEY: process.env.SPYHOP_TEST_KEY,
      ARCHMAP_DSH_SETTINGS: process.env.ARCHMAP_DSH_SETTINGS,
      ARCHMAP_DSH_CREDENTIALS: process.env.ARCHMAP_DSH_CREDENTIALS,
    };
    const restore17Env = () => {
      for (const [name, v] of Object.entries(restore17)) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    };
    // 隔离同 ⑯：dsh 配置读面指临时目录（缺省指到不存在的文件 = ② direct 级如实缺席；⑰② 才写临时 settings.yaml
    // 让 ② 级真接本地桩上游）；LLM 上游为本地桩，零真实 LLM 调用零外网。
    process.env.SPYHOP_TEST_KEY = 'k-17';
    delete process.env.ARCHMAP_LLM;
    const settings17 = join(TMP, 'dsh-settings-17.yaml');
    const settingsAbsent17 = join(TMP, 'dsh-settings-17-absent.yaml');
    process.env.ARCHMAP_DSH_SETTINGS = settingsAbsent17;
    process.env.ARCHMAP_DSH_CREDENTIALS = join(TMP, 'dsh-creds-17.yaml');
    const up17Bodies = [];
    let up17Script = []; // 每次上游请求弹出一个 {text}；缺省回三段意见
    const up17 = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        up17Bodies.push(JSON.parse(b));
        const next = up17Script.shift() ?? {
          text: '{"agree":"同意段原文","concerns":"顾虑段原文","suggestions":"建议段原文"}',
        };
        const t = JSON.stringify({ choices: [{ message: { content: next.text } }] });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
        res.end(t);
      });
    });
    const up17Port = await listen(up17);
    const duty17 = {
      dutyProvider: 'duty-p', dutyModel: 'duty-m2',
      dutyBaseURL: `http://127.0.0.1:${up17Port}`, dutyApiKeyEnv: 'SPYHOP_TEST_KEY', dutyApi: 'openai-completions',
    };
    const G = await mockKernel({});
    process.env.ARCHMAP_KERNEL_URL = G.url;
    process.env.ARCHMAP_HOME = join(TMP, 'home-17');
    mkdirSync(process.env.ARCHMAP_HOME);
    process.env.ARCHMAP_KERNEL_SPAWN = '0';
    const REVIEW = '/dsh-spyhop/api/review/produce';
    const post17 = (payload) => request(DSH, 'POST', REVIEW, { headers: SAME_ORIGIN, body: JSON.stringify(payload) });
    const getLlmStatus17 = () => request(DSH, 'GET', '/dsh-spyhop/api/generate/llmstatus');
    // ① 级桩（host-service = 当前生效模型）：计数 dispatch——复核绝不该打到它（打到就是掉回了当前模型）。
    let stub17Calls = 0;
    const stub17 = {
      async prepareCall(config) {
        return {
          config,
          async *stream() {
            stub17Calls++;
            yield { type: 'text-delta', index: 0, text: '{"agree":"当前模型的话（不该出现）"}' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      },
    };
    const ctx17 = (model) => ({
      llm: stub17,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p1', model }) },
      inject(names, cb) { return cb(names.includes('llm') ? { llm: stub17 } : scope); },
    });
    const sysOf = (b) => b?.messages?.[0]?.content ?? '';
    const usrOf = (b) => b?.messages?.[1]?.content ?? '';
    // 旧 UI 形态的内容包（只有 P8 原有六键）——缺键兜底断言用。
    const legacy17 = {
      taskId: 't5',
      taskTitle: '采集器并发重构',
      taskBody: '任务书正文标记-甲',
      progress: [{ at: '2026-11-26T10:05:00Z', actor: 'agent', sum: '进度上报标记-丁', files: ['lib/pool.mjs'] }],
      evidence: [{ cmd: 'node --version', exit: 0, at: '2026-11-26T10:30:00Z', note: '会话日志 line 12' }],
      change: { summary: '改动摘要标记-丙', added: [], removed: [] },
    };
    // 新 UI 形态：多带经办/计划实际/验收条目/改动文件 + 证据对应声明。
    const content17 = {
      ...legacy17,
      evidence: [{ ...legacy17.evidence[0], ref: 'F1:A1' }],
      agent: '鲸γ',
      planned: ['F1（watchlist 采集）'],
      actual: ['F1（watchlist 采集）', 'F3（月文件台账）'],
      criteria: [
        { ref: 'F1:A1', text: '验收条目原文-子（并发上限可配置）', level: '场景级', check: 'node --version', state: '通过' },
        { ref: 'F1:A2', text: '验收条目原文-丑（退避不丢批次）', level: '单元级', state: '还没跑' },
        { ref: 'F9:A1', text: '', level: '单元级', state: '', note: '条目已不存在（引用还在任务里，如实标注）' },
      ],
      changedFiles: ['lib/watchlist.mjs', 'lib/pool.mjs'],
    };
    const writeSettings17 = (model) => writeFileSync(settings17, [
      'agent-default-model:',
      '  provider: p1',
      `  model: ${model}`,
      'llm:',
      '  providers:',
      '    p1:',
      `      baseURL: http://127.0.0.1:${up17Port}`,
      '      api: openai-completions',
      '      apiKeyEnv: SPYHOP_TEST_KEY',
    ].join('\n'));
    let dispose17 = () => {};
    try {
      // ---- ① 通道选择：pickReviewChannel 纯函数边界（只加）----
      const { pickReviewChannel, normalizeReviewContent, reviewBasisOf } = mod;
      const lv = (level, ok, route) => ({ level, ok, ...(route ? { route } : {}) });
      const active17 = { enabled: true, via: 'host-service', route: { provider: 'p1', model: 'm1' } };
      const noRoute = pickReviewChannel({ ...active17, levels: [
        lv('host-service', true, { provider: 'p1', model: 'm1' }), lv('direct', true), lv('config', true, { provider: 'duty-p', model: 'duty-m' }),
      ] });
      check('⑰① 通道选择：备用通道可用但没报模型的不选（证明不了换了模型，从严）——跳过 direct 选 config',
        noRoute?.level === 'config' && noRoute?.route?.model === 'duty-m', noRoute);
      check('⑰① 通道选择：唯一的备用通道没报模型 → null（回单通道置灰口径，不硬选）',
        pickReviewChannel({ ...active17, levels: [lv('host-service', true, { provider: 'p1', model: 'm1' }), lv('direct', true)] }) === null);
      check('⑰① 通道选择：换模型判据 = provider 或 model 任一不同（同 provider 异 model / 异 provider 同 model 都算换模型）',
        pickReviewChannel({ ...active17, levels: [lv('host-service', true, { provider: 'p1', model: 'm1' }), lv('direct', true, { provider: 'p1', model: 'm2' })] })?.level === 'direct'
        && pickReviewChannel({ ...active17, levels: [lv('host-service', true, { provider: 'p1', model: 'm1' }), lv('direct', true, { provider: 'p2', model: 'm1' })] })?.level === 'direct');

      // ---- ② 通道选择 / 单通道置灰（HTTP 级，② direct 级接本地桩）----
      writeSettings17('m2');
      process.env.ARCHMAP_DSH_SETTINGS = settings17;
      mod.apply(ctx17('m1'), { ...duty17 });
      dispose17 = dispose;
      const upsA = up17Bodies.length;
      const resA = await post17({ project: 'D:\\x', task: 't5', content: content17, timeoutMs: 4000 });
      const bodyA = resA.json();
      check('⑰② 通道选择（HTTP 级）：生效=宿主模型服务 p1/m1，直连级 p1/m2 → 复核走直连级 m2（同 provider 异 model 也算换模型），① 级桩零触碰、上游恰 1 次',
        resA.status === 200 && bodyA?.channel === 'direct' && bodyA?.model === 'm2'
        && stub17Calls === 0 && up17Bodies.length === upsA + 1 && up17Bodies[upsA]?.model === 'm2',
        { resp: bodyA, stub17Calls, ups: up17Bodies.slice(upsA).map((b) => b.model) });
      dispose17();
      writeSettings17('m1');
      mod.apply(ctx17('m1'), {});
      dispose17 = dispose;
      const stB = (await getLlmStatus17()).json();
      const upsB = up17Bodies.length;
      const subsB = G.submits.length;
      const resB = await post17({ project: 'D:\\x', task: 't5', content: content17, timeoutMs: 4000 });
      check('⑰② 单通道置灰（HTTP 级）：宿主 p1/m1 + 直连 p1/m1 两条可用通道同模型 → 503 single_channel + 置灰文案逐字「当前只有一个可用模型通道，没法换模型给意见」，上游与收件箱零触碰',
        stB?.levels?.filter((l) => l.ok).length === 2
        && stB.levels.filter((l) => l.ok).every((l) => l.route?.provider === 'p1' && l.route?.model === 'm1')
        && resB.status === 503 && resB.json()?.error?.code === 'single_channel'
        && resB.json()?.error?.message === '当前只有一个可用模型通道，没法换模型给意见'
        && up17Bodies.length === upsB && stub17Calls === 0 && G.submits.length === subsB,
        { levels: stB?.levels, resp: resB.json() });

      // ---- ③ 输入组装：新 UI 多带的可选键进 prompt（② 级缺席，复核走 ③ config 级）----
      dispose17();
      process.env.ARCHMAP_DSH_SETTINGS = settingsAbsent17;
      mod.apply(ctx17('m1'), { ...duty17 });
      dispose17 = dispose;
      const upsC = up17Bodies.length;
      const subsC = G.submits.length;
      const resC = await post17({ project: 'D:\\x', task: 't5', content: content17, timeoutMs: 4000 });
      const upC = up17Bodies[upsC];
      const sysC = sysOf(upC);
      const usrC = usrOf(upC);
      check('⑰③ 输入组装·任务书结构面：经办 / 计划影响的功能 / 实际影响的功能 三行进 prompt',
        resC.status === 200 && usrC.includes('经办：鲸γ') && usrC.includes('计划影响的功能：F1（watchlist 采集）')
        && usrC.includes('实际影响的功能：F1（watchlist 采集）、F3（月文件台账）'), usrC.slice(0, 300));
      check('⑰③ 输入组装·验收条目逐条：编号/级别/原文/体检命令/当前结论 + 读不成的条目原样带过（不静默丢）',
        usrC.includes('这单活要覆盖的验收条目（共 3 条——交付要对得上每一条）：')
        && usrC.includes('F1:A1（场景级）：验收条目原文-子（并发上限可配置） ｜ 体检命令：node --version ｜ 现在的结论：通过')
        && usrC.includes('F1:A2（单元级）：验收条目原文-丑（退避不丢批次） ｜ 现在的结论：还没跑')
        && usrC.includes('F9:A1：条目已不存在（引用还在任务里，如实标注）'), usrC.slice(0, 700));
      check('⑰③ 输入组装·证据对应声明 + 改动文件清单进 prompt；既有四件（任务正文/上报流/完工证据/改动摘要）原样在场',
        usrC.includes('node --version（对应声明 F1:A1；复跑退出码 0，运行记录引用：会话日志 line 12）')
        && usrC.includes('改动文件（共 2 个）：lib/watchlist.mjs、lib/pool.mjs')
        && usrC.includes('任务书正文标记-甲') && usrC.includes('进度上报标记-丁')
        && usrC.includes('改动摘要标记-丙'), usrC.slice(0, 400));
      check('⑰③ system 提示词：要求逐条对照验收条目 + 指出计划/实际功能对不上，且仍「不下验收结论」「不逐条判」',
        sysC.includes('逐条对照') && sysC.includes('在顾虑段点名是哪一条')
        && sysC.includes('计划影响的功能和实际影响的功能对不上')
        && sysC.includes('不是验收结论') && sysC.includes('也不逐条判验收条目过没过'), sysC.slice(0, 200));
      // 缺键兜底：旧 UI（不带新键）照常可用——不说有也不说没有。
      const upsD = up17Bodies.length;
      const resD = await post17({ project: 'D:\\x', task: 't5', content: legacy17, timeoutMs: 4000 });
      const usrD = usrOf(up17Bodies[upsD]);
      check('⑰③ 缺键兜底：旧 UI 不带新键 → 200，prompt 不出验收条目段/经办/改动文件行（不说有也不说没有），既有四件照旧',
        resD.status === 200 && !usrD.includes('要覆盖的验收条目') && !usrD.includes('经办：') && !usrD.includes('改动文件（')
        && !usrD.includes('对应声明')
        && usrD.includes('任务书正文标记-甲') && usrD.includes('改动摘要标记-丙'), usrD.slice(0, 300));
      const upsE = up17Bodies.length;
      const resE = await post17({ project: 'D:\\x', task: 't5', content: { ...legacy17, criteria: [], changedFiles: [], agent: '鲸γ' }, timeoutMs: 4000 });
      const usrE = usrOf(up17Bodies[upsE]);
      check('⑰③ 如实空：任务没声明验收条目（criteria=[]）→「没有声明」如实句；改动文件空 → 不出该行；经办仍带',
        resE.status === 200
        && usrE.includes('这单活要覆盖的验收条目（共 0 条——交付要对得上每一条）：')
        && usrE.includes('（这单活没有声明要覆盖的验收条目）')
        && !usrE.includes('改动文件（') && usrE.includes('经办：鲸γ'), usrE.slice(0, 300));
      // 封顶如实：验收条目 70 条只列 64 条并标注剩余；超长原文截断有标记；改动文件 205 个标注剩余。
      const many17 = Array.from({ length: 70 }, (_, i) => ({ ref: `F1:A${i + 1}`, text: `条目-${i + 1}`, level: '单元级', state: '通过' }));
      many17[0] = { ...many17[0], text: '长'.repeat(2100) };
      const files205 = Array.from({ length: 205 }, (_, i) => `lib/f${i}.mjs`);
      const upsF = up17Bodies.length;
      const resF = await post17({ project: 'D:\\x', task: 't5', content: { ...legacy17, criteria: many17, changedFiles: files205 }, timeoutMs: 4000 });
      const usrF = usrOf(up17Bodies[upsF]);
      check('⑰③ 封顶如实：验收条目 70 条只列 64 条并标注「还有 6 条没列出」、超长原文截断有标记；改动文件 205 个标注「另有 5 个没列出」',
        resF.status === 200 && usrF.includes('共 70 条') && usrF.includes('（还有 6 条没列出')
        && usrF.includes('F1:A64（单元级）：条目-64') && !usrF.includes('条目-65')
        && usrF.includes('…（原文超长已截断）')
        && usrF.includes('改动文件（共 205 个）') && usrF.includes('另有 5 个没列出'), usrF.length);

      // ---- ④ 候选落收件箱：basis 如实随候选落档 + 意见卡形态不变 ----
      const subC = G.submits[subsC];
      check('⑰④ 候选落收件箱：payload.basis 如实（证据 1/上报 1/条目 3/文件 2/结构对照已取到/最近证据时刻）+ kind=review + 标注逐字 + 三段原文 + 指回工单',
        subC?.kind === 'review' && subC?.by === '模型复核' && subC?.payload?.notice === '模型复核参考·不是验收依据'
        && JSON.stringify(subC?.payload?.basis) === JSON.stringify({ evidence: 1, progress: 1, criteria: 3, files: 2, structural: true, evidenceAt: '2026-11-26T10:30:00Z' })
        && subC?.payload?.task === 't5' && subC?.payload?.opinion?.agree === '同意段原文'
        && subC?.payload?.meta?.channel === 'config' && subC?.payload?.meta?.model === 'duty-m2', subC?.payload);
      up17Script = [{ text: '这回模型只写了散文，没有三段 JSON。' }];
      const subsG = G.submits.length;
      const resG = await post17({ project: 'D:\\x', task: 't5', content: content17, timeoutMs: 4000 });
      const subG = G.submits[subsG];
      check('⑰④ 解析失败时意见卡仍带 basis（原文照进候选，读的人仍知道这份意见对着哪些材料）',
        resG.status === 200 && resG.json()?.parseFailed === true && subG?.payload?.parseFailed === true
        && subG?.payload?.basis?.criteria === 3 && subG?.payload?.basis?.evidence === 1
        && subG?.payload?.basis?.structural === true, subG?.payload);
      const legacyNorm = normalizeReviewContent(legacy17);
      const capped = normalizeReviewContent({ ...legacy17, change: null, evidence: [], criteria: many17, changedFiles: files205, criteriaExtra: 99, changedFilesExtra: 99 });
      check('⑰④ reviewBasisOf：材料没带新键 → 计数全 0、结构对照与最近证据时刻如实；封顶没列出的也数进去；*Extra 只由归一层产生（请求体带了不算）',
        JSON.stringify(reviewBasisOf(legacyNorm)) === JSON.stringify({ evidence: 1, progress: 1, criteria: 0, files: 0, structural: true, evidenceAt: '2026-11-26T10:30:00Z' })
        && capped.criteria?.length === 64 && capped.criteriaExtra === 6
        && capped.changedFiles?.length === 200 && capped.changedFilesExtra === 5
        && JSON.stringify(reviewBasisOf(capped)) === JSON.stringify({ evidence: 0, progress: 1, criteria: 70, files: 205, structural: false, evidenceAt: '' })
        && normalizeReviewContent({ ...legacy17, criteriaExtra: 99, changedFilesExtra: 99 }).criteriaExtra === undefined
        && normalizeReviewContent({ ...legacy17, criteriaExtra: 99, changedFilesExtra: 99 }).changedFilesExtra === undefined,
        { legacy: reviewBasisOf(legacyNorm), capped: reviewBasisOf(capped) });
    } finally {
      dispose17?.();
      restore17Env();
      await shutdown(G.server);
      await shutdown(up17);
    }
  }
} catch (e) {
  failed++;
  console.log(`  ✗ selftest 异常中断：${e instanceof Error ? e.stack : String(e)}`);
} finally {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  await delay(50);
  rmSync(TMP, { recursive: true, force: true });
}

// K8 缓存目录隔离自查：缺省缓存根未被本次运行创建（已存在则跳过——非本脚本产物）。
if (defaultCachePreexisting) {
  console.log('ℹ 缺省缓存根已存在（非本次运行创建），跳过「未创建」自查');
} else if (existsSync(DEFAULT_CACHE)) {
  failed++;
  console.log(`  ✗ 缓存目录隔离：缺省缓存根 ${DEFAULT_CACHE} 在 selftest 期间被创建（ARCHMAP_CACHE_HOME 未生效？）`);
} else {
  console.log(`✓ 缓存目录隔离：缺省缓存根 ${DEFAULT_CACHE} 未被本次运行创建`);
}

// 个人记忆缺省根隔离自查（⑪ spawn 的真内核子进程继承 ARCHMAP_USER_MEMORY）：缺省 ~/.archmap 不应被创建。
if (defaultUserMemoryPreexisting) {
  console.log('ℹ 个人记忆缺省根已存在（非本次运行创建），跳过「未创建」自查');
} else if (existsSync(DEFAULT_USER_MEMORY)) {
  failed++;
  console.log(`  ✗ 个人记忆隔离：缺省根 ${DEFAULT_USER_MEMORY} 在 selftest 期间被创建（ARCHMAP_USER_MEMORY 未生效？）`);
} else {
  console.log(`✓ 个人记忆隔离：缺省根 ${DEFAULT_USER_MEMORY} 未被本次运行创建`);
}

console.log(`\n${failed === 0 ? '✅' : '❌'} selftest: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
