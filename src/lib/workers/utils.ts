import sharp from 'sharp'
import { type Job } from 'bullmq'
import { createScopedLogger } from '@/lib/logging/core'
import { withLogContext } from '@/lib/logging/context'
import { generateImage, generateVideo } from '@/lib/generator-api'
import { generateLipSync } from '@/lib/lipsync'
import { pollAsyncTask, type PollResult } from '@/lib/async-poll'
import { getObjectBuffer, getSignedUrl, toFetchableUrl } from '@/lib/storage'
import { initializeFonts, createLabelSVG } from '@/lib/fonts'
import { processMediaResult } from '@/lib/media-process'
import {
  normalizeReferenceImagesForGeneration,
  normalizeToPublicImageUrlForGeneration,
} from '@/lib/media/outbound-image'
import { getCapabilityOptionFields, resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'
import {
  getProjectModelConfig,
  getUserModelConfig,
  resolveModelCapabilityGenerationOptions,
  resolveProjectModelCapabilityGenerationOptions,
} from '@/lib/config-service'
import { TaskTerminatedError } from '@/lib/task/errors'
import { AsyncTimeoutError, withAsyncTimeout } from '@/lib/async-timeout'
import { isTaskActive, trySetTaskExternalId } from '@/lib/task/service'
import { type TaskJobData } from '@/lib/task/types'
import { reportTaskProgress } from './shared'
import { prisma } from '@/lib/prisma'
import { pickVideoResultMetadata, type VideoResultMetadata } from '@/lib/video-result'
import { assertSeedanceAssetOwnership } from '@/lib/novel-promotion/seedance-asset-ownership'
import { isBopbopModelKey } from '@/lib/canvas/generator-options'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import { resolveEffectiveRoute } from '@/lib/platform-services/model-selection'

const DEFAULT_POLL_TIMEOUT_MS = Number.parseInt(process.env.WORKER_EXTERNAL_TIMEOUT_MS || String(20 * 60 * 1000), 10)
const DEFAULT_POLL_INTERVAL_MS = Number.parseInt(process.env.WORKER_EXTERNAL_POLL_MS || '3000', 10)

/**
 * 仅允许带 NAMESPACE:TYPE:... 前缀的标准异步 externalId 走重启续接轮询，
 * 避免同步提供商写入的裸 requestId 触发 async-poll 解析失败。
 */
export function isResumableAsyncExternalId(externalId: string | null | undefined): externalId is string {
  if (typeof externalId !== 'string') return false
  const trimmed = externalId.trim()
  return /^[A-Z0-9_-]+:[A-Z0-9_-]+:.+/.test(trimmed)
}

/**
 * 查询 DB 中任务是否已有 externalId（服务重启后续接轮询用，避免重复提交外部 API）
 */
export async function getTaskExistingExternalId(taskId: string): Promise<string | null> {
  // A failed lookup must never be treated as permission to submit another paid job.
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { externalId: true },
  })
  return task?.externalId?.trim() || null
}

function scopedWorkerUtilLogger(job: Job<TaskJobData>, action: string) {
  return createScopedLogger({
    module: 'worker.utils',
    action,
    requestId: job.data.trace?.requestId || undefined,
    taskId: job.data.taskId,
    projectId: job.data.projectId,
    userId: job.data.userId,
  })
}

