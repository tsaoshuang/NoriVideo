import { getProviderConfig } from '@/lib/api-config'
import type { GenerateResult } from '@/lib/generators/base'
import {
  normalizeReferenceImagesForGeneration,
  normalizeToOriginalMediaUrl,
  normalizeToPublicImageUrlForGeneration,
} from '@/lib/media/outbound-image'
import { getHuimengiModelDefinition } from './catalog'
import { asRecord, readFiniteNumber, readString, requestHuimengi } from './client'
import { formatHuimengiExternalId } from './external-id'
import type { HuimengiGenerateRequestOptions } from './types'
import { resolveWanPromptExtend } from '@/lib/video/wan-prompt-extend'

export interface HuimengiVideoGenerateParams {
  userId: string
  imageUrl: string
  prompt?: string
  options: HuimengiGenerateRequestOptions
}

interface VideoConstraints {
  ratios: readonly string[]
  resolutions: readonly string[]
  duration: readonly [number, number]
}

const VIDEO_CONSTRAINTS: Readonly<Record<string, VideoConstraints>> = {
  'wan3.0-video': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'],
    resolutions: ['480P', '720P', '1080P'],
    duration: [2, 30],
  },
  'wan3.0-video-value': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'],
    resolutions: ['720p', '1080p', '2k', '4k'],
    duration: [2, 30],
  },
  'seedance-2.0-mini': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p'],
    duration: [4, 15],
  },
  'seedance-2.0-fast': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p'],
    duration: [4, 15],
  },
  'seedance-2.0': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p', '1080p', '4k'],
    duration: [4, 15],
  },
  'seedance-2.5': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p', '1080p'],
    duration: [4, 30],
  },
  'seedance-1.5-pro': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p', '1080p'],
    duration: [4, 12],
  },
  'seedance-1.0-pro': {
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'],
    resolutions: ['480p', '720p', '1080p'],
    duration: [2, 12],
  },
  'minimax-h3': {
    ratios: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    resolutions: ['2K', '768P'],
    duration: [4, 15],
  },
  'happyhorse-1.1': {
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '9:21', '5:4', '4:5'],
    resolutions: ['1080P', '720P'],
    duration: [3, 15],
  },
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(readString).filter(Boolean)
    : []
}

async function normalizeMediaUrl(value: string, kind: 'video' | 'audio'): Promise<string> {
  const normalized = await normalizeToOriginalMediaUrl(value)
  if (!/^https?:\/\//i.test(normalized)) {
    throw new Error(`HUIMENGI_${kind.toUpperCase()}_URL_PUBLIC_REQUIRED`)
  }
  return normalized
}

function normalizeResolution(
  value: string,
  resolutionCase: 'lower' | 'upper',
  allowed: readonly string[],
): string | undefined {
  const normalized = value.trim()
  if (!normalized) return undefined
  const candidate = resolutionCase === 'upper' ? normalized.toUpperCase() : normalized.toLowerCase()
  if (!allowed.includes(candidate)) {
    throw new Error(`HUIMENGI_VIDEO_RESOLUTION_UNSUPPORTED: ${normalized}`)
  }
  return candidate
}

function normalizeRatio(value: string, allowed: readonly string[]): string | undefined {
  const normalized = value.trim()
  if (!normalized) return undefined
  const candidate = normalized.toLowerCase() === 'auto' ? 'adaptive' : normalized
  if (!allowed.includes(candidate)) {
    throw new Error(`HUIMENGI_VIDEO_RATIO_UNSUPPORTED: ${normalized}`)
  }
  return candidate
}

function normalizeDuration(value: unknown, range: readonly [number, number]): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = readFiniteNumber(value)
  if (parsed === undefined || !Number.isInteger(parsed) || parsed < range[0] || parsed > range[1]) {
    throw new Error(`HUIMENGI_VIDEO_DURATION_UNSUPPORTED: ${String(value)}`)
  }
  return parsed
}

