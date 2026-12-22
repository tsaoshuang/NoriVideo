/**
 * Workspace-scoped CRUD, Immutable Skill Versioning, Built-in Catalog Merge,
 * and BatchRun Management Service for the 5-Stage Skill-Pluggable Video Workflow.
 *
 * Workspace isolation invariants:
 * - Built-in system records have `userId = null` and are read-only (publish new version / clone to customize).
 * - Custom workspace records are always scoped by `userId = workspaceOwnerId`.
 * - Workspace custom skills (highest immutable version) override built-ins with the same slug.
 */

import { requiresPacingReview, supportsRefinement } from './shot-refinement'
import { inspectRequiredReferences } from './stage-engine'
import { currentVideoCounts } from './video-version'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { pacingError } from './board-pacing'
import { ApiError } from '@/lib/api-errors'
import { assertWorkspaceBatchSizeAllowed } from '@/lib/payments/entitlements'
import { customerPrice } from '@/lib/billing/enterprise-store'
import { enterpriseRates } from '@/lib/billing/enterprise-context'
import { calcRetailImage } from '@/lib/billing/cost'
import { clampVideoResolutionForModel } from './cost-estimate'
import { workspaceUserWhere } from '@/lib/collaboration/access'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  getCapabilityOptionFields,
  resolveBuiltinCapabilitiesByModelKey,
} from '@/lib/model-capabilities/lookup'
import {
  parseModelKeyStrict,
  type ModelCapabilities,
} from '@/lib/model-config-contract'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { isTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import {
  canvasImageAspectRatioOptions,
  isBopbopGptImageModelKey,
  isBopbopModelKey,
  isBopbopSeedanceVideoModelKey,
  isOpenLuxImageModelKey,
  isSeedance25VideoModelKey,
  resolveVideoModelSurfaceFlags,
} from '@/lib/canvas/generator-options'
import { huimengiRatios } from '@/lib/providers/huimengi/image-ratios'
import {
  listSelectableModelsForViewer,
  resolveModelKeyForViewer,
  resolveSelectableModelKeyForViewer,
  type ModelViewerContext,
} from '@/lib/platform-services/model-selection'
import {
  BUILTIN_SKILL_ID_PREFIX,
  BUILTIN_WORKFLOW_SKILLS,
  BUILTIN_WORKFLOW_TEMPLATES,
  UNIFIED_CROSS_TRACK_STAGES,
  canonicalBuiltinSkillSlug,
  getBuiltinWorkflowSkillById,
  getBuiltinWorkflowSkillBySlug,
  getBuiltinWorkflowSkills,
  getBuiltinWorkflowTemplateById,
  getBuiltinWorkflowTemplates,
  isBuiltinSkillId,
  isBuiltinTemplateId,
  isStaticBuiltinSkillSlug,
} from './builtin-presets'
import {
  normalizeWorkflowQcReport,
  WORKFLOW_LONG_VIDEO_STAGE_TIMEOUT_MS,
  WORKFLOW_STAGE_TIMEOUT_MS,
} from './quality'
import { resolveBatchRunModelDisplayNames } from './model-display-names'
import { tryFastMapExemptScript } from './s1-text-script'
import {
  normalizeSkillPackage,
  normalizeSkillPackageFilesForCompare,
  resolveSkillPackage,
  trySyncStructuredAssetsFromPackage,
} from './skill-package'
import {
  deletePersistedSkillPackages,
  hydrateWorkflowSkillWithPackage,
  hydrateWorkflowSkillsWithPackages,
  savePersistedSkillPackage,
} from './skill-package-store'
import {
  BATCH_RUN_MODE_VALUES,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  WORKFLOW_SKILL_STAGES,
  WORKFLOW_STAGES,
  WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE,
  buildOriginalScriptFromPastedText,
  createInitialStageStates,
  getFirstEnabledStage,
  hasBatchRunPendingAsyncTasks,
  hasItemPendingAsyncTasks,
  isValidImageAspectRatioInput,
  isValidVideoAspectRatioInput,
  isWorkflowStage,
  normalizeBatchItemInputPayload,
  normalizeImageAspectRatio,
  normalizeVideoAspectRatio,
  normalizeVideoInputMode,
  normalizeVideoUnderstandingModel,
  normalizeWorkflowModelConfig,
  pickCreateWorkflowDefaultImageModelKey,
  pickCreateWorkflowDefaultTextModelKey,
  pickCreateWorkflowDefaultVideoModelKey,
  stageUsesWorkflowSkill,
  type BatchItemDTO,
  type BatchItemInputPayload,
  type BatchItemStageOutputs,
  type BatchItemStatus,
  type BatchRunDTO,
  type BatchRunItemSeedInput,
  type BatchRunMode,
  type BatchRunStatus,
  type BatchStageState,
  type ImageAspectRatio,
  type ImageQualityLevel,
  type VideoAspectRatio,
  type VideoInputMode,
  type WorkflowStageUsage,
  type CreateBatchRunInput,
  type CreateInitialBatchRunForProjectInput,
  type CreateWorkflowSkillInput,
  type CreateWorkflowTemplateInput,
  type PublishWorkflowSkillVersionInput,
  type StageParams,
  type UpdateBatchRunInput,
  type UpdateWorkflowSkillInput,
  type UpdateWorkflowTemplateInput,
  type WorkflowGateMode,
  type WorkflowModelConfig,
  type WorkflowSkillDTO,
  type WorkflowSkillFewShotExample,
  type WorkflowSkillModelPreferences,
  type WorkflowSkillQcRules,
  type WorkflowStage,
  type WorkflowStageParamsMap,
  type WorkflowTemplateDTO,
  type WorkflowTemplateSnapshot,
  type WorkflowTemplateStageConfig,
} from './types'

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseStageUsage(value: unknown): WorkflowStageUsage | undefined {
  const rec = asRecord(value)
  if (!isFiniteNumber(rec.inputTokens) || !isFiniteNumber(rec.outputTokens)) return undefined
  return { inputTokens: rec.inputTokens, outputTokens: rec.outputTokens, calls: isFiniteNumber(rec.calls) ? rec.calls : 1 }
}

function cleanText(value: unknown, maxLen = 191): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : ''
}

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue
}

function toSlug(name: string, prefix: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const suffix = Math.random().toString(36).slice(2, 8)
  return `${prefix}-${ascii || 'custom'}-${suffix}`
}

function normalizeFewShotExamples(value: unknown): WorkflowSkillFewShotExample[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      const obj = asRecord(entry)
      const title = cleanText(obj.title, 120)
      const input = typeof obj.input === 'string' ? obj.input.trim() : ''
      const output = typeof obj.output === 'string' ? obj.output.trim() : ''
      if (!title && !input && !output) return null
      return { title: title || '示例', input, output }
    })
    .filter((item): item is WorkflowSkillFewShotExample => Boolean(item))
    .slice(0, 10)
}

function normalizeStageParamsMap(raw: unknown): WorkflowStageParamsMap {
  const obj = asRecord(raw)
  const result: WorkflowStageParamsMap = {}
  for (const stage of WORKFLOW_STAGES) {
    const val = obj[stage]
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      result[stage] = { ...(val as Record<string, unknown>) } as StageParams
    }
  }
  return result
}

function normalizeTemplateStages(
  rawStages: unknown,
  trackFallback?: string,
): WorkflowTemplateStageConfig[] {
  const incoming = Array.isArray(rawStages) ? rawStages : []
  const byStage = new Map<WorkflowStage, WorkflowTemplateStageConfig>()
  for (const item of incoming) {
    const obj = asRecord(item)
    if (!isWorkflowStage(obj.stage)) continue
    const gateMode: WorkflowGateMode = obj.gateMode === 'auto' ? 'auto' : 'manual_review'
    byStage.set(obj.stage, {
      stage: obj.stage,
      label: cleanText(obj.label, 80) || obj.stage,
      skillSlug: cleanText(obj.skillSlug, 128),
      skillId: cleanText(obj.skillId, 191) || null,
      gateMode,
      enabled: obj.enabled !== false,
      modelKey: cleanText(obj.modelKey, 128) || null,
      options: obj.options && typeof obj.options === 'object' && !Array.isArray(obj.options)
        ? obj.options as Record<string, unknown>
        : null,
    })
  }

  const defaultTemplate =
    BUILTIN_WORKFLOW_TEMPLATES.find((t) => t.track === trackFallback)
    || BUILTIN_WORKFLOW_TEMPLATES[0]

  return WORKFLOW_STAGES.map((stage) => {
    const existing = byStage.get(stage)
    const fallback = defaultTemplate.stages.find((s) => s.stage === stage)!
    if (!existing) return { ...fallback }
    return {
      ...fallback,
      ...existing,
      skillSlug: existing.skillSlug || fallback.skillSlug,
      label: existing.label || fallback.label,
    }
  })
}

