'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { createPortal } from 'react-dom'
import { useSession } from 'next-auth/react'
import { AppIcon } from '@/components/ui/icons'
import { MediaImage } from '@/components/media/MediaImage'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { toCanvasDisplayImageUrl } from '@/lib/media/image-url'
import { hasAccountPermissions } from '@/lib/account/permissions'
import { fetchFrameosMaterialPage, MATERIAL_PAGE_SIZE, useWindowedList } from './material-page-client'
import {
  MATERIAL_SOURCE_LABELS,
  materialSourceLabel,
  type FrameosMaterialCreatorOption,
  type FrameosMaterialItem,
  type FrameosMaterialLibraryCapabilities,
  type FrameosMaterialProjectOption,
  type MaterialType,
} from './contracts'
import {
  buildMaterialPickerQuery,
  normalizeMaterialProjectOptions,
  shouldResetMaterialProjectScope,
  type MaterialPickerScope,
  type MaterialPickerSort,
} from './material-picker-query'
import {
  FRAMEOS_ASSET_CATEGORY_LABELS,
  FRAMEOS_ASSET_CATEGORIES,
  type FrameosAssetCategory,
} from '@/lib/frameos/material-category'
import { isInheritedMaterial } from '@/lib/frameos/material-inherit'
import { characterVoiceBindingState, characterVoiceBindingStats } from './character-voice'

const MATERIAL_CARD_MIN_WIDTH = 172
const MATERIAL_CARD_ASPECT_RATIO = 4 / 3
const MATERIAL_CARD_TEXT_HEIGHT = 75
const MATERIAL_GRID_GAP = 12
const MATERIAL_GRID_PADDING = 32
const MATERIAL_GRID_MAX_COLUMNS = 12

function estimateMaterialGrid(width: number) {
  const availableWidth = Math.max(0, width - MATERIAL_GRID_PADDING)
  const columns = Math.max(1, Math.min(MATERIAL_GRID_MAX_COLUMNS, Math.floor((availableWidth + MATERIAL_GRID_GAP) / (MATERIAL_CARD_MIN_WIDTH + MATERIAL_GRID_GAP))))
  const cardWidth = (availableWidth - (columns - 1) * MATERIAL_GRID_GAP) / columns
  return {
    columns,
    rowStride: cardWidth / MATERIAL_CARD_ASPECT_RATIO + MATERIAL_CARD_TEXT_HEIGHT + MATERIAL_GRID_GAP,
  }
}

interface Props {
  projectId?: string | null
  type?: MaterialType
  allowAllTypes?: boolean
  assetCategory?: FrameosAssetCategory
  title?: string
  maxSelected?: number
  selectedIds?: string[]
  multiple?: boolean
  confirmLabel?: string
  /** A domain-scoped upload route may grant the current editor upload access. */
  canvasId?: string
  uploadEndpoint?: string
  onSelect?: (material: FrameosMaterialItem) => void
  onConfirm?: (materials: FrameosMaterialItem[]) => void
  onClose: () => void
}

const TYPE_FILTERS: Array<{ value: MaterialType | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' },
  { value: 'model3d', label: '3D' },
]

const SOURCE_SCOPES = [
  { value: 'workflow' as const, label: '工作流素材', hint: '作品制作产出', icon: 'settingsHexMinor' as const },
  { value: 'toolbox' as const, label: '工具箱素材', hint: '工具箱生成产出', icon: 'folderOpen' as const },
  { value: 'canvas' as const, label: '画布素材', hint: '创作与画布产出', icon: 'monitor' as const },
  { value: 'upload' as const, label: '上传素材', hint: '本地上传内容', icon: 'upload' as const },
]

const SCOPE_HINTS: Record<MaterialPickerScope, string> = {
  all: '本人个人素材与全部可访问的项目共享、旧账号素材',
  personal: '仅自己上传的个人素材，可编辑并共享到项目',
  project: '仅显示当前作品的项目共享素材',
  workflow: '当前项目的分镜与作品制作产出',
  toolbox: '当前项目的工具箱生成素材',
  canvas: '当前项目的创作与画布编辑产出',
  upload: '当前项目的本地上传素材',
  trash: '已删除素材，可恢复后继续使用',
}

