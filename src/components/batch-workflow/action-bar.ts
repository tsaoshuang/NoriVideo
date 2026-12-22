import { isReverseLocation } from '@/lib/batch-workflow/asset-safety'
import { formatPointsFromCny, formatRemaining } from '@/lib/batch-workflow/progress-estimate'
import type { BatchItemDTO, WorkflowStage } from '@/lib/batch-workflow/types'
import {
  getApprovalBlockReason,
  getStageRunBlockReason,
  hasMeaningfulStageOutput,
} from './workflow-client-utils'

/** 学员模式的五个动词，全程唯一口径。 */
export const STAGE_VERB: Record<WorkflowStage, string> = {
  script_analysis: '看懂',
  script_rewrite: '改编',
  asset_extraction: '配图',
  storyboard: '分镜',
  video_gen: '审片',
}

const NEXT_STAGE: Record<WorkflowStage, WorkflowStage | null> = {
  script_analysis: 'script_rewrite',
  script_rewrite: 'asset_extraction',
  asset_extraction: 'storyboard',
  storyboard: 'video_gen',
  video_gen: null,
}

const APPROVE_LABEL: Partial<Record<WorkflowStage, string>> = {
  script_analysis: '下一步：改编剧本',
  script_rewrite: '下一步：配图',
  asset_extraction: '下一步：排分镜',
  storyboard: '下一步：生成视频',
}

export type ActionBarKind =
  | 'run'
  | 'approve'
  | 'generate_assets'
  | 'generate_videos'
  | 'none'
  | 'retry'
  | 'import_source'
  | 'jump_stage'

export interface ActionBarPrimary {
  kind: ActionBarKind
  label: string
  disabled: boolean
  /** 12px footnote under the button: disabled reason, running status, or time/cost estimate. */
  footnote?: string
  nextStage?: WorkflowStage
  /** Clicking also starts the next (cheap) stage after approving. */
  chained?: boolean
  /** The run replaces an existing output (stale redo). */
  forceRerun?: boolean
}

export interface ActionBarSecondary {
  kind: 'regen'
  label: string
}

export interface ActionBarProgress {
  done: number
  /** 0 = indeterminate. */
  total: number
}

export interface ActionBarState {
  summary: string
  tone: 'default' | 'error'
  /** Raw backend error, kept for the summary tooltip when tone is error. */
  rawError?: string
  primary: ActionBarPrimary | null
  secondary: ActionBarSecondary | null
  progress: ActionBarProgress | null
}

export interface ActionBarEstimate {
  seconds?: number | null
  cny?: number | null
}

export interface DeriveActionBarInput {
  item: BatchItemDTO | null
  stage: WorkflowStage
  /** The stage view for this stage is currently executing (optimistic or server state). */
  running: boolean
  /** Latest unsaved draft from the mounted stage view; falls back to the saved output. */
  draft?: unknown
  estimate?: ActionBarEstimate | null
  /** Estimate for the stage a chained approve will start. */
  nextEstimate?: ActionBarEstimate | null
  stageError?: string | null
  stale?: boolean
  /** Characters sitting in the S1 paste box that have not been imported yet. */
  pendingScriptChars?: number
  /** Simple mode + gated run: approving also starts the next cheap stage. */
  chain?: boolean
}

const ERROR_RULES: Array<[RegExp, string]> = [
  [/G[1-4]\s*(?:缺少可核验的证据|有阻断问题)|已停止交付|分阶段审核|定向修订|两轮定向修订/i, '剧本核验未通过，请检查源剧本或改编设定后重试'],
  [/商品保护未通过/i, '商品信息核验未通过，请核对原商品名称后重试'],
  [/超过本段预算|核对分段和时长/i, '部分分段时长超预算，请调优或重试'],
  [/timeout|timed out|超时/i, '等太久了'],
  [/quota|insufficient|余额|积分不足|402/i, '积分不够了'],
  [/429|rate.?limit|too many/i, '现在人多，稍等再试'],
  [/content.?policy|safety|sensitive|违规|审核/i, '内容没过审，改一下再试'],
  [/network|fetch failed|ECONN|502|503|504/i, '网络不稳'],
  [/parse|json|schema|格式/i, '结果没整理好'],
]