export function mapWorkflowSkillRow(row: {
  id: string
  userId: string | null
  slug: string
  name: string
  track: string
  stage: string
  version: number
  parentSkillId?: string | null
  changeNote?: string | null
  isDefault: boolean
  description: string | null
  systemPrompt: string
  fewShotExamples: unknown
  outputSchema: unknown
  modelPreferences: unknown
  qcRules: unknown
  createdAt: Date
  updatedAt: Date
}): WorkflowSkillDTO {
  return {
    id: row.id,
    userId: row.userId,
    isBuiltin: row.userId === null,
    slug: row.slug,
    name: row.name,
    track: row.track,
    stage: isWorkflowStage(row.stage) ? row.stage : 'script_analysis',
    version: row.version,
    parentSkillId: row.parentSkillId ?? null,
    changeNote: row.changeNote ?? null,
    isDefault: row.isDefault,
    description: row.description,
    systemPrompt: row.systemPrompt,
    fewShotExamples: normalizeFewShotExamples(row.fewShotExamples),
    outputSchema: row.outputSchema && typeof row.outputSchema === 'object' && !Array.isArray(row.outputSchema)
      ? row.outputSchema as Record<string, unknown>
      : null,
    modelPreferences: row.modelPreferences && typeof row.modelPreferences === 'object' && !Array.isArray(row.modelPreferences)
      ? row.modelPreferences as WorkflowSkillModelPreferences
      : null,
    qcRules: row.qcRules && typeof row.qcRules === 'object' && !Array.isArray(row.qcRules)
      ? row.qcRules as WorkflowSkillQcRules
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export interface WorkflowSkillSummaryDTO {
  requiresPacingReview?: boolean
  supportsRefinement?: boolean
  supportsStagedReview?: boolean
  persistedPackage?: boolean
  packageOrigin?: WorkflowSkillDTO['packageOrigin']
  id: string
  userId: string | null
  isBuiltin: boolean
  slug: string
  name: string
  track: string
  stage: WorkflowStage
  version: number
  parentSkillId: string | null
  changeNote: string | null
  isDefault: boolean
  description: string | null
  createdAt: string
  updatedAt: string
}

/** Strips systemPrompt/fewShotExamples/qcRules/modelPreferences/outputSchema for non-admin readers. */
export function toWorkflowSkillSummary(skill: WorkflowSkillDTO): WorkflowSkillSummaryDTO {
  const main = skill.skillPackage?.instructions || skill.skillPackage?.files['SKILL.md'] || ''
  return {
    ...(requiresPacingReview(skill) ? { requiresPacingReview: true } : {}),
    ...(supportsRefinement(skill) ? { supportsRefinement: true } : {}),
    ...(skill.stage === 'script_rewrite' && skill.persistedPackage && /G1/.test(main) && /G4/.test(main) &&
      !inspectRequiredReferences(main, skill.skillPackage?.files, skill.stage).missing.length ? { supportsStagedReview: true } : {}),
    ...(skill.packageOrigin ? { packageOrigin: skill.packageOrigin } : {}),
    ...(skill.persistedPackage && skill.packageOrigin === 'stored' && skill.skillPackage?.files['SKILL.md']?.trim() ? { persistedPackage: true } : {}),
    id: skill.id,
    userId: skill.userId,
    isBuiltin: skill.isBuiltin,
    slug: skill.slug,
    name: skill.name,
    track: skill.track,
    stage: skill.stage,
    version: skill.version,
    parentSkillId: skill.parentSkillId,
    changeNote: skill.changeNote,
    isDefault: skill.isDefault,
    description: skill.description,
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt,
  }
}

export function mapWorkflowTemplateRow(row: {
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
}): WorkflowTemplateDTO {
  return {
    id: row.id,
    userId: row.userId,
    isBuiltin: row.userId === null,
    slug: row.slug,
    name: row.name,
    track: row.track,
    description: row.description,
    stages: normalizeTemplateStages(row.stages, row.track),
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function parseLongVideoProgress(value: unknown): BatchStageState['longVideoProgress'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const rec = value as Record<string, unknown>
  if (rec.mode !== 'segmented') return undefined
  const phase = rec.currentPhase
  if (phase !== 'downloading' && phase !== 'slicing' && phase !== 'analyzing' && phase !== 'merging' && phase !== 'completed') {
    return undefined
  }
  const totalSegments = typeof rec.totalSegments === 'number' && Number.isFinite(rec.totalSegments) ? Math.max(1, Math.floor(rec.totalSegments)) : 1
  const completedSegments = typeof rec.completedSegments === 'number' && Number.isFinite(rec.completedSegments) ? Math.max(0, Math.floor(rec.completedSegments)) : 0
  const failedSegments = typeof rec.failedSegments === 'number' && Number.isFinite(rec.failedSegments) ? Math.max(0, Math.floor(rec.failedSegments)) : 0
  const durationSec = typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) ? Math.max(0, rec.durationSec) : 0
  return {
    mode: 'segmented',
    totalSegments,
    completedSegments,
    failedSegments,
    currentPhase: phase,
    durationSec,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
  }
}

export function mapBatchItemRow(row: {
  id: string
  batchRunId: string
  revision?: number | null
  executionKey?: string | null
  index: number
  title: string
  inputPayload: unknown
  currentStage: string
  status: string
  stageStates: unknown
  stageOutputs?: unknown
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
}): BatchItemDTO {
  const rawStates = asRecord(row.stageStates)
  const stageStates = {} as Record<WorkflowStage, BatchStageState>
  for (const stage of WORKFLOW_STAGES) {
    const entry = asRecord(rawStates[stage])
    const normalizedQcReport = normalizeWorkflowQcReport(entry.qcReport)
    stageStates[stage] = {
      status: (typeof entry.status === 'string' ? entry.status : 'pending') as BatchStageState['status'],
      ...(entry.executionEngine === 'legacy' || entry.executionEngine === 'system_prompt' || entry.executionEngine === 'package_agent'
        ? { executionEngine: entry.executionEngine } : {}),
      skillSlug: typeof entry.skillSlug === 'string' ? entry.skillSlug : '',
      skillId: typeof entry.skillId === 'string' ? entry.skillId : null,
      skillName: typeof entry.skillName === 'string' ? entry.skillName : null,
      skillVersion: typeof entry.skillVersion === 'number' && Number.isFinite(entry.skillVersion) ? entry.skillVersion : 1,
      ...(entry.qcStatus === 'passed' || entry.qcStatus === 'warning' || entry.qcStatus === 'failed' ? { qcStatus: entry.qcStatus } : {}),
      ...(normalizedQcReport ? { qcReport: normalizedQcReport } : {}),
      ...(typeof entry.attempt === 'number' && Number.isFinite(entry.attempt) ? { attempt: entry.attempt } : {}),
      ...(typeof entry.modelKey === 'string' ? { modelKey: entry.modelKey } : {}),
      startedAt: typeof entry.startedAt === 'string' ? entry.startedAt : null,
      finishedAt: typeof entry.finishedAt === 'string' ? entry.finishedAt : null,
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : null,
      error: typeof entry.error === 'string' ? entry.error : null,
      reviewNote: typeof entry.reviewNote === 'string' ? entry.reviewNote : null,
      ...(typeof entry.executionKey === 'string' && entry.executionKey ? { executionKey: entry.executionKey } : {}),
      taskIds: Array.isArray(entry.taskIds) ? entry.taskIds.filter((id): id is string => typeof id === 'string') : [],
      ...(Array.isArray(entry.historicalTaskIds)
        ? { historicalTaskIds: entry.historicalTaskIds.filter((id): id is string => typeof id === 'string') }
        : {}),
      stale: entry.stale === true,
      staleReason: typeof entry.staleReason === 'string' ? entry.staleReason : null,
      trialPending: entry.trialPending === true,
      ...(parseStageUsage(entry.usage) ? { usage: parseStageUsage(entry.usage) } : {}),
      ...(isFiniteNumber(entry.costCny) ? { costCny: entry.costCny } : {}),
      ...(isFiniteNumber(entry.costCnyTotal) ? { costCnyTotal: entry.costCnyTotal } : {}),
      ...(stage === 'storyboard' && typeof entry.storyboardProgressAt === 'string' ? { storyboardProgressAt:entry.storyboardProgressAt } : {}),
      ...(parseLongVideoProgress(entry.longVideoProgress) ? { longVideoProgress: parseLongVideoProgress(entry.longVideoProgress) } : {}),
    }
  }

  const stageOutputs = {...asRecord(row.stageOutputs)} as BatchItemStageOutputs
  if (stageOutputs.video_gen) stageOutputs.video_gen = currentVideoCounts(stageOutputs)
  const currentStage: WorkflowStage = isWorkflowStage(row.currentStage)
    ? row.currentStage
    : 'script_analysis'

  return {
    id: row.id,
    batchRunId: row.batchRunId,
    revision: typeof row.revision === 'number' && Number.isFinite(row.revision) ? row.revision : 0,
    executionKey: typeof row.executionKey === 'string' ? row.executionKey : null,
    index: row.index,
    title: row.title,
    inputPayload: normalizeBatchItemInputPayload(asRecord(row.inputPayload) as Partial<BatchItemInputPayload>),
    currentStage,
    status: row.status as BatchItemStatus,
    stageStates,
    stageOutputs,
    errorMessage: row.errorMessage,
    hasPendingAsyncTasks: hasItemPendingAsyncTasks({ stageOutputs, stageStates }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A lightweight item shape for `GET /runs` (list view) that deliberately omits stageOutputs
 * (heavy per-asset/take payloads). Detects pending async work from stageStates.taskIds + status
 * since the heavy column is not loaded.
 */
export interface BatchItemSummaryDTO extends Omit<BatchItemDTO, 'stageOutputs' | 'hasPendingAsyncTasks'> {
  stageOutputs: Record<string, never>
  hasPendingAsyncTasks: boolean
  summary: true
}

export function toBatchItemSummary(detail: BatchItemDTO): BatchItemSummaryDTO {
  const hasPendingAsync = WORKFLOW_STAGES.some((stage) => {
    const stg = detail.stageStates[stage]
    if (!stg) return false
    if (stg.status === 'running' && (stg.taskIds?.length ?? 0) > 0) return true
    return false
  })
  return {
    id: detail.id,
    batchRunId: detail.batchRunId,
    revision: detail.revision,
    executionKey: detail.executionKey,
    index: detail.index,
    title: detail.title,
    inputPayload: detail.inputPayload,
    currentStage: detail.currentStage,
    status: detail.status,
    stageStates: detail.stageStates,
    stageOutputs: {},
    errorMessage: detail.errorMessage,
    hasPendingAsyncTasks: hasPendingAsync,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    summary: true,
  }
}

export function mapBatchRunRow(row: {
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
  items?: Array<Parameters<typeof mapBatchItemRow>[0]>
}, options?: { summaryItems?: boolean }): BatchRunDTO {
  const snapshotObj = asRecord(row.templateSnapshot)
  const fallbackTemplate =
    BUILTIN_WORKFLOW_TEMPLATES.find((t) => t.track === row.track)
    || BUILTIN_WORKFLOW_TEMPLATES[0]
  const modelConfig = normalizeWorkflowModelConfig(asRecord(snapshotObj.modelConfig))
  const stageParams = normalizeStageParamsMap(snapshotObj.stageParams)

  const templateSnapshot: WorkflowTemplateSnapshot = {
    id: cleanText(snapshotObj.id) || row.templateId,
    userId: typeof snapshotObj.userId === 'string' ? snapshotObj.userId : null,
    isBuiltin: snapshotObj.isBuiltin === true || snapshotObj.userId == null,
    slug: cleanText(snapshotObj.slug) || fallbackTemplate.slug,
    name: cleanText(snapshotObj.name) || fallbackTemplate.name,
    track: cleanText(snapshotObj.track) || row.track,
    description: typeof snapshotObj.description === 'string' ? snapshotObj.description : null,
    stages: normalizeTemplateStages(snapshotObj.stages, row.track),
    isDefault: snapshotObj.isDefault === true,
    createdAt: typeof snapshotObj.createdAt === 'string' ? snapshotObj.createdAt : row.createdAt.toISOString(),
    updatedAt: typeof snapshotObj.updatedAt === 'string' ? snapshotObj.updatedAt : row.updatedAt.toISOString(),
    modelConfig,
    stageParams,
  }

  const fullMappedItems = row.items ? row.items.map(mapBatchItemRow) : undefined
  const mappedItems = fullMappedItems
    ? (options?.summaryItems ? fullMappedItems.map(toBatchItemSummary) : fullMappedItems)
    : undefined
  const modelDisplayNames = resolveBatchRunModelDisplayNames(
    { modelConfig, items: fullMappedItems },
    { runWorkspaceOwnerId: row.userId, runCreatedById: row.createdById },
  )

  return {
    id: row.id,
    userId: row.userId,
    createdById: row.createdById,
    workId: row.workId,
    projectId: row.projectId,
    templateId: row.templateId,
    templateSnapshot,
    modelConfig,
    ...(Object.keys(modelDisplayNames).length > 0 ? { modelDisplayNames } : {}),
    title: row.title,
    track: row.track,
    runMode: row.runMode === 'auto' ? 'auto' : 'gated',
    status: row.status as BatchRunStatus,
    totalItems: row.totalItems,
    completedItems: row.completedItems,
    failedItems: row.failedItems,
    hasPendingAsyncTasks: hasBatchRunPendingAsyncTasks(
      options?.summaryItems ? mappedItems : fullMappedItems,
    ),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(mappedItems ? { items: mappedItems } : {}),
  }
}

// ============================================================
// Pure Skill Resolution Precedence Helper (exported for tests)
// ============================================================

export function isCaoshuangSkillPublisher(
  user: {
    name?: string | null
    role?: string | null
    id?: string | null
    actorId?: string | null
    workspaceOwnerId?: string | null
  } | null | undefined,
): boolean {
  if (!user) return false
  const role = typeof user.role === 'string' ? user.role.trim().toLowerCase() : ''
  if (role !== 'admin') return false
  const actorId = (user.actorId || user.id || '').trim()
  const ownerId = (user.workspaceOwnerId || '').trim()
  if (ownerId && actorId && ownerId !== actorId) return false
  return typeof user.name === 'string' && user.name.trim().toLowerCase() === 'caoshuang'
}

/**
 * Verifies the live DB user matches the exclusive caoshuang admin workspace owner.
 */
export async function requireCaoshuangSkillPublisher(actorId: string): Promise<{ publisherName: string }> {
  const dbUser = await prisma.user.findUnique({
    where: { id: actorId },
    select: { id: true, name: true, role: true, workspaceOwnerId: true },
  })
  if (!dbUser || !isCaoshuangSkillPublisher({
    id: dbUser.id,
    actorId,
    workspaceOwnerId: dbUser.workspaceOwnerId,
    name: dbUser.name,
    role: dbUser.role,
  })) {
    throw new ApiError('FORBIDDEN', {
      message: '仅 caoshuang 主账号可将 S1–S4 Skill 同步发布到全平台。',
    })
  }
  return { publisherName: dbUser.name || 'caoshuang' }
}

/**
 * Merges DB-persisted platform default skills (`userId: null`) on top of static `BUILTIN_WORKFLOW_SKILLS`.
 * Preserves canonical `builtin-skill:<slug>` IDs so every existing BatchRun across all workspaces
 * immediately resolves to the latest promoted platform default prompt without redeployment.
 */
export function mergeBuiltinWithPlatformOverrides(
  dbPlatformSkills: readonly WorkflowSkillDTO[],
  staticBuiltins: readonly WorkflowSkillDTO[] = BUILTIN_WORKFLOW_SKILLS,
): WorkflowSkillDTO[] {
  const latestDbBySlug = new Map<string, WorkflowSkillDTO>()
  for (const skill of dbPlatformSkills) {
    if (!skill.isBuiltin) continue
    const existing = latestDbBySlug.get(skill.slug)
    if (
      !existing
      || skill.version > existing.version
      || (skill.version === existing.version && skill.updatedAt > existing.updatedAt)
    ) {
      latestDbBySlug.set(skill.slug, skill)
    }
  }

  // If any promoted DB platform skill in (track, stage) is marked isDefault,
  // untouched static skills in the same (track, stage) must yield their default flag.
  const dbDefaultTrackStages = new Set<string>()
  for (const skill of latestDbBySlug.values()) {
    if (!skill.isDefault) continue
    dbDefaultTrackStages.add(`${skill.track}::${skill.stage}`)
    if (UNIFIED_CROSS_TRACK_STAGES.includes(skill.stage)) {
      dbDefaultTrackStages.add(`*::${skill.stage}`)
    }
  }

  const matchedSlugs = new Set<string>()
  const merged = staticBuiltins.map((staticSkill) => {
    const override = latestDbBySlug.get(staticSkill.slug)
    if (!override) {
      const hasOtherDbDefault =
        dbDefaultTrackStages.has(`${staticSkill.track}::${staticSkill.stage}`)
        || dbDefaultTrackStages.has(`*::${staticSkill.stage}`)
      return hasOtherDbDefault ? { ...staticSkill, isDefault: false } : staticSkill
    }
    matchedSlugs.add(staticSkill.slug)
    return {
      ...staticSkill,
      name: override.name,
      description: override.description,
      systemPrompt: override.systemPrompt,
      fewShotExamples: override.fewShotExamples,
      outputSchema: override.outputSchema,
      modelPreferences: override.modelPreferences,
      qcRules: override.qcRules,
      ...(override.packageOrigin === 'stored' ? { packageOrigin: override.packageOrigin, persistedPackage: override.persistedPackage } : {}),
      skillPackage: override.skillPackage || (
        override.systemPrompt.trim() !== staticSkill.systemPrompt.trim()
          ? resolveSkillPackage(override)
          : staticSkill.skillPackage
      ),
      changeNote: override.changeNote,
      version: Math.max(override.version, staticSkill.version),
      isDefault: override.isDefault,
      createdAt: override.createdAt,
      updatedAt: override.updatedAt,
    }
  })

  for (const [slug, extra] of latestDbBySlug.entries()) {
    if (!matchedSlugs.has(slug)) {
      merged.push({
        ...extra,
        id: `${BUILTIN_SKILL_ID_PREFIX}${extra.slug}`,
      })
    }
  }

  return merged
}

/**
 * Resolves the active Skill with strict precedence:
 * 1. Explicit `skillId` (workspace custom or built-in)
 * 2. Explicit `skillSlug` -> workspace custom skill (highest version) beats built-in
 * 3. Default skill for `(track, stage)` -> workspace custom default beats built-in default
 * 4. Any workspace or built-in skill for `stage` (so shared S5 skills work across all tracks!)
 */
export function selectResolvedWorkflowSkill(params: {
  workspaceSkills: readonly WorkflowSkillDTO[]
  builtinSkills?: readonly WorkflowSkillDTO[]
  skillId?: string | null
  skillSlug?: string | null
  track?: string
  stage: WorkflowStage
}): WorkflowSkillDTO | null {
  const builtins = params.builtinSkills || BUILTIN_WORKFLOW_SKILLS
  const track = params.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE

  if (params.skillId) {
    const wsMatch = params.workspaceSkills.find((s) => s.id === params.skillId && s.stage === params.stage)
    if (wsMatch) return wsMatch
    const biMatch = builtins.find((s) => s.id === params.skillId && s.stage === params.stage)
      || (!params.builtinSkills ? getBuiltinWorkflowSkillById(params.skillId) : null)
    if (biMatch && biMatch.stage === params.stage) {
      // If the workspace has a renamed/customized override under the same slug, prefer the latest override.
      const wsOverride = params.workspaceSkills
        .filter((s) => s.slug === biMatch.slug && s.stage === params.stage)
        .sort((a, b) => b.version - a.version)
      if (wsOverride[0]) return wsOverride[0]
      return biMatch
    }
  }

  if (params.skillSlug) {
    const canonicalSlug = canonicalBuiltinSkillSlug(params.skillSlug)
    const wsBySlug = params.workspaceSkills
      .filter((s) => (s.slug === params.skillSlug || s.slug === canonicalSlug) && s.stage === params.stage)
      .sort((a, b) => b.version - a.version)
    if (wsBySlug[0]) return wsBySlug[0]
    const biBySlug = builtins.find((s) => (s.slug === params.skillSlug || s.slug === canonicalSlug) && s.stage === params.stage)
      || (!params.builtinSkills ? getBuiltinWorkflowSkillBySlug(params.skillSlug, params.stage) : null)
    if (biBySlug) return biBySlug
  }

  const isCrossTrackStage = UNIFIED_CROSS_TRACK_STAGES.includes(params.stage)

  const wsTrackDefault = params.workspaceSkills
    .filter((s) => s.track === track && s.stage === params.stage && s.isDefault)
    .sort((a, b) => b.version - a.version)
  if (wsTrackDefault[0]) return wsTrackDefault[0]

  if (isCrossTrackStage) {
    const wsCrossDefault = params.workspaceSkills
      .filter((s) => s.stage === params.stage && s.isDefault)
      .sort((a, b) => b.version - a.version)
    if (wsCrossDefault[0]) return wsCrossDefault[0]
  }

  const biTrackDefault = builtins.find(
    (s) => s.stage === params.stage && s.isDefault && s.track === track,
  )
  if (biTrackDefault) return biTrackDefault

  if (isCrossTrackStage) {
    const biCrossDefault = builtins.find(
      (s) => s.stage === params.stage && s.isDefault,
    )
    if (biCrossDefault) return biCrossDefault
  }

  const wsTrackAny = params.workspaceSkills
    .filter((s) => s.track === track && s.stage === params.stage)
    .sort((a, b) => b.version - a.version)
  if (wsTrackAny[0]) return wsTrackAny[0]

  const biTrackAny = builtins.find((s) => s.track === track && s.stage === params.stage)
  if (biTrackAny) return biTrackAny

  const wsAny = params.workspaceSkills
    .filter((s) => s.stage === params.stage)
    .sort((a, b) => b.version - a.version)
  if (wsAny[0]) return wsAny[0]

  return builtins.find((s) => s.stage === params.stage) || null
}

// ============================================================
// Skills CRUD & Immutable Versioning
// ============================================================

export async function listWorkflowSkills(params: {
  workspaceOwnerId: string
  track?: string
  stage?: WorkflowStage
  includeAllVersions?: boolean
}): Promise<WorkflowSkillDTO[]> {
  if (params.stage && !stageUsesWorkflowSkill(params.stage)) {
    return []
  }

  const dbRows = await prisma.workflowSkill.findMany({
    where: {
      AND: [
        { OR: [{ userId: null }, { userId: params.workspaceOwnerId }] },
        ...(params.track
          ? [{ OR: [{ track: params.track }, { stage: { in: [...UNIFIED_CROSS_TRACK_STAGES] } }] }]
          : []),
        ...(params.stage ? [{ stage: params.stage }] : []),
      ],
    },
    orderBy: [{ stage: 'asc' }, { version: 'desc' }, { updatedAt: 'desc' }],
  })

  const dbSkills = dbRows
    .filter((row) => isWorkflowStage(row.stage) && stageUsesWorkflowSkill(row.stage))
    .map(mapWorkflowSkillRow)

  const builtins = getBuiltinWorkflowSkills({ track: params.track, stage: params.stage })

  let customSkills = dbSkills.filter((s) => !s.isBuiltin)
  if (!params.includeAllVersions) {
    // Keep only the latest immutable version per custom slug in the main picker
    const latestBySlug = new Map<string, WorkflowSkillDTO>()
    for (const skill of customSkills) {
      const existing = latestBySlug.get(skill.slug)
      if (!existing || skill.version > existing.version) {
        latestBySlug.set(skill.slug, skill)
      }
    }
    customSkills = Array.from(latestBySlug.values())
  }

  const dbBuiltinSkills = await hydrateWorkflowSkillsWithPackages(dbSkills.filter((s) => s.isBuiltin))
  const overriddenSlugs = new Set(customSkills.map((s) => s.slug))
  const customDefaultTrackStages = new Set(
    customSkills
      .filter((s) => s.isDefault)
      .map((s) => `${s.track}::${s.stage}`),
  )

  const effectiveBuiltins = mergeBuiltinWithPlatformOverrides(dbBuiltinSkills, builtins)
  const visibleBuiltins = effectiveBuiltins
    .filter((s) => params.includeAllVersions || !overriddenSlugs.has(s.slug))
    .map((s) => (
      !params.includeAllVersions && s.isDefault && customDefaultTrackStages.has(`${s.track}::${s.stage}`)
        ? { ...s, isDefault: false }
        : s
    ))

  const merged = [...customSkills, ...visibleBuiltins]

  const stageOrder = new Map(WORKFLOW_STAGES.map((stage, idx) => [stage, idx]))
  const sorted = merged.sort((a, b) => {
    const stageDiff = (stageOrder.get(a.stage) ?? 99) - (stageOrder.get(b.stage) ?? 99)
    if (stageDiff !== 0) return stageDiff
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
    return b.version - a.version
  })
  return await hydrateWorkflowSkillsWithPackages(sorted)
}

/**
 * Lists all immutable versions of a Skill `slug` in this workspace (newest first),
 * including the built-in v1 ancestor when `slug` originated from a built-in Skill.
 */
export async function listSkillVersions(params: {
  workspaceOwnerId: string
  slug: string
}): Promise<WorkflowSkillDTO[]> {
  const slug = cleanText(params.slug, 128)
  if (!slug) return []

  const dbRows = await prisma.workflowSkill.findMany({
    where: {
      slug,
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
    },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  })

  const versions = dbRows
    .filter((row) => isWorkflowStage(row.stage))
    .map(mapWorkflowSkillRow)

  const builtin = getBuiltinWorkflowSkillBySlug(slug)
  if (builtin && !versions.some((v) => v.id === builtin.id)) {
    versions.push(builtin)
  }

  return await hydrateWorkflowSkillsWithPackages(versions.sort((a, b) => b.version - a.version))
}

export async function getWorkflowSkillById(params: {
  workspaceOwnerId: string
  skillId: string
}): Promise<WorkflowSkillDTO | null> {
  if (isBuiltinSkillId(params.skillId)) {
    const rawSlug = params.skillId.slice(BUILTIN_SKILL_ID_PREFIX.length).trim()
    const isDirectStatic = BUILTIN_WORKFLOW_SKILLS.some((b) => b.id === params.skillId)
    const staticBuiltin = isDirectStatic ? getBuiltinWorkflowSkillById(params.skillId) : null
    if (!isDirectStatic && rawSlug && typeof prisma.workflowSkill?.findMany === 'function') {
      const directDbRows = await prisma.workflowSkill.findMany({
        where: { userId: null, slug: rawSlug },
        orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
        take: 1,
      })
      const directMapped = Array.isArray(directDbRows)
        ? directDbRows.filter((r) => isWorkflowStage(r.stage)).map(mapWorkflowSkillRow)
        : []
      if (directMapped.length > 0) {
        const hydrated = await hydrateWorkflowSkillsWithPackages(directMapped)
        return mergeBuiltinWithPlatformOverrides(hydrated, [])[0] || hydrated[0] || null
      }
    }
    const resolvedStatic = staticBuiltin || getBuiltinWorkflowSkillById(params.skillId)
    const lookupSlug = resolvedStatic?.slug || rawSlug
    if (!lookupSlug) return null
    if (typeof prisma.workflowSkill?.findMany === 'function') {
      const dbOverrides = await prisma.workflowSkill.findMany({
        where: {
          userId: null,
          slug: lookupSlug,
          ...(resolvedStatic ? { stage: resolvedStatic.stage } : {}),
        },
        orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
        take: 1,
      })
      const mapped = Array.isArray(dbOverrides)
        ? dbOverrides.filter((r) => isWorkflowStage(r.stage)).map(mapWorkflowSkillRow)
        : []
      if (mapped.length > 0) {
        const hydrated = await hydrateWorkflowSkillsWithPackages(mapped)
        return mergeBuiltinWithPlatformOverrides(hydrated, resolvedStatic ? [resolvedStatic] : [])[0]
          || resolvedStatic
          || null
      }
    }
    return await hydrateWorkflowSkillWithPackage(resolvedStatic || null)
  }
  const row = await prisma.workflowSkill.findFirst({
    where: {
      id: params.skillId,
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
    },
  })
  if (row && isWorkflowStage(row.stage)) {
    return await hydrateWorkflowSkillWithPackage(mapWorkflowSkillRow(row))
  }
  return await hydrateWorkflowSkillWithPackage(getBuiltinWorkflowSkillById(params.skillId) || getBuiltinWorkflowSkillBySlug(params.skillId))
}

export async function resolveWorkflowSkill(params: {
  workspaceOwnerId: string
  skillId?: string | null
  skillSlug?: string | null
  track?: string
  stage: WorkflowStage
}): Promise<WorkflowSkillDTO> {
  const track = params.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
  const rows = await prisma.workflowSkill.findMany({
    where: {
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
      stage: params.stage,
    },
    orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
  })
  const mappedRows = Array.isArray(rows)
    ? rows.filter((row) => isWorkflowStage(row.stage)).map(mapWorkflowSkillRow)
    : []
  const workspaceSkills = mappedRows.filter((s) => !s.isBuiltin)
  const dbPlatformSkills = mappedRows.filter((s) => s.isBuiltin)

  // Preserve exact resolution when a caller explicitly passes a real DB UUID for a platform
  // (`userId: null`) skill row (e.g. template stage bindings, SkillRefinementDock trial, or pinned
  // version overrides), before `mergeBuiltinWithPlatformOverrides` canonicalizes IDs to `builtin-skill:*`.
  const dbPlatformById = params.skillId && !isBuiltinSkillId(params.skillId)
    ? dbPlatformSkills.find((s) => s.id === params.skillId && s.stage === params.stage)
    : undefined
  if (dbPlatformById) {
    return (await hydrateWorkflowSkillWithPackage(dbPlatformById)) || dbPlatformById
  }

  const hydratedPlatform = await hydrateWorkflowSkillsWithPackages(dbPlatformSkills)
  const hydratedWorkspace = await hydrateWorkflowSkillsWithPackages(workspaceSkills)

  const effectiveBuiltins = mergeBuiltinWithPlatformOverrides(
    hydratedPlatform,
    getBuiltinWorkflowSkills({ stage: params.stage }),
  )

  const resolved = selectResolvedWorkflowSkill({
    workspaceSkills: hydratedWorkspace,
    builtinSkills: effectiveBuiltins,
    skillId: params.skillId,
    skillSlug: params.skillSlug,
    track,
    stage: params.stage,
  })
  if (!resolved) {
    throw new ApiError('NOT_FOUND', { message: `未找到阶段 ${params.stage} 可用的 Skill 配置。` })
  }
  return (await hydrateWorkflowSkillWithPackage(resolved)) || resolved
}

export interface PromotedPlatformSkillStageResult {
  stage: WorkflowStage
  status: 'updated' | 'unchanged'
  slug: string
  name: string
  version: number
  isDefault?: boolean
  sourceSkillId: string
  sourceSkillName: string
  sourceSkillVersion: number
}

function isSameSkillSpec(a: WorkflowSkillDTO, b: WorkflowSkillDTO): boolean {
  const pkgMatch = (a.skillPackage || b.skillPackage)
    ? stableSkillContentJson(normalizeSkillPackageFilesForCompare(resolveSkillPackage(a).files))
      === stableSkillContentJson(normalizeSkillPackageFilesForCompare(resolveSkillPackage(b).files))
    : true
  return (
    a.name === b.name
    && (a.description || '') === (b.description || '')
    && a.systemPrompt === b.systemPrompt
    && pkgMatch
    && stableSkillContentJson(normalizeFewShotExamples(a.fewShotExamples))
      === stableSkillContentJson(normalizeFewShotExamples(b.fewShotExamples))
    && stableSkillContentJson(a.outputSchema ?? null) === stableSkillContentJson(b.outputSchema ?? null)
    && stableSkillContentJson(a.modelPreferences ?? null) === stableSkillContentJson(b.modelPreferences ?? null)
    && stableSkillContentJson(a.qcRules ?? null) === stableSkillContentJson(b.qcRules ?? null)
  )
}

function resolveCaoshuangTargetDefaults(
  stageSkills: readonly WorkflowSkillDTO[],
  defaultBuiltinSlug: string,
): Set<string> {
  const defaultSlugs = new Set<string>()
  const byTrack = new Map<string, WorkflowSkillDTO[]>()
  for (const skill of stageSkills) {
    const bucket = byTrack.get(skill.track) || []
    bucket.push(skill)
    byTrack.set(skill.track, bucket)
  }
  for (const group of byTrack.values()) {
    const explicitDefaults = group
      .filter((s) => s.isDefault)
      .sort((a, b) => b.version - a.version || b.updatedAt.localeCompare(a.updatedAt))
    if (explicitDefaults[0]) {
      defaultSlugs.add(`${group[0]!.track}::${explicitDefaults[0].slug}`)
      continue
    }
    const baseOverride = group.find((s) => s.slug === defaultBuiltinSlug)
    if (baseOverride) {
      defaultSlugs.add(`${group[0]!.track}::${baseOverride.slug}`)
    }
  }
  return defaultSlugs
}

/**
 * Exclusive caoshuang publisher operation:
 * Atomically promotes ALL S1–S4 workspace Skills owned by caoshuang (`latest` per slug + stage)
 * and her per-stage default selections into DB-persisted platform Skills (`userId: null`),
 * regardless of which BatchRun or active view triggered the sync.
 */
export async function promoteCaoshuangSkillsToPlatformDefaults(params: {
  workspaceOwnerId: string
  publisherName: string
  runTitle?: string
}): Promise<{
  updatedCount: number
  unchangedCount: number
  totalCount: number
  skills: PromotedPlatformSkillStageResult[]
  stages: PromotedPlatformSkillStageResult[]
}> {
  const allRows = await prisma.workflowSkill.findMany({
    where: {
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
    },
    orderBy: [{ stage: 'asc' }, { version: 'desc' }, { updatedAt: 'desc' }],
  })

  const mappedRows = await hydrateWorkflowSkillsWithPackages(
    (Array.isArray(allRows) ? allRows : [])
      .filter((row) => isWorkflowStage(row.stage) && stageUsesWorkflowSkill(row.stage))
      .map(mapWorkflowSkillRow),
  )

  const latestPlatformByKey = new Map<string, WorkflowSkillDTO>()
  const latestCustomByKey = new Map<string, WorkflowSkillDTO>()

  for (const skill of mappedRows) {
    const key = `${skill.stage}::${skill.slug}`
    const targetMap = skill.isBuiltin ? latestPlatformByKey : latestCustomByKey
    const existing = targetMap.get(key)
    if (
      !existing
      || skill.version > existing.version
      || (skill.version === existing.version && skill.updatedAt > existing.updatedAt)
    ) {
      targetMap.set(key, skill)
    }
  }

  const allSkillsResults: PromotedPlatformSkillStageResult[] = []
  const stageSummaries: PromotedPlatformSkillStageResult[] = []

  for (const stage of WORKFLOW_SKILL_STAGES) {
    const platformBase =
      BUILTIN_WORKFLOW_SKILLS.find((entry) => entry.stage === stage && entry.isDefault)
      || BUILTIN_WORKFLOW_SKILLS.find((entry) => entry.stage === stage)
    if (!platformBase) {
      throw new ApiError('INTERNAL_ERROR', { message: `未找到阶段 ${stage} 的平台默认 Skill 基线。` })
    }

    const stageCustomSkills = Array.from(latestCustomByKey.values())
      .filter((s) => s.stage === stage)

    if (stageCustomSkills.length === 0) {
      const stagePlatformRows = Array.from(latestPlatformByKey.values()).filter((s) => s.stage === stage)
      const effectiveBuiltins = mergeBuiltinWithPlatformOverrides(
        stagePlatformRows,
        BUILTIN_WORKFLOW_SKILLS.filter((entry) => entry.stage === stage),
      )
      const currentDefault =
        effectiveBuiltins.find((s) => s.isDefault)
        || effectiveBuiltins.find((s) => s.slug === platformBase.slug)
        || platformBase

      const unchangedEntry: PromotedPlatformSkillStageResult = {
        stage,
        status: 'unchanged',
        slug: currentDefault.slug,
        name: currentDefault.name,
        version: currentDefault.version,
        isDefault: Boolean(currentDefault.isDefault),
        sourceSkillId: currentDefault.id,
        sourceSkillName: currentDefault.name,
        sourceSkillVersion: currentDefault.version,
      }
      allSkillsResults.push(unchangedEntry)
      stageSummaries.push(unchangedEntry)
      continue
    }

    const targetDefaultKeys = resolveCaoshuangTargetDefaults(stageCustomSkills, platformBase.slug)
    // Sync non-default skills first so the default skill sets final isDefault cleanly last.
    const orderedCustomSkills = [...stageCustomSkills].sort((a, b) => {
      const aDefault = targetDefaultKeys.has(`${a.track}::${a.slug}`) ? 1 : 0
      const bDefault = targetDefaultKeys.has(`${b.track}::${b.slug}`) ? 1 : 0
      if (aDefault !== bDefault) return aDefault - bDefault
      return a.slug.localeCompare(b.slug)
    })

    const stageResults: PromotedPlatformSkillStageResult[] = []
    for (const sourceSkill of orderedCustomSkills) {
      const targetIsDefault = targetDefaultKeys.has(`${sourceSkill.track}::${sourceSkill.slug}`)
      const staticBase =
        BUILTIN_WORKFLOW_SKILLS.find((entry) => entry.stage === stage && entry.slug === sourceSkill.slug)
        || null
      const latestPlatformRow = latestPlatformByKey.get(`${stage}::${sourceSkill.slug}`) || null
      const currentEffective = latestPlatformRow
        ? (staticBase
            ? (mergeBuiltinWithPlatformOverrides([latestPlatformRow], [staticBase])[0] || latestPlatformRow)
            : latestPlatformRow)
        : staticBase

      const otherDefaultPlatformSlugs = Array.from(latestPlatformByKey.values())
        .filter(
          (row) =>
            row.stage === stage
            && row.track === sourceSkill.track
            && row.slug !== sourceSkill.slug
            && row.isDefault,
        )
        .map((row) => row.slug)

      const isAlreadySynced =
        currentEffective !== null
        && isSameSkillSpec(currentEffective, sourceSkill)
        && Boolean(currentEffective.isDefault) === targetIsDefault
        && (!targetIsDefault || otherDefaultPlatformSlugs.length === 0)

      if (isAlreadySynced) {
        const entry: PromotedPlatformSkillStageResult = {
          stage,
          status: 'unchanged',
          slug: sourceSkill.slug,
          name: currentEffective.name,
          version: currentEffective.version,
          isDefault: targetIsDefault,
          sourceSkillId: sourceSkill.id,
          sourceSkillName: sourceSkill.name,
          sourceSkillVersion: sourceSkill.version,
        }
        stageResults.push(entry)
        allSkillsResults.push(entry)
        continue
      }

      const nextVersion = latestPlatformRow || staticBase
        ? Math.max(staticBase?.version ?? 0, latestPlatformRow?.version ?? 0) + 1
        : Math.max(1, sourceSkill.version)
      const originLabel = params.runTitle ? `从工作流「${params.runTitle}」` : '从个人 Skill 库'
      const changeNote = `由 ${params.publisherName} ${originLabel}全量同步到平台 Skill（来源：${sourceSkill.name} v${sourceSkill.version}${targetIsDefault ? '，设为默认' : ''}）`

      const createdRow = await prisma.$transaction(async (tx) => {
        await tx.workflowSkill.updateMany({
          where: { userId: null, slug: sourceSkill.slug, stage, isDefault: true },
          data: { isDefault: false },
        })
        if (targetIsDefault) {
          for (const otherSlug of otherDefaultPlatformSlugs) {
            await tx.workflowSkill.updateMany({
              where: { userId: null, slug: otherSlug, stage, isDefault: true },
              data: { isDefault: false },
            })
          }
        }
        const createdPlatform = await tx.workflowSkill.create({
          data: {
            userId: null,
            slug: sourceSkill.slug,
            name: sourceSkill.name,
            track: sourceSkill.track || platformBase.track,
            stage,
            version: nextVersion,
            parentSkillId: latestPlatformRow?.id || staticBase?.id || sourceSkill.id,
            changeNote,
            isDefault: targetIsDefault,
            description: sourceSkill.description || null,
            systemPrompt: sourceSkill.systemPrompt,
            fewShotExamples: toJsonInput(sourceSkill.fewShotExamples),
            outputSchema: sourceSkill.outputSchema ? toJsonInput(sourceSkill.outputSchema) : undefined,
            modelPreferences: sourceSkill.modelPreferences ? toJsonInput(sourceSkill.modelPreferences) : undefined,
            qcRules: sourceSkill.qcRules ? toJsonInput(sourceSkill.qcRules) : undefined,
          },
        })
        if (sourceSkill.skillPackage) {
          await savePersistedSkillPackage(tx, createdPlatform.id, resolveSkillPackage(sourceSkill))
        }
        return createdPlatform
      })

      latestPlatformByKey.set(`${stage}::${sourceSkill.slug}`, {
        ...mapWorkflowSkillRow(createdRow),
        ...(sourceSkill.skillPackage ? { skillPackage: resolveSkillPackage(sourceSkill) } : {}),
      })
      if (targetIsDefault) {
        for (const otherSlug of otherDefaultPlatformSlugs) {
          const prev = latestPlatformByKey.get(`${stage}::${otherSlug}`)
          if (prev) latestPlatformByKey.set(`${stage}::${otherSlug}`, { ...prev, isDefault: false })
        }
      }

      const updatedEntry: PromotedPlatformSkillStageResult = {
        stage,
        status: 'updated',
        slug: sourceSkill.slug,
        name: sourceSkill.name,
        version: nextVersion,
        isDefault: targetIsDefault,
        sourceSkillId: sourceSkill.id,
        sourceSkillName: sourceSkill.name,
        sourceSkillVersion: sourceSkill.version,
      }
      stageResults.push(updatedEntry)
      allSkillsResults.push(updatedEntry)
    }

    const summaryEntry =
      stageResults.find((r) => r.status === 'updated' && r.isDefault)
      || stageResults.find((r) => r.status === 'updated')
      || stageResults.find((r) => r.isDefault)
      || stageResults[0]!
    stageSummaries.push(summaryEntry)
  }

  const updatedCount = allSkillsResults.filter((r) => r.status === 'updated').length
  return {
    updatedCount,
    unchangedCount: allSkillsResults.length - updatedCount,
    totalCount: allSkillsResults.length,
    skills: allSkillsResults,
    stages: stageSummaries,
  }
}

/**
 * Legacy run-scoped entry point kept for open client tabs:
 * validates the referenced BatchRun belongs to caoshuang and triggers a full S1–S4 workspace sync.
 */
export async function promoteBatchRunSkillsToPlatformDefaults(params: {
  workspaceOwnerId: string
  runId: string
  publisherName: string
}): Promise<{
  runId: string
  runTitle: string
  updatedCount: number
  unchangedCount: number
  totalCount: number
  skills: PromotedPlatformSkillStageResult[]
  stages: PromotedPlatformSkillStageResult[]
}> {
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' }, take: 1 } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const run = mapBatchRunRow(runRow)
  const promoted = await promoteCaoshuangSkillsToPlatformDefaults({
    workspaceOwnerId: params.workspaceOwnerId,
    publisherName: params.publisherName,
    runTitle: run.title,
  })
  return {
    runId: run.id,
    runTitle: run.title,
    ...promoted,
  }
}

export async function createWorkflowSkill(params: {
  workspaceOwnerId: string
  input: CreateWorkflowSkillInput
}): Promise<WorkflowSkillDTO> {
  const cloneFromSkillId = cleanText(params.input.cloneFromSkillId, 191)
  const sourceSkill = cloneFromSkillId
    ? await getWorkflowSkillById({ workspaceOwnerId: params.workspaceOwnerId, skillId: cloneFromSkillId })
    : null
  if (cloneFromSkillId && !sourceSkill) {
    throw new ApiError('NOT_FOUND', { message: '要克隆的源 Skill 不存在或无权访问。' })
  }

  const stage = params.input.stage || sourceSkill?.stage
  if (!isWorkflowStage(stage)) {
    throw new ApiError('INVALID_PARAMS', { message: 'Skill 所属阶段无效，必须为 S1–S4 标准阶段之一。' })
  }
  if (!stageUsesWorkflowSkill(stage)) {
    throw new ApiError('INVALID_PARAMS', { message: '第 5 步（生成视频）已由 S4 分镜提示词与全局模型参数直接驱动，不再使用 Skill 配方。' })
  }
  const name = cleanText(params.input.name) || (sourceSkill ? `${sourceSkill.name}（自定义版）` : '')
  if (!name) {
    throw new ApiError('INVALID_PARAMS', { message: 'Skill 名称不能为空。' })
  }
  const rawSystemPrompt = typeof params.input.systemPrompt === 'string' && params.input.systemPrompt.trim()
    ? params.input.systemPrompt.trim()
    : (sourceSkill?.systemPrompt || '')

  const track = cleanText(params.input.track, 64) || sourceSkill?.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
  const rawCloneSlug = sourceSkill
    ? `${sourceSkill.slug.slice(0, 108)}-custom-${Date.now().toString(36).slice(-4)}-${Math.random().toString(36).slice(2, 5)}`
    : ''
  const slug = cleanText(params.input.slug, 128)
    || (sourceSkill ? rawCloneSlug.slice(0, 128) : toSlug(name, 'skill'))

  const normalizedPackage = params.input.skillPackage
    ? normalizeSkillPackage(params.input.skillPackage, {
        slug,
        name,
        track,
        stage,
        version: 1,
        description: params.input.description ?? sourceSkill?.description,
        systemPrompt: rawSystemPrompt,
      })
    : sourceSkill?.skillPackage
      ? normalizeSkillPackage(sourceSkill.skillPackage, {
          slug,
          name,
          track,
          stage,
          version: 1,
          description: params.input.description ?? sourceSkill.description,
          systemPrompt: rawSystemPrompt,
        })
      : null

  const systemPrompt = rawSystemPrompt || normalizedPackage?.instructions || ''
  if (!systemPrompt) {
    throw new ApiError('INVALID_PARAMS', { message: 'Skill 提示词（systemPrompt）或 SKILL.md 指令不能为空。' })
  }
  const syncedFromPackage = normalizedPackage ? trySyncStructuredAssetsFromPackage(normalizedPackage) : {}
  const resolvedFewShots = params.input.fewShotExamples !== undefined
    ? normalizeFewShotExamples(params.input.fewShotExamples)
    : (syncedFromPackage.fewShotExamples ?? sourceSkill?.fewShotExamples ?? [])
  const resolvedOutputSchema = params.input.outputSchema !== undefined
    ? params.input.outputSchema
    : (syncedFromPackage.outputSchema ?? sourceSkill?.outputSchema ?? undefined)
  const resolvedQcRules = params.input.qcRules !== undefined
    ? params.input.qcRules
    : (syncedFromPackage.qcRules ?? sourceSkill?.qcRules ?? undefined)

  const runCreate = async (tx: Prisma.TransactionClient | typeof prisma) => {
    const latestVersion = await tx.workflowSkill.findFirst({
      where: { userId: params.workspaceOwnerId, slug },
      orderBy: { version: 'desc' },
      select: { version: true },
    })
    const builtinBase = getBuiltinWorkflowSkillBySlug(slug, stage)
    const baseVersion = Math.max(latestVersion?.version || 0, builtinBase?.version || 0)
    const version = baseVersion + 1

    if (params.input.isDefault === true) {
      await tx.workflowSkill.updateMany({
        where: { userId: params.workspaceOwnerId, track, stage, isDefault: true },
        data: { isDefault: false },
      })
    }

    const row = await tx.workflowSkill.create({
      data: {
        userId: params.workspaceOwnerId,
        slug,
        name,
        track,
        stage,
        version,
        parentSkillId: cleanText(params.input.parentSkillId, 191) || sourceSkill?.id || null,
        changeNote: cleanText(params.input.changeNote, 2000) || (sourceSkill ? `克隆自 ${sourceSkill.name} v${sourceSkill.version}` : '初始创建'),
        isDefault: params.input.isDefault === true,
        description: params.input.description !== undefined
          ? (cleanText(params.input.description, 1000) || null)
          : (sourceSkill?.description ?? null),
        systemPrompt,
        fewShotExamples: toJsonInput(resolvedFewShots),
        outputSchema: resolvedOutputSchema ? toJsonInput(resolvedOutputSchema) : undefined,
        modelPreferences: params.input.modelPreferences !== undefined
          ? (params.input.modelPreferences ? toJsonInput(params.input.modelPreferences) : undefined)
          : (sourceSkill?.modelPreferences ? toJsonInput(sourceSkill.modelPreferences) : undefined),
        qcRules: resolvedQcRules ? toJsonInput(resolvedQcRules) : undefined,
      },
    })
    const finalPkg = normalizeSkillPackage(
      normalizedPackage,
      {
        slug,
        name,
        track,
        stage,
        version,
        description: row.description,
        systemPrompt,
        fewShotExamples: resolvedFewShots,
        outputSchema: resolvedOutputSchema ?? null,
        qcRules: resolvedQcRules ?? null,
      },
    )
    if (params.input.skillPackage || sourceSkill?.skillPackage) {
      await savePersistedSkillPackage(tx, row.id, finalPkg)
    }
    return { row, finalPkg }
  }

  const { row: created, finalPkg } = typeof prisma.$transaction === 'function'
    ? await prisma.$transaction((tx) => runCreate(tx))
    : await runCreate(prisma)

  const mapped = mapWorkflowSkillRow(created)
  return {
    ...mapped,
    skillPackage: finalPkg,
  }
}

/**
 * Publishes an immutable `version + 1` row under the same `slug` with `parentSkillId` and `changeNote`.
 * Supports publishing from EITHER a workspace custom Skill OR a built-in Skill (which forks into
 * workspace override version `v2` preserving built-in `v1` as its immutable parent!).
 *
 * Wrapped in a transaction so the (userId, slug, version) unique constraint is the authoritative
 * arbiter under concurrent publishes: P2002 → re-read latest version → retry once → surface conflict.
 */
export async function publishWorkflowSkillVersion(params: {
  workspaceOwnerId: string
  skillId: string
  input: PublishWorkflowSkillVersionInput
}): Promise<WorkflowSkillDTO> {
  const source = await getWorkflowSkillById({
    workspaceOwnerId: params.workspaceOwnerId,
    skillId: params.skillId,
  })
  if (!source) {
    throw new ApiError('NOT_FOUND', { message: '基础 Skill 不存在或无权发布新版本。' })
  }

  const nextName = params.input.name !== undefined ? cleanText(params.input.name) : source.name
  if (!nextName) {
    throw new ApiError('INVALID_PARAMS', { message: 'Skill 名称不能为空。' })
  }
  const rawNextPrompt = params.input.systemPrompt !== undefined
    ? params.input.systemPrompt.trim()
    : source.systemPrompt

  const basePkg = params.input.skillPackage
    ? normalizeSkillPackage(params.input.skillPackage, {
        slug: source.slug,
        name: nextName,
        track: source.track,
        stage: source.stage,
        description: params.input.description !== undefined ? params.input.description : source.description,
        systemPrompt: rawNextPrompt,
      })
    : source.skillPackage
      ? normalizeSkillPackage(source.skillPackage, {
          slug: source.slug,
          name: nextName,
          track: source.track,
          stage: source.stage,
          description: params.input.description !== undefined ? params.input.description : source.description,
          systemPrompt: rawNextPrompt,
        })
      : null

  const nextPrompt = params.input.systemPrompt !== undefined
    ? (rawNextPrompt || basePkg?.instructions || '')
    : (params.input.skillPackage && basePkg ? basePkg.instructions : rawNextPrompt)
  if (!nextPrompt) {
    throw new ApiError('INVALID_PARAMS', { message: 'Skill 提示词不能为空。' })
  }
  const syncedFromPkg = params.input.skillPackage && basePkg
    ? trySyncStructuredAssetsFromPackage(basePkg)
    : {}
  const nextFewShots = params.input.fewShotExamples !== undefined
    ? normalizeFewShotExamples(params.input.fewShotExamples)
    : (syncedFromPkg.fewShotExamples ?? source.fewShotExamples)
  const nextOutputSchema = params.input.outputSchema !== undefined
    ? params.input.outputSchema
    : (syncedFromPkg.outputSchema ?? source.outputSchema)
  const nextQcRules = params.input.qcRules !== undefined
    ? params.input.qcRules
    : (syncedFromPkg.qcRules ?? source.qcRules)

  const builtinBase = getBuiltinWorkflowSkillBySlug(source.slug, source.stage)
  const nextIsDefault = params.input.isDefault !== undefined ? params.input.isDefault : source.isDefault

  const attemptPublish = async () => prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const latestDbRow = await tx.workflowSkill.findFirst({
      where: { userId: params.workspaceOwnerId, slug: source.slug },
      orderBy: { version: 'desc' },
      select: { version: true },
    })
    const highestVersion = Math.max(latestDbRow?.version || 0, source.version, builtinBase?.version || 0)
    const nextVersion = highestVersion + 1

    if (nextIsDefault) {
      await tx.workflowSkill.updateMany({
        where: {
          userId: params.workspaceOwnerId,
          track: source.track,
          stage: source.stage,
          isDefault: true,
        },
        data: { isDefault: false },
      })
    }

    const created = await tx.workflowSkill.create({
      data: {
        userId: params.workspaceOwnerId,
        slug: source.slug,
        name: nextName,
        track: source.track,
        stage: source.stage,
        version: nextVersion,
        parentSkillId: source.id,
        changeNote: cleanText(params.input.changeNote, 2000) || `基于 v${source.version} 发布 v${nextVersion}`,
        isDefault: nextIsDefault,
        description: params.input.description !== undefined
          ? (cleanText(params.input.description, 1000) || null)
          : source.description,
        systemPrompt: nextPrompt,
        fewShotExamples: toJsonInput(nextFewShots),
        outputSchema: nextOutputSchema ? toJsonInput(nextOutputSchema) : undefined,
        modelPreferences: params.input.modelPreferences !== undefined
          ? (params.input.modelPreferences ? toJsonInput(params.input.modelPreferences) : undefined)
          : (source.modelPreferences ? toJsonInput(source.modelPreferences) : undefined),
        qcRules: nextQcRules ? toJsonInput(nextQcRules) : undefined,
      },
    })
    const finalPkg = normalizeSkillPackage(basePkg, {
      slug: source.slug,
      name: nextName,
      track: source.track,
      stage: source.stage,
      version: nextVersion,
      description: created.description,
      systemPrompt: nextPrompt,
      fewShotExamples: nextFewShots,
      outputSchema: nextOutputSchema ?? null,
      qcRules: nextQcRules ?? null,
    })
    if (params.input.skillPackage || source.skillPackage) {
      await savePersistedSkillPackage(tx, created.id, finalPkg)
    }
    return { created, finalPkg }
  })

  try {
    const { created, finalPkg } = await attemptPublish()
    return { ...mapWorkflowSkillRow(created), skillPackage: finalPkg }
  } catch (err) {
    if (isPrismaUniqueConflict(err)) {
      try {
        const { created: retry, finalPkg } = await attemptPublish()
        return { ...mapWorkflowSkillRow(retry), skillPackage: finalPkg }
      } catch (retryErr) {
        if (isPrismaUniqueConflict(retryErr)) {
          throw new ApiError('INVALID_PARAMS', {
            message: `Skill「${source.slug}」发布冲突：版本号已被并发占用，请稍后重试。`,
          })
        }
        throw retryErr
      }
    }
    throw err
  }
}

function isPrismaUniqueConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const code = (err as { code?: unknown }).code
  return code === 'P2002'
}

/** Fields whose content edits must always create a new immutable version. */
const SKILL_CONTENT_FIELDS: Array<keyof UpdateWorkflowSkillInput> = [
  'systemPrompt',
  'fewShotExamples',
  'qcRules',
  'modelPreferences',
  'outputSchema',
]

function stableSkillContentJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => stableSkillContentJson(entry ?? null)).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableSkillContentJson(entry ?? null)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function hasSkillContentChange(
  existing: {
    slug?: string
    name?: string
    stage?: string
    systemPrompt: string
    fewShotExamples: unknown
    outputSchema: unknown
    modelPreferences: unknown
    qcRules: unknown
    skillPackage?: WorkflowSkillDTO['skillPackage']
  },
  input: UpdateWorkflowSkillInput,
): boolean {
  if (input.systemPrompt !== undefined && input.systemPrompt.trim() !== existing.systemPrompt) return true
  if (input.skillPackage !== undefined) {
    const existingPkg = normalizeSkillPackageFilesForCompare(
      existing.skillPackage
        ? existing.skillPackage.files
        : resolveSkillPackage({
            slug: existing.slug || 'custom-skill',
            name: existing.name || 'custom-skill',
            track: 'short_drama_commerce',
            stage: isWorkflowStage(existing.stage) ? existing.stage : 'script_analysis',
            description: null,
            systemPrompt: existing.systemPrompt,
            fewShotExamples: normalizeFewShotExamples(existing.fewShotExamples),
            outputSchema: existing.outputSchema as Record<string, unknown> | null,
            qcRules: existing.qcRules as WorkflowSkillQcRules | null,
          }).files,
    )
    const incomingPkg = input.skillPackage
      ? normalizeSkillPackageFilesForCompare(
          normalizeSkillPackage(input.skillPackage, {
            slug: existing.slug || 'custom-skill',
            name: input.name || existing.name || 'custom-skill',
            stage: isWorkflowStage(existing.stage) ? existing.stage : 'script_analysis',
            systemPrompt: input.systemPrompt || existing.systemPrompt,
          }).files,
        )
      : null
    if (stableSkillContentJson(incomingPkg) !== stableSkillContentJson(existingPkg)) return true
  }
  if (input.fewShotExamples !== undefined) {
    const next = normalizeFewShotExamples(input.fewShotExamples)
    const prev = normalizeFewShotExamples(existing.fewShotExamples)
    if (stableSkillContentJson(next) !== stableSkillContentJson(prev)) return true
  }
  if (input.outputSchema !== undefined) {
    if (stableSkillContentJson(input.outputSchema ?? null) !== stableSkillContentJson(existing.outputSchema ?? null)) return true
  }
  if (input.modelPreferences !== undefined) {
    if (stableSkillContentJson(input.modelPreferences ?? null) !== stableSkillContentJson(existing.modelPreferences ?? null)) return true
  }
  if (input.qcRules !== undefined) {
    if (stableSkillContentJson(input.qcRules ?? null) !== stableSkillContentJson(existing.qcRules ?? null)) return true
  }
  return false
}

async function applyBuiltinSkillUpdate(params: {
  workspaceOwnerId: string
  builtin: WorkflowSkillDTO
  input: UpdateWorkflowSkillInput
  saveAsNewVersion?: boolean
}): Promise<WorkflowSkillDTO> {
  const { workspaceOwnerId, builtin, input, saveAsNewVersion } = params
  const contentChanged = hasSkillContentChange(builtin, input)
  if (saveAsNewVersion && contentChanged) {
    return await publishWorkflowSkillVersion({
      workspaceOwnerId,
      skillId: builtin.id,
      input,
    })
  }
  // Allow admins to rename / update metadata of a built-in Skill directly without duplicating entries:
  // reuses the workspace override under the SAME slug (or creates one if absent), while keeping content edits immutable.
  if (contentChanged) {
    throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 的提示词与规则不可原地修改，请通过发布新版本（saveAsNewVersion）或克隆后编辑。' })
  }
  const nextName = input.name !== undefined ? cleanText(input.name) : builtin.name
  if (!nextName) throw new ApiError('INVALID_PARAMS', { message: 'Skill 名称不能为空。' })

  const existingOverride = await prisma.workflowSkill.findFirst({
    where: { userId: workspaceOwnerId, slug: builtin.slug, stage: builtin.stage },
    orderBy: { version: 'desc' },
  })
  if (existingOverride) {
    const updatedOverride = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (input.isDefault === true) {
        await tx.workflowSkill.updateMany({
          where: {
            userId: workspaceOwnerId,
            track: existingOverride.track,
            stage: existingOverride.stage,
            id: { not: existingOverride.id },
            isDefault: true,
          },
          data: { isDefault: false },
        })
      }
      return await tx.workflowSkill.update({
        where: { id: existingOverride.id },
        data: {
          name: nextName,
          ...(input.description !== undefined
            ? { description: cleanText(input.description, 1000) || null }
            : {}),
          ...(input.changeNote !== undefined
            ? { changeNote: cleanText(input.changeNote, 2000) || null }
            : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
        },
      })
    })
    return (await hydrateWorkflowSkillWithPackage(mapWorkflowSkillRow(updatedOverride))) || mapWorkflowSkillRow(updatedOverride)
  }

  return await publishWorkflowSkillVersion({
    workspaceOwnerId,
    skillId: builtin.id,
    input: {
      name: nextName,
      ...(input.description !== undefined ? { description: input.description } : {}),
      isDefault: input.isDefault ?? builtin.isDefault,
      changeNote: input.changeNote || (nextName !== builtin.name ? '管理员重命名' : '更新默认设置'),
    },
  })
}

export async function updateWorkflowSkill(params: {
  workspaceOwnerId: string
  skillId: string
  input: UpdateWorkflowSkillInput
  /** When true, route to publishWorkflowSkillVersion ONLY when content actually changed. */
  saveAsNewVersion?: boolean
}): Promise<WorkflowSkillDTO> {
  if (isBuiltinSkillId(params.skillId)) {
    const builtin =
      (await getWorkflowSkillById({ workspaceOwnerId: params.workspaceOwnerId, skillId: params.skillId }))
      || getBuiltinWorkflowSkillById(params.skillId)
    if (!builtin) {
      throw new ApiError('NOT_FOUND', { message: '系统内置 Skill 不存在。' })
    }
    return await applyBuiltinSkillUpdate({
      workspaceOwnerId: params.workspaceOwnerId,
      builtin,
      input: params.input,
      saveAsNewVersion: params.saveAsNewVersion,
    })
  }
  const existing = await prisma.workflowSkill.findFirst({
    where: { id: params.skillId, userId: params.workspaceOwnerId },
  })
  if (!existing) {
    const builtinRow = await prisma.workflowSkill.findFirst({ where: { id: params.skillId, userId: null } })
    if (builtinRow) {
      if (isWorkflowStage(builtinRow.stage)) {
        return await applyBuiltinSkillUpdate({
          workspaceOwnerId: params.workspaceOwnerId,
          builtin: mapWorkflowSkillRow(builtinRow),
          input: params.input,
          saveAsNewVersion: params.saveAsNewVersion,
        })
      }
      throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 为只读，请先发布新版本或克隆后再编辑。' })
    }
    throw new ApiError('NOT_FOUND', { message: '自定义 Skill 不存在或无权修改。' })
  }

  const nextName = params.input.name !== undefined ? cleanText(params.input.name) : existing.name
  if (!nextName) throw new ApiError('INVALID_PARAMS', { message: 'Skill 名称不能为空。' })

  const hydratedExisting = await hydrateWorkflowSkillWithPackage(mapWorkflowSkillRow(existing))
  const contentChanged = hasSkillContentChange(hydratedExisting || existing, params.input)
  // Metadata-only edits (name / description / changeNote / isDefault) ALWAYS update in place
  // without spawning a duplicate version row, even if a caller passes saveAsNewVersion: true.
  if (params.saveAsNewVersion && contentChanged) {
    return await publishWorkflowSkillVersion({
      workspaceOwnerId: params.workspaceOwnerId,
      skillId: params.skillId,
      input: params.input,
    })
  }

  // Immutable version contract: content edits must go through publishWorkflowSkillVersion.
  if (contentChanged) {
    throw new ApiError('INVALID_PARAMS', {
      message: '已发布版本不可原地修改，请发布为新版本。',
    })
  }

  const nextPrompt = existing.systemPrompt

  // Reset other defaults in the same transaction as the metadata update.
  const updated = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (params.input.isDefault === true) {
      await tx.workflowSkill.updateMany({
        where: {
          userId: params.workspaceOwnerId,
          track: existing.track,
          stage: existing.stage,
          id: { not: existing.id },
          isDefault: true,
        },
        data: { isDefault: false },
      })
    }
    return await tx.workflowSkill.update({
      where: { id: existing.id },
      data: {
        name: nextName,
        description: params.input.description !== undefined
          ? (cleanText(params.input.description, 1000) || null)
          : existing.description,
        systemPrompt: nextPrompt,
        ...(params.input.changeNote !== undefined
          ? { changeNote: cleanText(params.input.changeNote, 2000) || null }
          : {}),
        ...(params.input.isDefault !== undefined ? { isDefault: params.input.isDefault } : {}),
      },
    })
  })

  return (await hydrateWorkflowSkillWithPackage(mapWorkflowSkillRow(updated))) || mapWorkflowSkillRow(updated)
}

