import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'
import type { AuthSession } from '@/lib/api-auth'
import { buildMockRequest } from '../../../helpers/request'

interface MockUserRow {
  id: string
  name: string
  role: string
  workspaceOwnerId: string | null
}

interface MockSkillRow {
  id: string
  userId: string | null
  slug: string
  name: string
  track: string
  stage: string
  version: number
  parentSkillId: string | null
  changeNote: string | null
  isDefault: boolean
  description: string | null
  systemPrompt: string
  fewShotExamples: unknown
  outputSchema: unknown
  modelPreferences: unknown
  qcRules: unknown
  createdAt: Date
  updatedAt: Date
}

interface MockTemplateRow {
  id: string
  userId: string | null
  slug: string
  name: string
  track: string
  description: string | null
  stages: unknown
  isDefault: boolean
  createdAt: Date
  updatedAt: Date
}

interface MockRunRow {
  id: string
  userId: string
  createdById: string
  workId: string | null
  projectId: string
  templateId: string
  templateSnapshot: unknown
  title: string
  track: string
  runMode: string
  status: string
  totalItems: number
  completedItems: number
  failedItems: number
  createdAt: Date
  updatedAt: Date
}

interface WhereClause {
  id?: string | { not?: string; in?: string[] }
  userId?: string | null | { not?: string | null }
  slug?: string
  stage?: string | { in?: string[] }
  track?: string
  isDefault?: boolean
  OR?: WhereClause[]
  AND?: WhereClause[]
}

const CAOSHUANG_ID = 'user_caoshuang'
const OTHER_ADMIN_ID = 'user_other_admin'
const MEMBER_ID = 'user_member'

const authState = vi.hoisted(() => ({
  user: null as AuthSession['user'] | null,
}))

const db = vi.hoisted(() => ({
  users: new Map<string, MockUserRow>(),
  skills: [] as MockSkillRow[],
  templates: [] as MockTemplateRow[],
  runs: [] as MockRunRow[],
  seq: 1,
}))

function matchesIdFilter(val: string, filter?: string | { not?: string; in?: string[] }): boolean {
  if (filter === undefined) return true
  if (typeof filter === 'string') return val === filter
  if (filter.not !== undefined && val === filter.not) return false
  if (Array.isArray(filter.in) && !filter.in.includes(val)) return false
  return true
}

function matchesUserIdFilter(val: string | null, filter?: string | null | { not?: string | null }): boolean {
  if (filter === undefined) return true
  if (filter === null) return val === null
  if (typeof filter === 'string') return val === filter
  if (filter.not !== undefined) return val !== filter.not
  return true
}

function matchesSkillWhere(s: MockSkillRow, where?: WhereClause): boolean {
  if (!where) return true
  if (!matchesIdFilter(s.id, where.id)) return false
  if (!matchesUserIdFilter(s.userId, where.userId)) return false
  if (where.slug && s.slug !== where.slug) return false
  if (where.track && s.track !== where.track) return false
  if (where.isDefault !== undefined && s.isDefault !== where.isDefault) return false
  if (where.stage) {
    if (typeof where.stage === 'string' && s.stage !== where.stage) return false
    if (typeof where.stage === 'object' && Array.isArray(where.stage.in) && !where.stage.in.includes(s.stage)) return false
  }
  if (where.OR && !where.OR.some((clause) => matchesSkillWhere(s, clause))) return false
  if (where.AND && !where.AND.every((clause) => matchesSkillWhere(s, clause))) return false
  return true
}

