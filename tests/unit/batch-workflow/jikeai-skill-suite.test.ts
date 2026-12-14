import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

interface MockBatchRunRow {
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
  items: unknown[]
}

interface SkillWhereClause {
  id?: string | { not?: string; in?: string[] }
  userId?: string | null | { not?: string | null }
  slug?: string
  stage?: string | { in?: string[] }
  track?: string
  isDefault?: boolean
  OR?: SkillWhereClause[]
  AND?: SkillWhereClause[]
}

interface TemplateWhereClause {
  id?: string | { not?: string; in?: string[] }
  userId?: string | null
  slug?: string
  track?: string
  isDefault?: boolean
  OR?: TemplateWhereClause[]
  AND?: TemplateWhereClause[]
}

const db = vi.hoisted(() => ({
  skills: [] as MockSkillRow[],
  templates: [] as MockTemplateRow[],
  runs: [] as MockBatchRunRow[],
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

function matchesSkillWhere(row: MockSkillRow, where?: SkillWhereClause): boolean {
  if (!where) return true
  if (!matchesIdFilter(row.id, where.id)) return false
  if (!matchesUserIdFilter(row.userId, where.userId)) return false
  if (where.slug && row.slug !== where.slug) return false
  if (where.track && row.track !== where.track) return false
  if (where.isDefault !== undefined && row.isDefault !== where.isDefault) return false
  if (where.stage) {
    if (typeof where.stage === 'string' && row.stage !== where.stage) return false
    if (typeof where.stage === 'object' && Array.isArray(where.stage.in) && !where.stage.in.includes(row.stage)) return false
  }
  if (where.OR && !where.OR.some((clause) => matchesSkillWhere(row, clause))) return false
  if (where.AND && !where.AND.every((clause) => matchesSkillWhere(row, clause))) return false
  return true
}

function matchesTemplateWhere(row: MockTemplateRow, where?: TemplateWhereClause): boolean {
  if (!where) return true
  if (!matchesIdFilter(row.id, where.id)) return false
  if (!matchesUserIdFilter(row.userId, where.userId)) return false
  if (where.slug && row.slug !== where.slug) return false
  if (where.track && row.track !== where.track) return false
  if (where.isDefault !== undefined && row.isDefault !== where.isDefault) return false
  if (where.OR && !where.OR.some((clause) => matchesTemplateWhere(row, clause))) return false
  if (where.AND && !where.AND.every((clause) => matchesTemplateWhere(row, clause))) return false
  return true
}

const prismaMock = vi.hoisted(() => {
  const tx = {
    workflowSkill: {
      findMany: vi.fn(async ({ where, take }: { where?: SkillWhereClause; take?: number } = {}) => {
        const list = db.skills
          .filter((row) => matchesSkillWhere(row, where))
          .sort((a, b) => b.version - a.version || b.updatedAt.getTime() - a.updatedAt.getTime())
        return typeof take === 'number' ? list.slice(0, take) : list
      }),
      findFirst: vi.fn(async ({ where }: { where?: SkillWhereClause } = {}) => {
        return db.skills
          .filter((row) => matchesSkillWhere(row, where))
          .sort((a, b) => b.version - a.version || b.updatedAt.getTime() - a.updatedAt.getTime())[0] || null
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
        const now = new Date(Date.now() + db.seq++)
        const row: MockSkillRow = {
          id: randomUUID(),
          userId: data.userId ?? null,
          slug: data.slug,
          name: data.name,
          track: data.track,
          stage: data.stage,
          version: data.version ?? 1,
          parentSkillId: data.parentSkillId ?? null,
          changeNote: data.changeNote ?? null,
          isDefault: Boolean(data.isDefault),
          description: data.description ?? null,
          systemPrompt: data.systemPrompt,
          fewShotExamples: data.fewShotExamples ?? [],
          outputSchema: data.outputSchema ?? null,
          modelPreferences: data.modelPreferences ?? null,
          qcRules: data.qcRules ?? null,
          createdAt: now,
          updatedAt: now,
        }
        db.skills.push(row)
        return row
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockSkillRow> }) => {
        const idx = db.skills.findIndex((row) => row.id === where.id)
        if (idx === -1) throw new Error(`Skill not found: ${where.id}`)
        db.skills[idx] = { ...db.skills[idx], ...data, updatedAt: new Date(Date.now() + db.seq++) }
        return db.skills[idx]
      }),
      updateMany: vi.fn(async ({ where, data }: { where?: SkillWhereClause; data: Partial<MockSkillRow> }) => {
        let count = 0
        for (const row of db.skills) {
          if (matchesSkillWhere(row, where)) {
            Object.assign(row, data, { updatedAt: new Date(Date.now() + db.seq++) })
            count += 1
          }
        }
        return { count }
      }),
    },
    workflowTemplate: {
      findMany: vi.fn(async ({ where }: { where?: TemplateWhereClause } = {}) => {
        return db.templates
          .filter((row) => matchesTemplateWhere(row, where))
          .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.updatedAt.getTime() - a.updatedAt.getTime())
      }),
      findFirst: vi.fn(async ({ where }: { where?: TemplateWhereClause } = {}) => {
        return db.templates
          .filter((row) => matchesTemplateWhere(row, where))
          .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.updatedAt.getTime() - a.updatedAt.getTime())[0] || null
      }),
      create: vi.fn(async ({ data }: {
        data: {
          userId: string | null
          slug: string
          name: string
          track: string
          description?: string | null
          stages: unknown
          isDefault: boolean
        }
      }) => {
        const now = new Date(Date.now() + db.seq++)
        const row: MockTemplateRow = {
          id: randomUUID(),
          userId: data.userId ?? null,
          slug: data.slug,
          name: data.name,
          track: data.track,
          description: data.description ?? null,
          stages: structuredClone(data.stages),
          isDefault: Boolean(data.isDefault),
          createdAt: now,
          updatedAt: now,
        }
        db.templates.push(row)
        return row
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockTemplateRow> }) => {
        const idx = db.templates.findIndex((row) => row.id === where.id)
        if (idx === -1) throw new Error(`Template not found: ${where.id}`)
        db.templates[idx] = {
          ...db.templates[idx],
          ...data,
          ...(data.stages !== undefined ? { stages: structuredClone(data.stages) } : {}),
          updatedAt: new Date(Date.now() + db.seq++),
        }
        return db.templates[idx]
      }),
      updateMany: vi.fn(async ({ where, data }: { where?: TemplateWhereClause; data: Partial<MockTemplateRow> }) => {
        let count = 0
        for (const row of db.templates) {
          if (matchesTemplateWhere(row, where)) {
            Object.assign(row, data, { updatedAt: new Date(Date.now() + db.seq++) })
            count += 1
          }
        }
        return { count }
      }),
    },
    novelPromotionProject: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    batchRun: {
      create: vi.fn(async ({ data }: {
        data: {
          userId: string
          createdById: string
          workId?: string | null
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
        }
      }) => {
        const now = new Date(Date.now() + db.seq++)
        const row: MockBatchRunRow = {
          id: randomUUID(),
          userId: data.userId,
          createdById: data.createdById,
          workId: data.workId ?? null,
          projectId: data.projectId,
          templateId: data.templateId,
          templateSnapshot: structuredClone(data.templateSnapshot),
          title: data.title,
          track: data.track,
          runMode: data.runMode,
          status: data.status,
          totalItems: data.totalItems,
          completedItems: data.completedItems,
          failedItems: data.failedItems,
          createdAt: now,
          updatedAt: now,
          items: [],
        }
        db.runs.push(row)
        return row
      }),
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId?: string } }) => {
        return db.runs.find((r) => r.id === where.id && (!where.userId || r.userId === where.userId)) || null
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockBatchRunRow> }) => {
        const idx = db.runs.findIndex((r) => r.id === where.id)
        if (idx === -1) throw new Error(`Run not found: ${where.id}`)
        db.runs[idx] = { ...db.runs[idx], ...data, updatedAt: new Date(Date.now() + db.seq++) }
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
vi.mock('@/lib/payments/entitlements', () => ({
  assertWorkspaceBatchSizeAllowed: vi.fn(async () => undefined),
}))

import {
  BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
  BUILTIN_SKILL_ID_PREFIX,
} from '@/lib/batch-workflow/builtin-presets'
import { composeStage3AssetImagePrompt } from '@/lib/batch-workflow/executor'
import { evaluateWorkflowQuality } from '@/lib/batch-workflow/quality'
import {
  applyWorkspaceDefaultSkillsToTemplateStages,
  createBatchRun,
  createWorkflowTemplate,
  listWorkflowSkills,
  listWorkflowTemplates,
  resolveWorkflowSkill,
  updateBatchRunStageConfig,
} from '@/lib/batch-workflow/service'
import type { WorkflowSkillDTO, WorkflowStage } from '@/lib/batch-workflow/types'
import { isSyncedPlatformCustomSkill } from '@/components/batch-workflow/stages/_helpers'
import {
  importJikeaiSkillSuite,
  parseCliArgs,
  verifyImportedSuite,
} from '../../../scripts/batch-workflow/import-jikeai-skill-suite.mjs'

const SUITE_PATH = path.resolve(process.cwd(), 'docs/jikeai-skill-handoff/jikeai-platform-skill-suite.json')
const CAOSHUANG_ID = '9de17f61-92a4-4fc6-8bd2-d97551663e15'
const OTHER_USER_ID = 'user-workspace-2'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ASSET_IMAGE_PROMPT_MAX_CHARS = 900

interface SuiteSkillJson {
  slug: string
  name: string
  track: string
  stage: WorkflowStage
  version: number
  isDefault: boolean
  changeNote?: string
  description?: string
  systemPrompt: string
  fewShotExamples?: Array<{ title?: string; input?: string; output?: string }>
  outputSchema?: Record<string, unknown> | null
  modelPreferences?: Record<string, unknown> | null
  qcRules?: {
    maxChars?: number
    minShots?: number
    maxShots?: number
    requiredKeywords?: string[]
    forbiddenKeywords?: string[]
    checklist?: string[]
  } | null
}

interface SuiteTemplateStageJson {
  stage: WorkflowStage
  label: string
  skillSlug: string
  skillId: string | null
  gateMode: 'auto' | 'manual_review'
  enabled: boolean
  modelKey: string | null
  options: Record<string, unknown> | null
}

interface SuiteJson {
  suiteMeta: Record<string, unknown>
  skills: SuiteSkillJson[]
  workflowTemplate: {
    slug: string
    name: string
    track: string
    isDefault: boolean
    description: string
    stages: SuiteTemplateStageJson[]
  }
}

function loadSuiteJson(): SuiteJson {
  return JSON.parse(fs.readFileSync(SUITE_PATH, 'utf8')) as SuiteJson
}

function extractEmbeddedJson<T>(systemPrompt: string): T {
  const match = systemPrompt.match(/```json\n([\s\S]*?)\n```/)
  expect(match, 'Expected embedded ```json example block inside systemPrompt').not.toBeNull()
  return JSON.parse(match![1]) as T
}

function seedProdLikeDefaultSkills() {
  const now = new Date('2026-12-06T12:00:00.000Z')
  db.skills.push(
    {
      id: '2345e760-4691-4807-a4df-0f4b1be8e86a',
      userId: null,
      slug: 'sa-commerce-viral-deconstruct',
      name: 'S1-短剧带货剧本分析',
      track: 'short_drama_commerce',
      stage: 'script_analysis',
      version: 3,
      parentSkillId: null,
      changeNote: 'v3',
      isDefault: true,
      description: 'platform default S1',
      systemPrompt: 'PLATFORM_DEFAULT_S1',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '4499c389-aa8f-4185-811d-fb1c8de51719',
      userId: null,
      slug: 'rw-commerce-twist-hook',
      name: 'S2-短剧带货剧本SKILL',
      track: 'short_drama_commerce',
      stage: 'script_rewrite',
      version: 5,
      parentSkillId: null,
      changeNote: 'v5',
      isDefault: true,
      description: 'platform default S2',
      systemPrompt: 'PLATFORM_DEFAULT_S2',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '8e639744-9567-4343-85d0-b71fa66f29bb',
      userId: null,
      slug: 'ae-commerce-product-cast',
      name: 'S3-视觉资产提取',
      track: 'short_drama_commerce',
      stage: 'asset_extraction',
      version: 12,
      parentSkillId: null,
      changeNote: 'v12',
      isDefault: true,
      description: 'platform default S3',
      systemPrompt: 'PLATFORM_DEFAULT_S3',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'b609e0e6-e63a-41e7-bb1c-a58faa5ca73f',
      userId: null,
      slug: 'sb-seedance-fast-commerce',
      name: 'S4-分镜视频提示词',
      track: 'short_drama_commerce',
      stage: 'storyboard',
      version: 21,
      parentSkillId: null,
      changeNote: 'v21',
      isDefault: true,
      description: 'platform default S4',
      systemPrompt: 'PLATFORM_DEFAULT_S4',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ba5c9ab1-60cd-4da3-bc52-d8637d48d253',
      userId: CAOSHUANG_ID,
      slug: 'sa-commerce-viral-deconstruct',
      name: 'S1-短剧带货剧本分析',
      track: 'short_drama_commerce',
      stage: 'script_analysis',
      version: 3,
      parentSkillId: null,
      changeNote: 'caoshuang v3',
      isDefault: true,
      description: 'caoshuang default S1',
      systemPrompt: 'CAOSHUANG_DEFAULT_S1',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '2f9eaf0a-eae4-44c8-afb6-d4fc23e510f5',
      userId: CAOSHUANG_ID,
      slug: 'rw-commerce-twist-hook',
      name: 'S2-短剧带货剧本SKILL',
      track: 'short_drama_commerce',
      stage: 'script_rewrite',
      version: 7,
      parentSkillId: null,
      changeNote: 'caoshuang v7',
      isDefault: true,
      description: 'caoshuang default S2',
      systemPrompt: 'CAOSHUANG_DEFAULT_S2',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: '82c15471-cd02-427b-959f-bb8c2120e85c',
      userId: CAOSHUANG_ID,
      slug: 'ae-commerce-product-cast',
      name: 'S3-视觉资产提取',
      track: 'short_drama_commerce',
      stage: 'asset_extraction',
      version: 11,
      parentSkillId: null,
      changeNote: 'caoshuang v11',
      isDefault: true,
      description: 'caoshuang default S3',
      systemPrompt: 'CAOSHUANG_DEFAULT_S3',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ade0cf28-b990-4882-b516-9b1ac0e4345f',
      userId: CAOSHUANG_ID,
      slug: 'sb-seedance-fast-commerce',
      name: 'S4-分镜视频提示词',
      track: 'short_drama_commerce',
      stage: 'storyboard',
      version: 17,
      parentSkillId: null,
      changeNote: 'caoshuang v17',
      isDefault: true,
      description: 'caoshuang default S4',
      systemPrompt: 'CAOSHUANG_DEFAULT_S4',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: null,
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    },
  )
}

describe('Jike AI Skill Suite JSON contract', () => {
  it('defines all 4 S1-S4 skills with isDefault: false and valid non-default workflowTemplate', () => {
    const suite = loadSuiteJson()

    expect(suite.skills).toHaveLength(4)
    expect(suite.skills.map((s) => s.stage)).toEqual([
      'script_analysis',
      'script_rewrite',
      'asset_extraction',
      'storyboard',
    ])
    for (const skill of suite.skills) {
      expect(skill.isDefault).toBe(false)
      expect(skill.track).toBe('short_drama_commerce')
      expect(skill.slug).toMatch(/^(sa|rw|ae|sb)-jike-/)
      expect(skill.systemPrompt.trim().length).toBeGreaterThan(200)
    }

    expect(suite.workflowTemplate.slug).toBe('jike-director-suite-v1')
    expect(suite.workflowTemplate.isDefault).toBe(false)
    expect(suite.workflowTemplate.track).toBe('short_drama_commerce')
    expect(suite.workflowTemplate.stages.map((s) => s.stage)).toEqual([
      'script_analysis',
      'script_rewrite',
      'asset_extraction',
      'storyboard',
      'video_gen',
    ])
    expect(suite.workflowTemplate.stages.slice(0, 4).map((s) => s.skillSlug)).toEqual(
      suite.skills.map((s) => s.slug),
    )
    expect(suite.workflowTemplate.stages[4]).toMatchObject({
      stage: 'video_gen',
      skillId: null,
      skillSlug: '',
    })
  })

  it('satisfies S3 <= 900 char imagePrompt, aliases: [], causal sourceAssetId, and non-redundant style anchor', () => {
    const suite = loadSuiteJson()
    const s3 = suite.skills.find((s) => s.stage === 'asset_extraction')!
    expect(s3.qcRules?.maxChars).toBeLessThanOrEqual(ASSET_IMAGE_PROMPT_MAX_CHARS)

    interface S3ExampleArtifact {
      styleBible: string
      colorPalette: string
      lightingDirection: string
      items: Array<{
        id: string
        kind: 'character' | 'location' | 'prop'
        name: string
        aliases: string[]
        imagePrompt: string
        sourceAssetId?: string
      }>
    }

    const example = extractEmbeddedJson<S3ExampleArtifact>(s3.systemPrompt)
    expect(example.items.length).toBeGreaterThanOrEqual(3)

    const names = example.items.map((item) => item.name)
    for (let i = 0; i < names.length; i += 1) {
      for (let j = 0; j < names.length; j += 1) {
        if (i === j) continue
        expect(names[i].includes(names[j])).toBe(false)
      }
    }

    for (const item of example.items) {
      expect(item.aliases).toEqual([])
      expect(item.imagePrompt.length).toBeLessThanOrEqual(ASSET_IMAGE_PROMPT_MAX_CHARS)
      const composed = composeStage3AssetImagePrompt({
        asset: {
          kind: item.kind,
          name: item.name,
          description: item.name,
          imagePrompt: item.imagePrompt,
          sourceAssetId: item.sourceAssetId,
        },
        artifact: {
          styleBible: example.styleBible,
          colorPalette: example.colorPalette,
          lightingDirection: example.lightingDirection,
        },
        hasReferenceImage: Boolean(item.sourceAssetId),
      })
      expect(composed.length).toBeLessThanOrEqual(ASSET_IMAGE_PROMPT_MAX_CHARS)
      expect(composed).not.toContain('统一风格锚点：')
    }

    for (const fewShot of s3.fewShotExamples || []) {
      if (!fewShot.output) continue
      const parsed = JSON.parse(fewShot.output) as Partial<S3ExampleArtifact>
      for (const item of parsed.items || []) {
        expect(item.aliases).toEqual([])
        expect((item.imagePrompt || '').length).toBeLessThanOrEqual(ASSET_IMAGE_PROMPT_MAX_CHARS)
      }
    }

    const qc = evaluateWorkflowQuality({
      stage: 'asset_extraction',
      artifact: example as unknown as Record<string, unknown>,
      qcRules: s3.qcRules,
    })
    expect(qc.status).toBe('passed')
  })

  it('satisfies S4 six-section Jike grammar without legacy bracket trigger, quote @, negative leaks, or >15s ceiling', () => {
    const suite = loadSuiteJson()
    const s4 = suite.skills.find((s) => s.stage === 'storyboard')!

    const requiredSections = [
      '【出镜资产与声线】',
      '【角色站位关系】',
      '｜镜头',
      '【表演】',
      '【关键锁定】',
    ]

    for (const token of requiredSections) {
      expect(s4.systemPrompt).toContain(token)
    }
    expect(s4.systemPrompt).not.toContain('[出镜角色-物品-场景]')

    interface S4ExampleArtifact {
      aspectRatio: string
      totalDurationSec: number
      pacingStyle: string
      allowedDurationRange: { min: number; max: number }
      shots: Array<{
        shotId: string
        durationSec: number
        videoPrompt: string
        referencedAssetIds: string[]
        negativeConstraints?: string
      }>
    }

    const example = extractEmbeddedJson<S4ExampleArtifact>(s4.systemPrompt)
    expect(example.allowedDurationRange.max).toBeLessThanOrEqual(15)
    expect(example.shots.length).toBeGreaterThanOrEqual(1)

    const allS4Outputs: S4ExampleArtifact[] = [example]
    for (const fewShot of s4.fewShotExamples || []) {
      if (fewShot.output) {
        allS4Outputs.push(JSON.parse(fewShot.output) as S4ExampleArtifact)
      }
    }

    for (const artifact of allS4Outputs) {
      for (const shot of artifact.shots) {
        expect(shot.durationSec).toBeLessThanOrEqual(15)
        for (const token of requiredSections) {
          expect(shot.videoPrompt).toContain(token)
        }
        expect(shot.videoPrompt).not.toContain('[出镜角色-物品-场景]')

        const quotedSegments = shot.videoPrompt.match(/[“"][^”"]*[”"]/g) || []
        for (const segment of quotedSegments) {
          expect(segment).not.toContain('@')
        }

        expect(shot.videoPrompt).not.toMatch(/(禁止生成字幕|禁止添加水印|禁止出现logo|禁止出现背景音乐|无背景音乐|无字幕|no music|no subtitles)/i)
        expect(shot.negativeConstraints?.trim().length).toBeGreaterThan(10)
      }
    }

    // Verify S4 example @mentions outside quotes align 1:1 with S3 example referencedAssetIds
    const s3 = suite.skills.find((s) => s.stage === 'asset_extraction')!
    const s3Example = extractEmbeddedJson<{ items: Array<{ id: string; name: string }> }>(s3.systemPrompt)
    const s3NameById = new Map(s3Example.items.map((item) => [item.id, item.name]))
    const s4Shot = example.shots[0]!
    const promptOutsideQuotes = s4Shot.videoPrompt.replace(/[“"][^”"]*[”"]/g, '')
    for (const refId of s4Shot.referencedAssetIds) {
      const assetName = s3NameById.get(refId)
      if (assetName) {
        expect(promptOutsideQuotes).toContain(`@${assetName}`)
      }
    }

    const qc = evaluateWorkflowQuality({
      stage: 'storyboard',
      artifact: example as unknown as Record<string, unknown>,
      qcRules: s4.qcRules,
    })
    expect(qc.status).toBe('passed')
  })

  it('passes evaluateWorkflowQuality on S1 and S2 embedded example artifacts', () => {
    const suite = loadSuiteJson()
    const s1 = suite.skills.find((s) => s.stage === 'script_analysis')!
    const s2 = suite.skills.find((s) => s.stage === 'script_rewrite')!

    const s1Example = extractEmbeddedJson<Record<string, unknown>>(s1.systemPrompt)
    const s2Example = extractEmbeddedJson<Record<string, unknown>>(s2.systemPrompt)

    expect(evaluateWorkflowQuality({ stage: 'script_analysis', artifact: s1Example, qcRules: s1.qcRules }).status).toBe('passed')
    expect(evaluateWorkflowQuality({ stage: 'script_rewrite', artifact: s2Example, qcRules: s2.qcRules }).status).toBe('passed')
  })
})

describe('Idempotent Jike AI Skill Suite importer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.skills = []
    db.templates = []
    db.runs = []
    db.seq = 1
  })

  it('creates 4 skills + template on first run, reuses IDs idempotently on re-runs, and preserves existing defaults', async () => {
    seedProdLikeDefaultSkills()
    const suite = loadSuiteJson()
    const prisma = prismaMock.prisma as unknown as Parameters<typeof importJikeaiSkillSuite>[0]

    const first = await importJikeaiSkillSuite(prisma, { suite })
    expect(first.dryRun).toBe(false)
    expect(first.userId).toBeNull()
    expect(first.skills.every((s) => s.action === 'created' && s.version === 1 && s.isDefault === false)).toBe(true)
    expect(first.template.action).toBe('created')
    expect(first.template.isDefault).toBe(false)
    expect(first.verification?.bindings).toHaveLength(4)
    for (const binding of first.verification!.bindings) {
      expect(binding.skillId).toMatch(UUID_RE)
      expect(binding.skillId).not.toMatch(/^builtin-skill:/)
      expect(binding.isDefault).toBe(false)
    }
    expect(first.verification?.videoGenStage).toEqual({
      stage: 'video_gen',
      skillId: null,
      skillSlug: '',
    })

    const initialIdsBySlug = Object.fromEntries(first.skills.map((s) => [s.slug, s.id]))

    // Existing platform & workspace defaults remain completely intact
    expect(db.skills.find((s) => s.slug === 'sa-commerce-viral-deconstruct' && s.userId === null)?.isDefault).toBe(true)
    expect(db.skills.find((s) => s.slug === 'sb-seedance-fast-commerce' && s.userId === CAOSHUANG_ID)?.isDefault).toBe(true)

    // Re-run with identical content (without --update AND with --update): must reuse IDs & never bump version
    const second = await importJikeaiSkillSuite(prisma, { suite })
    expect(second.skills.every((s) => s.action === 'reused' && s.version === 1 && s.id === initialIdsBySlug[s.slug])).toBe(true)
    expect(second.template.action).toBe('reused')

    const thirdWithUpdate = await importJikeaiSkillSuite(prisma, { suite, update: true })
    expect(thirdWithUpdate.skills.every((s) => s.action === 'reused' && s.version === 1 && s.id === initialIdsBySlug[s.slug])).toBe(true)
    expect(thirdWithUpdate.template.action).toBe('updated')
    expect(db.skills.filter((s) => s.slug.includes('-jike-'))).toHaveLength(4)

    // Modify S4 systemPrompt -> only S4 bumps to v2 with parentSkillId, template rebinds S4 UUID
    const updatedSuite = structuredClone(suite)
    const s4Skill = updatedSuite.skills.find((s) => s.stage === 'storyboard')!
    s4Skill.systemPrompt = `${s4Skill.systemPrompt}\n\n# 修订补充`

    const fourth = await importJikeaiSkillSuite(prisma, { suite: updatedSuite })
    const s4Result = fourth.skills.find((s) => s.stage === 'storyboard')!
    expect(s4Result.action).toBe('created_version')
    expect(s4Result.version).toBe(2)
    expect(s4Result.parentSkillId).toBe(initialIdsBySlug[s4Skill.slug])
    expect(s4Result.id).not.toBe(initialIdsBySlug[s4Skill.slug])
    expect(s4Result.isDefault).toBe(false)
    expect(fourth.skills.filter((s) => s.stage !== 'storyboard').every((s) => s.action === 'reused' && s.version === 1)).toBe(true)
    expect(fourth.template.action).toBe('updated')
    expect(fourth.verification?.bindings.find((b) => b.stage === 'storyboard')?.skillId).toBe(s4Result.id)

    // --force-version bumps version even when content matches
    const fifth = await importJikeaiSkillSuite(prisma, { suite: updatedSuite, forceVersion: true })
    expect(fifth.skills.find((s) => s.stage === 'storyboard')?.version).toBe(3)
    expect(fifth.skills.find((s) => s.stage === 'script_analysis')?.version).toBe(2)
    expect(fifth.skills.every((s) => s.action === 'created_version' && s.isDefault === false)).toBe(true)

    const verified = await verifyImportedSuite(prisma, {
      userId: null,
      templateSlug: 'jike-director-suite-v1',
      expectedSkills: updatedSuite.skills,
    })
    expect(verified.bindings.find((b) => b.stage === 'storyboard')?.version).toBe(3)
  })

  it('supports --dry-run without mutating DB, --user-id scoping, and CLI flag parsing', async () => {
    const parsed = parseCliArgs(
      ['--json', 'custom.json', '--user-id', CAOSHUANG_ID, '--update', '--force-version', '--dry-run'],
      { NODE_ENV: 'test' },
    )
    expect(parsed).toEqual({
      help: false,
      jsonPath: 'custom.json',
      userId: CAOSHUANG_ID,
      update: true,
      forceVersion: true,
      dryRun: true,
    })

    const suite = loadSuiteJson()
    const prisma = prismaMock.prisma as unknown as Parameters<typeof importJikeaiSkillSuite>[0]

    const dryResult = await importJikeaiSkillSuite(prisma, { suite, dryRun: true })
    expect(dryResult.dryRun).toBe(true)
    expect(dryResult.skills.every((s) => s.action === 'would_create')).toBe(true)
    expect(db.skills).toHaveLength(0)
    expect(db.templates).toHaveLength(0)

    // .mjs infers `userId?: null | undefined` from `userId = null` without JSDoc
    const userScoped = await importJikeaiSkillSuite(prisma, { suite, userId: CAOSHUANG_ID as unknown as null })
    expect(userScoped.userId).toBe(CAOSHUANG_ID)
    expect(db.skills.every((s) => s.userId === CAOSHUANG_ID && s.isDefault === false)).toBe(true)
    expect(db.templates[0]?.userId).toBe(CAOSHUANG_ID)
    expect(db.templates[0]?.isDefault).toBe(false)
  })
})

describe('LanmiaoTV service integration contract for jike-director-suite-v1', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.skills = []
    db.templates = []
    db.runs = []
    db.seq = 1
    seedProdLikeDefaultSkills()
  })

  it('preserves jike-director-suite-v1 skill bindings under workspace/platform defaults and lists alongside default template', async () => {
    const suite = loadSuiteJson()
    const prisma = prismaMock.prisma as unknown as Parameters<typeof importJikeaiSkillSuite>[0]
    const imported = await importJikeaiSkillSuite(prisma, { suite })

    const templates = await listWorkflowTemplates({
      workspaceOwnerId: CAOSHUANG_ID,
      track: 'short_drama_commerce',
    })
    // Having > 1 template enables #wf-new-run-template selector in BatchWorkflowClient
    expect(templates.length).toBeGreaterThan(1)

    const jikeTemplate = templates.find((t) => t.slug === 'jike-director-suite-v1')
    const defaultTemplate = templates.find((t) => t.isDefault)
    expect(jikeTemplate).toBeDefined()
    expect(jikeTemplate?.isBuiltin).toBe(true)
    expect(jikeTemplate?.isDefault).toBe(false)
    expect(defaultTemplate?.slug).toBe('short-drama-commerce-v2')

    // All 4 Jike bindings must survive workspace + platform default overlay intact!
    const expectedUuidBySlug = Object.fromEntries(imported.skills.map((s) => [s.slug, s.id]))
    expect(jikeTemplate?.stages.slice(0, 4).map((s) => ({
      stage: s.stage,
      skillSlug: s.skillSlug,
      skillId: s.skillId,
    }))).toEqual([
      { stage: 'script_analysis', skillSlug: 'sa-jike-narrative-deconstruct', skillId: expectedUuidBySlug['sa-jike-narrative-deconstruct'] },
      { stage: 'script_rewrite', skillSlug: 'rw-jike-shootable-drama', skillId: expectedUuidBySlug['rw-jike-shootable-drama'] },
      { stage: 'asset_extraction', skillSlug: 'ae-jike-anchor-turnaround', skillId: expectedUuidBySlug['ae-jike-anchor-turnaround'] },
      { stage: 'storyboard', skillSlug: 'sb-jike-director-continuity', skillId: expectedUuidBySlug['sb-jike-director-continuity'] },
    ])
    expect(jikeTemplate?.stages[4]).toMatchObject({
      stage: 'video_gen',
      skillId: null,
      skillSlug: '',
    })

    // Direct check of applyWorkspaceDefaultSkillsToTemplateStages with explicit DB UUIDs vs builtin-skill:*
    const workspaceDefaults: WorkflowSkillDTO[] = db.skills
      .filter((s) => s.userId === CAOSHUANG_ID && s.isDefault)
      .map((s) => ({
        id: s.id,
        userId: s.userId,
        isBuiltin: false,
        slug: s.slug,
        name: s.name,
        track: s.track,
        stage: s.stage as WorkflowStage,
        version: s.version,
        parentSkillId: null,
        changeNote: null,
        isDefault: true,
        description: s.description,
        systemPrompt: s.systemPrompt,
        fewShotExamples: [],
        outputSchema: null,
        modelPreferences: null,
        qcRules: null,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      }))

    const preservedStages = applyWorkspaceDefaultSkillsToTemplateStages({
      template: jikeTemplate!,
      workspaceSkills: workspaceDefaults,
    })
    expect(preservedStages.slice(0, 4).map((s) => s.skillSlug)).toEqual([
      'sa-jike-narrative-deconstruct',
      'rw-jike-shootable-drama',
      'ae-jike-anchor-turnaround',
      'sb-jike-director-continuity',
    ])

    // Contrast: if a built-in template used builtin-skill:* instead of real DB UUIDs, defaults overwrite it
    const overwrittenDefault = applyWorkspaceDefaultSkillsToTemplateStages({
      template: BUILTIN_SHORT_DRAMA_COMMERCE_TEMPLATE,
      workspaceSkills: workspaceDefaults,
    })
    expect(overwrittenDefault.find((s) => s.stage === 'storyboard')?.skillId).toBe('ade0cf28-b990-4882-b516-9b1ac0e4345f')

    // listWorkflowSkills exposes Jike skills as synced platform custom skills without disturbing defaults
    const listedSkills = await listWorkflowSkills({ workspaceOwnerId: OTHER_USER_ID })
    for (const jikeSkill of suite.skills) {
      const dto = listedSkills.find((s) => s.slug === jikeSkill.slug)
      expect(dto).toBeDefined()
      expect(dto?.id).toBe(`${BUILTIN_SKILL_ID_PREFIX}${jikeSkill.slug}`)
      expect(dto?.isBuiltin).toBe(true)
      expect(dto?.isDefault).toBe(false)
      expect(isSyncedPlatformCustomSkill(dto)).toBe(true)
    }
    expect(listedSkills.find((s) => s.slug === 'sa-commerce-viral-deconstruct')?.isDefault).toBe(true)
  })

  it('creates BatchRun with jike-director-suite-v1, clones template cleanly, and resolves platform DB UUIDs even without skillSlug', async () => {
    const suite = loadSuiteJson()
    const prisma = prismaMock.prisma as unknown as Parameters<typeof importJikeaiSkillSuite>[0]
    const imported = await importJikeaiSkillSuite(prisma, { suite })
    const jikeTemplateId = imported.template.id!

    // Default createBatchRun without templateId still picks short-drama-commerce-v2
    const defaultRun = await createBatchRun({
      workspaceOwnerId: OTHER_USER_ID,
      actorId: OTHER_USER_ID,
      input: { projectId: 'proj-default', title: '默认模板测试' },
    })
    expect(defaultRun.templateSnapshot.slug).toBe('short-drama-commerce-v2')

    // Selecting jike-director-suite-v1 preserves all 4 Jike bindings on templateSnapshot
    const jikeRun = await createBatchRun({
      workspaceOwnerId: CAOSHUANG_ID,
      actorId: CAOSHUANG_ID,
      input: {
        projectId: 'proj-jike',
        templateId: jikeTemplateId,
        track: 'short_drama_commerce',
        title: '即刻导演套组测试',
      },
    })
    expect(jikeRun.templateSnapshot.slug).toBe('jike-director-suite-v1')
    expect(jikeRun.templateSnapshot.stages.slice(0, 4).map((s) => s.skillSlug)).toEqual([
      'sa-jike-narrative-deconstruct',
      'rw-jike-shootable-drama',
      'ae-jike-anchor-turnaround',
      'sb-jike-director-continuity',
    ])
    expect(jikeRun.templateSnapshot.stages[4]).toMatchObject({
      stage: 'video_gen',
      skillId: null,
      skillSlug: '',
    })

    // Cloning jike-director-suite-v1 passes assertTemplateSkillBindingsInWorkspace for userId: null DB UUIDs
    const cloned = await createWorkflowTemplate({
      workspaceOwnerId: OTHER_USER_ID,
      input: {
        name: '即刻导演套组（工作区副本）',
        stages: [],
        cloneFromTemplateId: jikeTemplateId,
      },
    })
    expect(cloned.userId).toBe(OTHER_USER_ID)
    expect(cloned.stages.slice(0, 4).map((s) => s.skillSlug)).toEqual([
      'sa-jike-narrative-deconstruct',
      'rw-jike-shootable-drama',
      'ae-jike-anchor-turnaround',
      'sb-jike-director-continuity',
    ])

    // Regression (#333): resolveWorkflowSkill with a real userId: null platform DB UUID and NO skillSlug
    // (SkillRefinementDock trial / skillIdOverride path) must resolve the Jike skill, NOT fall back to default!
    const s4UuidV1 = imported.skills.find((s) => s.stage === 'storyboard')!.id!
    const resolvedTrialByIdOnly = await resolveWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: s4UuidV1,
      skillSlug: undefined,
      track: 'short_drama_commerce',
      stage: 'storyboard',
    })
    expect(resolvedTrialByIdOnly.id).toBe(s4UuidV1)
    expect(resolvedTrialByIdOnly.slug).toBe('sb-jike-director-continuity')
    expect(resolvedTrialByIdOnly.version).toBe(1)

    // Also works when PATCH /runs/[runId] switches a run's stage via stageSkillOverrides = { storyboard: s4UuidV1 }
    const caoshuangDefaultRun = await createBatchRun({
      workspaceOwnerId: CAOSHUANG_ID,
      actorId: CAOSHUANG_ID,
      input: { projectId: 'proj-cs-default', title: '曹爽默认模板测试' },
    })
    const patchedRun = await updateBatchRunStageConfig({
      workspaceOwnerId: CAOSHUANG_ID,
      runId: caoshuangDefaultRun.id,
      stage: 'storyboard',
      patch: { skillId: s4UuidV1, skillSlug: s4UuidV1 },
    })
    expect(patchedRun.templateSnapshot.stages.find((s) => s.stage === 'storyboard')).toMatchObject({
      skillId: s4UuidV1,
      skillSlug: 'sb-jike-director-continuity',
    })

    // If a v2 platform version exists for sb-jike-director-continuity, pinned v1 UUID still resolves v1
    // while builtin-skill:sb-jike-director-continuity resolves v2!
    const bumped = await importJikeaiSkillSuite(prisma, { suite, forceVersion: true })
    const s4UuidV2 = bumped.skills.find((s) => s.stage === 'storyboard')!.id!
    const resolvedPinnedV1 = await resolveWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: s4UuidV1,
      track: 'short_drama_commerce',
      stage: 'storyboard',
    })
    expect(resolvedPinnedV1.id).toBe(s4UuidV1)
    expect(resolvedPinnedV1.version).toBe(1)

    const resolvedCanonicalLatest = await resolveWorkflowSkill({
      workspaceOwnerId: CAOSHUANG_ID,
      skillId: `${BUILTIN_SKILL_ID_PREFIX}sb-jike-director-continuity`,
      track: 'short_drama_commerce',
      stage: 'storyboard',
    })
    expect(resolvedCanonicalLatest.version).toBe(2)
    expect(s4UuidV2).not.toBe(s4UuidV1)
  })
})
