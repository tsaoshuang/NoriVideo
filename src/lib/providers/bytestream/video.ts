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
import { readExplicitPromptExtend, resolveWanPromptExtend } from '@/lib/video/wan-prompt-extend'
import {
  evictBytestreamImageAssetCache,
  isBytestreamAssetUri,
  resolveBytestreamImageToAssetUri,
} from './assets'
import { getBytestreamModelDefinition, type BytestreamModelDefinition } from './catalog'
import { BytestreamHttpError, asRecord, readFiniteNumber, readString, requestBytestream } from './client'
import { formatBytestreamExternalId } from './external-id'
import type { BytestreamGenerateRequestOptions, BytestreamOmniReferenceTaskType } from './types'

export interface BytestreamVideoGenerateParams {
  userId: string
  imageUrl: string
  prompt?: string
  options: BytestreamGenerateRequestOptions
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

const OMNI_TASK_TYPES = new Set<BytestreamOmniReferenceTaskType>(['auto', 'reference', 'edit', 'extend'])
const HAPPYWAN_OUTPUT_FORMATS = new Set(['mp4', 'mov'])
const ASSET_REGISTRATION_CONCURRENCY = 3

const BYTESTREAM_SEEDANCE_CREATE_PATH = '/api/v3/contents/generations/tasks'
const BYTESTREAM_WAN_CREATE_PATH = '/api/v1/services/aigc/video-generation/video-synthesis'

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(readString).filter(Boolean) : []
}

function resolveBooleanAudio(options: BytestreamGenerateRequestOptions): boolean {
  if (typeof options.generateAudio === 'boolean') return options.generateAudio
  if (typeof options.generate_audio === 'boolean') return options.generate_audio
  if (typeof options.audio === 'boolean') return options.audio
  return true
}

function resolveBooleanOption(primary: unknown, fallback: unknown): boolean | undefined {
  if (typeof primary === 'boolean') return primary
  if (typeof fallback === 'boolean') return fallback
  return undefined
}

async function normalizeMediaReference(value: string, modelKey: string, kind: 'VIDEO' | 'AUDIO'): Promise<string> {
  try {
    return await normalizeSeedanceMediaReference(value, modelKey)
  } catch (error) {
    if (error instanceof Error && error.message === 'SEEDANCE_MEDIA_URL_PUBLIC_REQUIRED') {
      throw new Error(`BYTESTREAM_${kind}_URL_PUBLIC_REQUIRED`)
    }
    throw error
  }
}

