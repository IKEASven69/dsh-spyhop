import './styles.css';
import { createApp } from './app.ts';
import { selectTransport } from './transport/select.ts';
import { resolveShellBridge } from './shellbridge.ts';

const container = document.getElementById('app');
if (container) {
  const { transport, warnings } = selectTransport({
    search: location.search,
    pathname: location.pathname,
    origin: location.origin,
    win: window,
  });
  createApp({
    transport,
    container,
    params: new URLSearchParams(location.search),
    warnings,
    // 壳能力桥（P8 桌面批）：显式注入 > Tauri invoke > dsh 页面前缀 > null
    // （设置页内核/LLM/更新各节的数据源；无桥环境如实显示能力缺席）。
    shell: resolveShellBridge(window),
  });

  // dsh 插件 client 半的主题同步（PLAN D7）：宿主经 postMessage({type:'archmap-theme'}) 推主题变化，
  // 这里落到 .am-root[data-theme]。仅同源消息可信；桌面壳/直开浏览器无消息源，监听空转无副作用。
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== location.origin) return;
    const data: unknown = ev.data;
    if (!data || typeof data !== 'object' || (data as Record<string, unknown>).type !== 'archmap-theme') return;
    const theme = (data as Record<string, unknown>).theme;
    if (theme !== 'light' && theme !== 'dark') return;
    const root = container.querySelector<HTMLElement>('.am-root');
    if (root) root.dataset.theme = theme;
  });
}
