import { describe, expect, it } from 'vitest'
import {
  resolveStageLlmModelPriority,
  resolveStageVideoModelPriority,
} from '@/lib/batch-workflow/executor'
import { BUILTIN_WORKFLOW_SKILLS } from '@/lib/batch-workflow/builtin-presets'
import { compactControlModelLabel } from '@/components/batch-workflow/workflow-client-utils'

describe('Stage 5 video & LLM model priority (user selection > platform default > skill fallback)', () => {
  it('honors user selected videoModelKey (nori::wan3.0) over skill fallback modelPreferences.videoModelKey', () => {
    const resolved = resolveStageVideoModelPriority({
      stageModelKey: undefined,
      userSelectedVideoModelKey: 'nori::wan3.0',
      platformDefaultVideoModelKey: 'nori::norivideo2.5',
      skillVideoModelKey: 'nori::norivideo2.5',
    })
    expect(resolved.requestedModelKey).toBe('nori::wan3.0')
    expect(resolved.explicitRequested).toBe(false)
  })

  it('prefers explicit stage override > user selection > platform default > skill fallback', () => {
    expect(resolveStageVideoModelPriority({
      stageModelKey: 'nori::wan3.0-prime',
      userSelectedVideoModelKey: 'nori::wan3.0',
      platformDefaultVideoModelKey: 'nori::norivideo2.5',
      skillVideoModelKey: 'nori::seedance2.0',
    })).toEqual({ requestedModelKey: 'nori::wan3.0-prime', explicitRequested: true })

    expect(resolveStageVideoModelPriority({
      stageModelKey: '',
      userSelectedVideoModelKey: '',
      platformDefaultVideoModelKey: 'nori::wan3.0',
      skillVideoModelKey: 'nori::norivideo2.5',
    })).toEqual({ requestedModelKey: 'nori::wan3.0', explicitRequested: false })

    expect(resolveStageVideoModelPriority({
      stageModelKey: '',
      userSelectedVideoModelKey: '',
      platformDefaultVideoModelKey: '',
      skillVideoModelKey: 'nori::seedance2.0',
    })).toEqual({ requestedModelKey: 'nori::seedance2.0', explicitRequested: false })
  })

  it('applies the same priority order to LLM stages so skill defaults never hijack user textModelKey', () => {
    expect(resolveStageLlmModelPriority({
      stageModelOverride: undefined,
      userSelectedTextModelKey: 'nori::nori-deepseek',
      platformDefaultLlmModelKey: 'nori::nori-gpt',
      skillLlmModelKey: 'nori::nori-gpt',
    })).toEqual({ requestedModelKey: 'nori::nori-deepseek', explicitRequested: false })

    expect(resolveStageLlmModelPriority({
      stageModelOverride: 'nori::nori-gpt-max',
      userSelectedTextModelKey: 'nori::nori-deepseek',
      platformDefaultLlmModelKey: 'nori::nori-gpt',
      skillLlmModelKey: 'nori::nori-gpt',
    })).toEqual({ requestedModelKey: 'nori::nori-gpt-max', explicitRequested: true })
  })

  it('removes redundant builtin Stage 5 video_gen skills completely (S4 prompts drive S5 directly)', () => {
    const videoSkills = BUILTIN_WORKFLOW_SKILLS.filter((skill) => skill.stage === 'video_gen')
    expect(videoSkills).toEqual([])
  })

  it('preserves admin-customized display names in compactControlModelLabel', () => {
    expect(compactControlModelLabel('蓝喵电影 2.5')).toBe('蓝喵电影 2.5')
    expect(compactControlModelLabel('万相 3.0 Pro')).toBe('万相 3.0 Pro')
    expect(compactControlModelLabel('可灵 V3 旗舰')).toBe('可灵 V3 旗舰')
    // Technical provider slugs still compact cleanly
    expect(compactControlModelLabel('TopenRouter · wan3.0-video')).toBe('Wan 3.0')
    expect(compactControlModelLabel('TopenRouter · doubao-seedance-2-5-260628')).toBe('Seedance 2.5')
  })
})
