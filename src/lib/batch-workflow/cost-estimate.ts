import { calcImage, calcText, calcVideo } from '@/lib/billing/cost'
import { resolveBuiltinCapabilitiesByModelKey } from '@/lib/model-capabilities/lookup'
import {
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  WORKFLOW_STAGES,
  type BatchCostBasis,
  type BatchItemCostDTO,
  type BatchItemDTO,
  type BatchRunCostDTO,
  type BatchStageState,
  type BatchTaskCostEntry,
  type WorkflowModelConfig,
  type WorkflowStage,
  type WorkflowStageUsage,
} from './types'

/** Rough per-call token volume used for "before you run it" quotes. Real usage replaces it once a stage has run. */
export const TYPICAL_STAGE_TOKENS: Record<'script_analysis' | 'script_rewrite' | 'asset_extraction' | 'storyboard', { input: number; output: number }> = {
  script_analysis: { input: 60_000, output: 4_000 },
  script_rewrite: { input: 4_000, output: 3_000 },
  asset_extraction: { input: 5_000, output: 2_500 },
  storyboard: { input: 7_000, output: 5_000 },
}

const DEFAULT_ASSET_COUNT = 6
const DEFAULT_SHOT_COUNT = 6

export function roundCny(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function tryPrice(fn: () => number): number | null {
  try {
    const value = fn()
    return Number.isFinite(value) && value >= 0 ? value : null
  } catch {
    return null
  }
}

/** Catalog price of one LLM execution. Returns null when the model has no pricing entry. */
export function computeLlmCostCny(modelKey: string | null | undefined, usage: Pick<WorkflowStageUsage, 'inputTokens' | 'outputTokens'>): number | null {
  const key = (modelKey || '').trim()
  if (!key) return null
  const candidates = key.includes('::') ? [key] : [key, `ark::${key}`]
  for (const candidate of candidates) {
    const cost = tryPrice(() => calcText(candidate, usage.inputTokens, usage.outputTokens))
    if (cost !== null) return roundCny(cost)
  }
  return null
}

export function addUsage(prev: WorkflowStageUsage | undefined, next: { inputTokens: number; outputTokens: number }): WorkflowStageUsage {
  return {
    inputTokens: (prev?.inputTokens || 0) + Math.max(0, Math.floor(next.inputTokens || 0)),
    outputTokens: (prev?.outputTokens || 0) + Math.max(0, Math.floor(next.outputTokens || 0)),
    calls: (prev?.calls || 0) + 1,
  }
}

export interface StageCostCallEntry {
  modelKey?: string | null
  inputTokens: number
  outputTokens: number
}

/** Fields to merge into a stage state after an execution (success or failure) that consumed `usage`. */
export function buildStageCostPatch(
  previous: Pick<BatchStageState, 'costCnyTotal'> | undefined,
  meta: {
    usage?: WorkflowStageUsage
    modelKey?: string
    costEntries?: StageCostCallEntry[]
    /** Exact CNY settled from UserBalance during this stage execution (highest authority). */
    chargedCostCny?: number
    discountRate?: number
  },
): Pick<BatchStageState, 'usage' | 'costCny' | 'costCnyTotal'> | Record<string, never> {
  const discountRate = typeof meta.discountRate === 'number' && Number.isFinite(meta.discountRate) && meta.discountRate > 0 && meta.discountRate <= 1
    ? meta.discountRate
    : 1
  const settledCost = typeof meta.chargedCostCny === 'number' && Number.isFinite(meta.chargedCostCny) && meta.chargedCostCny >= 0
    ? roundCny(meta.chargedCostCny)
    : null
  if (meta.costEntries && meta.costEntries.length > 0) {
    let cost: number | null = settledCost
    if (cost === null) {
      let summedCost = 0
      let pricedAny = false
      for (const entry of meta.costEntries) {
        const partCost = computeLlmCostCny(entry.modelKey || meta.modelKey, entry)
        if (partCost !== null) {
          summedCost += partCost * discountRate
          pricedAny = true
        }
      }
      cost = pricedAny ? roundCny(summedCost) : null
    }
    const mergedUsage = meta.usage || meta.costEntries.reduce<WorkflowStageUsage>(
      (acc, entry) => addUsage(acc, entry),
      { inputTokens: 0, outputTokens: 0, calls: 0 },
    )
    if (mergedUsage.calls <= 0 && cost === null) return {}
    return {
      ...(mergedUsage.calls > 0 ? { usage: mergedUsage } : {}),
      ...(cost !== null ? { costCny: cost, costCnyTotal: roundCny((previous?.costCnyTotal || 0) + cost) } : {}),
    }
  }
  if (settledCost !== null) {
    return {
      ...(meta.usage && meta.usage.calls > 0 ? { usage: meta.usage } : {}),
      costCny: settledCost,
      costCnyTotal: roundCny((previous?.costCnyTotal || 0) + settledCost),
    }
  }
  if (!meta.usage || meta.usage.calls <= 0) return {}
  const rawCost = computeLlmCostCny(meta.modelKey, meta.usage)
  const cost = rawCost !== null ? roundCny(rawCost * discountRate) : null
  return {
    usage: meta.usage,
    ...(cost !== null ? { costCny: cost, costCnyTotal: roundCny((previous?.costCnyTotal || 0) + cost) } : {}),
  }
}

export function resolveUnderstandingModelKey(config: Pick<WorkflowModelConfig, 'videoUnderstandingModel'>): string {
  return VIDEO_UNDERSTANDING_MODEL_OPTIONS.find((option) => option.id === config.videoUnderstandingModel)?.runtimeModelKey
    || VIDEO_UNDERSTANDING_MODEL_OPTIONS[0].runtimeModelKey
}

export function clampVideoResolutionForModel(modelKey: string, requestedResolution: string): string {
  const cleaned = (requestedResolution || '').trim() || '480p'
  const caps = resolveBuiltinCapabilitiesByModelKey('video', modelKey)
  const options = (caps?.video?.resolutionOptions || [])
    .map((r) => String(r).trim())
    .filter(Boolean)
  if (options.length === 0) return cleaned
  const exact = options.find((opt) => opt.toLowerCase() === cleaned.toLowerCase())
  if (exact) return exact
  return options.find((opt) => opt.toLowerCase() === '720p') || options[0]
}

export function snapVideoDurationForModel(modelKey: string, requestedDurationSec: number): number {
  const rounded = Math.max(1, Math.round(requestedDurationSec))
  const caps = resolveBuiltinCapabilitiesByModelKey('video', modelKey)
  const options = (caps?.video?.durationOptions || [])
    .map((d) => Number(d))
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b)
  if (options.length === 0) return rounded
  let best = options[0]
  let bestDiff = Math.abs(best - rounded)
  for (const opt of options) {
    const diff = Math.abs(opt - rounded)
    if (diff < bestDiff) {
      best = opt
      bestDiff = diff
    }
  }
  return best
}