export function humanizeStageError(raw: string | null | undefined): string {
  const text = raw || ''
  const gateDetailMatch = text.match(/G[1-4]\s*(?:缺少可核验的证据或检查范围不完整|有阻断问题)（(.+)）(?:，|$)/)
  if (gateDetailMatch?.[1]) {
    return `剧本核验未通过：${gateDetailMatch[1]}`
  }
  const repairDetailMatch = text.match(/^(定向修订(?:失败（[^）]+）|未产生有效修订)[^，。]*)/)
  if (repairDetailMatch?.[1]) {
    return repairDetailMatch[1]
  }
  for (const [pattern, copy] of ERROR_RULES) {
    if (pattern.test(text)) return copy
  }
  return '出了点问题'
}

export function formatEstimateFootnote(estimate?: ActionBarEstimate | null): string | undefined {
  if (!estimate) return undefined
  const parts: string[] = []
  const seconds = estimate.seconds
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    parts.push(seconds < 60 ? `约 ${Math.max(1, Math.round(seconds))} 秒` : formatRemaining(seconds))
  }
  const cny = estimate.cny
  if (typeof cny === 'number' && Number.isFinite(cny) && cny > 0) {
    parts.push(`预估消耗 ${formatPointsFromCny(cny)}`)
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

export function deriveStageSummary(stage: WorkflowStage, item: BatchItemDTO | null): string {
  if (!item) return '还没有可执行的条目'
  const outputs = item.stageOutputs

  if (stage === 'script_analysis') {
    const s1 = outputs.script_analysis
    if (s1 && s1.beats.length > 0) {
      const sceneCount = new Set(s1.beats.map((beat) => beat.sceneHeading)).size
      return `${sceneCount} 个场景 · ${s1.beats.length} 个节拍`
    }
    return item.inputPayload.pastedScript?.trim() ? '已粘贴剧本 · 还没开始' : '还没开始'
  }

  if (stage === 'script_rewrite') {
    const s2 = outputs.script_rewrite
    if (s2 && s2.scenes.length > 0) {
      return `${s2.scenes.length} 场 · 约 ${Math.round(s2.estimatedDurationSec)} 秒`
    }
    if (item.stageStates?.script_rewrite?.status === 'skipped') {
      return '已跳过改编 · 直接使用原剧本'
    }
    return '还没开始'
  }

  if (stage === 'asset_extraction') {
    const s3 = outputs.asset_extraction
    if (s3 && s3.items.length > 0) {
      let summary = `${s3.totalCount} 个资产 · 已出图 ${s3.readyCount}/${s3.totalCount}`
      if (s3.failedCount > 0) summary += ` · ${s3.failedCount} 张失败`
      return summary
    }
    return '还没开始'
  }

  if (stage === 'storyboard') {
    const s4 = outputs.storyboard
    if (s4 && s4.shots.length > 0) {
      return `${s4.shots.length} 个镜头 · 约 ${Math.round(s4.totalDurationSec)} 秒`
    }
    return '还没开始'
  }

  const s5 = outputs.video_gen
  if (s5 && s5.totalCount > 0) {
    let summary = `已出片 ${s5.readyCount}/${s5.totalCount}`
    const inFlight = Math.max(0, s5.pendingCount - s5.failedCount)
    if (inFlight > 0) summary += ` · ${inFlight} 镜生成中`
    if (s5.failedCount > 0) summary += ` · ${s5.failedCount} 镜失败`
    return summary
  }
  const s4 = outputs.storyboard
  if (s4 && s4.shots.length > 0) return `${s4.shots.length} 个镜头待出片`
  return '还没开始'
}

type CoreState = Pick<ActionBarState, 'summary' | 'primary'>

function deriveCore(input: DeriveActionBarInput): CoreState {
  const { item, stage, running, draft, estimate } = input
  const summary = deriveStageSummary(stage, item)
  if (!item) return { summary, primary: null }

  const hasOutput = hasMeaningfulStageOutput(item, stage, draft)
  const nextStage = NEXT_STAGE[stage]
  const estimateFootnote = formatEstimateFootnote(estimate)

  if (running) {
    const runningFootnote = stage === 'video_gen'
      ? '任务会持续刷新，完成后自动更新'
      : stage === 'asset_extraction'
        ? '正在出图，逐格完成后自动点亮'
        : typeof estimate?.seconds === 'number' && Number.isFinite(estimate.seconds) && estimate.seconds > 0
          ? `预计${formatRemaining(estimate.seconds)}，完成后可复核`
          : '通常 20–60 秒，完成后可复核'
    return {
      summary,
      primary: {
        kind: stage === 'asset_extraction' ? 'generate_assets' : stage === 'video_gen' ? 'generate_videos' : hasOutput ? 'approve' : 'run',
        label: `${STAGE_VERB[stage]}中…`,
        disabled: true,
        footnote: runningFootnote,
      },
    }
  }

  if (stage === 'video_gen') {
    const s5 = item.stageOutputs.video_gen
    const s4 = item.stageOutputs.storyboard
    const total = s5?.totalCount ?? s4?.shots.length ?? 0
    const missing = s5 ? Math.max(0, s5.totalCount - s5.readyCount) : total
    const remaining = s5?.shots?.length
      ? Math.min(missing, s5.shots.filter(s => !s.takes?.some(t => ['ready','queued','processing'].includes(t.status))).length)
      : missing
    if (!item.stageOutputs.storyboard || total === 0) {
      return {
        summary,
        primary: {
          kind: 'generate_videos',
          label: '生成视频',
          disabled: true,
          footnote: getStageRunBlockReason(item, stage) || '请先完成分镜',
        },
      }
    }
    if (remaining > 0) {
      return {
        summary,
        primary: {
          kind: 'generate_videos',
          label: total === remaining ? `生成全部 ${total} 镜` : `生成剩余 ${remaining} 镜`,
          disabled: false,
          footnote: estimateFootnote,
        },
      }
    }
    if (missing > 0) return { summary, primary: {kind:'none', label:'请核对已有视频', disabled:true, footnote:'可在审片区沿用历史视频，或选镜重新生成。'} }
    return {
      summary,
      primary: { kind: 'none', label: '成片已就绪', disabled: true },
    }
  }

  if (stage === 'asset_extraction') {
    const s3 = item.stageOutputs.asset_extraction
    if (!s3?.items.length) {
      const blockReason = getStageRunBlockReason(item, stage)
      return {
        summary,
        primary: {
          kind: 'run',
          label: '开始配图',
          disabled: Boolean(blockReason),
          footnote: blockReason || estimateFootnote,
        },
      }
    }
    const manualOnly = s3.items.filter(a => isReverseLocation(a) && a.status !== 'ready' && a.status !== 'reused').length
    const missing = Math.max(0, s3.totalCount - s3.readyCount - manualOnly)
    if (missing > 0) {
      return {
        summary,
        primary: {
          kind: 'generate_assets',
          label: s3 && s3.readyCount > 0 ? `继续出图（剩 ${missing} 张）` : `开始出图（缺 ${missing} 张）`,
          disabled: false,
          footnote: formatEstimateFootnote({
            seconds: estimate?.seconds,
            cny: estimate?.cny ?? null,
          }),
        },
      }
    }
    return {
      summary,
      primary: {
        kind: 'approve',
        label: APPROVE_LABEL[stage] || '下一步',
        disabled: false,
        nextStage: nextStage ?? undefined,
      },
    }
  }

  if (hasOutput) {
    const approveBlock = getApprovalBlockReason(item, stage, draft)
    const skipS2 = stage === 'script_analysis' && item.stageStates?.script_rewrite?.status === 'skipped'
    const resolvedNext = skipS2 ? 'asset_extraction' : (nextStage ?? undefined)
    const resolvedLabel = skipS2 ? '下一步：配图' : (APPROVE_LABEL[stage] || '下一步')
    return {
      summary,
      primary: {
        kind: 'approve',
        label: resolvedLabel,
        disabled: Boolean(approveBlock),
        footnote: approveBlock || undefined,
        nextStage: resolvedNext,
      },
    }
  }

  if (stage === 'script_rewrite' && item.stageStates?.script_rewrite?.status === 'skipped') {
    return {
      summary,
      primary: {
        kind: 'jump_stage',
        label: '前往配图',
        disabled: false,
        nextStage: 'asset_extraction',
        footnote: '已跳过改编，使用原剧本继续',
      },
    }
  }

  const runBlock = getStageRunBlockReason(item, stage)
  return {
    summary,
    primary: {
      kind: 'run',
      label: stage === 'script_analysis' ? '开始看懂' : stage === 'script_rewrite' ? '开始改编' : stage === 'storyboard' ? '生成分镜' : '开始运行',
      disabled: Boolean(runBlock),
      footnote: runBlock || estimateFootnote,
    },
  }
}

const REGEN_STAGES: ReadonlySet<WorkflowStage> = new Set(['script_analysis', 'script_rewrite'])
const CHAIN_STAGES: ReadonlySet<WorkflowStage> = new Set(['script_analysis', 'script_rewrite', 'asset_extraction'])
const STALE_REDO_STAGES: ReadonlySet<WorkflowStage> = new Set(['script_analysis', 'script_rewrite', 'storyboard'])

function runningProgress(stage: WorkflowStage, item: BatchItemDTO): ActionBarProgress {
  if (stage === 'asset_extraction') {
    const s3 = item.stageOutputs.asset_extraction
    if (s3 && s3.totalCount > 0) return { done: s3.readyCount, total: s3.totalCount }
  }
  if (stage === 'video_gen') {
    const s5 = item.stageOutputs.video_gen
    if (s5 && s5.totalCount > 0) return { done: s5.readyCount, total: s5.totalCount }
  }
  return { done: 0, total: 0 }
}

export function deriveActionBar(input: DeriveActionBarInput): ActionBarState {
  const { item, stage, running, draft, estimate, nextEstimate, stageError, stale, pendingScriptChars, chain } = input
  const core = deriveCore(input)
  const idle = { tone: 'default' as const, secondary: null, progress: null }
  if (!item) return { ...core, ...idle }

  const verb = STAGE_VERB[stage]
  const hasOutput = hasMeaningfulStageOutput(item, stage, draft)

  if (running) {
    const progress = runningProgress(stage, item)
    return {
      ...core,
      ...idle,
      summary: progress.total > 0 ? `${verb}中 ${progress.done}/${progress.total}` : `${verb}中…`,
      progress,
    }
  }

  if (stageError) {
    return {
      summary: `没成功：${humanizeStageError(stageError)}`,
      tone: 'error',
      rawError: stageError,
      primary: {
        kind: 'retry',
        label: '再试一次',
        disabled: false,
        footnote: formatEstimateFootnote(estimate),
      },
      secondary: null,
      progress: null,
    }
  }

  if (stale && hasOutput && STALE_REDO_STAGES.has(stage)) {
    return {
      summary: '上一步改过，这一步是旧的',
      tone: 'default',
      primary: {
        kind: 'run',
        label: `重做${verb}`,
        disabled: false,
        forceRerun: true,
        footnote: formatEstimateFootnote(estimate),
      },
      secondary: null,
      progress: null,
    }
  }

  if (stage === 'script_analysis' && !hasOutput && (pendingScriptChars ?? 0) > 0) {
    return {
      summary: `已粘贴 ${pendingScriptChars} 字`,
      tone: 'default',
      primary: {
        kind: 'import_source',
        label: '用这段剧本',
        disabled: false,
        footnote: '跳过看懂，直接改编',
      },
      secondary: null,
      progress: null,
    }
  }

  let primary = core.primary
  if (chain && primary?.kind === 'approve' && !primary.disabled && CHAIN_STAGES.has(stage) && primary.nextStage) {
    if (!hasMeaningfulStageOutput(item, primary.nextStage)) {
      primary = { ...primary, chained: true, footnote: formatEstimateFootnote(nextEstimate) }
    }
  }

  const secondary: ActionBarSecondary | null = chain && hasOutput && REGEN_STAGES.has(stage)
    ? { kind: 'regen', label: '重新生成' }
    : null

  return { summary: core.summary, tone: 'default', primary, secondary, progress: null }
}
