import { getProviderConfig } from '@/lib/api-config'
import type { GenerateResult } from '@/lib/generators/base'
import {
  normalizeReferenceImagesForGeneration,
  normalizeToOriginalMediaUrl,
} from '@/lib/media/outbound-image'
import { getBopbopModelDefinition } from './catalog'
import { asRecord, readFiniteNumber, readString, requestBopbop } from './client'
import { formatBopbopExternalId } from './external-id'
import type { BopbopGenerateRequestOptions, BopbopModelDefinition } from './types'

export interface BopbopVideoGenerateParams {
  userId: string
  imageUrl: string
  prompt?: string
  options: BopbopGenerateRequestOptions
}

export interface BopbopVideoReference {
  type: 'image' | 'video' | 'audio'
  role: 'reference'
  source: string
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'])
const ALLOWED_INPUT_TASK_MODES = new Set(['auto', 'reference', 'edit'])

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(readString).filter(Boolean)
    : []
}

function assertNoArkAssetUris(values: readonly string[]): void {
  if (values.some((item) => /^asset:/i.test(item.trim()))) {
    throw new Error('BOPBOP_ASSET_URI_UNSUPPORTED: Ark asset:// URIs are not supported by bopbop')
  }
}

function assertPublicHttpsUrl(rawUrl: string, kind: 'IMAGE' | 'VIDEO' | 'AUDIO'): string {
  const trimmed = rawUrl.trim()
  if (/^asset:/i.test(trimmed)) {
    throw new Error('BOPBOP_ASSET_URI_UNSUPPORTED: Ark asset:// URIs are not supported by bopbop')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`BOPBOP_${kind}_URL_HTTPS_REQUIRED`)
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.username
    || parsed.password
    || !parsed.hostname
    || LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    throw new Error(`BOPBOP_${kind}_URL_HTTPS_REQUIRED`)
  }
  return parsed.href
}

async function normalizePublicHttpsMediaUrl(value: string, kind: 'VIDEO' | 'AUDIO'): Promise<string> {
  assertNoArkAssetUris([value])
  const normalized = await normalizeToOriginalMediaUrl(value)
  return assertPublicHttpsUrl(normalized, kind)
}

function normalizeResolution(
  rawResolution: string,
  model: BopbopModelDefinition,
): string | undefined {
  const normalized = rawResolution.trim()
  if (!normalized) return undefined
  const candidate = normalized.toLowerCase()
  if (!model.resolutions.includes(candidate)) {
    throw new Error(`BOPBOP_VIDEO_RESOLUTION_UNSUPPORTED: ${normalized}`)
  }
  return candidate
}

function normalizeSeconds(
  options: Record<string, unknown>,
  range: readonly [number, number],
): number | undefined {
  const rawSeconds = options.seconds
  const rawDuration = options.duration
  const hasSeconds = rawSeconds !== undefined && rawSeconds !== null && rawSeconds !== ''
  const hasDuration = rawDuration !== undefined && rawDuration !== null && rawDuration !== ''
  if (!hasSeconds && !hasDuration) return undefined

  const parsedSeconds = hasSeconds ? readFiniteNumber(rawSeconds) : undefined
  const parsedDuration = hasDuration ? readFiniteNumber(rawDuration) : undefined
  if (hasSeconds && hasDuration && parsedSeconds !== parsedDuration) {
    throw new Error('BOPBOP_VIDEO_DURATION_MISMATCH: seconds and duration must match')
  }

  const value = hasSeconds ? parsedSeconds : parsedDuration
  if (value === undefined || !Number.isInteger(value) || value === -1 || value < range[0] || value > range[1]) {
    throw new Error(`BOPBOP_VIDEO_DURATION_UNSUPPORTED: ${String(hasSeconds ? rawSeconds : rawDuration)}`)
  }
  return value
}

