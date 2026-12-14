import { describe, expect, it, vi } from 'vitest'
import {
  aspectRatioClassFromValue,
  buildMaxShotDurationCapOptions,
  buildStage1Payload,
  clampDurationSec,
  diffS2Scenes,
  durationOptions,
  findNavigableShotIndex,
  findNextPlayableShotIndex,
  isAssetChipBound,
  isVersionSelectable,
  normalizeDurationBounds,
  runSaveOperation,
  trySave,
} from '@/components/batch-workflow/stages/_helpers'
import type {
  OriginalScriptArtifact,
  OriginalScriptBeat,
  RewrittenScriptScene,
  VideoGenShotEntry,
} from '@/lib/batch-workflow/types'

const beat = (beatIndex: number, dialogue = '原对白'): OriginalScriptBeat => ({
  beatIndex, sceneHeading: `节拍${beatIndex}`, visualAction: '画面', dialogue,
})

const scene = (sceneIndex: number, sourceBeatId?: string): RewrittenScriptScene => ({
  sceneIndex, sourceBeatId, location: '地点', beat: '推进', visualAction: '画面', dialogue: '台词', durationSec: 5,
})

const shot = (id: string, status: 'ready' | 'queued' | 'processing' | 'failed' | 'pending'): VideoGenShotEntry => ({
  shotId: id, shotIndex: 1, title: id, durationSec: 5, prompt: '提示词', referencedAssetIds: [], selectedTakeIndex: 0,
  takes: [{
    takeIndex: 1, prompt: '提示词', modelKey: 'model', inputMode: 'text', aspectRatio: '16:9',
    resolution: '720p', durationSec: 5, generateAudio: false, status, submittedAt: '2026-01-01',
    videoUrl: status === 'ready' ? `https://example.com/${id}.mp4` : null,
  }],
})

describe('stage view save contract', () => {
  it('keeps dirty and exposes the real rejection message', async () => {
    const callback = vi.fn(async () => { throw new Error('服务器已有更新') })
    expect(await trySave(callback, { draft: true })).toEqual({ ok: false, error: '服务器已有更新' })
    expect(await runSaveOperation(callback)).toEqual({ dirty: true, error: '服务器已有更新' })
  })

  it('clears dirty only after a resolved legacy or Promise callback', async () => {
    expect(await runSaveOperation(() => undefined)).toEqual({ dirty: false, error: null })
    expect(await trySave(() => undefined, null)).toEqual({ ok: true })
  })
})

describe('S1 immutable original text', () => {
  const original: OriginalScriptArtifact = {
    sourceMode: 'pasted_script', title: '原稿', summary: '梗概', estimatedDurationSec: 5,
    characters: [], locations: [], props: [], beats: [beat(1)], fullScriptText: '用户粘贴的原始剧本，必须逐字保留',
  }

  it('writes editedScriptText for beat edits without rebuilding the original', () => {
    const draft = { ...original, beats: [{ ...beat(1, '改后'), timecode: '00:01–00:04', voiceover: '旁白' }] }
    const saved = buildStage1Payload(draft, original)
    expect(saved.fullScriptText).toBe(original.fullScriptText)
    expect(saved.editedScriptText).toContain('00:01–00:04')
    expect(saved.editedScriptText).toContain('对白：改后')
    expect(saved.editedScriptText).toContain('旁白：旁白')
  })

  it('does not mark an untouched draft as edited', () => {
    const saved = buildStage1Payload({ ...original, beats: [...original.beats] }, original)
    expect(saved.editedScriptText).toBeUndefined()
    expect(saved.fullScriptText).toBe(original.fullScriptText)
  })
})

describe('S2 ID-based scene diff', () => {
  it('counts added and removed scenes independently of array positions', () => {
    const scenes = [scene(1, '2'), scene(2, '99'), scene(3)]
    expect(diffS2Scenes(scenes, [beat(1), beat(2), beat(3)])).toEqual({
      added: 1, removed: 2, unaligned: 2, aligned: 1,
    })
  })
})

