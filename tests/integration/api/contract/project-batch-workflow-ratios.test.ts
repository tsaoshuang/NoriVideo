import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'

interface StoredRunRow {
  id: string
  userId: string
  createdById: string
  workId: string | null
  projectId: string
  templateId: string
  templateSnapshot: Record<string, unknown>
  title: string
  track: string
  runMode: string
  status: string
  totalItems: number
  completedItems: number
  failedItems: number
  createdAt: Date
  updatedAt: Date
  items: Array<Record<string, unknown>>
}

const state = vi.hoisted(() => ({
  authenticated: true,
  seq: 1,
  projects: [] as Array<Record<string, unknown>>,
  novelProjects: new Map<string, Record<string, unknown>>(),
  runs: [] as StoredRunRow[],
}))

vi.mock('@/lib/api-auth', () => {
  const unauthorized = () =>
    new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })

  return {
    isErrorResponse: (value: unknown) => value instanceof Response,
    requireUserAuth: async () => {
      if (!state.authenticated) return unauthorized()
      return {
        session: {
          user: {
            id: 'user-1',
            actorId: 'user-1',
            workspaceOwnerId: 'user-1',
            role: 'admin',
            permissions: ['projectCreate'],
          },
        },
      }
    },
    requireProjectAuthLight: async (projectId: string) => {
      if (!state.authenticated) return unauthorized()
      const project = state.projects.find((p) => p.id === projectId)
      if (!project) {
        return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      }
      return {
        session: {
          user: {
            id: 'user-1',
            actorId: 'user-1',
            workspaceOwnerId: 'user-1',
            role: 'admin',
            permissions: ['projectCreate'],
          },
        },
        project,
      }
    },
  }
})

