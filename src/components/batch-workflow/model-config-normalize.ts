import {
  IMAGE_ASPECT_RATIO_VALUES,
  type ImageAspectRatio,
  type ImageQualityLevel,
  type VideoAspectRatio,
  type VideoInputMode,
} from '@/lib/batch-workflow/types'
import {
  canvasImageAspectRatioOptions,
  supportsAdaptiveAspectRatioForVideoModel,
  type CanvasImageAspectRatio,
} from '@/lib/canvas/generator-options'

export interface AspectRatioModelOptionLike {
  modelKey?: string | null
  value?: string | null
  runtimeModelKey?: string | null
  supportsAdaptiveAspectRatio?: boolean
  options?: Record<string, unknown> | null
  capabilities?: {
    image?: Record<string, unknown> | null
    video?: Record<string, unknown> | null
    [key: string]: unknown
  } | null
  raw?: {
    modelKey?: string | null
    runtimeModelKey?: string | null
    supportsAdaptiveAspectRatio?: boolean
    options?: Record<string, unknown> | null
    capabilities?: {
      image?: Record<string, unknown> | null
      video?: Record<string, unknown> | null
      [key: string]: unknown
    } | null
  } | null
}

const BASE_VIDEO_ASPECT_RATIOS: readonly string[] = ['9:16', '16:9', '3:4', '4:3', '1:1', '21:9']

export const WORKFLOW_IMAGE_RATIO_LABELS: Readonly<Record<string, string>> = {
  '16:9': '横屏 16:9（默认）',
  '9:16': '竖屏 9:16',
  '3:4': '竖版 3:4',
  '4:3': '横版 4:3',
  '1:1': '方形 1:1',
  '21:9': '超宽 21:9',
  '3:2': '横版 3:2',
  '2:3': '竖版 2:3',
}

export const WORKFLOW_VIDEO_RATIO_LABELS: Readonly<Record<string, string>> = {
  '9:16': '竖屏 9:16（推荐）',
  '16:9': '横屏 16:9',
  '3:4': '竖版 3:4',
  '4:3': '横版 4:3',
  '1:1': '方形 1:1',
  '21:9': '超宽 21:9',
  adaptive: '自适应',
}

export function readModelStringOptions(
  options: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): string[] {
  if (!options) return []
  for (const key of keys) {
    const raw = options[key]
    if (Array.isArray(raw) && raw.length > 0) {
      return Array.from(new Set(raw.map((entry) => String(entry).trim()).filter(Boolean)))
    }
  }
  return []
}

export function readModelNumericOptions(
  options: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): number[] {
  if (!options) return []
  for (const key of keys) {
    const raw = options[key]
    if (Array.isArray(raw) && raw.length > 0) {
      const nums = Array.from(
        new Set(raw.map((entry) => Number(entry)).filter((n) => Number.isFinite(n) && n > 0)),
      ).sort((a, b) => a - b)
      if (nums.length > 0) return nums
    }
  }
  return []
}

function getEffectiveModelKey(model?: AspectRatioModelOptionLike | null): string {
  return (model?.raw?.runtimeModelKey || model?.runtimeModelKey || model?.raw?.modelKey || model?.modelKey || model?.value || '').trim()
}

function getModelOptions(
  model?: AspectRatioModelOptionLike | null,
  namespace: 'image' | 'video' = 'video',
): Record<string, unknown> | null {
  return model?.raw?.options
    ?? model?.options
    ?? model?.raw?.capabilities?.[namespace]
    ?? model?.capabilities?.[namespace]
    ?? null
}

/**
 * Resolves supported concrete image aspect ratios for an image model, keeping
 * `'16:9'` first/default whenever the model supports it.
 */
export function resolveImageAspectRatioOptions(
  model?: AspectRatioModelOptionLike | null,
): CanvasImageAspectRatio[] {
  const effectiveModelKey = getEffectiveModelKey(model)
  const explicit = readModelStringOptions(getModelOptions(model, 'image'), ['aspectRatioOptions', 'aspectRatio'])
  const rawOptions = Array.from(
    canvasImageAspectRatioOptions(
      effectiveModelKey || undefined,
      explicit.length > 0 ? explicit : undefined,
    ),
  )
  const ordered = rawOptions.includes('16:9')
    ? (['16:9', ...rawOptions.filter((ratio) => ratio !== '16:9')] as CanvasImageAspectRatio[])
    : rawOptions
  return ordered.length > 0 ? ordered : ([...IMAGE_ASPECT_RATIO_VALUES] as CanvasImageAspectRatio[])
}

