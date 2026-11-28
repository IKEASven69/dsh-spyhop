/**
 * dsh 插件 client 半的 ui 侧入口：esbuild 打成 CJS，包进 `window.__ModuleLoader__.load({ id, factory })`
 * 外壳（id = 插件包名，见 scripts/build-client.mjs）。
 *
 * PLAN D7 / 轨道 P P2 的壳注册（第 6 步 P3 首次真机联调时补实装）：main keyed 槽 + sidebar.panellist
 * 侧栏行，主体 `<iframe src="/dsh-spyhop/app/?embed=1&theme=…">`，宿主主题变化经 MutationObserver +
 * postMessage 同步进 iframe（ui 侧 main.ts 监听 archmap-theme）。运行时契约与 dsh-hippo
 * client.ts:1463-1470 / HippoTabBody 同型；react 由宿主经 factory 的 require 注入（构建期 external，
 * hippo scripts/build-client.mjs:21 同款），组件渲染期才 require——模块顶层零 require，selftest 的
 * 「factory 不 require」断言与 node --test 的 ESM 直载都成立。
 */

export const APP_PATH = '/dsh-spyhop/app/';
export const APP_TITLE = '鲸瞰工作台';

export type Theme = 'light' | 'dark';

export function embedUrl(theme?: Theme): string {
  const q = new URLSearchParams({ embed: '1' });
  if (theme) q.set('theme', theme);
  return `${APP_PATH}?${q.toString()}`;
}

export function createAppFrame(doc: Document, theme?: Theme): HTMLIFrameElement {
  const frame = doc.createElement('iframe');
  frame.src = embedUrl(theme);
  frame.title = APP_TITLE;
  frame.style.cssText = 'border:0;width:100%;height:100%;display:block';
  return frame;
}

// ---------------------------------------------------------------- 宿主注册（P2）

/** 宿主 slots 服务（SlotMap 合并在 dsh-client-ui-renderer 的编译面，按运行时契约结构调用——hippo client.ts:55-60 同款）。 */
export interface DynamicSlots {
  inject(key: string, callback: () => () => void): () => void;
  register(options: Record<string, unknown>, component: unknown): () => void;
}

export interface HostContext {
  slots?: DynamicSlots;
  logger?: { warn(message: string): void };
}

/** 宿主 react 的结构子集。hooks 必须用宿主渲染器的同一 react 拷贝（seed 注入的那份），不能自带。 */
interface ReactApi {
  createElement: (type: string, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  useRef: <T>(initial: T | null) => { current: T | null };
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
}

/** cordis 服务声明：缺服务时宿主拒绝加载本模块（web 组合必有 slots）。 */
export const inject = ['slots'];

/**
 * 向宿主注册 main 槽（key=spyhop）与 sidebar.panellist 行（id=spyhop 对应 main 键）。
 * slots 缺席（旧版/裁减组合）时告警降级：host 半的全页 /dsh-spyhop/app/ 路由不依赖本模块，仍可直接访问。
 */
export function apply(ctx: HostContext): void {
  const slots = ctx.slots;
  if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
    ctx.logger?.warn?.('dsh-spyhop: 宿主 slots 服务缺席——main 槽与侧栏行未注册，全页 /dsh-spyhop/app/ 仍可直接访问');
    return;
  }
  slots.inject('main', () =>
    slots.register({ name: 'main', key: 'spyhop', registrant: 'dsh-spyhop' }, ArchmapPanel));
  slots.inject('sidebar.panellist', () =>
    slots.register({ name: 'sidebar.panellist', id: 'spyhop', order: 56, label: () => APP_TITLE }, ArchmapPanelIcon));
}

/** 宿主 react 惰性取用（渲染期才 require；模块顶层零 require）。 */
let reactCache: ReactApi | null = null;
function reactApi(): ReactApi {
  if (reactCache === null) {
    reactCache = require('react') as ReactApi;
  }
  return reactCache;
}

/** 宿主主题（与 hippo HippoTabBody 的 colorScheme 判定同款）。 */
export function themeOf(): Theme {
  return getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'dark' : 'light';
}

/** 主题变化 postMessage 进 iframe（ui 侧 main.ts 监听 archmap-theme；PLAN D7 主题同步）。 */
export function postTheme(frame: HTMLIFrameElement | null): void {
  frame?.contentWindow?.postMessage({ type: 'archmap-theme', theme: themeOf() }, window.location.origin);
}

/** main 槽主体：全宽 iframe 桥（hippo HippoTabBody 同款骨架），主题变化实时同步。 */
function ArchmapPanel(): unknown {
  const R = reactApi();
  const frameRef = R.useRef<HTMLIFrameElement | null>(null);
  const post = (): void => postTheme(frameRef.current);
  R.useEffect(() => {
    const ob = new MutationObserver(post);
    ob.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => ob.disconnect();
  }, []);
  return R.createElement('div', {
    style: {
      display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0,
      background: 'var(--dsw-alias-bg-base, #fff)', color: 'var(--dsw-alias-label-primary, inherit)',
    },
  }, R.createElement('iframe', {
    ref: frameRef,
    src: embedUrl(themeOf()),
    title: APP_TITLE,
    onLoad: post,
    style: { flex: 1, border: 0, width: '100%', height: '100%', display: 'block', background: 'var(--dsw-alias-bg-base, #fff)' },
  }));
}

/** 侧栏行图标：鲸形线性小标（自绘极简形，随宿主 currentColor；宿主以 {size, active} 调用）。 */
function ArchmapPanelIcon(props?: { size?: number }): unknown {
  const R = reactApi();
  const size = props?.size ?? 18;
  return R.createElement('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  },
  R.createElement('path', { d: 'M3 13.2C3 9.2 6.9 6 12 6c2.1 0 4.1.6 5.6 1.7l2.9-2.2-.9 3.3c.6.9.9 1.9.9 3' }),
  R.createElement('path', { d: 'M20.5 11.8c0 4.4-3.8 8-8.5 8-2.8 0-5.3-1.1-7-2.8l-1.9 1 .9-2.9' }),
  R.createElement('circle', { cx: '8.6', cy: '11.4', r: '0.6', fill: 'currentColor', stroke: 'none' }),
  R.createElement('path', { d: 'M12.2 5.8c.2-1.2 1-2.2 2.2-2.6' }));
}
