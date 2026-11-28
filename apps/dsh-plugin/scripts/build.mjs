#!/usr/bin/env node
// build.mjs —— dsh-spyhop 构建（PLAN §5：构建产物入库，link: 安装与 git 直装零构建可用）。
//   ① ui 产物：pnpm -C ../../ui build，拷 ui/dist/web → web/、ui/dist/client/client.js → lib/client.js；
//      产物头注释与 web/build-info.json 标注 ui 版本与产物 sha256（不写时间戳：同样输入得到同样字节）。
//      插件独立成仓后没有 ../../ui：跳过这一步，保留已入库的产物。
//   ② host 半：esbuild 把 src/index.ts 打成 lib/index.js（ESM、platform node、自包含，只外置 node:*）。
// 用法：node scripts/build.mjs [--skip-ui-build]（--skip-ui-build：不重跑 ui 构建，直接拷现有 ui/dist）
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'lib');
const WEB = join(ROOT, 'web');
const UI = resolve(ROOT, '..', '..', 'ui');
const args = new Set(process.argv.slice(2));

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

mkdirSync(LIB, { recursive: true });

// ① ui 产物
if (existsSync(join(UI, 'package.json'))) {
  if (!args.has('--skip-ui-build')) {
    // Windows 上 pnpm 是 .cmd，必须经 shell 启动；用单条带引号的命令串（参数数组 + shell 会触发 Node 的 DEP0190）。
    const r = spawnSync(`pnpm -C "${UI}" build`, { stdio: 'inherit', shell: true });
    if (r.status !== 0) {
      console.error('ui 构建失败');
      process.exit(1);
    }
  }
  const uiWeb = join(UI, 'dist', 'web');
  const uiClient = join(UI, 'dist', 'client', 'client.js');
  if (!existsSync(join(uiWeb, 'index.html')) || !existsSync(uiClient)) {
    console.error(`找不到 ui 构建产物（${uiWeb}、${uiClient}）`);
    process.exit(1);
  }
  const uiVersion = JSON.parse(readFileSync(join(UI, 'package.json'), 'utf8')).version;
  rmSync(WEB, { recursive: true, force: true });
  cpSync(uiWeb, WEB, { recursive: true });
  const files = {};
  for (const f of walk(WEB)) files[relative(WEB, f).replaceAll('\\', '/')] = sha256(readFileSync(f));
  const clientSrc = readFileSync(uiClient);
  const info = { ui: 'archmap-ui', version: uiVersion, client_sha256: sha256(clientSrc), web: files };
  writeFileSync(join(WEB, 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8');
  const header = `/* dsh-spyhop client 半：由 apps/dsh-plugin/scripts/build.mjs 从 archmap-ui ${uiVersion} 的构建产物拷入（sha256 ${info.client_sha256.slice(0, 16)}），勿手改。 */\n`;
  writeFileSync(join(LIB, 'client.js'), header + clientSrc.toString('utf8'), 'utf8');
  console.log(`ui 产物 → web/（${Object.keys(files).length} 个文件）、lib/client.js（archmap-ui ${uiVersion}）`);
} else {
  console.log('未找到 ../../ui（插件已独立成仓？）：跳过 ui 产物，保留已入库的 web/ 与 lib/client.js');
}

// ② host 半
await build({
  entryPoints: [join(ROOT, 'src', 'index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  // @deepseek-ai/* 外置：LLM 通道层（src/llm.ts）只允许运行时惰性动态 import（whale-scout 整树不激活事故
  // 的守卫——静态打进 lib/index.js 会变成硬依赖且整包膨胀；外置后缺席由网关降级，selftest 对产物守卫）。
  external: ['node:*', '@deepseek-ai/*'],
  charset: 'utf8',
  legalComments: 'none',
  banner: { js: '// dsh-spyhop host 半：由 scripts/build.mjs 用 esbuild 从 src/ 打包（自包含，只外置 node:* 与惰性 @deepseek-ai/*），勿手改。' },
  outfile: join(LIB, 'index.js'),
  logLevel: 'warning',
});
console.log(`host 半 → lib/index.js（${statSync(join(LIB, 'index.js')).size} 字节）`);
