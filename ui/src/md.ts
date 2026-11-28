/**
 * md.ts —— markdown 正文渲染（F8 门面第一项：文档/任务书/坑库/记忆正文 md 全渲染，
 * 2026-11-22 门面批）。此前正文是 `<pre>` 纯文本直出，markdown 原样裸奔——第一眼观感差，
 * 用户实机怒批的第一眼问题。
 *
 * 选型（拍板口径）：marked（markdown→HTML 解析）+ DOMPurify（HTML 清洗防注入），运行时依赖
 * 打进构建产物离线可用，零网络请求。禁止手写 markdown 渲染器/清洗器（安全风险 + 覆盖不全）。
 *
 * 安全口径（硬要求，任意仓的文档都不可信）：解析产物一律过 DOMPurify 才允许进 DOM——
 * `<script>`/`<iframe>`/`on*` 事件属性/`javascript:` 链接全剥；外链强制补
 * `target=_blank rel="noopener noreferrer"`。这是全 UI 唯一允许给「清洗后的机器生成 HTML」
 * 赋 innerHTML 的位置（dom.ts 的「用户数据不拼 innerHTML」纪律不变：用户字符串仍一律
 * textContent/属性）。`source` 先解析再清洗，原始字符串从不直接进 innerHTML。
 *
 * 图片：md 引用的相对地址按文档来源目录解析（resolveImageSrc，posix 规范化折叠 ./ ../）；
 * 内核没有原始文件端点，相对图在页面基址下加载必失败——统一走 error 占位（不崩、不留破图）。
 *
 * 外链图片隐私防线（P10 ①）：任意仓文档里的外域 http(s) 图片（跟踪图）只要 img.src 进活文档
 * 就立即发请求（beacon 在渲染一瞬间泄露）——清洗阶段就把外域 src 摘到 data 属性（DOMPurify
 * 钩子），渲染层给「外部图片，点击加载」占位块，点击后本会话才装回地址加载显示；同域绝对地址、
 * 相对路径、data:/blob: 内嵌图不受影响照旧渲染。外域 srcset（raw HTML 才可能出现，marked 图片
 * 语法不含）同场摘除不发请求（防信标，不建占位——如实边界）。
 *
 * 测试分层（现有架构：纯函数层 node --test / 浏览器层 ui_smoke 真链路）：
 *   - 本模块纯函数（mdToHtml 解析、isExternalUrl、resolveImageSrc）→ md.test.ts 直测；
 *   - DOMPurify 清洗与 DOM 加固是真浏览器行为（DOMPurify 无 window 时 sanitize 不可用，
 *     实测 node 直呼抛 TypeError）→ 不为此引入 jsdom 类测试依赖，走 tools/ui_smoke.py
 *     种子文档断言三类恶意样例全剥。
 */
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { el } from './dom.ts';

/** 渲染容器统一挂的主题类（styles.css `.am-mdoc` 系列：标题/表格/代码块/引用与暗色主题协调）。 */
export const MDOC_CLASS = 'am-mdoc';

/** 图片加载失败的占位 role（ui_smoke 断言用）。 */
export const IMG_MISS_ROLE = 'mdoc-imgmiss';

/** 外链图片占位块的 role（ui_smoke 断言用，P10 ①）。 */
export const IMG_EXT_ROLE = 'mdoc-imgext';

/** 外链图片占位块文案（白话逐字，ui_smoke 与单元测试钉死）。 */
export const IMG_EXT_TEXT = '外部图片，点击加载';

/** 外域 img 原地址的暂存属性名（清洗阶段摘 src 放这里，点击加载时取回）。 */
const EXT_SRC_ATTR = 'data-md-extsrc';

marked.setOptions({ gfm: true, breaks: false });

/**
 * 显式禁清洗名单（DOMPurify 默认已剥 script/iframe 等，这里钉死成可断言口径——
 * 有人改清洗配置时单元测试能拦住名单缩水）。
 */
export const FORBIDDEN_TAGS = ['script', 'iframe', 'object', 'embed', 'form', 'base', 'style', 'link', 'meta'];

/** markdown → HTML（marked，GFM：表格/删除线/任务列表）。同步解析，失败按异常上抛由调用方报错。 */
export function mdToHtml(source: string): string {
  return marked.parse(source) as string;
}

