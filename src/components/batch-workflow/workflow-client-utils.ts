import { readApiErrorMessage } from '@/lib/api/read-error-message'
import {
  inferKnownVideoDurationOptions,
  isBopbopModelKey,
  supportsFirstFrameForVideoModel,
} from '@/lib/canvas/generator-options'
import {
  hasBatchRunPendingAsyncTasks,
  stageUsesWorkflowSkill,
  type BatchItemDTO,
  type BatchRunDTO,
  type VideoAspectRatio,
  type VideoGenArtifact,
  type VideoGenShotEntry,
  type WorkflowQcReport,
  type WorkflowQcViolation,
  type WorkflowSkillDTO,
  type WorkflowStage,
} from '@/lib/batch-workflow/types'
import {
  readModelNumericOptions,
  readModelStringOptions,
  resolveVideoAspectRatioOptions,
  supportsAdaptiveVideoAspectRatio,
} from './model-config-normalize'

export interface VideoCapabilityModel {
  modelKey?: string | null
  value?: string | null
  runtimeModelKey?: string | null
  firstLastFrame?: boolean
  supportGenerateAudio?: boolean
  supportsFirstFrame?: boolean
  supportsAdaptiveAspectRatio?: boolean
  options?: Record<string, unknown> | null
  capabilities?: {
    video?: Record<string, unknown> | null
    [key: string]: unknown
  } | null
  raw?: {
    modelKey?: string | null
    runtimeModelKey?: string | null
    firstLastFrame?: boolean
    supportGenerateAudio?: boolean
    supportsFirstFrame?: boolean
    supportsAdaptiveAspectRatio?: boolean
    options?: Record<string, unknown> | null
    capabilities?: {
      video?: Record<string, unknown> | null
      [key: string]: unknown
    } | null
    [key: string]: unknown
  } | null
}

export interface ResolvedVideoCapabilities {
  supportsFirstLastFrame: boolean
  supportsFirstFrame: boolean
  supportsAdaptiveAspectRatio: boolean
  supportGenerateAudio: boolean
  minDurationSec: number
  maxDurationSec: number
  durationOptions: number[]
  resolutionOptions: string[]
  aspectRatioOptions: VideoAspectRatio[]
}

const DEFAULT_VIDEO_RESOLUTION_OPTIONS: readonly string[] = ['480p', '720p', '1080p']
const TEXT_ONLY_GENERATION_MODES = new Set(['text', 't2v', 'text_to_video', 'text-to-video'])

function readPositiveNumber(value: unknown): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : null
}

function buildDurationRangeArray(minSec: number, maxSec: number): number[] {
  const start = Math.ceil(minSec)
  const end = Math.floor(maxSec)
  if (end >= start && end - start <= 120) {
    return Array.from({ length: end - start + 1 }, (_, idx) => start + idx)
  }
  return Array.from(new Set([minSec, maxSec]))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b)
}

/**
 * Single client source of truth for resolving a video model's supported
 * capabilities (input modes, durations, resolutions, aspect ratios, audio).
 */
