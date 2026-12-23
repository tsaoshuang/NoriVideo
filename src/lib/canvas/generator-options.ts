import { huimengiRatios } from '@/lib/providers/huimengi/image-ratios'
import { checkImagePreset, OPENLUX_IMAGE_SIZES } from '@/lib/providers/openlux/image-sizes'

export const CANVAS_IMAGE_ASPECT_RATIOS = [
  '16:9',
  '9:16',
  '21:9',
  '4:3',
  '3:4',
  '1:1',
] as const

export const CANVAS_IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const
export const CANVAS_IMAGE_QUALITIES = ['low', 'medium', 'high'] as const
export const CANVAS_PANORAMA_ASPECT_RATIO = '21:9' as const
export const CANVAS_LEGACY_PANORAMA_ASPECT_RATIO = '2:1' as const

export const CANVAS_VIDEO_ASPECT_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'] as const
export const CANVAS_VIDEO_RESOLUTIONS = ['480p', '720p', '1080p', '4k'] as const
export const CANVAS_VIDEO_DURATION_MIN = 4
export const CANVAS_VIDEO_DURATION_MAX = 45
export const CANVAS_VIDEO_FPS_MIN = 1
export const CANVAS_VIDEO_FPS_MAX = 120

function buildIntegerRange(min: number, max: number): number[] {
  const start = Math.max(1, Math.round(min))
  const end = Math.max(start, Math.round(max))
  return Array.from({ length: end - start + 1 }, (_, idx) => start + idx)
}

/**
 * Infers official integer/discrete duration options for known video model families
 * when catalog capability metadata is unavailable (e.g. unmatched alias or offline fallback).
 * Returns null for unrecognized model keys so callers can apply their own generic default.
 */
export function inferKnownVideoDurationOptions(modelKey: unknown): number[] | null {
  const normalized = normalizeModelKeyText(modelKey)
  if (!normalized) return null

  if (normalized.includes('happywan')) {
    if (isBytestreamHappywanVideoModelKey(normalized) || normalized.includes('prime')) {
      return buildIntegerRange(2, 45)
    }
    return buildIntegerRange(4, 45)
  }

  if (/(?:^|::|[-_])wan3(?:\.0)?(?:$|[-_.])/.test(normalized)) {
    return buildIntegerRange(2, 30)
  }

  if (
    isSeedance25VideoModelKey(normalized)
    || normalized === 'bopbop::seedance2.5'
    || normalized === 'bopbop::seedance2.5-flash'
    || normalized === 'nori::seedance2.5-flash'
    || /(?:seedance|norivideo)[\s._-]*2[._-]5/.test(normalized)
  ) {
    return buildIntegerRange(4, 30)
  }

  if (/(?:seedance)[\s._-]*2[._-]0/.test(normalized)) {
    return buildIntegerRange(4, 15)
  }

  if (/(?:seedance)[\s._-]*1[._-]5/.test(normalized)) {
    return buildIntegerRange(4, 12)
  }

  if (/(?:seedance)[\s._-]*1[._-]0/.test(normalized)) {
    return buildIntegerRange(2, 12)
  }

  if (/kling[-_/](?:video\/)?v3(?:$|[-_/])/.test(normalized)) {
    return buildIntegerRange(3, 15)
  }

  if (/kling[-_/](?:video\/)?v2\.5/.test(normalized)) {
    return [5, 10]
  }

  if (/veo-3(?:\.\d+)?/.test(normalized)) {
    return [4, 6, 8]
  }

  if (/veo-2(?:\.\d+)?/.test(normalized)) {
    return [5, 6, 8]
  }

  if (/minimax-hailuo/.test(normalized)) {
    return [6, 10]
  }

  if (/minimax-h3/.test(normalized)) {
    return buildIntegerRange(4, 15)
  }

  if (/(?:^|::)t2v-01(?:-director)?$/.test(normalized)) {
    return [6]
  }

  if (/happyhorse-1\.1/.test(normalized)) {
    return buildIntegerRange(3, 15)
  }

  if (/viduq3-pro/.test(normalized)) {
    return buildIntegerRange(1, 16)
  }

  if (/viduq2/.test(normalized)) {
    return buildIntegerRange(1, 10)
  }

  if (/viduq1/.test(normalized)) {
    return [5]
  }

  if (/vidu2\.0/.test(normalized)) {
    return [4, 8]
  }

  return null
}

