/**
 * 5-Stage Skill-Pluggable Video Workflow Execution Engine.
 *
 * Stages:
 *   S1 script_analysis  -> Volcengine Ark video understanding OR pasted-script skip-in
 *   S2 script_rewrite   -> Viewer-validated LLM rewrite with Skill + StageParams
 *   S3 asset_extraction -> S3A LLM asset extraction (<=900 char prompt clamp + workspace material auto-reuse)
 *                          + S3B real `TASK_TYPE.TOOLBOX_IMAGE` batch/single image generation + voice/material binding
 *   S4 storyboard       -> Capability-aware LLM storyboard (@AssetName mentions, auto-forbidding unsupported firstlastframe)
 *   S5 video_gen        -> Real `TASK_TYPE.TOOLBOX_VIDEO` multi-take generation (proper inputMode, @mention names/aliases,
 *                          auto character voice audio attachment, inputVideoSeconds) + take selection
 *
 * Also provides:
 * - `syncBatchItemTaskStatuses`: syncs BOTH S3 TOOLBOX_IMAGE and S5 TOOLBOX_VIDEO tasks
 * - `markDownstreamStagesStale`: locks S1..K-1 and marks downstream S(K+1)..S5 stale while preserving outputs
 * - `runStageSkillTrial`: executes stage K with draft Skill overrides against locked upstream without overwriting outputs
 * - `refineWorkflowSkillWithAi`: AI-assisted admin Skill refinement returning `SkillRefineProposal`
 * - `advanceBatchRun`: supports both `gated` and `auto` execution with `hasPendingAsyncTasks`
 */

import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/api-errors'
import { getAccountActorContext, withTaskQuotaContext } from '@/lib/account/request-context'
import * as configService from '@/lib/config-service'
import { DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY } from '@/lib/workflow-concurrency'
import { withUserConcurrencyGate } from '@/lib/workers/user-concurrency-gate'
import { BillingOperationError, InsufficientBalanceError } from '@/lib/billing/errors'
import { withTextBilling } from '@/lib/billing/service'
import { resolveModelDisplayNameMapForKeys } from './model-display-names'
import { workflowErrorText } from './workflow-error-text'
import { resolveModelSelection } from '@/lib/api-config'
import { selectSkillSource, stageSource } from './skill-source'
import { stagedChecks } from './rewrite-gates'
import { cleanDialogueTags, continuityWarnings, outlineWarnings } from './rewrite-continuity'
import { archiveRewrite, revisionPlan, type RevisionResult } from './rewrite-revision'
import { compareDialogue, continuityPlan, hasValidStagingPlan, normalizeBibleStructure, parseReview, reviewKey, reviewPrompt, sourceText, type RewriteReview } from './rewrite-review'
import { boardHistory, boardKey, currentBoardWarnings, checkBoardRequest, checkRule, directionRules, fixRule, patchedShots, planRule, readChecks, readDirections, recheckDirectionPlan, readFixes, type BoardReview } from './board-direction'
import { verifyPackageShots } from './board-speech'
import { PackageFormatError } from './skill-output'
import { boardContract } from './skill-guide'
import { clipPlan, distributeTarget, pacingError, pacingInstruction } from './board-pacing'
import { StrictBoardError, groupedConflict, boardSource, fitTime, modeFor, modeInstruction, modes, promptCamera, verifyStrictShots } from './board-source'
import { activeRewrite, assetIdentities, resolveReuse, scriptIdentity } from './stage-integrity'
import { runSteps } from './skill-steps'
import { stageEngine, requiredReferences } from './stage-engine'
import { shotVersion, takeMatch, usableMatch, currentVideoCounts, reviewableHistory, type HistorySelection } from './video-version'
import { serverMaterials } from './server-materials'
import { isReverseLocation, needsBatchImage, removableImageLessIds } from './asset-safety'
import { requiresPacingReview, checkedPrompt, checkRefinement, refinementKey, type RefineRequest, type RefinementChange } from './shot-refinement'
import { editRefinement, refinementStore } from './refinement-store'
import { fullRefinementPrompt, refineShots, startRefinement } from './refine-shots'
import { keepReviewedOutput, restoreReviewedOutput } from './package-attempt'
import { outlineText, parseArtifact } from './skill-artifact'
import { originalProducts, hasCommerceSignal, preservationPrompt, safeRewriteChange, verifyProducts, ProductProtectionError } from './product-protection'
import {
  recoverPendingBibleProtection,
  restoreBibleProtectedPropMap,
  type GateResolutionMode,
} from './stage2-gate-recovery'
import {
  attachPackageUsageToError,
  auditStage,
  consumePackageUsageFromError,
  currentPackageSession,
  isNonRetryablePackageError,
  isPackagePauseError,
  packagePrompt,
  packageContextKey,
  PackageResumeError,
  preparePackageSession,
  runPackageRequest,
} from './package-agent'
import { getCompletionContent } from '@/lib/llm-client'
import { runModelGatewayTextCompletion } from '@/lib/model-gateway/llm'
import { safeParseJsonObject } from '@/lib/json-repair'
import { legacyBoardRecovery, type LegacyBoardCheckpoint } from './legacy-board-checkpoint'
import { inlineAssetPrompt, isSkillToolText } from './asset-json-prompt'
import { withInternalLLMStreamCallbacks } from '@/lib/llm-observe/internal-stream-context'
import { NORI_DEFAULT_MODEL_KEYS, resolveRuntimeModelKey } from '@/lib/nori-model-catalog'
import { isTeamModelKey } from '@/lib/platform-services/team-model-mappings-contract'
import { getPlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  listSelectableModelsForViewer,
  resolveModelKeyForViewer,
  type ModelViewerContext,
} from '@/lib/platform-services/model-selection'
import {
  getCapabilityOptionFields,
  resolveBuiltinCapabilitiesByModelKey,
} from '@/lib/model-capabilities/lookup'
import type { ModelCapabilities } from '@/lib/model-config-contract'
import {
  readMediaDurationSeconds,
  resolveCanvasGenerationInputSchema,
  type CanvasReferenceMediaSummary,
} from '@/lib/canvas/generation-input-schema'
import {
  isBopbopModelKey,
  isBopbopSeedanceVideoModelKey,
  isOpenLuxImageModelKey,
  resolveVideoModelSurfaceFlags,
} from '@/lib/canvas/generator-options'
import {
  frameosAssetAliasesFromMetadata,
  frameosAssetCategoryFromMetadata,
  normalizeFrameosAssetCategory,
} from '@/lib/frameos/material-category'
import { isVoiceClipMaterial } from '@/lib/frameos/material-inherit'
import { characterVoiceMaterialId } from '@/lib/frameos/character-voice-reference'
import { syncWorkflowVoice, type VoiceLibraryConsent } from './voice-library'
import type { AuthSession } from '@/lib/api-auth'
import { ensureFrameosReferenceMediaDurations } from '@/lib/frameos/reference-media-duration'
import {
  createBarePromptNameMatcher,
  findQuotedDialogueRanges,
  isInsideQuotedDialogue,
  scanPromptMentions,
} from '@/lib/prompt-mentions'
import {
  compileWorkflowVideoPrompt,
  resolveVideoReferenceSyntax,
  type SeedanceMentionReference,
  type SeedancePromptAssetKind,
} from '@/lib/novel-promotion/seedance-prompt-assets'
import { resolveWanPromptExtend } from '@/lib/video/wan-prompt-extend'
import { submitTask } from '@/lib/task/submitter'
import { TASK_STATUS, TASK_TYPE } from '@/lib/task/types'
import { workspaceUserWhere } from '@/lib/collaboration/access'
import {
  clampImageAspectRatioForCapabilities,
  getWorkflowSkillById,
  mapBatchItemRow,
  mapBatchRunRow,
  recomputeBatchRunSummary,
  resolveWorkflowSkill,
} from './service'
import {
  readBatchItemRow,
  updateBatchItemForUser,
  updateBatchItemWithRetry,
  type BatchItemRow,
} from './item-store'
import {
  assertNormalizedWorkflowArtifact,
  assertStoryboardCoverage,
  assertStrictWorkflowArtifact,
  buildQcCorrectionPrompt,
  evaluateWorkflowQuality,
  normalizeWorkflowQcReport,
  WORKFLOW_LONG_VIDEO_STAGE_TIMEOUT_MS,
  WORKFLOW_STAGE_TIMEOUT_MS,
  WORKFLOW_MAX_SHOTS,
} from './quality'
import { analyzeStorageVideoForStage1 } from './long-video-understanding'
import { fillMissingBeatLocations } from './s1-script-common'
import { standardizePastedScriptWithLlm } from './s1-text-script'
import { resolveEffectiveWorkflowVisualStyle } from './visual-styles'
import {
  DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC,
  DEFAULT_WORKFLOW_MODEL_CONFIG,
  LOCATION_REVERSE_ANGLE_PROMPT,
  WORKFLOW_STAGES,
  WORKFLOW_STAGE_META,
  WORKFLOW_TARGET_DURATION_MAX_SEC,
  WORKFLOW_TARGET_DURATION_MIN_SEC,
  truncateRawAnalysisText,
  clampImagePrompt,
  formatBeatDialogueForScript,
  formatRewrittenScriptSegments,
  getNextWorkflowStage,
  getStageIndex,
  hasBatchRunPendingAsyncTasks,
  isNamedCharacterSpeaker,
  isWorkflowStage,
  normalizeBatchItemInputPayload,
  normalizeScriptDialogueLines,
  normalizeImageAspectRatio,
  normalizeVideoAspectRatio,
  resolveStage2TargetDuration,
  normalizeVideoInputMode,
  normalizeVideoUnderstandingModel,
  reconcileShotAssetMentions,
  stageUsesWorkflowSkill,
  stripAssetMentionsInDialogue,
  syncBeatDialogueFields,
  type AdvanceBatchRunResult,
  type AssetExtractionStageParams,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchItemStageOutputs,
  type BatchItemStatus,
  type BatchRunDTO,
  type BatchRunMode,
  type BatchStageState,
  type WorkflowStageUsage,
  type ImageAspectRatio,
  type ImageQualityLevel,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type OriginalScriptChapter,
  type RewrittenScriptArtifact,
  type RewrittenScriptScene,
  type RunStageSkillTrialResult,
  type ScriptAnalysisStageParams,
  type ScriptRewriteStageParams,
  type SkillRefineProposal,
  type StageParams,
  type StageSkillDraftPatch,
  type StoryboardArtifact,
  type StoryboardShotItem,
  type StoryboardStageParams,
  type VideoAspectRatio,
  type VideoGenArtifact,
  type VideoGenShotEntry,
  type VideoGenShotOverride,
  type VideoGenStageParams,
  type VideoInputMode,
  type VideoShotTake,
  type VideoTakeStatus,
  type WorkflowAssetImageStatus,
  type WorkflowAssetImageVersion,
  type WorkflowAssetItem,
  type WorkflowAssetKind,
  type WorkflowModelConfig,
  type WorkflowSkillDTO,
  type WorkflowSkillFewShotExample,
  type WorkflowSkillModelPreferences,
  type WorkflowSkillPackage,
  type WorkflowSkillQcRules,
  type WorkflowStage,
  type WorkflowTemplateStageConfig,
} from './types'
import { addUsage, buildStageCostPatch } from './cost-estimate'
import {
  compileSkillSystemPromptForLlm,
  normalizeSkillPackage,
  resolveSkillPackage,
  trySyncStructuredAssetsFromPackage,
} from './skill-package'
import {
  runCompletionWithSkillToolLoop,
  shouldAttachSkillTools,
} from './skill-tool-runtime'

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function cleanText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.map((v) => cleanText(v)).filter(Boolean)))
}

function toNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue
}

function mergeOptionalRecord<T extends Record<string, unknown>>(
  base: T | null | undefined,
  patch: T | null | undefined,
): T | null {
  if (patch === null) return null
  if (!patch) return base ?? null
  const merged: Record<string, unknown> = { ...(base || {}) }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) {
      delete merged[key]
    } else {
      merged[key] = value
    }
  }
  return Object.keys(merged).length > 0 ? (merged as T) : null
}

type SkillPromptBuildMode = 'auto' | 'progressive_tools' | 'inline'

function buildSystemPromptWithExamples(
  skill: Pick<WorkflowSkillDTO, 'systemPrompt' | 'fewShotExamples'> & Partial<WorkflowSkillDTO>,
  options: { mode?: SkillPromptBuildMode } = {},
): string {
  const pkg = skill.skillPackage
  if (currentPackageSession(skill as WorkflowSkillDTO)?.audit.contractVersion) {
    // The session appends the original package once, with the actual read-only tool set.
    return [
      `当前阶段：${skill.stage}`,
      skill.stage==='script_rewrite' ? '改编正文交付 scenes，每行使用 sceneIndex、location、beat、visualAction、dialogue、voiceover、durationSec，保留来源编号 sourceBeatId。本轮若为总纲或审核，以该步骤的专用字段为准。' : '',
      skill.stage==='asset_extraction' ? '资产交付 items，每行使用 id、kind（character/location/prop）、name 和 imagePrompt。衍生形态引用主体 sourceAssetId。角色可填写 voiceProfile。' : '',
      skill.outputSchema ? `安装包输出结构：${JSON.stringify(skill.outputSchema)}` : '',
      skill.qcRules?.checklist?.length ? `交付前自查：${JSON.stringify(skill.qcRules.checklist)}` : '',
      skill.fewShotExamples?.length && !pkg?.files['assets/few-shot-examples.json'] ? `包内示例仅供参考：${JSON.stringify(skill.fewShotExamples)}` : '',
    ].filter(Boolean).join('\n')
  }
  if (skill.executionSource !== 'system_prompt' && (pkg || (options.mode && skill.slug && skill.stage))) {
    const fullSkill = {
      slug: skill.slug || 'custom-skill',
      name: skill.name || 'Skill',
      track: skill.track || 'short_drama_commerce',
      stage: skill.stage || 'script_analysis',
      version: skill.version ?? 1,
      description: skill.description ?? null,
      systemPrompt: skill.systemPrompt || '',
      fewShotExamples: skill.fewShotExamples ?? [],
      outputSchema: skill.outputSchema ?? null,
      qcRules: skill.qcRules ?? null,
      modelPreferences: skill.modelPreferences ?? null,
      skillPackage: pkg ?? null,
    }
    const resolvedPkg = resolveSkillPackage(fullSkill)
    const mode =
      options.mode === 'inline'
        ? 'inline'
        : options.mode === 'progressive_tools'
          ? 'progressive_tools'
          : (shouldAttachSkillTools(resolvedPkg) ? 'progressive_tools' : 'inline')
    return compileSkillSystemPromptForLlm(fullSkill, { mode })
  }

  const sections: string[] = [skill.systemPrompt]
  const checklist = Array.isArray(skill.qcRules?.checklist)
    ? skill.qcRules.checklist.map((entry) => cleanText(entry)).filter(Boolean)
    : []
  if (checklist.length > 0) {
    sections.push(`---\n质量自查清单（请在输出前逐项确认）：\n${checklist.map((item, idx) => `${idx + 1}. ${item}`).join('\n')}`)
  }
  if (skill.fewShotExamples && skill.fewShotExamples.length > 0) {
    const examplesBlock = skill.fewShotExamples
      .map((ex, idx) => `### 示例 ${idx + 1}：${ex.title}\n输入：${ex.input}\n输出：\n${ex.output}`)
      .join('\n\n')
    sections.push(`---\n参考高质量范例：\n${examplesBlock}`)
  }
  if (skill.outputSchema && Object.keys(skill.outputSchema).length > 0) {
    sections.push(`---\n输出 JSON Schema 约束：\n${JSON.stringify(skill.outputSchema, null, 2)}`)
  }
  return sections.join('\n\n')
}

const ASSET_IMAGE_PROMPT_MAX_CHARS = 900
const MEDIA_SUBMIT_CONCURRENCY = 4
export const STAGE4_PARALLEL_CHUNK_CONCURRENCY = 8

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  worker: (value: T) => Promise<R>,
  concurrency = MEDIA_SUBMIT_CONCURRENCY,
): Promise<R[]> {
  if (values.length === 0) return []
  const results = new Array<R>(values.length)
  let cursor = 0
  let halted = false
  let hasError = false
  let firstError: unknown = null
  let pauseError: unknown = null
  async function consume(): Promise<void> {
    while (!halted && cursor < values.length) {
      const index = cursor++
      try {
        results[index] = await worker(values[index])
      } catch (err) {
        halted = true
        if (!hasError) {
          hasError = true
          firstError = err
        }
        if (pauseError === null && isPackagePauseError(err)) {
          pauseError = err
        }
      }
    }
  }
  const limit = Math.max(1, Math.min(concurrency, values.length))
  await Promise.all(Array.from({ length: limit }, consume))
  if (pauseError !== null) throw pauseError
  if (hasError) throw firstError
  return results
}

async function runAllSettledOrThrow<T>(tasks: ReadonlyArray<Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled(tasks)
  const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (rejected.length > 0) {
    const pauseErr = rejected.find((r) => isPackagePauseError(r.reason))
    throw pauseErr ? pauseErr.reason : rejected[0].reason
  }
  return settled.map((r) => (r as PromiseFulfilledResult<T>).value)
}

function mergeSkillWithDraftPatch(
  baseSkill: WorkflowSkillDTO,
  patch?: StageSkillDraftPatch | null,
): WorkflowSkillDTO {
  if (!patch) return baseSkill
  const nextName = cleanText(patch.name, baseSkill.name)
  const mergedPackage: WorkflowSkillPackage | null | undefined = patch.skillPackage
    ? normalizeSkillPackage(patch.skillPackage, {
        slug: baseSkill.slug,
        name: nextName,
        track: baseSkill.track,
        stage: baseSkill.stage,
        version: baseSkill.version,
        description: baseSkill.description,
        systemPrompt: typeof patch.systemPrompt === 'string' && patch.systemPrompt.trim()
          ? patch.systemPrompt.trim()
          : baseSkill.systemPrompt,
      })
    : baseSkill.skillPackage
  const patchedPrompt = typeof patch.systemPrompt === 'string' && patch.systemPrompt.trim()
    ? patch.systemPrompt.trim()
    : (patch.skillPackage && mergedPackage ? mergedPackage.instructions : baseSkill.systemPrompt)

  return {
    ...baseSkill,
    name: nextName,
    systemPrompt: patchedPrompt,
    fewShotExamples: Array.isArray(patch.fewShotExamples) ? patch.fewShotExamples : baseSkill.fewShotExamples,
    qcRules: patch.qcRules !== undefined
      ? mergeOptionalRecord(baseSkill.qcRules as Record<string, unknown> | null, patch.qcRules as Record<string, unknown> | null) as WorkflowSkillQcRules | null
      : baseSkill.qcRules,
    modelPreferences: patch.modelPreferences !== undefined
      ? mergeOptionalRecord(baseSkill.modelPreferences as Record<string, unknown> | null, patch.modelPreferences as Record<string, unknown> | null) as WorkflowSkillModelPreferences | null
      : baseSkill.modelPreferences,
    ...(mergedPackage !== undefined ? { skillPackage: mergedPackage } : {}),
  }
}

// ============================================================
// Viewer-Validated Model & Capability Helpers (exported for tests)
// ============================================================

function resolvePlatformDefaultForExecutor(
  platformConfig: ReturnType<typeof getPlatformServiceConfigResponse>,
  type: 'llm' | 'image' | 'video',
  viewer: ModelViewerContext,
): string | undefined {
  const routes = Array.isArray(platformConfig?.catalogRoutes) ? platformConfig.catalogRoutes : []
  const explicitDefault = routes.find((route) => route.type === type && route.isDefault === true && route.enabled)
  if (explicitDefault) {
    const checked = resolveModelKeyForViewer(platformConfig, explicitDefault.key, type, viewer)
    if (checked.allowed) return checked.modelKey
  }
  const selectable = listSelectableModelsForViewer(platformConfig, type, viewer)
  return selectable[0]?.modelKey || undefined
}

export function resolveStageVideoModelPriority(input: {
  overrideModelKey?: string | null
  stageModelKey?: string | null
  userSelectedVideoModelKey?: string | null
  platformDefaultVideoModelKey?: string | null
  skillVideoModelKey?: string | null
}): { requestedModelKey: string | undefined; explicitRequested: boolean } {
  const overrideKey = cleanText(input.overrideModelKey)
  const stageKey = cleanText(input.stageModelKey)
  const userKey = cleanText(input.userSelectedVideoModelKey)
  const platformKey = cleanText(input.platformDefaultVideoModelKey)
  const skillKey = cleanText(input.skillVideoModelKey)
  return {
    requestedModelKey: overrideKey || stageKey || userKey || platformKey || skillKey || undefined,
    explicitRequested: Boolean(overrideKey || stageKey),
  }
}

export function resolveStageLlmModelPriority(input: {
  stageModelOverride?: string | null
  userSelectedTextModelKey?: string | null
  platformDefaultLlmModelKey?: string | null
  skillLlmModelKey?: string | null
}): { requestedModelKey: string | undefined; explicitRequested: boolean } {
  const stageKey = cleanText(input.stageModelOverride)
  const userKey = cleanText(input.userSelectedTextModelKey)
  const platformKey = cleanText(input.platformDefaultLlmModelKey)
  const skillKey = cleanText(input.skillLlmModelKey)
  return {
    requestedModelKey: stageKey || userKey || platformKey || skillKey || undefined,
    explicitRequested: Boolean(stageKey),
  }
}

async function resolveValidatedModelForStage(params: {
  workspaceOwnerId: string
  actorId: string
  requestedModelKey?: string | null
  explicitRequested?: boolean
  type: 'llm' | 'image' | 'video'
}): Promise<{ modelKey: string; displayName: string; runtimeModelKey: string; actualModelKey: string }> {
  const platformConfig = getPlatformServiceConfigResponse()
  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }
  const typeLabel = params.type === 'llm' ? '文本' : params.type === 'image' ? '图片' : '视频'
  const fallbackDefault = resolvePlatformDefaultForExecutor(platformConfig, params.type, viewer)
    || NORI_DEFAULT_MODEL_KEYS[params.type]
  const candidate = cleanText(params.requestedModelKey) || fallbackDefault

  let chosenModelKey = candidate
  let chosenRuntimeKey = candidate

  const access = resolveModelKeyForViewer(platformConfig, candidate, params.type, viewer)
  if (access.allowed) {
    chosenModelKey = access.modelKey
    chosenRuntimeKey = access.runtimeModelKey
  } else {
    if (params.explicitRequested) {
      throw new ApiError('MODEL_UNAVAILABLE', { message: `所选${typeLabel}模型不可用：${access.reason}` })
    }
    const selectable = listSelectableModelsForViewer(platformConfig, params.type, viewer)
    if (selectable.length === 0) {
      throw new ApiError('MODEL_UNAVAILABLE', { message: `当前账号没有可用的${typeLabel}模型，请检查平台模型与 API Key 配置。` })
    }
    chosenModelKey = selectable[0].modelKey
    chosenRuntimeKey = selectable[0].runtimeModelKey
  }

  const names = resolveModelDisplayNameMapForKeys(platformConfig, [chosenModelKey], {
    viewer, runWorkspaceOwnerId: params.workspaceOwnerId, runCreatedById: params.actorId,
  })
  const displayName = names[chosenModelKey] || `所选${typeLabel}模型`
  try {
    const selection = await resolveModelSelection(params.workspaceOwnerId, chosenModelKey, params.type, viewer)
    return {
      displayName,
      modelKey: chosenModelKey,
      runtimeModelKey: chosenRuntimeKey || selection.modelKey,
      actualModelKey: selection.modelKey,
    }
  } catch {
    throw new ApiError('MODEL_UNAVAILABLE', {
      message: `无法解析${typeLabel}模型（${displayName}），请检查模型配置。`,
    })
  }
}

function resolveEffectiveRuntimeVideoModelKey(
  resolved: { modelKey: string; runtimeModelKey?: string | null; actualModelKey?: string | null },
  viewer?: ModelViewerContext,
): string {
  const actual = cleanText(resolved.actualModelKey)
  const runtime = cleanText(resolved.runtimeModelKey)
  const raw = cleanText(resolved.modelKey)
  if (actual) {
    const resolvedActual = cleanText(resolveRuntimeModelKey(actual, viewer))
    if (resolvedActual && !isTeamModelKey(resolvedActual)) return resolvedActual
    if (!isTeamModelKey(actual)) return actual
  }
  if (runtime) {
    const resolvedRuntime = cleanText(resolveRuntimeModelKey(runtime, viewer))
    if (resolvedRuntime && !isTeamModelKey(resolvedRuntime)) return resolvedRuntime
    if (!isTeamModelKey(runtime)) return runtime
  }
  if (raw) {
    const resolvedRaw = cleanText(resolveRuntimeModelKey(raw, viewer))
    if (resolvedRaw && !isTeamModelKey(resolvedRaw)) return resolvedRaw
  }
  return runtime || actual || raw
}

export interface VideoCapabilitiesSummary {
  supportsFirstLastFrame: boolean
  supportsFirstFrame: boolean
  supportsAdaptiveAspectRatio: boolean
  aspectRatioOptions: string[]
  durationRange: { min: number; max: number; allowed: number[] }
  resolutionOptions: string[]
  supportsGenerateAudio: boolean
  maxImages: number
  maxVideos: number
  maxAudios: number
}

export function resolveVideoCapabilitiesSummary(actualVideoModelKey: string): VideoCapabilitiesSummary {
  const runtimeKey = resolveRuntimeModelKey(actualVideoModelKey) || actualVideoModelKey
  const capabilities = resolveBuiltinCapabilitiesByModelKey('video', runtimeKey)
  const fields = getCapabilityOptionFields('video', capabilities)
  const inputSchema = resolveCanvasGenerationInputSchema('video', capabilities)
  const surfaceFlags = resolveVideoModelSurfaceFlags(runtimeKey)

  const durationNums = Array.isArray(fields.duration)
    ? fields.duration
        .map((v) => Number(v))
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => a - b)
    : []
  const allowed = durationNums.length > 0 ? durationNums : [4, 5, 6, 7, 8, 9, 10, 11, 12, 15]
  const resolutionOptions = Array.isArray(fields.resolution)
    ? fields.resolution.filter((v): v is string => typeof v === 'string')
    : ['480p', '720p', '1080p']
  const rawAspectRatios = Array.isArray(fields.aspectRatio)
    ? fields.aspectRatio.filter((v): v is string => typeof v === 'string')
    : []
  const aspectRatioOptions = surfaceFlags.supportsAdaptiveAspectRatio
    ? rawAspectRatios
    : rawAspectRatios.filter((v) => v !== 'adaptive')

  const generationModes = Array.isArray(fields.generationMode)
    ? fields.generationMode.filter((v): v is string => typeof v === 'string')
    : null
  const supportsFirstLastFrame =
    capabilities?.video?.firstlastframe === true
    && (!generationModes || generationModes.includes('firstlastframe'))

  const isBopbop = isBopbopModelKey(runtimeKey) || isBopbopModelKey(actualVideoModelKey)
  const supportsGenerateAudio = !isBopbop && capabilities?.video?.supportGenerateAudio !== false

  return {
    supportsFirstLastFrame,
    supportsFirstFrame: surfaceFlags.supportsFirstFrame,
    supportsAdaptiveAspectRatio: surfaceFlags.supportsAdaptiveAspectRatio,
    aspectRatioOptions,
    durationRange: {
      min: allowed[0] ?? 4,
      max: allowed[allowed.length - 1] ?? DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC,
      allowed,
    },
    resolutionOptions,
    supportsGenerateAudio,
    maxImages: inputSchema.image.max,
    maxVideos: inputSchema.video.max,
    maxAudios: inputSchema.audio.max,
  }
}

export function pickClosestAllowedDuration(desired: number, allowed: readonly number[]): number {
  if (allowed.length === 0) return Math.max(4, Math.min(DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC, Math.round(desired || 5)))
  const target = Number.isFinite(desired) ? desired : 5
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

/**
 * Resolves provider-valid image generation options from capability catalog
 * (e.g. OpenLux pixel sizes `1024x1536`/`1536x1024`/`1024x1024` vs Huimengi `1K`/`2K`).
 */
export function resolveImageGenerationOptionsForCapabilities(params: {
  modelKey?: string
  capabilities?: ModelCapabilities
  preferredResolution?: string | null
  preferredQuality?: ImageQualityLevel | null
  aspectRatio: Exclude<ImageAspectRatio, 'auto'> | VideoAspectRatio
}): { aspectRatio: Exclude<ImageAspectRatio, 'auto'>; resolution?: string; quality?: ImageQualityLevel } {
  const fields = getCapabilityOptionFields('image', params.capabilities)
  // Never pass video-only 'adaptive' or unsupported image ratios (e.g. 21:9 on GPT Image) to the provider.
  const resolvedAspectRatio = clampImageAspectRatioForCapabilities({
    modelKey: params.modelKey,
    capabilities: params.capabilities,
    aspectRatio: params.aspectRatio,
  })

  const allowedResolutions = Array.isArray(fields.resolution)
    ? fields.resolution.filter((v): v is string => typeof v === 'string')
    : []

  let resolvedResolution: string | undefined
  const preferred = cleanText(params.preferredResolution)

  if (allowedResolutions.length > 0) {
    // 1. Exact or case-insensitive match for explicitly preferred resolution (skip generic 'auto' if we can pick better pixel ratio, or accept 'auto' if explicitly wanted)
    const exactMatch = preferred
      ? allowedResolutions.find((r) => r.toLowerCase() === preferred.toLowerCase())
      : undefined

    const hasPixelSizes = allowedResolutions.some((r) => /^\d+x\d+$/i.test(r))
    const hasKTiers = allowedResolutions.some((r) => /^\d+(?:\.\d+)?k$/i.test(r))

    if (exactMatch && !(exactMatch === 'auto' && hasPixelSizes)) {
      resolvedResolution = exactMatch
    } else if (hasPixelSizes) {
      const portraitCandidates = ['1024x1536', '720x1280', '2160x3840', 'auto']
      const landscapeCandidates = ['1536x1024', '2048x1152', '1280x720', '3840x2160', 'auto']
      const squareCandidates = ['1024x1024', '2048x2048', 'auto']
      const candidates =
        resolvedAspectRatio === '9:16' || resolvedAspectRatio === '3:4' || resolvedAspectRatio === '2:3'
          ? portraitCandidates
          : resolvedAspectRatio === '16:9'
            || resolvedAspectRatio === '4:3'
            || resolvedAspectRatio === '21:9'
            || resolvedAspectRatio === '3:2'
            ? landscapeCandidates
            : squareCandidates
      resolvedResolution =
        candidates.find((c) => allowedResolutions.some((r) => r.toLowerCase() === c.toLowerCase()))
        || allowedResolutions[0]
      if (resolvedResolution) {
        const canonical = allowedResolutions.find((r) => r.toLowerCase() === resolvedResolution!.toLowerCase())
        if (canonical) resolvedResolution = canonical
      }
    } else if (hasKTiers) {
      const kOrder = ['2K', '2k', '1K', '1k', '3K', '3k', '4K', '4k']
      resolvedResolution =
        kOrder.find((k) => allowedResolutions.includes(k))
        || allowedResolutions[0]
    } else {
      resolvedResolution = allowedResolutions[0]
    }
  } else if (preferred && preferred !== 'auto' && !params.capabilities?.image && !isOpenLuxImageModelKey(params.modelKey)) {
    resolvedResolution = preferred
  }

  const allowedQualities = Array.isArray(fields.quality)
    ? fields.quality.filter((v): v is string => typeof v === 'string')
    : []
  let resolvedQuality: ImageQualityLevel | undefined
  if (params.preferredQuality && (allowedQualities.length === 0 || allowedQualities.includes(params.preferredQuality))) {
    resolvedQuality = params.preferredQuality
  }

  return {
    aspectRatio: resolvedAspectRatio,
    ...(resolvedResolution ? { resolution: resolvedResolution } : {}),
    ...(resolvedQuality ? { quality: resolvedQuality } : {}),
  }
}

export function resolveShotVideoInputMode(params: {
  requested: VideoInputMode
  supportsFirstLastFrame: boolean
  supportsFirstFrame?: boolean
  imageCount: number
  videoCount: number
  audioCount: number
}): VideoInputMode {
  const allowsFirstFrame = params.supportsFirstFrame !== false
  // First/last frame strictly requires model support, exactly 2 images, and 0 videos/audios
  if (params.requested === 'firstlastframe') {
    if (params.supportsFirstLastFrame && params.imageCount === 2 && params.videoCount === 0 && params.audioCount === 0) {
      return 'firstlastframe'
    }
    return allowsFirstFrame && params.imageCount === 1 && params.videoCount === 0 && params.audioCount === 0 ? 'image' : 'text'
  }
  // Single-image I2V forbids videos/audios and multiple images (multi-asset @mention needs 'text' omni-reference)
  if (params.requested === 'image') {
    if (allowsFirstFrame && params.imageCount === 1 && params.videoCount === 0 && params.audioCount === 0) {
      return 'image'
    }
    return 'text'
  }
  return 'text'
}

// ============================================================
// LLM Invocation Helper (viewer-validated)
// ============================================================

function modelUnavailableError(modelKey: string, error: unknown): ApiError {
  const detail = error instanceof Error ? error.message : String(error)
  return new ApiError('MODEL_UNAVAILABLE', {
    message: workflowErrorText(`调用文本大模型失败（${modelKey}）：${detail}。系统不会自动切换模型。`),
  })
}

function isBillingPassthroughError(error: unknown): boolean {
  if (error instanceof InsufficientBalanceError || error instanceof BillingOperationError) {
    return true
  }
  if (error instanceof ApiError && (error.code === 'INSUFFICIENT_BALANCE' || error.code === 'DAILY_LIMIT_EXCEEDED')) {
    return true
  }
  return false
}

function hasReasoningContentInCompletion(completion: unknown): boolean {
  const msg = (completion as {
    choices?: Array<{
      message?: {
        content?: unknown
        reasoning_content?: unknown
        reasoning?: unknown
        thinking?: unknown
      }
    }>
  } | null)?.choices?.[0]?.message
  if (!msg) return false
  if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim().length > 0) return true
  if (typeof msg.reasoning === 'string' && msg.reasoning.trim().length > 0) return true
  if (typeof msg.thinking === 'string' && msg.thinking.trim().length > 0) return true
  if (typeof msg.content === 'string' && /<(?:think|thinking)\b/i.test(msg.content)) return true
  if (Array.isArray(msg.content)) {
    return msg.content.some((part) => {
      if (!part || typeof part !== 'object') return false
      const obj = part as Record<string, unknown>
      const kind = typeof obj.type === 'string' ? obj.type.toLowerCase() : ''
      const val = typeof obj.text === 'string' ? obj.text : (typeof obj.content === 'string' ? obj.content : '')
      return (kind.includes('reason') || kind.includes('think')) && val.trim().length > 0
    })
  }
  return false
}

async function resolveWorkflowAnalysisConcurrency(userId: string): Promise<number> {
  try {
    const getPolicy = (configService as unknown as Record<string, unknown>).getUserConcurrencyPolicy
    if (typeof getPolicy === 'function') {
      const policy = await (getPolicy as typeof configService.getUserConcurrencyPolicy)(userId)
      if (typeof policy?.analysis === 'number' && Number.isFinite(policy.analysis)) {
        return policy.analysis
      }
    }
  } catch (error) {
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)
    const message = error instanceof Error ? error.message : String(error)
    const name = error instanceof Error ? error.name : ''
    if (
      isTestEnv
      && (
        name.includes('PrismaClient')
        || /Can't reach database server|ECONNREFUSED|No "getUserConcurrencyPolicy" export/i.test(message)
      )
    ) {
      return DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    }
    throw error
  }
  return DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
}

async function submitTaskForWorkflowActor(params: {
  workspaceOwnerId: string
  actorId: string
  submitParams: Omit<Parameters<typeof submitTask>[0], 'userId' | 'payload'> & {
    payload: Record<string, unknown>
  }
}) {
  const isSubaccountActor = Boolean(params.actorId && params.actorId !== params.workspaceOwnerId)
  const existingMeta = asRecord(params.submitParams.payload.meta)
  const payload = isSubaccountActor
    ? {
        ...params.submitParams.payload,
        meta: {
          ...existingMeta,
          quotaUserId: params.actorId,
        },
      }
    : params.submitParams.payload
  const invokeSubmit = () => submitTask({
    ...params.submitParams,
    userId: params.workspaceOwnerId,
    payload,
  })
  if (!isSubaccountActor) {
    return await invokeSubmit()
  }
  return await withTaskQuotaContext(
    params.workspaceOwnerId,
    { meta: { quotaUserId: params.actorId } },
    invokeSubmit,
  )
}

export async function callWorkflowLlmJson(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  action: string
  modelKey?: string | null
  explicitModel?: boolean
  temperature?: number
  systemPrompt: string
  userPrompt: string
  /** Used only for pre-freeze billing estimation; upstream LLM output is intentionally uncapped. */
  maxTokens?: number
  /** Legacy parallel S4 owns its retry budget and can stop queued calls before billing. */
  boardRequest?: { stopped: boolean }
  /** Internal raw turn. The outer package session owns validation and tool dispatch. */
  packageTextOnly?: boolean
  /** Optional active Skill DTO enabling progressive-disclosure tool calls (`read_skill_file`, `run_skill_script`). */
  skill?: WorkflowSkillDTO | null
  /** Disable Agent Skill tool attachment even when `skill` is provided. */
  enableSkillTools?: boolean
  /** Only set true for super-admin studio tools (e.g. refineWorkflowSkillWithAi). */
  skipBilling?: boolean
}): Promise<{
  json: Record<string, unknown>
  modelKey: string
  usage?: { inputTokens: number; outputTokens: number }
  chargedCostCny?: number
  truncated?: boolean
  finishReason?: string | null
}> {
  const packageSession = currentPackageSession(params.skill)
  if (packageSession && !params.packageTextOnly && params.enableSkillTools !== false) {
    return runPackageRequest(packageSession, params.action, params.userPrompt, async (userPrompt) => {
      const result = await callWorkflowLlmJson({
        ...params, skill: null, enableSkillTools: false, packageTextOnly: true,
        systemPrompt: packagePrompt(packageSession, params.systemPrompt, params.action), userPrompt,
      })
      return { ...result, text: String(result.json.text) }
    }, JSON.stringify(packageSession.audit.fingerprintVersion === 2
      ? [params.modelKey,params.systemPrompt,params.temperature,params.maxTokens,params.explicitModel]
      : [params.modelKey,params.systemPrompt]))
  }
  const requestedModelKey = cleanText(params.modelKey) || undefined
  const resolved = await resolveValidatedModelForStage({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    requestedModelKey,
    explicitRequested: params.explicitModel ?? Boolean(cleanText(params.modelKey)),
    type: 'llm',
  })

  const temperature = typeof params.temperature === 'number' && Number.isFinite(params.temperature)
    ? Math.max(0, Math.min(1.2, params.temperature))
    : 0.55

  const resolvedPkg = params.skill && params.skill.executionSource !== 'system_prompt' && params.enableSkillTools !== false
    ? resolveSkillPackage(params.skill)
    : null
  const rawPkg = params.skill && 'skillPackage' in params.skill ? params.skill.skillPackage : null
  const inlinedSystemPrompt = inlineAssetPrompt(
    params.action,
    resolved.actualModelKey,
    params.systemPrompt,
    resolvedPkg ?? rawPkg,
  )
  const systemPrompt = inlinedSystemPrompt ?? params.systemPrompt
  const useSkillToolLoop = !inlinedSystemPrompt && Boolean(resolvedPkg && shouldAttachSkillTools(resolvedPkg))
  const billingFreezeOutputTokens = params.maxTokens ?? 6000
  const concurrencyUserId = cleanText(params.actorId) || params.workspaceOwnerId
  const analysisConcurrencyLimit = await resolveWorkflowAnalysisConcurrency(concurrencyUserId)
  let content = ''
  let usage: { inputTokens: number; outputTokens: number } | undefined
  let chargedCostCny: number | undefined
  let finishReason: string | null = null
  let hadReasoningOnly = false

  const attachPartialCallUsage = (err: unknown): unknown => {
    if (usage !== undefined || chargedCostCny !== undefined) {
      attachPackageUsageToError(err, {
        modelKey: resolved.modelKey,
        ...(usage ? { usage: { ...usage, calls: 1 } } : {}),
        ...(chargedCostCny !== undefined ? { chargedCostCny } : {}),
      })
    }
    return err
  }

  // Package attempts are already metered by the outer stage. Never initiate a
  // second billed request underneath a one-call review or an exhausted budget.
  const emptyRetries = params.packageTextOnly || params.boardRequest ? 0 : 1
  for (let emptyRetry = 0; emptyRetry <= emptyRetries; emptyRetry += 1) {
    const attemptUserPrompt = emptyRetry === 0
      ? params.userPrompt
      : hadReasoningOnly
        ? `${params.userPrompt}\n\n【重要】上一次调用正文为空，请精简内部思考并立即直接输出完整合法的 JSON 对象。`
        : `${params.userPrompt}\n\n【重要】上一次调用返回为空，请立即直接输出完整合法的 JSON 对象。`

    try {
      let aggregatedLoopUsage: { inputTokens: number; outputTokens: number } | undefined
      const invokeGatewaySingle = (
        messages: Parameters<typeof runModelGatewayTextCompletion>[0]['messages'],
        tools?: NonNullable<Parameters<typeof runModelGatewayTextCompletion>[0]['options']>['tools'],
      ) => runModelGatewayTextCompletion({
        userId: params.workspaceOwnerId,
        model: resolved.actualModelKey,
        messages,
        options: {
          temperature,
          reasoning: false,
          ...(typeof params.maxTokens === 'number' && params.maxTokens > 0 ? { maxTokens: params.maxTokens } : {}),
          maxRetries: params.boardRequest ? 0 : 1,
          projectId: params.projectId,
          action: params.action,
          ...(tools?.length ? { tools } : {}),
          ...(cleanText(params.actorId) ? { actorId: cleanText(params.actorId) } : {}),
        },
      })

      const invokeWithOptionalTools = async (): Promise<Awaited<ReturnType<typeof runModelGatewayTextCompletion>>> => {
        if (useSkillToolLoop && resolvedPkg) {
          const loopResult = await runCompletionWithSkillToolLoop({
            pkg: resolvedPkg,
            initialMessages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: attemptUserPrompt },
            ],
            allowUntrustedCustomScripts: params.skipBilling === true,
            invoke: (msgs, tools) => invokeGatewaySingle(msgs, tools),
          })
          aggregatedLoopUsage = loopResult.aggregatedUsage
          return loopResult.completion
        }
        return await invokeGatewaySingle([
          { role: 'system', content: systemPrompt },
          { role: 'user', content: attemptUserPrompt },
        ])
      }

      const runAttempt = async (): Promise<Awaited<ReturnType<typeof runModelGatewayTextCompletion>>> => {
        if (params.boardRequest?.stopped) throw new Error('同轮分镜已停止，未发起新请求。')
        if (params.skipBilling === true) {
          return await invokeWithOptionalTools()
        }
        const maxInputTokens = Math.max(
          1000,
          Math.ceil((systemPrompt.length + attemptUserPrompt.length) * 1.2),
        )
        const runBilled = () => withTextBilling(
          params.workspaceOwnerId,
          resolved.modelKey,
          maxInputTokens,
          billingFreezeOutputTokens,
          {
            projectId: params.projectId,
            action: `workflow_${params.action}`,
            billingKey: `wf_llm_${randomUUID()}`,
            metadata: {
              stageAction: params.action,
              runtimeModelKey: resolved.actualModelKey,
              ...(emptyRetry > 0 ? { emptyRetry } : {}),
            },
            onChargedCost: (cny) => {
              chargedCostCny = (chargedCostCny || 0) + cny
            },
          },
          invokeWithOptionalTools,
        )
        const activeActorCtx = getAccountActorContext()
        if (!activeActorCtx && params.actorId && params.actorId !== params.workspaceOwnerId) {
          return await withTaskQuotaContext(
            params.workspaceOwnerId,
            { meta: { quotaUserId: params.actorId } },
            runBilled,
          )
        }
        return await runBilled()
      }

      const completion = await withUserConcurrencyGate({
        scope: 'analysis',
        userId: concurrencyUserId,
        limit: analysisConcurrencyLimit,
        run: runAttempt,
      })

      content = getCompletionContent(completion).trim()
      finishReason = completion.choices?.[0]?.finish_reason ?? null
      const attemptUsage = aggregatedLoopUsage || (completion.usage ? {
        inputTokens: Number(completion.usage.prompt_tokens) || 0,
        outputTokens: Number(completion.usage.completion_tokens) || 0,
      } : undefined)
      if (attemptUsage) {
        usage = usage
          ? {
            inputTokens: usage.inputTokens + attemptUsage.inputTokens,
            outputTokens: usage.outputTokens + attemptUsage.outputTokens,
          }
          : attemptUsage
      }
      if (content) break
      hadReasoningOnly = hasReasoningContentInCompletion(completion) || finishReason === 'length'
    } catch (error) {
      if (isBillingPassthroughError(error)) {
        throw attachPartialCallUsage(error)
      }
      throw attachPartialCallUsage(modelUnavailableError(resolved.displayName, error))
    }
  }

  if (!content) {
    const isDeepSeekModel = /deepseek/i.test(resolved.actualModelKey) || /deepseek/i.test(resolved.displayName)
    throw attachPartialCallUsage(new ApiError('EXTERNAL_ERROR', {
      message: hadReasoningOnly
        ? isDeepSeekModel
          ? `文本大模型（${resolved.displayName}）因思考过程过长导致正文为空，请重试或切换更轻量的非深度思考文本模型（如 Gemini Flash）。`
          : `文本大模型（${resolved.displayName}）因思考过程过长导致正文为空，请重试或切换更轻量的文本模型（如 Gemini Flash）。`
        : `文本大模型（${resolved.displayName}）返回为空，请重试或切换模型/Skill。`,
      ...(finishReason ? { finishReason } : {}),
    }))
  }

  if (params.packageTextOnly) {
    return { json: { text: content }, modelKey: resolved.modelKey, usage, chargedCostCny, finishReason, truncated: finishReason === 'length' }
  }
  if (isSkillToolText(content)) {
    throw attachPartialCallUsage(new ApiError('EXTERNAL_ERROR', {
      message: `文本模型（${resolved.displayName}）返回了读取 Skill 的工具指令，未生成 JSON 结果。请更换支持工具调用的文本模型后重试。`,
      skillToolText: true,
    }))
  }
  const truncated = finishReason === 'length'

  try {
    return {
      json: safeParseJsonObject(content),
      modelKey: resolved.modelKey,
      ...(usage ? { usage } : {}),
      ...(chargedCostCny !== undefined ? { chargedCostCny } : {}),
      truncated,
      finishReason,
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw attachPartialCallUsage(new ApiError('EXTERNAL_ERROR', {
      message: truncated && params.boardRequest
        ? '分镜输出被截断，未获得完整的 JSON。'
        : `模型输出未能解析为有效 JSON（${detail}），请微调 Skill 提示词或重试。`,
    }))
  }
}

// ============================================================
// Stage Output Normalizers (Strict 5-Stage Artifact Shapes)
// ============================================================

function formatOriginalScriptTextFromBeats(title: string, beats: readonly OriginalScriptBeat[]): string {
  const lines: string[] = [`# ${title}`]
  for (const beat of beats) {
    const tc = beat.timecode ? ` · ${beat.timecode}` : ''
    lines.push(`\n【拍${beat.beatIndex}${tc} · ${beat.sceneHeading}】`)
    if (beat.visualAction) lines.push(`画面：${beat.visualAction}`)
    lines.push(...formatBeatDialogueForScript(beat))
    if (beat.sfxOrMusic) lines.push(`声音：${beat.sfxOrMusic}`)
  }
  return lines.join('\n').trim()
}

export function normalizeStage1OriginalScript(params: {
  raw: Record<string, unknown> | null
  rawText: string
  item: BatchItemDTO
  durationSeconds?: number | null
  cutHints?: number[]
  arkFileId?: string | null
  arkModel?: string | null
}): OriginalScriptArtifact {
  const raw = params.raw || {}
  const title = cleanText(raw.title, params.item.title || '源视频解析剧本')

  const beatsRaw = Array.isArray(raw.beats)
    ? raw.beats
    : Array.isArray(raw.scenes)
      ? raw.scenes
      : []

  const beats: OriginalScriptBeat[] = beatsRaw.map((entry, idx) => {
    const obj = asRecord(entry)
    const startRaw = Number(obj.startSec ?? obj.start_time)
    const endRaw = Number(obj.endSec ?? obj.end_time)
    const startSec = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : null
    const endSec = Number.isFinite(endRaw) && endRaw >= 0 ? endRaw : null
    const timecode = cleanText(obj.timecode) || (
      startSec !== null && endSec !== null
        ? `${String(Math.floor(startSec / 60)).padStart(2, '0')}:${String(Math.floor(startSec % 60)).padStart(2, '0')} - ${String(Math.floor(endSec / 60)).padStart(2, '0')}:${String(Math.floor(endSec % 60)).padStart(2, '0')}`
        : undefined
    )
    const rawDialogueLines = obj.dialogueLines ?? obj.lines ?? obj.utterances ?? obj.speeches
    const normalizedLines = normalizeScriptDialogueLines(rawDialogueLines, {
      dialogue: cleanText(obj.dialogue),
      voiceover: cleanText(obj.voiceover),
      speaker: cleanText(obj.speaker),
    })
    const beatLocation = cleanText(obj.location)
    const baseBeat: OriginalScriptBeat = {
      beatIndex: toNumber(obj.beatIndex ?? obj.sceneIndex, idx + 1, 1, 2000),
      ...(startSec !== null ? { startSec } : {}),
      ...(endSec !== null ? { endSec } : {}),
      ...(timecode ? { timecode } : {}),
      ...(beatLocation ? { location: beatLocation } : {}),
      sceneHeading: cleanText(obj.sceneHeading ?? obj.location, `场景 ${idx + 1}`),
      visualAction: cleanText(obj.visualAction ?? obj.action ?? obj.visual, ''),
      dialogue: cleanText(obj.dialogue, ''),
      ...(cleanText(obj.voiceover) ? { voiceover: cleanText(obj.voiceover) } : {}),
      ...(cleanText(obj.sfxOrMusic ?? obj.sfx) ? { sfxOrMusic: cleanText(obj.sfxOrMusic ?? obj.sfx) } : {}),
      ...(cleanText(obj.hookNote ?? obj.note) ? { hookNote: cleanText(obj.hookNote ?? obj.note) } : {}),
    }
    return normalizedLines.length > 0 ? syncBeatDialogueFields(baseBeat, normalizedLines) : baseBeat
  })

  const rawCharacters = (Array.isArray(raw.characters) ? raw.characters : []).map((entry, idx) => {
    const obj = asRecord(entry)
    return {
      name: cleanText(obj.name, `角色${idx + 1}`),
      role: cleanText(obj.role, idx === 0 ? '主角' : '角色'),
      traits: cleanText(obj.traits ?? obj.persona, ''),
      ...(cleanText(obj.visualNote ?? obj.appearance) ? { visualNote: cleanText(obj.visualNote ?? obj.appearance) } : {}),
    }
  })

  const characters = rawCharacters.length > 0
    ? rawCharacters
    : Array.from(
        new Set(
          beats
            .flatMap((b) => b.dialogueLines || [])
            .map((line) => line.speaker.trim())
            .filter((speaker) => isNamedCharacterSpeaker(speaker)),
        ),
      ).map((name, idx) => ({
        name,
        role: idx === 0 ? '主角' : '角色',
        traits: '',
      }))

  const locations = (Array.isArray(raw.locations) ? raw.locations : []).map((entry, idx) => {
    const obj = asRecord(entry)
    return {
      name: cleanText(obj.name, `场景${idx + 1}`),
      description: cleanText(obj.description, ''),
    }
  })

  const props = (Array.isArray(raw.props) ? raw.props : []).map((entry, idx) => {
    const obj = asRecord(entry)
    return {
      name: cleanText(obj.name, `道具${idx + 1}`),
      description: cleanText(obj.description, ''),
    }
  })

  const fullScriptText = beats.length > 0
    ? formatOriginalScriptTextFromBeats(title, beats)
    : (cleanText(raw.fullScriptText) || params.rawText.trim())

  const measuredDuration =
    (typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds) && params.durationSeconds > 0
      ? params.durationSeconds
      : null)
    ?? (typeof params.item.inputPayload.sourceVideoDurationSec === 'number'
      && Number.isFinite(params.item.inputPayload.sourceVideoDurationSec)
      && params.item.inputPayload.sourceVideoDurationSec > 0
      ? params.item.inputPayload.sourceVideoDurationSec
      : null)

  const estimatedDurationSec = toNumber(
    measuredDuration ?? raw.estimatedDurationSec,
    30,
    5,
    7200,
  )

  const normalized = fillMissingBeatLocations({
    sourceMode: 'video_analysis',
    title,
    summary: cleanText(raw.summary, fullScriptText.slice(0, 120)),
    ...(cleanText(raw.genre) ? { genre: cleanText(raw.genre) } : {}),
    estimatedDurationSec,
    ...(cleanText(raw.hookAnalysis) ? { hookAnalysis: cleanText(raw.hookAnalysis) } : {}),
    characters,
    locations,
    props,
    beats: beats.length > 0
      ? beats
      : [{
          beatIndex: 1,
          sceneHeading: '整片内容',
          visualAction: fullScriptText.slice(0, 500),
          dialogue: '',
        }],
    fullScriptText,
    ...(params.cutHints && params.cutHints.length > 0 ? { cutHints: params.cutHints } : {}),
    arkFileId: params.arkFileId ?? null,
    arkModel: params.arkModel ?? null,
    rawAnalysisText: truncateRawAnalysisText(params.rawText),
  })

  if (beats.length > 0) {
    normalized.fullScriptText = formatOriginalScriptTextFromBeats(title, normalized.beats)
  }
  return normalized
}

function formatRewrittenScriptTextFromScenes(
  _title: string,
  scenes: readonly RewrittenScriptScene[],
  originalBeats?: readonly OriginalScriptBeat[],
): string {
  return formatRewrittenScriptSegments({ scenes: [...scenes], fullScriptText: '' }, originalBeats)
}

function packageCharacter(value: unknown) {
  const obj = asRecord(value)
  return {
    name: cleanText(typeof value === 'string' ? value : obj.name ?? obj.characterName),
    role: cleanText(obj.role ?? obj.identity),
    description: cleanText(obj.description ?? obj.profile),
    persona: cleanText(obj.persona ?? obj.personality),
    appearance: cleanText(obj.appearance ?? obj.visualDescription),
    costume: cleanText(obj.costume ?? obj.clothing),
    voiceTone: cleanText(obj.voiceTone ?? obj.voiceStyle),
  }
}

function normalizeStage2RewrittenScript(
  raw: Record<string, unknown>,
  item: BatchItemDTO,
  skill: WorkflowSkillDTO,
  stageParams?: ScriptRewriteStageParams,
): RewrittenScriptArtifact {
  const arcObj = asRecord(raw.conflictArc)
  const charsRaw = Array.isArray(raw.characters) ? raw.characters : []
  const scenesRaw = Array.isArray(raw.scenes) ? raw.scenes : []

  const packageMode = Boolean(currentPackageSession(skill))
  const characters = charsRaw.map((entry, idx) => {
    if (packageMode) return packageCharacter(entry)
    const obj = asRecord(entry)
    return {
      name: cleanText(obj.name, idx === 0 ? '主角' : `角色${idx + 1}`),
      role: cleanText(obj.role, idx === 0 ? '主角' : '配角'),
      persona: cleanText(obj.persona, '性格鲜明、立体真实'),
      voiceTone: cleanText(obj.voiceTone, '自然口语、节奏明快'),
    }
  })

  const scenes: RewrittenScriptScene[] = scenesRaw.map((entry, idx) => {
    const obj = asRecord(entry)
    return {
      sceneIndex: toNumber(obj.sceneIndex, idx + 1, 1, WORKFLOW_MAX_SHOTS),
      ...(cleanText(obj.sourceBeatId) ? { sourceBeatId: cleanText(obj.sourceBeatId) } : {}),
      location: cleanText(obj.location, '核心场景'),
      beat: cleanText(obj.beat, `第${idx + 1}拍`),
      visualAction: cleanText(obj.visualAction, '人物表演动作与核心互动'),
      dialogue: packageMode ? cleanDialogueTags(cleanText(obj.dialogue)) : cleanText(obj.dialogue, ''),
      ...(cleanText(obj.voiceover) ? { voiceover: cleanText(obj.voiceover) } : {}),
      ...(cleanText(obj.onscreenText) ? { onscreenText: cleanText(obj.onscreenText) } : {}),
      ...(cleanText(obj.highlightNote ?? obj.productHighlight) ? { highlightNote: cleanText(obj.highlightNote ?? obj.productHighlight) } : {}),
      durationSec: toNumber(obj.durationSec, 5, 3, 180),
    }
  })

  const title = cleanText(raw.title, item.stageOutputs.script_analysis?.title || item.title)
  const totalSec = scenes.reduce((sum, s) => sum + s.durationSec, 0)
  const effectiveScenes: RewrittenScriptScene[] = scenes

  const fullScriptText = (packageMode ? cleanDialogueTags(cleanText(raw.fullScriptText)) : cleanText(raw.fullScriptText))
    || formatRewrittenScriptTextFromScenes(title, effectiveScenes, item.stageOutputs.script_analysis?.beats)

  const changeHighlights = cleanStringArray(raw.changeHighlights)

  const resolvedDuration = resolveStage2TargetDuration({
    stageParams,
    inputPayload: item.inputPayload,
    s1: item.stageOutputs.script_analysis,
  })

  return {
    title,
    styleTag: cleanText(raw.styleTag, skill.name),
    rewriteSummary: cleanText(raw.rewriteSummary, `基于「${skill.name}」完成剧本结构化洗稿与冲突升级`),
    changeHighlights: changeHighlights.length > 0
      ? changeHighlights.slice(0, 8)
      : ['前3秒钩子强化', '台词口语化提炼', '视觉动作重构'],
    hookLine3s: cleanText(raw.hookLine3s, effectiveScenes[0]?.dialogue || ''),
    estimatedDurationSec: toNumber(
      totalSec > 0 ? totalSec : raw.estimatedDurationSec,
      resolvedDuration.targetSec,
      WORKFLOW_TARGET_DURATION_MIN_SEC,
      WORKFLOW_TARGET_DURATION_MAX_SEC,
    ),
    ...(packageMode && raw.conflictArc != null && (typeof raw.conflictArc === 'string' || Array.isArray(raw.conflictArc))
      ? { originalConflictArc: raw.conflictArc } : {}),
    conflictArc: {
      hook: cleanText(arcObj.hook, packageMode ? '' : '前3秒制造核心冲突或悬念'),
      escalation: cleanText(arcObj.escalation, packageMode ? '' : '情绪与矛盾递进升级'),
      twistOrReveal: cleanText(arcObj.twistOrReveal, packageMode ? '' : '关键转折或反转破局'),
      climaxOrDemo: cleanText(arcObj.climaxOrDemo ?? arcObj.productDemo, packageMode ? '' : '高光表演或视觉验证'),
      ctaOrEnding: cleanText(arcObj.ctaOrEnding ?? arcObj.cta, packageMode ? '' : '强记忆点收口或转化引导'),
    },
    characters: packageMode || characters.length > 0
      ? characters
      : [{ name: '主角', role: '主角', persona: '利落自信的核心人物', voiceTone: '清晰自然' }],
    scenes: effectiveScenes,
    fullScriptText,
  }
}

interface WorkspaceMaterialMatchCandidate {
  id: string
  projectId: string
  title: string | null
  type: string
  resultUrl: string | null
  storageKey: string | null
  metadata: unknown
}

function normalizeMatchName(value: string): string {
  return value.replace(/[\s·\-_()（）【】[\]「」"'@]+/g, '').toLowerCase()
}

function findBestWorkspaceMaterialMatch(params: {
  assetKind: WorkflowAssetKind
  name: string
  aliases: readonly string[]
  projectId: string
  materials: readonly WorkspaceMaterialMatchCandidate[]
}): WorkspaceMaterialMatchCandidate | null {
  const targetKeys = new Set(
    [params.name, ...params.aliases].map(normalizeMatchName).filter((k) => k.length >= 2),
  )
  if (targetKeys.size === 0) return null

  let best: WorkspaceMaterialMatchCandidate | null = null
  let bestScore = 0

  for (const mat of params.materials) {
    if (mat.type !== 'image') continue
    if (!mat.storageKey && !mat.resultUrl) continue

    const matTitle = cleanText(mat.title)
    const matAliases = frameosAssetAliasesFromMetadata(mat.metadata)
    const matKeys = [matTitle, ...matAliases].map(normalizeMatchName).filter(Boolean)

    let nameScore = 0
    for (const mk of matKeys) {
      if (targetKeys.has(mk)) {
        nameScore = Math.max(nameScore, 100)
      } else {
        for (const tk of targetKeys) {
          if (tk.length >= 2 && mk.length >= 2 && (mk.includes(tk) || tk.includes(mk))) {
            nameScore = Math.max(nameScore, 55)
          }
        }
      }
    }
    if (nameScore === 0) continue

    const category = frameosAssetCategoryFromMetadata(mat.metadata)
    const categoryBonus = category === params.assetKind ? 25 : category === 'other' ? 5 : -15
    const projectBonus = mat.projectId === params.projectId ? 20 : 0
    const totalScore = nameScore + categoryBonus + projectBonus

    if (totalScore > bestScore && totalScore >= 60) {
      bestScore = totalScore
      best = mat
    }
  }

  return best
}

function recomputeAssetsArtifactCounts(artifact: AssetsArtifact): AssetsArtifact {
  const items = artifact.items || []
  const readyCount = items.filter((it) => it.status === 'ready' || it.status === 'reused').length
  const failedCount = items.filter((it) => it.status === 'failed').length
  const pendingCount = items.filter((it) => it.status === 'pending' || it.status === 'queued' || it.status === 'processing').length
  return {
    ...artifact,
    readyCount,
    totalCount: items.length,
    pendingCount,
    failedCount,
  }
}

export function normalizeStage3Assets(params: {
  previous?: AssetsArtifact
  raw: Record<string, unknown>
  projectId: string
  videoAspectRatio: VideoAspectRatio
  imageAspectRatio?: ImageAspectRatio
  preferWorkspaceReuse: boolean
  workspaceImageMaterials: readonly WorkspaceMaterialMatchCandidate[]
  workspaceAudioById: ReadonlyMap<string, WorkspaceMaterialMatchCandidate>
}): AssetsArtifact {
  const rawItems = Array.isArray(params.raw.items) ? params.raw.items : []
  const kindCounts: Record<WorkflowAssetKind, number> = { character: 0, location: 0, prop: 0 }
  const seenNames = new Set<string>()
  const retainedViews = (params.previous?.items || []).filter(isReverseLocation)
  const seenIds = new Set(retainedViews.map(view => view.id))
  const nowIso = new Date().toISOString()

  const items: WorkflowAssetItem[] = []
  const rawIdToFinalId = new Map<string, string>()
  const pendingSourceAssetRefs: Array<{ itemIndex: number; rawSourceId: string }> = []

  for (const entry of rawItems) {
    const obj = asRecord(entry)
    const rawKind = cleanText(obj.kind).toLowerCase()
    const kind: WorkflowAssetKind =
      rawKind === 'location' || rawKind === 'scene'
        ? 'location'
        : rawKind === 'prop' || rawKind === 'product' || rawKind === 'item'
          ? 'prop'
          : 'character'

    const nextKindIndex = kindCounts[kind] + 1
    const rawName = cleanText(obj.name) || `${kind === 'character' ? '角色' : kind === 'location' ? '场景' : '道具'}${nextKindIndex}`
    if (isReverseLocation({ kind, id: cleanText(obj.id), name: rawName, roleOrUsage: cleanText(obj.roleOrUsage) })) continue
    const safeName = rawName.replace(/[@\s]+/g, '').slice(0, 24) || `${kind}_${nextKindIndex}`
    const nameKey = safeName.toLowerCase()
    if (seenNames.has(nameKey)) continue
    seenNames.add(nameKey)
    kindCounts[kind] = nextKindIndex

    const rawIdClean = cleanText(obj.id).replace(/[^a-zA-Z0-9_-]/g, '')
    const baseId = rawIdClean || `${kind === 'character' ? 'char' : kind === 'location' ? 'loc' : 'prop'}_${kindCounts[kind]}`
    let id = baseId
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${baseId}_${suffix}`
      suffix += 1
    }
    seenIds.add(id)
    if (rawIdClean && !rawIdToFinalId.has(rawIdClean)) {
      rawIdToFinalId.set(rawIdClean, id)
    }
    const rawSourceAssetId = cleanText(obj.sourceAssetId).replace(/[^a-zA-Z0-9_-]/g, '')
    if (rawSourceAssetId) {
      pendingSourceAssetRefs.push({ itemIndex: items.length, rawSourceId: rawSourceAssetId })
    }
    const aliases = cleanStringArray(obj.aliases).filter((a) => a.toLowerCase() !== nameKey).slice(0, 6)
    const description = cleanText(obj.description, `${safeName} 视觉定妆设定`)
    // OpenLux 1000-char hard limit -> strictly clamp <= 900 chars!
    const imagePrompt = clampImagePrompt(cleanText(obj.imagePrompt, description), ASSET_IMAGE_PROMPT_MAX_CHARS)

    const locationAspectRatio: Exclude<ImageAspectRatio, 'auto'> =
      params.videoAspectRatio === 'adaptive' ? '16:9' : params.videoAspectRatio
    const resolvedModelImageRatio = normalizeImageAspectRatio(
      params.imageAspectRatio,
      DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
    )
    const aspectRatio: Exclude<ImageAspectRatio, 'auto'> =
      resolvedModelImageRatio !== 'auto'
        ? resolvedModelImageRatio
        : kind === 'character'
          ? '3:4'
          : kind === 'prop'
            ? '1:1'
            : locationAspectRatio

    const matched = params.preferWorkspaceReuse
      ? findBestWorkspaceMaterialMatch({
          assetKind: kind,
          name: safeName,
          aliases,
          projectId: params.projectId,
          materials: params.workspaceImageMaterials,
        })
      : null

    let voiceMaterialId: string | null = null
    let voiceMaterialTitle: string | null = null
    let voiceMaterialUrl: string | null = null
    if (kind === 'character' && matched) {
      const boundVoiceId = characterVoiceMaterialId(matched.metadata)
      const voiceMat = boundVoiceId ? params.workspaceAudioById.get(boundVoiceId) : null
      if (voiceMat) {
        voiceMaterialId = voiceMat.id
        voiceMaterialTitle = voiceMat.title || '角色绑定音色'
        voiceMaterialUrl = voiceMat.resultUrl || voiceMat.storageKey || null
      }
    }

    const reusedVersions: WorkflowAssetImageVersion[] = matched
      ? [{
          versionIndex: 1,
          materialId: matched.id,
          toolboxAssetId: null,
          taskId: null,
          imageUrl: matched.resultUrl || matched.storageKey || null,
          storageKey: matched.storageKey || null,
          prompt: imagePrompt,
          modelKey: null,
          aspectRatio,
          resolution: null,
          source: 'workspace_reused',
          status: 'reused',
          errorMessage: null,
          createdAt: nowIso,
        }]
      : []

    items.push({
      id,
      kind,
      name: safeName,
      aliases,
      roleOrUsage: cleanText(obj.roleOrUsage ?? obj.role, kind === 'character' ? '主要角色' : kind === 'location' ? '核心场景' : '关键道具'),
      description,
      ...(kind === 'character' && cleanText(obj.voiceProfile) ? { voiceProfile: cleanText(obj.voiceProfile) } : {}),
      voiceMaterialId,
      voiceMaterialTitle,
      voiceMaterialUrl,
      imagePrompt,
      aspectRatio,
      status: matched ? 'reused' : 'pending',
      materialId: matched?.id || null,
      imageUrl: matched?.resultUrl || matched?.storageKey || null,
      storageKey: matched?.storageKey || null,
      toolboxAssetId: null,
      taskId: null,
      errorMessage: null,
      versions: reusedVersions,
      selectedVersionIndex: matched ? 0 : -1,
    })
  }

  // Resolve and validate optional causal parent linkage (`sourceAssetId`, e.g. 受伤后 -> 受伤前)
  // ensuring same-kind targets, no self-reference, and no dependency cycles.
  if (pendingSourceAssetRefs.length > 0) {
    const itemById = new Map(items.map((item) => [item.id, item]))
    for (const ref of pendingSourceAssetRefs) {
      const target = items[ref.itemIndex]
      const resolvedParentId = itemById.has(ref.rawSourceId)
        ? ref.rawSourceId
        : rawIdToFinalId.get(ref.rawSourceId) || null
      if (!resolvedParentId || resolvedParentId === target.id) continue
      const parentItem = itemById.get(resolvedParentId)
      if (!parentItem || parentItem.kind !== target.kind) continue
      // Walk ancestors from parentItem to make sure linking won't create a cycle
      let cursor: WorkflowAssetItem | undefined = parentItem
      let hasCycle = false
      const visited = new Set<string>([target.id])
      while (cursor) {
        if (visited.has(cursor.id)) {
          hasCycle = true
          break
        }
        visited.add(cursor.id)
        cursor = cursor.sourceAssetId ? itemById.get(cursor.sourceAssetId) : undefined
      }
      if (!hasCycle) {
        target.sourceAssetId = resolvedParentId
      }
    }
  }

  // Preserve manual views and their images across re-extraction. Never link a reused ID to a different scene.
  for (const view of retainedViews) {
    const oldParent = view.sourceAssetId && params.previous?.items.find(a => a.id === view.sourceAssetId)
    const parent = oldParent && items.find(a => a.kind === 'location' && a.name === oldParent.name)
    items.push({ ...view, sourceAssetId: parent ? parent.id : null, awaitingSourceAsset: false })
  }
  return recomputeAssetsArtifactCounts({
    styleBible: cleanText(params.raw.styleBible, '高质感统一视觉摄影风格，自然光影，跨镜头外观一致'),
    colorPalette: cleanText(params.raw.colorPalette, '干净克制商业影调 + 核心主体高光点缀'),
    lightingDirection: cleanText(params.raw.lightingDirection, '柔和主光 + 清晰人物眼神光与轮廓分离光'),
    items,
    readyCount: 0,
    totalCount: items.length,
    pendingCount: items.length,
    failedCount: 0,
  })
}

export function normalizeStage4Storyboard(params: {
  raw: Record<string, unknown>
  item: BatchItemDTO
  modelConfig: WorkflowModelConfig
  videoModelKey: string
  videoCaps: VideoCapabilitiesSummary
  maxShotDuration?: number
  requireNoSubtitles?: boolean
}): StoryboardArtifact {
  const s3Items = params.item.stageOutputs.asset_extraction?.items || []
  const assetById = new Map(s3Items.map((a) => [a.id, a]))

  const rawAspectRatio = normalizeVideoAspectRatio(
    params.raw.aspectRatio,
    params.modelConfig.videoAspectRatio || params.item.inputPayload.aspectRatio || '9:16',
  )
  const fallbackNonAdaptiveRatio: VideoAspectRatio =
    params.item.inputPayload.aspectRatio && params.item.inputPayload.aspectRatio !== 'adaptive'
      ? params.item.inputPayload.aspectRatio
      : '9:16'
  const aspectRatio: VideoAspectRatio =
    !params.videoCaps.supportsAdaptiveAspectRatio && rawAspectRatio === 'adaptive'
      ? fallbackNonAdaptiveRatio
      : rawAspectRatio

  const effectiveMaxDur = resolveEffectiveStage4MaxShotDuration(
    params.videoCaps,
    typeof params.maxShotDuration === 'number' ? { maxShotDurationSec: params.maxShotDuration } : undefined,
  )
  const cappedAllowedDurations = params.videoCaps.durationRange.allowed.filter((d) => d <= effectiveMaxDur)
  const effectiveAllowedDurations =
    cappedAllowedDurations.length > 0
      ? cappedAllowedDurations
      : [Math.min(effectiveMaxDur, params.videoCaps.durationRange.max)]

  const shotsRaw = Array.isArray(params.raw.shots) ? params.raw.shots : []
  const shots: StoryboardShotItem[] = shotsRaw.map((entry, idx) => {
    const obj = asRecord(entry)
    const shotIndex = toNumber(obj.shotIndex, idx + 1, 1, WORKFLOW_MAX_SHOTS)
    const shotId = cleanText(obj.shotId).replace(/[^a-zA-Z0-9_-]/g, '') || `shot_${shotIndex}`

    const fallbackDuration = Math.min(effectiveMaxDur, Math.max(params.videoCaps.durationRange.min, Math.round(effectiveMaxDur * 0.75)))
    const desiredDuration = Number(obj.durationSec ?? fallbackDuration)
    const durationSec = pickClosestAllowedDuration(desiredDuration, effectiveAllowedDurations)

    const rawPrompt = cleanText(
      obj.videoPrompt,
      cleanText(obj.visualDescription, `镜${shotIndex}：流畅运镜与主体表演`),
    )
    const rawWithSuffix = params.requireNoSubtitles && !rawPrompt.toLowerCase().includes('no subtitles')
      ? `${rawPrompt}，no music, no subtitles`
      : rawPrompt
    const dialogueSanitized = stripAssetMentionsInDialogue(rawWithSuffix, s3Items)
    const videoPrompt = dialogueSanitized.videoPrompt

    // Reconcile referencedAssetIds from BOTH explicit array AND any @AssetName / @Alias mentioned outside dialogue
    const mentioned = reconcileShotAssetMentions(videoPrompt, s3Items)
    const dialogueOnlyIds = new Set(
      dialogueSanitized.strippedAssetIds.filter((id) => !mentioned.referencedAssetIds.includes(id)),
    )
    const explicitIds = cleanStringArray(obj.referencedAssetIds).filter(
      (id) => assetById.has(id) && !dialogueOnlyIds.has(id),
    )
    const referencedAssetIds = Array.from(new Set([...mentioned.referencedAssetIds, ...explicitIds]))
    const referencedAssetNames = referencedAssetIds
      .map((id) => assetById.get(id)?.name)
      .filter((name): name is string => Boolean(name))

    // Enforce target model firstlastframe / first-frame capability
    const requestedMode = normalizeVideoInputMode(obj.inputMode, params.modelConfig.videoInputMode || 'text')
    const inputMode: VideoInputMode =
      (requestedMode === 'firstlastframe' && !params.videoCaps.supportsFirstLastFrame)
      || (requestedMode === 'image' && !params.videoCaps.supportsFirstFrame)
        ? 'text'
        : requestedMode

    const shotTitle = cleanText(obj.title, `镜${shotIndex}`)
    const derivedVisualSummary = cleanText(obj.visualDescription)
      || shotTitle
      || rawPrompt.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 100)
      || `镜${shotIndex}`

    const sceneIndex = toNumber(obj.sceneIndex, idx + 1, 1, WORKFLOW_MAX_SHOTS)
    const rawSceneEnd = Math.floor(Number(obj.sceneEndIndex))
    const sceneEndIndex =
      Number.isFinite(rawSceneEnd) && rawSceneEnd > sceneIndex && rawSceneEnd <= WORKFLOW_MAX_SHOTS
        ? rawSceneEnd
        : undefined

    return {
      shotId,
      shotIndex,
      sceneIndex,
      ...(sceneEndIndex !== undefined ? { sceneEndIndex } : {}),
      title: shotTitle,
      durationSec,
      shotType: cleanText(obj.shotType) || promptCamera(videoPrompt).shotType || '待核对',
      cameraMovement: cleanText(obj.cameraMovement) || promptCamera(videoPrompt).cameraMovement || '待核对',
      visualDescription: derivedVisualSummary,
      ...(cleanText(obj.firstFramePrompt) ? { firstFramePrompt: cleanText(obj.firstFramePrompt) } : {}),
      videoPrompt,
      ...(cleanText(obj.dialogue) ? { dialogue: cleanText(obj.dialogue) } : {}),
      referencedAssetIds,
      referencedAssetNames,
      inputMode,
      negativeConstraints: cleanText(
        obj.negativeConstraints,
        '禁止生成字幕、禁止添加水印、禁止出现logo、禁止出现背景音乐，只保留人声与动作环境音效；每个角色画面内仅出现一个本人严禁分身；禁止手部变形、五官漂移、物体穿模和背景闪烁',
      ),
    }
  })

  const totalDurationSec = shots.reduce((sum, s) => sum + s.durationSec, 0)
  const fallbackTotalDurationSec =
    totalDurationSec
    || params.item.stageOutputs.script_rewrite?.estimatedDurationSec
    || params.item.stageOutputs.script_analysis?.estimatedDurationSec
    || params.item.inputPayload.sourceVideoDurationSec
    || params.item.inputPayload.durationTargetSec
    || 30
  return {
    aspectRatio,
    totalDurationSec: fallbackTotalDurationSec,
    pacingStyle: cleanText(params.raw.pacingStyle, '快节奏流畅剪辑'),
    videoModelKey: params.videoModelKey,
    supportsFirstLastFrame: params.videoCaps.supportsFirstLastFrame,
    allowedDurationRange: {
      min: params.videoCaps.durationRange.min,
      max: effectiveMaxDur,
    },
    shots,
  }
}

function recomputeVideoGenArtifactCounts(artifact: VideoGenArtifact, outputs?: BatchItemStageOutputs): VideoGenArtifact {
  if (outputs?.storyboard?.shots?.length) return currentVideoCounts({...outputs, video_gen:artifact})!
  const shots = artifact.shots || []
  let readyCount = 0
  let pendingCount = 0
  let failedCount = 0

  for (const shot of shots) {
    const selectedTake = shot.takes[shot.selectedTakeIndex] || shot.takes[shot.takes.length - 1]
    const anyActive = shot.takes.some((t) => t.status === 'queued' || t.status === 'processing')
    const anyReady = shot.takes.some((t) => t.status === 'ready')
    if (anyActive) {
      pendingCount += 1
    } else if (selectedTake?.status === 'ready' || anyReady) {
      readyCount += 1
    } else if (selectedTake?.status === 'failed') {
      failedCount += 1
    } else {
      pendingCount += 1
    }
  }

  return {
    ...artifact,
    readyCount,
    totalCount: shots.length,
    pendingCount,
    failedCount,
  }
}

// ============================================================
// Pure State Transition & Stale Propagation Helpers (exported for tests!)
// ============================================================

/**
 * Locks upstream S1..S(K-1) untouched and marks any completed/approved/waiting_review
 * downstream S(K+1)..S5 as `stale: true` (preserving all downstream `stageOutputs`!).
 */
export function markDownstreamStagesStale(
  stageStates: Record<WorkflowStage, BatchStageState>,
  changedStage: WorkflowStage,
  reason: string,
): Record<WorkflowStage, BatchStageState> {
  const changedIdx = getStageIndex(changedStage)
  const next = { ...stageStates }

  for (let idx = changedIdx + 1; idx < WORKFLOW_STAGES.length; idx += 1) {
    const downstream = WORKFLOW_STAGES[idx]
    const current = next[downstream]
    if (!current) continue
    if (current.status === 'completed' || current.status === 'approved' || current.status === 'waiting_review') {
      next[downstream] = {
        ...current,
        stale: true,
        staleReason: reason,
      }
    }
  }

  return next
}

function hasStageOutputChanged(
  prevOutput: unknown,
  nextOutput: Record<string, unknown> | null | undefined,
): boolean {
  if (!nextOutput) return false
  try {
    return JSON.stringify(prevOutput ?? null) !== JSON.stringify(nextOutput)
  } catch {
    return true
  }
}

export function applyStageOutcomeToItemState(params: {
  item: Pick<BatchItemDTO, 'currentStage' | 'status' | 'stageStates' | 'stageOutputs' | 'errorMessage'>
  stage: WorkflowStage
  runMode: BatchRunMode
  templateStages: readonly WorkflowTemplateStageConfig[]
  skill?: Pick<WorkflowSkillDTO, 'id' | 'slug' | 'name' | 'version'> | null
  stageOutput: unknown
  startedAtIso: string
  finishedAtIso: string
  durationMs: number
  asyncPending?: boolean
  taskIds?: string[]
  executionMeta?: WorkflowStageExecutionMeta
  skipReview?: boolean
  nextStageOverride?: WorkflowStage | null
}): {
  currentStage: WorkflowStage
  status: BatchItemStatus
  stageStates: Record<WorkflowStage, BatchStageState>
  stageOutputs: BatchItemStageOutputs
  errorMessage: string | null
  outcome: 'completed' | 'waiting_review' | 'running'
} {
  const stageConfig = params.templateStages.find((s) => s.stage === params.stage)
  const isPastedScriptSkipIn =
    params.stage === 'script_analysis'
    && asRecord(params.stageOutput).sourceMode === 'pasted_script'
  const requiresReview = !params.asyncPending
    && !params.skipReview
    && !isPastedScriptSkipIn
    && params.runMode === 'gated'
    && stageConfig?.gateMode === 'manual_review'

  // Locked-upstream guarantee: clone existing outputs and ONLY write `params.stage`.
  const nextOutputs: BatchItemStageOutputs = {
    ...params.item.stageOutputs,
    [params.stage]: params.stageOutput,
  }

  const nextStageStatus: BatchStageState['status'] = params.asyncPending
    ? 'running'
    : requiresReview
      ? 'waiting_review'
      : 'completed'

  const stageLabel = WORKFLOW_STAGE_META[params.stage].label
  const statesWithStale = markDownstreamStagesStale(
    params.item.stageStates,
    params.stage,
    `上游「${stageLabel}」已重新生成，建议重新运行本阶段以同步最新变更`,
  )

  const nextHistoricalTaskIds = Array.from(new Set([
    ...(statesWithStale[params.stage].historicalTaskIds || []),
    ...(statesWithStale[params.stage].taskIds || []),
    ...(params.taskIds || []),
  ]))
  const nextStageStates: Record<WorkflowStage, BatchStageState> = {
    ...statesWithStale,
    [params.stage]: {
      ...statesWithStale[params.stage],
      status: nextStageStatus,
      skillSlug: params.skill?.slug || '',
      skillId: params.skill?.id ?? null,
      skillName: params.skill?.name ?? null,
      skillVersion: params.skill?.version ?? 1,
      ...(params.executionMeta?.qcReport ? { qcStatus: params.executionMeta.qcReport.status, qcReport: params.executionMeta.qcReport } : {}),
      ...(params.executionMeta?.qcReport ? { attempt: params.executionMeta.qcReport.retryCount + 1 } : {}),
      ...(params.executionMeta?.modelKey ? { modelKey: params.executionMeta.modelKey } : {}),
      ...buildStageCostPatch(statesWithStale[params.stage], params.executionMeta || {}),
      startedAt: params.startedAtIso,
      finishedAt: params.asyncPending ? null : params.finishedAtIso,
      durationMs: params.durationMs,
      error: params.stage === 'video_gen' && (params.stageOutput as VideoGenArtifact).failedCount > 0
        ? `部分镜头失败（${(params.stageOutput as VideoGenArtifact).readyCount}/${(params.stageOutput as VideoGenArtifact).totalCount} 成功）`
        : null,
      reviewNote: null,
      stale: false,
      staleReason: null,
      trialPending: false,
      ...(!params.asyncPending ? { executionKey: null } : {}),
      ...(params.taskIds ? { taskIds: params.taskIds } : {}),
      ...(nextHistoricalTaskIds.length > 0 ? { historicalTaskIds: nextHistoricalTaskIds } : {}),
    },
  }

  if (params.asyncPending) {
    const partialMediaError = nextStageStates[params.stage].error
    return {
      currentStage: params.stage,
      status: 'running',
      stageStates: nextStageStates,
      stageOutputs: nextOutputs,
      errorMessage: partialMediaError ?? null,
      outcome: 'running',
    }
  }

  if (requiresReview) {
    return {
      currentStage: params.stage,
      status: 'waiting_review',
      stageStates: nextStageStates,
      stageOutputs: nextOutputs,
      errorMessage: null,
      outcome: 'waiting_review',
    }
  }

  const defaultNextStage = getNextWorkflowStage(params.stage, params.templateStages)
  const nextStage =
    params.nextStageOverride
    && isWorkflowStage(params.nextStageOverride)
    && getStageIndex(params.nextStageOverride) > getStageIndex(params.stage)
      ? params.nextStageOverride
      : defaultNextStage
  if (isPastedScriptSkipIn && nextStage === 'asset_extraction') {
    nextStageStates.script_rewrite = {
      ...nextStageStates.script_rewrite,
      status: 'skipped',
      finishedAt: params.finishedAtIso,
      reviewNote: '直接导入剧本，跳过改编阶段',
      error: null,
      stale: false,
      staleReason: null,
    }
  }
  return {
    currentStage: nextStage || params.stage,
    status: nextStage ? 'queued' : 'completed',
    stageStates: nextStageStates,
    stageOutputs: nextOutputs,
    errorMessage: null,
    outcome: 'completed',
  }
}

export function applyReviewActionToItemState(params: {
  item: Pick<BatchItemDTO, 'currentStage' | 'status' | 'stageStates' | 'stageOutputs' | 'errorMessage'>
  stage: WorkflowStage
  templateStages: readonly WorkflowTemplateStageConfig[]
  action: 'approve' | 'reject' | 'save_draft' | 'skip'
  editedOutput?: Record<string, unknown> | null
  reviewNote?: string | null
  clearStale?: boolean
  skipScriptRewrite?: boolean
}): {
  currentStage: WorkflowStage
  status: BatchItemStatus
  stageStates: Record<WorkflowStage, BatchStageState>
  stageOutputs: BatchItemStageOutputs
  errorMessage: string | null
} {
  const outputChanged = hasStageOutputChanged(params.item.stageOutputs[params.stage], params.editedOutput)

  // Never touch upstream stageOutputs; only update `params.stage` when editedOutput is provided.
  const nextOutputs: BatchItemStageOutputs = params.editedOutput
    ? {
        ...params.item.stageOutputs,
        [params.stage]: params.editedOutput,
      }
    : { ...params.item.stageOutputs }

  if (params.stage !== 'video_gen' && (outputChanged || params.action === 'skip')) {
    delete nextOutputs.legacyBoardCheckpoint
  }
  const stageLabel = WORKFLOW_STAGE_META[params.stage].label
  // Only mark downstream stages stale when the stage output actually changed (both save_draft and approve).
  const shouldMarkDownstreamStale = outputChanged
  const baseStageStates = shouldMarkDownstreamStale
    ? markDownstreamStagesStale(
        params.item.stageStates,
        params.stage,
        `上游「${stageLabel}」内容已手动编辑，下游结果可能已过期`,
      )
    : { ...params.item.stageStates }

  const existingStageState = baseStageStates[params.stage]

  if (params.action === 'skip') {
    const nowIso = new Date().toISOString()
    const nextStage = getNextWorkflowStage(params.stage, params.templateStages)
    return {
      currentStage: nextStage || params.stage,
      status: nextStage ? 'queued' : 'completed',
      stageStates: {
        ...baseStageStates,
        [params.stage]: {
          ...existingStageState,
          status: 'skipped',
          finishedAt: nowIso,
          reviewNote: cleanText(params.reviewNote) || '跳过改编，直接使用原剧本',
          executionKey: null,
          error: null,
          stale: false,
          staleReason: null,
        },
      },
      stageOutputs: nextOutputs,
      errorMessage: null,
    }
  }

  if (params.action === 'approve') {
    const skipS2OnApprove =
      params.stage === 'script_analysis'
      && (params.skipScriptRewrite === true || baseStageStates.script_rewrite?.status === 'skipped')
    const nextStage = skipS2OnApprove
      ? (getNextWorkflowStage('script_rewrite', params.templateStages) || 'asset_extraction')
      : getNextWorkflowStage(params.stage, params.templateStages)
    const nextStageStates: Record<WorkflowStage, BatchStageState> = {
      ...baseStageStates,
      [params.stage]: {
        ...existingStageState,
        status: 'approved',
        reviewNote: cleanText(params.reviewNote) || null,
        executionKey: null,
        error: null,
        stale: false,
        staleReason: null,
      },
    }
    if (params.stage === 'script_analysis' && params.skipScriptRewrite === true) {
      nextStageStates.script_rewrite = {
        ...nextStageStates.script_rewrite,
        status: 'skipped',
        finishedAt: new Date().toISOString(),
        reviewNote: '跳过改编，直接使用原剧本',
        error: null,
        stale: false,
        staleReason: null,
      }
    }
    return {
      currentStage: nextStage || params.stage,
      status: nextStage ? 'queued' : 'completed',
      stageStates: nextStageStates,
      stageOutputs: nextOutputs,
      errorMessage: null,
    }
  }

  if (params.action === 'save_draft') {
    const shouldClearStale = params.clearStale !== false
    return {
      currentStage: params.item.currentStage,
      status: params.item.status,
      stageStates: {
        ...baseStageStates,
        [params.stage]: {
          ...existingStageState,
          ...(params.reviewNote !== undefined ? { reviewNote: cleanText(params.reviewNote) || null } : {}),
          ...(shouldClearStale ? { stale: false, staleReason: null } : {}),
        },
      },
      stageOutputs: nextOutputs,
      errorMessage: params.item.errorMessage,
    }
  }

  // Reject keeps item at this stage in waiting_review for inline edit or Skill-swapped rerun
  return {
    currentStage: params.stage,
    status: 'waiting_review',
    stageStates: {
      ...baseStageStates,
      [params.stage]: {
        ...existingStageState,
        status: 'waiting_review',
        reviewNote: cleanText(params.reviewNote) || '需修改后重新审核',
        executionKey: null,
      },
    },
    stageOutputs: nextOutputs,
    errorMessage: null,
  }
}

// ============================================================
// Stage Core Runners (shared by runBatchItemStage & runStageSkillTrial)
// ============================================================

export interface WorkflowStageExecutionMeta {
  legacyBoardCheckpoint?: LegacyBoardCheckpoint
  qcReport?: ReturnType<typeof evaluateWorkflowQuality>
  modelKey?: string
  usage?: WorkflowStageUsage
  costEntries?: Array<{ modelKey?: string | null; inputTokens: number; outputTokens: number }>
  /** Exact wallet CNY settled across all LLM calls in this stage execution. */
  chargedCostCny?: number
}

function addChargedCost(meta: WorkflowStageExecutionMeta | undefined, cny: number | undefined): void {
  if (!meta || typeof cny !== 'number' || !Number.isFinite(cny) || cny < 0) return
  meta.chargedCostCny = (meta.chargedCostCny || 0) + cny
}

function recordPackageErrorUsage(meta: WorkflowStageExecutionMeta | undefined, err: unknown): void {
  if (!meta) return
  const snapshot = consumePackageUsageFromError(err)
  if (!snapshot) return
  if (snapshot.modelKey) meta.modelKey = snapshot.modelKey
  if (
    snapshot.usage
    && (snapshot.usage.inputTokens > 0 || snapshot.usage.outputTokens > 0 || (snapshot.usage.calls ?? 0) > 0)
  ) {
    meta.usage = addUsage(meta.usage, snapshot.usage)
  }
  addChargedCost(meta, snapshot.chargedCostCny)
}

async function generateStageLlmArtifactWithQc<T>(params: {
  stage: WorkflowStage
  skill: WorkflowSkillDTO
  systemPrompt: string
  userPrompt: string
  invoke: (userPrompt: string, maxTokens?: number) => Promise<{
    json: Record<string, unknown>
    modelKey: string
    usage?: { inputTokens: number; outputTokens: number; calls?: number }
    chargedCostCny?: number
    truncated?: boolean
  }>
  normalize: (json: Record<string, unknown>) => T
  validateRaw?: (json: Record<string, unknown>, meta?: { truncated?: boolean }) => void
  validateNormalized?: (artifact: T) => void
  maxTokens?: number
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<T> {
  let currentPrompt = params.userPrompt
  for (let retryCount = 0; retryCount <= 1; retryCount += 1) {
    let invokeResult: Awaited<ReturnType<typeof params.invoke>>
    try {
      invokeResult = await params.invoke(currentPrompt, params.maxTokens)
    } catch (err) {
      recordPackageErrorUsage(params.executionMeta, err)
      throw err
    }
    const { json, modelKey, usage, chargedCostCny, truncated } = invokeResult
    if (params.executionMeta) {
      params.executionMeta.modelKey = modelKey
      if (usage) params.executionMeta.usage = addUsage(params.executionMeta.usage, usage)
      addChargedCost(params.executionMeta, chargedCostCny)
    }
    let artifact: T
    try {
      params.validateRaw?.(json, { truncated })
      artifact = params.normalize(json)
      params.validateNormalized?.(artifact)
    } catch (error) {
      if (error instanceof StrictBoardError) throw new ApiError('QC_FAILED',{message:error.message})
      const isProductProtection = error instanceof ProductProtectionError
      if (isProductProtection && retryCount >= 1) throw error
      const report = evaluateWorkflowQuality({ stage: params.stage, artifact: json, qcRules: null, retryCount })
      report.status = 'failed'
      report.violations = [{
        rule: 'structure',
        message: error instanceof Error ? error.message : String(error),
        path: isProductProtection
          ? 'product'
          : params.stage === 'storyboard' ? 'shots' : params.stage === 'asset_extraction' ? 'items' : 'scenes',
      }]
      if (params.executionMeta) params.executionMeta.qcReport = report
      if (retryCount === 0) {
        if (isProductProtection) {
          const audit = currentPackageSession(params.skill)?.audit
          if (audit?.issues.length) {
            const idx = audit.issues.lastIndexOf(error.message)
            if (idx >= 0) audit.issues.splice(idx, 1)
          }
        }
        currentPrompt = `${params.userPrompt}\n\n${buildQcCorrectionPrompt(report)}`
        continue
      }
      throw new ApiError('QC_FAILED', { message: report.violations[0].message, qc: report as unknown as Record<string, unknown> })
    }

    const report = evaluateWorkflowQuality({
      stage: params.stage,
      artifact: artifact as OriginalScriptArtifact | RewrittenScriptArtifact | StoryboardArtifact | Record<string, unknown>,
      qcRules: params.skill.qcRules,
      retryCount,
    })
    if (params.executionMeta) params.executionMeta.qcReport = report
    if (report.status === 'failed') {
      if (params.stage === 'storyboard') {
        report.status = 'passed'
        return { ...artifact, qc: report }
      }
      if (retryCount === 0) {
        currentPrompt = `${params.userPrompt}\n\n${buildQcCorrectionPrompt(report)}`
        continue
      }
      throw new ApiError('QC_FAILED', {
        message: `质量检查仍未通过：${report.violations.map((item) => item.message).join('；')}`,
        qc: report as unknown as Record<string, unknown>,
      })
    }
    return { ...artifact, qc: report }
  }
  throw new ApiError('QC_FAILED', { message: '质量检查失败，已停止重试。' })
}

async function loadWorkspaceMaterials(workspaceOwnerId: string, types: Array<'image' | 'video' | 'audio'>, limit = 250) {
  const workspaceUsers = await prisma.user.findMany({
    where: workspaceUserWhere(workspaceOwnerId),
    select: { id: true },
  })
  const workspaceUserIds = workspaceUsers.map((u) => u.id)
  if (workspaceUserIds.length === 0) return []
  return await prisma.frameosMaterial.findMany({
    where: {
      userId: { in: workspaceUserIds },
      type: { in: types },
      status: 'ready',
      deletedAt: null,
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      projectId: true,
      title: true,
      type: true,
      resultUrl: true,
      storageKey: true,
      metadata: true,
    },
  })
}

async function executeStage1ScriptAnalysisCore(params: {
  workspaceOwnerId: string
  actorId?: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  stageParams: ScriptAnalysisStageParams
  executionKey?: string | null
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<OriginalScriptArtifact> {
  // Option B: Text script standardization via S1 text LLM pipeline (or exempt fast-path for strict grouped/JSON imports)
  if (params.item.inputPayload.skipVideoAnalysis || (
    params.item.inputPayload.pastedScript
    && !params.item.inputPayload.sourceVideoStorageKey
    && !params.item.inputPayload.sourceVideoMaterialId
  )) {
    const pasted = cleanText(params.item.inputPayload.pastedScript).slice(0, 200_000)
    if (!pasted) {
      throw new ApiError('INVALID_PARAMS', { message: '已选择跳过视频解析，请粘贴或导入原剧本文本。' })
    }
    const platformDefaultLlmKey = resolvePlatformDefaultForExecutor(
      getPlatformServiceConfigResponse(),
      'llm',
      { userId: params.actorId, actorId: params.actorId, workspaceOwnerId: params.workspaceOwnerId },
    )
    const priority = resolveStageLlmModelPriority({
      userSelectedTextModelKey: params.modelConfig.textModelKey,
      platformDefaultLlmModelKey: platformDefaultLlmKey,
      skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
    })
    const artifact = await standardizePastedScriptWithLlm({
      title: params.item.title,
      pastedScript: pasted,
      durationTargetSec: params.item.inputPayload.durationTargetSec,
      skill: params.skill,
      customInstruction: params.stageParams.customInstruction,
      productName: params.item.inputPayload.productName,
      extraNotes: params.item.inputPayload.extraNotes,
      compileSkillPrompt: (selectedSkill) =>
        buildSystemPromptWithExamples(
          {
            systemPrompt: selectedSkill.systemPrompt ?? '',
            fewShotExamples: selectedSkill.fewShotExamples ?? [],
            ...selectedSkill,
          },
          { mode: 'inline' },
        ),
      executionMeta: params.executionMeta,
      callLlmJson: async ({ action, systemPrompt, userPrompt, maxTokens }) => {
        const res = await callWorkflowLlmJson({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId || params.workspaceOwnerId,
          projectId: params.projectId,
          action,
          modelKey: priority.requestedModelKey,
          explicitModel: priority.explicitRequested,
          temperature: 0.2,
          maxTokens,
          systemPrompt,
          userPrompt,
        })
        if (params.executionMeta) {
          params.executionMeta.modelKey = res.modelKey
          if (res.usage) {
            params.executionMeta.usage = addUsage(params.executionMeta.usage, res.usage)
          }
          addChargedCost(params.executionMeta, res.chargedCostCny)
        }
        return res
      },
    })
    const report = evaluateWorkflowQuality({
      stage: 'script_analysis',
      artifact,
      qcRules: params.skill.qcRules,
    })
    if (params.executionMeta) params.executionMeta.qcReport = report
    if (report.status === 'failed') {
      throw new ApiError('QC_FAILED', { message: '导入剧本未通过质量检查，请修改后重试。', qc: report as unknown as Record<string, unknown> })
    }
    return { ...artifact, qc: report }
  }

  // Option A: Video analysis via selected engine (Gemini 3.8 Flash vs Volcengine Ark Doubao Seed 2.1 Pro)
  const rawStorageKey = cleanText(params.item.inputPayload.sourceVideoStorageKey)
  const rawMaterialId = cleanText(params.item.inputPayload.sourceVideoMaterialId)
  let storageKey = ''
  let fileName = cleanText(params.item.inputPayload.sourceVideoFileName)

  if (rawMaterialId || rawStorageKey) {
    const workspaceUsers = typeof prisma.user?.findMany === 'function'
      ? await prisma.user.findMany({
          where: workspaceUserWhere(params.workspaceOwnerId),
          select: { id: true },
        })
      : []
    const workspaceUserIds = Array.from(new Set([params.workspaceOwnerId, ...workspaceUsers.map((u) => u.id)]))
    const mat = rawMaterialId
      ? await prisma.frameosMaterial.findFirst({
          where: {
            id: rawMaterialId,
            userId: { in: workspaceUserIds },
            deletedAt: null,
          },
          select: { storageKey: true, title: true },
        })
      : await prisma.frameosMaterial.findFirst({
          where: {
            storageKey: rawStorageKey,
            userId: { in: workspaceUserIds },
            deletedAt: null,
          },
          select: { storageKey: true, title: true },
        })
    if (mat?.storageKey) {
      storageKey = mat.storageKey
      fileName = fileName || cleanText(mat.title)
    } else if (rawMaterialId || rawStorageKey) {
      throw new ApiError('FORBIDDEN', {
        message: '源视频不存在或不属于当前工作区，请重新从素材库选择或上传。',
      })
    }
  }

  if (!storageKey) {
    throw new ApiError('INVALID_PARAMS', {
      message: '请先上传或从素材库选择源视频，或切换为「粘贴剧本跳过解析」模式。',
    })
  }

  const videoEngine = normalizeVideoUnderstandingModel(
    params.stageParams.videoUnderstandingModel || params.modelConfig.videoUnderstandingModel,
  )

  const userPromptLines = [
    '请按照系统提示词要求完整拆解当前视频并输出严格 JSON。',
    params.stageParams.customInstruction ? `额外导演关注点：${params.stageParams.customInstruction}` : '',
    params.item.inputPayload.productName ? `关联商品/主题线索：${params.item.inputPayload.productName}` : '',
    params.item.inputPayload.extraNotes ? `补充背景备注：${params.item.inputPayload.extraNotes}` : '',
  ].filter(Boolean)

  const actorId = params.actorId || params.workspaceOwnerId
  const persistCheckpoint = params.executionKey
    ? async (
        checkpoint: NonNullable<BatchItemDTO['stageOutputs']['longVideoCheckpoint']>,
        progress: NonNullable<BatchStageState['longVideoProgress']>,
      ) => {
        await updateBatchItemWithRetry(params.item.id, (latest) => {
          const current = mapBatchItemRow(latest)
          if (!matchesStageExecutionKey(current, 'script_analysis', params.executionKey)) return null
          return {
            stageOutputs: {
              ...current.stageOutputs,
              longVideoCheckpoint: checkpoint,
            },
            stageStates: {
              ...current.stageStates,
              script_analysis: {
                ...current.stageStates.script_analysis,
                longVideoProgress: progress,
              },
            },
          }
        }, { workspaceOwnerId: params.workspaceOwnerId })
      }
    : undefined

  const persistProgress = params.executionKey
    ? async (progress: NonNullable<BatchStageState['longVideoProgress']>) => {
        await updateBatchItemWithRetry(params.item.id, (latest) => {
          const current = mapBatchItemRow(latest)
          if (!matchesStageExecutionKey(current, 'script_analysis', params.executionKey)) return null
          return {
            stageStates: {
              ...current.stageStates,
              script_analysis: {
                ...current.stageStates.script_analysis,
                longVideoProgress: progress,
              },
            },
          }
        }, { workspaceOwnerId: params.workspaceOwnerId })
      }
    : undefined

  try {
    for (let retryCount = 0; retryCount <= 1; retryCount += 1) {
      const promptText = retryCount === 0
        ? userPromptLines.join('\n')
        : `${userPromptLines.join('\n')}\n\n${buildQcCorrectionPrompt(params.executionMeta?.qcReport || { status: 'failed', violations: [], retryCount, checkedAt: new Date().toISOString() })}`

      const analyzed = await analyzeStorageVideoForStage1({
        storageKey,
        fileName: fileName || undefined,
        itemTitle: params.item.title || fileName || '源视频解析剧本',
        workspaceOwnerId: params.workspaceOwnerId,
        actorId,
        projectId: params.projectId,
        videoEngine,
        systemPrompt: buildSystemPromptWithExamples(params.skill, { mode: 'inline' }),
        userPrompt: promptText,
        samplingPreset: params.stageParams.samplingPreset || 'standard',
        detectSceneCuts: params.stageParams.detectSceneCuts !== false,
        knownDurationSec: params.item.inputPayload.sourceVideoDurationSec ?? null,
        existingCheckpoint: params.item.stageOutputs.longVideoCheckpoint ?? null,
        onCheckpointUpdate: persistCheckpoint,
        onProgressUpdate: persistProgress,
        onUsage: (entry) => {
          if (!params.executionMeta) return
          if (!params.executionMeta.modelKey) params.executionMeta.modelKey = entry.modelKey
          params.executionMeta.usage = addUsage(params.executionMeta.usage, entry)
          if (!params.executionMeta.costEntries) params.executionMeta.costEntries = []
          params.executionMeta.costEntries.push(entry)
        },
        onChargedCost: (cny) => {
          addChargedCost(params.executionMeta, cny)
        },
        callMergeLlmJson: async (mergeInput) => {
          const mergeRes = await callWorkflowLlmJson({
            workspaceOwnerId: params.workspaceOwnerId,
            actorId,
            projectId: params.projectId,
            action: 'batch-workflow.long_video_merge',
            modelKey: params.modelConfig.textModelKey,
            temperature: 0.25,
            systemPrompt: mergeInput.systemPrompt,
            userPrompt: mergeInput.userPrompt,
            maxTokens: mergeInput.maxTokens ?? 8000,
          })
          addChargedCost(params.executionMeta, mergeRes.chargedCostCny)
          return mergeRes
        },
      })

      let artifact: OriginalScriptArtifact
      if (analyzed.mode === 'segmented') {
        if (params.executionMeta) {
          params.executionMeta.modelKey = analyzed.modelKey
          // Segmented usage is already recorded per-call via `onUsage` with exact segment/merge model keys;
          // only fall back to `analyzed.usage` when custom deps bypassed `onUsage`.
          if (analyzed.usage && (!params.executionMeta.costEntries || params.executionMeta.costEntries.length === 0)) {
            params.executionMeta.usage = addUsage(params.executionMeta.usage, analyzed.usage)
          }
        }
        artifact = analyzed.artifact
        const report = evaluateWorkflowQuality({
          stage: 'script_analysis',
          artifact,
          // Segmented long videos naturally exceed short-video maxChars/maxShots bounds; enforce keywords & minShots only.
          qcRules: params.skill.qcRules
            ? {
                ...params.skill.qcRules,
                maxChars: undefined,
                maxShots: undefined,
              }
            : null,
          retryCount,
        })
        if (params.executionMeta) params.executionMeta.qcReport = report
        return { ...artifact, qc: report }
      }

      const result = analyzed.rawResult
      if (params.executionMeta) {
        params.executionMeta.modelKey = result.model
        if (result.usage) params.executionMeta.usage = addUsage(params.executionMeta.usage, result.usage)
      }
      artifact = normalizeStage1OriginalScript({
        raw: result.json,
        rawText: result.text,
        item: params.item,
        durationSeconds: result.durationSeconds ?? analyzed.durationSec,
        cutHints: result.cutHints,
        arkFileId: result.fileId,
        arkModel: result.model,
      })
      const report = evaluateWorkflowQuality({ stage: 'script_analysis', artifact, qcRules: params.skill.qcRules, retryCount })
      if (params.executionMeta) params.executionMeta.qcReport = report
      if (report.status === 'failed' && retryCount === 0) continue
      if (report.status === 'failed') {
        throw new ApiError('QC_FAILED', { message: '质量检查失败', qc: report as unknown as Record<string, unknown> })
      }
      return { ...artifact, qc: report }
    }
    throw new ApiError('QC_FAILED', { message: '质量检查失败' })
  } catch (error) {
    if (error instanceof ApiError || isBillingPassthroughError(error)) throw error
    const detail = error instanceof Error ? error.message : String(error)
    throw new ApiError('EXTERNAL_ERROR', { message: detail })
  }
}

interface Stage2RewriteChunk {
  chunkIndex: number
  label: string
  beats: OriginalScriptBeat[]
  targetSec: number
  recommendedMinScenes: number
  recommendedMaxScenes: number
}

/**
 * Derives a single S1 beat's natural duration in seconds without inflating short 3-7s beats to 10s.
 */
export function resolveSingleBeatDurationSec(beat: OriginalScriptBeat): number {
  if (
    typeof beat.startSec === 'number'
    && Number.isFinite(beat.startSec)
    && typeof beat.endSec === 'number'
    && Number.isFinite(beat.endSec)
    && beat.endSec > beat.startSec
  ) {
    return Math.max(2, beat.endSec - beat.startSec)
  }
  const spokenLen = (beat.dialogue || beat.voiceover || '').trim().length
  if (spokenLen > 0) {
    return Math.max(3, Math.round(spokenLen / 5.5))
  }
  const actionLen = (beat.visualAction || '').trim().length
  if (actionLen > 0) {
    return Math.max(3, Math.min(12, Math.round(actionLen / 18) + 2))
  }
  return Math.max(3, Math.round(18 / 5.5))
}

function estimateBeatSpanSec(beats: readonly OriginalScriptBeat[]): number {
  let sum = 0
  for (const b of beats) {
    sum += resolveSingleBeatDurationSec(b)
  }
  return beats.length <= 1 ? Math.max(3, sum) : Math.max(10, sum)
}

/**
 * Partitions a long-form S1 script (>= 180s and >= 16 beats or >= 3 chapters) into 3–6 balanced chunks
 * aligned on chapter boundaries whenever possible, so S2 can rewrite all chunks in parallel.
 */
function partitionBeatsForParallelRewrite(
  scopedBeats: readonly OriginalScriptBeat[],
  chapters: readonly OriginalScriptChapter[] | null | undefined,
  totalTargetSec: number,
): Stage2RewriteChunk[] {
  const rawGroups: Array<{ label: string; beats: OriginalScriptBeat[] }> = []

  if (chapters && chapters.length >= 3) {
    const targetChunkCount = Math.min(6, Math.max(3, Math.round(scopedBeats.length / 12)))
    const idealBeatsPerChunk = Math.max(6, Math.ceil(scopedBeats.length / targetChunkCount))

    let curLabels: string[] = []
    let curBeats: OriginalScriptBeat[] = []
    for (let i = 0; i < chapters.length; i += 1) {
      const ch = chapters[i]
      const chBeats = scopedBeats.filter(
        (b) => b.beatIndex >= ch.beatStartIndex && b.beatIndex <= ch.beatEndIndex,
      )
      if (chBeats.length === 0) continue
      const remainingChapters = chapters.length - i
      const remainingChunksNeeded = Math.max(1, targetChunkCount - rawGroups.length)
      const wouldOverflow = curBeats.length > 0
        && (
          curBeats.length >= idealBeatsPerChunk
          || (curBeats.length + chBeats.length > idealBeatsPerChunk + 2 && remainingChapters >= remainingChunksNeeded - 1)
        )
        && rawGroups.length < targetChunkCount - 1
      if (wouldOverflow) {
        rawGroups.push({ label: curLabels.join(' / '), beats: curBeats })
        curLabels = []
        curBeats = []
      }
      curLabels.push(`第${ch.chapterIndex}章《${ch.title}》`)
      curBeats.push(...chBeats)
    }
    if (curBeats.length > 0) {
      rawGroups.push({ label: curLabels.join(' / '), beats: curBeats })
    }
  } else {
    const targetChunkCount = Math.min(6, Math.max(3, Math.round(scopedBeats.length / 12)))
    const chunkSize = Math.ceil(scopedBeats.length / targetChunkCount)
    for (let start = 0; start < scopedBeats.length; start += chunkSize) {
      const slice = scopedBeats.slice(start, start + chunkSize)
      if (slice.length === 0) continue
      rawGroups.push({
        label: `节拍 #${slice[0].beatIndex}-#${slice[slice.length - 1].beatIndex}`,
        beats: slice,
      })
    }
  }

  const weights = rawGroups.map((g) => estimateBeatSpanSec(g.beats))
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1
  let allocatedSec = 0

  return rawGroups.map((group, idx) => {
    const isLast = idx === rawGroups.length - 1
    const rawSec = isLast
      ? Math.max(20, totalTargetSec - allocatedSec)
      : Math.max(20, Math.round((totalTargetSec * weights[idx]) / totalWeight))
    allocatedSec += rawSec
    const minScenes = Math.max(3, Math.min(25, Math.round(Math.max(group.beats.length * 0.55, rawSec / 38))))
    const maxScenes = Math.max(minScenes + 3, Math.min(35, Math.round(Math.max(group.beats.length * 1.1, rawSec / 14))))
    return {
      chunkIndex: idx,
      label: group.label,
      beats: group.beats,
      targetSec: rawSec,
      recommendedMinScenes: minScenes,
      recommendedMaxScenes: maxScenes,
    }
  })
}

export function buildStage2ProductReplacementInstruction(params: {
  stageParams?: ScriptRewriteStageParams | null
  inputPayload?: Partial<Pick<BatchItemDTO['inputPayload'], 'productName' | 'sellingPoints' | 'hookAngle' | 'ctaText'>> | null
}): {
  replaceProduct: boolean
  targetProductName: string | null
  productBrief?: ScriptRewriteStageParams['productBrief']
  promptBlock: string
} {
  const stageParams = params.stageParams || undefined
  const inputPayload = params.inputPayload || undefined

  if (stageParams?.replaceProduct === false) {
    return {
      replaceProduct: false,
      targetProductName: null,
      productBrief: undefined,
      promptBlock: '',
    }
  }

  const mergedProductName = cleanText(stageParams?.productBrief?.productName)
    || cleanText(inputPayload?.productName)
  const mergedSellingPoints = stageParams?.productBrief?.sellingPoints?.length
    ? stageParams.productBrief.sellingPoints
    : inputPayload?.sellingPoints
  const mergedHookAngle = cleanText(stageParams?.productBrief?.hookAngle)
    || cleanText(inputPayload?.hookAngle)
    || undefined
  const mergedCtaText = cleanText(stageParams?.productBrief?.ctaText)
    || cleanText(inputPayload?.ctaText)
    || undefined

  if (stageParams?.replaceProduct === true) {
    if (!mergedProductName) {
      return {
        replaceProduct: false,
        targetProductName: null,
        productBrief: undefined,
        promptBlock: '',
      }
    }
    const productBrief: NonNullable<ScriptRewriteStageParams['productBrief']> = {
      productName: mergedProductName,
      ...(mergedSellingPoints && mergedSellingPoints.length > 0 ? { sellingPoints: mergedSellingPoints } : {}),
      ...(mergedHookAngle ? { hookAngle: mergedHookAngle } : {}),
      ...(mergedCtaText ? { ctaText: mergedCtaText } : {}),
    }
    const lines = [
      '【带货商品替换要求（必须严格执行）】：',
      `- 目标替换商品：「${mergedProductName}」`,
      `- 请将原剧本/原视频中的原有商品、核心带货道具、产品痛点、使用演示桥段、口碑反转与口播话术，全面自然地替换为「${mergedProductName}」，严禁在改编后的任何场次、对白、旁白、花字或道具描写中残留原商品名称或无关品类。`,
      `- 请围绕「${mergedProductName}」的真实消费场景、目标人群痛点、可拍视觉展示动作（如开箱/材质细节特写/对比体验/真实效果反馈）与带货转化钩子重写剧情冲突与台词，让剧情爽感与带货卖点高度匹配、自然种草不生硬。`,
      ...(productBrief.sellingPoints && productBrief.sellingPoints.length > 0
        ? [`- 核心卖点参考：${productBrief.sellingPoints.join('、')}`]
        : []),
      ...(productBrief.hookAngle ? [`- 切入钩子角度：${productBrief.hookAngle}`] : []),
      ...(productBrief.ctaText ? [`- 引导转化话术：${productBrief.ctaText}`] : []),
    ]
    return {
      replaceProduct: true,
      targetProductName: mergedProductName,
      productBrief,
      promptBlock: lines.join('\n'),
    }
  }

  const legacyBrief = stageParams?.productBrief || (
    mergedProductName
      ? {
          productName: mergedProductName,
          sellingPoints: mergedSellingPoints,
          hookAngle: mergedHookAngle,
          ctaText: mergedCtaText,
        }
      : undefined
  )
  return {
    replaceProduct: false,
    targetProductName: cleanText(legacyBrief?.productName) || null,
    productBrief: legacyBrief,
    promptBlock: legacyBrief ? `带货/商品植入信息：\n${JSON.stringify(legacyBrief, null, 2)}` : '',
  }
}

async function executeStage2LongFormParallelCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  stageParams: ScriptRewriteStageParams
  stageModelOverride?: string | null
  s1: OriginalScriptArtifact
  scopedBeats: OriginalScriptBeat[]
  singlePart: boolean
  effectiveChapters?: OriginalScriptChapter[] | null
  resolvedDuration: ReturnType<typeof resolveStage2TargetDuration>
  intensityLabel: string
  productBrief?: ScriptRewriteStageParams['productBrief']
  productPromptBlock?: string
  protectedNames?: string[]
  isCommerceMode?: boolean
  softProductProtection?: boolean
  targetProductName?: string | null
  visualStyle: ReturnType<typeof resolveEffectiveWorkflowVisualStyle>
  hasStructuredDialogueLines: boolean
  effectiveSkillForQc: WorkflowSkillDTO
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<RewrittenScriptArtifact> {
  const chunks = params.singlePart ? [{ chunkIndex: 0, label: '完整剧本', beats: params.scopedBeats,
    targetSec: params.resolvedDuration.targetSec, recommendedMinScenes: 1,
    recommendedMaxScenes: Math.max(2, Math.ceil(params.resolvedDuration.targetSec / 8)) }] : partitionBeatsForParallelRewrite(
    params.scopedBeats,
    params.effectiveChapters,
    params.resolvedDuration.targetSec,
  )
  const platformDefaultLlm = resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  })
  const llmPriority = resolveStageLlmModelPriority({
    stageModelOverride: params.stageModelOverride,
    userSelectedTextModelKey: params.modelConfig.textModelKey,
    platformDefaultLlmModelKey: platformDefaultLlm,
    skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
  })
  const modelKey = llmPriority.requestedModelKey
  const temperature = params.skill.modelPreferences?.temperature ?? params.modelConfig.textCreativity ?? 0.65

  const recordUsage = (res: { modelKey: string; usage?: { inputTokens: number; outputTokens: number; calls?: number }; chargedCostCny?: number }) => {
    if (!params.executionMeta) return
    params.executionMeta.modelKey = res.modelKey
    if (res.usage) {
      params.executionMeta.usage = addUsage(params.executionMeta.usage, res.usage)
    }
    addChargedCost(params.executionMeta, res.chargedCostCny)
  }

  // Phase 1: Fast global bible + unified cast rename lock (~5-10s)
  const outlineSummary = chunks.map((ch) => ({
    part: `${ch.chunkIndex + 1}/${chunks.length}`,
    label: ch.label,
    targetSec: ch.targetSec,
    beatRange: `${ch.beats[0]?.beatIndex}-${ch.beats[ch.beats.length - 1]?.beatIndex}`,
    keyEvents: ch.beats.slice(0, 4).map((b) => (b.visualAction || b.dialogue).slice(0, 60)),
  }))

  const rewriteSession = currentPackageSession(params.skill)
  const scopedStory = rewriteSession ? JSON.stringify(params.scopedBeats.map(b => [b.beatIndex, b.sceneHeading, b.visualAction, b.dialogue, b.voiceover])) : ''
  const includeStory = scopedStory.length > 0 && scopedStory.length <= 32000
  const isCommerceMode = params.isCommerceMode ?? Boolean(
    params.protectedNames !== undefined ||
    params.targetProductName ||
    params.productBrief,
  )
  if (rewriteSession) rewriteSession.audit.commerceMode = isCommerceMode
  const gates = rewriteSession?.audit.stagedReview ? stagedChecks(rewriteSession.audit, rewriteSession.files['SKILL.md'],
    scopedStory, async (action, prompt) => {
      const systemPrompt = '本次仅执行指定的剧本审核或局部修订。按照本轮 JSON 契约返回，禁止脚本。'
      const userPrompt = [params.intensityLabel, params.productPromptBlock, params.stageParams.customInstruction,
        `目标时长 ${params.resolvedDuration.targetSec} 秒`, prompt].filter(Boolean).join('\n')
      if (userPrompt.length + packagePrompt(rewriteSession, systemPrompt, `batch-workflow.script_rewrite.${action}`, { recordAudit: false }).length > 400000) throw Error('审核内容超过上下文上限，已停止。')
      try {
        const result = await callWorkflowLlmJson({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId,
          projectId: params.projectId, action: `batch-workflow.script_rewrite.${action}`, modelKey,
          temperature: 0.2, systemPrompt, userPrompt, skill: params.skill, maxTokens: 16000 })
        recordUsage(result)
        return result.json
      } catch (err) {
        recordPackageErrorUsage(params.executionMeta, err)
        throw err
      }
    }, [...(params.protectedNames ?? []), ...(params.targetProductName ? [params.targetProductName] : [])], { commerceMode: isCommerceMode, rewriteIntensity: params.stageParams.rewriteIntensity, softGates: true }) : null
  const bibleResolution = params.stageParams.bibleProtectionResolution
  const pendingBible = bibleResolution ? recoverPendingBibleProtection(params.item) : null
  if (bibleResolution && !pendingBible) {
    throw Error('未找到可恢复的总纲商品保护现场，请重新执行洗稿。')
  }
  if (gates && rewriteSession) {
    if (!includeStory || !chunks.length) throw Error('分阶段审核需要完整源节拍，请缩小选中章节范围。')
    if (rewriteSession.audit.limit < chunks.length + 5) {
      const minRequired = chunks.length + 5
      throw Error(`当前剧本共分 ${chunks.length} 段，开启分阶段审核（含 G1–G4 审核与修订预留）至少需要 ${minRequired} 次请求（当前「阶段请求上限」为 ${rewriteSession.audit.limit} 次）。请点击「执行设置」按钮，在弹窗中将「阶段请求上限」调高至至少 ${Math.min(48, minRequired)}，或取消勾选「分阶段审核与局部修订」后重试。`)
    }
    if (pendingBible) {
      const priorG1 = params.item.stageOutputs.packageReports?.script_rewrite?.gates?.find((g) => g.gate === 'G1')
      if (priorG1 && (!rewriteSession.audit.gates || !rewriteSession.audit.gates.some((g) => g.gate === 'G1'))) {
        rewriteSession.audit.gates = [priorG1]
      }
    } else {
      await gates.check('G1', null)
    }
  }
  if (rewriteSession && !includeStory) rewriteSession.audit.issues.push('总纲节拍超过 32000 字，使用段落摘要，请重点核对跨段交接。')
  const bibleJsonTemplate: Record<string, unknown> = {
    title: '新剧标题',
    styleTag: '风格标签',
    rewriteSummary: '一句话改编总纲',
    changeHighlights: ['亮点1', '亮点2', '亮点3', '亮点4'],
    hookLine3s: '开场3秒钩子台词',
    conflictArc: { hook: '', escalation: '', twistOrReveal: '', climaxOrDemo: '', ctaOrEnding: '' },
    characters: [{ name: '新角色名', role: '主角/反派/配角', persona: '人设性格', voiceTone: '声线语气' }],
    characterRenameMap: { 原角色名: '新角色名' },
    locationRenameMap: { 原场景名: '新场景名' },
    propRenameMap: { 原道具或术语: '新道具或术语' },
    ...(gates ? {
      stagingPlan: [{
        part: 1,
        sceneRange: '1-7',
        targetSec: 100,
        causalChain: '本段因果链',
        knowledgeScope: '人物知情范围',
        props: '道具归属',
        ...(isCommerceMode ? { product: '商品植入点' } : {}),
        directorPrevis: '导演视听预演',
      }],
    } : {}),
    ...(rewriteSession && chunks.length > 1 ? {
      handoffs: [{
        afterPart: 1,
        state: '第一段末和第二段初共用的时间地点、人物姿势与知情范围、关键物品位置及持有人、后续须兑现的承诺',
      }],
    } : {}),
  }
  const bibleSystemPrompt = [
    buildSystemPromptWithExamples(params.skill),
    '---',
    '【长剧并行改编 · 阶段一：全剧总纲与统一角色表】',
    currentPackageSession(params.skill)
      ? '请先按安装包规定完成本阶段的事实核对和总纲设计。本轮交付全剧元数据与角色表，场次正文由后续分段提交。商品保护优先于换皮。'
      : '当前为中长剧本并行洗稿的阶段一，你**只需输出全剧元数据与统一换皮角色表**（严禁在此步输出 scenes 或 fullScriptText，请保持内部思考极简、勿逐场推演正文，直接输出精简合法的 JSON 以便极速返回）。',
    '严格只输出如下顶层 JSON 对象：',
    JSON.stringify(bibleJsonTemplate),
    rewriteSession && chunks.length > 1 ? `注意：handoffs 必须是长度为 ${chunks.length - 1} 的顶层数组（afterPart 从 1 到 ${chunks.length - 1}），不要仅嵌套在 stagingPlan 子项内。` : '',
  ].filter(Boolean).join('\n\n')

  const bibleUserPrompt = [
    gates ? `按以下 G1 证据规划每段的因果、人物知情范围、道具、商品与导演预演，写入总纲的 stagingPlan 字段。${JSON.stringify(rewriteSession?.audit.gates?.[0]?.results)}` : '',
    includeStory ? `本次范围的源节拍（编号、场景、动作、对白、旁白），用于事实与因果核对：\n${scopedStory}` : '',
    `洗稿强度：${params.intensityLabel}`,
    `全剧目标总时长：约 ${params.resolvedDuration.targetSec} 秒（约 ${(params.resolvedDuration.targetSec / 60).toFixed(1)} 分钟，共分 ${chunks.length} 段并行改编）`,
    params.visualStyle.prompt ? `项目锁定画面风格（${params.visualStyle.name || '指定画风'}）：${params.visualStyle.prompt}` : '',
    params.stageParams.tone ? `目标语调/情绪风格：${params.stageParams.tone}` : '',
    params.productPromptBlock || (params.productBrief ? `带货/商品植入信息：\n${JSON.stringify(params.productBrief, null, 2)}` : ''),
    params.stageParams.customInstruction ? `导演特别指示：${params.stageParams.customInstruction}` : '',
    `原剧本总览：\n${JSON.stringify({
      title: params.s1.title,
      summary: params.s1.summary,
      hookAnalysis: params.s1.hookAnalysis,
      characters: params.s1.characters,
      locations: params.s1.locations,
      props: params.s1.props,
      outline: outlineSummary,
    }, null, 2)}`,
  ].filter(Boolean).join('\n\n')

  const savePendingBibleProtection = (targetBible: Record<string, unknown>, error: ProductProtectionError) => {
    if (!rewriteSession) return
    rewriteSession.audit.pendingBibleProtection = {
      bibleRaw: targetBible,
      violations: error.violations,
      protectedNames: params.protectedNames ?? [],
      errorMessage: error.message,
    }
  }

  let bibleRaw: Record<string, unknown>
  if (pendingBible && bibleResolution) {
    bibleRaw = bibleResolution.mode === 'restore'
      ? restoreBibleProtectedPropMap(pendingBible.bibleRaw, pendingBible.protectedNames)
      : { ...pendingBible.bibleRaw }
    delete rewriteSession?.audit.pendingBibleProtection
    rewriteSession?.audit.events.push(
      `总纲商品保护人工裁决（${bibleResolution.mode === 'restore' ? '按原名还原' : '豁免所选词条'}）· 复用已保存总纲继续后续生成`,
    )
    if (params.protectedNames) {
      try {
        verifyProducts(params.protectedNames, '总纲', bibleRaw, currentPackageSession(params.skill)?.audit)
      } catch (err) {
        if (err instanceof ProductProtectionError) savePendingBibleProtection(bibleRaw, err)
        throw err
      }
    }
  } else {
    let bibleRes: Awaited<ReturnType<typeof callWorkflowLlmJson>>
    try {
      bibleRes = await callWorkflowLlmJson({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        projectId: params.projectId,
        action: 'batch-workflow.script_rewrite.bible',
        modelKey,
        temperature,
        systemPrompt: bibleSystemPrompt,
        userPrompt: bibleUserPrompt,
        skill: params.skill,
        maxTokens: 12000,
      })
    } catch (err) {
      recordPackageErrorUsage(params.executionMeta, err)
      throw err
    }
    recordUsage(bibleRes)
    bibleRaw = bibleRes.json
    if (params.protectedNames) {
      if (params.softProductProtection) {
        try {
          verifyProducts(params.protectedNames, '总纲', bibleRaw, currentPackageSession(params.skill)?.audit)
        } catch (err) {
          if (!(err instanceof ProductProtectionError)) throw err
          rewriteSession?.audit.issues.push(`软提示：${err.message}`)
        }
      } else {
        try {
          verifyProducts(params.protectedNames, '总纲', bibleRaw, currentPackageSession(params.skill)?.audit)
        } catch (err) {
          if (!(err instanceof ProductProtectionError)) throw err
          let latestBible = bibleRaw
          let latestErr = err
          const hasRepairBudget = !rewriteSession
            || typeof rewriteSession.audit.limit !== 'number'
            || typeof rewriteSession.audit.requests !== 'number'
            || (rewriteSession.audit.limit - rewriteSession.audit.requests >= 2)
          let repaired = false
          if (hasRepairBudget) {
            try {
              const repairRes = await callWorkflowLlmJson({
                workspaceOwnerId: params.workspaceOwnerId,
                actorId: params.actorId,
                projectId: params.projectId,
                action: 'batch-workflow.script_rewrite.bible_product_repair',
                modelKey,
                temperature: 0.2,
                maxTokens: 12000,
                skill: params.skill,
                systemPrompt: [
                  '【总纲商品名称纠偏】',
                  '你刚才输出的总纲（bible）违反了受保护商品名称锁定规则，对受保护商品进行了改名或简称。',
                  '请保留原有总纲 JSON 结构（包括 title、styleTag、rewriteSummary、characters、characterRenameMap、locationRenameMap、propRenameMap、handoffs、stagingPlan 等），将所有违规商品映射恢复为原受保护商品名不变，并同步修正总纲正文描述中的对应称呼。',
                  '只输出修正后的完整总纲 JSON 对象。',
                ].join('\n'),
                userPrompt: JSON.stringify({
                  protectedNames: params.protectedNames,
                  violations: err.violations,
                  errorMessage: err.message,
                  bible: bibleRaw,
                }),
              })
              recordUsage(repairRes)
              latestBible = { ...bibleRaw, ...repairRes.json }
              verifyProducts(params.protectedNames, '总纲', latestBible, rewriteSession?.audit)
              bibleRaw = latestBible
              repaired = true
              rewriteSession?.audit.events.push('总纲商品名称纠偏 · 第 1 次重试通过')
            } catch (repairErr) {
              if (repairErr instanceof ProductProtectionError) {
                latestErr = repairErr
              } else {
                recordPackageErrorUsage(params.executionMeta, repairErr)
              }
            }
          }
          if (!repaired) {
            savePendingBibleProtection(latestBible, latestErr)
            throw latestErr
          }
        }
      }
    }
  }

  const normalizeAndCheckBibleStructure = (raw: Record<string, unknown>) => {
    const { bible: normalized, normalizedFromStagingPlan, synthesizedFromStagingPlan } = normalizeBibleStructure(raw, chunks.length)
    if (normalizedFromStagingPlan > 0 && rewriteSession) {
      rewriteSession.audit.events.push(
        `总纲跨段交接已从 stagingPlan[*].handoff 自动归一化（${normalizedFromStagingPlan}/${Math.max(1, chunks.length - 1)}）`,
      )
    }
    if (synthesizedFromStagingPlan > 0 && rewriteSession) {
      rewriteSession.audit.events.push(
        `总纲跨段交接已从 stagingPlan 自动合成兜底（${synthesizedFromStagingPlan}/${Math.max(1, chunks.length - 1)}）`,
      )
    }
    const nextPlan = continuityPlan(normalized.handoffs, chunks.length)
    const stagingOk = hasValidStagingPlan(normalized.stagingPlan)
    return { normalized, nextPlan, stagingOk }
  }

  const { normalized: normBible, nextPlan: initialPlan, stagingOk: initialStagingOk } = normalizeAndCheckBibleStructure(bibleRaw)
  let plan = initialPlan
  let stagingOk = initialStagingOk
  bibleRaw = normBible
  if (rewriteSession) {
    rewriteSession.audit.events.push(`总纲${includeStory ? '已附全部选中节拍' : '使用摘要'}，收到 ${plan.boundaries.size}/${chunks.length - 1} 条段落交接说明`)
    if (plan.missing.length) rewriteSession.audit.issues.push(`第 ${plan.missing.join('、')} 段末缺少有效交接说明，需人工核对。`)
  }
  const repairBibleStructureIfNeeded = async () => {
    if (!gates || (!plan.missing.length && stagingOk)) return
    const hasStructureBudget = !rewriteSession
      || typeof rewriteSession.audit.limit !== 'number'
      || typeof rewriteSession.audit.requests !== 'number'
      || (rewriteSession.audit.limit - rewriteSession.audit.requests >= 2)
    if (hasStructureBudget) {
      try {
        const missingParts: string[] = []
        if (!stagingOk) missingParts.push('stagingPlan（每段预演计划数组）')
        if (plan.missing.length) missingParts.push(`handoffs（缺失第 ${plan.missing.join('、')} 段跨段交接，afterPart 为 ${JSON.stringify(plan.missing)}）`)
        const handoffTemplate = JSON.stringify({
          handoffs: (plan.missing.length ? plan.missing : [1]).map((afterPart) => ({
            afterPart,
            state: '单段纯文本字符串（8-1200字），概括该段末至下段初的时间地点、人物位置与知情状态、关键道具持有人及待兑现承诺',
          })),
        })
        const stagingTemplate = JSON.stringify({
          stagingPlan: [{
            part: 1,
            sceneRange: '1-7',
            targetSec: 100,
            causalChain: '本段因果链',
            knowledgeScope: '人物知情范围',
            props: '道具归属',
            ...(isCommerceMode ? { product: '商品植入点' } : {}),
            directorPrevis: '导演视听预演',
          }],
        })
        const repairRes = await callWorkflowLlmJson({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          projectId: params.projectId,
          action: 'batch-workflow.script_rewrite.bible_structure_repair',
          modelKey,
          temperature: 0.2,
          maxTokens: 6000,
          skill: params.skill,
          systemPrompt: [
            '【总纲结构补正】',
            `请基于已有总纲补全缺失字段：${missingParts.join('；')}。`,
            plan.missing.length
              ? `handoffs 精确 JSON 模板：${handoffTemplate}\n硬约束：handoffs 必须是顶层数组，每项仅包含整数 afterPart（对应 ${JSON.stringify(plan.missing)}）和单段纯文本字符串 state（8-1200字）；禁止将 state 写成嵌套子对象，禁止用 carryOver/handoffNotes 等结构替代 state。`
              : '',
            !stagingOk
              ? `stagingPlan 精确 JSON 模板（覆盖 part 1 到 ${chunks.length}）：${stagingTemplate}`
              : '',
            '只输出包含缺失字段（如 stagingPlan、handoffs）的合法 JSON 对象，不要输出多余说明。',
          ].filter(Boolean).join('\n'),
          userPrompt: JSON.stringify({
            parts: chunks.length,
            missingAfterParts: plan.missing,
            needsStagingPlan: !stagingOk,
            outlineSummary,
            bible: bibleRaw,
          }),
        })
        recordUsage(repairRes)
        const merged = { ...bibleRaw, ...repairRes.json }
        if (params.protectedNames && !params.softProductProtection) {
          verifyProducts(params.protectedNames, '总纲', merged, rewriteSession?.audit)
        }
        const checked = normalizeAndCheckBibleStructure(merged)
        bibleRaw = checked.normalized
        plan = checked.nextPlan
        stagingOk = checked.stagingOk
        if (!plan.missing.length && stagingOk) {
          rewriteSession?.audit.events.push('总纲结构补正 · 第 1 次重试通过')
          return
        }
      } catch (err) {
        if (err instanceof ProductProtectionError) {
          savePendingBibleProtection(bibleRaw, err)
          throw err
        }
        recordPackageErrorUsage(params.executionMeta, err)
      }
    }
    if (plan.missing.length || !stagingOk) {
      const reasons: string[] = []
      if (!stagingOk) reasons.push('缺少总纲预演计划（stagingPlan）')
      if (plan.missing.length) reasons.push(`缺少第 ${plan.missing.join('、')} 段跨段交接（handoffs）`)
      throw new ApiError('QC_FAILED', {
        message: `${reasons.join('；')}（当前顶层键：${Object.keys(bibleRaw).join(', ')}），已在正文生成前停止。`,
      })
    }
  }
  if (gates) {
    await repairBibleStructureIfNeeded()
    const prevBible = bibleRaw
    const verifiedBible = await gates.verifyOutline(bibleRaw)
    if (verifiedBible !== bibleRaw) {
      const preserved: Record<string, unknown> = { ...verifiedBible }
      if (!hasValidStagingPlan(preserved.stagingPlan) && hasValidStagingPlan(prevBible.stagingPlan)) {
        preserved.stagingPlan = prevBible.stagingPlan
      }
      if (!Array.isArray(preserved.handoffs) && Array.isArray(prevBible.handoffs)) {
        preserved.handoffs = prevBible.handoffs
      }
      const checked = normalizeAndCheckBibleStructure(preserved)
      bibleRaw = checked.normalized
      plan = checked.nextPlan
      stagingOk = checked.stagingOk
      if (params.protectedNames && !params.softProductProtection) {
        try {
          verifyProducts(params.protectedNames, '总纲', bibleRaw, rewriteSession?.audit)
        } catch (err) {
          if (err instanceof ProductProtectionError) savePendingBibleProtection(bibleRaw, err)
          throw err
        }
      }
      await repairBibleStructureIfNeeded()
    }
  }
  if (rewriteSession && !gates) rewriteSession.audit.issues.push(...outlineWarnings(bibleRaw.handoffs))
  const lockedTitle = cleanText(bibleRaw.title, params.s1.title || params.item.title)
  const lockedStyleTag = cleanText(bibleRaw.styleTag, params.skill.name)
  const lockedCharacters = (Array.isArray(bibleRaw.characters) ? bibleRaw.characters : []).map((entry, idx) => {
    if (currentPackageSession(params.skill)) return packageCharacter(entry)
    const obj = asRecord(entry)
    return {
      name: cleanText(obj.name, idx === 0 ? '主角' : `角色${idx + 1}`),
      role: cleanText(obj.role, idx === 0 ? '主角' : '配角'),
      persona: cleanText(obj.persona, '性格鲜明、立体真实'),
      voiceTone: cleanText(obj.voiceTone, '自然口语、节奏明快'),
    }
  })
  const lockedRenameMap = asRecord(bibleRaw.characterRenameMap)
  const lockedLocationRenameMap = asRecord(bibleRaw.locationRenameMap)
  const lockedPropRenameMap = asRecord(bibleRaw.propRenameMap)
  const lockedArc = currentPackageSession(params.skill) ? bibleRaw.conflictArc : asRecord(bibleRaw.conflictArc)

  // Phase 2: Parallel chunk scene rewrites (concurrency 4 -> 4x-5x wall-clock speedup!)
  const chunkSystemPrompt = [
    buildSystemPromptWithExamples(params.skill),
    '---',
    '【长剧并行改编 · 阶段二：分段场次精写】',
    '你正在负责整部长剧中的其中一个连续段落，必须严格沿用已锁定的全剧角色名、人设、画风与冲突弧线，确保前后无缝衔接。',
    '严格要求：',
    rewriteSession?.audit.contractVersion ? '本轮仅交付 scenes 行，场号从 1 起算，sourceBeatId 对应 S1 节拍编号。按安装包设计正文，保留总纲与交接。' :
    '1. 只输出 JSON 对象 `{ "scenes": [ ... ] }`，**不要**输出 fullScriptText / characters / conflictArc 等重复字段。',
    '2. 每条 scene 必须包含：`sceneIndex`（本段从 1 起算）、`sourceBeatId`（对应 S1 节拍 beatIndex 字符串）、`location`、`beat`、`visualAction`、`dialogue`、`voiceover`、`onscreenText`、`highlightNote`、`durationSec`（10-60 秒整数，视对白密度合理分配）。',
    '3. 完整保留本段的核心剧情、人物对手戏与对白体量，各场 durationSec 之和必须贴近本段目标时长，严禁压缩跳戏！',
    ...(params.stageParams.rewriteIntensity !== 'light'
      ? ['4. 【Q03 表达原创性要求】必须保留原片事实骨架、人物关系、因果顺序与锁定数字，但非商业承诺台词严禁逐句照搬或只换人名！必须用全新口语化表达、换序重组句式重写对白与动作（目标对白重合率 < 40%）。']
      : []),
  ].join('\n\n')

  const chunkScenesList = await mapWithConcurrency(chunks, async (chunk) => {
    const prevChunk = chunks[chunk.chunkIndex - 1]
    const nextChunk = chunks[chunk.chunkIndex + 1]
    const prevTail = prevChunk?.beats[prevChunk.beats.length - 1]
    const nextHead = nextChunk?.beats[0]

    const enforceSceneBudget = rewriteSession?.audit.sceneBudget && chunk.targetSec>=10
    const upper = enforceSceneBudget ? Math.max(1,Math.min(chunk.recommendedMaxScenes,Math.floor(chunk.targetSec/10))) : chunk.recommendedMaxScenes
    const lower = Math.min(chunk.recommendedMinScenes,upper)
    const chunkUserPrompt = [
      ...(enforceSceneBudget ? [
        '本段按剧情场次组织，短动作合并在同一连续场次内，合并来源用范围或逗号列出。不能跨地点硬合并。按本段秒数先分配各场时间，再核对对白、动作、停顿能否演完。',
        '依照总纲的事件顺序和结尾安排。若有商业内容，展示、集中报价、购买引导须服从约定的情绪节点。同一卖点、呼吁、情绪总结避免跨段重复。交代离场与回归、双手占用、物品位置与交接、耗时操作的过渡，动作完成后不要无故重演。',
      ] : []),
      gates ? `依照总纲预演计划和 G2 审核结论写作，逐场自查。${JSON.stringify([bibleRaw.stagingPlan, rewriteSession?.audit.gates?.filter(g => g.gate === 'G2').at(-1)?.results])}` : '',
      rewriteSession ? '发声方式 dialogue 不得写入对白，注意留言前后的知情变化、楼层和时间跳转，语速尽量不超过每秒 5.5 字。' : '',
      `正在改编全剧第 ${chunk.chunkIndex + 1}/${chunks.length} 段（${chunk.label}）：`,
      `洗稿强度：${params.intensityLabel}`,
      rewriteSession?.audit.contractVersion ? `本段目标时长约 ${chunk.targetSec} 秒，允许偏差 ±15%。在本段内容与时长限制内按安装包决定场次。` :
      `本段目标时长：约 ${chunk.targetSec} 秒，请展开为 ${lower}-${upper} 场（各场 durationSec 之和应落在 ${Math.round(chunk.targetSec * 0.85)}-${Math.round(chunk.targetSec * 1.15)} 秒之间）。`,
      params.hasStructuredDialogueLines
        ? '台词结构说明：本段 beats 中的 dialogueLines 已区分说话人（speaker）、发声方式（dialogue/offscreen/voiceover/inner_monologue/group）及跨镜衔接（span），请忠实承接。'
        : '',
      params.visualStyle.prompt ? `项目锁定画面风格（${params.visualStyle.name || '指定画风'}）：${params.visualStyle.prompt}` : '',
      params.stageParams.tone ? `目标语调/情绪风格：${params.stageParams.tone}` : '',
      params.productPromptBlock || (params.productBrief ? `带货/商品植入信息：\n${JSON.stringify(params.productBrief, null, 2)}` : ''),
      params.stageParams.customInstruction ? `导演特别指示：${params.stageParams.customInstruction}` : '',
      `已锁定的全剧设定（所有角色名、场景名、道具术语与风格必须全篇严格一致，严禁原片旧名回流${params.protectedNames?.length ? '，受保护商品和演示名称除外' : ''}）：\n${JSON.stringify({
        title: lockedTitle,
        styleTag: lockedStyleTag,
        ...(params.targetProductName ? { targetProductName: params.targetProductName } : {}),
        conflictArc: lockedArc,
        characters: lockedCharacters,
        characterRenameMap: lockedRenameMap,
        ...(Object.keys(lockedLocationRenameMap).length > 0 ? { locationRenameMap: lockedLocationRenameMap } : {}),
        ...(Object.keys(lockedPropRenameMap).length > 0 ? { propRenameMap: lockedPropRenameMap } : {}),
      }, null, 2)}`,
      rewriteSession && plan.boundaries.has(chunk.chunkIndex) ? `开场必须承接的状态，不重复上一段已完成的动作：${plan.boundaries.get(chunk.chunkIndex)}` : '',
      rewriteSession && plan.boundaries.has(chunk.chunkIndex + 1) ? `本段结尾必须达到的交接状态，需要移动、交接、起身或转场时写明过程：${plan.boundaries.get(chunk.chunkIndex + 1)}` : '',
      prevTail ? `上一段结尾衔接（仅供参考，勿重复改写）：${prevTail.sceneHeading} — ${(prevTail.dialogue || prevTail.visualAction).slice(0, 120)}` : '',
      nextHead ? `下一段开头走向（仅供参考，勿提前写完）：${nextHead.sceneHeading} — ${(nextHead.dialogue || nextHead.visualAction).slice(0, 120)}` : '',
      `本段必须完整改编的 S1 原剧本节拍（共 ${chunk.beats.length} 拍）：\n${JSON.stringify(chunk.beats, null, 2)}`,
    ].filter(Boolean).join('\n\n')

    const chunkMaxTokens = Math.min(20000, Math.max(8000, 3000 + chunk.recommendedMaxScenes * 550))
    let lastError: unknown = null
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      try {
        const res = await callWorkflowLlmJson({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          projectId: params.projectId,
          action: `batch-workflow.script_rewrite.chunk_${chunk.chunkIndex + 1}`,
          modelKey,
          temperature,
          systemPrompt: chunkSystemPrompt,
          userPrompt: attempt === 0
            ? chunkUserPrompt
            : `${chunkUserPrompt}\n\n上一次输出缺少有效 scenes JSON 数组，请严格只输出 { "scenes": [...] }，不要解释。`,
          skill: params.skill,
          maxTokens: chunkMaxTokens,
        })
        recordUsage(res)
        const rawScenes = Array.isArray(res.json.scenes) ? res.json.scenes : []
        if (rawScenes.length === 0) {
          throw new Error(`第 ${chunk.chunkIndex + 1} 段返回空 scenes`)
        }
        await rewriteSession?.onChunk?.(chunk.chunkIndex + 1, chunks.length)
        return rawScenes
      } catch (err) {
        recordPackageErrorUsage(params.executionMeta, err)
        if (isNonRetryablePackageError(err)) throw err
        lastError = err
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`第 ${chunk.chunkIndex + 1} 段洗稿失败`)
  })

  // Phase 3: Stitch chunks in order, renumber 1..N, normalize, and run QC
  if (rewriteSession && chunkScenesList.flat().length > WORKFLOW_MAX_SHOTS) throw Error('场次数超过平台上限，不能截断后审核。')
  const stitchedRawScenes = chunkScenesList
    .flat()
    .slice(0, WORKFLOW_MAX_SHOTS)
    .map((entry, idx) => ({
      ...asRecord(entry),
      sceneIndex: idx + 1,
    }))

  const combinedRaw: Record<string, unknown> = {
    ...bibleRaw,
    title: lockedTitle,
    styleTag: lockedStyleTag,
    characters: lockedCharacters,
    scenes: stitchedRawScenes,
    fullScriptText: '',
  }

  assertStrictWorkflowArtifact('script_rewrite', combinedRaw)
  const artifact = normalizeStage2RewrittenScript(combinedRaw, params.item, params.skill, params.stageParams)

  const rewriteIntensity = params.stageParams.rewriteIntensity
  if (rewriteIntensity === 'medium' || rewriteIntensity === 'heavy') {
    const storySource = sourceText(params.item)
    const initialOverlap = compareDialogue(storySource, artifact.scenes)
    const hasOverlapGuardBudget = !rewriteSession
      || typeof rewriteSession.audit.limit !== 'number'
      || typeof rewriteSession.audit.requests !== 'number'
      || (rewriteSession.audit.limit - rewriteSession.audit.requests >= 4)
    if (
      initialOverlap.available
      && initialOverlap.story.total >= 60
      && initialOverlap.story.matched / initialOverlap.story.total > 0.55
      && hasOverlapGuardBudget
    ) {
      const flaggedRows = initialOverlap.rows
        .filter((r) => r.flagged || (r.total >= 20 && r.matched / r.total > 0.55))
        .sort((a, b) => b.matched - a.matched)
        .slice(0, 6)
      const targetScenes = flaggedRows
        .map((r) => artifact.scenes.find((s) => s.sceneIndex === r.scene))
        .filter((s): s is RewrittenScriptScene => Boolean(s && s.dialogue?.trim()))
      if (targetScenes.length > 0) {
        try {
          const guardRes = await callWorkflowLlmJson({
            workspaceOwnerId: params.workspaceOwnerId,
            actorId: params.actorId,
            projectId: params.projectId,
            action: 'batch-workflow.script_rewrite.rewrite_overlap_guard',
            modelKey,
            temperature: 0.35,
            maxTokens: 6000,
            skill: params.skill,
            systemPrompt: [
              '本次仅执行台词口语化去重改写。',
              '必须保持人物名称、剧情事实、因果顺序与所有锁定数字完全不变，仅将高重合台词改写为全新的自然口语表达（换序重组句式、避免照搬原句）。',
              '只返回 JSON {"edits":[{"scene":1,"dialogue":"改写后完整对白"}]}。',
            ].join('\n'),
            userPrompt: JSON.stringify({
              title: artifact.title,
              intensity: rewriteIntensity,
              scenes: targetScenes.map((s) => ({
                sceneIndex: s.sceneIndex,
                location: s.location,
                visualAction: s.visualAction,
                dialogue: s.dialogue,
              })),
              ...(params.protectedNames?.length ? { protectedNames: params.protectedNames } : {}),
            }),
          })
          recordUsage(guardRes)
          const rawEdits = Array.isArray(guardRes.json.edits) ? guardRes.json.edits : []
          const targetSceneSet = new Set(targetScenes.map((s) => s.sceneIndex))
          const candidateScenes = artifact.scenes.map((s) => ({ ...s }))
          let applied = 0
          for (const rawEdit of rawEdits) {
            if (!rawEdit || typeof rawEdit !== 'object') continue
            const rec = rawEdit as Record<string, unknown>
            const sceneNum = rec.scene
            const nextDialogue = rec.dialogue
            if (
              typeof sceneNum !== 'number'
              || !targetSceneSet.has(sceneNum)
              || typeof nextDialogue !== 'string'
              || !nextDialogue.trim()
              || nextDialogue.length > 4000
            ) {
              continue
            }
            const targetScene = candidateScenes.find((s) => s.sceneIndex === sceneNum)
            if (!targetScene) continue
            const cleanedDialogue = cleanDialogueTags(nextDialogue.trim())
            if (
              params.protectedNames?.length
              && !safeRewriteChange('dialogue', targetScene.dialogue, cleanedDialogue, params.protectedNames)
            ) {
              continue
            }
            targetScene.dialogue = cleanedDialogue
            applied += 1
          }
          if (applied > 0) {
            if (params.protectedNames?.length) {
              verifyProducts(params.protectedNames, '终稿', { scenes: candidateScenes })
            }
            const nextOverlap = compareDialogue(storySource, candidateScenes)
            if (nextOverlap.story.matched < initialOverlap.story.matched) {
              artifact.scenes = candidateScenes
              artifact.fullScriptText = formatRewrittenScriptTextFromScenes(artifact.title, artifact.scenes, params.s1.beats)
              rewriteSession?.audit.events.push(
                `台词去重纠偏 · 重合 ${initialOverlap.story.matched}/${initialOverlap.story.total} → ${nextOverlap.story.matched}/${nextOverlap.story.total}`,
              )
            }
          }
        } catch {
          // Safely fall back to original scenes when budget/validation/model fails.
        }
      }
    }
  }

  if (gates) {
    if (params.protectedNames) {
      if (params.softProductProtection) {
        try {
          verifyProducts(params.protectedNames, '终稿', { scenes: artifact.scenes }, rewriteSession?.audit)
        } catch (err) {
          if (!(err instanceof ProductProtectionError)) throw err
          rewriteSession?.audit.issues.push(`软提示：${err.message}`)
        }
      } else {
        verifyProducts(params.protectedNames, '终稿', { scenes: artifact.scenes }, rewriteSession?.audit)
      }
    }
    try {
      artifact.scenes = await gates.finish(bibleRaw, artifact.scenes)
      artifact.fullScriptText = formatRewrittenScriptTextFromScenes(artifact.title, artifact.scenes, params.s1.beats)
    } catch (err) {
      if (rewriteSession) {
        const latestScenes = rewriteSession.audit.pendingGateScenes ?? artifact.scenes
        delete rewriteSession.audit.pendingGateScenes
        rewriteSession.audit.pendingDraft = {
          ...artifact,
          scenes: latestScenes,
          fullScriptText: formatRewrittenScriptTextFromScenes(artifact.title, latestScenes, params.s1.beats),
        }
      }
      throw err
    }
  }
  if (rewriteSession) {
    const outside = artifact.scenes.filter(s => s.durationSec < 10 || s.durationSec > 60)
    if (outside.length) {
      rewriteSession.audit.durationExceptions=outside.map(s=>s.sceneIndex)
      rewriteSession.audit.issues.push(`第 ${outside.map(s=>s.sceneIndex).join('、')} 场未满足本次分段指令的 10–60 秒要求。`)
    }
    for (const warning of continuityWarnings(artifact.scenes,sourceText(params.item),bibleRaw)) {
      rewriteSession.audit.issues.push(`第 ${warning.scenes.join('、')} 场 · ${warning.message}`)
    }
  }
  try {
    if (params.protectedNames) {
      if (params.softProductProtection) {
        try {
          verifyProducts(params.protectedNames, '终稿', { scenes: artifact.scenes }, currentPackageSession(params.skill)?.audit)
        } catch (err) {
          if (!(err instanceof ProductProtectionError)) throw err
          rewriteSession?.audit.issues.push(`软提示：${err.message}`)
        }
      } else {
        verifyProducts(params.protectedNames, '终稿', { scenes: artifact.scenes }, currentPackageSession(params.skill)?.audit)
      }
    }
    assertNormalizedWorkflowArtifact('script_rewrite', artifact)
    const report = evaluateWorkflowQuality({
      stage: 'script_rewrite',
      artifact,
      qcRules: params.effectiveSkillForQc.qcRules,
      retryCount: 0,
    })
    if (params.executionMeta) params.executionMeta.qcReport = report
    if (report.status === 'failed') {
      throw new ApiError('QC_FAILED', {
        message: `质量检查未通过：${report.violations.map((v) => v.message).join('；')}`,
        qc: report as unknown as Record<string, unknown>,
      })
    }
    return { ...artifact, qc: report }
  } catch (err) {
    if (rewriteSession && !rewriteSession.audit.pendingDraft) {
      rewriteSession.audit.pendingDraft = artifact
    }
    throw err
  }
}

async function executeStage2ScriptRewriteCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  stageParams: ScriptRewriteStageParams
  stageModelOverride?: string | null
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<RewrittenScriptArtifact> {
  const s1 = params.item.stageOutputs.script_analysis
  const fallbackPasted = cleanText(params.item.inputPayload.pastedScript)
  if (!s1 && !fallbackPasted) {
    throw new ApiError('INVALID_PARAMS', { message: '请先完成 S1 剧本解析（或粘贴导入原剧本），再执行 S2 剧本洗稿。' })
  }

  const intensityLabel = (
    params.stageParams.rewriteIntensity === 'light'
      ? 'light（轻度润色：保留原剧情主线，优化节奏与前3秒台词）'
      : params.stageParams.rewriteIntensity === 'heavy'
        ? 'heavy（深度翻拍：仅保留爆款情绪骨架，彻底重构人设、世界观与视觉桥段）'
        : 'medium（结构改编：复用节奏骨架，原创换皮角色、场景与核心台词）'
  ) + (currentPackageSession(params.skill) && params.stageParams.rewriteIntensity !== 'light'
    ? '\n剧情对白按人物动机、语气和信息差重新组织，不能只换人名道具，避免逐句照搬。商业事实与用户锁定原句除外。逐场核对人物姿势、道具归属、空间交接与承诺兑现，避免相邻段落重复收尾。' : '')

  const productReplacement = buildStage2ProductReplacementInstruction({
    stageParams: params.stageParams,
    inputPayload: params.item.inputPayload,
  })
  const productBrief = productReplacement.productBrief

  const selectedChapterSet = Array.isArray(params.stageParams.chapterIndices) && params.stageParams.chapterIndices.length > 0
    ? new Set(params.stageParams.chapterIndices.map((n) => Math.floor(Number(n))).filter((n) => Number.isFinite(n) && n >= 1))
    : null
  const s1Chapters = s1?.chapters && s1.chapters.length > 0 ? s1.chapters : undefined
  const selectedChapters = selectedChapterSet && s1Chapters
    ? s1Chapters.filter((ch) => selectedChapterSet.has(ch.chapterIndex))
    : null
  const scopedBeats = s1
    ? (selectedChapters && selectedChapters.length > 0
        ? s1.beats.filter((b) => selectedChapters.some((ch) => b.beatIndex >= ch.beatStartIndex && b.beatIndex <= ch.beatEndIndex))
        : s1.beats)
    : []
  const sourceForProtection = selectedChapters?.length
    ? scopedBeats.map(b => [b.visualAction, b.dialogue, b.voiceover].join('\n')).join('\n')
    : s1?.editedScriptText || s1?.fullScriptText || fallbackPasted
  const explicitCommerce = params.stageParams.isCommerceVideo
  const exemptProtectedSet = new Set(
    params.stageParams.bibleProtectionResolution?.mode === 'waive'
      ? (params.stageParams.bibleProtectionResolution.exemptProtectedNames ?? [])
      : [],
  )
  let isCommerceMode = false
  let softProductProtection = false
  let protectedNames: string[] | undefined

  if (explicitCommerce === false) {
    productReplacement.replaceProduct = false
    productReplacement.targetProductName = null
    productReplacement.promptBlock = ''
    isCommerceMode = false
    protectedNames = undefined
  } else if (explicitCommerce === true) {
    isCommerceMode = true
    const confirmedSourceProducts = (params.stageParams.selectedSourceProducts ?? [])
      .map((s) => s.trim())
      .filter((s) => s && !exemptProtectedSet.has(s))
    if (productReplacement.replaceProduct) {
      if (confirmedSourceProducts.length > 0 && productReplacement.targetProductName) {
        productReplacement.promptBlock = [
          productReplacement.promptBlock,
          `原片待替换商品：${JSON.stringify(confirmedSourceProducts)}，必须全部替换为「${productReplacement.targetProductName}」。`,
        ].filter(Boolean).join('\n')
      }
    } else {
      protectedNames = confirmedSourceProducts.length > 0 ? confirmedSourceProducts : undefined
      if (protectedNames?.length) productReplacement.promptBlock = preservationPrompt(protectedNames)
    }
  } else {
    const wantsProductProtection = params.stageParams.replaceProduct === false ||
      (Boolean(currentPackageSession(params.skill)) && !productReplacement.replaceProduct && !productBrief)
    const detectedProducts = wantsProductProtection ? originalProducts(sourceForProtection) : []
    const confirmedSourceProducts = (params.stageParams.selectedSourceProducts ?? [])
      .map((s) => s.trim())
      .filter((s) => s && !exemptProtectedSet.has(s))
    const hasExplicitProducts = Boolean(productReplacement.targetProductName || confirmedSourceProducts.length > 0)
    const candidateNames = (confirmedSourceProducts.length > 0 ? confirmedSourceProducts : detectedProducts)
      .filter((name) => !exemptProtectedSet.has(name))
    const hasCommerce = wantsProductProtection && hasCommerceSignal(sourceForProtection)
    protectedNames = candidateNames.length > 0 || (hasCommerce && exemptProtectedSet.size === 0)
      ? candidateNames
      : undefined
    isCommerceMode = Boolean(protectedNames !== undefined || productReplacement.targetProductName || productBrief)
    softProductProtection = !hasExplicitProducts && !productReplacement.replaceProduct
    if (protectedNames?.length) productReplacement.promptBlock = preservationPrompt(protectedNames)
  }
  const compactBeats = scopedBeats.length > 80
    ? scopedBeats.map((b) => ({
        beatIndex: b.beatIndex,
        timecode: b.timecode,
        sceneHeading: b.sceneHeading,
        visualAction: b.visualAction.slice(0, 140),
        dialogue: b.dialogue.slice(0, 180),
        ...(b.voiceover ? { voiceover: b.voiceover.slice(0, 140) } : {}),
        ...(b.dialogueLines && b.dialogueLines.length > 0
          ? {
              dialogueLines: b.dialogueLines.map((line) => ({
                speaker: line.speaker,
                delivery: line.delivery,
                text: line.text.slice(0, 140),
                ...(line.span && line.span !== 'single' ? { span: line.span } : {}),
                ...(line.emotion ? { emotion: line.emotion } : {}),
              })),
            }
          : {}),
      }))
    : scopedBeats
  const hasStructuredDialogueLines = scopedBeats.some((b) => Array.isArray(b.dialogueLines) && b.dialogueLines.length > 0)
  const scopedFullScriptText = s1
    ? (selectedChapters && selectedChapters.length > 0
        ? undefined
        : scopedBeats.length > 12 && !s1.editedScriptText
          ? undefined
          : (s1.editedScriptText ?? s1.fullScriptText).slice(0, 32000))
    : undefined

  const resolvedDuration = resolveStage2TargetDuration({
    stageParams: params.stageParams,
    inputPayload: params.item.inputPayload,
    s1,
    selectedChapterIndices: selectedChapters?.map((ch) => ch.chapterIndex),
  })
  const effectiveChapters = selectedChapters && selectedChapters.length > 0 ? selectedChapters : s1Chapters
  const visualStyle = resolveEffectiveWorkflowVisualStyle(params.modelConfig)

  // Relax legacy short-video maxShots / maxChars QC bounds for mid/long-form scripts (> 60s or > 8 beats)
  const effectiveSkillForQc: WorkflowSkillDTO =
    (resolvedDuration.targetSec > 60 || scopedBeats.length > 8) && params.skill.qcRules
      ? {
          ...params.skill,
          qcRules: {
            ...params.skill.qcRules,
            maxShots: undefined,
            maxChars: undefined,
          },
        }
      : params.skill

  // Fast parallel chunked rewrite for long multi-chapter/multi-beat scripts (>= 180s and >= 16 beats or >= 3 chapters)
  const parallel = resolvedDuration.targetSec >= 180 && (scopedBeats.length >= 16 || (effectiveChapters && effectiveChapters.length >= 3))
  const staged = currentPackageSession(params.skill)?.audit.stagedReview
  if (staged && (!s1 || !scopedBeats.length)) throw Error('分阶段审核需要 S1 的源节拍，请先完成剧本解析。')
  if (s1 && (parallel || staged || Boolean(params.stageParams.bibleProtectionResolution))) {
    return await executeStage2LongFormParallelCore({
      singlePart: !parallel,
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: params.projectId,
      modelConfig: params.modelConfig,
      item: params.item,
      skill: params.skill,
      stageParams: params.stageParams,
      stageModelOverride: params.stageModelOverride,
      s1,
      scopedBeats,
      effectiveChapters,
      resolvedDuration,
      intensityLabel,
      productBrief,
      protectedNames,
      isCommerceMode,
      softProductProtection,
      productPromptBlock: productReplacement.promptBlock,
      targetProductName: productReplacement.replaceProduct ? productReplacement.targetProductName : null,
      visualStyle,
      hasStructuredDialogueLines,
      effectiveSkillForQc,
      executionMeta: params.executionMeta,
    })
  }

  const sourceScriptLength = (s1 ? (s1.editedScriptText ?? s1.fullScriptText) : fallbackPasted).length
  const isLongFormRewrite = resolvedDuration.targetSec > 90 || scopedBeats.length > 10
  const recommendedMinScenes = isLongFormRewrite
    ? Math.max(8, Math.min(WORKFLOW_MAX_SHOTS - 10, Math.round(Math.max(scopedBeats.length * 0.65, resolvedDuration.targetSec / 35))))
    : 4
  const recommendedMaxScenes = isLongFormRewrite
    ? Math.max(recommendedMinScenes + 6, Math.min(WORKFLOW_MAX_SHOTS, Math.round(Math.max(scopedBeats.length * 1.15, resolvedDuration.targetSec / 14))))
    : 8
  const durationInstruction = resolvedDuration.mode === 'follow_source'
    ? (resolvedDuration.sourceSec
        ? `目标总时长：约 ${resolvedDuration.targetSec} 秒（约 ${(resolvedDuration.targetSec / 60).toFixed(1)} 分钟，跟随原片/原剧本时长与节奏，请贴近原片约 ${resolvedDuration.targetSec} 秒分配各场次 durationSec，不要强行压缩或改写成 30 秒或 180 秒）`
        : `目标总时长：跟随原剧本自然篇幅与节奏（参考约 ${resolvedDuration.targetSec} 秒，按原剧情节拍自然展开，不要强行压缩为 30 秒）`)
    : `目标总时长：${resolvedDuration.targetSec} 秒（用户指定的目标时长，请严格按总时长约 ${resolvedDuration.targetSec} 秒合理分配各场次 durationSec）`

  const longFormFidelityInstruction = isLongFormRewrite
    ? `中长剧篇幅与场次红线（必须严格遵守，优先级高于示例中的 30 秒短片模板）：上游原剧本约 ${resolvedDuration.targetSec} 秒（约 ${(resolvedDuration.targetSec / 60).toFixed(1)} 分钟）、共 ${scopedBeats.length || '多个'} 个节拍（约 ${sourceScriptLength} 字）。请完整保留故事主线、人物弧线与对话体量，展开为约 ${recommendedMinScenes}-${recommendedMaxScenes} 个场次（每场 durationSec 可按实际对话量自然分配在 10-60 秒，总和必须贴近 ${resolvedDuration.targetSec} 秒，允许范围 ${Math.round(resolvedDuration.targetSec * 0.85)}-${Math.round(resolvedDuration.targetSec * 1.15)} 秒），严禁把中长剧本压缩成 4-7 场或大幅删减剧情与台词！`
    : ''
  const skipDuplicateFullTextInstruction = (resolvedDuration.targetSec > 60 || scopedBeats.length > 8)
    ? '提速要求：JSON 中的 "fullScriptText" 请直接输出空字符串 ""（系统会自动根据 scenes 完整拼装），避免重复输出浪费生成时间。'
    : ''

  const userPrompt = [
    currentPackageSession(params.skill)?.audit.contractVersion ? '按安装包方法、选定的改编强度和以下剧本内容交付 S2。人物、场景和道具命名保持一致。' :
    '请基于以下上游【S1 原剧本解析】与编导洗稿参数，输出严格 JSON 格式的 S2【洗稿新剧本】（洗出来的每段都必须是可直接开拍的实拍剧本：全片统一换皮人物/场景/道具零旧名回流，visualAction 采用「地点建立+景别动作链」写法，dialogue 逐句口语短台词每句一行）：',
    s1 && s1.beats.length > 0
      ? '对齐要求：若某场次改编自 S1 原剧本的某个节拍，请在对应 scene 对象中填写 "sourceBeatId"（字符串形式的对应 beatIndex，例如 "1"）；若是全新新增场次则省略或填 null。'
      : '',
    hasStructuredDialogueLines
      ? '台词结构说明：S1 节拍中的 dialogueLines 已按时间顺序列出说话人（speaker）、发声方式（dialogue 镜头内对白 / offscreen 画外音 / voiceover 旁白 / inner_monologue 内心独白 / group 群杂）及跨镜衔接（span），请在洗稿时准确承接一镜多台词、跨镜头台词与画外音/旁白层次。'
      : '',
    `洗稿强度：${intensityLabel}`,
    durationInstruction,
    longFormFidelityInstruction,
    skipDuplicateFullTextInstruction,
    selectedChapters && selectedChapters.length > 0
      ? `洗稿范围（按章洗稿）：仅改写以下指定章节，但严格沿用全片角色设定与前后剧情连贯性：${selectedChapters.map((ch) => `第${ch.chapterIndex}章《${ch.title}》(${ch.timecode})`).join('、')}`
      : '',
    visualStyle.prompt
      ? `项目锁定画面风格（${visualStyle.name || '指定画风'}，请让场景氛围、服化道描写及对白语种/口音与该画风保持一致）：${visualStyle.prompt}`
      : '',
    params.stageParams.tone ? `目标语调/情绪风格：${params.stageParams.tone}` : '',
    productReplacement.promptBlock,
    params.stageParams.customInstruction ? `导演特别指示：${params.stageParams.customInstruction}` : '',
    params.item.inputPayload.styleNotes ? `风格补充备注：${params.item.inputPayload.styleNotes}` : '',
    s1
      ? `上游 S1 原剧本（已锁定）：\n${JSON.stringify({
          title: s1.title,
          summary: s1.summary,
          genre: s1.genre,
          estimatedDurationSec: s1.estimatedDurationSec,
          hookAnalysis: s1.hookAnalysis,
          characters: s1.characters,
          locations: s1.locations,
          props: s1.props,
          ...(s1Chapters ? { chapters: s1Chapters } : {}),
          beats: compactBeats,
          ...(scopedFullScriptText ? { fullScriptText: scopedFullScriptText } : {}),
        }, null, 2)}`
      : `原始导入剧本文本：\n${fallbackPasted}`,
  ].filter(Boolean).join('\n\n')

  const estimatedOutputScenes = Math.max(
    scopedBeats.length,
    Math.ceil(resolvedDuration.targetSec / 18),
  )
  const maxTokens = Math.min(32000, Math.max(8000, 3000 + estimatedOutputScenes * 550))

  return await generateStageLlmArtifactWithQc({
    stage: 'script_rewrite',
    skill: effectiveSkillForQc,
    systemPrompt: buildSystemPromptWithExamples(params.skill),
    userPrompt,
    maxTokens,
    invoke: async (prompt, tokenBudget) => {
      const llmPriority = resolveStageLlmModelPriority({
        stageModelOverride: params.stageModelOverride,
        userSelectedTextModelKey: params.modelConfig.textModelKey,
        platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
          userId: params.actorId,
          actorId: params.actorId,
          workspaceOwnerId: params.workspaceOwnerId,
        }),
        skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
      })
      return await callWorkflowLlmJson({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        projectId: params.projectId,
        action: 'batch-workflow.script_rewrite',
        modelKey: llmPriority.requestedModelKey,
        explicitModel: llmPriority.explicitRequested,
        temperature: params.skill.modelPreferences?.temperature ?? params.modelConfig.textCreativity ?? 0.65,
        systemPrompt: buildSystemPromptWithExamples(params.skill),
        userPrompt: prompt,
        skill: params.skill,
        ...(tokenBudget !== undefined ? { maxTokens: tokenBudget } : {}),
      })
    },
    validateRaw: (json) => assertStrictWorkflowArtifact('script_rewrite', json),
    normalize: (json) => {
      const artifact = normalizeStage2RewrittenScript(json, params.item, params.skill, params.stageParams)
      if (protectedNames) {
        if (softProductProtection) {
          try {
            verifyProducts(protectedNames, '终稿', { ...json, scenes: artifact.scenes }, currentPackageSession(params.skill)?.audit)
          } catch (err) {
            if (!(err instanceof ProductProtectionError)) throw err
            currentPackageSession(params.skill)?.audit.issues.push(`软提示：${err.message}`)
          }
        } else {
          verifyProducts(protectedNames, '终稿', { ...json, scenes: artifact.scenes }, currentPackageSession(params.skill)?.audit)
        }
      }
      return artifact
    },
    validateNormalized: (artifact) => assertNormalizedWorkflowArtifact('script_rewrite', artifact),
    executionMeta: params.executionMeta,
  })
}

async function executeStage3AssetExtractLlmCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  stageParams: AssetExtractionStageParams
  stageModelOverride?: string | null
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<AssetsArtifact> {
  const s2 = activeRewrite(params.item)
  const s1 = boardSource(params.item)
  if (!s2 && !s1 && !cleanText(params.item.inputPayload.pastedScript)) {
    throw new ApiError('INVALID_PARAMS', { message: '请先完成 S2 剧本洗稿（或导入原剧本），再执行 S3 资产解析。' })
  }

  const preferWorkspaceReuse = params.stageParams.preferWorkspaceReuse === true
  const videoAspectRatio = params.modelConfig.videoAspectRatio || params.item.inputPayload.aspectRatio || '9:16'

  const allWorkspaceMaterials = preferWorkspaceReuse
    ? await loadWorkspaceMaterials(params.workspaceOwnerId, ['image', 'audio'], 250)
    : []
  const workspaceImageMaterials = allWorkspaceMaterials.filter((m) => m.type === 'image')
  const workspaceAudioById = new Map(
    allWorkspaceMaterials.filter((m) => m.type === 'audio').map((m) => [m.id, m]),
  )

  const existingCatalogHint = workspaceImageMaterials.slice(0, 60).map((m) => ({
    title: m.title,
    category: frameosAssetCategoryFromMetadata(m.metadata),
    aliases: frameosAssetAliasesFromMetadata(m.metadata),
  }))

  const visualStyle = resolveEffectiveWorkflowVisualStyle(params.modelConfig)
  const userPrompt = [
    '场景只提取主视图和剧情导致的实体状态变化。不要为反打、反向机位或其他拍摄角度另建资产。',
    '请基于以下剧本内容，提炼全片需要的视觉资产清单（character / location / prop），每条 imagePrompt 不超过 900 字符：',
    visualStyle.prompt
      ? `项目锁定画面风格（${visualStyle.name || '指定画风'}，必须严格写入 styleBible 并落实到每条资产的 imagePrompt 中）：${visualStyle.prompt}`
      : '',
    params.stageParams.artStyle ? `目标美术风格：${params.stageParams.artStyle}` : '',
    ...(currentPackageSession(params.skill)?.audit.contractVersion ? [
      '按安装包的提取方法确定角色、地点、道具及变体。保持身份和造型连续性，主体先于衍生形态，避免给同一实体重复分配 ID。声线与外形如有差异，应有原稿依据。',
    ] : [
    '资产提取数量要求：不限制角色（character）、场景（location）、道具/商品（prop）的提取数量，请完整提取剧本中所有出场的独立角色、出现的独立场景以及关键道具/商品，禁止因数量限制遗漏任何角色、场景或道具；仅对同一实体同一视觉阶段的不同称呼/别名做去重合并。',
    '人物、物品与环境三类因果变体及先主后变体要求（防后续视频穿帮）：人物除年龄阶段与变身形态外，凡因剧本明确事件产生持续性外貌/身体/服饰变化（如受伤前与受伤后、换装前与换装后、战损/落水/康复前后）；物品凡因明确动作/事件产生持续性物理变化（如完好→破损/碎裂/捏皱/裂口/溅满泡沫/点亮）；环境/场景凡因昼夜/天气/破坏/改造产生持续性形态变化（如白天→暴雨夜、整洁→砸乱/漫水、停产蒙布→通电开工），三类资产都必须按因果先后拆分独立资产。同一实体先输出 1 个无 sourceAssetId 的主体基础资产（文生图定脸/定形/定空间），所有同实体因果衍生变体排在主体之后并强制填写 sourceAssetId 指向主体或直接前置阶段资产 id（由系统强制先出主图再走图生图锁定一致）；因前态严禁提前混入后期伤痕/破损/污渍，并在 roleOrUsage 写明所处阶段区间。有台词的主要角色请尽量填写简洁准确的 voiceProfile 供 S4 声线绑定。',
    ]),
    params.stageParams.customInstruction ? `美术指导补充要求：${params.stageParams.customInstruction}` : '',
    existingCatalogHint.length > 0
      ? `当前工作区已有素材参考名称（若角色/场景/商品定位匹配，可沿用相同简洁名称以便自动复用）：\n${JSON.stringify(existingCatalogHint, null, 2)}`
      : '',
    s2
      ? `上游 S2 洗稿剧本（已锁定）：\n${JSON.stringify(s2, null, 2)}`
      : s1
        ? `上游 S1 原剧本（跳过洗稿直入资产提取）：\n${JSON.stringify({
            title: s1.title,
            summary: s1.summary,
            characters: s1.characters,
            locations: s1.locations,
            props: s1.props,
            beats: s1.beats,
            fullScriptText: s1.editedScriptText ?? s1.fullScriptText,
          }, null, 2)}`
        : `粘贴剧本：\n${params.item.inputPayload.pastedScript}`,
  ].filter(Boolean).join('\n\n')

  const estimatedEntityCount =
    (s2?.characters?.length || s1?.characters?.length || 0)
    + (s2?.scenes?.length || s1?.locations?.length || 0)
    + (s1?.props?.length || 0)
  const maxTokens = Math.min(32000, Math.max(8000, 3000 + estimatedEntityCount * 450))

  return await generateStageLlmArtifactWithQc({
    stage: 'asset_extraction',
    skill: params.skill,
    systemPrompt: buildSystemPromptWithExamples(params.skill),
    userPrompt,
    maxTokens,
    invoke: async (prompt, tokenBudget) => {
      const llmPriority = resolveStageLlmModelPriority({
        stageModelOverride: params.stageModelOverride,
        userSelectedTextModelKey: params.modelConfig.textModelKey,
        platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
          userId: params.actorId,
          actorId: params.actorId,
          workspaceOwnerId: params.workspaceOwnerId,
        }),
        skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
      })
      return await callWorkflowLlmJson({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        projectId: params.projectId,
        action: 'batch-workflow.asset_extraction',
        modelKey: llmPriority.requestedModelKey,
        explicitModel: llmPriority.explicitRequested,
        temperature: params.skill.modelPreferences?.temperature ?? Math.min(0.45, params.modelConfig.textCreativity ?? 0.35),
        systemPrompt: buildSystemPromptWithExamples(params.skill),
        userPrompt: prompt,
        skill: params.skill,
        ...(tokenBudget !== undefined ? { maxTokens: tokenBudget } : {}),
      })
    },
    validateRaw: (json) => assertStrictWorkflowArtifact('asset_extraction', json),
    normalize: (json) => normalizeStage3Assets({
      raw: json,
      previous: params.item.stageOutputs.asset_extraction,
      projectId: params.projectId,
      videoAspectRatio,
      imageAspectRatio: params.modelConfig.imageAspectRatio,
      preferWorkspaceReuse,
      workspaceImageMaterials,
      workspaceAudioById,
    }),
    validateNormalized: (artifact) => assertNormalizedWorkflowArtifact('asset_extraction', artifact),
    executionMeta: params.executionMeta,
  })
}

const SELF_CONTAINED_ASSET_STYLE_RE =
  /(基于参考图|反打视角|三视图|设定图|摄影棚|棚拍|纯白背景|纯浅灰背景|纯色背景|均匀柔光|电影级质感|电影大画幅|商业实拍|实拍质感|写实人物|二次元|国漫|水墨|赛博|8K|4K|定妆照|空镜场景|静物摄影)/i

/**
 * Composes the actual prompt submitted to the S3B image model without mutating `asset.imagePrompt`.
 * - Preserves reference-image editing prompts (e.g. location reverse-angle shots) and self-contained
 *   custom Skill prompts (e.g., studio turnaround sheets) verbatim without duplicating visual style
 *   prefixes or injecting full-drama multi-scene palettes/lighting.
 * - Avoids duplicate `统一风格锚点：` appending on regenerations.
 * - Still injects a clean style anchor when the asset prompt is brief / lacks style directives.
 */
export function composeStage3AssetImagePrompt(params: {
  asset: Pick<WorkflowAssetItem, 'kind' | 'name' | 'description' | 'imagePrompt' | 'sourceAssetId'>
  artifact: Pick<AssetsArtifact, 'styleBible' | 'colorPalette' | 'lightingDirection'>
  visualStyle?: { prompt?: string | null } | null
  hasReferenceImage?: boolean
  maxChars?: number
}): string {
  const maxChars = params.maxChars ?? ASSET_IMAGE_PROMPT_MAX_CHARS
  const rawPrompt = cleanText(params.asset.imagePrompt, params.asset.description || params.asset.name)
  if (!rawPrompt) return ''

  // Never append style anchors onto reference-image edits or already-anchored prompts.
  if (params.hasReferenceImage || rawPrompt.includes('统一风格锚点：')) {
    if (
      params.hasReferenceImage
      && params.asset.sourceAssetId
      && !rawPrompt.includes('基于参考图')
    ) {
      const causalAnchorPrefix = params.asset.kind === 'character'
        ? '基于参考图中同一人物的五官、肤色、发色、发型与身形严格保持同一身份，按以下当前阶段状态生成：'
        : params.asset.kind === 'prop'
          ? '基于参考图中同一物品的造型轮廓、比例、材质与表面纹理严格保持同一物件，按以下当前因果状态变化生成：'
          : '基于参考图中同一空间的建筑结构、门窗方位、固定陈设与空间比例严格保持同一场景（纯空镜无人物），按以下当前时段/天气/因果状态变化生成：'
      return clampImagePrompt(`${causalAnchorPrefix}${rawPrompt.replace(/。{2,}/g, '。')}`, maxChars)
    }
    return clampImagePrompt(rawPrompt.replace(/。{2,}/g, '。'), maxChars)
  }

  const visualPrompt = cleanText(params.visualStyle?.prompt)
  const styleBible = cleanText(params.artifact.styleBible)
  const overlapsVisual = Boolean(visualPrompt && rawPrompt.includes(visualPrompt.slice(0, Math.min(12, visualPrompt.length))))
  const overlapsBible = Boolean(styleBible && rawPrompt.includes(styleBible.slice(0, Math.min(12, styleBible.length))))
  const hasSelfContainedStyle =
    rawPrompt.length >= 60
    && (overlapsVisual || overlapsBible || SELF_CONTAINED_ASSET_STYLE_RE.test(rawPrompt))

  if (hasSelfContainedStyle) {
    return clampImagePrompt(rawPrompt.replace(/。{2,}/g, '。'), maxChars)
  }

  const stylePromptPrefix =
    visualPrompt
    && !rawPrompt.includes(visualPrompt.slice(0, Math.min(12, visualPrompt.length)))
    && !styleBible.includes(visualPrompt.slice(0, Math.min(12, visualPrompt.length)))
      ? visualPrompt
      : ''
  const styleBiblePart =
    styleBible && !rawPrompt.includes(styleBible.slice(0, Math.min(12, styleBible.length)))
      ? styleBible
      : ''
  const styleAnchor = [
    stylePromptPrefix,
    styleBiblePart,
    params.artifact.colorPalette ? `色板：${params.artifact.colorPalette}` : '',
    params.artifact.lightingDirection ? `光影：${params.artifact.lightingDirection}` : '',
  ].filter(Boolean).join('；')

  if (!styleAnchor) {
    return clampImagePrompt(rawPrompt, maxChars)
  }
  const cleanBase = rawPrompt.replace(/[。.\s]+$/g, '')
  return clampImagePrompt(`${cleanBase}。统一风格锚点：${styleAnchor}`, maxChars)
}

function hasAssetReadyImage(asset: Pick<WorkflowAssetItem, 'storageKey' | 'imageUrl'> | null | undefined): boolean {
  if (!asset) return false
  return Boolean(cleanText(asset.storageKey) || cleanText(asset.imageUrl))
}

function isAssetInFlight(asset: Pick<WorkflowAssetItem, 'status' | 'awaitingSourceAsset' | 'versions'> | null | undefined): boolean {
  if (!asset) return false
  return asset.status === 'queued'
    || asset.status === 'processing'
    || asset.awaitingSourceAsset === true
    || (asset.versions || []).some((version) => version.status === 'queued' || version.status === 'processing')
}

function hasUnblockedAncestorInScope(
  asset: WorkflowAssetItem,
  byId: ReadonlyMap<string, WorkflowAssetItem>,
  scheduledIds: ReadonlySet<string>,
): boolean {
  const visited = new Set<string>([asset.id])
  let cur = asset.sourceAssetId ? byId.get(asset.sourceAssetId) : undefined
  while (cur) {
    if (visited.has(cur.id)) return false
    visited.add(cur.id)
    if (hasAssetReadyImage(cur) || cleanText(cur.referenceImageUrl)) return true
    if (!scheduledIds.has(cur.id) && !isAssetInFlight(cur)) return false
    if (!cur.sourceAssetId) return true
    cur = byId.get(cur.sourceAssetId)
  }
  return true
}

async function submitStage3AssetImageTasks(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  item: BatchItemDTO
  artifact: AssetsArtifact
  modelConfig: WorkflowModelConfig
  assetItemIds?: string[]
  imageModelKeyOverride?: string | null
  resolutionOverride?: string | null
  qualityOverride?: ImageQualityLevel | null
  locale: 'zh' | 'en'
}): Promise<{
  artifact: AssetsArtifact
  taskIds: string[]
  submittedCount: number
  failedCount: number
  deferredCount: number
}> {
  const requestedImageModel = cleanText(params.imageModelKeyOverride) || params.modelConfig.imageModelKey
  const resolved = await resolveValidatedModelForStage({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    requestedModelKey: requestedImageModel,
    explicitRequested: Boolean(params.imageModelKeyOverride),
    type: 'image',
  })

  const capabilities = resolveBuiltinCapabilitiesByModelKey('image', resolved.actualModelKey)

  const taskIds: string[] = []
  let submittedCount = 0
  let failedCount = 0
  const explicitSelection = Boolean(params.assetItemIds && params.assetItemIds.length > 0)
  const rawTargets = params.artifact.items.filter((asset) => (explicitSelection
    ? params.assetItemIds!.includes(asset.id)
    : needsBatchImage(asset)))
  const itemById = new Map(params.artifact.items.map((asset) => [asset.id, asset]))
  const rawTargetIds = new Set(rawTargets.map((asset) => asset.id))

  // Enforce strict base-before-variant rule:
  // - Base assets (no sourceAssetId) use text-to-image.
  // - Derived variant assets (with sourceAssetId) MUST use image-to-image anchored on their source asset image.
  //   If explicitly requested without a ready source image (and source is not also submitted in this call), reject clearly.
  //   In batch generation, defer derived variants until Wave 1 base images complete, then auto-cascade via syncBatchItemTaskStatuses.
  const targets: WorkflowAssetItem[] = []
  const deferredDependents: WorkflowAssetItem[] = []
  for (const asset of rawTargets) {
    if (cleanText(asset.referenceImageUrl) || !asset.sourceAssetId) {
      targets.push(asset)
      continue
    }
    const sourceSibling = itemById.get(asset.sourceAssetId)
    if (!sourceSibling || hasAssetReadyImage(sourceSibling)) {
      targets.push(asset)
      continue
    }
    if (explicitSelection && !rawTargetIds.has(sourceSibling.id)) {
      const parentActive = isAssetInFlight(sourceSibling)
      const consistencyReason = asset.kind === 'character'
        ? '以保证同一角色人脸与外形一致'
        : asset.kind === 'prop'
          ? '以保证同一物品造型材质一致、前后不穿帮'
          : '以保证同一环境空间结构一致、前后不穿帮'
      throw new ApiError('INVALID_PARAMS', {
        message: parentActive
          ? `主体参考图「${sourceSibling.name}」正在生成中，请待主体图完成后再生成变体「${asset.name}」（变体必须基于主体图走图生图${consistencyReason}）。`
          : `请先生成主体参考图「${sourceSibling.name}」，再基于主体图生成变体「${asset.name}」（变体必须基于主体图走图生图${consistencyReason}）。`,
      })
    }
    if (hasUnblockedAncestorInScope(asset, itemById, rawTargetIds)) {
      deferredDependents.push(asset)
    } else {
      throw new ApiError('INVALID_PARAMS', {
        message: `请先生成前置主体参考图「${sourceSibling.name}」，再生成变体「${asset.name}」。`,
      })
    }
  }

  const activeByAssetId = new Map(params.artifact.items.map((asset) => [asset.id, asset.versions.find((version) => version.taskId && (version.status === 'queued' || version.status === 'processing'))]))
  const submittedByAssetId = new Map(await mapWithConcurrency(targets, async (asset): Promise<[string, WorkflowAssetItem | null]> => {
    const active = activeByAssetId.get(asset.id)
    if (active?.taskId) {
      taskIds.push(active.taskId)
      return [asset.id, null]
    }

    const visualStyle = resolveEffectiveWorkflowVisualStyle(params.modelConfig)
    const sourceSibling = asset.sourceAssetId
      ? itemById.get(asset.sourceAssetId)
      : null
    const resolvedReferenceImage =
      cleanText(asset.referenceImageUrl)
      || cleanText(sourceSibling?.storageKey)
      || cleanText(sourceSibling?.imageUrl)
      || ''
    const referenceImages = resolvedReferenceImage ? [resolvedReferenceImage] : []
    const clampedPrompt = composeStage3AssetImagePrompt({
      asset,
      artifact: params.artifact,
      visualStyle,
      hasReferenceImage: referenceImages.length > 0,
      maxChars: ASSET_IMAGE_PROMPT_MAX_CHARS,
    })
    const fallbackModelImageRatio = normalizeImageAspectRatio(
      params.modelConfig.imageAspectRatio,
      DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
    )
    const preferredAssetAspectRatio: Exclude<ImageAspectRatio, 'auto'> | VideoAspectRatio =
      asset.aspectRatioCustomized
        ? asset.aspectRatio
        : fallbackModelImageRatio !== 'auto'
          ? fallbackModelImageRatio
          : asset.aspectRatio
    const imgOpts = resolveImageGenerationOptionsForCapabilities({
      modelKey: resolved.actualModelKey,
      capabilities,
      preferredResolution: params.resolutionOverride || params.modelConfig.imageResolution,
      preferredQuality: params.qualityOverride || params.modelConfig.imageQuality,
      aspectRatio: preferredAssetAspectRatio,
    })

    const assetTitle = asset.name.slice(0, 120)
    const assetCategory = normalizeFrameosAssetCategory(asset.kind)
    const nowIso = new Date().toISOString()
    const nextVersionIndex = (asset.versions || []).reduce((max, v) => Math.max(max, v.versionIndex), 0) + 1

    const toolboxAsset = await prisma.frameosToolboxAsset.create({
      data: {
        userId: params.workspaceOwnerId,
        projectId: params.projectId,
        type: 'image',
        source: 'batch_workflow',
        bizType: 'image_generation',
        modelId: resolved.actualModelKey,
        status: 'pending',
        params: toJsonInput({
          ...imgOpts,
          title: assetTitle,
          prompt: clampedPrompt,
          modelKey: resolved.modelKey,
          assetCategory,
          ...(referenceImages.length > 0 ? { referenceImages } : {}),
          batchRunId: params.item.batchRunId,
          batchItemId: params.item.id,
          workflowAssetId: asset.id,
          versionIndex: nextVersionIndex,
          itemTitle: params.item.title,
        }),
      },
    })

    try {
      const submitted = await submitTaskForWorkflowActor({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        submitParams: {
          locale: params.locale,
          projectId: params.projectId,
          type: TASK_TYPE.TOOLBOX_IMAGE,
          targetType: 'FrameosToolboxAsset',
          targetId: toolboxAsset.id,
          payload: {
            ...imgOpts,
            title: assetTitle,
            personalOwnerId: params.actorId,
            billingOrigin: 'batch-workflow',
            workflowSource: 'batch_workflow',
            batchRunId: params.item.batchRunId,
            batchItemId: params.item.id,
            prompt: clampedPrompt,
            imageModel: resolved.modelKey,
            modelId: resolved.modelKey,
            assetCategory,
            referenceImages,
            count: 1,
          },
          dedupeKey: `${TASK_TYPE.TOOLBOX_IMAGE}:${toolboxAsset.id}`,
        },
      })

      const newVersion: WorkflowAssetImageVersion = {
        versionIndex: nextVersionIndex,
        materialId: null,
        toolboxAssetId: toolboxAsset.id,
        taskId: submitted.taskId,
        imageUrl: null,
        storageKey: null,
        prompt: clampedPrompt,
        modelKey: resolved.modelKey,
        aspectRatio: imgOpts.aspectRatio,
        resolution: imgOpts.resolution || null,
        source: 'generated',
        // Keep status 'queued' until imageUrl/materialId are hydrated by syncBatchItemTaskStatuses
        // (even if submitTask returned synchronous COMPLETED).
        status: 'queued',
        errorMessage: null,
        createdAt: nowIso,
      }
      const nextVersions = [...(asset.versions || []), newVersion]
      taskIds.push(submitted.taskId)
      submittedCount += 1

      return [asset.id, {
        ...asset,
        aspectRatio: imgOpts.aspectRatio,
        status: newVersion.status,
        awaitingSourceAsset: false,
        requestedByActorId: null,
        toolboxAssetId: toolboxAsset.id,
        taskId: submitted.taskId,
        errorMessage: null,
        versions: nextVersions,
        selectedVersionIndex: nextVersions.length - 1,
      }]
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failedCount += 1
      await prisma.frameosToolboxAsset.updateMany({
        where: { id: toolboxAsset.id, status: { not: 'ready' } },
        data: { status: 'failed', errorMessage: message },
      }).catch(() => undefined)

      const failedVersion: WorkflowAssetImageVersion = {
        versionIndex: nextVersionIndex,
        materialId: null,
        toolboxAssetId: toolboxAsset.id,
        taskId: null,
        imageUrl: null,
        storageKey: null,
        prompt: clampedPrompt,
        modelKey: resolved.modelKey,
        aspectRatio: imgOpts.aspectRatio,
        resolution: imgOpts.resolution || null,
        source: 'generated',
        status: 'failed',
        errorMessage: message,
        createdAt: nowIso,
      }
      const nextVersions = [...(asset.versions || []), failedVersion]
      return [asset.id, {
        ...asset,
        aspectRatio: imgOpts.aspectRatio,
        status: 'failed',
        awaitingSourceAsset: false,
        requestedByActorId: null,
        toolboxAssetId: toolboxAsset.id,
        taskId: null,
        errorMessage: message,
        versions: nextVersions,
        selectedVersionIndex: nextVersions.length - 1,
      }]
    }
  }))
  const deferredIdSet = new Set(deferredDependents.map((asset) => asset.id))
  const nextItems = params.artifact.items.map((asset) => {
    const submittedAsset = submittedByAssetId.get(asset.id)
    if (submittedAsset) return submittedAsset
    if (deferredIdSet.has(asset.id)) {
      return {
        ...asset,
        status: 'pending' as const,
        awaitingSourceAsset: true,
        requestedByActorId: params.actorId,
        errorMessage: null,
      }
    }
    return asset
  })

  return {
    artifact: recomputeAssetsArtifactCounts({ ...params.artifact, items: nextItems }),
    taskIds,
    submittedCount,
    failedCount,
    deferredCount: deferredDependents.length,
  }
}

export interface Stage4UpstreamUnit {
  unitIndex: number
  durationSec: number
  label: string
  payload: RewrittenScriptScene | OriginalScriptBeat
}

export interface Stage4StoryboardChunk {
  chunkIndex: number
  label: string
  sourceKind: 'scenes' | 'beats'
  units: Stage4UpstreamUnit[]
  startUnitIndex: number
  endUnitIndex: number
  targetSec: number
  recommendedMinShots: number
  recommendedMaxShots: number
}

const cleanVideoRule = '禁止生成字幕、花字或其他叠加文字。对白和旁白仅作声音及口型参考，保留场景中原有的实物文字。'

/**
 * Strips empty / unused fields from an upstream S2 scene or S1 beat before sending to S4
 * to shrink prompt token footprint and speed up storyboard generation.
 */
export function compactStage4UnitPayload(unit: Stage4UpstreamUnit): Record<string, unknown> {
  const rec = asRecord(unit.payload)
  const out: Record<string, unknown> = {}
  const numericSceneIndex = Number(rec.sceneIndex)
  out.sceneIndex = Number.isFinite(numericSceneIndex) && numericSceneIndex >= 1 ? Math.floor(numericSceneIndex) : unit.unitIndex
  if ('cuts' in unit.payload && unit.payload.cuts?.length) {
    const start=unit.payload.cuts[0].start
    return {...out,sceneHeading:unit.label,durationSec:unit.durationSec,cuts:unit.payload.cuts.map(c=>({...c,start:Number((c.start-start).toFixed(3)),end:Number((c.end-start).toFixed(3))}))}
  }
  if (rec.directions) out.directions = rec.directions
  if (rec.beatIndex !== undefined) out.beatIndex = rec.beatIndex
  if (cleanText(rec.location)) out.location = cleanText(rec.location)
  else if (cleanText(rec.sceneHeading)) out.sceneHeading = cleanText(rec.sceneHeading)
  if (cleanText(rec.beat)) out.beat = cleanText(rec.beat)
  if (cleanText(rec.visualAction)) out.visualAction = cleanText(rec.visualAction)
  if (Array.isArray(rec.dialogueLines) && rec.dialogueLines.length > 0) out.dialogueLines = rec.dialogueLines
  else if (cleanText(rec.dialogue)) out.dialogue = cleanText(rec.dialogue)
  if (cleanText(rec.voiceover)) out.voiceover = cleanText(rec.voiceover)
  for (const key of ['highlightNote', 'sourceBeatId']) if (cleanText(rec[key])) out[key] = cleanText(rec[key])
  if (cleanText(rec.sfxOrMusic)) out.sfxOrMusic = cleanText(rec.sfxOrMusic)
  const effectiveDuration = Number.isFinite(unit.durationSec) && unit.durationSec > 0 ? unit.durationSec : Number(rec.durationSec)
  if (effectiveDuration > 0) out.durationSec = effectiveDuration
  return out
}

function normalizeSceneLocationKey(unit: Stage4UpstreamUnit): string {
  const rec = asRecord(unit.payload)
  const raw = cleanText(rec.location || rec.sceneHeading || unit.label)
  return raw.replace(/[·•\-—\s（）()]/g, '').toLowerCase()
}

const NON_LOCATION_TOKEN_RE =
  /^(?:同上(?:场|幕|段)?|接上(?:场|幕|段)?|承接上(?:场|幕|段)?|延续(?:上场)?|续上(?:场)?|未知|未明确|未指定|段落|片段|部分|小节|镜头|节拍|分镜|场次|场景|幕|场|镜|part|section|act|chapter|scene|shot|beat|cut|panel|clip|\d+)(?:\s*[-_.:：#]?\s*[0-9一二三四五六七八九十百千零两a-z]*)?$/i

function extractCanonicalLocationKey(rawText: string): string {
  const cleaned = cleanText(rawText)
  if (!cleaned) return ''

  const stripModifiers = (segment: string): string => {
    let cur = segment
      .replace(/^#+\s*/, '')
      .replace(/^[【\[\(（]\s*/, '')
      .replace(/\s*[】\]\)）]$/, '')
      .trim()
    // Strip scene/act/episode/shot prefixes and numeric numbering like "1-1" or "第1场"
    cur = cur
      .replace(/^(?:第\s*[0-9一二三四五六七八九十百千零两]+\s*[场幕集镜节段拍]|场景\s*[0-9一二三四五六七八九十百千零两]+|场次\s*[0-9一二三四五六七八九十百千零两]+|场\s*[0-9一二三四五六七八九十百千零两]+|幕\s*[0-9一二三四五六七八九十百千零两]+|镜\s*[0-9一二三四五六七八九十百千零两]+|Scene\s*\d+|Act\s*\d+|Part\s*\d+|Chapter\s*\d+|Shot\s*\d+|S\d+|\d+[-–]\d+|\d+[.、])\s*[:：·•\-—.\s]*/i, '')
      .replace(/^.*?[（(]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[）)]\s*/, '')
      .replace(/^\d{1,2}:\d{2}(?::\d{2})?\s*[-–—~至]\s*\d{1,2}:\d{2}(?::\d{2})?\s*[·•\-—\s]*/, '')
      .trim()
    // Strip INT./EXT., 内景/外景, and time-of-day modifiers repeatedly
    for (let i = 0; i < 3; i += 1) {
      const next = cur
        .replace(/^(?:INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|INT\.?|EXT\.?|内景|外景|内\/外|外\/内|内|外)\s*[:：·•\-—.\s]*/i, '')
        .replace(/^(?:夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|正午|午后|夜里|夜间|日间|日|夜|晨|昏|DAY|NIGHT|MORNING|EVENING|DUSK|DAWN)\s*[:：·•\-—.\s]*/i, '')
        .replace(/\s*[·•\-—\s]*(?:夜晚|白天|清晨|黄昏|傍晚|深夜|凌晨|正午|午后|日|夜|晨|昏|DAY|NIGHT|MORNING|EVENING|DUSK|DAWN)$/i, '')
        .trim()
      if (next === cur) break
      cur = next
    }
    return cur
  }

  const normalizeKey = (candidate: string): string => {
    const compact = candidate.replace(/[\s·•\-—:：/\\]+/g, '').toLowerCase()
    if (!compact || /^[-—]+$/.test(compact) || NON_LOCATION_TOKEN_RE.test(compact)) return ''
    return compact
  }

  const pipeParts = cleaned.split(/[｜|]/).map((p) => p.trim()).filter(Boolean)
  for (const part of pipeParts) {
    const candidate = stripModifiers(part)
    const key = normalizeKey(candidate)
    if (key) return key
  }

  // Fallback: split by '-' / '—' if whole string had a prefix like "Scene 1 - Kitchen - Day"
  const dashParts = cleaned.split(/\s*[-—–]+\s*/).map((p) => p.trim()).filter(Boolean)
  for (const part of dashParts) {
    const candidate = stripModifiers(part)
    const key = normalizeKey(candidate)
    if (key) return key
  }

  return ''
}

// Only a clear change of location can replace an actual closing shot with the plan.
export function separateBoardScenes(left: Stage4UpstreamUnit, right: Stage4UpstreamUnit): boolean {
  const location = (unit: Stage4UpstreamUnit) => {
    const rec = asRecord(unit.payload)
    if (Array.isArray(rec.cuts) && rec.cuts.length) return ''
    if (Array.isArray(rec.dialogueLines) && rec.dialogueLines.some(line => line?.span && line.span !== 'single')) return ''
    // Priority 1: structured location field; Priority 2: sceneHeading
    const structuredLoc = extractCanonicalLocationKey(cleanText(rec.location))
    if (structuredLoc) return structuredLoc
    return extractCanonicalLocationKey(cleanText(rec.sceneHeading))
  }
  const a = location(left), b = location(right)
  return Boolean(a && b && !a.includes(b) && !b.includes(a))
}

function summarizeChunkLocations(units: readonly Stage4UpstreamUnit[]): string {
  const seen = new Set<string>()
  const names: string[] = []
  for (const unit of units) {
    const rec = asRecord(unit.payload)
    const loc = cleanText(rec.location || rec.sceneHeading || unit.label)
    const key = loc.replace(/[·•\-—\s（）()]/g, '').toLowerCase()
    if (!loc || !key || seen.has(key)) continue
    seen.add(key)
    names.push(loc)
    if (names.length >= 4) break
  }
  return names.join(' / ')
}

function hasMultipleLocationsInChunk(units: readonly Stage4UpstreamUnit[]): boolean {
  for (let i = 1; i < units.length; i += 1) {
    if (separateBoardScenes(units[i - 1], units[i])) return true
  }
  return false
}

/**
 * Decouples physical location switches from LLM execution chunks so fast-cut/multi-location
 * scripts pack into bounded 45-80s / 6-8 unit execution groups instead of exhausting request limits.
 */
export function packBoardExecutionGroups(
  globalScenes: readonly Stage4UpstreamUnit[][],
  options?: { targetSec?: number; maxSec?: number; maxUnits?: number; maxGroups?: number },
): Stage4UpstreamUnit[][] {
  if (globalScenes.length <= 4) return globalScenes.map((g) => [...g])
  const targetSec = options?.targetSec ?? 60
  const maxSec = options?.maxSec ?? 80
  const maxUnits = options?.maxUnits ?? 8
  const packOnce = (limitSec: number, limitUnits: number): Stage4UpstreamUnit[][] => {
    const groups: Stage4UpstreamUnit[][] = []
    let current: Stage4UpstreamUnit[] = []
    let currentDur = 0
    for (const scene of globalScenes) {
      const sceneDur = scene.reduce((sum, u) => sum + Math.max(2, Number(u.durationSec) || 5), 0)
      if (
        current.length > 0
        && (current.length + scene.length > limitUnits || currentDur + sceneDur > limitSec)
        && (currentDur >= targetSec * 0.55 || current.length >= 4)
      ) {
        groups.push(current)
        current = [...scene]
        currentDur = sceneDur
      } else {
        current.push(...scene)
        currentDur += sceneDur
      }
    }
    if (current.length > 0) groups.push(current)
    return groups
  }

  let packed = packOnce(maxSec, maxUnits)
  if (options?.maxGroups && options.maxGroups >= 1 && packed.length > options.maxGroups) {
    const totalUnits = globalScenes.reduce((sum, g) => sum + g.length, 0)
    const totalDur = globalScenes.reduce(
      (sum, g) => sum + g.reduce((s, u) => s + Math.max(2, Number(u.durationSec) || 5), 0),
      0,
    )
    const expandedUnits = Math.max(maxUnits, Math.ceil(totalUnits / options.maxGroups))
    const expandedSec = Math.max(maxSec, Math.ceil((totalDur / options.maxGroups) * 1.15))
    packed = packOnce(expandedSec, expandedUnits)
  }
  return packed
}

/**
 * Resolves the effective single-shot duration ceiling for S4 storyboard splitting:
 * defaults to `DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC` (15s, bounded by `[modelMin, modelMax]`)
 * when `stageParams?.maxShotDurationSec` is unset, while honoring explicit user caps
 * (clamped cleanly within `[modelMin, modelMax]`).
 */
export function resolveEffectiveStage4MaxShotDuration(
  videoCaps: Pick<VideoCapabilitiesSummary, 'durationRange'>,
  stageParams?: Pick<StoryboardStageParams, 'maxShotDurationSec'> | null,
): number {
  const modelMin = Math.max(1, Math.round(videoCaps.durationRange.min))
  const modelMax = Math.max(modelMin, Math.round(videoCaps.durationRange.max))
  const requested = stageParams?.maxShotDurationSec
  if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
    return Math.min(modelMax, Math.max(modelMin, Math.round(requested)))
  }
  return Math.min(modelMax, Math.max(modelMin, DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC))
}

/**
 * Resolves single-shot duration cap with Skill-level guardrails:
 * explicit `stageParams.maxShotDurationSec` > Skill `enforceMaxShotDurationSec` cap > 15s default (bounded by model range).
 */
export function resolveSkillAwareStage4MaxShotDuration(
  videoCaps: Pick<VideoCapabilitiesSummary, 'durationRange'>,
  stageParams?: Pick<StoryboardStageParams, 'maxShotDurationSec'> | null,
  skill?: Pick<WorkflowSkillDTO, 'modelPreferences' | 'qcRules'> | null,
): number {
  const explicitRequested = stageParams?.maxShotDurationSec
  if (typeof explicitRequested === 'number' && Number.isFinite(explicitRequested) && explicitRequested > 0) {
    return resolveEffectiveStage4MaxShotDuration(videoCaps, stageParams)
  }
  const skillDefaultParams = asRecord(skill?.modelPreferences?.defaultStageParams)
  if (skillDefaultParams.enforceMaxShotDurationSec === true) {
    const skillRequested = Number(skillDefaultParams.maxShotDurationSec ?? skill?.qcRules?.maxShotDurationSec)
    if (Number.isFinite(skillRequested) && skillRequested > 0) {
      return resolveEffectiveStage4MaxShotDuration(videoCaps, { maxShotDurationSec: skillRequested })
    }
  }
  return resolveEffectiveStage4MaxShotDuration(videoCaps, stageParams)
}

/**
 * Translates a single-shot ceiling (e.g. 10s / 15s / 20s / 30s) into consistent prompt
 * guidance for scene-based multi-cut planning so chunk budgets and prompts stay aligned.
 */
export function describeSceneDurationGuidance(maxShotDuration: number): {
  preferredRange: string
  shortRange: string
  subCutRange: string
} {
  const max = Math.max(6, Math.round(maxShotDuration))
  if (max >= 26) {
    return { preferredRange: `16–${max} 秒`, shortRange: '8–15 秒', subCutRange: '3–6 个连续子镜头' }
  }
  if (max >= 18) {
    return { preferredRange: `12–${max} 秒`, shortRange: '6–11 秒', subCutRange: '2–5 个连续子镜头' }
  }
  if (max >= 12) {
    return { preferredRange: `10–${max} 秒`, shortRange: '5–9 秒', subCutRange: '2–4 个连续子镜头' }
  }
  const low = Math.max(5, max - 3)
  return { preferredRange: `${low}–${max} 秒`, shortRange: `4–${Math.max(4, low - 1)} 秒`, subCutRange: '2–3 个连续子镜头' }
}

function computeSceneClipBudget(sliceDurationSec: number, maxShotDuration: number, maxBudgetCap: number): {
  recommendedMinShots: number
  recommendedMaxShots: number
} {
  const effectiveMaxDur = Math.max(6, maxShotDuration)
  // Scale ideal & floor clip durations cleanly with the configured single-shot ceiling (10s / 15s / 20s / 30s).
  const idealClipSec = Math.max(7, Math.min(effectiveMaxDur, Math.round(effectiveMaxDur * 0.85)))
  const softFloorClipSec = Math.max(6, Math.min(idealClipSec - 1, Math.round(effectiveMaxDur * 0.68)))
  const rawMin = Math.max(
    1,
    Math.floor(sliceDurationSec / effectiveMaxDur),
    Math.ceil((sliceDurationSec * 0.85) / effectiveMaxDur),
  )
  const rawIdeal = Math.max(rawMin, Math.round(sliceDurationSec / idealClipSec))
  const rawMax = Math.max(rawIdeal + 1, Math.ceil(sliceDurationSec / softFloorClipSec))
  const recommendedMinShots = Math.min(maxBudgetCap, rawMin)
  const recommendedMaxShots = Math.min(maxBudgetCap, Math.max(recommendedMinShots + 1, rawMax))
  return { recommendedMinShots, recommendedMaxShots }
}

/**
 * Groups consecutive upstream scenes/beats by physical scene location and packs them
 * into balanced duration chunks (~95–130s each, <= 8 chunks for typical dramas so they
 * execute in 1 single parallel wave). Each chunk budgets 10–15s scene-coherent multi-cut
 * clips instead of 1 fragmented shot per 3–5s upstream row.
 */
export function partitionUpstreamUnitsForParallelStoryboard(params: {
  sourceKind: 'scenes' | 'beats'
  units: readonly Stage4UpstreamUnit[]
  maxShotDuration: number
  requestedTotalShots?: number
  preferredDurations?: number[]
  preserveInputGroups?: boolean
}): Stage4StoryboardChunk[] {
  const units = params.units
  if (units.length === 0) return []

  const unitLabel = params.sourceKind === 'scenes' ? '场次' : '节拍'
  const effectiveMaxDur = Math.max(6, params.maxShotDuration)
  const unitDur = (u: Stage4UpstreamUnit) => Math.max(2, Number(u.durationSec) || 5)
  const totalDurationSec = units.reduce((sum, u) => sum + unitDur(u), 0)

  // Step 1: Group consecutive units sharing the same location into atomic scene blocks.
  const atomicBlocks: Array<{ units: Stage4UpstreamUnit[]; durationSec: number }> = []
  let currentKey = ''
  for (const unit of units) {
    const key = normalizeSceneLocationKey(unit)
    const last = atomicBlocks[atomicBlocks.length - 1]
    if (last && key && key === currentKey) {
      last.units.push(unit)
      last.durationSec += unitDur(unit)
    } else {
      atomicBlocks.push({ units: [unit], durationSec: unitDur(unit) })
      currentKey = key
    }
  }

  // Step 2: Determine balanced chunk count (cap at 8 for <900s dramas -> 1 single parallel wave!).
  const grouped=params.preserveInputGroups !== false && units.every(u=>'cuts' in u.payload && u.payload.cuts?.length)
  const durationChunkCount = Math.ceil(totalDurationSec / 110)
  const unitCapChunkCount = Math.ceil(units.length / 8)
  const targetChunkCount = grouped ? units.length : Math.min(
    14,
    Math.max(2, Math.min(units.length, Math.max(durationChunkCount, unitCapChunkCount))),
  )
  const idealChunkDur = Math.max(45, totalDurationSec / targetChunkCount)

  // Split any oversized single-location block (e.g. a 256s hotel stage scene) along unit boundaries
  // so no single parallel chunk becomes a slow straggler.
  const splitBlocks: Array<{ units: Stage4UpstreamUnit[]; durationSec: number }> = []
  const maxBlockDur = Math.max(idealChunkDur * 1.25, 130)
  for (const block of atomicBlocks) {
    if (block.durationSec <= maxBlockDur || block.units.length <= 1) {
      splitBlocks.push(block)
      continue
    }
    const subCount = Math.max(2, Math.ceil(block.durationSec / idealChunkDur))
    const subTarget = block.durationSec / subCount
    let curUnits: Stage4UpstreamUnit[] = []
    let curDur = 0
    for (let i = 0; i < block.units.length; i += 1) {
      const u = block.units[i]
      const d = unitDur(u)
      const remaining = block.units.length - i
      if (
        curUnits.length > 0
        && curDur + d > subTarget * 1.2
        && curDur >= subTarget * 0.65
        && remaining >= 1
      ) {
        splitBlocks.push({ units: curUnits, durationSec: curDur })
        curUnits = [u]
        curDur = d
      } else {
        curUnits.push(u)
        curDur += d
      }
    }
    if (curUnits.length > 0) splitBlocks.push({ units: curUnits, durationSec: curDur })
  }

  // Step 3: Pack scene blocks into balanced chunks along scene boundaries without leaving straggler tails.
  const rawSlices: Stage4UpstreamUnit[][] = []
  let accUnits: Stage4UpstreamUnit[] = []
  let accDur = 0
  let unallocatedDur = totalDurationSec
  for (let i = 0; i < splitBlocks.length; i += 1) {
    const blk = splitBlocks[i]
    const chunksLeft = Math.max(1, targetChunkCount - rawSlices.length)
    const dynamicTarget = unallocatedDur / chunksLeft
    if (
      accUnits.length > 0
      && chunksLeft > 1
      && (grouped || (accDur + blk.durationSec * 0.5 > dynamicTarget
      && accDur >= dynamicTarget * 0.5))
    ) {
      rawSlices.push(accUnits)
      unallocatedDur -= accDur
      accUnits = [...blk.units]
      accDur = blk.durationSec
    } else {
      accUnits.push(...blk.units)
      accDur += blk.durationSec
    }
  }
  if (accUnits.length > 0) rawSlices.push(accUnits)

  return rawSlices.map((slice, idx) => {
    const startUnitIndex = slice[0].unitIndex
    const endUnitIndex = slice[slice.length - 1].unitIndex
    const sliceDuration = slice.reduce((sum, u) => sum + unitDur(u), 0)
    const maxBudgetPerChunk = Math.max(2, Math.min(20, Math.floor(WORKFLOW_MAX_SHOTS / rawSlices.length)))
    let recommendedMinShots: number
    let recommendedMaxShots: number
    if (params.requestedTotalShots && params.requestedTotalShots > 0) {
      const share = totalDurationSec > 0 ? sliceDuration / totalDurationSec : slice.length / units.length
      const proportional = Math.max(1, Math.round(Math.min(WORKFLOW_MAX_SHOTS, params.requestedTotalShots) * share))
      recommendedMinShots = Math.min(maxBudgetPerChunk, Math.max(1, Math.floor(proportional * 0.85)))
      recommendedMaxShots = Math.min(maxBudgetPerChunk, Math.max(recommendedMinShots + 1, Math.ceil(proportional * 1.15)))
    } else {
      const preferred=params.preferredDurations?.filter(d=>d>0&&d<=effectiveMaxDur)??[]
      const plan={min:Math.min(...preferred),max:Math.max(...preferred)}
      const budget = computeSceneClipBudget(sliceDuration, effectiveMaxDur, maxBudgetPerChunk)
      recommendedMinShots = preferred.length ? Math.min(maxBudgetPerChunk,Math.max(1,Math.ceil(sliceDuration/plan.max))) : budget.recommendedMinShots
      recommendedMaxShots = preferred.length ? Math.min(maxBudgetPerChunk,Math.max(recommendedMinShots,Math.floor(sliceDuration/plan.min))) : budget.recommendedMaxShots
    }
    const locSummary = summarizeChunkLocations(slice)
    return {
      chunkIndex: idx,
      label: locSummary
        ? `${locSummary} · ${unitLabel} #${startUnitIndex}-#${endUnitIndex}`
        : `${unitLabel} #${startUnitIndex}-#${endUnitIndex}`,
      sourceKind: params.sourceKind,
      units: slice,
      startUnitIndex,
      endUnitIndex,
      targetSec: sliceDuration,
      recommendedMinShots,
      recommendedMaxShots,
    }
  })
}

/**
 * Remaps local 1..K sceneIndex (and optional sceneEndIndex) values back to the chunk's
 * global scene/beat indices when an LLM restarts numbering at 1 for a later chunk, and fills
 * omitted sceneIndex values.
 */
export function remapChunkStoryboardShots(
  rawShots: readonly unknown[],
  chunk: Pick<Stage4StoryboardChunk, 'units' | 'startUnitIndex' | 'endUnitIndex'>,
): Array<Record<string, unknown>> {
  const records = rawShots.map((entry) => ({ ...asRecord(entry) }))
  if (records.length === 0 || chunk.units.length === 0) return records

  const chunkUnitSet = new Set(chunk.units.map((u) => u.unitIndex))
  const numericSceneIndices = records
    .map((rec) => Math.floor(Number(rec.sceneIndex)))
    .filter((n) => Number.isFinite(n) && n >= 1)

  const hasInChunkIndices = numericSceneIndices.some((n) => chunkUnitSet.has(n))
  const minNumericSceneIndex = numericSceneIndices.length > 0 ? Math.min(...numericSceneIndices) : Number.NaN

  // True 1-based local renumbering starts at 1 and falls inside 1..K while remaining outside global chunk range.
  const looksLocalOneBased =
    chunk.startUnitIndex > 1
    && !hasInChunkIndices
    && numericSceneIndices.length > 0
    && minNumericSceneIndex === 1
    && numericSceneIndices.every((n) => n >= 1 && n <= chunk.units.length)

  // Models processing S1 beats often copy chapter/heading numbers like "场景2"/"场景3" into sceneIndex instead
  // of the beat unit's sceneIndex (e.g. 2..3 for beats 7..11). When zero indices land inside this chunk and it isn't
  // a 1-based local restart, partition the ordered shots proportionally across chunk.units.
  const needsProportionalUnitMapping = !hasInChunkIndices && !looksLocalOneBased

  return records.map((rec, idx) => {
    const rawNum = Math.floor(Number(rec.sceneIndex))
    const rawEnd = Math.floor(Number(rec.sceneEndIndex))
    if (looksLocalOneBased && Number.isFinite(rawNum) && rawNum >= 1 && rawNum <= chunk.units.length) {
      const mappedStart = chunk.units[rawNum - 1].unitIndex
      const mappedEnd =
        Number.isFinite(rawEnd) && rawEnd >= rawNum && rawEnd <= chunk.units.length
          ? chunk.units[rawEnd - 1].unitIndex
          : undefined
      return {
        ...rec,
        sceneIndex: mappedStart,
        ...(mappedEnd !== undefined ? { sceneEndIndex: mappedEnd } : {}),
      }
    }
    if (needsProportionalUnitMapping || !Number.isFinite(rawNum) || rawNum < 1) {
      const sliceStart = Math.min(chunk.units.length - 1, Math.floor((idx * chunk.units.length) / records.length))
      const sliceEnd = Math.min(
        chunk.units.length - 1,
        Math.max(sliceStart, Math.floor(((idx + 1) * chunk.units.length) / records.length) - 1),
      )
      const mappedStart = chunk.units[sliceStart].unitIndex
      const mappedEnd = sliceEnd > sliceStart ? chunk.units[sliceEnd].unitIndex : undefined
      if (mappedEnd !== undefined) {
        return { ...rec, sceneIndex: mappedStart, sceneEndIndex: mappedEnd }
      }
      const next: Record<string, unknown> = { ...rec, sceneIndex: mappedStart }
      delete next.sceneEndIndex
      return next
    }
    return rec
  })
}

/**
 * Flattens parallel chunk shots in order, rejects overflow without truncation,
 * and assigns strictly monotonic shotIndex & unique shotId values.
 */
export function stitchParallelStoryboardShots(
  chunkShotLists: ReadonlyArray<readonly Record<string, unknown>[]>,
): Array<Record<string, unknown>> {
  const flat=chunkShotLists.flat()
  if(flat.length>WORKFLOW_MAX_SHOTS) throw new Error('合并分镜超过镜头上限，已保留各段，未截断交付。')
  return flat
    .map((entry, idx) => {
      const shotIndex = idx + 1
      return {
        ...entry,
        shotIndex,
        shotId: `shot_${shotIndex}`,
      }
    })
}

function splitStoryboardChunkInHalf(chunk: Stage4StoryboardChunk): [Stage4StoryboardChunk, Stage4StoryboardChunk] {
  const mid = Math.ceil(chunk.units.length / 2)
  const makeSub = (units: Stage4UpstreamUnit[], suffix: number): Stage4StoryboardChunk => {
    const startUnitIndex = units[0].unitIndex
    const endUnitIndex = units[units.length - 1].unitIndex
    const targetSec = units.reduce((sum, u) => sum + Math.max(2, u.durationSec || 0), 0)
    const ratio = chunk.targetSec > 0 ? targetSec / chunk.targetSec : units.length / chunk.units.length
    const minShots = Math.max(1, Math.round(chunk.recommendedMinShots * ratio))
    const maxShots = Math.max(minShots + 1, Math.round(chunk.recommendedMaxShots * ratio))
    const unitLabel = chunk.sourceKind === 'scenes' ? '场次' : '节拍'
    const locSummary = summarizeChunkLocations(units)
    return {
      chunkIndex: chunk.chunkIndex * 10 + suffix,
      label: locSummary
        ? `${locSummary} · ${unitLabel} #${startUnitIndex}-#${endUnitIndex}`
        : `${unitLabel} #${startUnitIndex}-#${endUnitIndex}`,
      sourceKind: chunk.sourceKind,
      units,
      startUnitIndex,
      endUnitIndex,
      targetSec,
      recommendedMinShots: minShots,
      recommendedMaxShots: maxShots,
    }
  }
  return [
    makeSub(chunk.units.slice(0, mid), 1),
    makeSub(chunk.units.slice(mid), 2),
  ]
}

export function formatStage4DurationBudgetRange(targetSec: number): {
  targetSec: number
  minTotalSec: number
  maxTotalSec: number
} {
  const safeTarget = Math.max(0, Math.round(targetSec))
  if (safeTarget <= 0) {
    return { targetSec: 0, minTotalSec: 0, maxTotalSec: 0 }
  }
  const minTotalSec = Math.max(2, Math.round(safeTarget * 0.85))
  const maxTotalSec = Math.max(minTotalSec + 1, Math.round(safeTarget * 1.15))
  return { targetSec: safeTarget, minTotalSec, maxTotalSec }
}

export function trimChunkShotsDurationToBudget(params: {
  shots: Array<Record<string, unknown>>
  maxTotalSec: number
  minShotSec: number
  allowedClips?: readonly number[]
}): { trimmed: boolean; total: number } {
  const { shots, maxTotalSec, minShotSec, allowedClips } = params
  const durations = shots.map((shot) => Number(shot.durationSec))
  const initialTotal = durations.reduce((sum, d) => sum + d, 0)
  const excess = initialTotal - maxTotalSec
  const maxTrimAllowance = Math.max(5, Math.round(maxTotalSec * 0.15))
  if (!Number.isFinite(initialTotal) || excess <= 0 || excess > maxTrimAllowance) {
    return { trimmed: false, total: initialTotal }
  }

  const allowedSet = allowedClips && allowedClips.length > 0 ? new Set(allowedClips) : null
  const nextDurations = [...durations]
  let remainingExcess = excess

  while (remainingExcess > 0) {
    let bestIdx = -1
    let bestDuration = -1
    for (let i = 0; i < nextDurations.length; i += 1) {
      const d = nextDurations[i]
      const candidate = d - 1
      if (!Number.isFinite(d) || candidate < minShotSec) continue
      if (allowedSet && !allowedSet.has(candidate)) continue
      if (d > bestDuration) {
        bestDuration = d
        bestIdx = i
      }
    }
    if (bestIdx === -1) {
      return { trimmed: false, total: initialTotal }
    }
    nextDurations[bestIdx] -= 1
    remainingExcess -= 1
  }

  for (let i = 0; i < shots.length; i += 1) {
    shots[i] = { ...shots[i], durationSec: nextDurations[i] }
  }
  return { trimmed: true, total: maxTotalSec }
}

/**
 * Builds S4 upstream units from S2 scenes (or S1 beats when S2 is skipped) and proportionally
 * rescales unit durations when user-edited `estimatedDurationSec` diverges by >8% from unit sum.
 */
export function buildStage4UpstreamUnits(params: {
  s2?: RewrittenScriptArtifact | null
  s1?: OriginalScriptArtifact | null
}): {
  upstreamSourceKind: 'scenes' | 'beats'
  upstreamUnits: Stage4UpstreamUnit[]
  upstreamDurationSec: number
} {
  const { s2, s1 } = params
  const useScenes = Boolean(s2 && s2.scenes.length > 0)
  const upstreamSourceKind: 'scenes' | 'beats' = useScenes ? 'scenes' : 'beats'
  const rawUnits: Stage4UpstreamUnit[] = useScenes
    ? (s2?.scenes || []).map((scene, idx) => ({
        unitIndex: scene.sceneIndex > 0 ? scene.sceneIndex : idx + 1,
        durationSec: Math.max(2, Number(scene.durationSec) || 5),
        label: scene.location || `场景${idx + 1}`,
        payload: scene,
      }))
    : (s1?.beats || []).map((beat, idx) => ({
        unitIndex: beat.beatIndex > 0 ? beat.beatIndex : idx + 1,
        durationSec: beat.explicitTiming && Number(beat.endSec)>Number(beat.startSec) ? Number((Number(beat.endSec)-Number(beat.startSec)).toFixed(3)) : resolveSingleBeatDurationSec(beat),
        label: beat.sceneHeading || `节拍${idx + 1}`,
        payload: beat,
      }))

  const rawSum = rawUnits.reduce((sum, u) => sum + u.durationSec, 0)
  const authoritativeSec = s2?.estimatedDurationSec || s1?.estimatedDurationSec || 0
  let upstreamUnits = rawUnits

  if (
    authoritativeSec > 0
    && rawUnits.length > 0
    && Math.abs(rawSum - authoritativeSec) / authoritativeSec > 0.08
  ) {
    const minUnit = 2
    const targetTotal = Math.max(minUnit, Math.round(authoritativeSec))
    const scale = rawSum > 0 ? targetTotal / rawSum : 1
    const scaled = rawUnits.map((u) => Math.max(minUnit, Math.round(u.durationSec * scale)))
    let diff = targetTotal - scaled.reduce((sum, d) => sum + d, 0)
    if (diff !== 0) {
      const order = rawUnits
        .map((u, i) => ({
          i,
          err: u.durationSec * scale - scaled[i],
          dur: u.durationSec,
        }))
        .sort((a, b) => (diff > 0 ? b.err - a.err : a.err - b.err) || b.dur - a.dur)
      let cursor = 0
      while (diff !== 0 && cursor < order.length * 4) {
        const idx = order[cursor % order.length].i
        if (diff > 0) {
          scaled[idx] += 1
          diff -= 1
        } else if (scaled[idx] > minUnit) {
          scaled[idx] -= 1
          diff += 1
        } else if (cursor >= order.length && scaled.every((d) => d <= minUnit)) {
          break
        }
        cursor += 1
      }
    }
    upstreamUnits = rawUnits.map((u, idx) => ({
      ...u,
      durationSec: scaled[idx],
    }))
  }

  const finalSum = upstreamUnits.reduce((sum, u) => sum + u.durationSec, 0)
  const upstreamDurationSec = authoritativeSec > 0 ? authoritativeSec : finalSum

  return {
    upstreamSourceKind,
    upstreamUnits,
    upstreamDurationSec,
  }
}

function formatCompactClipDurationRange(maxShotDuration: number): string {
  const max = Math.max(4, Math.round(maxShotDuration))
  return max >= 12 ? '6–12 秒' : `${Math.min(6, max)}–${max} 秒`
}

export function buildStage4ParallelChunkPrompts(params: {
  skill: Pick<WorkflowSkillDTO, 'systemPrompt' | 'fewShotExamples'> & Partial<WorkflowSkillDTO>
  maxShotDuration: number
  videoModelKey: string
  videoCaps: Pick<VideoCapabilitiesSummary, 'durationRange' | 'supportsFirstLastFrame'>
  aspectRatio: string
  visualStyle: { name?: string | null; prompt?: string | null }
  stageParams: Pick<StoryboardStageParams, 'pacingStyle' | 'customInstruction' | 'boardMode'>
  upstreamTitle: string
  upstreamSourceKind: 'scenes' | 'beats'
  chunk: Stage4StoryboardChunk
  totalChunkLabel: string
  assetContextJson: string
  prevUnitSummary?: string
  nextUnitSummary?: string
}): {
  systemPrompt: string
  userPrompt: string
} {
  const durationGuide = describeSceneDurationGuidance(params.maxShotDuration)
  const compactRange = formatCompactClipDurationRange(params.maxShotDuration)
  const allowedDurations = params.videoCaps.durationRange.allowed.filter((d) => d <= params.maxShotDuration)
  const allowedDurationsLabel = (allowedDurations.length > 0 ? allowedDurations : [params.maxShotDuration]).join(', ')
  const unitNoun = params.upstreamSourceKind === 'scenes' ? '场次' : '节拍'
  const budget = formatStage4DurationBudgetRange(params.chunk.targetSec)
  const pacing = pacingInstruction(params.stageParams, allowedDurations, budget.targetSec)
  const native = currentPackageSession(params.skill as WorkflowSkillDTO)?.audit.contractVersion
  const skillUsesSixSectionTemplate =
    (params.skill.systemPrompt || '').includes('[出镜角色-物品-场景]')
    || (params.skill.skillPackage?.skillMd || '').includes('[出镜角色-物品-场景]')

  const systemPrompt = [
    buildSystemPromptWithExamples(params.skill),
    '---',
    cleanVideoRule,
    native ? boardContract : directionRules,
    modeInstruction(params.stageParams.boardMode || 'director'),
    ...(pacing && !native ? [`逐条标明 sceneIndex，合并场次填写 sceneEndIndex。总时长预算 ±15%（${budget.minTotalSec}–${budget.maxTotalSec} 秒），保留系统提示词规定的输出结构。`] : []),
    ...(native || pacing ? [] : [
    ...(params.stageParams.boardMode==='strict' ? [] : [
    '【长剧并行分镜 · 结合单镜上限按场景与景别切镜硬性要求】',
    `当前为中长剧并行分镜的一个连续场景段落，单镜时长上限为 ${params.maxShotDuration} 秒（常规参考 ${durationGuide.preferredRange}，镜头较多时优先 ${compactRange}，内部按景别编排 ${durationGuide.subCutRange}），只需为本段指定的剧本内容编排连贯分镜，完整覆盖至本段结尾且严禁细碎拆镜，同时严格守住本段总时长预算。`,
    ]),
    '严格要求：',
    '1. 仅输出紧凑合法 JSON：`{ "pacingStyle": "按场景与景别连贯切镜", "shots": [ ... ] }`，不输出多余解释。',
    skillUsesSixSectionTemplate
      ? `2. 每条 shot 只需输出核心字段：shotId、shotIndex、sceneIndex（必须直接抄写下方每条 JSON 对象的 \`sceneIndex\` 数值，严禁从 sceneHeading 文字如“场景2”中另行取号）、sceneEndIndex（若合并了连续多条，填结束对象的 \`sceneIndex\` 数值）、title、durationSec（不超过 ${params.maxShotDuration} 秒，常规参考 ${durationGuide.preferredRange}，需要更多镜头时选用 ${compactRange}，确保全段 sum(durationSec) 贴近目标总时长 targetSec ±15%）、shotType、cameraMovement、videoPrompt（按六段式无穿帮结构撰写：[出镜角色-物品-场景]与角色-声线绑定 → 【素材与场景状态】锁定画面左右站位与上段【关键锁定】承接 → ｜镜头1｜…多切镜含单人运动隔离与逐字台词音效 → 【表演】 → 【关键锁定】 → 【视觉风格】；引号外每次提及已绑定资产都用裸 @完整资产名）、referencedAssetIds（无资产引用填 []，仅填 S3 清单合法 id）、inputMode；严禁输出 onscreenText、dialogue、firstFramePrompt、visualDescription、negativeConstraints 等冗余字段。`
      : `2. 每条 shot 输出核心字段：shotId、shotIndex、sceneIndex（必须直接抄写下方每条 JSON 对象的 \`sceneIndex\` 数值，严禁从 sceneHeading 文字如“场景2”中另行取号）、sceneEndIndex（若合并了连续多条，填结束对象的 \`sceneIndex\` 数值）、title、durationSec（不超过 ${params.maxShotDuration} 秒，常规参考 ${durationGuide.preferredRange}，需要更多镜头时选用 ${compactRange}，确保全段 sum(durationSec) 贴近目标总时长 targetSec ±15%）、shotType、cameraMovement、videoPrompt（严格遵循上方 Skill 系统提示词规定的结构、景别与写实表达，引号外每次提及已绑定资产都用裸 @完整资产名）、referencedAssetIds（无资产引用填 []，仅填 S3 清单合法 id）、inputMode，以及（若需要防穿帮禁忌）negativeConstraints；严禁输出 onscreenText、dialogue、firstFramePrompt、visualDescription 等冗余字段。`,
    params.stageParams.boardMode==='strict' ? '严格按每条 durationSec 原值输出。' : `3. **结合单镜上限合并短拍、严禁细碎**：连续多条 3–7 秒短场/细拍必须合并进同一条 ${durationGuide.preferredRange} 多切镜片段，严格控制在每段指定的建议镜数区间内，绝不允许把每个 3–5 秒细拍拆成独立分镜！`,
    `4. **总时长守恒硬约束（严禁时长膨胀）**：本段全部 shot 的 \`durationSec\` 累加总和必须贴近本段目标总时长（严格控制在 \`targetSec ±15%\` 区间内）；需要更多镜头数来覆盖剧情时，请主动选用 ${compactRange} 的紧凑片段搭配组合，绝不可每条都顶满 ${params.maxShotDuration} 秒！`,
    ]),
  ].join('\n\n')

  const userPrompt = [
    `正在生成《${params.upstreamTitle}》S4 分镜：${params.totalChunkLabel}（${params.chunk.label}，共 ${params.chunk.units.length} 条上游${unitNoun}，本段目标总时长约 ${budget.targetSec} 秒）。`,
    pacing ? `本段覆盖与节奏要求：完整覆盖第 ${params.chunk.startUnitIndex}–${params.chunk.endUnitIndex} ${unitNoun}。${pacing}` :
    native && params.stageParams.boardMode!=='strict' ? `完整覆盖第 ${params.chunk.startUnitIndex}–${params.chunk.endUnitIndex} 条来源，依照安装包安排镜数和节奏。` :
    params.stageParams.boardMode==='strict' ? `按原顺序逐条生成 ${params.chunk.units.length} 镜。` : `本段覆盖与节奏要求：必须完整覆盖第 ${params.chunk.startUnitIndex}–${params.chunk.endUnitIndex} ${unitNoun}（sceneIndex 必须落在 ${params.chunk.startUnitIndex}–${params.chunk.endUnitIndex} 之间，切勿填 sceneHeading 文本里的章节场次号），**严格控制在 ${params.chunk.recommendedMinShots}–${params.chunk.recommendedMaxShots} 条连贯分镜内**，且**本段全部 shot 的 durationSec 累加总和必须守恒在 ${budget.targetSec} 秒左右（允许误差 ±15%，即 ${budget.minTotalSec}–${budget.maxTotalSec} 秒）**。当镜头数较多时请选用 ${compactRange} 片段组合拼齐总时长，切勿每条都顶满 ${params.maxShotDuration} 秒（合并连续短拍为 ${durationGuide.preferredRange} 多切镜片段时内部按景别切换 ${durationGuide.subCutRange}，填写 sceneIndex 与 sceneEndIndex，第一条从 ${params.chunk.startUnitIndex} 开始，最后一条必须覆盖至 ${params.chunk.endUnitIndex}）。`,
    `目标视频模型：${params.videoModelKey}（原生支持单镜时长 ${params.videoCaps.durationRange.min}–${params.videoCaps.durationRange.max} 秒）`,
    `画幅比例：${params.aspectRatio}`,
    `模型允许单镜时长：${params.videoCaps.durationRange.min}–${params.maxShotDuration} 秒（可选值：${allowedDurationsLabel}；不超过单镜上限 ${params.maxShotDuration} 秒，且全段 durationSec 总和须控制在 ${budget.minTotalSec}–${budget.maxTotalSec} 秒（±15%）内，由你根据 Skill 与场景台词节奏设定 durationSec）`,
    `是否支持首尾帧模式（firstlastframe）：${params.videoCaps.supportsFirstLastFrame ? '支持（多资产引用优先用 text 全能参考）' : '不支持（全部使用 inputMode="text"）'}`,
    params.visualStyle.prompt
      ? `项目锁定画面风格（${params.visualStyle.name || '指定画风'}）：${params.visualStyle.prompt}`
      : '',
    params.stageParams.pacingStyle ? `期望剪辑节奏：${params.stageParams.pacingStyle}` : '',
    hasMultipleLocationsInChunk(params.chunk.units)
      ? `本段包含多处地点切换（${summarizeChunkLocations(params.chunk.units)}），请在地点切换处明确转场，严禁跨地点强行合并为同一条 shot。`
      : '',
    params.stageParams.customInstruction ? `导演分镜特别指示：${params.stageParams.customInstruction}` : '',
    `S3 资产清单（仅可用以下精确 @name 并在 referencedAssetIds 填对应 id，无引用填 []）：\n${params.assetContextJson}`,
    params.chunk.units.some(u=>'cuts' in u.payload && u.payload.cuts?.length) ? '每个 cuts 数组是原稿镜组内的剪辑时间线。严格还原时逐组一对一；导演优化时先按连续剧情安排生成片段，允许相邻镜组合并或按合法时长拆分，不能把原稿分组当作独立请求数。以组内 start/end 秒为来源，合并后重排为片段内从零开始的连续时间轴。按序在 videoPrompt 写出每个小镜的时间段、画面动作、景别和运镜，保留全部 line 中的原声和口音；carry 仅续音，不重复起句。禁止为片名、目录、说明、分组标题、备注增加镜头。多出的尾帧时间用作收尾。' : '',
    params.prevUnitSummary ? `上一段结尾衔接（仅供参考，勿重复拆分）：${params.prevUnitSummary}` : '',
    params.nextUnitSummary ? `下一段开头走向（仅供参考，勿提前拆分）：${params.nextUnitSummary}` : '',
    `本段必须完整拆分的上游${unitNoun}（共 ${params.chunk.units.length} 条，每条 shot 的 sceneIndex/sceneEndIndex 必须直接取下方对象的 \`sceneIndex\` 值 ${params.chunk.startUnitIndex}–${params.chunk.endUnitIndex}）：\n${JSON.stringify(
      params.chunk.units.map((u) => compactStage4UnitPayload(u)),
    )}`,
  ].filter(Boolean).join('\n\n')

  return { systemPrompt, userPrompt }
}

export function buildStage4SingleStoryboardPrompts(params: {
  skill: Pick<WorkflowSkillDTO, 'systemPrompt' | 'fewShotExamples'> & Partial<WorkflowSkillDTO>
  maxShotDuration: number
  videoModelKey: string
  videoCaps: Pick<VideoCapabilitiesSummary, 'durationRange' | 'supportsFirstLastFrame'>
  aspectRatio: string
  visualStyle: { name?: string | null; prompt?: string | null }
  stageParams: Pick<StoryboardStageParams, 'pacingStyle' | 'customInstruction' | 'boardMode'>
  upstreamUnitCount: number
  upstreamDurationSec: number
  expectedShots: number
  effectiveRequestedShotCount: number
  assetContextJson: string
  compactUpstreamJson: string
}): {
  systemPrompt: string
  userPrompt: string
} {
  const durationGuide = describeSceneDurationGuidance(params.maxShotDuration)
  const compactRange = formatCompactClipDurationRange(params.maxShotDuration)
  const allowedDurations = params.videoCaps.durationRange.allowed.filter((d) => d <= params.maxShotDuration)
  const allowedLabel = (allowedDurations.length > 0 ? allowedDurations : [params.maxShotDuration]).join(', ')
  const budget = formatStage4DurationBudgetRange(params.upstreamDurationSec)
  const pacing = pacingInstruction(params.stageParams, allowedDurations, budget.targetSec)
  const hasBudget = budget.targetSec > 0
  const native = currentPackageSession(params.skill as WorkflowSkillDTO)?.audit.contractVersion

  const systemPrompt = [
    buildSystemPromptWithExamples(params.skill),
    cleanVideoRule,
    native ? boardContract : directionRules,
    modeInstruction(params.stageParams.boardMode || 'director'),
    '不输出 onscreenText 字段。',
    ...(hasBudget && pacing && !native ? [`总时长预算 ±15%（${budget.minTotalSec}–${budget.maxTotalSec} 秒），按系统提示词的输出结构编排。`] : []),
    ...(hasBudget && !native && !pacing
      ? [
          '---',
          `【分镜总时长守恒硬要求】所有 shot 的 durationSec 累加总和必须贴近目标总时长 ${budget.targetSec} 秒（严格控制在 ±15%，即 ${budget.minTotalSec}–${budget.maxTotalSec} 秒内）；需要较多镜头时请灵活选用 ${compactRange} 紧凑片段搭配组合，严禁每条都顶满单镜上限 ${params.maxShotDuration} 秒导致成片膨胀。`,
        ]
      : []),
  ].join('\n\n')

  const budgetInstruction = hasBudget
    ? `且所有镜头 durationSec 累加总和必须守恒在 ${budget.targetSec} 秒左右（±15%，即 ${budget.minTotalSec}–${budget.maxTotalSec} 秒）`
    : ''

  const userPrompt = [
    native ? '请按安装包编排本次分镜，台词直接写在 videoPrompt 中。' :
    '请基于以下上游剧本、【S3 资产清单】与【目标视频模型能力】，按场景与景别切镜输出紧凑合法 JSON 格式的 S4【分镜提示词脚本】（台词直接写在 videoPrompt 中，不输出花字）：',
    `目标视频模型：${params.videoModelKey}（原生支持单镜时长 ${params.videoCaps.durationRange.min}–${params.videoCaps.durationRange.max} 秒）`,
    `画幅比例：${params.aspectRatio}`,
    native || pacing ? `单镜可选秒数：${allowedLabel}。${budgetInstruction}` :
    `模型允许单镜时长：${params.videoCaps.durationRange.min}–${params.maxShotDuration} 秒（可选值：${allowedLabel}；不超过单镜上限 ${params.maxShotDuration} 秒，常规优先 ${durationGuide.preferredRange}，镜头较多时选用 ${compactRange}${budgetInstruction ? `，${budgetInstruction}` : ''}，由你根据 Skill 与场景台词节奏自主设定 durationSec）`,
    `是否支持首尾帧模式（firstlastframe）：${params.videoCaps.supportsFirstLastFrame ? '支持（多资产引用优先用 text 全能参考）' : '不支持（全部使用 inputMode="text"）'}`,
    params.visualStyle.prompt
      ? `项目锁定画面风格（${params.visualStyle.name || '指定画风'}）：${params.visualStyle.prompt}`
      : '',
    pacing ? `${pacing}${params.effectiveRequestedShotCount ? `目标镜数：${params.effectiveRequestedShotCount}。` : ''}` :
    native ? (params.effectiveRequestedShotCount ? `目标镜数：${params.effectiveRequestedShotCount}。` : '镜数和剪辑节奏由安装包按当前模式决定。') :
    params.effectiveRequestedShotCount
      ? hasBudget
        ? `期望镜头总数与总时长预算：约 ${params.effectiveRequestedShotCount} 条，所有镜头 durationSec 累加总和必须控制在约 ${budget.targetSec} 秒（±15%，即 ${budget.minTotalSec}–${budget.maxTotalSec} 秒）；需要更多镜头时请选用 ${compactRange} 紧凑片段，切勿每条都顶满 ${params.maxShotDuration} 秒。`
        : `期望镜头总数：约 ${params.effectiveRequestedShotCount} 条`
      : hasBudget
        ? `场景编排与总时长预算要求：上游共 ${params.upstreamUnitCount} 场、目标总时长约 ${budget.targetSec} 秒（±15%，即 ${budget.minTotalSec}–${budget.maxTotalSec} 秒），请结合单镜时长上限 ${params.maxShotDuration} 秒按剧情场景一个场景接一个场景推进（建议约 ${Math.min(WORKFLOW_MAX_SHOTS, params.expectedShots)} 条连贯多切镜片段；所有镜头 durationSec 累加总和必须控制在 ${budget.minTotalSec}–${budget.maxTotalSec} 秒内，镜头较多时请优先选用 ${compactRange} 片段而非每条都顶满 ${params.maxShotDuration} 秒，不要细碎拆成大量短镜，确保完整覆盖全剧）。`
        : `场景编排要求：上游共 ${params.upstreamUnitCount} 场、约 ${params.upstreamDurationSec} 秒，请结合单镜时长上限 ${params.maxShotDuration} 秒按剧情场景一个场景接一个场景推进（建议约 ${Math.min(WORKFLOW_MAX_SHOTS, params.expectedShots)} 条 ${durationGuide.preferredRange} 连贯多切镜片段，不要细碎拆成大量短镜，确保完整覆盖全剧）。`,
    params.stageParams.pacingStyle ? `期望剪辑节奏：${params.stageParams.pacingStyle}` : '',
    params.stageParams.customInstruction ? `导演分镜特别指示：${params.stageParams.customInstruction}` : '',
    `S3 资产清单（仅可用以下精确 @name 并在 referencedAssetIds 填对应 id，无引用填 []）：\n${params.assetContextJson}`,
    `上游剧本（已锁定）：\n${params.compactUpstreamJson}`,
  ].filter(Boolean).join('\n\n')

  return { systemPrompt, userPrompt }
}

async function executeStage4LongFormParallelCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  effectiveSkillForQc: WorkflowSkillDTO
  stageParams: StoryboardStageParams
  stageModelOverride?: string | null
  videoModelKey: string
  videoCaps: VideoCapabilitiesSummary
  maxShotDuration: number
  aspectRatio: string
  visualStyle: ReturnType<typeof resolveEffectiveWorkflowVisualStyle>
  s3: AssetsArtifact | undefined
  assetSummaryForPrompt: Array<Record<string, unknown>>
  upstreamTitle: string
  upstreamSourceKind: 'scenes' | 'beats'
  upstreamUnits: Stage4UpstreamUnit[]
  chunks: Stage4StoryboardChunk[]
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<StoryboardArtifact> {
  const { chunks } = params
  const availableAssetIds = params.s3?.items.map((asset) => asset.id)
  const storyboardLlmPriority = resolveStageLlmModelPriority({
    stageModelOverride: params.stageModelOverride,
    userSelectedTextModelKey: params.modelConfig.textModelKey,
    platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
      userId: params.actorId,
      actorId: params.actorId,
      workspaceOwnerId: params.workspaceOwnerId,
    }),
    skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
  })
  const modelKey = storyboardLlmPriority.requestedModelKey
  const temperature = params.skill.modelPreferences?.temperature ?? Math.min(0.55, params.modelConfig.textCreativity ?? 0.4)
  const durationGuide = describeSceneDurationGuidance(params.maxShotDuration)
  const allowedClips = params.videoCaps.durationRange.allowed.filter((d) => d > 0 && d <= params.maxShotDuration)
  const minShotSec = allowedClips.length > 0
    ? Math.min(...allowedClips)
    : Math.max(1, Math.round(params.videoCaps.durationRange.min || 1))
  const unitNoun = params.upstreamSourceKind === 'scenes' ? '场次' : '节拍'

  const assetContextJson = JSON.stringify({
    ...(params.s3?.styleBible ? { styleBible: params.s3.styleBible } : {}),
    assets: params.assetSummaryForPrompt,
  })

  const recordUsage = (res: { modelKey: string; usage?: { inputTokens: number; outputTokens: number; calls?: number }; chargedCostCny?: number }) => {
    if (!params.executionMeta) return
    params.executionMeta.modelKey = res.modelKey
    if (res.usage) {
      params.executionMeta.usage = addUsage(params.executionMeta.usage, res.usage)
    }
    addChargedCost(params.executionMeta, res.chargedCostCny)
  }

  let capturedPacingStyle = ''

  const summarizeNeighborUnit = (unit: Stage4UpstreamUnit | undefined): string => {
    if (!unit) return ''
    const rec = asRecord(unit.payload)
    const heading = cleanText(rec.location || rec.sceneHeading, unit.label)
    const snippet = cleanText(rec.dialogue || rec.visualAction).slice(0, 110)
    return `${unitNoun}#${unit.unitIndex} ${heading}${snippet ? ` — ${snippet}` : ''}`
  }

  const boardSession = currentPackageSession(params.skill)
  const planning = boardSession?.audit.planBoard
  const progress = boardSession?.audit
  const boardRequest = boardSession ? undefined : { stopped: false }
  const recovery = !boardSession && params.executionMeta && chunks.length > 1
    ? legacyBoardRecovery(packageContextKey([
        'legacy-board-v1', params.item.id, params.actorId, params.skill.id, params.skill.version,
        params.skill.executionSource, params.skill.skillPackage, params.stageParams, modelKey, temperature,
        params.videoModelKey, params.videoCaps, params.visualStyle, params.aspectRatio, params.s3, chunks,
      ]), chunks.length, params.item.stageOutputs.legacyBoardCheckpoint)
    : undefined
  const parallelScenes = planning && progress?.parallelScenes && params.stageParams.boardMode !== 'strict'
  const groups: Stage4StoryboardChunk[][] = []
  for (const chunk of chunks) {
    const group = groups.at(-1)
    if (!planning || !group || (parallelScenes && separateBoardScenes(group.at(-1)!.units.at(-1)!, chunk.units[0]))) {
      groups.push([chunk])
    } else group.push(chunk)
  }
  const resumingSegments = !!progress?.segmentPlanKey && !!boardSession?.replay
  if (progress) {
    const planKey = packageContextKey([progress.contextKey,boardSession?.prompt,modelKey,temperature,params.maxShotDuration,params.videoModelKey,params.aspectRatio,params.visualStyle,params.assetSummaryForPrompt,chunks,...(progress.directions ? [progress.directions] : []),...(parallelScenes ? [groups.map(group=>group[0].chunkIndex)] : [])])
    if (resumingSegments && progress.segmentPlanKey!==planKey) throw new PackageResumeError('分镜模型、素材或分段已变化，无法续跑。')
    if (resumingSegments && (progress.segments?.length===chunks.length || progress.requests===progress.limit) && params.executionMeta && !params.executionMeta.usage?.calls) {
      params.executionMeta.chargedCostCny ??= 0
    }
    progress.segmentPlanKey = planKey
    if (progress.segmentCount && progress.segmentCount !== chunks.length) throw new PackageResumeError('分段已变化，无法续跑。')
    progress.segmentCount = chunks.length
    progress.segments ??= []
  }
  const handoff = (shot?:Record<string,unknown>) => !shot ? '' : `\n上一段真实末镜（只作承接依据，不得重复动作或台词，若跳时跳景须明确过渡）：${JSON.stringify({scene:shot.sceneIndex,prompt:shot.videoPrompt,camera:shot.cameraMovement})}`
  let stopped = false
  const runChunk = async (
    chunk: Stage4StoryboardChunk,
    prevUnit: Stage4UpstreamUnit | undefined,
    nextUnit: Stage4UpstreamUnit | undefined,
    totalChunkLabel: string,
    depth: number,
    previousShot?: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> => {
    const expectedUnitIndices = chunk.units.map((u) => u.unitIndex)
    const { systemPrompt: chunkSystemPrompt, userPrompt: segmentPrompt } = buildStage4ParallelChunkPrompts({
      skill: params.skill,
      maxShotDuration: params.maxShotDuration,
      videoModelKey: params.videoModelKey,
      videoCaps: params.videoCaps,
      aspectRatio: params.aspectRatio,
      visualStyle: params.visualStyle,
      stageParams: params.stageParams,
      upstreamTitle: params.upstreamTitle,
      upstreamSourceKind: params.upstreamSourceKind,
      chunk,
      totalChunkLabel,
      assetContextJson,
      prevUnitSummary: summarizeNeighborUnit(prevUnit) || undefined,
      nextUnitSummary: summarizeNeighborUnit(nextUnit) || undefined,
    })

    const chunkStart = chunk.units[0]?.unitIndex ?? 1
    const chunkEnd = chunk.units.at(-1)?.unitIndex ?? chunkStart
    const directions = progress?.directions
    let planSlicePrompt = ''
    if (Array.isArray(directions) && directions.length > 0) {
      const currentIdx = directions.findIndex((d) => d.end >= chunkStart && d.start <= chunkEnd)
      if (currentIdx >= 0) {
        const overlapping = directions.filter((d) => d.end >= chunkStart && d.start <= chunkEnd)
        const prevDir = currentIdx > 0 ? directions[currentIdx - 1] : undefined
        const nextDir = currentIdx + 1 < directions.length ? directions[currentIdx + 1] : undefined
        const slicePayload = {
          ...(prevDir ? { prevClosing: { start: prevDir.start, end: prevDir.end, closing: prevDir.closing } } : {}),
          currentPlan: overlapping,
          ...(nextDir ? { nextOpening: { start: nextDir.start, end: nextDir.end, opening: nextDir.opening } } : {}),
        }
        planSlicePrompt = `\n本段及相邻预规划切片（实际末镜优先于计划）：${JSON.stringify(slicePayload)}`
      }
    }
    const baseUserPrompt = segmentPrompt + planSlicePrompt + handoff(previousShot) + (parallelScenes && !previousShot && prevUnit
      ? '\n此处转场。按全剧规划中前段的收尾和本段的开场衔接人物、道具与时间，勿重复上段剧情。' : '')
    const chunkMaxTokens = chunk.units.some(u=>'cuts' in u.payload && u.payload.cuts?.length) ? 20000 : Math.min(20000, Math.max(8000, 2500 + chunk.recommendedMaxShots * 900))
    const key = packageContextKey([progress?.contextKey,boardSession?.prompt,modelKey,temperature,chunkSystemPrompt,baseUserPrompt,chunkMaxTokens])
    const remember = (shots: Record<string, unknown>[]) => {
      if (depth === 0) recovery?.remember({ index: chunk.chunkIndex + 1, key, shots, pacingStyle: capturedPacingStyle })
      return shots
    }
    if (recovery && depth === 0) {
      const saved = recovery.reuse(chunk.chunkIndex + 1, key, shots => {
        assertStrictWorkflowArtifact('storyboard', { shots }, availableAssetIds)
        assertStoryboardCoverage({ shots, expectedUnitIndices, requireExplicitCoverage: true, contextLabel: chunk.label })
        if (params.stageParams.boardMode === 'strict') verifyStrictShots(shots, chunk.units)
      })
      if (saved) {
        if (!capturedPacingStyle) capturedPacingStyle = saved.pacingStyle
        return saved.shots
      }
    }
    if (progress && depth === 0) {
      const saved = progress.segments?.find(s => s.index === chunk.chunkIndex + 1)
      if (saved) {
        if (saved.key !== key) throw new PackageResumeError('分段输入发生变化，无法复用分镜。')
        assertStrictWorkflowArtifact('storyboard', {shots:saved.shots}, availableAssetIds)
        assertStoryboardCoverage({shots:saved.shots,expectedUnitIndices,requireExplicitCoverage:true,truncated:false,contextLabel:chunk.label})
        if (!capturedPacingStyle) capturedPacingStyle = saved.pacingStyle
        progress.events.push(`第 ${saved.index} 段复用已校验分镜，未发起模型请求。`)
        return saved.shots
      }
      if (resumingSegments && boardSession?.replay && progress.contextKey) {
        boardSession.replay.set(`batch-workflow.storyboard.chunk_${chunk.chunkIndex+1}`,new Set())
      }
    }
    let currentPrompt = baseUserPrompt
    let lastError: unknown = null

    for (let attempt = 0; attempt <= 1; attempt += 1) {
      if (stopped) throw new Error('其他分段已停止，未继续生成。')
      try {
        const res = await callWorkflowLlmJson({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          projectId: params.projectId,
          action: `batch-workflow.storyboard.chunk_${chunk.chunkIndex + 1}`,
          boardRequest,
          modelKey,
          temperature,
          systemPrompt: chunkSystemPrompt,
          userPrompt: currentPrompt,
          skill: params.skill,
          maxTokens: chunkMaxTokens,
        })
        recordUsage(res)
        if (!capturedPacingStyle && cleanText(res.json.pacingStyle)) {
          capturedPacingStyle = cleanText(res.json.pacingStyle)
        }
        const rawShots = Array.isArray(res.json.shots) ? res.json.shots : []
        const remappedShots = remapChunkStoryboardShots(rawShots, chunk)
        assertStrictWorkflowArtifact('storyboard', { ...res.json, shots: remappedShots }, availableAssetIds)
        const chunkCoverageWarnings: string[] = []
        assertStoryboardCoverage({
          shots: remappedShots,
          expectedUnitIndices,
          requireExplicitCoverage: !!progress,
          truncated: res.truncated,
          contextLabel: chunk.label,
          warnings: chunkCoverageWarnings,
        })
        if (chunkCoverageWarnings.length && progress) {
          progress.issues.push(...chunkCoverageWarnings)
        }
        if (params.stageParams.boardMode === 'strict') {
          if (progress) verifyPackageShots(remappedShots, chunk.units, progress.events)
          else verifyStrictShots(remappedShots, chunk.units)
        }
        const fragmentationRetryCap = Math.max(
          chunk.recommendedMaxShots + 4,
          Math.ceil(chunk.recommendedMaxShots * 1.6),
        )
        if (progress?.contractVersion && params.stageParams.boardMode !== 'strict' && chunk.targetSec > 0) {
          const budget = formatStage4DurationBudgetRange(chunk.targetSec)
          let total = remappedShots.reduce((sum, shot) => sum + Number(shot.durationSec), 0)
          const trimAllowance = Math.max(5, Math.round(budget.maxTotalSec * 0.15))
          if (total > budget.maxTotalSec && remappedShots.length <= fragmentationRetryCap && total - budget.maxTotalSec <= trimAllowance) {
            const trimResult = trimChunkShotsDurationToBudget({
              shots: remappedShots,
              maxTotalSec: budget.maxTotalSec,
              minShotSec,
              allowedClips,
            })
            if (trimResult.trimmed) {
              total = trimResult.total
              progress.events.push(`第 ${chunk.chunkIndex + 1} 段微调镜头时长至 ${total} 秒（预算上限 ${budget.maxTotalSec} 秒）。`)
            }
          }
          if (total > budget.maxTotalSec) {
            const message = `第 ${chunk.chunkIndex + 1} 段共 ${remappedShots.length} 镜、${total} 秒，超过本段预算 ${budget.maxTotalSec} 秒（目标 ${budget.targetSec} 秒）。`
            if (attempt === 0) {
              const mergeGuidance = remappedShots.length > fragmentationRetryCap
                ? `请结合模型单镜时长（${minShotSec}–${params.maxShotDuration} 秒）把相邻短拍合并为 ${durationGuide.preferredRange} 连贯多切镜片段，严格控制在 ${chunk.recommendedMinShots}–${chunk.recommendedMaxShots} 镜内`
                : `请在不低于模型单镜最小时长（${minShotSec} 秒）的前提下精简合并或压缩单镜时长，控制在 ${chunk.recommendedMinShots}–${chunk.recommendedMaxShots} 镜内`
              throw new Error(
                `${message}${mergeGuidance}，且本段总时长守恒在 ${budget.minTotalSec}–${budget.maxTotalSec} 秒（目标约 ${budget.targetSec} 秒，±15%）内。`,
              )
            }
            const extremeCeiling = Math.max(budget.maxTotalSec * 2, Math.round(chunk.targetSec * 2.5))
            if (total > extremeCeiling) {
              throw new PackageFormatError(`${message}超出极限阈值（${extremeCeiling} 秒），已拦截。`)
            }
            const softWarn = `${message}已放行交付，可在分镜台微调单镜时长。`
            progress.issues.push(softWarn)
            progress.events.push(softWarn)
          }
        }
        if ((!params.stageParams.clipStrategy || params.stageParams.clipStrategy === 'fill') && !progress?.contractVersion && params.stageParams.boardMode!=='strict' && attempt === 0 && remappedShots.length > fragmentationRetryCap) {
          const retryBudget = formatStage4DurationBudgetRange(chunk.targetSec)
          throw new Error(
            `本段产出 ${remappedShots.length} 条分镜过于细碎（超过建议上限 ${chunk.recommendedMaxShots} 条），请结合模型时长上限 ${params.maxShotDuration} 秒把相邻短拍合并为 ${durationGuide.preferredRange} 连贯多切镜片段，严格控制在 ${chunk.recommendedMinShots}–${chunk.recommendedMaxShots} 条内，且本段总时长守恒在 ${retryBudget.minTotalSec}–${retryBudget.maxTotalSec} 秒（目标约 ${retryBudget.targetSec} 秒，±15%）内。`,
          )
        }
        if (progress && depth === 0) progress.segments!.push({index:chunk.chunkIndex+1,key,shots:remappedShots,pacingStyle:capturedPacingStyle})
        return remember(remappedShots)
      } catch (err) {
        recordPackageErrorUsage(params.executionMeta, err)
        if (isNonRetryablePackageError(err) || isBillingPassthroughError(err) || boardRequest?.stopped) throw err
        lastError = err
        const msg = err instanceof Error ? err.message : String(err)
        if (boardRequest && attempt === 0 && err instanceof ApiError && err.details?.skillToolText) {
          currentPrompt = `${baseUserPrompt}\n\n上一次只返回了工具指令。请直接依据已提供的资料完成本段，禁止输出工具调用、XML 或 DSML。仅返回包含完整 shots 数组的 JSON 对象。`
          continue
        }
        if (err instanceof StrictBoardError) throw new ApiError('QC_FAILED',{message:`第 ${chunk.chunkIndex+1} 段未通过。${err.message}`})
        if (progress) progress.events.push(`第 ${chunk.chunkIndex+1} 段 · 第 ${attempt+1} 次未通过 · ${msg.slice(0,300)}`)
        const isTruncationOrCoverage =
          msg.includes('截断')
          || msg.includes('未覆盖')
          || msg.includes('覆盖率过低')
          || msg.includes('思考过程过长导致正文为空')
          || (err instanceof ApiError && err.details?.finishReason === 'length')
        if (depth === 0 && isTruncationOrCoverage && chunk.units.length >= 4) {
          const [leftChunk, rightChunk] = distributeTarget(splitStoryboardChunkInHalf(chunk), params.stageParams.boardTargetSec ? chunk.targetSec : undefined)
          const leftLast = leftChunk.units[leftChunk.units.length - 1]
          const rightFirst = rightChunk.units[0]
          let joined:Record<string,unknown>[]
          if (planning) {
            const left = await runChunk(leftChunk,prevUnit,rightFirst,`${totalChunkLabel}-前半段`,1,previousShot)
            joined = [...left,...await runChunk(rightChunk,leftLast,nextUnit,`${totalChunkLabel}-后半段`,1,left.at(-1))]
          } else {
            const halves = await runAllSettledOrThrow([
              runChunk(leftChunk, prevUnit, rightFirst, `${totalChunkLabel}-前半段`, 1),
              runChunk(rightChunk, leftLast, nextUnit, `${totalChunkLabel}-后半段`, 1),
            ])
            joined = halves.flat()
          }
          progress?.segments?.push({index:chunk.chunkIndex+1,key,shots:joined,pacingStyle:capturedPacingStyle})
          return remember(joined)
        }
        if (attempt === 0) {
          currentPrompt = `${baseUserPrompt}\n\n【上一次分段输出校验未通过，请严格修正后重新输出完整 JSON】：\n- 失败原因：${msg}\n- 要求：只输出合法 JSON { "shots": [...] }，必须完整覆盖第 ${chunk.startUnitIndex}–${chunk.endUnitIndex} ${unitNoun}（每条 shot 填写对应 sceneIndex），语言精炼避免冗长超限。`
          continue
        }
      }
    }

    const detail = lastError instanceof Error && lastError.message.trim()
      ? lastError.message.trim()
      : '输出校验未通过'
    const chunkMessage = `S4 并行分镜分段（${chunk.label}）失败：${detail}`
    throw new ApiError('QC_FAILED', {
      message: chunkMessage,
      qc: {
        status: 'failed',
        retryCount: 1,
        checkedAt: new Date().toISOString(),
        violations: [
          {
            rule: 'storyboard_chunk_generation',
            path: chunk.label,
            message: detail,
          },
        ],
      } as unknown as Record<string, unknown>,
    })
  }

  const groupedShots = await mapWithConcurrency(groups, async group => {
    const result: Record<string, unknown>[][] = []
    try {
      for (const chunk of group) {
        if (stopped) break
        const index = chunk.chunkIndex
        const shots = await runChunk(chunk, chunks[index - 1]?.units.at(-1), chunks[index + 1]?.units[0],
          `第 ${index + 1}/${chunks.length} 段`, 0, result.at(-1)?.at(-1))
        result.push(shots)
        await boardSession?.onChunk?.(index + 1, chunks.length)
      }
      return result
    } catch (error) {
      stopped = true
      if (parallelScenes && boardSession) boardSession.stopped = true
      if (boardRequest) boardRequest.stopped = true
      throw error
    }
  }, planning ? 3 : STAGE4_PARALLEL_CHUNK_CONCURRENCY).catch(error => {
    // Wait for all in-flight workers before taking the failure snapshot.
    if (recovery && params.executionMeta) params.executionMeta.legacyBoardCheckpoint = recovery.partial()
    throw error
  })

  const chunkShotLists = groupedShots.flat()
  const audit = currentPackageSession(params.skill)?.audit
  if (audit) {
    let count=0
    audit.boundaries=chunkShotLists.slice(0,-1).map(list=>count+=list.length)
    audit.events.push(`分段交接 · ${planning ? (groups.length > 1 ? `按场景并行 ${groups.length} 组，组内逐段交接` : '逐段传入实际末镜') : '并行生成'} · ${audit.boundaries.map(n=>`${n}→${n+1}`).join('、')}`)
  }

  if (audit && chunkShotLists.flat().length > WORKFLOW_MAX_SHOTS) throw Error('合并分镜超过镜头上限，已保留各段，未截断交付。')
  const stitchedRawShots = stitchParallelStoryboardShots(chunkShotLists)
  const combinedRaw: Record<string, unknown> = {
    aspectRatio: params.aspectRatio,
    pacingStyle: capturedPacingStyle || params.stageParams.pacingStyle || '按场景景别连贯切镜',
    shots: stitchedRawShots,
  }

  const requireNoSubtitles = Boolean(
    params.effectiveSkillForQc.qcRules?.requiredKeywords?.some((kw) => kw.toLowerCase().includes('no subtitles')),
  )

  if(params.stageParams.boardMode==='strict') verifyStrictShots(combinedRaw.shots,params.upstreamUnits)
  assertStrictWorkflowArtifact('storyboard', combinedRaw, availableAssetIds)
  const artifact = normalizeStage4Storyboard({
    raw: combinedRaw,
    item: params.item,
    modelConfig: params.modelConfig,
    videoModelKey: params.videoModelKey,
    videoCaps: params.videoCaps,
    maxShotDuration: params.maxShotDuration,
    requireNoSubtitles,
  })
  assertNormalizedWorkflowArtifact('storyboard', artifact, availableAssetIds)
  const globalCoverageWarnings: string[] = []
  assertStoryboardCoverage({
    shots: artifact.shots,
    expectedUnitIndices: params.upstreamUnits.map((u) => u.unitIndex),
    requireExplicitCoverage: !!audit,
    contextLabel: '全剧并行分镜',
    warnings: globalCoverageWarnings,
  })
  if (globalCoverageWarnings.length && audit) {
    audit.issues.push(...globalCoverageWarnings)
  }

  const report = evaluateWorkflowQuality({
    stage: 'storyboard',
    artifact,
    qcRules: params.effectiveSkillForQc.qcRules,
    retryCount: 0,
  })
  if (report.status === 'failed') {
    if (audit && report.violations.length > 0) {
      audit.issues.push(...report.violations.map((v) => `质量软提示：${v.message}`))
    }
    report.status = 'passed'
  }
  if (params.executionMeta) params.executionMeta.qcReport = report
  return { ...artifact, qc: report }
}

async function executeStage4StoryboardCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  modelConfig: WorkflowModelConfig
  item: BatchItemDTO
  skill: WorkflowSkillDTO
  stageParams: StoryboardStageParams
  stageModelOverride?: string | null
  executionMeta?: WorkflowStageExecutionMeta
}): Promise<StoryboardArtifact> {
  const s2 = activeRewrite(params.item)
  const s1 = boardSource(params.item)
  const boardMode = modeFor(params.item,params.stageParams.boardMode,s1)
  const stageParams: StoryboardStageParams = {...params.stageParams,boardMode}
  if (!s2 && !s1) {
    throw new ApiError('INVALID_PARAMS', { message: '请先完成 S2 洗稿剧本（或 S1 剧本解析），再执行 S4 处理分镜。' })
  }

  // Resolve S5 target video model capabilities so S4 obeys duration & firstlastframe rules!
  const videoResolved = await resolveValidatedModelForStage({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    requestedModelKey: params.modelConfig.videoModelKey,
    type: 'video',
  })
  const effectiveRuntimeVideoKey = resolveEffectiveRuntimeVideoModelKey(videoResolved, {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  })
  const videoCaps = resolveVideoCapabilitiesSummary(effectiveRuntimeVideoKey)

  const session = currentPackageSession(params.skill)
  const { selected, config, cast } = resolveReuse(params.item,session?.audit.reuse)
  const sourceAssets = params.item.stageOutputs.asset_extraction
  const s3 = sourceAssets && { ...sourceAssets, items: selected }
  const storyboardItem = config.excluded.length ? {...params.item,stageOutputs:{...params.item.stageOutputs,asset_extraction:s3}} : params.item
  if (session) {
    session.prompt += `\n已确认剧本优先。当前人物 ${JSON.stringify(cast)}。资产名仅作 @ 绑定，严禁将旧角色名、商品、菜品或场次写回新剧情。currentRole 表示本次指定造型，未匹配的角色不要猜测绑定。道具不一致时保留剧本事实，不强套近似资产。完整保留台词，参考导演提示处理连续性。`
    if (session.audit.reuse) session.audit.events.push(`本次指定 ${Object.keys(config.roles).length} 个造型，排除 ${config.excluded.length} 项参考资产。`)
  }
  const assetSummaryForPrompt = (s3?.items || []).map((a) => ({
    ...(Object.hasOwn(config.roles,a.id) ? {currentRole:config.roles[a.id],aliases:[config.roles[a.id]]} : {
      ...(a.aliases?.length ? {aliases:a.aliases} : {}),
      ...(a.roleOrUsage ? {roleOrUsage:a.roleOrUsage} : {}),
    }),
    id: a.id,
    kind: a.kind,
    name: a.name,
    ...(a.sourceAssetId ? { sourceAssetId: a.sourceAssetId } : {}),
    ...(a.kind === 'character' && a.voiceProfile ? { voiceProfile: a.voiceProfile } : {}),
  }))

  // Resolve effective single-shot ceiling (单镜上限): explicit stageParams > Skill guardrail > 15s default.
  const maxShotDuration = resolveSkillAwareStage4MaxShotDuration(videoCaps, params.stageParams, params.skill)

  const grouped = !s2 && !!s1?.beats.some(b=>b.cuts?.length)
  const conflict = boardMode === 'strict' && !s2 && groupedConflict(s1,maxShotDuration)
  if(conflict) throw new ApiError('INVALID_PARAMS',{message:conflict})
  const source = buildStage4UpstreamUnits({s2,s1})
  const { upstreamSourceKind, upstreamUnits } = source
  const allowedClips = videoCaps.durationRange.allowed.filter(d => d <= maxShotDuration)
  if (boardMode === 'strict' || (session && !session.audit.pacingVersion)) {
    // Keep previous requests byte-identical for resume, Q&A and free assembly.
    delete stageParams.clipStrategy
    delete stageParams.boardTargetSec
  } else {
    stageParams.clipStrategy ??= 'fill'
    const error = pacingError(stageParams, allowedClips)
    if (error) throw new ApiError('INVALID_PARAMS', { message: error })
  }
  let upstreamDurationSec = stageParams.boardTargetSec ?? source.upstreamDurationSec
  session?.audit.events.push(`分镜模式 · ${modes[boardMode]} · ${upstreamUnits.length} 条来源`)
  if(boardMode==='strict') {
    if(!upstreamUnits.length || upstreamUnits.length>WORKFLOW_MAX_SHOTS) throw new ApiError('INVALID_PARAMS',{message:'严格还原需要有效且不超过镜数上限的剧本。'})
    const allowed=videoCaps.durationRange.allowed.filter(d=>d<=maxShotDuration)
    for(const unit of upstreamUnits){
      const prev=unit.durationSec
      if(prev>maxShotDuration) throw new ApiError('INVALID_PARAMS',{message:`第 ${unit.unitIndex} 条原稿 ${prev} 秒超过上限 ${maxShotDuration} 秒，请提高上限或改用导演优化拆镜。`})
      unit.durationSec=fitTime(prev,grouped?allowed.filter(d=>d>=prev):allowed)
      if(prev!==unit.durationSec) session?.audit.issues.push(`第 ${unit.unitIndex} 条受模型时长限制，${prev} 秒调整为 ${unit.durationSec} 秒。`)
    }
    upstreamDurationSec=upstreamUnits.reduce((n,u)=>n+u.durationSec,0)
  }
  const upstreamUnitCount = upstreamUnits.length

  const isLongFormStoryboard = upstreamDurationSec > 90 || upstreamUnitCount > 10
  const requestedShotCount = typeof params.stageParams.targetShotCount === 'number' && params.stageParams.targetShotCount > 0
    ? Math.round(params.stageParams.targetShotCount)
    : 0
  // Avoid letting a legacy 5/6-shot template default crush a long-form (>90s / >10 scenes) storyboard
  const effectiveRequestedShotCount = boardMode==='strict' ? upstreamUnitCount : isLongFormStoryboard && requestedShotCount <= 6 ? 0 : requestedShotCount
  const idealClipDuration = Math.max(7, Math.min(maxShotDuration, Math.round(maxShotDuration * 0.85)))
  const autoShotEstimate = upstreamDurationSec > 0
    ? Math.max(
        1,
        Math.ceil((upstreamDurationSec * 0.85) / maxShotDuration),
        Math.round(upstreamDurationSec / idealClipDuration),
      )
    : Math.max(1, Math.ceil((upstreamUnitCount || 4) / 2))
  const expectedShots = toNumber(
    effectiveRequestedShotCount || autoShotEstimate,
    Math.max(1, autoShotEstimate),
    1,
    WORKFLOW_MAX_SHOTS,
  )

  const visualStyle = resolveEffectiveWorkflowVisualStyle(params.modelConfig)
  const effectiveSkillForQc: WorkflowSkillDTO =
    params.skill.qcRules
      ? {
          ...params.skill,
          qcRules: {
            ...params.skill.qcRules,
            maxShotDurationSec: undefined,
            ...((upstreamDurationSec > 60 || upstreamUnitCount > 8 || expectedShots > 10) ? { maxShots: undefined } : {}),
          },
        }
      : params.skill

  const pacing = pacingInstruction(stageParams, allowedClips, upstreamDurationSec)
  if (pacing) session?.audit.events.push(`生成片段 · ${pacing}`)
  const split = (grouped && boardMode==='strict') || upstreamUnits.length >= 10 || (upstreamUnits.length >= 8 && (stageParams.boardTargetSec ? source.upstreamDurationSec : upstreamDurationSec) >= 100)
  const preferredClips=clipPlan(stageParams,allowedClips,upstreamDurationSec).preferred
  // Plan physical scenes over the complete source before choosing execution chunks.
  // A grouped import is a source timeline, not an instruction to bill one call per group in director mode.
  const globalScenes:Stage4UpstreamUnit[][]=[]
  for(const unit of upstreamUnits) {
    const previous=globalScenes.at(-1)
    if(!previous || separateBoardScenes(previous.at(-1)!,unit)) globalScenes.push([unit])
    else previous.push(unit)
  }
  const availablePlanGroups = session?.audit.planBoard && !session.audit.resumedFrom && !session.audit.answers && typeof session.audit.limit === 'number' && typeof session.audit.requests === 'number'
    ? Math.max(1, session.audit.limit - session.audit.requests - 1)
    : undefined
  const packedBoardGroups = session?.audit.planBoard
    ? packBoardExecutionGroups(globalScenes, { maxGroups: availablePlanGroups })
    : [upstreamUnits]
  if (session?.audit.planBoard) {
    const segments = packedBoardGroups
    if (!upstreamUnits.length || (!session.audit.resumedFrom && !session.audit.answers && session.audit.requests+segments.length+1>session.audit.limit)) {
      const minNeeded = session.audit.requests + segments.length + 1
      const suggested = Math.min(48, Math.max(24, minNeeded))
      throw Error(`当前识别为 ${segments.length} 个场次分段，全剧预规划（1 次）+ 逐段生成至少需要 ${minNeeded} 次请求（已用 ${session.audit.requests} 次，当前「阶段请求上限」为 ${session.audit.limit} 次）。请点击「执行设置」按钮，在弹窗中将「阶段请求上限」调高至至少 ${Math.min(48, minNeeded)}（建议 ${suggested}），或取消勾选「全剧预规划」后重试。`)
    }
    const ranges=distributeTarget(segments.map(units=>({start:units[0].unitIndex,end:units[units.length-1].unitIndex,units:units.map(compactStage4UnitPayload),targetSec:units.reduce((n,u)=>n+u.durationSec,0)})),stageParams.boardTargetSec)
    const priority = resolveStageLlmModelPriority({stageModelOverride:params.stageModelOverride,userSelectedTextModelKey:params.modelConfig.textModelKey,
      platformDefaultLlmModelKey:resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(),'llm',{userId:params.actorId,actorId:params.actorId,workspaceOwnerId:params.workspaceOwnerId}),skillLlmModelKey:params.skill.modelPreferences?.llmModelKey})
    const action='batch-workflow.storyboard.direction_plan'
    recheckDirectionPlan(session, action, ranges)
    session.audit.failedAction=action
    let plan: ReturnType<typeof readDirections> | undefined
    let correctionReason=''
    for (let attempt=0; attempt<=1; attempt+=1) {
      const userPayload=attempt===0
        ? {ranges,assets:assetSummaryForPrompt,maxShotDuration,style:visualStyle.prompt}
        : {
            ranges,
            assets:assetSummaryForPrompt,
            maxShotDuration,
            style:visualStyle.prompt,
            correctionInstruction:`上一次全剧预规划返回未通过校验：${correctionReason}。请确保每一段 plan 的 start/end 与 ranges 一致，并包含非空 opening、closing、design 字段。`,
          }
      try {
        const response=await callWorkflowLlmJson({workspaceOwnerId:params.workspaceOwnerId,actorId:params.actorId,projectId:params.projectId,skill:params.skill,action,
          modelKey:priority.requestedModelKey,explicitModel:priority.explicitRequested,temperature:0.2,maxTokens:14000,
          systemPrompt:[cleanVideoRule,directionRules,planRule,...(pacing ? [pacing] : [])].join('\n'),userPrompt:JSON.stringify(userPayload)})
        if (params.executionMeta) {
          params.executionMeta.modelKey=response.modelKey
          if (response.usage) params.executionMeta.usage=addUsage(params.executionMeta.usage,response.usage)
          addChargedCost(params.executionMeta,response.chargedCostCny)
        }
        plan=readDirections(response.json,ranges)
        break
      } catch (err) {
        if (isBillingPassthroughError(err) || isNonRetryablePackageError(err)) throw err
        const message=err instanceof Error ? err.message : String(err)
        const hasBudget=typeof session.audit.limit!=='number' || typeof session.audit.requests!=='number' || session.audit.requests<session.audit.limit
        if (attempt===0 && hasBudget) {
          correctionReason=message
          session.audit.events.push(`全剧预规划 · 校验未通过，自动补正重试（${message.split('\n')[0]}）`)
          continue
        }
        const degradeNotice = `全剧预规划未通过校验（${message.split('\n')[0]}），已自动降级为直接分段生成。`
        session.audit.events.push(degradeNotice)
        session.audit.issues.push(degradeNotice)
        plan = undefined
        break
      }
    }
    if (plan) {
      session.audit.directions = plan
    }
    delete session.audit.failedAction
  }

  // Execution partitioning packs high-frequency location switches into bounded groups; preferred clips share the same capability set.
  const executionGroups=session?.audit.planBoard ? packedBoardGroups : [upstreamUnits]
  const chunks = split ? distributeTarget(executionGroups.flatMap(units=>partitionUpstreamUnitsForParallelStoryboard({
    sourceKind:upstreamSourceKind,units,maxShotDuration,
    requestedTotalShots:effectiveRequestedShotCount ? Math.max(1,Math.round(effectiveRequestedShotCount*units.length/upstreamUnits.length)) : undefined,
    ...(boardMode!=='strict'?{preferredDurations:preferredClips,preserveInputGroups:false}:{}),
  })).map((chunk,chunkIndex)=>({...chunk,chunkIndex})),stageParams.boardTargetSec):[]
  if(stageParams.boardTargetSec && chunks.some(c=>c.targetSec<Math.min(...allowedClips))) throw new ApiError('INVALID_PARAMS',{message:'部分分段低于模型最短时长，请提高目标总时长或跟随剧本。'})
  // Parallel chunked storyboard generation for mid/long-form scripts (>= 10 scenes/beats or >= 8 units & >= 100s)
  // Runs up to STAGE4_PARALLEL_CHUNK_CONCURRENCY chunks concurrently for fast full-story coverage.
  if (split) {
    return await executeStage4LongFormParallelCore({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: params.projectId,
      modelConfig: params.modelConfig,
      item: storyboardItem,
      skill: params.skill,
      effectiveSkillForQc,
      stageParams,
      stageModelOverride: params.stageModelOverride,
      videoModelKey: videoResolved.modelKey,
      videoCaps,
      maxShotDuration,
      aspectRatio: params.modelConfig.videoAspectRatio || params.item.inputPayload.aspectRatio || '9:16',
      visualStyle,
      s3,
      assetSummaryForPrompt,
      upstreamTitle: s2?.title || s1?.title || params.item.title || '未命名剧本',
      upstreamSourceKind,
      upstreamUnits,
      chunks,
      executionMeta: params.executionMeta,
    })
  }

  const expectedUnitIndices = upstreamUnits.map((u) => u.unitIndex)
  const compactUpstreamForPrompt = s2
    ? {
        title: s2.title,
        estimatedDurationSec: upstreamDurationSec,
        scenes: upstreamUnits.map((u) => compactStage4UnitPayload(u)),
      }
    : s1
      ? {
          title: s1.title,
          estimatedDurationSec: upstreamDurationSec,
          beats: upstreamUnits.map((u) => compactStage4UnitPayload(u)),
          ...(s1.sourceMode==='pasted_script' && s1.beats.some(b=>b.explicitTiming) ? {} : {scriptText: s1.editedScriptText ?? s1.fullScriptText}),
        }
      : null
  const requireNoSubtitles = Boolean(
    effectiveSkillForQc.qcRules?.requiredKeywords?.some((kw) => kw.toLowerCase().includes('no subtitles')),
  )
  const { systemPrompt: singleSystemPrompt, userPrompt } = buildStage4SingleStoryboardPrompts({
    skill: params.skill,
    maxShotDuration,
    videoModelKey: videoResolved.modelKey,
    videoCaps,
    aspectRatio: params.modelConfig.videoAspectRatio || params.item.inputPayload.aspectRatio || '9:16',
    visualStyle,
    stageParams,
    upstreamUnitCount,
    upstreamDurationSec,
    expectedShots,
    effectiveRequestedShotCount,
    assetContextJson: JSON.stringify({
      ...(s3?.styleBible ? { styleBible: s3.styleBible } : {}),
      assets: assetSummaryForPrompt,
    }),
    compactUpstreamJson: JSON.stringify(compactUpstreamForPrompt),
  })

  const maxTokens = Math.min(24000, Math.max(6000, 2000 + expectedShots * 850))

  return await generateStageLlmArtifactWithQc({
    stage: 'storyboard',
    skill: effectiveSkillForQc,
    systemPrompt: singleSystemPrompt,
    userPrompt,
    maxTokens,
    invoke: async (prompt, tokenBudget) => {
      const llmPriority = resolveStageLlmModelPriority({
        stageModelOverride: params.stageModelOverride,
        userSelectedTextModelKey: params.modelConfig.textModelKey,
        platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
          userId: params.actorId,
          actorId: params.actorId,
          workspaceOwnerId: params.workspaceOwnerId,
        }),
        skillLlmModelKey: params.skill.modelPreferences?.llmModelKey,
      })
      return await callWorkflowLlmJson({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        projectId: params.projectId,
        action: 'batch-workflow.storyboard',
        modelKey: llmPriority.requestedModelKey,
        explicitModel: llmPriority.explicitRequested,
        temperature: params.skill.modelPreferences?.temperature ?? Math.min(0.55, params.modelConfig.textCreativity ?? 0.4),
        systemPrompt: singleSystemPrompt,
        userPrompt: prompt,
        skill: params.skill,
        ...(tokenBudget !== undefined ? { maxTokens: tokenBudget } : {}),
      })
    },
    validateRaw: (json, meta) => {
      assertStrictWorkflowArtifact('storyboard', json, s3?.items.map((asset) => asset.id))
      if (boardMode === 'strict') {
        if (session) verifyPackageShots(json.shots, upstreamUnits, session.audit.events)
        else verifyStrictShots(json.shots, upstreamUnits)
      }
      if (expectedUnitIndices.length > 0 && Array.isArray(json.shots)) {
        assertStoryboardCoverage({
          shots: json.shots as Array<{ sceneIndex?: unknown; sceneEndIndex?: unknown; durationSec?: unknown }>,
          expectedUnitIndices,
          requireExplicitCoverage: !!session && s1?.sourceMode==='pasted_script' && !s2,
          truncated: meta?.truncated,
        })
      }
    },
    normalize: (json) => normalizeStage4Storyboard({
      raw: json,
      item: storyboardItem,
      modelConfig: params.modelConfig,
      videoModelKey: videoResolved.modelKey,
      videoCaps,
      maxShotDuration,
      requireNoSubtitles,
    }),
    validateNormalized: (artifact) => assertNormalizedWorkflowArtifact('storyboard', artifact, s3?.items.map((asset) => asset.id)),
    executionMeta: params.executionMeta,
  })
}

/**
 * Resolves a shot's S5 video submission references and prompt in full alignment
 * with Canvas strong-matching (`compileWorkflowVideoPrompt` in `toolbox-video-task-handler`):
 * 1. Shields spoken dialogue quotes (`“...”`, `{...}`, `「...」`, etc.) from asset binding;
 * 2. Reconciles explicit `@mentions` AND unambiguous bare S3 asset names in prompt appearance order;
 * 3. Preserves exact `mentionNames`, fallback titles, `aliases`, and `kind` (角色/场景/道具);
 * 4. Keeps character voice audio `mentionNames` distinct from character names so `@角色` never binds to audio;
 * 5. Strips dangling `@` markers on S3 assets whose reference image is missing or exceeds model caps;
 * 6. Forwards item-level `referenceMaterialIds` (image/video/audio) within model caps without evicting S3 assets;
 * 7. Appends `negativeConstraints` cleanly after `画面风格` when non-empty and not already present.
 */
export function prepareStage5ShotStrongMatchReferences<
  TMat extends { id: string; type: string; title?: string | null; metadata?: unknown; storageKey?: string | null; resultUrl?: string | null },
>(params: {
  rawPrompt: string
  shotReferencedAssetIds?: readonly string[]
  s3Items: readonly WorkflowAssetItem[]
  matById: ReadonlyMap<string, TMat>
  maxImages: number
  maxAudios: number
  maxVideos: number
  generateAudio: boolean
  itemReferenceMaterialIds?: readonly string[]
  visualStylePrompt?: string | null
  negativeConstraints?: string | null
}): {
  prompt: string
  effectiveReferencedAssetIds: string[]
  refImageEntries: Array<{
    material: TMat
    asset: WorkflowAssetItem
    kind: SeedancePromptAssetKind | undefined
    mentionNames: string[]
    fallbackName: string
    aliases: string[]
  }>
  refAudioEntries: Array<{
    material: TMat
    mentionNames: string[]
    fallbackName: string
  }>
  refVideoEntries: Array<{
    material: TMat
    mentionNames: string[]
    fallbackName: string
  }>
} {
  const s3ById = new Map(params.s3Items.map((a) => [a.id, a]))
  const materialSource = (m: TMat) => m.storageKey || m.resultUrl || ''

  const dialogueSanitized = stripAssetMentionsInDialogue(params.rawPrompt, params.s3Items)
  const basePrompt = !params.generateAudio
    ? dialogueSanitized.videoPrompt
        .replace(/（音色参考[：:][^）\n]*）/gu, '')
        .replace(/\(音色参考[：:][^)\n]*\)/gu, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    : dialogueSanitized.videoPrompt
  const stylePrompt = cleanText(params.visualStylePrompt)
  const styledPrompt =
    stylePrompt && !basePrompt.includes(stylePrompt.slice(0, 18))
      ? (basePrompt.includes('\n') ? `${basePrompt}\n画面风格：${stylePrompt}` : `${basePrompt}；画面风格：${stylePrompt}`)
      : basePrompt

  // 1. Explicit @mentions in prompt appearance order (highest priority)
  const mentionedAssets = reconcileShotAssetMentions(styledPrompt, params.s3Items)
  const dialogueOnlyIds = new Set(
    dialogueSanitized.strippedAssetIds.filter((id) => !mentionedAssets.referencedAssetIds.includes(id)),
  )

  // 2. Unambiguous bare S3 asset names outside spoken dialogue (aligned with Canvas pass-2 bare matcher)
  const bareOwnerByName = new Map<string, string | null>()
  for (const asset of params.s3Items) {
    if (!asset.materialId) continue
    const mat = params.matById.get(asset.materialId)
    if (!mat || mat.type !== 'image' || !materialSource(mat)) continue
    for (const candidate of [asset.name, ...(asset.aliases || [])]) {
      const normalized = cleanText(candidate).toLowerCase()
      if (!normalized) continue
      const prev = bareOwnerByName.get(normalized)
      bareOwnerByName.set(normalized, prev === undefined || prev === asset.id ? asset.id : null)
    }
  }
  const bareMatcher = createBarePromptNameMatcher(styledPrompt)
  const bareHits: Array<{ start: number; assetId: string }> = []
  for (const [name, assetId] of bareOwnerByName) {
    if (!assetId || dialogueOnlyIds.has(assetId)) continue
    for (const hit of bareMatcher(name)) {
      bareHits.push({ start: hit.start, assetId })
    }
  }
  bareHits.sort((a, b) => a.start - b.start)
  const bareMentionedIds = Array.from(new Set(bareHits.map((h) => h.assetId)))

  // 3. Final ordered asset IDs: explicit @mentions -> bare prose matches -> explicit shot chip bindings
  const effectiveReferencedAssetIds = Array.from(new Set([
    ...mentionedAssets.referencedAssetIds,
    ...bareMentionedIds,
    ...(params.shotReferencedAssetIds || []).filter((id) => s3ById.has(id) && !dialogueOnlyIds.has(id)),
  ]))

  const shotAssets = effectiveReferencedAssetIds
    .map((id) => s3ById.get(id))
    .filter((a): a is WorkflowAssetItem => Boolean(a))

  // Compute alias ownership within this shot so ambiguous aliases never hijack another asset
  const primaryNameSet = new Set(shotAssets.map((a) => cleanText(a.name).toLowerCase()).filter(Boolean))
  const aliasOwnerInShot = new Map<string, string | null>()
  for (const asset of shotAssets) {
    for (const rawAlias of asset.aliases || []) {
      const key = cleanText(rawAlias).toLowerCase()
      if (!key || primaryNameSet.has(key)) continue
      const prev = aliasOwnerInShot.get(key)
      aliasOwnerInShot.set(key, prev === undefined || prev === asset.id ? asset.id : null)
    }
  }

  const refImageEntries: Array<{
    material: TMat
    asset: WorkflowAssetItem
    kind: SeedancePromptAssetKind | undefined
    mentionNames: string[]
    fallbackName: string
    aliases: string[]
  }> = []
  const seenImageMatIds = new Set<string>()
  const refAudioEntries: Array<{
    material: TMat
    mentionNames: string[]
    fallbackName: string
  }> = []
  const seenAudioMatIds = new Set<string>()
  const refVideoEntries: Array<{
    material: TMat
    mentionNames: string[]
    fallbackName: string
  }> = []
  const seenVideoMatIds = new Set<string>()

  for (const asset of shotAssets) {
    if (asset.materialId && !seenImageMatIds.has(asset.materialId)) {
      const mat = params.matById.get(asset.materialId)
      if (mat && mat.type === 'image' && materialSource(mat) && refImageEntries.length < params.maxImages) {
        seenImageMatIds.add(mat.id)
        const uniqueAliases = (asset.aliases || []).filter((rawAlias) => {
          const key = cleanText(rawAlias).toLowerCase()
          return Boolean(key && aliasOwnerInShot.get(key) === asset.id)
        })
        const mentionNames = Array.from(new Set([
          cleanText(asset.name),
          ...uniqueAliases.map((a) => cleanText(a)),
        ].filter(Boolean)))
        const fallbackName = cleanText(mat.title) || cleanText(asset.name) || '参考图片'
        const aliases = Array.from(new Set([
          ...(asset.aliases || []),
          ...frameosAssetAliasesFromMetadata(mat.metadata),
        ].map((a) => cleanText(a)).filter((a) => a && a !== cleanText(asset.name))))
        refImageEntries.push({
          material: mat,
          asset,
          kind: asset.kind,
          mentionNames,
          fallbackName,
          aliases,
        })
      }
    }

    // Auto-attach character voiceMaterialId (or image metadata bound voice) when audio is enabled.
    // Keep audio `mentionNames` distinct from character asset.name so `@角色名` always binds to the
    // character image while `fallbackName = asset.name` declares `音频N是角色名的声音`.
    if (asset.kind === 'character' && params.generateAudio && params.maxAudios > 0) {
      const imageMat = asset.materialId ? params.matById.get(asset.materialId) : null
      const voiceId = asset.voiceMaterialId || (imageMat ? characterVoiceMaterialId(imageMat.metadata) : null)
      if (voiceId && !seenAudioMatIds.has(voiceId) && refAudioEntries.length < params.maxAudios) {
        const voiceMat = params.matById.get(voiceId)
        if (voiceMat && voiceMat.type === 'audio' && materialSource(voiceMat)) {
          seenAudioMatIds.add(voiceMat.id)
          const voiceTitle = cleanText(voiceMat.title)
          const distinctVoiceMentionNames =
            voiceTitle && voiceTitle.toLowerCase() !== cleanText(asset.name).toLowerCase()
              ? [voiceTitle]
              : []
          refAudioEntries.push({
            material: voiceMat,
            mentionNames: distinctVoiceMentionNames,
            fallbackName: cleanText(asset.name) || voiceTitle || '参考音频',
          })
        }
      }
    }
  }

  // Forward item-level uploaded/linked reference materials (image/video/audio) into remaining cap
  // slots AFTER prompt-referenced S3 characters/locations/props so S3 refs are never evicted.
  const s3ByMaterialId = new Map<string, WorkflowAssetItem>()
  for (const asset of params.s3Items) {
    if (asset.materialId && !s3ByMaterialId.has(asset.materialId)) {
      s3ByMaterialId.set(asset.materialId, asset)
    }
  }
  for (const refId of params.itemReferenceMaterialIds || []) {
    const mat = params.matById.get(refId)
    if (!mat || !materialSource(mat)) continue
    if (mat.type === 'image' && !seenImageMatIds.has(mat.id) && refImageEntries.length < params.maxImages) {
      seenImageMatIds.add(mat.id)
      const matchedS3 = s3ByMaterialId.get(mat.id)
      const metadataCategory = frameosAssetCategoryFromMetadata(mat.metadata)
      const resolvedKind: SeedancePromptAssetKind | undefined = matchedS3
        ? matchedS3.kind
        : (metadataCategory === 'character' || metadataCategory === 'location' || metadataCategory === 'prop'
            ? metadataCategory
            : undefined)
      const imageTitle = cleanText(mat.title)
      const fallbackName = imageTitle || cleanText(matchedS3?.name) || '参考图片'
      const mentionNames = Array.from(new Set([
        ...(matchedS3 ? [cleanText(matchedS3.name)] : []),
        ...(imageTitle ? [imageTitle] : []),
      ].filter(Boolean)))
      const aliases = Array.from(new Set([
        ...(matchedS3?.aliases || []),
        ...frameosAssetAliasesFromMetadata(mat.metadata),
      ].map((a) => cleanText(a)).filter((a) => a && !mentionNames.includes(a))))
      const placeholderAsset: WorkflowAssetItem = matchedS3 || {
        id: `ref_mat_${mat.id}`,
        kind: resolvedKind ?? 'prop',
        name: fallbackName,
        aliases,
        roleOrUsage: '条目参考图',
        description: fallbackName,
        imagePrompt: '',
        aspectRatio: '9:16',
        status: 'ready',
        materialId: mat.id,
        imageUrl: materialSource(mat),
        storageKey: mat.storageKey ?? null,
        versions: [],
        selectedVersionIndex: -1,
      }
      refImageEntries.push({
        material: mat,
        asset: placeholderAsset,
        kind: resolvedKind,
        mentionNames,
        fallbackName,
        aliases,
      })
    } else if (mat.type === 'video' && !seenVideoMatIds.has(mat.id) && refVideoEntries.length < params.maxVideos) {
      seenVideoMatIds.add(mat.id)
      const videoTitle = cleanText(mat.title)
      refVideoEntries.push({
        material: mat,
        mentionNames: videoTitle ? [videoTitle] : [],
        fallbackName: videoTitle || '参考视频',
      })
    } else if (mat.type === 'audio' && !seenAudioMatIds.has(mat.id) && refAudioEntries.length < params.maxAudios) {
      seenAudioMatIds.add(mat.id)
      const audioTitle = cleanText(mat.title)
      refAudioEntries.push({
        material: mat,
        mentionNames: audioTitle ? [audioTitle] : [],
        fallbackName: audioTitle || '参考音频',
      })
    }
  }

  // Strip leading `@` ONLY for unbound S3 assets (un-generated or over maxImages) so dangling
  // `@未出图资产` tokens never leak raw into upstream video prompts while bound assets stay `@资产名`.
  // Preserve positional `@Image1` / `@图片1` / `@图1` tokens within bound image range so
  // `compileWorkflowVideoPrompt` resolves them cleanly to the asset's name.
  const boundKnownNames = [
    ...refImageEntries.flatMap((e) => [...e.mentionNames, e.fallbackName]),
    ...refVideoEntries.flatMap((e) => [...e.mentionNames, e.fallbackName]),
    ...refAudioEntries.flatMap((e) => e.mentionNames),
  ].filter(Boolean)
  let cleanPrompt = styledPrompt
  if (cleanPrompt.includes('@')) {
    const dialogueRanges = findQuotedDialogueRanges(cleanPrompt)
    const boundMatches = scanPromptMentions(cleanPrompt, boundKnownNames)
    const unboundMatches = boundMatches.filter((m) => {
      if (m.name !== null || isInsideQuotedDialogue(dialogueRanges, m.start)) return false
      const posMatch = m.text.match(/^(?:Image|图片|图)\s*(\d+)$/iu)
      if (posMatch) {
        const idx = Number.parseInt(posMatch[1], 10)
        if (idx >= 1 && idx <= refImageEntries.length) return false
      }
      return true
    })
    if (unboundMatches.length > 0) {
      let out = ''
      let cursor = 0
      for (const m of unboundMatches) {
        out += cleanPrompt.slice(cursor, m.start) + cleanPrompt.slice(m.start + 1, m.end)
        cursor = m.end
      }
      out += cleanPrompt.slice(cursor)
      cleanPrompt = out
    }
  }

  const negativeText = cleanText(params.negativeConstraints)
  const hasNegativeAlready = !negativeText
    || cleanPrompt.includes(negativeText.slice(0, 18))
    || /(?:【负向约束】|【本分镜负面要求】)\s*[：:]/u.test(cleanPrompt)
  const promptWithNegative = !hasNegativeAlready
    ? (cleanPrompt ? `${cleanPrompt}\n【负向约束】：${negativeText}` : `【负向约束】：${negativeText}`)
    : cleanPrompt

  return {
    prompt: promptWithNegative,
    effectiveReferencedAssetIds,
    refImageEntries,
    refAudioEntries,
    refVideoEntries,
  }
}

export function buildStage5MentionReferences(params: {
  refImageEntries: ReadonlyArray<{
    kind?: SeedancePromptAssetKind
    mentionNames: readonly string[]
    fallbackName: string
    aliases: readonly string[]
  }>
  refVideoEntries?: ReadonlyArray<{
    mentionNames: readonly string[]
    fallbackName: string
  }>
  refAudioEntries?: ReadonlyArray<{
    mentionNames: readonly string[]
    fallbackName: string
  }>
}): SeedanceMentionReference[] {
  return [
    ...params.refImageEntries.map((entry, idx) => ({
      type: 'image' as const,
      index: idx + 1,
      names: [...entry.mentionNames],
      fallbackNames: [entry.fallbackName],
      aliases: [...entry.aliases],
      ...(entry.kind ? { kind: entry.kind } : {}),
    })),
    ...(params.refVideoEntries || []).map((entry, idx) => ({
      type: 'video' as const,
      index: idx + 1,
      names: [...entry.mentionNames],
      fallbackNames: [entry.fallbackName],
    })),
    ...(params.refAudioEntries || []).map((entry, idx) => ({
      type: 'audio' as const,
      index: idx + 1,
      names: [...entry.mentionNames],
      fallbackNames: [entry.fallbackName],
    })),
  ]
}

export function buildStage5ShotSubmissionPlan<
  TMat extends { id: string; type: string; title?: string | null; metadata?: unknown; storageKey?: string | null; resultUrl?: string | null },
>(params: {
  shot: StoryboardShotItem
  override?: VideoGenShotOverride
  s3Items: readonly WorkflowAssetItem[]
  matById: ReadonlyMap<string, TMat>
  videoCaps: VideoCapabilitiesSummary
  defaultInputMode: VideoInputMode
  generateAudio: boolean
  defaultDurationSeconds?: number
  itemReferenceMaterialIds?: readonly string[]
  visualStylePrompt?: string | null
  videoModelKey?: string | null
  referenceSyntax?: 'auto' | 'seedance' | 'wan' | null
  aspectRatio?: VideoAspectRatio
  resolution?: string | null
  promptExtend?: boolean
}) {
  const prepared = prepareStage5ShotStrongMatchReferences({
    rawPrompt: cleanText(params.override?.prompt, params.shot.videoPrompt),
    shotReferencedAssetIds: params.shot.referencedAssetIds,
    s3Items: params.s3Items,
    matById: params.matById,
    maxImages: params.videoCaps.maxImages,
    maxAudios: params.videoCaps.maxAudios,
    maxVideos: params.videoCaps.maxVideos,
    generateAudio: params.generateAudio,
    itemReferenceMaterialIds: params.itemReferenceMaterialIds,
    visualStylePrompt: params.visualStylePrompt,
    negativeConstraints: params.shot.negativeConstraints,
  })
  const effectiveInputMode = resolveShotVideoInputMode({
    requested: params.override?.inputMode || params.shot.inputMode || params.defaultInputMode,
    supportsFirstLastFrame: params.videoCaps.supportsFirstLastFrame,
    supportsFirstFrame: params.videoCaps.supportsFirstFrame,
    imageCount: prepared.refImageEntries.length,
    videoCount: prepared.refVideoEntries.length,
    audioCount: prepared.refAudioEntries.length,
  })
  // First/last frame & single-image I2V must not attach videos or audios
  const finalAudioEntries = effectiveInputMode === 'text' ? prepared.refAudioEntries : []
  const finalVideoEntries = effectiveInputMode === 'text' ? prepared.refVideoEntries : []
  const mentionReferences = buildStage5MentionReferences({
    refImageEntries: prepared.refImageEntries,
    refVideoEntries: finalVideoEntries,
    refAudioEntries: finalAudioEntries,
  })
  const referenceSyntax = resolveVideoReferenceSyntax(params.videoModelKey, params.referenceSyntax)
  const compiled = compileWorkflowVideoPrompt(prepared.prompt, mentionReferences, {
    mediaReferences: effectiveInputMode === 'text',
    referenceSyntax,
  })
  const shotDuration = pickClosestAllowedDuration(
    params.override?.durationSeconds
      || params.shot.durationSec
      || params.defaultDurationSeconds
      || 5,
    params.videoCaps.durationRange.allowed,
  )
  const shotGenerateAudio = params.videoCaps.supportsGenerateAudio
    ? (typeof params.override?.generateAudio === 'boolean'
        ? params.override.generateAudio
        : (params.generateAudio || finalAudioEntries.length > 0))
    : false
  const isBopbopSeedance = isBopbopSeedanceVideoModelKey(params.videoModelKey)
  const baseResolution =
    cleanText(params.resolution)
    || params.videoCaps.resolutionOptions.find((r) => r.toLowerCase() === '480p')
    || params.videoCaps.resolutionOptions[0]
    || '480p'
  const shotResolution =
    isBopbopSeedance
    && finalVideoEntries.length > 0
    && (baseResolution.toLowerCase() === '1080p' || baseResolution.toLowerCase() === '4k')
      ? (params.videoCaps.resolutionOptions.find((r) => r.toLowerCase() === '720p')
          || params.videoCaps.resolutionOptions.find((r) => r.toLowerCase() === '480p')
          || '720p')
      : baseResolution
  return {
    prepared,
    effectiveInputMode,
    finalAudioEntries,
    finalVideoEntries,
    mentionReferences,
    compiledPrompt: checkedPrompt(!compiled.prompt.trim() || compiled.prompt.includes(cleanVideoRule)
      ? compiled.prompt
      : `${compiled.prompt}\n${cleanVideoRule}`),
    unresolvedMentions: compiled.unresolved,
    shotDuration,
    shotGenerateAudio,
    referenceSyntax,
    promptExtend: params.promptExtend,
    aspectRatio: params.aspectRatio,
    shotResolution,
  }
}

async function loadStage5ReferenceMaterials(params: {
  workspaceOwnerId: string
  s3Items: readonly WorkflowAssetItem[]
  itemReferenceMaterialIds?: readonly string[]
}) {
  const wantedMaterialIds = new Set<string>()
  for (const asset of params.s3Items) {
    if (asset.materialId) wantedMaterialIds.add(asset.materialId)
    if (asset.voiceMaterialId) wantedMaterialIds.add(asset.voiceMaterialId)
  }
  for (const refId of params.itemReferenceMaterialIds || []) {
    if (refId) wantedMaterialIds.add(refId)
  }
  if (wantedMaterialIds.size === 0) {
    return new Map<string, Awaited<ReturnType<typeof prisma.frameosMaterial.findMany>>[number]>()
  }

  const workspaceUsers = await prisma.user.findMany({
    where: workspaceUserWhere(params.workspaceOwnerId),
    select: { id: true },
  })
  const workspaceUserIds = workspaceUsers.map((u) => u.id)

  const initialMaterials = await prisma.frameosMaterial.findMany({
    where: {
      id: { in: Array.from(wantedMaterialIds) },
      userId: { in: workspaceUserIds },
      type: { in: ['image', 'video', 'audio'] },
      status: 'ready',
      deletedAt: null,
    },
  })

  // Also load any character voice materials linked on FrameosMaterial.metadata (not just asset.voiceMaterialId)
  const metadataVoiceIds = Array.from(new Set(
    initialMaterials
      .filter((m) => m.type === 'image')
      .map((m) => characterVoiceMaterialId(m.metadata))
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && !wantedMaterialIds.has(id)),
  ))
  const extraVoiceMaterials = metadataVoiceIds.length > 0
    ? await prisma.frameosMaterial.findMany({
        where: {
          id: { in: metadataVoiceIds },
          userId: { in: workspaceUserIds },
          type: 'audio',
          status: 'ready',
          deletedAt: null,
        },
      })
    : []

  const allResolvedMaterials = await ensureFrameosReferenceMediaDurations([
    ...initialMaterials,
    ...extraVoiceMaterials,
  ])
  return new Map(allResolvedMaterials.map((m) => [m.id, m]))
}

type Stage5ModelSettings = {
  videoResolved: Awaited<ReturnType<typeof resolveValidatedModelForStage>>
  effectiveRuntimeVideoKey: string
  videoCaps: ReturnType<typeof resolveVideoCapabilitiesSummary>
  aspectRatio: VideoAspectRatio
  resolution: string
  generateAudio: boolean
  defaultInputMode: VideoInputMode
  resolvedVideoModelKey: string
  resolvedReferenceSyntax: ReturnType<typeof resolveVideoReferenceSyntax>
  requestedPromptExtend: boolean | undefined
  defaultDurationSeconds: number
}

type ResolvedStage5VideoContext = Stage5ModelSettings & {
  visualStyle: ReturnType<typeof resolveEffectiveWorkflowVisualStyle>
  rawAspectRatio: VideoAspectRatio
  fallbackAspectRatio: VideoAspectRatio
  preferredRes: string
  requestedGenerateAudio: boolean
  rawDurationSeconds: number
  explicitReferenceSyntax: VideoGenStageParams['referenceSyntax']
  promptExtendSources: Array<Partial<VideoGenStageParams> | undefined>
}

type VideoArtifactHeaderSnapshot = Pick<
  VideoGenArtifact,
  'modelKey' | 'aspectRatio' | 'resolution' | 'generateAudio' | 'inputMode'
>

function deriveStage5ModelSettings(params: {
  videoResolved: Awaited<ReturnType<typeof resolveValidatedModelForStage>>
  effectiveRuntimeVideoKey: string
  rawAspectRatio: VideoAspectRatio
  fallbackAspectRatio: VideoAspectRatio
  preferredRes: string
  requestedGenerateAudio: boolean
  defaultInputMode: VideoInputMode
  rawDurationSeconds: number
  explicitReferenceSyntax: VideoGenStageParams['referenceSyntax']
  promptExtendSources: Array<Partial<VideoGenStageParams> | undefined>
}): Stage5ModelSettings {
  const videoCaps = resolveVideoCapabilitiesSummary(params.effectiveRuntimeVideoKey)
  let aspectRatio: VideoAspectRatio =
    !videoCaps.supportsAdaptiveAspectRatio && params.rawAspectRatio === 'adaptive'
      ? params.fallbackAspectRatio
      : params.rawAspectRatio
  if (videoCaps.aspectRatioOptions.length > 0 && !videoCaps.aspectRatioOptions.includes(aspectRatio)) {
    aspectRatio = videoCaps.aspectRatioOptions.includes(params.fallbackAspectRatio)
      ? params.fallbackAspectRatio
      : videoCaps.aspectRatioOptions.includes('9:16')
        ? '9:16'
        : normalizeVideoAspectRatio(videoCaps.aspectRatioOptions[0], params.fallbackAspectRatio)
  }
  const resolution =
    videoCaps.resolutionOptions.find((r) => r.toLowerCase() === params.preferredRes.toLowerCase())
    || videoCaps.resolutionOptions.find((r) => r.toLowerCase() === '480p')
    || videoCaps.resolutionOptions[0]
    || '480p'
  const generateAudio = videoCaps.supportsGenerateAudio ? params.requestedGenerateAudio : false
  const resolvedVideoModelKey = params.effectiveRuntimeVideoKey || params.videoResolved.actualModelKey || params.videoResolved.modelKey
  const resolvedReferenceSyntax = resolveVideoReferenceSyntax(
    resolvedVideoModelKey,
    params.explicitReferenceSyntax,
  )
  const requestedPromptExtend = resolveWanPromptExtend({
    modelKey: resolvedVideoModelKey,
    sources: params.promptExtendSources,
  })
  return {
    videoResolved: params.videoResolved,
    effectiveRuntimeVideoKey: params.effectiveRuntimeVideoKey,
    videoCaps,
    aspectRatio,
    resolution,
    generateAudio,
    defaultInputMode: params.defaultInputMode,
    resolvedVideoModelKey,
    resolvedReferenceSyntax,
    requestedPromptExtend,
    defaultDurationSeconds: params.rawDurationSeconds,
  }
}

function shouldUpdateVideoGenArtifactHeader(params: {
  existingVideo?: VideoGenArtifact | null
  targetModelKey: string
  regenerateAll?: boolean
  targetShotIds?: readonly string[]
  totalShotCount: number
}): boolean {
  const existing = params.existingVideo
  if (!existing) return true
  const hasReadyTake = existing.shots.some((s) => s.takes.some((t) => t.status === 'ready'))
  if (!hasReadyTake) return true
  if (params.regenerateAll === true) return true
  const uniqueTargets = new Set((params.targetShotIds || []).filter(Boolean))
  if (uniqueTargets.size === 0 || (params.totalShotCount > 0 && uniqueTargets.size >= params.totalShotCount)) {
    return true
  }
  if (cleanText(existing.modelKey) !== cleanText(params.targetModelKey)) {
    return true
  }
  return false
}

function collectStage5ReferencedMaterialIds(
  s3Items: readonly WorkflowAssetItem[],
  itemReferenceMaterialIds?: readonly string[],
): string[] {
  const materialIds = new Set<string>()
  for (const itemAsset of s3Items) {
    if (itemAsset.materialId) materialIds.add(itemAsset.materialId)
    if (itemAsset.voiceMaterialId) materialIds.add(itemAsset.voiceMaterialId)
  }
  for (const refId of itemReferenceMaterialIds || []) {
    if (refId) materialIds.add(refId)
  }
  return Array.from(materialIds)
}

async function resolveStage5VideoExecutionContext(params: {
  workspaceOwnerId: string
  actorId: string
  item: BatchItemDTO
  stageConfig?: WorkflowTemplateStageConfig
  modelConfig: WorkflowModelConfig
  stageParams: VideoGenStageParams
  stageParamsOverride?: VideoGenStageParams | null
  s4: StoryboardArtifact
}): Promise<ResolvedStage5VideoContext> {
  const explicitOverride = params.stageParamsOverride || {}
  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }
  const videoPriority = resolveStageVideoModelPriority({
    overrideModelKey: explicitOverride.videoModelKey,
    stageModelKey: params.stageConfig?.modelKey,
    userSelectedVideoModelKey: params.modelConfig.videoModelKey,
    platformDefaultVideoModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'video', viewer),
  })
  const videoResolved = await resolveValidatedModelForStage({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    requestedModelKey: videoPriority.requestedModelKey,
    explicitRequested: videoPriority.explicitRequested,
    type: 'video',
  })
  const effectiveRuntimeVideoKey = resolveEffectiveRuntimeVideoModelKey(videoResolved, viewer)

  // Explicit per-call override > user's live modelConfig > template stageParams > clean defaults
  const rawAspectRatio = normalizeVideoAspectRatio(
    explicitOverride.aspectRatio
      || params.modelConfig.videoAspectRatio
      || params.stageParams.aspectRatio
      || params.s4.aspectRatio
      || params.item.inputPayload.aspectRatio,
    '9:16',
  )
  const fallbackAspectRatio: VideoAspectRatio =
    params.s4.aspectRatio && params.s4.aspectRatio !== 'adaptive'
      ? params.s4.aspectRatio
      : params.item.inputPayload.aspectRatio && params.item.inputPayload.aspectRatio !== 'adaptive'
        ? params.item.inputPayload.aspectRatio
        : '9:16'
  const preferredRes = cleanText(explicitOverride.resolution)
    || cleanText(params.modelConfig.videoResolution)
    || cleanText(params.stageParams.resolution)
    || '480p'
  const stageVideoModelOverridden = Boolean(
    cleanText(explicitOverride.videoModelKey)
    && cleanText(explicitOverride.videoModelKey) !== cleanText(params.modelConfig.videoModelKey),
  )
  const requestedGenerateAudio = typeof explicitOverride.generateAudio === 'boolean'
    ? explicitOverride.generateAudio
    : stageVideoModelOverridden
      ? true
      : typeof params.modelConfig.videoGenerateAudio === 'boolean'
        ? params.modelConfig.videoGenerateAudio
        : typeof params.stageParams.generateAudio === 'boolean'
          ? params.stageParams.generateAudio
          : true
  const defaultInputMode = normalizeVideoInputMode(
    explicitOverride.inputMode || params.modelConfig.videoInputMode || params.stageParams.inputMode,
    'text',
  )
  const visualStyle = resolveEffectiveWorkflowVisualStyle(params.modelConfig)
  const explicitReferenceSyntax = explicitOverride.referenceSyntax || params.stageParams.referenceSyntax
  const promptExtendSources = [explicitOverride, params.stageParams]
  const rawDurationSeconds =
    explicitOverride.durationSeconds
    || params.modelConfig.videoDurationSeconds
    || params.stageParams.durationSeconds
    || 5
  const settings = deriveStage5ModelSettings({
    videoResolved,
    effectiveRuntimeVideoKey,
    rawAspectRatio,
    fallbackAspectRatio,
    preferredRes,
    requestedGenerateAudio,
    defaultInputMode,
    rawDurationSeconds,
    explicitReferenceSyntax,
    promptExtendSources,
  })

  return {
    ...settings,
    visualStyle,
    rawAspectRatio,
    fallbackAspectRatio,
    preferredRes,
    requestedGenerateAudio,
    rawDurationSeconds,
    explicitReferenceSyntax,
    promptExtendSources,
  }
}

async function resolveStage5PerShotVideoContexts(params: {
  workspaceOwnerId: string
  actorId: string
  shotOverrides?: Record<string, VideoGenShotOverride>
  targetShotIds?: readonly string[]
  baseCtx: ResolvedStage5VideoContext
}): Promise<Map<string, Stage5ModelSettings>> {
  const result = new Map<string, Stage5ModelSettings>()
  if (!params.shotOverrides) return result
  const targetSet = params.targetShotIds && params.targetShotIds.length > 0
    ? new Set(params.targetShotIds)
    : null
  const viewer: ModelViewerContext = {
    userId: params.actorId,
    actorId: params.actorId,
    workspaceOwnerId: params.workspaceOwnerId,
  }
  const resolvedModels = new Map<string, {
    videoResolved: Awaited<ReturnType<typeof resolveValidatedModelForStage>>
    effectiveRuntimeVideoKey: string
  }>()
  const settingsCache = new Map<string, Stage5ModelSettings>()

  for (const [shotId, override] of Object.entries(params.shotOverrides)) {
    if (targetSet && !targetSet.has(shotId)) continue
    const requestedModelKey = cleanText(override?.videoModelKey)
    const isModelOverride = Boolean(
      requestedModelKey && requestedModelKey !== params.baseCtx.videoResolved.modelKey,
    )
    const shotRequestedGenerateAudio = typeof override?.generateAudio === 'boolean'
      ? override.generateAudio
      : isModelOverride
        ? true
        : params.baseCtx.requestedGenerateAudio

    if (!isModelOverride) {
      if (typeof override?.generateAudio === 'boolean') {
        result.set(shotId, {
          ...params.baseCtx,
          generateAudio: params.baseCtx.videoCaps.supportsGenerateAudio ? override.generateAudio : false,
        })
      }
      continue
    }

    const cacheKey = `${requestedModelKey}::${shotRequestedGenerateAudio ? '1' : '0'}`
    let cached = settingsCache.get(cacheKey)
    if (!cached) {
      let modelMeta = resolvedModels.get(requestedModelKey)
      if (!modelMeta) {
        const shotVideoResolved = await resolveValidatedModelForStage({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          requestedModelKey,
          explicitRequested: true,
          type: 'video',
        })
        const effectiveRuntimeVideoKey = resolveEffectiveRuntimeVideoModelKey(shotVideoResolved, viewer)
        modelMeta = { videoResolved: shotVideoResolved, effectiveRuntimeVideoKey }
        resolvedModels.set(requestedModelKey, modelMeta)
      }
      cached = deriveStage5ModelSettings({
        videoResolved: modelMeta.videoResolved,
        effectiveRuntimeVideoKey: modelMeta.effectiveRuntimeVideoKey,
        rawAspectRatio: params.baseCtx.rawAspectRatio,
        fallbackAspectRatio: params.baseCtx.fallbackAspectRatio,
        preferredRes: params.baseCtx.preferredRes,
        requestedGenerateAudio: shotRequestedGenerateAudio,
        defaultInputMode: params.baseCtx.defaultInputMode,
        rawDurationSeconds: params.baseCtx.rawDurationSeconds,
        explicitReferenceSyntax: params.baseCtx.explicitReferenceSyntax,
        promptExtendSources: params.baseCtx.promptExtendSources,
      })
      settingsCache.set(cacheKey, cached)
    }
    result.set(shotId, cached)
  }

  return result
}

async function executeStage5VideoGenCore(params: {
  workspaceOwnerId: string
  actorId: string
  projectId: string
  item: BatchItemDTO
  stageConfig?: WorkflowTemplateStageConfig
  modelConfig: WorkflowModelConfig
  stageParams: VideoGenStageParams
  stageParamsOverride?: VideoGenStageParams | null
  shotOverrides?: Record<string, VideoGenShotOverride>
  regenerateAll?: boolean
  shotIds?: string[]
  forceRerun?: boolean
  locale: 'zh' | 'en'
  claimedTakeIndexByShotId?: ReadonlyMap<string, number>
  preResolvedContext?: ResolvedStage5VideoContext
  preResolvedShotContexts?: ReadonlyMap<string, Stage5ModelSettings>
  preloadedMatById?: Awaited<ReturnType<typeof loadStage5ReferenceMaterials>>
}): Promise<{
  output: VideoGenArtifact
  taskIds: string[]
  asyncPending: boolean
  newlySubmitted: number
  newlyFailed: number
}> {
  const s4 = params.item.stageOutputs.storyboard
  if (!s4 || !Array.isArray(s4.shots) || s4.shots.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请先完成 S4 处理分镜，再执行 S5 批量生视频。' })
  }

  const previousVideo = params.item.stageOutputs.video_gen
  const hasReady = Boolean(previousVideo?.shots.some((shot) => shot.takes.some((take) => take.status === 'ready')))
  if (hasReady && (params.forceRerun || params.regenerateAll) && params.regenerateAll !== true && !(params.shotIds && params.shotIds.length > 0)) {
    throw new ApiError('INVALID_PARAMS', { message: '已有视频的全量重抽会消耗视频额度，请显式设置 regenerateAll: true，或使用 shotIds 仅重抽指定镜头。' })
  }
  if (params.shotIds && params.shotIds.length > 0) {
    const shotIdSet = new Set(s4.shots.map((shot) => shot.shotId))
    const unknown = params.shotIds.find((shotId) => !shotIdSet.has(shotId))
    if (unknown) throw new ApiError('NOT_FOUND', { message: `未找到指定镜头：${unknown}` })
  }
  if (params.shotOverrides) {
    const unknown = Object.keys(params.shotOverrides).find((shotId) => !(params.shotIds || []).includes(shotId))
    if (unknown) throw new ApiError('INVALID_PARAMS', { message: `shotOverrides 的镜头必须同时列入 shotIds：${unknown}` })
  }

  const videoCtx = params.preResolvedContext ?? await resolveStage5VideoExecutionContext({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    item: params.item,
    stageConfig: params.stageConfig,
    modelConfig: params.modelConfig,
    stageParams: params.stageParams,
    stageParamsOverride: params.stageParamsOverride,
    s4,
  })
  const perShotVideoCtxByShotId = params.preResolvedShotContexts ?? await resolveStage5PerShotVideoContexts({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    shotOverrides: params.shotOverrides,
    targetShotIds: params.shotIds,
    baseCtx: videoCtx,
  })
  const {
    videoResolved,
    aspectRatio,
    resolution,
    generateAudio,
    defaultInputMode,
    visualStyle,
  } = videoCtx

  // Gather all referenced S3 asset materialIds AND character voiceMaterialIds + any item-level referenceMaterialIds
  const s3Items = params.item.stageOutputs.asset_extraction?.items || []
  const neededMaterialIds = collectStage5ReferencedMaterialIds(s3Items, params.item.inputPayload.referenceMaterialIds)
  const hasCompletePreloadedMats = Boolean(
    params.preloadedMatById
    && neededMaterialIds.every((id) => params.preloadedMatById!.has(id)),
  )
  const matById = hasCompletePreloadedMats
    ? params.preloadedMatById!
    : await loadStage5ReferenceMaterials({
        workspaceOwnerId: params.workspaceOwnerId,
        s3Items,
        itemReferenceMaterialIds: params.item.inputPayload.referenceMaterialIds,
      })
  const materialSource = (m: { storageKey?: string | null; resultUrl?: string | null }) => m.storageKey || m.resultUrl || ''

  const existingS5 = params.item.stageOutputs.video_gen
  const existingByShotId = new Map<string, VideoGenShotEntry>(
    (existingS5?.shots || []).map((entry) => [entry.shotId, entry]),
  )
  const targetShotSet = params.shotIds && params.shotIds.length > 0 ? new Set(params.shotIds) : null
  const claimedMap = params.claimedTakeIndexByShotId
  const shotsToProcess = claimedMap && targetShotSet
    ? s4.shots.filter((shot) => targetShotSet.has(shot.shotId))
    : s4.shots

  const taskIds: string[] = []
  let newlySubmitted = 0
  let newlyFailed = 0

  const submissionResults = await mapWithConcurrency(shotsToProcess, async (shot) => {
    const override = params.shotOverrides?.[shot.shotId]
    const shotCtx = perShotVideoCtxByShotId.get(shot.shotId) ?? videoCtx
    const plan = buildStage5ShotSubmissionPlan({
      shot,
      override,
      s3Items,
      matById,
      videoCaps: shotCtx.videoCaps,
      defaultInputMode: shotCtx.defaultInputMode,
      generateAudio: shotCtx.generateAudio,
      defaultDurationSeconds: shotCtx.defaultDurationSeconds,
      itemReferenceMaterialIds: params.item.inputPayload.referenceMaterialIds,
      visualStylePrompt: visualStyle.prompt,
      videoModelKey: shotCtx.effectiveRuntimeVideoKey,
      referenceSyntax: shotCtx.resolvedReferenceSyntax,
      aspectRatio: shotCtx.aspectRatio,
      resolution: shotCtx.resolution,
      promptExtend: shotCtx.requestedPromptExtend,
    })
    const { prepared, effectiveInputMode, finalAudioEntries, finalVideoEntries, shotDuration, shotGenerateAudio, shotResolution } = plan
    const effectiveShot = {
      ...shot,
      videoPrompt: prepared.prompt,
      inputMode: override?.inputMode || shot.inputMode,
      durationSec: shotDuration,
    }
    const existingEntry = existingByShotId.get(shot.shotId)
    const claimedTakeIndex = claimedMap?.get(shot.shotId)
    const existingTakes = (existingEntry?.takes ? [...existingEntry.takes] : []).filter(
      (take) => claimedTakeIndex === undefined || take.takeIndex !== claimedTakeIndex,
    )
    const hasExplicitTarget = Boolean(targetShotSet?.has(shot.shotId))
    const hasActiveTake = existingTakes.some((take) => take.taskId && (take.status === 'queued' || take.status === 'processing'))
    const hasReadyOrActiveTake = existingTakes.some(
      (t) => t.status === 'ready' || t.status === 'queued' || t.status === 'processing',
    )
    const effectiveReferencedAssetIds = prepared.effectiveReferencedAssetIds

    if (hasActiveTake && !hasExplicitTarget) {
      return { submitted: false, entry: existingEntry!, taskIds: existingTakes.filter((take) => take.taskId && (take.status === 'queued' || take.status === 'processing')).map((take) => take.taskId!) }
    }

    // Decide whether to submit a new take for this shot:
    // - If shotIds[] was specified: ONLY submit for shots inside shotIds[] (appends new take to takes[]!)
    // - Else if forceRerun: submit a new take for every shot (appending to takes[])
    // - Else: submit only for shots with no ready/queued/processing take
    const shouldSubmit = targetShotSet
      ? targetShotSet.has(shot.shotId)
      : (params.forceRerun === true || !hasReadyOrActiveTake)

    if (!shouldSubmit) {
      return { submitted: false, entry: existingEntry || {
        shotId: shot.shotId,
        shotIndex: shot.shotIndex,
        title: shot.title,
        durationSec: shot.durationSec,
        prompt: effectiveShot.videoPrompt,
        referencedAssetIds: effectiveReferencedAssetIds,
        takes: existingTakes,
        selectedTakeIndex: existingTakes.length > 0 ? existingTakes.length - 1 : -1,
      }, taskIds: existingTakes.filter((take) => take.taskId && (take.status === 'queued' || take.status === 'processing')).map((take) => take.taskId!) }
    }

    const { refImageEntries } = prepared
    const orderedRefs = [
      ...refImageEntries.map((e) => e.material),
      ...finalVideoEntries.map((e) => e.material),
      ...finalAudioEntries.map((e) => e.material),
    ]

    const referenceImageRoles = refImageEntries.map((_, idx) =>
      effectiveInputMode === 'firstlastframe'
        ? (idx === 0 ? 'FIRST_FRAME' : 'LAST_FRAME')
        : 'REF',
    )
    const referenceMaterialsPayload = [
      ...refImageEntries.map((e, idx) => ({
        materialId: e.material.id,
        role: referenceImageRoles[idx],
      })),
      ...finalVideoEntries.map((e) => ({ materialId: e.material.id, role: 'REF' })),
      ...finalAudioEntries.map((e) => ({ materialId: e.material.id, role: 'REF' })),
    ]

    const referenceSummary: CanvasReferenceMediaSummary[] = orderedRefs.map((m, idx) => ({
      id: m.id,
      title: m.title?.trim() || '参考素材',
      type: m.type as 'image' | 'video' | 'audio',
      role: (referenceMaterialsPayload[idx]?.role || 'REF') as 'REF' | 'FIRST_FRAME' | 'LAST_FRAME',
      ...(m.type === 'video' || m.type === 'audio'
        ? { durationSeconds: readMediaDurationSeconds(m.metadata) }
        : {}),
    }))

    const inputVideoSeconds = finalVideoEntries.reduce(
      (sum, entry) => sum + (readMediaDurationSeconds(entry.material.metadata) || 0),
      0,
    )

    const nextTakeIndex = claimedTakeIndex ?? (existingTakes.reduce((max, t) => Math.max(max, t.takeIndex), 0) + 1)
    const assetTitle = `${params.item.title} · 镜${shot.shotIndex} · Take ${nextTakeIndex}`.slice(0, 180)
    const nowIso = new Date().toISOString()

    const isBopbopVideo = isBopbopModelKey(shotCtx.effectiveRuntimeVideoKey)

    const options = {
      ...(!(isBopbopVideo && shotCtx.aspectRatio === 'adaptive') ? { aspectRatio: shotCtx.aspectRatio } : {}),
      resolution: shotResolution,
      duration: shotDuration,
      ...(!isBopbopVideo ? { generateAudio: shotGenerateAudio } : {}),
      ...(typeof shotCtx.requestedPromptExtend === 'boolean' ? { promptExtend: shotCtx.requestedPromptExtend } : {}),
      referenceSyntax: plan.referenceSyntax,
    }

    const toolboxAsset = await prisma.frameosToolboxAsset.create({
      data: {
        userId: params.workspaceOwnerId,
        projectId: params.projectId,
        type: 'video',
        source: 'batch_workflow',
        bizType: 'video_generation',
        modelId: shotCtx.videoResolved.actualModelKey,
        status: 'pending',
        params: toJsonInput({
          ...options,
          title: assetTitle,
          prompt: plan.compiledPrompt,
          modelKey: shotCtx.videoResolved.modelKey,
          inputMode: effectiveInputMode,
          referenceMaterialIds: orderedRefs.map((m) => m.id),
          referenceMaterials: referenceMaterialsPayload,
          referenceSummary,
          batchRunId: params.item.batchRunId,
          batchItemId: params.item.id,
          shotId: shot.shotId,
          shotIndex: shot.shotIndex,
          itemTitle: params.item.title,
          takeIndex: nextTakeIndex,
        }),
      },
    })

    try {
      const submitted = await submitTaskForWorkflowActor({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        submitParams: {
          locale: params.locale,
          projectId: params.projectId,
          type: TASK_TYPE.TOOLBOX_VIDEO,
          targetType: 'FrameosToolboxAsset',
          targetId: toolboxAsset.id,
          payload: {
            ...options,
            generationOptions: {
              ...options,
              generationMode: effectiveInputMode === 'firstlastframe' ? 'firstlastframe' : 'normal',
            },
            title: assetTitle,
            personalOwnerId: params.actorId,
            billingOrigin: 'batch-workflow',
            workflowSource: 'batch_workflow',
            batchRunId: params.item.batchRunId,
            batchItemId: params.item.id,
            prompt: plan.compiledPrompt,
            inputMode: effectiveInputMode,
            referenceImages: refImageEntries.map((e) => materialSource(e.material)),
            referenceVideos: finalVideoEntries.map((e) => materialSource(e.material)),
            ...(finalVideoEntries.length > 0 ? { inputVideoSeconds } : {}),
            referenceAudios: finalAudioEntries.map((e) => materialSource(e.material)),
            referenceNames: orderedRefs.map((m) => m.title?.trim() || '参考素材'),
            referenceImageNames: refImageEntries.map((e) => e.fallbackName),
            referenceVideoNames: finalVideoEntries.map((e) => e.fallbackName),
            referenceAudioNames: finalAudioEntries.map((e) => e.fallbackName),
            referenceImageMentionNames: refImageEntries.map((e) => e.mentionNames),
            referenceImageKinds: refImageEntries.map((e) => e.kind ?? 'other'),
            ...(refImageEntries.some((e) => e.aliases.length > 0)
              ? { referenceImageAliases: refImageEntries.map((e) => e.aliases) }
              : {}),
            referenceVideoMentionNames: finalVideoEntries.map((e) => e.mentionNames),
            referenceAudioMentionNames: finalAudioEntries.map((e) => e.mentionNames),
            referenceImageRoles,
            referenceMaterialIds: orderedRefs.map((m) => m.id),
            referenceMaterials: referenceMaterialsPayload,
            referenceSummary,
            videoModel: shotCtx.videoResolved.modelKey,
            modelId: shotCtx.videoResolved.modelKey,
            count: 1,
          },
          dedupeKey: `${TASK_TYPE.TOOLBOX_VIDEO}:${toolboxAsset.id}`,
        },
      })

      const newTake: VideoShotTake = {
        sourceVersion: shotVersion(shot,s3Items),
        takeIndex: nextTakeIndex,
        taskId: submitted.taskId,
        assetId: toolboxAsset.id,
        materialId: null,
        videoUrl: null,
        storageKey: null,
        posterUrl: null,
        prompt: plan.compiledPrompt,
        modelKey: shotCtx.videoResolved.modelKey,
        inputMode: effectiveInputMode,
        aspectRatio: shotCtx.aspectRatio,
        resolution: shotResolution,
        durationSec: shotDuration,
        generateAudio: shotGenerateAudio,
        // Keep status 'queued' until videoUrl/materialId are hydrated by syncBatchItemTaskStatuses
        status: 'queued',
        errorMessage: null,
        submittedAt: nowIso,
        completedAt: null,
      }
      const nextTakes = [...existingTakes, newTake]
      return { submitted: true, taskId: submitted.taskId, entry: {
        shotId: shot.shotId,
        shotIndex: shot.shotIndex,
        title: shot.title,
        durationSec: shotDuration,
        prompt: effectiveShot.videoPrompt,
        referencedAssetIds: effectiveReferencedAssetIds,
        takes: nextTakes,
        selectedTakeIndex: nextTakes.length - 1,
      } }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await prisma.frameosToolboxAsset.updateMany({
        where: { id: toolboxAsset.id, status: { not: 'ready' } },
        data: { status: 'failed', errorMessage: message },
      }).catch(() => undefined)

      const failedTake: VideoShotTake = {
        takeIndex: nextTakeIndex,
        taskId: null,
        assetId: toolboxAsset.id,
        materialId: null,
        videoUrl: null,
        storageKey: null,
        posterUrl: null,
        prompt: plan.compiledPrompt,
        modelKey: shotCtx.videoResolved.modelKey,
        inputMode: effectiveInputMode,
        aspectRatio: shotCtx.aspectRatio,
        resolution: shotResolution,
        durationSec: shotDuration,
        generateAudio: shotGenerateAudio,
        status: 'failed',
        errorMessage: message,
        submittedAt: nowIso,
        completedAt: null,
      }
      const nextTakes = [...existingTakes, failedTake]
      return { submitted: false, error: message, entry: {
        shotId: shot.shotId,
        shotIndex: shot.shotIndex,
        title: shot.title,
        durationSec: shotDuration,
        prompt: effectiveShot.videoPrompt,
        referencedAssetIds: effectiveReferencedAssetIds,
        takes: nextTakes,
        selectedTakeIndex: existingEntry && existingEntry.selectedTakeIndex >= 0
          ? existingEntry.selectedTakeIndex
          : nextTakes.length - 1,
      } }
    }
  })
  const nextShots = submissionResults.map((result) => result.entry)
  const seenTaskIds = new Set<string>()
  for (const result of submissionResults) {
    if (result.submitted) newlySubmitted += 1
    if (result.error) newlyFailed += 1
    if (result.taskId && !seenTaskIds.has(result.taskId)) {
      seenTaskIds.add(result.taskId)
      taskIds.push(result.taskId)
    }
    for (const taskId of result.taskIds || []) {
      if (taskId && !seenTaskIds.has(taskId)) {
        seenTaskIds.add(taskId)
        taskIds.push(taskId)
      }
    }
  }

  if (!claimedMap && newlySubmitted === 0 && newlyFailed > 0 && nextShots.every((s) => s.takes.every((t) => t.status === 'failed'))) {
    const firstErr = nextShots.flatMap((s) => s.takes).find((t) => t.errorMessage)?.errorMessage
    throw new ApiError('EXTERNAL_ERROR', {
      message: `S5 批量视频提交全部失败：${firstErr || '请检查视频模型路由与算力余额'}`,
    })
  }

  const canUpdateHeader =
    (!existingS5 || !hasReady || newlySubmitted > 0)
    && shouldUpdateVideoGenArtifactHeader({
      existingVideo: existingS5,
      targetModelKey: videoResolved.modelKey,
      regenerateAll: params.regenerateAll,
      targetShotIds: params.shotIds,
      totalShotCount: s4.shots.length,
    })

  const output = recomputeVideoGenArtifactCounts({
    modelKey: canUpdateHeader || !existingS5 ? videoResolved.modelKey : existingS5.modelKey,
    aspectRatio: canUpdateHeader || !existingS5 ? aspectRatio : existingS5.aspectRatio,
    resolution: canUpdateHeader || !existingS5 ? resolution : existingS5.resolution,
    generateAudio: canUpdateHeader || !existingS5 ? generateAudio : existingS5.generateAudio,
    inputMode: canUpdateHeader || !existingS5 ? defaultInputMode : existingS5.inputMode,
    shots: nextShots,
    readyCount: 0,
    totalCount: nextShots.length,
    pendingCount: 0,
    failedCount: 0,
    ...(existingS5?.exports ? { exports: existingS5.exports } : {}),
    ...(existingS5?.archivedShots ? { archivedShots: existingS5.archivedShots } : {}),
  })

  return {
    output,
    taskIds,
    asyncPending: output.pendingCount > 0,
    newlySubmitted,
    newlyFailed,
  }
}

function buildBaselineVideoShotsFromStoryboard(
  s4: StoryboardArtifact,
  existingVideo: VideoGenArtifact | undefined,
): VideoGenShotEntry[] {
  const existingById = new Map((existingVideo?.shots || []).map((entry) => [entry.shotId, entry]))
  const shots: VideoGenShotEntry[] = s4.shots.map((shot) => {
    const existing = existingById.get(shot.shotId)
    if (existing) return existing
    return {
      shotId: shot.shotId,
      shotIndex: shot.shotIndex,
      title: shot.title,
      durationSec: shot.durationSec,
      prompt: shot.videoPrompt,
      referencedAssetIds: Array.isArray(shot.referencedAssetIds) ? [...shot.referencedAssetIds] : [],
      takes: [],
      selectedTakeIndex: -1,
    }
  })
  return shots
}

function isTakeSubmissionTimedOut(take: VideoShotTake, nowMs = Date.now()): boolean {
  if (!take.submittedAt) return false
  const submittedMs = Date.parse(take.submittedAt)
  return Number.isFinite(submittedMs) && nowMs - submittedMs > WORKFLOW_STAGE_TIMEOUT_MS
}

function pickShotSelectionAfterFailure(takes: VideoShotTake[], fallbackIndex: number): number {
  if (fallbackIndex >= 0 && fallbackIndex < takes.length && takes[fallbackIndex]?.status === 'ready') {
    return fallbackIndex
  }
  const latestReady = takes.reduce((best, take, idx) => (take.status === 'ready' ? idx : best), -1)
  if (latestReady >= 0) return latestReady
  return takes.length > 0 ? takes.length - 1 : -1
}

async function runTargetedStage5VideoGen(params: {
  workspaceOwnerId: string
  actorId: string
  run: BatchRunDTO
  item: BatchItemDTO
  stageConfig: WorkflowTemplateStageConfig
  mergedStageParams: VideoGenStageParams
  stageParamsOverride?: VideoGenStageParams | null
  regenerateAll?: boolean
  shotIds: string[]
  shotOverrides?: Record<string, VideoGenShotOverride>
  expectedRevision?: number
  locale: 'zh' | 'en'
}): Promise<RunBatchItemStageResult> {
  const requestedShotIds = Array.from(new Set(params.shotIds.map((id) => id.trim()).filter(Boolean)))
  if (requestedShotIds.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: 'shotIds 必须为非空字符串数组。' })
  }
  const targetShotSet = new Set(requestedShotIds)
  if (params.shotOverrides) {
    const unknownOverride = Object.keys(params.shotOverrides).find((shotId) => !targetShotSet.has(shotId))
    if (unknownOverride) {
      throw new ApiError('INVALID_PARAMS', { message: `shotOverrides 的镜头必须同时列入 shotIds：${unknownOverride}` })
    }
  }

  const initialS4 = params.item.stageOutputs.storyboard
  const hasRevisionMismatch = (candidate: BatchItemDTO) =>
    typeof params.expectedRevision === 'number' && params.expectedRevision !== (candidate.revision ?? 0)

  if (!initialS4 || !Array.isArray(initialS4.shots) || initialS4.shots.length === 0) {
    if (hasRevisionMismatch(params.item)) {
      throw new ApiError('STALE_REVISION', {
        message: '工作流条目已被更新，请刷新后重试。',
        itemId: params.item.id,
        expectedRevision: params.expectedRevision,
      })
    }
    throw new ApiError('INVALID_PARAMS', { message: '请先完成 S4 处理分镜，再执行 S5 批量生视频。' })
  }
  {
    const shotIdSet = new Set(initialS4.shots.map((shot) => shot.shotId))
    const unknown = requestedShotIds.find((shotId) => !shotIdSet.has(shotId))
    if (unknown) {
      if (hasRevisionMismatch(params.item)) {
        throw new ApiError('STALE_REVISION', {
          message: '工作流条目已被更新，目标镜头不存在或已变更，请刷新后重试。',
          itemId: params.item.id,
          expectedRevision: params.expectedRevision,
        })
      }
      throw new ApiError('NOT_FOUND', { message: `未找到指定镜头：${unknown}` })
    }
  }
  if (
    hasRevisionMismatch(params.item)
    && (['script_analysis', 'script_rewrite', 'storyboard'] as const).some((st) => params.item.stageStates[st]?.status === 'running')
  ) {
    throw new ApiError('STALE_REVISION', {
      message: '工作流条目已被更新，请刷新后重试。',
      itemId: params.item.id,
      expectedRevision: params.expectedRevision,
    })
  }

  const videoCtx = await resolveStage5VideoExecutionContext({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    item: params.item,
    stageConfig: params.stageConfig,
    modelConfig: params.run.modelConfig,
    stageParams: params.mergedStageParams,
    stageParamsOverride: params.stageParamsOverride,
    s4: initialS4,
  })
  const perShotVideoCtxByShotId = await resolveStage5PerShotVideoContexts({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    shotOverrides: params.shotOverrides,
    targetShotIds: requestedShotIds,
    baseCtx: videoCtx,
  })
  const preloadedMatById = await loadStage5ReferenceMaterials({
    workspaceOwnerId: params.workspaceOwnerId,
    s3Items: params.item.stageOutputs.asset_extraction?.items || [],
    itemReferenceMaterialIds: params.item.inputPayload.referenceMaterialIds,
  })

  const claimExecutionKey = createWorkflowExecutionKey()
  const startedAtIso = new Date().toISOString()
  const startedAtMs = Date.parse(startedAtIso)
  const claimedTakeIndexByShotId = new Map<string, number>()
  let didUpdateHeaderInPhase1 = false
  let previousHeaderSnapshot: VideoArtifactHeaderSnapshot | null = null

  // Phase 1: Atomically claim ONLY the target shot(s) with queued placeholder takes so
  // concurrent requests for DIFFERENT shots merge safely while double-clicks on the SAME shot reject.
  const claimedRow = await updateBatchItemWithRetry(params.item.id, async (latestRow) => {
    claimedTakeIndexByShotId.clear()
    const current = mapBatchItemRow(latestRow)
    const s4 = current.stageOutputs.storyboard
    if (!s4 || !Array.isArray(s4.shots) || s4.shots.length === 0) {
      if (hasRevisionMismatch(current)) {
        throw new ApiError('STALE_REVISION', {
          message: '工作流条目已被更新，请刷新后重试。',
          itemId: current.id,
          expectedRevision: params.expectedRevision,
        })
      }
      throw new ApiError('INVALID_PARAMS', { message: '请先完成 S4 处理分镜，再执行 S5 批量生视频。' })
    }
    const shotIdSet = new Set(s4.shots.map((shot) => shot.shotId))
    const unknown = requestedShotIds.find((shotId) => !shotIdSet.has(shotId))
    if (unknown) {
      if (hasRevisionMismatch(current)) {
        throw new ApiError('STALE_REVISION', {
          message: '工作流条目已被更新，目标镜头不存在或已变更，请刷新后重试。',
          itemId: current.id,
          expectedRevision: params.expectedRevision,
        })
      }
      throw new ApiError('NOT_FOUND', { message: `未找到指定镜头：${unknown}` })
    }
    if (
      hasRevisionMismatch(current)
      && (['script_analysis', 'script_rewrite', 'storyboard'] as const).some((st) => current.stageStates[st]?.status === 'running')
    ) {
      throw new ApiError('STALE_REVISION', {
        message: '工作流条目已被更新，请刷新后重试。',
        itemId: current.id,
        expectedRevision: params.expectedRevision,
      })
    }

    const currentVideo = current.stageOutputs.video_gen
    const currentStageExecKey = getStageExecutionKey(current, 'video_gen')
    const hasAnyVideoTakeInFlight = Boolean(
      currentVideo?.shots.some((s) => s.takes.some((t) => t.status === 'queued' || t.status === 'processing')),
    )
    if (
      current.stageStates.video_gen.status === 'running'
      && currentStageExecKey
      && (current.stageStates.video_gen.taskIds || []).length === 0
      && !hasAnyVideoTakeInFlight
      && !isTimedOutStageExecution(current, 'video_gen')
    ) {
      throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该条目当前环节正在执行，请等待完成。', itemId: current.id })
    }

    const baseShots = buildBaselineVideoShotsFromStoryboard(s4, currentVideo)
    const nowMs = Date.now()
    const expiredTaskIdsToVerify = new Set<string>()
    for (const shot of baseShots) {
      if (!targetShotSet.has(shot.shotId)) continue
      const activeTakes = shot.takes.filter((t) => t.status === 'queued' || t.status === 'processing')
      if (activeTakes.length === 0) continue
      const allTimedOut = activeTakes.every((t) => isTakeSubmissionTimedOut(t, nowMs))
      if (!allTimedOut) {
        throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该镜头正在生成，请稍候。', itemId: current.id })
      }
      for (const take of activeTakes) {
        if (take.taskId) expiredTaskIdsToVerify.add(take.taskId)
      }
    }

    if (expiredTaskIdsToVerify.size > 0 && typeof prisma.task?.findMany === 'function') {
      const dbTasks = await prisma.task.findMany({
        where: { id: { in: Array.from(expiredTaskIdsToVerify) } },
        select: { id: true, status: true },
      })
      if (dbTasks.some((t) => t.status === TASK_STATUS.QUEUED || t.status === TASK_STATUS.PROCESSING)) {
        throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该镜头正在生成，请稍候。', itemId: current.id })
      }
    }

    const currentS3Items = current.stageOutputs.asset_extraction?.items || []
    const neededMats = collectStage5ReferencedMaterialIds(currentS3Items, current.inputPayload.referenceMaterialIds)
    const effectivePreloadedMats = neededMats.every((id) => preloadedMatById.has(id))
      ? preloadedMatById
      : await loadStage5ReferenceMaterials({
          workspaceOwnerId: params.workspaceOwnerId,
          s3Items: currentS3Items,
          itemReferenceMaterialIds: current.inputPayload.referenceMaterialIds,
        })

    const claimedShots: VideoGenShotEntry[] = baseShots.map((shot) => {
      if (!targetShotSet.has(shot.shotId)) return shot
      const override = params.shotOverrides?.[shot.shotId]
      const shotCtx = perShotVideoCtxByShotId.get(shot.shotId) ?? videoCtx
      const s4Shot = s4.shots.find((s) => s.shotId === shot.shotId)
      const planShotInput: StoryboardShotItem = s4Shot || {
        shotId: shot.shotId,
        shotIndex: shot.shotIndex,
        sceneIndex: 1,
        title: shot.title,
        durationSec: shot.durationSec,
        shotType: '',
        cameraMovement: '',
        visualDescription: shot.prompt,
        videoPrompt: shot.prompt,
        referencedAssetIds: shot.referencedAssetIds || [],
        referencedAssetNames: [],
        inputMode: shotCtx.defaultInputMode,
        negativeConstraints: '',
      }
      const plan = buildStage5ShotSubmissionPlan({
        shot: planShotInput,
        override,
        s3Items: currentS3Items,
        matById: effectivePreloadedMats,
        videoCaps: shotCtx.videoCaps,
        defaultInputMode: shotCtx.defaultInputMode,
        generateAudio: shotCtx.generateAudio,
        defaultDurationSeconds: shotCtx.defaultDurationSeconds,
        itemReferenceMaterialIds: current.inputPayload.referenceMaterialIds,
        visualStylePrompt: videoCtx.visualStyle.prompt,
        videoModelKey: shotCtx.effectiveRuntimeVideoKey,
        referenceSyntax: shotCtx.resolvedReferenceSyntax,
        aspectRatio: shotCtx.aspectRatio,
        resolution: shotCtx.resolution,
        promptExtend: shotCtx.requestedPromptExtend,
      })
      const cleanedTakes = shot.takes.map((take) => (
        take.status === 'queued' || take.status === 'processing'
          ? { ...take, status: 'failed' as const, errorMessage: take.errorMessage || '执行超时或中断，可重试。' }
          : take
      ))
      const nextTakeIndex = cleanedTakes.reduce((max, t) => Math.max(max, t.takeIndex), 0) + 1
      claimedTakeIndexByShotId.set(shot.shotId, nextTakeIndex)
      const placeholderTake: VideoShotTake = {
        sourceVersion: shotVersion(planShotInput,currentS3Items),
        takeIndex: nextTakeIndex,
        taskId: null,
        assetId: null,
        materialId: null,
        videoUrl: null,
        storageKey: null,
        posterUrl: null,
        prompt: plan.compiledPrompt,
        modelKey: shotCtx.videoResolved.modelKey,
        inputMode: plan.effectiveInputMode,
        aspectRatio: shotCtx.aspectRatio,
        resolution: plan.shotResolution,
        durationSec: plan.shotDuration,
        generateAudio: plan.shotGenerateAudio,
        status: 'queued',
        errorMessage: null,
        submittedAt: startedAtIso,
        completedAt: null,
      }
      const nextTakes = [...cleanedTakes, placeholderTake]
      return {
        ...shot,
        takes: nextTakes,
        selectedTakeIndex: nextTakes.length - 1,
      }
    })

    previousHeaderSnapshot = currentVideo
      ? {
          modelKey: currentVideo.modelKey,
          aspectRatio: currentVideo.aspectRatio,
          resolution: currentVideo.resolution,
          generateAudio: currentVideo.generateAudio,
          inputMode: currentVideo.inputMode,
        }
      : null
    const updateHeader = shouldUpdateVideoGenArtifactHeader({
      existingVideo: currentVideo,
      targetModelKey: videoCtx.videoResolved.modelKey,
      regenerateAll: params.regenerateAll,
      targetShotIds: requestedShotIds,
      totalShotCount: baseShots.length,
    })
    didUpdateHeaderInPhase1 = updateHeader

    const claimedVideo = recomputeVideoGenArtifactCounts({
      modelKey: updateHeader || !currentVideo ? videoCtx.videoResolved.modelKey : currentVideo.modelKey,
      aspectRatio: updateHeader || !currentVideo ? videoCtx.aspectRatio : currentVideo.aspectRatio,
      resolution: updateHeader || !currentVideo ? videoCtx.resolution : currentVideo.resolution,
      generateAudio: updateHeader || !currentVideo ? videoCtx.generateAudio : currentVideo.generateAudio,
      inputMode: updateHeader || !currentVideo ? videoCtx.defaultInputMode : currentVideo.inputMode,
      shots: claimedShots,
      readyCount: 0,
      totalCount: claimedShots.length,
      pendingCount: 0,
      failedCount: 0,
      ...(currentVideo?.exports ? { exports: currentVideo.exports } : {}),
      ...(currentVideo?.archivedShots ? { archivedShots: currentVideo.archivedShots } : {}),
    })

    const existingTaskIds = current.stageStates.video_gen.taskIds || []
    const existingHistoricalIds = current.stageStates.video_gen.historicalTaskIds || []
    const stageExecKey = current.stageStates.video_gen.executionKey || claimExecutionKey
    const otherRunning = WORKFLOW_STAGES.some(
      (entry) => entry !== 'video_gen' && current.stageStates[entry].status === 'running',
    )

    return {
      status: 'running',
      ...(otherRunning ? {} : { currentStage: 'video_gen', errorMessage: null }),
      ...(!otherRunning && !current.executionKey ? { executionKey: stageExecKey } : {}),
      stageStates: {
        ...current.stageStates,
        video_gen: {
          ...current.stageStates.video_gen,
          status: 'running',
          executionKey: stageExecKey,
          skillSlug: '',
          skillId: null,
          skillName: null,
          skillVersion: 1,
          startedAt: startedAtIso,
          finishedAt: null,
          attempt: 0,
          qcStatus: undefined,
          qcReport: undefined,
          modelKey: undefined,
          taskIds: existingTaskIds,
          historicalTaskIds: Array.from(new Set([...existingHistoricalIds, ...existingTaskIds])),
          error: null,
          stale: false,
          staleReason: null,
        },
      },
      stageOutputs: {
        ...current.stageOutputs,
        video_gen: claimedVideo,
      },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId, maxAttempts: 12 })

  const claimedItem = mapBatchItemRow(claimedRow)
  const requiresReview = params.run.runMode === 'gated' && params.stageConfig.gateMode === 'manual_review'

  // Phase 2: Create toolbox asset + submit task ONLY for claimed target shot(s).
  let coreResult: Awaited<ReturnType<typeof executeStage5VideoGenCore>>
  try {
    coreResult = await executeStage5VideoGenCore({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: params.run.projectId,
      item: claimedItem,
      stageConfig: params.stageConfig,
      modelConfig: params.run.modelConfig,
      stageParams: params.mergedStageParams,
      stageParamsOverride: params.stageParamsOverride ?? null,
      regenerateAll: params.regenerateAll,
      shotIds: requestedShotIds,
      forceRerun: true,
      shotOverrides: params.shotOverrides,
      locale: params.locale,
      claimedTakeIndexByShotId,
      preResolvedContext: videoCtx,
      preResolvedShotContexts: perShotVideoCtxByShotId,
      preloadedMatById,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await updateBatchItemWithRetry(params.item.id, (latestRow) => {
      const current = mapBatchItemRow(latestRow)
      const latestVideo = current.stageOutputs.video_gen
      if (!latestVideo) return null
      const rolledBackShots = latestVideo.shots.map((shot) => {
        if (!targetShotSet.has(shot.shotId)) return shot
        const claimedIndex = claimedTakeIndexByShotId.get(shot.shotId)
        if (claimedIndex === undefined) return shot
        let changed = false
        const nextTakes = shot.takes.map((take) => {
          if (take.takeIndex === claimedIndex && take.status === 'queued' && !take.taskId) {
            changed = true
            return { ...take, status: 'failed' as const, errorMessage: message }
          }
          return take
        })
        if (!changed) return shot
        return {
          ...shot,
          takes: nextTakes,
          selectedTakeIndex: pickShotSelectionAfterFailure(nextTakes, shot.selectedTakeIndex - 1),
        }
      })
      const rollbackHeader =
        didUpdateHeaderInPhase1 && previousHeaderSnapshot && latestVideo.modelKey === videoCtx.videoResolved.modelKey
          ? previousHeaderSnapshot
          : {}
      const nextVideo = recomputeVideoGenArtifactCounts({ ...latestVideo, ...rollbackHeader, shots: rolledBackShots }, current.stageOutputs)
      const anyStillActive = nextVideo.shots.some((s) => s.takes.some((t) => t.status === 'queued' || t.status === 'processing'))
      const otherRunning = WORKFLOW_STAGES.some(
        (entry) => entry !== 'video_gen' && current.stageStates[entry].status === 'running',
      )
      const finishedAtIso = new Date().toISOString()
      const nextStageStatus: BatchStageState['status'] = anyStillActive
        ? 'running'
        : (nextVideo.failedCount > 0 && nextVideo.readyCount === 0)
          ? 'failed'
          : requiresReview
            ? 'waiting_review'
            : 'completed'
      const stageErr = nextStageStatus === 'failed'
        ? message
        : nextVideo.failedCount > 0
          ? `部分镜头失败（${nextVideo.readyCount}/${nextVideo.totalCount} 成功）`
          : null
      return {
        ...(otherRunning
          ? {}
          : {
              currentStage: 'video_gen',
              status: anyStillActive ? 'running' : nextStageStatus === 'failed' ? 'failed' : requiresReview ? 'waiting_review' : 'completed',
              errorMessage: stageErr,
            }),
        ...(!anyStillActive && !otherRunning && current.executionKey === current.stageStates.video_gen.executionKey ? { executionKey: null } : {}),
        stageStates: {
          ...current.stageStates,
          video_gen: {
            ...current.stageStates.video_gen,
            status: nextStageStatus,
            finishedAt: anyStillActive ? null : finishedAtIso,
            error: stageErr,
            ...(!anyStillActive ? { taskIds: [], executionKey: null } : {}),
          },
        },
        stageOutputs: {
          ...current.stageOutputs,
          video_gen: nextVideo,
        },
      }
    }, { workspaceOwnerId: params.workspaceOwnerId, maxAttempts: 12 }).catch(() => undefined)
    await recomputeBatchRunSummary(params.run.id).catch(() => undefined)
    throw error
  }

  // Phase 3: Atomically merge submitted take(s) & taskId(s) onto the LATEST row without
  // overwriting any concurrently submitted or synced shots.
  const finishedAtIso = new Date().toISOString()
  const durationMs = Math.max(1, Date.now() - startedAtMs)
  const resultShotById = new Map(coreResult.output.shots.map((shot) => [shot.shotId, shot]))
  const savedRow = await updateBatchItemWithRetry(params.item.id, (latestRow) => {
    const current = mapBatchItemRow(latestRow)
    const latestVideo = current.stageOutputs.video_gen
    const baseShots = latestVideo?.shots ? [...latestVideo.shots] : []
    const seenIds = new Set(baseShots.map((s) => s.shotId))
    for (const resShot of coreResult.output.shots) {
      if (!seenIds.has(resShot.shotId)) {
        baseShots.push(resShot)
        seenIds.add(resShot.shotId)
      }
    }

    const mergedShots = baseShots.map((shot) => {
      if (!targetShotSet.has(shot.shotId)) return shot
      const resultShot = resultShotById.get(shot.shotId)
      if (!resultShot) return shot
      const claimedIndex = claimedTakeIndexByShotId.get(shot.shotId)
      const resultTake = (claimedIndex !== undefined
        ? resultShot.takes.find((take) => take.takeIndex === claimedIndex)
        : undefined) ?? resultShot.takes.at(-1)
      if (!resultTake) return shot

      let replaced = false
      const nextTakes = shot.takes.map((take) => {
        if (claimedIndex !== undefined && take.takeIndex === claimedIndex) {
          replaced = true
          return resultTake
        }
        return take
      })
      if (!replaced && !nextTakes.some((take) => take.takeIndex === resultTake.takeIndex || (resultTake.taskId && take.taskId === resultTake.taskId))) {
        nextTakes.push(resultTake)
      }
      const resultTakeIdx = nextTakes.findIndex(
        (take) => take.takeIndex === resultTake.takeIndex || (resultTake.taskId && take.taskId === resultTake.taskId),
      )
      const nextSelectedIndex = resultTake.status !== 'failed' && resultTakeIdx >= 0
        ? resultTakeIdx
        : pickShotSelectionAfterFailure(
            nextTakes,
            shot.selectedTakeIndex >= 0 && shot.takes[shot.selectedTakeIndex]?.takeIndex !== claimedIndex
              ? shot.selectedTakeIndex
              : shot.selectedTakeIndex - 1,
          )
      return {
        ...shot,
        title: resultShot.title,
        durationSec: resultShot.durationSec,
        prompt: resultShot.prompt,
        referencedAssetIds: resultShot.referencedAssetIds,
        takes: nextTakes,
        selectedTakeIndex: nextSelectedIndex,
      }
    })

    const restoreHeaderOnTotalFailure =
      didUpdateHeaderInPhase1
      && previousHeaderSnapshot
      && coreResult.newlySubmitted === 0
      && coreResult.newlyFailed > 0
    const mergedHeader: VideoArtifactHeaderSnapshot = restoreHeaderOnTotalFailure
      ? previousHeaderSnapshot!
      : didUpdateHeaderInPhase1 || !latestVideo
        ? {
            modelKey: coreResult.output.modelKey,
            aspectRatio: coreResult.output.aspectRatio,
            resolution: coreResult.output.resolution,
            generateAudio: coreResult.output.generateAudio,
            inputMode: coreResult.output.inputMode,
          }
        : {
            modelKey: latestVideo.modelKey,
            aspectRatio: latestVideo.aspectRatio,
            resolution: latestVideo.resolution,
            generateAudio: latestVideo.generateAudio,
            inputMode: latestVideo.inputMode,
          }

    const mergedVideo = recomputeVideoGenArtifactCounts({
      modelKey: mergedHeader.modelKey,
      aspectRatio: mergedHeader.aspectRatio,
      resolution: mergedHeader.resolution,
      generateAudio: mergedHeader.generateAudio,
      inputMode: mergedHeader.inputMode,
      shots: mergedShots,
      readyCount: 0,
      totalCount: mergedShots.length,
      pendingCount: 0,
      failedCount: 0,
      ...(latestVideo?.exports ? { exports: latestVideo.exports } : {}),
    }, current.stageOutputs)

    const anyStillActive = mergedVideo.shots.some((shot) =>
      shot.takes.some((take) => take.status === 'queued' || take.status === 'processing'),
    )
    const mergedTaskIds = Array.from(new Set([
      ...(current.stageStates.video_gen.taskIds || []),
      ...coreResult.taskIds,
    ]))
    const mergedHistoricalTaskIds = Array.from(new Set([
      ...(current.stageStates.video_gen.historicalTaskIds || []),
      ...(current.stageStates.video_gen.taskIds || []),
      ...coreResult.taskIds,
    ]))
    const nextStageStatus: BatchStageState['status'] = anyStillActive
      ? 'running'
      : (mergedVideo.failedCount > 0 && mergedVideo.readyCount === 0)
        ? 'failed'
        : requiresReview
          ? 'waiting_review'
          : 'completed'
    const firstFailedErr = mergedVideo.shots.flatMap((s) => s.takes).find((t) => t.status === 'failed' && t.errorMessage)?.errorMessage
    const stageErr = nextStageStatus === 'failed'
      ? (firstFailedErr || '视频生成失败')
      : mergedVideo.failedCount > 0
        ? `部分镜头失败（${mergedVideo.readyCount}/${mergedVideo.totalCount} 成功）`
        : null
    const otherRunning = WORKFLOW_STAGES.find(
      (entry) => entry !== 'video_gen' && current.stageStates[entry].status === 'running',
    )
    const shouldClearItemExecutionKey = !anyStillActive && !otherRunning && current.executionKey === current.stageStates.video_gen.executionKey

    return {
      currentStage: otherRunning && current.currentStage !== 'video_gen' ? current.currentStage : 'video_gen',
      status: otherRunning
        ? 'running'
        : anyStillActive
          ? 'running'
          : nextStageStatus === 'failed'
            ? 'failed'
            : requiresReview
              ? 'waiting_review'
              : 'completed',
      errorMessage: otherRunning ? current.errorMessage : stageErr,
      ...(shouldClearItemExecutionKey ? { executionKey: null } : {}),
      stageStates: {
        ...current.stageStates,
        video_gen: {
          ...current.stageStates.video_gen,
          status: nextStageStatus,
          finishedAt: anyStillActive ? null : finishedAtIso,
          durationMs,
          error: stageErr,
          stale: false,
          staleReason: null,
          trialPending: false,
          taskIds: anyStillActive ? mergedTaskIds : [],
          historicalTaskIds: mergedHistoricalTaskIds,
          ...(!anyStillActive ? { executionKey: null } : {}),
        },
      },
      stageOutputs: {
        ...current.stageOutputs,
        video_gen: mergedVideo,
      },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId, maxAttempts: 12 })

  const savedItem = mapBatchItemRow(savedRow)
  const updatedRun = (await recomputeBatchRunSummary(params.run.id)) || params.run

  if (coreResult.newlySubmitted === 0 && coreResult.newlyFailed > 0) {
    const firstErr = coreResult.output.shots.flatMap((s) => s.takes).find((t) => t.errorMessage)?.errorMessage
    throw new ApiError('EXTERNAL_ERROR', {
      message: `视频提交失败：${firstErr || '请检查视频模型路由与算力余额'}`,
    })
  }

  const outcome: RunBatchItemStageResult['outcome'] =
    savedItem.stageStates.video_gen.status === 'running'
      ? 'running'
      : savedItem.stageStates.video_gen.status === 'waiting_review'
        ? 'waiting_review'
        : 'completed'

  return {
    item: savedItem,
    run: updatedRun,
    stage: 'video_gen',
    outcome,
  }
}

// ============================================================
// Dual Async Task Status Sync (BOTH S3 TOOLBOX_IMAGE & S5 TOOLBOX_VIDEO)
// ============================================================

const ASYNC_MEDIA_STAGES = new Set<WorkflowStage>(['asset_extraction', 'video_gen'])

function getStageExecutionKey(
  item: Pick<BatchItemDTO, 'executionKey' | 'currentStage' | 'stageStates'>,
  stage: WorkflowStage,
): string | null {
  const stageKey = item.stageStates[stage]?.executionKey
  if (typeof stageKey === 'string' && stageKey.trim().length > 0) return stageKey
  if (typeof item.executionKey === 'string' && item.executionKey.trim().length > 0) {
    const claimedByOther = WORKFLOW_STAGES.some(
      (entry) => entry !== stage && item.stageStates[entry]?.executionKey === item.executionKey,
    )
    if (!claimedByOther) return item.executionKey
  }
  return null
}

function matchesStageExecutionKey(
  item: Pick<BatchItemDTO, 'executionKey' | 'currentStage' | 'stageStates'>,
  stage: WorkflowStage,
  executionKey: string | null | undefined,
): boolean {
  if (!executionKey) return false
  const stageKey = item.stageStates[stage]?.executionKey
  if (typeof stageKey === 'string' && stageKey.trim().length > 0) {
    return stageKey === executionKey
  }
  return item.executionKey === executionKey
}

function isActiveTaskStatus(status: string | null | undefined): boolean {
  return status === TASK_STATUS.QUEUED || status === TASK_STATUS.PROCESSING
}

function liveTextWorker(stage:WorkflowStage,task?:{status:string;heartbeatAt?:Date|null}, now=Date.now()) {
  return (stage==='storyboard'||stage==='script_rewrite') && task?.status===TASK_STATUS.PROCESSING &&
    !!task.heartbeatAt && Math.abs(now-new Date(task.heartbeatAt).getTime()) < 90_000
}

export function isTimedOutStageExecution(item: BatchItemDTO, stage: WorkflowStage, nowMs = Date.now()): boolean {
  const state = item.stageStates[stage]
  if (state?.status === 'running') {
    const isLongVideoS1 = stage === 'script_analysis' && (
      Boolean(state.longVideoProgress)
      || (typeof item.inputPayload.sourceVideoDurationSec === 'number' && item.inputPayload.sourceVideoDurationSec > 300)
    )
    const timeoutMs = isLongVideoS1 ? WORKFLOW_LONG_VIDEO_STAGE_TIMEOUT_MS : WORKFLOW_STAGE_TIMEOUT_MS
    // Only an actual request or segment checkpoint renews the activity window.
    const heartbeat = stage==='storyboard' ? state.storyboardProgressAt : state.longVideoProgress?.updatedAt
    const heartbeatMs = heartbeat ? Date.parse(heartbeat) : Number.NaN
    const startedAtMs = state.startedAt ? Date.parse(state.startedAt) : Number.NaN
    const referenceMs = Number.isFinite(heartbeatMs) ? heartbeatMs : startedAtMs
    return !Number.isFinite(referenceMs) || nowMs - referenceMs > timeoutMs
  }
  return false
}

async function registerLateAsyncArtifact(params: {
  itemId: string
  workspaceOwnerId: string
  stage: 'asset_extraction' | 'video_gen'
  output: AssetsArtifact | VideoGenArtifact
  taskIds: string[]
}) {
  if (params.taskIds.length === 0) return
  const taskIdSet = new Set(params.taskIds)
  await updateBatchItemWithRetry(params.itemId, (latestRow) => {
    const current = mapBatchItemRow(latestRow)
    const taskIds = Array.from(new Set([...(current.stageStates[params.stage].taskIds || []), ...params.taskIds]))
    if (params.stage === 'video_gen') {
      const incoming = params.output as VideoGenArtifact
      const existing = current.stageOutputs.video_gen
      if (!existing) return {
        stageOutputs: { ...current.stageOutputs, video_gen: incoming },
        stageStates: { ...current.stageStates, video_gen: { ...current.stageStates.video_gen, taskIds } },
      }
      const incomingById = new Map(incoming.shots.map((shot) => [shot.shotId, shot]))
      const existingIds = new Set(existing.shots.map((shot) => shot.shotId))
      const shots = existing.shots.map((shot) => {
        const newTakes = incomingById.get(shot.shotId)?.takes.filter((take) => (!take.taskId || taskIdSet.has(take.taskId)) && !shot.takes.some((currentTake) => currentTake.takeIndex === take.takeIndex || (currentTake.taskId && currentTake.taskId === take.taskId))) || []
        return newTakes.length > 0 ? { ...shot, takes: [...shot.takes, ...newTakes] } : shot
      })
      for (const shot of incoming.shots) if (!existingIds.has(shot.shotId)) shots.push(shot)
      return {
        stageOutputs: { ...current.stageOutputs, video_gen: recomputeVideoGenArtifactCounts({ ...existing, shots }) },
        stageStates: { ...current.stageStates, video_gen: { ...current.stageStates.video_gen, taskIds } },
      }
    }
    const incoming = params.output as AssetsArtifact
    const existing = current.stageOutputs.asset_extraction
    if (!existing) return {
      stageOutputs: { ...current.stageOutputs, asset_extraction: incoming },
      stageStates: { ...current.stageStates, asset_extraction: { ...current.stageStates.asset_extraction, taskIds } },
    }
    const incomingById = new Map(incoming.items.map((asset) => [asset.id, asset]))
    const items = existing.items.map((asset) => {
      const newVersions = incomingById.get(asset.id)?.versions.filter((version) => (!version.taskId || taskIdSet.has(version.taskId)) && !asset.versions.some((currentVersion) => currentVersion.versionIndex === version.versionIndex || (version.taskId && currentVersion.taskId === version.taskId) || (version.toolboxAssetId && currentVersion.toolboxAssetId === version.toolboxAssetId))) || []
      return newVersions.length > 0 ? { ...asset, versions: [...asset.versions, ...newVersions] } : asset
    })
    return {
      stageOutputs: { ...current.stageOutputs, asset_extraction: recomputeAssetsArtifactCounts({ ...existing, items }) },
      stageStates: { ...current.stageStates, asset_extraction: { ...current.stageStates.asset_extraction, taskIds } },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId })
}

export function buildTimeoutRecoveryPatch(item: BatchItemDTO, stage: WorkflowStage, finishedAt = new Date()): {
  currentStage: WorkflowStage
  status: 'failed'
  executionKey: null
  errorMessage: string
  stageStates: BatchItemDTO['stageStates']
} {
  const errorMessage = '执行超时或中断，可重试。'
  return {
    currentStage: stage,
    status: 'failed',
    executionKey: null,
    errorMessage,
    stageStates: {
      ...item.stageStates,
      [stage]: {
        ...item.stageStates[stage],
        status: 'failed',
        finishedAt: finishedAt.toISOString(),
        error: errorMessage,
        executionKey: null,
      },
    },
  }
}

export async function syncBatchItemTaskStatuses(params: {
  workspaceOwnerId: string
  batchRunId: string
  itemId?: string
}): Promise<{ changed: boolean; hasPendingAsyncTasks: boolean }> {
  const run = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: {
      items: {
        where: params.itemId ? { id: params.itemId } : undefined,
        orderBy: { index: 'asc' },
      },
    },
  })
  if (!run || run.items.length === 0) {
    return { changed: false, hasPendingAsyncTasks: false }
  }

  const mappedRun = mapBatchRunRow(run)
  const items: BatchItemDTO[] = mappedRun.items || []
  const assetIds = new Set<string>()
  const taskIds = new Set<string>()
  const timedOutStages = new Map<string, WorkflowStage[]>()

  for (const item of items) {
    const itemTimedOut: WorkflowStage[] = []
    for (const stage of WORKFLOW_STAGES) {
      if (item.stageStates[stage]?.status === 'running') {
        for (const tid of item.stageStates[stage].taskIds || []) {
          if (tid) taskIds.add(tid)
        }
        if (isTimedOutStageExecution(item, stage)) {
          itemTimedOut.push(stage)
        }
      }
    }
    if (itemTimedOut.length > 0) {
      timedOutStages.set(item.id, itemTimedOut)
    }
    for (const asset of item.stageOutputs.asset_extraction?.items || []) {
      if (asset.toolboxAssetId) assetIds.add(asset.toolboxAssetId)
      if (asset.taskId) taskIds.add(asset.taskId)
      for (const ver of asset.versions || []) {
        if (ver.toolboxAssetId) assetIds.add(ver.toolboxAssetId)
        if (ver.taskId) taskIds.add(ver.taskId)
      }
    }
    for (const shot of item.stageOutputs.video_gen?.shots || []) {
      for (const take of shot.takes || []) {
        if (take.assetId) assetIds.add(take.assetId)
        if (take.taskId) taskIds.add(take.taskId)
      }
    }
  }

  const [dbAssets, dbTasks] = await Promise.all([
    assetIds.size > 0
      ? prisma.frameosToolboxAsset.findMany({
          where: { id: { in: Array.from(assetIds) }, userId: params.workspaceOwnerId },
          select: { id: true, status: true, resultUrl: true, materialId: true, errorMessage: true, params: true, updatedAt: true },
        })
      : Promise.resolve([]),
    taskIds.size > 0
      ? prisma.task.findMany({
          where: { id: { in: Array.from(taskIds) }, userId: params.workspaceOwnerId },
          select: { id: true, status: true, errorMessage: true, finishedAt: true, heartbeatAt:true },
        })
      : Promise.resolve([]),
  ])
  const dbAssetById = new Map(dbAssets.map((asset) => [asset.id, asset]))
  const dbTaskById = new Map(dbTasks.map((task) => [task.id, task]))

  let anyItemChanged = false
  const updatedItemsForPendingCheck: BatchItemDTO[] = []

  for (const initialItem of items) {
    let pendingItem = initialItem
    let claimedDeferredAssetIds: string[] = []
    const updatedRow = await updateBatchItemWithRetry(initialItem.id, (latestRow) => {
      claimedDeferredAssetIds = []
      const item = mapBatchItemRow(latestRow)
      const nextOutputs: BatchItemStageOutputs = { ...item.stageOutputs }
      const nextStageStates = { ...item.stageStates }
      let nextCurrentStage = item.currentStage
      let nextItemStatus = item.status
      let nextErrorMessage = item.errorMessage
      let itemChanged = false
      let s3TransitionedFromRunning = false
      let s5TransitionedFromRunning = false
      const otherRunningStage = (excluded: WorkflowStage) =>
        WORKFLOW_STAGES.find((entry) => entry !== excluded && nextStageStates[entry].status === 'running')

      const s3 = item.stageOutputs.asset_extraction
      if (s3 && Array.isArray(s3.items) && s3.items.length > 0) {
        let s3Changed = false
        const nextS3Items: WorkflowAssetItem[] = s3.items.map((asset) => {
          const nextVersions = (asset.versions || []).map((ver) => {
            if (ver.source !== 'generated' || (ver.status === 'ready' && Boolean(ver.imageUrl)) || ver.status === 'failed') return ver
            const dbAsset = ver.toolboxAssetId ? dbAssetById.get(ver.toolboxAssetId) : null
            const dbTask = ver.taskId ? dbTaskById.get(ver.taskId) : null
            let nextStatus: WorkflowAssetImageStatus = ver.status
            let nextUrl = ver.imageUrl ?? null
            let nextStorageKey = ver.storageKey ?? null
            let nextMaterialId = ver.materialId ?? null
            let nextErr = ver.errorMessage ?? null
            if (dbAsset) {
              if (dbAsset.status === 'ready' && dbAsset.resultUrl) {
                nextStatus = 'ready'
                nextUrl = dbAsset.resultUrl
                nextStorageKey = dbAsset.resultUrl
                nextMaterialId = dbAsset.materialId || nextMaterialId
                nextErr = null
              } else if (dbAsset.status === 'failed' || dbTask?.status === TASK_STATUS.FAILED || dbTask?.status === TASK_STATUS.CANCELED) {
                nextStatus = 'failed'
                nextErr = dbAsset.errorMessage || dbTask?.errorMessage || '资产出图失败'
              } else if (dbAsset.status === 'processing' || dbTask?.status === TASK_STATUS.PROCESSING) {
                nextStatus = 'processing'
              }
            } else if (dbTask) {
              if (dbTask.status === TASK_STATUS.FAILED || dbTask.status === TASK_STATUS.CANCELED) {
                nextStatus = 'failed'
                nextErr = dbTask.errorMessage || '图片任务失败'
              } else if (dbTask.status === TASK_STATUS.PROCESSING) {
                nextStatus = 'processing'
              }
            }
            if (nextStatus !== ver.status || nextUrl !== (ver.imageUrl ?? null)
              || nextMaterialId !== (ver.materialId ?? null) || nextErr !== (ver.errorMessage ?? null)) s3Changed = true
            return { ...ver, status: nextStatus, imageUrl: nextUrl, storageKey: nextStorageKey, materialId: nextMaterialId, errorMessage: nextErr }
          })
          const activeVer = nextVersions[asset.selectedVersionIndex] || nextVersions[nextVersions.length - 1]
          if (!activeVer) return { ...asset, versions: nextVersions }
          const nextAssetStatus = activeVer.status
          const nextImageUrl = activeVer.imageUrl ?? asset.imageUrl ?? null
          const nextStorageKey = activeVer.storageKey ?? asset.storageKey ?? null
          const nextMaterialId = activeVer.materialId ?? asset.materialId ?? null
          const nextErr = activeVer.errorMessage ?? null
          if (nextAssetStatus !== asset.status || nextImageUrl !== (asset.imageUrl ?? null)
            || nextMaterialId !== (asset.materialId ?? null) || nextErr !== (asset.errorMessage ?? null)) s3Changed = true
          return { ...asset, status: nextAssetStatus, imageUrl: nextImageUrl, storageKey: nextStorageKey, materialId: nextMaterialId, errorMessage: nextErr, versions: nextVersions }
        })

        // Cascade deferred variant assets whose source base asset just became ready (or failed/stalled)
        if (nextS3Items.some((asset) => asset.awaitingSourceAsset === true)) {
          const byId = new Map(nextS3Items.map((asset) => [asset.id, asset]))
          for (let i = 0; i < nextS3Items.length; i += 1) {
            const asset = nextS3Items[i]
            if (asset.awaitingSourceAsset !== true) continue
            if (isReverseLocation(asset)) {
              nextS3Items[i] = { ...asset, awaitingSourceAsset: false, requestedByActorId: null }
              s3Changed = true
              continue
            }
            const parent = asset.sourceAssetId ? byId.get(asset.sourceAssetId) : null
            if (!parent || hasAssetReadyImage(parent) || cleanText(asset.referenceImageUrl)) {
              // Atomically claim this deferred variant so only one sync worker triggers Wave 2+
              nextS3Items[i] = {
                ...asset,
                status: 'queued',
                awaitingSourceAsset: false,
                errorMessage: null,
              }
              byId.set(asset.id, nextS3Items[i])
              claimedDeferredAssetIds.push(asset.id)
              s3Changed = true
              continue
            }
            // Check whether any ancestor in the chain failed or is no longer active/scheduled
            const ancestorAlive = hasUnblockedAncestorInScope(asset, byId, new Set<string>())
            if (!ancestorAlive) {
              nextS3Items[i] = {
                ...asset,
                status: 'failed',
                awaitingSourceAsset: false,
                errorMessage: parent.status === 'failed'
                  ? `前置主体图「${parent.name}」生成失败，已暂停生成该变体，请先修复主体图后重试`
                  : `前置主体图「${parent.name}」尚未生成，请先生成主体图后再生成变体`,
              }
              byId.set(asset.id, nextS3Items[i])
              s3Changed = true
            }
          }
        }

        if (s3Changed) {
          itemChanged = true
          const nextS3 = recomputeAssetsArtifactCounts({ ...s3, items: nextS3Items })
          nextOutputs.asset_extraction = nextS3
          const anyS3Active = nextS3.items.some((asset) => asset.status === 'queued' || asset.status === 'processing'
            || asset.awaitingSourceAsset === true
            || asset.versions.some((version) => version.status === 'queued' || version.status === 'processing'))
          const s3AssetTaskIds = new Set<string>()
          for (const asset of nextS3.items) {
            if (asset.taskId) s3AssetTaskIds.add(asset.taskId)
            for (const ver of asset.versions || []) {
              if (ver.taskId) s3AssetTaskIds.add(ver.taskId)
            }
          }
          const hasActiveS3StageLlmTask = (nextStageStates.asset_extraction.taskIds || []).some(
            (tid) => !s3AssetTaskIds.has(tid) && isActiveTaskStatus(dbTaskById.get(tid)?.status),
          )
          if (!anyS3Active && !hasActiveS3StageLlmTask && nextStageStates.asset_extraction.status === 'running') {
            s3TransitionedFromRunning = true
            const otherRunning = otherRunningStage('asset_extraction')
            if (nextS3.failedCount > 0 && nextS3.readyCount === 0) {
              nextStageStates.asset_extraction = {
                ...nextStageStates.asset_extraction,
                status: 'failed',
                finishedAt: new Date().toISOString(),
                error: nextS3.items.find((asset) => asset.errorMessage)?.errorMessage || '资产出图全部失败',
                taskIds: [],
                executionKey: null,
              }
              if (!otherRunning) {
                nextCurrentStage = 'asset_extraction'
                nextItemStatus = 'failed'
                nextErrorMessage = nextStageStates.asset_extraction.error || null
              }
            } else {
              const config = mappedRun.templateSnapshot.stages.find((entry) => entry.stage === 'asset_extraction')
              const requiresReview = mappedRun.runMode === 'gated' && config?.gateMode === 'manual_review'
              nextStageStates.asset_extraction = {
                ...nextStageStates.asset_extraction,
                status: requiresReview ? 'waiting_review' : 'completed',
                finishedAt: new Date().toISOString(),
                error: nextS3.failedCount > 0 ? `部分资产出图失败（${nextS3.readyCount}/${nextS3.totalCount} 就绪）` : null,
                taskIds: [],
                executionKey: null,
              }
              if (!otherRunning) {
                const nextStage = requiresReview ? null : getNextWorkflowStage('asset_extraction', mappedRun.templateSnapshot.stages)
                nextCurrentStage = requiresReview ? 'asset_extraction' : nextStage || 'asset_extraction'
                nextItemStatus = requiresReview ? 'waiting_review' : nextStage ? 'queued' : 'completed'
              }
            }
          }
        }
      }

      const s5 = item.stageOutputs.video_gen
      if (s5 && Array.isArray(s5.shots) && s5.shots.length > 0) {
        let s5Changed = false
        const nextS5Shots: VideoGenShotEntry[] = s5.shots.map((shot) => {
          const nextTakes: VideoShotTake[] = (shot.takes || []).map((take) => {
            if ((take.status === 'ready' && Boolean(take.videoUrl)) || take.status === 'failed') return take
            const dbAsset = take.assetId ? dbAssetById.get(take.assetId) : null
            const dbTask = take.taskId ? dbTaskById.get(take.taskId) : null
            let nextStatus: VideoTakeStatus = take.status
            let nextUrl = take.videoUrl ?? null
            let nextStorageKey = take.storageKey ?? null
            let nextPoster = take.posterUrl ?? null
            let nextMaterialId = take.materialId ?? null
            let nextErr = take.errorMessage ?? null
            let nextCompletedAt = take.completedAt ?? null
            if (dbAsset) {
              const assetParams = asRecord(dbAsset.params)
              if (dbAsset.status === 'ready' && dbAsset.resultUrl) {
                nextStatus = 'ready'
                nextUrl = dbAsset.resultUrl
                nextStorageKey = dbAsset.resultUrl
                nextMaterialId = dbAsset.materialId || nextMaterialId
                nextPoster = typeof assetParams.thumbnailUrl === 'string' ? assetParams.thumbnailUrl : nextPoster
                nextErr = null
                nextCompletedAt = nextCompletedAt || dbAsset.updatedAt.toISOString()
              } else if (dbAsset.status === 'failed' || dbTask?.status === TASK_STATUS.FAILED || dbTask?.status === TASK_STATUS.CANCELED) {
                nextStatus = 'failed'
                nextErr = dbAsset.errorMessage || dbTask?.errorMessage || '视频生成失败'
              } else if (dbAsset.status === 'processing' || dbTask?.status === TASK_STATUS.PROCESSING) {
                nextStatus = 'processing'
              }
            } else if (dbTask) {
              if (dbTask.status === TASK_STATUS.FAILED || dbTask.status === TASK_STATUS.CANCELED) {
                nextStatus = 'failed'
                nextErr = dbTask.errorMessage || '视频任务失败'
              } else if (dbTask.status === TASK_STATUS.PROCESSING) {
                nextStatus = 'processing'
              }
            }
            if (nextStatus !== take.status || nextUrl !== (take.videoUrl ?? null)
              || nextMaterialId !== (take.materialId ?? null) || nextErr !== (take.errorMessage ?? null)) s5Changed = true
            return { ...take, status: nextStatus, videoUrl: nextUrl, storageKey: nextStorageKey, posterUrl: nextPoster, materialId: nextMaterialId, errorMessage: nextErr, completedAt: nextCompletedAt }
          })
          return { ...shot, takes: nextTakes }
        })
        if (s5Changed) {
          itemChanged = true
          const nextS5 = recomputeVideoGenArtifactCounts({ ...s5, shots: nextS5Shots }, nextOutputs)
          nextOutputs.video_gen = nextS5
          const anyS5Active = nextS5.shots.some((shot) => shot.takes.some((take) => take.status === 'queued' || take.status === 'processing'))
          if (!anyS5Active && nextStageStates.video_gen.status === 'running') {
            s5TransitionedFromRunning = true
            const otherRunning = otherRunningStage('video_gen')
            if (nextS5.failedCount > 0 && nextS5.readyCount === 0) {
              nextStageStates.video_gen = {
                ...nextStageStates.video_gen,
                status: 'failed',
                finishedAt: new Date().toISOString(),
                error: nextS5.shots.flatMap((shot) => shot.takes).find((take) => take.errorMessage)?.errorMessage || '视频生成失败',
                taskIds: [],
                executionKey: null,
              }
              if (!otherRunning) {
                nextCurrentStage = 'video_gen'
                nextItemStatus = 'failed'
                nextErrorMessage = nextStageStates.video_gen.error || null
              }
            } else {
              const config = mappedRun.templateSnapshot.stages.find((entry) => entry.stage === 'video_gen')
              const requiresReview = mappedRun.runMode === 'gated' && config?.gateMode === 'manual_review'
              nextStageStates.video_gen = {
                ...nextStageStates.video_gen,
                status: requiresReview ? 'waiting_review' : 'completed',
                finishedAt: new Date().toISOString(),
                error: nextS5.failedCount > 0 ? `部分镜头失败（${nextS5.readyCount}/${nextS5.totalCount} 成功）` : null,
                taskIds: [],
                executionKey: null,
              }
              if (!otherRunning) {
                nextCurrentStage = 'video_gen'
                nextItemStatus = requiresReview ? 'waiting_review' : 'completed'
              }
            }
          }
        }
      }

      // Only clear item.executionKey for a settled async media stage if THAT async stage
      // actually owned item.executionKey AND no other stage is currently running!
      let clearExecutionKey = false
      const s3SettledOwnsItemKey = Boolean(
        item.executionKey
        && nextStageStates.asset_extraction.status !== 'running'
        && (s3TransitionedFromRunning || (nextOutputs.asset_extraction !== item.stageOutputs.asset_extraction && item.currentStage === 'asset_extraction'))
        && (item.stageStates.asset_extraction.executionKey === item.executionKey
          || (!item.stageStates.asset_extraction.executionKey && item.currentStage === 'asset_extraction'))
        && !otherRunningStage('asset_extraction'),
      )
      if (s3SettledOwnsItemKey) {
        clearExecutionKey = true
        nextStageStates.asset_extraction = {
          ...nextStageStates.asset_extraction,
          taskIds: [],
          executionKey: null,
        }
      }
      const s5SettledOwnsItemKey = Boolean(
        item.executionKey
        && nextStageStates.video_gen.status !== 'running'
        && (s5TransitionedFromRunning || (nextOutputs.video_gen !== item.stageOutputs.video_gen && item.currentStage === 'video_gen'))
        && (item.stageStates.video_gen.executionKey === item.executionKey
          || (!item.stageStates.video_gen.executionKey && item.currentStage === 'video_gen'))
        && !otherRunningStage('video_gen'),
      )
      if (s5SettledOwnsItemKey) {
        clearExecutionKey = true
        nextStageStates.video_gen = {
          ...nextStageStates.video_gen,
          taskIds: [],
          executionKey: null,
        }
      }

      // The queue can terminate before the inactivity check. Reconcile a snapshot
      // exactly once, regardless of which signal arrives first.
      const recoverBoard = (stage:WorkflowStage,message:string) => {
        if (stage!=='storyboard') return false
        const key=getStageExecutionKey(item,stage)
        const partial=item.stageOutputs.packageFailures?.storyboard
        if (!key || partial?.checkpointExecution!==key || key!==getStageExecutionKey(initialItem,stage)) return false
        const cost=buildStageCostPatch(item.stageStates.storyboard,{chargedCostCny:partial.failureCostCny})
        const interrupted={...partial,failure:message}
        const otherRunning=otherRunningStage(stage)
        const restored=restoreReviewedOutput(item,stage,key,interrupted,message,cost,!!otherRunning)
        nextOutputs.packageFailures={...nextOutputs.packageFailures,storyboard:interrupted}
        if (restored) nextOutputs.packageFallback=restored.stageOutputs.packageFallback
        nextStageStates.storyboard=restored?.stageStates.storyboard ?? {
          ...item.stageStates.storyboard,...cost,status:'failed',finishedAt:new Date().toISOString(),error:message,executionKey:null,taskIds:[],
        }
        if (!otherRunning) {
          nextCurrentStage=stage
          nextItemStatus=restored?'waiting_review':'failed'
          nextErrorMessage=restored?null:message
        }
        if (item.executionKey===key) clearExecutionKey=true
        itemChanged=true
        return true
      }
      // Reconcile every running stage against DB task status & orphaned-key state so no stage spins forever.
      for (const runningStage of WORKFLOW_STAGES) {
        if (nextStageStates[runningStage].status !== 'running') continue
        if (runningStage === 'video_gen') continue
        const stageTaskId = nextStageStates[runningStage].taskIds?.[0]
        const stageTask = stageTaskId ? dbTaskById.get(stageTaskId) : null
        const stageExecKey = getStageExecutionKey(item, runningStage)
        const isTextStage = !ASYNC_MEDIA_STAGES.has(runningStage)

        if (stageTask && (stageTask.status === TASK_STATUS.FAILED || stageTask.status === TASK_STATUS.CANCELED)) {
          const errMsg = stageTask.errorMessage || '任务执行失败或已取消，请重试。'
          if (recoverBoard(runningStage,errMsg)) continue
          itemChanged = true
          nextStageStates[runningStage] = {
            ...nextStageStates[runningStage],
            status: 'failed',
            finishedAt: new Date().toISOString(),
            error: errMsg,
            taskIds: [],
            executionKey: null,
          }
          const otherRunning = otherRunningStage(runningStage)
          if (item.executionKey && (item.stageStates[runningStage].executionKey === item.executionKey || !otherRunning)) {
            clearExecutionKey = true
          }
          if (!otherRunning) {
            nextCurrentStage = runningStage
            nextItemStatus = 'failed'
            nextErrorMessage = errMsg
          }
          continue
        }

        if (isTextStage) {
          const taskCompletedWithoutCommit = stageTask?.status === TASK_STATUS.COMPLETED
          const hasActiveTask = (nextStageStates[runningStage].taskIds || []).some(
            (tid) => isActiveTaskStatus(dbTaskById.get(tid)?.status),
          )
          const orphanedWithoutExecutionKey = !stageExecKey && !hasActiveTask
          if (taskCompletedWithoutCommit || orphanedWithoutExecutionKey) {
            if (recoverBoard(runningStage,'任务已结束，已保存的分段可重新校验。')) continue
            const hasPriorOutput = Boolean(nextOutputs[runningStage])
            const errMsg = hasPriorOutput
              ? '本次执行结果未写入（状态已中断），已保留上一版内容，请重新生成。'
              : '本次执行意外中断，请重新生成。'
            itemChanged = true
            nextStageStates[runningStage] = {
              ...nextStageStates[runningStage],
              status: 'failed',
              finishedAt: new Date().toISOString(),
              error: errMsg,
              taskIds: [],
              executionKey: null,
            }
            const otherRunning = otherRunningStage(runningStage)
            if (item.executionKey && (item.stageStates[runningStage].executionKey === item.executionKey || !otherRunning)) {
              clearExecutionKey = true
            }
            if (!otherRunning) {
              nextCurrentStage = runningStage
              nextItemStatus = 'failed'
              nextErrorMessage = errMsg
            }
            continue
          }
        }
      }

      const itemTimedOutStages = timedOutStages.get(item.id) || []
      for (const timeoutStage of itemTimedOutStages) {
        if (nextStageStates[timeoutStage].status !== 'running') continue
        if (timeoutStage !== 'asset_extraction' && timeoutStage !== 'video_gen') {
          if (getStageExecutionKey(initialItem,timeoutStage)!==getStageExecutionKey(item,timeoutStage)) continue
          if (timeoutStage==='storyboard' || timeoutStage==='script_rewrite') {
            const live = item.stageStates[timeoutStage].taskIds?.some(id=>liveTextWorker(timeoutStage,dbTaskById.get(id)))
            if (live) continue
          }
          if (isTimedOutStageExecution(item, timeoutStage)) {
            const recovery = buildTimeoutRecoveryPatch(item, timeoutStage)
            if (recoverBoard(timeoutStage,recovery.errorMessage)) continue
            itemChanged = true
            nextStageStates[timeoutStage] = recovery.stageStates[timeoutStage]
            const otherRunning = otherRunningStage(timeoutStage)
            if (item.executionKey && (item.stageStates[timeoutStage].executionKey === item.executionKey || !otherRunning)) {
              clearExecutionKey = true
            }
            if (!otherRunning) {
              nextCurrentStage = recovery.currentStage
              nextItemStatus = recovery.status
              nextErrorMessage = recovery.errorMessage
            }
          }
        } else {
          const runningTask = item.stageStates[timeoutStage].taskIds
            ?.map((taskId) => dbTaskById.get(taskId))
            .find((task) => task?.status === TASK_STATUS.QUEUED || task?.status === TASK_STATUS.PROCESSING)
          if (!runningTask) {
            const recovery = buildTimeoutRecoveryPatch(item, timeoutStage)
            itemChanged = true
            nextStageStates[timeoutStage] = recovery.stageStates[timeoutStage]
            const otherRunning = otherRunningStage(timeoutStage)
            if (item.executionKey && (item.stageStates[timeoutStage].executionKey === item.executionKey || !otherRunning)) {
              clearExecutionKey = true
            }
            if (!otherRunning) {
              nextCurrentStage = recovery.currentStage
              nextItemStatus = recovery.status
              nextErrorMessage = recovery.errorMessage
            }
          }
        }
      }

      pendingItem = {
        ...item,
        hasPendingAsyncTasks: false,
        currentStage: nextCurrentStage,
        status: nextItemStatus,
        errorMessage: nextErrorMessage,
        stageOutputs: nextOutputs,
        stageStates: nextStageStates,
        ...(clearExecutionKey ? { executionKey: null } : {}),
      }
      if (!itemChanged) return null
      return {
        currentStage: nextCurrentStage,
        status: nextItemStatus,
        stageStates: nextStageStates,
        stageOutputs: nextOutputs,
        errorMessage: nextErrorMessage,
        ...(clearExecutionKey ? { executionKey: null } : {}),
      }
    }, { workspaceOwnerId: params.workspaceOwnerId })
    if (updatedRow.revision !== initialItem.revision) anyItemChanged = true
    if (claimedDeferredAssetIds.length > 0 && pendingItem.stageOutputs.asset_extraction) {
      // BILL-044: Group Wave 2 deferred variants by their original Wave 1 requester and run inside withTaskQuotaContext
      // so the HTTP caller of /sync or /advance is never mis-billed for another teammate's deferred variants.
      const assetsById = new Map(pendingItem.stageOutputs.asset_extraction.items.map((a) => [a.id, a]))
      const groupedByPayer = new Map<string, string[]>()
      for (const assetId of claimedDeferredAssetIds) {
        const asset = assetsById.get(assetId)
        const wavePayerId = asset?.requestedByActorId || mappedRun.createdById || params.workspaceOwnerId
        const list = groupedByPayer.get(wavePayerId) || []
        list.push(assetId)
        groupedByPayer.set(wavePayerId, list)
      }
      for (const [wavePayerId, payerAssetIds] of groupedByPayer.entries()) {
        const waveTargetSet = new Set(payerAssetIds)
        try {
          const waveResult = await withTaskQuotaContext(
            params.workspaceOwnerId,
            { meta: { quotaUserId: wavePayerId } },
            () => submitStage3AssetImageTasks({
              workspaceOwnerId: params.workspaceOwnerId,
              actorId: wavePayerId,
              projectId: mappedRun.projectId,
              item: pendingItem,
              artifact: pendingItem.stageOutputs.asset_extraction!,
              modelConfig: mappedRun.modelConfig,
              assetItemIds: payerAssetIds,
              locale: 'zh',
            }),
          )
          const waveRow = await updateBatchItemWithRetry(initialItem.id, (latest) => {
            const current = mapBatchItemRow(latest)
            const currentS3 = current.stageOutputs.asset_extraction
            if (!currentS3) return null
            const mergedItems = currentS3.items.map((curAsset) => {
              if (!waveTargetSet.has(curAsset.id)) return curAsset
              const resAsset = waveResult.artifact.items.find((a) => a.id === curAsset.id)
              if (!resAsset) return curAsset
              if (!resAsset.toolboxAssetId || resAsset.toolboxAssetId === curAsset.toolboxAssetId) {
                return { ...curAsset, status: resAsset.status, awaitingSourceAsset: resAsset.awaitingSourceAsset ?? false, requestedByActorId: null, errorMessage: resAsset.errorMessage }
              }
              const resVer = resAsset.versions.at(-1)
              if (!resVer || curAsset.versions.some((v) => v.toolboxAssetId === resVer.toolboxAssetId)) return curAsset
              const versions = [...curAsset.versions, resVer]
              return {
                ...curAsset,
                status: resAsset.status,
                awaitingSourceAsset: false,
                requestedByActorId: null,
                toolboxAssetId: resAsset.toolboxAssetId,
                taskId: resAsset.taskId,
                errorMessage: resAsset.errorMessage,
                versions,
                selectedVersionIndex: versions.length - 1,
              }
            })
            const nextS3 = recomputeAssetsArtifactCounts({ ...currentS3, items: mergedItems })
            const anyWaveActive = nextS3.items.some((a) => a.status === 'queued' || a.status === 'processing' || a.awaitingSourceAsset === true)
            return {
              status: anyWaveActive ? 'running' : current.status,
              stageStates: {
                ...current.stageStates,
                asset_extraction: {
                  ...current.stageStates.asset_extraction,
                  status: anyWaveActive ? 'running' : current.stageStates.asset_extraction.status,
                  ...(anyWaveActive ? { startedAt: new Date().toISOString() } : {}),
                  taskIds: Array.from(new Set([...(current.stageStates.asset_extraction.taskIds || []), ...waveResult.taskIds])),
                  historicalTaskIds: Array.from(new Set([
                    ...(current.stageStates.asset_extraction.historicalTaskIds || []),
                    ...(current.stageStates.asset_extraction.taskIds || []),
                    ...waveResult.taskIds,
                  ])),
                },
              },
              stageOutputs: {
                ...current.stageOutputs,
                asset_extraction: nextS3,
              },
            }
          }, { workspaceOwnerId: params.workspaceOwnerId })
          pendingItem = mapBatchItemRow(waveRow)
          anyItemChanged = true
        } catch (waveError) {
          const waveMsg = waveError instanceof Error ? waveError.message : '自动触发变体图生图失败'
          const failRow = await updateBatchItemWithRetry(initialItem.id, (latest) => {
            const current = mapBatchItemRow(latest)
            const currentS3 = current.stageOutputs.asset_extraction
            if (!currentS3) return null
            const mergedItems = currentS3.items.map((curAsset) =>
              waveTargetSet.has(curAsset.id)
                ? { ...curAsset, status: 'failed' as const, awaitingSourceAsset: false, requestedByActorId: null, errorMessage: waveMsg }
                : curAsset,
            )
            const nextS3 = recomputeAssetsArtifactCounts({ ...currentS3, items: mergedItems })
            const anyWaveActive = nextS3.items.some((a) => a.status === 'queued' || a.status === 'processing' || a.awaitingSourceAsset === true)
            return {
              stageStates: {
                ...current.stageStates,
                asset_extraction: {
                  ...current.stageStates.asset_extraction,
                  status: anyWaveActive ? 'running' : 'waiting_review',
                },
              },
              stageOutputs: {
                ...current.stageOutputs,
                asset_extraction: nextS3,
              },
            }
          }, { workspaceOwnerId: params.workspaceOwnerId })
          pendingItem = mapBatchItemRow(failRow)
          anyItemChanged = true
        }
      }
    }
    updatedItemsForPendingCheck.push(pendingItem)
  }

  if (anyItemChanged) await recomputeBatchRunSummary(run.id)
  return {
    changed: anyItemChanged,
    hasPendingAsyncTasks: hasBatchRunPendingAsyncTasks(updatedItemsForPendingCheck),
  }
}

// ============================================================
// Public Stage Execution, Asset & Take Operations, Trial & AI Refine
// ============================================================

export type RunBatchItemStageParams = {
  onChunk?: (index:number,total:number) => Promise<void>
  onPackageRequest?: (action:string, index:number, limit:number) => Promise<void>
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  itemId: string
  stage: WorkflowStage
  skillIdOverride?: string | null
  skillSlugOverride?: string | null
  stageParamsOverride?: StageParams | null
  forceRerun?: boolean
  regenerateAll?: boolean
  shotIds?: string[]
  shotOverrides?: Record<string, VideoGenShotOverride>
  pastedScript?: string | null
  targetStage?: WorkflowStage | null
  sourceVideoMaterialId?: string | null
  sourceVideoStorageKey?: string | null
  sourceVideoUrl?: string | null
  sourceVideoFileName?: string | null
  sourceVideoDurationSec?: number | null
  locale?: 'zh' | 'en'
  refinementSource?: string
  expectedRevision?: number
  executionKey?: string
  taskId?: string
}

export type RunBatchItemStageResult = {
  attemptError?: string
  item: BatchItemDTO
  run: BatchRunDTO
  stage: WorkflowStage
  outcome: 'completed' | 'waiting_review' | 'failed' | 'running' | 'skipped'
}

function createWorkflowExecutionKey(): string {
  return `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

export async function runBatchItemStage(params: RunBatchItemStageParams): Promise<RunBatchItemStageResult> {
  if (!isWorkflowStage(params.stage)) {
    throw new ApiError('INVALID_PARAMS', { message: `无效的阶段标识：${String(params.stage)}` })
  }
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  const run = mapBatchRunRow(runRow)
  let item = (run.items || []).find((entry) => entry.id === params.itemId)
  if (!item) throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  const isWorkerExecution = Boolean(params.executionKey && params.taskId)

  if (isWorkerExecution) {
    if (!matchesStageExecutionKey(item, params.stage, params.executionKey) || item.stageStates[params.stage].status !== 'running') {
      console.warn('[batch-workflow] stage worker skipped at entry', {
        itemId: item.id,
        stage: params.stage,
        expectedExecutionKey: params.executionKey,
        currentItemExecutionKey: item.executionKey ?? null,
        currentStageExecutionKey: item.stageStates[params.stage].executionKey ?? null,
        currentStageStatus: item.stageStates[params.stage].status,
      })
      return { item, run, stage: params.stage, outcome: 'skipped' }
    }
    const taskId = item.stageStates[params.stage].taskIds?.[0]
    if (taskId && taskId !== params.taskId) return { item, run, stage: params.stage, outcome: 'skipped' }
  }

  if (params.stage === 'video_gen') {
    const previous = item.stageOutputs.video_gen
    const hasReady = previous?.shots.some((shot) => shot.takes.some((take) => take.status === 'ready'))
    if (hasReady && !(params.shotIds && params.shotIds.length > 0) && params.regenerateAll !== true) {
      throw new ApiError('INVALID_PARAMS', { message: '已有可用视频时默认不重复扣费；请用 shotIds 指定重抽镜头，或显式 regenerateAll: true 全量重抽。' })
    }
  }

  let expectedRev = params.expectedRevision
  if (params.stage === 'script_analysis' && (
    params.pastedScript !== undefined || params.sourceVideoMaterialId !== undefined
    || params.sourceVideoStorageKey !== undefined || params.sourceVideoUrl !== undefined
    || params.sourceVideoFileName !== undefined || params.sourceVideoDurationSec !== undefined
  )) {
    const hasIncomingVideo = Boolean(cleanText(params.sourceVideoMaterialId)
      || cleanText(params.sourceVideoStorageKey) || cleanText(params.sourceVideoUrl))
    const switchingToPastedScript = params.pastedScript !== undefined && Boolean(cleanText(params.pastedScript)) && !hasIncomingVideo
    let verifiedVideoBinding: {
      sourceVideoMaterialId: string
      sourceVideoStorageKey: string | null
      sourceVideoUrl: string | null
      sourceVideoFileName?: string | null
    } | null = null
    if (hasIncomingVideo && !switchingToPastedScript) {
      const incomingMaterialId = cleanText(params.sourceVideoMaterialId)
      const incomingStorageKey = cleanText(params.sourceVideoStorageKey)
      const workspaceUsers = typeof prisma.user?.findMany === 'function'
        ? await prisma.user.findMany({
            where: workspaceUserWhere(params.workspaceOwnerId),
            select: { id: true },
          })
        : []
      const workspaceUserIds = Array.from(new Set([params.workspaceOwnerId, ...workspaceUsers.map((u) => u.id)]))
      const mat = incomingMaterialId
        ? await prisma.frameosMaterial.findFirst({
            where: { id: incomingMaterialId, userId: { in: workspaceUserIds }, deletedAt: null },
            select: { id: true, storageKey: true, resultUrl: true, title: true },
          })
        : incomingStorageKey
          ? await prisma.frameosMaterial.findFirst({
              where: { storageKey: incomingStorageKey, userId: { in: workspaceUserIds }, deletedAt: null },
              select: { id: true, storageKey: true, resultUrl: true, title: true },
            })
          : null
      if (!mat) {
        throw new ApiError('FORBIDDEN', {
          message: '源视频不存在或不属于当前工作区，请重新从素材库选择或上传。',
        })
      }
      verifiedVideoBinding = {
        sourceVideoMaterialId: mat.id,
        sourceVideoStorageKey: mat.storageKey || null,
        sourceVideoUrl: mat.resultUrl || null,
        sourceVideoFileName: cleanText(params.sourceVideoFileName) || mat.title || null,
      }
    }
    const nextInput = normalizeBatchItemInputPayload({
      ...item.inputPayload,
      ...(switchingToPastedScript ? {
        sourceType: 'pasted_script' as const,
        pastedScript: params.pastedScript,
        skipVideoAnalysis: true,
        sourceVideoMaterialId: null,
        sourceVideoStorageKey: null,
        sourceVideoUrl: null,
        sourceVideoFileName: null,
        sourceVideoDurationSec: null,
      } : verifiedVideoBinding ? {
        sourceType: 'video' as const,
        pastedScript: null,
        skipVideoAnalysis: false,
        sourceVideoMaterialId: verifiedVideoBinding.sourceVideoMaterialId,
        sourceVideoStorageKey: verifiedVideoBinding.sourceVideoStorageKey,
        sourceVideoUrl: verifiedVideoBinding.sourceVideoUrl,
        ...(verifiedVideoBinding.sourceVideoFileName ? { sourceVideoFileName: verifiedVideoBinding.sourceVideoFileName } : {}),
        sourceVideoDurationSec: params.sourceVideoDurationSec ?? null,
      } : params.pastedScript !== undefined ? {
        pastedScript: params.pastedScript,
        skipVideoAnalysis: Boolean(params.pastedScript && !hasIncomingVideo),
      } : {}),
      ...(params.sourceVideoFileName !== undefined && !switchingToPastedScript ? { sourceVideoFileName: params.sourceVideoFileName } : {}),
      ...(params.sourceVideoDurationSec !== undefined && !switchingToPastedScript ? { sourceVideoDurationSec: params.sourceVideoDurationSec } : {}),
    })
    const inputRow = isWorkerExecution
      ? await updateBatchItemWithRetry(item.id, (latest) => ({ inputPayload: normalizeBatchItemInputPayload({ ...asRecord(latest.inputPayload), ...nextInput }) }), { workspaceOwnerId: params.workspaceOwnerId })
      : await updateBatchItemForUser({
          itemId: item.id,
          expectedRevision: expectedRev ?? item.revision ?? 0,
          patch: { inputPayload: nextInput },
          workspaceOwnerId: params.workspaceOwnerId,
        })
    item = mapBatchItemRow(inputRow)
    if (!isWorkerExecution && typeof expectedRev === 'number') {
      expectedRev = item.revision
    }
  }

  const stageConfig = run.templateSnapshot.stages.find((entry) => entry.stage === params.stage) || {
    stage: params.stage,
    label: WORKFLOW_STAGE_META[params.stage].label,
    skillSlug: '',
    gateMode: WORKFLOW_STAGE_META[params.stage].defaultGateMode,
    enabled: true,
  }
  if (stageConfig.enabled === false) {
    const skippedRow = await updateBatchItemWithRetry(item.id, (latest) => {
      const current = mapBatchItemRow(latest)
      const nextStage = getNextWorkflowStage(params.stage, run.templateSnapshot.stages)
      return {
        currentStage: nextStage || params.stage,
        status: nextStage ? 'queued' : 'completed',
        stageStates: {
          ...current.stageStates,
          [params.stage]: { ...current.stageStates[params.stage], status: 'skipped', finishedAt: new Date().toISOString(), stale: false, staleReason: null },
        },
      }
    }, { workspaceOwnerId: params.workspaceOwnerId })
    return { item: mapBatchItemRow(skippedRow), run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'skipped' }
  }

  const selectedSource = stageSource(run.templateSnapshot.stageParams, params.stage)
  let packageRequest = asRecord(params.stageParamsOverride).packageAgentV2
  // A request-scoped copy keeps concurrent tasks from sharing a package session.
  let skill = stageUsesWorkflowSkill(params.stage)
    ? await resolveWorkflowSkill({
        workspaceOwnerId: params.workspaceOwnerId,
        skillId: params.skillIdOverride ?? stageConfig.skillId,
        skillSlug: params.skillSlugOverride ?? (params.skillIdOverride ? undefined : stageConfig.skillSlug),
        track: run.track,
        stage: params.stage,
      })
    : null
  skill = selectSkillSource(skill, selectedSource)
  const manual = run.runMode === 'gated' && stageConfig.gateMode === 'manual_review'
  const change = asRecord(params.stageParamsOverride).refinementChange as RefinementChange | undefined
  const refine = asRecord(packageRequest).refine as RefineRequest | undefined
  const autoRefine = asRecord(packageRequest).autoRefine === true
  if(autoRefine && requiresPacingReview(skill)) throw new ApiError('INVALID_PARAMS',{message:'请先生成并确认片段编排，再选择已保存镜头进行精细化。'})
  if (change !== undefined || refine !== undefined || autoRefine) {
    if (params.stage !== 'storyboard' || !manual || !skill || selectedSource === 'system_prompt' || params.skillSlugOverride || params.skillIdOverride ||
        (!isWorkerExecution && expectedRev !== (item.revision ?? 0))) {
      throw new ApiError('INVALID_PARAMS', {message:'仅可操作当前已保存的分镜版本和绑定安装包。'})
    }
    if (change !== undefined) {
      if (isWorkerExecution || packageRequest !== undefined) throw new ApiError('INVALID_PARAMS')
      const updated = await editRefinement(item,skill,change,params.workspaceOwnerId)
      return { item:updated, run:{...run,items:run.items?.map(i => i.id === updated.id ? updated : i)}, stage:params.stage, outcome:change.action === 'cancel' ? 'running' : 'waiting_review' }
    }
    try {
      fullRefinementPrompt(skill)
      if (refine !== undefined) {
        checkRefinement(item,skill,refine,isWorkerExecution)
        if (autoRefine || asRecord(packageRequest).limit !== refine.ids.length) throw Error('精细化预算与选择不符。')
      }
    } catch (error) { throw new ApiError('INVALID_PARAMS',{message:String(error)}) }
  }
  // Resolve once at submission. A worker must not silently upgrade a previously queued task.
  if (!isWorkerExecution && packageRequest === undefined && skill?.skillPackage &&
    stageEngine(skill, params.stage, selectedSource, manual) === 'package_agent') {
    const paths = requiredReferences(
      skill.skillPackage.instructions || skill.skillPackage.files['SKILL.md'] || '',
      skill.skillPackage.files,
      params.stage,
    )
    packageRequest = { id: skill.id, version: skill.version, limit: 16, paths, instruction: '' }
  }
  const executionEngine = packageRequest !== undefined ? 'package_agent' as const
    : selectedSource === 'system_prompt' ? 'system_prompt' as const : 'legacy' as const
  const reviewInput = asRecord(params.stageParamsOverride).reviewSavedRewrite
  const revisionInput = asRecord(params.stageParamsOverride).reviseSavedRewrite
  const revise = revisionInput !== undefined
  const boardInput = asRecord(packageRequest).boardCheck
  const reviewOnly = reviewInput !== undefined || boardInput !== undefined || refine !== undefined
  const resume = asRecord(packageRequest).resume === true
  const previousPackage = resume
    ? item.stageOutputs.packageFailures?.[params.stage] ?? (item.stageOutputs.packageFallback?.[params.stage] && !item.stageOutputs.packageReports?.[params.stage]?.failure ? undefined : (isWorkerExecution || item.stageStates[params.stage].status === 'failed') ? item.stageOutputs.packageReports?.[params.stage] : undefined)
    : item.stageOutputs.packageReports?.[params.stage]
  if (!isWorkerExecution && asRecord(packageRequest).serverMaterials === true) {
    packageRequest = serverMaterials(skill, params.stage, selectedSource, manual, item, asRecord(packageRequest), previousPackage)
  }
  if (resume && (reviewOnly || !previousPackage || selectedSource === 'system_prompt' || item.stageStates[params.stage].stale ||
      (!isWorkerExecution && !['failed','waiting_review'].includes(item.stageStates[params.stage].status)))) {
    throw new ApiError('INVALID_PARAMS',{message:'没有当前版本可续跑的安装包任务。'})
  }
  if (revise && !reviewOnly) throw new ApiError('INVALID_PARAMS', { message: '定向修订需要绑定当前剧本版本。' })
  if (boardInput !== undefined) {
    const opts=asRecord(packageRequest)
    if (params.stage!=='storyboard' || !manual || !skill || selectedSource==='system_prompt' || reviewInput!==undefined || revise || opts.planBoard || opts.steps || opts.replyTo || opts.reuse || opts.resume || opts.limit!==(asRecord(boardInput).targets ? 2 : 1)) throw new ApiError('INVALID_PARAMS',{message:'分镜复核不能与生成或其他操作合并。'})
    if (!isWorkerExecution) {
      try { checkBoardRequest(boardInput,item,skill.id,skill.version,false) }
      catch(error) {throw new ApiError('INVALID_PARAMS',{message:String(error)})}
    }
  }
  if (reviewInput !== undefined && !isWorkerExecution) {
    if (revise) {
      const budget = asRecord(revisionInput).recheck === true ? 1 : 2
      if (Number(asRecord(packageRequest).limit) < budget) throw new ApiError('INVALID_PARAMS', { message: `本次需要 ${budget} 次请求预算。` })
      try { revisionPlan(item, revisionInput) }
      catch (error) { throw new ApiError('INVALID_PARAMS', { message: String(error) }) }
    }
    const saved = item.stageOutputs.script_rewrite
    const previous = item.stageOutputs.packageReports?.script_rewrite
    if (params.stage !== 'script_rewrite' || !manual || executionEngine !== 'package_agent' || selectedSource === 'system_prompt' ||
      !saved?.scenes?.length || !sourceText(item) || previous?.question || !previous || previous.skillId !== skill?.id || previous.version !== skill.version ||
      item.stageStates.script_rewrite.status !== 'waiting_review' || item.stageStates.script_rewrite.stale ||
      reviewInput !== reviewKey(sourceText(item), saved)) {
      throw new ApiError('INVALID_PARAMS', { message: '仅能复核当前安装包生成的待审核稿，请刷新后确认版本。' })
    }
  }
  if (skill && packageRequest !== undefined) skill = { ...skill }
  if (!isWorkerExecution && packageRequest !== undefined) {
    if (run.runMode !== 'gated' || stageConfig.gateMode !== 'manual_review') {
      throw new ApiError('INVALID_PARAMS', { message: '安装包 Agent 仅支持人工审核阶段。' })
    }
    try {
      const prepared = preparePackageSession(skill, params.stage, packageRequest, params.actorId, previousPackage, item)
      if (prepared?.audit.reuse) resolveReuse(item,prepared.audit.reuse)
      if (prepared?.audit.steps && reviewOnly) throw Error('复核不能同时启动准备步骤。')
    }
    catch (error) { throw new ApiError('INVALID_PARAMS', { message: String(error) }) }
  }
  const mergedStageParams = {
    ...asRecord(skill?.modelPreferences?.defaultStageParams),
    ...asRecord(stageConfig.options),
    ...asRecord(run.templateSnapshot.stageParams?.[params.stage]),
    ...asRecord(params.stageParamsOverride),
  }
  if(params.stage==='storyboard' && mergedStageParams.boardMode!==undefined && !['strict','director','free'].some(mode=>mode===mergedStageParams.boardMode)) throw new ApiError('INVALID_PARAMS',{message:'无效的分镜编排模式。'})
  delete mergedStageParams.packageAgentV2
  // Check the exact runtime model before queueing, preparation, or any billable request.
  if(params.stage==='storyboard' && !reviewOnly) {
    const src=activeRewrite(item) ? undefined : boardSource(item)
    const pacingParams = mergedStageParams as StoryboardStageParams
    const invalid = pacingError(pacingParams)
    if (invalid) throw new ApiError('INVALID_PARAMS',{message:invalid})
    if(src?.groupIssue) throw new ApiError('INVALID_PARAMS',{message:src.groupIssue})
    if(src?.beats?.some(b=>b.cuts?.length) || pacingParams.clipStrategy==='range' || pacingParams.boardTargetSec != null) {
      const viewer={workspaceOwnerId:params.workspaceOwnerId,actorId:params.actorId,userId:params.actorId}
      const resolved=await resolveValidatedModelForStage({...viewer,requestedModelKey:run.modelConfig.videoModelKey,type:'video'})
      const caps=resolveVideoCapabilitiesSummary(resolveEffectiveRuntimeVideoModelKey(resolved,viewer))
      const ceiling=resolveSkillAwareStage4MaxShotDuration(caps,mergedStageParams as StoryboardStageParams,skill)
      const available=caps.durationRange.allowed.filter(d=>d<=ceiling)
      const conflict=pacingError({...pacingParams,boardMode:modeFor(item,pacingParams.boardMode)},available) || (modeFor(item,pacingParams.boardMode)==='strict' && groupedConflict(src,Math.max(0,...available)))
      if(conflict) throw new ApiError('INVALID_PARAMS',{message:conflict})
    }
  }
  const contextKey = packageRequest !== undefined && !reviewOnly ? packageContextKey({
    actor:params.actorId, item:item.id, stage:params.stage, params:mergedStageParams,
    models:run.modelConfig, stageModel:stageConfig.modelKey, preferences:skill?.modelPreferences,
    inputs:item.inputPayload, analysis:item.stageOutputs.script_analysis,
    script:params.stage !== 'script_rewrite' ? item.stageOutputs.script_rewrite : undefined,
    assets:params.stage === 'storyboard' ? item.stageOutputs.asset_extraction : undefined,
  }) : undefined
  if (!isWorkerExecution && resume && previousPackage?.contextKey && previousPackage.contextKey !== contextKey) {
    throw new ApiError('INVALID_PARAMS',{message:'输入或配置发生变化，不能复用上次任务。'})
  }
  if (!isWorkerExecution && params.stage === 'video_gen' && params.shotIds && params.shotIds.length > 0) {
    return await runTargetedStage5VideoGen({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      run,
      item,
      stageConfig,
      mergedStageParams: mergedStageParams as VideoGenStageParams,
      stageParamsOverride: (params.stageParamsOverride as VideoGenStageParams | null | undefined) ?? null,
      regenerateAll: params.regenerateAll,
      shotIds: params.shotIds,
      shotOverrides: params.shotOverrides,
      expectedRevision: expectedRev,
      locale: params.locale || 'zh',
    })
  }
  let startedAtIso = isWorkerExecution
    ? (item.stageStates[params.stage].startedAt || new Date().toISOString())
    : new Date().toISOString()
  let executionKey = isWorkerExecution
    ? (params.executionKey || getStageExecutionKey(item, params.stage))
    : getStageExecutionKey(item, params.stage)

  if (!isWorkerExecution) {
    if (typeof expectedRev === 'number' && expectedRev !== (item.revision ?? 0)) {
      throw new ApiError('STALE_REVISION', {
        message: '工作流条目已被更新，请刷新后重试。',
        itemId: item.id,
        expectedRevision: expectedRev,
      })
    }
    const previousTaskIds = item.stageStates[params.stage].taskIds || []
    const existingStageExecKey = getStageExecutionKey(item, params.stage)
    if (item.stageStates[params.stage].status === 'running') {
      // BILL-048: Never treat empty taskIds as terminal (S5/async submission holds executionKey before writing taskIds);
      // and check ALL previousTaskIds so 1 failed shot does not unlock duplicate submission of still-running shots.
      let taskTerminalOrMissing = !existingStageExecKey
      if (previousTaskIds.length > 0) {
        const previousTasks = typeof prisma.task?.findMany === 'function'
          ? await prisma.task.findMany({
              where: { id: { in: previousTaskIds } },
              select: { id: true, status: true, heartbeatAt:true },
            })
          : []
        if (previousTasks.some(t=>liveTextWorker(params.stage,t))) throw new ApiError('STAGE_ALREADY_RUNNING',{message:'后台仍在生成，请等待当前任务结束。'})
        const hasActiveTask = previousTasks.some(
          (t) => t.status === TASK_STATUS.QUEUED || t.status === TASK_STATUS.PROCESSING,
        )
        const hasActiveVideoTake = params.stage === 'video_gen' && Boolean(
          item.stageOutputs.video_gen?.shots.some((s) =>
            s.takes.some((t) => (t.status === 'queued' || t.status === 'processing') && !isTakeSubmissionTimedOut(t)),
          ),
        )
        taskTerminalOrMissing = !hasActiveTask && !(hasActiveVideoTake && previousTasks.length === 0)
      } else if (
        params.stage === 'video_gen'
        && item.stageOutputs.video_gen?.shots.some((s) =>
          s.takes.some((t) => (t.status === 'queued' || t.status === 'processing') && !isTakeSubmissionTimedOut(t)),
        )
      ) {
        taskTerminalOrMissing = false
      }
      if (!taskTerminalOrMissing && !isTimedOutStageExecution(item, params.stage)) {
        throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该条目当前环节正在执行，请等待完成。', itemId: item.id })
      }
      const recovered = await updateBatchItemWithRetry(item.id, (latest) => {
        const current = mapBatchItemRow(latest)
        const currentStageKey = getStageExecutionKey(current, params.stage)
        const canRecover = currentStageKey === existingStageExecKey && current.stageStates[params.stage].status === 'running'
          && (taskTerminalOrMissing || !currentStageKey || isTimedOutStageExecution(current, params.stage))
        if (!canRecover) return null
        const recovery = buildTimeoutRecoveryPatch(current, params.stage)
        const otherRunning = WORKFLOW_STAGES.some(
          (entry) => entry !== params.stage && current.stageStates[entry].status === 'running',
        )
        return {
          stageStates: recovery.stageStates,
          ...(otherRunning
            ? {}
            : {
                currentStage: recovery.currentStage,
                status: recovery.status,
                errorMessage: recovery.errorMessage,
              }),
          ...(!otherRunning || current.executionKey === currentStageKey ? { executionKey: null } : {}),
        }
      }, { workspaceOwnerId: params.workspaceOwnerId })
      item = mapBatchItemRow(recovered)
      if (getStageExecutionKey(item, params.stage) && item.stageStates[params.stage].status === 'running') {
        throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该条目当前环节正在执行，请等待完成。', itemId: item.id })
      }
    }
    executionKey = createWorkflowExecutionKey()
    startedAtIso = new Date().toISOString()
    const preserveExistingTaskIds = params.stage === 'video_gen' && Boolean(params.shotIds && params.shotIds.length > 0)
      ? (item.stageStates[params.stage].taskIds || [])
      : []
    const expectedRevision = item.revision ?? 0
    const queuedRow = await updateBatchItemForUser({
      itemId: item.id,
      expectedRevision,
      workspaceOwnerId: params.workspaceOwnerId,
      patch: {
        status: 'running',
        currentStage: params.stage,
        errorMessage: null,
        executionKey,
        ...(executionEngine === 'package_agent' ? keepReviewedOutput(item,params.stage,executionKey) : {}),
        stageStates: {
          ...item.stageStates,
          [params.stage]: {
            ...item.stageStates[params.stage],
            status: 'running',
            executionKey,
            ...(params.stage !== 'video_gen' ? { executionEngine } : {}),
            skillSlug: skill?.slug || '',
            skillId: skill?.id ?? null,
            skillName: skill?.name ?? null,
            skillVersion: skill?.version ?? 1,
            startedAt: startedAtIso,
            finishedAt: null,
            ...(params.stage==='storyboard' ? {storyboardProgressAt:null} : {}),
            ...(reviewOnly ? {} : { attempt: 0, qcStatus: undefined, qcReport: undefined, modelKey: undefined }),
            taskIds: preserveExistingTaskIds,
            historicalTaskIds: Array.from(new Set([
              ...(item.stageStates[params.stage].historicalTaskIds || []),
              ...(item.stageStates[params.stage].taskIds || []),
            ])),
            error: null,
          },
        },
      },
    })
    item = mapBatchItemRow(queuedRow)
    try {
      if (params.stage !== 'video_gen') {
        const submitted = await submitTaskForWorkflowActor({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          submitParams: {
            locale: params.locale || 'zh',
            projectId: run.projectId,
            type: TASK_TYPE.WORKFLOW_STAGE_RUN,
            targetType: 'BatchItem',
            targetId: item.id,
            payload: {
              batchRunId: run.id,
              itemId: item.id,
              stage: params.stage,
              executionKey,
              actorId: params.actorId,
              skillIdOverride: params.skillIdOverride || null,
              skillSlugOverride: params.skillSlugOverride || null,
              stageParamsOverride: packageRequest !== undefined
                ? { ...asRecord(params.stageParamsOverride), packageAgentV2: packageRequest }
                : params.stageParamsOverride || null,
              ...(refine || autoRefine ? {refinementSource:refinementKey(item)} : {}),
              targetStage: params.targetStage || null,
              personalOwnerId: params.actorId,
            },
            dedupeKey: `${TASK_TYPE.WORKFLOW_STAGE_RUN}:${item.id}:${executionKey}`,
            maxAttempts: 1,
          },
        })
        const taskRow = await updateBatchItemWithRetry(item.id, (latest) => {
          const current = mapBatchItemRow(latest)
          if (!matchesStageExecutionKey(current, params.stage, executionKey)) return null
          return { stageStates: { ...current.stageStates, [params.stage]: { ...current.stageStates[params.stage], taskIds: [submitted.taskId] } } }
        }, { workspaceOwnerId: params.workspaceOwnerId })
        item = mapBatchItemRow(taskRow)
        return { item, run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'running' }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedRow = await updateBatchItemWithRetry(item.id, (latest) => {
        const current = mapBatchItemRow(latest)
        if (!matchesStageExecutionKey(current, params.stage, executionKey)) return null
        const otherRunning = WORKFLOW_STAGES.some(
          (entry) => entry !== params.stage && current.stageStates[entry].status === 'running',
        )
        const restored = restoreReviewedOutput(current,params.stage,executionKey,undefined,message,{},otherRunning)
        if (restored) return restored
        return {
          ...(otherRunning ? {} : { currentStage: params.stage, status: 'failed', errorMessage: message }),
          ...(current.executionKey === executionKey ? { executionKey: null } : {}),
          stageStates: {
            ...current.stageStates,
            [params.stage]: {
              ...current.stageStates[params.stage],
              status: 'failed',
              finishedAt: new Date().toISOString(),
              error: message,
              executionKey: null,
            },
          },
        }
      }, { workspaceOwnerId: params.workspaceOwnerId })
      const failedItem = mapBatchItemRow(failedRow)
      return { item: failedItem, run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'failed' }
    }
  }

  const startedAtMs = Date.parse(startedAtIso)
  const executionMeta: WorkflowStageExecutionMeta = {}
  try {
    if (packageRequest !== undefined && (run.runMode !== 'gated' || stageConfig.gateMode !== 'manual_review')) {
      throw new Error('阶段审核模式已变化，安装包任务已停止。')
    }
    const session = preparePackageSession(skill, params.stage, packageRequest, params.actorId, previousPackage, item)
    if (session) {
      if (resume && session.audit.contextKey && session.audit.contextKey !== contextKey) throw Error('输入或配置发生变化，已停止续跑。')
      session.audit.contextKey = contextKey
      let lastBoardProgress = Date.parse(startedAtIso) || 0
      session.onRequest = params.stage !== 'storyboard' ? params.onPackageRequest : async (action,index,limit)=>{
        await params.onPackageRequest?.(action,index,limit)
        // A serial board may run for much longer than the inactivity timeout.
        // Throttle simultaneous requests from the default parallel path.
        const now=Date.now()
        if (now-lastBoardProgress < 15000) return
        lastBoardProgress=now
        const row=await updateBatchItemWithRetry(item.id,latest=>{
          const current=mapBatchItemRow(latest), state=current.stageStates.storyboard
          if (!matchesStageExecutionKey(current,'storyboard',executionKey) || state.status!=='running') return null
          return {stageStates:{...current.stageStates,storyboard:{...state,storyboardProgressAt:new Date(now).toISOString()}}}
        },{workspaceOwnerId:params.workspaceOwnerId})
        const current=mapBatchItemRow(row)
        if (!matchesStageExecutionKey(current,'storyboard',executionKey) || current.stageStates.storyboard.status!=='running') throw new PackageResumeError('分镜任务已切换，未继续请求。')
      }
      let checkpoint = Promise.resolve()
      session.onChunk = params.stage !== 'storyboard' ? params.onChunk : async (index,total) => {
        // Serialize snapshots so a late write cannot erase another completed batch.
        checkpoint = checkpoint.then(async () => {
          const row=await updateBatchItemWithRetry(item.id,latest=>{
            const current=mapBatchItemRow(latest), state=current.stageStates.storyboard
            if (!matchesStageExecutionKey(current,'storyboard',executionKey) || state.status!=='running') return null
            const snapshot=structuredClone(session.audit)
            snapshot.failureCostCny=buildStageCostPatch(state,executionMeta).costCny
            return {
              stageStates:{...current.stageStates,storyboard:{...state,storyboardProgressAt:new Date().toISOString()}},
              stageOutputs:{...current.stageOutputs,packageFailures:{...current.stageOutputs.packageFailures,storyboard:snapshot}},
            }
          },{workspaceOwnerId:params.workspaceOwnerId})
          if (!matchesStageExecutionKey(mapBatchItemRow(row),'storyboard',executionKey)) throw new PackageResumeError('任务已切换，停止保存分段。')
        })
        await checkpoint
        await params.onChunk?.(index,total)
      }
      if (params.stage==='storyboard' && executionKey && !reviewOnly) session.audit.checkpointExecution=executionKey
      if (session.audit.reuse) resolveReuse(item,session.audit.reuse)
    }
    const runRefinement = async (source: StoryboardArtifact) => {
      if (!session || !skill || !executionKey || !item || refinementKey(item) !== params.refinementSource) throw Error('分镜输入发生变化，未发起精细化。')
      const batch = startRefinement(executionKey, item, source, skill, refine)
      const store = refinementStore(item,batch,params.workspaceOwnerId)
      if (!await store.begin()) return false
      try {
        const priority = resolveStageLlmModelPriority({stageModelOverride:stageConfig.modelKey,userSelectedTextModelKey:run.modelConfig.textModelKey,
          platformDefaultLlmModelKey:resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(),'llm',{userId:params.actorId,actorId:params.actorId,workspaceOwnerId:params.workspaceOwnerId}),skillLlmModelKey:skill.modelPreferences?.llmModelKey})
        await refineShots({ batch, item, skill, script:activeRewrite(item) ?? boardSource(item) ?? sourceText(item),
          model:run.modelConfig, reuse: refine ? item.stageOutputs.packageReports?.storyboard?.reuse : session.audit.reuse,
          claim:store.claim, save:store.save,
          call:async (systemPrompt,userPrompt,index) => {
            const action = 'batch-workflow.storyboard.refine_shot'
            await session.onRequest?.(action,index,batch.entries.length)
            try {
              const response = await callWorkflowLlmJson({workspaceOwnerId:params.workspaceOwnerId,actorId:params.actorId,projectId:run.projectId,action,
                modelKey:priority.requestedModelKey,explicitModel:priority.explicitRequested,temperature:0.2,packageTextOnly:true,enableSkillTools:false,
                boardRequest:{stopped:false},systemPrompt,userPrompt,maxTokens:8000})
              if (response.usage) executionMeta.usage=addUsage(executionMeta.usage,response.usage)
              addChargedCost(executionMeta,response.chargedCostCny)
              return {text:String(response.json.text),model:response.modelKey,cost:response.chargedCostCny,truncated:response.truncated}
            } catch (error) { recordPackageErrorUsage(executionMeta,error); throw error }
          },
        })
      } finally { await store.finish() }
      return true
    }
    if (refine !== undefined) {
      if (!await runRefinement(item.stageOutputs.storyboard!)) return {item,run,stage:params.stage,outcome:'skipped'}
      const row = await updateBatchItemWithRetry(item.id,latest => {
        const current = mapBatchItemRow(latest), state = current.stageStates.storyboard
        if (state.status !== 'running' || !matchesStageExecutionKey(current,'storyboard',executionKey)) return null
        return {
          ...(WORKFLOW_STAGES.some(s=>s!=='storyboard' && current.stageStates[s].status==='running') ? {} : {status:'waiting_review' as const,currentStage:'storyboard' as const}),
          ...(current.executionKey===executionKey ? {executionKey:null} : {}),
          stageStates:{...current.stageStates,storyboard:{...state,status:'waiting_review' as const,executionKey:null,finishedAt:new Date().toISOString(),durationMs:Date.now()-startedAtMs,...buildStageCostPatch(state,executionMeta)}},
        }
      },{workspaceOwnerId:params.workspaceOwnerId})
      return {item:mapBatchItemRow(row),run:(await recomputeBatchRunSummary(run.id))||run,stage:params.stage,outcome:'waiting_review'}
    }
    if (boardInput !== undefined && session && skill) {
      const previous=item.stageOutputs.boardReview
      const review:BoardReview={key:boardKey(item),createdAt:new Date().toISOString(),skillId:skill.id,version:skill.version,checks:[],calls:0,raw:[]}
      try {
        const request=checkBoardRequest(boardInput,item,skill.id,skill.version,true)
        const shots=item.stageOutputs.storyboard!.shots
        const source=buildStage4UpstreamUnits({s2:activeRewrite(item),s1:boardSource(item)}).upstreamUnits.map(compactStage4UnitPayload)
        if (!source.length) throw Error('没有可核对的上游分场。')
        const generation=item.stageOutputs.packageReports?.storyboard
        const {selected,config}=resolveReuse(item,generation?.reuse)
        const assets=selected.map(a=>({id:a.id,name:a.name,role:config.roles[a.id],kind:a.kind}))
        const priority=resolveStageLlmModelPriority({stageModelOverride:stageConfig.modelKey,userSelectedTextModelKey:run.modelConfig.textModelKey,
          platformDefaultLlmModelKey:resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(),'llm',{userId:params.actorId,actorId:params.actorId,workspaceOwnerId:params.workspaceOwnerId}),skillLlmModelKey:skill.modelPreferences?.llmModelKey})
        const call=async (step:string,rule:string,board:typeof shots,targets?:unknown)=>{
          const systemPrompt=[session.prompt,cleanVideoRule,'本轮只做分镜审核或修订，禁止调用工具。仅按以下 JSON 契约返回。',rule].join('\n')
          const userPrompt=JSON.stringify({source,assets,targets,plan:generation?.directions,boundaries:generation?.boundaries,warnings:currentBoardWarnings(item,board),
            shots:board.map(({shotIndex,sceneIndex,sceneEndIndex,durationSec,shotType,cameraMovement,videoPrompt,referencedAssetIds,negativeConstraints})=>({shotIndex,sceneIndex,sceneEndIndex,durationSec,shotType,cameraMovement,videoPrompt,referencedAssetIds,negativeConstraints}))})
          if (review.calls>=session.audit.limit || systemPrompt.length+userPrompt.length>400000) throw Error('分镜复核超过请求或上下文上限，未发送本次请求。')
          const action=`batch-workflow.storyboard.${step}`
          await session.onRequest?.(action,++review.calls,session.audit.limit)
          const response=await callWorkflowLlmJson({workspaceOwnerId:params.workspaceOwnerId,actorId:params.actorId,projectId:run.projectId,action,
            modelKey:priority.requestedModelKey,explicitModel:priority.explicitRequested,temperature:0.2,packageTextOnly:true,enableSkillTools:false,systemPrompt,userPrompt,maxTokens:20000})
          review.model=executionMeta.modelKey=response.modelKey
          if (response.usage) executionMeta.usage=addUsage(executionMeta.usage,response.usage)
          addChargedCost(executionMeta,response.chargedCostCny)
          const raw=String(response.json.text)
          review.raw.push(raw)
          if (response.truncated) throw Error('分镜复核返回被截断。')
          return parseArtifact(raw).value as Record<string,unknown>
        }
        if (request.targets && previous) {
          review.checks=previous.checks
          const selectedChecks=review.checks.filter(c=>request.targets!.includes(c.shot))
          review.edits=readFixes(await call('board_repair',fixRule,shots,selectedChecks),item,request.targets)
          const fresh=await prisma.batchItem.findFirst({where:{id:item.id,batchRunId:run.id}})
          if (!fresh || !matchesStageExecutionKey(mapBatchItemRow(fresh),'storyboard',executionKey)) throw Error('任务已变更，停止复查。')
          checkBoardRequest(boardInput,mapBatchItemRow(fresh),skill.id,skill.version,true)
          const candidate=patchedShots(shots,review.edits)
          review.verified=readChecks(await call('board_verify',checkRule,candidate,selectedChecks),candidate)
        } else review.checks=readChecks(await call('board_review',checkRule,shots),shots)
      } catch(error) {
        recordPackageErrorUsage(executionMeta,error)
        review.error=error instanceof Error ? error.message : '分镜复核未完成。'
      }
      if (executionMeta.chargedCostCny!=null) review.cost=executionMeta.chargedCostCny
      let skipped=false
      const row=await updateBatchItemWithRetry(item.id,latest=>{
        const current=mapBatchItemRow(latest), state=current.stageStates.storyboard
        if (!matchesStageExecutionKey(current,'storyboard',executionKey) || state.status!=='running') {skipped=true;return null}
        const valid=!state.stale && boardKey(current)===review.key && asRecord(boardInput).key===review.key
        const stageOutputs = valid ? {...current.stageOutputs,boardReviewHistory:boardHistory(current.stageOutputs),boardReview:review} : {...current.stageOutputs}
        if (stageOutputs.packageFallback?.storyboard) {
          stageOutputs.packageFallback = { ...stageOutputs.packageFallback }
          delete stageOutputs.packageFallback.storyboard
        }
        return {
          ...(WORKFLOW_STAGES.some(s=>s!=='storyboard' && current.stageStates[s].status==='running') ? {} : {status:'waiting_review' as const,currentStage:'storyboard' as const}),
          ...(current.executionKey===executionKey ? {executionKey:null} : {}),
          stageStates:{...current.stageStates,storyboard:{...state,status:'waiting_review' as const,executionKey:null,finishedAt:new Date().toISOString(),durationMs:Date.now()-startedAtMs,...buildStageCostPatch(state,executionMeta)}},
          stageOutputs,
        }
      },{workspaceOwnerId:params.workspaceOwnerId})
      return {item:mapBatchItemRow(row),run:(await recomputeBatchRunSummary(run.id))||run,stage:params.stage,outcome:skipped?'skipped':'waiting_review'}
    }
    if (boardInput !== undefined) throw Error('缺少已授权的分镜安装包，未启动生成。')
    if (reviewOnly) {
      const saved = item.stageOutputs.script_rewrite
      const source = sourceText(item)
      const previous = item.stageOutputs.packageReports?.script_rewrite
      if (!session || !saved || !skill || params.stage !== 'script_rewrite' || !previous || previous.skillId !== skill.id ||
        previous.version !== skill.version || reviewInput !== reviewKey(source, saved)) {
        throw new ApiError('INVALID_PARAMS', { message: '复核版本已失效，未重新生成剧本。' })
      }
      const instructions = session.files['SKILL.md']
      const reviewUser = reviewPrompt(source, saved, instructions, outlineText(previous))
      const systemPrompt = session.prompt + (revise ? '\n仅按本轮 JSON 契约执行局部修订或复查，不使用工具，不生成全剧。' : '\n本轮只执行全稿复核。以本轮审核 JSON 契约交付，不使用工具，不提交生成稿。')
      const report: RewriteReview = { skillId: skill.id, version: skill.version, input: reviewInput as string, createdAt: new Date().toISOString(),
        paths: session.audit.preloaded, modelKey: '', raw: '', checks: [], edits: [], issues: [] }
      const revision: RevisionResult = { input: report.input, review: item.stageOutputs.rewriteReview?.createdAt || '', createdAt: report.createdAt,
        rules: [], raw: [], modelKey: '', edits: [], issues: [], verification: [], calls: 0 }
      const result = revise ? revision : report
      try {
        const priority = resolveStageLlmModelPriority({ stageModelOverride: stageConfig.modelKey, userSelectedTextModelKey: run.modelConfig.textModelKey,
          platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
            userId: params.actorId, actorId: params.actorId, workspaceOwnerId: params.workspaceOwnerId,
          }), skillLlmModelKey: skill.modelPreferences?.llmModelKey })
        const request = async (action: 'review' | 'revise' | 'verify_revision', userPrompt: string) => {
          if (systemPrompt.length + userPrompt.length > 400000) throw Error('全稿与资料超出上下文上限，本次请求未发送。')
          if (revise && ++revision.calls > Math.min(2,session.audit.limit)) throw Error('修订请求达到上限。')
          const response = await callWorkflowLlmJson({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId,
            action: `batch-workflow.script_rewrite.${action}`, modelKey: priority.requestedModelKey, explicitModel: priority.explicitRequested, temperature: 0.2, packageTextOnly: true,
            enableSkillTools: false, systemPrompt, userPrompt, maxTokens: 16000 })
          result.modelKey = executionMeta.modelKey = response.modelKey
          if (response.usage) executionMeta.usage = addUsage(executionMeta.usage, response.usage)
          addChargedCost(executionMeta, response.chargedCostCny)
          const raw = String(response.json.text)
          if (revise) revision.raw.push(raw)
          else report.raw = raw
          if (response.truncated) throw Error('模型返回被截断，未采用修订。')
          return raw
        }
        if (revise) {
          const plan = revisionPlan(item,revisionInput)
          revision.rules = plan.request.rules
          revision.fields = plan.fields
          revision.carried = plan.carried
          revision.recheck = !!plan.request.recheck
          const edits = revision.recheck ? [] : plan.parseProposal(await request('revise',plan.propose),revision.issues)
          const check = plan.verify(edits)
          // Preserve validated proposals even if the second call fails.
          revision.proposals = check.edits
          const freshRow = await prisma.batchItem.findFirst({ where: { id: item.id, batchRunId: run.id } })
          if (!freshRow) throw Error('稿件不存在，已停止复查。')
          const fresh = mapBatchItemRow(freshRow)
          if (!matchesStageExecutionKey(fresh,params.stage,executionKey) || fresh.stageStates.script_rewrite.status !== 'running' ||
              fresh.stageOutputs.rewriteReview?.createdAt !== revision.review || !fresh.stageOutputs.script_rewrite ||
              reviewKey(sourceText(fresh),fresh.stageOutputs.script_rewrite) !== reviewInput) throw Error('稿件已变化，已停止复查。')
          const assessed = check.parse(await request('verify_revision',check.prompt))
          revision.verification = assessed.verification
          revision.groups = assessed.groups
          revision.edits = assessed.edits
          revision.issues.push(...assessed.issues)
        } else Object.assign(report, parseReview(await request('review',reviewUser), source, saved, instructions))
      } catch (error) {
        recordPackageErrorUsage(executionMeta, error)
        result.issues.push(error instanceof Error ? error.message : '模型复核失败，原稿未变。')
      }
      result.issues.push(...session.audit.issues)
      // Only attach the review. Never run the generation transition or overwrite downstream data.
      let skipped = false
      const row = await updateBatchItemWithRetry(item.id, latest => {
        const current = mapBatchItemRow(latest)
        const state = current.stageStates.script_rewrite
        if (!matchesStageExecutionKey(current, params.stage, executionKey) || state.status !== 'running') { skipped = true; return null }
        const stillCurrent = current.stageOutputs.script_rewrite && reviewKey(sourceText(current),current.stageOutputs.script_rewrite) === reviewInput &&
          (!revise || current.stageOutputs.rewriteReview?.createdAt === revision.review)
        const otherRunning = WORKFLOW_STAGES.some(s => s !== params.stage && current.stageStates[s].status === 'running')
        const stageOutputs = !stillCurrent ? { ...current.stageOutputs } : { ...current.stageOutputs,
          ...(current.stageOutputs.rewriteRevision || (!revise && current.stageOutputs.rewriteReview)
            ? { rewriteHistory: archiveRewrite(current,revise ? '修订' : '复核') } : {}),
          ...(revise ? { rewriteRevision: { ...revision, ...((executionMeta.chargedCostCny != null) ? { costCny: executionMeta.chargedCostCny } : {}) } }
            : { rewriteReview: report, rewriteRevision: undefined }) }
        if (stageOutputs.packageFallback?.[params.stage]) {
          stageOutputs.packageFallback = { ...stageOutputs.packageFallback }
          delete stageOutputs.packageFallback[params.stage]
        }
        return {
          ...(otherRunning ? {} : { status: 'waiting_review' as const, currentStage: params.stage }),
          ...(current.executionKey === executionKey ? { executionKey: null } : {}),
          stageStates: { ...current.stageStates, script_rewrite: { ...state, status: 'waiting_review' as const, executionKey: null,
            finishedAt: new Date().toISOString(), durationMs: Math.max(1, Date.now() - startedAtMs), ...buildStageCostPatch(state, executionMeta),
            ...(result.modelKey ? { modelKey: result.modelKey } : {}) } },
          stageOutputs,
        }
      }, { workspaceOwnerId: params.workspaceOwnerId })
      return { item: mapBatchItemRow(row), run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: skipped ? 'skipped' : 'waiting_review' }
    }
    if (session?.audit.steps && skill) {
      const rewrite = params.stage === 'script_rewrite' ? undefined : activeRewrite(item)
      // S2 全文含后期花字，S4 准备步骤与正式分镜共用同一字段白名单。
      const imported = params.stage === 'storyboard' && !rewrite ? boardSource(item) : undefined
      const source = imported?.sourceMode==='pasted_script' && imported.beats.some(b=>b.explicitTiming)
        ? JSON.stringify(buildStage4UpstreamUnits({s1:imported}).upstreamUnits.map(compactStage4UnitPayload))
        : params.stage === 'storyboard' && rewrite
        ? rewrite.scenes?.length ? JSON.stringify(rewrite.scenes.map((payload, i) => compactStage4UnitPayload({
            payload, unitIndex: i + 1, durationSec: payload.durationSec, label: payload.location,
          }))) : ''
        : rewrite?.fullScriptText || sourceText(item)
      if (!source.trim()) throw Error('准备步骤缺少可核对的剧本文本。')
      const priority = resolveStageLlmModelPriority({ stageModelOverride: stageConfig.modelKey, userSelectedTextModelKey: run.modelConfig.textModelKey,
        platformDefaultLlmModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'llm', {
          userId: params.actorId, actorId: params.actorId, workspaceOwnerId: params.workspaceOwnerId,
        }), skillLlmModelKey: skill.modelPreferences?.llmModelKey })
      const results = await runSteps(session.audit.steps, source, async (userPrompt, index) => {
        const systemPrompt = '只执行指定的准备步骤。source 为剧本文本，previous 为已核对的前序结果。需要用户答复时使用 ask_user。禁止外部操作。只交付 JSON {"result":"pass 或 issue","finding":"本步发现与交付内容，4至1800字","quote":"source 连续原文4至400字"}，缺证不能通过。'
        if (userPrompt.length + packagePrompt(session, systemPrompt, undefined, { recordAudit: false }).length > 400000) throw Error('准备步骤超过上下文限制。')
        session.audit.failedAction = `batch-workflow.${params.stage}.prepare_${index+1}`
        const response = await callWorkflowLlmJson({workspaceOwnerId:params.workspaceOwnerId,actorId:params.actorId,projectId:run.projectId,
          skill, action:session.audit.failedAction,modelKey:priority.requestedModelKey,systemPrompt,userPrompt,temperature:0.2,maxTokens:4000})
        executionMeta.modelKey = response.modelKey
        if (response.usage) executionMeta.usage = addUsage(executionMeta.usage,response.usage)
        addChargedCost(executionMeta,response.chargedCostCny)
        return response.json
      },session.audit.stepResults)
      delete session.audit.failedAction
      session.prompt += `\n已完成的准备步骤（仅作创作依据，不得改变本次交付格式）：${JSON.stringify(results)}`
      session.audit.events.push(`已核对 ${results.length} 项准备结果的原文引用，随生成请求传入。`)
    }
    let stageOutput: unknown
    let asyncPending = false
    let taskIds: string[] | undefined
    if (params.stage === 'script_analysis') {
      if (!skill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
      stageOutput = await executeStage1ScriptAnalysisCore({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        projectId: run.projectId,
        modelConfig: run.modelConfig,
        item,
        skill,
        stageParams: mergedStageParams as ScriptAnalysisStageParams,
        executionKey,
        executionMeta,
      })
    } else if (params.stage === 'script_rewrite') {
      if (!skill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
      stageOutput = await executeStage2ScriptRewriteCore({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, modelConfig: run.modelConfig, item, skill, stageParams: mergedStageParams as ScriptRewriteStageParams, stageModelOverride: stageConfig.modelKey, executionMeta })
    } else if (params.stage === 'asset_extraction') {
      if (!skill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
      const s3Params = mergedStageParams as AssetExtractionStageParams
      let extracted = await executeStage3AssetExtractLlmCore({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, modelConfig: run.modelConfig, item, skill, stageParams: s3Params, stageModelOverride: stageConfig.modelKey, executionMeta })
      const hasPendingImageAssets = extracted.items.some((asset) => asset.status === 'pending' && !isReverseLocation(asset))
      if (!session && (run.runMode === 'auto' || s3Params.autoGenerateImages === true) && hasPendingImageAssets) {
        const s3b = await submitStage3AssetImageTasks({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, item, artifact: extracted, modelConfig: run.modelConfig, locale: params.locale || 'zh' })
        if (s3b.submittedCount === 0 && s3b.failedCount > 0 && s3b.artifact.readyCount === 0) {
          throw new ApiError('EXTERNAL_ERROR', { message: `自动资产出图提交失败：${s3b.artifact.items.find((asset) => asset.errorMessage)?.errorMessage || '请检查图片模型配置与算力余额'}` })
        }
        extracted = s3b.artifact
        taskIds = s3b.taskIds
        asyncPending = extracted.items.some((asset) => asset.status === 'queued' || asset.status === 'processing' || asset.awaitingSourceAsset === true || asset.versions.some((version) => version.status === 'queued' || version.status === 'processing'))
      }
      stageOutput = extracted
    } else if (params.stage === 'storyboard') {
      if (!skill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
      stageOutput = await executeStage4StoryboardCore({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, modelConfig: run.modelConfig, item, skill, stageParams: mergedStageParams as StoryboardStageParams, stageModelOverride: stageConfig.modelKey, executionMeta })
    } else {
      const result = await executeStage5VideoGenCore({ workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, item, stageConfig, modelConfig: run.modelConfig, stageParams: mergedStageParams as VideoGenStageParams, stageParamsOverride: (params.stageParamsOverride as VideoGenStageParams | null | undefined) ?? null, shotIds: params.shotIds, forceRerun: params.forceRerun, regenerateAll: params.regenerateAll, shotOverrides: params.shotOverrides, locale: params.locale || 'zh' })
      stageOutput = result.output
      taskIds = result.taskIds
      asyncPending = result.asyncPending
    }

    if (autoRefine && session && params.stage === 'storyboard' && !session.audit.question && !session.audit.failure) {
      if (!await runRefinement(stageOutput as StoryboardArtifact)) return {item,run,stage:params.stage,outcome:'skipped'}
    }
    const packageAudit = session ? auditStage(session, params.stage, stageOutput, item) : undefined
    if (packageAudit && params.stage === 'script_rewrite') {
      const comparison = compareDialogue(sourceText(item), (stageOutput as RewrittenScriptArtifact).scenes)
      if (comparison.available) {
        const flagged = comparison.rows.filter(r => r.flagged).map(r => r.scene)
        packageAudit.events.push(`剧情对白连续重合 ${comparison.story.matched}/${comparison.story.total} 字，疑似口播另计 ${comparison.sales.total} 字`)
        for (const row of comparison.rows) if (row.duplicate) packageAudit.issues.push(`第 ${row.duplicate}、${row.scene} 场有重复对白，请核对「${row.repeated}」。`)
        if (flagged.length) packageAudit.issues.push(`剧情对白重合偏高，请核对第 ${flagged.join('、')} 场。`)
      }
    }
    const finishedAtIso = new Date().toISOString()
    const durationMs = Math.max(1, Date.now() - startedAtMs)
    const isPastedScriptS1 = params.stage === 'script_analysis' && asRecord(stageOutput).sourceMode === 'pasted_script'
    const requestedTargetStage = isPastedScriptS1
      ? (params.targetStage && isWorkflowStage(params.targetStage) ? params.targetStage : null)
        || (isWorkflowStage(mergedStageParams.targetStage) ? mergedStageParams.targetStage as WorkflowStage : null)
        || 'script_rewrite'
      : null
    let staleStageWrite = false
    const savedRow = await updateBatchItemWithRetry(item.id, (latest) => {
      const current = mapBatchItemRow(latest)
      if (!matchesStageExecutionKey(current, params.stage, executionKey) || current.stageStates[params.stage].status !== 'running') {
        staleStageWrite = true
        console.warn('[batch-workflow] stage write skipped at commit', {
          itemId: item.id,
          stage: params.stage,
          expectedExecutionKey: executionKey ?? null,
          currentItemExecutionKey: current.executionKey ?? null,
          currentStageExecutionKey: current.stageStates[params.stage].executionKey ?? null,
          currentStageStatus: current.stageStates[params.stage].status,
        })
        return null
      }
      const transition = applyStageOutcomeToItemState({
        item: current,
        stage: params.stage,
        runMode: run.runMode,
        templateStages: run.templateSnapshot.stages,
        skill,
        stageOutput: params.stage === 'video_gen' ? (() => {
          const nextVideo = stageOutput as VideoGenArtifact
          const currentVideo = current.stageOutputs.video_gen
          const currentById = new Map(currentVideo?.shots.map((shot) => [shot.shotId, shot]))
          return {
            ...nextVideo,
            shots: nextVideo.shots.map((resultShot) => {
              const latestShot = currentById.get(resultShot.shotId)
              if (!latestShot) return resultShot
              const resultTakes = resultShot.takes.filter((take) => !latestShot.takes.some((currentTake) => currentTake.takeIndex === take.takeIndex || (currentTake.taskId && currentTake.taskId === take.taskId)))
              const takes = [...latestShot.takes, ...resultTakes]
              const desiredTake = resultShot.selectedTakeIndex >= 0 ? resultShot.takes[resultShot.selectedTakeIndex] : null
              const resolvedIndex = desiredTake
                ? takes.findIndex((take) => take.takeIndex === desiredTake.takeIndex || (desiredTake.taskId && take.taskId === desiredTake.taskId))
                : -1
              const fallbackIndex = takes.length > 0
                ? Math.max(0, Math.min(takes.length - 1, latestShot.selectedTakeIndex))
                : -1
              return {
                ...resultShot,
                takes,
                selectedTakeIndex: resolvedIndex >= 0 ? resolvedIndex : fallbackIndex,
              }
            }),
          }
        })() : stageOutput,
        startedAtIso,
        finishedAtIso,
        durationMs,
        asyncPending,
        taskIds,
        executionMeta,
        ...(isPastedScriptS1 ? { skipReview: true, nextStageOverride: requestedTargetStage } : {}),
      })
      if (params.stage === 'storyboard' && (scriptIdentity(item) !== scriptIdentity(current) || assetIdentities(item) !== assetIdentities(current))) {
        throw new Error('生成期间剧本或资产已修改，未覆盖当前分镜。请核对最新版本。')
      }
      if (params.stage !== 'video_gen') delete transition.stageOutputs.legacyBoardCheckpoint
      if (params.stage === 'asset_extraction') transition.stageOutputs.assetScriptKey = scriptIdentity(item)
      if (params.stage === 'storyboard') {
        if (current.stageOutputs.boardReview) transition.stageOutputs.boardReviewHistory = boardHistory(current.stageOutputs)
        delete transition.stageOutputs.boardReview
        transition.stageOutputs.storyboardAssetKey = assetIdentities(item)
      }
      if (params.stage !== 'video_gen') transition.stageStates[params.stage].executionEngine = executionEngine
      if (params.stage === 'script_rewrite') {
        if (current.stageOutputs.script_rewrite && (packageAudit || current.stageOutputs.packageReports?.script_rewrite || current.stageOutputs.rewriteReview)) {
          transition.stageOutputs.rewriteHistory = archiveRewrite(current,'生成')
        }
        delete transition.stageOutputs.rewriteReview
        delete transition.stageOutputs.rewriteRevision
      }
      if (current.stageOutputs.packageFallback?.[params.stage]) {
        transition.stageOutputs.packageFallback = { ...current.stageOutputs.packageFallback }
        delete transition.stageOutputs.packageFallback[params.stage]
      }
      if (current.stageOutputs.packageFailures?.[params.stage]) {
        transition.stageOutputs.packageFailures = { ...current.stageOutputs.packageFailures }
        delete transition.stageOutputs.packageFailures[params.stage]
      }
      if (packageAudit || current.stageOutputs.packageReports?.[params.stage]) {
        const reports = { ...current.stageOutputs.packageReports }
        if (packageAudit) {
          // Raw model turns remain available in the final report. Drop the redundant work copy.
          delete packageAudit.segments
          delete packageAudit.segmentPlanKey
          delete packageAudit.checkpointExecution
          reports[params.stage] = packageAudit
        }
        else delete reports[params.stage]
        transition.stageOutputs.packageReports = reports
      }
      const otherRunning = WORKFLOW_STAGES.find(
        (entry) => entry !== params.stage && transition.stageStates[entry].status === 'running',
      )
      const shouldClearItemExecutionKey = !asyncPending && current.executionKey === executionKey
      return {
        ...(isPastedScriptS1
          ? {
              inputPayload: normalizeBatchItemInputPayload({
                ...current.inputPayload,
                sourceType: 'pasted_script',
                skipVideoAnalysis: true,
                ...(requestedTargetStage === 'asset_extraction' ? { skipScriptRewrite: true } : {}),
              }),
            }
          : {}),
        currentStage: otherRunning && current.currentStage !== params.stage ? current.currentStage : transition.currentStage,
        status: otherRunning ? 'running' : transition.status,
        stageStates: params.stage === 'script_analysis'
          ? {
              ...transition.stageStates,
              script_analysis: {
                ...transition.stageStates.script_analysis,
                longVideoProgress: null,
              },
            }
          : transition.stageStates,
        stageOutputs: params.stage === 'script_analysis'
          ? {
              ...transition.stageOutputs,
              longVideoCheckpoint: null,
            }
          : transition.stageOutputs,
        errorMessage: otherRunning ? current.errorMessage : transition.errorMessage,
        ...(shouldClearItemExecutionKey ? { executionKey: null } : {}),
      }
    }, { workspaceOwnerId: params.workspaceOwnerId })
    const savedItem = mapBatchItemRow(savedRow)
    if (staleStageWrite && params.stage === 'storyboard' && session) {
      return {item:mapBatchItemRow(savedRow),run,stage:params.stage,outcome:'failed',attemptError:'分镜已返回，但执行版本已失效，未覆盖当前成果。'}
    }
    if (staleStageWrite && (params.stage === 'asset_extraction' || params.stage === 'video_gen') && taskIds?.length) {
      await registerLateAsyncArtifact({ itemId: item.id, workspaceOwnerId: params.workspaceOwnerId, stage: params.stage, output: stageOutput as AssetsArtifact | VideoGenArtifact, taskIds })
    }
    if (staleStageWrite) {
      const latestItem = mapBatchItemRow(await readBatchItemRow(item.id, params.workspaceOwnerId) || savedRow)
      return { item: latestItem, run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'skipped' }
    }
    if (savedItem.revision === item.revision || (matchesStageExecutionKey(savedItem, params.stage, executionKey) && savedItem.stageStates[params.stage].status === 'running' && !asyncPending)) {
      return { item: savedItem, run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'skipped' }
    }
    const outcome = asyncPending ? 'running' : savedItem.stageStates[params.stage].status === 'waiting_review' ? 'waiting_review' : 'completed'
    return { item: savedItem, run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome }
  } catch (error) {
    const isQcFailed = error instanceof ApiError && error.code === 'QC_FAILED'
    const reason = isQcFailed
      ? (error.message && error.message.trim() ? error.message.trim() : '质量检查失败')
      : error instanceof Error ? error.message : String(error)
    const savedCount = executionMeta.legacyBoardCheckpoint?.segments.length
    const message = savedCount ? `${reason} 已暂存 ${savedCount} 个完整分段。以相同输入和设置重试时，将复用通过复核的分段。` : reason
    const rawQc = isQcFailed ? asRecord(error.details || {}).qc : null
    const qcReport = error instanceof ProductProtectionError
      ? { status: 'failed' as const, checkedAt: new Date().toISOString(), retryCount: 0,
          violations: [{ rule: 'structure' as const, path: 'product', message }] }
      : normalizeWorkflowQcReport(rawQc) || (isQcFailed ? normalizeWorkflowQcReport(executionMeta.qcReport) : null)
    const pausedReport = currentPackageSession(skill)?.audit
    if (pausedReport) recordPackageErrorUsage(executionMeta, error)
    if (pausedReport?.question) {
      const paused = await updateBatchItemWithRetry(item.id, (latest) => {
        const current = mapBatchItemRow(latest)
        if (!matchesStageExecutionKey(current, params.stage, executionKey) || current.stageStates[params.stage].status !== 'running') return null
        const otherRunning = WORKFLOW_STAGES.some((s) => s !== params.stage && current.stageStates[s].status === 'running')
        const pendingFailures={...current.stageOutputs.packageFailures}
        delete pendingFailures[params.stage]
        return {
          ...(otherRunning ? {} : { currentStage: params.stage, status: 'waiting_review' as const, errorMessage: null }),
          ...(current.executionKey === executionKey ? { executionKey: null } : {}),
          stageStates: { ...current.stageStates, [params.stage]: {
            ...current.stageStates[params.stage], status: 'pending' as const, executionKey: null, error: null,
            ...(executionMeta.modelKey ? { modelKey: executionMeta.modelKey } : {}),
            finishedAt: new Date().toISOString(), ...buildStageCostPatch(current.stageStates[params.stage], executionMeta),
          } },
          stageOutputs: { ...current.stageOutputs, packageFailures:pendingFailures, packageReports: { ...current.stageOutputs.packageReports, [params.stage]: pausedReport } },
        }
      }, { workspaceOwnerId: params.workspaceOwnerId })
      return { item: mapBatchItemRow(paused), run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'waiting_review' }
    }
    const failedRow = await updateBatchItemWithRetry(item.id, (latest) => {
      const current = mapBatchItemRow(latest)
      if (!matchesStageExecutionKey(current, params.stage, executionKey) || current.stageStates[params.stage].status !== 'running') return null
      const otherRunning = WORKFLOW_STAGES.some(
        (entry) => entry !== params.stage && current.stageStates[entry].status === 'running',
      )
      const failed = currentPackageSession(skill)?.audit
      const failureCost = buildStageCostPatch(current.stageStates[params.stage],executionMeta)
      if (failed) failed.failureCostCny = failureCost.costCny
      const restored = restoreReviewedOutput(current,params.stage,executionKey,failed,message,failureCost,otherRunning)
      if (restored) return restored
      if (failed) failed.failure = message
      const retainedFailures = {...current.stageOutputs.packageFailures}
      if (failed) delete retainedFailures[params.stage]
      const outputs = { ...current.stageOutputs }
      if (params.stage === 'storyboard') {
        delete outputs.legacyBoardCheckpoint
        if (executionMeta.legacyBoardCheckpoint) outputs.legacyBoardCheckpoint = executionMeta.legacyBoardCheckpoint
      }
      if (failed) {
        outputs.packageFailures = retainedFailures
        outputs.packageReports = { ...current.stageOutputs.packageReports, [params.stage]: failed }
      }
      return {
        ...(otherRunning ? {} : { currentStage: params.stage, status: 'failed', errorMessage: message }),
        ...(failed || params.stage === 'storyboard' ? { stageOutputs: outputs } : {}),
        ...(current.executionKey === executionKey ? { executionKey: null } : {}),
        stageStates: {
          ...current.stageStates,
          [params.stage]: {
            ...current.stageStates[params.stage],
            skillId: skill?.id ?? null,
            skillName: skill?.name ?? null,
            skillVersion: skill?.version ?? 1,
            status: 'failed',
            executionKey: null,
            finishedAt: new Date().toISOString(),
            durationMs: Math.max(1, Date.now() - startedAtMs),
            ...(isQcFailed || qcReport ? { qcStatus: 'failed' as const } : {}),
            ...(qcReport ? { qcReport } : {}),
            ...(executionMeta.modelKey ? { modelKey: executionMeta.modelKey } : {}),
            ...(executionMeta.qcReport ? { attempt: executionMeta.qcReport.retryCount + 1 } : {}),
            ...buildStageCostPatch(current.stageStates[params.stage], executionMeta),
            error: message,
          },
        },
      }
    }, { workspaceOwnerId: params.workspaceOwnerId })
    return { item: mapBatchItemRow(failedRow), run: (await recomputeBatchRunSummary(run.id)) || run, stage: params.stage, outcome: 'failed', attemptError: message }
  }
}

/**
 * S3B: Batch or single-asset image generation (`TASK_TYPE.TOOLBOX_IMAGE`).
 * Supports selective `assetItemIds[]` re-roll (appends to `asset.versions[]`) or batch-generating all pending/failed assets.
 */
export async function generateBatchItemAssets(params: {
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  itemId: string
  assetItemIds?: string[]
  imageModelKeyOverride?: string | null
  resolutionOverride?: string | null
  qualityOverride?: ImageQualityLevel | null
  locale?: 'zh' | 'en'
  expectedRevision?: number
}): Promise<{
  item: BatchItemDTO
  run: BatchRunDTO
  submittedCount: number
  failedCount: number
  taskIds: string[]
}> {
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  if (typeof params.expectedRevision === 'number' && params.expectedRevision !== (item.revision ?? 0)) {
    throw new ApiError('STALE_REVISION', {
      message: '工作流条目已被更新，请刷新后重试。',
      itemId: item.id,
      expectedRevision: params.expectedRevision,
    })
  }
  const s3 = item.stageOutputs.asset_extraction
  if (!s3 || !Array.isArray(s3.items) || s3.items.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请先执行 S3 资产解析提取资产清单，再批量出图。' })
  }

  const targetAssetIds = params.assetItemIds && params.assetItemIds.length > 0
    ? new Set(params.assetItemIds)
    : null
  // BILL-048: Acquire optimistic DB CAS lock BEFORE submitting S3B TOOLBOX_IMAGE tasks to prevent 2x double-billing on concurrent clicks
  const targetItemsForCas = s3.items.filter((a) =>
    targetAssetIds ? targetAssetIds.has(a.id) : needsBatchImage(a),
  )
  if (targetItemsForCas.some((a) => a.status === 'queued' || a.status === 'processing')) {
    throw new ApiError('STAGE_ALREADY_RUNNING', { message: '目标资产正在出图中，请勿重复提交。' })
  }
  const casTargetSet = new Set(targetItemsForCas.map((a) => a.id))
  if (casTargetSet.size > 0) {
    await updateBatchItemForUser({
      itemId: item.id,
      expectedRevision: params.expectedRevision ?? (item.revision ?? 0),
      workspaceOwnerId: params.workspaceOwnerId,
      patch: {
        status: 'running',
        stageOutputs: {
          ...item.stageOutputs,
          asset_extraction: recomputeAssetsArtifactCounts({
            ...s3,
            items: s3.items.map((a) => (casTargetSet.has(a.id) ? { ...a, status: 'queued' as const, errorMessage: null } : a)),
          }),
        },
      },
    })
  }
  let result: Awaited<ReturnType<typeof submitStage3AssetImageTasks>>
  try {
    result = await submitStage3AssetImageTasks({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: run.projectId,
      item,
      artifact: s3,
      modelConfig: run.modelConfig,
      assetItemIds: params.assetItemIds,
      imageModelKeyOverride: params.imageModelKeyOverride,
      resolutionOverride: params.resolutionOverride,
      qualityOverride: params.qualityOverride,
      locale: params.locale || 'zh',
    })
  } catch (error) {
    if (casTargetSet.size > 0) {
      const errMsg = error instanceof Error ? error.message : String(error)
      await updateBatchItemWithRetry(item.id, (latest) => {
        const current = mapBatchItemRow(latest)
        const curS3 = current.stageOutputs.asset_extraction
        if (!curS3) return null
        return {
          stageOutputs: {
            ...current.stageOutputs,
            asset_extraction: recomputeAssetsArtifactCounts({
              ...curS3,
              items: curS3.items.map((a) => (
                casTargetSet.has(a.id) && a.status === 'queued' && !a.taskId
                  ? { ...a, status: 'failed' as const, errorMessage: errMsg }
                  : a
              )),
            }),
          },
        }
      }, { workspaceOwnerId: params.workspaceOwnerId }).catch(() => undefined)
    }
    throw error
  }

  if (result.submittedCount === 0 && result.failedCount > 0) {
    const firstErr = result.artifact.items.find((a) => a.errorMessage)?.errorMessage
    throw new ApiError('EXTERNAL_ERROR', {
      message: `资产出图提交失败：${firstErr || '请检查图片模型配置与算力余额'}`,
    })
  }

  const anyActive = result.artifact.items.some((a) => a.status === 'queued' || a.status === 'processing' || a.awaitingSourceAsset === true)

  const updatedItemRow = await updateBatchItemWithRetry(item.id, (latest) => {
    const current = mapBatchItemRow(latest)
    const states = markDownstreamStagesStale(current.stageStates, 'asset_extraction', 'S3 视觉资产已重新出图，建议检查下游分镜与视频')
    states.asset_extraction = {
      ...states.asset_extraction,
      status: anyActive ? 'running' : states.asset_extraction.status,
      ...(anyActive ? { startedAt: new Date().toISOString() } : {}),
      taskIds: Array.from(new Set([...(states.asset_extraction.taskIds || []), ...result.taskIds])),
      historicalTaskIds: Array.from(new Set([
        ...(states.asset_extraction.historicalTaskIds || []),
        ...(states.asset_extraction.taskIds || []),
        ...result.taskIds,
      ])),
      error: null,
    }
    const mergedItems = result.artifact.items.map((resultAsset) => {
      const currentAsset = current.stageOutputs.asset_extraction?.items.find((asset) => asset.id === resultAsset.id)
      if (!currentAsset) return resultAsset
      const wasTargeted = targetAssetIds
        ? targetAssetIds.has(resultAsset.id)
        : Boolean(
            (resultAsset.toolboxAssetId && resultAsset.toolboxAssetId !== currentAsset.toolboxAssetId)
            || (resultAsset.status === 'failed' && resultAsset.errorMessage !== currentAsset.errorMessage)
            || Boolean(resultAsset.awaitingSourceAsset) !== Boolean(currentAsset.awaitingSourceAsset),
          )
      if (!wasTargeted) return currentAsset
      if (!resultAsset.toolboxAssetId || resultAsset.toolboxAssetId === currentAsset.toolboxAssetId) {
        return { ...currentAsset, status: resultAsset.status, awaitingSourceAsset: resultAsset.awaitingSourceAsset ?? false, errorMessage: resultAsset.errorMessage }
      }
      const resultVersion = resultAsset.versions.at(-1)
      if (!resultVersion || currentAsset.versions.some((version) => version.toolboxAssetId === resultVersion.toolboxAssetId)) return currentAsset
      const versions = [...currentAsset.versions, resultVersion]
      return { ...currentAsset, status: resultAsset.status, awaitingSourceAsset: false, toolboxAssetId: resultAsset.toolboxAssetId, taskId: resultAsset.taskId, errorMessage: resultAsset.errorMessage, versions, selectedVersionIndex: versions.length - 1 }
    })
    return {
      status: anyActive ? 'running' : current.status,
      stageStates: states,
      stageOutputs: {
        ...current.stageOutputs,
        asset_extraction: recomputeAssetsArtifactCounts({
          ...(current.stageOutputs.asset_extraction || result.artifact),
          items: mergedItems,
        }),
      },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId })

  const updatedRun = (await recomputeBatchRunSummary(run.id)) || run
  return {
    item: mapBatchItemRow(updatedItemRow),
    run: updatedRun,
    submittedCount: result.submittedCount,
    failedCount: result.failedCount,
    taskIds: result.taskIds,
  }
}

export async function deleteImageLessAssets(params: {
  workspaceOwnerId: string; batchRunId: string; itemId: string; expectedRevision: number; ids: string[]
}) {
  const row = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  const run = row && mapBatchRunRow(row)
  const item = run?.items?.find(entry => entry.id === params.itemId)
  const artifact = item?.stageOutputs.asset_extraction
  if (!run || !item || !artifact) throw new ApiError('NOT_FOUND', { message: '未找到当前资产清单。' })
  const targets = new Set(removableImageLessIds(item))
  if (params.expectedRevision !== (item.revision ?? 0) || !targets.size || targets.size !== params.ids.length ||
      new Set(params.ids).size !== targets.size || params.ids.some(id => !targets.has(id))) {
    throw new ApiError('STALE_REVISION', { message: '资产清单已变化，请刷新后重新确认。' })
  }
  if (item.stageStates.asset_extraction.status === 'running' || item.hasPendingAsyncTasks || item.executionKey) {
    throw new ApiError('STAGE_ALREADY_RUNNING', { message: '请等待当前任务结束后再清理。' })
  }
  const items = artifact.items.filter(a => !targets.has(a.id))
  const updated = await updateBatchItemForUser({
    itemId: item.id, workspaceOwnerId: params.workspaceOwnerId, expectedRevision: params.expectedRevision,
    patch: {
      stageOutputs: { ...item.stageOutputs, asset_extraction: recomputeAssetsArtifactCounts({ ...artifact, items }) },
      stageStates: markDownstreamStagesStale(item.stageStates, 'asset_extraction', '无图资产已移除，请核对分镜与视频。'),
    },
  })
  const saved = mapBatchItemRow(updated)
  return { removed: targets.size, item: saved, run: { ...run, items: run.items?.map(entry => entry.id === saved.id ? saved : entry) } }
}

function resolveAssetReferenceImageSource(asset: WorkflowAssetItem): string | null {
  const direct = cleanText(asset.storageKey) || cleanText(asset.imageUrl)
  if (direct) return direct
  const selected =
    asset.selectedVersionIndex >= 0 && asset.selectedVersionIndex < (asset.versions || []).length
      ? asset.versions[asset.selectedVersionIndex]
      : null
  const fromSelected = selected && (selected.status === 'ready' || selected.status === 'reused')
    ? (cleanText(selected.storageKey) || cleanText(selected.imageUrl))
    : ''
  if (fromSelected) return fromSelected
  const fallbackReady = [...(asset.versions || [])].reverse().find(
    (v) => (v.status === 'ready' || v.status === 'reused') && (cleanText(v.storageKey) || cleanText(v.imageUrl)),
  )
  return fallbackReady ? (cleanText(fallbackReady.storageKey) || cleanText(fallbackReady.imageUrl)) : null
}

/**
 * Pure helper to construct a sibling reverse-angle `location` asset derived from an existing
 * ready location asset. Preserves source aspect ratio and anchors image-to-image generation
 * onto the source scene's image with the reverse-angle architectural continuity prompt.
 */
export function buildReverseAngleLocationAsset(params: {
  sourceAsset: WorkflowAssetItem
  existingItems: readonly WorkflowAssetItem[]
  promptOverride?: string | null
  idOverride?: string
}): WorkflowAssetItem {
  if (params.sourceAsset.kind !== 'location') {
    throw new ApiError('INVALID_PARAMS', { message: '仅支持对「场景」类型的视觉资产生成反打视角图。' })
  }
  if (isReverseLocation(params.sourceAsset)) {
    throw new ApiError('INVALID_PARAMS', { message: '请从场景主视图生成反打图。' })
  }
  const refImage = resolveAssetReferenceImageSource(params.sourceAsset)
  if (!refImage) {
    throw new ApiError('INVALID_PARAMS', { message: '请先生成或绑定该场景的参考图，再基于原图生成反打视角。' })
  }

  const baseName = cleanText(params.sourceAsset.name).replace(/反打\d*$/, '') || cleanText(params.sourceAsset.name) || '场景'
  const usedNames = new Set(params.existingItems.map((entry) => cleanText(entry.name)))
  let candidateName = `${baseName}反打`
  let suffix = 2
  while (usedNames.has(candidateName)) {
    candidateName = `${baseName}反打${suffix}`
    suffix += 1
  }

  const usedIds = new Set(params.existingItems.map((entry) => entry.id))
  let id = params.idOverride || `loc_rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  while (usedIds.has(id)) {
    id = `loc_rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  }

  const prompt = clampImagePrompt(
    cleanText(params.promptOverride) || LOCATION_REVERSE_ANGLE_PROMPT,
    ASSET_IMAGE_PROMPT_MAX_CHARS,
  )

  return {
    id,
    kind: 'location',
    name: candidateName,
    aliases: [],
    roleOrUsage: `反打视角 · 参考「${params.sourceAsset.name}」`,
    description: `${params.sourceAsset.name}反打视角（基于原场景图反方向建立三维空间透视，保持整体风格、材质、光影与空间连续性一致）`,
    imagePrompt: prompt,
    aspectRatio: params.sourceAsset.aspectRatio,
    aspectRatioCustomized: true,
    sourceAssetId: params.sourceAsset.id,
    referenceImageUrl: refImage,
    status: 'pending',
    materialId: null,
    imageUrl: null,
    storageKey: null,
    toolboxAssetId: null,
    taskId: null,
    errorMessage: null,
    versions: [],
    selectedVersionIndex: -1,
  }
}

/**
 * S3B: Generate a reverse-angle location asset image derived from an existing ready location card.
 * Creates a sibling `location` asset immediately after the source card and submits a `TOOLBOX_IMAGE`
 * image-to-image task anchored on the original scene's image.
 */
export async function generateBatchItemReverseAngleAsset(params: {
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  itemId: string
  sourceAssetItemId: string
  promptOverride?: string | null
  imageModelKeyOverride?: string | null
  resolutionOverride?: string | null
  qualityOverride?: ImageQualityLevel | null
  expectedRevision?: number
  locale?: 'zh' | 'en'
}): Promise<{
  item: BatchItemDTO
  run: BatchRunDTO
  createdAsset: WorkflowAssetItem
  submittedCount: number
  failedCount: number
  taskIds: string[]
}> {
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  if (typeof params.expectedRevision === 'number' && params.expectedRevision !== (item.revision ?? 0)) {
    throw new ApiError('STALE_REVISION', {
      message: '工作流条目已被更新，请刷新后重试。',
      itemId: item.id,
      expectedRevision: params.expectedRevision,
    })
  }
  const s3 = item.stageOutputs.asset_extraction
  if (!s3 || !Array.isArray(s3.items) || s3.items.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请先执行 S3 资产解析并生成场景图，再生成反打视角。' })
  }
  const sourceIndex = s3.items.findIndex((asset) => asset.id === params.sourceAssetItemId)
  if (sourceIndex === -1) {
    throw new ApiError('NOT_FOUND', { message: `未找到原场景资产：${params.sourceAssetItemId}` })
  }
  const sourceAsset = s3.items[sourceIndex]
  const newAsset = buildReverseAngleLocationAsset({
    sourceAsset,
    existingItems: s3.items,
    promptOverride: params.promptOverride,
  })

  const itemsWithDraft = [
    ...s3.items.slice(0, sourceIndex + 1),
    { ...newAsset, status: 'queued' as const },
    ...s3.items.slice(sourceIndex + 1),
  ]
  const draftArtifact = recomputeAssetsArtifactCounts({ ...s3, items: itemsWithDraft })

  // BILL-048: Persist queued placeholder via CAS BEFORE submitting TOOLBOX_IMAGE so double clicks get STALE_REVISION
  await updateBatchItemForUser({
    itemId: item.id,
    expectedRevision: params.expectedRevision ?? (item.revision ?? 0),
    workspaceOwnerId: params.workspaceOwnerId,
    patch: {
      status: 'running',
      stageOutputs: {
        ...item.stageOutputs,
        asset_extraction: draftArtifact,
      },
    },
  })

  let result: Awaited<ReturnType<typeof submitStage3AssetImageTasks>>
  try {
    result = await submitStage3AssetImageTasks({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: run.projectId,
      item,
      artifact: { ...s3, items: [...s3.items.slice(0, sourceIndex + 1), newAsset, ...s3.items.slice(sourceIndex + 1)] },
      modelConfig: run.modelConfig,
      assetItemIds: [newAsset.id],
      imageModelKeyOverride: params.imageModelKeyOverride,
      resolutionOverride: params.resolutionOverride,
      qualityOverride: params.qualityOverride,
      locale: params.locale || 'zh',
    })
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    await updateBatchItemWithRetry(item.id, (latest) => {
      const current = mapBatchItemRow(latest)
      const curS3 = current.stageOutputs.asset_extraction
      if (!curS3) return null
      return {
        stageOutputs: {
          ...current.stageOutputs,
          asset_extraction: recomputeAssetsArtifactCounts({
            ...curS3,
            items: curS3.items.map((a) => (
              a.id === newAsset.id && a.status === 'queued' && !a.taskId
                ? { ...a, status: 'failed' as const, errorMessage: errMsg }
                : a
            )),
          }),
        },
      }
    }, { workspaceOwnerId: params.workspaceOwnerId }).catch(() => undefined)
    throw error
  }

  const submittedAsset = result.artifact.items.find((asset) => asset.id === newAsset.id) || newAsset
  if (result.submittedCount === 0 && result.failedCount > 0) {
    throw new ApiError('EXTERNAL_ERROR', {
      message: `场景反打图提交失败：${submittedAsset.errorMessage || '请检查图片模型配置与算力余额'}`,
    })
  }

  const anyActive = submittedAsset.status === 'queued' || submittedAsset.status === 'processing'
  const updatedItemRow = await updateBatchItemWithRetry(item.id, (latest) => {
    const current = mapBatchItemRow(latest)
    const currentS3 = current.stageOutputs.asset_extraction || s3
    const currentItems = currentS3.items || []
    const states = markDownstreamStagesStale(
      current.stageStates,
      'asset_extraction',
      `S3 已新增场景反打图「${submittedAsset.name}」，建议检查下游分镜与视频`,
    )
    states.asset_extraction = {
      ...states.asset_extraction,
      status: anyActive ? 'running' : states.asset_extraction.status,
      ...(anyActive ? { startedAt: new Date().toISOString() } : {}),
      taskIds: Array.from(new Set([...(states.asset_extraction.taskIds || []), ...result.taskIds])),
      historicalTaskIds: Array.from(new Set([
        ...(states.asset_extraction.historicalTaskIds || []),
        ...(states.asset_extraction.taskIds || []),
        ...result.taskIds,
      ])),
      error: null,
    }
    let nextItems: WorkflowAssetItem[]
    if (currentItems.some((entry) => entry.id === submittedAsset.id)) {
      nextItems = currentItems.map((entry) => (entry.id === submittedAsset.id ? submittedAsset : entry))
    } else {
      const insertAfter = currentItems.findIndex((entry) => entry.id === sourceAsset.id)
      nextItems = insertAfter >= 0
        ? [...currentItems.slice(0, insertAfter + 1), submittedAsset, ...currentItems.slice(insertAfter + 1)]
        : [...currentItems, submittedAsset]
    }
    return {
      status: anyActive ? 'running' : current.status,
      stageStates: states,
      stageOutputs: {
        ...current.stageOutputs,
        asset_extraction: recomputeAssetsArtifactCounts({
          ...currentS3,
          items: nextItems,
        }),
      },
    }
  }, { workspaceOwnerId: params.workspaceOwnerId })

  const updatedRun = (await recomputeBatchRunSummary(run.id)) || run
  return {
    item: mapBatchItemRow(updatedItemRow),
    run: updatedRun,
    createdAsset: submittedAsset,
    submittedCount: result.submittedCount,
    failedCount: result.failedCount,
    taskIds: result.taskIds,
  }
}

/**
 * S3 manual material binding, version switching, and character voice binding!
 */
export async function bindBatchItemAssetMaterial(params: {
  workspaceOwnerId: string
  batchRunId: string
  itemId: string
  assetItemId: string
  materialId?: string | null
  voiceMaterialId?: string | null
  librarySync?: { session: AuthSession; consent: VoiceLibraryConsent }
  clearVoice?: boolean
  selectVersionIndex?: number | null
  expectedRevision?: number
}): Promise<{ item: BatchItemDTO; run: BatchRunDTO }> {
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  const s3 = item.stageOutputs.asset_extraction
  if (!s3 || !Array.isArray(s3.items)) {
    throw new ApiError('INVALID_PARAMS', { message: '尚未生成 S3 资产清单。' })
  }
  const assetIdx = s3.items.findIndex((a) => a.id === params.assetItemId)
  if (assetIdx === -1) {
    throw new ApiError('NOT_FOUND', { message: `未找到资产项：${params.assetItemId}` })
  }

  const workspaceUsers = await prisma.user.findMany({
    where: workspaceUserWhere(params.workspaceOwnerId),
    select: { id: true },
  })
  const workspaceUserIds = workspaceUsers.map((u) => u.id)

  let targetAsset = { ...s3.items[assetIdx] }
  let clipToBind: { id: string; updatedAt: Date } | undefined

  if (typeof params.selectVersionIndex === 'number' && Number.isInteger(params.selectVersionIndex)) {
    const ver = targetAsset.versions[params.selectVersionIndex]
    if (!ver) {
      throw new ApiError('INVALID_PARAMS', { message: '所选资产版本索引无效。' })
    }
    if (ver.status !== 'ready' && ver.status !== 'reused') {
      throw new ApiError('ASSET_NOT_READY', { message: '仅可采纳已就绪或已复用的资产版本。', assetItemId: params.assetItemId, versionIndex: params.selectVersionIndex })
    }
    if (!cleanText(ver.imageUrl)) {
      throw new ApiError('ASSET_NOT_READY', { message: '所选资产版本缺少可用图片地址。', assetItemId: params.assetItemId, versionIndex: params.selectVersionIndex })
    }
    targetAsset = {
      ...targetAsset,
      selectedVersionIndex: params.selectVersionIndex,
      materialId: ver.materialId ?? null,
      imageUrl: ver.imageUrl ?? null,
      storageKey: ver.storageKey ?? null,
      status: ver.status,
      errorMessage: ver.errorMessage ?? null,
    }
  }

  if (params.materialId) {
    const mat = await prisma.frameosMaterial.findFirst({
      where: {
        id: params.materialId,
        userId: { in: workspaceUserIds },
        type: 'image',
        status: 'ready',
        deletedAt: null,
      },
      select: { id: true, title: true, resultUrl: true, storageKey: true, metadata: true },
    })
    if (!mat) {
      throw new ApiError('NOT_FOUND', { message: '所选图片素材不存在、未就绪或无权访问。' })
    }
    if (!targetAsset.voiceMaterialId && targetAsset.kind === 'character') {
      const linkedId = characterVoiceMaterialId(mat.metadata)
      if (linkedId) {
        const linked = await prisma.frameosMaterial.findFirst({
          where: { id: linkedId, type: 'audio', userId: params.workspaceOwnerId, projectId: run.projectId, personalOwnerId: null, deletedAt: null, status: 'ready' },
          select: { id: true, title: true, resultUrl: true, storageKey: true },
        })
        if (linked) targetAsset = { ...targetAsset, voiceMaterialId: linked.id, voiceMaterialTitle: linked.title, voiceMaterialUrl: linked.resultUrl || linked.storageKey }
      }
    }
    const nextVersionIndex = targetAsset.versions.reduce((max, v) => Math.max(max, v.versionIndex), 0) + 1
    const boundVersion: WorkflowAssetImageVersion = {
      versionIndex: nextVersionIndex,
      materialId: mat.id,
      toolboxAssetId: null,
      taskId: null,
      imageUrl: mat.resultUrl || mat.storageKey || null,
      storageKey: mat.storageKey || null,
      prompt: targetAsset.imagePrompt,
      modelKey: null,
      aspectRatio: targetAsset.aspectRatio,
      resolution: null,
      source: 'manual_bound',
      status: 'ready',
      errorMessage: null,
      createdAt: new Date().toISOString(),
    }
    const nextVersions = [...targetAsset.versions, boundVersion]
    targetAsset = {
      ...targetAsset,
      materialId: mat.id,
      imageUrl: mat.resultUrl || mat.storageKey || null,
      storageKey: mat.storageKey || null,
      status: 'ready',
      errorMessage: null,
      versions: nextVersions,
      selectedVersionIndex: nextVersions.length - 1,
    }
  }

  if (params.clearVoice) {
    targetAsset = {
      ...targetAsset,
      voiceMaterialId: null,
      voiceMaterialTitle: null,
      voiceMaterialUrl: null,
    }
  } else if (params.voiceMaterialId && !params.librarySync) {
    if (targetAsset.kind !== 'character') {
      throw new ApiError('INVALID_PARAMS', { message: '仅角色（character）资产支持绑定音色素材。' })
    }
    const voiceMat = await prisma.frameosMaterial.findFirst({
      where: {
        id: params.voiceMaterialId,
        userId: { in: workspaceUserIds },
        type: 'audio',
        status: 'ready',
        deletedAt: null,
      },
      select: { id: true, title: true, resultUrl: true, storageKey: true, source: true, type: true, metadata: true, updatedAt: true },
    })
    if (voiceMat && isVoiceClipMaterial(voiceMat)) clipToBind = voiceMat
    if (!voiceMat) {
      throw new ApiError('NOT_FOUND', { message: '所选音色素材不存在、未就绪或无权访问。' })
    }
    targetAsset = {
      ...targetAsset,
      voiceMaterialId: voiceMat.id,
      voiceMaterialTitle: voiceMat.title || '角色绑定音色',
      voiceMaterialUrl: voiceMat.resultUrl || voiceMat.storageKey || null,
    }
  }

  const persist = (asset: WorkflowAssetItem, tx?: Prisma.TransactionClient) => {
    const nextItems = [...s3.items]
    nextItems[assetIdx] = asset
    const nextS3 = recomputeAssetsArtifactCounts({ ...s3, items: nextItems })
    return updateBatchItemForUser({
      tx, itemId: item.id,
      expectedRevision: params.expectedRevision ?? item.revision ?? 0,
      workspaceOwnerId: params.workspaceOwnerId,
      patch: {
        stageStates: markDownstreamStagesStale(item.stageStates, 'asset_extraction', `S3 资产「${asset.name}」素材或音色绑定已更新`),
        stageOutputs: { ...item.stageOutputs, asset_extraction: nextS3 },
      },
    })
  }
  const sync = params.librarySync
  const updatedItemRow = sync || clipToBind ? await prisma.$transaction(async (tx) => {
    if (!sync && clipToBind) {
      // Make a concurrent trash operation fail its updatedAt check if binding wins.
      const clip = clipToBind
      const held = await tx.frameosMaterial.updateMany({
        where: { id: clip.id, updatedAt: clip.updatedAt, deletedAt: null, status: 'ready', type: 'audio' },
        data: { updatedAt: new Date(Math.max(Date.now(), clip.updatedAt.getTime() + 1)) },
      })
      if (held.count !== 1) throw new ApiError('CONFLICT', { message: '音频已删除或已更新，请重新选择。' })
      return persist(targetAsset, tx)
    }
    if (!sync || !params.voiceMaterialId || params.clearVoice || params.materialId || params.selectVersionIndex != null || params.expectedRevision !== item.revision) {
      throw new ApiError('CONFLICT', { message: '请刷新后重新选择角色并确认同步。' })
    }
    const asset = await syncWorkflowVoice(tx, {
      session: sync.session, userId: params.workspaceOwnerId, projectId: run.projectId, runId: run.id,
      itemId: item.id, revision: item.revision ?? 0, asset: targetAsset, voiceId: params.voiceMaterialId,
    }, sync.consent)
    return persist(asset, tx)
  }) : await persist(targetAsset)

  const updatedRun = (await recomputeBatchRunSummary(run.id)) || run
  return {
    item: mapBatchItemRow(updatedItemRow),
    run: updatedRun,
  }
}

/**
 * S5 multi-take selection (`selectShotTake`).
 */
export async function selectShotTake(params: {
  workspaceOwnerId: string
  batchRunId: string
  itemId: string
  expectedRevision?: number
} & ({ shotId: string; takeIndex: number; acceptVersion?: string } | {
  selections: HistorySelection[]; expectedRevision: number
})): Promise<{ item: BatchItemDTO; run: BatchRunDTO }> {
  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权操作。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  const s5 = item.stageOutputs.video_gen
  if (!s5 || !Array.isArray(s5.shots)) {
    throw new ApiError('INVALID_PARAMS', { message: '尚未生成 S5 视频镜头。' })
  }
  const nextShots = [...s5.shots]
  if ('selections' in params) {
    if (!params.selections.length || new Set(params.selections.map(s => s.shotId)).size !== params.selections.length) {
      throw new ApiError('INVALID_PARAMS', { message: '请选择待核对镜头，镜头不能重复。' })
    }
    const candidates = new Map(reviewableHistory(item.stageOutputs).map(row => [row.selection.shotId, row.selection]))
    const positions = new Map(s5.shots.map((s, index) => [s.shotId, index]))
    for (const { shotId, takeIndex, acceptVersion } of params.selections) {
      const candidate = candidates.get(shotId)
      const index = positions.get(shotId)
      if (params.expectedRevision !== item.revision || index === undefined || !candidate
        || candidate.takeIndex !== takeIndex || candidate.acceptVersion !== acceptVersion) {
        throw new ApiError('STALE_REVISION', { message: '分镜、素材或视频版本已变化，请刷新后重新核对。' })
      }
      const shot = s5.shots[index]
      nextShots[index] = { ...shot, selectedTakeIndex: takeIndex,
        takes: shot.takes.map((take, i) => i === takeIndex ? { ...take, acceptedVersion: acceptVersion } : take) }
    }
  } else {
    const shotIdx = s5.shots.findIndex((sh) => sh.shotId === params.shotId)
    if (shotIdx === -1) {
      throw new ApiError('NOT_FOUND', { message: `未找到镜头：${params.shotId}` })
    }
    const shot = s5.shots[shotIdx]
    if (!Number.isInteger(params.takeIndex) || params.takeIndex < 0 || params.takeIndex >= shot.takes.length) {
      throw new ApiError('INVALID_PARAMS', { message: '所选 Take 索引超出范围。' })
    }
    const take = shot.takes[params.takeIndex]
    if (take.status !== 'ready' || !cleanText(take.videoUrl)) {
      throw new ApiError('ASSET_NOT_READY', { message: '仅可采纳已就绪且包含视频地址的 Take。', shotId: params.shotId, takeIndex: params.takeIndex })
    }
    const boardShot = item.stageOutputs.storyboard?.shots.find(s=>s.shotId===shot.shotId)
    const assets = item.stageOutputs.asset_extraction?.items
    const needsConsent = !!boardShot && !usableMatch(takeMatch(take,boardShot,assets))
    if (needsConsent && (params.expectedRevision !== item.revision || params.acceptVersion !== shotVersion(boardShot!,assets))) {
      throw new ApiError('INVALID_PARAMS',{message:'请核对历史视频，并确认沿用到当前分镜。'})
    }
    nextShots[shotIdx] = { ...shot, selectedTakeIndex: params.takeIndex,
      ...(needsConsent ? { takes:shot.takes.map((t,i)=>i===params.takeIndex ? {...t,acceptedVersion:params.acceptVersion} : t) } : {}) }
  }
  const nextS5 = recomputeVideoGenArtifactCounts({ ...s5, shots: nextShots }, item.stageOutputs)

  const updatedItemRow = await updateBatchItemForUser({
    itemId: item.id,
    expectedRevision: params.expectedRevision ?? item.revision ?? 0,
    workspaceOwnerId: params.workspaceOwnerId,
    patch: {
      stageOutputs: { ...item.stageOutputs, video_gen: nextS5 },
    },
  })

  const updatedRun = (await recomputeBatchRunSummary(run.id)) || run
  return {
    item: mapBatchItemRow(updatedItemRow),
    run: updatedRun,
  }
}

/**
 * Convenience wrapper for S5 single-shot or multi-shot re-roll (appends new Take to takes[]).
 */
export async function generateBatchItemVideos(params: {
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  itemId: string
  shotIds?: string[]
  forceRerun?: boolean
  regenerateAll?: boolean
  expectedRevision?: number
  shotOverrides?: Record<string, VideoGenShotOverride>
  stageParamsOverride?: VideoGenStageParams | null
  locale?: 'zh' | 'en'
}) {
  return await runBatchItemStage({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    batchRunId: params.batchRunId,
    itemId: params.itemId,
    stage: 'video_gen',
    shotIds: params.shotIds,
    forceRerun: params.regenerateAll === true || params.forceRerun,
    regenerateAll: params.regenerateAll,
    shotOverrides: params.shotOverrides,
    stageParamsOverride: params.stageParamsOverride ?? null,
    expectedRevision: params.expectedRevision,
    locale: params.locale,
  })
}

export function syncVideoGenArtifactWithStoryboard(params: {
  existingVideoGen: VideoGenArtifact
  storyboard: StoryboardArtifact
  previousStoryboard?: StoryboardArtifact | null
  syncPromptMetadataOnReadyShots?: boolean
}): VideoGenArtifact {
  const prevShotById = new Map((params.previousStoryboard?.shots || []).map((s) => [s.shotId, s]))
  const existingS5ById = new Map([...(params.existingVideoGen.archivedShots || []),...params.existingVideoGen.shots].map((entry) => [entry.shotId, entry]))
  const syncedShots: VideoGenShotEntry[] = params.storyboard.shots.map((sbShot, idx) => {
    const existingShot = existingS5ById.get(sbShot.shotId)
    if (!existingShot) {
      return {
        shotId: sbShot.shotId,
        shotIndex: sbShot.shotIndex || idx + 1,
        title: sbShot.title,
        durationSec: sbShot.durationSec,
        prompt: sbShot.videoPrompt,
        referencedAssetIds: [...(sbShot.referencedAssetIds || [])],
        takes: [],
        selectedTakeIndex: -1,
      }
    }
    const takes = Array.isArray(existingShot.takes) ? existingShot.takes : []
    const hasGeneratedOrActiveTake = takes.some(
      (take) => take.status === 'ready' || take.status === 'queued' || take.status === 'processing',
    )
    if (!hasGeneratedOrActiveTake) {
      return {
        ...existingShot,
        shotIndex: sbShot.shotIndex || idx + 1,
        title: sbShot.title,
        durationSec: sbShot.durationSec,
        prompt: sbShot.videoPrompt,
        referencedAssetIds: [...(sbShot.referencedAssetIds || [])],
        takes,
      }
    }
    const prevS4Shot = prevShotById.get(sbShot.shotId)
    const titleEditedInS4 = Boolean(prevS4Shot && prevS4Shot.title !== sbShot.title)
    const titleMatchesPrevS4 = Boolean(prevS4Shot && existingShot.title === prevS4Shot.title)
    if (params.syncPromptMetadataOnReadyShots) {
      return {
        ...existingShot,
        shotIndex: sbShot.shotIndex || idx + 1,
        title: sbShot.title || existingShot.title,
        durationSec: sbShot.durationSec,
        prompt: sbShot.videoPrompt,
        referencedAssetIds: [...(sbShot.referencedAssetIds || [])],
        takes,
        selectedTakeIndex: existingShot.selectedTakeIndex,
      }
    }
    return {
      ...existingShot,
      shotIndex: sbShot.shotIndex || idx + 1,
      ...(titleEditedInS4 || titleMatchesPrevS4 || !existingShot.title ? { title: sbShot.title } : {}),
      takes,
      selectedTakeIndex: existingShot.selectedTakeIndex,
    }
  })
  return recomputeVideoGenArtifactCounts({
    ...params.existingVideoGen,
    archivedShots: [...existingS5ById.values()].filter(s=>!params.storyboard.shots.some(b=>b.shotId===s.shotId)),
    shots: syncedShots,
  })
}

export async function reviewBatchItemStage(params: {
  workspaceOwnerId: string
  actorId?: string
  batchRunId: string
  itemId: string
  stage: WorkflowStage
  action: 'approve' | 'reject' | 'save_draft' | 'skip'
  editedOutput?: Record<string, unknown> | null
  reviewNote?: string | null
  clearStale?: boolean
  syncFromStoryboard?: boolean
  skipScriptRewrite?: boolean
  expectedRevision?: number
  gateResolution?: GateResolutionMode
}): Promise<{ item: BatchItemDTO; run: BatchRunDTO }> {
  if (!isWorkflowStage(params.stage)) {
    throw new ApiError('INVALID_PARAMS', { message: `无效的审核阶段：${String(params.stage)}` })
  }
  if (
    params.action !== 'approve'
    && params.action !== 'reject'
    && params.action !== 'save_draft'
    && params.action !== 'skip'
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '审核动作仅支持 approve、reject、save_draft 或 skip。' })
  }
  if (params.action === 'skip' && params.stage !== 'script_rewrite') {
    throw new ApiError('INVALID_PARAMS', { message: '当前仅支持跳过「剧本改编（S2）」环节。' })
  }

  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权审核。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  if (params.action === 'approve' && params.stage === 'script_rewrite' && item.stageStates.script_rewrite.status === 'failed') {
    if (!params.gateResolution) {
      if (item.stageOutputs.packageReports?.script_rewrite?.stagedReview) {
        throw new ApiError('INVALID_PARAMS', { message: '本次分阶段审核未完成，无法批准失败的任务。' })
      }
    } else {
      const candidate = (params.editedOutput || item.stageOutputs.script_rewrite) as RewrittenScriptArtifact | null | undefined
      if (!candidate || !Array.isArray(candidate.scenes) || candidate.scenes.length === 0) {
        throw new ApiError('INVALID_PARAMS', { message: '缺少可定稿的有效剧本场次，无法人工裁决放行。' })
      }
      const sourceForProtection =
        item.stageOutputs.script_analysis?.editedScriptText
        || item.stageOutputs.script_analysis?.fullScriptText
        || item.inputPayload.pastedScript
        || ''
      const protectedNames = originalProducts(sourceForProtection)
      if (protectedNames.length > 0) {
        verifyProducts(protectedNames, '终稿', { scenes: candidate.scenes })
      }
    }
  }
  if (params.action === 'approve' && item.stageOutputs.packageReports?.[params.stage]?.question && item.stageStates[params.stage].status === 'pending') {
    throw new ApiError('INVALID_PARAMS', { message: '请先答复当前安装包的问题，不能直接批准未完成的成果。' })
  }
  if (params.action === 'skip') {
    const hasUpstream = Boolean(item.stageOutputs.script_analysis || cleanText(item.inputPayload.pastedScript))
    if (!hasUpstream) {
      throw new ApiError('INVALID_PARAMS', { message: '请先导入或解析原剧本，再跳过改编进入配图。' })
    }
  }

  // ADM-025: Strictly whitelist user-editable fields on S3 asset_extraction review
  // so clients cannot forge toolboxAssetId, taskId, storageKey, referenceImageUrl, materialId, or versions.
  let normalizedEditedOutput = params.editedOutput ?? null
  if (params.stage === 'asset_extraction' && normalizedEditedOutput && Array.isArray(normalizedEditedOutput.items)) {
    const clampStr = (value: unknown, maxLen: number): string => cleanText(value).slice(0, maxLen)
    const parseAspectRatio = (value: unknown): Exclude<ImageAspectRatio, 'auto'> | undefined => {
      const cleaned = cleanText(value)
      return cleaned === '9:16'
        || cleaned === '16:9'
        || cleaned === '3:4'
        || cleaned === '4:3'
        || cleaned === '1:1'
        || cleaned === '21:9'
        || cleaned === '3:2'
        || cleaned === '2:3'
        ? cleaned
        : undefined
    }
    const configuredImageAspectRatio = normalizeImageAspectRatio(
      run.modelConfig.imageAspectRatio,
      DEFAULT_WORKFLOW_MODEL_CONFIG.imageAspectRatio,
    )
    const fallbackAspectRatioForKind = (
      assetKind: 'character' | 'location' | 'prop',
    ): Exclude<ImageAspectRatio, 'auto'> => {
      if (configuredImageAspectRatio !== 'auto') return configuredImageAspectRatio
      if (assetKind === 'character') return '3:4'
      if (assetKind === 'prop') return '1:1'
      return run.modelConfig.videoAspectRatio && run.modelConfig.videoAspectRatio !== 'adaptive'
        ? run.modelConfig.videoAspectRatio
        : '16:9'
    }
    const parseKind = (value: unknown): WorkflowAssetKind | null => {
      const cleaned = clampStr(value, 24).toLowerCase()
      return cleaned === 'character' || cleaned === 'location' || cleaned === 'prop' ? cleaned : null
    }
    const existingArtifact = item.stageOutputs.asset_extraction
    const existingById = new Map((existingArtifact?.items || []).map((a) => [a.id, a]))
    const rawItems = normalizedEditedOutput.items as Array<Record<string, unknown>>
    const sanitizedItems: WorkflowAssetItem[] = []
    const requestedSourceIds: Array<string | null> = []
    const existingSnapshots: Array<WorkflowAssetItem | null> = []
    const explicitClearAwaiting: boolean[] = []
    const seenIds = new Set<string>()
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const raw = asRecord(rawItems[idx])
      const rawId = clampStr(raw.id, 128)
      const existing = rawId ? existingById.get(rawId) : undefined
      const rawAliases = Array.isArray(raw.aliases)
        ? Array.from(new Set(raw.aliases.map((v) => clampStr(v, 64)).filter(Boolean))).slice(0, 12)
        : undefined
      const rawAspectRatio = parseAspectRatio(raw.aspectRatio)
      const parsedKind = parseKind(raw.kind)
      const hasSourceField = Object.prototype.hasOwnProperty.call(raw, 'sourceAssetId')
      const requestedSourceRaw = hasSourceField ? clampStr(raw.sourceAssetId, 128) : undefined
      if (existing) {
        if (seenIds.has(existing.id)) continue
        seenIds.add(existing.id)
        const nextKind = parsedKind ?? existing.kind
        const nextName = clampStr(raw.name, 120) || existing.name
        const nextDesc = clampStr(raw.description, 2000) || existing.description
        const isCharacter = nextKind === 'character'
        const voiceFields = isCharacter
          ? (raw.voiceProfile !== undefined ? { voiceProfile: clampStr(raw.voiceProfile, 500) || undefined } : {})
          : {
              voiceProfile: undefined,
              voiceMaterialId: null,
              voiceMaterialTitle: null,
              voiceMaterialUrl: null,
            }
        sanitizedItems.push({
          ...existing,
          kind: nextKind,
          name: nextName,
          ...(rawAliases !== undefined ? { aliases: rawAliases } : {}),
          roleOrUsage: clampStr(raw.roleOrUsage, 300) || existing.roleOrUsage,
          description: nextDesc,
          ...voiceFields,
          imagePrompt: clampImagePrompt(cleanText(raw.imagePrompt, nextDesc || nextName), ASSET_IMAGE_PROMPT_MAX_CHARS),
          ...(rawAspectRatio ? { aspectRatio: rawAspectRatio } : {}),
          ...(typeof raw.aspectRatioCustomized === 'boolean' ? { aspectRatioCustomized: raw.aspectRatioCustomized } : {}),
          sourceAssetId: null,
        })
        requestedSourceIds.push(
          hasSourceField
            ? (requestedSourceRaw || null)
            : (cleanText(existing.sourceAssetId) || null),
        )
        existingSnapshots.push(existing)
        explicitClearAwaiting.push(raw.awaitingSourceAsset === false)
      } else {
        const kind: WorkflowAssetItem['kind'] = parsedKind ?? 'prop'
        const nextName = clampStr(raw.name, 120)
        if (!nextName) continue
        let id = rawId || `manual_${kind}_${Date.now()}_${idx}`
        let suffix = 2
        while (seenIds.has(id)) {
          id = `${rawId || `manual_${kind}_${Date.now()}_${idx}`}_${suffix}`
          suffix += 1
        }
        seenIds.add(id)
        const nextDesc = clampStr(raw.description, 2000)
        const voiceProfile = kind === 'character' ? clampStr(raw.voiceProfile, 500) : ''
        sanitizedItems.push({
          id,
          kind,
          name: nextName,
          aliases: rawAliases || [],
          roleOrUsage: clampStr(raw.roleOrUsage, 300),
          description: nextDesc,
          ...(voiceProfile ? { voiceProfile } : {}),
          imagePrompt: clampImagePrompt(cleanText(raw.imagePrompt, nextDesc || nextName), ASSET_IMAGE_PROMPT_MAX_CHARS),
          aspectRatio: rawAspectRatio || fallbackAspectRatioForKind(kind),
          ...(typeof raw.aspectRatioCustomized === 'boolean' ? { aspectRatioCustomized: raw.aspectRatioCustomized } : {}),
          status: 'pending',
          materialId: null,
          imageUrl: null,
          storageKey: null,
          toolboxAssetId: null,
          taskId: null,
          errorMessage: null,
          versions: [],
          selectedVersionIndex: -1,
          sourceAssetId: null,
          referenceImageUrl: null,
          awaitingSourceAsset: false,
          voiceMaterialId: null,
          voiceMaterialTitle: null,
          voiceMaterialUrl: null,
        })
        requestedSourceIds.push(requestedSourceRaw || null)
        existingSnapshots.push(null)
        explicitClearAwaiting.push(true)
      }
    }

    // Validate sanitized sourceAssetId links: parent must exist in sanitizedItems,
    // match kind, never self-reference, and never form cycles; keep awaitingSourceAsset coherent.
    const sanitizedById = new Map(sanitizedItems.map((asset) => [asset.id, asset]))
    for (let idx = 0; idx < sanitizedItems.length; idx += 1) {
      const target = sanitizedItems[idx]
      const candidateSourceId = requestedSourceIds[idx]
      const existing = existingSnapshots[idx]
      const prevSourceId = existing ? (cleanText(existing.sourceAssetId) || null) : null
      let validParent: WorkflowAssetItem | undefined
      if (candidateSourceId && candidateSourceId !== target.id) {
        const parentItem = sanitizedById.get(candidateSourceId)
        if (parentItem && parentItem.kind === target.kind) {
          let cursor: WorkflowAssetItem | undefined = parentItem
          let hasCycle = false
          const visited = new Set<string>([target.id])
          while (cursor) {
            if (visited.has(cursor.id)) {
              hasCycle = true
              break
            }
            visited.add(cursor.id)
            cursor = cursor.sourceAssetId ? sanitizedById.get(cursor.sourceAssetId) : undefined
          }
          if (!hasCycle) {
            validParent = parentItem
          }
        }
      }
      target.sourceAssetId = validParent ? validParent.id : null
      if (!target.sourceAssetId || !validParent || explicitClearAwaiting[idx] || !existing) {
        target.awaitingSourceAsset = false
      } else if (target.sourceAssetId !== prevSourceId) {
        target.awaitingSourceAsset = Boolean(existing.awaitingSourceAsset && isAssetInFlight(validParent))
      } else {
        target.awaitingSourceAsset = Boolean(existing.awaitingSourceAsset)
      }
    }

    const editedRec = asRecord(normalizedEditedOutput)
    normalizedEditedOutput = recomputeAssetsArtifactCounts({
      styleBible: clampStr(editedRec.styleBible, 4000) || existingArtifact?.styleBible || '',
      colorPalette: clampStr(editedRec.colorPalette, 1000) || existingArtifact?.colorPalette || '',
      lightingDirection: clampStr(editedRec.lightingDirection, 1000) || existingArtifact?.lightingDirection || '',
      items: sanitizedItems,
      totalCount: sanitizedItems.length,
      readyCount: 0,
      pendingCount: sanitizedItems.length,
      failedCount: 0,
      ...(existingArtifact?.qc ? { qc: existingArtifact.qc } : {}),
    }) as unknown as Record<string, unknown>
  }

  // Reconcile S4 @AssetName / @Alias mentions -> referencedAssetIds server-side so typed mentions always bind S3 images!
  if (params.stage === 'storyboard' && normalizedEditedOutput && Array.isArray(normalizedEditedOutput.shots)) {
    const s3Items = item.stageOutputs.asset_extraction?.items || []
    const s3ById = new Map(s3Items.map((a) => [a.id, a]))
    let allowedDurations: number[] = []
    let allowedDurationRange: { min: number; max: number } | undefined
    let supportsFirstLastFrame = Boolean((normalizedEditedOutput as { supportsFirstLastFrame?: boolean }).supportsFirstLastFrame)
    let supportsFirstFrame = (normalizedEditedOutput as { supportsFirstFrame?: boolean }).supportsFirstFrame !== false
    let resolvedVideoModelKey = cleanText((normalizedEditedOutput as { videoModelKey?: string }).videoModelKey) || run.modelConfig.videoModelKey
    const storyboardStageConfig = run.templateSnapshot.stages.find((stg) => stg.stage === 'storyboard')
    const mergedStoryboardParams: StoryboardStageParams = {
      ...(asRecord(storyboardStageConfig?.options) as StoryboardStageParams),
      ...(asRecord(run.templateSnapshot.stageParams?.storyboard) as StoryboardStageParams),
    }
    try {
      const videoViewer: ModelViewerContext = {
        userId: params.actorId || params.workspaceOwnerId,
        actorId: params.actorId || params.workspaceOwnerId,
        workspaceOwnerId: params.workspaceOwnerId,
      }
      const videoResolved = await resolveValidatedModelForStage({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId || params.workspaceOwnerId,
        requestedModelKey: run.modelConfig.videoModelKey,
        type: 'video',
      })
      const effectiveRuntimeVideoKey = resolveEffectiveRuntimeVideoModelKey(videoResolved, videoViewer)
      const videoCaps = resolveVideoCapabilitiesSummary(effectiveRuntimeVideoKey)
      const effectiveMaxDur = resolveEffectiveStage4MaxShotDuration(videoCaps, mergedStoryboardParams)
      const cappedAllowed = videoCaps.durationRange.allowed.filter((d) => d <= effectiveMaxDur)
      allowedDurations = cappedAllowed.length > 0 ? cappedAllowed : [effectiveMaxDur]
      allowedDurationRange = { min: videoCaps.durationRange.min, max: effectiveMaxDur }
      supportsFirstLastFrame = videoCaps.supportsFirstLastFrame
      supportsFirstFrame = videoCaps.supportsFirstFrame
      resolvedVideoModelKey = videoResolved.modelKey
    } catch (error) {
      if (params.action !== 'save_draft') {
        throw error
      }
      const existingRange = (normalizedEditedOutput as { allowedDurationRange?: { min?: number; max?: number } }).allowedDurationRange
        || item.stageOutputs.storyboard?.allowedDurationRange
      const minDur = typeof existingRange?.min === 'number' && existingRange.min > 0 ? Math.floor(existingRange.min) : 4
      const maxDur = typeof existingRange?.max === 'number' && existingRange.max >= minDur
        ? Math.floor(existingRange.max)
        : Math.max(minDur, DEFAULT_WORKFLOW_MAX_SHOT_DURATION_SEC)
      const configuredCap = mergedStoryboardParams.maxShotDurationSec
      const effectiveFallbackMax =
        typeof configuredCap === 'number' && Number.isFinite(configuredCap) && configuredCap > 0
          ? Math.min(maxDur, Math.max(minDur, Math.round(configuredCap)))
          : maxDur
      allowedDurations = Array.from({ length: effectiveFallbackMax - minDur + 1 }, (_, i) => minDur + i)
      allowedDurationRange = { min: minDur, max: effectiveFallbackMax }
    }
    const rawShots = normalizedEditedOutput.shots as StoryboardShotItem[]
    normalizedEditedOutput = {
      ...normalizedEditedOutput,
      videoModelKey: resolvedVideoModelKey,
      supportsFirstLastFrame,
      ...(allowedDurationRange ? { allowedDurationRange } : {}),
      shots: rawShots.map((shot, idx) => {
        const dialogueSanitized = stripAssetMentionsInDialogue(cleanText(shot.videoPrompt), s3Items)
        const mentioned = reconcileShotAssetMentions(dialogueSanitized.videoPrompt, s3Items)
        const dialogueOnlyIds = new Set(
          dialogueSanitized.strippedAssetIds.filter((id) => !mentioned.referencedAssetIds.includes(id)),
        )
        const explicitIds = cleanStringArray(shot.referencedAssetIds).filter(
          (id) => s3ById.has(id) && !dialogueOnlyIds.has(id),
        )
        const referencedAssetIds = Array.from(new Set([...explicitIds, ...mentioned.referencedAssetIds]))
        return {
          ...shot,
          shotIndex: idx + 1,
          videoPrompt: dialogueSanitized.videoPrompt,
          durationSec: pickClosestAllowedDuration(shot.durationSec, allowedDurations),
          inputMode:
            (shot.inputMode === 'firstlastframe' && !supportsFirstLastFrame)
            || (shot.inputMode === 'image' && !supportsFirstFrame)
              ? 'text'
              : shot.inputMode,
          referencedAssetIds,
          referencedAssetNames: referencedAssetIds.map((id) => s3ById.get(id)?.name).filter((name): name is string => Boolean(name)),
        }
      }),
    }
    const artifact = normalizedEditedOutput as unknown as StoryboardArtifact
    assertNormalizedWorkflowArtifact(
      'storyboard',
      artifact,
      s3Items.map((asset) => asset.id),
      { allowEmptyShots: params.action === 'save_draft' },
    )
    normalizedEditedOutput = { ...normalizedEditedOutput, totalDurationSec: artifact.shots.reduce((sum, shot) => sum + shot.durationSec, 0) }
  }

  if (params.stage === 'storyboard' && params.action === 'approve') {
    const effectiveStoryboard = (normalizedEditedOutput || item.stageOutputs.storyboard) as StoryboardArtifact | null | undefined
    if (!effectiveStoryboard || !Array.isArray(effectiveStoryboard.shots) || effectiveStoryboard.shots.length === 0) {
      throw new Error('S4 分镜为空，请先生成或添加至少 1 个分镜再进入下一步。')
    }
  }

  // ADM-015: Never trust client-supplied video_gen storageKey/videoUrl/taskId/exports.
  // Merge only safe shot selection/text fields onto the server-owned VideoGenArtifact.
  if (params.stage === 'video_gen' && normalizedEditedOutput) {
    const existingVideoGen = item.stageOutputs.video_gen
    if (!existingVideoGen) {
      normalizedEditedOutput = null
    } else {
      const clientShotsRaw = Array.isArray(normalizedEditedOutput.shots)
        ? (normalizedEditedOutput.shots as Array<Record<string, unknown>>)
        : []
      const clientShotById = new Map<string, Record<string, unknown>>()
      for (const rawShot of clientShotsRaw) {
        if (rawShot && typeof rawShot === 'object' && typeof rawShot.shotId === 'string' && rawShot.shotId.trim()) {
          clientShotById.set(rawShot.shotId.trim(), rawShot)
        }
      }
      const sanitizedShots = existingVideoGen.shots.map((existingShot) => {
        const clientShot = clientShotById.get(existingShot.shotId)
        if (!clientShot) return existingShot
        let nextSelectedIndex = existingShot.selectedTakeIndex
        if (
          typeof clientShot.selectedTakeIndex === 'number'
          && Number.isInteger(clientShot.selectedTakeIndex)
          && clientShot.selectedTakeIndex >= 0
          && clientShot.selectedTakeIndex < existingShot.takes.length
        ) {
          nextSelectedIndex = clientShot.selectedTakeIndex
        }
        const nextTitle = typeof clientShot.title === 'string' && clientShot.title.trim()
          ? clientShot.title.trim().slice(0, 200)
          : existingShot.title
        const nextPrompt = typeof clientShot.prompt === 'string' && clientShot.prompt.trim()
          ? checkedPrompt(clientShot.prompt.trim())
          : existingShot.prompt
        const nextDurationSec = typeof clientShot.durationSec === 'number'
          && Number.isFinite(clientShot.durationSec)
          && clientShot.durationSec > 0
          && clientShot.durationSec <= 120
          ? clientShot.durationSec
          : existingShot.durationSec
        return {
          ...existingShot,
          title: nextTitle,
          prompt: nextPrompt,
          durationSec: nextDurationSec,
          selectedTakeIndex: nextSelectedIndex,
          takes: existingShot.takes,
        }
      })
      normalizedEditedOutput = {
        ...existingVideoGen,
        shots: sanitizedShots,
        ...(existingVideoGen.exports ? { exports: existingVideoGen.exports } : {}),
      } as unknown as Record<string, unknown>
    }
  }

  const transition = applyReviewActionToItemState({
    item,
    stage: params.stage,
    templateStages: run.templateSnapshot.stages,
    action: params.action,
    editedOutput: normalizedEditedOutput,
    reviewNote: params.reviewNote,
    ...(typeof params.clearStale === 'boolean' ? { clearStale: params.clearStale } : {}),
    ...(params.skipScriptRewrite === true ? { skipScriptRewrite: true } : {}),
  })

  // Keep existing S5 video_gen.shots synchronized when S4 shots are added, inserted,
  // reordered, edited, or deleted while preserving takes[] & selectedTakeIndex on untouched shots.
  let finalStageOutputs = transition.stageOutputs
  if (params.stage === 'script_rewrite' && params.action === 'approve' && params.gateResolution) {
    const prevReport = finalStageOutputs.packageReports?.script_rewrite
    if (prevReport) {
      finalStageOutputs = {
        ...finalStageOutputs,
        packageReports: {
          ...finalStageOutputs.packageReports,
          script_rewrite: {
            ...prevReport,
            gateResolution: {
              mode: params.gateResolution,
              resolvedAt: new Date().toISOString(),
              ...(params.actorId ? { resolvedBy: params.actorId } : {}),
              ...(cleanText(params.reviewNote) ? { note: cleanText(params.reviewNote) } : {}),
            },
          },
        },
      }
    }
  }
  if (params.stage === 'script_rewrite' && item.stageOutputs.script_rewrite && finalStageOutputs.script_rewrite &&
      (item.stageOutputs.packageReports?.script_rewrite || item.stageOutputs.rewriteReview) &&
      reviewKey('',item.stageOutputs.script_rewrite) !== reviewKey('',finalStageOutputs.script_rewrite)) {
    finalStageOutputs.rewriteHistory = archiveRewrite(item,'保存')
    delete finalStageOutputs.rewriteReview
    delete finalStageOutputs.rewriteRevision
  }
  if (
    params.stage === 'storyboard'
    && normalizedEditedOutput
    && item.stageOutputs.video_gen
    && Array.isArray(item.stageOutputs.video_gen.shots)
  ) {
    finalStageOutputs = {
      ...transition.stageOutputs,
      video_gen: syncVideoGenArtifactWithStoryboard({
        existingVideoGen: item.stageOutputs.video_gen,
        storyboard: normalizedEditedOutput as unknown as StoryboardArtifact,
        previousStoryboard: item.stageOutputs.storyboard || null,
      }),
    }
  } else if (
    params.stage === 'video_gen'
    && params.action === 'save_draft'
    && params.syncFromStoryboard === true
    && item.stageOutputs.video_gen
    && Array.isArray(item.stageOutputs.video_gen.shots)
    && item.stageOutputs.storyboard
    && Array.isArray(item.stageOutputs.storyboard.shots)
  ) {
    finalStageOutputs = {
      ...transition.stageOutputs,
      video_gen: syncVideoGenArtifactWithStoryboard({
        existingVideoGen: item.stageOutputs.video_gen,
        storyboard: item.stageOutputs.storyboard,
        syncPromptMetadataOnReadyShots: true,
      }),
    }
  }

  if (finalStageOutputs.video_gen && finalStageOutputs.storyboard) {
    finalStageOutputs = {...finalStageOutputs,video_gen:currentVideoCounts(finalStageOutputs)}
  }
  const shouldMarkSkipRewriteInput =
    params.action === 'skip' && params.stage === 'script_rewrite'
    || (params.action === 'approve' && params.stage === 'script_analysis' && params.skipScriptRewrite === true)

  const updatedItemRow = await updateBatchItemForUser({
    itemId: item.id,
    expectedRevision: params.expectedRevision ?? item.revision ?? 0,
    workspaceOwnerId: params.workspaceOwnerId,
    patch: {
      ...(shouldMarkSkipRewriteInput
        ? {
            inputPayload: normalizeBatchItemInputPayload({
              ...item.inputPayload,
              skipScriptRewrite: true,
            }),
          }
        : {}),
      currentStage: transition.currentStage,
      status: transition.status,
      stageStates: transition.stageStates,
      stageOutputs: finalStageOutputs,
      errorMessage: transition.errorMessage,
    },
  })

  const updatedRun = (await recomputeBatchRunSummary(run.id)) || run
  return {
    item: mapBatchItemRow(updatedItemRow),
    run: updatedRun,
  }
}

/**
 * Locked-upstream A/B Skill Trial:
 * Runs stage K with draft Skill overrides against locked upstream S1..K-1 WITHOUT overwriting
 * committed `stageOutputs[K]` or mutating any DB Skill record.
 */
export async function runStageSkillTrial(params: {
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  itemId: string
  stage: WorkflowStage
  skillIdOverride?: string | null
  skillSlugOverride?: string | null
  skillPatch?: StageSkillDraftPatch | null
  stageParamsOverride?: StageParams | null
  confirmCost?: boolean
  shotId?: string | null
}): Promise<RunStageSkillTrialResult> {
  if (!isWorkflowStage(params.stage)) {
    throw new ApiError('INVALID_PARAMS', { message: `无效的阶段标识：${String(params.stage)}` })
  }

  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权试跑。' })
  }
  const run = mapBatchRunRow(runRow)
  const item = (run.items || []).find((row) => row.id === params.itemId)
  if (!item) {
    throw new ApiError('NOT_FOUND', { message: '工作流条目不存在。' })
  }
  const stageConfig = run.templateSnapshot.stages.find((s) => s.stage === params.stage)

  const baseSkill = stageUsesWorkflowSkill(params.stage)
    ? await resolveWorkflowSkill({
        workspaceOwnerId: params.workspaceOwnerId,
        skillId: params.skillIdOverride ?? stageConfig?.skillId,
        skillSlug: params.skillSlugOverride ?? (params.skillIdOverride ? undefined : stageConfig?.skillSlug),
        track: run.track,
        stage: params.stage,
      })
    : null
  const trialSkill = selectSkillSource(baseSkill ? mergeSkillWithDraftPatch(baseSkill, params.skillPatch) : null, stageSource(run.templateSnapshot.stageParams, params.stage))

  const mergedStageParams = {
    ...asRecord(trialSkill?.modelPreferences?.defaultStageParams),
    ...asRecord(stageConfig?.options),
    ...asRecord(run.templateSnapshot.stageParams?.[params.stage]),
    ...asRecord(params.stageParamsOverride),
  }

  const startedAtMs = Date.now()
  let trialOutput: unknown

  if (params.stage === 'script_analysis') {
    if (!trialSkill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
    trialOutput = await executeStage1ScriptAnalysisCore({
      workspaceOwnerId: params.workspaceOwnerId,
      projectId: run.projectId,
      modelConfig: run.modelConfig,
      item,
      skill: trialSkill,
      stageParams: mergedStageParams as ScriptAnalysisStageParams,
    })
  } else if (params.stage === 'script_rewrite') {
    if (!trialSkill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
    trialOutput = await executeStage2ScriptRewriteCore({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: run.projectId,
      modelConfig: run.modelConfig,
      item,
      skill: trialSkill,
      stageParams: mergedStageParams as ScriptRewriteStageParams,
      stageModelOverride: stageConfig?.modelKey,
    })
  } else if (params.stage === 'asset_extraction') {
    if (!trialSkill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
    // Trial runs S3A extraction ONLY (never spends image credits during A/B trial!)
    trialOutput = await executeStage3AssetExtractLlmCore({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: run.projectId,
      modelConfig: run.modelConfig,
      item,
      skill: trialSkill,
      stageParams: mergedStageParams as AssetExtractionStageParams,
      stageModelOverride: stageConfig?.modelKey,
    })
  } else if (params.stage === 'storyboard') {
    if (!trialSkill) throw new ApiError('INTERNAL_ERROR', { message: '缺少当前阶段 Skill 配置。' })
    trialOutput = await executeStage4StoryboardCore({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      projectId: run.projectId,
      modelConfig: run.modelConfig,
      item,
      skill: trialSkill,
      stageParams: mergedStageParams as StoryboardStageParams,
      stageModelOverride: stageConfig?.modelKey,
    })
  } else {
    // S5 trial: dry-run preview or direct shot generation using global model config & stageParams (no Skill)
    const s4 = item.stageOutputs.storyboard
    if (!s4 || s4.shots.length === 0) throw new ApiError('INVALID_PARAMS', { message: '请先完成 S4 分镜，再试跑视频生成。' })
    if (params.shotId && !s4.shots.some((shot) => shot.shotId === params.shotId)) throw new ApiError('NOT_FOUND', { message: '未找到试跑镜头。' })
    const effectiveParams = { ...mergedStageParams } as VideoGenStageParams
    const explicitTrialOverride = (params.stageParamsOverride as VideoGenStageParams | null | undefined) || {}
    const trialViewer: ModelViewerContext = {
      userId: params.actorId,
      actorId: params.actorId,
      workspaceOwnerId: params.workspaceOwnerId,
    }
    const videoPriority = resolveStageVideoModelPriority({
      overrideModelKey: explicitTrialOverride.videoModelKey,
      stageModelKey: stageConfig?.modelKey,
      userSelectedVideoModelKey: run.modelConfig.videoModelKey,
      platformDefaultVideoModelKey: resolvePlatformDefaultForExecutor(getPlatformServiceConfigResponse(), 'video', trialViewer),
    })
    const resolved = await resolveValidatedModelForStage({
      workspaceOwnerId: params.workspaceOwnerId,
      actorId: params.actorId,
      requestedModelKey: videoPriority.requestedModelKey,
      explicitRequested: videoPriority.explicitRequested,
      type: 'video',
    })
    const effectiveRuntimeTrialVideoKey = resolveEffectiveRuntimeVideoModelKey(resolved, trialViewer)
    const caps = resolveVideoCapabilitiesSummary(effectiveRuntimeTrialVideoKey)
    const rawTrialAspectRatio = normalizeVideoAspectRatio(
      explicitTrialOverride.aspectRatio
        || run.modelConfig.videoAspectRatio
        || effectiveParams.aspectRatio
        || s4.aspectRatio,
      '9:16',
    )
    const trialFallbackRatio: VideoAspectRatio =
      s4.aspectRatio && s4.aspectRatio !== 'adaptive' ? s4.aspectRatio : '9:16'
    const aspectRatio: VideoAspectRatio =
      !caps.supportsAdaptiveAspectRatio && rawTrialAspectRatio === 'adaptive'
        ? trialFallbackRatio
        : rawTrialAspectRatio
    const preferredResolution = cleanText(explicitTrialOverride.resolution)
      || cleanText(run.modelConfig.videoResolution)
      || cleanText(effectiveParams.resolution)
      || '480p'
    const resolution = caps.resolutionOptions.find((value) => value.toLowerCase() === preferredResolution.toLowerCase())
      || caps.resolutionOptions.find((value) => value.toLowerCase() === '480p')
      || caps.resolutionOptions[0]
      || '480p'
    const inputMode = normalizeVideoInputMode(
      explicitTrialOverride.inputMode || run.modelConfig.videoInputMode || effectiveParams.inputMode,
      'text',
    )
    if (params.confirmCost === true && !params.shotId) throw new ApiError('INVALID_PARAMS', { message: '真实试跑会消耗视频额度，必须指定唯一 shotId。' })
    const targetShots = params.shotId ? s4.shots.filter((shot) => shot.shotId === params.shotId) : s4.shots
    const durationSeconds = pickClosestAllowedDuration(
      explicitTrialOverride.durationSeconds || run.modelConfig.videoDurationSeconds || effectiveParams.durationSeconds || 5,
      caps.durationRange.allowed,
    )
    const generateAudio = caps.supportsGenerateAudio
      ? (explicitTrialOverride.generateAudio ?? run.modelConfig.videoGenerateAudio ?? effectiveParams.generateAudio ?? true)
      : false
    const trialPromptExtend = resolveWanPromptExtend({
      modelKey: effectiveRuntimeTrialVideoKey,
      sources: [explicitTrialOverride, effectiveParams],
    })
    if (params.confirmCost !== true && params.shotId) {
      throw new ApiError('INVALID_PARAMS', { message: '真实试跑会消耗视频额度；仅预览请省略 shotId，真实试跑请设置 confirmCost=true。' })
    }
    if (params.confirmCost !== true) {
      const s3Items = item.stageOutputs.asset_extraction?.items || []
      const matById = await loadStage5ReferenceMaterials({
        workspaceOwnerId: params.workspaceOwnerId,
        s3Items,
        itemReferenceMaterialIds: item.inputPayload.referenceMaterialIds,
      })
      const visualStyle = resolveEffectiveWorkflowVisualStyle(run.modelConfig)
      const previewShots = targetShots.map((shot) => {
        const plan = buildStage5ShotSubmissionPlan({
          shot,
          s3Items,
          matById,
          videoCaps: caps,
          defaultInputMode: inputMode,
          generateAudio,
          defaultDurationSeconds: durationSeconds,
          itemReferenceMaterialIds: item.inputPayload.referenceMaterialIds,
          visualStylePrompt: visualStyle.prompt,
          videoModelKey: effectiveRuntimeTrialVideoKey,
          referenceSyntax: explicitTrialOverride.referenceSyntax || effectiveParams.referenceSyntax,
          aspectRatio,
          resolution,
          promptExtend: trialPromptExtend,
        })
        return {
          shotId: shot.shotId,
          prompt: plan.compiledPrompt,
          rawPrompt: plan.prepared.prompt,
          durationSeconds: plan.shotDuration,
          inputMode: plan.effectiveInputMode,
          generateAudio: plan.shotGenerateAudio,
          mediaReferences: plan.effectiveInputMode === 'text',
          referencedAssetIds: plan.prepared.effectiveReferencedAssetIds,
          unresolvedMentions: plan.unresolvedMentions,
          referenceMedia: {
            images: plan.prepared.refImageEntries.map((entry, idx) => ({
              index: idx + 1,
              materialId: entry.material.id,
              assetId: entry.asset.id,
              title: entry.fallbackName,
              kind: entry.kind ?? 'other',
              mentionNames: entry.mentionNames,
            })),
            videos: plan.finalVideoEntries.map((entry, idx) => ({
              index: idx + 1,
              materialId: entry.material.id,
              title: entry.fallbackName,
              mentionNames: entry.mentionNames,
            })),
            audios: plan.finalAudioEntries.map((entry, idx) => ({
              index: idx + 1,
              materialId: entry.material.id,
              title: entry.fallbackName,
              mentionNames: entry.mentionNames,
            })),
          },
        }
      })
      trialOutput = {
        dryRun: true, modelKey: resolved.modelKey, aspectRatio, resolution, generateAudio, inputMode, durationSeconds,
        ...(typeof trialPromptExtend === 'boolean' ? { promptExtend: trialPromptExtend } : {}),
        shotCount: targetShots.length, shotIds: targetShots.map((shot) => shot.shotId),
        shots: previewShots,
        note: '当前为参数预览，不会消耗视频额度；真实试跑须单镜且 confirmCost=true。',
      }
    } else {
      const latestRow = await readBatchItemRow(item.id, params.workspaceOwnerId)
      if (!latestRow) throw new ApiError('NOT_FOUND', { message: '工作流条目不存在或无权操作。' })
      const latest = mapBatchItemRow(latestRow)
      const activeTake = latest.stageOutputs.video_gen?.shots.find((shot) => shot.shotId === params.shotId)?.takes.some((take) => take.status === 'queued' || take.status === 'processing')
      if (activeTake || latest.stageStates.video_gen.status === 'running') {
        throw new ApiError('STAGE_ALREADY_RUNNING', { message: '该镜头正在生成，请稍候。' })
      }
      const result = await executeStage5VideoGenCore({
        workspaceOwnerId: params.workspaceOwnerId, actorId: params.actorId, projectId: run.projectId, item: latest,
        stageConfig, modelConfig: run.modelConfig, stageParams: effectiveParams,
        stageParamsOverride: (params.stageParamsOverride as VideoGenStageParams | null | undefined) ?? null,
        shotIds: [params.shotId!], locale: 'zh',
      })
      if (result.taskIds.length > 0) {
        await registerLateAsyncArtifact({ itemId: item.id, workspaceOwnerId: params.workspaceOwnerId, stage: 'video_gen', output: result.output, taskIds: result.taskIds })
      }
      trialOutput = { dryRun: false, modelKey: resolved.modelKey, aspectRatio, resolution, generateAudio, inputMode, durationSeconds, shotCount: 1, shotId: params.shotId, taskIds: result.taskIds, output: result.output, note: '真实单镜试跑已提交，会消耗视频额度。' }
    }
  }

  return {
    stage: params.stage,
    baseSkill: baseSkill
      ? {
          id: baseSkill.id,
          slug: baseSkill.slug,
          name: baseSkill.name,
          version: baseSkill.version,
        }
      : null,
    trialOutput,
    rawSkillPatch: params.skillPatch || {},
    durationMs: Math.max(1, Date.now() - startedAtMs),
  }
}

// Also export short alias requested in product notes
export const runSkillTrial = runStageSkillTrial

/**
 * Admin AI-Assisted Skill Refinement:
 * Takes a Skill + review feedback + optional sample output and asks the LLM to produce
 * an actionable, diffable `SkillRefineProposal` ready for A/B trial or immutable `v+1` publish.
 */
export async function refineWorkflowSkillWithAi(params: {
  workspaceOwnerId: string
  actorId: string
  allowSkipBilling?: boolean
  skillId: string
  feedback: string
  sampleOutput?: unknown
  projectId?: string
  modelKey?: string | null
}): Promise<SkillRefineProposal> {
  const feedback = cleanText(params.feedback)
  if (!feedback) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入您希望优化 Skill 的具体问题或方向。' })
  }

  const skill = await getWorkflowSkillById({
    workspaceOwnerId: params.workspaceOwnerId,
    skillId: params.skillId,
  })
  if (!skill) {
    throw new ApiError('NOT_FOUND', { message: '目标 Skill 不存在或无权访问。' })
  }

  const currentPackage = resolveSkillPackage(skill)
  const metaSystemPrompt = `你是资深 AI 提示词工程专家与标准 Agent Skill 架构师（SKILL.md + references/ + assets/ + scripts/）。
你的任务是根据管理员的审核反馈与可选样本输出，对一个工作流 Agent Skill 包进行精准、克制、模块化且可验证的升级迭代。

迭代铁律：
1. 必须完整保留原有 JSON 输出 Schema 字段结构与强约束（绝不能破坏下游解析器字段名！）。
2. 采用标准分层架构优化：核心精炼指令保留在 SKILL.md（对应 nextSystemPrompt），把冗长细则/参考手册拆分或更新到 references/*.md，把模板与示例放到 assets/*，把确定性校验脚本放到 scripts/*.py，不要退化成臃肿的单体系统提示词。
3. 支持直接输出 nextFiles（仅需提供要新增或修改的文件相对路径 -> 完整 UTF-8 内容，如 "SKILL.md"、"references/rules.md"），系统会自动与未改动文件合并。
4. 清晰列出 2-5 条具体改动摘要（changeSummary）以及一句用于版本记录的变更说明（changeNote）。

严格只输出 JSON：
{
  "changeSummary": ["改动点1", "改动点2", "改动点3"],
  "nextName": "Skill 名称（若无需改名则保留原名）",
  "nextDescription": "更新后的简要说明",
  "nextSystemPrompt": "完整的升级版 SKILL.md 核心指令正文（精炼高信噪比，禁止省略号占位！）",
  "nextFiles": {
    "references/example-rule.md": "可选：按需新增或更新的参考文档内容"
  },
  "nextFewShotExamples": [
    { "title": "示例名", "input": "示例输入", "output": "示例输出" }
  ],
  "nextQcRules": {
    "maxChars": 900,
    "minShots": 4,
    "maxShots": 8,
    "requiredKeywords": [],
    "forbiddenKeywords": [],
    "checklist": ["质检项1", "质检项2"]
  },
  "nextModelPreferences": {
    "temperature": 0.5
  },
  "changeNote": "简明版本发布备注（40字内）"
}`

  const userPrompt = [
    `当前 Agent Skill 基础信息（目录：${currentPackage.dirName}/ · 阶段：${skill.stage} / 赛道：${skill.track} / 当前版本：v${skill.version}）：`,
    JSON.stringify({
      name: skill.name,
      slug: skill.slug,
      description: skill.description,
      systemPrompt: skill.systemPrompt,
      packageFiles: Object.fromEntries(
        Object.entries(currentPackage.files).map(([rel, content]) => [
          rel,
          content.length > 4000 ? `${content.slice(0, 4000)}\n...[truncated]` : content,
        ]),
      ),
      fewShotExamples: skill.fewShotExamples,
      qcRules: skill.qcRules,
      modelPreferences: skill.modelPreferences,
    }, null, 2),
    `管理员迭代反馈与要求：\n${feedback}`,
    params.sampleOutput !== undefined && params.sampleOutput !== null
      ? `最近一次产出样本（供问题定位）：\n${JSON.stringify(params.sampleOutput, null, 2).slice(0, 6000)}`
      : '',
  ].filter(Boolean).join('\n\n')

  const { json, modelKey } = await callWorkflowLlmJson({
    workspaceOwnerId: params.workspaceOwnerId,
    actorId: params.actorId,
    projectId: params.projectId || 'skill-studio',
    action: 'batch-workflow.skill_refine',
    modelKey: params.modelKey || NORI_DEFAULT_MODEL_KEYS.llm,
    explicitModel: Boolean(params.modelKey),
    temperature: 0.35,
    systemPrompt: metaSystemPrompt,
    userPrompt,
    maxTokens: 12000,
    // BILL-011: Only platform super_admin may skip billing when refining skills; B2B tenant admins pay normal LLM billing
    skipBilling: params.allowSkipBilling === true,
  })

  const rawNextFiles = json.nextFiles && typeof json.nextFiles === 'object' && !Array.isArray(json.nextFiles)
    ? Object.fromEntries(
        Object.entries(json.nextFiles as Record<string, unknown>)
          .filter(([, val]) => typeof val === 'string') as Array<[string, string]>,
      )
    : null
  const mergedPackage = normalizeSkillPackage(
    {
      dirName: currentPackage.dirName,
      files: {
        ...currentPackage.files,
        ...(rawNextFiles || {}),
      },
    },
    {
      slug: skill.slug,
      name: cleanText(json.nextName, skill.name),
      track: skill.track,
      stage: skill.stage,
      version: skill.version + 1,
      description: json.nextDescription !== undefined ? (cleanText(json.nextDescription) || null) : skill.description,
      systemPrompt: cleanText(json.nextSystemPrompt, skill.systemPrompt),
    },
  )
  const syncedAssets = trySyncStructuredAssetsFromPackage(mergedPackage)
  const nextSystemPrompt = cleanText(json.nextSystemPrompt, mergedPackage.instructions || skill.systemPrompt)
  const rawExamples = Array.isArray(json.nextFewShotExamples) ? json.nextFewShotExamples : skill.fewShotExamples
  const nextFewShotExamples: WorkflowSkillFewShotExample[] = rawExamples
    .map((entry) => {
      const obj = asRecord(entry)
      const title = cleanText(obj.title)
      const input = cleanText(obj.input)
      const output = cleanText(obj.output)
      if (!title && !input && !output) return null
      return { title: title || '示例', input, output }
    })
    .filter((x): x is WorkflowSkillFewShotExample => Boolean(x))
    .slice(0, 10)

  const nextQcRules: WorkflowSkillQcRules | null =
    json.nextQcRules && typeof json.nextQcRules === 'object' && !Array.isArray(json.nextQcRules)
      ? mergeOptionalRecord(skill.qcRules as Record<string, unknown> | null, json.nextQcRules as Record<string, unknown>) as WorkflowSkillQcRules | null
      : json.nextQcRules === null
        ? null
        : skill.qcRules

  const nextModelPreferences: WorkflowSkillModelPreferences | null =
    json.nextModelPreferences && typeof json.nextModelPreferences === 'object' && !Array.isArray(json.nextModelPreferences)
      ? mergeOptionalRecord(skill.modelPreferences as Record<string, unknown> | null, json.nextModelPreferences as Record<string, unknown>) as WorkflowSkillModelPreferences | null
      : json.nextModelPreferences === null
        ? null
        : skill.modelPreferences

  const changeSummary = cleanStringArray(json.changeSummary)

  return {
    skillId: skill.id,
    skillSlug: skill.slug,
    baseVersion: skill.version,
    stage: skill.stage,
    changeSummary: changeSummary.length > 0 ? changeSummary : ['根据审核反馈优化提示词指令与模块化结构'],
    nextName: cleanText(json.nextName, skill.name),
    nextDescription: json.nextDescription !== undefined ? (cleanText(json.nextDescription) || null) : skill.description,
    nextSystemPrompt,
    nextFewShotExamples: syncedAssets.fewShotExamples ?? nextFewShotExamples,
    nextQcRules: syncedAssets.qcRules ?? nextQcRules,
    nextModelPreferences,
    nextSkillPackage: mergedPackage,
    changeNote: cleanText(json.changeNote, feedback.slice(0, 80)),
    modelKey,
  }
}

/**
 * Advances a BatchRun across items & stages:
 * - Always syncs async S3 image & S5 video task statuses first.
 * - In `gated` mode: stops cleanly at `manual_review` gates (`waiting_review`) or async jobs (`running`).
 * - In `auto` mode: flows seamlessly across S1 -> S2 -> S3A+S3B -> [async poll] -> S4 -> S5 -> [async poll] -> completed.
 * - Exposes `hasPendingAsyncTasks` so frontend polling knows to keep polling & auto-continuing!
 */
export async function advanceBatchRun(params: {
  workspaceOwnerId: string
  actorId: string
  batchRunId: string
  maxSteps?: number
  itemIds?: string[]
  approveWaitingReview?: boolean
  locale?: 'zh' | 'en'
}): Promise<AdvanceBatchRunResult> {
  await syncBatchItemTaskStatuses({
    workspaceOwnerId: params.workspaceOwnerId,
    batchRunId: params.batchRunId,
  })

  const runRow = await prisma.batchRun.findFirst({
    where: { deletedAt: null, id: params.batchRunId, userId: params.workspaceOwnerId },
    include: { items: { orderBy: { index: 'asc' } } },
  })
  if (!runRow) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在或无权推进。' })
  }
  if (runRow.status === 'paused') {
    throw new ApiError('CONFLICT', { message: '该工作流批次已暂停，请先恢复后再推进。' })
  }

  const mappedRun = mapBatchRunRow(runRow)
  const shouldAutoApproveWaiting = mappedRun.runMode === 'auto' || params.approveWaitingReview === true
  const maxSteps = Math.max(1, Math.min(60, params.maxSteps ?? 24))
  const filterSet = params.itemIds && params.itemIds.length > 0 ? new Set(params.itemIds) : null
  const executedSteps: AdvanceBatchRunResult['executedSteps'] = []

  const remainingSteps = maxSteps
  const candidateItems: BatchItemDTO[] = (mappedRun.items || []).filter((item) => {
    if (filterSet && !filterSet.has(item.id)) return false
    if (item.status === 'queued' || item.status === 'failed') return true
    if (shouldAutoApproveWaiting && item.status === 'waiting_review') return true
    return false
  })

  async function scheduleItem(initialItem: BatchItemDTO) {
    let activeItem = initialItem
    if (shouldAutoApproveWaiting && activeItem.status === 'waiting_review') {
      const waitingStage = activeItem.currentStage
      const pendingS3Assets = waitingStage === 'asset_extraction' && mappedRun.runMode === 'auto'
        && Boolean(activeItem.stageOutputs.asset_extraction?.items?.some((asset) => asset.status === 'pending' && !isReverseLocation(asset)))
      if (pendingS3Assets) {
        try {
          const generated = await generateBatchItemAssets({
            workspaceOwnerId: params.workspaceOwnerId,
            actorId: params.actorId,
            batchRunId: params.batchRunId,
            itemId: activeItem.id,
            locale: params.locale || 'zh',
            expectedRevision: activeItem.revision ?? 0,
          })
          activeItem = generated.item
          executedSteps.push({ itemId: activeItem.id, itemTitle: activeItem.title, stage: 'asset_extraction', outcome: 'running' })
          return
        } catch (error) {
          executedSteps.push({ itemId: activeItem.id, itemTitle: activeItem.title, stage: 'asset_extraction', outcome: 'failed', error: error instanceof Error ? error.message : String(error) })
          return
        }
      }
      try {
        const approved = await reviewBatchItemStage({
          workspaceOwnerId: params.workspaceOwnerId,
          actorId: params.actorId,
          batchRunId: params.batchRunId,
          itemId: activeItem.id,
          stage: waitingStage,
          action: 'approve',
          reviewNote: '全自动推进自动确认通过',
          expectedRevision: activeItem.revision ?? 0,
        })
        activeItem = approved.item
      } catch (error) {
        executedSteps.push({
          itemId: activeItem.id,
          itemTitle: activeItem.title,
          stage: waitingStage,
          outcome: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
        return
      }
    }

    if (activeItem.status !== 'queued' && activeItem.status !== 'failed') return
    let stage = activeItem.currentStage
    if (stage === 'script_rewrite' && activeItem.stageStates.script_rewrite?.status === 'skipped') {
      const nextAfterSkipped = getNextWorkflowStage('script_rewrite', mappedRun.templateSnapshot.stages)
      if (!nextAfterSkipped) return
      stage = nextAfterSkipped
    }
    try {
      const result = await runBatchItemStage({
        workspaceOwnerId: params.workspaceOwnerId,
        actorId: params.actorId,
        batchRunId: params.batchRunId,
        itemId: activeItem.id,
        stage,
        locale: params.locale || 'zh',
        expectedRevision: activeItem.revision ?? 0,
      })
      executedSteps.push({
        itemId: activeItem.id,
        itemTitle: activeItem.title,
        stage,
        outcome: result.outcome,
        ...(result.item.errorMessage ? { error: result.item.errorMessage } : {}),
      })
    } catch (error) {
      executedSteps.push({ itemId: activeItem.id, itemTitle: activeItem.title, stage, outcome: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
  }

  for (let index = 0; index < Math.min(candidateItems.length, remainingSteps); index += 4) {
    await Promise.all(candidateItems.slice(index, index + 4).map(scheduleItem))
  }

  const finalRun = await recomputeBatchRunSummary(params.batchRunId)
  if (!finalRun) {
    throw new ApiError('NOT_FOUND', { message: '工作流批次不存在。' })
  }

  return {
    run: finalRun,
    hasPendingAsyncTasks: finalRun.hasPendingAsyncTasks,
    executedSteps,
  }
}
