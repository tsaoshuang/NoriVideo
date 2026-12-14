import { getProviderConfig } from '@/lib/api-config'
import type { PollResult } from '@/lib/async-poll'
import { sanitizePublicError } from '@/lib/errors/sanitize-public-error'
import { pickVideoResultMetadata } from '@/lib/video-result'
import { isTopenrouterWanModelId } from './catalog'
import { TopenrouterHttpError, asRecord, readFiniteNumber, readString, requestTopenrouter } from './client'
import { decodeTopenrouterExternalToken } from './external-id'

function isTransientWanPollError(error: unknown): boolean {
  if (error instanceof TopenrouterHttpError) {
    return error.status === 429 || error.status >= 500
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
    if (error.message.startsWith('TOPENROUTER_RESPONSE_INVALID_JSON')) return true
    if (error.name === 'TypeError') return true
  }
  return false
}

async function queryTopenrouterWanTaskStatus(input: {
  taskId: string
  apiKey: string
  baseUrl?: string
  signal?: AbortSignal
}): Promise<PollResult> {
  try {
    const payload = await requestTopenrouter({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      path: `/api/v1/tasks/${encodeURIComponent(input.taskId)}`,
      method: 'GET',
      signal: input.signal,
    })
    const record = asRecord(payload)
    const output = asRecord(record?.output)
    if (!output) {
      // Gateway may transiently return an unexpected payload while upstream recovers;
      // avoid failing the task or triggering a duplicate submission.
      return { status: 'pending' }
    }

    const status = readString(output.task_status).toUpperCase()
    if (status === 'FAILED' || status === 'CANCELED' || status === 'CANCELLED') {
      const code = readString(output.code)
      const message = readString(output.message)
      const rawError = code && message && !message.includes(code)
        ? `${code}: ${message}`
        : (message || code || `TopenRouter task ${status.toLowerCase()}`)
      return {
        status: 'failed',
        error: sanitizePublicError(rawError),
      }
    }
    // PENDING, RUNNING, and UNKNOWN continue polling conservatively per Wan 3.0 gateway spec.
    if (status !== 'SUCCEEDED') return { status: 'pending' }

    const videoUrl = readString(output.video_url)
    if (!videoUrl) return { status: 'failed', error: 'TopenRouter video task succeeded without video URL' }

    const usage = asRecord(record?.usage)
    const outputDuration = readFiniteNumber(usage?.output_video_duration)
    const rawInputDuration = readFiniteNumber(usage?.input_video_duration)
    const totalDuration = readFiniteNumber(usage?.duration)
    const durationSeconds = outputDuration !== undefined && outputDuration > 0
      ? outputDuration
      : (totalDuration !== undefined && totalDuration > 0 ? totalDuration : undefined)
    const inputVideoSeconds = rawInputDuration !== undefined && rawInputDuration >= 0
      ? rawInputDuration
      : (outputDuration !== undefined && outputDuration > 0 && totalDuration !== undefined
        ? (totalDuration > outputDuration + 0.01
          ? Math.round((totalDuration - outputDuration) * 1000) / 1000
          : 0)
        : (outputDuration === undefined && totalDuration !== undefined && totalDuration > 0
          ? 0
          : undefined))
    const sr = readFiniteNumber(usage?.SR)
    const rawResolution = readString(usage?.resolution)
    const resolution = sr !== undefined && sr > 0
      ? `${Math.round(sr)}p`
      : (rawResolution ? rawResolution.toLowerCase() : undefined)

    return {
      status: 'completed',
      resultUrl: videoUrl,
      videoUrl,
      ...pickVideoResultMetadata({
        durationSeconds,
        inputVideoSeconds,
        resolution,
        aspectRatio: readString(usage?.ratio) || undefined,
        fps: readFiniteNumber(usage?.fps),
      }),
    }
  } catch (error) {
    if (isTransientWanPollError(error)) {
      return { status: 'pending' }
    }
    return {
      status: 'failed',
      error: sanitizePublicError(error instanceof Error ? error.message : 'TopenRouter task query failed'),
    }
  }
}

export async function queryTopenrouterTaskStatus(input: {
  taskId: string
  modelId?: string
  apiKey: string
  baseUrl?: string
  signal?: AbortSignal
}): Promise<PollResult> {
  if (input.modelId && isTopenrouterWanModelId(input.modelId)) {
    return await queryTopenrouterWanTaskStatus(input)
  }

  try {
    const payload = await requestTopenrouter({
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      path: `/api/v3/contents/generations/tasks/${encodeURIComponent(input.taskId)}`,
      method: 'GET',
      signal: input.signal,
    })
    const record = asRecord(payload)
    if (!record) throw new Error('TOPENROUTER_STATUS_RESPONSE_INVALID')
    const status = readString(record.status).toLowerCase()
    if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
      const error = asRecord(record.error)
      return {
        status: 'failed',
        error: sanitizePublicError(readString(error?.message) || `TopenRouter task ${status}`),
      }
    }
    if (status !== 'succeeded') return { status: 'pending' }

    const content = asRecord(record.content)
    const videoUrl = readString(content?.video_url)
    if (!videoUrl) return { status: 'failed', error: 'TopenRouter video task succeeded without video URL' }
    const usage = asRecord(record.usage)
    const totalTokens = readFiniteNumber(usage?.total_tokens)
    const completionTokens = readFiniteNumber(usage?.completion_tokens)
    return {
      status: 'completed',
      resultUrl: videoUrl,
      videoUrl,
      ...pickVideoResultMetadata({
        actualVideoTokens: completionTokens ?? totalTokens,
        durationSeconds: readFiniteNumber(record.duration),
        resolution: readString(record.resolution),
      }),
    }
  } catch (error) {
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : 'TopenRouter task query failed',
    }
  }
}

export async function pollTopenrouterTask(input: {
  taskId: string
  userId: string
  providerToken: string
  modelToken: string
  signal?: AbortSignal
}): Promise<PollResult> {
  const providerId = decodeTopenrouterExternalToken(input.providerToken)
  const modelId = decodeTopenrouterExternalToken(input.modelToken)
  const config = await getProviderConfig(input.userId, providerId)
  return await queryTopenrouterTaskStatus({
    taskId: input.taskId,
    modelId,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    signal: input.signal,
  })
}
