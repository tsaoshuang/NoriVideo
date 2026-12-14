import type {
  StoryboardArtifact,
  StoryboardShotItem,
  VideoGenShotEntry,
  VideoGenShotOverride,
  VideoGenStageParams,
  VideoInputMode,
  WorkflowModelConfig,
} from '@/lib/batch-workflow/types'
import {
  normalizeVideoDraftForModel,
  type VideoModelCapabilities,
} from '../model-config-normalize'
import {
  compactControlModelLabel,
  resolveVideoModelMeta,
  type ResolvedVideoCapabilities,
  type VideoCapabilityModel,
} from '../workflow-client-utils'
import { clampDurationSec, durationOptions } from './_helpers'

export interface NamedVideoModelLike extends VideoCapabilityModel {
  name?: string | null
  label?: string | null
  available?: boolean
  configured?: boolean
  unavailableReason?: string | null
  healthMessage?: string | null
  raw?: (NonNullable<VideoCapabilityModel['raw']> & {
    name?: string | null
    label?: string | null
    available?: boolean
    configured?: boolean
    unavailableReason?: string | null
    healthMessage?: string | null
  }) | null
}

export const VIDEO_INPUT_MODE_OPTIONS: ReadonlyArray<{
  value: VideoInputMode
  label: string
  hint: string
}> = [
  { value: 'text', label: '全能参考', hint: '自动挂载所有 @引用资产参考图与角色音色' },
  { value: 'image', label: '图生视频', hint: '以主参考图作为首帧生成动态镜头' },
  { value: 'firstlastframe', label: '首尾帧', hint: '以首尾参考图平滑过渡（需视频模型支持）' },
]

export function formatVideoInputModeLabel(mode?: VideoInputMode | null): string {
  if (mode === 'firstlastframe') return '首尾帧'
  if (mode === 'image') return '图生视频'
  return '全能参考'
}

export function isVideoModelOptionAvailable(model?: NamedVideoModelLike | null): boolean {
  if (!model) return false
  return model.available !== false && model.raw?.available !== false
}

export function isVideoModelOptionConfigured(model?: NamedVideoModelLike | null): boolean {
  if (!model) return false
  return model.configured !== false && model.raw?.configured !== false
}

export const OPAQUE_TEAM_ALIAS_KEY_RE = /^(?:team::)?m_[a-z0-9_-]{4,}$/i
export const OPAQUE_TEAM_ALIAS_FALLBACK_LABEL = '团队自定义模型'

export function isOpaqueTeamAliasModelKey(modelKey: string | null | undefined): boolean {
  return OPAQUE_TEAM_ALIAS_KEY_RE.test((modelKey || '').trim())
}

export function resolveVideoDisplayName(
  modelKey: string | null | undefined,
  videoModels?: readonly NamedVideoModelLike[] | null,
  modelDisplayNames?: Readonly<Record<string, string>> | null,
): string {
  const key = (modelKey || '').trim()
  if (!key) return '未设置模型'
  const hit = videoModels?.find(
    (model) => model.modelKey === key || model.value === key || model.runtimeModelKey === key,
  )
  const rawLabel = (
    hit?.label
    || hit?.name
    || hit?.raw?.label
    || hit?.raw?.name
    || ''
  ).trim()
  if (rawLabel && !isOpaqueTeamAliasModelKey(rawLabel)) return compactControlModelLabel(rawLabel) || rawLabel
  const mappedLabel = modelDisplayNames?.[key]?.trim()
  if (mappedLabel) return compactControlModelLabel(mappedLabel) || mappedLabel
  if (isOpaqueTeamAliasModelKey(key)) return OPAQUE_TEAM_ALIAS_FALLBACK_LABEL
  const slug = key.includes('::') ? key.split('::').pop() || key : key
  return compactControlModelLabel(slug) || slug
}

export function toVideoNormalizationCaps(caps: ResolvedVideoCapabilities): VideoModelCapabilities {
  return {
    resolutionOptions: caps.resolutionOptions,
    aspectRatioOptions: caps.aspectRatioOptions,
    durationOptions: caps.durationOptions,
    minDurationSec: caps.minDurationSec,
    maxDurationSec: caps.maxDurationSec,
    firstLastFrame: caps.supportsFirstLastFrame,
    firstFrame: caps.supportsFirstFrame,
    supportsFirstFrame: caps.supportsFirstFrame,
    supportGenerateAudio: caps.supportGenerateAudio,
  }
}