export function resolveVideoModelMeta(
  model?: VideoCapabilityModel | null,
  fallbackModelKey?: string | null,
): ResolvedVideoCapabilities {
  const raw = model?.raw ?? null
  const options = (
    raw?.options
    ?? model?.options
    ?? raw?.capabilities?.video
    ?? model?.capabilities?.video
    ?? null
  ) as Record<string, unknown> | null

  const effectiveModelKey = (
    (typeof raw?.runtimeModelKey === 'string' && raw.runtimeModelKey.trim())
    || (typeof model?.runtimeModelKey === 'string' && model.runtimeModelKey.trim())
    || (typeof raw?.modelKey === 'string' && raw.modelKey.trim())
    || (typeof model?.modelKey === 'string' && model.modelKey.trim())
    || (typeof model?.value === 'string' && model.value.trim())
    || (typeof fallbackModelKey === 'string' && fallbackModelKey.trim())
    || ''
  )

  const generationModes = readModelStringOptions(options, ['generationModeOptions', 'generationMode'])
  const lowerModes = generationModes.map((value) => value.toLowerCase())

  const explicitFirstLast =
    typeof raw?.firstLastFrame === 'boolean' ? raw.firstLastFrame
    : typeof model?.firstLastFrame === 'boolean' ? model.firstLastFrame
    : typeof options?.firstLastFrame === 'boolean' ? options.firstLastFrame
    : typeof options?.firstlastframe === 'boolean' ? options.firstlastframe
    : false
  const supportsFirstLastFrame = Boolean(model)
    && explicitFirstLast
    && (lowerModes.length === 0 || lowerModes.includes('firstlastframe') || lowerModes.includes('first_last_frame'))

  const isTextOnlyMode = lowerModes.length > 0 && lowerModes.every((mode) => TEXT_ONLY_GENERATION_MODES.has(mode))
  const explicitSupportsFirstFrame =
    typeof raw?.supportsFirstFrame === 'boolean' ? raw.supportsFirstFrame
    : typeof model?.supportsFirstFrame === 'boolean' ? model.supportsFirstFrame
    : typeof options?.supportsFirstFrame === 'boolean' ? options.supportsFirstFrame
    : undefined
  const supportsFirstFrame = isTextOnlyMode
    ? false
    : typeof explicitSupportsFirstFrame === 'boolean'
      ? explicitSupportsFirstFrame
      : (effectiveModelKey ? supportsFirstFrameForVideoModel(effectiveModelKey) : true)

  const generateAudioBoolOptions = Array.isArray(options?.generateAudioOptions)
    ? options.generateAudioOptions.filter((value): value is boolean => typeof value === 'boolean')
    : Array.isArray(options?.generateAudio)
      ? options.generateAudio.filter((value): value is boolean => typeof value === 'boolean')
      : []
  const supportGenerateAudio = Boolean(model) && (
    typeof raw?.supportGenerateAudio === 'boolean' ? raw.supportGenerateAudio
    : typeof model?.supportGenerateAudio === 'boolean' ? model.supportGenerateAudio
    : typeof options?.supportGenerateAudio === 'boolean' ? options.supportGenerateAudio
    : typeof options?.generateAudio === 'boolean' ? options.generateAudio
    : generateAudioBoolOptions.includes(true)
  )

  const explicitDiscreteDurations = readModelNumericOptions(options, ['durationOptions', 'duration'])
  const explicitMin = readPositiveNumber(options?.minDurationSeconds ?? options?.minDuration)
  const explicitMax = readPositiveNumber(options?.maxDurationSeconds ?? options?.maxDuration)
  const inferredDurations =
    explicitDiscreteDurations.length === 0 && explicitMin === null && explicitMax === null
      ? inferKnownVideoDurationOptions(effectiveModelKey)
      : null
  const discreteDurations = explicitDiscreteDurations.length > 0
    ? explicitDiscreteDurations
    : (inferredDurations ?? [])

  let minDurationSec = discreteDurations.length > 0 ? discreteDurations[0] : 4
  if (explicitMin !== null) {
    minDurationSec = discreteDurations.length > 0
      ? Math.min(minDurationSec, explicitMin)
      : explicitMin
  }
  let maxDurationSec = discreteDurations.length > 0
    ? discreteDurations[discreteDurations.length - 1]
    : 15
  if (explicitMax !== null && explicitMax >= minDurationSec) {
    maxDurationSec = discreteDurations.length > 0
      ? Math.max(maxDurationSec, explicitMax)
      : explicitMax
  }

  let durationOptions: number[]
  if (discreteDurations.length > 0) {
    const merged = [...discreteDurations]
    const maxDiscrete = discreteDurations[discreteDurations.length - 1]
    if (explicitMax !== null && explicitMax > maxDiscrete) {
      const isStepOne = discreteDurations.every((val, idx, arr) => idx === 0 || val - arr[idx - 1] === 1)
      if (isStepOne && Math.floor(explicitMax) - maxDiscrete <= 120) {
        for (let sec = Math.floor(maxDiscrete) + 1; sec <= Math.floor(explicitMax); sec += 1) {
          merged.push(sec)
        }
      } else {
        merged.push(explicitMax)
      }
    }
    durationOptions = Array.from(new Set(merged))
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((a, b) => a - b)
  } else {
    durationOptions = buildDurationRangeArray(minDurationSec, maxDurationSec)
  }

  const parsedResolutions = readModelStringOptions(options, ['resolutionOptions', 'resolution', 'resolutions'])
  const resolutionOptions = parsedResolutions.length > 0
    ? parsedResolutions
    : [...DEFAULT_VIDEO_RESOLUTION_OPTIONS]

  const aspectTarget = model ?? (effectiveModelKey ? { modelKey: effectiveModelKey } : null)
  const aspectRatioOptions = resolveVideoAspectRatioOptions(aspectTarget)
  const supportsAdaptiveAspectRatio = supportsAdaptiveVideoAspectRatio(aspectTarget)

  return {
    supportsFirstLastFrame,
    supportsFirstFrame,
    supportsAdaptiveAspectRatio,
    supportGenerateAudio,
    minDurationSec,
    maxDurationSec,
    durationOptions,
    resolutionOptions,
    aspectRatioOptions,
  }
}

export function hasExplicitVideoAudioCapability(
  model?: VideoCapabilityModel | null,
): boolean {
  if (!model) return false
  const raw = model.raw ?? null
  const options = (
    raw?.options
    ?? model.options
    ?? raw?.capabilities?.video
    ?? model.capabilities?.video
    ?? null
  ) as Record<string, unknown> | null
  return (
    typeof raw?.supportGenerateAudio === 'boolean'
    || typeof model.supportGenerateAudio === 'boolean'
    || typeof options?.supportGenerateAudio === 'boolean'
    || typeof options?.generateAudio === 'boolean'
    || Array.isArray(options?.generateAudioOptions)
    || Array.isArray(options?.generateAudio)
  )
}

export function resolveVideoSupportGenerateAudio(
  model?: VideoCapabilityModel | null,
  fallbackModelKey?: string | null,
): boolean {
  const caps = resolveVideoModelMeta(model, fallbackModelKey)
  if (hasExplicitVideoAudioCapability(model)) {
    return caps.supportGenerateAudio
  }
  const effectiveKey =
    (typeof model?.raw?.modelKey === 'string' && model.raw.modelKey.trim())
    || (typeof model?.modelKey === 'string' && model.modelKey.trim())
    || (typeof model?.value === 'string' && model.value.trim())
    || (typeof fallbackModelKey === 'string' && fallbackModelKey.trim())
    || ''
  return !isBopbopModelKey(effectiveKey)
}

