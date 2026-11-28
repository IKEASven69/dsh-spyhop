/** 应用壳：工具条 / 页面 rail / 总览页 / 画布视口 / 抽屉 / 状态条，结构对照原型 canvas-workbench-proto.html :362-467。 */
import { must } from './dom.ts';
import { ICON_SPRITE, useTag } from './icons.ts';

export interface ShellRefs {
  root: HTMLElement;
  tag: HTMLElement;
  projs: HTMLElement;
  addProject: HTMLButtonElement;
  rescan: HTMLButtonElement;
  modeButtons: HTMLButtonElement[];
  /** 「全景追溯」开关（0.1.1 P3）：与视图模式两键同组分段显示，但不占协议值 data-mode（工作区快照的
   *  mode 仍是 badge/work，不变式不受扰）——按下 = 画布处于全景追溯视图态。 */
  traceBtn: HTMLButtonElement;
  /** 画布批注开关（0.2.0 P5，画布第四手势）：与快捷键 A 同一条链路；Esc 退出。 */
  annotateBtn: HTMLButtonElement;
  layerButtons: HTMLButtonElement[];
  /** 「更多图层」下拉（<details>；规划中叠加层收纳位，快修② 2026-11-21）。 */
  layerMore: HTMLDetailsElement;
  /** 规划中叠加层菜单项（可点，点按只 toast 指路左侧导航）。 */
  overlayButtons: HTMLButtonElement[];
  /** 画布工具条「按人过滤」下拉（M2 第 10 轮 D15；选项随打开项目动态填充）。 */
  ownerFilter: HTMLSelectElement;
  /** 回放时刻选择器（M3 R5a D26；工具条与时间线页共用同一状态源）。 */
  replayAt: HTMLSelectElement;
  /** 回放横幅（画布顶部；定稿表 #7 句 + 缺口/口径行，回放态与编辑态的视觉区分）。 */
  replayBanner: HTMLElement;
  /** 内核失联横幅（全局顶部，桌面壳才有内容；失联态出现给自救指路，恢复自动撤。2026-11-23 B4）。 */
  kernelDown: HTMLElement;
  /** 自动更新降级横幅（0.2.0 P6：实时推送不可用时出现，说明已改慢速兜底；「知道了」收起）。 */
  streamDown: HTMLElement;
  /** 功能层引导横幅（快修③ 2026-11-21：唯一活跃项目无功能且在详细模式时指路建功能）。 */
  guideBanner: HTMLElement;
  zoomPct: HTMLElement;
  /** 语义缩放当前分级（功能/模块/文件，F3）。 */
  zoomLevel: HTMLElement;
  zoomButtons: HTMLButtonElement[];
  inbox: HTMLButtonElement;
  railButtons: HTMLButtonElement[];
  /** 总览页（dashboard，S4 默认首页）。 */
  dashView: HTMLElement;
  /** 画布页。 */
  canvasView: HTMLElement;
  /** 任务库页（M2 第 2 轮）。 */
  tasksView: HTMLElement;
  /** 文档库页（M2 第 2 轮）。 */
  docsView: HTMLElement;
  /** 坑库页（M2 第 3 轮）。 */
  pitsView: HTMLElement;
  /** 时间线页（M2 第 3 轮）。 */
  timelineView: HTMLElement;
  /** 记忆页（M2 第 3 轮）。 */
  memoryView: HTMLElement;
  /** 收件箱页（M2 第 4 轮）。 */
  inboxView: HTMLElement;
  /** rail 收件箱徽标 / 工具条收件箱徽标（「待分诊 N」计数；0 隐藏）。 */
  navInboxN: HTMLElement;
  tbInboxN: HTMLElement;
  body: HTMLElement;
  world: HTMLElement;
  svg: SVGSVGElement;
  edges: SVGGElement;
  frames: HTMLElement;
  nodes: HTMLElement;
  empty: HTMLElement;
  banner: HTMLElement;
  drawer: HTMLElement;
  drawerTitle: HTMLElement;
  drawerBody: HTMLElement;
  drawerClose: HTMLButtonElement;
  toasts: HTMLElement;
  /** 扫描进度浮条（P8 桌面批）：阶段文案「打开→扫描中 N 文件已过→完成」，固定右下角。 */
  scanprog: HTMLElement;
  scanprogText: HTMLElement;
  hint: HTMLElement;
  /** 状态条（S3-2 图例折叠的宿主：折行时收成单个「图例」弹层）。 */
  sb: HTMLElement;
  /** 图例容器（<details>：宽视口平铺、窄视口经 .am-lean 变弹层）。 */
  legend: HTMLDetailsElement;
  /** 「关于鲸瞰工作台」入口（状态条）。 */
  about: HTMLButtonElement;
  conn: HTMLElement;
  /** 「有 N 项未提交」提示（D20，M2 第 5 轮·后半；N=0 或全项目非 git 隐藏）。 */
  uncommitted: HTMLElement;
  /** 工作区入口（rail 底部，S5）。 */
  wsBtn: HTMLButtonElement;
  /** 现场脏标记（小圆点：基线之后有未保存改动）。 */
  wsDot: HTMLElement;
  /** 工作区选择器弹出菜单（内容由 app 动态渲染）。 */
  wsMenu: HTMLElement;
  /** 「最近打开」入口（工具条，F8 门面批第二项）：无历史时 hidden（不出假按钮），由 app 控制显隐。 */
  recentBtn: HTMLButtonElement;
  /** 「最近打开」弹出菜单（内容由 app 动态渲染；视觉与工作区菜单同一族）。 */
  recentMenu: HTMLElement;
  /** 入口双模式开关（0.1.0 画布翻转：工具条一键切换，localStorage 记忆）。 */
  entryBtn: HTMLButtonElement;
  /** 设置页（0.1.0 入口双模式的设置面）。 */
  settingsView: HTMLElement;
  /** 「生成功能图」进度/完成/失败面板（画布右上浮层；内容与按钮由 app 动态渲染）。 */
  genPanel: HTMLElement;
  genTitle: HTMLElement;
  genTrack: HTMLElement;
  genFill: HTMLElement;
  genNote: HTMLElement;
  genBtns: HTMLElement;
  /** 回放日历入口（画布右下角浮层按钮，P6 日历时间线；内容与禁用态由 app 控制）。 */
  calBtn: HTMLButtonElement;
  /** 回放日历面板（画布右下角浮层；月网格 + 前后翻日 + 回到现在，由 app 动态渲染）。 */
  calPanel: HTMLElement;
  /** 当日变更清单侧栏（日历面板左侧浮层；该日事件行，点行画布聚焦对应节点）。 */
  calDay: HTMLElement;
}

