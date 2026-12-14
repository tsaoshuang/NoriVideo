import { getProviderConfig } from '@/lib/api-config'
import type { GenerateResult } from '@/lib/generators/base'
import {
  normalizeReferenceImagesForGeneration,
  normalizeToOriginalMediaUrl,
  normalizeToPublicImageUrlForGeneration,
} from '@/lib/media/outbound-image'
import {
  normalizeSeedanceImageReference,
  normalizeSeedanceImageReferences,
  normalizeSeedanceMediaReference,
} from '@/lib/media/seedance-reference'
import {
  evictTopenrouterImageAssetCache,
  isTopenrouterAssetUri,
  resolveTopenrouterImageToAssetUri,
} from './assets'
import { getTopenrouterModelDefinition, type TopenrouterModelDefinition } from './catalog'
import { TopenrouterHttpError, asRecord, readFiniteNumber, readString, requestTopenrouter } from './client'
import { formatTopenrouterExternalId } from './external-id'
import type { TopenrouterGenerateRequestOptions } from './types'
import { resolveWanPromptExtend } from '@/lib/video/wan-prompt-extend'

export interface TopenrouterVideoGenerateParams {
  userId: string
  imageUrl: string
  prompt?: string
  options: TopenrouterGenerateRequestOptions
}

type ContentItem =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string }; role: 'first_frame' | 'last_frame' | 'reference_image' }
  | { type: 'video_url'; video_url: { url: string }; role: 'reference_video' }
  | { type: 'audio_url'; audio_url: { url: string }; role: 'reference_audio' }

type WanMediaType =
  | 'first_frame'
  | 'last_frame'
  | 'reference_image'
  | 'reference_video'
  | 'reference_audio'
  | 'file'
  | 'link'

type WanMediaItem = {
  type: WanMediaType
  url: string
}

type SeedanceOmniReferenceTaskType = 'auto' | 'reference' | 'edit' | 'extend'

const SEEDANCE_25_TASK_TYPES = new Set<SeedanceOmniReferenceTaskType>(['auto', 'reference', 'edit', 'extend'])

const ASSET_REGISTRATION_CONCURRENCY = 3

const TOPENROUTER_SEEDANCE_CREATE_PATH = '/api/v3/contents/generations/tasks'
const TOPENROUTER_WAN3_CREATE_PATH = '/api/v1/services/aigc/video-generation/video-synthesis'

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(readString).filter(Boolean) : []
}

async function normalizeMediaReference(value: string, modelKey: string, kind: 'VIDEO' | 'AUDIO'): Promise<string> {
  try {
    return await normalizeSeedanceMediaReference(value, modelKey)
  } catch (error) {
    if (error instanceof Error && error.message === 'SEEDANCE_MEDIA_URL_PUBLIC_REQUIRED') {
      throw new Error(`TOPENROUTER_${kind}_URL_PUBLIC_REQUIRED`)
    }
    throw error
  }
}

