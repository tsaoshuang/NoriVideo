'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import type { WorkflowExportKind, WorkflowExportRecord } from '@/lib/batch-workflow/types'

type ExportRecordView = WorkflowExportRecord & {
  stale: boolean
  downloadUrl?: string
}

interface ExportStatusResponse {
  fingerprint: string
  fingerprints: {
    final_mp4: string
    final_mp4_subtitles: string
    jianying_project: string
    clips_zip: string
  }
  readyClipCount: number
  totalShotCount: number
  hasDialogueSubtitles: boolean
  exports: Partial<Record<WorkflowExportKind, ExportRecordView>>
}

interface ExportTriggerResponse {
  cached?: boolean
  deduped?: boolean
  taskId?: string | null
  downloadUrl?: string
  record?: ExportRecordView
}

export interface Stage5ExportModalProps {
  open: boolean
  onClose: () => void
  runId: string
  itemId: string
  itemTitle: string
  readyCount: number
  totalShotCount: number
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void
}

const DELIVERY_CARDS: ReadonlyArray<{
  kind: WorkflowExportKind
  icon: 'film' | 'clapperboard' | 'folderOpen'
  title: string
  badge: string
  description: string
}> = [
  {
    kind: 'final_mp4',
    icon: 'film',
    title: '导出完整成片（MP4）',
    badge: '原画幅无黑边',
    description: '按分镜顺序无缝拼接为一条完整 MP4，无音频镜头自动补静音，导出后同步入库至作品资产库。',
  },
  {
    kind: 'jianying_project',
    icon: 'clapperboard',
    title: '导出剪映工程包（ZIP）',
    badge: '5.x / 6.0+ 通用',
    description: '内含剪映 5.x 原生草稿（视频轨 + 字幕轨 + 封面）、剪映 6.0+ / PR / 达芬奇 timeline.fcpxml 与 subtitles.srt，以及 Mac / Windows 一键导入脚本。',
  },
  {
    kind: 'clips_zip',
    icon: 'folderOpen',
    title: '打包下载全部分镜（ZIP）',
    badge: '零转码极速',
    description: '按序编号的全部采纳镜头 MP4、精确时间码 subtitles.srt 与「分镜与提示词.txt」，无需转码快速下载。',
  },
]

function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const totalSec = ms / 1000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const minutes = Math.floor(totalSec / 60)
  const seconds = Math.round(totalSec % 60)
  return `${minutes}分${String(seconds).padStart(2, '0')}秒`
}

function triggerBrowserDownload(url: string) {
  if (typeof document === 'undefined' || !url) return
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  window.setTimeout(() => {
    anchor.remove()
  }, 150)
}

