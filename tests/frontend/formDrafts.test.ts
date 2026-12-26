import { describe, expect, it } from 'vitest';
import {
  getQuickBiasTarget,
  parseDecimalDraft,
  parseIntegerDraft,
  parseManualWordsDraft,
  parsePlanDailyMinutesDraft,
  splitDailyGoalMinutes,
} from '@/lib/domain/formDrafts';
import { MAX_FVR_BIAS, MIN_FVR_BIAS } from '@/lib/domain/ieltsEngine';
import { backfillEbookRowsDefaults, formatImportSubmitLabel, isLegacyXlsFile } from '@/lib/catalog/importDraft';
import { applyProfilePatch } from '@/lib/domain/profilePatch';
import { createDefaultState } from '@/lib/domain/storage';

describe('formDrafts', () => {
  it('快速校准固定选项以打开时的 initialBias 为基准，不累加', () => {
    expect(getQuickBiasTarget(0, 30)).toBe(30);
    expect(getQuickBiasTarget(0, 30)).toBe(30);
    expect(getQuickBiasTarget(0, -30)).toBe(-30);
    expect(getQuickBiasTarget(40, 30)).toBe(70);
    expect(getQuickBiasTarget(40, 0)).toBe(40);
    expect(getQuickBiasTarget(40, -60)).toBe(-20);
    expect(getQuickBiasTarget(MAX_FVR_BIAS, 30)).toBe(MAX_FVR_BIAS);
    expect(getQuickBiasTarget(MIN_FVR_BIAS, -60)).toBe(MIN_FVR_BIAS);
  });

  it('整数草稿允许清空，失焦/提交时才校验并 clamp', () => {
    expect(parseIntegerDraft('', { min: 5, max: 180, label: '每日阅读轻目标' })).toEqual({
      ok: false,
      error: '请输入每日阅读轻目标（5–180）',
    });
    expect(parseIntegerDraft('abc', { min: 5, max: 180, label: '每日阅读轻目标' }).ok).toBe(false);
    expect(parseIntegerDraft('30', { min: 5, max: 180, label: '目标' })).toEqual({
      ok: true,
      value: 30,
      clamped: false,
    });
    expect(parseIntegerDraft('999', { min: 5, max: 180, label: '目标' })).toEqual({
      ok: true,
      value: 180,
      clamped: true,
    });
    expect(parseIntegerDraft('0', { min: 5, max: 180, label: '目标' })).toEqual({
      ok: true,
      value: 5,
      clamped: true,
    });
  });

  it('雅思基准小数草稿校验并 clamp 到 3.0–8.5', () => {
    expect(parseDecimalDraft('6.5', { min: 3, max: 8.5 })).toEqual({ ok: true, value: 6.5, clamped: false });
    expect(parseDecimalDraft('9.9', { min: 3, max: 8.5 })).toEqual({ ok: true, value: 8.5, clamped: true });
    expect(parseDecimalDraft('', { min: 3, max: 8.5 }).ok).toBe(false);
    expect(parseDecimalDraft('6.5.', { min: 3, max: 8.5 }).ok).toBe(false);
  });

  it('每日计划分钟数：15–240 内通过，越界 clamp，空值报错', () => {
    expect(parsePlanDailyMinutesDraft('45')).toEqual({ ok: true, value: 45, clamped: false });
    expect(parsePlanDailyMinutesDraft('5')).toEqual({ ok: true, value: 15, clamped: true });
    expect(parsePlanDailyMinutesDraft('600')).toEqual({ ok: true, value: 240, clamped: true });
    expect(parsePlanDailyMinutesDraft('').ok).toBe(false);
    expect(parsePlanDailyMinutesDraft('  ').ok).toBe(false);
    expect(parsePlanDailyMinutesDraft('abc').ok).toBe(false);
  });

  it('每日目标拆分与预览一致', () => {
    expect(splitDailyGoalMinutes(30)).toEqual({ readMin: 20, listenMin: 10, totalMin: 30 });
    expect(splitDailyGoalMinutes(60)).toEqual({ readMin: 40, listenMin: 20, totalMin: 60 });
    expect(splitDailyGoalMinutes(90)).toEqual({ readMin: 60, listenMin: 30, totalMin: 90 });
    expect(splitDailyGoalMinutes(15)).toEqual({ readMin: 10, listenMin: 5, totalMin: 15 });
    expect(splitDailyGoalMinutes(999)).toEqual({ readMin: 160, listenMin: 80, totalMin: 240 });
  });

  it('手动补录词数严格校验范围', () => {
    expect(parseManualWordsDraft('1200')).toEqual({ ok: true, value: 1200 });
    expect(parseManualWordsDraft('').ok).toBe(false);
    expect(parseManualWordsDraft('0').ok).toBe(false);
    expect(parseManualWordsDraft('12.5').ok).toBe(false);
    expect(parseManualWordsDraft('999999').ok).toBe(false);
  });
});