export function buildSwitchedVideoModelPatch(
  nextModelKey: string,
  currentConfig: WorkflowModelConfig,
  videoModels: readonly NamedVideoModelLike[],
): Partial<WorkflowModelConfig> | null {
  const trimmed = nextModelKey.trim()
  if (!trimmed || trimmed === currentConfig.videoModelKey) return null
  const targetModel = videoModels.find(
    (model) => model.modelKey === trimmed || model.value === trimmed,
  ) ?? null
  if (targetModel && !isVideoModelOptionAvailable(targetModel)) return null
  const meta = resolveVideoModelMeta(targetModel, trimmed)
  const normalized = normalizeVideoDraftForModel(currentConfig, toVideoNormalizationCaps(meta))
  return {
    videoModelKey: trimmed,
    ...normalized,
    videoGenerateAudio: meta.supportGenerateAudio ? true : false,
  }
}

export function isDiscreteDurationOptions(options?: readonly number[] | null): boolean {
  if (!options || options.length === 0) return false
  if (options.length === 1) return true
  for (let i = 1; i < options.length; i += 1) {
    if (options[i] - options[i - 1] !== 1) return true
  }
  return false
}

export function clampShotDurationForCapabilities(
  sec: number,
  bounds: { min: number; max: number },
  modelDurationOptions?: readonly number[] | null,
): number {
  const bounded = clampDurationSec(Math.round(Number.isFinite(sec) ? sec : bounds.min), bounds)
  if (!modelDurationOptions || modelDurationOptions.length === 0) return bounded
  const valid = modelDurationOptions
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b)
  if (valid.length === 0) return bounded
  const inBounds = valid.filter((value) => value >= bounds.min && value <= bounds.max)
  const pool = inBounds.length > 0 ? inBounds : valid
  if (pool.includes(bounded)) return bounded
  return pool.reduce((best, candidate) => (
    Math.abs(candidate - bounded) < Math.abs(best - bounded) ? candidate : best
  ), pool[0])
}

export function buildShotDurationOptionsForCapabilities(
  bounds: { min: number; max: number },
  currentSec?: number,
  modelDurationOptions?: readonly number[] | null,
): number[] {
  if (modelDurationOptions && isDiscreteDurationOptions(modelDurationOptions)) {
    const valid = modelDurationOptions
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((a, b) => a - b)
    const inBounds = valid.filter((value) => value >= bounds.min && value <= bounds.max)
    const pool = inBounds.length > 0 ? inBounds : valid
    const extra = typeof currentSec === 'number' && Number.isFinite(currentSec) && currentSec > 0
      ? [currentSec]
      : []
    return Array.from(new Set([...pool, ...extra])).sort((a, b) => a - b)
  }
  return durationOptions(bounds, currentSec)
}

export function normalizeStoryboardInputMode(
  mode: VideoInputMode | null | undefined,
  caps: { supportsFirstFrame: boolean; supportsFirstLastFrame: boolean },
): VideoInputMode {
  const current: VideoInputMode = mode || 'text'
  if (!caps.supportsFirstFrame && (current === 'image' || current === 'firstlastframe')) {
    return 'text'
  }
  if (!caps.supportsFirstLastFrame && current === 'firstlastframe') {
    return 'text'
  }
  return current
}

export function analyzeStoryboardModelCompatibility(
  shots: readonly StoryboardShotItem[],
  modelBounds: { min: number; max: number },
  caps: {
    supportsFirstFrame: boolean
    supportsFirstLastFrame: boolean
    durationOptions?: readonly number[]
  },
): {
  incompatibleDurationCount: number
  incompatibleInputModeCount: number
  totalIncompatibleShotCount: number
} {
  let incompatibleDurationCount = 0
  let incompatibleInputModeCount = 0
  let totalIncompatibleShotCount = 0
  for (const shot of shots) {
    const clampedDur = clampShotDurationForCapabilities(shot.durationSec, modelBounds, caps.durationOptions)
    const durMismatch = clampedDur !== shot.durationSec
    const safeMode = normalizeStoryboardInputMode(shot.inputMode, caps)
    const modeMismatch = safeMode !== shot.inputMode
    if (durMismatch) incompatibleDurationCount += 1
    if (modeMismatch) incompatibleInputModeCount += 1
    if (durMismatch || modeMismatch) totalIncompatibleShotCount += 1
  }
  return {
    incompatibleDurationCount,
    incompatibleInputModeCount,
    totalIncompatibleShotCount,
  }
}

