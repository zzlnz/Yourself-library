import type { TopicKey } from '../types/lexiscope';

export const LEGACY_XLS_MESSAGE = '旧版 .xls 请先另存为 .xlsx 再导入';

export function isLegacyXlsFile(fileName: string): boolean {
  return fileName.trim().toLowerCase().endsWith('.xls');
}

export interface EbookImportRowLike {
  seriesEdited?: boolean;
  topicEdited?: boolean;
  candidate?: {
    series: string;
    topics: TopicKey[];
  };
}

/** 修改默认系列/主题时，只回溯仍等于旧默认值或为空的候选行（仅更新未手动修改的行）。 */
export function backfillEbookRowsDefaults<T extends EbookImportRowLike>(
  rows: T[],
  change:
    | { kind: 'series'; oldValue: string; newValue: string }
    | { kind: 'topic'; oldValue: TopicKey; newValue: TopicKey }
): { rows: T[]; updated: number } {
  if (change.kind === 'series') {
    const oldClean = change.oldValue.trim();
    const newClean = change.newValue.trim();
    if (oldClean === newClean) return { rows, updated: 0 };
    let updated = 0;
    const nextRows = rows.map((row) => {
      if (!row.candidate || row.seriesEdited) return row;
      const current = row.candidate.series.trim();
      if (current !== '' && current !== oldClean) return row;
      updated += 1;
      return {
        ...row,
        candidate: { ...row.candidate, series: newClean },
      };
    });
    return { rows: updated > 0 ? nextRows : rows, updated };
  }

  if (change.oldValue === change.newValue) return { rows, updated: 0 };
  let updated = 0;
  const nextRows = rows.map((row) => {
    if (!row.candidate || row.topicEdited) return row;
    const topics = row.candidate.topics;
    const followsDefault =
      topics.length === 0 || (topics.length === 1 && topics[0] === change.oldValue);
    if (!followsDefault) return row;
    updated += 1;
    return {
      ...row,
      candidate: { ...row.candidate, topics: [change.newValue] },
    };
  });
  return { rows: updated > 0 ? nextRows : rows, updated };
}

export function formatImportSubmitLabel(newCount: number, overwriteCount: number): string {
  return overwriteCount > 0
    ? `导入 ${newCount} 本（覆盖 ${overwriteCount} 本）`
    : `导入 ${newCount} 本`;
}
