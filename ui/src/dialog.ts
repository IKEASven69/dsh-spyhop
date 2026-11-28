/**
 * 自研弹窗组件（第 5 轮 S4）：遮罩 + 居中卡 + Esc 关闭 + 焦点圈禁 + 确认/取消槽。
 * 全站禁原生 alert/confirm/prompt——需要确认/输入一律走这里（删除功能/初始化 .archmap/、
 * 打开项目路径输入均已替换）；新增交互也不许再引入原生弹窗（ui_smoke 把原生 dialog 事件记为错误）。
 *
 * - 结果语义：confirm（主按钮/表单提交/Enter）resolve 'confirm'；cancel（取消/Esc/点遮罩/关闭钮）resolve 'cancel'。
 * - 焦点圈禁：Tab/Shift+Tab 在卡内可聚焦元素间循环；关闭后焦点还原到打开前的元素。
 * - 零依赖：只用 dom.ts 的 el；用户数据一律 textContent，不进 innerHTML。
 */
import { el } from './dom.ts';
import { iconEl } from './icons.ts';

export type DialogResult = 'confirm' | 'cancel';

export interface DialogOptions {
  title: string;
  /** 卡身内容（确认弹窗放正文段落；输入弹窗放 message + input）。 */
  body: Node[];
  /** 主按钮文案（缺省「确定」）。 */
  confirmText?: string;
  /** 取消按钮文案（缺省「取消」；传 null 不渲染取消槽——单按钮弹窗用）。 */
  cancelText?: string | null;
  /** 危险操作（删除等）：主按钮与标题图标转警示红。 */
  danger?: boolean;
  /** 正文上方放警示图标（warn）。 */
  warn?: boolean;
  /** 宽卡（0.2.0 P7 直播视图 / Diff 区域图看图用）：不传 = 既有窄卡。 */
  wide?: boolean;
}

export interface Dialog {
  /** 遮罩层元素（data-role="dialog"，冒烟断言入口）。 */
  mask: HTMLElement;
  result: Promise<DialogResult>;
  close(result?: DialogResult): void;
}

const FOCUSABLE = 'button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** 打开弹窗（挂到 host = .am-root 内；同一时间叠多层也各自独立）。 */
export function openDialog(doc: Document, host: HTMLElement, opts: DialogOptions): Dialog {
  const mask = el(doc, 'div', 'am-dmask');
  mask.dataset.role = 'dialog';
  const card = el(doc, 'div', `am-dialog${opts.wide ? ' wide' : ''}`);
  const head = el(doc, 'div', 'am-dlg-h');
  if (opts.warn || opts.danger) head.append(iconEl(doc, 'warn', 'am-dlg-wic'));
  head.append(el(doc, 'span', 'am-dlg-t', opts.title));
  const closeBtn = el(doc, 'button', 'am-dlg-x');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭弹窗');
  closeBtn.append(iconEl(doc, 'close'));
  head.append(closeBtn);
  const body = el(doc, 'div', 'am-dlg-b');
  body.append(...opts.body);
  const foot = el(doc, 'div', 'am-dlg-f');
  const confirm = el(doc, 'button', opts.danger ? 'am-btn danger' : 'am-btn pri', opts.confirmText ?? '确定');
  confirm.type = 'button';
  confirm.dataset.role = 'dialog-confirm';
  foot.append(confirm);
  if (opts.cancelText !== null) {
    const cancel = el(doc, 'button', 'am-btn', opts.cancelText ?? '取消');
    cancel.type = 'button';
    cancel.dataset.role = 'dialog-cancel';
    foot.append(cancel);
  }
  card.append(head, body, foot);
  mask.append(card);
  host.append(mask);

  let resolve!: (r: DialogResult) => void;
  const result = new Promise<DialogResult>((r) => (resolve = r));
  let closed = false;
  const prevFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;

  function close(result: DialogResult = 'cancel') {
    if (closed) return;
    closed = true;
    doc.removeEventListener('keydown', onKeydown, true);
    mask.remove();
    prevFocus?.focus();
    resolve(result);
  }

  function focusables(): HTMLElement[] {
    return [...card.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => !e.hasAttribute('disabled'));
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close('cancel');
      return;
    }
    if (e.key !== 'Tab') return;
    // 焦点圈禁：Tab 循环在卡内（首尾相接），不让焦点漏到遮罩后面的界面。
    const list = focusables();
    if (!list.length) return;
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const active = doc.activeElement;
    if (e.shiftKey && (active === first || !card.contains(active as Node))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !card.contains(active as Node))) {
      e.preventDefault();
      first.focus();
    }
  }

  doc.addEventListener('keydown', onKeydown, true);
  confirm.addEventListener('click', () => close('confirm'));
  closeBtn.addEventListener('click', () => close('cancel'));
  const cancelBtn = mask.querySelector<HTMLElement>('[data-role="dialog-cancel"]');
  cancelBtn?.addEventListener('click', () => close('cancel'));
  // 点遮罩空白取消（点卡内不关）。
  mask.addEventListener('pointerdown', (e) => {
    if (e.target === mask) close('cancel');
  });

  confirm.focus();
  return { mask, result, close };
}

export interface ConfirmOptions {
  title: string;
  /** 正文：字符串按行拆段落；或直接给节点。 */
  message: string | Node[];
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

/** 确认弹窗：resolve true=确认、false=取消。 */
export async function confirmDialog(doc: Document, host: HTMLElement, opts: ConfirmOptions): Promise<boolean> {
  const body: Node[] = typeof opts.message === 'string'
    ? opts.message.split('\n').map((line) => el(doc, 'p', 'am-dlg-p', line))
    : [...opts.message];
  const dlg = openDialog(doc, host, {
    title: opts.title,
    body,
    confirmText: opts.confirmText,
    cancelText: opts.cancelText,
    danger: opts.danger,
    warn: opts.danger,
  });
  return (await dlg.result) === 'confirm';
}

export interface PromptOptions {
  title: string;
  message?: string;
  value?: string;
  placeholder?: string;
  confirmText?: string;
}

/** 输入弹窗：resolve 字符串（原文，未 trim）或 null（取消）。Enter 提交、Esc 取消。 */
export async function promptDialog(doc: Document, host: HTMLElement, opts: PromptOptions): Promise<string | null> {
  const input = el(doc, 'input', 'am-input');
  input.type = 'text';
  input.value = opts.value ?? '';
  if (opts.placeholder) input.placeholder = opts.placeholder;
  input.dataset.role = 'dialog-input';
  input.setAttribute('aria-label', opts.title);
  const form = el(doc, 'form', 'am-dlg-form');
  if (opts.message) form.append(el(doc, 'p', 'am-dlg-p', opts.message));
  form.append(input);
  const dlg = openDialog(doc, host, { title: opts.title, body: [form], confirmText: opts.confirmText });
  input.focus();
  input.select();
  // form 的原生 submit 在无 action 时会整页刷新：拦掉，Enter 走 close('confirm')。
  const submit = (e: Event) => e.preventDefault();
  form.addEventListener('submit', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      dlg.close('confirm');
    }
  });
  return (await dlg.result) === 'confirm' ? input.value : null;
}
