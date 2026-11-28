/** md.ts 纯函数层（markdown 解析 / 外链判定 / 图片基址解析）的单元测试。
 *  DOMPurify 清洗与 DOM 加固是真浏览器行为（node 无 window，DOMPurify.sanitize 不可用——
 *  实测直呼抛 TypeError），按现有测试架构分层走 tools/ui_smoke.py 真链路断言：
 *  三类恶意样例（<script>、<img onerror>、[x](javascript:…)）全剥在 smoke 里断言。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FORBIDDEN_TAGS, IMG_EXT_ROLE, IMG_EXT_TEXT, IMG_MISS_ROLE, LOAD_ATTRS, PAINT_ATTRS, externalUrlOf,
  isExternalImageSrc, isExternalUrl, mdToHtml, MDOC_CLASS, resolveImageSrc, srcsetHasExternal,
} from './md.ts';

test('mdToHtml：标题 h1-h6 与段落真成块级元素', () => {
  const html = mdToHtml('# 一\n\n## 二\n\n### 三\n\n#### 四\n\n##### 五\n\n###### 六\n\n正文段落。');
  assert.match(html, /<h1>一<\/h1>/);
  assert.match(html, /<h2>二<\/h2>/);
  assert.match(html, /<h3>三<\/h3>/);
  assert.match(html, /<h4>四<\/h4>/);
  assert.match(html, /<h5>五<\/h5>/);
  assert.match(html, /<h6>六<\/h6>/);
  assert.match(html, /<p>正文段落。<\/p>/);
});

test('mdToHtml：有序/无序嵌套列表', () => {
  const html = mdToHtml('- 一\n- 二\n  - 嵌套\n\n1. 甲\n2. 乙');
  assert.match(html, /<li>二\s*<ul>\s*<li>嵌套<\/li>\s*<\/ul>\s*<\/li>/);
  assert.match(html, /<ol>\s*<li>甲<\/li>\s*<li>乙<\/li>\s*<\/ol>/);
});

test('mdToHtml：表格（GFM）', () => {
  const html = mdToHtml('| 场景 | 处置 |\n| --- | --- |\n| 断链 | 重建 |');
  assert.match(html, /<table>[\s\S]*<th>场景<\/th>[\s\S]*<td>断链<\/td>[\s\S]*<\/table>/);
});

test('mdToHtml：行内代码 + 围栏代码块', () => {
  const html = mdToHtml('用 `npm run` 启动。\n\n```js\nconst x = 1;\n```\n');
  assert.match(html, /<code>npm run<\/code>/);
  assert.match(html, /<pre><code class="language-js">const x = 1;\n<\/code><\/pre>/);
});

test('mdToHtml：引用 / 加粗斜体删除线 / 链接 / 水平线', () => {
  const html = mdToHtml('> 引用一句\n\n**粗** *斜* ~~删~~\n\n[站外](https://a.com)\n\n---\n');
  assert.match(html, /<blockquote>[\s\S]*引用一句/);
  assert.match(html, /<strong>粗<\/strong>/);
  assert.match(html, /<em>斜<\/em>/);
  assert.match(html, /<del>删<\/del>/);
  assert.match(html, /<a href="https:\/\/a\.com">站外<\/a>/);
  assert.match(html, /<hr>/);
});

test('mdToHtml：原始 HTML 原样透传——证明清洗必须发生在 DOMPurify 层（安全边界注释的实测依据）', () => {
  const html = mdToHtml('<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n[恶](javascript:alert(3))');
  assert.ok(html.includes('<script>alert(1)</script>'), 'marked 不做清洗，script 标签透传（smoke 断言 DOMPurify 剥除）');
  assert.ok(html.includes('onerror="alert(2)"'), 'onerror 属性透传');
  assert.ok(html.includes('href="javascript:alert(3)"'), 'javascript: 链接透传');
});

test('isExternalUrl：http/https 才算外链', () => {
  assert.equal(isExternalUrl('https://a.com/x'), true);
  assert.equal(isExternalUrl('http://a.com'), true);
  assert.equal(isExternalUrl('HTTPS://A.COM'), true);
  assert.equal(isExternalUrl('./same-dir.md'), false);
  assert.equal(isExternalUrl('/root.md'), false);
  assert.equal(isExternalUrl('#anchor'), false);
  assert.equal(isExternalUrl('javascript:alert(1)'), false);
  assert.equal(isExternalUrl('mailto:a@b.c'), false);
});

test('resolveImageSrc：绝对地址原样返回', () => {
  assert.equal(resolveImageSrc('https://a.com/x.png', 'docs/adr/001.md'), 'https://a.com/x.png');
  assert.equal(resolveImageSrc('http://a.com/x.png', 'docs/adr/001.md'), 'http://a.com/x.png');
  assert.equal(resolveImageSrc('data:image/png;base64,AAAA', 'docs/adr/001.md'), 'data:image/png;base64,AAAA');
  assert.equal(resolveImageSrc('blob:abc', 'docs/adr/001.md'), 'blob:abc');
});

test('resolveImageSrc：相对地址按文档来源目录解析（./ ../ 折叠、根路径、反斜杠）', () => {
  assert.equal(resolveImageSrc('img/flow.png', 'docs/adr/001-junction.md'), 'docs/adr/img/flow.png');
  assert.equal(resolveImageSrc('./img/flow.png', 'docs/adr/001-junction.md'), 'docs/adr/img/flow.png');
  assert.equal(resolveImageSrc('../shared/logo.png', 'docs/adr/001-junction.md'), 'docs/shared/logo.png');
  assert.equal(resolveImageSrc('../../lib/a.png', 'docs/adr/001-junction.md'), 'lib/a.png');
  // 越界 .. 截断在项目根，不抛不剩 ..
  assert.equal(resolveImageSrc('../../../outside.png', 'docs/adr/001.md'), 'outside.png');
  // 根路径按项目根解析；Windows 反斜杠路径按 posix 归一
  assert.equal(resolveImageSrc('/img/flow.png', 'docs/adr/001.md'), 'img/flow.png');
  assert.equal(resolveImageSrc('img\\flow.png', 'docs\\adr\\001.md'), 'docs/adr/img/flow.png');
});

test('resolveImageSrc：无 docPath（坑库/记忆条目）原样返回', () => {
  assert.equal(resolveImageSrc('img/flow.png', null), 'img/flow.png');
  assert.equal(resolveImageSrc('img/flow.png', ''), 'img/flow.png');
  assert.equal(resolveImageSrc('', 'docs/adr/001.md'), '');
});

test('安全口径钉死：禁清洗名单含 script/iframe 等高危标签，容器/占位 role 常量不漂移', () => {
  for (const tag of ['script', 'iframe', 'object', 'embed', 'form', 'base']) {
    assert.ok(FORBIDDEN_TAGS.includes(tag), `FORBIDDEN_TAGS 缺 ${tag}`);
  }
  assert.equal(MDOC_CLASS, 'am-mdoc');
  assert.equal(IMG_MISS_ROLE, 'mdoc-imgmiss');
});

test('isExternalImageSrc（P10 ① 外链图隐私防线）：http(s) 外域为真，同域/相对/data:/blob: 为假', () => {
  const origin = 'http://127.0.0.1:5173';
  // 外域（协议或主机或端口任一不同）→ 真：默认占位点击加载
  assert.equal(isExternalImageSrc('https://tracker.example.com/pixel.png', origin), true);
  assert.equal(isExternalImageSrc('http://tracker.example.com/p.png', origin), true);
  assert.equal(isExternalImageSrc('https://127.0.0.1:5173/x.png', origin), true, 'https 与 http 不同 origin 是外域');
  assert.equal(isExternalImageSrc('http://127.0.0.1:9999/x.png', origin), true, '端口不同是外域');
  // 同域绝对地址 → 假：不受影响
  assert.equal(isExternalImageSrc('http://127.0.0.1:5173/docs/ok.png', origin), false, '同域绝对地址不动');
  // 相对路径 / 内嵌 → 假：不受影响
  assert.equal(isExternalImageSrc('docs/ok-img.png', origin), false);
  assert.equal(isExternalImageSrc('/index.html', origin), false);
  assert.equal(isExternalImageSrc('data:image/png;base64,AAAA', origin), false);
  assert.equal(isExternalImageSrc('blob:abc', origin), false);
  assert.equal(isExternalImageSrc('', origin), false);
  // 无 pageOrigin（离线渲染无从比对同域）→ 按外域收紧（隐私优先）
  assert.equal(isExternalImageSrc('https://a.com/x.png', null), true);
});

test('外链图占位常量钉死（P10 ①）：role 与逐字文案不漂移', () => {
  assert.equal(IMG_EXT_ROLE, 'mdoc-imgext');
  assert.equal(IMG_EXT_TEXT, '外部图片，点击加载');
});

test('externalUrlOf（P10 ① 补强·URL 解析器口径）：浏览器会归一成外域地址的写法全部判外域，返回归一后的地址', () => {
  const base = 'http://127.0.0.1:5173';
  // 宽松斜杠 / 零斜杠：浏览器照样按 https://tracker.example/… 加载（字符串正则认不出）
  assert.equal(externalUrlOf('https:/tracker.example/p.png', base), 'https://tracker.example/p.png');
  assert.equal(externalUrlOf('https:tracker.example/p.png', base), 'https://tracker.example/p.png');
  assert.equal(externalUrlOf('HTTPS:/tracker.example/p.png', base), 'https://tracker.example/p.png', '协议大小写不影响');
  // 协议相对 / 反斜杠变体：按页面协议补全到另一个主机
  assert.equal(externalUrlOf('//tracker.example/p.png', base), 'http://tracker.example/p.png');
  assert.equal(externalUrlOf('/\\tracker.example/p.png', base), 'http://tracker.example/p.png');
  assert.equal(externalUrlOf('\\\\tracker.example\\p.png', base), 'http://tracker.example/p.png');
  assert.equal(externalUrlOf('\\/tracker.example/p.png', base), 'http://tracker.example/p.png');
  // 前导空白 / 夹控制字符：URL 解析器先剥再解析
  assert.equal(externalUrlOf(' https://tracker.example/p.png', base), 'https://tracker.example/p.png');
  assert.equal(externalUrlOf('ht\ntps://tracker.example/p.png', base), 'https://tracker.example/p.png');
  assert.equal(externalUrlOf('https:\r\n//tracker.example/p.png', base), 'https://tracker.example/p.png');
  // 常规外域照旧
  assert.equal(externalUrlOf('https://tracker.example:8443/p.png', base), 'https://tracker.example:8443/p.png');
  assert.equal(externalUrlOf('http://127.0.0.1:9999/p.png', base), 'http://127.0.0.1:9999/p.png', '同主机不同端口是外域');
});

test('externalUrlOf：同域绝对地址、相对路径、协议相对的同域写法、非 http(s) 一律 null（不受影响）', () => {
  const base = 'http://127.0.0.1:5173';
  assert.equal(externalUrlOf('http://127.0.0.1:5173/docs/ok.png', base), null, '同域绝对地址不动');
  assert.equal(externalUrlOf('//127.0.0.1:5173/docs/ok.png', base), null, '协议相对的同域写法不动');
  assert.equal(externalUrlOf('docs/ok-img.png', base), null);
  assert.equal(externalUrlOf('./a.png', base), null);
  assert.equal(externalUrlOf('/index.html', base), null);
  assert.equal(externalUrlOf('#a', base), null);
  assert.equal(externalUrlOf('?q=1', base), null);
  assert.equal(externalUrlOf('data:image/png;base64,AAAA', base), null);
  assert.equal(externalUrlOf('blob:abc', base), null);
  assert.equal(externalUrlOf('file:///D:/x.png', base), null, '非 http(s) 协议不属外域图片线');
  assert.equal(externalUrlOf('mailto:a@b.c', base), null);
  assert.equal(externalUrlOf('javascript:alert(1)', base), null);
  assert.equal(externalUrlOf('', base), null);
});

test('externalUrlOf：无基址与解析失败的收紧口径（隐私优先）', () => {
  // 无 pageBase（离线渲染无从比对同域）：只有绝对 http(s) 与协议相对写法算外域，相对路径不算
  assert.equal(externalUrlOf('https://a.com/x.png', null), 'https://a.com/x.png');
  assert.equal(externalUrlOf('//a.com/x.png', null), '//a.com/x.png');
  assert.equal(externalUrlOf('docs/ok.png', null), null);
  assert.equal(externalUrlOf('data:image/png;base64,AAAA', null), null);
  assert.equal(externalUrlOf('', null), null);
  // 非法地址：文本上点名了外域的按外域收紧，其余（浏览器也加载不了）不算
  assert.equal(externalUrlOf('https://[', 'http://127.0.0.1:5173'), 'https://[');
  assert.equal(externalUrlOf('ht!tp://x', 'http://127.0.0.1:5173'), null);
  // 基址本身非法（如 file:// 页面的 origin 字符串 "null"）→ 当作无基址
  assert.equal(externalUrlOf('ok.png', 'null'), null);
  assert.equal(externalUrlOf('https://a.com/x.png', 'null'), 'https://a.com/x.png');
});

test('isExternalImageSrc 随口径升级（既有断言不动，只加）：宽松/协议相对/控制字符写法为真，同域协议相对为假', () => {
  const origin = 'http://127.0.0.1:5173';
  assert.equal(isExternalImageSrc('https:/tracker.example/p.png', origin), true, '单斜杠');
  assert.equal(isExternalImageSrc('https:tracker.example/p.png', origin), true, '零斜杠');
  assert.equal(isExternalImageSrc('//tracker.example/p.png', origin), true, '协议相对');
  assert.equal(isExternalImageSrc('/\\tracker.example/p.png', origin), true, '反斜杠');
  assert.equal(isExternalImageSrc('ht\ntps://tracker.example/p.png', origin), true, '夹换行');
  assert.equal(isExternalImageSrc('//127.0.0.1:5173/x.png', origin), false, '协议相对的同域写法不动');
});

test('srcsetHasExternal（P10 ① 补强）：候选集含外域候选为真（标准/宽松/协议相对），内嵌与相对候选为假', () => {
  const base = 'http://127.0.0.1:5173';
  assert.equal(srcsetHasExternal('https://tracker.example/a.png 1x', base), true);
  assert.equal(srcsetHasExternal('ok.png 1x, https:/tracker.example/b.png 2x', base), true, '宽松写法候选');
  assert.equal(srcsetHasExternal('ok.png 1x, //tracker.example/c.png 2x', base), true, '协议相对候选');
  // srcset 候选先按空白切分再取地址：夹换行/制表的「地址」浏览器切完只剩 ht，认不出、不会加载——不算外域
  assert.equal(srcsetHasExternal('ok.png 1x, ht\ntps://tracker.example/d.png 2x', base), false, '夹换行的候选浏览器自己认不出');
  assert.equal(srcsetHasExternal('ok.png 1x,  https:/tracker.example/e.png 2x', base), true, '候选前导空白照样是外域');
  assert.equal(srcsetHasExternal('ok.png 1x, data:image/png;base64,AAAA 2x', base), false, '内嵌候选的逗号分段不误判');
  assert.equal(srcsetHasExternal('ok.png 1x, //127.0.0.1:5173/b.png 2x', base), false, '同域候选不动');
  assert.equal(srcsetHasExternal('ok.png', base), false);
  assert.equal(srcsetHasExternal('', base), false);
});

test('取数属性名单不缩水（清洗钩子逐个核对外域的属性，P10 ① 补强）', () => {
  for (const a of ['src', 'srcset', 'poster', 'background', 'href', 'xlink:href']) {
    assert.ok(LOAD_ATTRS.includes(a), `LOAD_ATTRS 缺 ${a}`);
  }
  for (const a of ['fill', 'stroke', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask', 'filter']) {
    assert.ok(PAINT_ATTRS.includes(a), `PAINT_ATTRS 缺 ${a}`);
  }
});
