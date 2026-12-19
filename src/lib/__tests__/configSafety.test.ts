import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../storage';
import {
  applyCustomTopicRemoval,
  countCustomTopicUsage,
  createCustomTopicRemovalSnapshot,
  getGistIdTail,
  isAiPromptConfigEqual,
  normalizeAiPromptConfig,
  resolveEffectiveGistId,
  restoreCustomTopicRemoval,
  summarizeStateForBackup,
} from '../configSafety';
import type { AiPromptConfig, LexiScopeState } from '../../types/lexiscope';

describe('configSafety', () => {
  it('Gist ID 有效值：输入框显式输入时覆盖，留空或空格时回退到已保存配置', () => {
    expect(resolveEffectiveGistId('new-gist-id', 'old-gist-id')).toBe('new-gist-id');
    expect(resolveEffectiveGistId('  new-gist-id  ', 'old-gist-id')).toBe('new-gist-id');
    expect(resolveEffectiveGistId('', 'old-gist-id')).toBe('old-gist-id');
    expect(resolveEffectiveGistId('   ', 'old-gist-id')).toBe('old-gist-id');
    expect(resolveEffectiveGistId('', '')).toBe('');
  });

  it('Gist ID 摘要只展示末尾字符', () => {
    expect(getGistIdTail('')).toBe('');
    expect(getGistIdTail('abc')).toBe('abc');
    expect(getGistIdTail('1234567890abcdef')).toBe('…abcdef');
    expect(getGistIdTail('1234567890abcdef', 4)).toBe('…cdef');
  });

  it('统计自定义标签在活跃书、垃圾箱书与音频中的引用数', () => {
    const state = createDefaultState();
    state.books[0] = { ...state.books[0], topics: ['custom-a', 'science'] };
    state.books[1] = { ...state.books[1], topics: ['custom-a'] };
    state.trashedBooks = [{ ...state.books[2], id: 'trashed-1', topics: ['custom-a'] }];
    state.audioResources[0] = { ...state.audioResources[0], topics: ['custom-a'] };

    expect(countCustomTopicUsage(state, 'custom-a')).toEqual({
      books: 2,
      trashedBooks: 1,
      audioResources: 1,
      total: 4,
    });
    expect(countCustomTopicUsage(state, 'custom-missing').total).toBe(0);
  });

  it('删除自定义标签后回退为通用，撤销可恢复标签与所有对象原始主题', () => {
    const base = createDefaultState();
    const customTopic = {
      key: 'custom-bio',
      label: '人物传记',
      color: '#0369A1',
      softBg: 'rgba(3, 105, 161, 0.12)',
      createdAt: 100,
    };
    const withTopic: LexiScopeState = {
      ...base,
      customTopics: [customTopic],
      books: base.books.map((b, idx) =>
        idx === 0 ? { ...b, topics: ['custom-bio'] } : idx === 1 ? { ...b, topics: ['custom-bio', 'science'] } : b
      ),
      trashedBooks: [{ ...base.books[0], id: 'trashed-bio', topics: ['custom-bio'] }],
      audioResources: base.audioResources.map((a, idx) =>
        idx === 0 ? { ...a, topics: ['custom-bio'] } : a
      ),
    };

    const snapshot = createCustomTopicRemovalSnapshot(withTopic, 'custom-bio');
    expect(snapshot).not.toBeNull();
    if (!snapshot) return;
    expect(snapshot.books).toHaveLength(2);
    expect(snapshot.trashedBooks).toHaveLength(1);
    expect(snapshot.audioResources).toHaveLength(1);

    const removed = applyCustomTopicRemoval(withTopic, snapshot, 200);
    expect(removed.customTopics).toEqual([]);
    expect(removed.books[0].topics).toEqual(['general']);
    expect(removed.books[1].topics).toEqual(['science']);
    expect(removed.trashedBooks[0].topics).toEqual(['general']);
    expect(removed.audioResources[0].topics).toEqual(['general']);

    const restored = restoreCustomTopicRemoval(removed, snapshot, 300);
    expect(restored.customTopics).toEqual([customTopic]);
    expect(restored.books[0].topics).toEqual(['custom-bio']);
    expect(restored.books[1].topics).toEqual(['custom-bio', 'science']);
    expect(restored.trashedBooks[0].topics).toEqual(['custom-bio']);
    expect(restored.audioResources[0].topics).toEqual(['custom-bio']);
  });

  it('删除不存在的自定义标签返回 null', () => {
    expect(createCustomTopicRemovalSnapshot(createDefaultState(), 'missing')).toBeNull();
  });

  it('AI 配置归一化：空白模板与空白扩展指令视为默认，字段顺序不影响相等判断', () => {
    const a: AiPromptConfig = {
      enabledOptionalFields: ['stage', 'highlightZh'],
      includeAbilityContext: false,
      extraInstruction: '   ',
      customTemplate: '   ',
    };
    const b: AiPromptConfig = {
      enabledOptionalFields: ['highlightZh', 'stage'],
      includeAbilityContext: false,
    };
    expect(normalizeAiPromptConfig(a)).toEqual({
      enabledOptionalFields: ['highlightZh', 'stage'],
      includeAbilityContext: false,
    });
    expect(isAiPromptConfigEqual(a, b)).toBe(true);
    expect(isAiPromptConfigEqual(a, { ...b, includeAbilityContext: true })).toBe(false);
    expect(isAiPromptConfigEqual(a, { ...b, extraInstruction: '优先科普' })).toBe(false);
    expect(isAiPromptConfigEqual(a, { ...b, customTemplate: '自定义模板' })).toBe(false);
  });

  it('备份摘要统计当前与备份的核心数量', () => {
    const state = createDefaultState();
    state.logs = [
      {
        id: 'log-1',
        date: '2026-12-19',
        type: 'reading',
        durationMinutes: 20,
        createdAt: 1,
      },
    ];
    state.trashedBooks = [{ ...state.books[0], id: 'trash-1' }];
    const summary = summarizeStateForBackup(state);
    expect(summary.books).toBe(state.books.length);
    expect(summary.trashedBooks).toBe(1);
    expect(summary.logs).toBe(1);
    expect(summary.customTopics).toBe(0);
    expect(summary.audioResources).toBe(state.audioResources.length);
  });
});