async function canDeletePlatformCustomSkill(params: {
  workspaceOwnerId: string
  actorId?: string | null
  actorName?: string | null
  actorRole?: string | null
  allowPlatformCustomDelete?: boolean
}): Promise<boolean> {
  if (params.allowPlatformCustomDelete === true) return true
  if (!params.actorId) return false
  if (typeof prisma.user?.findUnique === 'function') {
    const dbUser = await prisma.user.findUnique({
      where: { id: params.actorId },
      select: { id: true, name: true, role: true, workspaceOwnerId: true },
    })
    if (!dbUser) return false
    return isCaoshuangSkillPublisher({
      id: dbUser.id,
      actorId: params.actorId,
      workspaceOwnerId: dbUser.workspaceOwnerId,
      name: dbUser.name,
      role: dbUser.role,
    })
  }
  return isCaoshuangSkillPublisher({
    id: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
    name: params.actorName,
    role: params.actorRole,
  })
}

export async function deleteWorkflowSkill(params: {
  workspaceOwnerId: string
  skillId: string
  actorId?: string | null
  actorName?: string | null
  actorRole?: string | null
  allowPlatformCustomDelete?: boolean
}): Promise<{
  deleted: true
  id: string
  deletedIds: string[]
  fallbackSkill: WorkflowSkillDTO | null
}> {
  let isPlatformDelete = false
  let targetSlug = ''
  let targetStageRaw = ''
  let targetTrack: string = WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
  let targetWasDefault = false
  let targetPrimaryId = params.skillId
  let platformRowsToDelete: Array<{ id: string; slug: string; stage: string; track: string; isDefault: boolean }> = []
  let workspaceRowToDelete: { id: string; slug: string; stage: string; track: string; isDefault: boolean } | null = null

  if (isBuiltinSkillId(params.skillId)) {
    const rawSlug = params.skillId.slice(BUILTIN_SKILL_ID_PREFIX.length).trim()
    const canonicalSlug = canonicalBuiltinSkillSlug(rawSlug)
    if (
      !rawSlug ||
      BUILTIN_WORKFLOW_SKILLS.some((b) => b.id === params.skillId) ||
      isStaticBuiltinSkillSlug(rawSlug) ||
      isStaticBuiltinSkillSlug(canonicalSlug)
    ) {
      throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 不允许删除。' })
    }
    const platformRows = typeof prisma.workflowSkill?.findMany === 'function'
      ? await prisma.workflowSkill.findMany({
          where: { userId: null, slug: rawSlug },
          orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
          select: { id: true, slug: true, stage: true, track: true, isDefault: true },
        })
      : []
    if ((!Array.isArray(platformRows) || platformRows.length === 0) && getBuiltinWorkflowSkillById(params.skillId)) {
      throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 不允许删除。' })
    }
    if (!(await canDeletePlatformCustomSkill(params))) {
      throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 不允许删除。' })
    }
    if (!Array.isArray(platformRows) || platformRows.length === 0) {
      throw new ApiError('NOT_FOUND', { message: '自定义 Skill 不存在或无权删除。' })
    }
    isPlatformDelete = true
    platformRowsToDelete = platformRows
    targetSlug = rawSlug
    targetStageRaw = platformRows[0].stage
    targetTrack = platformRows[0].track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
    targetWasDefault = platformRows.some((r) => r.isDefault)
  } else {
    const existing = await prisma.workflowSkill.findFirst({
      where: { id: params.skillId, userId: params.workspaceOwnerId },
      select: { id: true, slug: true, stage: true, track: true, isDefault: true },
    })
    if (!existing) {
      const builtin = await prisma.workflowSkill.findFirst({
        where: { id: params.skillId, userId: null },
        select: { id: true, slug: true, stage: true, track: true, isDefault: true },
      })
      if (builtin) {
        const builtinStage = isWorkflowStage(builtin.stage) ? builtin.stage : undefined
        const canonicalBuiltinSlug = canonicalBuiltinSkillSlug(builtin.slug)
        if (
          isStaticBuiltinSkillSlug(builtin.slug, builtinStage) ||
          isStaticBuiltinSkillSlug(canonicalBuiltinSlug, builtinStage) ||
          !(await canDeletePlatformCustomSkill(params))
        ) {
          throw new ApiError('FORBIDDEN', { message: '系统内置 Skill 不允许删除。' })
        }
        isPlatformDelete = true
        platformRowsToDelete = [builtin]
        targetPrimaryId = builtin.id
        targetSlug = builtin.slug
        targetStageRaw = builtin.stage
        targetTrack = builtin.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
        targetWasDefault = builtin.isDefault
      } else {
        throw new ApiError('NOT_FOUND', { message: '自定义 Skill 不存在或无权删除。' })
      }
    } else {
      workspaceRowToDelete = existing
      targetPrimaryId = existing.id
      targetSlug = existing.slug
      targetStageRaw = existing.stage
      targetTrack = existing.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
      targetWasDefault = existing.isDefault
    }
  }

  const runDelete = async (tx: Prisma.TransactionClient | typeof prisma) => {
    const deletedIds = new Set<string>([targetPrimaryId])

    if (isPlatformDelete) {
      for (const row of platformRowsToDelete) deletedIds.add(row.id)
      const ids = platformRowsToDelete.map((r) => r.id)
      if (typeof tx.workflowSkill?.deleteMany === 'function' && ids.length > 1) {
        await tx.workflowSkill.deleteMany({ where: { id: { in: ids }, userId: null } })
      } else {
        for (const id of ids) {
          await tx.workflowSkill.delete({ where: { id } })
        }
      }
      const remainingPlatform = typeof tx.workflowSkill?.findFirst === 'function'
        ? await tx.workflowSkill.findFirst({
            where: { userId: null, slug: targetSlug },
            select: { id: true },
          })
        : null
      if (!remainingPlatform) {
        deletedIds.add(`${BUILTIN_SKILL_ID_PREFIX}${targetSlug}`)
      }
      await deletePersistedSkillPackages(tx, ids)
    } else if (workspaceRowToDelete) {
      await tx.workflowSkill.delete({ where: { id: workspaceRowToDelete.id } })
      await deletePersistedSkillPackages(tx, [workspaceRowToDelete.id])
      if (targetWasDefault && isWorkflowStage(targetStageRaw) && typeof tx.workflowSkill?.findFirst === 'function') {
        const hasOtherDefault = await tx.workflowSkill.findFirst({
          where: {
            userId: params.workspaceOwnerId,
            track: targetTrack,
            stage: targetStageRaw,
            isDefault: true,
          },
          select: { id: true },
        })
        if (!hasOtherDefault && typeof tx.workflowSkill?.update === 'function') {
          const prevSameSlug = await tx.workflowSkill.findFirst({
            where: {
              userId: params.workspaceOwnerId,
              slug: targetSlug,
              stage: targetStageRaw,
            },
            orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
            select: { id: true },
          })
          if (prevSameSlug) {
            await tx.workflowSkill.update({
              where: { id: prevSameSlug.id },
              data: { isDefault: true },
            })
          }
        }
      }
    }

    const resolveFallbackInTx = async (ownerId: string, track: string): Promise<WorkflowSkillDTO | null> => {
      if (!isWorkflowStage(targetStageRaw) || !stageUsesWorkflowSkill(targetStageRaw)) return null
      const rows = typeof tx.workflowSkill?.findMany === 'function'
        ? await tx.workflowSkill.findMany({
            where: {
              OR: [{ userId: null }, { userId: ownerId }],
              stage: targetStageRaw,
            },
            orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
          })
        : []
      const mapped = (Array.isArray(rows) ? rows : [])
        .filter((row) => isWorkflowStage(row.stage))
        .map(mapWorkflowSkillRow)
      const workspaceSkills = mapped.filter((s) => !s.isBuiltin)
      const effectiveBuiltins = mergeBuiltinWithPlatformOverrides(
        mapped.filter((s) => s.isBuiltin),
        getBuiltinWorkflowSkills({ stage: targetStageRaw }),
      )
      return selectResolvedWorkflowSkill({
        workspaceSkills,
        builtinSkills: effectiveBuiltins,
        skillSlug: targetSlug,
        track,
        stage: targetStageRaw,
      })
    }

    const fallbackSkill = await resolveFallbackInTx(params.workspaceOwnerId, targetTrack)

    if (isWorkflowStage(targetStageRaw) && stageUsesWorkflowSkill(targetStageRaw)) {
      const stageMatchesDeletedRef = (
        s: { stage: WorkflowStage; skillId?: string | null; skillSlug: string },
        fb: WorkflowSkillDTO | null,
      ): boolean => {
        if (s.skillId && deletedIds.has(s.skillId)) return true
        const slugRemoved = !fb || fb.slug !== targetSlug
        return s.stage === targetStageRaw && slugRemoved && s.skillSlug === targetSlug
      }

      if (typeof tx.workflowTemplate?.findMany === 'function' && typeof tx.workflowTemplate?.update === 'function') {
        const templates = await tx.workflowTemplate.findMany({
          where: isPlatformDelete ? {} : { userId: params.workspaceOwnerId },
        })
        for (const tpl of Array.isArray(templates) ? templates : []) {
          const stages = normalizeTemplateStages(tpl.stages, tpl.track)
          const ownerId = tpl.userId || params.workspaceOwnerId
          const fb = ownerId === params.workspaceOwnerId && tpl.track === targetTrack
            ? fallbackSkill
            : await resolveFallbackInTx(ownerId, tpl.track)
          if (!stages.some((s) => stageMatchesDeletedRef(s, fb))) continue
          const nextStages = stages.map((s) => (
            stageMatchesDeletedRef(s, fb)
              ? { ...s, skillId: fb?.id ?? null, skillSlug: fb?.slug ?? '' }
              : s
          ))
          await tx.workflowTemplate.update({
            where: { id: tpl.id },
            data: { stages: toJsonInput(nextStages) },
          })
        }
      }

      if (typeof tx.batchRun?.findMany === 'function' && typeof tx.batchRun?.update === 'function') {
        const runs = await tx.batchRun.findMany({
          where: isPlatformDelete ? {} : { userId: params.workspaceOwnerId },
          select: { id: true, userId: true, track: true, templateSnapshot: true },
        })
        for (const run of Array.isArray(runs) ? runs : []) {
          const snapshotObj = asRecord(run.templateSnapshot)
          if (!Array.isArray(snapshotObj.stages)) continue
          const stages = normalizeTemplateStages(snapshotObj.stages, run.track)
          const ownerId = run.userId || params.workspaceOwnerId
          const fb = ownerId === params.workspaceOwnerId && run.track === targetTrack
            ? fallbackSkill
            : await resolveFallbackInTx(ownerId, run.track)
          if (!stages.some((s) => stageMatchesDeletedRef(s, fb))) continue
          const nextStages = stages.map((s) => (
            stageMatchesDeletedRef(s, fb)
              ? { ...s, skillId: fb?.id ?? null, skillSlug: fb?.slug ?? '' }
              : s
          ))
          await tx.batchRun.update({
            where: { id: run.id },
            data: {
              templateSnapshot: toJsonInput({
                ...snapshotObj,
                stages: nextStages,
              }),
            },
          })
        }
      }
    }

    return {
      deleted: true as const,
      id: targetPrimaryId,
      deletedIds: Array.from(deletedIds),
      fallbackSkill,
    }
  }

  return typeof prisma.$transaction === 'function'
    ? await prisma.$transaction((tx) => runDelete(tx))
    : await runDelete(prisma)
}

