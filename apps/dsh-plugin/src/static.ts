/** 静态 ui 产物（插件包 web/ 目录，由 scripts/build.mjs 从 ui 构建拷入）。只读、防目录穿越、按扩展名白名单给 MIME。 */
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { sendError } from './http.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export interface StaticHit {
  file: string;
  mime: string;
  /** vite 产物 assets/ 下的文件名带内容 hash，可长缓存。 */
  immutable: boolean;
}

/**
 * demo 路径注入（P8 桌面批收尾 P7 注入位）：把 `window.__spyhopDemoProject=<JSON 路径>`
 * 插进 index.html 的 `</head>` 之前——页面脚本之前执行不到（服务器插桩是静态产物外的唯一口），
 * ui 的 resolveDemoPath 读取它，「打开演示项目」主 CTA 直达种子仓。demoPath 为 null = 不注入
 * （缺位白话提示兜底，绝不硬造路径）。demoPathJson 必须是已 JSON 序列化的字符串（调用方
 * JSON.stringify，路径里的引号/反斜杠安全）。
 */
export function injectDemoScript(html: string, demoPathJson: string): string {
  const tag = `<script>window.__spyhopDemoProject=${demoPathJson};</script>`;
  const i = html.toLowerCase().indexOf('</head>');
  return i === -1 ? tag + html : html.slice(0, i) + tag + html.slice(i);
}

/** 把前缀之后的路径（已去掉查询串，如 `/`、`/assets/index-abc.js`）解析成 web 目录内的文件；越界或未知类型返回 null。 */
export function resolveStatic(webDir: string, rel: string): StaticHit | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const parts = decoded.split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '.' || p === '..' || p.includes(':'))) return null;
  const root = resolve(webDir);
  const file = resolve(root, parts.length ? parts.join('/') : 'index.html');
  if (!file.startsWith(root + sep)) return null;
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime) return null;
  return { file, mime, immutable: parts[0] === 'assets' };
}

export async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  webDir: string,
  rel: string,
  /** null = 不注入（index.ts resolveDemoProjectPath 缺位返回 null；注释口径「demoPath 为 null = 不注入」）。 */
  demoPath?: string | null,
): Promise<void> {
  const hit = resolveStatic(webDir, rel);
  if (!hit) {
    sendError(response, 404, 'not_found', `ui 资源不存在：${rel}`);
    return;
  }
  let body: Buffer;
  try {
    body = await readFile(hit.file);
  } catch {
    sendError(response, 404, 'not_found', `ui 资源不存在：${rel}`);
    return;
  }
  // demo 注入只对页面文档生效（资源/不可变缓存不动）；html 页恒 no-store，插桩字节不会被缓存。
  if (demoPath && hit.file.endsWith('index.html') && request.method !== 'HEAD') {
    body = Buffer.from(injectDemoScript(body.toString('utf8'), JSON.stringify(demoPath)), 'utf8');
  }
  response.writeHead(200, {
    'content-type': hit.mime,
    'content-length': String(body.length),
    'cache-control': hit.immutable ? 'public, max-age=31536000, immutable' : 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}