const prismaMock = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.users.get(where.id) || null),
    },
    workflowSkill: {
      findMany: vi.fn(async ({ where, take }: { where?: WhereClause; take?: number } = {}) => {
        const list = db.skills
          .filter((s) => matchesSkillWhere(s, where))
          .sort((a, b) => b.version - a.version)
        return typeof take === 'number' ? list.slice(0, take) : list
      }),
      findFirst: vi.fn(async ({ where }: { where?: WhereClause } = {}) => {
        return db.skills
          .filter((s) => matchesSkillWhere(s, where))
          .sort((a, b) => b.version - a.version)[0] || null
      }),
      create: vi.fn(async ({ data }: {
        data: {
          userId: string | null
          slug: string
          name: string
          track: string
          stage: string
          version: number
          parentSkillId?: string | null
          changeNote?: string | null
          isDefault: boolean
          description?: string | null
          systemPrompt: string
          fewShotExamples?: unknown
          outputSchema?: unknown
          modelPreferences?: unknown
          qcRules?: unknown
        }
      }) => {
        const dup = db.skills.find(
          (s) => s.userId === data.userId && s.slug === data.slug && s.version === data.version,
        )
        if (dup) {
          const err = new Error('Unique constraint failed') as Error & { code: string }
          err.code = 'P2002'
          throw err
        }
        const now = new Date()
        const rec: MockSkillRow = {
          id: `sk_${db.seq++}`,
          createdAt: now,
          updatedAt: now,
          userId: data.userId,
          slug: data.slug,
          name: data.name,
          track: data.track,
          stage: data.stage,
          version: data.version,
          isDefault: data.isDefault,
          systemPrompt: data.systemPrompt,
          parentSkillId: data.parentSkillId ?? null,
          changeNote: data.changeNote ?? null,
          description: data.description ?? null,
          fewShotExamples: data.fewShotExamples ?? [],
          outputSchema: data.outputSchema ?? null,
          modelPreferences: data.modelPreferences ?? null,
          qcRules: data.qcRules ?? null,
        }
        db.skills.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockSkillRow> }) => {
        const idx = db.skills.findIndex((s) => s.id === where.id)
        if (idx === -1) throw new Error(`Skill not found: ${where.id}`)
        db.skills[idx] = { ...db.skills[idx], ...data, updatedAt: new Date() }
        return db.skills[idx]
      }),
      updateMany: vi.fn(async ({ where, data }: { where?: WhereClause; data: Partial<MockSkillRow> }) => {
        let count = 0
        for (const s of db.skills) {
          if (matchesSkillWhere(s, where)) {
            Object.assign(s, data, { updatedAt: new Date() })
            count += 1
          }
        }
        return { count }
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const idx = db.skills.findIndex((s) => s.id === where.id)
        if (idx === -1) throw new Error(`Skill not found: ${where.id}`)
        const [removed] = db.skills.splice(idx, 1)
        return removed
      }),
      deleteMany: vi.fn(async ({ where }: { where?: WhereClause }) => {
        const before = db.skills.length
        db.skills = db.skills.filter((s) => !matchesSkillWhere(s, where))
        return { count: before - db.skills.length }
      }),
    },
    workflowTemplate: {
      findMany: vi.fn(async ({ where }: { where?: WhereClause } = {}) => {
        return db.templates.filter((t) => matchesUserIdFilter(t.userId, where?.userId))
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockTemplateRow> }) => {
        const idx = db.templates.findIndex((t) => t.id === where.id)
        if (idx === -1) throw new Error(`Template not found: ${where.id}`)
        db.templates[idx] = { ...db.templates[idx], ...data, updatedAt: new Date() }
        return db.templates[idx]
      }),
    },
    batchRun: {
      findMany: vi.fn(async ({ where }: { where?: { userId?: string } } = {}) => {
        return db.runs.filter((r) => !where?.userId || r.userId === where.userId)
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockRunRow> }) => {
        const idx = db.runs.findIndex((r) => r.id === where.id)
        if (idx === -1) throw new Error(`Run not found: ${where.id}`)
        db.runs[idx] = { ...db.runs[idx], ...data, updatedAt: new Date() }
        return db.runs[idx]
      }),
    },
  }
  return {
    prisma: {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => await fn(tx),
    },
  }
})

vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof Response,
  requireUserAuth: async () => {
    if (!authState.user) {
      return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
    }
    return { session: { user: authState.user } satisfies AuthSession }
  },
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  listSelectableModelsForViewer: () => [],
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, reason: null }),
  resolveSelectableModelKeyForViewer: (_c: unknown, key: string) => key,
}))

import { GET as listSkillsGET, POST as createSkillPOST } from '@/app/api/batch-workflow/skills/route'
import {
  GET as getSkillGET,
  PATCH as updateSkillPATCH,
  DELETE as deleteSkillDELETE,
} from '@/app/api/batch-workflow/skills/[skillId]/route'

function setCaoshuangSession() {
  authState.user = {
    id: CAOSHUANG_ID,
    actorId: CAOSHUANG_ID,
    workspaceOwnerId: CAOSHUANG_ID,
    name: 'caoshuang',
    role: 'admin',
    permissions: ['admin'],
  }
}

function setOtherAdminSession() {
  authState.user = {
    id: CAOSHUANG_ID,
    actorId: OTHER_ADMIN_ID,
    workspaceOwnerId: CAOSHUANG_ID,
    name: 'wangcheng',
    role: 'admin',
    permissions: ['admin'],
  }
}

function setMemberSession() {
  authState.user = {
    id: CAOSHUANG_ID,
    actorId: MEMBER_ID,
    workspaceOwnerId: CAOSHUANG_ID,
    name: 'member-1',
    role: 'writer',
    permissions: [],
  }
}

