import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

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
  isDefault: boolean
  description: string | null
  systemPrompt: string
  fewShotExamples: unknown
  outputSchema: unknown
  modelPreferences: unknown
  qcRules: unknown
  parentSkillId?: string | null
  changeNote?: string | null
  createdAt: Date
  updatedAt: Date
}

interface SkillWhereClause {
  id?: string
  stage?: string | { in?: string[] }
  slug?: string
  track?: string
  isDefault?: boolean
  userId?: string | null
  OR?: SkillWhereClause[]
  AND?: SkillWhereClause[]
}

const db = vi.hoisted(() => ({
  users: new Map<string, MockUserRow>(),
  skills: [] as MockSkillRow[],
  runs: new Map<string, Record<string, unknown>>(),
  seq: 1,
}))

const authMock = vi.hoisted(() => ({
  requireUserAuth: vi.fn(),
}))

function matchesSkillWhere(s: MockSkillRow, where?: SkillWhereClause): boolean {
  if (!where) return true
  if (where.id && s.id !== where.id) return false
  if (where.stage) {
    if (typeof where.stage === 'string' && s.stage !== where.stage) return false
    if (typeof where.stage === 'object' && Array.isArray(where.stage.in) && !where.stage.in.includes(s.stage)) return false
  }
  if (where.slug && s.slug !== where.slug) return false
  if (where.track && s.track !== where.track) return false
  if (where.isDefault !== undefined && s.isDefault !== where.isDefault) return false
  if (where.userId === null && s.userId !== null) return false
  if (typeof where.userId === 'string' && s.userId !== where.userId) return false
  if (where.OR) {
    const matchedOr = where.OR.some((clause) => matchesSkillWhere(s, clause))
    if (!matchedOr) return false
  }
  if (where.AND) {
    const matchedAnd = where.AND.every((cond) => matchesSkillWhere(s, cond))
    if (!matchedAnd) return false
  }
  return true
}

const prismaMock = vi.hoisted(() => {
  const tx = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.users.get(where.id) || null),
    },
    batchRun: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId?: string } }) => {
        const r = db.runs.get(where.id)
        if (!r || (where.userId && r.userId !== where.userId)) return null
        return r
      }),
    },
    workflowTemplate: {
      findMany: vi.fn(async () => []),
    },
    workflowSkill: {
      findMany: vi.fn(async ({ where }: { where?: SkillWhereClause }) => {
        return db.skills
          .filter((s) => matchesSkillWhere(s, where))
          .sort((a, b) => b.version - a.version)
      }),
      findFirst: vi.fn(async ({ where }: { where?: SkillWhereClause }) => {
        return db.skills
          .filter((s) => matchesSkillWhere(s, where))
          .sort((a, b) => b.version - a.version)[0] || null
      }),
      updateMany: vi.fn(async ({ where, data }: { where?: SkillWhereClause; data: Partial<MockSkillRow> }) => {
        let count = 0
        for (const s of db.skills) {
          if (matchesSkillWhere(s, where)) {
            Object.assign(s, data)
            count += 1
          }
        }
        return { count }
      }),
      create: vi.fn(async ({ data }: { data: Omit<MockSkillRow, 'id' | 'createdAt' | 'updatedAt'> }) => {
        const now = new Date()
        const rec: MockSkillRow = { id: `skill_db_${db.seq++}`, createdAt: now, updatedAt: now, ...data }
        db.skills.push(rec)
        return rec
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
  requireUserAuth: authMock.requireUserAuth,
  isErrorResponse: (v: unknown) => v instanceof Response,
}))
vi.mock('@/lib/collaboration/access', () => ({
  getWorkspaceActor: (session: { user: { id: string; actorId?: string; workspaceOwnerId?: string | null; role: string } }) => ({
    actorId: session.user.actorId || session.user.id,
    workspaceOwnerId: session.user.workspaceOwnerId || session.user.id,
    role: session.user.role,
  }),
  isProjectHiddenFromActor: vi.fn(async () => false),
}))

import {
  isCaoshuangSkillPublisher,
  listWorkflowSkills,
  listWorkflowTemplates,
  promoteBatchRunSkillsToPlatformDefaults,
  promoteCaoshuangSkillsToPlatformDefaults,
  resolveWorkflowSkill,
  updateWorkflowSkill,
} from '@/lib/batch-workflow/service'
import { POST as postPromoteDefaultSkills } from '@/app/api/batch-workflow/runs/[runId]/promote-default-skills/route'
import { POST as postPromoteAllPlatformDefaults } from '@/app/api/batch-workflow/skills/promote-platform-defaults/route'

