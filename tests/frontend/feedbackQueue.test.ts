import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  advanceFeedback,
  createFeedbackItem,
  createFeedbackQueue,
  DEFAULT_ACTION_DURATION_MS,
  DEFAULT_INFO_DURATION_MS,
  enqueueFeedback,
  getActiveFeedbackHost,
  getFeedbackDuration,
  MAX_FEEDBACK_ITEMS,
  removeFeedback,
  ROOT_FEEDBACK_HOST,
} from '@/shared/feedback/feedbackQueue';
import {
  FeedbackActionsContext,
  FeedbackProvider,
  FeedbackStateContext,
  FeedbackViewport,
  getFeedbackViewportClassName,
  useFeedback,
  useFeedbackActions,
  useFeedbackState,
  type FeedbackActionsContextValue,
  type FeedbackContextValue,
  type FeedbackStateContextValue,
} from '@/shared/feedback/FeedbackProvider';

function info(id: string) {
  return createFeedbackItem({ message: id }, id);
}

function actionable(id: string, onAction = vi.fn()) {
  return createFeedbackItem({ message: id, action: { label: '撤销', onAction } }, id);
}

describe('feedbackQueue', () => {
  it('普通信息默认 2.8 秒，带操作默认 6 秒，并保留显式时长', () => {
    expect(DEFAULT_INFO_DURATION_MS).toBe(2800);
    expect(DEFAULT_ACTION_DURATION_MS).toBe(6000);
    expect(getFeedbackDuration({})).toBe(2800);
    expect(getFeedbackDuration({ action: { label: '撤销', onAction: vi.fn() } })).toBe(6000);
    expect(getFeedbackDuration({ durationMs: 2200 })).toBe(2200);
    expect(getFeedbackDuration({ durationMs: 0 })).toBe(500);
  });

  it('空队列直接显示新提示，连续普通信息按顺序排队且最多保留 3 条', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, info('a'));
    expect(state.active?.id).toBe('a');

    state = enqueueFeedback(state, info('b'));
    state = enqueueFeedback(state, info('c'));
    state = enqueueFeedback(state, info('d'));

    expect(state.active?.id).toBe('a');
    expect(state.pending.map((item) => item.id)).toEqual(['c', 'd']);
    expect(1 + state.pending.length).toBe(MAX_FEEDBACK_ITEMS);
  });

  it('普通信息不会覆盖正在显示的带撤销提示', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, actionable('undo-a'));
    state = enqueueFeedback(state, info('b'));
    state = enqueueFeedback(state, info('c'));

    expect(state.active?.id).toBe('undo-a');
    expect(state.pending.map((item) => item.id)).toEqual(['b', 'c']);
  });

  it('带操作的提示可抢占普通信息，但原信息保留在等待队列', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, info('info-a'));
    state = enqueueFeedback(state, actionable('undo-b'));

    expect(state.active?.id).toBe('undo-b');
    expect(state.pending.map((item) => item.id)).toEqual(['info-a']);
  });

  it('队列满时，新撤销优先挤掉等待中的普通信息', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, actionable('undo-a'));
    state = enqueueFeedback(state, info('info-b'));
    state = enqueueFeedback(state, actionable('undo-c'));
    state = enqueueFeedback(state, actionable('undo-d'));

    expect(state.active?.id).toBe('undo-a');
    expect(state.pending.map((item) => item.id)).toEqual(['undo-c', 'undo-d']);
  });

  it('队列全是带操作提示且已满时，保留正在显示的一条，并替换最旧的等待项', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, actionable('undo-a'));
    state = enqueueFeedback(state, actionable('undo-b'));
    state = enqueueFeedback(state, actionable('undo-c'));
    state = enqueueFeedback(state, actionable('undo-d'));

    expect(state.active?.id).toBe('undo-a');
    expect(state.pending.map((item) => item.id)).toEqual(['undo-c', 'undo-d']);
  });

  it('移除当前提示后按顺序提升下一条；移除等待项不影响当前提示', () => {
    let state = createFeedbackQueue();
    state = enqueueFeedback(state, actionable('undo-a'));
    state = enqueueFeedback(state, info('b'));
    state = enqueueFeedback(state, info('c'));

    const kept = removeFeedback(state, 'c');
    expect(kept.active?.id).toBe('undo-a');
    expect(kept.pending.map((item) => item.id)).toEqual(['b']);

    const next = removeFeedback(kept, 'undo-a');
    expect(next.active?.id).toBe('b');
    expect(next.pending).toEqual([]);

    const cleared = removeFeedback(next, 'b');
    expect(cleared.active).toBeNull();
    expect(cleared.pending).toEqual([]);
  });

  it('advanceFeedback 在无当前提示时保持不变', () => {
    const empty = createFeedbackQueue();
    expect(advanceFeedback(empty)).toBe(empty);
  });

  it('反馈宿主取打开栈的最后一项，无弹窗时回落到根宿主', () => {
    expect(getActiveFeedbackHost([])).toBe(ROOT_FEEDBACK_HOST);
    expect(getActiveFeedbackHost(['dialog-a'])).toBe('dialog-a');
    expect(getActiveFeedbackHost(['dialog-a', 'reader'])).toBe('reader');
  });
});

