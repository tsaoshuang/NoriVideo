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
  resolveBopbopVideoDownloadTarget,
} from './client'
import { decodeBopbopExternalToken } from './external-id'

const bopbopPollLogger = createScopedLogger({ module: 'providers.bopbop.poll' })

function isTransientPollError(error: unknown): boolean {
  if (error instanceof BopbopHttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500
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

export async function queryBopbopTaskStatus(input: {
  taskId: string
  apiKey: string
  baseUrl?: string
  signal?: AbortSignal
}): Promise<PollResult> {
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
    if (metadata?.recovery_required === true) {
      return { status: 'pending' }
    }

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
          error: record.error,
          detail: record.detail,
          metadata: record.metadata,
        },
      })
      return {
        status: 'failed',
        error: details.message,
      }
    }
    if (status !== 'completed' && status !== 'succeeded') {
      return { status: 'pending' }
    }

    const directUrl = readString(record.download_url) || readString(record.video_url)
    const candidateUrl = directUrl || buildBopbopUrl(
      input.baseUrl,
      `/v1/videos/${encodeURIComponent(input.taskId)}/content`,
    )
    const resolvedDownload = await resolveBopbopVideoDownloadTarget({
      candidateUrl,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      signal: input.signal,
    })

    return {
      status: 'completed',
      resultUrl: resolvedDownload.url,
      videoUrl: resolvedDownload.url,
      ...(resolvedDownload.downloadHeaders ? { downloadHeaders: resolvedDownload.downloadHeaders } : {}),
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
    if (isTransientPollError(error)) {
      bopbopPollLogger.warn({
        action: 'bopbop.poll.transient_error',
        message: 'BopBop poll hit transient error, keeping task pending',
        errorCode: error instanceof BopbopHttpError ? error.errorCode : undefined,
        details: {
          taskId: input.taskId,
          status: error instanceof BopbopHttpError ? error.status : undefined,
          requestId: error instanceof BopbopHttpError ? error.requestId : undefined,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      })
      return { status: 'pending' }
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