export function estimateVideoTakeCostCny(params: {
  modelKey: string
  resolution: string
  durationSec: number
  generateAudio: boolean
  containsVideoInput?: boolean
  inputVideoSeconds?: number
}): number | null {
  // BILL-040 + BILL-054: Clamp resolution & snap duration to model-supported tiers and forward video-ref metadata
  const safeResolution = clampVideoResolutionForModel(params.modelKey, params.resolution)
  const snappedDuration = snapVideoDurationForModel(params.modelKey, params.durationSec)
  const cost = tryPrice(() => calcVideo(params.modelKey, safeResolution, 1, {
    duration: snappedDuration,
    generateAudio: params.generateAudio,
    ...(params.containsVideoInput ? { containsVideoInput: true } : {}),
    ...(typeof params.inputVideoSeconds === 'number' && Number.isFinite(params.inputVideoSeconds) && params.inputVideoSeconds > 0
      ? { inputVideoSeconds: params.inputVideoSeconds }
      : {}),
  }))
  return cost === null ? null : roundCny(cost)
}

export function estimateImageCostCny(modelKey: string, count: number, metadata?: Record<string, unknown>): number | null {
  if (count <= 0) return 0
  const cost = tryPrice(() => calcImage(modelKey, count, metadata))
  return cost === null ? null : roundCny(cost)
}