/** HTML 清洗（浏览器层）。只依赖 DOMPurify 默认白名单 + 显式禁名单；on* 事件属性与
 *  `javascript:` 等危险 URI 由 DOMPurify 默认策略剥除，不在此复刻第二套判定。 */
export function sanitizeMarkdownHtml(html: string): string {
  return DOMPurify.sanitize(html, { FORBID_TAGS: [...FORBIDDEN_TAGS] });
}

// 外链图片隐私钩子（P10 ①，浏览器层）：清洗阶段就把外域 img 的 src 摘到 data 属性——
// 一旦带外域 src 的 img 进活文档，浏览器立刻发请求（跟踪图就在这一瞬泄露），必须在解析
// 产物上摘除，渲染层才能安全地建「点击加载」占位。钩子跑在 DOMPurify 内部惰性文档上
// （无浏览上下文不发请求），摘除发生在 innerHTML 之前，链条对「渲染零外域请求」成立；
// ui_smoke 用请求计数在真浏览器实证。外域 srcset（raw HTML 才有）同场摘除防信标。
if (typeof window !== 'undefined') {
  DOMPurify.addHook('afterSanitizeAttributes', (node: Element) => {
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') ?? '';
      if (isExternalImageSrc(src, location.origin)) {
        node.setAttribute(EXT_SRC_ATTR, src);
        node.removeAttribute('src');
      }
    }
    const srcset = node.getAttribute('srcset') ?? '';
    if (/https?:\/\//i.test(srcset)) node.removeAttribute('srcset');
  });
}

/** 外链判定：http/https 才补 target/rel；站内相对、协议相对、锚点不补。 */
export function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** 外域图片判定（P10 ① 隐私防线的纯判定）：http(s) 绝对地址且 origin 与页面不同 → 默认占位
 *  点击才加载；同域绝对地址、相对路径、data:/blob: 都不是外域照常渲染。无 pageOrigin（离线
 *  渲染无从比对同域）时按外域收紧——隐私优先。纯函数（node --test 直测）。 */
