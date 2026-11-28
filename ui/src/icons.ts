/**
 * SVG 图标系统（第 5 轮 S4）：单文件 `<symbol>` 集 + `<use>` 引用，零依赖。
 * 风格：线性 2px、圆头圆角、`stroke="currentColor"`——颜色跟文字走，与灰阶令牌同色系；
 * 全站禁 emoji 图标（rail/工具条/抽屉/状态条/横幅/卡面统一从这里取）。
 *
 * 用法：
 * - 壳模板里静态引用：`<svg class="am-ic"><use href="#am-i-<name>"/></svg>`（sprite 随 shell 模板注入）；
 * - 动态 DOM：`iconEl(doc, 'folder')` 构造同款 `<use>` 引用。
 * 新增图标：在 ICON_SPRITE 里加 `<symbol id="am-i-<name>">`，并把名字加进 ICON_NAMES（icons.test
 * 校验两者一致，漏一个都算编程错误）。
 */

export const ICON_NAMES = [
  'overview', // 总览页（rail）
  'canvas', // 画布页（rail）
  'timeline', // 时间线（M2 占位）
  'tasks', // 任务（M2 占位）
  'docs', // 文档（M2 占位）
  'pits', // 坑库（M2 占位）
  'memory', // 记忆（M2 占位）
  'inbox', // 收件箱 / AI 建议
  'plus',
  'minus',
  'refresh', // 重新扫描
  'fit', // 适应画布
  'frames', // 缩放总览（多项目框）
  'close',
  'focus', // 聚焦项目框
  'warn', // 重锚横幅警示
  'folder', // 目录卡
  'info', // 关于
  'workspace', // 工作区选择器（rail 底部，S5）
  'save', // 保存当前现场
  'trash', // 删除工作区
  'settings', // 设置（rail，0.1.0 入口双模式）
  'calendar', // 回放日历（画布角落，P6 日历时间线）
] as const;

export type IconName = (typeof ICON_NAMES)[number];

/**
 * 图标符号集。坐标全部按 24×24 网格手绘：
 * 线性 2px（stroke-width 2）+ round cap/join + fill:none，个别面状元素（星形/旗帜头）用
 * stroke-linejoin round 的折线而非填充，保持线性语言统一。
 */