// ============================================================
// Templates CRUD
// ============================================================

function stageSkillMatchesTemplateTrack(
  skill: Pick<WorkflowSkillDTO, 'track' | 'stage'>,
  templateTrack: string,
  stage: WorkflowStage,
): boolean {
  return skill.stage === stage && skill.track === templateTrack
}

export function applyWorkspaceDefaultSkillsToTemplateStages(params: {
  template: Pick<WorkflowTemplateDTO, 'isBuiltin' | 'track' | 'stages'>
  workspaceSkills: readonly WorkflowSkillDTO[]
  platformSkills?: readonly WorkflowSkillDTO[]
}): WorkflowTemplateStageConfig[] {
  if (!params.template.isBuiltin) {
    return params.template.stages.map((stageCfg) => ({ ...stageCfg }))
  }
  const platformSkills = params.platformSkills || []
  return params.template.stages.map((stageCfg) => {
    const hasCustomExplicitBinding = Boolean(stageCfg.skillId && !isBuiltinSkillId(stageCfg.skillId))
    if (hasCustomExplicitBinding) {
      return { ...stageCfg }
    }
    const wsDefault = params.workspaceSkills
      .filter(
        (s) =>
          !s.isBuiltin
          && s.isDefault
          && stageSkillMatchesTemplateTrack(s, params.template.track, stageCfg.stage),
      )
      .sort((a, b) => b.version - a.version)[0]
    if (wsDefault) {
      return {
        ...stageCfg,
        skillId: wsDefault.id,
        skillSlug: wsDefault.slug,
      }
    }
    const platformDefault = platformSkills
      .filter(
        (s) =>
          s.isBuiltin
          && s.isDefault
          && stageSkillMatchesTemplateTrack(s, params.template.track, stageCfg.stage),
      )
      .sort((a, b) => b.version - a.version)[0]
    if (platformDefault) {
      return {
        ...stageCfg,
        skillId: isBuiltinSkillId(platformDefault.id)
          ? platformDefault.id
          : `${BUILTIN_SKILL_ID_PREFIX}${platformDefault.slug}`,
        skillSlug: platformDefault.slug,
      }
    }
    return { ...stageCfg }
  })
}