/** 规划中画布叠加层（工具条「更多图层」下拉；2026-11-21 首轮实机反馈：同名灰显按钮与
 *  rail 侧「任务/文档」页面同名歧义——收进下拉、点按只 toast 指路）。文案纪律：只说白话。 */
export const OVERLAY_NOTE = '该叠加层在规划中——任务与文档的完整页面在左侧导航';
/** 坑库/坑图层的白话副标（对照表 #23）：入口名保留「坑库」，先补解释，改名与否待用户拍板（§11.8-3）。 */
export const PIT_NOTE = '坑 = 项目里踩过的问题与绕过/修复办法';
/** 时间线入口的白话副标（M2 第 3 轮启用）：一句话说清数据从哪来。 */
export const TIMELINE_NOTE = '项目里发生过的操作记录：扫描、建功能、修坑、记知识都在这里';
/** 记忆入口的白话副标（M2 第 3 轮启用）：一句话说清两层记忆。 */
export const MEMORY_NOTE = '记下来的经验：个人记忆跟着你走，项目知识跟着仓库走';
/** 收件箱入口的白话副标（M2 第 4 轮启用）：候选是项目数据现算的，逐条处理。 */
export const INBOX_NOTE = '要你分诊的事项：候选从项目数据里现算，加上还没分诊的任务，逐条采纳或忽略';
/** 状态条默认操作提示（画布日常手势）。画布批注的快捷键 A 收在工具条按钮的悬浮提示里——
 *  本行加长会挤动窄视口图例折叠的既有布局（S3-2 断言钉着单行高度），提示本体保持逐字不动。 */
