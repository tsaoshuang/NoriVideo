import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
import type { TaskJobData } from '@/lib/task/types'

const TEST_API_KEY = 'sk-bopbop-delivery-test-secret-0123456789'

const prismaMock = vi.hoisted(() => ({
  task: {
    findUnique: vi.fn(),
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
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}))

import { formatBopbopExternalId } from '@/lib/providers/bopbop/external-id'
import { queryBopbopTaskStatus } from '@/lib/providers/bopbop/poll'
import { getTaskExistingExternalId, resolveVideoSourceFromGeneration } from '@/lib/workers/utils'

const fetchMock = vi.fn()

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeJob(): Job<TaskJobData> {
  return {
    data: {
      taskId: 'task-delivery-404',
      projectId: 'proj-1',
      userId: 'user-1',
      type: 'toolbox_video',
    },
  } as unknown as Job<TaskJobData>
}

describe('BOPBOP delivery 404 retry and duplicate-submission guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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

  it('retries delayed 404 delivery responses and resolves video buffer once 200 arrives', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        id: 'task_delayed_404',
        status: 'completed',
        seconds: 8,
        resolution: '720p',
      }))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([10, 20, 30, 40]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '4' },
      }))

    const polled = await queryBopbopTaskStatus({ taskId: 'task_delayed_404', apiKey: TEST_API_KEY })
    expect(polled.status).toBe('completed')

    const downloadPromise = polled.downloadVideo!(async () => {})
    await vi.advanceTimersByTimeAsync(15_000)
    const buffer = await downloadPromise

    expect(buffer).toEqual(Buffer.from([10, 20, 30, 40]))
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('throws explicit recovery-friendly error when 404 persists past the 180s delivery window', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/content')) {
        return new Response('Not Found', { status: 404, statusText: 'Not Found' })
      }
      return jsonResponse({ id: 'task_timeout_404', status: 'completed' })
    })

    const polled = await queryBopbopTaskStatus({ taskId: 'task_timeout_404', apiKey: TEST_API_KEY })
    const downloadPromise = polled.downloadVideo!(async () => {})
    const assertion = expect(downloadPromise).rejects.toThrow(
      '视频已生成，文件下载未完成 (HTTP 404)，请通过原任务取回，请勿重复生成。',
    )
    await vi.advanceTimersByTimeAsync(185_000)
    await assertion
  })

  it('stops immediately without retrying on permanent 403 delivery error', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: 'task_perm_403', status: 'completed' }))
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403, statusText: 'Forbidden' }))

    const polled = await queryBopbopTaskStatus({ taskId: 'task_perm_403', apiKey: TEST_API_KEY })
    await expect(polled.downloadVideo!(async () => {})).rejects.toThrow(
      '视频已生成，文件下载未完成 (HTTP 403)，请通过原任务取回，请勿重复生成。',
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('propagates DB lookup errors in getTaskExistingExternalId and resumes without duplicate submit', async () => {
    prismaMock.task.findUnique.mockRejectedValueOnce(new Error('DB_CONN_LOST'))
    await expect(getTaskExistingExternalId('task-delivery-404')).rejects.toThrow('DB_CONN_LOST')

    const existingExternalId = formatBopbopExternalId({
      providerId: 'bopbop',
      modelId: 'seedance2.5',
      taskId: 'task_resume_404',
    })
    prismaMock.task.findUnique.mockResolvedValueOnce({ externalId: existingExternalId })
    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        id: 'task_resume_404',
        status: 'completed',
        seconds: 5,
        resolution: '480p',
      }))
      .mockResolvedValueOnce(new Response('Not Found', { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '3' },
      }))

    const resolvedPromise = resolveVideoSourceFromGeneration(makeJob(), {
      userId: 'user-1',
      modelId: 'bopbop::seedance2.5',
      imageUrl: '',
      options: { prompt: 'resume test' },
    })
    await vi.advanceTimersByTimeAsync(10_000)
    const resolved = await resolvedPromise

    expect(generatorMock.generateVideo).not.toHaveBeenCalled()
    expect(resolved.videoBuffer).toEqual(Buffer.from([1, 2, 3]))
    expect(resolved.url).toBe('https://bopbop.tv/v1/videos/task_resume_404/content')
  })
})