export async function generateHuimengiVideo(params: HuimengiVideoGenerateParams): Promise<GenerateResult> {
  const model = getHuimengiModelDefinition(params.options.modelId, 'video')
  const constraints = VIDEO_CONSTRAINTS[model.modelId]
  if (!constraints) throw new Error(`HUIMENGI_VIDEO_MODEL_UNSUPPORTED: ${model.modelId}`)

  const prompt = readString(params.prompt) || readString(params.options.prompt)
  const firstFrame = readString(params.imageUrl)
  const lastFrame = readString(params.options.lastFrameImageUrl)
  if (lastFrame && !model.supportsFirstLastFrame) {
    throw new Error(`HUIMENGI_VIDEO_LAST_FRAME_UNSUPPORTED: ${model.modelId}`)
  }
  if (lastFrame && !firstFrame) throw new Error('HUIMENGI_VIDEO_FIRST_FRAME_REQUIRED')

  const referenceImages = await normalizeReferenceImagesForGeneration(
    stringArray(params.options.referenceImages),
    { context: { provider: params.options.provider, modelId: model.modelId } },
  )
  if (referenceImages.length > model.maxReferenceImages) {
    throw new Error(`HUIMENGI_VIDEO_REFERENCE_IMAGES_LIMIT: ${referenceImages.length}`)
  }
  const referenceVideos = stringArray(params.options.videos)
  if (referenceVideos.length && !model.supportsReferenceVideos) {
    throw new Error(`HUIMENGI_VIDEO_REFERENCE_VIDEOS_UNSUPPORTED: ${model.modelId}`)
  }
  if (model.maxReferenceVideos !== undefined && referenceVideos.length > model.maxReferenceVideos) {
    throw new Error(`HUIMENGI_VIDEO_REFERENCE_VIDEOS_LIMIT: ${referenceVideos.length}`)
  }
  const referenceAudios = stringArray(params.options.audios)
  if (referenceAudios.length && !model.supportsReferenceAudios) {
    throw new Error(`HUIMENGI_VIDEO_REFERENCE_AUDIOS_UNSUPPORTED: ${model.modelId}`)
  }
  if (model.maxReferenceAudios !== undefined && referenceAudios.length > model.maxReferenceAudios) {
    throw new Error(`HUIMENGI_VIDEO_REFERENCE_AUDIOS_LIMIT: ${referenceAudios.length}`)
  }
  if (!prompt && !firstFrame && !referenceImages.length && !referenceVideos.length && !referenceAudios.length) {
    throw new Error('HUIMENGI_VIDEO_CONTENT_REQUIRED')
  }

  const generateAudio = typeof params.options.generateAudio === 'boolean'
    ? params.options.generateAudio
    : model.supportsGenerateAudio && model.audioParam ? true : undefined
  if (generateAudio === true && (!model.supportsGenerateAudio || !model.audioParam)) {
    throw new Error(`HUIMENGI_VIDEO_GENERATE_AUDIO_UNSUPPORTED: ${model.modelId}`)
  }

  const seed = readFiniteNumber(params.options.seed)
  const resolvedFirstFrame = firstFrame ? await normalizeToPublicImageUrlForGeneration(firstFrame) : ''
  const resolvedLastFrame = lastFrame ? await normalizeToPublicImageUrlForGeneration(lastFrame) : ''
  const resolvedReferenceVideos = await Promise.all(referenceVideos.map((url) => normalizeMediaUrl(url, 'video')))
  const resolvedReferenceAudios = await Promise.all(referenceAudios.map((url) => normalizeMediaUrl(url, 'audio')))
  const resolution = normalizeResolution(
    readString(params.options.resolution),
    model.resolutionCase,
    constraints.resolutions,
  )

  const ratioInput = readString(params.options.aspectRatio) || readString(params.options.ratio)
  const isSeedance25 = model.modelId === 'seedance-2.5'
  const requestedTaskType = readString(
    params.options.omniReferenceTaskType ?? params.options.omni_reference_task_type,
  ).toLowerCase()
  if (
    requestedTaskType
    && requestedTaskType !== 'auto'
    && requestedTaskType !== 'reference'
    && requestedTaskType !== 'edit'
    && requestedTaskType !== 'extend'
  ) {
    throw new Error(`HUIMENGI_SEEDANCE_OMNI_REFERENCE_TASK_TYPE_UNSUPPORTED: ${requestedTaskType}`)
  }
  if (requestedTaskType && requestedTaskType !== 'auto' && !isSeedance25) {
    throw new Error(`HUIMENGI_SEEDANCE_OMNI_REFERENCE_TASK_TYPE_UNSUPPORTED: ${requestedTaskType}`)
  }
  // When omitted or 'auto', omit omni_reference_task_type instead of guessing from
  // stray prompt words so Seedance 2.5 classifies the task without pe_classification conflicts.
  const omniTaskType: 'reference' | 'edit' | 'extend' | '' =
    isSeedance25 && (requestedTaskType === 'edit' || requestedTaskType === 'extend' || requestedTaskType === 'reference')
      ? requestedTaskType
      : ''
  if ((omniTaskType === 'edit' || omniTaskType === 'extend') && resolvedReferenceVideos.length === 0) {
    throw new Error(`HUIMENGI_SEEDANCE_${omniTaskType.toUpperCase()}_VIDEO_REQUIRED`)
  }

  let ratio: string | undefined
  let duration: number | undefined
  if (omniTaskType === 'edit') {
    const rawDuration = params.options.duration
    if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '' && readFiniteNumber(rawDuration) !== -1) {
      normalizeDuration(rawDuration, constraints.duration)
    }
    ratio = 'adaptive'
    duration = -1
  } else if (omniTaskType === 'extend') {
    ratio = 'adaptive'
    duration = normalizeDuration(params.options.duration, constraints.duration)
  } else {
    ratio = model.modelId === 'minimax-h3' && firstFrame
      ? 'adaptive'
      : normalizeRatio(ratioInput, constraints.ratios)
    const rawDuration = params.options.duration
    duration = isSeedance25 && resolvedReferenceVideos.length > 0 && omniTaskType === '' && readFiniteNumber(rawDuration) === -1
      ? -1
      : normalizeDuration(rawDuration, constraints.duration)
  }

  const promptExtend = resolveWanPromptExtend({
    modelKey: model.modelId,
    sources: [params.options],
    supported: model.supportsPromptExtend === true,
  })

  const requestParams: Record<string, unknown> = {
    ...(prompt ? { prompt } : {}),
    ...(resolvedLastFrame
      ? { first_frame_image: resolvedFirstFrame, last_frame_image: resolvedLastFrame }
      : resolvedFirstFrame ? { [model.firstFrameParam ?? 'image_url']: resolvedFirstFrame } : {}),
    ...(referenceImages.length ? { reference_images: referenceImages } : {}),
    ...(resolvedReferenceVideos.length ? { reference_videos: resolvedReferenceVideos } : {}),
    ...(resolvedReferenceAudios.length ? { reference_audios: resolvedReferenceAudios } : {}),
    ...(ratio ? { ratio } : {}),
    ...(resolution ? { resolution } : {}),
    ...(typeof duration === 'number' ? { duration } : {}),
    ...(typeof seed === 'number' && Number.isInteger(seed) ? { seed } : {}),
    ...(typeof generateAudio === 'boolean' && model.audioParam ? { [model.audioParam]: generateAudio } : {}),
    ...(omniTaskType ? { omni_reference_task_type: omniTaskType } : {}),
    ...(model.supportsWatermark && typeof params.options.watermark === 'boolean'
      ? { watermark: params.options.watermark }
      : {}),
    ...(typeof promptExtend === 'boolean'
      ? { prompt_extend: promptExtend }
      : {}),
    ...(model.supportsCameraFixed && typeof params.options.cameraFixed === 'boolean'
      ? { camera_fixed: params.options.cameraFixed }
      : {}),
    ...(model.supportsReturnLastFrame && typeof params.options.returnLastFrame === 'boolean'
      ? { return_last_frame: params.options.returnLastFrame }
      : {}),
    // Always on for models that document it: real-person material must be
    // whitelisted through the provider's human-review pipeline before use.
    ...(model.supportsHumanReview ? { human_review: true } : {}),
  }

  const config = await getProviderConfig(params.userId, params.options.provider)
  const payload = await requestHuimengi({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    path: '/api/v1/tasks',
    method: 'POST',
    body: { model: model.modelId, params: requestParams },
  })
  const record = asRecord(payload)
  const taskId = readString(record?.task_id) || readString(record?.id)
  if (!taskId) throw new Error('HUIMENGI_VIDEO_TASK_ID_MISSING')

  return {
    success: true,
    async: true,
    requestId: taskId,
    externalId: formatHuimengiExternalId({
      type: 'VIDEO',
      providerId: params.options.provider,
      modelId: model.modelId,
      taskId,
    }),
  }
}