export function supportsAdaptiveVideoAspectRatio(model?: AspectRatioModelOptionLike | null): boolean {
  if (!model) return false
  const explicitFlag = typeof model.raw?.supportsAdaptiveAspectRatio === 'boolean'
    ? model.raw.supportsAdaptiveAspectRatio
    : typeof model.supportsAdaptiveAspectRatio === 'boolean'
      ? model.supportsAdaptiveAspectRatio
      : undefined
  if (typeof explicitFlag === 'boolean') return explicitFlag
  const fromModel = readModelStringOptions(getModelOptions(model, 'video'), ['aspectRatioOptions', 'aspectRatio'])
  if (fromModel.length > 0) {
    return fromModel.some((item) => {
      const normalized = item.toLowerCase()
      return normalized === 'adaptive' || normalized === 'auto'
    })
  }
  return supportsAdaptiveAspectRatioForVideoModel(getEffectiveModelKey(model))
}

/**
 * Resolves supported video aspect ratios for a video model, excluding `'adaptive'`
 * unless supported and keeping `'9:16'` first/default whenever supported.
 */
export function resolveVideoAspectRatioOptions(
  model?: AspectRatioModelOptionLike | null,
): VideoAspectRatio[] {
  const fromModel = readModelStringOptions(getModelOptions(model, 'video'), ['aspectRatioOptions', 'aspectRatio'])
  const allowAdaptive = supportsAdaptiveVideoAspectRatio(model)
  const base = (fromModel.length > 0 ? fromModel : [...BASE_VIDEO_ASPECT_RATIOS])
    .filter((item) => allowAdaptive || item !== 'adaptive')
  if (allowAdaptive && !base.includes('adaptive')) {
    base.push('adaptive')
  }
  const ordered = base.includes('9:16')
    ? ['9:16', ...base.filter((ratio) => ratio !== '9:16')]
    : base
  return (ordered.length > 0 ? ordered : BASE_VIDEO_ASPECT_RATIOS) as VideoAspectRatio[]
}

export function normalizeImageAspectRatioForOptions(
  value: unknown,
  supportedOptions: readonly string[],
  options?: { allowAuto?: boolean; fallback?: ImageAspectRatio },
): ImageAspectRatio {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (options?.allowAuto && (raw === 'auto' || raw === 'adaptive')) {
    return 'auto'
  }
  if (raw && supportedOptions.includes(raw)) {
    return raw as ImageAspectRatio
  }
  if (supportedOptions.includes('16:9')) {
    return '16:9'
  }
  if (supportedOptions.length > 0) {
    return supportedOptions[0] as ImageAspectRatio
  }
  return options?.fallback || '16:9'
}

export function normalizeVideoAspectRatioForOptions(
  value: unknown,
  supportedOptions: readonly string[],
  fallback: VideoAspectRatio = '9:16',
): VideoAspectRatio {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw && supportedOptions.includes(raw)) {
    return raw as VideoAspectRatio
  }
  if (supportedOptions.includes('9:16')) {
    return '9:16'
  }
  if (supportedOptions.length > 0) {
    return supportedOptions[0] as VideoAspectRatio
  }
  return fallback
}

/**
 * Matches a video resolution case-insensitively against supported options,
 * falling back to 480p -> 720p -> first supported option.
 */
export function normalizeVideoResolutionForOptions(
  value: unknown,
  supportedOptions: readonly string[],
  fallback = '480p',
): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (supportedOptions.length === 0) {
    return raw || fallback
  }
  const matched = raw
    ? supportedOptions.find((option) => option.toLowerCase() === raw.toLowerCase())
    : undefined
  if (matched) return matched
  const preferred480 = supportedOptions.find((option) => option.toLowerCase() === '480p')
  if (preferred480) return preferred480
  const preferred720 = supportedOptions.find((option) => option.toLowerCase() === '720p')
  if (preferred720) return preferred720
  return supportedOptions[0] || fallback
}

export interface ImageDraftSlice {
  imageAspectRatio: ImageAspectRatio
  imageResolution: string
  imageQuality: ImageQualityLevel
}

export interface ImageModelCapabilities {
  aspectRatioOptions: readonly string[]
  resolutionOptions: readonly string[]
  qualityOptions: readonly ImageQualityLevel[]
}

export function normalizeImageDraftForModel(
  prev: ImageDraftSlice,
  caps: ImageModelCapabilities,
  options?: { allowAuto?: boolean },
): ImageDraftSlice {
  const { aspectRatioOptions, resolutionOptions, qualityOptions } = caps
  const imageAspectRatio = normalizeImageAspectRatioForOptions(
    prev.imageAspectRatio,
    aspectRatioOptions,
    { allowAuto: options?.allowAuto ?? true },
  )
  const matchedResolution = resolutionOptions.find(
    (option) => option.toLowerCase() === prev.imageResolution.toLowerCase(),
  )
  const imageResolution = resolutionOptions.length > 0
    ? (matchedResolution || (resolutionOptions.includes('2K') ? '2K' : resolutionOptions[0]))
    : prev.imageResolution
  const imageQuality = qualityOptions.length === 0 || qualityOptions.includes(prev.imageQuality)
    ? prev.imageQuality
    : qualityOptions[0]
  return {
    imageAspectRatio,
    imageResolution,
    imageQuality,
  }
}

