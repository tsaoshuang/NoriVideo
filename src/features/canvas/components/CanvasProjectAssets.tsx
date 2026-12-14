'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { useSession } from 'next-auth/react'
import Box from '@/components/ui/icons/ph/cube'
import Boxes from '@/components/ui/icons/ph/stack-simple'
import Check from '@/components/ui/icons/ph/check'
import Film from '@/components/ui/icons/ph/film-strip'
import GitBranch from '@/components/ui/icons/ph/git-branch'
import ImageIcon from '@/components/ui/icons/ph/image'
import LoaderCircle from '@/components/ui/icons/ph/circle-notch'
import Music2 from '@/components/ui/icons/ph/music-notes'
import Pencil from '@/components/ui/icons/ph/pencil-simple'
import RefreshCw from '@/components/ui/icons/ph/arrows-clockwise'
import Search from '@/components/ui/icons/ph/magnifying-glass'
import Trash2 from '@/components/ui/icons/ph/trash'
import X from '@/components/ui/icons/ph/x'
import { MediaImage } from '@/components/media/MediaImage'
import type { FrameosMaterialItem, MaterialType } from '@/components/frameos/materials/contracts'
import { hasAccountPermissions } from '@/lib/account/permissions'
import { apiFetch } from '@/lib/api-fetch'
import { notifyCanvasRevisions, type CanvasRevisionTarget } from '@/lib/canvas/revision-broadcast'
import { fetchFrameosMaterialPage, MATERIAL_PAGE_SIZE, useWindowedList } from '@/components/frameos/materials/material-page-client'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { toDisplayImageUrl } from '@/lib/media/image-url'
import {
  FRAMEOS_ASSET_CATEGORIES,
  FRAMEOS_ASSET_CATEGORY_LABELS,
  frameosAssetCategoryFromMetadata,
  type FrameosAssetCategory,
} from '@/lib/frameos/material-category'
import { characterVoiceMaterialId } from '@/lib/frameos/character-voice-reference'
import {
  inheritedMaterialSource,
  isUserManagedMaterial,
} from '@/lib/frameos/material-inherit'
import type { CanvasFlowEdge, CanvasFlowNode } from '../editor-types'
import { CanvasMenuPortal } from './CanvasMenuPortal'

export const CANVAS_MATERIAL_DRAG_TYPE = 'application/x-nori-canvas-material'
export const CANVAS_MATERIAL_COLLECTION_DRAG_TYPE = 'application/x-nori-canvas-material-collection'
export const CANVAS_WORKFLOW_DRAG_TYPE = 'application/x-nori-canvas-workflow'

export type CanvasWorkflowTemplate = {
  id: string
  projectId: string
  name: string
  nodes: CanvasFlowNode[]
  edges: CanvasFlowEdge[]
  createdAt: string
  updatedAt: string
}

export type CanvasProjectAssetMenuState = {
  kind: 'material' | 'workflow'
  id: string
  x: number
  y: number
}

const FILTERS: Array<{ value: 'all' | MaterialType; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' },
  { value: 'model3d', label: '3D' },
]

function MaterialIcon({ type }: { type: MaterialType }) {
  const Icon = type === 'video' ? Film : type === 'audio' ? Music2 : type === 'model3d' ? Box : ImageIcon
  return <Icon />
}

function isCharacterImage(material: FrameosMaterialItem) {
  return material.type === 'image' && frameosAssetCategoryFromMetadata(material.metadata) === 'character'
}

function hasCharacterVoice(material: FrameosMaterialItem) {
  return Boolean(material.voice || characterVoiceMaterialId(material.metadata))
}

function materialOriginText(material: FrameosMaterialItem) {
  const inherited = inheritedMaterialSource(material.metadata)
  if (inherited) return `继承自「${inherited.projectName}」`
  return material.source === 'production' ? '作品制作'
    : material.source === 'creative' ? '资产生成'
      : material.source === 'toolbox' ? '工具箱生成'
        : '本地上传'
}