export const CANVAS_HINT_DEFAULT = '拖空白平移 · 滚轮缩放 · 卡片可拖 · 点卡片看详情 · Shift+拖空白框选文件建功能 · 1/2 切模式 · 3 全景追溯 · Esc 关闭';
/** 批注模式下的状态条提示（0.2.0 P5；进入批注模式替换默认提示，退出即还原）。 */
export const CANVAS_HINT_ANNOTATE = '批注模式：点节点或 Shift+拖空白框选几个，写下你的想法发给 agent · Esc 退出批注';
/** 自动更新降级提示（0.2.0 P6 事件推送）：实时推送不可用时的白话横幅——说清发生了什么、
 *  现在的行为、用户要不需求 · 目标（什么都不用做）。只说白话，不带实现名与协议路径。 */
export const STREAM_DEGRADE_TEXT = '自动更新连接中断，已切换为定时刷新，不影响浏览与操作。';

const TEMPLATE = `
${ICON_SPRITE}
<div class="am-tb">
  <span class="am-logo"><span class="am-logo-mark"></span>鲸瞰工作台 Spyhop</span>
  <span class="am-tag" data-role="tag">连接中…</span>
  <span class="am-gap"></span>
  <span class="am-projs" data-role="projs" role="group" aria-label="项目切换"></span>
  <button type="button" class="am-pbtn" data-role="add-project" title="把一个文件夹作为新项目加入">${useTag('plus')}打开项目</button>
  <button type="button" class="am-pbtn" data-role="recent-btn" title="最近打开：从已保存的工作区一键重开历史项目组合" aria-haspopup="true" aria-expanded="false" hidden>${useTag('workspace')}最近打开</button>
  <button type="button" class="am-pbtn" data-role="rescan" title="重新读取选中项目的图与布局">${useTag('refresh')}重新扫描</button>
  <span class="am-gap"></span>
  <span class="am-tbc">
    <div class="am-seg" role="group" aria-label="视图模式">
      <button type="button" data-mode="badge" aria-pressed="true" title="功能流程视图：功能卡与流程线为主角（默认第一眼）">功能流程</button>
      <button type="button" data-mode="work" aria-pressed="false" title="结构模式：目录/文件卡与代码图层，影响点亮与框选建功能在这里">结构模式</button>
      <button type="button" data-role="trace-btn" aria-pressed="false" title="全景追溯：把「需求 → 任务 → 功能 → 文件」四层影响链一张图画全。点任意节点看详情；点功能或文件，会亮出改它会波及到的功能、任务和需求（快捷键 3）">全景追溯</button>
    </div>
    <button type="button" class="am-lbtn" data-role="annotate-btn" aria-pressed="false" title="画布批注：在图上圈住功能、文件或任务卡，写下你的想法发给 agent（快捷键 A；Esc 退出）">画布批注</button>
    <div class="am-layers" role="group" aria-label="图层开关">
      <span class="am-layers-l">图层</span>
      <button type="button" class="am-lbtn" data-layer="code" aria-pressed="false" title="功能卡内列出它包含的文件">代码</button>
      <button type="button" class="am-lbtn" data-layer="pit" aria-pressed="false" title="${PIT_NOTE}；开启后带未修坑的卡片红色描边">坑</button>
      <details class="am-lmore" data-role="layer-more">
        <summary title="画布叠加层：还没上线的开关都收在这里">更多图层</summary>
        <div class="am-lmore-m" role="menu" aria-label="画布叠加层（规划中）">
          <button type="button" role="menuitem" data-overlay="task">画布叠加层：任务角标（规划中）</button>
          <button type="button" role="menuitem" data-overlay="doc">画布叠加层：文档标注（规划中）</button>
          <button type="button" role="menuitem" data-overlay="agent">画布叠加层：Agent 活动痕迹（规划中）</button>
        </div>
      </details>
    </div>
    <span class="am-gap"></span>
    <label class="am-ownerf" title="按人过滤：只看归属这个人的功能（总览页项目卡上也有同一个下拉）。只影响画面，不改数据；选「全部功能」恢复全部。">
      按人过滤
      <select data-role="owner-filter" class="am-dsort">
        <option value="">全部功能</option>
      </select>
    </label>
    <label class="am-replayf" data-role="replay-label" title="回放：选一个历史留档时刻，只读查看项目当时的状态；选「当前」返回现在的状态。回放中不能改动数据。">
      回放
      <select data-role="replay-at" class="am-dsort">
        <option value="">当前</option>
      </select>
    </label>
    <button type="button" class="am-cal-btn" data-role="cal-btn" title="日历回放：按日期查看项目当时的状态（回放是只读的）">${useTag('calendar')}日历</button>
    <div class="am-zoom" role="group" aria-label="缩放">
      <button type="button" data-zoom="out" aria-label="缩小">${useTag('minus')}</button>
      <span class="am-zp" data-role="zoom-pct">100%</span>
      <button type="button" data-zoom="in" aria-label="放大">${useTag('plus')}</button>
      <button type="button" data-zoom="fit" aria-label="适应画布" title="适应画布">${useTag('fit')}</button>
      <button type="button" data-zoom="all" aria-label="全图" title="全图：缩小到能看见全部项目框">${useTag('frames')}</button>
      <span class="am-zl" data-role="zoom-level" title="当前显示层级：拉远只看功能，拉近逐级展开到目录、文件">层级：功能</span>
    </div>
  </span>
    <span class="am-gap"></span>
    <button type="button" class="am-aibtn" data-role="entry-btn" title="打开应用时先落哪一页：画布（直接看图，默认）或总览（先看仪表盘）。点一下切换并记住，下次打开按它来">入口：画布</button>
    <button type="button" class="am-aibtn" data-role="inbox" title="${INBOX_NOTE}">${useTag('inbox')}收件箱<span class="am-navcnt" data-role="tb-inbox-n" hidden></span></button>
</div>
<div class="am-frame">
  <nav class="am-rail" aria-label="页面导航">
    <button type="button" data-nav="dashboard" aria-current="true"><span class="ic">${useTag('overview')}</span>总览</button>
    <button type="button" data-nav="canvas"><span class="ic">${useTag('canvas')}</span>画布</button>
    <button type="button" data-nav="timeline" title="${TIMELINE_NOTE}"><span class="ic">${useTag('timeline')}</span>时间线</button>
    <button type="button" data-nav="tasks"><span class="ic">${useTag('tasks')}</span>任务</button>
    <button type="button" data-nav="docs"><span class="ic">${useTag('docs')}</span>文档</button>
    <button type="button" data-nav="pits" title="${PIT_NOTE}"><span class="ic">${useTag('pits')}</span>坑库</button>
    <button type="button" data-nav="memory" title="${MEMORY_NOTE}"><span class="ic">${useTag('memory')}</span>记忆</button>
    <button type="button" data-nav="inbox" title="${INBOX_NOTE}"><span class="ic">${useTag('inbox')}</span>收件箱<span class="am-navcnt" data-role="nav-inbox-n" hidden></span></button>
    <button type="button" data-nav="settings" title="设置：打开时的默认入口（画布/总览），只存在这台浏览器里"><span class="ic">${useTag('settings')}</span>设置</button>
    <div class="am-wsfoot">
      <button type="button" class="am-wsbtn" data-role="ws-btn" title="工作区：把当前项目组合、画布视角、图层与选中存成命名现场，一键切换">
        <span class="ic">${useTag('workspace')}</span>工作区
        <span class="am-wsdot" data-role="ws-dot" hidden></span>
      </button>
    </div>
  </nav>
  <div class="am-main">
    <div class="am-view" data-view="dashboard"></div>
    <div class="am-view am-pad" data-view="tasks"></div>
    <div class="am-view am-pad" data-view="docs"></div>
    <div class="am-view am-pad" data-view="pits"></div>
    <div class="am-view am-pad" data-view="timeline"></div>
    <div class="am-view am-pad" data-view="memory"></div>
    <div class="am-view am-pad" data-view="inbox"></div>
    <div class="am-view am-pad" data-view="settings"></div>
    <div class="am-view" data-view="canvas">
      <div class="am-body" data-role="body">
        <div class="am-world" data-role="world">
          <svg class="am-edges" data-role="svg" aria-hidden="true" width="0" height="0">
            <defs>
              <marker id="am-ar-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="var(--am-accent)"/></marker>
              <marker id="am-ar-m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="var(--am-amber)"/></marker>
              <marker id="am-ar-w" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="var(--am-glow)"/></marker>
              <marker id="am-ar-l" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,1 L10,5 L0,9 z" fill="var(--am-faint)" opacity=".6"/></marker>
            </defs>
            <g data-role="edges"></g>
          </svg>
          <div data-role="frames"></div>
          <div data-role="nodes"></div>
        </div>
        <div class="am-empty" data-role="empty" hidden></div>
        <div class="am-banner" data-role="banner" role="status"></div>
        <div class="am-gbanner" data-role="guide-banner" role="status" hidden></div>
        <div class="am-replay" data-role="replay-banner" role="status" hidden></div>
        <div class="am-gen" data-role="gen-panel" role="status" hidden>
          <div class="am-gen-t" data-role="gen-title"></div>
          <div class="am-gen-track" data-role="gen-track"><div class="am-gen-fill" data-role="gen-fill"></div></div>
          <div class="am-gen-note" data-role="gen-note"></div>
          <div class="am-gen-btns" data-role="gen-btns"></div>
        </div>
        <div class="am-cal am-cal-day" data-role="cal-day" hidden></div>
        <div class="am-cal am-cal-panel" data-role="cal-panel" hidden></div>
      </div>
    </div>
    <div class="am-toasts" data-role="toasts" aria-live="polite"></div>
    <div class="am-scanprog" data-role="scanprog" role="status" hidden><span class="am-scanprog-dot" aria-hidden="true"></span><span data-role="scanprog-text"></span></div>
    <aside class="am-drawer" data-role="drawer" aria-label="详情面板">
      <div class="am-dh"><span class="ttl" data-role="drawer-title">详情</span><button type="button" data-role="drawer-close" aria-label="关闭面板">${useTag('close')}</button></div>
      <div class="am-db" data-role="drawer-body"></div>
    </aside>
  </div>
</div>
<div class="am-sdown" data-role="stream-down" role="status" hidden></div>
<div class="am-kdown" data-role="kernel-down" role="status" hidden></div>
<div class="am-sb" data-role="sb">
    <span data-role="hint">${CANVAS_HINT_DEFAULT}</span>
  <span class="lgset lgflat">
    <span class="lg"><span class="ln"></span>功能间流程（自动分析引用关系；生成功能图后显示生成的流程边）</span>
    <span class="lg"><span class="ln spine"></span>归属（文件→功能）</span>
    <span class="lg"><span class="ln shared"></span>共享文件</span>
    <span class="lg"><span class="ln lit"></span>影响边（流动）</span>
    <span class="lg"><span class="ring"></span>影响范围（直接 · 二层 · 三层 · 更深）</span>
  </span>
  <details class="am-legend" data-role="legend">
    <summary title="图例">图例</summary>
    <div class="lgset">
      <span class="lg"><span class="ln"></span>功能间流程（自动分析引用关系；生成功能图后显示生成的流程边）</span>
      <span class="lg"><span class="ln spine"></span>归属（文件→功能）</span>
      <span class="lg"><span class="ln shared"></span>共享文件</span>
      <span class="lg"><span class="ln lit"></span>影响边（流动）</span>
      <span class="lg"><span class="ring"></span>影响范围（直接 · 二层 · 三层 · 更深）</span>
    </div>
  </details>
  <button type="button" class="am-about" data-role="about" title="关于鲸瞰工作台">${useTag('info')}关于</button>
  <span class="am-uncommitted" data-role="uncommitted" hidden></span>
  <span class="lg conn" data-role="conn"></span>
</div>
<div class="am-wsmenu" data-role="ws-menu" hidden></div>
<div class="am-wsmenu am-recentmenu" data-role="recent-menu" hidden></div>`;

