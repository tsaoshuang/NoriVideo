'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Check, Clock3, Copy, History, LoaderCircle, RefreshCw, Server, X } from '@/components/ui/icons'
import { MediaImage } from '@/components/media/MediaImage'
import { toDisplayImageUrl, toPlayableAudioUrl, toPlayableVideoUrl, toVideoPosterUrl } from '@/lib/media/image-url'
import type { CanvasFlowNode } from '../editor-types'
import { canvasApi } from '../api/client'
import {
  canvasHistoryHasRestorableValue,
  isCanvasHistoryItemCurrent,
  type CanvasGenerationHistoryItem,
} from '../types'
import type { CanvasRevision } from '../types'
import { isCanvasGeometryOfflineDraft, type CanvasOfflineDraft } from '../state/canvas-offline-store'

export function CanvasConflictDialog({ loading, onLoadServer, onMerge }: { loading: boolean; onLoadServer: () => void; onMerge: () => void }) {
  return (
    <div className="nori-canvas-dialog-scrim">
      <div className="nori-canvas-dialog nori-canvas-conflict-dialog" role="dialog" aria-modal="true" aria-label="处理多标签页冲突">
        <header><span><AlertTriangle />多标签页冲突</span></header>
        <div className="nori-canvas-dialog-body">
          <p>检测到同一画布持续同时编辑；系统已尝试自动同步与合并，请确认最终采用的版本。</p>
          <div className="nori-canvas-conflict-option"><Server /><span><b>采用服务端版本</b><small>丢弃本标签页未保存的更改，加载最新画布。</small></span><button type="button" disabled={loading} onClick={onLoadServer}>加载</button></div>
          <div className="nori-canvas-conflict-option"><RefreshCw /><span><b>重新合并</b><small>保留本地节点，同时合并服务端新增与最新生成结果。</small></span><button type="button" disabled={loading} onClick={onMerge}>合并</button></div>
        </div>
        {loading ? <div className="nori-canvas-dialog-loading"><LoaderCircle className="animate-spin" />正在恢复画布…</div> : null}
      </div>
    </div>
  )
}

export function CanvasOfflineRecoveryDialog({
  draft,
  serverRevision,
  loading,
  onRestoreLocal,
  onUseServer,
}: {
  draft: CanvasOfflineDraft
  serverRevision: number
  loading: boolean
  onRestoreLocal: () => void
  onUseServer: () => void
}) {
  const geometryOnly = isCanvasGeometryOfflineDraft(draft)
  const movedNodes = geometryOnly ? new Set(draft.pendingOps.flatMap((operation) => operation.type === 'node.update_geometry' ? [operation.id] : [])) : null
  return (
    <div className="nori-canvas-dialog-scrim">
      <div className="nori-canvas-dialog nori-canvas-conflict-dialog nori-canvas-offline-recovery-dialog" role="dialog" aria-modal="true" aria-label="恢复本地未同步画布">
        <header><span><History />发现本地未同步版本</span></header>
        <div className="nori-canvas-dialog-body">
          <p>此账号曾在当前画布留下未同步修改。请选择恢复本地副本，或明确放弃它并继续使用服务器版本。</p>
          <div className="nori-canvas-offline-recovery-meta">
            <span><Clock3 />{new Date(draft.updatedAt).toLocaleString('zh-CN')}</span>
            <span>{movedNodes ? `${movedNodes.size} 个节点的位置或尺寸改动` : `${draft.document.nodes.length} 个节点 · ${draft.document.edges.length} 条连线`}</span>
            <span>本地基于版本 {draft.baseRevision} · 服务器版本 {serverRevision}</span>
          </div>
          <div className="nori-canvas-conflict-option"><Server /><span><b>使用服务器版本</b><small>删除当前浏览器中的未同步副本，保留刚加载的服务器内容。</small></span><button type="button" disabled={loading} onClick={onUseServer}>使用服务器</button></div>
          <div className="nori-canvas-conflict-option is-primary"><RefreshCw /><span><b>恢复本地版本</b><small>{geometryOnly ? '恢复本地布局，保留服务器的节点正文、连线和历史。' : '把本地节点、连线和视口恢复到画布，并立即继续自动同步。'}</small></span><button type="button" disabled={loading} onClick={onRestoreLocal}>恢复本地</button></div>
        </div>
        {loading ? <div className="nori-canvas-dialog-loading"><LoaderCircle className="animate-spin" />正在处理本地版本…</div> : null}
      </div>
    </div>
  )
}

