import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { buildMockRequest } from '../../helpers/request'
import { TASK_TYPE } from '@/lib/task/types'

const ledgerMock = vi.hoisted(() => ({
  confirmChargeWithRecord: vi.fn(),
  freezeBalance: vi.fn(),
  getBalance: vi.fn(),
  getSpendableBalance: vi.fn(),
  getFreezeByIdempotencyKey: vi.fn(),
  increasePendingFreezeAmount: vi.fn(),
  recordShadowUsage: vi.fn(),
  resolveFundingSource: vi.fn(),
  rollbackFreeze: vi.fn(),
}))

const modeMock = vi.hoisted(() => ({
  getBillingMode: vi.fn(),
}))

const generationGateMock = vi.hoisted(() => ({
  requireGenerationCredit: vi.fn(async () => undefined),
}))

const authMock = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
  requireProjectAuthLight: vi.fn(),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))

const serviceUsageMock = vi.hoisted(() => ({
  recordServiceUsage: vi.fn(async () => undefined),
}))

const understandProviderMock = vi.hoisted(() => ({
  understandVideoWithArk: vi.fn(),
  understandSourceStoryboardWithArk: vi.fn(),
}))

const probeMock = vi.hoisted(() => ({
  startVideoTimingProbe: vi.fn(),
}))

const submitTaskMock = vi.hoisted(() => vi.fn())
const cancelTaskMock = vi.hoisted(() => vi.fn(async () => ({ task: { id: 'task-1', status: 'canceled' }, cancelled: true })))

const nodeState = vi.hoisted(() => ({
  bindExists: false,
}))

const prismaMock = vi.hoisted(() => ({
  userPreference: {
    findUnique: vi.fn(async () => null),
  },
  user: {
    findMany: vi.fn(async () => []),
  },
  balanceTransaction: {
    groupBy: vi.fn(async () => []),
  },
  balanceFreeze: {
    groupBy: vi.fn(async () => []),
    findUnique: vi.fn(async () => ({ userId: 'user-1' })),
  },
  canvasNode: {
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      // Pre-check passes `{ id, canvasId }`; bindCanvasGenerationTaskToNode passes `{ id, canvasId, type, canvas }`
      if ('canvas' in where) {
        return nodeState.bindExists ? { id: 'node-1', data: {}, taskId: null } : null
      }
      return { id: 'node-1', data: {}, taskId: null }
    }),
    updateMany: vi.fn(async () => ({ count: nodeState.bindExists ? 1 : 0 })),
  },
  task: {
    findFirst: vi.fn(),
    findMany: vi.fn(async () => []),
  },
}))

vi.mock('@/lib/billing/ledger', () => ledgerMock)
vi.mock('@/lib/billing/mode', () => modeMock)
vi.mock('@/lib/billing/generation-gate', () => generationGateMock)
vi.mock('@/lib/api-auth', () => authMock)
vi.mock('@/lib/platform-services/usage', () => serviceUsageMock)
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/volcengine/video-understanding', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/volcengine/video-understanding')>()
  return {
    ...actual,
    understandVideoWithArk: understandProviderMock.understandVideoWithArk,
    understandSourceStoryboardWithArk: understandProviderMock.understandSourceStoryboardWithArk,
  }
})
vi.mock('@/lib/video-repaint/cut-detection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/video-repaint/cut-detection')>()
  return { ...actual, startVideoTimingProbe: probeMock.startVideoTimingProbe }
})
vi.mock('@/lib/canvas/access', () => ({ requireCanvasInProject: vi.fn(async () => ({ id: 'canvas-1' })) }))
vi.mock('@/lib/config-service', () => ({
  getProjectModelConfig: vi.fn(async () => ({
    analysisModel: 'openai::gpt-5',
    storyboardModel: 'volcengine::seedream-4',
  })),
  resolveProjectModelCapabilityGenerationOptions: vi.fn(async ({ runtimeSelections }: { runtimeSelections?: Record<string, unknown> }) => runtimeSelections || {}),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], providers: [], catalogRoutes: [] }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  viewerContextFromSession: () => ({ userId: 'user-1', role: 'admin' }),
  resolveModelKeyForViewer: (_cfg: unknown, key: string) => ({ allowed: true, modelKey: key, runtimeModelKey: key }),
}))
vi.mock('@/lib/task/resolve-locale', () => ({
  resolveRequiredTaskLocale: vi.fn(() => 'zh'),
}))
vi.mock('@/lib/task/submitter', () => ({ submitTask: submitTaskMock }))
vi.mock('@/lib/task/service', () => ({ cancelTask: cancelTaskMock }))