export function buildShell(root: HTMLElement): ShellRefs {
  // 模板是静态常量，不含任何用户数据。
  root.innerHTML = TEMPLATE;
  return {
    root,
    tag: must(root, '[data-role="tag"]'),
    projs: must(root, '[data-role="projs"]'),
    addProject: must(root, '[data-role="add-project"]'),
    rescan: must(root, '[data-role="rescan"]'),
    modeButtons: [...root.querySelectorAll<HTMLButtonElement>('[data-mode]')],
    traceBtn: must(root, '[data-role="trace-btn"]') as HTMLButtonElement,
    annotateBtn: must(root, '[data-role="annotate-btn"]') as HTMLButtonElement,
    layerButtons: [...root.querySelectorAll<HTMLButtonElement>('[data-layer]')],
    layerMore: must(root, '[data-role="layer-more"]') as HTMLDetailsElement,
    overlayButtons: [...root.querySelectorAll<HTMLButtonElement>('[data-overlay]')],
    ownerFilter: must(root, '[data-role="owner-filter"]') as HTMLSelectElement,
    replayAt: must(root, '[data-role="replay-at"]') as HTMLSelectElement,
    replayBanner: must(root, '[data-role="replay-banner"]'),
    kernelDown: must(root, '[data-role="kernel-down"]'),
    streamDown: must(root, '[data-role="stream-down"]'),
    guideBanner: must(root, '[data-role="guide-banner"]'),
    zoomPct: must(root, '[data-role="zoom-pct"]'),
    zoomLevel: must(root, '[data-role="zoom-level"]'),
    zoomButtons: [...root.querySelectorAll<HTMLButtonElement>('[data-zoom]')],
    inbox: must(root, '[data-role="inbox"]'),
    railButtons: [...root.querySelectorAll<HTMLButtonElement>('[data-nav]')],
    dashView: must(root, '[data-view="dashboard"]'),
    tasksView: must(root, '[data-view="tasks"]'),
    docsView: must(root, '[data-view="docs"]'),
    pitsView: must(root, '[data-view="pits"]'),
    timelineView: must(root, '[data-view="timeline"]'),
    memoryView: must(root, '[data-view="memory"]'),
    inboxView: must(root, '[data-view="inbox"]'),
    navInboxN: must(root, '[data-role="nav-inbox-n"]'),
    tbInboxN: must(root, '[data-role="tb-inbox-n"]'),
    canvasView: must(root, '[data-view="canvas"]'),
    body: must(root, '[data-role="body"]'),
    world: must(root, '[data-role="world"]'),
    svg: must(root, '[data-role="svg"]'),
    edges: must(root, '[data-role="edges"]'),
    frames: must(root, '[data-role="frames"]'),
    nodes: must(root, '[data-role="nodes"]'),
    empty: must(root, '[data-role="empty"]'),
    banner: must(root, '[data-role="banner"]'),
    drawer: must(root, '[data-role="drawer"]'),
    drawerTitle: must(root, '[data-role="drawer-title"]'),
    drawerBody: must(root, '[data-role="drawer-body"]'),
    drawerClose: must(root, '[data-role="drawer-close"]'),
    toasts: must(root, '[data-role="toasts"]'),
    scanprog: must(root, '[data-role="scanprog"]'),
    scanprogText: must(root, '[data-role="scanprog-text"]'),
    hint: must(root, '[data-role="hint"]'),
    sb: must(root, '[data-role="sb"]'),
    legend: must(root, '[data-role="legend"]') as HTMLDetailsElement,
    about: must(root, '[data-role="about"]') as HTMLButtonElement,
    uncommitted: must(root, '[data-role="uncommitted"]'),
    conn: must(root, '[data-role="conn"]'),
    wsBtn: must(root, '[data-role="ws-btn"]') as HTMLButtonElement,
    wsDot: must(root, '[data-role="ws-dot"]'),
    wsMenu: must(root, '[data-role="ws-menu"]'),
    recentBtn: must(root, '[data-role="recent-btn"]') as HTMLButtonElement,
    recentMenu: must(root, '[data-role="recent-menu"]'),
    entryBtn: must(root, '[data-role="entry-btn"]') as HTMLButtonElement,
    settingsView: must(root, '[data-view="settings"]'),
    genPanel: must(root, '[data-role="gen-panel"]'),
    genTitle: must(root, '[data-role="gen-title"]'),
    genTrack: must(root, '[data-role="gen-track"]'),
    genFill: must(root, '[data-role="gen-fill"]'),
    genNote: must(root, '[data-role="gen-note"]'),
    genBtns: must(root, '[data-role="gen-btns"]'),
    calBtn: must(root, '[data-role="cal-btn"]') as HTMLButtonElement,
    calPanel: must(root, '[data-role="cal-panel"]'),
    calDay: must(root, '[data-role="cal-day"]'),
  };
}
