import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildMockRequest } from '../../../helpers/request'

interface SessionUserState {
  id: string
  actorId: string
  workspaceOwnerId: string
  role: 'personal' | 'admin' | 'writer'
  permissions: string[]
}

const state = vi.hoisted(() => ({
  seq: 1,
  user: {
    id: 'personal-1',
    actorId: 'personal-1',
    workspaceOwnerId: 'personal-1',
    role: 'personal',
    permissions: [],
  } as SessionUserState,
  projects: [] as Array<Record<string, unknown>>,
  novelProjects: new Map<string, Record<string, unknown>>(),
  runs: [] as Array<Record<string, unknown>>,
  skills: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: async () => ({
    session: {
      user: state.user,
    },
  }),
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        role: state.user.role,
        status: 'active',
      })),
      findMany: vi.fn(async () => []),
    },
    userPreference: {
      findUnique: vi.fn(async () => null),
    },
    work: {
      findFirst: vi.fn(async () => ({
        id: 'work-1',
        userId: state.user.workspaceOwnerId,
        createdById: state.user.actorId,
        members: [{ role: 'member', canManage: false, permissions: ['projectCreate'] }],
        projects: [],
      })),
    },
    project: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `project-${state.seq++}`
        const created = {
          id,
          name: String(data.name || 'Project'),
          description: (data.description as string | null) ?? null,
          userId: String(data.userId || state.user.workspaceOwnerId),
          workId: (data.workId as string | null) ?? 'work-1',
          createdById: String(data.createdById || state.user.actorId),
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
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return state.skills.filter((skill) => {
          if (!where) return true
          if (typeof where.stage === 'string' && skill.stage !== where.stage) return false
          if (typeof where.track === 'string' && skill.track !== where.track) return false
          if (typeof where.isDefault === 'boolean' && skill.isDefault !== where.isDefault) return false
          return true
        })
      }),
      findFirst: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        return state.skills.find((skill) => {
          if (!where) return true
          if (typeof where.id === 'string' && skill.id !== where.id) return false
          if (typeof where.slug === 'string' && skill.slug !== where.slug) return false
          if (typeof where.stage === 'string' && skill.stage !== where.stage) return false
          if (typeof where.track === 'string' && skill.track !== where.track) return false
          return true
        }) ?? null
      }),
    },
    workflowTemplate: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    frameosMaterial: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async ({ where }: { where?: { id?: string; userId?: string } }) => {
        return (
          state.runs.find(
            (r) => (!where?.id || r.id === where.id) && (!where?.userId || r.userId === where.userId),
          ) ?? null
        )
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    batchItem: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
    },
    batchRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date()
        const id = `run-${state.seq++}`
        const row = {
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
          items: [],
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
      deleteMany: vi.fn(async () => ({ count: 0 })),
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
  listSelectableModelsForViewer: vi.fn(() => [
    { modelKey: 'nori::nori-deepseek', name: 'DeepSeek', available: true },
  ]),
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

const emptyRouteContext = { params: Promise.resolve({}) }

function usePersonalSession() {
  state.user = {
    id: 'personal-1',
    actorId: 'personal-1',
    workspaceOwnerId: 'personal-1',
    role: 'personal',
    permissions: [],
  }
}

function useSubaccountSession() {
  state.user = {
    id: 'admin-1',
    actorId: 'writer-1',
    workspaceOwnerId: 'admin-1',
    role: 'writer',
    permissions: ['projectCreate'],
  }
}

function useAdminSession() {
  state.user = {
    id: 'admin-1',
    actorId: 'admin-1',
    workspaceOwnerId: 'admin-1',
    role: 'admin',
    permissions: ['admin'],
  }
}

describe('api contract - POST /api/projects batch_workflow stageSkillOverrides RBAC guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.seq = 1
    state.projects = []
    state.novelProjects.clear()
    state.runs = []
    state.skills = [
      {
        id: 'sk-rw-jike',
        userId: null,
        slug: 'rw-jike-shootable-drama',
        name: '即刻可拍短剧洗稿',
        track: 'short_drama_commerce',
        stage: 'script_rewrite',
        version: 1,
        parentSkillId: null,
        changeNote: null,
        isDefault: true,
        description: null,
        systemPrompt: 'JIKE_PROMPT',
        fewShotExamples: [],
        outputSchema: null,
        modelPreferences: null,
        qcRules: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]
    usePersonalSession()
  })

  it('allows personal user to create batch_workflow project when stageSkillOverrides is omitted or empty', async () => {
    const omittedRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '个人无覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
          },
        },
      }),
      emptyRouteContext,
    )
    expect(omittedRes.status).toBe(201)

    const emptyObjRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '个人空对象覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
            stageSkillOverrides: {},
          },
        },
      }),
      emptyRouteContext,
    )
    expect(emptyObjRes.status).toBe(201)

    const blankValueRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '个人空字符串覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
            stageSkillOverrides: { script_rewrite: '   ' },
          },
        },
      }),
      emptyRouteContext,
    )
    expect(blankValueRes.status).toBe(201)
    expect(state.projects).toHaveLength(3)
    expect(state.runs).toHaveLength(3)
  })

  it('rejects non-empty stageSkillOverrides for personal and subaccount users with 403 and rolls back project', async () => {
    usePersonalSession()
    const personalRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '个人越权覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
            stageSkillOverrides: { script_rewrite: 'rw-commerce-twist-hook' },
          },
        },
      }),
      emptyRouteContext,
    )
    const personalJson = await personalRes.json()
    expect(personalRes.status).toBe(403)
    expect(personalJson.error?.code).toBe('FORBIDDEN')
    expect(personalJson.error?.message).toBe('仅工作区管理员可指定阶段 Skill 覆盖配置。')
    expect(state.projects).toHaveLength(0)

    useSubaccountSession()
    const subRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '子账号越权覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
            stageSkillOverrides: { script_rewrite: 'rw-commerce-twist-hook' },
          },
        },
      }),
      emptyRouteContext,
    )
    const subJson = await subRes.json()
    expect(subRes.status).toBe(403)
    expect(subJson.error?.code).toBe('FORBIDDEN')
    expect(state.projects).toHaveLength(0)
  })

  it('allows admin user to create batch_workflow project with explicit stageSkillOverrides', async () => {
    useAdminSession()
    const adminRes = await createProject(
      buildMockRequest({
        path: '/api/projects',
        method: 'POST',
        body: {
          name: '管理员指定覆盖项目',
          workId: 'work-1',
          creationMode: 'batch_workflow',
          batchWorkflow: {
            templateId: 'builtin-template:short-drama-commerce-v2',
            stageSkillOverrides: { script_rewrite: 'rw-commerce-twist-hook' },
          },
        },
      }),
      emptyRouteContext,
    )
    const adminBody = await adminRes.json()
    expect(adminRes.status).toBe(201)
    expect(state.projects).toHaveLength(1)
    expect(state.runs).toHaveLength(1)
    const s2Stage = (adminBody.batchRun.templateSnapshot.stages as Array<{ stage: string; skillSlug: string }>)
      .find((stage) => stage.stage === 'script_rewrite')
    expect(s2Stage?.skillSlug).toBe('rw-commerce-twist-hook')
  })
})
