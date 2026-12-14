'use client'

import { useEffect, useRef, useState } from 'react'
import {
  estimateLlmProgress,
  estimateMediaProgress,
  formatElapsed,
  formatPointsFromCny,
  formatRemaining,
  type PendingMediaJob,
  type ProgressView,
} from '@/lib/batch-workflow/progress-estimate'
import type { WorkflowStage } from '@/lib/batch-workflow/types'

/** Cost numbers (in CNY internally, displayed strictly in 积分) for one stage, assembled by the workbench. */
export interface StageCostInfo {
  /** Spent on this stage so far (LLM + media). null while unknown. */
  spentCny: number | null
  /** Part of `spentCny` that is still a quote (running/frozen tasks) rather than a settled charge. */
  pendingCny?: number
  /** Rough cost of running the stage that the confirm button enters. null when unpriced. */
  nextEstimateCny: number | null
  /** Rough cost of (re)running this stage. null when unpriced. */
  ownEstimateCny: number | null
  /** Rough cost of the stage's primary media action (S3 missing asset images, S5 pending takes). null when unpriced. */
  actionEstimateCny?: number | null
  /** Rough cost of generating a single S3 asset image. */
  singleAssetEstimateCny?: number | null
  /** Rough cost of generating 1 take for each S5 shot, keyed by shotId. */
  videoPerShotCny?: Record<string, number | null>
  /** Rough cost of generating 1 video take at a given duration in seconds. */
  videoByDurationCny?: Record<number, number | null>
  /** Rough cost of generating 1 take for ALL S5 shots (全部再抽一版). */
  videoAllShotsEstimateCny?: number | null
}

export function StageCostMeta({ cost }: { cost?: StageCostInfo | null }) {
  if (!cost) return null
  const hasSpent = cost.spentCny !== null && cost.spentCny > 0
  if (!hasSpent) return null
  return (
    <span className="wf-cost-meta-group">
      <span
        className="wf-cost-chip wf-num"
        data-testid="wf-stage-spent-points"
        title={cost.pendingCny && cost.pendingCny > 0
          ? `含进行中任务预扣 ${formatPointsFromCny(cost.pendingCny)}，完成后按实际结算`
          : '本步骤累计已消耗积分（含重新生成，按真实扣费结算）'}
      >
        本步已消耗 {formatPointsFromCny(cost.spentCny)}
      </span>
    </span>
  )
}

/** Cost segment inside a CTA: "label │ 预估 X 积分". */
export function CtaCost({ amount, label = '预估' }: { amount: number | null | undefined; label?: string }) {
  if (amount === null || amount === undefined || amount <= 0) return null
  const pts = formatPointsFromCny(amount)
  const text = `${label} ${pts}`
  return (
    <span
      className="wf-cta-cost wf-num"
      aria-label={text}
      title={`${text}（按当前模型价目表估算，实际以结算积分为准）`}
    >
      {text}
    </span>
  )
}

/** Event the workbench dispatches on ⌘/Ctrl+S; the mounted stage view saves if it has unsaved edits. */
export const WF_SAVE_REQUEST_EVENT = 'wf:save-request'

/**
 * One save affordance for every stage toolbar.
 * Clean -> quiet "已保存" text. Dirty / saving -> a real button, so the toolbar only shows an action when there is one.
 */
export function SaveState({
  dirty,
  saving,
  onSave,
  disabled = false,
}: {
  dirty: boolean
  saving: boolean
  onSave: () => void
  disabled?: boolean
}) {
  const latest = useRef({ dirty, saving, disabled, onSave })
  latest.current = { dirty, saving, disabled, onSave }

  useEffect(() => {
    const handler = () => {
      const cur = latest.current
      if (cur.dirty && !cur.saving && !cur.disabled) cur.onSave()
    }
    window.addEventListener(WF_SAVE_REQUEST_EVENT, handler)
    return () => window.removeEventListener(WF_SAVE_REQUEST_EVENT, handler)
  }, [])

  if (!dirty && !saving) {
    return (
      <span className="wf-save-state" role="status">
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 6.4 5 8.8l4.5-5.4" />
        </svg>
        已保存
      </span>
    )
  }
  return (
    <button
      type="button"
      className="wf-btn wf-save-btn"
      disabled={saving || disabled}
      title="保存修改（⌘S / Ctrl+S）"
      onClick={onSave}
    >
      {saving ? <span className="wf-spinner" /> : <span className="wf-save-dot" aria-hidden="true" />}
      <span>{saving ? '保存中…' : '保存修改'}</span>
      <span className="sr-only">（有未保存修改）</span>
    </button>
  )
}

function useNowMs(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function ProgressBar({
  stage,
  title,
  view,
  detail,
  elapsedSec,
}: {
  stage: WorkflowStage
  title: string
  view: ProgressView
  detail?: string
  elapsedSec?: number
}) {
  return (
    <div className={`wf-progress${view.overtime ? ' is-overtime' : ''}`} data-stage={stage} role="status" aria-live="polite">
      <div className="wf-progress-head">
        <span className="wf-progress-title">{title}</span>
        <span className="wf-progress-meta wf-num">
          {detail ? <span>{detail}</span> : null}
          {elapsedSec !== undefined ? <span>已用 {formatElapsed(elapsedSec)}</span> : null}
          <span className="wf-progress-eta">
            {view.remainingSec === null ? '比预期久，仍在处理' : `剩余 ${formatRemaining(view.remainingSec)}`}
          </span>
        </span>
      </div>
      <div
        className="wf-progress-track"
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={view.percent}
      >
        <div className="wf-progress-fill" style={{ width: `${Math.max(2, view.percent)}%` }} />
      </div>
    </div>
  )
}

/** Progress for a stage that is one blocking LLM / video-understanding call. */
export function LlmStageProgress({
  stage,
  title,
  running,
  elapsedSeconds,
  expectedSeconds,
}: {
  stage: WorkflowStage
  title: string
  running: boolean
  elapsedSeconds: number
  expectedSeconds: number
}) {
  if (!running) return null
  return (
    <ProgressBar
      stage={stage}
      title={title}
      view={estimateLlmProgress(elapsedSeconds, expectedSeconds)}
      elapsedSec={elapsedSeconds}
    />
  )
}

/** Progress for a batch of parallel media jobs (asset images, video takes). Hidden when nothing is pending. */
export function MediaStageProgress({
  stage,
  title,
  total,
  done,
  failed = 0,
  pending,
  expectedSeconds,
  unit,
  concurrency,
}: {
  stage: WorkflowStage
  title: string
  total: number
  done: number
  failed?: number
  pending: readonly PendingMediaJob[]
  expectedSeconds: number
  unit: string
  concurrency?: number
}) {
  const nowMs = useNowMs(pending.length > 0)
  if (pending.length === 0) return null
  const view = estimateMediaProgress({ total, done: done + failed, pending, expectedSec: expectedSeconds, nowMs, concurrency })
  const oldest = pending.reduce<number | null>((acc, job) => (job.startedAtMs && (acc === null || job.startedAtMs < acc) ? job.startedAtMs : acc), null)
  const detail = `${done}/${total} ${unit}已完成${failed > 0 ? ` · ${failed} 失败` : ''}`
  return (
    <ProgressBar
      stage={stage}
      title={title}
      view={view}
      detail={detail}
      elapsedSec={oldest ? Math.max(0, (nowMs - oldest) / 1000) : undefined}
    />
  )
}