export function CanvasProjectAssetContextMenu({
  state,
  canEditAssets,
  canEditWorkflows,
  deleteConfirmId,
  onRenameMaterial,
  onDeleteMaterial,
  onLoadWorkflow,
  onDeleteWorkflow,
}: {
  state: CanvasProjectAssetMenuState
  canEditAssets: boolean
  canEditWorkflows: boolean
  deleteConfirmId: string | null
  onRenameMaterial: () => void
  onDeleteMaterial: () => void
  onLoadWorkflow: () => void
  onDeleteWorkflow: () => void
}) {
  if (state.kind === 'material' && !canEditAssets) return null
  if (state.kind === 'workflow' && !canEditWorkflows) return null
  return (
    <CanvasMenuPortal point={state}>
      <div
        className="nori-canvas-context-menu"
        data-canvas-project-assets-menu
        role="menu"
        aria-label={state.kind === 'material' ? '本地资产操作' : '工作流操作'}
        style={{ left: state.x, top: state.y }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {state.kind === 'material' ? <>
          <button type="button" role="menuitem" onClick={onRenameMaterial}><Pencil /><span>重命名</span></button>
          <i />
          <button type="button" role="menuitem" className="is-danger" onClick={onDeleteMaterial}><Trash2 /><span>{deleteConfirmId === state.id ? '确认删除资产' : '删除资产'}</span></button>
        </> : <>
          <button type="button" role="menuitem" onClick={onLoadWorkflow}><GitBranch /><span>加载到画布中央</span></button>
          <i />
          <button type="button" role="menuitem" className="is-danger" onClick={onDeleteWorkflow}><Trash2 /><span>{deleteConfirmId === state.id ? '确认删除工作流' : '删除工作流'}</span></button>
        </>}
      </div>
    </CanvasMenuPortal>
  )
}

export const CanvasProjectAssets = memo(function CanvasProjectAssets({
  projectId, canvasId,
  onInsert,
  onInsertWorkflow,
  onClose,
  refreshKey = 0,
}: {
  canvasId: string
  projectId: string
  onInsert: (material: FrameosMaterialItem) => void
  onInsertWorkflow: (template: CanvasWorkflowTemplate) => void
  onClose: () => void
  refreshKey?: number
}) {
  const { data: session } = useSession()
  const canEditAssets = hasAccountPermissions({ role: session?.user?.role, permissions: session?.user?.permissions }, ['assetWrite'])
  const canEditWorkflows = hasAccountPermissions({ role: session?.user?.role, permissions: session?.user?.permissions }, ['canvasWrite'])
  const [materials, setMaterials] = useState<FrameosMaterialItem[]>([])
  const [templates, setTemplates] = useState<CanvasWorkflowTemplate[]>([])
  const [section, setSection] = useState<'assets' | 'workflows'>('assets')
  const [filter, setFilter] = useState<'all' | MaterialType>('all')
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'voice' | 'missingVoice' | FrameosAssetCategory>('all')
  const [projectFilter, setProjectFilter] = useState('project')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<CanvasProjectAssetMenuState | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selectedById, setSelectedById] = useState(new Map<string, FrameosMaterialItem>())
  const [total, setTotal] = useState(0)
  const [missingVoiceCount, setMissingVoiceCount] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [currentWorkId, setCurrentWorkId] = useState<string | null>(null)
  const [workError, setWorkError] = useState<string | null>(null)
  const [workResolved, setWorkResolved] = useState(false)
  const [workResolutionAttempt, setWorkResolutionAttempt] = useState(0)
  const materialRequestId = useRef(0)
  const materialAbort = useRef<AbortController | null>(null)
  const [projectOptions, setProjectOptions] = useState<Array<{ id: string; name: string }>>([])
  const materialWindow = useWindowedList(materials, 84)

  const cancelMaterialReads = useCallback(() => {
    materialRequestId.current++
    materialAbort.current?.abort()
  }, [])

  useEffect(() => {
    let active = true
    setCurrentWorkId(null)
    setWorkError(null)
    setWorkResolved(false)
    setMaterials([])
    void apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载作品归属失败'))
      const payload = await response.json() as {
        workId?: string | null
        projectId?: string | null
        project?: { workId?: string | null; projectId?: string | null }
        work?: { workId?: string | null; projectId?: string | null }
      }
      const project = payload.work || payload.project || payload
      const workId = project.workId || project.projectId
      if (!workId) throw new Error('当前作品缺少所属项目，请刷新后重试。')
      if (active) setCurrentWorkId(workId)
    }).catch((projectError) => {
      if (active) setWorkError(projectError instanceof Error ? projectError.message : '加载作品归属失败')
    }).finally(() => { if (active) setWorkResolved(true) })
    return () => { active = false }
  }, [projectId, workResolutionAttempt])

  useEffect(() => {
    let active = true
    void apiFetch(`/api/frameos/materials?projectId=${encodeURIComponent(projectId)}&forCanvas=${encodeURIComponent(canvasId)}&limit=1`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) return
      const payload = await response.json() as { projects?: Array<{ id: string; name: string }> }
      if (active) setProjectOptions(Array.isArray(payload.projects) ? payload.projects : [])
    }).catch(() => {})
    return () => { active = false }
  }, [projectId])

  const load = useCallback(async (sync = false, cursor: string | null = null) => {
    const requestId = cursor ? materialRequestId.current : ++materialRequestId.current
    if (!cursor) materialAbort.current?.abort()
    if (workError || !workResolved || (projectFilter !== 'all' && !currentWorkId)) {
      setMaterials([])
      setLoading(false)
      return
    }
    const controller = new AbortController()
    materialAbort.current = controller
    if (cursor) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    try {
      const sharedProject = projectFilter === 'project'
      const params = new URLSearchParams({
        projectId, forCanvas:canvasId,
        scope:projectFilter==='all'?'all':'project',
        ...(!sharedProject && projectFilter!=='all'?{onlyWork:projectFilter}:{}),
        limit: String(MATERIAL_PAGE_SIZE),
        pageVersion: '1',
        deduplicate: '1',
      })
      if (filter !== 'all') params.set('type', filter)
      if (categoryFilter !== 'all') params.set('category', categoryFilter)
      if (query.trim()) params.set('query', query.trim())
      if (cursor) params.set('cursor', cursor)
      if (sync) params.set('sync', '1')
      const page = await fetchFrameosMaterialPage(params, controller.signal)
      if (requestId !== materialRequestId.current || controller.signal.aborted) return
      setMaterials((current) => cursor ? [...current, ...page.materials.filter((item) => !current.some((existing) => existing.id === item.id))] : page.materials)
      setNextCursor(page.nextCursor)
      setTotal(page.total ?? page.materials.length)
      setMissingVoiceCount(page.missingVoiceCount)
    } catch (loadError) {
      if (requestId !== materialRequestId.current || controller.signal.aborted) return
      if (!cursor) setMaterials([])
      setError(loadError instanceof Error ? loadError.message : '加载作品资产失败')
    } finally {
      if (requestId === materialRequestId.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [categoryFilter, currentWorkId, filter, projectFilter, query, workError, workResolved])

  const loadTemplates = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await apiFetch(`/api/projects/${projectId}/canvas/templates`)
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载工作流失败'))
      const payload = await response.json() as { templates?: CanvasWorkflowTemplate[] }
      setTemplates(Array.isArray(payload.templates) ? payload.templates : [])
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '加载工作流失败')
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(true), query.trim() ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      cancelMaterialReads()
    }
  }, [cancelMaterialReads, load, refreshKey])
  useEffect(() => {
    setProjectFilter('project')
  }, [projectId])
  const resetWindow = materialWindow.resetWindow
  useEffect(() => {
    // Scope changes may change visibility. Ordinary search/category changes
    // are still the same asset collection and should preserve selections.
    setSelectedIds([])
    setSelectedById(new Map())
  }, [canEditAssets, currentWorkId, projectFilter, projectId, session?.user?.id, session?.user?.role])
  useEffect(() => {
    setNextCursor(null)
    resetWindow()
  }, [categoryFilter, currentWorkId, filter, projectFilter, query, resetWindow])
  useEffect(() => { if (section === 'workflows') void loadTemplates() }, [loadTemplates, refreshKey, section])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (contextMenu) {
        event.preventDefault()
        setContextMenu(null)
        setDeleteConfirmId(null)
      } else if (deleteConfirmId) {
        setDeleteConfirmId(null)
      } else if (renamingId) {
        setRenamingId(null)
      } else {
        onClose()
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [contextMenu, deleteConfirmId, onClose, renamingId])

  useEffect(() => {
    if (!contextMenu) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-canvas-project-assets-menu]')) return
      setContextMenu(null)
      setDeleteConfirmId(null)
    }
    window.addEventListener('pointerdown', dismiss, true)
    return () => window.removeEventListener('pointerdown', dismiss, true)
  }, [contextMenu])

  const openContextMenu = (event: ReactMouseEvent, kind: CanvasProjectAssetMenuState['kind'], id: string) => {
    event.preventDefault()
    event.stopPropagation()
    const menuWidth = 164
    const menuHeight = 78
    setDeleteConfirmId(null)
    setContextMenu({
      kind,
      id,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
    })
  }

  const startMaterialRename = (material: FrameosMaterialItem) => {
    if (!canEditAssets || !isUserManagedMaterial(material)) return
    setContextMenu(null)
    setDeleteConfirmId(null)
    setRenamingId(material.id)
    setRenameValue(material.title || '未命名素材')
  }

  const visible = materials
  const selectedVisibleIds = useMemo(() => visible.map((material) => material.id).filter((id) => selectedIds.includes(id)), [selectedIds, visible])
  const selectedVisibleIdSet = useMemo(() => new Set(selectedVisibleIds), [selectedVisibleIds])
  const selectedMaterials = useMemo(() => selectedIds.map((id) => selectedById.get(id)).filter((item): item is FrameosMaterialItem => Boolean(item)), [selectedById, selectedIds])
  const allVisibleSelected = visible.length > 0 && selectedVisibleIds.length === visible.length
  const renderedMaterials = section === 'assets' ? visible.slice(materialWindow.window.start, materialWindow.window.end) : []
  const toggleSelected = (material: FrameosMaterialItem) => {
    setSelectedIds((current) => current.includes(material.id)
      ? current.filter((id) => id !== material.id)
      : [...current, material.id])
    setSelectedById((current) => {
      const next = new Map(current)
      if (next.has(material.id)) next.delete(material.id)
      else next.set(material.id, material)
      return next
    })
  }
  const setAllVisibleSelected = (selected: boolean) => {
    const visibleIds = visible.map((material) => material.id)
    setSelectedIds((current) => selected
      ? Array.from(new Set([...current, ...visibleIds]))
      : current.filter((id) => !visibleIds.includes(id)))
    setSelectedById((current) => {
      const next = new Map(current)
      for (const material of visible) {
        if (selected) next.set(material.id, material)
        else next.delete(material.id)
      }
      return next
    })
  }

  const materialProjects = useMemo(() => Array.from(new Map([
    { id: projectId, name: '当前作品' },
    ...projectOptions,
    ...materials.filter(m=>!m.personal).map((material) => ({ id: material.projectId, name: material.projectName || '作品素材' })),
  ].map((project) => [project.id, project])).values()).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN')), [materials, projectId, projectOptions])

  const visibleTemplates = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return templates.filter((template) => !keyword || template.name.toLowerCase().includes(keyword))
  }, [query, templates])

  const renameTemplate = async (templateId: string) => {
    const name = renameValue.replace(/\s+/g, ' ').trim()
    if (!name) return
    const response = await apiFetch(`/api/projects/${projectId}/canvas/templates/${templateId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
    if (!response.ok) { setError(await readApiErrorMessage(response, '重命名工作流失败')); return }
    setTemplates((current) => current.map((item) => item.id === templateId ? { ...item, name } : item))
    setRenamingId(null)
  }

  const deleteTemplate = async (templateId: string) => {
    if (deleteConfirmId !== templateId) { setDeleteConfirmId(templateId); return }
    const response = await apiFetch(`/api/projects/${projectId}/canvas/templates/${templateId}`, { method: 'DELETE' })
    if (!response.ok) { setError(await readApiErrorMessage(response, '删除工作流失败')); return }
    setTemplates((current) => current.filter((item) => item.id !== templateId))
    setDeleteConfirmId(null)
    setContextMenu(null)
  }

  const renameMaterial = async (materialId: string) => {
    if (!canEditAssets) return
    const title = renameValue.replace(/\s+/g, ' ').trim()
    if (!title) return
    const currentTitle = materials.find((item) => item.id === materialId)?.title
    if (currentTitle !== undefined && currentTitle === title) { setRenamingId(null); return }
    const response = await apiFetch(`/api/frameos/materials/${materialId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) })
    if (!response.ok) { setError(await readApiErrorMessage(response, '重命名素材失败')); return }
    const renamed = await response.json().catch(() => null) as { canvasSync?: { canvases?: CanvasRevisionTarget[] } } | null
    notifyCanvasRevisions(session?.user?.id || '', renamed?.canvasSync?.canvases)
    setMaterials((current) => current.map((item) => item.id === materialId ? { ...item, title } : item))
    setSelectedById((current) => {
      const selected = current.get(materialId)
      if (!selected) return current
      return new Map(current).set(materialId, { ...selected, title })
    })
    setRenamingId(null)
  }

  const updateMaterialCategory = async (material: FrameosMaterialItem, assetCategory: FrameosAssetCategory) => {
    if (!canEditAssets || frameosAssetCategoryFromMetadata(material.metadata) === assetCategory) return
    const response = await apiFetch(`/api/frameos/materials/${material.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetCategory }),
    })
    if (!response.ok) {
      setError(await readApiErrorMessage(response, '更新资产归类失败'))
      return
    }
    const payload = await response.json() as { material?: FrameosMaterialItem; canvasSync?: { canvases?: CanvasRevisionTarget[] } }
    notifyCanvasRevisions(session?.user?.id || '', payload.canvasSync?.canvases)
    if (!payload.material) return
    setMaterials((current) => current.map((item) => item.id === material.id
      ? { ...item, ...payload.material, url: payload.material?.resultUrl || payload.material?.storageKey || item.url }
      : item))
  }

  const deleteMaterial = async (materialId: string) => {
    if (!canEditAssets) return
    if (deleteConfirmId !== materialId) { setDeleteConfirmId(materialId); return }
    const response = await apiFetch(`/api/frameos/materials/${materialId}`, { method: 'DELETE' })
    if (!response.ok) { setError(await readApiErrorMessage(response, '删除素材失败')); return }
    setMaterials((current) => current.filter((item) => item.id !== materialId))
    setSelectedIds((current) => current.filter((id) => id !== materialId))
    setSelectedById((current) => {
      if (!current.has(materialId)) return current
      const next = new Map(current)
      next.delete(materialId)
      return next
    })
    setDeleteConfirmId(null)
    setContextMenu(null)
    if (renamingId === materialId) setRenamingId(null)
  }

  const retryScope = () => {
    cancelMaterialReads()
    setMaterials([])
    setError(null)
    setWorkResolved(false)
    setWorkResolutionAttempt((current) => current + 1)
  }

  return (
    <aside className="nori-canvas-project-assets" onPointerDown={(event) => event.stopPropagation()}>
      <header><span><strong>{section === 'assets' ? '作品资产' : '工作流模板'}</strong><small>{section === 'assets' ? `${total} 项可用素材${materials.length < total ? ` · 已加载 ${materials.length}` : ''}` : `${templates.length} 个可复用工作流`}</small></span><button type="button" title="关闭" onClick={onClose}><X /></button></header>
      <div className="nori-canvas-project-assets-sections"><button type="button" className={section === 'assets' ? 'is-active' : ''} onClick={() => { setContextMenu(null); setDeleteConfirmId(null); setSection('assets'); setQuery(''); void load() }}><Boxes />作品资产</button><button type="button" className={section === 'workflows' ? 'is-active' : ''} onClick={() => { setContextMenu(null); setDeleteConfirmId(null); setSection('workflows'); setQuery('') }}><GitBranch />工作流</button></div>
      <div className="nori-canvas-project-assets-search"><Search /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={section === 'assets' ? '搜索资产…' : '搜索工作流…'} /><button type="button" title="刷新" aria-label="刷新资产列表" disabled={loading} onClick={() => void (section === 'assets' ? load(true) : loadTemplates())}><RefreshCw className={loading ? 'animate-spin' : ''} /></button></div>
      {section === 'assets' ? <div className="nori-canvas-project-assets-tabs">{FILTERS.map((item) => <button type="button" key={item.value} className={filter === item.value ? 'is-active' : ''} onClick={() => setFilter(item.value)}>{item.label}</button>)}</div> : null}
      {section === 'assets' ? <label className="nori-canvas-project-assets-project"><span>资产范围（默认当前项目）</span><select aria-label="来源作品" value={projectFilter} onChange={(event) => { setProjectFilter(event.target.value); setSelectedIds([]) }}><option value="project">当前项目共享</option>{materialProjects.map((project) => <option key={project.id} value={project.id}>{project.id === projectId ? '仅当前作品' : project.name}</option>)}<option value="all">当前项目与个人库</option></select></label> : null}
      {section === 'assets' ? <div className="nori-canvas-project-assets-tabs" aria-label="资产归类"><button type="button" className={categoryFilter === 'all' ? 'is-active' : ''} onClick={() => setCategoryFilter('all')}>全部归类</button>{FRAMEOS_ASSET_CATEGORIES.map((category) => <button type="button" key={category} className={categoryFilter === category ? 'is-active' : ''} onClick={() => setCategoryFilter(category)}>{FRAMEOS_ASSET_CATEGORY_LABELS[category]}</button>)}<button type="button" className={categoryFilter === 'voice' ? 'is-active' : ''} onClick={() => { setCategoryFilter('voice'); setFilter('all') }}>音色</button><button type="button" className={categoryFilter === 'missingVoice' ? 'is-active' : ''} onClick={() => { setCategoryFilter('missingVoice'); setFilter('all') }}>缺音色{missingVoiceCount > 0 ? ` (${missingVoiceCount})` : ''}</button></div> : null}
      {section === 'assets' ? (
        <div className="nori-canvas-project-assets-select">
          <button type="button" onClick={() => setAllVisibleSelected(!allVisibleSelected)}><Check />{allVisibleSelected ? '取消已加载' : '全选已加载'}</button>
          <span>{selectedIds.length > 0 ? `已选 ${selectedIds.length} 项（跨页保留），可批量拖入画布或生成节点` : '勾选后支持批量拖拽；“全选”仅选当前已加载项'}</span>
          {selectedMaterials.length > 0 ? <button type="button" className="nori-canvas-material-batch-handle" draggable aria-label="拖拽全部已选素材" title="按住此处，将全部已选素材拖到生成节点，无需逐项连线" onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'copy'
            event.dataTransfer.setData(CANVAS_MATERIAL_COLLECTION_DRAG_TYPE, JSON.stringify(selectedMaterials))
            event.dataTransfer.setData('text/plain', `${selectedMaterials.length} 个已选素材`)
          }}><Boxes />拖拽已选 ({selectedMaterials.length})</button> : null}
        </div>
      ) : null}
      <div className="nori-canvas-project-assets-list" ref={materialWindow.scrollerRef} onScroll={(event) => {
        materialWindow.onScroll(event)
        if (section === 'assets' && nextCursor && !loading && !loadingMore && event.currentTarget.scrollTop + event.currentTarget.clientHeight >= event.currentTarget.scrollHeight - 320) void load(false, nextCursor)
      }}>
        {loading ? <div className="nori-canvas-project-assets-state"><LoaderCircle className="animate-spin" />{section === 'assets' ? '正在整理作品资产…' : '正在加载工作流…'}</div> : null}
        {!loading && error ? <div className="nori-canvas-project-assets-state is-error"><span>{error}</span><button type="button" onClick={() => void (section === 'assets' ? load() : loadTemplates())}>重试</button></div> : null}
        {!loading && !error && workError && section === 'assets' ? <div className="nori-canvas-project-assets-state is-error"><span>{workError}</span><button type="button" onClick={retryScope}>重新加载项目归属</button></div> : null}
        {!loading && !error && !workError && section === 'assets' && visible.length === 0 ? <div className="nori-canvas-project-assets-state"><ImageIcon />暂无匹配资产</div> : null}
        {!loading && !error && !workError && section === 'assets' && renderedMaterials.length > 0 ? <div className="nori-canvas-project-assets-window" style={{ height: materialWindow.totalHeight, paddingTop: materialWindow.offsets[materialWindow.window.start] || 0 }}>
        {renderedMaterials.map((material) => {
          const src = toDisplayImageUrl(material.url)
          return (
            <article
              key={material.id}
              className={selectedIds.includes(material.id) ? 'is-selected' : undefined}
              draggable
              title="拖到画布，或双击添加到视口中央"
              onDragStartCapture={(event) => {
                event.dataTransfer.effectAllowed = 'copy'
                const selected = selectedVisibleIdSet.has(material.id)
                  ? selectedMaterials
                  : [material]
                if (selected.length > 1) event.dataTransfer.setData(CANVAS_MATERIAL_COLLECTION_DRAG_TYPE, JSON.stringify(selected))
                event.dataTransfer.setData(CANVAS_MATERIAL_DRAG_TYPE, JSON.stringify(material))
                event.dataTransfer.setData('text/plain', material.title || '作品资产')
              }}
              onDoubleClick={() => onInsert(material)}
              onContextMenu={(event) => {
                if (material.canEdit!==false && isUserManagedMaterial(material) && canEditAssets) openContextMenu(event, 'material', material.id)
              }}
            >
              <div className="nori-canvas-project-assets-thumb">
                {src && material.type === 'image' ? <MediaImage src={src} alt={material.title || '作品资产'} fill sizes="120px" draggable={false} style={{ objectFit: 'cover' }} /> : <MaterialIcon type={material.type} />}
                <span>{material.type === 'model3d' ? '3D' : material.type.toUpperCase()}</span>
                {isCharacterImage(material) ? <em className={`nori-canvas-project-assets-voice${hasCharacterVoice(material) ? ' is-bound' : ' is-missing'}`} title={hasCharacterVoice(material) ? `已绑定音色${material.voice?.title ? `：${material.voice.title}` : ''}；视频全能参考且开启声音时会自动带入` : '该角色未绑定音色；视频全能参考时不会带入音频'}>{hasCharacterVoice(material) ? '有音色' : '缺音色'}</em> : null}
              </div>
              <button
                type="button"
                className={`nori-canvas-project-assets-check${selectedIds.includes(material.id) ? ' is-selected' : ''}`}
                aria-label={selectedIds.includes(material.id) ? `取消选择 ${material.title || '未命名素材'}` : `选择 ${material.title || '未命名素材'}`}
                aria-pressed={selectedIds.includes(material.id)}
                onClick={(event) => { event.stopPropagation(); toggleSelected(material) }}
              ><Check /></button>
              <div>{canEditAssets && renamingId === material.id ? <input autoFocus value={renameValue} onChange={(event) => setRenameValue(event.target.value)} onBlur={() => void renameMaterial(material.id)} onKeyDown={(event) => { if (event.key === 'Enter') void renameMaterial(material.id); if (event.key === 'Escape') setRenamingId(null) }} onDoubleClick={(event) => event.stopPropagation()} /> : <strong>{material.title || '未命名素材'}</strong>}<small>{material.projectName} · {materialOriginText(material)}</small>{canEditAssets && material.canEdit!==false ? <select className="nori-canvas-project-assets-category" aria-label={`${material.title || '未命名素材'}资产归类`} value={frameosAssetCategoryFromMetadata(material.metadata)} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onChange={(event) => { event.stopPropagation(); void updateMaterialCategory(material, event.target.value as FrameosAssetCategory) }}>{FRAMEOS_ASSET_CATEGORIES.map((category) => <option key={category} value={category}>{FRAMEOS_ASSET_CATEGORY_LABELS[category]}</option>)}</select> : <small>{FRAMEOS_ASSET_CATEGORY_LABELS[frameosAssetCategoryFromMetadata(material.metadata)]}</small>}</div>
              {material.canEdit!==false && isUserManagedMaterial(material) && canEditAssets ? <div className="nori-canvas-workflow-actions"><button type="button" title="重命名" onClick={(event) => { event.stopPropagation(); startMaterialRename(material) }}><Pencil /></button><button type="button" className={deleteConfirmId === material.id ? 'is-confirm' : ''} title={deleteConfirmId === material.id ? '再次点击确认删除' : material.source === 'upload' ? '删除本地上传' : '删除继承资产'} onClick={(event) => { event.stopPropagation(); void deleteMaterial(material.id) }}>{deleteConfirmId === material.id ? <span>确认</span> : <Trash2 />}</button><button type="button" onClick={(event) => { event.stopPropagation(); onInsert(material) }}>添加</button></div> : <button type="button" onClick={() => onInsert(material)}>添加</button>}
            </article>
          )
        })}</div> : null}
        {section === 'assets' && loadingMore ? <div className="nori-canvas-project-assets-state"><LoaderCircle className="animate-spin" />正在加载下一页…</div> : null}
        {!loading && !error && section === 'workflows' && visibleTemplates.length === 0 ? <div className="nori-canvas-project-assets-state"><GitBranch />暂无工作流模板<br /><small>选中一个组，点击“保存工作流”创建</small></div> : null}
        {!loading && !error && section === 'workflows' ? visibleTemplates.map((template) => <article
          key={template.id}
          className="is-workflow"
          draggable
          title="拖到画布，或双击加载到视口中央"
          onDragStartCapture={(event) => { event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData(CANVAS_WORKFLOW_DRAG_TYPE, JSON.stringify(template)); event.dataTransfer.setData('text/plain', template.name) }}
          onDoubleClick={() => onInsertWorkflow(template)}
          onContextMenu={(event) => { if (canEditWorkflows) openContextMenu(event, 'workflow', template.id) }}
        >
          <div className="nori-canvas-project-assets-thumb"><GitBranch /><span>FLOW</span></div>
          <div>{renamingId === template.id ? <input autoFocus value={renameValue} onChange={(event) => setRenameValue(event.target.value)} onBlur={() => void renameTemplate(template.id)} onKeyDown={(event) => { if (event.key === 'Enter') void renameTemplate(template.id); if (event.key === 'Escape') setRenamingId(null) }} onDoubleClick={(event) => event.stopPropagation()} /> : <strong>{template.name}</strong>}<small>{template.nodes.length} 个节点 · {template.edges.length} 条连线</small></div>
          <div className="nori-canvas-workflow-actions"><button type="button" title="重命名" onClick={(event) => { event.stopPropagation(); setRenamingId(template.id); setRenameValue(template.name) }}><Pencil /></button><button type="button" className={deleteConfirmId === template.id ? 'is-confirm' : ''} title={deleteConfirmId === template.id ? '再次点击确认删除' : '删除'} onClick={(event) => { event.stopPropagation(); void deleteTemplate(template.id) }}>{deleteConfirmId === template.id ? <span>确认</span> : <Trash2 />}</button><button type="button" onClick={() => onInsertWorkflow(template)}>加载</button></div>
        </article>) : null}
      </div>
      <footer>{section === 'assets' ? '拖拽资产到画布任意位置，可重复使用且不会修改原资产。' : '拖拽工作流到任意位置；加载后生成独立副本。'}</footer>
      {contextMenu ? <CanvasProjectAssetContextMenu
        state={contextMenu}
        canEditAssets={canEditAssets}
        canEditWorkflows={canEditWorkflows}
        deleteConfirmId={deleteConfirmId}
        onRenameMaterial={() => {
          const material = materials.find((item) => item.id === contextMenu.id)
          if (material) startMaterialRename(material)
        }}
        onDeleteMaterial={() => { void deleteMaterial(contextMenu.id) }}
        onLoadWorkflow={() => {
          const template = templates.find((item) => item.id === contextMenu.id)
          if (!template) return
          setContextMenu(null)
          setDeleteConfirmId(null)
          onInsertWorkflow(template)
        }}
        onDeleteWorkflow={() => { void deleteTemplate(contextMenu.id) }}
      /> : null}
    </aside>
  )
})
