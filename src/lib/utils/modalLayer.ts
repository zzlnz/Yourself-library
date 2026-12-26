export interface EditableTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
}

/** 是否存在已打开的模态 `<dialog>`；可排除调用者自身。 */
export function documentHasOpenDialog(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
  except?: HTMLDialogElement | null
): boolean {
  if (!doc) return false;
  return Array.from(doc.querySelectorAll('dialog[open]')).some((dialog) => dialog !== except);
}

/** ⌘K 的开关语义：已打开则关闭；未打开且没有其他弹窗时才允许打开。 */
export function nextCommandPaletteOpen(currentOpen: boolean, hasOtherOpenDialog: boolean): boolean {
  if (currentOpen) return false;
  return !hasOtherOpenDialog;
}

export function isEditableElement(target: EditableTargetLike | null | undefined): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
}

export function canHandleLibraryArrowNavigation(options: {
  hasOpenDialog: boolean;
  flatOrderLength: number;
  target: EditableTargetLike | null | undefined;
}): boolean {
  if (options.hasOpenDialog) return false;
  if (options.flatOrderLength <= 0) return false;
  return !isEditableElement(options.target);
}