/** Rough quote for the model calls of `stage` (S3 excludes its images, S5 is all not-yet-generated takes). */
export function estimateStageCostCny(
  stage: WorkflowStage,
  config: WorkflowModelConfig,
  item?: Pick<BatchItemDTO, 'stageOutputs'> & Partial<Pick<BatchItemDTO, 'inputPayload'>>,
): number | null {
  if (stage === 'script_analysis') {
    const isPastedScript =
      item?.stageOutputs?.script_analysis?.sourceMode === 'pasted_script'
      || item?.inputPayload?.sourceType === 'pasted_script'
      || item?.inputPayload?.skipVideoAnalysis === true
    if (isPastedScript) return 0
    const tokens = TYPICAL_STAGE_TOKENS.script_analysis
    return computeLlmCostCny(resolveUnderstandingModelKey(config), { inputTokens: tokens.input, outputTokens: tokens.output })
  }
  if (stage === 'script_rewrite' || stage === 'asset_extraction' || stage === 'storyboard') {
    const tokens = TYPICAL_STAGE_TOKENS[stage]
    return computeLlmCostCny(config.textModelKey, { inputTokens: tokens.input, outputTokens: tokens.output })
  }
  const shots = item?.stageOutputs.storyboard?.shots
  const covered = new Set<string>()
  for (const entry of item?.stageOutputs.video_gen?.shots || []) {
    if ((entry.takes || []).some((take) => take.status === 'ready' || take.status === 'queued' || take.status === 'processing')) covered.add(entry.shotId)
  }
  const perShot = shots && shots.length > 0
    ? shots.filter((shot) => !covered.has(shot.shotId)).map((shot) => shot.durationSec || config.videoDurationSeconds)
    : Array.from({ length: DEFAULT_SHOT_COUNT }, () => config.videoDurationSeconds)
  let total = 0
  for (const durationSec of perShot) {
    const cost = estimateVideoTakeCostCny({
      modelKey: config.videoModelKey,
      resolution: config.videoResolution,
      durationSec,
      generateAudio: config.videoGenerateAudio,
    })
    if (cost === null) return null
    total += cost
  }
  return roundCny(total)
}

/** Rough cost of generating images for every asset that still has none. */
export function estimateAssetImagesCostCny(config: WorkflowModelConfig, item?: Pick<BatchItemDTO, 'stageOutputs'>): number | null {
  const assets = item?.stageOutputs.asset_extraction?.items
  const missing = assets
    ? assets.filter((asset) => asset.status === 'pending' || asset.status === 'failed').length
    : DEFAULT_ASSET_COUNT
  return estimateImageCostCny(config.imageModelKey, missing, { resolution: config.imageResolution, quality: config.imageQuality })
}

export interface TaskCostRow {
  id: string
  status: string
  billingInfo: unknown
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Cost of one media task: settled charge, else the frozen quote, else nothing (failed / rolled back / unbilled). */
export function resolveTaskCost(row: TaskCostRow): BatchTaskCostEntry | null {
  const info = asRecord(row.billingInfo)
  if (info.billable !== true) return null
  const billingStatus = typeof info.status === 'string' ? info.status : ''
  if (billingStatus === 'rolled_back' || billingStatus === 'failed') return { cny: 0, basis: 'charged' }
  if (typeof info.chargedCost === 'number' && Number.isFinite(info.chargedCost) && billingStatus === 'settled') {
    return { cny: roundCny(info.chargedCost), basis: 'charged' }
  }
  if (typeof info.maxFrozenCost === 'number' && Number.isFinite(info.maxFrozenCost)) {
    const basis: BatchCostBasis = billingStatus === 'frozen' ? 'frozen' : 'estimated'
    return { cny: roundCny(info.maxFrozenCost), basis }
  }
  return null
}

export function emptyStageTotals(): Record<WorkflowStage, number> {
  return Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, 0])) as Record<WorkflowStage, number>
}

