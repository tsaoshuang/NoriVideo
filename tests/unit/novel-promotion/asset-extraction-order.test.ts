import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'
import { buildMockRequest } from '../../helpers/request'
import { collectAllViolations, collectViolationsForContent } from '../../../scripts/guards/no-internal-task-sync-fallback.mjs'

const state = vi.hoisted(() => ({
  order: [] as string[],
  graphRuns: new Map<string, { id: string; projectId: string; userId: string }>(),
}))

const authMock = vi.hoisted(() => ({
  requireProjectAuth: vi.fn(),
  isErrorResponse: (value: unknown) => value instanceof Response,
}))

const prismaMock = vi.hoisted(() => ({
  graphRun: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      state.order.push(`assertRunWritable:${where.id}`)
      return state.graphRuns.get(where.id) || null
    }),
  },
  novelPromotionEpisode: {
    findMany: vi.fn(),
  },
}))

const configMock = vi.hoisted(() => ({
  getProjectModelConfig: vi.fn(async () => ({ analysisModel: 'openlux::gemini-3.6-flash' })),
  extractModelKey: vi.fn((value: string) => value),
}))

const platformConfigMock = vi.hoisted(() => ({
  getPlatformServiceConfigResponse: vi.fn(() => ({ models: [], providers: [], catalogRoutes: [] })),
}))

const modelSelectionMock = vi.hoisted(() => ({
  resolveModelKeyForViewer: vi.fn((_cfg: unknown, key: string) => ({ allowed: true, modelKey: key })),
  viewerContextFromSession: vi.fn(() => ({ userId: 'user-1', role: 'user' })),
}))

const billingMock = vi.hoisted(() => ({
  withTextBilling: vi.fn(async (
    _userId: string,
    _model: string,
    _inTok: number,
    _outTok: number,
    _meta: unknown,
    fn: () => Promise<unknown>,
  ) => {
    state.order.push('withTextBilling')
    return await fn()
  }),
}))

const extractionMock = vi.hoisted(() => ({
  executeAssetExtraction: vi.fn(async () => {
    state.order.push('executeAssetExtraction')
    return {
      package: {
        version: 'asset-extraction-v1',
        worldBackground: '架空都市',
        characters: [{ id: 'c1', name: '林夏' }],
        environments: [{ id: 'e1', name: '雨夜车站' }],
        props: [{ id: 'p1', name: '怀表' }],
        warnings: [],
      },
      rawText: '{}',
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    }
  }),
}))

const persistMock = vi.hoisted(() => ({
  persistAssetExtractionPackage: vi.fn(async (input: { clearExisting?: boolean }) => {
    state.order.push(`persistAssetExtractionPackage:clearExisting=${String(input.clearExisting)}`)
    return { characters: 1, environments: 1, props: 1 }
  }),
}))

const runRuntimeMock = vi.hoisted(() => ({
  createArtifact: vi.fn(async (params: { runId: string }) => {
    state.order.push(`createArtifact:${params.runId}`)
    return { id: 'artifact-1', runId: params.runId }
  }),
}))

const routeTaskMock = vi.hoisted(() => ({
  maybeSubmitLLMTask: vi.fn(async (): Promise<NextResponse | null> => {
    state.order.push('maybeSubmitLLMTask')
    return NextResponse.json({
      success: true,
      async: true,
      taskId: 'task-1',
      runId: 'run-valid',
      status: 'queued',
      deduped: false,
    })
  }),
}))

vi.mock('@/lib/api-auth', () => authMock)
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/config-service', () => configMock)
vi.mock('@/lib/platform-services/config', () => platformConfigMock)
vi.mock('@/lib/platform-services/model-selection', () => modelSelectionMock)
vi.mock('@/lib/billing/service', () => billingMock)
vi.mock('@/lib/novel-promotion/asset-extraction', () => extractionMock)
vi.mock('@/lib/novel-promotion/project-import-pipeline', () => persistMock)
vi.mock('@/lib/run-runtime/service', () => runRuntimeMock)
vi.mock('@/lib/llm-observe/route-task', () => routeTaskMock)

import { POST } from '@/app/api/novel-promotion/[projectId]/asset-extraction/route'

const routeContext = { params: Promise.resolve({ projectId: 'project-1' }) }

