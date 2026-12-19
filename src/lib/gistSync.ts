import type {
  AudioResource,
  BookItem,
  CustomTopicDef,
  FeelingRecord,
  GistSyncConfig,
  InputLog,
  LexiScopeState,
} from '../types/lexiscope';
import { CURRENT_SCHEMA_VERSION, mergeSeedData } from './storage';

const GIST_FILENAME = 'lexiscope-data.json';
const SYNC_CODE_PREFIX = 'LEXISCOPE-SYNC:';

/**
 * 多端双向智能合并（Smart Merge）
 * - logs: 按 id 取并集去重，排除双端墓碑 deletedLogIds
 * - books / audioResources: 按 id 合并，同 id 取 updatedAt 较新态
 * - feelingHistory: 按 id 取并集，保留最近 60 条
 * - profile: 按 updatedAt 取较新态
 */
export function mergeLexiScopeStates(local: LexiScopeState, remote: LexiScopeState): LexiScopeState {
  const deletedSet = new Set<string>([...local.deletedLogIds, ...remote.deletedLogIds]);

  // 1. 合并 logs（同一 id 若一端补填了体感与有效系数，优先保留带体感的记录）
  const logMap = new Map<string, InputLog>();
  for (const log of [...remote.logs, ...local.logs]) {
    if (deletedSet.has(log.id)) continue;
    const existing = logMap.get(log.id);
    if (!existing) {
      logMap.set(log.id, log);
    } else if ((log.feeling || log.effectiveFactor !== undefined) && !existing.feeling && existing.effectiveFactor === undefined) {
      logMap.set(log.id, log);
    }
  }
  const mergedLogs = Array.from(logMap.values()).sort((a, b) => b.createdAt - a.createdAt);

  // 2. 合并 books 与 trashedBooks（LWW 按 updatedAt 较新态决定活跃或垃圾箱，并排除双端彻底删除墓碑）
  const permDeletedBookSet = new Set<string>([
    ...(local.permanentlyDeletedBookIds ?? []),
    ...(remote.permanentlyDeletedBookIds ?? []),
  ]);
  const bookEntryMap = new Map<string, { book: BookItem; trashed: boolean }>();
  const registerBook = (book: BookItem, trashed: boolean, isLocal: boolean) => {
    if (permDeletedBookSet.has(book.id)) return;
    const existing = bookEntryMap.get(book.id);
    if (!existing) {
      bookEntryMap.set(book.id, { book, trashed });
      return;
    }
    if (book.updatedAt > existing.book.updatedAt || (isLocal && book.updatedAt === existing.book.updatedAt)) {
      bookEntryMap.set(book.id, { book, trashed });
    }
  };
  for (const b of remote.books) registerBook(b, false, false);
  for (const b of remote.trashedBooks ?? []) registerBook(b, true, false);
  for (const b of local.books) registerBook(b, false, true);
  for (const b of local.trashedBooks ?? []) registerBook(b, true, true);

  const mergedActiveBooks: BookItem[] = [];
  const mergedTrashedBooks: BookItem[] = [];
  for (const { book, trashed } of bookEntryMap.values()) {
    if (trashed) mergedTrashedBooks.push(book);
    else mergedActiveBooks.push(book);
  }

  // 3. 合并 audioResources
  const audioMap = new Map<string, AudioResource>();
  for (const a of remote.audioResources) {
    audioMap.set(a.id, a);
  }
  for (const a of local.audioResources) {
    const existing = audioMap.get(a.id);
    if (!existing || a.updatedAt >= existing.updatedAt) {
      audioMap.set(a.id, a);
    }
  }

  // 4. 合并 feelingHistory
  const feelingMap = new Map<string, FeelingRecord>();
  for (const rec of [...remote.feelingHistory, ...local.feelingHistory]) {
    if (!feelingMap.has(rec.id)) {
      feelingMap.set(rec.id, rec);
    }
  }
  const mergedFeelings = Array.from(feelingMap.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 60);

  // 4.5 合并 customTopics（按 key 取双端并集，同 key 以 local 优先）
  const customTopicMap = new Map<string, CustomTopicDef>();
  for (const t of remote.customTopics ?? []) {
    if (t?.key) customTopicMap.set(t.key, t);
  }
  for (const t of local.customTopics ?? []) {
    if (t?.key) customTopicMap.set(t.key, t);
  }

  // 5. 合并 profile（取较新）
  const profile =
    local.profile.updatedAt >= remote.profile.updatedAt ? { ...local.profile } : { ...remote.profile };

  return mergeSeedData({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile,
    books: mergedActiveBooks,
    trashedBooks: mergedTrashedBooks,
    permanentlyDeletedBookIds: Array.from(permDeletedBookSet),
    customTopics: Array.from(customTopicMap.values()),
    audioResources: Array.from(audioMap.values()),
    logs: mergedLogs,
    deletedLogIds: Array.from(deletedSet),
    feelingHistory: mergedFeelings,
  });
}