describe('batch-workflow skills API contract routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.users.clear()
    db.skills = []
    db.templates = []
    db.runs = []
    db.seq = 1
    db.users.set(CAOSHUANG_ID, { id: CAOSHUANG_ID, name: 'caoshuang', role: 'admin', workspaceOwnerId: null })
    db.users.set(OTHER_ADMIN_ID, { id: OTHER_ADMIN_ID, name: 'wangcheng', role: 'admin', workspaceOwnerId: null })
    db.users.set(MEMBER_ID, { id: MEMBER_ID, name: 'member-1', role: 'writer', workspaceOwnerId: CAOSHUANG_ID })
    setCaoshuangSession()
  })

  it('enforces authentication (401) and admin mutation boundaries (403) while masking non-admin prompt fields', async () => {
    authState.user = null
    const unauthList = await listSkillsGET(
      buildMockRequest({ path: '/api/batch-workflow/skills', method: 'GET' }),
      { params: Promise.resolve({}) },
    )
    expect(unauthList.status).toBe(401)

    const unauthDelete = await deleteSkillDELETE(
      buildMockRequest({ path: '/api/batch-workflow/skills/sk_1', method: 'DELETE' }),
      { params: Promise.resolve({ skillId: 'sk_1' }) },
    )
    expect(unauthDelete.status).toBe(401)

    // Seed a custom workspace skill as caoshuang
    setCaoshuangSession()
    const createdRes = await createSkillPOST(
      buildMockRequest({
        path: '/api/batch-workflow/skills',
        method: 'POST',
        body: {
          stage: 'storyboard',
          name: 'S4-保密Prompt技能',
          systemPrompt: 'TOP_SECRET_SYSTEM_PROMPT',
          isDefault: true,
        },
      }),
      { params: Promise.resolve({}) },
    )
    expect(createdRes.status).toBe(201)
    const { skill: created } = await createdRes.json() as { skill: { id: string; systemPrompt: string } }
    expect(created.systemPrompt).toBe('TOP_SECRET_SYSTEM_PROMPT')

    // Non-admin can read summary list/detail without seeing systemPrompt, and is blocked (403) on C/U/D
    setMemberSession()
    const memberListRes = await listSkillsGET(
      buildMockRequest({
        path: '/api/batch-workflow/skills',
        method: 'GET',
        query: { stage: 'storyboard' },
      }),
      { params: Promise.resolve({}) },
    )
    expect(memberListRes.status).toBe(200)
    const memberListJson = await memberListRes.json() as {
      skills: Array<Record<string, unknown>>
    }
    const memberItem = memberListJson.skills.find((item) => item.id === created.id)
    expect(memberItem).toBeDefined()
    expect(memberItem?.systemPrompt).toBeUndefined()
    expect('systemPrompt' in (memberItem || {})).toBe(false)
    expect('qcRules' in (memberItem || {})).toBe(false)
    expect('fewShotExamples' in (memberItem || {})).toBe(false)
    expect('outputSchema' in (memberItem || {})).toBe(false)
    expect('modelPreferences' in (memberItem || {})).toBe(false)

    const memberDetailRes = await getSkillGET(
      buildMockRequest({ path: `/api/batch-workflow/skills/${created.id}`, method: 'GET' }),
      { params: Promise.resolve({ skillId: created.id }) },
    )
    expect(memberDetailRes.status).toBe(200)
    const memberDetailJson = await memberDetailRes.json() as {
      skill: Record<string, unknown>
      versions: Array<Record<string, unknown>>
    }
    expect('systemPrompt' in memberDetailJson.skill).toBe(false)
    expect(memberDetailJson.versions.length).toBeGreaterThanOrEqual(1)
    expect('systemPrompt' in memberDetailJson.versions[0]).toBe(false)

    const memberCreateRes = await createSkillPOST(
      buildMockRequest({
        path: '/api/batch-workflow/skills',
        method: 'POST',
        body: { stage: 'storyboard', name: '非法创建', systemPrompt: 'BLOCKED' },
      }),
      { params: Promise.resolve({}) },
    )
    expect(memberCreateRes.status).toBe(403)

    const memberPatchRes = await updateSkillPATCH(
      buildMockRequest({
        path: `/api/batch-workflow/skills/${created.id}`,
        method: 'PATCH',
        body: { name: '非法修改' },
      }),
      { params: Promise.resolve({ skillId: created.id }) },
    )
    expect(memberPatchRes.status).toBe(403)

    const memberDeleteRes = await deleteSkillDELETE(
      buildMockRequest({ path: `/api/batch-workflow/skills/${created.id}`, method: 'DELETE' }),
      { params: Promise.resolve({ skillId: created.id }) },
    )
    expect(memberDeleteRes.status).toBe(403)
  })

  it('supports full C/R/U/D HTTP contract for caoshuang, returns deletedIds + fallbackSkill, and rebinds templates/runs', async () => {
    setCaoshuangSession()

    // Invalid cloneFromSkillId returns 404
    const missingCloneRes = await createSkillPOST(
      buildMockRequest({
        path: '/api/batch-workflow/skills',
        method: 'POST',
        body: { stage: 'storyboard', name: '无效克隆', cloneFromSkillId: 'sk_nonexistent' },
      }),
      { params: Promise.resolve({}) },
    )
    expect(missingCloneRes.status).toBe(404)

    // Create v1 blank skill
    const createRes = await createSkillPOST(
      buildMockRequest({
        path: '/api/batch-workflow/skills',
        method: 'POST',
        body: {
          stage: 'storyboard',
          slug: 'sb-caoshuang-contract-wan3',
          name: 'S4-契约测试技能',
          systemPrompt: 'V1_CONTRACT_PROMPT',
          isDefault: true,
        },
      }),
      { params: Promise.resolve({}) },
    )
    expect(createRes.status).toBe(201)
    const { skill: v1 } = await createRes.json() as {
      skill: { id: string; slug: string; version: number; stage: string; systemPrompt: string }
    }
    expect(v1.version).toBe(1)

    // Patch -> saveAsNewVersion: true creates v2
    const patchRes = await updateSkillPATCH(
      buildMockRequest({
        path: `/api/batch-workflow/skills/${v1.id}`,
        method: 'PATCH',
        body: {
          name: 'S4-契约测试技能-v2',
          systemPrompt: 'V2_CONTRACT_PROMPT',
          saveAsNewVersion: true,
          changeNote: '契约测试升级 v2',
        },
      }),
      { params: Promise.resolve({ skillId: v1.id }) },
    )
    expect(patchRes.status).toBe(200)
    const { skill: v2 } = await patchRes.json() as {
      skill: { id: string; version: number; parentSkillId: string | null; systemPrompt: string }
    }
    expect(v2.version).toBe(2)
    expect(v2.parentSkillId).toBe(v1.id)
    expect(v2.systemPrompt).toBe('V2_CONTRACT_PROMPT')

    // Read full detail
    const detailRes = await getSkillGET(
      buildMockRequest({ path: `/api/batch-workflow/skills/${v2.id}`, method: 'GET' }),
      { params: Promise.resolve({ skillId: v2.id }) },
    )
    expect(detailRes.status).toBe(200)
    const detailJson = await detailRes.json() as {
      skill: { systemPrompt: string }
      versions?: Array<{ version: number }>
    }
    expect(detailJson.skill.systemPrompt).toBe('V2_CONTRACT_PROMPT')
    expect(detailJson.versions?.map((item) => item.version)).toEqual([2, 1])

    // Seed bound template + BatchRun pointing to v2
    const now = new Date()
    db.templates.push({
      id: 'tpl_contract_1',
      userId: CAOSHUANG_ID,
      slug: 'tpl-contract-1',
      name: '契约绑定模板',
      track: 'short_drama_commerce',
      description: null,
      stages: [
        {
          stage: 'storyboard',
          enabled: true,
          skillId: v2.id,
          skillSlug: v1.slug,
          skillName: 'S4-契约测试技能-v2',
        },
      ],
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    })
    db.runs.push({
      id: 'run_contract_1',
      userId: CAOSHUANG_ID,
      createdById: CAOSHUANG_ID,
      workId: null,
      projectId: 'proj_contract_1',
      templateId: 'tpl_contract_1',
      templateSnapshot: {
        stages: [
          {
            stage: 'storyboard',
            enabled: true,
            skillId: v2.id,
            skillSlug: v1.slug,
            skillName: 'S4-契约测试技能-v2',
          },
        ],
      },
      title: '契约测试批次',
      track: 'short_drama_commerce',
      runMode: 'auto_all',
      status: 'running',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: now,
      updatedAt: now,
    })

    // Delete v2 -> returns deletedIds + fallbackSkill (restored v1) and rebinds template & run
    const deleteV2Res = await deleteSkillDELETE(
      buildMockRequest({ path: `/api/batch-workflow/skills/${v2.id}`, method: 'DELETE' }),
      { params: Promise.resolve({ skillId: v2.id }) },
    )
    expect(deleteV2Res.status).toBe(200)
    const deleteV2Json = await deleteV2Res.json() as {
      ok: boolean
      success: boolean
      skillId: string
      deletedIds: string[]
      fallbackSkill: { id: string; slug: string; version: number } | null
    }
    expect(deleteV2Json.ok).toBe(true)
    expect(deleteV2Json.success).toBe(true)
    expect(deleteV2Json.skillId).toBe(v2.id)
    expect(deleteV2Json.deletedIds).toContain(v2.id)
    expect(deleteV2Json.fallbackSkill).toMatchObject({ id: v1.id, slug: v1.slug, version: 1 })

    expect(prismaMock.prisma.workflowTemplate.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'tpl_contract_1' },
    }))
    expect(prismaMock.prisma.batchRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'run_contract_1' },
    }))
    const reboundTemplateStage = (
      db.templates[0].stages as Array<{ stage: string; skillId?: string; skillSlug?: string }>
    ).find((stage) => stage.stage === 'storyboard')
    expect(reboundTemplateStage?.skillId).toBe(v1.id)
    expect(reboundTemplateStage?.skillSlug).toBe(v1.slug)
    const reboundRunStage = (
      (db.runs[0].templateSnapshot as { stages: Array<{ stage: string; skillId?: string; skillSlug?: string }> }).stages
    ).find((stage) => stage.stage === 'storyboard')
    expect(reboundRunStage?.skillId).toBe(v1.id)
    expect(reboundRunStage?.skillSlug).toBe(v1.slug)
  })

  it('protects static & legacy built-ins (403) while forwarding actor identity so only caoshuang can delete synced platform custom copies', async () => {
    setCaoshuangSession()

    // Static built-in & legacy built-in alias must both fail with 403
    const staticDelRes = await deleteSkillDELETE(
      buildMockRequest({ path: '/api/batch-workflow/skills/builtin-skill:rw-commerce-twist-hook', method: 'DELETE' }),
      { params: Promise.resolve({ skillId: 'builtin-skill:rw-commerce-twist-hook' }) },
    )
    expect(staticDelRes.status).toBe(403)

    const aliasDelRes = await deleteSkillDELETE(
      buildMockRequest({ path: '/api/batch-workflow/skills/builtin-skill:sa-drama-beat-extract', method: 'DELETE' }),
      { params: Promise.resolve({ skillId: 'builtin-skill:sa-drama-beat-extract' }) },
    )
    expect(aliasDelRes.status).toBe(403)

    // Seed a synced platform custom copy (userId: null, custom slug)
    const platformCustom = await prismaMock.prisma.workflowSkill.create({
      data: {
        userId: null,
        slug: 'sb-contract-synced-custom',
        name: 'S4-平台同步自定义副本',
        track: 'short_drama_commerce',
        stage: 'storyboard',
        version: 1,
        isDefault: false,
        systemPrompt: 'PLATFORM_CUSTOM_PROMPT',
      },
    })

    // Other admin is blocked (403) via forwarded actorId/actorName/actorRole
    setOtherAdminSession()
    const otherAdminDelRes = await deleteSkillDELETE(
      buildMockRequest({
        path: `/api/batch-workflow/skills/builtin-skill:${platformCustom.slug}`,
        method: 'DELETE',
      }),
      { params: Promise.resolve({ skillId: `builtin-skill:${platformCustom.slug}` }) },
    )
    expect(otherAdminDelRes.status).toBe(403)
    expect(db.skills.some((s) => s.id === platformCustom.id)).toBe(true)

    // caoshuang can delete the synced platform custom copy and receives deletedIds + built-in fallback
    setCaoshuangSession()
    const caoshuangDelRes = await deleteSkillDELETE(
      buildMockRequest({
        path: `/api/batch-workflow/skills/builtin-skill:${platformCustom.slug}`,
        method: 'DELETE',
      }),
      { params: Promise.resolve({ skillId: `builtin-skill:${platformCustom.slug}` }) },
    )
    expect(caoshuangDelRes.status).toBe(200)
    const caoshuangDelJson = await caoshuangDelRes.json() as {
      ok: boolean
      success: boolean
      skillId: string
      deletedIds: string[]
      fallbackSkill: { id: string } | null
    }
    expect(caoshuangDelJson.ok).toBe(true)
    expect(caoshuangDelJson.success).toBe(true)
    expect(caoshuangDelJson.deletedIds).toEqual(
      expect.arrayContaining([platformCustom.id, `builtin-skill:${platformCustom.slug}`]),
    )
    expect(caoshuangDelJson.fallbackSkill?.id).toBe('builtin-skill:sb-seedance-fast-commerce')
    expect(prismaMock.prisma.workflowSkill.delete).toHaveBeenCalledWith({
      where: {
        id: platformCustom.id,
      },
    })
    expect(db.skills.some((s) => s.id === platformCustom.id)).toBe(false)
  })
})