function historyPreview(item: CanvasGenerationHistoryItem, mediaType: string) {
  if (mediaType === 'text') {
    return (
      <pre className="m-0 max-h-[180px] min-h-[110px] overflow-auto whitespace-pre-wrap break-words p-3 text-left text-[11px] leading-5 text-[var(--fos-text-2)]">
        {typeof item.text === 'string' && item.text.length > 0 ? item.text : '（空文本）'}
      </pre>
    )
  }
  if (mediaType === 'video') {
    const videoUrl = toPlayableVideoUrl(item.url)
    if (!videoUrl) return <div className="nori-canvas-history-empty"><History /></div>
    const poster = toVideoPosterUrl(item.url, 480)
    return <video src={videoUrl} poster={poster || undefined} controls playsInline preload="metadata" />
  }
  if (mediaType === 'audio') {
    const audioUrl = toPlayableAudioUrl(item.url)
    if (!audioUrl) return <div className="nori-canvas-history-empty"><History /></div>
    return <audio src={audioUrl} controls />
  }
  const url = toDisplayImageUrl(item.url)
  if (!url) return <div className="nori-canvas-history-empty"><History /></div>
  return <MediaImage src={url} alt="" width={320} height={180} />
}

export function canvasHistorySourceLabel(item: CanvasGenerationHistoryItem) {
  if (item.source === 'generation') return '生成'
  if (item.source === 'upload') return '本地上传'
  if (item.source === 'project') return '作品同步'
  if (item.source === 'canvas') return '画布版本'
  if (item.taskId || item.assetId || item.modelKey) return '生成'
  if (item.prompt === '本地替换内容') return '本地上传'
  if (item.materialId) return '素材库'
  return '画布版本'
}

function historyParameterSummary(item: CanvasGenerationHistoryItem) {
  const parameters = item.parameters || {}
  const labels: Record<string, string> = {
    inputMode: '模式',
    aspectRatio: '比例',
    resolution: '分辨率',
    quality: '质量',
    duration: '时长',
    generateAudio: '有声',
    count: '数量',
    audioMode: '音频模式',
    mode: '音频模式',
    voice: '嗓音',
  }
  return Object.entries(parameters).flatMap(([key, value]) => {
    if (value === null || value === undefined || value === '') return []
    const normalized = key === 'inputMode'
      ? value === 'firstlastframe' ? '首尾帧' : '全能参考'
      : key === 'quality'
        ? value === 'high' ? '高' : value === 'medium' ? '中' : '低'
        : key === 'generateAudio'
          ? value ? '是' : '否'
          : key === 'duration'
            ? `${String(value)}s`
            : String(value)
    return [`${labels[key] || key}：${normalized}`]
  }).join(' · ')
}

function historyReferenceSummary(item: CanvasGenerationHistoryItem) {
  const referenceCount = (item as CanvasGenerationHistoryItem & { referenceCount?: number }).referenceCount
  if (!item.references && typeof referenceCount === 'number') return `${referenceCount} 个引用，正在加载…`
  return (item.references || []).map((reference) => {
    const type = reference.type === 'image' ? '图片' : reference.type === 'video' ? '视频' : '音频'
    const duration = reference.type === 'audio' && typeof reference.durationSeconds === 'number'
      ? ` · ${Math.round(reference.durationSeconds * 10) / 10}s`
      : ''
    return `@${reference.title} · ${type}${duration}`
  }).join('，')
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }
  const input = document.createElement('textarea')
  input.value = value
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  const copied = document.execCommand('copy')
  input.remove()
  if (!copied) throw new Error('复制失败')
}