const prismaMock = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(async () => ({ id: 'user-1', role: 'admin', status: 'active' })),
      findMany: vi.fn(async () => []),
    },
    userPreference: {
      findUnique: vi.fn(async () => null),
    },
    work: {
      findFirst: vi.fn(async () => ({ id: 'work-1', members: [], projects: [] })),
    },
    project: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `project-${state.seq++}`
        const created = {
          id,
          name: String(data.name || 'Project'),
          description: (data.description as string | null) ?? null,
          userId: String(data.userId || 'user-1'),
          workId: (data.workId as string | null) ?? 'work-1',
          createdById: String(data.createdById || 'user-1'),
          canvas: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        state.projects.push(created)
        return created
      }),
      findFirst: vi.fn(async ({ where }: { where?: { id?: string } }) => {
        if (!where?.id) return state.projects[0] ?? null
        return state.projects.find((p) => p.id === where.id) ?? null
      }),
      findMany: vi.fn(async () => state.projects),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.projects = state.projects.filter((p) => p.id !== where.id)
        return { id: where.id }
      }),
    },
    projectMember: {
      create: vi.fn(async () => ({ id: `pm-${state.seq++}` })),
    },
    novelPromotionProject: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `np-${state.seq++}`, ...data }
        state.novelProjects.set(String(data.projectId), row)
        return row
      }),
      findUnique: vi.fn(async ({ where }: { where: { projectId: string } }) =>
        state.novelProjects.get(where.projectId) ?? null,
      ),
      updateMany: vi.fn(async ({ where, data }: { where: { projectId: string }; data: Record<string, unknown> }) => {
        const existing = state.novelProjects.get(where.projectId)
        if (!existing) return { count: 0 }
        state.novelProjects.set(where.projectId, { ...existing, ...data })
        return { count: 1 }
      }),
    },
    novelPromotionEpisode: {
      create: vi.fn(async () => ({ id: `ep-${state.seq++}` })),
    },
    workflowAssignment: {
      create: vi.fn(async () => ({ uuid: `assign-${state.seq++}` })),
    },
    workflowSkill: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    workflowTemplate: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    frameosMaterial: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    batchRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date()
        const id = `run-${state.seq++}`
        const rawItems = ((data.items as { create?: Array<Record<string, unknown>> } | undefined)?.create) || []
        const row: StoredRunRow = {
          id,
          userId: String(data.userId),
          createdById: String(data.createdById),
          workId: (data.workId as string | null) ?? null,
          projectId: String(data.projectId),
          templateId: String(data.templateId),
          templateSnapshot: (data.templateSnapshot as Record<string, unknown>) || {},
          title: String(data.title || 'Batch Run'),
          track: String(data.track || 'short_drama_commerce'),
          runMode: String(data.runMode || 'gated'),
          status: String(data.status || 'draft'),
          totalItems: Number(data.totalItems || 0),
          completedItems: 0,
          failedItems: 0,
          createdAt: now,
          updatedAt: now,
          items: rawItems.map((item, idx) => ({
            id: `item-${state.seq++}-${idx}`,
            batchRunId: id,
            revision: 0,
            executionKey: null,
            ...item,
            errorMessage: null,
            createdAt: now,
            updatedAt: now,
          })),
        }
        state.runs.push(row)
        return row
      }),
      findFirst: vi.fn(async ({ where }: { where?: { id?: string; userId?: string } }) => {
        return (
          state.runs.find(
            (r) => (!where?.id || r.id === where.id) && (!where?.userId || r.userId === where.userId),
          ) ?? null
        )
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const idx = state.runs.findIndex((r) => r.id === where.id)
        if (idx < 0) throw new Error(`Run not found: ${where.id}`)
        const updated: StoredRunRow = {
          ...state.runs[idx],
          ...(data as Partial<StoredRunRow>),
          updatedAt: new Date(),
        }
        state.runs[idx] = updated
        return updated
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    batchItem: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async ({ where }: { where?: { batchRunId?: string; id?: string } } = {}) => {
        const items = where?.batchRunId
          ? (state.runs.find((r) => r.id === where.batchRunId)?.items ?? [])
          : state.runs.flatMap((r) => r.items)
        return where?.id ? items.filter((item) => item.id === where.id) : items
      }),
    },
  }
  return {
    ...tx,
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined),
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: vi.fn(() => ({ routes: [] })),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  listSelectableModelsForViewer: vi.fn((_cfg: unknown, type: 'llm' | 'image' | 'video') => {
    if (type === 'image') {
      return [
        { modelKey: 'nori::nori-image-fast', name: 'Fast Image', available: true },
        { modelKey: 'bopbop::gpt-image-2.5', name: 'GPT Image 2.5', available: true },
      ]
    }
    if (type === 'video') {
      return [
        { modelKey: 'nori::wan3.0', name: 'Wan 3.0', available: true },
        { modelKey: 'bopbop::seedance2.5', name: 'Seedance 2.5', available: true },
      ]
    }
    return [{ modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true }]
  }),
  resolveSelectableModelKeyForViewer: vi.fn((_cfg: unknown, modelKey: string) => modelKey),
  resolveModelKeyForViewer: vi.fn((_cfg: unknown, modelKey: string) => ({
    allowed: true,
    modelKey,
    runtimeModelKey: modelKey,
  })),
}))
vi.mock('@/lib/logging/core', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  createScopedLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    event: vi.fn(),
  }),
}))

import { POST as createProject } from '@/app/api/projects/route'
import { POST as createRun } from '@/app/api/batch-workflow/runs/route'
import { PATCH as patchRun } from '@/app/api/batch-workflow/runs/[runId]/route'

const emptyRouteContext = { params: Promise.resolve({}) }

