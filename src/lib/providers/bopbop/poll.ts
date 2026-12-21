import { getProviderConfig } from '@/lib/api-config'
import type { PollResult } from '@/lib/async-poll'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { createScopedLogger } from '@/lib/logging/core'
import { pickVideoResultMetadata } from '@/lib/video-result'
import {
  BopbopHttpError,
  asRecord,
  buildBopbopUrl,
  extractBopbopErrorDetails,
  readFiniteNumber,
  readString,
  requestBopbop,
  bopbopVideoUrl,
  fetchBopbopContentResponse,
} from './client'
import { decodeBopbopExternalToken } from './external-id'

const bopbopPollLogger = createScopedLogger({ module: 'providers.bopbop.poll' })

function isPermanentInvalid404(error: BopbopHttpError): boolean {
  const code = error.errorCode || ''
  if (/invalid|malformed|bad_request|validation|unsupported/i.test(code)) return true
  return /invalid[\s_-]*(?:task|id|param|request)/i.test(error.message)
}

function isTransientPollError(error: unknown): boolean {
  if (error instanceof BopbopHttpError) {
    return (error.status === 200 && error.message.startsWith('BOPBOP_RESPONSE_INVALID_JSON'))
      || error.status === 408 || error.status === 429 || error.status >= 500
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError' || error.name === 'TypeError') {
      return true
    }
    if (error.message.startsWith('BOPBOP_RESPONSE_INVALID_JSON')) {
      return true
    }
  }
  return false
}

type Task = {
  taskId: string
  apiKey: string
  baseUrl?: string
  signal?: AbortSignal
}

export async function queryBopbopTaskStatus(input: Task): Promise<PollResult> {
  try {
    const payload = await requestBopbop({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      path: `/v1/videos/${encodeURIComponent(input.taskId)}`,
      method: 'GET',
      signal: input.signal,
    })
    const record = asRecord(payload)
    if (!record) {
      throw new Error('BOPBOP_STATUS_RESPONSE_INVALID')
    }

    const metadata = asRecord(record.metadata)
    const status = readString(record.status).toLowerCase()
    if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
      const details = extractBopbopErrorDetails(record, `BopBop task ${status}`)
      bopbopPollLogger.warn({
        action: 'bopbop.poll.failed',
        message: 'BopBop upstream task failed',
        errorCode: details.errorCode,
        details: {
          taskId: input.taskId,
          upstreamStatus: status,
          requestId: details.requestId,
          errorMessage: details.message,
        },
      })
      return {
        status: 'failed',
        error: details.message,
      }
    }
    if (metadata?.recovery_required === true || (status !== 'completed' && status !== 'succeeded')) {
      return { status: 'pending' }
    }

    const directUrl = readString(record.download_url) || readString(record.video_url)
    const candidateUrl = directUrl || buildBopbopUrl(
      input.baseUrl,
      `/v1/videos/${encodeURIComponent(input.taskId)}/content`,
    )
    // cache_status is optional. Only a complete GET proves the file is available.
    const url = bopbopVideoUrl(candidateUrl, input.baseUrl)
    const { apiKey, baseUrl, taskId } = input
    return {
      status: 'completed',
      resultUrl: url,
      videoUrl: url,
      downloadVideo: assertActive => downloadVideo({ apiKey, baseUrl, taskId }, url, assertActive),
      ...pickVideoResultMetadata({
        durationSeconds: readFiniteNumber(record.seconds)
          ?? readFiniteNumber(record.duration)
          ?? readFiniteNumber(metadata?.duration),
        resolution: readString(record.resolution) || readString(metadata?.resolution),
        aspectRatio: readString(record.aspect_ratio)
          || readString(record.ratio)
          || readString(metadata?.aspect_ratio),
      }),
    }
  } catch (error) {
    if (error instanceof BopbopHttpError && error.status === 404 && !isPermanentInvalid404(error)) {
      const sanitizedError = sanitizePublicError(error.message)
      bopbopPollLogger.warn({
        action: 'bopbop.poll.status_404',
        message: 'BopBop status poll returned 404, treating as temporarily unavailable',
        errorCode: error.errorCode,
        details: {
          taskId: input.taskId,
          stage: 'status_poll',
          status: 404,
          requestId: error.requestId,
          errorMessage: sanitizedError,
        },
      })
      return {
        status: 'pending',
        transient: true,
        httpStatus: 404,
        retryAfterMs: error.retryAfterMs,
        error: sanitizedError,
      }
    }
    if (isTransientPollError(error)) {
      bopbopPollLogger.warn({
        action: 'bopbop.poll.transient_error',
        message: 'BopBop poll hit transient error, keeping task pending',
        errorCode: error instanceof BopbopHttpError ? error.errorCode : undefined,
        details: {
          taskId: input.taskId,
          stage: 'status_poll',
          status: error instanceof BopbopHttpError ? error.status : undefined,
          requestId: error instanceof BopbopHttpError ? error.requestId : undefined,
          errorMessage: sanitizePublicError(error instanceof Error ? error.message : String(error)),
        },
      })
      return {
        status: 'pending',
        transient: true,
        retryAfterMs: error instanceof BopbopHttpError ? error.retryAfterMs : undefined,
      }
    }
    return {
      status: 'failed',
      error: sanitizePublicError(error instanceof Error ? error.message : 'BopBop task query failed'),
    }
  }
}

