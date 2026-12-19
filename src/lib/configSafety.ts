import type {
  AiPromptConfig,
  CustomTopicDef,
  LexiScopeState,
  TopicKey,
} from '../types/lexiscope';

/** Gist ID 有效值：输入框仅在用户显式输入新值时覆盖，留空回退到已保存配置。 */
export function resolveEffectiveGistId(draftGistId: string, storedGistId: string): string {
  const draft = draftGistId.trim();
  return draft || storedGistId.trim();
}

export function getGistIdTail(gistId: string, length = 6): string {
  const clean = gistId.trim();
  if (!clean) return '';
  if (clean.length <= length) return clean;
  return `…${clean.slice(-length)}`;
}

export interface CustomTopicUsage {
  books: number;
  trashedBooks: number;
  audioResources: number;
  total: number;
}

export function countCustomTopicUsage(
  state: Pick<LexiScopeState, 'books' | 'trashedBooks' | 'audioResources'>,
  key: string
): CustomTopicUsage {
  const books = state.books.filter((b) => b.topics.includes(key)).length;
  const trashedBooks = state.trashedBooks.filter((b) => b.topics.includes(key)).length;
  const audioResources = state.audioResources.filter((a) => a.topics.includes(key)).length;
  return {
    books,
    trashedBooks,
    audioResources,
    total: books + trashedBooks + audioResources,
  };
}

export interface CustomTopicRemovalSnapshot {
  topic: CustomTopicDef;
  originalIndex: number;
  books: Array<{ id: string; topics: TopicKey[] }>;
  trashedBooks: Array<{ id: string; topics: TopicKey[] }>;
  audioResources: Array<{ id: string; topics: TopicKey[] }>;
}

export function createCustomTopicRemovalSnapshot(
  state: LexiScopeState,
  key: string
): CustomTopicRemovalSnapshot | null {
  const originalIndex = state.customTopics.findIndex((t) => t.key === key);
  if (originalIndex < 0) return null;
  const topic = state.customTopics[originalIndex];
  const collect = <T extends { id: string; topics: TopicKey[] }>(items: T[]) =>
    items.filter((item) => item.topics.includes(key)).map((item) => ({ id: item.id, topics: [...item.topics] }));

  return {
    topic,
    originalIndex,
    books: collect(state.books),
    trashedBooks: collect(state.trashedBooks),
    audioResources: collect(state.audioResources),
  };
}

export function applyCustomTopicRemoval(
  state: LexiScopeState,
  snapshot: CustomTopicRemovalSnapshot,
  now: number = Date.now()
): LexiScopeState {
  const key = snapshot.topic.key;
  const stripTopic = (topics: TopicKey[]): TopicKey[] => {
    const next = topics.filter((t) => t !== key);
    return next.length > 0 ? next : ['general'];
  };
  const remap = <T extends { topics: TopicKey[]; updatedAt: number }>(items: T[]) =>
    items.map((item) => (item.topics.includes(key) ? { ...item, topics: stripTopic(item.topics), updatedAt: now } : item));

  return {
    ...state,
    customTopics: state.customTopics.filter((t) => t.key !== key),
    books: remap(state.books),
    trashedBooks: remap(state.trashedBooks),
    audioResources: remap(state.audioResources),
  };
}

export function restoreCustomTopicRemoval(
  state: LexiScopeState,
  snapshot: CustomTopicRemovalSnapshot,
  now: number = Date.now()
): LexiScopeState {
  const customTopics = state.customTopics.some((t) => t.key === snapshot.topic.key)
    ? state.customTopics
    : (() => {
        const next = [...state.customTopics];
        const insertAt = Math.min(Math.max(snapshot.originalIndex, 0), next.length);
        next.splice(insertAt, 0, snapshot.topic);
        return next;
      })();

  const restoreTopics = <T extends { id: string; topics: TopicKey[]; updatedAt: number }>(
    items: T[],
    saved: Array<{ id: string; topics: TopicKey[] }>
  ) => {
    if (saved.length === 0) return items;
    const savedMap = new Map(saved.map((entry) => [entry.id, entry.topics]));
    return items.map((item) => {
      const original = savedMap.get(item.id);
      if (!original) return item;
      return { ...item, topics: [...original], updatedAt: now };
    });
  };

  return {
    ...state,
    customTopics,
    books: restoreTopics(state.books, snapshot.books),
    trashedBooks: restoreTopics(state.trashedBooks, snapshot.trashedBooks),
    audioResources: restoreTopics(state.audioResources, snapshot.audioResources),
  };
}

export function normalizeAiPromptConfig(config: AiPromptConfig): AiPromptConfig {
  return {
    enabledOptionalFields: Array.from(new Set(config.enabledOptionalFields)).sort(),
    includeAbilityContext: Boolean(config.includeAbilityContext),
    ...(config.extraInstruction?.trim() ? { extraInstruction: config.extraInstruction.trim() } : {}),
    ...(config.customTemplate?.trim() ? { customTemplate: config.customTemplate } : {}),
  };
}

export function isAiPromptConfigEqual(a: AiPromptConfig, b: AiPromptConfig): boolean {
  const na = normalizeAiPromptConfig(a);
  const nb = normalizeAiPromptConfig(b);
  return (
    na.enabledOptionalFields.join('|') === nb.enabledOptionalFields.join('|') &&
    na.includeAbilityContext === nb.includeAbilityContext &&
    (na.extraInstruction ?? '') === (nb.extraInstruction ?? '') &&
    (na.customTemplate ?? '') === (nb.customTemplate ?? '')
  );
}

export interface BackupSummary {
  books: number;
  trashedBooks: number;
  logs: number;
  customTopics: number;
  audioResources: number;
}

export function summarizeStateForBackup(state: LexiScopeState): BackupSummary {
  return {
    books: state.books.length,
    trashedBooks: state.trashedBooks.length,
    logs: state.logs.length,
    customTopics: state.customTopics.length,
    audioResources: state.audioResources.length,
  };
}