describe('asset selection and chip matching', () => {
  it('uses asset ratio and only exposes ready/reused versions', () => {
    expect(aspectRatioClassFromValue('9:16')).toBe('is-portrait')
    expect(aspectRatioClassFromValue('16:9')).toBe('is-landscape')
    expect(['ready', 'reused'].every((s) => isVersionSelectable(s as 'ready'))).toBe(true)
    expect(['queued', 'processing', 'pending', 'failed'].some((s) => isVersionSelectable(s as 'failed'))).toBe(false)
  })

  it('uses one ID-or-name predicate for both legacy and current chips', () => {
    expect(isAssetChipBound({ referencedAssetIds: [], referencedAssetNames: ['林晚'] }, { id: 'a1', name: '林晚' })).toBe(true)
    expect(isAssetChipBound({ referencedAssetIds: ['a1'], referencedAssetNames: [] }, { id: 'a1', name: '林晚' })).toBe(true)
    expect(isAssetChipBound({ referencedAssetIds: [], referencedAssetNames: ['别人'] }, { id: 'a1', name: '林晚' })).toBe(false)
  })
})

describe('model duration and playable shot navigation', () => {
  it('prefers current model capabilities over stale artifact bounds', () => {
    const range = normalizeDurationBounds({ min: 4, max: 8 }, { min: 2, max: 30 })
    expect(range).toEqual({ min: 4, max: 8 })
    expect(clampDurationSec(30, range)).toBe(8)
    expect(durationOptions(range, 30)).toEqual([4, 5, 6, 8])
    expect(durationOptions({ min: 4, max: 45 })).toEqual([4, 5, 6, 8, 10, 12, 15, 20, 30, 35, 40, 45])
    expect(buildMaxShotDurationCapOptions({ min: 4, max: 45 })).toEqual([10, 15, 20, 30, 40, 45])
  })

  it('skips unavailable shots and disables out-of-range manual navigation', () => {
    const shots = [shot('ready', 'ready'), shot('queued', 'queued'), shot('failed', 'failed'), shot('last', 'ready')]
    const url = (take: VideoGenShotEntry['takes'][number] | null) => take?.videoUrl || null
    expect(findNextPlayableShotIndex(shots, 0, url)).toBe(3)
    expect(findNavigableShotIndex(shots, 0, 1, url)).toBe(3)
    expect(findNavigableShotIndex(shots, 3, 1, url)).toBe(-1)
    expect(findNavigableShotIndex(shots, 0, -1, url)).toBe(-1)
  })
})

import {
  adaptStoryboardArtifactToCapabilities,
  analyzeStoryboardModelCompatibility,
  attachBatchVideoStageParams,
  buildShotDurationOptionsForCapabilities,
  buildSwitchedVideoModelPatch,
  computeShotModelMismatchSummary,
  mergeVideoShotOverrides,
  resolveVideoDisplayName,
} from '@/components/batch-workflow/stages/video-model-helpers'
import { DEFAULT_WORKFLOW_MODEL_CONFIG, type StoryboardArtifact } from '@/lib/batch-workflow/types'

