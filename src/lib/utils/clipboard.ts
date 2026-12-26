/**
 * 兼容手机局域网 HTTP 非安全上下文与原生 <dialog showModal()> Top-Layer 焦点锁的剪贴板工具
 */

/**
 * 纯同步复制文本：
 * - 将临时 <textarea> 挂载到当前最顶层打开的 <dialog[open]> 内部（若存在），避免被 showModal() 的 inert 锁拦截
 * - 设置 readonly 与 16px 字号，避免移动端弹出软键盘或 iOS 自动放大页面
 */
export function copyTextSync(text: string): boolean {
  if (!text || typeof document === 'undefined') return false;

  const openDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
  const container = openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] : document.body;
  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;outline:none;box-shadow:none;background:transparent;opacity:0;font-size:16px;pointer-events:none;';

  let copied = false;
  try {
    container.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    copied = false;
  } finally {
    textarea.remove();
    if (activeEl && activeEl.isConnected) {
      try {
        activeEl.focus({ preventScroll: true });
      } catch {
        // ignore
      }
    }
  }

  return copied;
}

/**
 * 异步优先、自动降级的通用复制函数：
 * - 安全上下文（HTTPS / 本地回环）优先使用 navigator.clipboard.writeText，失败时降级 copyTextSync
 * - 非安全上下文（局域网 HTTP）直接同步执行 copyTextSync，避免静默失效
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyTextSync(text);
    }
  }

  return copyTextSync(text);
}