async function loadEffectiveDefaultSkills(
  workspaceOwnerId: string,
  track?: string,
): Promise<{ workspaceSkills: WorkflowSkillDTO[]; platformSkills: WorkflowSkillDTO[] }> {
  const model = (prisma as unknown as {
    workflowSkill?: { findMany?: typeof prisma.workflowSkill.findMany }
  }).workflowSkill
  if (typeof model?.findMany !== 'function') {
    return { workspaceSkills: [], platformSkills: [] }
  }
  const rows = await model.findMany({
    where: {
      AND: [
        { OR: [{ userId: null }, { userId: workspaceOwnerId }] },
        ...(track
          ? [{ OR: [{ track }, { stage: { in: [...UNIFIED_CROSS_TRACK_STAGES] } }] }]
          : []),
      ],
    },
    orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
  })
  const mapped = (Array.isArray(rows) ? rows : [])
    .filter((row) => isWorkflowStage(row.stage) && stageUsesWorkflowSkill(row.stage))
    .map(mapWorkflowSkillRow)

  const latestWorkspaceByKey = new Map<string, WorkflowSkillDTO>()
  for (const skill of mapped) {
    if (skill.isBuiltin) continue
    const key = `${skill.stage}::${skill.slug}`
    const existing = latestWorkspaceByKey.get(key)
    if (!existing || skill.version > existing.version) {
      latestWorkspaceByKey.set(key, skill)
    }
  }
  const workspaceSkills = Array.from(latestWorkspaceByKey.values()).filter((s) => s.isDefault)
  const platformSkills = mergeBuiltinWithPlatformOverrides(
    mapped.filter((s) => s.isBuiltin),
    getBuiltinWorkflowSkills({ track }),
  ).filter((s) => s.isDefault)

  return { workspaceSkills, platformSkills }
}

export async function listWorkflowTemplates(params: {
  workspaceOwnerId: string
  track?: string
}): Promise<WorkflowTemplateDTO[]> {
  const dbRows = await prisma.workflowTemplate.findMany({
    where: {
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
      ...(params.track ? { track: params.track } : {}),
    },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
  })
  const dbTemplates = dbRows.map(mapWorkflowTemplateRow)
  const builtins = getBuiltinWorkflowTemplates(params.track)
  const dbIds = new Set(dbTemplates.map((t) => t.id))
  const defaultSkills = await loadEffectiveDefaultSkills(params.workspaceOwnerId, params.track)

  const overlayDefaults = (tpl: WorkflowTemplateDTO): WorkflowTemplateDTO => {
    if (!tpl.isBuiltin || (defaultSkills.workspaceSkills.length === 0 && defaultSkills.platformSkills.length === 0)) {
      return tpl
    }
    return {
      ...tpl,
      stages: applyWorkspaceDefaultSkillsToTemplateStages({
        template: tpl,
        workspaceSkills: defaultSkills.workspaceSkills,
        platformSkills: defaultSkills.platformSkills,
      }),
    }
  }

  return [
    ...dbTemplates.filter((t) => !t.isBuiltin),
    ...dbTemplates.filter((t) => t.isBuiltin).map(overlayDefaults),
    ...builtins.filter((t) => !dbIds.has(t.id)).map(overlayDefaults),
  ]
}

export async function getWorkflowTemplateById(params: {
  workspaceOwnerId: string
  templateId: string
}): Promise<WorkflowTemplateDTO | null> {
  const overlayBuiltin = async (tpl: WorkflowTemplateDTO | null): Promise<WorkflowTemplateDTO | null> => {
    if (!tpl || !tpl.isBuiltin) return tpl
    const defaultSkills = await loadEffectiveDefaultSkills(params.workspaceOwnerId, tpl.track)
    if (defaultSkills.workspaceSkills.length === 0 && defaultSkills.platformSkills.length === 0) return tpl
    return {
      ...tpl,
      stages: applyWorkspaceDefaultSkillsToTemplateStages({
        template: tpl,
        workspaceSkills: defaultSkills.workspaceSkills,
        platformSkills: defaultSkills.platformSkills,
      }),
    }
  }
  if (isBuiltinTemplateId(params.templateId)) {
    return await overlayBuiltin(getBuiltinWorkflowTemplateById(params.templateId))
  }
  const row = await prisma.workflowTemplate.findFirst({
    where: {
      id: params.templateId,
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
    },
  })
  if (row) return await overlayBuiltin(mapWorkflowTemplateRow(row))
  return await overlayBuiltin(getBuiltinWorkflowTemplateById(params.templateId))
}

export async function createWorkflowTemplate(params: {
  workspaceOwnerId: string
  input: CreateWorkflowTemplateInput
}): Promise<WorkflowTemplateDTO> {
  const source = params.input.cloneFromTemplateId
    ? await getWorkflowTemplateById({
        workspaceOwnerId: params.workspaceOwnerId,
        templateId: params.input.cloneFromTemplateId,
      })
    : null

  const name = cleanText(params.input.name) || (source ? `${source.name}（副本）` : '')
  if (!name) throw new ApiError('INVALID_PARAMS', { message: '赛道模板名称不能为空。' })

  const track = cleanText(params.input.track, 64) || source?.track || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
  const stages = normalizeTemplateStages(
    Array.isArray(params.input.stages) && params.input.stages.length > 0
      ? params.input.stages
      : source?.stages,
    track,
  )
  await assertTemplateSkillBindingsInWorkspace({
    workspaceOwnerId: params.workspaceOwnerId,
    stages,
  })
  const slug = cleanText(params.input.slug, 128) || toSlug(name, 'tpl')

  if (params.input.isDefault === true) {
    await prisma.workflowTemplate.updateMany({
      where: { userId: params.workspaceOwnerId, track, isDefault: true },
      data: { isDefault: false },
    })
  }

  const created = await prisma.workflowTemplate.create({
    data: {
      userId: params.workspaceOwnerId,
      slug,
      name,
      track,
      description: params.input.description !== undefined
        ? (cleanText(params.input.description, 1000) || null)
        : (source?.description ?? null),
      stages: toJsonInput(stages),
      isDefault: params.input.isDefault === true,
    },
  })

  return mapWorkflowTemplateRow(created)
}

export async function updateWorkflowTemplate(params: {
  workspaceOwnerId: string
  templateId: string
  input: UpdateWorkflowTemplateInput
}): Promise<WorkflowTemplateDTO> {
  if (isBuiltinTemplateId(params.templateId)) {
    throw new ApiError('FORBIDDEN', { message: '系统内置模板为只读，请先克隆为自定义模板后再修改。' })
  }
  const existing = await prisma.workflowTemplate.findFirst({
    where: { id: params.templateId, userId: params.workspaceOwnerId },
  })
  if (!existing) {
    const builtin = await prisma.workflowTemplate.findFirst({ where: { id: params.templateId, userId: null } })
    if (builtin) {
      throw new ApiError('FORBIDDEN', { message: '系统内置模板为只读，请先克隆后再修改。' })
    }
    throw new ApiError('NOT_FOUND', { message: '自定义赛道模板不存在或无权修改。' })
  }

  const nextName = params.input.name !== undefined ? cleanText(params.input.name) : existing.name
  if (!nextName) throw new ApiError('INVALID_PARAMS', { message: '赛道模板名称不能为空。' })

  if (params.input.stages !== undefined) {
    await assertTemplateSkillBindingsInWorkspace({
      workspaceOwnerId: params.workspaceOwnerId,
      stages: params.input.stages,
    })
  }

  if (params.input.isDefault === true) {
    await prisma.workflowTemplate.updateMany({
      where: {
        userId: params.workspaceOwnerId,
        track: existing.track,
        id: { not: existing.id },
        isDefault: true,
      },
      data: { isDefault: false },
    })
  }

  const updated = await prisma.workflowTemplate.update({
    where: { id: existing.id },
    data: {
      name: nextName,
      description: params.input.description !== undefined
        ? (cleanText(params.input.description, 1000) || null)
        : existing.description,
      ...(params.input.stages !== undefined
        ? { stages: toJsonInput(normalizeTemplateStages(params.input.stages, existing.track)) }
        : {}),
      ...(params.input.isDefault !== undefined ? { isDefault: params.input.isDefault } : {}),
    },
  })

  return mapWorkflowTemplateRow(updated)
}

/**
 * Validates every non-empty skillId in stage bindings is either a built-in skill id
 * or a Skill row owned by this workspace (built-in rows have userId = null). Prevents
 * cross-workspace rebinding through template PATCH, which would otherwise leak prompts.
 */
async function assertTemplateSkillBindingsInWorkspace(params: {
  workspaceOwnerId: string
  stages: readonly WorkflowTemplateStageConfig[]
}): Promise<void> {
  const ids = new Set<string>()
  for (const stage of params.stages) {
    const id = typeof stage.skillId === 'string' ? stage.skillId.trim() : ''
    if (id && !isBuiltinSkillId(id)) ids.add(id)
  }
  if (ids.size === 0) return
  const owned = await prisma.workflowSkill.findMany({
    where: {
      id: { in: Array.from(ids) },
      OR: [{ userId: null }, { userId: params.workspaceOwnerId }],
    },
    select: { id: true },
  })
  const allowed = new Set(owned.map((row) => row.id))
  for (const id of ids) {
    if (!allowed.has(id)) {
      throw new ApiError('INVALID_PARAMS', {
        message: `模板阶段绑定的 Skill（${id}）不属于本工作区或不存在，无法绑定。`,
      })
    }
  }
}

export async function deleteWorkflowTemplate(params: {
  workspaceOwnerId: string
  templateId: string
}): Promise<{ deleted: true; id: string }> {
  if (isBuiltinTemplateId(params.templateId)) {
    throw new ApiError('FORBIDDEN', { message: '系统内置模板不允许删除。' })
  }
  const existing = await prisma.workflowTemplate.findFirst({
    where: { id: params.templateId, userId: params.workspaceOwnerId },
    select: { id: true },
  })
  if (!existing) {
    const builtin = await prisma.workflowTemplate.findFirst({ where: { id: params.templateId, userId: null }, select: { id: true } })
    if (builtin) throw new ApiError('FORBIDDEN', { message: '系统内置模板不允许删除。' })
    throw new ApiError('NOT_FOUND', { message: '自定义赛道模板不存在或无权删除。' })
  }

  await prisma.workflowTemplate.delete({ where: { id: existing.id } })
  return { deleted: true, id: existing.id }
}

// ============================================================
// Model Config Resolution & NovelPromotionProject Default Sync
// ============================================================

/**
 * Clamps a concrete image aspect ratio against a model's declared capability ratios
 * (for example, `bopbop::gpt-image-2.5*` supports `1:1/3:2/2:3/16:9/9:16/4:3/3:4` and not `21:9`).
 */
export function clampImageAspectRatioForCapabilities(params: {
  modelKey?: string
  capabilities?: ModelCapabilities
  aspectRatio: Exclude<ImageAspectRatio, 'auto'> | VideoAspectRatio
}): Exclude<ImageAspectRatio, 'auto'> {
  const fields = getCapabilityOptionFields('image', params.capabilities)
  const allowedAspectRatios = Array.isArray(fields.aspectRatio) && fields.aspectRatio.length > 0
    ? fields.aspectRatio.filter((v): v is string => typeof v === 'string')
    : params.modelKey && (isBopbopGptImageModelKey(params.modelKey) || Boolean(huimengiRatios(params.modelKey)))
      ? [...canvasImageAspectRatioOptions(params.modelKey)]
      : []
  let resolvedAspectRatio: Exclude<ImageAspectRatio, 'auto'> =
    params.aspectRatio === 'adaptive' ? '16:9' : params.aspectRatio
  if (allowedAspectRatios.length > 0 && !allowedAspectRatios.includes(resolvedAspectRatio)) {
    if (allowedAspectRatios.includes('16:9')) {
      resolvedAspectRatio = '16:9'
    } else {
      const firstAllowed = normalizeImageAspectRatio(allowedAspectRatios[0], '16:9')
      resolvedAspectRatio = firstAllowed === 'auto' ? '16:9' : firstAllowed
    }
  }
  return resolvedAspectRatio
}

function clampImageAspectRatioForModel(
  actualImageModelKey: string,
  aspectRatio: ImageAspectRatio,
): ImageAspectRatio {
  if (aspectRatio === 'auto') return 'auto'
  const capabilities = resolveBuiltinCapabilitiesByModelKey('image', actualImageModelKey)
  return clampImageAspectRatioForCapabilities({
    modelKey: actualImageModelKey,
    capabilities,
    aspectRatio,
  })
}

function clampVideoAspectRatioForModel(
  actualVideoModelKey: string,
  aspectRatio: VideoAspectRatio,
  capabilities: ModelCapabilities | undefined = resolveBuiltinCapabilitiesByModelKey('video', actualVideoModelKey),
  surfaceFlags: ReturnType<typeof resolveVideoModelSurfaceFlags> = resolveVideoModelSurfaceFlags(actualVideoModelKey),
): VideoAspectRatio {
  const fields = getCapabilityOptionFields('video', capabilities)
  const allowedFromCaps = Array.isArray(fields.aspectRatio) && fields.aspectRatio.length > 0
    ? fields.aspectRatio.filter((v): v is string => typeof v === 'string')
    : []
  const isKnownVideoModel = Boolean(
    capabilities
    || isBopbopModelKey(actualVideoModelKey)
    || isBopbopSeedanceVideoModelKey(actualVideoModelKey)
    || isSeedance25VideoModelKey(actualVideoModelKey),
  )
  const allowedAspectRatios = allowedFromCaps.length > 0
    ? (surfaceFlags.supportsAdaptiveAspectRatio ? allowedFromCaps : allowedFromCaps.filter((v) => v !== 'adaptive'))
    : []

  if (allowedAspectRatios.length > 0) {
    if (allowedAspectRatios.includes(aspectRatio)) return aspectRatio
    if (allowedAspectRatios.includes('9:16')) return '9:16'
    return normalizeVideoAspectRatio(allowedAspectRatios[0], DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio)
  }

  if (aspectRatio === 'adaptive' && isKnownVideoModel && !surfaceFlags.supportsAdaptiveAspectRatio) {
    return DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio
  }
  return aspectRatio
}

function clampVideoDurationForCapabilities(
  capabilities: ModelCapabilities | undefined,
  durationSeconds: number,
): number {
  const target = Number.isFinite(durationSeconds)
    ? durationSeconds
    : DEFAULT_WORKFLOW_MODEL_CONFIG.videoDurationSeconds
  const fields = getCapabilityOptionFields('video', capabilities)
  const allowed = Array.isArray(fields.duration)
    ? fields.duration
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => a - b)
    : []
  if (allowed.length > 0) {
    let best = allowed[0]
    let bestDiff = Math.abs(best - target)
    for (const val of allowed) {
      const diff = Math.abs(val - target)
      if (diff < bestDiff) {
        best = val
        bestDiff = diff
      }
    }
    return best
  }
  const rawVideo = capabilities?.video as Record<string, unknown> | undefined
  const minRaw = Number(rawVideo?.minDurationSeconds ?? rawVideo?.minDurationSec)
  const maxRaw = Number(rawVideo?.maxDurationSeconds ?? rawVideo?.maxDurationSec)
  const hasMin = Number.isFinite(minRaw) && minRaw > 0
  const hasMax = Number.isFinite(maxRaw) && maxRaw > 0
  if (hasMin || hasMax) {
    const minBound = hasMin ? Math.ceil(minRaw) : 1
    const maxBound = hasMax ? Math.floor(maxRaw) : 120
    return Math.max(minBound, Math.min(Math.max(minBound, maxBound), Math.round(target)))
  }
  return Math.max(2, Math.min(120, Math.round(target)))
}

function clampVideoGenerateAudioForCapabilities(
  capabilities: ModelCapabilities | undefined,
  generateAudio: boolean,
): boolean {
  const videoCaps = capabilities?.video
  if (!videoCaps) return generateAudio
  if (videoCaps.supportGenerateAudio === false) return false
  if (
    Array.isArray(videoCaps.generateAudioOptions)
    && videoCaps.generateAudioOptions.length > 0
    && !videoCaps.generateAudioOptions.includes(true)
  ) {
    return false
  }
  return generateAudio
}

function clampVideoInputModeForCapabilities(
  capabilities: ModelCapabilities | undefined,
  surfaceFlags: ReturnType<typeof resolveVideoModelSurfaceFlags>,
  inputMode: VideoInputMode,
): VideoInputMode {
  const fields = getCapabilityOptionFields('video', capabilities)
  const generationModes = Array.isArray(fields.generationMode)
    ? fields.generationMode.filter((v): v is string => typeof v === 'string')
    : null
  const supportsFirstLastFrame =
    capabilities?.video?.firstlastframe === true
    && (!generationModes || generationModes.includes('firstlastframe'))
  let next = inputMode
  if (next === 'firstlastframe' && !supportsFirstLastFrame) {
    next = 'image'
  }
  if (next === 'image' && !surfaceFlags.supportsFirstFrame) {
    next = 'text'
  }
  return next
}

function resolveRuntimeModelKeyForViewer(
  platformConfig: ReturnType<typeof getPlatformServiceConfigResponse>,
  modelKey: string,
  type: 'image' | 'video',
  viewer: ModelViewerContext,
): string {
  const cleaned = cleanText(modelKey)
  if (!cleaned) return cleaned
  const access = resolveModelKeyForViewer(platformConfig, cleaned, type, viewer)
  const candidate = access?.allowed && access.runtimeModelKey ? access.runtimeModelKey : cleaned
  return resolveRuntimeModelKey(candidate, viewer) || candidate
}

function resolveVideoModelSupportsAudio(
  platformConfig: ReturnType<typeof getPlatformServiceConfigResponse>,
  modelKey: string,
  viewer: ModelViewerContext,
): boolean {
  const cleaned = cleanText(modelKey)
  if (!cleaned) return true
  const runtimeKey = resolveRuntimeModelKeyForViewer(platformConfig, cleaned, 'video', viewer)
  const caps = resolveBuiltinCapabilitiesByModelKey('video', runtimeKey)
  return clampVideoGenerateAudioForCapabilities(caps, true) === true
}