export function findMatchingVideoModel<T extends VideoCapabilityModel>(
  videoModelKey: string | null | undefined,
  models: readonly T[],
  modelAliases?: Readonly<Record<string, string>> | null,
): T | null {
  const key = (videoModelKey || '').trim()
  if (!key || models.length === 0) return null
  const exact = models.find((model) => model.modelKey === key || model.value === key)
  if (exact) return exact
  const aliasTarget = modelAliases?.[key]?.trim()
  if (aliasTarget) {
    const byAlias = models.find(
      (model) => model.modelKey === aliasTarget || model.value === aliasTarget,
    )
    if (byAlias) return byAlias
  }
  const byRuntime = models.find(
    (model) => model.runtimeModelKey === key || model.raw?.runtimeModelKey === key,
  )
  if (byRuntime) return byRuntime
  const lowerKey = key.toLowerCase()
  const lowerAlias = aliasTarget?.toLowerCase()
  return models.find((model) => {
    const candidates = [model.modelKey, model.value, model.runtimeModelKey, model.raw?.runtimeModelKey]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase())
    return candidates.includes(lowerKey) || (lowerAlias ? candidates.includes(lowerAlias) : false)
  }) ?? null
}

export function resolveVideoCapabilities(
  videoModelKey: string,
  rawVideoModels: VideoCapabilityModel[],
  modelAliases?: Readonly<Record<string, string>> | null,
): ResolvedVideoCapabilities {
  const hit = findMatchingVideoModel(videoModelKey, rawVideoModels, modelAliases)
  return resolveVideoModelMeta(hit, videoModelKey)
}

export class WorkflowMutationError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
    this.name = 'WorkflowMutationError'
  }
}

export function expectedRevisionFor(item?: Pick<BatchItemDTO, 'revision'> | null): number {
  return typeof item?.revision === 'number' && Number.isFinite(item.revision) ? item.revision : 0
}

// Resolve the selection before scheduling React updates. An immediately chained
// step must already see the accepted review revision in the same event loop turn.
export function syncWorkflowSelection(
  items: readonly BatchItemDTO[],
  preferred: string | null | undefined,
  idRef: { current: string | null },
  revisionRef: { current: BatchItemDTO | null },
) {
  const selected = items.find(item => item.id === preferred)
    ?? items.find(item => item.id === idRef.current) ?? items[0] ?? null
  idRef.current = selected?.id ?? null
  revisionRef.current = selected
  return idRef.current
}

export function stageSkillOverride(canManageSkills: boolean, skillId?: string | null) {
  return canManageSkills && skillId ? { skillIdOverride: skillId } : {}
}

export function withExpectedRevision<T extends Record<string, unknown>>(
  body: T,
  item?: Pick<BatchItemDTO, 'revision'> | null,
): T & { expectedRevision: number } {
  return { ...body, expectedRevision: expectedRevisionFor(item) }
}

export function describeWorkflowApiError(
  code: string | undefined,
  fallback: string,
  context: 'generic' | 'asset' | 'take' | 'shot' = 'generic',
): string {
  if (code === 'STALE_REVISION') return `服务器已有更新：${fallback}`
  if (code === 'STAGE_ALREADY_RUNNING') {
    return context === 'shot' ? '该镜头正在生成，请稍候' : '该环节正在执行，请稍候'
  }
  if (code === 'QC_FAILED') return '质量检查未通过，已保留上一版内容，请查看违规项后重试或手工修改'
  if (code === 'ASSET_NOT_READY') {
    if (context === 'take') return '该镜头版本尚未生成完成，不能采用'
    if (context === 'asset') return '该资产版本尚未就绪'
    return '资产或视频版本尚未就绪'
  }
  if (code === 'MODEL_UNAVAILABLE') return '所选模型当前不可用，请换一个模型后重试'
  return fallback
}

export async function readWorkflowMutationError(
  response: Response,
  fallback: string,
  context: 'generic' | 'asset' | 'take' | 'shot' = 'generic',
): Promise<WorkflowMutationError> {
  let code: string | undefined
  try {
    const payload = await response.clone().json() as {
      code?: unknown
      error?: string | { code?: unknown } | null
    }
    const rawCode = payload.code ?? (typeof payload.error === 'object' ? payload.error?.code : undefined)
    if (typeof rawCode === 'string') code = rawCode
  } catch {
    // The user-facing parser below also handles non-JSON responses.
  }
  const serverMessage = await readApiErrorMessage(response, fallback)
  return new WorkflowMutationError(describeWorkflowApiError(code, serverMessage, context), code)
}

export function isStaleRevisionError(error: unknown): boolean {
  return error instanceof WorkflowMutationError && error.code === 'STALE_REVISION'
}

export function hasMeaningfulStageOutput(item: BatchItemDTO, stage: WorkflowStage, draft?: unknown): boolean {
  const output = draft ?? item.stageOutputs?.[stage]
  if (!output || typeof output !== 'object') return false
  if (stage === 'script_analysis') {
    const artifact = output as { beats?: unknown[]; fullScriptText?: string; editedScriptText?: string }
    return Boolean(artifact.beats?.length || artifact.editedScriptText?.trim() || artifact.fullScriptText?.trim())
  }
  if (stage === 'script_rewrite') return Boolean((output as { scenes?: unknown[] }).scenes?.length)
  if (stage === 'asset_extraction') return Boolean((output as { items?: unknown[] }).items?.length)
  if (stage === 'storyboard') return Boolean((output as { shots?: unknown[] }).shots?.length)
  return Boolean((output as { shots?: unknown[] }).shots?.length)
}