export function CanvasHistoryDialog({ node, projectId, canvasId, onDemand = false, canUse = true, onUse, onClose }: { node: CanvasFlowNode; projectId?: string; canvasId?: string; onDemand?: boolean; canUse?: boolean; onUse: (item: CanvasGenerationHistoryItem) => void; onClose: () => void }) {
  const mediaType = node.data.mediaType || node.type || 'image'
  const fetchHistory = onDemand || (mediaType === 'video' && Boolean(projectId && canvasId))
  const [history, setHistory] = useState<CanvasGenerationHistoryItem[]>(node.data.history || [])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [total, setTotal] = useState<number | undefined>()
  const [loading, setLoading] = useState(fetchHistory)
  const [error, setError] = useState<string | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<{ id: string; status: 'copied' | 'failed' } | null>(null)
  const [preview, setPreview] = useState<{ title: string; type: string; url: string } | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const previewDialog = useRef<HTMLDialogElement>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleId = useId()
  const previewTitleId = useId()
  const item = history.find((entry) => entry.id === selectedId)
    || history.find((entry) => isCanvasHistoryItemCurrent(entry, node.data, mediaType)) || history[0]
  const itemId = item?.id
  const needsDetail = fetchHistory && item?.references === undefined && Boolean(itemId)
  const detailsLoaded = useRef(new Set<string>())
  const current = item && isCanvasHistoryItemCurrent(item, node.data, mediaType)
  const count = total ?? node.data.historyCount ?? history.length
  const parameters = item ? historyParameterSummary(item) : ''
  const actualCost = typeof item?.actualCostPoints === 'number' && item.actualCostPoints >= 0 ? item.actualCostPoints : null
  const quotedCost = typeof item?.quotedCostPoints === 'number' && item.quotedCostPoints >= 0 ? item.quotedCostPoints : null
  const cost = actualCost ?? quotedCost
  const versionNumber = (index: number) => Math.max(1, count - index)

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (!preview || previewDialog.current?.open) return
    previewDialog.current?.showModal()
  }, [preview])

  useEffect(() => {
    if (!fetchHistory) return
    const controller = new AbortController()
    setLoading(true)
    void canvasApi.getNodeHistory(projectId || '', canvasId || '', node.id, { signal: controller.signal })
      .then((page) => {
        if (controller.signal.aborted) return
        setHistory(page.items)
        setTotal(page.total)
        setNextCursor(page.nextCursor)
      })
      .catch((loadError: unknown) => { if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : '历史加载失败') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [canvasId, fetchHistory, node.id, projectId])

  useEffect(() => {
    if (loading || !needsDetail || !itemId || detailsLoaded.current.has(itemId)) return
    const controller = new AbortController()
    void canvasApi.getNodeHistoryItem(projectId || '', canvasId || '', node.id, itemId, controller.signal)
      .then(({ item: full }) => {
        if (controller.signal.aborted) return
        detailsLoaded.current.add(itemId)
        setHistory((entries) => entries.map((entry) => entry.id === itemId ? full : entry))
      })
      .catch((loadError: unknown) => { if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : '历史条目加载失败') })
    return () => controller.abort()
  }, [canvasId, itemId, loading, needsDetail, node.id, projectId])

  const loadMore = async () => {
    if (!nextCursor || loading) return
    setLoading(true)
    try {
      const page = await canvasApi.getNodeHistory(projectId || '', canvasId || '', node.id, { cursor: nextCursor })
      setHistory((entries) => [...entries, ...page.items.filter((item) => !entries.some((entry) => entry.id === item.id))])
      setTotal(page.total)
      setNextCursor(page.nextCursor)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '历史加载失败')
    } finally { setLoading(false) }
  }

  const fullItem = async (entry: CanvasGenerationHistoryItem) => {
    if (!fetchHistory || entry.references !== undefined || detailsLoaded.current.has(entry.id)) return entry
    const { item: full } = await canvasApi.getNodeHistoryItem(projectId || '', canvasId || '', node.id, entry.id)
    detailsLoaded.current.add(entry.id)
    setHistory((entries) => entries.map((item) => item.id === entry.id ? full : item))
    return full
  }

  const copyPrompt = async (entry: CanvasGenerationHistoryItem) => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
    try {
      const prompt = (await fullItem(entry)).prompt
      if (!prompt?.trim()) return
      await copyText(prompt)
      setCopyState({ id: entry.id, status: 'copied' })
    } catch {
      setCopyState({ id: entry.id, status: 'failed' })
    }
    copyTimer.current = setTimeout(() => setCopyState(null), 1_800)
  }

  return (
    <aside className="nori-canvas-history-dialog canvas-history-panel" role="dialog" aria-labelledby={titleId} onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      if (previewDialog.current?.open) previewDialog.current.close()
      else onClose()
    }}>
      <header className="canvas-history-header">
        <div><h2 id={titleId}>生成历史</h2><p><span>{node.data.title || '未命名节点'}</span><span>{count} 个版本</span></p></div>
        <button ref={closeButton} type="button" className="canvas-history-icon" aria-label="关闭生成历史" onClick={onClose}><X /></button>
      </header>
      <div className="canvas-history-body nowheel">
        {error ? <p className="canvas-history-feedback" role="alert">{error}</p> : null}
        {history.length ? <div className="canvas-history-versions" aria-label="选择生成版本">
          {history.map((entry, index) => <button key={entry.id} type="button" aria-pressed={entry.id === itemId} onClick={() => { setSelectedId(entry.id); setError(null) }}>
            V{versionNumber(index)}{isCanvasHistoryItemCurrent(entry, node.data, mediaType) ? ' · 当前' : ''}
          </button>)}
        </div> : null}
        {item ? <article key={item.id} className="canvas-history-version">
          <div className="canvas-history-version-header"><h3>版本 V{versionNumber(history.indexOf(item))}</h3><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN')}</time></div>
          <div className="nori-canvas-history-preview">{historyPreview(item, mediaType)}<span className={`is-${item.status}`}>{item.status === 'ready' ? '完成' : item.status === 'failed' ? '失败' : item.status === 'processing' ? '生成中' : '排队中'}</span></div>
          <section className="canvas-history-section">
            <h3>本次引用{item.references ? ` · ${item.references.length} 项` : ''}</h3>
            {item.references?.length ? <div className="canvas-history-assets">{item.references.map((reference) => {
              const rawUrl = reference.url || reference.previewUrl
              const url = reference.type === 'video'
                ? toPlayableVideoUrl(rawUrl)
                : reference.type === 'audio'
                  ? toPlayableAudioUrl(rawUrl)
                  : toDisplayImageUrl(rawUrl)
              const thumb = reference.type === 'video' ? toVideoPosterUrl(rawUrl, 480) : reference.type === 'image' ? url : null
              const label = reference.type === 'image' ? '图片' : reference.type === 'video' ? '视频' : '音频'
              const contents = <>{thumb ? <MediaImage src={thumb} alt="" width={24} height={20} /> : <small>{label}</small>}<span>{reference.title}</span></>
              const key = `${reference.id}:${reference.role || ''}`
              const title = historyReferenceSummary({ ...item, references: [reference] })
              return url ? <button type="button" key={key} title={title} onClick={() => setPreview({ url, title: reference.title, type: reference.type })}>{contents}</button>
                : <span key={key} title={title}>{contents}</span>
            })}</div> : <p className="canvas-history-muted">{needsDetail && !detailsLoaded.current.has(item.id) ? historyReferenceSummary(item) || '正在加载引用…' : '无引用素材'}</p>}
          </section>
          <section className="canvas-history-section">
            <div className="canvas-history-section-heading"><h3>本次提示词</h3><button type="button" aria-label={`复制版本 ${versionNumber(history.indexOf(item))} 提示词`} disabled={!item.prompt} onClick={() => void copyPrompt(item)}>{copyState?.id === item.id && copyState.status === 'copied' ? <Check /> : <Copy />}{copyState?.id === item.id ? copyState.status === 'copied' ? '已复制' : '复制失败' : '复制'}</button></div>
            <p className="canvas-history-prompt">{item.prompt || '（未记录提示词）'}</p>
          </section>
          {item.modelKey || parameters || cost !== null || item.errorMessage ? <details className="canvas-history-parameters">
            <summary>生成详情</summary>
            <p>{[canvasHistorySourceLabel(item), item.modelKey, parameters, cost === null ? null : `${actualCost !== null ? '实际' : '预计'} ${cost.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 积分`, item.errorMessage].filter(Boolean).join(' · ')}</p>
          </details> : null}
          <button type="button" className="canvas-history-restore" disabled={!canUse || current || item.status !== 'ready' || !canvasHistoryHasRestorableValue(item, mediaType)} title={canUse ? undefined : '当前账号只有查看权限'} onClick={() => void fullItem(item).then(onUse).catch((useError: unknown) => setError(useError instanceof Error ? useError.message : '历史条目加载失败'))}>
            {current ? <><Check />当前版本</> : '设为当前版本'}
          </button>
          {canUse && mediaType === 'video' ? <p className="canvas-history-muted">切换版本会保留编辑中的提示词和引用。</p> : null}
        </article> : !loading ? <p className="canvas-history-muted">暂无历史生成结果</p> : null}
        {loading ? <p className="canvas-history-feedback" role="status"><LoaderCircle className="animate-spin" />正在加载历史…</p> : null}
        {nextCursor ? <button className="canvas-history-more" type="button" disabled={loading} onClick={() => void loadMore()}>加载更早版本</button> : null}
      </div>
      <dialog ref={previewDialog} className="canvas-history-asset-preview" aria-labelledby={previewTitleId} onClose={() => setPreview(null)} onClick={(event) => { if (event.target === event.currentTarget) previewDialog.current?.close() }}>
        {preview ? <div><header><h3 id={previewTitleId}>{preview.title}</h3><button className="canvas-history-icon" type="button" aria-label="关闭素材预览" onClick={() => previewDialog.current?.close()}><X /></button></header>
          {preview.type === 'video' ? <video src={preview.url} controls playsInline preload="metadata" /> : preview.type === 'audio' ? <audio src={preview.url} controls /> : <MediaImage src={preview.url} alt={preview.title} width={720} height={540} />}</div> : null}
      </dialog>
    </aside>
  )
}

