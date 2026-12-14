import { cnyToPoints } from '@/lib/billing/credit-policy'
import type { BatchItemDTO, BatchStageState, WorkflowStage } from './types'

/** Fallback wall-clock seconds per execution, used until real durations of this run are available. */
export const DEFAULT_STAGE_SECONDS: Record<WorkflowStage, number> = {
  script_analysis: 120,
  script_rewrite: 110,
  asset_extraction: 100,
  storyboard: 150,
  video_gen: 165,
}
export const DEFAULT_ASSET_IMAGE_SECONDS = 35
export const DEFAULT_VIDEO_TAKE_SECONDS = 165
export const DEFAULT_ASSET_IMAGE_CONCURRENCY = 6
export const DEFAULT_VIDEO_TAKE_CONCURRENCY = 4

const MIN_REMAINING_SEC = 5
const FINISHED_STATUSES = new Set(['completed', 'approved', 'waiting_review'])

export function median(values: readonly number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** Expected seconds for an LLM stage: median of this run's finished executions, else the default. */
export function expectedStageSeconds(stage: WorkflowStage, items: readonly Pick<BatchItemDTO, 'stageStates'>[]): number {
  const samples: number[] = []
  for (const item of items) {
    const state: BatchStageState | undefined = item.stageStates?.[stage]
    if (!state || !FINISHED_STATUSES.has(state.status)) continue
    if (typeof state.durationMs === 'number' && state.durationMs >= 2000) samples.push(state.durationMs / 1000)
  }
  return median(samples) ?? DEFAULT_STAGE_SECONDS[stage]
}

export interface EstimateStageItem {
  inputPayload?: {
    sourceType?: string | null
    sourceVideoUrl?: string | null
    sourceVideoStorageKey?: string | null
    sourceVideoMaterialId?: string | null
    sourceVideoDurationSec?: number | null
    durationTargetSec?: number | null
    skipVideoAnalysis?: boolean | null
    pastedScript?: string | null
  } | null
  stageStates?: Partial<Record<WorkflowStage, { status?: string; durationMs?: number | null }>> | null
  stageOutputs?: {
    script_analysis?: {
      sourceMode?: string | null
      estimatedDurationSec?: number | null
      beats?: readonly unknown[] | null
    } | null
    script_rewrite?: {
      estimatedDurationSec?: number | null
      scenes?: readonly unknown[] | null
    } | null
    asset_extraction?: {
      items?: readonly { status?: string | null }[] | null
      totalCount?: number | null
      readyCount?: number | null
    } | null
    storyboard?: {
      shots?: readonly unknown[] | null
    } | null
    video_gen?: {
      totalCount?: number | null
      readyCount?: number | null
      shots?: readonly {
        takes?: readonly {
          status?: string | null
          submittedAt?: string | null
          completedAt?: string | null
        }[] | null
      }[] | null
    } | null
  } | null
}

function clampNumber(min: number, max: number, value: number): number {
  return Math.min(max, Math.max(min, value))
}

function positiveNum(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function isPastedScriptInput(item?: EstimateStageItem | null): boolean {
  if (!item) return false
  const payload = item.inputPayload
  if (payload?.skipVideoAnalysis === true || payload?.sourceType === 'pasted_script') return true
  const hasVideo = Boolean(
    payload?.sourceVideoUrl || payload?.sourceVideoStorageKey || payload?.sourceVideoMaterialId,
  )
  if (!hasVideo && Boolean(payload?.pastedScript?.trim())) return true
  if (!hasVideo && payload?.sourceType !== 'video' && item.stageOutputs?.script_analysis?.sourceMode === 'pasted_script') {
    return true
  }
  return false
}

function collectStageSamples(
  stage: WorkflowStage,
  items: readonly EstimateStageItem[],
  filter?: (item: EstimateStageItem) => boolean,
): number[] {
  const samples: number[] = []
  for (const entry of items) {
    if (filter && !filter(entry)) continue
    const state = entry.stageStates?.[stage]
    if (!state?.status || !FINISHED_STATUSES.has(state.status)) continue
    if (typeof state.durationMs === 'number' && state.durationMs >= 2000) {
      samples.push(state.durationMs / 1000)
    }
  }
  return samples
}

/**
 * Workload- and concurrency-aware expected wall-clock seconds for executing a stage or media action on `item`.
 */
export function estimateStageActionSeconds(params: {
  stage: WorkflowStage
  items: readonly EstimateStageItem[]
  item?: EstimateStageItem | null
  action?: string | null
  takeSeconds?: number
  assetImageSeconds?: number
}): number {
  const { stage, items, item, action } = params

  if (stage === 'script_analysis') {
    if (isPastedScriptInput(item)) return 2
    const videoSamples = collectStageSamples(
      'script_analysis',
      items,
      (entry) => !isPastedScriptInput(entry) && entry.stageOutputs?.script_analysis?.sourceMode !== 'pasted_script',
    )
    const siblingSec = median(videoSamples)
    if (siblingSec !== null) return siblingSec
    const videoDur = positiveNum(item?.inputPayload?.sourceVideoDurationSec)
    if (videoDur !== null) {
      return clampNumber(45, 360, Math.round(60 + videoDur * 0.3))
    }
    return DEFAULT_STAGE_SECONDS.script_analysis
  }

  if (stage === 'script_rewrite') {
    const siblingSec = median(collectStageSamples('script_rewrite', items))
    if (siblingSec !== null) return siblingSec
    const s1 = item?.stageOutputs?.script_analysis
    const beats = s1?.beats?.length ?? 0
    const rawDur = positiveNum(s1?.estimatedDurationSec)
      ?? positiveNum(item?.inputPayload?.durationTargetSec)
      ?? positiveNum(item?.inputPayload?.sourceVideoDurationSec)
    if (!s1 && rawDur === null) return DEFAULT_STAGE_SECONDS.script_rewrite
    const durSec = rawDur ?? (beats > 0 ? beats * 4 : 0)
    if (durSec <= 0) return DEFAULT_STAGE_SECONDS.script_rewrite
    if (durSec <= 60) return 55
    if (durSec <= 180) return 95
    return Math.min(300, 80 + Math.ceil(Math.max(1, beats) / 18) * 25)
  }

  if (stage === 'asset_extraction') {
    const assetImageSeconds = positiveNum(params.assetImageSeconds) ?? DEFAULT_ASSET_IMAGE_SECONDS
    const s3 = item?.stageOutputs?.asset_extraction
    const hasAssetList = Boolean(s3 && (s3.items?.length ?? 0) > 0)
    const totalCount = typeof s3?.totalCount === 'number' ? s3.totalCount : (s3?.items?.length ?? 0)
    const readyCount = typeof s3?.readyCount === 'number'
      ? s3.readyCount
      : (s3?.items?.filter((asset) => asset.status === 'ready' || asset.status === 'reused').length ?? 0)
    const missing = Math.max(0, totalCount - readyCount)
    const isExplicitExtract = action === 'extract' || action === 'run'
    if (!isExplicitExtract && (action === 'generate_assets' || (hasAssetList && missing > 0))) {
      return missing > 0
        ? Math.ceil(missing / DEFAULT_ASSET_IMAGE_CONCURRENCY) * assetImageSeconds
        : assetImageSeconds
    }
    const siblingSec = median(collectStageSamples('asset_extraction', items))
    if (siblingSec !== null) return siblingSec
    const unitCount = item?.stageOutputs?.script_rewrite?.scenes?.length
      || item?.stageOutputs?.script_analysis?.beats?.length
      || 0
    if (unitCount > 0) {
      return clampNumber(60, 240, Math.round(65 + unitCount * 1.1))
    }
    return DEFAULT_STAGE_SECONDS.asset_extraction
  }

  if (stage === 'storyboard') {
    const siblingSec = median(collectStageSamples('storyboard', items))
    const s2 = item?.stageOutputs?.script_rewrite
    const s1 = item?.stageOutputs?.script_analysis
    const units = (s2?.scenes?.length ?? 0) > 0 ? s2!.scenes!.length : (s1?.beats?.length ?? 0)
    const rawDur = positiveNum(s2?.estimatedDurationSec)
      ?? positiveNum(s1?.estimatedDurationSec)
      ?? positiveNum(item?.inputPayload?.durationTargetSec)
      ?? positiveNum(item?.inputPayload?.sourceVideoDurationSec)
    const durSec = rawDur ?? (units > 0 ? units * 5 : 0)
    if (units === 0 && durSec === 0) {
      return siblingSec ?? DEFAULT_STAGE_SECONDS.storyboard
    }
    let formulaSec: number
    if (units < 10 && durSec < 100) {
      formulaSec = 65
    } else {
      const chunks = Math.min(14, Math.max(2, Math.ceil(durSec / 110)))
      const waves = Math.ceil(chunks / 8)
      formulaSec = Math.min(480, waves * 125 + Math.round(units * 0.8))
    }
    if (siblingSec !== null) {
      return Math.round((siblingSec + formulaSec) / 2)
    }
    return formulaSec
  }

  // video_gen
  const takeSeconds = positiveNum(params.takeSeconds) ?? expectedTakeSeconds(items)
  const s5 = item?.stageOutputs?.video_gen
  const s4 = item?.stageOutputs?.storyboard
  let remaining = 0
  if (s5 && ((typeof s5.totalCount === 'number' && s5.totalCount > 0) || (s5.shots?.length ?? 0) > 0)) {
    if (typeof s5.totalCount === 'number' && typeof s5.readyCount === 'number') {
      remaining = Math.max(0, s5.totalCount - s5.readyCount)
    } else {
      const shots = s5.shots ?? []
      const ready = shots.filter((shot) => shot.takes?.some((take) => take.status === 'ready')).length
      remaining = Math.max(0, shots.length - ready)
    }
  } else {
    remaining = s4?.shots?.length ?? 0
  }
  return remaining > 0
    ? Math.ceil(remaining / DEFAULT_VIDEO_TAKE_CONCURRENCY) * takeSeconds
    : takeSeconds
}

export interface ProgressView {
  /** 0–100, never reaches 100 until the work is actually done. */
  percent: number
  /** Seconds left, or null when the work already exceeds the expectation. */
  remainingSec: number | null
  overtime: boolean
}

/**
 * Time-based curve for a single blocking call: linear to 90% at the expected duration, then it creeps toward 97%
 * so a slow call never looks finished or frozen.
 */
export function estimateLlmProgress(elapsedSec: number, expectedSec: number): ProgressView {
  const expected = Math.max(5, expectedSec)
  const elapsed = Math.max(0, elapsedSec)
  if (elapsed <= expected) {
    return { percent: Math.round(90 * (elapsed / expected)), remainingSec: Math.max(MIN_REMAINING_SEC, Math.round(expected - elapsed)), overtime: false }
  }
  const over = (elapsed - expected) / expected
  return { percent: Math.round(90 + 7 * (1 - Math.exp(-over))), remainingSec: null, overtime: true }
}

export interface PendingMediaJob {
  /** Epoch ms the job was submitted; null if unknown. */
  startedAtMs: number | null
}

/** Count-weighted progress for a batch of media jobs bounded by worker concurrency waves. */
export function estimateMediaProgress(params: {
  total: number
  done: number
  pending: readonly PendingMediaJob[]
  expectedSec: number
  nowMs: number
  concurrency?: number
}): ProgressView {
  const total = Math.max(1, params.total)
  const expected = Math.max(5, params.expectedSec)
  const concurrency = Math.max(1, Math.floor(params.concurrency ?? DEFAULT_VIDEO_TAKE_CONCURRENCY))
  const pendingCount = params.pending.length
  const activeSlots = Math.min(concurrency, pendingCount)
  const sortedPending = pendingCount <= concurrency
    ? params.pending
    : [...params.pending].sort((a, b) => {
        const am = a.startedAtMs ?? Number.POSITIVE_INFINITY
        const bm = b.startedAtMs ?? Number.POSITIVE_INFINITY
        return am - bm
      })
  const activeJobs = sortedPending.slice(0, activeSlots)
  const queuedCount = pendingCount - activeSlots
  const queuedWaves = queuedCount > 0 ? Math.ceil(queuedCount / concurrency) : 0

  let partial = 0
  let longestRemaining = 0
  let activeOvertime = false
  for (const job of activeJobs) {
    const elapsed = job.startedAtMs ? Math.max(0, (params.nowMs - job.startedAtMs) / 1000) : 0
    partial += Math.min(0.9, elapsed / expected)
    if (elapsed > expected) activeOvertime = true
    longestRemaining = Math.max(longestRemaining, Math.max(MIN_REMAINING_SEC, expected - elapsed))
  }
  const percent = Math.min(99, Math.round(((params.done + partial) / total) * 100))
  const allActiveOver = activeJobs.length > 0 && activeJobs.every((job) => Boolean(job.startedAtMs) && (params.nowMs - job.startedAtMs!) / 1000 > expected)
  const remainingSec = pendingCount === 0
    ? null
    : queuedWaves > 0
      ? Math.round(longestRemaining + queuedWaves * expected)
      : allActiveOver
        ? null
        : Math.round(longestRemaining)
  return {
    percent,
    remainingSec,
    overtime: queuedWaves === 0 && activeOvertime,
  }
}

export function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

export function expectedTakeSeconds(items: readonly Pick<EstimateStageItem, 'stageOutputs'>[]): number {
  const samples: number[] = []
  for (const item of items) {
    for (const shot of item.stageOutputs?.video_gen?.shots || []) {
      for (const take of shot.takes || []) {
        const start = parseIsoMs(take.submittedAt)
        const end = parseIsoMs(take.completedAt)
        if (take.status === 'ready' && start && end && end > start) samples.push((end - start) / 1000)
      }
    }
  }
  return median(samples) ?? DEFAULT_VIDEO_TAKE_SECONDS
}

export function formatRemaining(sec: number | null): string {
  if (sec === null) return '比预期稍久，仍在处理'
  if (sec < 10) return '不到 10 秒'
  if (sec < 60) return `约 ${Math.ceil(sec / 5) * 5} 秒`
  const minutes = Math.floor(sec / 60)
  const seconds = Math.round((sec % 60) / 10) * 10
  const roundedMinutes = minutes + (seconds === 60 ? 1 : 0)
  if (roundedMinutes >= 60) {
    const hours = Math.floor(roundedMinutes / 60)
    const remMin = roundedMinutes % 60
    return remMin >= 5 ? `约 ${hours} 小时 ${remMin} 分钟` : `约 ${hours} 小时`
  }
  if (minutes >= 10 || seconds === 0 || seconds === 60) return `约 ${roundedMinutes} 分钟`
  return `约 ${minutes} 分 ${seconds} 秒`
}

export function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  if (s < 60) return `${s} 秒`
  return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒`
}

export function formatCny(value: number | null | undefined, opts?: { approx?: boolean }): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const prefix = opts?.approx ? '约 ' : ''
  if (value > 0 && value < 0.01) return `${prefix}<¥0.01`
  return `${prefix}¥${value.toFixed(2)}`
}

function groupIntDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Formats a points amount (already in 积分, 1 元 = 100 积分) with clean decimals and thousands separators. */
export function formatPoints(
  points: number | null | undefined,
  opts?: { approx?: boolean; unit?: boolean },
): string {
  if (points === null || points === undefined || !Number.isFinite(points)) return '—'
  const prefix = opts?.approx ? '约 ' : ''
  const suffix = opts?.unit === false ? '' : ' 积分'
  if (points > 0 && points < 0.01) return `${prefix}<0.01${suffix}`
  const rounded = Math.round(points * 100) / 100
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const fixed = abs.toFixed(2).replace(/\.?0+$/, '')
  const [intPart, decPart] = fixed.split('.')
  const formatted = `${negative ? '-' : ''}${groupIntDigits(intPart)}${decPart ? `.${decPart}` : ''}`
  return `${prefix}${formatted}${suffix}`
}

/** Converts a CNY cost value to user-facing points (1 元 = 100 积分) and formats it without showing RMB. */
export function formatPointsFromCny(
  cny: number | null | undefined,
  opts?: { approx?: boolean; unit?: boolean },
): string {
  if (cny === null || cny === undefined || !Number.isFinite(cny)) return '—'
  return formatPoints(cnyToPoints(cny), opts)
}