export const CANVAS_VIDEO_SUPERRESOLVE_TARGETS = ['720p', '1080p', '4k'] as const

export type CanvasVideoSuperresolveTarget = (typeof CANVAS_VIDEO_SUPERRESOLVE_TARGETS)[number]

export const CANVAS_VIDEO_OMNI_REFERENCE_TASK_TYPES = ['auto', 'reference', 'edit', 'extend'] as const

export type CanvasVideoOmniReferenceTaskType = (typeof CANVAS_VIDEO_OMNI_REFERENCE_TASK_TYPES)[number]

const VIDEO_RESOLUTION_HEIGHTS: Record<string, number> = { '480p': 480, '720p': 720, '1080p': 1080, '4k': 2160 }

export function resolveCanvasSuperresolveGenerationResolution(
  target: CanvasVideoSuperresolveTarget,
  supported: readonly unknown[],
): string {
  const lower = supported
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => (VIDEO_RESOLUTION_HEIGHTS[value.toLowerCase()] || 0) < VIDEO_RESOLUTION_HEIGHTS[target])
    .sort((a, b) => VIDEO_RESOLUTION_HEIGHTS[a.toLowerCase()] - VIDEO_RESOLUTION_HEIGHTS[b.toLowerCase()])
  if (lower.length === 0) throw new CanvasGeneratorOptionError('当前模型没有低于超分目标的生成档位，请使用普通视频节点。')
  return lower[lower.length - 1]
}

export type CanvasImageAspectRatio =
  | (typeof CANVAS_IMAGE_ASPECT_RATIOS)[number]
  | '3:2'
  | '2:3'
  | 'auto' | '5:4' | '4:5' | '1:4' | '4:1' | '1:8' | '8:1'
export type CanvasImageGenerationAspectRatio = CanvasImageAspectRatio
export type CanvasImageResolution = (typeof CANVAS_IMAGE_RESOLUTIONS)[number]
export type CanvasImageQuality = (typeof CANVAS_IMAGE_QUALITIES)[number]
export type CanvasVideoAspectRatio = (typeof CANVAS_VIDEO_ASPECT_RATIOS)[number]
export type CanvasVideoResolution = (typeof CANVAS_VIDEO_RESOLUTIONS)[number]
export type CanvasVideoInputMode = 'text' | 'image' | 'firstlastframe'
export type CanvasVideoEditorMode = CanvasVideoInputMode

export const BOPBOP_GPT_IMAGE_ASPECT_RATIOS = [
  '1:1',
  '3:2',
  '2:3',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
] as const

const ALL_CANVAS_IMAGE_ASPECT_RATIOS: readonly CanvasImageAspectRatio[] = [
  '16:9',
  '9:16',
  '21:9',
  '4:3',
  '3:4',
  '1:1',
  '3:2',
  '2:3',
]