function clampImageResolutionForModel(
  actualImageModelKey: string,
  resolution: string,
  capabilities: ModelCapabilities | undefined = resolveBuiltinCapabilitiesByModelKey('image', actualImageModelKey),
): string {
  const cleaned = cleanText(resolution) || 'auto'
  if (isOpenLuxImageModelKey(actualImageModelKey)) return 'auto'
  if (!capabilities?.image) return cleaned
  const fields = getCapabilityOptionFields('image', capabilities)
  const allowed = Array.isArray(fields.resolution)
    ? fields.resolution.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean)
    : []
  if (allowed.length === 0) return 'auto'
  if (cleaned.toLowerCase() === 'auto') {
    const autoMatch = allowed.find((v) => v.toLowerCase() === 'auto')
    return autoMatch || 'auto'
  }
  const exact = allowed.find((v) => v.toLowerCase() === cleaned.toLowerCase())
  if (exact) return exact
  const preferred2K = allowed.find((v) => v.toLowerCase() === '2k')
  return preferred2K || allowed[0]
}

function clampModelConfigForViewerCapabilities(
  config: WorkflowModelConfig,
  platformConfig: ReturnType<typeof getPlatformServiceConfigResponse>,
  viewer: ModelViewerContext,
): WorkflowModelConfig {
  const runtimeImageKey = resolveRuntimeModelKeyForViewer(platformConfig, config.imageModelKey, 'image', viewer)
  const runtimeVideoKey = resolveRuntimeModelKeyForViewer(platformConfig, config.videoModelKey, 'video', viewer)
  const imageCaps = resolveBuiltinCapabilitiesByModelKey('image', runtimeImageKey)
  const videoCaps = resolveBuiltinCapabilitiesByModelKey('video', runtimeVideoKey)
  const videoSurfaceFlags = resolveVideoModelSurfaceFlags(runtimeVideoKey)
  return {
    ...config,
    imageAspectRatio: clampImageAspectRatioForModel(runtimeImageKey, config.imageAspectRatio),
    imageResolution: clampImageResolutionForModel(runtimeImageKey, config.imageResolution, imageCaps),
    videoAspectRatio: clampVideoAspectRatioForModel(runtimeVideoKey, config.videoAspectRatio, videoCaps, videoSurfaceFlags),
    videoResolution: clampVideoResolutionForModel(runtimeVideoKey, config.videoResolution),
    videoDurationSeconds: clampVideoDurationForCapabilities(videoCaps, config.videoDurationSeconds),
    videoGenerateAudio: clampVideoGenerateAudioForCapabilities(videoCaps, config.videoGenerateAudio),
    videoInputMode: clampVideoInputModeForCapabilities(videoCaps, videoSurfaceFlags, config.videoInputMode),
  }
}

async function resolveProjectDefaultModelConfig(params: {
  projectId: string
  workspaceOwnerId: string
  actorId: string
  template: WorkflowTemplateDTO
  overrides?: Partial<WorkflowModelConfig> | null
}): Promise<WorkflowModelConfig> {
  const novelProj = await prisma.novelPromotionProject.findUnique({
    where: { projectId: params.projectId },
    select: {
      analysisModel: true,
      imageModel: true,
      characterModel: true,
      videoModel: true,
      videoRatio: true,
      videoResolution: true,
      imageResolution: true,
    },
  }).catch(() => null)

  const s5Opts = asRecord(params.template.stages.find((s) => s.stage === 'video_gen')?.options)
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }

  const pricePolicy = await customerPrice(params.workspaceOwnerId)
  const pickViewerDefault = (candidate: string | null | undefined, type: 'llm' | 'image' | 'video', fallback: string): string => {
    const explicit = cleanText(candidate)
    if (explicit) {
      const resolved = resolveSelectableModelKeyForViewer(platformConfig, explicit, type, viewer)
      return resolved || explicit
    }
    const selectable = listSelectableModelsForViewer(platformConfig, type, viewer)
    if (type === 'llm') {
      return pickCreateWorkflowDefaultTextModelKey(selectable, fallback)
    }
    if (type === 'image') {
      const priced = selectable.map((model) => {
        let unitPriceCny: number | null = null
        try {
          const val = enterpriseRates.run(pricePolicy?.plan??null,()=>calcRetailImage(model.modelKey, 1))
          if (Number.isFinite(val) && val > 0) unitPriceCny = val
        } catch {
          unitPriceCny = null
        }
        return { ...model, unitPriceCny }
      })
      return pickCreateWorkflowDefaultImageModelKey(priced, fallback)
    }
    return pickCreateWorkflowDefaultVideoModelKey(selectable, fallback)
  }

  const resolvedVideoModelKey = pickViewerDefault(novelProj?.videoModel, 'video', DEFAULT_WORKFLOW_MODEL_CONFIG.videoModelKey)
  const runtimeDefaultVideoKey = resolveRuntimeModelKeyForViewer(platformConfig, resolvedVideoModelKey, 'video', viewer)
  const rawVideoResolution = cleanText(novelProj?.videoResolution) || cleanText(s5Opts.resolution) || DEFAULT_WORKFLOW_MODEL_CONFIG.videoResolution
  const baseConfig = clampModelConfigForViewerCapabilities(
    normalizeWorkflowModelConfig({
      videoUnderstandingModel: DEFAULT_WORKFLOW_MODEL_CONFIG.videoUnderstandingModel,
      textModelKey: pickViewerDefault(novelProj?.analysisModel, 'llm', DEFAULT_WORKFLOW_MODEL_CONFIG.textModelKey),
      imageModelKey: pickViewerDefault(novelProj?.imageModel || novelProj?.characterModel, 'image', DEFAULT_WORKFLOW_MODEL_CONFIG.imageModelKey),
      videoModelKey: resolvedVideoModelKey,
      // Keep imageAspectRatio strictly independent from novelProj.videoRatio and S5 video options.
      imageAspectRatio: DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
      imageResolution: cleanText(novelProj?.imageResolution) || DEFAULT_WORKFLOW_MODEL_CONFIG.imageResolution,
      videoAspectRatio: cleanText(s5Opts.aspectRatio) || cleanText(novelProj?.videoRatio) || DEFAULT_WORKFLOW_MODEL_CONFIG.videoAspectRatio,
      // BILL-040: Clamp default 480p resolution to a resolution supported by runtimeDefaultVideoKey
      videoResolution: clampVideoResolutionForModel(runtimeDefaultVideoKey, rawVideoResolution),
      videoDurationSeconds: typeof s5Opts.durationSeconds === 'number' ? s5Opts.durationSeconds : DEFAULT_WORKFLOW_MODEL_CONFIG.videoDurationSeconds,
      videoGenerateAudio: typeof s5Opts.generateAudio === 'boolean' ? s5Opts.generateAudio : DEFAULT_WORKFLOW_MODEL_CONFIG.videoGenerateAudio,
      videoInputMode: cleanText(s5Opts.inputMode) || DEFAULT_WORKFLOW_MODEL_CONFIG.videoInputMode,
    }),
    platformConfig,
    viewer,
  )

  if (!params.overrides) return baseConfig
  const effectiveOverrides: Partial<WorkflowModelConfig> = { ...params.overrides }
  if (
    effectiveOverrides.videoModelKey
    && cleanText(effectiveOverrides.videoModelKey) !== cleanText(baseConfig.videoModelKey)
    && effectiveOverrides.videoGenerateAudio === undefined
  ) {
    if (resolveVideoModelSupportsAudio(platformConfig, effectiveOverrides.videoModelKey, viewer)) {
      effectiveOverrides.videoGenerateAudio = true
    }
  }
  const merged = normalizeWorkflowModelConfig({ ...baseConfig, ...effectiveOverrides }, baseConfig)
  return clampModelConfigForViewerCapabilities(merged, platformConfig, viewer)
}

function validateModelConfigForViewer(
  modelConfig: Partial<WorkflowModelConfig>,
  viewer: ModelViewerContext,
  existingModelConfig?: WorkflowModelConfig | null,
): Partial<WorkflowModelConfig> {
  const platformConfig = getPlatformServiceConfigResponse()
  const validated: Partial<WorkflowModelConfig> = { ...modelConfig }

  if (modelConfig.videoUnderstandingModel !== undefined) {
    if (typeof modelConfig.videoUnderstandingModel !== 'string' || !modelConfig.videoUnderstandingModel.trim()) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoUnderstandingModel 必须为非空字符串。' })
    }
    validated.videoUnderstandingModel = normalizeVideoUnderstandingModel(modelConfig.videoUnderstandingModel)
  }

  if (modelConfig.textCreativity !== undefined) {
    if (
      typeof modelConfig.textCreativity !== 'number'
      || !Number.isFinite(modelConfig.textCreativity)
      || modelConfig.textCreativity < 0
      || modelConfig.textCreativity > 1.2
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'textCreativity 必须为 0–1.2 之间的数字。' })
    }
  }

  if (modelConfig.imageAspectRatio !== undefined) {
    if (!isValidImageAspectRatioInput(modelConfig.imageAspectRatio)) {
      throw new ApiError('INVALID_PARAMS', {
        message: '图片画幅比例无效，支持 16:9、9:16、1:1、4:3、3:4、21:9、3:2、2:3 或 auto。',
      })
    }
    validated.imageAspectRatio = modelConfig.imageAspectRatio.trim() as ImageAspectRatio
  }

  if (modelConfig.imageResolution !== undefined) {
    if (typeof modelConfig.imageResolution !== 'string' || !modelConfig.imageResolution.trim() || modelConfig.imageResolution.trim().length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: 'imageResolution 必须为有效的分辨率字符串。' })
    }
    validated.imageResolution = modelConfig.imageResolution.trim()
  }

  if (modelConfig.imageQuality !== undefined) {
    if (modelConfig.imageQuality !== 'low' && modelConfig.imageQuality !== 'medium' && modelConfig.imageQuality !== 'high') {
      throw new ApiError('INVALID_PARAMS', { message: 'imageQuality 必须为 low、medium 或 high。' })
    }
    validated.imageQuality = modelConfig.imageQuality as ImageQualityLevel
  }

  if (modelConfig.videoAspectRatio !== undefined) {
    if (!isValidVideoAspectRatioInput(modelConfig.videoAspectRatio)) {
      throw new ApiError('INVALID_PARAMS', {
        message: '视频画幅比例无效，支持 9:16、16:9、3:4、4:3、1:1、21:9 或 adaptive。',
      })
    }
    validated.videoAspectRatio = modelConfig.videoAspectRatio.trim() as VideoAspectRatio
  }

  if (modelConfig.videoResolution !== undefined) {
    if (typeof modelConfig.videoResolution !== 'string' || !modelConfig.videoResolution.trim() || modelConfig.videoResolution.trim().length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoResolution 必须为有效的分辨率字符串。' })
    }
    validated.videoResolution = modelConfig.videoResolution.trim()
  }

  if (modelConfig.videoDurationSeconds !== undefined) {
    if (
      typeof modelConfig.videoDurationSeconds !== 'number'
      || !Number.isFinite(modelConfig.videoDurationSeconds)
      || modelConfig.videoDurationSeconds <= 0
      || modelConfig.videoDurationSeconds > 120
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoDurationSeconds 必须为 1–120 之间的正数。' })
    }
  }

  if (modelConfig.videoGenerateAudio !== undefined) {
    if (typeof modelConfig.videoGenerateAudio !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'videoGenerateAudio 必须为布尔值。' })
    }
  }

  if (modelConfig.videoInputMode !== undefined) {
    if (modelConfig.videoInputMode !== 'text' && modelConfig.videoInputMode !== 'image' && modelConfig.videoInputMode !== 'firstlastframe') {
      throw new ApiError('INVALID_PARAMS', { message: 'videoInputMode 必须为 text、image 或 firstlastframe。' })
    }
    validated.videoInputMode = normalizeVideoInputMode(modelConfig.videoInputMode)
  }

  const keyEntries: Array<{
    field: 'textModelKey' | 'imageModelKey' | 'videoModelKey'
    type: 'llm' | 'image' | 'video'
    label: string
  }> = [
    { field: 'textModelKey', type: 'llm', label: '文本模型' },
    { field: 'imageModelKey', type: 'image', label: '图片模型' },
    { field: 'videoModelKey', type: 'video', label: '视频模型' },
  ]

  for (const { field, type, label } of keyEntries) {
    const rawIncoming = modelConfig[field]
    if (rawIncoming === undefined) continue
    if (typeof rawIncoming !== 'string') {
      throw new ApiError('INVALID_PARAMS', { message: `${field} 必须为字符串。` })
    }
    const trimmed = rawIncoming.trim()
    if (!trimmed) {
      if (existingModelConfig) {
        delete validated[field]
      }
      continue
    }
    const existingVal = existingModelConfig ? cleanText(existingModelConfig[field]) : ''
    if (existingModelConfig && trimmed === existingVal) {
      // Unchanged relative to the existing run config: preserve without re-validating or rewriting cross-role/legacy keys.
      validated[field] = existingModelConfig[field]
      continue
    }
    const access = resolveModelKeyForViewer(platformConfig, trimmed, type, viewer)
    if (!access.allowed) {
      throw new ApiError('FORBIDDEN', { message: `${label}不可用：${access.reason}` })
    }
    validated[field] = access.modelKey
  }

  if (existingModelConfig && validated.videoModelKey !== undefined) {
    const prevKey = cleanText(existingModelConfig.videoModelKey)
    const nextKey = cleanText(validated.videoModelKey)
    if (nextKey && nextKey !== prevKey) {
      const nextSupportsAudio = resolveVideoModelSupportsAudio(platformConfig, nextKey, viewer)
      if (nextSupportsAudio) {
        const prevSupportsAudio = resolveVideoModelSupportsAudio(platformConfig, prevKey, viewer)
        if (validated.videoGenerateAudio === undefined || !prevSupportsAudio) {
          validated.videoGenerateAudio = true
        }
      } else {
        validated.videoGenerateAudio = false
      }
    }
  }

  return validated
}

export function validateBatchRunModelConfigPatchInput(raw: Record<string, unknown>): void {
  const stringKeyFields = ['textModelKey', 'imageModelKey', 'videoModelKey'] as const
  for (const field of stringKeyFields) {
    if (raw[field] === undefined) continue
    if (typeof raw[field] !== 'string' || !raw[field].trim()) {
      throw new ApiError('INVALID_PARAMS', { message: `${field} 必须为非空字符串。` })
    }
  }
  if (raw.videoUnderstandingModel !== undefined) {
    if (typeof raw.videoUnderstandingModel !== 'string' || !raw.videoUnderstandingModel.trim()) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoUnderstandingModel 必须为非空字符串。' })
    }
  }
  if (raw.textCreativity !== undefined) {
    if (
      typeof raw.textCreativity !== 'number'
      || !Number.isFinite(raw.textCreativity)
      || raw.textCreativity < 0
      || raw.textCreativity > 1.2
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'textCreativity 必须为 0–1.2 之间的数字。' })
    }
  }
  if (raw.imageAspectRatio !== undefined && !isValidImageAspectRatioInput(raw.imageAspectRatio)) {
    throw new ApiError('INVALID_PARAMS', {
      message: '图片画幅比例无效，支持 16:9、9:16、1:1、4:3、3:4、21:9、3:2、2:3 或 auto。',
    })
  }
  if (raw.imageResolution !== undefined) {
    if (typeof raw.imageResolution !== 'string' || !raw.imageResolution.trim() || raw.imageResolution.trim().length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: 'imageResolution 必须为有效的分辨率字符串。' })
    }
  }
  if (raw.imageQuality !== undefined) {
    if (raw.imageQuality !== 'low' && raw.imageQuality !== 'medium' && raw.imageQuality !== 'high') {
      throw new ApiError('INVALID_PARAMS', { message: 'imageQuality 必须为 low、medium 或 high。' })
    }
  }
  if (raw.videoAspectRatio !== undefined && !isValidVideoAspectRatioInput(raw.videoAspectRatio)) {
    throw new ApiError('INVALID_PARAMS', {
      message: '视频画幅比例无效，支持 9:16、16:9、3:4、4:3、1:1、21:9 或 adaptive。',
    })
  }
  if (raw.videoResolution !== undefined) {
    if (typeof raw.videoResolution !== 'string' || !raw.videoResolution.trim() || raw.videoResolution.trim().length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoResolution 必须为有效的分辨率字符串。' })
    }
  }
  if (raw.videoDurationSeconds !== undefined) {
    if (
      typeof raw.videoDurationSeconds !== 'number'
      || !Number.isFinite(raw.videoDurationSeconds)
      || raw.videoDurationSeconds <= 0
      || raw.videoDurationSeconds > 120
    ) {
      throw new ApiError('INVALID_PARAMS', { message: 'videoDurationSeconds 必须为 1–120 之间的正数。' })
    }
  }
  if (raw.videoGenerateAudio !== undefined && typeof raw.videoGenerateAudio !== 'boolean') {
    throw new ApiError('INVALID_PARAMS', { message: 'videoGenerateAudio 必须为布尔值。' })
  }
  if (
    raw.videoInputMode !== undefined
    && raw.videoInputMode !== 'text'
    && raw.videoInputMode !== 'image'
    && raw.videoInputMode !== 'firstlastframe'
  ) {
    throw new ApiError('INVALID_PARAMS', { message: 'videoInputMode 必须为 text、image 或 firstlastframe。' })
  }
}

function isBatchItemStageActivelyBlockingModelPatch(
  item: BatchItemDTO,
  stage: WorkflowStage,
  nowMs = Date.now(),
): boolean {
  const state = item.stageStates?.[stage]
  if (!state || state.status !== 'running') return false
  // Only task synchronization can establish that the bound worker has expired.
  if ((stage==='storyboard'||stage==='script_rewrite') && state.executionEngine==='package_agent' && state.executionKey && state.taskIds?.length) return true
  const isLongVideoS1 = stage === 'script_analysis' && (
    Boolean(state.longVideoProgress)
    || (typeof item.inputPayload.sourceVideoDurationSec === 'number' && item.inputPayload.sourceVideoDurationSec > 300)
  )
  const timeoutMs = isLongVideoS1 ? WORKFLOW_LONG_VIDEO_STAGE_TIMEOUT_MS : WORKFLOW_STAGE_TIMEOUT_MS
  const heartbeat = stage==='storyboard' ? state.storyboardProgressAt : state.longVideoProgress?.updatedAt
  const heartbeatMs = heartbeat ? Date.parse(heartbeat) : Number.NaN
  const startedAtMs = state.startedAt ? Date.parse(state.startedAt) : Number.NaN
  const referenceMs = Number.isFinite(heartbeatMs) ? heartbeatMs : startedAtMs
  if (!Number.isFinite(referenceMs) || nowMs - referenceMs > timeoutMs) return false

  if (stage === 'video_gen') {
    const hasActiveTasks = (state.taskIds || []).length > 0
    const hasActiveTakes = Boolean(
      item.stageOutputs?.video_gen?.shots?.some((shot) =>
        shot.takes?.some((take) => take.status === 'queued' || take.status === 'processing'),
      ),
    )
    return !hasActiveTasks && !hasActiveTakes
  }
  if (stage === 'asset_extraction') {
    const hasActiveTasks = (state.taskIds || []).length > 0
    const hasActiveAssets = Boolean(
      item.stageOutputs?.asset_extraction?.items?.some((asset) =>
        asset.status === 'queued'
        || asset.status === 'processing'
        || asset.versions?.some((ver) => ver.status === 'queued' || ver.status === 'processing'),
      ),
    )
    return !hasActiveTasks && !hasActiveAssets
  }
  return true
}

