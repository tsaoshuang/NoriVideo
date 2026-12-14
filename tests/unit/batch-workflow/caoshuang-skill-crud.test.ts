import { beforeEach, describe, expect, it, vi } from 'vitest'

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
      findFirst: vi.fn(async ({ where }: { where?: WhereClause } = {}) => {
        return db.templates.find((t) =>
          matchesIdFilter(t.id, where?.id) && matchesUserIdFilter(t.userId, where?.userId),
        ) || null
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
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  listSelectableModelsForViewer: () => [],
  resolveModelKeyForViewer: (_c: unknown, key: string) => ({ allowed: true, modelKey: key, reason: null }),
  resolveSelectableModelKeyForViewer: (_c: unknown, key: string) => key,
}))

import {
  BUILTIN_WORKFLOW_SKILLS,
} from '@/lib/batch-workflow/builtin-presets'
import {
  createWorkflowSkill,
  deleteWorkflowSkill,
  getWorkflowSkillById,
  listSkillVersions,
  listWorkflowSkills,
  promoteCaoshuangSkillsToPlatformDefaults,
  resolveWorkflowSkill,
  updateWorkflowSkill,
  updateWorkflowTemplate,
} from '@/lib/batch-workflow/service'

const CAOSHUANG_ID = 'caoshuang-id'
const OTHER_ADMIN_ID = 'wangcheng-id'

