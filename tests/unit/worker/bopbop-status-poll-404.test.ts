import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
import type { TaskJobData } from '@/lib/task/types'

const TEST_API_KEY = 'sk-bopbop-status404-secret-0123456789'

const prismaMock = vi.hoisted(() => ({
  task: {
    findUnique: vi.fn(),
  },
  novelPromotionProject: {
    findUnique: vi.fn().mockResolvedValue(null),
  },
  userPreference: {
    findUnique: vi.fn().mockResolvedValue(null),
  },
}))

const apiConfigMock = vi.hoisted(() => ({
  getProviderConfig: vi.fn(),
}))

const generatorMock = vi.hoisted(() => ({
  generateVideo: vi.fn(),
}))

const taskServiceMock = vi.hoisted(() => ({
  trySetTaskExternalId: vi.fn().mockResolvedValue(undefined),
  isTaskActive: vi.fn().mockResolvedValue(true),
}))

const sharedMock = vi.hoisted(() => ({
  reportTaskProgress: vi.fn().mockResolvedValue(undefined),
  assertTaskActive: vi.fn().mockResolvedValue(undefined),
}))

const logEvents = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/api-config', () => apiConfigMock)
vi.mock('@/lib/generator-api', () => ({
  generateImage: vi.fn(),
  generateVideo: generatorMock.generateVideo,
}))
vi.mock('@/lib/task/service', () => taskServiceMock)
vi.mock('@/lib/workers/shared', () => ({
  reportTaskProgress: sharedMock.reportTaskProgress,
  assertTaskActive: sharedMock.assertTaskActive,
}))
vi.mock('@/lib/logging/core', () => ({
  createScopedLogger: () => ({
    info: logEvents.info,
    warn: logEvents.warn,
    error: logEvents.error,
  }),
}))

import { normalizeAnyError } from '@/lib/errors/normalize'
import { formatBopbopExternalId } from '@/lib/providers/bopbop/external-id'
import { queryBopbopTaskStatus } from '@/lib/providers/bopbop/poll'
import { resolveVideoSourceFromGeneration, waitExternalResult } from '@/lib/workers/utils'

const fetchMock = vi.fn()

function jsonResponse(payload: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function makeJob(): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-status-404',
      projectId: 'proj-1',
      userId: 'user-1',
      type: 'toolbox_video',
    },
  } as unknown as Job<TaskJobData>
}

describe('BOPBOP GET /v1/videos/{taskId} status poll 404 handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockReset()
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetchMock)
    apiConfigMock.getProviderConfig.mockResolvedValue({
      id: 'bopbop',
      name: 'BopBop API',
      apiKey: TEST_API_KEY,
      baseUrl: 'https://bopbop.tv',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('recovers after transient status-poll 404s without duplicate submission and logs sanitized stage', async () => {
    const externalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'seedance2.5',
      taskId: 'task_transient_404',
    })
    prismaMock.task.findUnique.mockResolvedValueOnce({ externalId: null })
    generatorMock.generateVideo.mockResolvedValueOnce({
      success: true,
      async: true,
      externalId,
    })

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: `bopbop.tv not ready Bearer ${TEST_API_KEY}` }, 404, { 'x-request-id': 'req_404_1' }))
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404, { 'x-request-id': 'req_404_2' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'task_transient_404', status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'task_transient_404', status: 'completed', seconds: 6, resolution: '720p' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([7, 8, 9]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '3' },
      }))

    const promise = resolveVideoSourceFromGeneration(makeJob(), {
      userId: 'user-1',
      modelId: 'bopbop::seedance2.5',
      imageUrl: '',
      options: { prompt: 'status 404 recovery' },
    })

    await vi.advanceTimersByTimeAsync(30_000)
    const result = await promise

    expect(generatorMock.generateVideo).toHaveBeenCalledTimes(1)
    expect(result.videoBuffer).toEqual(Buffer.from([7, 8, 9]))
    const status404Logs = logEvents.warn.mock.calls
      .map((c) => c[0])
      .filter((e) => e?.action === 'bopbop.poll.status_404')
    expect(status404Logs).toHaveLength(2)
    expect(status404Logs[0].details).toMatchObject({ stage: 'status_poll', status: 404, requestId: 'req_404_1' })
    expect(JSON.stringify(status404Logs)).not.toContain(TEST_API_KEY)
    expect(JSON.stringify(status404Logs)).not.toContain('bopbop.tv')
  })

  it('terminates with non-retryable NOT_FOUND when status-poll 404 persists past bounded budget', async () => {
    const externalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'seedance2.5',
      taskId: 'task_persistent_404',
    })
    fetchMock.mockImplementation(async () => jsonResponse({ message: 'Not Found' }, 404, { 'x-request-id': 'req_404_persist' }))

    const promise = waitExternalResult(makeJob(), externalId, 'user-1')
    const caughtPromise = promise.catch((err) => err)
    await vi.advanceTimersByTimeAsync(120_000)

    const error = await caughtPromise
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toMatch(/^NOT_FOUND:.*404.*\[req: req_404_persist\]/)

    // Bounded to 6 attempts (well below 20m poll timeout) and non-retryable in outer BullMQ queue
    expect(fetchMock).toHaveBeenCalledTimes(6)
    const normalized = normalizeAnyError(error, { context: 'worker' })
    expect(normalized.code).toBe('NOT_FOUND')
    expect(normalized.retryable).toBe(false)
  })

  it('fails immediately without retrying on permanent invalid-task 404', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      error: { code: 'invalid_task_id', message: 'invalid task id format' },
    }, 404))

    const polled = await queryBopbopTaskStatus({ taskId: 'bad_id', apiKey: TEST_API_KEY })
    expect(polled.status).toBe('failed')
    expect(polled.error).toContain('invalid_task_id')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const normalized = normalizeAnyError(new Error(polled.error), { context: 'worker' })
    expect(normalized.retryable).toBe(false)
  })

  it('resumes from existing externalId across transient status 404 without duplicate POST', async () => {
    const existingExternalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'happywan-nv',
      taskId: 'task_resume_status_404',
    })
    prismaMock.task.findUnique.mockResolvedValueOnce({ externalId: existingExternalId })

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ id: 'task_resume_status_404', status: 'completed', seconds: 4, resolution: '480p' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '2' },
      }))

    const promise = resolveVideoSourceFromGeneration(makeJob(), {
      userId: 'user-1',
      modelId: 'bopbop::happywan-nv',
      imageUrl: '',
      options: { prompt: 'resume status 404' },
    })
    await vi.advanceTimersByTimeAsync(15_000)
    const resolved = await promise

    expect(generatorMock.generateVideo).not.toHaveBeenCalled()
    expect(resolved.videoBuffer).toEqual(Buffer.from([1, 2]))
  })
})
