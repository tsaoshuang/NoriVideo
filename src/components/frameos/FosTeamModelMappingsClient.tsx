'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { statTileStyle } from '@/components/workspace/stat-tile-hue'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import {
  resolveEffectiveTeamEntriesForSubaccount,
  type SubaccountModelOverride,
  type TeamMappedModelType,
  type TeamModelMappingEntry,
  type TeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-contract'
import { FosShell } from './FosShell'
import { TeamManagementTabs } from './TeamManagementTabs'
import './team-model-mappings.css'

interface ManagerAvailableModel {
  modelKey: string
  name: string
  type: TeamMappedModelType
}

interface SubaccountItem {
  id: string
  username: string
  role: string
  roleLabel: string | null
  status: string
}

interface MappingApiPayload {
  mapping: TeamSubaccountModelMapping
  modelViewMode: 'internal' | 'customer'
  availableModels: Record<TeamMappedModelType, ManagerAvailableModel[]>
  subaccounts: SubaccountItem[]
}

interface SavedSnapshot {
  enabled: boolean
  entries: TeamModelMappingEntry[]
  subaccountOverrides: Record<string, Record<string, SubaccountModelOverride>>
}

type WorkspaceTab = 'catalog' | 'subaccounts'

const TYPE_ORDER: TeamMappedModelType[] = ['video', 'image', 'llm']

const TYPE_LABELS: Record<TeamMappedModelType, string> = {
  video: '视频模型',
  image: '图片模型',
  llm: '文本模型',
}

const TYPE_SHORT_LABELS: Record<TeamMappedModelType, string> = {
  video: '视频',
  image: '图片',
  llm: '文本',
}

function createLocalAliasId(existing: Set<string>): string {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const token = Math.random().toString(36).slice(2, 10)
    const candidate = `m_${token}`
    if (!existing.has(candidate)) return candidate
  }
  return `m_${Date.now().toString(36)}`
}

function cleanSuggestedName(type: TeamMappedModelType, index: number): string {
  const prefix = type === 'video' ? '专属视频引擎' : type === 'image' ? '专属生图引擎' : '专属文本模型'
  return `${prefix} ${index + 1}`
}

function cloneSnapshot(snapshot: SavedSnapshot): SavedSnapshot {
  return {
    enabled: snapshot.enabled,
    entries: snapshot.entries.map((entry) => ({ ...entry })),
    subaccountOverrides: Object.fromEntries(
      Object.entries(snapshot.subaccountOverrides).map(([subId, perAlias]) => [
        subId,
        Object.fromEntries(
          Object.entries(perAlias).map(([aliasId, ov]) => [aliasId, { ...ov }]),
        ),
      ]),
    ),
  }
}

function roleText(sub: SubaccountItem): string {
  if (sub.roleLabel && sub.roleLabel.trim()) return sub.roleLabel.trim()
  if (sub.role === 'project_leader') return '项目组长'
  return '创作成员'
}

