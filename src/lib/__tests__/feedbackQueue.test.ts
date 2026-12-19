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
} from '../../feedback/feedbackQueue';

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