async function normalizeWanMediaUrl(value: string, kind: 'VIDEO' | 'AUDIO' | 'FILE'): Promise<string> {
  const normalized = await normalizeToOriginalMediaUrl(value)
  if (!/^(?:https?:\/\/|data:)/i.test(normalized)) {
    throw new Error(`TOPENROUTER_${kind}_URL_PUBLIC_REQUIRED`)
  }
  return normalized
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await mapper(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

function isMissingAssetSubmissionError(error: unknown): boolean {
  if (error instanceof TopenrouterHttpError) {
    if (error.errorCode && /notfound\.asset_id/i.test(error.errorCode)) return true
  }
  const message = error instanceof Error ? error.message : String(error || '')
  return /NotFound\.asset_id/i.test(message)
    || /specified asset\s+\S+\s+is not found/i.test(message)
    || /asset[_ -]?id.*not found/i.test(message)
}

function pickAllowed(value: string, allowed: readonly string[], code: string): string | undefined {
  const normalized = value.trim()
  if (!normalized) return undefined
  const candidate = normalized.toLowerCase() === 'auto' ? 'adaptive' : normalized
  if (!allowed.includes(candidate)) throw new Error(`${code}: ${normalized}`)
  return candidate
}

function pickAllowedCaseInsensitive(value: string, allowed: readonly string[], code: string): string | undefined {
  const normalized = value.trim()
  if (!normalized) return undefined
  const lower = normalized.toLowerCase()
  const matched = allowed.find((item) => item.toLowerCase() === lower)
  if (!matched) throw new Error(`${code}: ${normalized}`)
  return matched
}

function normalizeDuration(
  value: unknown,
  range: readonly [number, number],
  allowAdaptiveDuration = false,
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = readFiniteNumber(value)
  if (parsed === undefined || !Number.isInteger(parsed)) {
    throw new Error(`TOPENROUTER_VIDEO_DURATION_UNSUPPORTED: ${String(value)}`)
  }
  if (allowAdaptiveDuration && parsed === -1) return -1
  if (parsed < range[0] || parsed > range[1]) {
    throw new Error(`TOPENROUTER_VIDEO_DURATION_UNSUPPORTED: ${String(value)}`)
  }
  return parsed
}

async function buildTopenrouterWan3VideoRequest(
  params: TopenrouterVideoGenerateParams,
  model: TopenrouterModelDefinition,
): Promise<{ model: TopenrouterModelDefinition; body: Record<string, unknown> }> {
  const prompt = readString(params.prompt) || readString(params.options.prompt)
  const firstFrame = readString(params.imageUrl)
  const lastFrame = readString(params.options.lastFrameImageUrl)
  if (lastFrame && !model.supportsFirstLastFrame) {
    throw new Error(`TOPENROUTER_VIDEO_LAST_FRAME_UNSUPPORTED: ${model.modelId}`)
  }
  if (lastFrame && !firstFrame) throw new Error('TOPENROUTER_VIDEO_FIRST_FRAME_REQUIRED')

  const referenceImageUrls = stringArray(params.options.referenceImages)
  if (referenceImageUrls.length > model.maxReferenceImages) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_IMAGES_LIMIT: ${referenceImageUrls.length}`)
  }
  const referenceVideoUrls = stringArray(params.options.videos)
  if (referenceVideoUrls.length > model.maxReferenceVideos) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_VIDEOS_LIMIT: ${referenceVideoUrls.length}`)
  }
  const referenceAudioUrls = stringArray(params.options.audios)
  if (referenceAudioUrls.length > model.maxReferenceAudios) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_AUDIOS_LIMIT: ${referenceAudioUrls.length}`)
  }
  const fileUrls = stringArray(params.options.files)
  const linkUrls = stringArray(params.options.links)

  const hasFirstLastFrame = Boolean(firstFrame || lastFrame)
  const hasReferenceMedia = referenceImageUrls.length > 0
    || referenceVideoUrls.length > 0
    || referenceAudioUrls.length > 0
    || fileUrls.length > 0
    || linkUrls.length > 0
  if (hasFirstLastFrame && hasReferenceMedia) {
    throw new Error('TOPENROUTER_WAN_MEDIA_MODE_CONFLICT: first_frame/last_frame cannot be combined with reference media')
  }
  if (!prompt && !hasFirstLastFrame && !hasReferenceMedia) {
    throw new Error('TOPENROUTER_VIDEO_CONTENT_REQUIRED')
  }

  const audio = typeof params.options.generateAudio === 'boolean'
    ? params.options.generateAudio
    : typeof params.options.audio === 'boolean'
      ? params.options.audio
      : true

  const resolution = readString(params.options.resolution)
  const resolvedResolution = resolution
    ? pickAllowedCaseInsensitive(resolution, model.resolutions, 'TOPENROUTER_VIDEO_RESOLUTION_UNSUPPORTED')
    : '720P'
  const ratio = pickAllowed(
    readString(params.options.aspectRatio) || readString(params.options.ratio),
    model.ratios,
    'TOPENROUTER_VIDEO_RATIO_UNSUPPORTED',
  )
  const duration = normalizeDuration(params.options.duration, model.durationRange, true)
  const seed = readFiniteNumber(params.options.seed)
  const promptExtend = resolveWanPromptExtend({
    modelKey: model.modelId,
    sources: [params.options],
    supported: model.protocol === 'wan3',
  })
  const watermark = typeof params.options.watermark === 'boolean'
    ? params.options.watermark
    : undefined

  const media: WanMediaItem[] = []
  if (firstFrame) {
    media.push({
      type: 'first_frame',
      url: await normalizeToPublicImageUrlForGeneration(firstFrame),
    })
  }
  if (lastFrame) {
    media.push({
      type: 'last_frame',
      url: await normalizeToPublicImageUrlForGeneration(lastFrame),
    })
  }
  if (referenceImageUrls.length > 0) {
    const normalizedImages = await normalizeReferenceImagesForGeneration(
      referenceImageUrls,
      {
        context: { provider: params.options.provider, modelId: model.modelId },
        onIssue: (issue) => {
          throw new Error(`TOPENROUTER_VIDEO_REFERENCE_IMAGE_INVALID[${issue.index + 1}]: ${issue.message}`)
        },
      },
    )
    for (const url of normalizedImages) {
      media.push({ type: 'reference_image', url })
    }
  }
  for (const url of referenceVideoUrls) {
    media.push({ type: 'reference_video', url: await normalizeWanMediaUrl(url, 'VIDEO') })
  }
  for (const url of referenceAudioUrls) {
    media.push({ type: 'reference_audio', url: await normalizeWanMediaUrl(url, 'AUDIO') })
  }
  for (const url of fileUrls) {
    media.push({ type: 'file', url: await normalizeWanMediaUrl(url, 'FILE') })
  }
  for (const url of linkUrls) {
    media.push({ type: 'link', url })
  }

  const input: Record<string, unknown> = {
    ...(prompt ? { prompt } : {}),
    ...(media.length > 0 ? { media } : {}),
  }
  const parameters: Record<string, unknown> = {
    ...(resolvedResolution ? { resolution: resolvedResolution } : {}),
    ...(ratio ? { ratio } : {}),
    ...(typeof duration === 'number' ? { duration } : {}),
    audio,
    ...(seed !== undefined && Number.isInteger(seed) ? { seed } : {}),
    ...(typeof promptExtend === 'boolean' ? { prompt_extend: promptExtend } : {}),
    ...(typeof watermark === 'boolean' ? { watermark } : {}),
  }

  return {
    model,
    body: {
      model: model.modelId,
      input,
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    },
  }
}

export async function buildTopenrouterVideoRequest(
  params: TopenrouterVideoGenerateParams,
): Promise<{ model: TopenrouterModelDefinition; body: Record<string, unknown> }> {
  const model = getTopenrouterModelDefinition(params.options.modelId)
  if (model.protocol === 'wan3') {
    return await buildTopenrouterWan3VideoRequest(params, model)
  }

  const prompt = readString(params.prompt) || readString(params.options.prompt)
  const firstFrame = readString(params.imageUrl)
  const lastFrame = readString(params.options.lastFrameImageUrl)
  if (lastFrame && !model.supportsFirstLastFrame) {
    throw new Error(`TOPENROUTER_VIDEO_LAST_FRAME_UNSUPPORTED: ${model.modelId}`)
  }
  if (lastFrame && !firstFrame) throw new Error('TOPENROUTER_VIDEO_FIRST_FRAME_REQUIRED')

  const referenceImageUrls = stringArray(params.options.referenceImages)
  if (referenceImageUrls.length > model.maxReferenceImages) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_IMAGES_LIMIT: ${referenceImageUrls.length}`)
  }
  const referenceVideoUrls = stringArray(params.options.videos)
  if (referenceVideoUrls.length > model.maxReferenceVideos) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_VIDEOS_LIMIT: ${referenceVideoUrls.length}`)
  }
  const referenceAudioUrls = stringArray(params.options.audios)
  if (referenceAudioUrls.length > model.maxReferenceAudios) {
    throw new Error(`TOPENROUTER_VIDEO_REFERENCE_AUDIOS_LIMIT: ${referenceAudioUrls.length}`)
  }
  if (!prompt && !firstFrame && !referenceImageUrls.length && !referenceVideoUrls.length && !referenceAudioUrls.length) {
    throw new Error('TOPENROUTER_VIDEO_CONTENT_REQUIRED')
  }

  const hasFirstLastFrame = Boolean(firstFrame || lastFrame)
  const hasReferenceVideo = referenceVideoUrls.length > 0
  const rawRequestedTaskType = readString(
    params.options.omniReferenceTaskType ?? params.options.omni_reference_task_type,
  ).toLowerCase()
  if (rawRequestedTaskType && !SEEDANCE_25_TASK_TYPES.has(rawRequestedTaskType as SeedanceOmniReferenceTaskType)) {
    throw new Error(`TOPENROUTER_SEEDANCE_OMNI_REFERENCE_TASK_TYPE_UNSUPPORTED: ${rawRequestedTaskType}`)
  }
  const omniReferenceTaskType: Exclude<SeedanceOmniReferenceTaskType, 'auto'> | '' =
    rawRequestedTaskType && rawRequestedTaskType !== 'auto'
      ? rawRequestedTaskType as Exclude<SeedanceOmniReferenceTaskType, 'auto'>
      : ''
  if ((omniReferenceTaskType === 'edit' || omniReferenceTaskType === 'extend') && !hasReferenceVideo) {
    throw new Error(`TOPENROUTER_SEEDANCE_${omniReferenceTaskType.toUpperCase()}_VIDEO_REQUIRED`)
  }

  const generateAudio = typeof params.options.generateAudio === 'boolean'
    ? params.options.generateAudio
    : model.supportsGenerateAudio ? true : undefined
  if (generateAudio === true && !model.supportsGenerateAudio) {
    throw new Error(`TOPENROUTER_VIDEO_GENERATE_AUDIO_UNSUPPORTED: ${model.modelId}`)
  }

  const resolution = readString(params.options.resolution)
  const resolvedResolution = resolution
    ? pickAllowed(resolution.toLowerCase(), model.resolutions, 'TOPENROUTER_VIDEO_RESOLUTION_UNSUPPORTED')
    : '720p'
  const requestedRatio = pickAllowed(
    readString(params.options.aspectRatio) || readString(params.options.ratio),
    model.ratios,
    'TOPENROUTER_VIDEO_RATIO_UNSUPPORTED',
  )
  const allowAdaptiveDuration = omniReferenceTaskType === 'edit'
    || (hasReferenceVideo && omniReferenceTaskType === '')
  const duration = normalizeDuration(params.options.duration, model.durationRange, allowAdaptiveDuration)
  const forcedAdaptive = hasFirstLastFrame || omniReferenceTaskType === 'edit' || omniReferenceTaskType === 'extend'
  const effectiveRatio = forcedAdaptive ? 'adaptive' : requestedRatio
  const effectiveDuration = omniReferenceTaskType === 'edit' ? -1 : duration

  const modelKey = readString(params.options.modelKey) || `${params.options.provider}::${model.modelId}`
  const content: ContentItem[] = []
  if (prompt) content.push({ type: 'text', text: prompt })
  if (firstFrame) {
    content.push({
      type: 'image_url',
      image_url: { url: await normalizeSeedanceImageReference(firstFrame, modelKey) },
      role: 'first_frame',
    })
  }
  if (lastFrame) {
    content.push({
      type: 'image_url',
      image_url: { url: await normalizeSeedanceImageReference(lastFrame, modelKey) },
      role: 'last_frame',
    })
  }
  const referenceImages = await normalizeSeedanceImageReferences(referenceImageUrls, modelKey)
  for (const url of referenceImages) {
    content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
  }
  for (const url of referenceVideoUrls) {
    content.push({
      type: 'video_url',
      video_url: { url: await normalizeMediaReference(url, modelKey, 'VIDEO') },
      role: 'reference_video',
    })
  }
  for (const url of referenceAudioUrls) {
    content.push({
      type: 'audio_url',
      audio_url: { url: await normalizeMediaReference(url, modelKey, 'AUDIO') },
      role: 'reference_audio',
    })
  }

  return {
    model,
    body: {
      model: model.modelId,
      content,
      ...(resolvedResolution ? { resolution: resolvedResolution } : {}),
      ...(effectiveRatio ? { ratio: effectiveRatio } : {}),
      ...(typeof effectiveDuration === 'number' ? { duration: effectiveDuration } : {}),
      ...(typeof generateAudio === 'boolean' && model.supportsGenerateAudio ? { generate_audio: generateAudio } : {}),
      ...(typeof params.options.watermark === 'boolean' ? { watermark: params.options.watermark } : {}),
      ...(omniReferenceTaskType ? { omni_reference_task_type: omniReferenceTaskType } : {}),
    },
  }
}

async function applyTopenrouterFacePassAssets(input: {
  content: ContentItem[]
  apiKey: string
  baseUrl?: string
  forceRefresh?: boolean
}): Promise<{
  content: ContentItem[]
  cachedKeys: string[]
}> {
  const imageEntries = input.content
    .map((item, index) => ({ item, index }))
    .filter((entry): entry is { item: Extract<ContentItem, { type: 'image_url' }>; index: number } => (
      entry.item.type === 'image_url' && !isTopenrouterAssetUri(entry.item.image_url.url)
    ))
  if (imageEntries.length === 0) {
    return { content: input.content, cachedKeys: [] }
  }

  const resolved = await mapWithConcurrency(
    imageEntries,
    ASSET_REGISTRATION_CONCURRENCY,
    async (entry, order) => {
      const result = await resolveTopenrouterImageToAssetUri({
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        imageUrl: entry.item.image_url.url,
        name: `seedance-${entry.item.role}-${order + 1}`,
        forceRefresh: input.forceRefresh,
      })
      return { index: entry.index, role: entry.item.role, ...result }
    },
  )

  const byIndex = new Map(resolved.map((entry) => [entry.index, entry]))
  const nextContent = input.content.map((item, index) => {
    const match = byIndex.get(index)
    if (!match || item.type !== 'image_url') return item
    return {
      ...item,
      image_url: { url: match.assetUri },
    }
  })
  const cachedKeys = resolved
    .filter((entry) => entry.fromCache && entry.cacheKey)
    .map((entry) => entry.cacheKey as string)
  return { content: nextContent, cachedKeys }
}

export async function generateTopenrouterVideo(params: TopenrouterVideoGenerateParams): Promise<GenerateResult> {
  const { model, body } = await buildTopenrouterVideoRequest(params)
  const config = await getProviderConfig(params.userId, params.options.provider)

  if (model.protocol === 'wan3') {
    const payload = await requestTopenrouter({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      path: TOPENROUTER_WAN3_CREATE_PATH,
      method: 'POST',
      body,
    })
    const output = asRecord(asRecord(payload)?.output)
    const taskId = readString(output?.task_id)
    if (!taskId) throw new Error('TOPENROUTER_VIDEO_TASK_ID_MISSING')
    return {
      success: true,
      async: true,
      requestId: taskId,
      externalId: formatTopenrouterExternalId({
        providerId: params.options.provider,
        modelId: model.modelId,
        taskId,
      }),
    }
  }

  const skipAssetFacePass = params.options.skipAssetFacePass === true
  const rawContent = body.content as ContentItem[]

  let effectiveBody = body
  let cachedKeys: string[] = []
  if (!skipAssetFacePass) {
    const facePass = await applyTopenrouterFacePassAssets({
      content: rawContent,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
    })
    effectiveBody = { ...body, content: facePass.content }
    cachedKeys = facePass.cachedKeys
  }

  let payload: unknown
  try {
    payload = await requestTopenrouter({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      path: TOPENROUTER_SEEDANCE_CREATE_PATH,
      method: 'POST',
      body: effectiveBody,
    })
  } catch (error) {
    if (!skipAssetFacePass && cachedKeys.length > 0 && isMissingAssetSubmissionError(error)) {
      evictTopenrouterImageAssetCache(cachedKeys)
      const refreshed = await applyTopenrouterFacePassAssets({
        content: rawContent,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        forceRefresh: true,
      })
      payload = await requestTopenrouter({
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        path: TOPENROUTER_SEEDANCE_CREATE_PATH,
        method: 'POST',
        body: { ...body, content: refreshed.content },
      })
    } else {
      throw error
    }
  }

  const taskId = readString(asRecord(payload)?.id)
  if (!taskId) throw new Error('TOPENROUTER_VIDEO_TASK_ID_MISSING')

  return {
    success: true,
    async: true,
    requestId: taskId,
    externalId: formatTopenrouterExternalId({
      providerId: params.options.provider,
      modelId: model.modelId,
      taskId,
    }),
  }
}