export function assertBatchRunPatchRevisionAndConcurrency(params: {
  run: BatchRunDTO
  expectedRevision?: number
  itemId?: string
  modelConfigPatch?: Partial<WorkflowModelConfig> | null
}): void {
  const items = params.run.items || []
  let targetItem: BatchItemDTO | undefined
  if (params.itemId) {
    targetItem = items.find((item) => item.id === params.itemId)
    if (!targetItem) {
      throw new ApiError('NOT_FOUND', { message: '目标工作流条目不存在。' })
    }
  }

  if (typeof params.expectedRevision === 'number' && items.length > 0) {
    if (targetItem) {
      if ((targetItem.revision ?? 0) !== params.expectedRevision) {
        throw new ApiError('STALE_REVISION', {
          message: '工作流条目已被更新，请刷新后重试。',
          itemId: targetItem.id,
          expectedRevision: params.expectedRevision,
        })
      }
    } else if (!items.some((item) => (item.revision ?? 0) === params.expectedRevision)) {
      throw new ApiError('STALE_REVISION', {
        message: '工作流条目已被更新，请刷新后重试。',
        expectedRevision: params.expectedRevision,
      })
    }
  }

  const patch = params.modelConfigPatch
  if (!patch || items.length === 0) return

  const current = params.run.modelConfig || DEFAULT_WORKFLOW_MODEL_CONFIG
  const textChanged =
    (typeof patch.textModelKey === 'string' && patch.textModelKey.trim() !== '' && patch.textModelKey.trim() !== current.textModelKey)
    || (typeof patch.textCreativity === 'number' && patch.textCreativity !== current.textCreativity)
  const imageChanged =
    (typeof patch.imageModelKey === 'string' && patch.imageModelKey.trim() !== '' && patch.imageModelKey.trim() !== current.imageModelKey)
    || (patch.imageAspectRatio !== undefined && patch.imageAspectRatio !== current.imageAspectRatio)
    || (typeof patch.imageResolution === 'string' && patch.imageResolution.trim() !== '' && patch.imageResolution.trim() !== current.imageResolution)
    || (patch.imageQuality !== undefined && patch.imageQuality !== current.imageQuality)
  const videoChanged =
    (typeof patch.videoModelKey === 'string' && patch.videoModelKey.trim() !== '' && patch.videoModelKey.trim() !== current.videoModelKey)
    || (patch.videoAspectRatio !== undefined && patch.videoAspectRatio !== current.videoAspectRatio)
    || (typeof patch.videoResolution === 'string' && patch.videoResolution.trim() !== '' && patch.videoResolution.trim() !== current.videoResolution)
    || (typeof patch.videoDurationSeconds === 'number' && patch.videoDurationSeconds !== current.videoDurationSeconds)
    || (typeof patch.videoGenerateAudio === 'boolean' && patch.videoGenerateAudio !== current.videoGenerateAudio)
    || (patch.videoInputMode !== undefined && patch.videoInputMode !== current.videoInputMode)

  const itemsToCheck = targetItem ? [targetItem] : items
  if (
    videoChanged
    && itemsToCheck.some(
      (item) =>
        isBatchItemStageActivelyBlockingModelPatch(item, 'storyboard')
        || isBatchItemStageActivelyBlockingModelPatch(item, 'video_gen'),
    )
  ) {
    throw new ApiError('STAGE_ALREADY_RUNNING', {
      message: '分镜或视频提交正在执行中，请稍后再修改视频模型配置。',
    })
  }
  if (imageChanged && itemsToCheck.some((item) => isBatchItemStageActivelyBlockingModelPatch(item, 'asset_extraction'))) {
    throw new ApiError('STAGE_ALREADY_RUNNING', {
      message: '资产出图正在提交中，请稍后再修改图片模型配置。',
    })
  }
  if (
    textChanged
    && itemsToCheck.some((item) =>
      (['script_rewrite', 'asset_extraction', 'storyboard'] as const).some((stage) =>
        isBatchItemStageActivelyBlockingModelPatch(item, stage),
      ),
    )
  ) {
    throw new ApiError('STAGE_ALREADY_RUNNING', {
      message: '文本生成环节正在执行中，请稍后再修改文本模型配置。',
    })
  }
}

function isPersistableProjectModelKey(key: string | null | undefined): key is string {
  if (typeof key !== 'string') return false
  const trimmed = key.trim()
  if (!trimmed || isTeamModelKey(trimmed)) return false
  return parseModelKeyStrict(trimmed) !== null
}

async function syncProjectModelDefaults(
  projectId: string,
  modelConfig: WorkflowModelConfig,
  options?: {
    changedKeys?: ReadonlySet<keyof WorkflowModelConfig>
  },
): Promise<void> {
  if (typeof prisma.novelPromotionProject?.updateMany !== 'function') return
  const shouldSyncField = (field: keyof WorkflowModelConfig) =>
    !options?.changedKeys || options.changedKeys.has(field)

  const data: Record<string, unknown> = {}
  if (shouldSyncField('textModelKey') && isPersistableProjectModelKey(modelConfig.textModelKey)) {
    data.analysisModel = modelConfig.textModelKey.trim()
  }
  if (shouldSyncField('imageModelKey') && isPersistableProjectModelKey(modelConfig.imageModelKey)) {
    const imageKey = modelConfig.imageModelKey.trim()
    data.imageModel = imageKey
    data.characterModel = imageKey
    data.locationModel = imageKey
  }
  if (shouldSyncField('videoModelKey') && isPersistableProjectModelKey(modelConfig.videoModelKey)) {
    data.videoModel = modelConfig.videoModelKey.trim()
  }
  if (shouldSyncField('videoAspectRatio') || shouldSyncField('videoModelKey')) {
    data.videoRatio = modelConfig.videoAspectRatio
  }
  if (shouldSyncField('videoResolution') || shouldSyncField('videoModelKey')) {
    data.videoResolution = modelConfig.videoResolution
  }
  if (shouldSyncField('imageResolution') || shouldSyncField('imageModelKey')) {
    data.imageResolution = modelConfig.imageResolution
  }

  if (Object.keys(data).length === 0) return
  await prisma.novelPromotionProject.updateMany({
    where: { projectId },
    data,
  }).catch(() => undefined)
}

function extractDefaultStageParamsFromTemplate(template: WorkflowTemplateDTO): WorkflowStageParamsMap {
  const map: WorkflowStageParamsMap = {}
  for (const stg of template.stages) {
    if (stg.options && typeof stg.options === 'object' && Object.keys(stg.options).length > 0) {
      map[stg.stage] = { ...stg.options } as StageParams
    }
  }
  return map
}

async function hydrateBatchItemSeeds(
  workspaceOwnerId: string,
  rawItems: readonly BatchRunItemSeedInput[],
): Promise<Array<{ title: string; inputPayload: BatchItemInputPayload }>> {
  const materialIds = Array.from(new Set(
    rawItems
      .map((entry) => cleanText(entry.input?.sourceVideoMaterialId))
      .filter(Boolean),
  ))
  const rawStorageKeys = Array.from(new Set(
    rawItems
      .filter((entry) => !cleanText(entry.input?.sourceVideoMaterialId))
      .map((entry) => cleanText(entry.input?.sourceVideoStorageKey))
      .filter(Boolean),
  ))

  type HydratedMatRow = { id: string; title: string | null; storageKey: string | null; resultUrl: string | null; metadata: unknown }
  let matById = new Map<string, HydratedMatRow>()
  let matByKey = new Map<string, HydratedMatRow>()
  if (materialIds.length > 0 || rawStorageKeys.length > 0) {
    const workspaceUsers = typeof prisma.user?.findMany === 'function'
      ? await prisma.user.findMany({
          where: workspaceUserWhere(workspaceOwnerId),
          select: { id: true },
        })
      : []
    const workspaceUserIds = Array.from(new Set([workspaceOwnerId, ...workspaceUsers.map((u) => u.id)]))
    const [rowsById, rowsByKey] = await Promise.all([
      materialIds.length > 0
        ? prisma.frameosMaterial.findMany({
            where: {
              id: { in: materialIds },
              userId: { in: workspaceUserIds },
              deletedAt: null,
            },
            select: { id: true, title: true, storageKey: true, resultUrl: true, metadata: true },
          })
        : Promise.resolve([]),
      rawStorageKeys.length > 0
        ? prisma.frameosMaterial.findMany({
            where: {
              storageKey: { in: rawStorageKeys },
              userId: { in: workspaceUserIds },
              deletedAt: null,
            },
            select: { id: true, title: true, storageKey: true, resultUrl: true, metadata: true },
          })
        : Promise.resolve([]),
    ])
    matById = new Map(rowsById.map((r) => [r.id, r]))
    const keyEntries: Array<[string, HydratedMatRow]> = []
    for (const r of rowsByKey) {
      if (typeof r.storageKey === 'string' && r.storageKey.length > 0) {
        keyEntries.push([r.storageKey, r])
      }
    }
    matByKey = new Map(keyEntries)
  }

  return rawItems.map((entry, idx) => {
    const rawInput = entry.input || {}
    const reqMatId = cleanText(rawInput.sourceVideoMaterialId)
    const reqKey = cleanText(rawInput.sourceVideoStorageKey)
    const reqUrl = cleanText(rawInput.sourceVideoUrl)

    let mat: HydratedMatRow | null = null
    if (reqMatId) {
      mat = matById.get(reqMatId) || null
      if (!mat) {
        throw new ApiError('NOT_FOUND', { message: '源视频素材不存在或不属于当前工作区。' })
      }
    } else if (reqKey) {
      mat = matByKey.get(reqKey) || null
      if (!mat) {
        throw new ApiError('FORBIDDEN', { message: '源视频存储路径不属于当前工作区，请从素材库选择。' })
      }
    } else if (reqUrl) {
      throw new ApiError('INVALID_PARAMS', { message: '源视频必须先上传至素材库并绑定素材 ID。' })
    }

    const matMeta = asRecord(mat?.metadata)
    const durationFromMeta = Number(matMeta.durationSeconds ?? matMeta.duration)

    const hydrated = normalizeBatchItemInputPayload({
      ...rawInput,
      ...(mat
        ? {
            sourceVideoMaterialId: mat.id,
            sourceVideoStorageKey: mat.storageKey || null,
            sourceVideoUrl: mat.resultUrl || null,
            sourceVideoFileName: rawInput.sourceVideoFileName || mat.title || null,
            sourceVideoDurationSec: rawInput.sourceVideoDurationSec
              ?? (Number.isFinite(durationFromMeta) && durationFromMeta > 0 ? durationFromMeta : null),
          }
        : {
            sourceVideoMaterialId: null,
            sourceVideoStorageKey: null,
            sourceVideoUrl: null,
          }),
    })

    const explicitTitle = cleanText(entry.title, 191)
    const fallbackTitle =
      cleanText(hydrated.sourceVideoFileName, 80)
      || cleanText(hydrated.productName, 80)
      || (hydrated.pastedScript ? hydrated.pastedScript.split('\n')[0]?.trim().slice(0, 36) : '')
      || `工作流条目 #${idx + 1}`

    return {
      title: (explicitTitle || fallbackTitle).slice(0, 191),
      inputPayload: hydrated,
    }
  })
}

// Resolve once per batch, including items appended after a binding change. No package hydration.
export async function initialSkillBindings(ownerId: string, template: WorkflowTemplateSnapshot) {
  const rows = await prisma.workflowSkill.findMany({
    where: { OR: [{ userId: null }, { userId: ownerId }] },
    orderBy: [{ version: 'desc' }, { updatedAt: 'desc' }],
  })
  const skills = rows.filter((r) => isWorkflowStage(r.stage)).map(mapWorkflowSkillRow)
  const bindings: Partial<Record<WorkflowStage, Pick<WorkflowSkillDTO, 'id' | 'slug' | 'version'>>> = {}
  for (const { stage, skillId, skillSlug } of template.stages) {
    if (!stageUsesWorkflowSkill(stage) || (!skillId && !skillSlug)) continue
    const candidates = skills.filter((s) => s.stage === stage)
    // Preserve pinned platform UUIDs before collapsing versions into builtin aliases.
    const skill = candidates.find((s) => s.id === skillId) ?? selectResolvedWorkflowSkill({
      stage, skillId, skillSlug, track: template.track,
      workspaceSkills: candidates.filter((s) => !s.isBuiltin),
      builtinSkills: mergeBuiltinWithPlatformOverrides(candidates.filter((s) => s.isBuiltin), getBuiltinWorkflowSkills({ stage })),
    })
    if (skill) bindings[stage] = { id: skill.id, slug: skill.slug, version: skill.version }
  }
  return bindings
}

function buildInitialBatchItemRecord(params: {
  bindings: Awaited<ReturnType<typeof initialSkillBindings>>
  index: number
  title: string
  inputPayload: BatchItemInputPayload
  templateSnapshot: WorkflowTemplateSnapshot
}) {
  const firstStage = getFirstEnabledStage(params.templateSnapshot.stages)
  const stageStates = createInitialStageStates(params.templateSnapshot, params.bindings)
  const stageOutputs: BatchItemStageOutputs = {}
  let currentStage: WorkflowStage = firstStage

  // Only exempt fast-path scripts (strict groupedScript with cuts & valid timecodes, or standard JSON import)
  // skip S1 LLM standardization on creation; all other text scripts enter S1 pending and run through the S1 text pipeline.
  if (params.inputPayload.skipVideoAnalysis && params.inputPayload.pastedScript) {
    const nowIso = new Date().toISOString()
    const fastMapped = tryFastMapExemptScript({
      title: params.title,
      pastedScript: params.inputPayload.pastedScript,
      durationTargetSec: params.inputPayload.durationTargetSec,
    })
    if (fastMapped) {
      stageOutputs.script_analysis = fastMapped
      stageStates.script_analysis = {
        ...stageStates.script_analysis,
        status: 'completed',
        skillSlug: stageStates.script_analysis.skillSlug || 'pasted-script-import',
        skillName: '标准剧本快速导入（免模型解析）',
        startedAt: nowIso,
        finishedAt: nowIso,
        durationMs: 1,
        stale: false,
        staleReason: null,
      }
      if (params.inputPayload.skipScriptRewrite === true) {
        stageStates.script_rewrite = {
          ...stageStates.script_rewrite,
          status: 'skipped',
          finishedAt: nowIso,
          reviewNote: '直接导入剧本，跳过改编阶段',
          stale: false,
          staleReason: null,
        }
        currentStage = 'asset_extraction'
      } else {
        currentStage = 'script_rewrite'
      }
    } else if (params.inputPayload.skipScriptRewrite === true) {
      stageStates.script_rewrite = {
        ...stageStates.script_rewrite,
        status: 'skipped',
        finishedAt: nowIso,
        reviewNote: '直接导入剧本，跳过改编阶段',
        stale: false,
        staleReason: null,
      }
    }
  }

  return {
    index: params.index,
    title: params.title.slice(0, 191),
    inputPayload: toJsonInput(params.inputPayload),
    currentStage,
    status: 'queued' as BatchItemStatus,
    stageStates: toJsonInput(stageStates),
    stageOutputs: toJsonInput(stageOutputs),
  }
}

// ============================================================
// BatchRun & BatchItem CRUD
// ============================================================

/**
 * Returns the subset of `projectIds` belonging to active (non-recycled) Projects
 * whose parent Work is also not recycled. Safely returns `null` (skip filter) only
 * in minimal unit-test Prisma mocks where `prisma.project.findMany` is not mocked.
 */
export async function findActiveBatchProjectIds(
  workspaceOwnerId: string,
  projectIds: readonly string[],
): Promise<Set<string> | null> {
  const uniqueIds = Array.from(new Set(projectIds.filter(Boolean)))
  if (uniqueIds.length === 0) return new Set()
  const projectModel = (prisma as unknown as {
    project?: { findMany?: typeof prisma.project.findMany }
  }).project
  if (typeof projectModel?.findMany !== 'function') return null
  const activeRows = await projectModel.findMany({
    where: {
      id: { in: uniqueIds },
      userId: workspaceOwnerId,
      deletedAt: null,
      work: { deletedAt: null },
    },
    select: { id: true },
  })
  return new Set(activeRows.map((row: { id: string }) => row.id))
}

export async function listBatchRuns(params: {
  workspaceOwnerId: string
  createdById?: string
  projectId?: string
  track?: string
  status?: BatchRunStatus
  limit?: number
}): Promise<BatchRunDTO[]> {
  const take = Math.max(1, Math.min(100, params.limit ?? 30))
  // Exclude heavy per-item `stageOutputs` from list view to keep payload bounded.
  // The detail GET (`getBatchRunById`) still returns full outputs.
  const rows = await prisma.batchRun.findMany({
    where: {
      deletedAt: null,
      ...(params.createdById ? { createdById: params.createdById } : {}),
      userId: params.workspaceOwnerId,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.track ? { track: params.track } : {}),
      ...(params.status ? { status: params.status } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      items: {
        orderBy: { index: 'asc' },
        select: {
          id: true,
          batchRunId: true,
          revision: true,
          executionKey: true,
          index: true,
          title: true,
          inputPayload: true,
          currentStage: true,
          status: true,
          stageStates: true,
          stageOutputs: false,
          errorMessage: true,
          createdAt: true,
          updatedAt: true,
        },
      },
    },
  })
  // Never leak BatchRuns belonging to soft-deleted Projects or soft-deleted parent Works.
  const activeProjectIds = await findActiveBatchProjectIds(
    params.workspaceOwnerId,
    rows.map((row: { projectId: string }) => row.projectId),
  )
  const visibleRows = activeProjectIds
    ? rows.filter((row: { projectId: string }) => activeProjectIds.has(row.projectId))
    : rows
  // `stageOutputs` is intentionally excluded from the SELECT — Prisma omits the key entirely,
  // so `mapBatchItemRow` treats it as `undefined` and the summary mapper coerces to `{}`.
  return visibleRows.map((row: Parameters<typeof mapBatchRunRow>[0]) => mapBatchRunRow(row, { summaryItems: true }))
}

export async function getBatchRunById(params: {
  workspaceOwnerId: string
  runId: string
  includeItems?: boolean
}): Promise<BatchRunDTO | null> {
  const row = await prisma.batchRun.findFirst({
    where: {
      deletedAt: null,
      id: params.runId,
      userId: params.workspaceOwnerId,
    },
    ...(params.includeItems !== false
      ? {
          include: {
            items: { orderBy: { index: 'asc' } },
          },
        }
      : {}),
  })
  if (!row) return null
  const activeProjectIds = await findActiveBatchProjectIds(params.workspaceOwnerId, [row.projectId])
  if (activeProjectIds && !activeProjectIds.has(row.projectId)) {
    return null
  }
  return mapBatchRunRow(row)
}

/**
 * Read-only GET accessor. Used to also flush S3/S5 async task statuses via executor sync;
 * that write path is now the responsibility of `POST /runs/[runId]/sync` (Phase 1, package B).
 * The exported name is kept for backward compat — callers must not rely on it triggering writes.
 */
export async function getBatchRunWithStatusSync(params: {
  workspaceOwnerId: string
  runId: string
}): Promise<BatchRunDTO | null> {
  return await getBatchRunById({
    workspaceOwnerId: params.workspaceOwnerId,
    runId: params.runId,
    includeItems: true,
  })
}

async function applyStageSkillOverridesToTemplate(params: {
  workspaceOwnerId: string
  template: WorkflowTemplateDTO
  overrides?: Record<string, string> | null
  applyWorkspaceDefaults?: boolean
}): Promise<WorkflowTemplateStageConfig[]> {
  const overrides = params.overrides && typeof params.overrides === 'object' ? params.overrides : {}
  const baseStages =
    params.applyWorkspaceDefaults && params.template.isBuiltin
      ? await (async () => {
          const defaultSkills = await loadEffectiveDefaultSkills(params.workspaceOwnerId, params.template.track)
          return applyWorkspaceDefaultSkillsToTemplateStages({
            template: params.template,
            workspaceSkills: defaultSkills.workspaceSkills,
            platformSkills: defaultSkills.platformSkills,
          })
        })()
      : params.template.stages
  const resolvedStages: WorkflowTemplateStageConfig[] = []
  for (const stageCfg of baseStages) {
    if (!stageUsesWorkflowSkill(stageCfg.stage)) {
      resolvedStages.push({
        ...stageCfg,
        skillId: null,
        skillSlug: '',
      })
      continue
    }
    const overrideRaw = cleanText(overrides[stageCfg.stage], 191)
    if (!overrideRaw) {
      resolvedStages.push({ ...stageCfg })
      continue
    }
    const skill = await resolveWorkflowSkill({
      workspaceOwnerId: params.workspaceOwnerId,
      skillId: overrideRaw,
      skillSlug: overrideRaw,
      track: params.template.track,
      stage: stageCfg.stage,
    }).catch(() => null)
    resolvedStages.push({
      ...stageCfg,
      skillId: skill?.id ?? stageCfg.skillId ?? null,
      skillSlug: skill?.slug ?? overrideRaw,
    })
  }
  return resolvedStages
}