function makeCaoshuangRun() {
  const now = new Date('2026-12-04T10:00:00.000Z')
  return {
    id: 'run-yam',
    userId: 'caoshuang-id',
    createdById: 'caoshuang-id',
    workId: null,
    projectId: 'proj-yam',
    templateId: 'builtin-template:short-drama-commerce-v2',
    templateSnapshot: {
      id: 'builtin-template:short-drama-commerce-v2',
      slug: 'short-drama-commerce-v2',
      name: '短剧带货',
      track: 'short_drama_commerce',
      stages: [
        { stage: 'script_analysis', label: '剧本分析', skillId: 'builtin-skill:sa-commerce-viral-deconstruct', skillSlug: 'sa-commerce-viral-deconstruct', gateMode: 'manual_review', enabled: true },
        { stage: 'script_rewrite', label: '剧本改编', skillId: 'cs-s2-v7', skillSlug: 'rw-commerce-twist-hook', gateMode: 'manual_review', enabled: true },
        { stage: 'asset_extraction', label: '资产提取', skillId: 'cs-s3-v7', skillSlug: 'ae-commerce-product-cast', gateMode: 'manual_review', enabled: true },
        { stage: 'storyboard', label: '分镜提示词', skillId: 'cs-s4-v3', skillSlug: 'sb-seedance-fast-commerce', gateMode: 'manual_review', enabled: true },
        { stage: 'video_gen', label: '视频生成', skillId: 'builtin-skill:vg-seedance-25-default', skillSlug: 'vg-seedance-25-default', gateMode: 'manual_review', enabled: true },
      ],
    },
    title: '山药棒 · 5步工作流',
    track: 'short_drama_commerce',
    runMode: 'gated',
    status: 'running',
    totalItems: 1,
    completedItems: 0,
    failedItems: 0,
    createdAt: now,
    updatedAt: now,
    items: [],
  }
}

