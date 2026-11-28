/**
 * 桌面壳（Tauri）环境能力探测（F8 门面批第二项：打开项目接原生文件夹选择器）。
 *
 * 探测面：`window.__TAURI__.dialog.open` —— apps/desktop 满足两个前提时全局注入：
 *   ① tauri.conf.json `app.withGlobalTauri: true`（已开）；
 *   ② lib.rs `.plugin(tauri_plugin_dialog::init())`（已注册，启动链路的文件夹对话框就是它）。
 * web 壳（浏览器直开 / dsh 插件页）没有这个全局对象 → 返回 null，上层走手输路径弹窗
 * （S4 自研弹窗不变）。两壳共用同一份 ui/，差异只在运行时能力探测，不分支构建产物。
 *
 * 与 transport/tauri.ts 的 findTauriInvoke 同款探测风格：结构化防御（缺字段 / 不是函数一律
 * 视为没有该能力，绝不抛错）。这里只管 dialog 能力；内核通信代理在 transport 层，互不掺和。
 */

/** tauri-plugin-dialog 前端 `open` 的最小调用面（只要文件夹单选）。 */
export type TauriDialogOpenFn = (opts: {
  /** true = 选文件夹（不是文件）。 */
  directory: boolean;
  /** false = 单选。 */
  multiple: boolean;
  /** 对话框标题（操作系统原生窗口标题栏）。 */
  title?: string;
}) => Promise<unknown>;

/**
 * 在 window 上找 tauri-plugin-dialog 的前端 `open`。
 * resolve 该函数 = 桌面壳且插件前端 API 就绪；resolve null = 没有该能力（web 壳 / 全局缺失）。
 */
export function findTauriDialogOpen(win: unknown): TauriDialogOpenFn | null {
  if (!win || typeof win !== 'object') return null;
  const tauri = (win as Record<string, unknown>).__TAURI__;
  if (!tauri || typeof tauri !== 'object') return null;
  const dialog = (tauri as Record<string, unknown>).dialog;
  if (!dialog || typeof dialog !== 'object') return null;
  const open = (dialog as Record<string, unknown>).open;
  return typeof open === 'function' ? (open as TauriDialogOpenFn) : null;
}

/**
 * 原生文件夹选择：resolve 选中的文件夹路径（multiple:false 时内核插件返回 string 或 null；
 * 数组形态一并兼容，取首个非空）。用户取消 / 空结果 resolve null，上层不动现场。
 */
export async function pickProjectFolder(open: TauriDialogOpenFn, title: string): Promise<string | null> {
  let picked: unknown;
  try {
    picked = await open({ directory: true, multiple: false, title });
  } catch {
    // 原生对话框打不开（壳异常等极端位）：按取消处理，不炸 UI；桌面壳正常都有该 API。
    return null;
  }
  if (typeof picked === 'string' && picked.trim()) return picked;
  if (Array.isArray(picked)) {
    for (const p of picked) {
      if (typeof p === 'string' && p.trim()) return p;
    }
  }
  return null;
}