describe('caoshuang full Skill CRUD & edge-case safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.users.clear()
    db.skills = []
    db.templates = []
    db.runs = []
    db.seq = 1

    db.users.set(CAOSHUANG_ID, { id: CAOSHUANG_ID, name: 'caoshuang', role: 'admin', workspaceOwnerId: null })
    db.users.set(OTHER_ADMIN_ID, { id: OTHER_ADMIN_ID, name: 'wangcheng', role: 'admin', workspaceOwnerId: null })
  })

  it('creates custom skills from scratch and clears stale isDefault on untouched built-ins in listWorkflowSkills', async () => {
    const created = await createWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      input: {
        name: 'S1-强情绪拆解自定义',
        stage: 'script_analysis',
        systemPrompt: 'CUSTOM_S1_PROMPT',
        description: '从零创建测试',
        isDefault: true,
        qcRules: { minShots: 3, maxChars: 1200 },
      },
    })

    expect(created.userId).toBe(CAOSHUANG_ID)
    expect(created.isBuiltin).toBe(false)
    expect(created.version).toBe(1)
    expect(created.isDefault).toBe(true)
    expect(created.qcRules).toEqual({ minShots: 3, maxChars: 1200 })

    const list = await listWorkflowSkills({ workspaceOwnerId: CAOSHUANG_ID, stage: 'script_analysis' })
    expect(list).toHaveLength(2)
    const customItem = list.find((s) => s.id === created.id)!
    const builtinItem = list.find((s) => s.id === 'builtin-skill:sa-commerce-viral-deconstruct')!
    expect(customItem.isDefault).toBe(true)
    // Untouched built-in yields its default flag so UI shows only one default per (track, stage)
    expect(builtinItem.isDefault).toBe(false)

    // Reading back by id & version list works cleanly
    const fetched = await getWorkflowSkillById({ workspaceOwnerId: CAOSHUANG_ID, skillId: created.id })
    expect(fetched?.systemPrompt).toBe('CUSTOM_S1_PROMPT')
    const versions = await listSkillVersions({ workspaceOwnerId: CAOSHUANG_ID, slug: created.slug })
    expect(versions).toHaveLength(1)
  })

  it('clones built-in or custom skills safely and rejects unknown cloneFromSkillId with 404', async () => {
    await expect(createWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      input: {
        name: 'Invalid clone',
        stage: 'script_rewrite',
        systemPrompt: 'P',
        cloneFromSkillId: 'non-existent-skill-id',
      },
    })).rejects.toMatchObject({ code: 'NOT_FOUND' })

    const cloned = await createWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      input: {
        name: '',
        stage: 'script_rewrite',
        systemPrompt: '',
        cloneFromSkillId: 'builtin-skill:rw-commerce-twist-hook',
      },
    })
    expect(cloned.isBuiltin).toBe(false)
    expect(cloned.parentSkillId).toBe('builtin-skill:rw-commerce-twist-hook')
    expect(cloned.slug).not.toBe('rw-commerce-twist-hook')
    expect(cloned.slug.length).toBeLessThanOrEqual(128)
    expect(cloned.systemPrompt).toBe(
      BUILTIN_WORKFLOW_SKILLS.find((s) => s.slug === 'rw-commerce-twist-hook')!.systemPrompt,
    )
  })

  it('deletes custom v2 with isDefault fallback to v1 and rebinds bound BatchRun + WorkflowTemplate', async () => {
    const v1 = await createWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      input: {
        slug: 'custom-s2-slug',
        name: 'S2-定制版 v1',
        stage: 'script_rewrite',
        systemPrompt: 'PROMPT_V1',
        isDefault: true,
      },
    })
    const v2 = await updateWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: v1.id,
      saveAsNewVersion: true,
      input: {
        name: 'S2-定制版 v2',
        systemPrompt: 'PROMPT_V2',
        isDefault: true,
      },
    })
    expect(v2.version).toBe(2)

    const now = new Date()
    db.templates.push({
      id: 'tpl-bound-1',
      userId: CAOSHUANG_ID,
      slug: 'tpl-bound-1',
      name: '绑定模板',
      track: 'short_drama_commerce',
      description: null,
      isDefault: false,
      createdAt: now,
      updatedAt: now,
      stages: [
        { stage: 'script_rewrite', label: 'S2 洗稿', skillId: v2.id, skillSlug: v2.slug, gateMode: 'manual_review', enabled: true },
      ],
    })
    db.runs.push({
      id: 'run-bound-1',
      userId: CAOSHUANG_ID,
      createdById: CAOSHUANG_ID,
      workId: null,
      projectId: 'proj-1',
      templateId: 'tpl-bound-1',
      title: '测试工作流',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'draft',
      totalItems: 0,
      completedItems: 0,
      failedItems: 0,
      createdAt: now,
      updatedAt: now,
      templateSnapshot: {
        id: 'tpl-bound-1',
        stages: [
          { stage: 'script_rewrite', label: 'S2 洗稿', skillId: v2.id, skillSlug: v2.slug, gateMode: 'manual_review', enabled: true },
        ],
      },
    })

    // Delete v2 -> should restore isDefault on v1 and rebind template + run to v1!
    const delV2 = await deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: v2.id,
      actorId: CAOSHUANG_ID,
    })
    expect(delV2.fallbackSkill?.id).toBe(v1.id)
    expect(db.skills.find((s) => s.id === v1.id)?.isDefault).toBe(true)

    const tplStages = db.templates[0].stages as Array<{ stage: string; skillId: string | null; skillSlug: string }>
    expect(tplStages.find((s) => s.stage === 'script_rewrite')?.skillId).toBe(v1.id)
    const runStages = (db.runs[0].templateSnapshot as { stages: Array<{ stage: string; skillId: string | null }> }).stages
    expect(runStages.find((s) => s.stage === 'script_rewrite')?.skillId).toBe(v1.id)

    // Delete v1 -> removes custom slug completely and rebinds template + run back to built-in S2!
    const delV1 = await deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: v1.id,
      actorId: CAOSHUANG_ID,
    })
    expect(delV1.fallbackSkill?.id).toBe('builtin-skill:rw-commerce-twist-hook')

    const tplStagesAfter = db.templates[0].stages as Array<{ stage: string; skillId: string | null; skillSlug: string }>
    expect(tplStagesAfter.find((s) => s.stage === 'script_rewrite')).toMatchObject({
      skillId: 'builtin-skill:rw-commerce-twist-hook',
      skillSlug: 'rw-commerce-twist-hook',
    })
    const runStagesAfter = (db.runs[0].templateSnapshot as { stages: Array<{ stage: string; skillId: string | null; skillSlug: string }> }).stages
    expect(runStagesAfter.find((s) => s.stage === 'script_rewrite')).toMatchObject({
      skillId: 'builtin-skill:rw-commerce-twist-hook',
      skillSlug: 'rw-commerce-twist-hook',
    })

    // Template remains editable without assertTemplateSkillBindingsInWorkspace failing on dead skillId!
    await expect(updateWorkflowTemplate({
      workspaceOwnerId: CAOSHUANG_ID,
      templateId: 'tpl-bound-1',
      input: {
        name: '绑定模板 · 更新后',
        stages: tplStagesAfter as never,
      },
    })).resolves.toMatchObject({ name: '绑定模板 · 更新后' })
  })

  it('protects static built-in baseline from deletion while letting caoshuang delete workspace overrides and synced platform custom copies', async () => {
    // 1. Static built-in cannot be deleted even by caoshuang (including legacy built-in aliases)
    await expect(deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: 'builtin-skill:rw-commerce-twist-hook',
      actorId: CAOSHUANG_ID,
      actorName: 'caoshuang',
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: 'builtin-skill:sa-drama-beat-extract',
      actorId: CAOSHUANG_ID,
      actorName: 'caoshuang',
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const legacyAliasPlatformRow = await prismaMock.prisma.workflowSkill.create({
      data: {
        userId: null,
        slug: 'sa-drama-beat-extract',
        name: '旧内置别名',
        track: 'short_drama_commerce',
        stage: 'script_analysis',
        version: 1,
        isDefault: false,
        systemPrompt: 'LEGACY_ALIAS_PROMPT',
      },
    })
    await expect(deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: legacyAliasPlatformRow.id,
      actorId: CAOSHUANG_ID,
      actorName: 'caoshuang',
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // 2. Workspace override of built-in slug CAN be deleted, restoring built-in cleanly
    const builtinOverride = await updateWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: 'builtin-skill:rw-commerce-twist-hook',
      saveAsNewVersion: true,
      input: { name: 'S2-曹爽重写版', systemPrompt: 'OVERRIDDEN_S2' },
    })
    expect(builtinOverride.slug).toBe('rw-commerce-twist-hook')
    await deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: builtinOverride.id,
      actorId: CAOSHUANG_ID,
    })
    const resolvedAfterOverrideDelete = await resolveWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      stage: 'script_rewrite',
    })
    expect(resolvedAfterOverrideDelete.id).toBe('builtin-skill:rw-commerce-twist-hook')

    // 3. Create custom-slug S4 skill & sync it to platform via promoteCaoshuangSkillsToPlatformDefaults
    const customS4 = await createWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      input: {
        slug: 'sb-gemini-wan3-continuity',
        name: 'S4-Gemini-Wan3无穿帮分镜',
        stage: 'storyboard',
        systemPrompt: 'WAN3_CUSTOM_PROMPT',
        isDefault: true,
      },
    })
    await promoteCaoshuangSkillsToPlatformDefaults({
      workspaceOwnerId: CAOSHUANG_ID,
      publisherName: 'caoshuang',
    })

    // Built-in slug platform row promoted alongside must STILL be protected from delete!
    const staticOverridePlatformRow = db.skills.find(
      (s) => s.userId === null && s.slug === 'rw-commerce-twist-hook',
    )
    if (staticOverridePlatformRow) {
      await expect(deleteWorkflowSkill({
        workspaceOwnerId: CAOSHUANG_ID,
        skillId: staticOverridePlatformRow.id,
        actorId: CAOSHUANG_ID,
      })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }

    // Delete caoshuang's workspace copy -> synced platform custom copy becomes visible as builtin-skill:sb-gemini-wan3-continuity
    await deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: customS4.id,
      actorId: CAOSHUANG_ID,
    })
    const s4AfterWsDelete = await listWorkflowSkills({ workspaceOwnerId: CAOSHUANG_ID, stage: 'storyboard' })
    const syncedCopy = s4AfterWsDelete.find((s) => s.id === 'builtin-skill:sb-gemini-wan3-continuity')
    expect(syncedCopy).toBeDefined()
    expect(syncedCopy?.isBuiltin).toBe(true)

    // Other admin CANNOT delete the synced platform copy
    await expect(deleteWorkflowSkill({
      workspaceOwnerId: OTHER_ADMIN_ID,
      skillId: 'builtin-skill:sb-gemini-wan3-continuity',
      actorId: OTHER_ADMIN_ID,
      actorName: 'wangcheng',
      actorRole: 'admin',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // caoshuang CAN delete the synced platform copy of her custom slug!
    const platformDel = await deleteWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: 'builtin-skill:sb-gemini-wan3-continuity',
      actorId: CAOSHUANG_ID,
      actorName: 'caoshuang',
      actorRole: 'admin',
    })
    expect(platformDel.deletedIds).toContain('builtin-skill:sb-gemini-wan3-continuity')
    const s4Final = await listWorkflowSkills({ workspaceOwnerId: CAOSHUANG_ID, stage: 'storyboard' })
    expect(s4Final.some((s) => s.slug === 'sb-gemini-wan3-continuity')).toBe(false)
    expect(s4Final.some((s) => s.id === 'builtin-skill:sb-seedance-fast-commerce')).toBe(true)
  })
})
