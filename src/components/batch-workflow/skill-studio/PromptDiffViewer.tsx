'use client'

import { useMemo, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'

export interface PromptDiffLine {
  kind: 'ctx' | 'add' | 'del'
  text: string
  oldLine: number | null
  newLine: number | null
}

export interface PromptDiffHunk {
  id: string
  type: 'lines' | 'collapsed'
  lines: PromptDiffLine[]
}

export function computePromptLineDiff(beforeText: string, afterText: string): PromptDiffLine[] {
  const before = beforeText.replace(/\r\n?/g, '\n').split('\n')
  const after = afterText.replace(/\r\n?/g, '\n').split('\n')
  const n = before.length
  const m = after.length

  if (n * m > 120_000) {
    const fallback: PromptDiffLine[] = []
    const maxLen = Math.max(n, m)
    for (let i = 0; i < maxLen; i += 1) {
      if (before[i] === after[i]) {
        if (before[i] !== undefined) {
          fallback.push({ kind: 'ctx', text: before[i], oldLine: i + 1, newLine: i + 1 })
        }
      } else {
        if (before[i] !== undefined) {
          fallback.push({ kind: 'del', text: before[i], oldLine: i + 1, newLine: null })
        }
        if (after[i] !== undefined) {
          fallback.push({ kind: 'add', text: after[i], oldLine: null, newLine: i + 1 })
        }
      }
    }
    return fallback
  }

  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (before[i] === after[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
      }
    }
  }

  const result: PromptDiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      result.push({ kind: 'ctx', text: before[i], oldLine: i + 1, newLine: j + 1 })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'del', text: before[i], oldLine: i + 1, newLine: null })
      i += 1
    } else {
      result.push({ kind: 'add', text: after[j], oldLine: null, newLine: j + 1 })
      j += 1
    }
  }
  while (i < n) {
    result.push({ kind: 'del', text: before[i], oldLine: i + 1, newLine: null })
    i += 1
  }
  while (j < m) {
    result.push({ kind: 'add', text: after[j], oldLine: null, newLine: j + 1 })
    j += 1
  }
  return result
}

export function buildCollapsedDiffHunks(
  lines: readonly PromptDiffLine[],
  contextRadius = 3,
): PromptDiffHunk[] {
  if (lines.length === 0) return []
  const visible = new Array<boolean>(lines.length).fill(false)
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (lines[idx].kind !== 'ctx') {
      const start = Math.max(0, idx - contextRadius)
      const end = Math.min(lines.length - 1, idx + contextRadius)
      for (let k = start; k <= end; k += 1) visible[k] = true
    }
  }
  const hunks: PromptDiffHunk[] = []
  let idx = 0
  while (idx < lines.length) {
    if (visible[idx]) {
      const start = idx
      while (idx < lines.length && visible[idx]) idx += 1
      hunks.push({
        id: `lines-${start}-${idx}`,
        type: 'lines',
        lines: lines.slice(start, idx),
      })
    } else {
      const start = idx
      while (idx < lines.length && !visible[idx]) idx += 1
      const hiddenCount = idx - start
      // Avoid collapsing 1-2 lines where a fold bar takes as much room as the lines themselves.
      if (hiddenCount <= 2) {
        hunks.push({
          id: `lines-${start}-${idx}`,
          type: 'lines',
          lines: lines.slice(start, idx),
        })
      } else {
        hunks.push({
          id: `collapsed-${start}-${idx}`,
          type: 'collapsed',
          lines: lines.slice(start, idx),
        })
      }
    }
  }
  return hunks
}

export interface PromptDiffViewerProps {
  before: string
  after: string
  beforeLabel?: string
  afterLabel?: string
  defaultShowFull?: boolean
  maxHeight?: number
  compact?: boolean
}

export function PromptDiffViewer({
  before,
  after,
  beforeLabel = '当前基线',
  afterLabel = '修改预览',
  defaultShowFull = false,
  maxHeight = 320,
  compact = false,
}: PromptDiffViewerProps) {
  const [showFull, setShowFull] = useState(defaultShowFull)
  const [expandedHunks, setExpandedHunks] = useState<ReadonlySet<string>>(() => new Set())

  const lines = useMemo(() => computePromptLineDiff(before, after), [before, after])
  const stats = useMemo(() => {
    let added = 0
    let removed = 0
    for (const line of lines) {
      if (line.kind === 'add') added += 1
      else if (line.kind === 'del') removed += 1
    }
    return { added, removed }
  }, [lines])
  const hunks = useMemo(() => buildCollapsedDiffHunks(lines, compact ? 2 : 3), [lines, compact])

  const hasChanges = stats.added > 0 || stats.removed > 0
  const hasCollapsedHunks = hunks.some((hunk) => hunk.type === 'collapsed')

  return (
    <div className={`wf-prompt-diff${compact ? ' is-compact' : ''}`} data-testid="wf-prompt-diff-viewer">
      <div className="wf-prompt-diff-head">
        <div className="wf-prompt-diff-labels">
          <span className="wf-prompt-diff-tag is-before">{beforeLabel}</span>
          <AppIcon name="arrowRight" className="h-3 w-3 opacity-55" />
          <span className="wf-prompt-diff-tag is-after">{afterLabel}</span>
        </div>
        <div className="wf-prompt-diff-controls">
          {hasChanges ? (
            <span className="wf-prompt-diff-stats wf-num">
              <span className="is-add">+{stats.added}</span>
              <span className="is-del">-{stats.removed}</span>
            </span>
          ) : (
            <span className="wf-field-hint">提示词全文一致</span>
          )}
          {hasChanges && hasCollapsedHunks ? (
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-xs"
              onClick={() => setShowFull((v) => !v)}
            >
              {showFull ? '仅看改动' : '展开全文'}
            </button>
          ) : null}
        </div>
      </div>

      {!hasChanges ? (
        <div className="wf-prompt-diff-empty">
          System Prompt 正文暂无逐行差异。
        </div>
      ) : (
        <div className="wf-prompt-diff-body" style={{ maxHeight }}>
          {(showFull ? [{ id: 'full', type: 'lines' as const, lines }] : hunks).map((hunk) => {
            const expanded = showFull || hunk.type === 'lines' || expandedHunks.has(hunk.id)
            if (!expanded) {
              return (
                <button
                  key={hunk.id}
                  type="button"
                  className="wf-prompt-diff-fold"
                  onClick={() => setExpandedHunks((prev) => new Set(prev).add(hunk.id))}
                >
                  <span>⋯ 展开 {hunk.lines.length} 行未变更上下文 ⋯</span>
                </button>
              )
            }
            return hunk.lines.map((line, idx) => (
              <div
                key={`${hunk.id}-${idx}`}
                className={`wf-prompt-diff-line is-${line.kind}`}
              >
                <span className="wf-prompt-diff-ln wf-num" aria-hidden="true">
                  {line.oldLine ?? ''}
                </span>
                <span className="wf-prompt-diff-ln wf-num" aria-hidden="true">
                  {line.newLine ?? ''}
                </span>
                <span className="wf-prompt-diff-sign" aria-hidden="true">
                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                </span>
                <span className="wf-prompt-diff-text">{line.text || ' '}</span>
              </div>
            ))
          })}
        </div>
      )}
    </div>
  )
}