async function normalizeWanImageUrl(value: string): Promise<string> {
  const trimmed = value.trim()
  if (/^oss:\/\//i.test(trimmed)) return trimmed
  return await normalizeToPublicImageUrlForGeneration(trimmed)
}

async function normalizeWanReferenceImages(
  values: readonly string[],
  provider: string,
  modelId: string,
): Promise<string[]> {
  const ossEntries = new Map<number, string>()
  const regularEntries: Array<{ index: number; value: string }> = []
  values.forEach((value, index) => {
    const trimmed = value.trim()
    if (/^oss:\/\//i.test(trimmed)) {
      ossEntries.set(index, trimmed)
    } else {
      regularEntries.push({ index, value: trimmed })
    }
  })

  const normalizedRegular = regularEntries.length > 0
    ? await normalizeReferenceImagesForGeneration(
        regularEntries.map((entry) => entry.value),
        {
          context: { provider, modelId },
          onIssue: (issue) => {
            const originalIndex = regularEntries[issue.index]?.index ?? issue.index
            throw new Error(`BYTESTREAM_VIDEO_REFERENCE_IMAGE_INVALID[${originalIndex + 1}]: ${issue.message}`)
          },
        },
      )
    : []

  const results = new Array<string>(values.length)
  regularEntries.forEach((entry, regularIndex) => {
    results[entry.index] = normalizedRegular[regularIndex]
  })
  for (const [index, url] of ossEntries) {
    results[index] = url
  }
  return results
}

async function normalizeWanMediaUrl(value: string, kind: 'VIDEO' | 'AUDIO' | 'FILE'): Promise<string> {
  const trimmed = value.trim()
  if (/^oss:\/\//i.test(trimmed)) return trimmed
  const normalized = await normalizeToOriginalMediaUrl(trimmed)
  if (!/^(?:https?:\/\/|data:|oss:\/\/)/i.test(normalized)) {
    throw new Error(`BYTESTREAM_${kind}_URL_PUBLIC_REQUIRED`)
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
  if (error instanceof BytestreamHttpError) {
    if (error.errorCode && /notfound\.asset_id/i.test(error.errorCode)) return true
  }
  const message = error instanceof Error ? error.message : String(error || '')
  return /NotFound\.asset_id/i.test(message)
    || /asset not found/i.test(message)
    || /asset unavailable/i.test(message)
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
    throw new Error(`BYTESTREAM_VIDEO_DURATION_UNSUPPORTED: ${String(value)}`)
  }
  if (allowAdaptiveDuration && parsed === -1) return -1
  if (parsed < range[0] || parsed > range[1]) {
    throw new Error(`BYTESTREAM_VIDEO_DURATION_UNSUPPORTED: ${String(value)}`)
  }
  return parsed
}

async function buildBytestreamWanFamilyVideoRequest(
  params: BytestreamVideoGenerateParams,
  model: BytestreamModelDefinition,
): Promise<{ model: BytestreamModelDefinition; body: Record<string, unknown> }> {
  const isHappywan = model.protocol === 'happywan'
  const prompt = readString(params.prompt) || readString(params.options.prompt)
  if (model.maxPromptLength !== undefined && prompt.length > model.maxPromptLength) {
    throw new Error(`BYTESTREAM_VIDEO_PROMPT_TOO_LONG: max ${model.maxPromptLength} characters`)
  }

  const firstFrame = readString(params.imageUrl)
  const lastFrame = readString(params.options.lastFrameImageUrl ?? params.options.last_frame_image_url)
  if (lastFrame && !model.supportsFirstLastFrame) {
    throw new Error(`BYTESTREAM_VIDEO_LAST_FRAME_UNSUPPORTED: ${model.modelId}`)
  }
  if (lastFrame && !firstFrame && !model.allowsStandaloneLastFrame) {
    throw new Error('BYTESTREAM_VIDEO_FIRST_FRAME_REQUIRED')
  }

  const referenceImageUrls = stringArray(params.options.referenceImages ?? params.options.reference_images)
  if (referenceImageUrls.length > model.maxReferenceImages) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_IMAGES_LIMIT: ${referenceImageUrls.length}`)
  }
  const referenceVideoUrls = stringArray(
    params.options.videos ?? params.options.referenceVideos ?? params.options.reference_videos,
  )
  if (referenceVideoUrls.length > model.maxReferenceVideos) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_VIDEOS_LIMIT: ${referenceVideoUrls.length}`)
  }
  const referenceAudioUrls = stringArray(
    params.options.audios ?? params.options.referenceAudios ?? params.options.reference_audios,
  )
  if (referenceAudioUrls.length > model.maxReferenceAudios) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_AUDIOS_LIMIT: ${referenceAudioUrls.length}`)
  }
  const fileUrls = stringArray(params.options.files)
  const linkUrls = stringArray(params.options.links)
  if (isHappywan && (fileUrls.length > 0 || linkUrls.length > 0)) {
    throw new Error('BYTESTREAM_HAPPYWAN_FILE_LINK_UNSUPPORTED')
  }
  if (!isHappywan) {
    if (fileUrls.length > 1) throw new Error(`BYTESTREAM_WAN_FILES_LIMIT: ${fileUrls.length}`)
    if (linkUrls.length > 1) throw new Error(`BYTESTREAM_WAN_LINKS_LIMIT: ${linkUrls.length}`)
    if (fileUrls.length > 0 && linkUrls.length > 0) {
      throw new Error('BYTESTREAM_WAN_FILE_LINK_CONFLICT: file and link cannot be used together')
    }
  }

  const hasFirstLastFrame = Boolean(firstFrame || lastFrame)
  const hasReferenceMedia = referenceImageUrls.length > 0
    || referenceVideoUrls.length > 0
    || referenceAudioUrls.length > 0
    || fileUrls.length > 0
    || linkUrls.length > 0
  if (hasFirstLastFrame && hasReferenceMedia) {
    throw new Error('BYTESTREAM_WAN_MEDIA_MODE_CONFLICT: first_frame/last_frame cannot be combined with reference media')
  }

  const totalMediaCount = (firstFrame ? 1 : 0)
    + (lastFrame ? 1 : 0)
    + referenceImageUrls.length
    + referenceVideoUrls.length
    + referenceAudioUrls.length
    + fileUrls.length
    + linkUrls.length
  if (totalMediaCount > model.maxTotalReferences) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_TOTAL_LIMIT: ${totalMediaCount}`)
  }
  if (!prompt && !hasFirstLastFrame && !hasReferenceMedia) {
    throw new Error('BYTESTREAM_VIDEO_CONTENT_REQUIRED')
  }

  let referenceTaskType: BytestreamOmniReferenceTaskType | '' = ''
  if (isHappywan) {
    const rawTaskType = readString(
      params.options.omniReferenceTaskType
        ?? params.options.reference_task_type
        ?? params.options.omni_reference_task_type,
    ).toLowerCase()
    if (rawTaskType && !OMNI_TASK_TYPES.has(rawTaskType as BytestreamOmniReferenceTaskType)) {
      throw new Error(`BYTESTREAM_HAPPYWAN_REFERENCE_TASK_TYPE_UNSUPPORTED: ${rawTaskType}`)
    }
    referenceTaskType = rawTaskType as BytestreamOmniReferenceTaskType | ''
    if ((referenceTaskType === 'edit' || referenceTaskType === 'extend') && referenceVideoUrls.length === 0) {
      throw new Error(`BYTESTREAM_HAPPYWAN_${referenceTaskType.toUpperCase()}_VIDEO_REQUIRED`)
    }
  }

  const audio = resolveBooleanAudio(params.options)
  const resolution = readString(params.options.resolution)
  const resolvedResolution = resolution
    ? pickAllowedCaseInsensitive(resolution, model.resolutions, 'BYTESTREAM_VIDEO_RESOLUTION_UNSUPPORTED')
    : '720P'
  const requestedRatio = pickAllowed(
    readString(params.options.aspectRatio) || readString(params.options.aspect_ratio) || readString(params.options.ratio),
    model.ratios,
    'BYTESTREAM_VIDEO_RATIO_UNSUPPORTED',
  )
  const requestedDuration = normalizeDuration(params.options.duration, model.durationRange, true)

  const effectiveRatio = isHappywan && (referenceTaskType === 'edit' || referenceTaskType === 'extend')
    ? 'adaptive'
    : requestedRatio
  const effectiveDuration = isHappywan && referenceTaskType === 'edit'
    ? -1
    : requestedDuration

  const watermark = typeof params.options.watermark === 'boolean'
    ? params.options.watermark
    : undefined

  let seed: number | undefined
  let promptExtend: boolean | undefined
  let returnLastFrame: boolean | undefined
  let outputFormat: string | undefined

  if (isHappywan) {
    returnLastFrame = resolveBooleanOption(params.options.returnLastFrame, params.options.return_last_frame)
    const rawOutputFormat = readString(params.options.outputFormat ?? params.options.output_format).toLowerCase()
    if (rawOutputFormat && !HAPPYWAN_OUTPUT_FORMATS.has(rawOutputFormat)) {
      throw new Error(`BYTESTREAM_HAPPYWAN_OUTPUT_FORMAT_UNSUPPORTED: ${rawOutputFormat}`)
    }
    outputFormat = rawOutputFormat || undefined
  } else {
    if (params.options.seed !== undefined && params.options.seed !== null && params.options.seed !== '') {
      const parsedSeed = readFiniteNumber(params.options.seed)
      if (
        parsedSeed === undefined
        || !Number.isInteger(parsedSeed)
        || (parsedSeed !== -1 && (parsedSeed < 0 || parsedSeed > 2_147_483_647))
      ) {
        throw new Error(`BYTESTREAM_VIDEO_SEED_UNSUPPORTED: ${String(params.options.seed)}`)
      }
      seed = parsedSeed
    }

    const hasFileOrLink = fileUrls.length > 0 || linkUrls.length > 0
    const explicitPromptExtend = readExplicitPromptExtend(params.options)
    if (hasFileOrLink && explicitPromptExtend === false) {
      throw new Error('BYTESTREAM_WAN_PROMPT_EXTEND_FORBIDDEN_WITH_FILE_LINK')
    }
    promptExtend = hasFileOrLink
      ? explicitPromptExtend
      : resolveWanPromptExtend({
          modelKey: model.modelId,
          sources: [params.options],
          supported: true,
        })
  }

  const media: WanMediaItem[] = []
  if (firstFrame) {
    media.push({
      type: 'first_frame',
      url: await normalizeWanImageUrl(firstFrame),
    })
  }
  if (lastFrame) {
    media.push({
      type: 'last_frame',
      url: await normalizeWanImageUrl(lastFrame),
    })
  }
  if (referenceImageUrls.length > 0) {
    const normalizedImages = await normalizeWanReferenceImages(
      referenceImageUrls,
      params.options.provider,
      model.modelId,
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
    ...(isHappywan && referenceTaskType ? { reference_task_type: referenceTaskType } : {}),
    ...(resolvedResolution ? { resolution: resolvedResolution } : {}),
    ...(effectiveRatio ? { ratio: effectiveRatio } : {}),
    ...(typeof effectiveDuration === 'number' ? { duration: effectiveDuration } : {}),
    audio,
    ...(typeof seed === 'number' ? { seed } : {}),
    ...(typeof promptExtend === 'boolean' ? { prompt_extend: promptExtend } : {}),
    ...(typeof returnLastFrame === 'boolean' ? { return_last_frame: returnLastFrame } : {}),
    ...(outputFormat ? { output_format: outputFormat } : {}),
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

export async function buildBytestreamVideoRequest(
  params: BytestreamVideoGenerateParams,
): Promise<{ model: BytestreamModelDefinition; body: Record<string, unknown> }> {
  const model = getBytestreamModelDefinition(params.options.modelId, 'video')
  if (model.protocol === 'wan3' || model.protocol === 'happywan') {
    return await buildBytestreamWanFamilyVideoRequest(params, model)
  }

  const prompt = readString(params.prompt) || readString(params.options.prompt)
  const firstFrame = readString(params.imageUrl)
  const lastFrame = readString(params.options.lastFrameImageUrl ?? params.options.last_frame_image_url)
  if (lastFrame && !model.supportsFirstLastFrame) {
    throw new Error(`BYTESTREAM_VIDEO_LAST_FRAME_UNSUPPORTED: ${model.modelId}`)
  }
  if (lastFrame && !firstFrame) throw new Error('BYTESTREAM_VIDEO_FIRST_FRAME_REQUIRED')

  const referenceImageUrls = stringArray(params.options.referenceImages ?? params.options.reference_images)
  if (referenceImageUrls.length > model.maxReferenceImages) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_IMAGES_LIMIT: ${referenceImageUrls.length}`)
  }
  const referenceVideoUrls = stringArray(
    params.options.videos ?? params.options.referenceVideos ?? params.options.reference_videos,
  )
  if (referenceVideoUrls.length > model.maxReferenceVideos) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_VIDEOS_LIMIT: ${referenceVideoUrls.length}`)
  }
  const referenceAudioUrls = stringArray(
    params.options.audios ?? params.options.referenceAudios ?? params.options.reference_audios,
  )
  if (referenceAudioUrls.length > model.maxReferenceAudios) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_AUDIOS_LIMIT: ${referenceAudioUrls.length}`)
  }
  const totalReferences = (firstFrame ? 1 : 0)
    + (lastFrame ? 1 : 0)
    + referenceImageUrls.length
    + referenceVideoUrls.length
    + referenceAudioUrls.length
  if (totalReferences > model.maxTotalReferences) {
    throw new Error(`BYTESTREAM_VIDEO_REFERENCE_TOTAL_LIMIT: ${totalReferences}`)
  }
  if (!prompt && !firstFrame && !referenceImageUrls.length && !referenceVideoUrls.length && !referenceAudioUrls.length) {
    throw new Error('BYTESTREAM_VIDEO_CONTENT_REQUIRED')
  }

  const hasFirstLastFrame = Boolean(firstFrame || lastFrame)
  const hasReferenceVideo = referenceVideoUrls.length > 0
  const rawRequestedTaskType = readString(
    params.options.omniReferenceTaskType ?? params.options.omni_reference_task_type,
  ).toLowerCase()
  if (rawRequestedTaskType && !OMNI_TASK_TYPES.has(rawRequestedTaskType as BytestreamOmniReferenceTaskType)) {
    throw new Error(`BYTESTREAM_SEEDANCE_OMNI_REFERENCE_TASK_TYPE_UNSUPPORTED: ${rawRequestedTaskType}`)
  }
  const omniReferenceTaskType: Exclude<BytestreamOmniReferenceTaskType, 'auto'> | '' =
    rawRequestedTaskType && rawRequestedTaskType !== 'auto'
      ? rawRequestedTaskType as Exclude<BytestreamOmniReferenceTaskType, 'auto'>
      : ''
  if ((omniReferenceTaskType === 'edit' || omniReferenceTaskType === 'extend') && !hasReferenceVideo) {
    throw new Error(`BYTESTREAM_SEEDANCE_${omniReferenceTaskType.toUpperCase()}_VIDEO_REQUIRED`)
  }

  const generateAudio = model.supportsGenerateAudio ? resolveBooleanAudio(params.options) : undefined
  const resolution = readString(params.options.resolution)
  const resolvedResolution = resolution
    ? pickAllowed(resolution.toLowerCase(), model.resolutions, 'BYTESTREAM_VIDEO_RESOLUTION_UNSUPPORTED')
    : '720p'
  const requestedRatio = pickAllowed(
    readString(params.options.aspectRatio) || readString(params.options.aspect_ratio) || readString(params.options.ratio),
    model.ratios,
    'BYTESTREAM_VIDEO_RATIO_UNSUPPORTED',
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

async function applyBytestreamFacePassAssets(input: {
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
      entry.item.type === 'image_url' && !isBytestreamAssetUri(entry.item.image_url.url)
    ))
  if (imageEntries.length === 0) {
    return { content: input.content, cachedKeys: [] }
  }

  const resolved = await mapWithConcurrency(
    imageEntries,
    ASSET_REGISTRATION_CONCURRENCY,
    async (entry, order) => {
      const result = await resolveBytestreamImageToAssetUri({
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

export async function generateBytestreamVideo(params: BytestreamVideoGenerateParams): Promise<GenerateResult> {
  const { model, body } = await buildBytestreamVideoRequest(params)
  const config = await getProviderConfig(params.userId, params.options.provider)

  if (model.protocol === 'wan3' || model.protocol === 'happywan') {
    const payload = await requestBytestream({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      path: BYTESTREAM_WAN_CREATE_PATH,
      method: 'POST',
      body,
    })
    const output = asRecord(asRecord(payload)?.output)
    const taskId = readString(output?.task_id)
    if (!taskId) throw new Error('BYTESTREAM_VIDEO_TASK_ID_MISSING')
    return {
      success: true,
      async: true,
      requestId: taskId,
      externalId: formatBytestreamExternalId({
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
    const facePass = await applyBytestreamFacePassAssets({
      content: rawContent,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
    })
    effectiveBody = { ...body, content: facePass.content }
    cachedKeys = facePass.cachedKeys
  }

  let payload: unknown
  try {
    payload = await requestBytestream({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      path: BYTESTREAM_SEEDANCE_CREATE_PATH,
      method: 'POST',
      body: effectiveBody,
    })
  } catch (error) {
    if (!skipAssetFacePass && cachedKeys.length > 0 && isMissingAssetSubmissionError(error)) {
      evictBytestreamImageAssetCache(cachedKeys)
      const refreshed = await applyBytestreamFacePassAssets({
        content: rawContent,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        forceRefresh: true,
      })
      payload = await requestBytestream({
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
        path: BYTESTREAM_SEEDANCE_CREATE_PATH,
        method: 'POST',
        body: { ...body, content: refreshed.content },
      })
    } else {
      throw error
    }
  }

  const taskId = readString(asRecord(payload)?.id)
  if (!taskId) throw new Error('BYTESTREAM_VIDEO_TASK_ID_MISSING')

  return {
    success: true,
    async: true,
    requestId: taskId,
    externalId: formatBytestreamExternalId({
      providerId: params.options.provider,
      modelId: model.modelId,
      taskId,
    }),
  }
}