export interface VideoDraftSlice {
  videoAspectRatio: VideoAspectRatio
  videoResolution: string
  videoDurationSeconds: number
  videoInputMode: VideoInputMode
  videoGenerateAudio: boolean
}

export interface VideoModelCapabilities {
  resolutionOptions: string[]
  aspectRatioOptions: string[]
  durationOptions: number[]
  minDurationSec?: number
  maxDurationSec?: number
  firstLastFrame: boolean
  firstFrame?: boolean
  supportsFirstFrame?: boolean
  supportGenerateAudio: boolean
}

function normalizeVideoDurationForCapabilities(
  desiredDuration: number,
  caps: Pick<VideoModelCapabilities, 'durationOptions' | 'minDurationSec' | 'maxDurationSec'>,
): number {
  const sortedDurations = caps.durationOptions
    .filter((d) => Number.isFinite(d) && d > 0)
    .slice()
    .sort((a, b) => a - b)
  const hasMinBound = typeof caps.minDurationSec === 'number' && Number.isFinite(caps.minDurationSec) && caps.minDurationSec > 0
  const hasMaxBound = typeof caps.maxDurationSec === 'number' && Number.isFinite(caps.maxDurationSec) && caps.maxDurationSec > 0
  const rawDesired = Number.isFinite(desiredDuration) && desiredDuration > 0
    ? desiredDuration
    : (sortedDurations[0] ?? (hasMinBound ? Math.max(4, caps.minDurationSec!) : 5))

  if (sortedDurations.length > 0) {
    const discreteMin = sortedDurations[0]
    const discreteMax = sortedDurations[sortedDurations.length - 1]
    const effectiveMin = hasMinBound ? Math.min(discreteMin, caps.minDurationSec!) : discreteMin
    const effectiveMax = hasMaxBound ? Math.max(discreteMax, caps.maxDurationSec!) : discreteMax
    const hasExtendedRange = (hasMinBound && caps.minDurationSec! < discreteMin)
      || (hasMaxBound && caps.maxDurationSec! > discreteMax)

    if (hasExtendedRange && (rawDesired > discreteMax || rawDesired < discreteMin)) {
      return Math.max(effectiveMin, Math.min(effectiveMax, rawDesired))
    }
    return sortedDurations.reduce((best, candidate) => (
      Math.abs(candidate - rawDesired) < Math.abs(best - rawDesired) ? candidate : best
    ), sortedDurations[0])
  }

  const minSec = hasMinBound ? caps.minDurationSec! : 4
  const maxSec = hasMaxBound ? Math.max(minSec, caps.maxDurationSec!) : Math.max(minSec, 15)
  return Math.max(minSec, Math.min(maxSec, rawDesired))
}

export function normalizeVideoDraftForModel(
  prev: VideoDraftSlice,
  caps: VideoModelCapabilities,
  options?: { resetAudioToDefault?: boolean },
): VideoDraftSlice {
  const { resolutionOptions, aspectRatioOptions } = caps
  const videoResolution = normalizeVideoResolutionForOptions(prev.videoResolution, resolutionOptions)
  const videoAspectRatio = aspectRatioOptions.length > 0
    ? normalizeVideoAspectRatioForOptions(prev.videoAspectRatio, aspectRatioOptions)
    : prev.videoAspectRatio
  const videoDurationSeconds = normalizeVideoDurationForCapabilities(prev.videoDurationSeconds, caps)
  const supportsFirstFrame = caps.firstFrame !== false && caps.supportsFirstFrame !== false
  let videoInputMode: VideoInputMode = prev.videoInputMode
  if (!supportsFirstFrame && (videoInputMode === 'firstlastframe' || videoInputMode === 'image')) {
    videoInputMode = 'text'
  } else if (!caps.firstLastFrame && videoInputMode === 'firstlastframe') {
    videoInputMode = 'image'
  }
  const videoGenerateAudio = caps.supportGenerateAudio
    ? (options?.resetAudioToDefault === true ? true : prev.videoGenerateAudio)
    : false
  return {
    videoAspectRatio,
    videoResolution,
    videoDurationSeconds,
    videoInputMode,
    videoGenerateAudio,
  }
}