export function adaptStoryboardArtifactToCapabilities(
  artifact: StoryboardArtifact,
  modelConfig: Pick<WorkflowModelConfig, 'videoModelKey' | 'videoAspectRatio'>,
  modelBounds: { min: number; max: number },
  caps: {
    supportsFirstFrame: boolean
    supportsFirstLastFrame: boolean
    durationOptions?: readonly number[]
  },
): StoryboardArtifact {
  const nextShots = artifact.shots.map((shot, idx) => ({
    ...shot,
    shotIndex: idx + 1,
    durationSec: clampShotDurationForCapabilities(shot.durationSec, modelBounds, caps.durationOptions),
    inputMode: normalizeStoryboardInputMode(shot.inputMode, caps),
  }))
  const totalDurationSec = nextShots.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0)
  return {
    ...artifact,
    aspectRatio: modelConfig.videoAspectRatio || artifact.aspectRatio,
    videoModelKey: modelConfig.videoModelKey || artifact.videoModelKey,
    supportsFirstLastFrame: caps.supportsFirstLastFrame,
    allowedDurationRange: modelBounds,
    shots: nextShots,
    totalDurationSec,
  }
}

export interface ShotModelMismatchSummary {
  staleShotIds: string[]
  matchingReadyCount: number
  totalReadyCount: number
  isMixed: boolean
}

export function computeShotModelMismatchSummary(
  shots: readonly VideoGenShotEntry[],
  liveModelKey: string | null | undefined,
  activeSubmittingShotIds?: ReadonlySet<string>,
): ShotModelMismatchSummary {
  const targetKey = (liveModelKey || '').trim()
  if (!targetKey) {
    return { staleShotIds: [], matchingReadyCount: 0, totalReadyCount: 0, isMixed: false }
  }
  const staleShotIds: string[] = []
  let matchingReadyCount = 0
  let totalReadyCount = 0

  for (const shot of shots) {
    const takes = Array.isArray(shot.takes) ? shot.takes : []
    const hasActive = takes.some((t) => t.status === 'queued' || t.status === 'processing')
      || Boolean(activeSubmittingShotIds?.has(shot.shotId))
    const selected = shot.selectedTakeIndex >= 0 && shot.selectedTakeIndex < takes.length
      ? takes[shot.selectedTakeIndex]
      : null
    const readyTake = selected?.status === 'ready'
      ? selected
      : [...takes].reverse().find((t) => t.status === 'ready') ?? null
    if (!readyTake) continue
    totalReadyCount += 1
    const takeKey = (readyTake.modelKey || '').trim()
    if (!takeKey) continue
    if (takeKey === targetKey) {
      matchingReadyCount += 1
    } else if (!hasActive) {
      staleShotIds.push(shot.shotId)
    }
  }

  return {
    staleShotIds,
    matchingReadyCount,
    totalReadyCount,
    isMixed: staleShotIds.length > 0 && staleShotIds.length < shots.length,
  }
}

export function mergeVideoShotOverrides(
  derivedOverrides: Record<string, VideoGenShotOverride> | undefined,
  explicitOverrides: Record<string, VideoGenShotOverride> | undefined,
  targetShotIds: readonly string[],
): Record<string, VideoGenShotOverride> | undefined {
  if (!derivedOverrides && !explicitOverrides) return undefined
  const targetSet = targetShotIds.length > 0 ? new Set(targetShotIds) : null
  const merged: Record<string, VideoGenShotOverride> = {}
  const keys = new Set([
    ...Object.keys(derivedOverrides || {}),
    ...Object.keys(explicitOverrides || {}),
  ])
  for (const shotId of keys) {
    if (targetSet && !targetSet.has(shotId)) continue
    merged[shotId] = {
      ...(derivedOverrides?.[shotId] || {}),
      ...(explicitOverrides?.[shotId] || {}),
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

export function attachBatchVideoStageParams<T extends Record<string, unknown>>(
  baseBody: T,
  opts?: {
    stageParamsOverride?: VideoGenStageParams | null
    shotOverrides?: Record<string, VideoGenShotOverride>
    isTargetedShots?: boolean
  },
): T & {
  stageParamsOverride?: VideoGenStageParams | null
  shotOverrides?: Record<string, VideoGenShotOverride>
} {
  return {
    ...baseBody,
    ...(opts?.stageParamsOverride !== undefined ? { stageParamsOverride: opts.stageParamsOverride } : {}),
    ...(!opts?.isTargetedShots && opts?.shotOverrides ? { shotOverrides: opts.shotOverrides } : {}),
  }
}
