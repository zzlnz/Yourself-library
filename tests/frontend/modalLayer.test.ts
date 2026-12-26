import { describe, expect, it } from 'vitest';
import {
  canHandleLibraryArrowNavigation,
  documentHasOpenDialog,
  isEditableElement,
  nextCommandPaletteOpen,
} from '@/lib/utils/modalLayer';

function fakeDocument(openDialogs: Array<{ id: string }>): Document {
  return {
    querySelectorAll: () => openDialogs,
  } as unknown as Document;
}

describe('modalLayer', () => {
  it('没有 document 或没有打开弹窗时返回 false', () => {
    expect(documentHasOpenDialog(null)).toBe(false);
    expect(documentHasOpenDialog(undefined)).toBe(false);
    expect(documentHasOpenDialog(fakeDocument([]))).toBe(false);
  });

  it('检测到任意打开的 dialog，并支持排除调用者自身', () => {
    const dialogA = { id: 'a' } as unknown as HTMLDialogElement;
    const dialogB = { id: 'b' } as unknown as HTMLDialogElement;
    const doc = fakeDocument([dialogA, dialogB]);
    expect(documentHasOpenDialog(doc)).toBe(true);
    expect(documentHasOpenDialog(doc, dialogA as unknown as HTMLDialogElement)).toBe(true);
    expect(documentHasOpenDialog(fakeDocument([dialogA]), dialogA as unknown as HTMLDialogElement)).toBe(false);
  });

  it('命令面板：已打开时允许关闭；未打开且有其他弹窗时拒绝打开', () => {
    expect(nextCommandPaletteOpen(true, true)).toBe(false);
    expect(nextCommandPaletteOpen(true, false)).toBe(false);
    expect(nextCommandPaletteOpen(false, true)).toBe(false);
    expect(nextCommandPaletteOpen(false, false)).toBe(true);
  });

  it('只把输入类元素识别为可编辑目标', () => {
    expect(isEditableElement(null)).toBe(false);
    expect(isEditableElement({ tagName: 'DIV' })).toBe(false);
    expect(isEditableElement({ tagName: 'input' })).toBe(true);
    expect(isEditableElement({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableElement({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableElement({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('书库方向键在弹窗打开、无书籍或聚焦输入框时不生效', () => {
    expect(canHandleLibraryArrowNavigation({ hasOpenDialog: true, flatOrderLength: 5, target: null })).toBe(false);
    expect(canHandleLibraryArrowNavigation({ hasOpenDialog: false, flatOrderLength: 0, target: null })).toBe(false);
    expect(
      canHandleLibraryArrowNavigation({ hasOpenDialog: false, flatOrderLength: 5, target: { tagName: 'INPUT' } })
    ).toBe(false);
    expect(
      canHandleLibraryArrowNavigation({ hasOpenDialog: false, flatOrderLength: 5, target: { tagName: 'BUTTON' } })
    ).toBe(true);
  });
});