export function getStageRunBlockReason(item: BatchItemDTO, stage: WorkflowStage): string | null {
  if (hasMeaningfulStageOutput(item, stage)) return null
  const input = item.inputPayload
  const hasSource = Boolean(
    input.pastedScript?.trim()
    || input.sourceVideoMaterialId
    || input.sourceVideoStorageKey
    || input.sourceVideoUrl,
  )
  if (stage === 'script_analysis' && !hasSource) return '请先上传参考视频或粘贴剧本，再运行剧本解析。'
  if (stage === 'script_rewrite' && !hasMeaningfulStageOutput(item, 'script_analysis') && !input.pastedScript?.trim()) {
    return '请先完成剧本解析或粘贴原剧本，再运行洗稿。'
  }
  if (stage === 'asset_extraction'
    && !hasMeaningfulStageOutput(item, 'script_rewrite')
    && !hasMeaningfulStageOutput(item, 'script_analysis')
    && !input.pastedScript?.trim()) {
    return '请先完成剧本解析或洗稿，再提取资产。'
  }
  if (stage === 'storyboard' && !hasMeaningfulStageOutput(item, 'asset_extraction')) {
    return '请先生成资产清单，再制作分镜。'
  }
  if (stage === 'video_gen' && !hasMeaningfulStageOutput(item, 'storyboard')) {
    return '请先保存包含镜头的分镜，再生成视频。'
  }
  return null
}

export function getApprovalBlockReason(item: BatchItemDTO, stage: WorkflowStage, draft?: unknown): string | null {
  if (!hasMeaningfulStageOutput(item, stage, draft)) return '当前草稿为空或尚无产物，请先运行本环节。'
  const upstreamStage: Partial<Record<WorkflowStage, WorkflowStage>> = {
    script_rewrite: 'script_analysis',
    asset_extraction: 'script_rewrite',
    storyboard: 'asset_extraction',
    video_gen: 'storyboard',
  }
  const upstream = upstreamStage[stage]
  if (upstream && !hasMeaningfulStageOutput(item, upstream)) {
    if (stage === 'script_rewrite' && item.inputPayload.pastedScript?.trim()) return null
    if (stage === 'asset_extraction' && hasMeaningfulStageOutput(item, 'script_analysis')) return null
    return '上游产物为空，请先完成上一环节再确认。'
  }
  return null
}

export function isTrialForSkill(
  trial: { skillId: string; skillVersion: number; stage: WorkflowStage } | null,
  skill: Pick<WorkflowSkillDTO, 'id' | 'version' | 'stage'> | null,
): boolean {
  return Boolean(trial && skill && trial.skillId === skill.id && trial.skillVersion === skill.version && trial.stage === skill.stage)
}

export function hasBatchRunRunningStages(
  items?: readonly Pick<BatchItemDTO, 'stageStates'>[] | null,
): boolean {
  if (!items || items.length === 0) return false
  return items.some((item) => Object.values(item.stageStates || {}).some((state) => state?.status === 'running'))
}

export function getAutoWaitingReviewMessage(run: BatchRunDTO, item: BatchItemDTO): string | null {
  if (run.runMode !== 'auto') return null
  const state = item.stageStates?.[item.currentStage]
  if (state?.status !== 'waiting_review') return null
  return '自动模式已生成本环节产物，当前停在待确认状态；确认后才会继续提交下游生成。'
}

export function mergePolledRun(
  current: BatchRunDTO | null,
  incoming: BatchRunDTO,
  dirtyItemId?: string | null,
  dirtyStage?: WorkflowStage | null,
): BatchRunDTO {
  if (!current || current.id !== incoming.id || !dirtyItemId || !incoming.items) return incoming
  const previousItem = current.items?.find((item) => item.id === dirtyItemId)
  if (!previousItem) return incoming
  return {
    ...incoming,
    items: incoming.items.map((item) => {
      if (item.id !== dirtyItemId) return item
      if (!dirtyStage) {
        return { ...item, stageOutputs: previousItem.stageOutputs }
      }
      // Preserve only the stage actively being edited; keep fresh server outputs for all other stages.
      // For S3 asset_extraction, merge server-owned async image fields (versions/imageUrl/materialId/status)
      // while preserving the user's edited prompts/names/descriptions.
      if (dirtyStage === 'asset_extraction' && previousItem.stageOutputs.asset_extraction && item.stageOutputs.asset_extraction) {
        const incomingById = new Map(item.stageOutputs.asset_extraction.items.map((asset) => [asset.id, asset]))
        const mergedItems = previousItem.stageOutputs.asset_extraction.items.map((prevAsset) => {
          const fresh = incomingById.get(prevAsset.id)
          if (!fresh) return prevAsset
          return {
            ...prevAsset,
            status: fresh.status,
            imageUrl: fresh.imageUrl,
            storageKey: fresh.storageKey,
            materialId: fresh.materialId,
            toolboxAssetId: fresh.toolboxAssetId,
            taskId: fresh.taskId,
            errorMessage: fresh.errorMessage,
            versions: fresh.versions,
            selectedVersionIndex: fresh.selectedVersionIndex,
          }
        })
        return {
          ...item,
          stageOutputs: {
            ...item.stageOutputs,
            asset_extraction: {
              ...previousItem.stageOutputs.asset_extraction,
              items: mergedItems,
              readyCount: item.stageOutputs.asset_extraction.readyCount,
              pendingCount: item.stageOutputs.asset_extraction.pendingCount,
              failedCount: item.stageOutputs.asset_extraction.failedCount,
              totalCount: mergedItems.length,
            },
          },
        }
      }
      return {
        ...item,
        stageOutputs: {
          ...item.stageOutputs,
          [dirtyStage]: previousItem.stageOutputs[dirtyStage],
        },
      }
    }),
  }
}