export function CanvasTaskIdDialog({ taskId, title, onClose }: { taskId: string; title: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
  }, [])

  const copyTaskId = async () => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
    try {
      await copyText(taskId)
      setCopied(true)
    } catch {
      return
    }
    copyTimer.current = setTimeout(() => setCopied(false), 1_800)
  }

  return (
    <div className="nori-canvas-dialog-scrim" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose() }}>
      <div className="nori-canvas-dialog nori-canvas-taskid-dialog" role="dialog" aria-modal="true" aria-label="生成任务 ID">
        <header><span><Server />生成任务 ID · {title}</span><button type="button" title="关闭" onClick={onClose}><X /></button></header>
        <div className="nori-canvas-dialog-body">
          <p className="nori-canvas-taskid-value"><code>{taskId}</code></p>
          <p>凭此 ID 可查询提交给上游的生成任务，包含实际发送的提示词内容。</p>
        </div>
        <footer>
          <button type="button" onClick={onClose}>关闭</button>
          <button type="button" className="is-primary" onClick={() => void copyTaskId()}>{copied ? <Check /> : <Copy />}{copied ? '已复制' : '复制 ID'}</button>
        </footer>
      </div>
    </div>
  )
}

export function CanvasRevisionDialog({
  revisions,
  currentRevision,
  loading,
  restoringId,
  canRestore,
  error,
  onReload,
  onRestore,
  onClose,
}: {
  revisions: CanvasRevision[]
  currentRevision: number
  loading: boolean
  restoringId: string | null
  canRestore: boolean
  error: string | null
  onReload: () => void
  onRestore: (revision: CanvasRevision) => void
  onClose: () => void
}) {
  return (
    <div className="nori-canvas-dialog-scrim" onMouseDown={(event) => { if (event.currentTarget === event.target && !restoringId) onClose() }}>
      <div className="nori-canvas-dialog nori-canvas-revision-dialog">
        <header><span><History />画布历史版本</span><button type="button" title="关闭" disabled={Boolean(restoringId)} onClick={onClose}><X /></button></header>
        <div className="nori-canvas-dialog-body">
          <div className="nori-canvas-revision-note"><Clock3 /><span>每次自动保存都会留下版本，最多保留最近 40 条。恢复也会生成新版本，可以再次撤回。</span><button type="button" disabled={loading || Boolean(restoringId)} onClick={onReload}><RefreshCw />刷新</button></div>
          {error ? <div className="nori-canvas-revision-error"><AlertTriangle />{error}</div> : null}
          {loading ? <div className="nori-canvas-dialog-loading"><LoaderCircle className="animate-spin" />正在读取历史版本…</div> : revisions.length === 0 ? (
            <div className="nori-canvas-history-zero"><History /><span>编辑并自动保存后，版本会显示在这里</span></div>
          ) : (
            <div className="nori-canvas-revision-list">
              {revisions.map((revision) => {
                const current = revision.revision === currentRevision
                const restoring = restoringId === revision.id
                return (
                  <article key={revision.id} className={current ? 'is-current' : ''}>
                    <i>{current ? <Check /> : <History />}</i>
                    <div><b>版本 {revision.revision}{current ? <em>当前</em> : null}</b><span>{revision.changeSummary || '编辑画布'}</span><small>{new Date(revision.createdAt).toLocaleString('zh-CN')}</small></div>
                    <button type="button" disabled={!canRestore || current || Boolean(restoringId)} title={canRestore ? undefined : '当前账号只有查看权限'} onClick={() => onRestore(revision)}>{restoring ? <><LoaderCircle className="animate-spin" />恢复中</> : '恢复此版本'}</button>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