describe('FeedbackProvider context split & viewport positioning', () => {
  it('将 actions 与 state 拆分为独立 Context，并保持 useFeedback 向后兼容', () => {
    expect(FeedbackActionsContext).not.toBe(FeedbackStateContext);

    const captured: {
      actions?: FeedbackActionsContextValue;
      state?: FeedbackStateContextValue;
      combined?: FeedbackContextValue;
    } = {};

    function Probe() {
      captured.actions = useFeedbackActions();
      captured.state = useFeedbackState();
      captured.combined = useFeedback();
      return null;
    }

    const html = renderToStaticMarkup(
      createElement(FeedbackProvider, null, createElement(Probe))
    );

    expect(html).toContain('feedback-viewport-root');
    if (!captured.actions || !captured.state || !captured.combined) {
      throw new Error('Expected Probe to capture FeedbackProvider contexts');
    }

    const { actions, state, combined } = captured;

    expect(typeof actions.notify).toBe('function');
    expect(actions.toast).toBe(actions.notify);
    expect(typeof actions.dismiss).toBe('function');
    expect(typeof actions.clear).toBe('function');
    expect(typeof actions.executeAction).toBe('function');
    expect(typeof actions.pause).toBe('function');
    expect(typeof actions.resume).toBe('function');
    expect(typeof actions.registerHost).toBe('function');

    expect(state.active).toBeNull();
    expect(state.activeHost).toBe(ROOT_FEEDBACK_HOST);
    expect(state.items).toEqual([]);

    expect(combined.notify).toBe(actions.notify);
    expect(combined.toast).toBe(actions.toast);
    expect(combined.dismiss).toBe(actions.dismiss);
    expect(combined.clear).toBe(actions.clear);
    expect(combined.active).toBe(state.active);
    expect(combined.activeHost).toBe(state.activeHost);
    expect(combined.items).toBe(state.items);
  });

  it('根级 Toast 使用 .feedback-viewport-root 避让移动迷你播放器，弹窗内 Toast 顶部居中不遮挡底部操作栏', () => {
    const rootClass = getFeedbackViewportClassName(true);
    expect(rootClass).toContain('feedback-viewport-root');
    expect(rootClass).not.toContain('bottom-20');

    const modalClass = getFeedbackViewportClassName(false);
    expect(modalClass).toContain('top-');
    expect(modalClass).toContain('justify-center');
    expect(modalClass).not.toContain('bottom-4');

    const modalHtml = renderToStaticMarkup(
      createElement(
        FeedbackProvider,
        null,
        createElement(FeedbackViewport, { hostId: 'settings-dialog' })
      )
    );
    expect(modalHtml).toContain('role="status"');
    expect(modalHtml).toContain('top-[max(0.75rem,env(safe-area-inset-top))]');
  });
});
