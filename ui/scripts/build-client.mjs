#!/usr/bin/env node
// build-client.mjs —— dsh 插件 client 半构建：esbuild 把 src/client.ts 打成 CJS，包进
// window.__ModuleLoader__.load({ id, factory }) 自注册外壳（dsh-hippo scripts/build-client.mjs 同型）。
// - id 取自 apps/dsh-plugin/package.json 的 name，按构造保证「id === 插件包名」
//   （AnyFind build.mjs:48 外壳 id 残留 dsh-recall 的教训；scripts/build-client.test.mjs 断言）。
// - 零 npm 依赖：不 bundle 任何包；react 由宿主经 factory 的 require 注入（P2 壳注册的组件渲染用），
//   构建期 external（dsh-hippo scripts/build-client.mjs:21 同款），模块顶层不 require。
// - charset: 'utf8'：中文原样输出，不转 \uXXXX（原型坑 P2 的教训）。
// - 不给打包结果逐行缩进：多行字符串内容会被改写，先例里的 replace(/^/gm, '\t\t') 不照抄。
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const UI = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_PKG = join(UI, '..', 'apps', 'dsh-plugin', 'package.json');
export const DEFAULT_OUT = join(UI, 'dist', 'client', 'client.js');

export function pluginId() {
  const name = JSON.parse(readFileSync(PLUGIN_PKG, 'utf8')).name;
  if (typeof name !== 'string' || !name) throw new Error(`${PLUGIN_PKG} 缺少 name`);
  return name;
}

export function wrap(id, code) {
  return [
    'window.__ModuleLoader__.load({',
    `\tid: ${JSON.stringify(id)},`,
    '\tfactory: (require) => {',
    'var module = { exports: {} };',
    'var exports = module.exports;',
    code,
    'return module.exports;',
    '\t}',
    '});',
    '',
  ].join('\n');
}

export async function buildClient(outFile = DEFAULT_OUT) {
  const id = pluginId();
  const result = await build({
    entryPoints: [join(UI, 'src', 'client.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    minify: false,
    write: false,
    logLevel: 'silent',
    external: ['react'],
  });
  const wrapped = wrap(id, result.outputFiles[0].text);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, wrapped, 'utf8');
  return { id, outFile, bytes: Buffer.byteLength(wrapped) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const r = await buildClient();
  console.log(`client.js → ${r.outFile}（id=${r.id}，${r.bytes} 字节）`);
}