export function isExternalImageSrc(src: string, pageOrigin: string | null): boolean {
  if (!/^https?:\/\//i.test(src)) return false;
  if (!pageOrigin) return true;
  try {
    return new URL(src).origin !== pageOrigin;
  } catch {
    return true;
  }
}

/** 相对图片地址按文档来源目录解析（md 引用的图片跟文档走）。
 *  - 绝对地址（http(s):/data:/blob:）原样返回；
 *  - 有 docPath 时相对/根路径解析到文档所在目录（`../` `./` 折叠、越界截断）；
 *  - 无 docPath（坑库/记忆条目不带文件路径）原样返回——页面基址下加载失败走占位。
 *  纯函数（node --test 直测）。 */
export function resolveImageSrc(src: string, docPath: string | null): string {
  if (!src || /^(?:https?:|data:|blob:)/i.test(src)) return src;
  if (!docPath) return src;
  const docDir = docPath.replaceAll('\\', '/').split('/').slice(0, -1);
  const parts = src.replaceAll('\\', '/').split('/');
  const rooted = parts[0] === '';
  const segs = rooted ? parts.slice(1) : [...docDir, ...parts];
  const out: string[] = [];
  for (const seg of segs) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join('/');
}

/**
 * 渲染 markdown 正文为容器元素（清洗后 DOM 加固）：
 *  - 空正文按 emptyNote 呈现（沿用既有「（正文为空）」口径，调用方可覆写）；
 *  - 外链补 `target=_blank rel="noopener noreferrer"`（rel 强制补齐是硬要求，不只靠解析器）；
 *  - 图片按文档来源基址解析，加载失败换文字占位（error 监听在插入文档树之前挂上，必命中）；
 *  - h2/h3 分配锚点 id（右栏目录跳转用，导航纲领切片；一盒一前缀防同页多盒 id 冲突）。
 *  容器类统一含 MDOC_CLASS；调用方按所在表面再补 am-dbody / am-pitbody 承接原有卡片样式。
 */
export function renderMarkdownBody(
  doc: Document,
  source: string,
  opts: { docPath?: string | null; emptyNote?: string } = {},
): HTMLElement {
  const box = doc.createElement('div');
  box.className = MDOC_CLASS;
  const src = source.trim();
  if (!src) {
    box.append(el(doc, 'div', 'am-note', opts.emptyNote ?? '（正文为空）'));
    return box;
  }
  box.innerHTML = sanitizeMarkdownHtml(mdToHtml(src)); // 清洗后才允许 innerHTML（见模块头注释）
  hardenMarkdownBox(box, doc, opts.docPath ?? null);
  assignHeadingIds(box);
  return box;
}

let mdSeq = 0;

/** 阅读页右栏目录的标题条目（h2/h3 两级；text 供纯文字列表，id 供锚点跳转）。 */
export interface MdHeading { level: 2 | 3; text: string; id: string }

/** 给渲染盒内的 h2/h3 分配锚点 id（`mdh<盒序>-<序号>`；返回提取到的标题清单）。 */
export function assignHeadingIds(box: HTMLElement): MdHeading[] {
  const prefix = `mdh${++mdSeq}`;
  const out: MdHeading[] = [];
  let i = 0;
  for (const h of box.querySelectorAll('h2, h3')) {
    const id = `${prefix}-${i++}`;
    h.id = id;
    out.push({ level: h.tagName === 'H2' ? 2 : 3, text: (h.textContent ?? '').trim(), id });
  }
  return out;
}

/** 读取渲染盒内已分配 id 的标题树（配合 assignHeadingIds；id 缺失时给兜底 id，不产生死链）。 */
export function mdHeadings(box: HTMLElement): MdHeading[] {
  return [...box.querySelectorAll('h2, h3')].map((h, i) => ({
    level: h.tagName === 'H2' ? 2 as const : 3 as const,
    text: (h.textContent ?? '').trim(),
    id: h.id || `mdhx-${i}`,
  }));
}

/** 图片加载失败换文字占位（error 监听必须在 src 触发加载之前挂上才必命中）。 */
function attachImgFallback(img: HTMLImageElement, doc: Document, resolved: string): void {
  img.addEventListener('error', () => {
    // data:URI 假图/坏图没有文件名，按「内嵌图片」呈现；其余取解析后地址的文件名。
    const name = /^data:/i.test(resolved) ? '内嵌图片' : (resolved.split('/').pop() || '（无地址）');
    const miss = el(doc, 'span', 'am-mdoc-imgmiss', `图片加载失败：${name}（文档里的图片需要在浏览器能访问到的位置）`);
    miss.dataset.role = IMG_MISS_ROLE;
    img.replaceWith(miss);
  });
}

/** 清洗后 DOM 加固：外链 target/rel、外域图占位（P10 ①）、图片基址解析 + 失败占位。
 *  浏览器层（ui_smoke 覆盖）。 */
export function hardenMarkdownBox(box: HTMLElement, doc: Document, docPath: string | null): void {
  for (const a of box.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') ?? '';
    if (isExternalUrl(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  }
  for (const img of [...box.querySelectorAll('img')]) {
    const ext = img.getAttribute(EXT_SRC_ATTR);
    if (ext !== null) {
      // 外域跟踪图隐私防线（P10 ①）：占位块替下 img（此刻零请求），点击才把地址装回去
      // 加载显示（本会话生效，不落任何偏好）；加载失败沿用同一失败占位白话。
      const btn = el(doc, 'button', 'am-mdoc-imgext', IMG_EXT_TEXT);
      btn.type = 'button';
      btn.dataset.role = IMG_EXT_ROLE;
      btn.title = ext; // 悬浮可看目的地，不点不请求
      btn.addEventListener('click', () => {
        attachImgFallback(img, doc, ext); // 先挂失败监听再装地址，同「插入前挂上」纪律
        btn.replaceWith(img);
        img.setAttribute('src', ext); // 这一刻才发请求
      });
      img.replaceWith(btn);
      continue;
    }
    const resolved = resolveImageSrc(img.getAttribute('src') ?? '', docPath);
    if (!img.hasAttribute('src')) {
      // 无 src 的 img（raw HTML 只带外域 srcset 被摘除后）不补空 src——补空 src 会触发
      // 页面自址假请求与 error 误报成「图片加载失败」占位（P10 ① 实测探针钉死），原样
      // 留着显示 alt 即可；无 src 无从加载也无从失败，失败占位不适用。
      continue;
    }
    img.setAttribute('src', resolved);
    attachImgFallback(img, doc, resolved);
  }
}