export async function syncWithGitHubGist(
  localState: LexiScopeState,
  config: GistSyncConfig
): Promise<{
  mergedState: LexiScopeState;
  gistId: string;
  syncedAt: number;
  createdNew: boolean;
}> {
  const token = config.token.trim();
  if (!token) {
    throw new Error('请先填写具有 gist 权限的 GitHub Personal Access Token。');
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  let gistId = config.gistId.trim();
  let mergedState = localState;
  let createdNew = false;

  if (!gistId) {
    // 自动创建私有 Gist
    const createRes = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        description: 'LexiScope（科读镜）个人英文科普听读复利数据（私有同步）',
        public: false,
        files: {
          [GIST_FILENAME]: {
            content: JSON.stringify(localState, null, 2),
          },
        },
      }),
    });

    if (!createRes.ok) {
      throw new Error(await extractGitHubError(createRes, '创建私有 Gist 失败'));
    }

    const created = (await createRes.json()) as { id: string };
    gistId = created.id;
    createdNew = true;
    return {
      mergedState: localState,
      gistId,
      syncedAt: Date.now(),
      createdNew,
    };
  }

  // 拉取远端 Gist 内容并执行智能合并
  const getRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    method: 'GET',
    headers,
  });

  if (!getRes.ok) {
    throw new Error(await extractGitHubError(getRes, '读取远端 Gist 失败，请检查 Gist ID 与 Token 权限'));
  }

  const gistData = (await getRes.json()) as {
    files?: Record<string, { content?: string; truncated?: boolean; raw_url?: string }>;
  };

  const targetFile = gistData.files?.[GIST_FILENAME] ?? Object.values(gistData.files ?? {})[0];
  let remoteContent = targetFile?.content;
  if (targetFile?.truncated && targetFile.raw_url) {
    const rawRes = await fetch(targetFile.raw_url, { headers: { Authorization: `Bearer ${token}` } });
    if (rawRes.ok) {
      remoteContent = await rawRes.text();
    }
  }

  if (remoteContent) {
    try {
      const remoteParsed = mergeSeedData(JSON.parse(remoteContent) as Partial<LexiScopeState>);
      mergedState = mergeLexiScopeStates(localState, remoteParsed);
    } catch {
      // 如果远端文件为空或损坏，以本地为准重写
      mergedState = localState;
    }
  }

  // 回写合并后的最新状态
  const patchRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(mergedState, null, 2),
        },
      },
    }),
  });

  if (!patchRes.ok) {
    throw new Error(await extractGitHubError(patchRes, '上传合并数据到 Gist 失败'));
  }

  return {
    mergedState,
    gistId,
    syncedAt: Date.now(),
    createdNew: false,
  };
}

async function extractGitHubError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string };
    if (body?.message) {
      return `${fallback}（HTTP ${res.status}: ${body.message}）`;
    }
  } catch {
    // ignore
  }
  return `${fallback}（HTTP ${res.status}）`;
}

/**
 * 跨端快捷配置口令（Mac 生成 -> 手机一键导入，免逐项手输 Token 与 Gist ID）
 */
export function encodeSyncConfigCode(token: string, gistId: string): string {
  const payload = JSON.stringify({ t: token.trim(), g: gistId.trim() });
  const encoded = btoa(unescape(encodeURIComponent(payload)));
  return `${SYNC_CODE_PREFIX}${encoded}`;
}

export function decodeSyncConfigCode(rawCode: string): { token: string; gistId: string } | null {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(SYNC_CODE_PREFIX)) return null;
  try {
    const base64 = trimmed.slice(SYNC_CODE_PREFIX.length);
    const jsonStr = decodeURIComponent(escape(atob(base64)));
    const parsed = JSON.parse(jsonStr) as { t?: unknown; g?: unknown };
    if (typeof parsed.t === 'string' && parsed.t.length > 0) {
      return {
        token: parsed.t,
        gistId: typeof parsed.g === 'string' ? parsed.g : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}