function normalizeAspectRatio(
  rawRatio: string,
  model: BopbopModelDefinition,
): string | undefined {
  const normalized = rawRatio.trim()
  if (!normalized) return undefined
  const lower = normalized.toLowerCase()
  if (lower === 'auto' || lower === 'adaptive') {
    if (!model.supportsAutoAspectRatio) {
      throw new Error(`BOPBOP_VIDEO_RATIO_UNSUPPORTED: ${normalized}`)
    }
    return 'Auto'
  }
  if (!model.aspectRatios.includes(normalized)) {
    throw new Error(`BOPBOP_VIDEO_RATIO_UNSUPPORTED: ${normalized}`)
  }
  return normalized
}

export async function buildBopbopVideoRequest(
  params: BopbopVideoGenerateParams,
): Promise<{ model: BopbopModelDefinition; body: Record<string, unknown> }> {
  const model = getBopbopModelDefinition(params.options.modelId, 'video')
  const options = params.options

  if (readString(params.imageUrl)) {
    throw new Error(`BOPBOP_VIDEO_FIRST_FRAME_UNSUPPORTED: ${model.modelId} does not support first_frame`)
  }
  if (readString(options.lastFrameImageUrl) || readString(options.generationMode).toLowerCase() === 'firstlastframe') {
    throw new Error(`BOPBOP_VIDEO_FIRST_LAST_FRAME_UNSUPPORTED: ${model.modelId} does not support first_last_frame`)
  }
  if (options.generateAudio === true || options.generate_audio === true || options.audio === true) {
    throw new Error(`BOPBOP_VIDEO_GENERATE_AUDIO_UNSUPPORTED: ${model.modelId} does not accept generate_audio`)
  }

  const prompt = readString(params.prompt) || readString(options.prompt)
  if (!prompt) {
    throw new Error('BOPBOP_VIDEO_PROMPT_REQUIRED')
  }
  if (model.maxPromptLength !== undefined && prompt.length > model.maxPromptLength) {
    throw new Error(`BOPBOP_VIDEO_PROMPT_TOO_LONG: max ${model.maxPromptLength} characters`)
  }

  const rawTaskMode = readString(
    options.taskMode ?? options.task_mode ?? options.omniReferenceTaskType ?? options.omni_reference_task_type,
  ).toLowerCase()
  if (rawTaskMode && !ALLOWED_INPUT_TASK_MODES.has(rawTaskMode)) {
    throw new Error(`BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED: ${rawTaskMode}`)
  }
  const taskMode: 'edit' | undefined = rawTaskMode === 'edit' ? 'edit' : undefined
  if (taskMode === 'edit' && !model.supportedTaskModes?.includes('edit')) {
    const supportedModes = model.supportedTaskModes?.length
      ? model.supportedTaskModes.join(', ')
      : 'none'
    throw new Error(
      `BOPBOP_SEEDANCE_TASK_MODE_UNSUPPORTED: ${model.modelId} does not support edit (supportedTaskModes: ${supportedModes})`,
    )
  }

  const resolution = normalizeResolution(readString(options.resolution), model)
  if (taskMode === 'edit' && resolution && !model.editResolutions?.includes(resolution)) {
    throw new Error(`BOPBOP_VIDEO_EDIT_RESOLUTION_UNSUPPORTED: ${resolution}`)
  }

  const seconds = model.durationRange ? normalizeSeconds(options, model.durationRange) : undefined
  const ratioInput = readString(options.aspectRatio) || readString(options.aspect_ratio) || readString(options.ratio)
  const aspectRatio = taskMode === 'edit'
    ? undefined
    : normalizeAspectRatio(ratioInput, model)

  const rawReferenceImages = stringArray(options.referenceImages ?? options.reference_images)
  const rawReferenceVideos = stringArray(options.videos ?? options.referenceVideos ?? options.reference_videos)
  const rawReferenceAudios = stringArray(options.audios ?? options.referenceAudios ?? options.reference_audios)

  assertNoArkAssetUris([...rawReferenceImages, ...rawReferenceVideos, ...rawReferenceAudios])

  if (taskMode === 'edit') {
    if (rawReferenceImages.length > 0 || rawReferenceAudios.length > 0) {
      throw new Error('BOPBOP_VIDEO_EDIT_NON_VIDEO_REFERENCES_FORBIDDEN: edit accepts only 1 video and 0 image/audio')
    }
    if (rawReferenceVideos.length !== 1) {
      throw new Error('BOPBOP_VIDEO_EDIT_SINGLE_VIDEO_REQUIRED: edit requires exactly 1 reference video')
    }
  }

  if (resolution && model.videoReferenceForbiddenResolutions?.includes(resolution) && rawReferenceVideos.length > 0) {
    throw new Error(`BOPBOP_VIDEO_REFERENCE_RESOLUTION_FORBIDDEN: ${resolution} does not support video references`)
  }

  if (model.maxReferenceImages !== undefined && rawReferenceImages.length > model.maxReferenceImages) {
    throw new Error(`BOPBOP_VIDEO_REFERENCE_IMAGES_LIMIT: ${rawReferenceImages.length}`)
  }
  if (model.maxReferenceVideos !== undefined && rawReferenceVideos.length > model.maxReferenceVideos) {
    throw new Error(`BOPBOP_VIDEO_REFERENCE_VIDEOS_LIMIT: ${rawReferenceVideos.length}`)
  }
  if (model.maxReferenceAudios !== undefined && rawReferenceAudios.length > model.maxReferenceAudios) {
    throw new Error(`BOPBOP_VIDEO_REFERENCE_AUDIOS_LIMIT: ${rawReferenceAudios.length}`)
  }
  const totalReferences = rawReferenceImages.length + rawReferenceVideos.length + rawReferenceAudios.length
  if (model.maxTotalReferences !== undefined && totalReferences > model.maxTotalReferences) {
    throw new Error(`BOPBOP_VIDEO_REFERENCE_TOTAL_LIMIT: ${totalReferences}`)
  }

  const normalizedImages = rawReferenceImages.length > 0
    ? (await normalizeReferenceImagesForGeneration(rawReferenceImages, {
        context: { provider: options.provider, modelId: model.modelId },
        onIssue: (issue) => {
          throw new Error(`BOPBOP_VIDEO_REFERENCE_IMAGE_INVALID[${issue.index + 1}]: ${issue.message}`)
        },
      })).map((url) => assertPublicHttpsUrl(url, 'IMAGE'))
    : []
  const normalizedVideos = await Promise.all(
    rawReferenceVideos.map((url) => normalizePublicHttpsMediaUrl(url, 'VIDEO')),
  )
  const normalizedAudios = await Promise.all(
    rawReferenceAudios.map((url) => normalizePublicHttpsMediaUrl(url, 'AUDIO')),
  )

  const references: BopbopVideoReference[] = [
    ...normalizedImages.map((source) => ({ type: 'image' as const, role: 'reference' as const, source })),
    ...normalizedVideos.map((source) => ({ type: 'video' as const, role: 'reference' as const, source })),
    ...normalizedAudios.map((source) => ({ type: 'audio' as const, role: 'reference' as const, source })),
  ]

  return {
    model,
    body: {
      model: model.modelId,
      prompt,
      ...(taskMode ? { task_mode: taskMode } : {}),
      ...(typeof seconds === 'number' ? { seconds } : {}),
      ...(resolution ? { resolution } : {}),
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      ...(references.length > 0 ? { references } : {}),
    },
  }
}

export async function generateBopbopVideo(params: BopbopVideoGenerateParams): Promise<GenerateResult> {
  const { model, body } = await buildBopbopVideoRequest(params)
  const config = await getProviderConfig(params.userId, params.options.provider)
  const payload = await requestBopbop({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    path: '/v1/videos',
    method: 'POST',
    body,
    timeoutMs: 180_000,
  })
  const taskId = readString(asRecord(payload)?.id)
  if (!taskId) {
    throw new Error('BOPBOP_VIDEO_TASK_ID_MISSING')
  }

  return {
    success: true,
    async: true,
    requestId: taskId,
    externalId: formatBopbopExternalId({
      type: 'VIDEO',
      providerId: params.options.provider,
      modelId: model.modelId,
      taskId,
    }),
  }
}