function mergeConcurrentVideoGenArtifacts(
  current: VideoGenArtifact,
  incoming: VideoGenArtifact,
): VideoGenArtifact {
  const incomingById = new Map(incoming.shots.map((shot) => [shot.shotId, shot]))
  const currentById = new Map(current.shots.map((shot) => [shot.shotId, shot]))
  const mergedShots: VideoGenShotEntry[] = incoming.shots.map((incShot) => {
    const curShot = currentById.get(incShot.shotId)
    if (!curShot) return incShot
    const curTakes = Array.isArray(curShot.takes) ? curShot.takes : []
    const incTakes = Array.isArray(incShot.takes) ? incShot.takes : []
    const takes = [...curTakes]
    for (const take of incTakes) {
      const idx = takes.findIndex(
        (existing) => existing.takeIndex === take.takeIndex || (take.taskId && existing.taskId === take.taskId),
      )
      if (idx >= 0) {
        if (takes[idx].status === 'queued' && take.status !== 'queued') takes[idx] = take
      } else {
        takes.push(take)
      }
    }
    const curActive = curTakes.some((t) => t.status === 'queued' || t.status === 'processing')
    const incActive = incTakes.some((t) => t.status === 'queued' || t.status === 'processing')
    const selectedTakeIndex = incActive && !curActive
      ? Math.max(0, takes.length - 1)
      : curActive && !incActive
        ? curShot.selectedTakeIndex
        : Math.max(incShot.selectedTakeIndex, curShot.selectedTakeIndex)
    return {
      ...incShot,
      takes,
      selectedTakeIndex: Math.min(Math.max(-1, selectedTakeIndex), takes.length - 1),
    }
  })
  for (const curShot of current.shots) {
    if (!incomingById.has(curShot.shotId)) mergedShots.push(curShot)
  }
  let readyCount = 0
  let pendingCount = 0
  let failedCount = 0
  for (const shot of mergedShots) {
    const sel = shot.selectedTakeIndex >= 0 && shot.selectedTakeIndex < shot.takes.length
      ? shot.takes[shot.selectedTakeIndex]
      : [...shot.takes].reverse().find((t) => t.status === 'ready') || shot.takes.at(-1)
    if (sel?.status === 'ready') readyCount += 1
    else if (sel?.status === 'failed') failedCount += 1
    else pendingCount += 1
  }
  return {
    ...incoming,
    shots: mergedShots,
    totalCount: mergedShots.length,
    readyCount,
    pendingCount,
    failedCount,
  }
}

/**
 * Merges an incoming BatchRun response into the current run without ever letting
 * an older-revision out-of-order HTTP response regress a newer item revision.
 */
export function mergeBatchRunWithRevisionGuard(
  current: BatchRunDTO | null,
  incoming: BatchRunDTO,
  options?: {
    dirtyItemId?: string | null
    dirtyStage?: WorkflowStage | null
    allowEqualRevisionVideoMerge?: boolean
  },
): BatchRunDTO {
  const polled = mergePolledRun(current, incoming, options?.dirtyItemId, options?.dirtyStage)
  if (!current || current.id !== polled.id || !current.items || !polled.items) return polled
  const currentById = new Map(current.items.map((item) => [item.id, item]))
  let usedCurrent = false
  const mergedItems = polled.items.map((incomingItem) => {
    const currentItem = currentById.get(incomingItem.id)
    if (!currentItem) return incomingItem
    const currentRev = typeof currentItem.revision === 'number' && Number.isFinite(currentItem.revision) ? currentItem.revision : 0
    const incomingRev = typeof incomingItem.revision === 'number' && Number.isFinite(incomingItem.revision) ? incomingItem.revision : 0
    if (incomingRev < currentRev) {
      usedCurrent = true
      return currentItem
    }
    if (
      incomingRev === currentRev
      && options?.allowEqualRevisionVideoMerge
      && currentItem.stageOutputs.video_gen
      && incomingItem.stageOutputs.video_gen
    ) {
      usedCurrent = true
      const mergedVideo = mergeConcurrentVideoGenArtifacts(
        currentItem.stageOutputs.video_gen,
        incomingItem.stageOutputs.video_gen,
      )
      const anyActive = mergedVideo.shots.some((s) => s.takes.some((t) => t.status === 'queued' || t.status === 'processing'))
      const taskIds = Array.from(new Set([
        ...(currentItem.stageStates.video_gen?.taskIds || []),
        ...(incomingItem.stageStates.video_gen?.taskIds || []),
      ]))
      return {
        ...incomingItem,
        status: anyActive ? 'running' : incomingItem.status,
        stageStates: {
          ...incomingItem.stageStates,
          video_gen: {
            ...incomingItem.stageStates.video_gen,
            status: anyActive ? 'running' : incomingItem.stageStates.video_gen.status,
            taskIds,
          },
        },
        stageOutputs: {
          ...incomingItem.stageOutputs,
          video_gen: mergedVideo,
        },
      }
    }
    return incomingItem
  })
  if (!usedCurrent) return polled
  return {
    ...polled,
    items: mergedItems,
    hasPendingAsyncTasks: Boolean(
      polled.hasPendingAsyncTasks
      || hasBatchRunPendingAsyncTasks(mergedItems)
      || hasBatchRunRunningStages(mergedItems),
    ),
  }
}