export async function createBatchRun(params: {
  workspaceOwnerId: string
  actorId: string
  input: CreateBatchRunInput
}): Promise<BatchRunDTO> {
  const projectId = cleanText(params.input.projectId)
  if (!projectId) {
    throw new ApiError('INVALID_PARAMS', { message: '请选择目标作品（projectId）。' })
  }

  let template: WorkflowTemplateDTO | null = null
  if (cleanText(params.input.templateId)) {
    template = await getWorkflowTemplateById({
      workspaceOwnerId: params.workspaceOwnerId,
      templateId: cleanText(params.input.templateId),
    })
  }
  if (!template) {
    const track = cleanText(params.input.track, 64) || WORKFLOW_TRACK_SHORT_DRAMA_COMMERCE
    const templates = await listWorkflowTemplates({ workspaceOwnerId: params.workspaceOwnerId, track })
    template = templates.find((t) => t.isDefault) || templates[0] || BUILTIN_WORKFLOW_TEMPLATES[0]
  }

  const runMode: BatchRunMode = params.input.runMode && BATCH_RUN_MODE_VALUES.includes(params.input.runMode)
    ? params.input.runMode
    : 'gated'

  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }
  const validatedOverrides = params.input.modelConfig
    ? validateModelConfigForViewer(params.input.modelConfig, viewer)
    : null

  const modelConfig = await resolveProjectDefaultModelConfig({
    projectId,
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    template,
    overrides: validatedOverrides,
  })

  const resolvedStages = await applyStageSkillOverridesToTemplate({
    workspaceOwnerId: params.workspaceOwnerId,
    template,
    overrides: params.input.stageSkillOverrides,
    applyWorkspaceDefaults: true,
  })

  const defaultStageParams = extractDefaultStageParamsFromTemplate(template)
  const requestedStageParams = normalizeStageParamsMap(params.input.stageParams)
  const mergedStageParams: WorkflowStageParamsMap = { ...defaultStageParams }
  for (const stage of WORKFLOW_STAGES) {
    const incoming = requestedStageParams[stage]
    if (stage === 'video_gen') {
      if (requestedStageParams.video_gen) mergedStageParams.video_gen = requestedStageParams.video_gen
      continue
    }
    const configured = { ...defaultStageParams[stage], ...incoming }
    const source = asRecord(configured).skillSource
    if (source !== undefined && source !== 'skill_package' && source !== 'system_prompt') {
      throw new ApiError('INVALID_PARAMS', { message: '请选择标准 Skill 包或 System Prompt。' })
    }
    Object.assign(mergedStageParams, { [stage]: { ...configured, skillSource: source ?? 'skill_package' } })
  }

  const templateSnapshot: WorkflowTemplateSnapshot = {
    ...template,
    stages: resolvedStages,
    modelConfig,
    stageParams: mergedStageParams,
  }

  const rawItems = Array.isArray(params.input.items) ? params.input.items : []
  if (rawItems.length > 50) {
    throw new ApiError('INVALID_PARAMS', { message: '单次工作流批次最多支持 50 条条目，请分批创建。' })
  }
  // BILL-049: Enforce membership maxBatchSize on ALL batch creation entry points (including POST /api/projects)
  await assertWorkspaceBatchSizeAllowed(params.workspaceOwnerId, rawItems.length)
  const hydratedSeeds = await hydrateBatchItemSeeds(params.workspaceOwnerId, rawItems)
  const bindings = hydratedSeeds.length ? await initialSkillBindings(params.workspaceOwnerId, templateSnapshot) : {}

  const title = cleanText(params.input.title)
    || (hydratedSeeds.length > 0
      ? `${template.name} · ${hydratedSeeds[0].title}（${hydratedSeeds.length}条）`.slice(0, 191)
      : `${template.name} · 工作流批次`.slice(0, 191))

  const created = await prisma.batchRun.create({
    data: {
      userId: params.workspaceOwnerId,
      createdById: params.actorId,
      workId: cleanText(params.input.workId) || null,
      projectId,
      templateId: templateSnapshot.id,
      templateSnapshot: toJsonInput(templateSnapshot),
      title,
      track: templateSnapshot.track,
      runMode,
      status: 'draft',
      totalItems: hydratedSeeds.length,
      completedItems: 0,
      failedItems: 0,
      ...(hydratedSeeds.length > 0
        ? {
            items: {
              create: hydratedSeeds.map((seed, index) =>
                buildInitialBatchItemRecord({
                  bindings,
                  index,
                  title: seed.title,
                  inputPayload: seed.inputPayload,
                  templateSnapshot,
                }),
              ),
            },
          }
        : {}),
    },
    include: {
      items: { orderBy: { index: 'asc' } },
    },
  })

  if (validatedOverrides) {
    await syncProjectModelDefaults(projectId, modelConfig)
  }

  return mapBatchRunRow(created)
}

/**
 * Called by `POST /api/projects` when `creationMode === 'batch_workflow'` to seed
 * the project's initial 5-stage BatchRun. Supports empty draft workbench, video items,
 * pasted-script items, and legacy `initialProduct` config gracefully.
 */
export async function createInitialBatchRunForProject(params: {
  workspaceOwnerId: string
  actorId: string
  workId?: string | null
  projectId: string
  projectName: string
  config?: CreateInitialBatchRunForProjectInput | null
}): Promise<BatchRunDTO> {
  const config = params.config || {}
  const items: BatchRunItemSeedInput[] = []
  const configuredVideoAspectRatio =
    config.modelConfig?.videoAspectRatio && isValidVideoAspectRatioInput(config.modelConfig.videoAspectRatio)
      ? config.modelConfig.videoAspectRatio
      : undefined

  if (Array.isArray(config.items) && config.items.length > 0) {
    items.push(...config.items.slice(0, 50))
  } else if (
    cleanText(config.sourceVideoMaterialId)
    || cleanText(config.sourceVideoStorageKey)
    || cleanText(config.sourceVideoUrl)
    || cleanText(config.pastedScript, 200000)
  ) {
    items.push({
      title: cleanText(config.sourceVideoFileName) || params.projectName,
      input: normalizeBatchItemInputPayload({
        sourceVideoMaterialId: config.sourceVideoMaterialId ?? null,
        sourceVideoStorageKey: config.sourceVideoStorageKey ?? null,
        sourceVideoUrl: config.sourceVideoUrl ?? null,
        sourceVideoFileName: config.sourceVideoFileName ?? null,
        pastedScript: config.pastedScript ?? null,
        skipVideoAnalysis: Boolean(config.pastedScript && !config.sourceVideoStorageKey && !config.sourceVideoMaterialId),
        ...(config.skipScriptRewrite === true ? { skipScriptRewrite: true } : {}),
        ...(configuredVideoAspectRatio ? { aspectRatio: configuredVideoAspectRatio } : {}),
      }),
    })
  } else if (config.initialProduct && typeof config.initialProduct === 'object') {
    const prod = asRecord(config.initialProduct)
    const productName = cleanText(prod.productName)
    if (productName) {
      const sellingPoints = Array.isArray(prod.sellingPoints)
        ? prod.sellingPoints.map((s) => cleanText(s)).filter(Boolean)
        : []
      const angles = Array.isArray(config.hookAngles)
        ? config.hookAngles.map((a) => cleanText(a, 120)).filter(Boolean)
        : []
      const effectiveAngles = angles.length > 0 ? angles : [cleanText(prod.hookAngle, 120) || '强痛点反转开场']
      for (const angle of effectiveAngles.slice(0, 20)) {
        const scriptDraft = [
          `商品：${productName}`,
          sellingPoints.length > 0 ? `核心卖点：${sellingPoints.join(' / ')}` : '',
          `切入钩子：${angle}`,
          cleanText(prod.ctaText) ? `收口引导：${cleanText(prod.ctaText)}` : '',
        ].filter(Boolean).join('\n')
        items.push({
          title: `${productName} · ${angle.slice(0, 24)}`,
          input: normalizeBatchItemInputPayload({
            skipVideoAnalysis: true,
            pastedScript: scriptDraft,
            productName,
            sellingPoints,
            hookAngle: angle,
            ctaText: cleanText(prod.ctaText) || undefined,
            aspectRatio: (cleanText(prod.aspectRatio) || configuredVideoAspectRatio || '9:16') as BatchItemInputPayload['aspectRatio'],
          }),
        })
      }
    }
  }

  // Always seed 1 draft item on empty project workflow creation so users land directly on the Stage 1 dropzone/paste hero.
  if (items.length === 0) {
    items.push({
      title: cleanText(params.projectName, 120) || '视频 1',
      input: {
        sourceType: 'video',
        ...(configuredVideoAspectRatio ? { aspectRatio: configuredVideoAspectRatio } : {}),
      },
    })
  }

  return await createBatchRun({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    input: {
      projectId: params.projectId,
      workId: params.workId ?? null,
      templateId: config.templateId ?? null,
      track: config.track ?? null,
      title: cleanText(config.title) || `${params.projectName} · 5步工作流`,
      runMode: config.runMode,
      modelConfig: config.modelConfig ?? null,
      stageSkillOverrides: config.stageSkillOverrides ?? null,
      stageParams: config.stageParams ?? null,
      items,
    },
  })
}

export async function updateBatchRunModelConfig(params: {
  workspaceOwnerId: string
  actorId: string
  runId: string
  modelConfig: Partial<WorkflowModelConfig>
}): Promise<BatchRunDTO> {
  const existing = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }

  const mapped = mapBatchRunRow(existing)
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }
  const validatedPatch = validateModelConfigForViewer(params.modelConfig, viewer, mapped.modelConfig)
  const nextModelConfig = clampModelConfigForViewerCapabilities(
    normalizeWorkflowModelConfig(
      { ...mapped.modelConfig, ...validatedPatch },
      mapped.modelConfig,
    ),
    platformConfig,
    viewer,
  )
  const changedKeys = new Set<keyof WorkflowModelConfig>(
    (Object.keys(nextModelConfig) as Array<keyof WorkflowModelConfig>).filter(
      (key) => nextModelConfig[key] !== mapped.modelConfig[key],
    ),
  )

  const nextSnapshot: WorkflowTemplateSnapshot = {
    ...mapped.templateSnapshot,
    modelConfig: nextModelConfig,
  }

  const updated = await prisma.batchRun.update({
    where: { id: existing.id },
    data: {
      templateSnapshot: toJsonInput(nextSnapshot),
    },
    include: { items: { orderBy: { index: 'asc' } } },
  })

  await syncProjectModelDefaults(existing.projectId, nextModelConfig, { changedKeys })
  return mapBatchRunRow(updated)
}

export async function updateBatchRunStageConfig(params: {
  workspaceOwnerId: string
  runId: string
  stage: WorkflowStage
  patch: {
    skillId?: string | null
    skillSlug?: string | null
    gateMode?: WorkflowGateMode
    enabled?: boolean
    stageParams?: StageParams | null
  }
}): Promise<BatchRunDTO> {
  if (!isWorkflowStage(params.stage)) {
    throw new ApiError('INVALID_PARAMS', { message: `无效的阶段标识：${String(params.stage)}` })
  }
  const existing = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }

  const mapped = mapBatchRunRow(existing)
  let resolvedSkill: WorkflowSkillDTO | null = null
  if (stageUsesWorkflowSkill(params.stage) && (params.patch.skillId || params.patch.skillSlug)) {
    resolvedSkill = await resolveWorkflowSkill({
      workspaceOwnerId: params.workspaceOwnerId,
      skillId: params.patch.skillId,
      skillSlug: params.patch.skillSlug,
      track: mapped.track,
      stage: params.stage,
    })
  }

  const nextStages = mapped.templateSnapshot.stages.map((stg) => {
    if (stg.stage !== params.stage) return stg
    return {
      ...stg,
      ...(!stageUsesWorkflowSkill(params.stage)
        ? { skillId: null, skillSlug: '' }
        : resolvedSkill
          ? { skillId: resolvedSkill.id, skillSlug: resolvedSkill.slug }
          : {}),
      ...(params.patch.gateMode ? { gateMode: params.patch.gateMode } : {}),
      ...(typeof params.patch.enabled === 'boolean' ? { enabled: params.patch.enabled } : {}),
    }
  })

  const nextStageParams: WorkflowStageParamsMap = {
    ...mapped.templateSnapshot.stageParams,
    ...(params.patch.stageParams !== undefined
      ? {
          [params.stage]: {
            ...asRecord(mapped.templateSnapshot.stageParams[params.stage]),
            ...asRecord(params.patch.stageParams),
          } as StageParams,
        }
      : {}),
  }

  if (params.stage === 'storyboard' && params.patch.stageParams) {
    const error = pacingError(nextStageParams.storyboard ?? {})
    if (error) throw new ApiError('INVALID_PARAMS', { message: error })
  }
  const nextSnapshot: WorkflowTemplateSnapshot = {
    ...mapped.templateSnapshot,
    stages: nextStages,
    stageParams: nextStageParams,
  }

  const updated = await prisma.batchRun.update({
    where: { id: existing.id },
    data: {
      templateSnapshot: toJsonInput(nextSnapshot),
    },
    include: { items: { orderBy: { index: 'asc' } } },
  })

  return mapBatchRunRow(updated)
}

export async function updateBatchRun(params: {
  workspaceOwnerId: string
  actorId?: string
  runId: string
  input: UpdateBatchRunInput
}): Promise<BatchRunDTO> {
  const existing = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }

  const mapped = mapBatchRunRow(existing)
  const nextTitle = params.input.title !== undefined ? cleanText(params.input.title) : existing.title
  if (!nextTitle) throw new ApiError('INVALID_PARAMS', { message: '批次标题不能为空。' })

  const nextRunMode = params.input.runMode !== undefined
    ? (params.input.runMode === 'auto' ? 'auto' : 'gated')
    : existing.runMode

  const nextStatus = params.input.status !== undefined
    ? params.input.status
    : existing.status

  let nextSnapshot: WorkflowTemplateSnapshot = { ...mapped.templateSnapshot }
  let snapshotDirty = false
  let nextModelConfig = mapped.modelConfig
  let changedModelKeys: Set<keyof WorkflowModelConfig> | undefined

  if (params.input.modelConfig) {
    const platformConfig = getPlatformServiceConfigResponse()
    const viewer: ModelViewerContext = {
      userId: params.actorId || params.workspaceOwnerId,
      actorId: params.actorId || params.workspaceOwnerId,
      workspaceOwnerId: params.workspaceOwnerId,
    }
    const validatedPatch = validateModelConfigForViewer(params.input.modelConfig, viewer, mapped.modelConfig)
    nextModelConfig = clampModelConfigForViewerCapabilities(
      normalizeWorkflowModelConfig(
        { ...mapped.modelConfig, ...validatedPatch },
        mapped.modelConfig,
      ),
      platformConfig,
      viewer,
    )
    changedModelKeys = new Set<keyof WorkflowModelConfig>(
      (Object.keys(nextModelConfig) as Array<keyof WorkflowModelConfig>).filter(
        (key) => nextModelConfig[key] !== mapped.modelConfig[key],
      ),
    )
    nextSnapshot = { ...nextSnapshot, modelConfig: nextModelConfig }
    snapshotDirty = true
  }

  if (params.input.stageSkillOverrides) {
    const nextStages = await applyStageSkillOverridesToTemplate({
      workspaceOwnerId: params.workspaceOwnerId,
      template: nextSnapshot,
      overrides: params.input.stageSkillOverrides,
    })
    nextSnapshot = { ...nextSnapshot, stages: nextStages }
    snapshotDirty = true
  }

  if (params.input.stageGateOverrides) {
    const gateOverrides = params.input.stageGateOverrides
    nextSnapshot = {
      ...nextSnapshot,
      stages: nextSnapshot.stages.map((stg) => {
        const overrideGate = gateOverrides[stg.stage]
        return overrideGate === 'auto' || overrideGate === 'manual_review'
          ? { ...stg, gateMode: overrideGate }
          : stg
      }),
    }
    snapshotDirty = true
  }

  if (params.input.stageParams) {
    const mergedParams: WorkflowStageParamsMap = { ...nextSnapshot.stageParams }
    for (const stage of WORKFLOW_STAGES) {
      const incoming = params.input.stageParams[stage]
      if (incoming && typeof incoming === 'object') {
        mergedParams[stage] = {
          ...asRecord(mergedParams[stage]),
          ...asRecord(incoming),
        } as StageParams
      }
    }
    if (params.input.stageParams.storyboard) {
      const error = pacingError(mergedParams.storyboard ?? {})
      if (error) throw new ApiError('INVALID_PARAMS', { message: error })
    }
    nextSnapshot = { ...nextSnapshot, stageParams: mergedParams }
    snapshotDirty = true
  }

  const updated = await prisma.batchRun.update({
    where: { id: existing.id },
    data: {
      title: nextTitle,
      runMode: nextRunMode,
      status: nextStatus,
      ...(snapshotDirty ? { templateSnapshot: toJsonInput(nextSnapshot) } : {}),
    },
    include: {
      items: { orderBy: { index: 'asc' } },
    },
  })

  if (params.input.modelConfig) {
    await syncProjectModelDefaults(existing.projectId, nextModelConfig, { changedKeys: changedModelKeys })
  }

  return mapBatchRunRow(updated)
}

export async function addItemsToBatchRun(params: {
  workspaceOwnerId: string
  runId: string
  items: BatchRunItemSeedInput[]
}): Promise<{ run: BatchRunDTO; addedItems: BatchItemDTO[] }> {
  const existing = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请至少提供 1 条要添加的视频或剧本文本条目。' })
  }
  if (existing.items.length + params.items.length > 50) {
    throw new ApiError('INVALID_PARAMS', { message: '单个工作流批次最多包含 50 条条目。' })
  }
  await assertWorkspaceBatchSizeAllowed(params.workspaceOwnerId, existing.items.length + params.items.length)

  const mappedRun = mapBatchRunRow(existing)
  const hydratedSeeds = await hydrateBatchItemSeeds(params.workspaceOwnerId, params.items)
  const bindings = await initialSkillBindings(params.workspaceOwnerId, mappedRun.templateSnapshot)

  const createdRows = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // BILL-049: Serialize concurrent POST /items against the parent batch_runs row and re-check total count
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM batch_runs WHERE id = ${existing.id} FOR UPDATE`)
    }
    const currentCount = typeof tx.batchItem?.count === 'function'
      ? await tx.batchItem.count({ where: { batchRunId: existing.id } })
      : existing.items.length
    if (currentCount + hydratedSeeds.length > 50) {
      throw new ApiError('INVALID_PARAMS', { message: '单个工作流批次最多包含 50 条条目。' })
    }
    await assertWorkspaceBatchSizeAllowed(params.workspaceOwnerId, currentCount + hydratedSeeds.length)
    const maxIndexRows = typeof tx.batchItem?.findMany === 'function'
      ? await tx.batchItem.findMany({ where: { batchRunId: existing.id }, orderBy: { index: 'desc' }, take: 1, select: { index: true } })
      : []
    const startIndex = maxIndexRows[0]
      ? maxIndexRows[0].index + 1
      : (mappedRun.items || []).reduce((max, row) => Math.max(max, row.index), -1) + 1

    const inserted = []
    for (let i = 0; i < hydratedSeeds.length; i += 1) {
      const seed = hydratedSeeds[i]
      const record = buildInitialBatchItemRecord({
        bindings,
        index: startIndex + i,
        title: seed.title,
        inputPayload: seed.inputPayload,
        templateSnapshot: mappedRun.templateSnapshot,
      })
      const createdRow = await tx.batchItem.create({
        data: {
          batchRunId: existing.id,
          ...record,
        },
      })
      inserted.push(createdRow)
    }
    return inserted
  })

  const updatedRun = (await recomputeBatchRunSummary(existing.id)) || mappedRun
  return {
    run: updatedRun,
    addedItems: createdRows.map(mapBatchItemRow),
  }
}

export async function removeBatchItem(params: {
  workspaceOwnerId: string
  runId: string
  itemId: string
}): Promise<{ deleted: true; id: string; run: BatchRunDTO }> {
  const run = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    select: { id: true },
  })
  if (!run) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const item = await prisma.batchItem.findFirst({
    where: { id: params.itemId, batchRunId: run.id },
    select: { id: true },
  })
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }

  await prisma.batchItem.delete({ where: { id: item.id } })
  const updatedRun = await recomputeBatchRunSummary(run.id)
  if (!updatedRun) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在。' })
  }
  return { deleted: true, id: item.id, run: updatedRun }
}

export async function deleteBatchRun(params: {
  workspaceOwnerId: string
  runId: string
}): Promise<{ deleted: true; id: string }> {
  const existing = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.runId, userId: params.workspaceOwnerId },
    select: { id: true },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权删除。' })
  }
  const archived = await prisma.batchRun.updateMany({
    where: { id: existing.id, userId: params.workspaceOwnerId, deletedAt: null, status: { not: 'running' },
      items: { none: { OR: [{ status: 'running' }, { executionKey: { not: null } }] } } },
    data: { deletedAt: new Date() },
  })
  if (!archived.count) throw new ApiError('CONFLICT', { message: '请刷新并等待生成结束后再移入回收站。' })
  return { deleted: true, id: existing.id }
}

/**
 * Recomputes aggregate counts and run status from current item statuses.
 */
export async function recomputeBatchRunSummary(runId: string): Promise<BatchRunDTO | null> {
  const run = await prisma.batchRun.findUnique({
    where: { id: runId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!run) return null

  const mappedRun = mapBatchRunRow(run)
  const mappedItems = mappedRun.items || []
  const totalItems = mappedItems.length
  const completedItems = mappedItems.filter((item) => item.status === 'completed').length
  const failedItems = mappedItems.filter((item) => item.status === 'failed').length
  const waitingReviewItems = mappedItems.filter((item) => item.status === 'waiting_review').length
  const runningItems = mappedItems.filter((item) => item.status === 'running').length

  let nextStatus: BatchRunStatus = run.status as BatchRunStatus
  if (run.status !== 'paused') {
    if (totalItems > 0 && completedItems === totalItems) {
      nextStatus = 'completed'
    } else if (runningItems > 0) {
      nextStatus = 'running'
    } else if (waitingReviewItems > 0) {
      nextStatus = 'waiting_review'
    } else if (failedItems > 0 && completedItems + failedItems === totalItems) {
      nextStatus = 'failed'
    } else if (completedItems > 0 || failedItems > 0) {
      nextStatus = 'running'
    } else {
      nextStatus = 'draft'
    }
  }

  const updated = await prisma.batchRun.update({
    where: { id: run.id },
    data: {
      totalItems,
      completedItems,
      failedItems,
      status: nextStatus,
    },
    include: { items: { orderBy: { index: 'asc' } } },
  })

  return mapBatchRunRow(updated)
}