describe('asset-extraction route ordering and sync guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.order = []
    state.graphRuns.clear()
    state.graphRuns.set('run-valid', { id: 'run-valid', projectId: 'project-1', userId: 'user-1' })
    state.graphRuns.set('run-foreign-project', { id: 'run-foreign-project', projectId: 'project-other', userId: 'user-1' })
    state.graphRuns.set('run-foreign-user', { id: 'run-foreign-user', projectId: 'project-1', userId: 'user-other' })

    authMock.requireProjectAuth.mockResolvedValue({
      session: { user: { id: 'user-1', actorId: 'actor-1' } },
      project: { id: 'project-1', userId: 'user-1' },
      novelData: { id: 'novel-1', artStylePrompt: '写实电影感' },
    })

    prismaMock.novelPromotionEpisode.findMany.mockResolvedValue([
      { episodeNumber: 1, name: '第1集', description: null, novelText: '人物：林夏。场景：雨夜车站。' },
    ])
  })

  it('rejects non-existent, foreign-project, and foreign-user runId on sync path before billing, LLM, or clearExisting', async () => {
    for (const badRunId of ['run-missing', 'run-foreign-project', 'run-foreign-user', '   ']) {
      state.order = []
      vi.clearAllMocks()
      const response = await POST(
        buildMockRequest({
          path: '/api/novel-promotion/project-1/asset-extraction',
          method: 'POST',
          query: { sync: '1' },
          body: {
            runId: badRunId,
            persist: true,
            clearExisting: true,
            episodes: [{ episodeNumber: 1, title: '第1集', sourceText: '林夏走进车站。' }],
          },
        }),
        routeContext,
      )

      expect(response.status).toBe(404)
      expect(billingMock.withTextBilling).not.toHaveBeenCalled()
      expect(extractionMock.executeAssetExtraction).not.toHaveBeenCalled()
      expect(persistMock.persistAssetExtractionPackage).not.toHaveBeenCalled()
      expect(runRuntimeMock.createArtifact).not.toHaveBeenCalled()
      expect(routeTaskMock.maybeSubmitLLMTask).not.toHaveBeenCalled()
    }
  })

  it('rejects invalid and foreign runId on async path before maybeSubmitLLMTask, billing, or DB wipe', async () => {
    for (const badRunId of ['run-missing', 'run-foreign-project', 'run-foreign-user']) {
      state.order = []
      vi.clearAllMocks()
      const response = await POST(
        buildMockRequest({
          path: '/api/novel-promotion/project-1/asset-extraction',
          method: 'POST',
          body: {
            async: true,
            persist: true,
            clearExisting: true,
            runId: badRunId,
          },
        }),
        routeContext,
      )

      expect(response.status).toBe(404)
      expect(routeTaskMock.maybeSubmitLLMTask).not.toHaveBeenCalled()
      expect(billingMock.withTextBilling).not.toHaveBeenCalled()
      expect(extractionMock.executeAssetExtraction).not.toHaveBeenCalled()
      expect(persistMock.persistAssetExtractionPackage).not.toHaveBeenCalled()
    }
  })

  it('validates runId before maybeSubmitLLMTask on valid async requests and preserves FosWorkbenchOverview/FosAssetSetting contract', async () => {
    const withRun = await POST(
      buildMockRequest({
        path: '/api/novel-promotion/project-1/asset-extraction',
        method: 'POST',
        body: {
          async: true,
          persist: true,
          clearExisting: true,
          runId: 'run-valid',
        },
      }),
      routeContext,
    )

    expect(withRun.status).toBe(200)
    expect(state.order).toEqual(['assertRunWritable:run-valid', 'maybeSubmitLLMTask'])
    expect(billingMock.withTextBilling).not.toHaveBeenCalled()
    expect(routeTaskMock.maybeSubmitLLMTask).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        runId: 'run-valid',
        persist: true,
        clearExisting: true,
      }),
    }))

    state.order = []
    vi.clearAllMocks()
    const uiCaller = await POST(
      buildMockRequest({
        path: '/api/novel-promotion/project-1/asset-extraction',
        method: 'POST',
        body: { async: true, persist: true, clearExisting: true },
      }),
      routeContext,
    )
    expect(uiCaller.status).toBe(200)
    expect(state.order).toEqual(['maybeSubmitLLMTask'])
    expect(prismaMock.graphRun.findUnique).not.toHaveBeenCalled()
  })

  it('validates runId first and unifies persist semantics on sync path', async () => {
    routeTaskMock.maybeSubmitLLMTask.mockImplementationOnce(async () => {
      state.order.push('maybeSubmitLLMTask')
      return null
    })

    const defaultPersistRes = await POST(
      buildMockRequest({
        path: '/api/novel-promotion/project-1/asset-extraction',
        method: 'POST',
        query: { sync: '1' },
        body: { runId: 'run-valid' },
      }),
      routeContext,
    )
    expect(defaultPersistRes.status).toBe(200)
    expect(state.order).toEqual([
      'assertRunWritable:run-valid',
      'maybeSubmitLLMTask',
      'withTextBilling',
      'executeAssetExtraction',
      'persistAssetExtractionPackage:clearExisting=true',
      'createArtifact:run-valid',
    ])
    expect(runRuntimeMock.createArtifact).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'run-valid',
      expectedProjectId: 'project-1',
      expectedUserId: 'user-1',
    }))

    state.order = []
    vi.clearAllMocks()
    const skipPersistRes = await POST(
      buildMockRequest({
        path: '/api/novel-promotion/project-1/asset-extraction',
        method: 'POST',
        body: {
          runId: 'run-valid',
          persist: false,
          episodes: [{ episodeNumber: 1, title: '第1集', sourceText: '林夏走进车站。' }],
        },
      }),
      routeContext,
    )
    expect(skipPersistRes.status).toBe(200)
    expect(persistMock.persistAssetExtractionPackage).not.toHaveBeenCalled()
    expect(runRuntimeMock.createArtifact).toHaveBeenCalledTimes(1)
  })

  it('keeps no-internal-task-sync-fallback guard clean on repo routes while catching sync fallthroughs', () => {
    const repoCheck = collectAllViolations(process.cwd())
    expect(repoCheck.violations).toEqual([])

    const fallthroughViolations = collectViolationsForContent(
      'src/app/api/novel-promotion/[projectId]/example/route.ts',
      `
        import { maybeSubmitLLMTask } from '@/lib/llm-observe/route-task'
        export const POST = async (request: Request) => {
          const asyncTaskResponse = await maybeSubmitLLMTask({ request })
          if (asyncTaskResponse) return asyncTaskResponse
          return await withTextBilling('u', 'm', 100, 100, {}, async () => null)
        }
      `,
    )
    expect(fallthroughViolations).toHaveLength(1)

    const shouldRunSyncViolations = collectViolationsForContent(
      'src/app/api/novel-promotion/[projectId]/example/route.ts',
      `
        import { shouldRunSyncTask } from '@/lib/llm-observe/route-task'
        export const POST = async (request: Request) => {
          if (shouldRunSyncTask(request)) return Response.json({ ok: true })
          return Response.json({ ok: false })
        }
      `,
    )
    expect(shouldRunSyncViolations).toHaveLength(1)
  })
})