function formatDate(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '-'
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function MaterialPickerDialog({
  canvasId,
  projectId: rawProjectId,
  type = 'image',
  allowAllTypes = false,
  assetCategory,
  title = '从资产库选择',
  maxSelected = 9,
  selectedIds = [],
  multiple = false,
  confirmLabel = '确定并关闭',
  uploadEndpoint,
  onSelect,
  onConfirm,
  onClose,
}: Props) {
  const trimmedProjectId = rawProjectId?.trim() || ''
  const projectId = trimmedProjectId && !['personal', 'global', 'global-asset-hub'].includes(trimmedProjectId)
    ? trimmedProjectId
    : null
  const { data: session } = useSession()
  const canManageMaterials = hasAccountPermissions({ role: session?.user?.role, permissions: session?.user?.permissions }, ['assetWrite'])
  const forCanvas = canvasId || uploadEndpoint?.match(/\/canvas\/([^/]+)\/materials$/)?.[1]
  const canUpload = Boolean(uploadEndpoint) || canManageMaterials
  const currentUserName = session?.user?.name?.trim() || ''
  const inputRef = useRef<HTMLInputElement>(null)
  const requestIdRef = useRef(0)
  const requestAbortRef = useRef<AbortController | null>(null)
  const initialSyncRef = useRef(false)
  const [materials, setMaterials] = useState<FrameosMaterialItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const nextCursorRef = useRef<string | null>(null)
  nextCursorRef.current = nextCursor
  const [total, setTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [columnCount, setColumnCount] = useState(1)
  const [rowStride, setRowStride] = useState(252)
  const [projectOptions, setProjectOptions] = useState<FrameosMaterialProjectOption[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState(projectId?.trim() || '')
  const [browseAllProjects, setBrowseAllProjects] = useState(true)
  const [currentWorkId, setCurrentWorkId] = useState<string | null>(null)
  const [workResolved, setWorkResolved] = useState(!projectId)
  const [workError, setWorkError] = useState<string | null>(null)
  const [workResolutionAttempt, setWorkResolutionAttempt] = useState(0)
  const [trashCapability, setTrashCapability] = useState<FrameosMaterialLibraryCapabilities['trash']>({
    supported: false,
    count: 0,
    reason: '正在确认回收站能力…',
  })
  const [activeScope, setActiveScope] = useState<MaterialPickerScope>('all')
  const [activeType, setActiveType] = useState<MaterialType | 'all'>(allowAllTypes ? 'all' : type)
  const [query, setQuery] = useState('')
  const [createdByMe, setCreatedByMe] = useState(false)
  const [creator, setCreator] = useState('')
  const [creatorOptions, setCreatorOptions] = useState<FrameosMaterialCreatorOption[]>([])
  const [createdFrom, setCreatedFrom] = useState('')
  const [createdTo, setCreatedTo] = useState('')
  const [sort, setSort] = useState<MaterialPickerSort>('newest')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadName, setUploadName] = useState('')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  // Re-picking a file refreshes only the auto-filled name.
  const autoUploadNameRef = useRef('')
  const [showUpload, setShowUpload] = useState(false)
  const [pendingSelected, setPendingSelected] = useState<FrameosMaterialItem[]>([])
  const [filtersExpanded, setFiltersExpanded] = useState(false)
  const [categoryFilter, setCategoryFilter] = useState<FrameosAssetCategory | 'voice' | 'all'>(assetCategory || 'all')

  const selectedIdSet = useMemo(
    () => new Set(!multiple && !onSelect && pendingSelected.length > 0
      ? pendingSelected.map((material) => material.id)
      : [...selectedIds, ...pendingSelected.map((material) => material.id)]),
    [multiple, onSelect, pendingSelected, selectedIds],
  )
  const pinnedIdsQuery = new URLSearchParams(selectedIds.slice(0, 100).map((id) => ['pinnedId', id])).toString()
  const selectedCount = selectedIdSet.size
  const visibleMaterials = materials
  const visibleVoiceStats = useMemo(() => characterVoiceBindingStats(materials), [materials])
  const loadedCount = total === null ? materials.length : Math.min(materials.length, total)
  const browsingTrash = activeScope === 'trash'
  const hasFilters = activeScope !== 'all'
    || activeType !== (allowAllTypes ? 'all' : type)
    || Boolean(query.trim() || createdByMe || creator || createdFrom || createdTo)
    || sort !== 'newest'
    || categoryFilter !== (assetCategory || 'all')

  useEffect(() => {
    let active = true
    if (!projectId) {
      setCurrentWorkId(null)
      setWorkError(null)
      setWorkResolved(true)
      return () => { active = false }
    }
    setCurrentWorkId(null)
    setWorkError(null)
    setWorkResolved(false)
    void apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载作品归属失败'))
      const payload = await response.json() as {
        id?: string
        workId?: string | null
        projectId?: string | null
        project?: { id?: string; workId?: string | null; projectId?: string | null }
        work?: { id?: string; workId?: string | null; projectId?: string | null }
      }
      if (!active) return
      const project = payload.work || payload.project || payload
      const workId = project.workId || project.projectId
      if (!workId) throw new Error('当前作品缺少所属项目，请刷新后重试。')
      setCurrentWorkId(workId)
    }).catch((projectError) => {
      if (active) {
        setMaterials([])
        setWorkError(projectError instanceof Error ? projectError.message : '加载作品归属失败')
      }
    }).finally(() => { if (active) setWorkResolved(true) })
    return () => { active = false }
  }, [projectId, workResolutionAttempt])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    // Keep the controls independent of any particular material page. This also
    // avoids interpreting a page envelope for metadata the shared helper omits.
    const metaParams = new URLSearchParams({available:'1',limit:'1',pageVersion:'1',deduplicate:'1'})
    if(forCanvas && projectId){metaParams.set('projectId',projectId);metaParams.set('forCanvas',forCanvas)}
    void apiFetch(`/api/frameos/materials?${metaParams}`, { cache: 'no-store', signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载素材筛选项失败'))
      const metadata = await response.json() as {
        projects?: FrameosMaterialProjectOption[]
        creators?: FrameosMaterialCreatorOption[]
        capabilities?: Partial<FrameosMaterialLibraryCapabilities>
      }
      if (!active) return
      setProjectOptions(normalizeMaterialProjectOptions(Array.isArray(metadata.projects) ? metadata.projects : [], projectId))
      if (Array.isArray(metadata.creators)) {
        setCreatorOptions(metadata.creators.filter((item) => item?.id?.trim() && item?.name?.trim()).map((item) => ({ id: item.id.trim(), name: item.name.trim() })))
      }
      if (metadata.capabilities?.trash) setTrashCapability(metadata.capabilities.trash)
    }).catch(() => {
      // The material request reports actionable failures. Keep the preexisting
      // project/creator fallbacks if this auxiliary controls request fails.
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [projectId])

  useEffect(() => { setCategoryFilter(assetCategory || 'all') }, [assetCategory])

  const chooseMaterial = (material: FrameosMaterialItem) => {
    if (!multiple) {
      if (onSelect) onSelect(material)
      else if (onConfirm) setPendingSelected([material])
      return
    }
    setPendingSelected((current) => {
      if (current.some((item) => item.id === material.id)) return current.filter((item) => item.id !== material.id)
      if (selectedIds.includes(material.id) || selectedIds.length + current.length >= maxSelected) return current
      return [...current, material]
    })
  }

  const load = useCallback(async (sync = false, cursor: string | null = null) => {
    const paging = Boolean(cursor)
    if (!paging && requestAbortRef.current) requestAbortRef.current.abort()
    if (paging && requestAbortRef.current) return
    if (paging && (!nextCursorRef.current || cursor !== nextCursorRef.current)) return
    const requestId = paging ? requestIdRef.current : ++requestIdRef.current
    const controller = new AbortController()
    requestAbortRef.current = controller
    if (paging) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    setPageError(null)
    try {
      const params = buildMaterialPickerQuery({
        projectId: (browseAllProjects && activeScope === 'all') || activeScope === 'personal' ? undefined : selectedProjectId || projectId || undefined,
        workId: activeScope === 'all' && projectId && !browseAllProjects ? currentWorkId || undefined : undefined,
        scope: activeScope,
        type: activeType,
        query,
        creator: createdByMe ? currentUserName : creator,
        creatorExact: true,
        projectOnly: activeScope === 'project',
        createdFrom,
        createdTo,
        sync,
      })
      if(forCanvas && projectId){
        params.set('projectId',projectId);params.set('forCanvas',forCanvas)
        if(activeScope==='project') params.set('onlyWork',selectedProjectId||projectId)
      }
      params.set('limit', String(MATERIAL_PAGE_SIZE))
      params.set('pageVersion', '1')
      params.set('sort', sort)
      params.set('category', categoryFilter)
      if (activeScope !== 'trash') {
        params.set('deduplicate', '1')
        new URLSearchParams(pinnedIdsQuery).forEach((id, key) => params.append(key, id))
      }
      if (cursor) {
        params.set('cursor', cursor)
        params.delete('sync')
      }
      const page = await fetchFrameosMaterialPage(params, controller.signal)
      if (requestId !== requestIdRef.current || controller.signal.aborted) return
      setMaterials((current) => {
        if (!paging) return page.materials
        const unique = new Map(current.map((item) => [item.id, item]))
        for (const item of page.materials) unique.set(item.id, item)
        return [...unique.values()]
      })
      setNextCursor(page.nextCursor)
      setTotal(page.total)
    } catch (loadError) {
      if (requestId !== requestIdRef.current || controller.signal.aborted) return
      if (!paging) setMaterials([])
      const message = loadError instanceof Error ? loadError.message : '加载素材失败'
      if (paging) setPageError(message)
      else setError(message)
    } finally {
      if (requestId === requestIdRef.current && requestAbortRef.current === controller) {
        requestAbortRef.current = null
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [activeScope, activeType, browseAllProjects, categoryFilter, createdByMe, createdFrom, createdTo, creator, currentUserName, currentWorkId, pinnedIdsQuery, projectId, query, selectedProjectId, sort])
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    setActiveType(allowAllTypes ? 'all' : type)
  }, [allowAllTypes, type])

  useEffect(() => {
    if (shouldResetMaterialProjectScope(activeScope, selectedProjectId)) setActiveScope('all')
  }, [activeScope, selectedProjectId])

  useEffect(() => {
    setSelectedProjectId(projectId?.trim() || '')
    setActiveScope('all')
    setBrowseAllProjects(true)
  }, [projectId])

  const gridElementRef = useRef<HTMLDivElement | null>(null)
  const {
    scrollerRef,
    onScroll: onWindowScroll,
    resetWindow,
    totalHeight,
    window: materialWindow,
  } = useWindowedList(visibleMaterials, rowStride / columnCount)
  const windowStart = Math.floor(materialWindow.start / columnCount) * columnCount
  const windowEnd = Math.min(visibleMaterials.length, Math.ceil(materialWindow.end / columnCount) * columnCount)
  const windowedMaterials = visibleMaterials.slice(windowStart, windowEnd)

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const measure = () => {
      const { columns, rowStride: nextRowStride } = estimateMaterialGrid(scroller.clientWidth)
      setColumnCount(columns)
      setRowStride(nextRowStride)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    measure()
    return () => observer.disconnect()
  }, [scrollerRef])

  useEffect(() => {
    const grid = gridElementRef.current
    if (!grid) return
    const cards = grid.children
    const firstRowCount = Math.min(columnCount, cards.length)
    if (firstRowCount === 0) return
    const firstRow = Array.from(cards).slice(0, firstRowCount)
    const top = firstRow[0].getBoundingClientRect().top
    if (firstRow.every((card) => Math.abs(card.getBoundingClientRect().top - top) < 1)) {
      setRowStride(Math.max(...firstRow.map((card) => card.getBoundingClientRect().height)) + MATERIAL_GRID_GAP)
    }
  }, [columnCount, windowEnd, windowStart])

  useEffect(() => {
    resetWindow()
  }, [activeScope, activeType, browseAllProjects, categoryFilter, createdByMe, createdFrom, createdTo, creator, currentWorkId, projectId, query, selectedProjectId, sort, resetWindow])

  const handleResultsScroll = (event: UIEvent<HTMLDivElement>) => {
    onWindowScroll(event)
    if (event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < rowStride * 2 && nextCursor && !loading && !loadingMore) {
      void load(false, nextCursor)
    }
  }

  useEffect(() => {
    if (!loading && !loadingMore && !pageError && nextCursor && totalHeight <= (scrollerRef.current?.clientHeight || 600) + MATERIAL_GRID_GAP) void loadRef.current(false, nextCursor)
  }, [loading, loadingMore, nextCursor, pageError, totalHeight, scrollerRef])

  useEffect(() => {
    initialSyncRef.current = false
  }, [projectId])

  const cancelMaterialReads = useCallback(() => {
    requestIdRef.current++
    requestAbortRef.current?.abort()
    requestAbortRef.current = null
    setLoading(false)
    setLoadingMore(false)
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setError(null)
      if (!workResolved || workError || (projectId && !currentWorkId && !browseAllProjects && activeScope === 'all')) return
      const shouldSync = !initialSyncRef.current
      initialSyncRef.current = true
      void loadRef.current(shouldSync)
    }, query.trim() ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      cancelMaterialReads()
    }
  }, [cancelMaterialReads, load, query, workResolved, workError, projectId, currentWorkId, browseAllProjects, activeScope])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !uploading) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, uploading])

  const clearFilters = () => {
    setActiveScope('all')
    setSelectedProjectId(projectId?.trim() || '')
    setBrowseAllProjects(true)
    setActiveType(allowAllTypes ? 'all' : type)
    setQuery('')
    setCreatedByMe(false)
    setCreator('')
    setCreatedFrom('')
    setCreatedTo('')
    setSort('newest')
    setCategoryFilter(assetCategory || 'all')
  }

  const restoreMaterial = async (material: FrameosMaterialItem) => {
    if (!canManageMaterials || !browsingTrash) return
    setError(null)
    try {
      const response = await apiFetch(`/api/frameos/materials/${material.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restore: true }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '恢复素材失败'))
      setMaterials((current) => current.filter((item) => item.id !== material.id))
      setTotal((current) => Math.max(0, (current ?? materials.length) - 1))
      setTrashCapability((current) => ({ ...current, count: Math.max(0, current.count - 1) }))
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : '恢复素材失败')
      void load(false)
    }
  }

  const upload = async () => {
    if (!canUpload) {
      setError('当前角色可以选择已有素材，但没有本地上传权限。')
      return
    }
    if (!uploadFile || !uploadName.trim()) {
      setError('请选择本地文件并填写素材名称。')
      return
    }
    setUploading(true)
    setError(null)
    try {
      const form = new FormData()
      form.set('file', uploadFile)
      form.set('title', uploadName.trim())
      form.set('projectId', 'personal')
      if (categoryFilter !== 'all') form.set('assetCategory', categoryFilter === 'voice' ? 'character' : categoryFilter)
      const response = await apiFetch(uploadEndpoint || '/api/frameos/materials', { method: 'POST', body: form })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '上传素材失败'))
      const payload = await response.json() as { material?: FrameosMaterialItem }
      if (!payload.material) throw new Error('上传成功但未返回素材。')
      setActiveScope('personal')
      setBrowseAllProjects(false)
      setMaterials((current) => [payload.material!, ...current.filter((item) => item.id !== payload.material!.id)])
      setTotal((current) => (current ?? 0) + 1)
      setUploadFile(null)
      setUploadName('')
      setShowUpload(false)
      if (!selectedIdSet.has(payload.material.id) && maxSelected > 0 && (selectedCount < maxSelected || (!multiple && Boolean(onConfirm)))) chooseMaterial(payload.material)
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : '上传素材失败')
    } finally {
      setUploading(false)
    }
  }

  const dialog = (
    <div
      className="fos-overlay material-picker-overlay fos-viewport-theme"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => { if (event.target === event.currentTarget && !uploading) onClose() }}
    >
      <div
        className="fos-dialog material-picker-dialog flex flex-col overflow-hidden"
      >
        <div className="fos-dialog-head shrink-0">
          <div>
            <div className="fos-dialog-title">{title}</div>
            <div className="mt-1 text-[12px] text-[var(--fos-text-4)]">{forCanvas ? '当前项目共享及本人素材，按所选范围显示' : <>{SCOPE_HINTS[activeScope]}{projectId ? activeScope === 'all' && browseAllProjects ? ' · 全部可访问资产' : ' · 项目共享' : ''}</>}{assetCategory ? ` · 仅${FRAMEOS_ASSET_CATEGORY_LABELS[assetCategory]}` : ''} · 已选 {selectedCount} 个</div>
          </div>
          <button type="button" className="fos-dialog-x" disabled={uploading} aria-label="关闭素材选择器" onClick={onClose}><AppIcon name="close" className="h-4 w-4" /></button>
        </div>

        <div className="flex shrink-0 items-center gap-3 border-b border-[var(--fos-border-soft)] px-5 py-3">
          <div className="relative min-w-0 flex-1">
            <AppIcon name="search" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--fos-text-4)]" />
            <input className="fos-input" style={{ paddingLeft: 36 }} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索素材名称…" />
          </div>
          <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => void load(true)} disabled={loading}><AppIcon name="refresh" className="h-3.5 w-3.5" />刷新</button>
          <button type="button" className="fos-btn fos-btn-primary fos-btn-sm" disabled={!canUpload || browsingTrash} title={browsingTrash ? '请先退出已删除范围' : canUpload ? '本地命名上传' : '当前角色没有资产编辑权限'} onClick={() => setShowUpload((value) => !value)}><AppIcon name="plus" className="h-3.5 w-3.5" />本地上传</button>
        </div>

        <div className="material-picker-mobile-scope">
          <select className="fos-input" aria-label="素材范围" value={activeScope === 'project' ? `project:${selectedProjectId}` : activeScope} onChange={(event) => {
            const value = event.target.value
            if (value.startsWith('project:')) {
              setSelectedProjectId(value.slice(8))
              setActiveScope('project')
              setBrowseAllProjects(false)
            } else {
              setActiveScope(value as MaterialPickerScope)
              setBrowseAllProjects(value === 'all')
              if (value === 'trash') setShowUpload(false)
            }
          }}>
            {projectId && !projectOptions.some((item) => item.id === projectId) ? <option value={`project:${projectId}`}>当前作品</option> : null}
            <optgroup label="作品">{projectOptions.map((item) => <option key={item.id} value={`project:${item.id}`}>{item.name}{item.id === projectId ? '（当前作品）' : ''}</option>)}</optgroup>
            <option value="personal">个人素材</option>
            <option value="all">全部可访问资产</option>
            {SOURCE_SCOPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            <option value="trash" disabled={!trashCapability.supported}>已删除</option>
          </select>
          <button type="button" aria-expanded={filtersExpanded} className="fos-btn fos-btn-ghost fos-btn-sm" onClick={() => setFiltersExpanded((value) => !value)}>{filtersExpanded ? '收起筛选' : '筛选'}</button>
        </div>
        <div className="material-picker-layout grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[220px_minmax(0,1fr)] md:grid-rows-1">
          <aside className="material-picker-sidebar max-h-[190px] overflow-y-auto border-b border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3 md:max-h-none md:border-b-0 md:border-r">
            <div className="mb-1 px-2 text-[11px] font-bold uppercase tracking-[.08em] text-[var(--fos-text-4)]">素材范围</div>
            <nav className="grid grid-cols-2 gap-1 md:block" aria-label="素材分类">
              {([
                { value: 'personal' as const, label: '个人素材', hint: '仅自己', icon: 'user' as const },
                { value: 'all' as const, label: '全部可访问资产', hint: '个人与共享', icon: 'folderOpen' as const },
                { value: 'project' as const, label: '项目素材', hint: '成员共享', icon: 'folder' as const },
              ]).map((item) => (
                <button key={item.value} type="button" className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors md:mb-1 ${activeScope === item.value ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'text-[var(--fos-text-2)] hover:bg-[var(--fos-fill-soft)]'}`} onClick={() => {
                  if (item.value === 'project' && projectId) setSelectedProjectId(projectId)
                  setActiveScope(item.value)
                  setBrowseAllProjects(item.value === 'all')
                }}>
                  <AppIcon name={item.icon} className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{item.label}</span><small className="hidden text-[9px] text-[var(--fos-text-4)] md:block">{item.hint}</small>
                </button>
              ))}
              <div className="col-span-2 mb-1 mt-4 px-2 text-[11px] font-bold uppercase tracking-[.08em] text-[var(--fos-text-4)]">作品</div>
              {projectOptions.length > 0 ? projectOptions.map((project) => {
                const active = activeScope === 'project' && selectedProjectId === project.id
                const current = project.id === projectId
                return (
                  <button key={project.id} type="button" className={`col-span-2 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors md:mb-1 ${active ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'text-[var(--fos-text-2)] hover:bg-[var(--fos-fill-soft)]'}`} onClick={() => { setSelectedProjectId(project.id); setActiveScope('project'); setBrowseAllProjects(false) }}>
                    <AppIcon name="folder" className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1"><b className="block truncate text-[12px]">{project.name}</b><small className="block truncate text-[9px] font-normal text-[var(--fos-text-4)]">{current ? '当前作品' : '可访问作品'}</small></span>
                  </button>
                )
              }) : (
                <button type="button" disabled className="col-span-2 flex w-full cursor-not-allowed items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--fos-text-4)] opacity-55 md:mb-1">
                  <AppIcon name="folder" className="h-4 w-4 shrink-0" /><span className="text-[12px]">暂无可访问作品</span>
                </button>
              )}
              <button type="button" disabled={!trashCapability.supported} aria-disabled={!trashCapability.supported} title={trashCapability.reason || '已删除素材'} data-testid="material-trash-scope" className={`col-span-2 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 md:mb-1 ${browsingTrash ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'text-[var(--fos-text-2)] hover:bg-[var(--fos-fill-soft)]'}`} onClick={() => { setActiveScope('trash'); setShowUpload(false) }}>
                <AppIcon name="trash" className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1"><b className="block truncate text-[12px]">已删除</b><small className="block truncate text-[9px] font-normal">{trashCapability.supported ? `${trashCapability.count} 个素材` : '正在确认回收站能力'}</small></span>
              </button>
              <div className="col-span-2 mb-1 mt-4 px-2 text-[11px] font-bold uppercase tracking-[.08em] text-[var(--fos-text-4)]">素材来源</div>
              {SOURCE_SCOPES.map((item) => (
                <button key={item.value} type="button" className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors md:mb-1 ${activeScope === item.value ? 'bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'text-[var(--fos-text-2)] hover:bg-[var(--fos-fill-soft)]'}`} onClick={() => setActiveScope(item.value)}>
                  <AppIcon name={item.icon} className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{item.label}</span><small className="hidden text-[9px] text-[var(--fos-text-4)] md:block">{item.hint}</small>
                </button>
              ))}
            </nav>
          </aside>

          <main data-filters-expanded={filtersExpanded} className="material-picker-main flex min-h-0 min-w-0 flex-col overflow-hidden">
            <div className="material-picker-type-filters flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--fos-border-soft)] px-4 py-2.5">
              <div className="flex items-center gap-1.5" aria-label="素材类型">
                {(allowAllTypes ? TYPE_FILTERS : TYPE_FILTERS.filter((item) => item.value === type)).map((item) => (
                  <button key={item.value} type="button" className={`rounded-md border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${activeType === item.value ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] text-[var(--fos-text-3)]'}`} onClick={() => { setActiveType(item.value); if (categoryFilter === 'voice' && item.value !== 'audio') setCategoryFilter('all') }}>{item.label}</button>
                ))}
              </div>
              <select aria-label="资产分类" className="fos-input" style={{ width: 128 }} value={categoryFilter} disabled={Boolean(assetCategory)} onChange={(event) => {
                const category = event.target.value as FrameosAssetCategory | 'voice' | 'all'
                setCategoryFilter(category)
                if (category === 'voice') setActiveType('audio')
                else if (allowAllTypes && categoryFilter === 'voice') setActiveType('all')
              }}>
                <option value="all">全部分类</option>
                {FRAMEOS_ASSET_CATEGORIES.map((category) => <option key={category} value={category}>{FRAMEOS_ASSET_CATEGORY_LABELS[category]}</option>)}
                {allowAllTypes || type === 'audio' ? <option value="voice">音色</option> : null}
              </select>
              <span className="mx-1 h-5 w-px bg-[var(--fos-border-soft)]" />
              <button type="button" disabled={!currentUserName} title={currentUserName ? `仅显示由 ${currentUserName} 创建的素材` : '当前账号未设置显示名称'} className={`fos-btn fos-btn-sm ${createdByMe ? 'fos-btn-soft' : 'fos-btn-ghost'}`} onClick={() => { setCreatedByMe((value) => !value); setCreator('') }}><AppIcon name="user" className="h-3.5 w-3.5" />由我创建</button>
              <select className="fos-input" style={{ width: 142 }} aria-label="创建人" value={creator} disabled={createdByMe} onChange={(event) => setCreator(event.target.value)}>
                <option value="">全部创建人</option>
                {creatorOptions.map((option) => <option key={option.id} value={option.name}>{option.name}</option>)}
              </select>
              <select className="fos-input ml-auto" style={{ width: 128 }} aria-label="创建时间排序" value={sort} onChange={(event) => setSort(event.target.value as MaterialPickerSort)}><option value="newest">创建时间 ↓</option><option value="oldest">创建时间 ↑</option></select>
            </div>

            <div className="material-picker-date-filters flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--fos-border-soft)] px-4 py-2.5">
              <span className="text-[11px] font-semibold text-[var(--fos-text-4)]">创建日期</span>
              <input type="date" className="fos-input" style={{ width: 145 }} aria-label="开始日期" max={createdTo || undefined} value={createdFrom} onChange={(event) => setCreatedFrom(event.target.value)} />
              <span className="text-[11px] text-[var(--fos-text-4)]">至</span>
              <input type="date" className="fos-input" style={{ width: 145 }} aria-label="结束日期" min={createdFrom || undefined} value={createdTo} onChange={(event) => setCreatedTo(event.target.value)} />
              {hasFilters ? <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" onClick={clearFilters}>清除筛选</button> : null}
              <span className="ml-auto text-[11px] text-[var(--fos-text-4)]">{loading && materials.length === 0 ? '读取中…' : `已加载 ${loadedCount}${total === null ? '' : `/${total}`} 个`}{loadingMore ? ' · 加载更多…' : ''}{!loading && visibleVoiceStats.total > 0 ? <span className="ml-2">角色音色 {visibleVoiceStats.bound}/{visibleVoiceStats.total}</span> : null}</span>
            </div>

            {showUpload && canUpload ? (
              <div className="grid shrink-0 gap-3 border-b border-[var(--fos-border-soft)] bg-[var(--fos-bg-3)] px-4 py-3 md:grid-cols-[1fr_1.3fr_auto]">
                <input className="fos-input" value={uploadName} onChange={(event) => setUploadName(event.target.value)} placeholder="素材名称（必填）" />
                <button type="button" className="fos-btn fos-btn-ghost justify-start" onClick={() => inputRef.current?.click()}><AppIcon name="folderOpen" className="h-4 w-4" /><span className="min-w-0 truncate">{uploadFile?.name || '选择本地文件'}</span></button>
                <input ref={inputRef} type="file" accept={activeType === 'all' ? 'image/*,video/*,audio/*,.glb,model/gltf-binary' : activeType === 'image' ? 'image/*' : activeType === 'video' ? 'video/*' : activeType === 'audio' ? 'audio/*' : '.glb,model/gltf-binary'} title="3D 模型仅支持自包含 GLB 2.0" className="hidden" onChange={(event) => {
                  const file = event.target.files?.[0] || null
                  setUploadFile(file)
                  if (!file) return
                  const baseName = file.name.replace(/\.[^.]+$/, '').trim()
                  if (!baseName) return
                  if (uploadName.trim() === '' || uploadName === autoUploadNameRef.current) {
                    setUploadName(baseName)
                    autoUploadNameRef.current = baseName
                  }
                }} />
                <button type="button" className="fos-btn fos-btn-primary" disabled={uploading} onClick={() => void upload()}>{uploading ? '上传中…' : '上传并选用'}</button>
              </div>
            ) : null}

              {pageError ? <div className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--fos-danger)_28%,transparent)] bg-[var(--fos-danger-soft)] px-3 py-2 text-[12px] text-[var(--fos-danger-text)]"><span>{pageError}</span><button type="button" className="fos-btn fos-btn-ghost fos-btn-sm shrink-0" onClick={() => { if (nextCursor) void load(false, nextCursor) }}>重试</button></div> : null}
              {error || workError ? <div className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--fos-danger)_28%,transparent)] bg-[var(--fos-danger-soft)] px-3 py-2 text-[12px] text-[var(--fos-danger-text)]"><span>{workError || error}</span>{workError ? <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm shrink-0" onClick={() => setWorkResolutionAttempt((value) => value + 1)}>重新加载项目归属</button> : null}</div> : null}
            <div ref={scrollerRef} onScroll={handleResultsScroll} className="material-picker-results min-h-0 flex-1 overflow-y-auto p-4">
              {loading ? <div className="py-16 text-center text-[13px] text-[var(--fos-text-4)]">正在加载素材…</div> : null}
              {!loading && visibleMaterials.length === 0 ? <div className="py-16 text-center text-[13px] text-[var(--fos-text-4)]">{browsingTrash ? '回收站为空。' : hasFilters ? '当前筛选条件下没有素材。' : canUpload ? '暂无可用素材，可点击“本地上传”。' : '暂无可用素材；请联系资产师上传后再选择。'}</div> : null}
              <div ref={gridElementRef} className="relative" style={{ height: totalHeight }}>
                {windowedMaterials.map((material, windowIndex) => {
                  const index = windowStart + windowIndex
                  const selected = selectedIdSet.has(material.id)
                  const disabled = maxSelected <= 0 || (!selected && selectedCount >= maxSelected && (multiple || Boolean(onSelect)))
                  const src = toCanvasDisplayImageUrl(material.url, 480)
                  const characterVoice = characterVoiceBindingState(material)
                  return (
                    <article key={material.id} className="material-picker-card absolute overflow-hidden rounded-[10px] border transition-colors" style={{ position: 'absolute', top: Math.floor(index / columnCount) * rowStride, left: `calc(${(index % columnCount) * (100 / columnCount)}% + ${(index % columnCount) * MATERIAL_GRID_GAP / columnCount}px)`, width: `calc(${100 / columnCount}% - ${(columnCount - 1) * MATERIAL_GRID_GAP / columnCount}px)`, borderColor: selected ? 'var(--fos-primary)' : 'var(--fos-border-mid)', boxShadow: selected ? '0 0 0 1px var(--fos-primary-border)' : undefined, background: 'var(--fos-bg-2)' }}>
                      <button type="button" disabled={browsingTrash || uploading || disabled || material.status !== 'ready' || !material.url || (!multiple && selected && Boolean(onSelect))} title={material.status !== 'ready' || !material.url ? '素材尚未就绪，暂不可引用' : undefined} onClick={() => chooseMaterial(material)} className="block w-full text-left disabled:opacity-55">
                        <div className="material-picker-card-media relative aspect-[4/3] overflow-hidden bg-[var(--fos-bg-4)]">
                          {src && material.type === 'image' ? <MediaImage src={src} alt={material.title || '素材'} fill sizes="220px" style={{ objectFit: 'cover' }} /> : <AppIcon name={material.type === 'video' ? 'video' : material.type === 'audio' ? 'audioWave' : material.type === 'model3d' ? 'cube' : 'image'} className="absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-1/2 text-[var(--fos-text-5)]" />}
                          <span className="material-picker-type-label absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[9px] font-bold text-[#ffffff]">{material.type === 'image' ? '图片' : material.type === 'video' ? '视频' : material.type === 'audio' ? '音频' : '3D'}</span>
                          {characterVoice ? <span className="material-picker-voice-badge" title={characterVoice === 'bound' ? `已绑定角色音色${material.voice?.title ? `：${material.voice.title}` : ''}；视频全能参考且开启声音时会自动带入` : '该角色未绑定音色；视频全能参考时不会带入音频'}><span className={`nori-voice-badge ${characterVoice === 'bound' ? 'nori-voice-badge-bound' : 'nori-voice-badge-missing'}`}><AppIcon name={characterVoice === 'bound' ? 'audioWave' : 'infoCircle'} className="h-3 w-3" />{characterVoice === 'bound' ? '有音色' : '缺音色'}</span></span> : null}
                          {selected ? <span className="absolute right-2 top-2 rounded-md bg-[var(--fos-brand-solid)] px-2 py-1 text-[10px] font-bold text-on-brand">{multiple ? '已选择' : '已添加'}</span> : null}
                        </div>
                        <div className="truncate px-2.5 pt-2 text-[12px] font-bold text-[var(--fos-text-1)]" title={material.title || ''}>{material.title || '未命名素材'}</div>
                        <div className="flex items-center justify-between gap-2 px-2.5 pt-1 text-[10px] text-[var(--fos-text-4)]"><span className="min-w-0 truncate">{material.projectName}</span>{isInheritedMaterial(material) ? <span className="nori-origin-inherited shrink-0 rounded px-1.5 py-0.5" title={materialSourceLabel(material)}>继承</span> : <span className="shrink-0 rounded bg-[var(--fos-fill-mid)] px-1.5 py-0.5">{MATERIAL_SOURCE_LABELS[material.source]}</span>}</div>
                        <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1.5 text-[9px] text-[var(--fos-text-4)]"><span className="min-w-0 truncate">{material.ownerName || '未记录创建者'}</span><span className="shrink-0">{formatDate(material.createdAt)}</span></div>
                      </button>
                      {browsingTrash ? (
                        <button type="button" disabled={!canManageMaterials || material.canEdit === false} aria-label={`恢复 ${material.title || '素材'}`} title={canManageMaterials ? '恢复素材' : '恢复需要资产编辑权限'} className="absolute left-2 top-2 flex items-center gap-1 rounded-md border border-[var(--fos-border-mid)] bg-[rgb(var(--nori-bg-2)/0.94)] px-2 py-1.5 text-[10px] font-semibold text-[var(--fos-text-1)] hover:bg-[var(--fos-bg-3)] disabled:cursor-not-allowed disabled:opacity-40" onClick={() => void restoreMaterial(material)}><AppIcon name="refresh" className="h-3.5 w-3.5" />恢复</button>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            </div>
          </main>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--fos-border-soft)] px-5 py-3">
          <span className="text-[11px] text-[var(--fos-text-4)]">已选 {selectedCount}/{maxSelected}{multiple ? '，确认后会一次加入。' : '，已添加的素材会保留。'}</span>
          <div className="flex items-center gap-2"><button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" disabled={uploading} onClick={onClose}>{multiple ? '取消' : '关闭'}</button><button type="button" className="fos-btn fos-btn-primary fos-btn-sm" disabled={uploading} onClick={() => {
            if (pendingSelected.length > 0 && onConfirm) onConfirm(pendingSelected)
            else onClose()
          }}>{confirmLabel}{multiple && pendingSelected.length > 0 ? ` · ${pendingSelected.length}` : ''}</button></div>
        </div>
      </div>
    </div>
  )

  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