import { POST as understandPost } from '@/app/api/video-repaint/understand/route'
import { POST as canvasTextPost } from '@/app/api/projects/[projectId]/canvas/[canvasId]/generate-text/route'
import { POST as canvasStoryboardPost } from '@/app/api/projects/[projectId]/canvas/[canvasId]/generate-storyboard/route'

function buildUploadRequest() {
  const form = new FormData()
  form.set('file', new File([new Uint8Array([0, 1, 2])], 'demo.mp4', { type: 'video/mp4' }))
  form.set('mode', 'board')
  form.set('episodeNumber', '1')
  return new NextRequest('http://localhost/api/video-repaint/understand', {
    method: 'POST',
    body: form,
  })
}

describe('billing rollback on video-repaint understand validation and canvas node bind conflict', () => {
  const originalKey = process.env.ARK_API_KEY
  const originalModel = process.env.ARK_VIDEO_UNDERSTANDING_MODEL
  const originalSecret = process.env.VIDEO_REPAINT_FILE_HANDLE_SECRET

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.ARK_API_KEY = 'server-only-test-key'
    process.env.ARK_VIDEO_UNDERSTANDING_MODEL = 'doubao-seed-2-1-pro-260628'
    process.env.VIDEO_REPAINT_FILE_HANDLE_SECRET = 'test-handle-secret'

    modeMock.getBillingMode.mockResolvedValue('ENFORCE')
    ledgerMock.freezeBalance.mockResolvedValue('freeze-understand-1')
    ledgerMock.rollbackFreeze.mockResolvedValue(true)
    ledgerMock.confirmChargeWithRecord.mockResolvedValue(true)
    ledgerMock.getFreezeByIdempotencyKey.mockResolvedValue(null)
    ledgerMock.getBalance.mockResolvedValue({ balance: 500 })
    ledgerMock.resolveFundingSource.mockResolvedValue({ isMember: false, pointMode: null, ownerUserId: null })
    ledgerMock.increasePendingFreezeAmount.mockResolvedValue(true)

    authMock.requireUserAuth.mockResolvedValue({
      session: { user: { id: 'user-1', actorId: 'actor-1' } },
    })
    authMock.requireProjectAuthLight.mockResolvedValue({
      session: { user: { id: 'user-1', name: '测试用户' } },
      project: { id: 'project-1', userId: 'user-1' },
    })

    probeMock.startVideoTimingProbe.mockImplementation(() => ({
      duration: Promise.resolve(null),
      cuts: Promise.resolve({ status: 'done', cutTimes: [] }),
      dispose: vi.fn(async () => undefined),
    }))

    nodeState.bindExists = false
    submitTaskMock.mockResolvedValue({
      success: true,
      async: true,
      taskId: 'task-canvas-1',
      runId: 'run-canvas-1',
      status: 'queued',
      deduped: false,
    })
  })

  afterEach(() => {
    if (originalKey === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = originalKey
    if (originalModel === undefined) delete process.env.ARK_VIDEO_UNDERSTANDING_MODEL
    else process.env.ARK_VIDEO_UNDERSTANDING_MODEL = originalModel
    if (originalSecret === undefined) delete process.env.VIDEO_REPAINT_FILE_HANDLE_SECRET
    else process.env.VIDEO_REPAINT_FILE_HANDLE_SECRET = originalSecret
  })

  it('rolls back withTextBilling freeze when understand returns empty analysis', async () => {
    understandProviderMock.understandVideoWithArk.mockResolvedValueOnce({
      fileId: 'file-1',
      model: 'doubao-seed-2-1-pro-260628',
      fps: 0.5,
      text: '',
      episodeScript: '',
      analysis: null,
      usage: { inputTokens: 120, outputTokens: 20 },
      validation: { valid: true, errors: [], warnings: [] },
    })

    const response = await understandPost(buildUploadRequest() as never, { params: Promise.resolve({}) })
    expect(response.status).toBe(502)
    expect(ledgerMock.freezeBalance).toHaveBeenCalledTimes(1)
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledWith('freeze-understand-1')
    expect(ledgerMock.confirmChargeWithRecord).not.toHaveBeenCalled()
    expect(serviceUsageMock.recordServiceUsage).not.toHaveBeenCalled()
  })

  it('rolls back withTextBilling freeze when understand cannot resolve video duration', async () => {
    understandProviderMock.understandVideoWithArk.mockResolvedValueOnce({
      fileId: 'file-1',
      model: 'doubao-seed-2-1-pro-260628',
      fps: 0.5,
      text: 'ok',
      episodeScript: '第1集',
      analysis: {
        source_episode: { duration_seconds: 0 },
      },
      usage: { inputTokens: 120, outputTokens: 20 },
      validation: { valid: true, errors: [], warnings: [] },
    })

    const response = await understandPost(buildUploadRequest() as never, { params: Promise.resolve({}) })
    expect(response.status).toBe(400)
    expect(ledgerMock.freezeBalance).toHaveBeenCalledTimes(1)
    expect(ledgerMock.rollbackFreeze).toHaveBeenCalledWith('freeze-understand-1')
    expect(ledgerMock.confirmChargeWithRecord).not.toHaveBeenCalled()
    expect(serviceUsageMock.recordServiceUsage).not.toHaveBeenCalled()
  })

  it('confirms withTextBilling and records service usage only when understand validation passes', async () => {
    understandProviderMock.understandVideoWithArk.mockResolvedValueOnce({
      fileId: 'file-1',
      model: 'doubao-seed-2-1-pro-260628',
      fps: 0.5,
      text: 'ok',
      episodeScript: '第1集',
      analysis: {
        source_episode: { duration_seconds: 15 },
      },
      usage: { inputTokens: 120, outputTokens: 30 },
      validation: { valid: true, errors: [], warnings: [] },
    })

    const response = await understandPost(buildUploadRequest() as never, { params: Promise.resolve({}) })
    expect(response.status).toBe(200)
    expect(ledgerMock.freezeBalance).toHaveBeenCalledTimes(1)
    expect(ledgerMock.confirmChargeWithRecord).toHaveBeenCalledTimes(1)
    expect(ledgerMock.rollbackFreeze).not.toHaveBeenCalled()
    expect(serviceUsageMock.recordServiceUsage).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'actor-1',
      inputTokens: 120,
      outputTokens: 30,
    }))
  })

  it('cancels newly submitted task on 409 node-bind conflict in canvas generate-text', async () => {
    const response = await canvasTextPost(
      buildMockRequest({
        path: '/api/projects/project-1/canvas/canvas-1/generate-text',
        method: 'POST',
        headers: { 'accept-language': 'zh' },
        body: { nodeId: 'node-1', prompt: '续写剧情', modelKey: 'openai::gpt-5' },
      }),
      { params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }) },
    )

    expect(response.status).toBe(409)
    expect(submitTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      type: TASK_TYPE.CANVAS_TEXT_GENERATION,
      targetId: 'node-1',
    }))
    expect(cancelTaskMock).toHaveBeenCalledWith(
      'task-canvas-1',
      expect.stringContaining('binding'),
      { projectId: 'project-1' },
    )
  })

  it('cancels newly submitted task on 409 node-bind conflict in canvas generate-storyboard', async () => {
    const response = await canvasStoryboardPost(
      buildMockRequest({
        path: '/api/projects/project-1/canvas/canvas-1/generate-storyboard',
        method: 'POST',
        headers: { 'accept-language': 'zh' },
        body: {
          nodeId: 'node-1',
          prompt: '雨夜车站分镜',
          modelKey: 'volcengine::seedream-4',
          count: 4,
        },
      }),
      { params: Promise.resolve({ projectId: 'project-1', canvasId: 'canvas-1' }) },
    )

    expect(response.status).toBe(409)
    expect(submitTaskMock).toHaveBeenCalledWith(expect.objectContaining({
      type: TASK_TYPE.CANVAS_STORYBOARD_PLAN,
      targetId: 'node-1',
    }))
    expect(cancelTaskMock).toHaveBeenCalledWith(
      'task-canvas-1',
      expect.stringContaining('binding'),
      { projectId: 'project-1' },
    )
  })
})