export const ICON_SPRITE = `<svg class="am-sprite" aria-hidden="true" focusable="false">
${[
  // 总览：四宫格仪表盘
  '<symbol id="am-i-overview" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.8"/></symbol>',
  // 画布：折面地图
  '<symbol id="am-i-canvas" viewBox="0 0 24 24"><path d="M3.5 6.2 9 4.2l6 2 5.5-2v13.6l-5.5 2-6-2-5.5 2z"/><path d="M9 4.2v13.6M15 6.2v13.6"/></symbol>',
  // 时间线：时钟
  '<symbol id="am-i-timeline" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.4"/><path d="M12 7.4V12l3.2 2.2"/></symbol>',
  // 任务：清单板
  '<symbol id="am-i-tasks" viewBox="0 0 24 24"><path d="M8.5 4.5h-2a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2h-2"/><rect x="8.5" y="2.8" width="7" height="3.4" rx="1.2"/><path d="M8.5 11h7M8.5 15h4.5"/></symbol>',
  // 文档：单页文件
  '<symbol id="am-i-docs" viewBox="0 0 24 24"><path d="M6.5 3.5h7.2l4.3 4.3v12.7h-11.5z"/><path d="M13.7 3.5v4.3h4.3M9.5 12.5h5M9.5 16h5"/></symbol>',
  // 坑库：三角旗
  '<symbol id="am-i-pits" viewBox="0 0 24 24"><path d="M6 21.5v-18"/><path d="M6 4.5h11.4l-2.6 3.6 2.6 3.6H6"/></symbol>',
  // 记忆：数据库圆柱
  '<symbol id="am-i-memory" viewBox="0 0 24 24"><ellipse cx="12" cy="5.6" rx="7.2" ry="2.6"/><path d="M4.8 5.6v12.8c0 1.4 3.2 2.6 7.2 2.6s7.2-1.2 7.2-2.6V5.6"/><path d="M4.8 12c0 1.4 3.2 2.6 7.2 2.6s7.2-1.2 7.2-2.6"/></symbol>',
  // 收件箱 / AI 建议：四角星
  '<symbol id="am-i-inbox" viewBox="0 0 24 24"><path d="M11 3.5 12.7 9l5.5 1.7-5.5 1.7L11 17.9 9.3 12.4 3.8 10.7 9.3 9z"/><path d="M18.2 14.6l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9z"/></symbol>',
  '<symbol id="am-i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>',
  '<symbol id="am-i-minus" viewBox="0 0 24 24"><path d="M5 12h14"/></symbol>',
  // 重新扫描：循环箭头
  '<symbol id="am-i-refresh" viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.7-6"/><path d="M20 3.2V8h-4.8"/></symbol>',
  // 适应画布：内收角标
  '<symbol id="am-i-fit" viewBox="0 0 24 24"><path d="M9.5 3.5h-3a3 3 0 0 0-3 3v3M14.5 3.5h3a3 3 0 0 1 3 3v3M9.5 20.5h-3a3 3 0 0 1-3-3v-3M14.5 20.5h3a3 3 0 0 0 3-3v-3"/></symbol>',
  // 缩放总览：多帧叠层（多个项目框收进视口）
  '<symbol id="am-i-frames" viewBox="0 0 24 24"><rect x="3.5" y="7.5" width="13" height="13" rx="2"/><path d="M8 3.5h10a2.5 2.5 0 0 1 2.5 2.5v10"/></symbol>',
  '<symbol id="am-i-close" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></symbol>',
  // 聚焦：准星
  '<symbol id="am-i-focus" viewBox="0 0 24 24"><circle cx="12" cy="12" r="6.6"/><path d="M12 2.4v3.4M12 18.2v3.4M2.4 12h3.4M18.2 12h3.4"/></symbol>',
  // 警示：三角叹号
  '<symbol id="am-i-warn" viewBox="0 0 24 24"><path d="M12 3.6 21.4 20H2.6z"/><path d="M12 9.4v4.4M12 16.9v.2"/></symbol>',
  // 目录卡：文件夹
  '<symbol id="am-i-folder" viewBox="0 0 24 24"><path d="M3.5 6.5a2 2 0 0 1 2-2h4.1l2 2.4h6.9a2 2 0 0 1 2 2v9.1a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></symbol>',
  // 关于：圈 i
  '<symbol id="am-i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.4"/><path d="M12 11.2v4.6M12 8v.2"/></symbol>',
  // 工作区：两层抽屉（一层一个现场）
  '<symbol id="am-i-workspace" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="7" rx="2"/><rect x="3.5" y="13.5" width="17" height="7" rx="2"/><path d="M9.5 7h5M9.5 17h5"/></symbol>',
  // 保存：下箭头落入托盘
  '<symbol id="am-i-save" viewBox="0 0 24 24"><path d="M12 3.5v10.2"/><path d="M8 10l4 4 4-4"/><path d="M4.5 14.5v3a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3v-3"/></symbol>',
  // 删除：垃圾桶
  '<symbol id="am-i-trash" viewBox="0 0 24 24"><path d="M4.5 6.5h15"/><path d="M9 6.5V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5v1.5"/><path d="M6.5 6.5l.9 12.1a2 2 0 0 0 2 1.9h5.2a2 2 0 0 0 2-1.9l.9-12.1"/><path d="M10 10.5v6M14 10.5v6"/></symbol>',
  // 设置：齿轮（0.1.0 入口双模式，rail 设置页）
  '<symbol id="am-i-settings" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.2v2.6M12 18.2v2.6M3.2 12h2.6M18.2 12h2.6M5.8 5.8l1.9 1.9M16.3 16.3l1.9 1.9M18.2 5.8l-1.9 1.9M7.7 16.3l-1.9 1.9"/></symbol>',
  // 回放日历：日历板 + 两个挂耳 + 标记日圆点（P6 日历时间线）
  '<symbol id="am-i-calendar" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v3.4M16 3v3.4"/><circle cx="12" cy="15" r="1.7"/></symbol>',
].join('\n')}
</svg>`;

/** 构造 `<use>` 引用（零依赖，用户数据永不进这里——名字只来自 ICON_NAMES 白名单）。 */
export function iconEl(doc: Document, name: IconName, cls = ''): SVGSVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls ? `am-ic ${cls}` : 'am-ic');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#am-i-${name}`);
  svg.append(use);
  return svg;
}

/** 静态模板用的 `<use>` 标签（shell.ts 模板字符串里拼）。 */
export function useTag(name: IconName): string {
  return `<svg class="am-ic" aria-hidden="true" focusable="false"><use href="#am-i-${name}"/></svg>`;
}