export async function flushWorkflowDraft(options: {
  request: () => Promise<Response>
  onStaleConflict: () => Promise<void>
  onSaved: (payload: { run?: BatchRunDTO }) => void
  readError: (response: Response) => Promise<Error>
}): Promise<void> {
  const response = await options.request()
  if (!response.ok) {
    const error = await options.readError(response)
    if (isStaleRevisionError(error)) await options.onStaleConflict()
    throw error
  }
  const payload = await response.json() as { run?: BatchRunDTO }
  if (!payload.run) throw new Error('保存成功但未返回最新批次数据。')
  options.onSaved(payload)
}

export interface WorkflowResponseGuard {
  runId: string
  sequence: number
}

export function shouldAcceptWorkflowResponse(
  guard: WorkflowResponseGuard,
  activeRunId: string | null | undefined,
  latestSequence: number,
): boolean {
  return guard.runId === activeRunId && guard.sequence === latestSequence
}

export function shouldClearDirtyAfterRun(
  hadDirty: boolean,
  flushSaved: boolean,
): boolean {
  return !hadDirty || flushSaved
}

export function resolveStageQcReport(
  stageOutput: { qc?: WorkflowQcReport } | null | undefined,
  stageState: { qcStatus?: WorkflowQcReport['status']; qcReport?: WorkflowQcReport } | null | undefined,
): WorkflowQcReport | null {
  if (stageState?.qcStatus === 'failed' && stageState.qcReport) {
    return stageState.qcReport
  }
  return stageOutput?.qc || stageState?.qcReport || null
}

export function buildQcPanelViewModel(report: WorkflowQcReport | null | undefined): {
  level: 'failed' | 'warning'
  visibleViolations: WorkflowQcViolation[]
  hiddenCount: number
} | null {
  if (!report || report.status === 'passed') return null
  const violations = Array.isArray(report.violations) ? report.violations : []
  return {
    level: report.status,
    visibleViolations: violations.slice(0, 5),
    hiddenCount: Math.max(0, violations.length - 5),
  }
}

export function hasSkillTrialScopeChanged(
  previous: { itemId: string; skillId: string | null },
  next: { itemId: string; skillId: string | null },
): boolean {
  return previous.itemId !== next.itemId || previous.skillId !== next.skillId
}

export function createInFlightKeyGuard() {
  const active = new Set<string>()
  return {
    acquire(key: string): () => void {
      if (active.has(key)) throw new Error('该镜头正在试跑，请稍候')
      active.add(key)
      let released = false
      return () => {
        if (released) return
        released = true
        active.delete(key)
      }
    },
    has(key: string): boolean {
      return active.has(key)
    },
  }
}

export async function performWithDraftFlush<T>(
  flush: () => Promise<void>,
  action: () => T | Promise<T>,
): Promise<T> {
  // Flush first: a failed draft save must abort the navigation/rerun instead of dropping edits.
  await flush()
  return action()
}