export async function pollBopbopTask(input: {
  taskId: string
  userId: string
  providerToken: string
  modelToken: string
  signal?: AbortSignal
}): Promise<PollResult> {
  const providerId = decodeBopbopExternalToken(input.providerToken)
  decodeBopbopExternalToken(input.modelToken)
  const config = await getProviderConfig(input.userId, providerId)
  return await queryBopbopTaskStatus({
    taskId: input.taskId,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    signal: input.signal,
  })
}

const DELIVERY_WINDOW_MS = 180_000
const REFRESH_INTERVAL_MS = 30_000

async function readVideo(response: Response): Promise<Buffer> {
  // No Range was requested. A partial file must never be saved as the whole video.
  const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '')
  const partial = response.status === 206
  const validStatus = response.status === 200 || (partial && range && Number(range[1]) + 1 === Number(range[2]))
  const mime = response.headers.get('content-type') || ''
  if (!validStatus || /^(text\/|application\/(?:json|xml))/i.test(mime)) {
    await response.body?.cancel().catch(() => undefined)
    throw new BopbopHttpError('Invalid video response', { status: response.status })
  }
  const body = Buffer.from(await response.arrayBuffer())
  const length = response.headers.get('content-length')
  if (!body.length || (partial && body.length !== Number(range?.[2]))
    || (length && !response.headers.has('content-encoding') && body.length !== Number(length))) {
    throw new BopbopHttpError('Incomplete video response', { status: response.status })
  }
  return body
}

async function downloadVideo(task: Task, initialUrl: string, assertActive: () => Promise<void>): Promise<Buffer> {
  const deadline = Date.now() + DELIVERY_WINDOW_MS
  let refreshAt = Date.now() + REFRESH_INTERVAL_MS
  let url = initialUrl
  let backoff = 5_000
  let lastStatus: number | undefined
  while (Date.now() < deadline) {
    await assertActive()
    if (Date.now() >= refreshAt) {
      const refreshed = await queryBopbopTaskStatus({
        ...task, signal: AbortSignal.timeout(Math.min(15_000, Math.max(1, deadline - Date.now()))),
      })
      if (refreshed.status === 'failed') throw new Error(refreshed.error || '视频任务查询失败')
      if (refreshed.videoUrl) url = refreshed.videoUrl
      refreshAt = Date.now() + Math.max(REFRESH_INTERVAL_MS, refreshed.retryAfterMs ?? 0)
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    let delay: number
    try {
      const { response } = await fetchBopbopContentResponse({
        ...task, url, signal: AbortSignal.timeout(Math.min(120_000, remaining)),
      })
      return await readVideo(response)
    } catch (error) {
      const http = error instanceof BopbopHttpError ? error : undefined
      lastStatus = http?.status
      const delayed = lastStatus === 404 || lastStatus === 200 || lastStatus === 206 || lastStatus === 202
      const retry = delayed || isTransientPollError(error)
      bopbopPollLogger.warn({
        action: 'bopbop.delivery.error',
        message: 'Video generated but file download failed',
        details: { taskId: task.taskId, status: lastStatus, retry },
      })
      if (!retry) break
      delay = delayed ? 7_500 : Math.max(5_000, http?.retryAfterMs ?? backoff)
      backoff = delayed ? 5_000 : Math.min(backoff * 2, 30_000)
    }
    if (Date.now() + delay >= deadline) break
    await new Promise(resolve => setTimeout(resolve, delay))
  }
  const suffix = lastStatus ? ' (HTTP ' + lastStatus + ')' : ''
  throw new Error('视频已生成，文件下载未完成' + suffix + '，请通过原任务取回，请勿重复生成。')
}