describe('video model switching stage helpers', () => {
  it('resolves friendly compact video model names and builds normalized switch patches', () => {
    const models = [
      {
        modelKey: 'nori::wan3.0',
        name: 'OpenLux · Wan 3.0',
        available: true,
        firstLastFrame: true,
        supportGenerateAudio: true,
        options: { aspectRatio: ['9:16', '16:9'], resolution: ['480p', '720p', '1080p'], duration: [4, 5, 8, 10, 15] },
      },
      {
        modelKey: 'kuaizi::kling-2.6',
        name: 'Kuaizi · 可灵 2.6',
        available: true,
        firstLastFrame: false,
        supportGenerateAudio: false,
        supportsFirstFrame: true,
        options: { aspectRatio: ['16:9', '1:1'], resolution: ['720p', '1080p'], duration: [5, 10] },
      },
      {
        modelKey: 'bopbop::unconfigured',
        name: '未配置模型',
        available: false,
        configured: false,
      },
    ]

    expect(resolveVideoDisplayName('nori::wan3.0', models)).toBe('Wan 3.0')
    expect(resolveVideoDisplayName('topenrouter::doubao-seedance-2-5', models)).toBe('Seedance 2.5')

    // Unavailable target model must return null
    expect(buildSwitchedVideoModelPatch('bopbop::unconfigured', DEFAULT_WORKFLOW_MODEL_CONFIG, models)).toBeNull()

    const patch = buildSwitchedVideoModelPatch('kuaizi::kling-2.6', {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '9:16',
      videoResolution: '480p',
      videoDurationSeconds: 8,
      videoInputMode: 'firstlastframe',
      videoGenerateAudio: true,
    }, models)

    expect(patch).toEqual({
      videoModelKey: 'kuaizi::kling-2.6',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 10,
      videoInputMode: 'image',
      videoGenerateAudio: false,
    })

    // Switching back from non-audio (videoGenerateAudio: false) to audio-capable model MUST reset videoGenerateAudio: true!
    const backToAudioPatch = buildSwitchedVideoModelPatch('nori::wan3.0', {
      ...DEFAULT_WORKFLOW_MODEL_CONFIG,
      videoModelKey: 'kuaizi::kling-2.6',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 10,
      videoInputMode: 'image',
      videoGenerateAudio: false,
    }, models)
    expect(backToAudioPatch).toEqual({
      videoModelKey: 'nori::wan3.0',
      videoAspectRatio: '16:9',
      videoResolution: '720p',
      videoDurationSeconds: 10,
      videoInputMode: 'image',
      videoGenerateAudio: true,
    })
  })

  it('summarizes mixed/stale shots and adapts incompatible storyboard shots cleanly', () => {
    const shots = [
      shot('s1', 'ready'),
      { ...shot('s2', 'ready'), takes: [{ ...shot('s2', 'ready').takes[0], modelKey: 'new-model' }] },
      shot('s3', 'queued'),
    ]
    expect(computeShotModelMismatchSummary(shots, 'new-model')).toEqual({
      staleShotIds: ['s1'],
      matchingReadyCount: 1,
      totalReadyCount: 2,
      isMixed: true,
    })

    expect(buildShotDurationOptionsForCapabilities({ min: 4, max: 15 }, 8, [5, 10])).toEqual([5, 8, 10])

    const sb: StoryboardArtifact = {
      aspectRatio: '9:16',
      totalDurationSec: 20,
      pacingStyle: '标准',
      videoModelKey: 'old-model',
      supportsFirstLastFrame: true,
      allowedDurationRange: { min: 4, max: 15 },
      shots: [
        {
          shotId: 'sb1', shotIndex: 1, sceneIndex: 1, title: 'S1', durationSec: 12,
          shotType: '中景', cameraMovement: '固定', visualDescription: 'v', videoPrompt: 'p',
          referencedAssetIds: [], referencedAssetNames: [], inputMode: 'firstlastframe', negativeConstraints: '',
        },
        {
          shotId: 'sb2', shotIndex: 2, sceneIndex: 1, title: 'S2', durationSec: 8,
          shotType: '特写', cameraMovement: '推', visualDescription: 'v2', videoPrompt: 'p2',
          referencedAssetIds: [], referencedAssetNames: [], inputMode: 'image', negativeConstraints: '',
        },
      ],
    }

    const compat = analyzeStoryboardModelCompatibility(sb.shots, { min: 5, max: 10 }, {
      supportsFirstFrame: false,
      supportsFirstLastFrame: false,
      durationOptions: [5, 10],
    })
    expect(compat).toEqual({
      incompatibleDurationCount: 2,
      incompatibleInputModeCount: 2,
      totalIncompatibleShotCount: 2,
    })

    const adapted = adaptStoryboardArtifactToCapabilities(
      sb,
      { videoModelKey: 't2v-model', videoAspectRatio: '16:9' },
      { min: 5, max: 10 },
      { supportsFirstFrame: false, supportsFirstLastFrame: false, durationOptions: [5, 10] },
    )
    expect(adapted.aspectRatio).toBe('16:9')
    expect(adapted.videoModelKey).toBe('t2v-model')
    expect(adapted.supportsFirstLastFrame).toBe(false)
    expect(adapted.totalDurationSec).toBe(20)
    expect(adapted.shots.map((s) => ({ durationSec: s.durationSec, inputMode: s.inputMode }))).toEqual([
      { durationSec: 10, inputMode: 'text' },
      { durationSec: 10, inputMode: 'text' },
    ])

    const mergedOverrides = mergeVideoShotOverrides(
      { s1: { durationSeconds: 6, prompt: '新词', inputMode: 'image' }, s2: { durationSeconds: 5 } },
      { s1: { videoModelKey: 'kuaizi::kling-v2' } },
      ['s1'],
    )
    expect(mergedOverrides).toEqual({
      s1: { durationSeconds: 6, prompt: '新词', inputMode: 'image', videoModelKey: 'kuaizi::kling-v2' },
    })

    expect(attachBatchVideoStageParams(
      { action: 'generate', forceRerun: true },
      { stageParamsOverride: { videoModelKey: 'topenrouter::doubao-seedance-2-5', resolution: '720p' } },
    )).toEqual({
      action: 'generate',
      forceRerun: true,
      stageParamsOverride: { videoModelKey: 'topenrouter::doubao-seedance-2-5', resolution: '720p' },
    })
  })
})