export function FosTeamModelMappingsClient() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)

  const [enabled, setEnabled] = useState(false)
  const [entries, setEntries] = useState<TeamModelMappingEntry[]>([])
  const [subaccountOverrides, setSubaccountOverrides] = useState<Record<string, Record<string, SubaccountModelOverride>>>({})
  const [availableModels, setAvailableModels] = useState<Record<TeamMappedModelType, ManagerAvailableModel[]>>({
    llm: [],
    image: [],
    video: [],
  })
  const [subaccounts, setSubaccounts] = useState<SubaccountItem[]>([])
  const [modelViewMode, setModelViewMode] = useState<'internal' | 'customer'>('customer')

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('catalog')
  const [typeFilter, setTypeFilter] = useState<'all' | TeamMappedModelType>('all')
  const [catalogSearch, setCatalogSearch] = useState('')
  const [subSearch, setSubSearch] = useState('')
  const [subTypeFilter, setSubTypeFilter] = useState<'all' | TeamMappedModelType>('all')
  const [onlyCustomized, setOnlyCustomized] = useState(false)
  const [selectedSubId, setSelectedSubId] = useState<string>('')
  const [focusAliasId, setFocusAliasId] = useState<string | null>(null)

  const savedSnapshotRef = useRef<SavedSnapshot>({
    enabled: false,
    entries: [],
    subaccountOverrides: {},
  })
  const nameInputRefs = useRef<Map<string, HTMLInputElement>>(new Map())

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await apiFetch('/api/admin/accounts/model-mappings', { cache: 'no-store' })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '加载模型映射配置失败'))
      }
      const data = await response.json() as MappingApiPayload
      const nextEnabled = Boolean(data.mapping?.enabled)
      const nextEntries = Array.isArray(data.mapping?.entries) ? data.mapping.entries : []
      const nextOverrides = data.mapping?.subaccountOverrides || {}
      const nextSubs = Array.isArray(data.subaccounts) ? data.subaccounts : []

      savedSnapshotRef.current = cloneSnapshot({
        enabled: nextEnabled,
        entries: nextEntries,
        subaccountOverrides: nextOverrides,
      })

      setEnabled(nextEnabled)
      setEntries(nextEntries)
      setSubaccountOverrides(nextOverrides)
      setAvailableModels(data.availableModels || { llm: [], image: [], video: [] })
      setSubaccounts(nextSubs)
      setModelViewMode(data.modelViewMode || 'customer')

      const urlSub = typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('sub')
        : null
      if (urlSub && nextSubs.some((sub) => sub.id === urlSub)) {
        setSelectedSubId(urlSub)
        setWorkspaceTab('subaccounts')
      } else {
        setSelectedSubId((prev) => {
          if (prev && nextSubs.some((sub) => sub.id === prev)) return prev
          return nextSubs[0]?.id || ''
        })
      }
      setDirty(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载模型映射配置失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!focusAliasId) return
    const input = nameInputRefs.current.get(focusAliasId)
    if (input) {
      input.focus()
      input.select()
    }
    setFocusAliasId(null)
  }, [focusAliasId, entries])

  useEffect(() => {
    if (!dirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  const modelNameLookup = useMemo(() => {
    const map = new Map<string, string>()
    for (const type of TYPE_ORDER) {
      for (const opt of availableModels[type] || []) {
        map.set(`${type}:${opt.modelKey}`, opt.name)
      }
    }
    return map
  }, [availableModels])

  const typeCounts = useMemo(() => ({
    video: entries.filter((e) => e.type === 'video').length,
    image: entries.filter((e) => e.type === 'image').length,
    llm: entries.filter((e) => e.type === 'llm').length,
    enabled: entries.filter((e) => e.enabled).length,
  }), [entries])

  const customizedSubCount = useMemo(
    () => subaccounts.filter((sub) => Object.keys(subaccountOverrides[sub.id] || {}).length > 0).length,
    [subaccounts, subaccountOverrides],
  )

  const duplicateNames = useMemo(() => {
    const seen = new Map<string, number>()
    for (const entry of entries) {
      const key = `${entry.type}:${entry.displayName.trim().toLowerCase()}`
      if (!entry.displayName.trim()) continue
      seen.set(key, (seen.get(key) || 0) + 1)
    }
    const dups = new Set<string>()
    for (const [key, count] of seen.entries()) {
      if (count > 1) dups.add(key)
    }
    return dups
  }, [entries])

  const validationIssues = useMemo(() => {
    let blankNames = 0
    let missingTargets = 0
    for (const entry of entries) {
      if (!entry.displayName.trim()) blankNames += 1
      if (!entry.targetModelKey.trim()) missingTargets += 1
    }
    return { blankNames, missingTargets, hasBlocking: blankNames > 0 || missingTargets > 0 }
  }, [entries])

  const filteredEntries = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase()
    return entries.filter((entry) => {
      if (typeFilter !== 'all' && entry.type !== typeFilter) return false
      if (!q) return true
      const targetName = (modelNameLookup.get(`${entry.type}:${entry.targetModelKey}`) || entry.targetModelKey).toLowerCase()
      return entry.displayName.toLowerCase().includes(q) || targetName.includes(q)
    })
  }, [catalogSearch, entries, modelNameLookup, typeFilter])

  const addEntry = useCallback((type: TeamMappedModelType) => {
    const candidates = availableModels[type] || []
    if (candidates.length === 0) {
      setError(`当前管理账号暂无可用的${TYPE_LABELS[type]}，无法新增该类型映射。`)
      return
    }
    setError(null)
    setNotice(null)
    let createdId = ''
    setEntries((prev) => {
      const existingIds = new Set(prev.map((item) => item.aliasId))
      const aliasId = createLocalAliasId(existingIds)
      createdId = aliasId
      const sameTypeCount = prev.filter((item) => item.type === type).length
      return [
        ...prev,
        {
          aliasId,
          type,
          displayName: cleanSuggestedName(type, sameTypeCount),
          targetModelKey: candidates[0].modelKey,
          enabled: true,
          sortOrder: prev.length,
        },
      ]
    })
    setCatalogSearch('')
    if (typeFilter !== 'all' && typeFilter !== type) setTypeFilter(type)
    setFocusAliasId(createdId)
    setDirty(true)
  }, [availableModels, typeFilter])

  const importPresets = useCallback(() => {
    setError(null)
    let addedCount = 0
    setEntries((prev) => {
      const existingIds = new Set(prev.map((item) => item.aliasId))
      const existingTargets = new Set(prev.map((item) => `${item.type}:${item.targetModelKey}`))
      const next = [...prev]
      for (const type of TYPE_ORDER) {
        let idx = next.filter((item) => item.type === type).length
        for (const model of availableModels[type] || []) {
          const dedupe = `${type}:${model.modelKey}`
          if (existingTargets.has(dedupe)) continue
          const aliasId = createLocalAliasId(existingIds)
          existingIds.add(aliasId)
          existingTargets.add(dedupe)
          next.push({
            aliasId,
            type,
            displayName: cleanSuggestedName(type, idx),
            targetModelKey: model.modelKey,
            enabled: true,
            sortOrder: next.length,
          })
          idx += 1
          addedCount += 1
        }
      }
      return next
    })
    if (addedCount > 0) {
      setDirty(true)
      setNotice(`已导入 ${addedCount} 个脱敏映射条目，请按需修改展示名称并点击「保存配置」。`)
    } else {
      setNotice('您当前可用的所有模型均已在映射清单中，无需重复导入。')
    }
  }, [availableModels])

  const updateEntry = useCallback((aliasId: string, patch: Partial<TeamModelMappingEntry>) => {
    setEntries((prev) => prev.map((item) => {
      if (item.aliasId !== aliasId) return item
      const next = { ...item, ...patch }
      if (patch.type && patch.type !== item.type) {
        const candidates = availableModels[patch.type] || []
        next.targetModelKey = candidates[0]?.modelKey || ''
      }
      return next
    }))
    if (patch.type) {
      setSubaccountOverrides((prev) => {
        const next: Record<string, Record<string, SubaccountModelOverride>> = {}
        for (const [subId, perAlias] of Object.entries(prev)) {
          const updatedPerAlias = { ...perAlias }
          if (updatedPerAlias[aliasId]?.targetModelKey) {
            const { targetModelKey: _removed, ...rest } = updatedPerAlias[aliasId]
            if (Object.keys(rest).length > 0) updatedPerAlias[aliasId] = rest
            else delete updatedPerAlias[aliasId]
          }
          if (Object.keys(updatedPerAlias).length > 0) next[subId] = updatedPerAlias
        }
        return next
      })
    }
    setDirty(true)
  }, [availableModels])

  const moveEntry = useCallback((aliasId: string, direction: -1 | 1) => {
    setEntries((prev) => {
      const idx = prev.findIndex((item) => item.aliasId === aliasId)
      if (idx < 0) return prev
      const targetIdx = idx + direction
      if (targetIdx < 0 || targetIdx >= prev.length) return prev
      const copy = [...prev]
      const [moved] = copy.splice(idx, 1)
      copy.splice(targetIdx, 0, moved)
      return copy.map((item, index) => ({ ...item, sortOrder: index }))
    })
    setDirty(true)
  }, [])

  const removeEntry = useCallback((aliasId: string) => {
    setEntries((prev) => prev.filter((item) => item.aliasId !== aliasId).map((item, idx) => ({ ...item, sortOrder: idx })))
    setSubaccountOverrides((prev) => {
      const next: Record<string, Record<string, SubaccountModelOverride>> = {}
      for (const [subId, perAlias] of Object.entries(prev)) {
        const copy = { ...perAlias }
        delete copy[aliasId]
        if (Object.keys(copy).length > 0) next[subId] = copy
      }
      return next
    })
    setDirty(true)
  }, [])

  const batchToggleCatalogVisibility = useCallback((visible: boolean) => {
    const visibleIds = new Set(filteredEntries.map((item) => item.aliasId))
    if (visibleIds.size === 0) return
    setEntries((prev) => prev.map((item) => (
      visibleIds.has(item.aliasId) ? { ...item, enabled: visible } : item
    )))
    setDirty(true)
  }, [filteredEntries])

  const updateSubaccountOverride = useCallback((
    subId: string,
    aliasId: string,
    patch: Partial<SubaccountModelOverride> & { clearEnabled?: boolean; clearDisplayName?: boolean; clearTarget?: boolean },
  ) => {
    setSubaccountOverrides((prev) => {
      const currentPerAlias = { ...(prev[subId] || {}) }
      const current = { ...(currentPerAlias[aliasId] || {}) }
      if (patch.clearEnabled) delete current.enabled
      else if (typeof patch.enabled === 'boolean') current.enabled = patch.enabled
      if (patch.clearDisplayName) delete current.displayName
      else if (patch.displayName !== undefined) {
        if (patch.displayName) current.displayName = patch.displayName
        else delete current.displayName
      }
      if (patch.clearTarget) delete current.targetModelKey
      else if (patch.targetModelKey !== undefined) {
        if (patch.targetModelKey) current.targetModelKey = patch.targetModelKey
        else delete current.targetModelKey
      }
      if (Object.keys(current).length > 0) currentPerAlias[aliasId] = current
      else delete currentPerAlias[aliasId]

      const next = { ...prev }
      if (Object.keys(currentPerAlias).length > 0) next[subId] = currentPerAlias
      else delete next[subId]
      return next
    })
    setDirty(true)
  }, [])

  const batchSetSubaccountVisibility = useCallback((subId: string, mode: 'show' | 'hide' | 'inherit') => {
    setSubaccountOverrides((prev) => {
      const currentPerAlias = { ...(prev[subId] || {}) }
      for (const entry of entries) {
        if (subTypeFilter !== 'all' && entry.type !== subTypeFilter) continue
        const current = { ...(currentPerAlias[entry.aliasId] || {}) }
        if (mode === 'inherit') {
          delete current.enabled
        } else {
          current.enabled = mode === 'show'
        }
        if (Object.keys(current).length > 0) currentPerAlias[entry.aliasId] = current
        else delete currentPerAlias[entry.aliasId]
      }
      const next = { ...prev }
      if (Object.keys(currentPerAlias).length > 0) next[subId] = currentPerAlias
      else delete next[subId]
      return next
    })
    setDirty(true)
  }, [entries, subTypeFilter])

  const clearSubaccountOverrides = useCallback((subId: string) => {
    setSubaccountOverrides((prev) => {
      const next = { ...prev }
      delete next[subId]
      return next
    })
    setDirty(true)
  }, [])

  const discardChanges = useCallback(() => {
    const snap = cloneSnapshot(savedSnapshotRef.current)
    setEnabled(snap.enabled)
    setEntries(snap.entries)
    setSubaccountOverrides(snap.subaccountOverrides)
    setDirty(false)
    setError(null)
    setNotice('已还原到上次保存的配置。')
  }, [])

  const handleSave = useCallback(async () => {
    if (validationIssues.hasBlocking) {
      setError(
        validationIssues.blankNames > 0
          ? `还有 ${validationIssues.blankNames} 条映射未填写「子账号可见名称」，请补充后再保存。`
          : `还有 ${validationIssues.missingTargets} 条映射未选择底层模型，请补充后再保存。`,
      )
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const response = await apiFetch('/api/admin/accounts/model-mappings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          entries: entries.map((entry, idx) => ({
            ...entry,
            displayName: entry.displayName.trim(),
            sortOrder: idx,
          })),
          subaccountOverrides,
        }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '保存模型映射配置失败'))
      }
      const data = await response.json() as MappingApiPayload
      const nextEnabled = Boolean(data.mapping?.enabled)
      const nextEntries = Array.isArray(data.mapping?.entries) ? data.mapping.entries : []
      const nextOverrides = data.mapping?.subaccountOverrides || {}
      savedSnapshotRef.current = cloneSnapshot({
        enabled: nextEnabled,
        entries: nextEntries,
        subaccountOverrides: nextOverrides,
      })
      setEnabled(nextEnabled)
      setEntries(nextEntries)
      setSubaccountOverrides(nextOverrides)
      setAvailableModels(data.availableModels || { llm: [], image: [], video: [] })
      setDirty(false)
      setNotice('配置已保存并即时生效：子账号刷新画布或工作流后即可看到最新白标模型。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存模型映射配置失败')
    } finally {
      setSaving(false)
    }
  }, [enabled, entries, subaccountOverrides, validationIssues])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        if (!dirty || saving || loading) return
        event.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, handleSave, loading, saving])

  const filteredSubaccounts = useMemo(() => {
    const q = subSearch.trim().toLowerCase()
    if (!q) return subaccounts
    return subaccounts.filter((sub) => (
      sub.username.toLowerCase().includes(q) || roleText(sub).toLowerCase().includes(q)
    ))
  }, [subSearch, subaccounts])

  const selectedSub = useMemo(
    () => subaccounts.find((sub) => sub.id === selectedSubId) || null,
    [subaccounts, selectedSubId],
  )

  const draftMapping: TeamSubaccountModelMapping = useMemo(() => ({
    enabled,
    entries,
    subaccountOverrides,
    updatedAt: null,
    updatedBy: null,
  }), [enabled, entries, subaccountOverrides])

  const visibleCountBySub = useMemo(() => {
    const map = new Map<string, number>()
    for (const sub of subaccounts) {
      const effective = resolveEffectiveTeamEntriesForSubaccount(draftMapping, sub.id)
      map.set(sub.id, effective.filter((item) => item.enabled).length)
    }
    return map
  }, [draftMapping, subaccounts])

  const selectedSubPreviewByType = useMemo(() => {
    if (!selectedSub) return { video: [], image: [], llm: [] } as Record<TeamMappedModelType, ReturnType<typeof resolveEffectiveTeamEntriesForSubaccount>>
    const active = resolveEffectiveTeamEntriesForSubaccount(draftMapping, selectedSub.id).filter((item) => item.enabled)
    return {
      video: active.filter((item) => item.type === 'video'),
      image: active.filter((item) => item.type === 'image'),
      llm: active.filter((item) => item.type === 'llm'),
    }
  }, [draftMapping, selectedSub])

  const selectedSubTotalVisible = selectedSubPreviewByType.video.length
    + selectedSubPreviewByType.image.length
    + selectedSubPreviewByType.llm.length

  const filteredSubEntries = useMemo(() => {
    if (!selectedSub) return []
    const perSub = subaccountOverrides[selectedSub.id] || {}
    return entries.filter((entry) => {
      if (subTypeFilter !== 'all' && entry.type !== subTypeFilter) return false
      if (onlyCustomized && !perSub[entry.aliasId]) return false
      return true
    })
  }, [entries, onlyCustomized, selectedSub, subTypeFilter, subaccountOverrides])

  const totalAvailableCount = availableModels.video.length + availableModels.image.length + availableModels.llm.length

  return (
    <FosShell activeKey="accounts">
      <div className="fos-scroll">
        <section className="tmm-page" data-testid="team-model-mappings-page">
          {/* Consistent Team Management Page Header */}
          <div className="tmm-header">
            <div>
              <h1 className="tmm-title">团队管理</h1>
              <p className="tmm-subtitle">
                将您可用的文本、图片、视频模型包装成自定义名称下发给子账号，完全隐藏真实模型名与上游渠道；支持按成员单独开关与改名。
              </p>
            </div>
            <div className="tmm-header-actions">
              {dirty ? (
                <button
                  type="button"
                  onClick={discardChanges}
                  disabled={saving}
                  className="fos-btn fos-btn-ghost"
                >
                  <AppIcon name="undo" className="h-3.5 w-3.5" />
                  <span>放弃修改</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || loading || (!dirty && !validationIssues.hasBlocking)}
                className="fos-btn fos-btn-primary"
                data-testid="team-model-mappings-save"
              >
                <AppIcon name="check" className="h-3.5 w-3.5" />
                <span>{saving ? '保存中…' : dirty ? '保存配置' : '已是最新'}</span>
              </button>
            </div>
          </div>

          <TeamManagementTabs active="models" />

          {/* Feedback Banners */}
          {error ? (
            <div role="alert" className="tmm-banner is-error">
              <div className="tmm-banner-main">
                <AppIcon name="alert" className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
              <button type="button" className="tmm-banner-close" aria-label="关闭提示" onClick={() => setError(null)}>
                <AppIcon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {notice ? (
            <div role="status" className="tmm-banner is-success">
              <div className="tmm-banner-main">
                <AppIcon name="check" className="h-4 w-4 shrink-0" />
                <span>{notice}</span>
              </div>
              <button type="button" className="tmm-banner-close" aria-label="关闭提示" onClick={() => setNotice(null)}>
                <AppIcon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {loading ? (
            <div className="tmm-panel tmm-empty">
              <p className="tmm-empty-desc">正在加载团队模型映射配置…</p>
            </div>
          ) : (
            <>
              {/* 4-Tile KPI Overview matching other Team Management tabs */}
              <div className="tmm-kpi-grid">
                <div style={statTileStyle(enabled ? 'activeTasks' : 'quality')} className="fos-stat-tile tmm-kpi-tile">
                  <span className="tmm-kpi-label">白标映射状态</span>
                  <strong className="tmm-kpi-value">{enabled ? '已启用' : '未开启'}</strong>
                  <span className="tmm-kpi-hint">{enabled ? '子账号仅见自定义名称' : '子账号当前使用默认列表'}</span>
                </div>
                <div style={statTileStyle('video')} className="fos-stat-tile tmm-kpi-tile">
                  <span className="tmm-kpi-label">白标模型清单</span>
                  <strong className="tmm-kpi-value">{entries.length}</strong>
                  <span className="tmm-kpi-hint">
                    视频 {typeCounts.video} · 图片 {typeCounts.image} · 文本 {typeCounts.llm}
                  </span>
                </div>
                <div style={statTileStyle('image')} className="fos-stat-tile tmm-kpi-tile">
                  <span className="tmm-kpi-label">团队默认可见</span>
                  <strong className="tmm-kpi-value">{typeCounts.enabled} / {entries.length}</strong>
                  <span className="tmm-kpi-hint">我当前可分配底层模型 {totalAvailableCount} 个</span>
                </div>
                <div style={statTileStyle('subaccounts')} className="fos-stat-tile tmm-kpi-tile">
                  <span className="tmm-kpi-label">独立定制子账号</span>
                  <strong className="tmm-kpi-value">{customizedSubCount} / {subaccounts.length}</strong>
                  <span className="tmm-kpi-hint">可按成员单独开关与换绑</span>
                </div>
              </div>

              {/* Master Switch Card */}
              <div className={`tmm-master-card${enabled ? ' is-active' : ''}`}>
                <div className="tmm-master-copy">
                  <div className="tmm-master-title-row">
                    <h2 className="tmm-master-title">对子账号隐藏真实模型与服务商</h2>
                    <span className={`tmm-pill ${enabled ? 'is-success' : ''}`}>
                      {enabled ? '已生效（保存后同步）' : '未开启'}
                    </span>
                  </div>
                  <p className="tmm-master-desc">
                    {modelViewMode === 'internal'
                      ? '开启后，团队下所有子账号将只看到下方自定义的模型名称，彻底隐藏真实模型 ID 与上游渠道；您自己作为管理员仍保留完整视角。'
                      : '开启后，团队下所有子账号在画布与工作流中仅看到下方自定义的模型名称，看不到真实模型名与底层服务；您本人不受影响。'}
                  </p>
                </div>
                <div
                  className="tmm-switch-wrap"
                  onClick={() => {
                    setEnabled((prev) => !prev)
                    setDirty(true)
                  }}
                >
                  <span className="tmm-switch-label">{enabled ? '已开启' : '未开启'}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label="对子账号隐藏真实模型与服务商"
                    data-testid="team-model-mappings-master-toggle"
                    className="tmm-switch"
                    onClick={(e) => {
                      e.stopPropagation()
                      setEnabled((prev) => !prev)
                      setDirty(true)
                    }}
                  >
                    <span className="tmm-switch-thumb" />
                  </button>
                </div>
              </div>

              {/* 2-Mode Sub-Workspace Switcher */}
              <div className="tmm-workspace-nav">
                <div className="tmm-mode-tabs" role="tablist" aria-label="映射配置模式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={workspaceTab === 'catalog'}
                    className={`tmm-mode-tab${workspaceTab === 'catalog' ? ' is-active' : ''}`}
                    onClick={() => setWorkspaceTab('catalog')}
                  >
                    <AppIcon name="cube" className="h-4 w-4" />
                    <span>团队白标清单</span>
                    <span className="tmm-mode-count">{entries.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={workspaceTab === 'subaccounts'}
                    className={`tmm-mode-tab${workspaceTab === 'subaccounts' ? ' is-active' : ''}`}
                    onClick={() => setWorkspaceTab('subaccounts')}
                  >
                    <AppIcon name="usersRound" className="h-4 w-4" />
                    <span>按子账号分配</span>
                    <span className="tmm-mode-count">{subaccounts.length}</span>
                  </button>
                </div>

                {workspaceTab === 'catalog' ? (
                  <div className="tmm-toolbar-right">
                    <button
                      type="button"
                      onClick={importPresets}
                      className="fos-btn fos-btn-soft"
                      data-testid="team-model-mappings-import"
                    >
                      <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                      <span>从我可用模型一键导入</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addEntry(typeFilter === 'all' ? 'video' : typeFilter)}
                      className="fos-btn fos-btn-primary"
                      data-testid="team-model-mappings-add"
                    >
                      <AppIcon name="plus" className="h-3.5 w-3.5" />
                      <span>新增映射</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {/* ============================================================ */}
              {/* TAB 1: Team White-Label Catalog                              */}
              {/* ============================================================ */}
              {workspaceTab === 'catalog' ? (
                <div className="tmm-panel" role="tabpanel">
                  {entries.length === 0 ? (
                    <div className="tmm-empty">
                      <div className="tmm-empty-icon">
                        <AppIcon name="sparkles" className="h-6 w-6" />
                      </div>
                      <h3 className="tmm-empty-title">还没有配置白标模型</h3>
                      <p className="tmm-empty-desc">
                        您可以一键将当前可用的模型导入并自动生成脱敏名称，也可以逐条新建，几秒钟就能完成二级白标配置。
                      </p>
                      <div className="tmm-empty-steps">
                        <div className="tmm-empty-step">
                          <span className="tmm-empty-step-num">1</span>
                          <div className="tmm-empty-step-title">导入或新建映射</div>
                          <div className="tmm-empty-step-desc">把您能用的视频/图片/文本模型起好对外展示名。</div>
                        </div>
                        <div className="tmm-empty-step">
                          <span className="tmm-empty-step-num">2</span>
                          <div className="tmm-empty-step-title">按成员灵活分配</div>
                          <div className="tmm-empty-step-desc">可统一默认可见，也可为不同子账号单独隐藏或改名。</div>
                        </div>
                        <div className="tmm-empty-step">
                          <span className="tmm-empty-step-num">3</span>
                          <div className="tmm-empty-step-title">开启总开关并保存</div>
                          <div className="tmm-empty-step-desc">保存后即时生效，子账号全程看不到真实模型与供应商。</div>
                        </div>
                      </div>
                      <div className="tmm-empty-actions">
                        <button type="button" onClick={importPresets} className="fos-btn fos-btn-primary">
                          <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                          <span>从我可用模型一键导入（{totalAvailableCount} 个）</span>
                        </button>
                        <button type="button" onClick={() => addEntry('video')} className="fos-btn fos-btn-ghost">
                          <AppIcon name="plus" className="h-3.5 w-3.5" />
                          <span>手动新增一条</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="tmm-toolbar">
                        <div className="tmm-toolbar-left">
                          <div className="tmm-filter-pills" role="group" aria-label="按模型类型筛选">
                            {(['all', 'video', 'image', 'llm'] as const).map((tab) => {
                              const count = tab === 'all' ? entries.length : typeCounts[tab]
                              return (
                                <button
                                  key={tab}
                                  type="button"
                                  onClick={() => setTypeFilter(tab)}
                                  className={`tmm-filter-pill${typeFilter === tab ? ' is-active' : ''}`}
                                >
                                  {tab !== 'all' ? <span className={`tmm-dot is-${tab}`} /> : null}
                                  <span>{tab === 'all' ? '全部' : TYPE_SHORT_LABELS[tab]}</span>
                                  <span className="opacity-70">{count}</span>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                        <div className="tmm-toolbar-right">
                          <div className="tmm-search">
                            <AppIcon name="search" className="tmm-search-icon" />
                            <input
                              type="text"
                              value={catalogSearch}
                              onChange={(e) => setCatalogSearch(e.target.value)}
                              placeholder="搜索名称或底层模型…"
                              className="fos-input"
                              aria-label="搜索映射模型"
                            />
                          </div>
                        </div>
                      </div>

                      {filteredEntries.length === 0 ? (
                        <div className="tmm-empty">
                          <h3 className="tmm-empty-title">没有匹配的映射模型</h3>
                          <p className="tmm-empty-desc">尝试清空搜索词或切换其他模型类型。</p>
                          <button
                            type="button"
                            className="fos-btn fos-btn-ghost fos-btn-sm"
                            onClick={() => {
                              setCatalogSearch('')
                              setTypeFilter('all')
                            }}
                          >
                            清空筛选
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="tmm-col-head" aria-hidden="true">
                            <span>排序</span>
                            <span>类型</span>
                            <span>子账号看到的名称（白标）</span>
                            <span />
                            <span>实际调用的底层模型（仅您可见）</span>
                            <span>默认可见</span>
                            <span />
                          </div>
                          <div className="tmm-entry-list">
                            {filteredEntries.map((entry) => {
                              const realIndex = entries.findIndex((item) => item.aliasId === entry.aliasId)
                              const options = availableModels[entry.type] || []
                              const targetMissing = Boolean(entry.targetModelKey) && !options.some((opt) => opt.modelKey === entry.targetModelKey)
                              const isBlank = !entry.displayName.trim()
                              const isDup = !isBlank && duplicateNames.has(`${entry.type}:${entry.displayName.trim().toLowerCase()}`)
                              return (
                                <div
                                  key={entry.aliasId}
                                  className={`tmm-entry-row is-${entry.type}${entry.enabled ? '' : ' is-hidden'}`}
                                >
                                  <div className="tmm-sort-btns">
                                    <button
                                      type="button"
                                      className="tmm-icon-btn"
                                      title="上移"
                                      aria-label={`上移 ${entry.displayName || '条目'}`}
                                      disabled={realIndex <= 0}
                                      onClick={() => moveEntry(entry.aliasId, -1)}
                                    >
                                      <AppIcon name="chevronUp" className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      className="tmm-icon-btn"
                                      title="下移"
                                      aria-label={`下移 ${entry.displayName || '条目'}`}
                                      disabled={realIndex < 0 || realIndex >= entries.length - 1}
                                      onClick={() => moveEntry(entry.aliasId, 1)}
                                    >
                                      <AppIcon name="chevronDown" className="h-3.5 w-3.5" />
                                    </button>
                                  </div>

                                  <select
                                    value={entry.type}
                                    aria-label="模型类型"
                                    onChange={(e) => updateEntry(entry.aliasId, { type: e.target.value as TeamMappedModelType })}
                                    className="fos-input"
                                  >
                                    <option value="video">视频</option>
                                    <option value="image">图片</option>
                                    <option value="llm">文本</option>
                                  </select>

                                  <div className="tmm-field-wrap">
                                    <input
                                      ref={(el) => {
                                        if (el) nameInputRefs.current.set(entry.aliasId, el)
                                        else nameInputRefs.current.delete(entry.aliasId)
                                      }}
                                      type="text"
                                      value={entry.displayName}
                                      maxLength={64}
                                      placeholder="例如：旗舰视频 2.5"
                                      aria-label="子账号可见名称"
                                      onChange={(e) => updateEntry(entry.aliasId, { displayName: e.target.value })}
                                      className={`fos-input${isBlank ? ' tmm-input-invalid' : ''}`}
                                    />
                                    {isBlank ? (
                                      <span className="tmm-field-error">请填写子账号看到的名称</span>
                                    ) : isDup ? (
                                      <span className="tmm-field-warn">同类型下存在重名，建议区分以免子账号混淆</span>
                                    ) : null}
                                  </div>

                                  <span className="tmm-arrow" aria-hidden="true">
                                    <AppIcon name="chevronRight" className="h-4 w-4" />
                                  </span>

                                  <div className="tmm-field-wrap">
                                    <select
                                      value={entry.targetModelKey}
                                      aria-label="底层绑定模型"
                                      onChange={(e) => updateEntry(entry.aliasId, { targetModelKey: e.target.value })}
                                      className={`fos-input${targetMissing || !entry.targetModelKey ? ' tmm-input-invalid' : ''}`}
                                    >
                                      {targetMissing ? (
                                        <option value={entry.targetModelKey}>
                                          [当前不可用] {entry.targetModelKey}
                                        </option>
                                      ) : null}
                                      {options.map((opt) => (
                                        <option key={opt.modelKey} value={opt.modelKey}>
                                          {opt.name}
                                        </option>
                                      ))}
                                    </select>
                                    {targetMissing ? (
                                      <span className="tmm-field-warn">原绑定模型已不可用，请重新选择</span>
                                    ) : null}
                                  </div>

                                  <div className="tmm-vis-cell">
                                    <button
                                      type="button"
                                      role="switch"
                                      aria-checked={entry.enabled}
                                      aria-label={`${entry.displayName || '该模型'}团队默认可见`}
                                      className="tmm-switch is-sm"
                                      onClick={() => updateEntry(entry.aliasId, { enabled: !entry.enabled })}
                                    >
                                      <span className="tmm-switch-thumb" />
                                    </button>
                                    <span className={`tmm-vis-text${entry.enabled ? ' is-on' : ''}`}>
                                      {entry.enabled ? '可见' : '隐藏'}
                                    </span>
                                  </div>

                                  <button
                                    type="button"
                                    className="tmm-icon-btn is-danger"
                                    title="删除此映射"
                                    aria-label={`删除 ${entry.displayName || '条目'}`}
                                    onClick={() => removeEntry(entry.aliasId)}
                                  >
                                    <AppIcon name="trash" className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )
                            })}
                          </div>
                          <div className="tmm-panel-foot">
                            <span>显示 {filteredEntries.length} / {entries.length} 条映射 · 顺序即子账号下拉框展示顺序</span>
                            <div className="tmm-toolbar-right">
                              <button
                                type="button"
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                                onClick={() => batchToggleCatalogVisibility(true)}
                              >
                                <AppIcon name="eye" className="h-3.5 w-3.5" />
                                <span>当前全部默认可见</span>
                              </button>
                              <button
                                type="button"
                                className="fos-btn fos-btn-ghost fos-btn-sm"
                                onClick={() => batchToggleCatalogVisibility(false)}
                              >
                                <AppIcon name="eyeOff" className="h-3.5 w-3.5" />
                                <span>当前全部默认隐藏</span>
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
              ) : (
                /* ============================================================ */
                /* TAB 2: Per-Subaccount Master-Detail Assignment               */
                /* ============================================================ */
                <div role="tabpanel">
                  {subaccounts.length === 0 ? (
                    <div className="tmm-panel tmm-empty">
                      <div className="tmm-empty-icon">
                        <AppIcon name="usersRound" className="h-6 w-6" />
                      </div>
                      <h3 className="tmm-empty-title">当前团队还没有子账号</h3>
                      <p className="tmm-empty-desc">
                        请先到「成员与积分」标签页创建子账号，再回到这里为不同成员分配独立的模型可见范围与白标名称。
                      </p>
                    </div>
                  ) : entries.length === 0 ? (
                    <div className="tmm-panel tmm-empty">
                      <div className="tmm-empty-icon">
                        <AppIcon name="cube" className="h-6 w-6" />
                      </div>
                      <h3 className="tmm-empty-title">请先添加团队白标模型</h3>
                      <p className="tmm-empty-desc">
                        先在「团队白标清单」里导入或创建至少一个模型映射，再按子账号做精细分配。
                      </p>
                      <button type="button" className="fos-btn fos-btn-primary" onClick={() => setWorkspaceTab('catalog')}>
                        前往配置白标清单
                      </button>
                    </div>
                  ) : (
                    <div className="tmm-split">
                      {/* Left Directory: Subaccounts */}
                      <aside className="tmm-sub-sidebar" aria-label="子账号列表">
                        <div className="tmm-sub-sidebar-head">
                          <div className="tmm-search">
                            <AppIcon name="search" className="tmm-search-icon" />
                            <input
                              type="text"
                              value={subSearch}
                              onChange={(e) => setSubSearch(e.target.value)}
                              placeholder="筛选子账号…"
                              className="fos-input"
                              aria-label="筛选子账号"
                            />
                          </div>
                        </div>
                        <div className="tmm-sub-list">
                          {filteredSubaccounts.length === 0 ? (
                            <div className="px-3 py-6 text-center text-[12px] text-[var(--fos-text-4)]">
                              没有匹配的子账号
                            </div>
                          ) : filteredSubaccounts.map((sub) => {
                            const active = sub.id === selectedSubId
                            const customCount = Object.keys(subaccountOverrides[sub.id] || {}).length
                            const visibleCount = visibleCountBySub.get(sub.id) ?? 0
                            return (
                              <button
                                key={sub.id}
                                type="button"
                                onClick={() => setSelectedSubId(sub.id)}
                                className={`tmm-sub-item${active ? ' is-active' : ''}`}
                              >
                                <span className="tmm-avatar">{(sub.username || '?').slice(0, 1).toUpperCase()}</span>
                                <span className="tmm-sub-meta">
                                  <span className="tmm-sub-name-row">
                                    <span className="tmm-sub-name">{sub.username}</span>
                                    {customCount > 0 ? (
                                      <span className="tmm-pill is-warning">{customCount} 项定制</span>
                                    ) : null}
                                  </span>
                                  <span className="tmm-sub-info">
                                    <span>{roleText(sub)}</span>
                                    <span>·</span>
                                    <span>可见 {visibleCount} 项</span>
                                  </span>
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      </aside>

                      {/* Right Detail Panel */}
                      {selectedSub ? (
                        <div className="tmm-sub-detail">
                          {/* Live Preview Card at the TOP */}
                          <div className="tmm-preview-card">
                            <div className="tmm-preview-head">
                              <div className="tmm-preview-title">
                                <AppIcon name="eye" className="h-4 w-4 text-[var(--fos-primary-text)]" />
                                <span>「{selectedSub.username}」最终可见模型预览</span>
                                <span className="tmm-pill is-primary">共 {selectedSubTotalVisible} 个</span>
                              </div>
                              {!enabled ? (
                                <button
                                  type="button"
                                  className="fos-btn fos-btn-soft fos-btn-sm"
                                  onClick={() => {
                                    setEnabled(true)
                                    setDirty(true)
                                  }}
                                >
                                  <AppIcon name="bolt" className="h-3.5 w-3.5" />
                                  <span>立即开启白标总开关</span>
                                </button>
                              ) : null}
                            </div>

                            {!enabled ? (
                              <div className="tmm-banner is-warning !mb-3">
                                <div className="tmm-banner-main">
                                  <AppIcon name="info" className="h-4 w-4 shrink-0" />
                                  <span>白标总开关当前处于关闭状态；开启并保存后，下方预览清单将立即对该成员生效。</span>
                                </div>
                              </div>
                            ) : null}

                            {selectedSubTotalVisible === 0 ? (
                              <p className="m-0 text-[12.5px] text-[var(--fos-text-4)]">
                                该成员当前没有任何可见的白标模型。
                              </p>
                            ) : (
                              <div className="tmm-preview-groups">
                                {TYPE_ORDER.map((type) => {
                                  const list = selectedSubPreviewByType[type]
                                  if (list.length === 0) return null
                                  return (
                                    <div key={type} className="tmm-preview-group">
                                      <span className={`tmm-type-badge is-${type}`}>{TYPE_SHORT_LABELS[type]}</span>
                                      <div className="tmm-preview-chips">
                                        {list.map((item) => (
                                          <span key={item.aliasId} className="tmm-preview-chip">
                                            {item.displayName}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>

                          {/* Per-Model Override Panel */}
                          <div className="tmm-panel">
                            <div className="tmm-toolbar">
                              <div className="tmm-toolbar-left">
                                <div className="tmm-filter-pills" role="group" aria-label="按模型类型筛选子账号权限">
                                  {(['all', 'video', 'image', 'llm'] as const).map((tab) => (
                                    <button
                                      key={tab}
                                      type="button"
                                      onClick={() => setSubTypeFilter(tab)}
                                      className={`tmm-filter-pill${subTypeFilter === tab ? ' is-active' : ''}`}
                                    >
                                      {tab !== 'all' ? <span className={`tmm-dot is-${tab}`} /> : null}
                                      <span>{tab === 'all' ? '全部' : TYPE_SHORT_LABELS[tab]}</span>
                                    </button>
                                  ))}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setOnlyCustomized((v) => !v)}
                                  className={`tmm-filter-pill${onlyCustomized ? ' is-active' : ''}`}
                                >
                                  <span>仅看已定制</span>
                                </button>
                              </div>
                              <div className="tmm-toolbar-right">
                                <button
                                  type="button"
                                  className="fos-btn fos-btn-ghost fos-btn-sm"
                                  onClick={() => batchSetSubaccountVisibility(selectedSub.id, 'show')}
                                >
                                  全部显示
                                </button>
                                <button
                                  type="button"
                                  className="fos-btn fos-btn-ghost fos-btn-sm"
                                  onClick={() => batchSetSubaccountVisibility(selectedSub.id, 'hide')}
                                >
                                  全部隐藏
                                </button>
                                {subaccountOverrides[selectedSub.id] ? (
                                  <button
                                    type="button"
                                    className="fos-btn fos-btn-soft fos-btn-sm"
                                    onClick={() => clearSubaccountOverrides(selectedSub.id)}
                                  >
                                    恢复团队默认
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            {filteredSubEntries.length === 0 ? (
                              <div className="tmm-empty">
                                <p className="tmm-empty-desc">当前筛选条件下没有可显示的条目。</p>
                              </div>
                            ) : (
                              <div className="tmm-ov-list">
                                {filteredSubEntries.map((entry) => {
                                  const ov = subaccountOverrides[selectedSub.id]?.[entry.aliasId]
                                  const visibilityValue: 'inherit' | 'show' | 'hide' = typeof ov?.enabled === 'boolean'
                                    ? (ov.enabled ? 'show' : 'hide')
                                    : 'inherit'
                                  const isCustomized = Boolean(ov && (typeof ov.enabled === 'boolean' || ov.displayName || ov.targetModelKey))
                                  const options = availableModels[entry.type] || []
                                  const defaultTargetLabel = options.find((opt) => opt.modelKey === entry.targetModelKey)?.name || entry.targetModelKey
                                  return (
                                    <div key={entry.aliasId} className={`tmm-ov-card${isCustomized ? ' is-customized' : ''}`}>
                                      <div className="tmm-ov-top">
                                        <div className="tmm-ov-identity">
                                          <span className={`tmm-type-badge is-${entry.type}`}>
                                            {TYPE_SHORT_LABELS[entry.type]}
                                          </span>
                                          <span className="tmm-ov-name">{entry.displayName || '未命名模型'}</span>
                                          <span className="tmm-ov-default-target">· 团队绑定：{defaultTargetLabel}</span>
                                          {isCustomized ? (
                                            <span className="tmm-pill is-warning">已独立定制</span>
                                          ) : null}
                                        </div>
                                        <div className="tmm-tri-seg" role="group" aria-label={`${entry.displayName} 可见性`}>
                                          <button
                                            type="button"
                                            className={`tmm-tri-btn${visibilityValue === 'inherit' ? ' is-active' : ''}`}
                                            onClick={() => updateSubaccountOverride(selectedSub.id, entry.aliasId, { clearEnabled: true })}
                                          >
                                            沿用默认（{entry.enabled ? '显示' : '隐藏'}）
                                          </button>
                                          <button
                                            type="button"
                                            className={`tmm-tri-btn is-show${visibilityValue === 'show' ? ' is-active' : ''}`}
                                            onClick={() => updateSubaccountOverride(selectedSub.id, entry.aliasId, { enabled: true })}
                                          >
                                            强制显示
                                          </button>
                                          <button
                                            type="button"
                                            className={`tmm-tri-btn is-hide${visibilityValue === 'hide' ? ' is-active' : ''}`}
                                            onClick={() => updateSubaccountOverride(selectedSub.id, entry.aliasId, { enabled: false })}
                                          >
                                            隐藏
                                          </button>
                                        </div>
                                      </div>

                                      <div className="tmm-ov-fields">
                                        <div className="tmm-ov-field">
                                          <label className="tmm-ov-field-label">
                                            该成员专属名称（留空则沿用「{entry.displayName || '未命名'}」）
                                          </label>
                                          <input
                                            type="text"
                                            value={ov?.displayName || ''}
                                            maxLength={64}
                                            placeholder={`沿用默认：${entry.displayName}`}
                                            onChange={(e) => updateSubaccountOverride(selectedSub.id, entry.aliasId, { displayName: e.target.value })}
                                            className="fos-input"
                                          />
                                        </div>
                                        <div className="tmm-ov-field">
                                          <label className="tmm-ov-field-label">
                                            该成员独立底层模型（留空则沿用团队绑定）
                                          </label>
                                          <select
                                            value={ov?.targetModelKey || ''}
                                            onChange={(e) => updateSubaccountOverride(selectedSub.id, entry.aliasId, { targetModelKey: e.target.value })}
                                            className="fos-input"
                                          >
                                            <option value="">沿用团队绑定（{defaultTargetLabel}）</option>
                                            {options.map((opt) => (
                                              <option key={opt.modelKey} value={opt.modelKey}>
                                                {opt.name}
                                              </option>
                                            ))}
                                          </select>
                                        </div>
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              )}

              {/* Sticky Unsaved Changes Bar at Bottom of Scroll Container */}
              {dirty ? (
                <div className="tmm-sticky-bar" role="region" aria-label="未保存更改操作栏">
                  <div className="tmm-sticky-left">
                    <span className="tmm-sticky-dot" />
                    <span>
                      {validationIssues.hasBlocking
                        ? '存在未填写完整的映射条目，请补充后再保存'
                        : `您有未保存的更改（共 ${entries.length} 个映射模型，${enabled ? '总开关已开启' : '总开关未开启'}）`}
                    </span>
                  </div>
                  <div className="tmm-sticky-actions">
                    <button
                      type="button"
                      className="fos-btn fos-btn-ghost"
                      disabled={saving}
                      onClick={discardChanges}
                    >
                      放弃修改
                    </button>
                    <button
                      type="button"
                      className="fos-btn fos-btn-primary"
                      disabled={saving || validationIssues.hasBlocking}
                      onClick={() => void handleSave()}
                    >
                      <AppIcon name="check" className="h-3.5 w-3.5" />
                      <span>{saving ? '保存中…' : '保存并立即生效'}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </FosShell>
  )
}