describe('caoshuang exclusive platform default skill promotion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.users.clear()
    db.skills = []
    db.runs.clear()
    db.seq = 1

    const now = new Date('2026-12-04T09:00:00.000Z')
    db.users.set('caoshuang-id', { id: 'caoshuang-id', name: 'caoshuang', role: 'admin', workspaceOwnerId: null })
    db.users.set('other-admin-id', { id: 'other-admin-id', name: 'wangcheng', role: 'admin', workspaceOwnerId: null })
    db.users.set('subaccount-id', { id: 'subaccount-id', name: 'caoshuang', role: 'writer', workspaceOwnerId: 'caoshuang-id' })

    db.skills.push(
      {
        id: 'cs-s2-v7', userId: 'caoshuang-id', slug: 'rw-commerce-twist-hook', name: 'S2-带货短剧洗稿（曹爽精调）',
        track: 'short_drama_commerce', stage: 'script_rewrite', version: 7, isDefault: false,
        description: '曹爽精调 S2 洗稿', systemPrompt: 'CAOSHUANG_S2_V7_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: now, updatedAt: now,
      },
      {
        id: 'cs-s3-v7', userId: 'caoshuang-id', slug: 'ae-commerce-product-cast', name: 'S3-实体资产精调版',
        track: 'short_drama_commerce', stage: 'asset_extraction', version: 7, isDefault: false,
        description: '曹爽精调 S3 资产', systemPrompt: 'CAOSHUANG_S3_V7_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: now, updatedAt: now,
      },
      {
        id: 'cs-s4-v3', userId: 'caoshuang-id', slug: 'sb-seedance-fast-commerce', name: 'S4-分镜精调版',
        track: 'short_drama_commerce', stage: 'storyboard', version: 3, isDefault: true,
        description: '曹爽精调 S4 分镜', systemPrompt: 'CAOSHUANG_S4_V3_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: now, updatedAt: now,
      },
    )
    db.runs.set('run-yam', makeCaoshuangRun())
  })

  it('strictly restricts isCaoshuangSkillPublisher to caoshuang admin workspace owner only', () => {
    expect(isCaoshuangSkillPublisher({ id: 'caoshuang-id', actorId: 'caoshuang-id', workspaceOwnerId: null, name: 'caoshuang', role: 'admin' })).toBe(true)
    expect(isCaoshuangSkillPublisher({ id: 'caoshuang-id', actorId: 'caoshuang-id', workspaceOwnerId: 'caoshuang-id', name: 'CaoShuang', role: 'admin' })).toBe(true)
    expect(isCaoshuangSkillPublisher({ id: 'other-admin-id', actorId: 'other-admin-id', workspaceOwnerId: null, name: 'wangcheng', role: 'admin' })).toBe(false)
    expect(isCaoshuangSkillPublisher({ id: 'sub-1', actorId: 'sub-1', workspaceOwnerId: 'caoshuang-id', name: 'caoshuang', role: 'admin' })).toBe(false)
    expect(isCaoshuangSkillPublisher({ id: 'sa-1', actorId: 'sa-1', workspaceOwnerId: null, name: 'caoshuang', role: 'super_admin' })).toBe(false)
    expect(isCaoshuangSkillPublisher({ id: 'p-1', actorId: 'p-1', workspaceOwnerId: null, name: 'caoshuang', role: 'personal' })).toBe(false)
  })

  it('promotes caoshuang active stage skills to platform defaults and immediately serves them to other workspaces', async () => {
    const res = await promoteBatchRunSkillsToPlatformDefaults({
      workspaceOwnerId: 'caoshuang-id',
      runId: 'run-yam',
      publisherName: 'caoshuang',
    })
    expect(res.updatedCount).toBe(3)
    expect(res.unchangedCount).toBe(1)
    expect(res.stages.find((s) => s.stage === 'script_rewrite')).toMatchObject({ status: 'updated', name: 'S2-带货短剧洗稿（曹爽精调）' })
    expect(res.stages.find((s) => s.stage === 'asset_extraction')).toMatchObject({ status: 'updated', name: 'S3-实体资产精调版' })
    expect(res.stages.find((s) => s.stage === 'storyboard')).toMatchObject({ status: 'updated', name: 'S4-分镜精调版' })
    expect(res.stages.find((s) => s.stage === 'script_analysis')?.status).toBe('unchanged')
    expect(res.stages.find((s) => s.stage === 'video_gen')).toBeUndefined()

    // Another workspace resolving builtin-skill:rw-commerce-twist-hook immediately gets caoshuang's promoted prompt!
    const resolvedForOther = await resolveWorkflowSkill({
      workspaceOwnerId: 'brand-new-user',
      skillId: 'builtin-skill:rw-commerce-twist-hook',
      skillSlug: 'rw-commerce-twist-hook',
      stage: 'script_rewrite',
    })
    expect(resolvedForOther.id).toBe('builtin-skill:rw-commerce-twist-hook')
    expect(resolvedForOther.isBuiltin).toBe(true)
    expect(resolvedForOther.systemPrompt).toBe('CAOSHUANG_S2_V7_PROMPT')
    expect(resolvedForOther.name).toBe('S2-带货短剧洗稿（曹爽精调）')

    // Listing skills for another workspace reflects the updated platform default without duplicates
    const listedForOther = await listWorkflowSkills({ workspaceOwnerId: 'brand-new-user', stage: 'script_rewrite' })
    expect(listedForOther).toHaveLength(1)
    expect(listedForOther[0]?.systemPrompt).toBe('CAOSHUANG_S2_V7_PROMPT')

    // Promoting again without changes is a clean no-op (unchangedCount === 4 for S1-S4)
    const second = await promoteBatchRunSkillsToPlatformDefaults({
      workspaceOwnerId: 'caoshuang-id',
      runId: 'run-yam',
      publisherName: 'caoshuang',
    })
    expect(second.updatedCount).toBe(0)
    expect(second.unchangedCount).toBe(4)
  })

  it('rejects non-caoshuang callers with 403 on POST promote-default-skills and allows caoshuang', async () => {
    authMock.requireUserAuth.mockResolvedValueOnce({
      session: { user: { id: 'other-admin-id', actorId: 'other-admin-id', workspaceOwnerId: null, name: 'wangcheng', role: 'admin' } },
    })
    const denied = await postPromoteDefaultSkills(
      new NextRequest('http://localhost:3000/api/batch-workflow/runs/run-yam/promote-default-skills', { method: 'POST' }),
      { params: Promise.resolve({ runId: 'run-yam' }) },
    )
    expect(denied.status).toBe(403)

    authMock.requireUserAuth.mockResolvedValueOnce({
      session: { user: { id: 'caoshuang-id', actorId: 'caoshuang-id', workspaceOwnerId: null, name: 'caoshuang', role: 'admin' } },
    })
    const allowed = await postPromoteDefaultSkills(
      new NextRequest('http://localhost:3000/api/batch-workflow/runs/run-yam/promote-default-skills', { method: 'POST' }),
      { params: Promise.resolve({ runId: 'run-yam' }) },
    )
    expect(allowed.status).toBe(200)
    const json = await allowed.json()
    expect(json.ok).toBe(true)
    expect(json.updatedCount).toBe(3)
  })

  it('syncs ALL caoshuang S1-S4 skills on first click including multi-skill stages, preserves slugs, heals polluted platform rows, and works without any active BatchRun', async () => {
    const t2 = new Date('2026-12-05T12:00:00.000Z')
    // Simulate exact production scenario:
    // - S1 customized v3 (default)
    // - S2 v7 & S3 v8 (unbound in run-yam, which still pointed at v7!)
    // - S4 has TWO custom skills:
    //   1) sb-seedance-fast-commerce v12 (isDefault: false)
    //   2) sb-gemini-wan3-continuity v1 (isDefault: true)
    // - Plus a polluted platform row on sb-seedance-fast-commerce v12 (overwritten with Gemini-Wan3 earlier!)
    db.skills = [
      {
        id: 'cs-s1-v3', userId: 'caoshuang-id', slug: 'sa-commerce-viral-deconstruct', name: 'S1-短剧拆解（最新版）',
        track: 'short_drama_commerce', stage: 'script_analysis', version: 3, isDefault: true,
        description: 'S1 v3', systemPrompt: 'CS_S1_V3_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: t2, updatedAt: t2,
      },
      {
        id: 'cs-s2-v7', userId: 'caoshuang-id', slug: 'rw-commerce-twist-hook', name: 'S2-洗稿精调',
        track: 'short_drama_commerce', stage: 'script_rewrite', version: 7, isDefault: false,
        description: 'S2 v7', systemPrompt: 'CS_S2_V7_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: t2, updatedAt: t2,
      },
      {
        id: 'cs-s3-v7', userId: 'caoshuang-id', slug: 'ae-commerce-product-cast', name: 'S3-旧版',
        track: 'short_drama_commerce', stage: 'asset_extraction', version: 7, isDefault: false,
        description: 'S3 v7', systemPrompt: 'CS_S3_V7_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: new Date('2026-12-04T09:00:00.000Z'), updatedAt: new Date('2026-12-04T09:00:00.000Z'),
      },
      {
        id: 'cs-s3-v8', userId: 'caoshuang-id', slug: 'ae-commerce-product-cast', name: 'S3-视觉资产提取 v8',
        track: 'short_drama_commerce', stage: 'asset_extraction', version: 8, isDefault: false,
        description: 'S3 v8', systemPrompt: 'CS_S3_V8_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: t2, updatedAt: t2,
      },
      {
        id: 'cs-s4-seedance-v12', userId: 'caoshuang-id', slug: 'sb-seedance-fast-commerce', name: 'S4-分镜视频提示词 v12',
        track: 'short_drama_commerce', stage: 'storyboard', version: 12, isDefault: false,
        description: 'Seedance 专属', systemPrompt: 'CS_S4_SEEDANCE_V12_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: t2, updatedAt: t2,
      },
      {
        id: 'cs-s4-gemini-v1', userId: 'caoshuang-id', slug: 'sb-gemini-wan3-continuity', name: 'S4-Gemini-Wan3无穿帮分镜',
        track: 'short_drama_commerce', stage: 'storyboard', version: 1, isDefault: true,
        description: 'Gemini-Wan3 专属', systemPrompt: 'CS_S4_GEMINI_WAN3_V1_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: t2, updatedAt: t2,
      },
      // Polluted platform row caused by previous single-slug overwrite bug:
      {
        id: 'pf-s4-polluted-v12', userId: null, slug: 'sb-seedance-fast-commerce', name: 'S4-Gemini-Wan3无穿帮分镜',
        track: 'short_drama_commerce', stage: 'storyboard', version: 12, isDefault: true,
        description: 'Gemini-Wan3 专属', systemPrompt: 'CS_S4_GEMINI_WAN3_V1_PROMPT',
        fewShotExamples: [], outputSchema: null, modelPreferences: null, qcRules: null,
        createdAt: new Date('2026-12-05T11:00:00.000Z'), updatedAt: new Date('2026-12-05T11:00:00.000Z'),
      },
    ]
    // Even with zero runs in DB:
    db.runs.clear()

    authMock.requireUserAuth.mockResolvedValueOnce({
      session: { user: { id: 'other-admin-id', actorId: 'other-admin-id', workspaceOwnerId: null, name: 'wangcheng', role: 'admin' } },
    })
    const denied = await postPromoteAllPlatformDefaults(
      new NextRequest('http://localhost:3000/api/batch-workflow/skills/promote-platform-defaults', { method: 'POST' }),
      { params: Promise.resolve({}) },
    )
    expect(denied.status).toBe(403)

    // 1st click as caoshuang syncs ALL 5 distinct skills on the very first click!
    authMock.requireUserAuth.mockResolvedValueOnce({
      session: { user: { id: 'caoshuang-id', actorId: 'caoshuang-id', workspaceOwnerId: null, name: 'caoshuang', role: 'admin' } },
    })
    const res = await postPromoteAllPlatformDefaults(
      new NextRequest('http://localhost:3000/api/batch-workflow/skills/promote-platform-defaults', { method: 'POST' }),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.totalCount).toBe(5)
    expect(json.updatedCount).toBe(5)
    expect(json.unchangedCount).toBe(0)

    // Platform S4 skills both exist under their own slugs with healed prompts & right defaults!
    const otherS4Skills = await listWorkflowSkills({ workspaceOwnerId: 'brand-new-user', stage: 'storyboard' })
    expect(otherS4Skills).toHaveLength(2)
    expect(otherS4Skills[0]).toMatchObject({
      id: 'builtin-skill:sb-gemini-wan3-continuity',
      slug: 'sb-gemini-wan3-continuity',
      isBuiltin: true,
      isDefault: true,
      systemPrompt: 'CS_S4_GEMINI_WAN3_V1_PROMPT',
    })
    expect(otherS4Skills[1]).toMatchObject({
      id: 'builtin-skill:sb-seedance-fast-commerce',
      slug: 'sb-seedance-fast-commerce',
      isBuiltin: true,
      isDefault: false,
      version: 13,
      name: 'S4-分镜视频提示词 v12',
      systemPrompt: 'CS_S4_SEEDANCE_V12_PROMPT',
    })

    // Built-in default template immediately auto-binds S4 to custom platform default sb-gemini-wan3-continuity!
    const templatesForNewUser = await listWorkflowTemplates({ workspaceOwnerId: 'brand-new-user', track: 'short_drama_commerce' })
    const s4Stage = templatesForNewUser[0]?.stages.find((s) => s.stage === 'storyboard')
    expect(s4Stage).toMatchObject({
      skillId: 'builtin-skill:sb-gemini-wan3-continuity',
      skillSlug: 'sb-gemini-wan3-continuity',
    })

    // Another admin can derive/fork a team version directly from builtin-skill:sb-gemini-wan3-continuity!
    const derived = await updateWorkflowSkill({
      workspaceOwnerId: 'other-admin-id',
      skillId: 'builtin-skill:sb-gemini-wan3-continuity',
      input: { systemPrompt: 'WANGCHENG_CUSTOM_GEMINI_WAN3' },
      saveAsNewVersion: true,
    })
    expect(derived.userId).toBe('other-admin-id')
    expect(derived.slug).toBe('sb-gemini-wan3-continuity')
    expect(derived.version).toBe(2)

    // 2nd immediate click is deterministically a 0-update no-op!
    const repeat = await promoteCaoshuangSkillsToPlatformDefaults({
      workspaceOwnerId: 'caoshuang-id',
      publisherName: 'caoshuang',
    })
    expect(repeat.updatedCount).toBe(0)
    expect(repeat.unchangedCount).toBe(5)

    // Switching only `isDefault` in caoshuang workspace without editing prompts is detected & promoted!
    const csGemini = db.skills.find((s) => s.id === 'cs-s4-gemini-v1')!
    const csSeedance = db.skills.find((s) => s.id === 'cs-s4-seedance-v12')!
    csGemini.isDefault = false
    csSeedance.isDefault = true
    const flipped = await promoteCaoshuangSkillsToPlatformDefaults({
      workspaceOwnerId: 'caoshuang-id',
      publisherName: 'caoshuang',
    })
    expect(flipped.updatedCount).toBe(2)
    const afterFlip = await resolveWorkflowSkill({
      workspaceOwnerId: 'brand-new-user',
      stage: 'storyboard',
      track: 'short_drama_commerce',
    })
    expect(afterFlip.slug).toBe('sb-seedance-fast-commerce')
  })
})