describe('api contract - project & batch workflow separate image/video aspect ratios', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.authenticated = true
    state.seq = 1
    state.projects = []
    state.novelProjects.clear()
    state.runs = []
  })

  it('rejects unauthenticated project creation with 401 and creates no project or run', async () => {
    state.authenticated = false
    const res = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '未登录项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
        },
      }),
      emptyRouteContext,
    )

    expect(res.status).toBe(401)
    expect(state.projects).toHaveLength(0)
    expect(state.runs).toHaveLength(0)
  })

  it('defaults batch_workflow project imageAspectRatio to 16:9 and videoAspectRatio to 9:16 independently', async () => {
    const res = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '工作流默认尺寸',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            pastedScript: '第1集 城市夜景开场',
          },
        },
      }),
      emptyRouteContext,
    )
    const body = await res.json()

    expect(res.status).toBe(201)
    expect(body.batchRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(body.batchRun.modelConfig.videoAspectRatio).toBe('9:16')
    expect(body.batchRun.items[0]?.inputPayload.aspectRatio).toBe('9:16')
    expect(state.novelProjects.get(body.project.id)?.videoRatio).toBe('9:16')
  })

  it('persists explicit separate imageAspectRatio and videoAspectRatio and clamps unsupported model ratios', async () => {
    const customRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '分离尺寸项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            pastedScript: '第1集 双尺寸独立配置',
            modelConfig: {
              imageModelKey: 'bopbop::gpt-image-2.5',
              imageAspectRatio: '3:2',
              videoModelKey: 'nori::wan3.0',
              videoAspectRatio: '9:16',
            },
          },
        },
      }),
      emptyRouteContext,
    )
    const customBody = await customRes.json()

    expect(customRes.status).toBe(201)
    expect(customBody.batchRun.modelConfig.imageAspectRatio).toBe('3:2')
    expect(customBody.batchRun.modelConfig.videoAspectRatio).toBe('9:16')
    expect(customBody.batchRun.items[0]?.inputPayload.aspectRatio).toBe('9:16')

    const clampedRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '模型能力钳制项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            pastedScript: '第1集 超宽图钳制测试',
            modelConfig: {
              imageModelKey: 'bopbop::gpt-image-2.5',
              imageAspectRatio: '21:9',
              videoModelKey: 'bopbop::seedance2.5',
              videoAspectRatio: 'adaptive',
            },
          },
        },
      }),
      emptyRouteContext,
    )
    const clampedBody = await clampedRes.json()

    expect(clampedRes.status).toBe(201)
    expect(clampedBody.batchRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(clampedBody.batchRun.modelConfig.videoAspectRatio).toBe('9:16')
  })

  it('rejects invalid imageAspectRatio, videoAspectRatio, and seed item aspectRatio with 400 INVALID_PARAMS', async () => {
    const badImageRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '非法图片尺寸',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            modelConfig: { imageAspectRatio: 'adaptive' },
          },
        },
      }),
      emptyRouteContext,
    )
    expect(badImageRes.status).toBe(400)
    expect((await badImageRes.json()).error.code).toBe('INVALID_PARAMS')

    const badVideoRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '非法视频尺寸',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            modelConfig: { videoAspectRatio: '3:2' },
          },
        },
      }),
      emptyRouteContext,
    )
    expect(badVideoRes.status).toBe(400)
    expect((await badVideoRes.json()).error.code).toBe('INVALID_PARAMS')

    const badItemRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '非法条目尺寸',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            items: [{ input: { pastedScript: 'test', aspectRatio: 'auto' } }],
          },
        },
      }),
      emptyRouteContext,
    )
    expect(badItemRes.status).toBe(400)
    expect((await badItemRes.json()).error.code).toBe('INVALID_PARAMS')
    expect(state.projects).toHaveLength(0)
    expect(state.runs).toHaveLength(0)
  })

  it('creates and patches batch runs with independent imageAspectRatio and videoAspectRatio', async () => {
    const projectRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '批次接口项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          videoRatio: '16:9',
        },
      }),
      emptyRouteContext,
    )
    const projectBody = await projectRes.json()
    expect(projectRes.status).toBe(201)
    expect(projectBody.batchRun.modelConfig.imageAspectRatio).toBe('16:9')
    expect(projectBody.batchRun.modelConfig.videoAspectRatio).toBe('16:9')

    const createRunRes = await createRun(
      buildMockRequest({
        path: '/api/batch-workflow/runs',
        method: 'POST',
        body: {
          projectId: projectBody.project.id,
          modelConfig: {
            imageAspectRatio: '3:4',
            videoAspectRatio: '9:16',
          },
          items: [{ input: { pastedScript: '第2集 独立比例批次' } }],
        },
      }),
      emptyRouteContext,
    )
    const createRunBody = await createRunRes.json()
    expect(createRunRes.status).toBe(201)
    expect(createRunBody.run.modelConfig.imageAspectRatio).toBe('3:4')
    expect(createRunBody.run.modelConfig.videoAspectRatio).toBe('9:16')

    const patchVideoRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: {
          modelConfig: {
            videoAspectRatio: '16:9',
          },
        },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    const patchVideoBody = await patchVideoRes.json()
    expect(patchVideoRes.status).toBe(200)
    expect(patchVideoBody.run.modelConfig.imageAspectRatio).toBe('3:4')
    expect(patchVideoBody.run.modelConfig.videoAspectRatio).toBe('16:9')

    const invalidPatchRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: {
          modelConfig: {
            imageAspectRatio: 'adaptive',
          },
        },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(invalidPatchRes.status).toBe(400)
    expect((await invalidPatchRes.json()).error.code).toBe('INVALID_PARAMS')

    // Rejects malformed partial video modelConfig fields
    const badDurationRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: { modelConfig: { videoDurationSeconds: 0 } },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(badDurationRes.status).toBe(400)

    const badInputModeRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: { modelConfig: { videoInputMode: 'video' } },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(badInputModeRes.status).toBe(400)

    // Blocks videoModelKey switch while storyboard is actively running, then allows mid-run S4->S5 & async S5 switching
    const targetRun = state.runs.find((r) => r.id === createRunBody.run.id)!
    const targetItem = targetRun.items[0] as Record<string, unknown>
    targetItem.revision = 3
    targetItem.stageStates = {
      script_analysis: { status: 'completed', skillSlug: '' },
      script_rewrite: { status: 'completed', skillSlug: '' },
      asset_extraction: { status: 'completed', skillSlug: '' },
      storyboard: { status: 'running', skillSlug: '', startedAt: new Date().toISOString() },
      video_gen: { status: 'pending', skillSlug: '' },
    }

    const busyStoryboardRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: { expectedRevision: 3, modelConfig: { videoModelKey: 'bopbop::seedance2.5' } },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(busyStoryboardRes.status).toBe(409)
    expect((await busyStoryboardRes.json()).error.code).toBe('STAGE_ALREADY_RUNNING')

    // After storyboard finishes and async video tasks are already in-flight, expectedRevision mismatch still returns 409 STALE_REVISION
    targetItem.stageStates = {
      script_analysis: { status: 'completed', skillSlug: '' },
      script_rewrite: { status: 'completed', skillSlug: '' },
      asset_extraction: { status: 'completed', skillSlug: '' },
      storyboard: { status: 'completed', skillSlug: '' },
      video_gen: { status: 'running', skillSlug: '', startedAt: new Date().toISOString(), taskIds: ['task-shot-1'] },
    }
    const staleRevRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: { expectedRevision: 1, modelConfig: { videoModelKey: 'bopbop::seedance2.5' } },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(staleRevRes.status).toBe(409)
    expect((await staleRevRes.json()).error.code).toBe('STALE_REVISION')

    // Matching expectedRevision succeeds for mid-run / async post-submission S5 model switch
    const validMidRunSwitchRes = await patchRun(
      buildMockRequest({
        path: `/api/batch-workflow/runs/${createRunBody.run.id}`,
        method: 'PATCH',
        body: { expectedRevision: 3, modelConfig: { videoModelKey: 'bopbop::seedance2.5' } },
      }),
      { params: Promise.resolve({ runId: createRunBody.run.id }) },
    )
    expect(validMidRunSwitchRes.status).toBe(200)
    expect((await validMidRunSwitchRes.json()).run.modelConfig.videoModelKey).toBe('bopbop::seedance2.5')
  })
})