export function startWorkflowSyncPolling(
  callback: (signal: AbortSignal) => void | Promise<void>,
  intervalMs: number,
): () => void {
  let stopped = false
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | null = null

  const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const run = async () => {
    if (stopped || running || isHidden()) return
    running = true
    controller = new AbortController()
    try {
      await callback(controller.signal)
    } catch {
      // Polling errors are reported by the caller and must not create unhandled rejections.
    } finally {
      running = false
      controller = null
      if (!stopped) timer = setTimeout(run, intervalMs)
    }
  }
  const onVisibilityChange = () => {
    if (stopped || isHidden()) return
    if (timer) clearTimeout(timer)
    void run()
  }

  void run()
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    controller?.abort()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

/**
 * Produces a concise, scannable model label for the single-row top control strip
 * by trimming verbose internal provider prefixes (e.g. "OpenLux · ", "TopenRouter · ")
 * and normalizing raw model slugs while preserving full names in hover tooltips.
 */
export function compactControlModelLabel(rawLabel: string): string {
  let text = (rawLabel || '').trim()
  if (!text) return ''
  text = text.replace(/^(?:openlux|topenrouter|bytestream|huimengi|kuaizi|volcengine|dashscope|tgg|hfsy|nori)\s*[·•|/]\s*/iu, '').trim()
  const lower = text.toLowerCase()
  if (/^doubao-seedance-2-5(?:-\d+)?$/i.test(lower) || /^norivideo2\.5$/i.test(lower)) return 'Seedance 2.5'
  if (/^doubao-seedance-2-0(?:-\d+)?$/i.test(lower) || /^seedance2\.0$/i.test(lower)) return 'Seedance 2.0'
  if (/^wan3\.0(?:-video)?$/i.test(lower)) return 'Wan 3.0'
  if (/^happywan-prime$/i.test(lower)) return 'HappyWan Prime'
  if (/^happywan$/i.test(lower)) return 'HappyWan'
  if (/^gpt-image-2\.5(?:-sunburst)?$/i.test(lower)) return 'GPT Image 2.5'
  if (/^gpt-image-2(?:-c)?$/i.test(lower)) return 'GPT Image 2'
  if (/^deepseek-v4\.1-flash$/i.test(lower)) return 'DeepSeek v4.1'
  return text
}

export interface StageSkillUpdateInfo {
  stage: WorkflowStage
  key: string
  usedSkillId: string | null
  usedSkillSlug: string
  usedVersion: number
  targetSkillId: string
  targetSkillName: string
  targetSkillVersion: number
}

export function getUpdatedStageSkillInfo(
  stage: WorkflowStage,
  item: BatchItemDTO | null | undefined,
  activeSkill: WorkflowSkillDTO | null | undefined,
): StageSkillUpdateInfo | null {
  if (!item || !activeSkill || !stageUsesWorkflowSkill(stage)) return null
  if (!hasMeaningfulStageOutput(item, stage)) return null
  const state = item.stageStates?.[stage]
  if (!state || state.status === 'skipped' || state.status === 'pending') return null
  // Local imports inherited the template ID and a placeholder v1 in older runs.
  // Prefer the actual output over the input, which may have changed since generation.
  if (stage === 'script_analysis') {
    const s1 = item.stageOutputs.script_analysis
    const mode = s1?.sourceMode
    const executedBySkillLlm = Boolean(s1?.arkModel)
    if (!executedBySkillLlm && (mode === 'pasted_script' || (!mode && item.inputPayload?.skipVideoAnalysis))) {
      return null
    }
  }
  const usedId = (state.skillId || '').trim()
  const usedSlug = (state.skillSlug || '').trim()
  if (!usedId && !usedSlug) return null
  const usedVersion = typeof state.skillVersion === 'number' && Number.isFinite(state.skillVersion)
    ? state.skillVersion
    : 1

  const sameSlug = Boolean(usedSlug && activeSkill.slug === usedSlug)
  let changed = false
  if (sameSlug) {
    const promotedFromBuiltin = usedId.startsWith('builtin-skill:') && !activeSkill.isBuiltin
    const newerVersion = activeSkill.version > usedVersion
    const switchedDifferentCustomId = Boolean(
      usedId && !usedId.startsWith('builtin-skill:') && activeSkill.id !== usedId && activeSkill.version !== usedVersion,
    )
    changed = promotedFromBuiltin || newerVersion || switchedDifferentCustomId
  } else {
    changed = Boolean(usedSlug || (usedId && activeSkill.id !== usedId))
  }

  if (!changed) return null
  return {
    stage,
    key: `${item.id}:${stage}:${activeSkill.id}:v${activeSkill.version}`,
    usedSkillId: usedId || null,
    usedSkillSlug: usedSlug || activeSkill.slug,
    usedVersion,
    targetSkillId: activeSkill.id,
    targetSkillName: activeSkill.name,
    targetSkillVersion: activeSkill.version,
  }
}

export const resolveStageSkillUpdateInfo = getUpdatedStageSkillInfo

export type StaleBannerMode =
  | 's4_skill_to_prompts'
  | 's5_sync_prompts'
  | 's4_skill_updated'
  | 'stage_stale_rerun'
  | 'stage_skill_updated'

export interface StaleBannerModel {
  mode: StaleBannerMode
  dismissKey: string
  headline: string
  detail: string
  primaryLabel: string
  secondaryLabel?: string
  dismissLabel: string
  targetSkillId?: string
  showSyncButton?: boolean
}

export function getStaleBannerModel(params: {
  activeStage: WorkflowStage
  item: BatchItemDTO | null | undefined
  activeStageSkill: WorkflowSkillDTO | null | undefined
  storyboardSkill: WorkflowSkillDTO | null | undefined
  dismissedKeys: ReadonlySet<string>
  canManageSkills?: boolean
}): StaleBannerModel | null {
  const { activeStage, item, activeStageSkill, storyboardSkill, dismissedKeys } = params
  if (!item) return null
  const stageState = item.stageStates?.[activeStage]
  const s4SkillUpdate = params.canManageSkills === false ? null : getUpdatedStageSkillInfo('storyboard', item, storyboardSkill)
  const activeSkillUpdate = getUpdatedStageSkillInfo(activeStage, item, activeStageSkill)

  if (activeStage === 'video_gen') {
    if (s4SkillUpdate && !dismissedKeys.has(s4SkillUpdate.key)) {
      return {
        mode: 's4_skill_to_prompts',
        dismissKey: s4SkillUpdate.key,
        headline: 'S4 分镜 Skill 已更新',
        detail: `，已启用「${s4SkillUpdate.targetSkillName} v${s4SkillUpdate.targetSkillVersion}」（当前分镜由 v${s4SkillUpdate.usedVersion} 生成），建议用新 Skill 重新生成全部分镜提示词（不会直接重抽视频）`,
        primaryLabel: '用新 Skill 重生成分镜提示词',
        ...(stageState?.stale ? { secondaryLabel: '仅同步现有分镜提示词', showSyncButton: true } : {}),
        dismissLabel: '暂不重生成',
        targetSkillId: s4SkillUpdate.targetSkillId,
      }
    }
    const s5Key = `${item.id}:video_gen:${stageState?.finishedAt || ''}:${item.stageOutputs.storyboard?.shots.length ?? 0}:${item.revision ?? 0}`
    if (stageState?.stale && !dismissedKeys.has(s5Key)) {
      return {
        mode: 's5_sync_prompts',
        dismissKey: s5Key,
        headline: '上游分镜提示词已更新',
        detail: `，是否同步最新分镜提示词到本页？（${stageState.staleReason || '已保留已生成视频，不会重新生成所有视频'}）`,
        primaryLabel: '同步分镜提示词',
        secondaryLabel: '去 S4 重生成提示词',
        dismissLabel: '忽略并保留旧版',
      }
    }
    return null
  }

  if (activeStage === 'storyboard') {
    if (s4SkillUpdate && !dismissedKeys.has(s4SkillUpdate.key)) {
      return {
        mode: 's4_skill_updated',
        dismissKey: s4SkillUpdate.key,
        headline: 'S4 分镜 Skill 已更新',
        detail: `（${s4SkillUpdate.targetSkillName} v${s4SkillUpdate.targetSkillVersion}），是否用更新后的 Skill 重新生成全部分镜提示词？（不会自动重新生成视频）`,
        primaryLabel: '用新 Skill 重生成分镜提示词',
        dismissLabel: '暂不重生成',
        targetSkillId: s4SkillUpdate.targetSkillId,
      }
    }
    const s4Key = `${item.id}:storyboard:${stageState?.finishedAt || ''}`
    if (stageState?.stale && !dismissedKeys.has(s4Key)) {
      return {
        mode: 'stage_stale_rerun',
        dismissKey: s4Key,
        headline: '上游内容已更新',
        detail: `，是否按最新上游重跑本环节？${stageState.staleReason ? `（${stageState.staleReason}）` : ''}`,
        primaryLabel: '重新生成分镜提示词',
        dismissLabel: '忽略并保留手改稿',
      }
    }
    return null
  }

  const staleKey = `${item.id}:${activeStage}:${stageState?.finishedAt || ''}`
  if (stageState?.stale && !dismissedKeys.has(staleKey)) {
    return {
      mode: 'stage_stale_rerun',
      dismissKey: staleKey,
      headline: '上游内容已更新',
      detail: `，是否按最新上游重跑本环节？${stageState.staleReason ? `（${stageState.staleReason}）` : ''}`,
      primaryLabel: '重新生成本环节',
      dismissLabel: '忽略并保留手改稿',
    }
  }
  if (activeSkillUpdate && !dismissedKeys.has(activeSkillUpdate.key)) {
    if (params.canManageSkills === false) {
      return {
        mode: 'stage_skill_updated',
        dismissKey: activeSkillUpdate.key,
        headline: '当前环节有新版 Skill',
        detail: '，重新生成将沿用工作流已绑定的配方。切换版本请联系管理员。',
        primaryLabel: '按当前配方重新生成',
        dismissLabel: '暂不重生成',
      }
    }
    const isS1 = activeStage === 'script_analysis'
    return {
      mode: 'stage_skill_updated',
      dismissKey: activeSkillUpdate.key,
      headline: isS1 ? 'S1 Skill 已更新，建议重新解析' : '当前环节 Skill 已更新',
      detail: isS1
        ? `（${activeSkillUpdate.targetSkillName} v${activeSkillUpdate.targetSkillVersion}），是否用更新后的 S1 Skill 重新解析当前剧本？`
        : `（${activeSkillUpdate.targetSkillName} v${activeSkillUpdate.targetSkillVersion}），是否用更新后的 Skill 重新生成本环节？`,
      primaryLabel: isS1 ? '用新 Skill 重新解析' : '用新 Skill 重新生成',
      dismissLabel: '暂不重生成',
      targetSkillId: activeSkillUpdate.targetSkillId,
    }
  }
  return null
}

/**
 * Determines whether saving/publishing a Skill in the Studio should immediately
 * bind that Skill version to the active BatchRun so downstream steps and
 * "同步为平台默认 Skill" see the newly published version on first click.
 */
export function shouldAutoBindSavedSkillToRun(params: {
  run: BatchRunDTO | null | undefined
  item: BatchItemDTO | null | undefined
  savedSkill: WorkflowSkillDTO
  boundStageSkill?: WorkflowSkillDTO | null
}): {
  shouldSync: boolean
  isBuiltinOverride: boolean
  isSameSlugUpgrade: boolean
  isNewDefault: boolean
} {
  const { run, item, savedSkill, boundStageSkill } = params
  if (!run || !stageUsesWorkflowSkill(savedSkill.stage)) {
    return { shouldSync: false, isBuiltinOverride: false, isSameSlugUpgrade: false, isNewDefault: false }
  }
  const stageCfg = run.templateSnapshot?.stages?.find((s) => s.stage === savedSkill.stage)
  const boundToBuiltin = !stageCfg?.skillId || stageCfg.skillId.startsWith('builtin-skill:')
  const effectiveSlug =
    stageCfg?.skillSlug
    || boundStageSkill?.slug
    || (stageCfg?.skillId?.startsWith('builtin-skill:')
      ? stageCfg.skillId.slice('builtin-skill:'.length)
      : '')
  const sameSlug = Boolean(effectiveSlug && effectiveSlug === savedSkill.slug)
  const isDifferentId = savedSkill.id !== stageCfg?.skillId
  const isBuiltinOverride = boundToBuiltin && sameSlug && isDifferentId
  const isSameSlugUpgrade = sameSlug && isDifferentId && !isBuiltinOverride
  const stageStatus = item?.stageStates?.[savedSkill.stage]?.status
  const isNewDefault = Boolean(
    savedSkill.isDefault
    && boundToBuiltin
    && (!item || stageStatus === 'pending')
    && isDifferentId,
  )
  return {
    shouldSync: isBuiltinOverride || isSameSlugUpgrade || isNewDefault,
    isBuiltinOverride,
    isSameSlugUpgrade,
    isNewDefault,
  }
}