function normalizeModelKeyText(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function isBopbopModelKey(value: unknown): boolean {
  return normalizeModelKeyText(value).startsWith('bopbop::')
}

export function isBopbopGptImageModelKey(value: unknown): boolean {
  const modelKey = normalizeModelKeyText(value)
  return modelKey === 'bopbop::gpt-image-2.5' || modelKey === 'bopbop::gpt-image-2.5-sunburst'
}

export function isOpenLuxImageModelKey(value: unknown): boolean {
  return normalizeModelKeyText(value).startsWith('openlux::gpt-image-')
}

export function isBopbopSeedanceVideoModelKey(value: unknown): boolean {
  return normalizeModelKeyText(value).startsWith('bopbop::seedance')
}

export function isBopbopHappywanVideoModelKey(value: unknown): boolean {
  return normalizeModelKeyText(value).startsWith('bopbop::happywan')
}

// Reference audio and the output-audio switch are independent capabilities.
export function videoSoundPolicy(runtimeKey: unknown): 'default-on' | 'provider' | null {
  if (isBopbopHappywanVideoModelKey(runtimeKey)) return 'default-on'
  return isBopbopSeedanceVideoModelKey(runtimeKey) ? 'provider' : null
}

export function isBopbopSeedance25VideoModelKey(value: unknown): boolean {
  const modelKey = normalizeModelKeyText(value)
  return modelKey === 'bopbop::seedance2.5' || modelKey === 'bopbop::seedance2.5-flash'
}

export function isBytestreamHappywanVideoModelKey(value: unknown): boolean {
  return normalizeModelKeyText(value).startsWith('bytestream::happywan')
}

export function isBytestreamSeedance20VideoModelKey(value: unknown): boolean {
  return /^bytestream::doubao-seedance-2-0(?:-|$)/.test(normalizeModelKeyText(value))
}

export function isBytestreamWanVideoModelKey(value: unknown): boolean {
  return /^bytestream::wan3\.0-video(?:-|$)/.test(normalizeModelKeyText(value))
}

export function isSeedance25VideoModelKey(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const modelKey = value.trim().toLowerCase()
  return modelKey === 'nori::norivideo2.5'
    || modelKey === 'nori::norivideo2.5-intl'
    || modelKey === 'kuaizi::doubao-seedance-2-5-260628'
    || modelKey === 'kuaizi::doubao-seedance-2-5-260628-intl'
    || modelKey === 'huimengi::seedance-2.5'
    || modelKey === 'ailink::doubao-seedance-2-5'
    || modelKey === 'ailink::doubao-seedance-2-5-flash'
    || modelKey === 'topenrouter::doubao-seedance-2-5-260628'
    || modelKey === 'topenrouter::doubao-seedance-2-5-260628-exp'
    || modelKey === 'bytestream::doubao-seedance-2-5'
    || modelKey === 'bytestream::doubao-seedance-2-5-flash'
    || modelKey === 'doubao-seedance-2-5-260628'
    || modelKey === 'doubao-seedance-2-5-260628-intl'
}

export type VideoModelSurfaceFlags = {
  supportsOmniReferenceTaskMode: boolean
  omniReferenceTaskModes: readonly CanvasVideoOmniReferenceTaskType[]
  supportsAdaptiveAspectRatio: boolean
  supportsAudioOnlyReference: boolean
  supportsFirstFrame: boolean
}

function buildVideoModelSurfaceFlags(
  overrides: Partial<VideoModelSurfaceFlags> = {},
): VideoModelSurfaceFlags {
  return {
    supportsOmniReferenceTaskMode: false,
    omniReferenceTaskModes: [],
    supportsAdaptiveAspectRatio: false,
    supportsAudioOnlyReference: false,
    supportsFirstFrame: false,
    ...overrides,
  }
}

export function resolveVideoModelSurfaceFlags(modelKey: unknown): VideoModelSurfaceFlags {
  const normalized = normalizeModelKeyText(modelKey)
  if (normalized === 'bopbop::seedance2.5') {
    return buildVideoModelSurfaceFlags({
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'edit'],
    })
  }
  if (normalized === 'bopbop::seedance2.5-flash' || isBopbopHappywanVideoModelKey(normalized)) {
    return buildVideoModelSurfaceFlags()
  }
  if (isBopbopSeedanceVideoModelKey(normalized)) {
    return buildVideoModelSurfaceFlags({
      supportsAdaptiveAspectRatio: true,
    })
  }
  if (isBytestreamHappywanVideoModelKey(normalized) || normalized === 'nori::happywan-prime') {
    return buildVideoModelSurfaceFlags({
      supportsOmniReferenceTaskMode: true,
      omniReferenceTaskModes: ['auto', 'reference', 'edit', 'extend'],
      supportsAdaptiveAspectRatio: true,
      supportsAudioOnlyReference: true,
      supportsFirstFrame: true,
    })
  }
  if (isBytestreamSeedance20VideoModelKey(normalized) || isBytestreamWanVideoModelKey(normalized)) {
    return buildVideoModelSurfaceFlags({
      supportsAdaptiveAspectRatio: true,
      supportsAudioOnlyReference: true,
      supportsFirstFrame: true,
    })
  }
  const isLegacySeedance25 = isSeedance25VideoModelKey(normalized)
  return buildVideoModelSurfaceFlags({
    supportsOmniReferenceTaskMode: isLegacySeedance25,
    omniReferenceTaskModes: isLegacySeedance25 ? ['auto', 'edit', 'extend'] : [],
    supportsAdaptiveAspectRatio: isLegacySeedance25,
    supportsAudioOnlyReference: isLegacySeedance25,
    supportsFirstFrame: true,
  })
}