export function parseJsonArray(value: unknown): string[] {
  if (!value) return []
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  if (typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

export async function assertTaskActive(job: Job<TaskJobData>, stage: string) {
  const active = await isTaskActive(job.data.taskId)
  if (active) return
  throw new TaskTerminatedError(job.data.taskId, `Task terminated during ${stage}`)
}

function normalizeExternalId(result: {
  async?: boolean
  externalId?: string
  requestId?: string
  endpoint?: string
}, mediaType: 'IMAGE' | 'VIDEO') {
  if (!result.async) return null
  const externalId = typeof result.externalId === 'string' ? result.externalId.trim() : ''
  if (externalId) return externalId
  throw new Error(`ASYNC_EXTERNAL_ID_MISSING: async ${mediaType} task returned without standard externalId`)
}

const BOPBOP_STATUS_404_MAX_ATTEMPTS = 6
const BOPBOP_STATUS_404_WINDOW_MS = 90_000

export async function waitExternalResult(
  job: Job<TaskJobData>,
  externalId: string,
  userId: string,
  opts?: { timeoutMs?: number; intervalMs?: number; progressStart?: number; progressEnd?: number },
) {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS
  const isBopbop = externalId.startsWith('BOPBOP:VIDEO:')
  const intervalMs = isBopbop ? 5_000 : opts?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS
  let backoff = intervalMs
  let consecutiveStatus404 = 0
  let status404StartedAt: number | null = null
  let lastStatus404Error: string | undefined
  const progressStart = opts?.progressStart ?? 40
  const progressEnd = opts?.progressEnd ?? 90
  const startAt = Date.now()
  const logger = scopedWorkerUtilLogger(job, 'worker.external.poll')

  const throwBopbopStatus404NotFound = (errorText: string | undefined, status404ElapsedMs: number): never => {
    const message = `NOT_FOUND: ${errorText || 'BOPBOP_HTTP_ERROR(404): Not Found'}`
    logger.error({
      message,
      errorCode: 'NOT_FOUND',
      retryable: false,
      durationMs: Date.now() - startAt,
      details: {
        externalId,
        stage: 'status_poll',
        consecutiveStatus404,
        status404ElapsedMs,
      },
    })
    throw new Error(message)
  }

  logger.info({
    message: 'external poll started',
    details: {
      externalId,
      timeoutMs,
      intervalMs,
    },
  })

  await trySetTaskExternalId(job.data.taskId, externalId)

  while (Date.now() - startAt <= timeoutMs) {
    if (isBopbop && status404StartedAt !== null) {
      const status404ElapsedMs = Date.now() - status404StartedAt
      if (status404ElapsedMs >= BOPBOP_STATUS_404_WINDOW_MS) {
        throwBopbopStatus404NotFound(lastStatus404Error, status404ElapsedMs)
      }
    }
    await assertTaskActive(job, 'polling_external')
    let status: PollResult
    try {
      status = await withAsyncTimeout(
        (signal) => pollAsyncTask(externalId, userId, signal),
        60_000,
        'EXTERNAL_STATUS_QUERY_TIMEOUT: 上游任务状态查询超时，请重试',
      )
    } catch (error) {
      if (error instanceof AsyncTimeoutError) {
        status = { status: 'pending', transient: isBopbop }
      } else {
        throw error
      }
    }

    if (status.status === 'completed') {
      const url = status.resultUrl || status.imageUrl || status.videoUrl
      if (!url) {
        throw new Error(`External task completed but no result URL: ${externalId}`)
      }
      const videoBuffer = await status.downloadVideo?.(() => assertTaskActive(job, 'video_download'))
      if (videoBuffer) await assertTaskActive(job, 'video_download_complete')
      logger.info({
        message: 'external poll completed',
        durationMs: Date.now() - startAt,
        details: {
          externalId,
        },
      })
      return {
        url,
        ...(videoBuffer ? { videoBuffer } : {}),
        imageUrls: status.imageUrls,
        status,
        ...pickVideoResultMetadata(status),
        ...(status.downloadHeaders ? { downloadHeaders: status.downloadHeaders } : {}),
      }
    }

    if (status.status === 'failed') {
      logger.error({
        message: status.error || 'external task failed',
        errorCode: 'EXTERNAL_ERROR',
        retryable: true,
        durationMs: Date.now() - startAt,
        details: {
          externalId,
        },
      })
      throw new Error(status.error || `External task failed: ${externalId}`)
    }

    if (isBopbop && status.httpStatus === 404) {
      consecutiveStatus404 += 1
      lastStatus404Error = status.error
      if (status404StartedAt === null) status404StartedAt = Date.now()
      const status404ElapsedMs = Date.now() - status404StartedAt
      if (consecutiveStatus404 >= BOPBOP_STATUS_404_MAX_ATTEMPTS || status404ElapsedMs >= BOPBOP_STATUS_404_WINDOW_MS) {
        throwBopbopStatus404NotFound(lastStatus404Error, status404ElapsedMs)
      }
    } else {
      consecutiveStatus404 = 0
      status404StartedAt = null
      lastStatus404Error = undefined
    }

    const elapsed = Date.now() - startAt
    const ratio = Math.max(0, Math.min(1, elapsed / timeoutMs))
    const progress = progressStart + Math.floor((progressEnd - progressStart) * ratio)
    await reportTaskProgress(job, progress, { stage: 'polling_external', externalId })
    await assertTaskActive(job, 'polling_external_wait')
    const delay = status.transient ? Math.max(intervalMs, status.retryAfterMs ?? backoff) : intervalMs
    backoff = status.transient ? Math.min(backoff * 2, 30_000) : intervalMs
    if (isBopbop && status.httpStatus === 404 && status404StartedAt !== null) {
      const nextStatus404ElapsedMs = Date.now() - status404StartedAt + delay
      if (nextStatus404ElapsedMs >= BOPBOP_STATUS_404_WINDOW_MS) {
        throwBopbopStatus404NotFound(lastStatus404Error, Date.now() - status404StartedAt)
      }
    }
    if (Date.now() - startAt + delay > timeoutMs) break
    await sleep(delay)
  }

  logger.error({
    message: 'external task polling timeout',
    errorCode: 'GENERATION_TIMEOUT',
    retryable: true,
    durationMs: Date.now() - startAt,
    details: {
      externalId,
      timeoutMs,
    },
  })
  throw new Error(`External task polling timeout (${Math.round(timeoutMs / 1000)}s): ${externalId}`)
}

export async function resolveImageSourceFromGeneration(
  job: Job<TaskJobData>,
  params: {
    userId: string
    modelId: string
    prompt: string
    options?: {
      referenceImages?: string[]
      editMode?: 'inpaint'
      maskImage?: string
      aspectRatio?: string
      resolution?: string
      quality?: 'low' | 'medium' | 'high'
      size?: string
      provider?: string
    }
    allowTaskExternalIdResume?: boolean
    pollProgress?: { start?: number; end?: number }
  },
): Promise<string> {
  const logger = scopedWorkerUtilLogger(job, 'worker.image.generate_source')
  const startedAt = Date.now()
  const allowTaskExternalIdResume = params.allowTaskExternalIdResume !== false

  // 服务重启续接：若 DB 中已有可轮询的标准 externalId，直接恢复轮询，不重新提交外部 API
  if (allowTaskExternalIdResume) {
    const resumeExternalId = await getTaskExistingExternalId(job.data.taskId)
    if (isResumableAsyncExternalId(resumeExternalId)) {
      logger.info({
        message: 'image source generation resumed from existing external id',
        details: { externalId: resumeExternalId },
      })
      const polled = await waitExternalResult(job, resumeExternalId, params.userId, {
        progressStart: params.pollProgress?.start ?? 40,
        progressEnd: params.pollProgress?.end ?? 92,
      })
      return polled.url
    }
  }

  logger.info({
    message: 'image source generation started',
    provider: params.options?.provider || undefined,
    details: {
      model: params.modelId,
    },
  })

  const runtimeSelections: Record<string, string | number | boolean> = {}
  const jobPayloadObj = (job.data.payload && typeof job.data.payload === 'object' && !Array.isArray(job.data.payload))
    ? job.data.payload as Record<string, unknown>
    : {}
  const jobGenOpts = (jobPayloadObj.generationOptions && typeof jobPayloadObj.generationOptions === 'object' && !Array.isArray(jobPayloadObj.generationOptions))
    ? jobPayloadObj.generationOptions as Record<string, unknown>
    : {}
  const pinnedResolution = typeof params.options?.resolution === 'string' && params.options.resolution.trim()
    ? params.options.resolution.trim()
    : (typeof jobGenOpts.resolution === 'string' && jobGenOpts.resolution.trim()
      ? jobGenOpts.resolution.trim()
      : (typeof jobPayloadObj.resolution === 'string' && jobPayloadObj.resolution.trim()
        ? jobPayloadObj.resolution.trim()
        : undefined))
  if (pinnedResolution) {
    runtimeSelections.resolution = pinnedResolution
  }
  // Aspect ratio, provider size and quality are canvas/provider parameters,
  // not fields in the central capability catalog. Resolution remains strictly
  // validated against the selected model before any provider request is made.

  const isGlobalAssetHub = job.data.projectId === 'global-asset-hub' || job.data.projectId === 'asset-hub'
  const capabilityOptions = isGlobalAssetHub
    ? resolveModelCapabilityGenerationOptions({
        modelType: 'image',
        modelKey: params.modelId,
        capabilityDefaults: (await getUserModelConfig(params.userId)).capabilityDefaults,
        runtimeSelections,
      })
    : await resolveProjectModelCapabilityGenerationOptions({
        projectId: job.data.projectId,
        userId: params.userId,
        modelType: 'image',
        modelKey: params.modelId,
        runtimeSelections,
      })
  const normalizedReferenceImages = Array.isArray(params.options?.referenceImages)
    ? await normalizeReferenceImagesForGeneration(params.options.referenceImages, {
      context: {
        projectId: job.data.projectId,
        taskId: job.data.taskId,
        usage: 'image_generation',
      },
    })
    : undefined
  const editMode = params.options?.editMode
  const rawMaskImage = typeof params.options?.maskImage === 'string' ? params.options.maskImage.trim() : ''
  if (rawMaskImage && editMode !== 'inpaint') {
    throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: maskImage requires editMode=inpaint')
  }
  if (editMode === 'inpaint' && normalizedReferenceImages?.length !== 1) {
    throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: image_edit requires exactly one source image')
  }
  if (editMode === 'inpaint' && !rawMaskImage) {
    throw new Error('CANVAS_IMAGE_INPAINT_CONTRACT_INVALID: image_edit requires maskImage')
  }
  const normalizedMaskImage = rawMaskImage
    ? await normalizeToPublicImageUrlForGeneration(rawMaskImage)
    : undefined
  const generationOptions = {
    ...params.options,
    ...(normalizedReferenceImages && normalizedReferenceImages.length > 0
      ? { referenceImages: normalizedReferenceImages }
      : {}),
    ...(normalizedMaskImage ? { maskImage: normalizedMaskImage } : {}),
  }
  if (normalizedReferenceImages && normalizedReferenceImages.length === 0) {
    delete generationOptions.referenceImages
  }
  const finalGenerationOptions = {
    ...capabilityOptions,
    ...generationOptions,
  }

  logger.info({
    message: 'image source generation calling generateImage',
    details: {
      model: params.modelId,
      referenceImageCount: finalGenerationOptions.referenceImages?.length ?? 0,
      capabilityOptions,
      aspectRatio: finalGenerationOptions.aspectRatio,
      size: finalGenerationOptions.size,
      optionKeys: Object.keys(finalGenerationOptions || {}),
    },
  })

  const jobPayload = (job.data.payload && typeof job.data.payload === 'object' && !Array.isArray(job.data.payload))
    ? (job.data.payload as Record<string, unknown>)
    : {}
  const isBatchWorkflowImage = job.data.type === 'toolbox_image' && (
    jobPayload.billingOrigin === 'batch-workflow'
    || jobPayload.workflowSource === 'batch_workflow'
    || (typeof jobPayload.batchRunId === 'string' && jobPayload.batchRunId.trim().length > 0)
  )
  const result = await withLogContext(
    { projectId: job.data.projectId, taskId: job.data.taskId, userId: params.userId },
    () => generateImage(params.userId, params.modelId, params.prompt, {
      ...finalGenerationOptions,
      ...(job.data.taskId ? { usageTaskId: job.data.taskId } : {}),
      ...(isBatchWorkflowImage ? { usageOperation: 'workflow_image', usageBillingOrigin: 'batch-workflow' } : {}),
    }),
  )
  if (!result.success) {
    throw new Error(result.error || 'Image generation failed')
  }
  // Persist the namespaced external id when present so a restart can resume
  // polling. A bare provider requestId cannot be parsed by async-poll.
  if (result.externalId) await trySetTaskExternalId(job.data.taskId, result.externalId)
  else if (result.requestId) await trySetTaskExternalId(job.data.taskId, result.requestId)

  if (result.imageUrl) {
    logger.info({
      message: 'image source generation completed',
      provider: params.options?.provider || undefined,
      durationMs: Date.now() - startedAt,
    })
    return result.imageUrl
  }
  if (result.imageBase64) {
    logger.info({
      message: 'image source generation completed (base64)',
      provider: params.options?.provider || undefined,
      durationMs: Date.now() - startedAt,
    })
    return `data:image/png;base64,${result.imageBase64}`
  }

  const externalId = normalizeExternalId(result, 'IMAGE')
  if (!externalId) {
    throw new Error('Image generation returned no image and no external id')
  }

  const polled = await waitExternalResult(job, externalId, params.userId, {
    progressStart: params.pollProgress?.start ?? 40,
    progressEnd: params.pollProgress?.end ?? 92,
  })
  logger.info({
    message: 'image source generation completed (async)',
    provider: params.options?.provider || undefined,
    durationMs: Date.now() - startedAt,
    details: {
      externalId,
    },
  })
  return polled.url
}

/**
 * 多图版本：一次生成调用返回所有图片 URL 数组。
 *
 * - 接口返回多张（result.imageUrls）→ 返回完整列表
 * - 接口只返回单张（result.imageUrl / result.imageBase64）→ 封装成 [url] 保持接口一致
 * - 异步任务：保留轮询返回的全部图片 URL，单图回退为一项数组
 *
 * 现有代码请继续使用 resolveImageSourceFromGeneration（取第一张），
 * 只有需要利用多图结果时才调用此函数。
 */
export async function resolveImageSourcesFromGeneration(
  job: Job<TaskJobData>,
  params: {
    userId: string
    modelId: string
    prompt: string
    options?: {
      referenceImages?: string[]
      editMode?: 'inpaint'
      maskImage?: string
      aspectRatio?: string
      resolution?: string
      quality?: 'low' | 'medium' | 'high'
      size?: string
      provider?: string
    }
    allowTaskExternalIdResume?: boolean
    pollProgress?: { start?: number; end?: number }
  },
): Promise<string[]> {
  const logger = scopedWorkerUtilLogger(job, 'worker.image.generate_sources')
  const startedAt = Date.now()
  const allowTaskExternalIdResume = params.allowTaskExternalIdResume !== false

  // 服务重启续接：若 DB 中已有可轮询的标准 externalId，直接恢复轮询（异步只有一张）
  if (allowTaskExternalIdResume) {
    const resumeExternalId = await getTaskExistingExternalId(job.data.taskId)
    if (isResumableAsyncExternalId(resumeExternalId)) {
      logger.info({
        message: 'image sources generation resumed from existing external id',
        details: { externalId: resumeExternalId },
      })
      const polled = await waitExternalResult(job, resumeExternalId, params.userId, {
        progressStart: params.pollProgress?.start ?? 40,
        progressEnd: params.pollProgress?.end ?? 92,
      })
      return polled.imageUrls || [polled.url]
    }
  }

  logger.info({
    message: 'image sources generation started',
    provider: params.options?.provider || undefined,
    details: { model: params.modelId },
  })

  const runtimeSelections: Record<string, string | number | boolean> = {}
  const jobPayloadObj = (job.data.payload && typeof job.data.payload === 'object' && !Array.isArray(job.data.payload))
    ? job.data.payload as Record<string, unknown>
    : {}
  const jobGenOpts = (jobPayloadObj.generationOptions && typeof jobPayloadObj.generationOptions === 'object' && !Array.isArray(jobPayloadObj.generationOptions))
    ? jobPayloadObj.generationOptions as Record<string, unknown>
    : {}
  const pinnedResolution = typeof params.options?.resolution === 'string' && params.options.resolution.trim()
    ? params.options.resolution.trim()
    : (typeof jobGenOpts.resolution === 'string' && jobGenOpts.resolution.trim()
      ? jobGenOpts.resolution.trim()
      : (typeof jobPayloadObj.resolution === 'string' && jobPayloadObj.resolution.trim()
        ? jobPayloadObj.resolution.trim()
        : undefined))
  if (pinnedResolution) {
    runtimeSelections.resolution = pinnedResolution
  }
  // See the single-image path above: only catalog-owned fields belong in the
  // capability resolver; the remaining validated options still reach the provider.

  const isGlobalAssetHub = job.data.projectId === 'global-asset-hub' || job.data.projectId === 'asset-hub'
  const capabilityOptions = isGlobalAssetHub
    ? resolveModelCapabilityGenerationOptions({
        modelType: 'image',
        modelKey: params.modelId,
        capabilityDefaults: (await getUserModelConfig(params.userId)).capabilityDefaults,
        runtimeSelections,
      })
    : await resolveProjectModelCapabilityGenerationOptions({
        projectId: job.data.projectId,
        userId: params.userId,
        modelType: 'image',
        modelKey: params.modelId,
        runtimeSelections,
      })
  const normalizedReferenceImages = Array.isArray(params.options?.referenceImages)
    ? await normalizeReferenceImagesForGeneration(params.options.referenceImages, {
      context: {
        projectId: job.data.projectId,
        taskId: job.data.taskId,
        usage: 'image_generation_multi',
      },
    })
    : undefined
  const generationOptions = {
    ...params.options,
    ...(normalizedReferenceImages && normalizedReferenceImages.length > 0
      ? { referenceImages: normalizedReferenceImages }
      : {}),
  }
  if (normalizedReferenceImages && normalizedReferenceImages.length === 0) {
    delete generationOptions.referenceImages
  }
  const finalGenerationOptions = {
    ...capabilityOptions,
    ...generationOptions,
  }

  const jobPayload = (job.data.payload && typeof job.data.payload === 'object' && !Array.isArray(job.data.payload))
    ? (job.data.payload as Record<string, unknown>)
    : {}
  const isBatchWorkflowImage = job.data.type === 'toolbox_image' && (
    jobPayload.billingOrigin === 'batch-workflow'
    || jobPayload.workflowSource === 'batch_workflow'
    || (typeof jobPayload.batchRunId === 'string' && jobPayload.batchRunId.trim().length > 0)
  )
  const result = await withLogContext(
    { projectId: job.data.projectId, taskId: job.data.taskId, userId: params.userId },
    () => generateImage(params.userId, params.modelId, params.prompt, {
      ...finalGenerationOptions,
      ...(job.data.taskId ? { usageTaskId: job.data.taskId } : {}),
      ...(isBatchWorkflowImage ? { usageOperation: 'workflow_image', usageBillingOrigin: 'batch-workflow' } : {}),
    }),
  )
  if (!result.success) {
    throw new Error(result.error || 'Image generation failed')
  }
  // Persist the namespaced external id when present so a restart can resume
  // polling. A bare provider requestId cannot be parsed by async-poll.
  if (result.externalId) await trySetTaskExternalId(job.data.taskId, result.externalId)
  else if (result.requestId) await trySetTaskExternalId(job.data.taskId, result.requestId)

  // 优先使用多图列表
  if (result.imageUrls && result.imageUrls.length > 0) {
    logger.info({
      message: 'image sources generation completed (multi-image)',
      provider: params.options?.provider || undefined,
      durationMs: Date.now() - startedAt,
      details: { count: result.imageUrls.length },
    })
    return result.imageUrls
  }

  if (result.imageUrl) {
    logger.info({
      message: 'image sources generation completed (single url)',
      provider: params.options?.provider || undefined,
      durationMs: Date.now() - startedAt,
    })
    return [result.imageUrl]
  }

  if (result.imageBase64) {
    logger.info({
      message: 'image sources generation completed (base64)',
      provider: params.options?.provider || undefined,
      durationMs: Date.now() - startedAt,
    })
    return [`data:image/png;base64,${result.imageBase64}`]
  }

  const externalId = normalizeExternalId(result, 'IMAGE')
  if (!externalId) {
    throw new Error('Image generation returned no image and no external id')
  }

  const polled = await waitExternalResult(job, externalId, params.userId, {
    progressStart: params.pollProgress?.start ?? 40,
    progressEnd: params.pollProgress?.end ?? 92,
  })
  logger.info({
    message: 'image sources generation completed (async)',
    provider: params.options?.provider || undefined,
    durationMs: Date.now() - startedAt,
    details: { externalId },
  })
  return [polled.url]
}

export async function resolveVideoSourceFromGeneration(
  job: Job<TaskJobData>,
  params: {
    userId: string
    modelId: string
    imageUrl: string
    options?: {
      prompt?: string
      referenceImages?: string[]
      duration?: number
      fps?: number
      resolution?: string
      aspectRatio?: string
      generateAudio?: boolean
      lastFrameImageUrl?: string
      generationMode?: 'normal' | 'firstlastframe'
      [key: string]: string | number | boolean | string[] | undefined
    }
    pollProgress?: { start?: number; end?: number }
  },
): Promise<VideoResultMetadata & { url: string; videoBuffer?: Buffer; downloadHeaders?: Record<string, string> }> {
  const logger = scopedWorkerUtilLogger(job, 'worker.video.generate_source')
  const startedAt = Date.now()

  // 服务重启续接：若 DB 中已有可轮询的标准 externalId，直接恢复轮询，不重新提交外部 API（避免重复扣费）
  const resumeExternalId = await getTaskExistingExternalId(job.data.taskId)
  if (isResumableAsyncExternalId(resumeExternalId)) {
    logger.info({
      message: 'video source generation resumed from existing external id',
      details: { externalId: resumeExternalId, model: params.modelId },
    })
    const polled = await waitExternalResult(job, resumeExternalId, params.userId, {
      progressStart: params.pollProgress?.start ?? 45,
      progressEnd: params.pollProgress?.end ?? 94,
    })
    logger.info({
      message: 'video source generation completed (resumed)',
      durationMs: Date.now() - startedAt,
      details: { externalId: resumeExternalId },
    })
    return {
      url: polled.url,
      ...(polled.videoBuffer ? { videoBuffer: polled.videoBuffer } : {}),
      ...pickVideoResultMetadata(polled),
      ...(polled.downloadHeaders ? { downloadHeaders: polled.downloadHeaders } : {}),
    }
  }

  logger.info({
    message: 'video source generation started',
    details: {
      model: params.modelId,
    },
  })

  let runtimeVideoModelKey = resolveRuntimeModelKey(params.modelId) || params.modelId
  try {
    const routed = resolveEffectiveRoute(getPlatformServiceConfigResponse(), params.modelId, { userId: params.userId })
    if (routed?.targetModelKey) runtimeVideoModelKey = routed.targetModelKey
  } catch {
    // Fallback to static runtime key mapping in isolated unit tests without platform service config.
  }
  const isBopbopTarget = isBopbopModelKey(runtimeVideoModelKey) || isBopbopModelKey(params.modelId)
  const runtimeSelections: Record<string, string | number | boolean> = {}
  const videoCapabilities = resolveBuiltinCapabilitiesByModelKey('video', runtimeVideoModelKey)
    ?? (!isBopbopTarget ? resolveBuiltinCapabilitiesByModelKey('video', params.modelId) : undefined)
  const videoCapabilityFields = getCapabilityOptionFields('video', videoCapabilities)
  const declaresVideoCapabilityField = (field: string) => videoCapabilities !== undefined && Object.hasOwn(videoCapabilityFields, field)
  const supportsVideoGenerateAudio = !isBopbopTarget && videoCapabilities?.video?.supportGenerateAudio === true
  if (typeof params.options?.duration === 'number') {
    runtimeSelections.duration = params.options.duration
  }
  if (typeof params.options?.resolution === 'string') {
    runtimeSelections.resolution = params.options.resolution
  }
  if (
    params.options?.generationMode === 'firstlastframe'
    || (params.options?.generationMode === 'normal' && declaresVideoCapabilityField('generationMode'))
  ) {
    runtimeSelections.generationMode = params.options.generationMode
  }
  if (typeof params.options?.generateAudio === 'boolean') {
    if (params.options.generateAudio || declaresVideoCapabilityField('generateAudio')) {
      runtimeSelections.generateAudio = params.options.generateAudio
    }
  } else if (supportsVideoGenerateAudio && declaresVideoCapabilityField('generateAudio')) {
    runtimeSelections.generateAudio = true
  }

  const capabilityOptions = await resolveProjectModelCapabilityGenerationOptions({
    projectId: job.data.projectId,
    userId: params.userId,
    modelType: 'video',
    modelKey: params.modelId,
    runtimeSelections,
  })

  const providerCapabilityOptions: Record<string, string | number | boolean> = { ...capabilityOptions }
  delete providerCapabilityOptions.generationMode
  if (isBopbopTarget && params.options?.generateAudio !== true) {
    delete providerCapabilityOptions.generateAudio
  }
  const providerRequestOptions: Record<string, string | number | boolean | string[]> = {}
  for (const [key, value] of Object.entries(params.options || {})) {
    if (key === 'generationMode' || value === undefined) continue
    if (key === 'generateAudio' && value === false && !declaresVideoCapabilityField('generateAudio')) continue
    if (Array.isArray(value)) {
      providerRequestOptions[key] = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    } else {
      providerRequestOptions[key] = value
    }
  }
  if (supportsVideoGenerateAudio && params.options?.generateAudio === undefined) {
    providerRequestOptions.generateAudio = true
  }

  await assertSeedanceAssetOwnership({
    userId: params.userId,
    projectId: job.data.projectId,
    modelKey: params.modelId,
    references: [
      params.imageUrl,
      typeof params.options?.lastFrameImageUrl === 'string' ? params.options.lastFrameImageUrl : '',
      ...(['referenceImages', 'videos', 'audios'] as const).flatMap((field) => {
        const value = params.options?.[field]
        return Array.isArray(value) ? value : []
      }),
    ],
  })
  const result = await withLogContext(
    { projectId: job.data.projectId, taskId: job.data.taskId, userId: params.userId },
    () => generateVideo(params.userId, params.modelId, params.imageUrl, {
      ...providerRequestOptions,
      ...providerCapabilityOptions,
    }),
  )
  if (!result.success) {
    throw new Error(result.error || 'Video generation failed')
  }

  if (result.videoUrl) {
    logger.info({
      message: 'video source generation completed',
      durationMs: Date.now() - startedAt,
    })
    return { url: result.videoUrl }
  }

  const externalId = normalizeExternalId(result, 'VIDEO')
  if (!externalId) {
    throw new Error('Video generation returned no video and no external id')
  }

  const polled = await waitExternalResult(job, externalId, params.userId, {
    progressStart: params.pollProgress?.start ?? 45,
    progressEnd: params.pollProgress?.end ?? 94,
  })
  logger.info({
    message: 'video source generation completed (async)',
    durationMs: Date.now() - startedAt,
    details: {
      externalId,
    },
  })
  return {
    url: polled.url,
    ...(polled.videoBuffer ? { videoBuffer: polled.videoBuffer } : {}),
    ...pickVideoResultMetadata(polled),
    ...(polled.downloadHeaders ? { downloadHeaders: polled.downloadHeaders } : {}),
  }
}

export async function resolveLipSyncVideoSource(
  job: Job<TaskJobData>,
  params: {
    userId: string
    videoUrl: string
    audioUrl: string
    audioDurationMs?: number | null
    videoDurationMs?: number | null
    modelKey?: string
    pollProgress?: { start?: number; end?: number }
  },
): Promise<string> {
  const logger = scopedWorkerUtilLogger(job, 'worker.video.lip_sync')
  const startedAt = Date.now()

  // 服务重启续接：若 DB 中已有 externalId，直接恢复轮询，不重新提交（避免重复扣费）
  const resumeExternalId = await getTaskExistingExternalId(job.data.taskId)
  if (resumeExternalId) {
    logger.info({
      message: 'lip sync generation resumed from existing external id',
      details: { externalId: resumeExternalId },
    })
    const polled = await waitExternalResult(job, resumeExternalId, params.userId, {
      progressStart: params.pollProgress?.start ?? 45,
      progressEnd: params.pollProgress?.end ?? 94,
    })
    logger.info({
      message: 'lip sync generation completed (resumed)',
      durationMs: Date.now() - startedAt,
      details: { externalId: resumeExternalId },
    })
    return polled.url
  }

  logger.info({
    message: 'lip sync generation started',
  })

  const result = await generateLipSync(
    {
      videoUrl: params.videoUrl,
      audioUrl: params.audioUrl,
      audioDurationMs: params.audioDurationMs,
      videoDurationMs: params.videoDurationMs,
    },
    params.userId,
    params.modelKey,
  )

  if (!result.requestId) {
    throw new Error('Lip sync request id missing')
  }

  const externalId = typeof result.externalId === 'string'
    ? result.externalId.trim()
    : ''
  if (!externalId) {
    throw new Error('Lip sync external id missing')
  }

  const polled = await waitExternalResult(job, externalId, params.userId, {
    progressStart: params.pollProgress?.start ?? 45,
    progressEnd: params.pollProgress?.end ?? 94,
  })

  logger.info({
    message: 'lip sync generation completed',
    durationMs: Date.now() - startedAt,
    details: {
      externalId,
    },
  })

  return polled.url
}

async function readWorkerImageBuffer(imageSource: string): Promise<Buffer> {
  const trimmed = imageSource.trim()
  if (trimmed.startsWith('images/') || trimmed.startsWith('video/') || trimmed.startsWith('voice/')) {
    return await getObjectBuffer(trimmed)
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost')
    if (parsed.pathname === '/api/storage/sign') {
      const key = parsed.searchParams.get('key')?.trim()
      if (key) return await getObjectBuffer(key.replace(/^\/+/, ''))
    }
    if (parsed.pathname.startsWith('/api/files/')) {
      const encoded = parsed.pathname.slice('/api/files/'.length)
      if (encoded) return await getObjectBuffer(decodeURIComponent(encoded).replace(/^\/+/, ''))
    }
  } catch {
    // fallback to HTTP fetch below
  }
  const response = await fetch(toFetchableUrl(imageSource))
  if (!response.ok) {
    throw new Error(`Failed to download image: ${response.status}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

/**
 * 裁掉图片顶部的黑边标签区域，返回纯净内容的 base64 data URL
 * 用于改图前去除旧黑边，避免 AI 参考图携带黑边导致叠加
 */
export async function stripLabelBar(imageSource: string): Promise<string> {
  const raw = await readWorkerImageBuffer(imageSource)
  const meta = await sharp(raw).metadata()
  const w = meta.width || 2160
  const h = meta.height || 2160
  const fontSize = Math.floor(h * 0.04)
  const pad = Math.floor(fontSize * 0.5)
  const barH = fontSize + pad * 2

  const cropped = await sharp(raw)
    .extract({ left: 0, top: barH, width: w, height: h - barH })
    .jpeg({ quality: 95, mozjpeg: true })
    .toBuffer()

  return `data:image/jpeg;base64,${cropped.toString('base64')}`
}

export async function withLabelBar(imageSource: string, labelText: string): Promise<Buffer> {
  await initializeFonts()

  const raw = await readWorkerImageBuffer(imageSource)
  const meta = await sharp(raw).metadata()
  const width = meta.width || 2160
  const height = meta.height || 2160
  const fontSize = Math.floor(height * 0.04)
  const pad = Math.floor(fontSize * 0.5)
  const barHeight = fontSize + pad * 2
  const svg = await createLabelSVG(width, barHeight, fontSize, pad, labelText)

  return await sharp(raw)
    .extend({ top: barHeight, bottom: 0, left: 0, right: 0, background: { r: 0, g: 0, b: 0, alpha: 1 } })
    .composite([{ input: svg, top: 0, left: 0 }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer()
}

export async function uploadImageSourceToCos(source: string | Buffer, keyPrefix: string, targetId: string) {
  return await processMediaResult({
    source,
    type: 'image',
    keyPrefix,
    targetId,
  })
}

export async function uploadVideoSourceToCos(
  source: string | Buffer,
  keyPrefix: string,
  targetId: string,
  downloadHeaders?: Record<string, string>,
) {
  return await processMediaResult({
    source,
    type: 'video',
    keyPrefix,
    targetId,
    downloadHeaders,
  })
}

export async function uploadAudioSourceToCos(source: string | Buffer, keyPrefix: string, targetId: string) {
  return await processMediaResult({
    source,
    type: 'audio',
    keyPrefix,
    targetId,
  })
}

export function toSignedUrlIfCos(keyOrUrl: string | null | undefined, ttlSeconds = 3600) {
  if (!keyOrUrl) return null
  return keyOrUrl.startsWith('images/') || keyOrUrl.startsWith('voice/') || keyOrUrl.startsWith('video/')
    ? getSignedUrl(keyOrUrl, ttlSeconds)
    : keyOrUrl
}

export async function getProjectModels(projectId: string, userId: string) {
  return await getProjectModelConfig(projectId, userId)
}

export async function getUserModels(userId: string, scope?: 'assets') {
  return await getUserModelConfig(userId, scope)
}
