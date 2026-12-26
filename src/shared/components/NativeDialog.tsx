import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';
import { FeedbackViewport, useFeedbackHost } from '@/shared/feedback/FeedbackProvider';
import { closeDialogWithMotion, prepareDialogOpen } from '@/lib/utils/dialogMotion';

interface NativeDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  /** 固定在滚动内容之外的底部操作区，保证主按钮始终可见；传入函数可拿到受守卫的 requestClose。 */
  footer?: ReactNode | ((requestClose: () => void) => ReactNode);
  /** 有未保存修改时，X / 背景点击 / Esc 先展示弹窗内确认条，而不是直接关闭。 */
  dirty?: boolean;
  discardMessage?: string;
  /** 放弃并关闭按钮文案，可按场景定制（默认“放弃并关闭”）。 */
  discardConfirmLabel?: string;
  /** 额外硬守卫：返回 false 可阻止关闭（例如外部任务进行中）。 */
  beforeClose?: () => boolean;
}

/**
 * 基于现代 HTML 原生 <dialog> + showModal() 的无障碍弹窗
 * - 自动 Top-layer 渲染、焦点管理、Esc 与背景点击统一走关闭守卫
 * - dirty 时先在弹窗内确认“继续编辑 / 放弃并关闭”
 */
export function NativeDialog({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  dirty = false,
  discardMessage,
  discardConfirmLabel = '放弃并关闭',
  beforeClose,
}: NativeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const feedbackHostId = useId();
  const pressedOutsideRef = useRef(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const showDiscardConfirmRef = useRef(false);
  const dirtyRef = useRef(Boolean(dirty));
  const beforeCloseRef = useRef(beforeClose);
  const onCloseRef = useRef(onClose);
  useFeedbackHost(feedbackHostId, open);

  showDiscardConfirmRef.current = showDiscardConfirm;
  dirtyRef.current = Boolean(dirty);
  beforeCloseRef.current = beforeClose;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setShowDiscardConfirm(false);
      showDiscardConfirmRef.current = false;
      pressedOutsideRef.current = false;
      prepareDialogOpen(dialog);
      dialog.showModal();
      // 若浏览器默认聚焦到右上角关闭按钮或弹窗根容器，则将初始焦点移到标题，避免一打开就在 × 上出现焦点框
      if (
        document.activeElement === closeButtonRef.current ||
        document.activeElement === dialog ||
        !dialog.contains(document.activeElement)
      ) {
        headingRef.current?.focus({ preventScroll: true });
      }
    } else if (!open && dialog.open) {
      setShowDiscardConfirm(false);
      showDiscardConfirmRef.current = false;
      void closeDialogWithMotion(dialog);
    }
  }, [open]);

  useEffect(() => {
    if (!dirty && showDiscardConfirmRef.current) {
      showDiscardConfirmRef.current = false;
      setShowDiscardConfirm(false);
    }
  }, [dirty]);

  const closeNow = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    showDiscardConfirmRef.current = false;
    setShowDiscardConfirm(false);
    void closeDialogWithMotion(dialog);
  }, []);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog?.open) return;
    if (showDiscardConfirmRef.current) return;
    if (dirtyRef.current) {
      showDiscardConfirmRef.current = true;
      setShowDiscardConfirm(true);
      return;
    }
    if (beforeCloseRef.current && beforeCloseRef.current() === false) return;
    closeNow();
  }, [closeNow]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      if (showDiscardConfirmRef.current) {
        showDiscardConfirmRef.current = false;
        setShowDiscardConfirm(false);
        return;
      }
      requestClose();
    };

    const handleClose = () => {
      dialog.returnValue = '';
      dialog.removeAttribute('data-closing');
      showDiscardConfirmRef.current = false;
      setShowDiscardConfirm(false);
      pressedOutsideRef.current = false;
      onCloseRef.current();
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, [requestClose]);

  const handleContinueEditing = () => {
    showDiscardConfirmRef.current = false;
    setShowDiscardConfirm(false);
  };

  const handleDiscardAndClose = () => {
    if (beforeCloseRef.current && beforeCloseRef.current() === false) return;
    closeNow();
  };

  return (
    <dialog
      ref={dialogRef}
      className="lexi-dialog"
      aria-labelledby={titleId}
      onPointerDown={(e) => {
        // 点击 backdrop 时事件目标就是 <dialog> 自身；弹窗内容区域的事件目标是其子节点。
        pressedOutsideRef.current = e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        const wasOutside = pressedOutsideRef.current;
        pressedOutsideRef.current = false;
        if (wasOutside && e.target === e.currentTarget) {
          requestClose();
        }
      }}
      onPointerCancel={() => {
        pressedOutsideRef.current = false;
      }}
    >
      <div
        className="flex items-start justify-between gap-4 px-5 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="min-w-0">
          <h2
            id={titleId}
            ref={headingRef}
            tabIndex={-1}
            className="text-lg sm:text-xl font-semibold tracking-tight leading-snug outline-none"
          >
            {title}
          </h2>
          {subtitle && (
            <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {subtitle}
            </p>
          )}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={requestClose}
          className="relative shrink-0 w-10 h-10 min-h-[40px] min-w-[40px] rounded-full inline-flex items-center justify-center transition-[opacity,background-color] hover:opacity-80 cursor-pointer before:content-[''] before:absolute before:-inset-0.5"
          style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          aria-label="关闭弹窗"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-5 overflow-y-auto overscroll-contain flex-1 min-h-0">{children}</div>
      {showDiscardConfirm && (
        <div
          role="alert"
          className="shrink-0 px-5 py-3 border-t flex flex-wrap items-center justify-between gap-2.5"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <p className="text-xs sm:text-sm min-w-0" style={{ color: 'var(--text-primary)' }}>
            {discardMessage ?? '有未保存的修改，确定放弃并关闭吗？'}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              autoFocus
              onClick={handleContinueEditing}
              className="btn-ghost-action"
            >
              继续编辑
            </button>
            <button
              type="button"
              onClick={handleDiscardAndClose}
              className="min-h-[36px] px-4 rounded-full text-xs sm:text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
            >
              {discardConfirmLabel}
            </button>
          </div>
        </div>
      )}
      {footer && (
        <div
          className="shrink-0 px-5 py-3.5 border-t flex flex-wrap items-center justify-end gap-2"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {typeof footer === 'function' ? footer(requestClose) : footer}
        </div>
      )}
      <FeedbackViewport hostId={feedbackHostId} />
    </dialog>
  );
}