export function Stage5ExportModal({
  open,
  onClose,
  runId,
  itemId,
  itemTitle,
  readyCount,
  totalShotCount,
  onNotify,
}: Stage5ExportModalProps) {
  const [statusData, setStatusData] = useState<ExportStatusResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submittingKind, setSubmittingKind] = useState<WorkflowExportKind | null>(null)
  const [burnSubtitles, setBurnSubtitles] = useState(false)
  const autoDownloadKindsRef = useRef<Set<WorkflowExportKind>>(new Set())
  const mountedRef = useRef(true)

  const endpointBase = useMemo(
    () => `/api/batch-workflow/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/export`,
    [itemId, runId],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const fetchStatus = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) {
      setLoading(true)
      setLoadError(null)
    }
    try {
      const res = await apiFetch(endpointBase, { cache: 'no-store' })
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, '读取导出状态失败')
        if (!opts?.silent && mountedRef.current) setLoadError(msg)
        return
      }
      const data = (await res.json()) as ExportStatusResponse
      if (!mountedRef.current) return
      setStatusData(data)
      setLoadError(null)

      // Reflect active render's burnSubtitles choice if one is already running when opened
      const mp4Rec = data.exports?.final_mp4
      if (!opts?.silent && mp4Rec && (mp4Rec.status === 'queued' || mp4Rec.status === 'processing')) {
        setBurnSubtitles(Boolean(mp4Rec.burnSubtitles))
      }

      // Auto-download any user-initiated export that just finished
      for (const kind of Array.from(autoDownloadKindsRef.current)) {
        const rec = data.exports?.[kind]
        if (!rec) continue
        if (rec.status === 'ready' && rec.downloadUrl) {
          autoDownloadKindsRef.current.delete(kind)
          triggerBrowserDownload(rec.downloadUrl)
          if (rec.warning) {
            onNotify?.(`导出完成并已开始下载（${rec.warning}）`, 'info')
          } else {
            onNotify?.('导出完成，已开始下载', 'success')
          }
        } else if (rec.status === 'failed') {
          autoDownloadKindsRef.current.delete(kind)
          onNotify?.(rec.error || '导出失败，请重试', 'error')
        }
      }
    } catch (err) {
      if (!opts?.silent && mountedRef.current) {
        setLoadError(err instanceof Error ? err.message : '网络异常，无法获取导出状态')
      }
    } finally {
      if (!opts?.silent && mountedRef.current) setLoading(false)
    }
  }, [endpointBase, onNotify])

  // Initial load on open
  useEffect(() => {
    if (!open) {
      autoDownloadKindsRef.current.clear()
      return
    }
    setBurnSubtitles(false)
    void fetchStatus()
  }, [open, fetchStatus])

  // Close on Escape
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  const hasActiveExport = useMemo(() => {
    const exportsMap = statusData?.exports
    if (!exportsMap) return false
    return Object.values(exportsMap).some(
      (rec) => rec && (rec.status === 'queued' || rec.status === 'processing'),
    )
  }, [statusData?.exports])

  // Poll every 2s while any export task is queued or processing
  useEffect(() => {
    if (!open || !hasActiveExport) return
    const timer = window.setInterval(() => {
      void fetchStatus({ silent: true })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [open, hasActiveExport, fetchStatus])

  const handleStartExport = useCallback(async (kind: WorkflowExportKind, forceRerun = false) => {
    setSubmittingKind(kind)
    setLoadError(null)
    try {
      const res = await apiFetch(endpointBase, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          ...(kind === 'final_mp4' ? { burnSubtitles } : {}),
          forceRerun,
        }),
      })
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, '发起导出失败')
        setLoadError(msg)
        onNotify?.(msg, 'error')
        return
      }
      const data = (await res.json()) as ExportTriggerResponse
      if (data.record) {
        setStatusData((prev) => {
          if (!prev) return prev
          return {
            ...prev,
            exports: {
              ...prev.exports,
              [kind]: data.record!,
            },
          }
        })
      }

      if (data.cached && data.downloadUrl) {
        triggerBrowserDownload(data.downloadUrl)
        onNotify?.('命中缓存，已直接开始下载', 'success')
      } else {
        autoDownloadKindsRef.current.add(kind)
        if (!data.record) {
          void fetchStatus({ silent: true })
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络异常，发起导出失败'
      setLoadError(msg)
      onNotify?.(msg, 'error')
    } finally {
      if (mountedRef.current) setSubmittingKind(null)
    }
  }, [burnSubtitles, endpointBase, fetchStatus, onNotify])

  if (!open) return null

  const effectiveReadyCount = statusData?.readyClipCount ?? readyCount
  const effectiveTotalCount = statusData?.totalShotCount ?? totalShotCount
  const hasDialogueSubtitles = statusData?.hasDialogueSubtitles ?? false
  const isPartialReady = effectiveTotalCount > 0 && effectiveReadyCount < effectiveTotalCount

  return (
    <ViewportDialogLayer>
      <div
        className="wf-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="导出交付"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
      >
        <div className="wf-modal is-md wf-export-modal">
          <div className="wf-modal-head">
            <div className="wf-modal-title">
              <AppIcon name="download" className="h-4 w-4" />
              <span>导出交付</span>
              {itemTitle ? (
                <span className="wf-export-head-title" title={itemTitle}>
                  {itemTitle}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
              aria-label="关闭"
              onClick={onClose}
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>

          <div className="wf-modal-body">
            {isPartialReady ? (
              <div className="wf-export-notice is-warning" role="status">
                <AppIcon name="alert" className="h-4 w-4 shrink-0" />
                <span>
                  当前已成片 <strong className="wf-num">{effectiveReadyCount} / {effectiveTotalCount}</strong> 镜，导出将按顺序包含已就绪的 <strong className="wf-num">{effectiveReadyCount}</strong> 个镜头
                </span>
              </div>
            ) : null}

            {effectiveReadyCount === 0 ? (
              <div className="wf-export-notice is-danger" role="alert">
                <AppIcon name="alert" className="h-4 w-4 shrink-0" />
                <span>暂无已生成的镜头视频可供导出，请先生成至少 1 个镜头。</span>
              </div>
            ) : null}

            {loadError ? (
              <div className="wf-export-notice is-danger" role="alert">
                <AppIcon name="alert" className="h-4 w-4 shrink-0" />
                <span>{loadError}</span>
              </div>
            ) : null}

            <div className="wf-export-list">
              {DELIVERY_CARDS.map((card) => {
                const record = statusData?.exports?.[card.kind]
                const isActive = Boolean(record && (record.status === 'queued' || record.status === 'processing'))
                const isSubmitting = submittingKind === card.kind
                const isReady = Boolean(record && record.status === 'ready' && record.downloadUrl)
                const isFailed = Boolean(record && record.status === 'failed')
                const isStale = Boolean(record?.stale)
                const isMp4OptionChanged = card.kind === 'final_mp4'
                  && isReady
                  && !isStale
                  && Boolean(record?.burnSubtitles) !== burnSubtitles
                const progressPct = Math.max(0, Math.min(100, Math.round(record?.progress ?? 0)))
                const metaParts = [
                  record?.clipCount ? `${record.clipCount} 镜` : '',
                  formatDurationMs(record?.durationMs),
                  formatBytes(record?.fileSizeBytes),
                ].filter(Boolean)

                return (
                  <section
                    key={card.kind}
                    className={`wf-export-card${isReady && !isStale ? ' is-ready' : ''}${isStale && isReady ? ' is-stale' : ''}${isActive ? ' is-active' : ''}`}
                    data-export-kind={card.kind}
                  >
                    <div className="wf-export-card-top">
                      <div className="wf-export-card-icon" aria-hidden="true">
                        <AppIcon name={card.icon} className="h-4 w-4" />
                      </div>
                      <div className="wf-export-card-copy">
                        <div className="wf-export-card-head">
                          <h3 className="wf-export-card-title">{card.title}</h3>
                          <span className="wf-export-card-tag">{card.badge}</span>
                        </div>
                        <p className="wf-export-card-desc">{card.description}</p>
                      </div>
                    </div>

                    {card.kind === 'final_mp4' ? (
                      <div className="wf-export-option-row">
                        <label className={`wf-export-switch-label${!hasDialogueSubtitles || isActive ? ' is-disabled' : ''}`}>
                          <input
                            type="checkbox"
                            role="switch"
                            checked={burnSubtitles}
                            disabled={!hasDialogueSubtitles || isActive || isSubmitting}
                            onChange={(e) => setBurnSubtitles(e.target.checked)}
                          />
                          <span>烧录对白字幕</span>
                        </label>
                        <span className="wf-export-option-hint">
                          {!hasDialogueSubtitles
                            ? '当前已就绪分镜暂无对白文本'
                            : burnSubtitles
                              ? '将按实测时长把对白烧录进画面底部'
                              : '默认关闭，导出纯净无字成片'}
                        </span>
                      </div>
                    ) : null}

                    {isActive ? (
                      <div className="wf-export-progress-block" role="status">
                        <div className="wf-export-progress-row">
                          <span className="wf-export-progress-label">
                            <span className="wf-spinner" aria-hidden="true" />
                            <span>{record?.status === 'queued' ? '正在排队等待处理…' : '正在后台处理打包…'}</span>
                          </span>
                          <span className="wf-num wf-export-progress-pct">{progressPct}%</span>
                        </div>
                        <div className="wf-export-progress-track">
                          <div
                            className="wf-export-progress-fill"
                            style={{ width: `${Math.max(4, progressPct)}%` }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {isReady && isStale ? (
                      <div className="wf-export-stale-row" role="status">
                        <AppIcon name="alert" className="h-3.5 w-3.5 shrink-0" />
                        <span>分镜已更新，点击重新导出</span>
                      </div>
                    ) : null}

                    {isReady && !isStale && record?.warning ? (
                      <div className="wf-export-warning-row" role="status">
                        <AppIcon name="alert" className="h-3.5 w-3.5 shrink-0" />
                        <span>{record.warning}</span>
                      </div>
                    ) : null}

                    {isFailed ? (
                      <div className="wf-export-error-row" role="alert">
                        <AppIcon name="alert" className="h-3.5 w-3.5 shrink-0" />
                        <span>{record?.error || '导出失败，请重试'}</span>
                      </div>
                    ) : null}

                    <div className="wf-export-card-foot">
                      <div className="wf-export-meta wf-num">
                        {isReady && !isStale ? (
                          <>
                            <span className="wf-export-meta-ok">
                              <AppIcon name="check" className="h-3.5 w-3.5" />
                              <span>已生成</span>
                            </span>
                            {card.kind === 'final_mp4' && record?.burnSubtitles ? (
                              <span>含字幕</span>
                            ) : null}
                            {metaParts.length > 0 ? <span>{metaParts.join(' · ')}</span> : null}
                          </>
                        ) : isReady && isStale && metaParts.length > 0 ? (
                          <span>旧版：{metaParts.join(' · ')}</span>
                        ) : (
                          <span>0 积分免费交付</span>
                        )}
                      </div>

                      <div className="wf-export-actions">
                        {isActive ? (
                          <button type="button" className="wf-btn wf-btn-sm" disabled>
                            <span className="wf-spinner" />
                            <span>导出中…</span>
                          </button>
                        ) : isReady && !isStale && !isMp4OptionChanged ? (
                          <>
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-sm"
                              disabled={isSubmitting || effectiveReadyCount === 0}
                              onClick={() => void handleStartExport(card.kind, true)}
                            >
                              {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                              <span>重新生成</span>
                            </button>
                            <button
                              type="button"
                              className="wf-btn wf-btn-primary wf-btn-sm"
                              onClick={() => {
                                if (record?.downloadUrl) triggerBrowserDownload(record.downloadUrl)
                              }}
                            >
                              <AppIcon name="download" className="h-3.5 w-3.5" />
                              <span>已生成 · 直接下载</span>
                            </button>
                          </>
                        ) : isReady && isMp4OptionChanged ? (
                          <>
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-sm"
                              onClick={() => {
                                if (record?.downloadUrl) triggerBrowserDownload(record.downloadUrl)
                              }}
                            >
                              <AppIcon name="download" className="h-3.5 w-3.5" />
                              <span>下载已有版本</span>
                            </button>
                            <button
                              type="button"
                              className="wf-btn wf-btn-primary wf-btn-sm"
                              disabled={isSubmitting || effectiveReadyCount === 0}
                              onClick={() => void handleStartExport(card.kind, false)}
                            >
                              {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="download" className="h-3.5 w-3.5" />}
                              <span>{burnSubtitles ? '导出字幕版' : '导出无字幕版'}</span>
                            </button>
                          </>
                        ) : isReady && isStale ? (
                          <>
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-sm"
                              onClick={() => {
                                if (record?.downloadUrl) triggerBrowserDownload(record.downloadUrl)
                              }}
                            >
                              <span>下载旧版</span>
                            </button>
                            <button
                              type="button"
                              className="wf-btn wf-btn-primary wf-btn-sm"
                              disabled={isSubmitting || effectiveReadyCount === 0}
                              onClick={() => void handleStartExport(card.kind, true)}
                            >
                              {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                              <span>重新导出</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="wf-btn wf-btn-primary wf-btn-sm"
                            disabled={loading || isSubmitting || effectiveReadyCount === 0}
                            onClick={() => void handleStartExport(card.kind, isFailed)}
                          >
                            {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="download" className="h-3.5 w-3.5" />}
                            <span>{isFailed ? '重新导出' : '开始导出'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </section>
                )
              })}
            </div>
          </div>

          <div className="wf-modal-foot">
            <span className="wf-modal-foot-note">
              0 积分免费交付 · 导出完成后自动下载，未修改分镜可秒级复用缓存
            </span>
            <button type="button" className="wf-btn wf-btn-sm" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
