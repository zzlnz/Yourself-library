import type {
  AiPromptConfig,
  IeltsProfileConfig,
  LexiScopeState,
} from '../types/lexiscope';
import {
  computeReadingBands,
  DEFAULT_FVR_BIAS,
  ieltsToOfficialLexile,
  MAX_FVR_BIAS,
  MIN_FVR_BIAS,
} from './ieltsEngine';
import { createDefaultIeltsConfig } from './storage';

export interface ProfilePatch {
  fvrBias?: number;
  dailyReadGoalMin?: number;
  dailyListenGoalMin?: number;
  ieltsConfig?: Partial<IeltsProfileConfig>;
  aiPromptConfig?: AiPromptConfig;
}

/** 能力与目标补丁的统一计算：App 保存与弹窗“保存并同步”共用同一份新状态。 */
export function applyProfilePatch(
  state: LexiScopeState,
  patch: ProfilePatch,
  now: number = Date.now()
): LexiScopeState {
  const prevIelts = state.profile.ieltsConfig ?? createDefaultIeltsConfig();
  const nextIelts: IeltsProfileConfig = patch.ieltsConfig
    ? { ...prevIelts, ...patch.ieltsConfig }
    : prevIelts;
  const nextBias =
    patch.fvrBias !== undefined
      ? Math.max(MIN_FVR_BIAS, Math.min(MAX_FVR_BIAS, Math.round(patch.fvrBias / 10) * 10))
      : state.profile.fvrBias ?? DEFAULT_FVR_BIAS;
  const bands = computeReadingBands(ieltsToOfficialLexile(nextIelts.baselineIelts), nextBias);
  return {
    ...state,
    profile: {
      ...state.profile,
      estimatedLexile: bands.fvrTargetLexile,
      fvrLexileOffset: bands.effectiveOffset,
      fvrBias: bands.fvrBias,
      dailyReadGoalMin: patch.dailyReadGoalMin ?? state.profile.dailyReadGoalMin,
      dailyListenGoalMin: patch.dailyListenGoalMin ?? state.profile.dailyListenGoalMin,
      ieltsConfig: nextIelts,
      aiPromptConfig:
        patch.aiPromptConfig !== undefined ? patch.aiPromptConfig : state.profile.aiPromptConfig,
      updatedAt: now,
    },
  };
}
