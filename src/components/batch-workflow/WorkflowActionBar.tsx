'use client'

import type { CSSProperties } from 'react'
import { AppIcon } from '@/components/ui/icons'
import type { WorkflowStage } from '@/lib/batch-workflow/types'
import type { ActionBarPrimary, ActionBarSecondary, ActionBarState } from './action-bar'

interface WorkflowActionBarProps {
  state: ActionBarState
  stage?: WorkflowStage
  busy?: boolean
  onPrimary: (primary: ActionBarPrimary) => void
  onSecondary?: (secondary: ActionBarSecondary) => void
}

export function WorkflowActionBar({ state, stage, busy, onPrimary, onSecondary }: WorkflowActionBarProps) {
  const { summary, tone, primary, secondary, progress } = state
  const isError = tone === 'error'
  const progressStyle = progress && progress.total > 0
    ? ({ '--wf-progress': Math.min(1, Math.max(0, progress.done / progress.total)) } as CSSProperties)
    : undefined
  return (
    <footer
      className={`wf-action-bar${isError ? ' is-error' : ''}`}
      data-stage-name="action-bar"
      data-stage={stage}
    >
      {progress ? (
        <div
          className={`wf-action-bar-progress${progress.total > 0 ? '' : ' is-indeterminate'}`}
          style={progressStyle}
          role="progressbar"
          aria-label={summary}
          aria-valuemin={0}
          aria-valuemax={progress.total > 0 ? progress.total : undefined}
          aria-valuenow={progress.total > 0 ? progress.done : undefined}
          data-testid="wf-action-bar-progress"
        />
      ) : null}
      <div className="wf-action-bar-summary" title={state.rawError || summary}>
        {isError ? <AppIcon name="alert" className="wf-action-bar-summary-icon h-3.5 w-3.5" /> : null}
        <span className="wf-action-bar-summary-text" data-testid="wf-action-bar-summary">{summary}</span>
      </div>
      <div className="wf-action-bar-actions">
        {secondary ? (
          <button
            type="button"
            className="wf-action-bar-secondary"
            data-testid="wf-secondary-action"
            disabled={Boolean(busy)}
            onClick={() => onSecondary?.(secondary)}
          >
            <AppIcon name="refresh" className="h-3.5 w-3.5" />
            <span>{secondary.label}</span>
          </button>
        ) : null}
        {primary ? (
          <div className="wf-action-bar-primary">
            <button
              type="button"
              className={`wf-btn wf-btn-primary wf-action-bar-btn${primary.kind === 'none' ? ' is-done' : ''}`}
              data-testid="wf-primary-action"
              data-next-stage={primary.nextStage || ''}
              data-kind={primary.kind}
              data-chained={primary.chained ? 'true' : undefined}
              title={primary.disabled ? undefined : '⌘↵'}
              disabled={primary.disabled || Boolean(busy)}
              onClick={() => onPrimary(primary)}
            >
              {busy || progress ? <span className="wf-spinner" /> : null}
              <span>{busy && !progress ? '处理中…' : primary.label}</span>
            </button>
            {primary.footnote ? (
              <span className="wf-action-bar-footnote" role="status">
                {primary.footnote}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </footer>
  )
}