export function omniReferenceTaskModesForVideoModel(
  modelKey: unknown,
): readonly CanvasVideoOmniReferenceTaskType[] {
  return resolveVideoModelSurfaceFlags(modelKey).omniReferenceTaskModes
}

export function supportsOmniReferenceTaskModeForVideoModel(modelKey: unknown): boolean {
  return resolveVideoModelSurfaceFlags(modelKey).supportsOmniReferenceTaskMode
}

export function supportsAdaptiveAspectRatioForVideoModel(modelKey: unknown): boolean {
  return resolveVideoModelSurfaceFlags(modelKey).supportsAdaptiveAspectRatio
}

export function supportsAudioOnlyReferenceForVideoModel(modelKey: unknown): boolean {
  return resolveVideoModelSurfaceFlags(modelKey).supportsAudioOnlyReference
}

export function supportsFirstFrameForVideoModel(modelKey: unknown): boolean {
  return resolveVideoModelSurfaceFlags(modelKey).supportsFirstFrame
}

export function canvasImageAspectRatioOptions(
  modelKey?: unknown,
  explicitOptions?: unknown,
): readonly CanvasImageAspectRatio[] {
  const ratios = huimengiRatios(modelKey)
  if (ratios) return ratios as readonly CanvasImageAspectRatio[]
  if (Array.isArray(explicitOptions)) {
    const valid = new Set<string>([...ALL_CANVAS_IMAGE_ASPECT_RATIOS, 'auto', '5:4', '4:5', '1:4', '4:1', '1:8', '8:1'])
    const parsed = Array.from(new Set(
      explicitOptions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item): item is CanvasImageAspectRatio => valid.has(item)),
    ))
    if (parsed.length > 0) return parsed
  }
  if (isOpenLuxImageModelKey(modelKey)) return Object.keys(OPENLUX_IMAGE_SIZES) as CanvasImageAspectRatio[]
  if (isBopbopGptImageModelKey(modelKey)) {
    return BOPBOP_GPT_IMAGE_ASPECT_RATIOS
  }
  return CANVAS_IMAGE_ASPECT_RATIOS
}

export function canvasVideoAspectRatioOptions(
  modelKey: unknown,
  inputMode: CanvasVideoInputMode,
  supportsAdaptiveAspectRatio?: boolean,
): readonly CanvasVideoAspectRatio[] {
  const allowAdaptive = typeof supportsAdaptiveAspectRatio === 'boolean'
    ? supportsAdaptiveAspectRatio
    : supportsAdaptiveAspectRatioForVideoModel(modelKey)
  if (allowAdaptive) {
    return inputMode === 'firstlastframe' ? ['adaptive'] : CANVAS_VIDEO_ASPECT_RATIOS
  }
  return CANVAS_VIDEO_ASPECT_RATIOS.filter((value) => value !== 'adaptive')
}

export type CanvasImageGenerationOptions = {
  aspectRatio: CanvasImageGenerationAspectRatio
  size?: string
  resolution?: CanvasImageResolution | string
  quality: CanvasImageQuality
}

export type CanvasVideoGenerationOptions = {
  aspectRatio: CanvasVideoAspectRatio
  resolution: CanvasVideoResolution
  duration: number
  generateAudio: boolean
  inputMode: CanvasVideoInputMode
  fps?: number
  superresolveTarget?: CanvasVideoSuperresolveTarget
  omniReferenceTaskType?: CanvasVideoOmniReferenceTaskType
}