export function buildRunCostSummary(params: {
  items: readonly BatchItemDTO[]
  modelConfig: WorkflowModelConfig
  tasks: readonly TaskCostRow[]
  now?: Date
}): BatchRunCostDTO {
  const taskCosts: Record<string, BatchTaskCostEntry> = {}
  for (const row of params.tasks) {
    const entry = resolveTaskCost(row)
    if (entry) taskCosts[row.id] = entry
  }

  const byStage = emptyStageTotals()
  const itemCosts: Record<string, BatchItemCostDTO> = {}
  const estimates: BatchRunCostDTO['estimates'] = {}
  const unpriced = new Set<string>()
  let pendingCny = 0

  for (const item of params.items) {
    const itemStages = emptyStageTotals()
    const itemPendingByStage = emptyStageTotals()
    for (const stage of WORKFLOW_STAGES) {
      const state = item.stageStates[stage]
      if (state?.usage && state.costCnyTotal === undefined && state.modelKey) unpriced.add(state.modelKey)
      itemStages[stage] += state?.costCnyTotal || 0
    }

    const seen = new Set<string>()
    const addTask = (stage: WorkflowStage, taskId?: string | null) => {
      if (!taskId || seen.has(taskId)) return
      seen.add(taskId)
      const entry = taskCosts[taskId]
      if (!entry) return
      itemStages[stage] += entry.cny
      if (entry.basis !== 'charged') {
        pendingCny += entry.cny
        itemPendingByStage[stage] += entry.cny
      }
    }
    for (const stage of WORKFLOW_STAGES) {
      const state = item.stageStates[stage]
      for (const taskId of state?.historicalTaskIds || []) addTask(stage, taskId)
      for (const taskId of state?.taskIds || []) addTask(stage, taskId)
    }
    for (const asset of item.stageOutputs.asset_extraction?.items || []) {
      addTask('asset_extraction', asset.taskId)
      for (const version of asset.versions || []) addTask('asset_extraction', version.taskId)
    }
    for (const shot of item.stageOutputs.video_gen?.shots || []) {
      for (const take of shot.takes || []) addTask('video_gen', take.taskId)
    }

    let total = 0
    for (const stage of WORKFLOW_STAGES) {
      itemStages[stage] = roundCny(itemStages[stage])
      itemPendingByStage[stage] = roundCny(itemPendingByStage[stage])
      byStage[stage] += itemStages[stage]
      total += itemStages[stage]
    }
    const singleAssetImage = estimateImageCostCny(params.modelConfig.imageModelKey, 1, {
      resolution: params.modelConfig.imageResolution,
      quality: params.modelConfig.imageQuality,
    })

    const videoCaps = resolveBuiltinCapabilitiesByModelKey('video', params.modelConfig.videoModelKey)
    const durationSet = new Set<number>()
    for (const d of videoCaps?.video?.durationOptions || []) {
      const n = Number(d)
      if (Number.isFinite(n) && n > 0) durationSet.add(Math.round(n))
    }
    const sbShots = item.stageOutputs.storyboard?.shots || []
    const vgShots = item.stageOutputs.video_gen?.shots || []
    const shotDurationList: Array<{ shotId: string; durationSec: number }> = vgShots.length > 0
      ? vgShots.map((s) => ({ shotId: s.shotId, durationSec: s.durationSec || params.modelConfig.videoDurationSeconds }))
      : sbShots.map((s) => ({ shotId: s.shotId, durationSec: s.durationSec || params.modelConfig.videoDurationSeconds }))
    for (const entry of shotDurationList) {
      if (Number.isFinite(entry.durationSec) && entry.durationSec > 0) durationSet.add(Math.round(entry.durationSec))
    }
    if (params.modelConfig.videoDurationSeconds > 0) durationSet.add(Math.round(params.modelConfig.videoDurationSeconds))

    const videoByDuration: Record<number, number | null> = {}
    for (const sec of durationSet) {
      videoByDuration[sec] = estimateVideoTakeCostCny({
        modelKey: params.modelConfig.videoModelKey,
        resolution: params.modelConfig.videoResolution,
        durationSec: sec,
        generateAudio: params.modelConfig.videoGenerateAudio,
      })
    }

    const videoPerShot: Record<string, number | null> = {}
    let allShotsTotal = 0
    let allShotsPriced = shotDurationList.length > 0
    for (const entry of shotDurationList) {
      const sec = Math.round(entry.durationSec)
      const shotCost = sec in videoByDuration
        ? videoByDuration[sec]
        : estimateVideoTakeCostCny({
            modelKey: params.modelConfig.videoModelKey,
            resolution: params.modelConfig.videoResolution,
            durationSec: sec,
            generateAudio: params.modelConfig.videoGenerateAudio,
          })
      videoPerShot[entry.shotId] = shotCost
      if (shotCost === null) allShotsPriced = false
      else allShotsTotal += shotCost
    }

    itemCosts[item.id] = { total: roundCny(total), byStage: itemStages, pendingByStage: itemPendingByStage }
    estimates[item.id] = {
      stages: Object.fromEntries(
        WORKFLOW_STAGES.map((stage) => [stage, estimateStageCostCny(stage, params.modelConfig, item)]),
      ) as Record<WorkflowStage, number | null>,
      assetImages: estimateAssetImagesCostCny(params.modelConfig, item),
      singleAssetImage,
      videoPerShot,
      videoByDuration,
      videoAllShots: allShotsPriced ? roundCny(allShotsTotal) : null,
    }
  }

  let total = 0
  for (const stage of WORKFLOW_STAGES) {
    byStage[stage] = roundCny(byStage[stage])
    total += byStage[stage]
  }

  return {
    currency: 'CNY',
    total: roundCny(total),
    byStage,
    items: itemCosts,
    taskCosts,
    estimates,
    pendingCny: roundCny(pendingCny),
    unpricedModels: Array.from(unpriced),
    generatedAt: (params.now || new Date()).toISOString(),
  }
}