describe('profilePatch', () => {
  it('统一应用能力目标补丁并重算区间', () => {
    const state = createDefaultState();
    const next = applyProfilePatch(state, {
      fvrBias: -30,
      dailyReadGoalMin: 35,
      dailyListenGoalMin: 15,
      ieltsConfig: { enabled: false, baselineIelts: 5.5, anchorTimestamp: 123 },
    });
    expect(next.profile.fvrBias).toBe(-30);
    expect(next.profile.dailyReadGoalMin).toBe(35);
    expect(next.profile.dailyListenGoalMin).toBe(15);
    expect(next.profile.ieltsConfig?.enabled).toBe(false);
    expect(next.profile.ieltsConfig?.baselineIelts).toBe(5.5);
    expect(next.profile.ieltsConfig?.anchorTimestamp).toBe(123);
    expect(next.profile.ieltsConfig?.mode).toBe('overall');
    expect(next.profile.estimatedLexile).not.toBe(state.profile.estimatedLexile);
  });
});

describe('importDraft', () => {
  it('识别旧版 .xls 文件', () => {
    expect(isLegacyXlsFile('booklist.XLS')).toBe(true);
    expect(isLegacyXlsFile('booklist.xlsx')).toBe(false);
    expect(isLegacyXlsFile('booklist.csv')).toBe(false);
  });

  it('默认系列/主题只回溯未手动修改且仍等于旧默认值或为空的候选行', () => {
    const rows = [
      { id: 'a', candidate: { series: '个人自由书单', topics: ['science' as const] } },
      { id: 'b', candidate: { series: '', topics: [] } },
      { id: 'c', seriesEdited: true, candidate: { series: '个人自由书单', topics: ['science' as const] } },
      { id: 'd', candidate: { series: '神奇树屋', topics: ['science' as const] } },
      { id: 'e', topicEdited: true, candidate: { series: '个人自由书单', topics: ['science' as const] } },
    ];
    const seriesResult = backfillEbookRowsDefaults(rows, {
      kind: 'series',
      oldValue: '个人自由书单',
      newValue: '2026 新书',
    });
    expect(seriesResult.updated).toBe(3);
    expect(seriesResult.rows.map((r) => r.candidate?.series)).toEqual([
      '2026 新书',
      '2026 新书',
      '个人自由书单',
      '神奇树屋',
      '2026 新书',
    ]);

    const topicResult = backfillEbookRowsDefaults(rows, {
      kind: 'topic',
      oldValue: 'science',
      newValue: 'history',
    });
    // a/b/c/d 未手动改主题且仍等于旧默认值或为空 → 更新；e 手动改主题不更新
    expect(topicResult.updated).toBe(4);
    expect(topicResult.rows[0].candidate?.topics).toEqual(['history']);
    expect(topicResult.rows[1].candidate?.topics).toEqual(['history']);
    expect(topicResult.rows[3].candidate?.topics).toEqual(['history']);
    expect(topicResult.rows[4].candidate?.topics).toEqual(['science']);
  });

  it('导入按钮摘要显示新增与覆盖数量', () => {
    expect(formatImportSubmitLabel(3, 0)).toBe('导入 3 本');
    expect(formatImportSubmitLabel(3, 2)).toBe('导入 3 本（覆盖 2 本）');
    expect(formatImportSubmitLabel(0, 2)).toBe('导入 0 本（覆盖 2 本）');
  });
});