export function resolveSupportedResolution(
  current: string | null | undefined,
  configuredDefault: string | null | undefined,
  supported: readonly string[],
): string {
  const find = (candidate: string | null | undefined) => {
    const normalized = candidate?.trim().toLowerCase() || ''
    return normalized
      ? supported.find((value) => value.toLowerCase() === normalized) || ''
      : ''
  }
  return find(current) || find(configuredDefault) || supported[0] || ''
}

export class CanvasGeneratorOptionError extends Error {
  readonly code = 'CANVAS_GENERATOR_OPTION_INVALID'

  constructor(message: string) {
    super(message)
    this.name = 'CanvasGeneratorOptionError'
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function normalizedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function choice<T extends string>(params: {
  value: unknown
  values: readonly T[]
  fallback: T
  label: string
  caseInsensitive?: boolean
}): T {
  const raw = normalizedText(params.value)
  if (!raw) return params.fallback
  const selected = params.caseInsensitive
    ? params.values.find((value) => value.toLowerCase() === raw.toLowerCase())
    : params.values.find((value) => value === raw)
  if (selected) return selected
  throw new CanvasGeneratorOptionError(
    `${params.label}仅支持：${params.values.join('、')}。`,
  )
}

export function normalizeCanvasVideoInputMode(value: unknown): CanvasVideoInputMode {
  const raw = normalizedText(value)
  if (!raw || raw === 'text') return 'text'
  if (raw === 'image' || raw === 'firstlastframe') return raw
  throw new CanvasGeneratorOptionError('视频模式仅支持全能参考或首尾帧。')
}

export function canvasVideoEditorMode(value: unknown): CanvasVideoEditorMode {
  return value === 'image' || value === 'firstlastframe' ? value : 'text'
}

/**
 * FrameOS currently creates 720 panorama nodes at 21:9. Older LanmiaoTV
 * documents used 2:1, so opening one in the editor upgrades its next submit
 * without making the saved node unreadable.
 */
export function canvasPanoramaEditorAspectRatio(value: unknown): typeof CANVAS_PANORAMA_ASPECT_RATIO {
  const ratio = normalizedText(value)
  return ratio === CANVAS_PANORAMA_ASPECT_RATIO ? ratio : CANVAS_PANORAMA_ASPECT_RATIO
}

export function normalizeCanvasImageGenerationOptions(
  value: unknown,
  settings: {
    allowPanorama?: boolean
    modelKey?: string
    allowedAspectRatios?: readonly string[]
    allowedResolutions?: readonly string[]
  } = {},
): CanvasImageGenerationOptions {
  const options = record(value)
  const baseAspectRatios = settings.allowedAspectRatios?.length
    ? canvasImageAspectRatioOptions(settings.modelKey, settings.allowedAspectRatios)
    : settings.modelKey
      ? canvasImageAspectRatioOptions(settings.modelKey)
      : ALL_CANVAS_IMAGE_ASPECT_RATIOS
  const candidateAspectRatios = settings.allowPanorama
    ? [...baseAspectRatios, CANVAS_LEGACY_PANORAMA_ASPECT_RATIO]
    : baseAspectRatios
  const fallbackAspectRatio = candidateAspectRatios.includes('16:9')
    ? '16:9'
    : (candidateAspectRatios[0] as CanvasImageAspectRatio | typeof CANVAS_LEGACY_PANORAMA_ASPECT_RATIO) || '16:9'
  const selectedAspectRatio = choice({
    value: options.aspectRatio,
    values: candidateAspectRatios,
    fallback: fallbackAspectRatio,
    label: '图片比例',
  })
  const aspectRatio = selectedAspectRatio === CANVAS_LEGACY_PANORAMA_ASPECT_RATIO
    ? CANVAS_PANORAMA_ASPECT_RATIO
    : selectedAspectRatio
  const quality = choice({
    value: options.quality,
    values: CANVAS_IMAGE_QUALITIES,
    fallback: 'high',
    label: '图片质量',
    caseInsensitive: true,
  })
  if (isOpenLuxImageModelKey(settings.modelKey)) {
    return { aspectRatio, quality, ...(options.size != null ? { size: checkImagePreset(aspectRatio, options.size) } : {}) }
  }
  const effectiveAllowedResolutions = Array.isArray(settings.allowedResolutions)
    ? settings.allowedResolutions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : null
  if (effectiveAllowedResolutions !== null) {
    if (effectiveAllowedResolutions.length === 0) {
      return { aspectRatio, quality }
    }
    const fallbackResolution = resolveSupportedResolution('', '2K', effectiveAllowedResolutions)
    return {
      aspectRatio,
      resolution: choice({
        value: options.resolution,
        values: effectiveAllowedResolutions,
        fallback: fallbackResolution,
        label: '图片分辨率',
        caseInsensitive: true,
      }),
      quality,
    }
  }
  return {
    aspectRatio,
    resolution: choice({
      value: options.resolution,
      values: CANVAS_IMAGE_RESOLUTIONS,
      fallback: '2K',
      label: '图片分辨率',
      caseInsensitive: true,
    }),
    quality,
  }
}

export function normalizeCanvasVideoGenerationOptions(
  value: unknown,
  inputMode: unknown,
): CanvasVideoGenerationOptions {
  const options = record(value)
  const rawDuration = options.duration
  const duration = rawDuration === undefined || rawDuration === null || rawDuration === ''
    ? 5
    : Number(rawDuration)
  if (
    !Number.isInteger(duration)
    || duration < CANVAS_VIDEO_DURATION_MIN
    || duration > CANVAS_VIDEO_DURATION_MAX
  ) {
    throw new CanvasGeneratorOptionError(
      `视频时长必须是 ${CANVAS_VIDEO_DURATION_MIN}–${CANVAS_VIDEO_DURATION_MAX} 秒之间的整数。`,
    )
  }
  if (options.generateAudio !== undefined && typeof options.generateAudio !== 'boolean') {
    throw new CanvasGeneratorOptionError('有声视频开关必须是布尔值。')
  }
  const rawFps = options.fps
  const fps = rawFps === undefined || rawFps === null || rawFps === '' ? null : Number(rawFps)
  if (fps !== null && (!Number.isInteger(fps) || fps < CANVAS_VIDEO_FPS_MIN || fps > CANVAS_VIDEO_FPS_MAX)) {
    throw new CanvasGeneratorOptionError(`视频帧率必须是 ${CANVAS_VIDEO_FPS_MIN}–${CANVAS_VIDEO_FPS_MAX} FPS 之间的整数。`)
  }

  const superresolveTarget = options.superresolveTarget === undefined || options.superresolveTarget === null || options.superresolveTarget === ''
    ? null
    : choice({
        value: options.superresolveTarget,
        values: CANVAS_VIDEO_SUPERRESOLVE_TARGETS,
        fallback: '720p',
        label: '超分目标',
        caseInsensitive: true,
      })
  const omniReferenceTaskType = options.omniReferenceTaskType === undefined
    || options.omniReferenceTaskType === null
    || options.omniReferenceTaskType === ''
    ? null
    : choice({
        value: options.omniReferenceTaskType,
        values: CANVAS_VIDEO_OMNI_REFERENCE_TASK_TYPES,
        fallback: 'auto',
        label: '参考视频任务模式',
        caseInsensitive: true,
      })
  return {
    aspectRatio: choice({
      value: options.aspectRatio,
      values: CANVAS_VIDEO_ASPECT_RATIOS,
      fallback: '16:9',
      label: '视频比例',
    }),
    resolution: choice({
      value: options.resolution,
      values: CANVAS_VIDEO_RESOLUTIONS,
      fallback: '720p',
      label: '视频分辨率',
      caseInsensitive: true,
    }),
    duration,
    generateAudio: options.generateAudio !== false,
    inputMode: normalizeCanvasVideoInputMode(inputMode),
    ...(fps !== null ? { fps } : {}),
    ...(superresolveTarget ? { superresolveTarget } : {}),
    ...(omniReferenceTaskType ? { omniReferenceTaskType } : {}),
  }
}
