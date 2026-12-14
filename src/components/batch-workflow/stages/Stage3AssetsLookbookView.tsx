'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { MediaImage } from '@/components/media/MediaImage'
import ImagePreviewModal from '@/components/ui/ImagePreviewModal'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { MaterialPickerDialog } from '@/components/frameos/materials/MaterialPickerDialog'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import { materialTitleFromFilename } from '@/lib/frameos/upload-file-policy'
import { confirmAction } from '@/lib/ui/feedback'
import { toCanvasDisplayImageUrl, toPlayableAudioUrl } from '@/lib/media/image-url'
import {
  IMAGE_ASPECT_RATIO_VALUES,
  clampImagePrompt,
  type AssetExtractionStageParams,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type VideoAspectRatio,
  type WorkflowAssetItem,
  type WorkflowAssetKind,
} from '@/lib/batch-workflow/types'
import {
  S3_DIRECT_IMAGE_ACCEPT,
  aspectRatioClassFromValue,
  isVersionSelectable,
  toStage3MaterialAssetCategory,
  trySave,
  validateStage3DirectImageFile,
} from './_helpers'
import { useStuckToolbar } from './useStuckToolbar'
import { LlmStageProgress, MediaStageProgress, SaveState, StageCostMeta, type StageCostInfo } from './StageProgress'
import { DEFAULT_ASSET_IMAGE_CONCURRENCY, DEFAULT_ASSET_IMAGE_SECONDS, DEFAULT_STAGE_SECONDS, parseIsoMs, type PendingMediaJob } from '@/lib/batch-workflow/progress-estimate'

export interface Stage3AssetsLookbookViewProps {
  projectId?: string
  item: BatchItemDTO
  artifact: AssetsArtifact | null
  hasUpstreamScript: boolean
  isTrialView: boolean
  stageState: BatchStageState
  stageParams?: AssetExtractionStageParams
  running: boolean
  elapsedSeconds?: number
  expectedSeconds?: number
  cost?: StageCostInfo | null
  generatingAssets: boolean
  saving: boolean
  draftSyncNonce?: number
  canManageSkills: boolean
  onRunExtract: (paramsOverride: AssetExtractionStageParams, forceRerun?: boolean) => Promise<void>
  onGenerateAssets: (assetItemIds?: string[]) => Promise<void>
  onGenerateReverseAngle?: (sourceAssetItemId: string) => Promise<void>
  onUploadAssetImage?: (asset: WorkflowAssetItem, file: File) => Promise<void>
  onBindAssetMaterial: (payload: {
    assetItemId: string
    materialId?: string
    voiceMaterialId?: string
    clearVoice?: boolean
    selectVersionIndex?: number
  }) => Promise<void>
  onSaveDraft: (edited: AssetsArtifact) => Promise<void>
  onApproveAndNext: (edited: AssetsArtifact) => Promise<void>
  onRegisterGetDraft?: (getter: (() => AssetsArtifact | null) | null) => void
  onDirtyChange?: (dirty: boolean) => void
  onQuoteSnippet?: (snippet: { label: string; text: string }) => void
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void
  /** Optional flush hook supplied by parent (D). */
  onFlushBeforeRun?: () => Promise<void> | void
  /** 文稿模式：卡片只留名称与「重做 / 换图」，工具信息隐藏。 */
  simpleMode?: boolean
}

const KIND_LABELS: Record<WorkflowAssetKind, string> = {
  character: '角色',
  location: '场景',
  prop: '物品',
}

const KIND_CONSISTENCY_HINTS: Record<WorkflowAssetKind, { short: string; detail: string }> = {
  character: { short: '锁脸', detail: '保持同一角色人脸与外形一致' },
  location: { short: '锁空间', detail: '保持同一环境空间结构一致、前后不穿帮' },
  prop: { short: '锁造型', detail: '保持同一物品造型与材质一致、前后不穿帮' },
}

function wouldCreateSourceCycle(
  assetId: string,
  candidateSourceId: string,
  byId: ReadonlyMap<string, WorkflowAssetItem>,
): boolean {
  if (!candidateSourceId || candidateSourceId === assetId) return true
  const visited = new Set<string>([assetId])
  let cursor = byId.get(candidateSourceId)
  while (cursor) {
    if (visited.has(cursor.id)) return true
    visited.add(cursor.id)
    cursor = cursor.sourceAssetId ? byId.get(cursor.sourceAssetId) : undefined
  }
  return false
}

const STATUS_LABELS: Record<WorkflowAssetItem['status'], { label: string; tone: string }> = {
  ready: { label: '已出图', tone: 'is-success' },
  reused: { label: '资产库复用', tone: 'is-accent' },
  queued: { label: '排队出图', tone: 'is-info' },
  processing: { label: '生成中', tone: 'is-info' },
  pending: { label: '待出图', tone: 'is-muted' },
  failed: { label: '出图失败', tone: 'is-danger' },
}

const ASSET_PROMPT_LIMIT = 900

function defaultAspectRatioForKind(kind: WorkflowAssetKind): VideoAspectRatio {
  if (kind === 'character') return '3:4'
  if (kind === 'location') return '16:9'
  return '1:1'
}

function createEmptyManualAssetsArtifact(): AssetsArtifact {
  return {
    styleBible: '高质感统一视觉摄影风格，自然光影，跨镜头外观一致',
    colorPalette: '干净克制商业影调 + 核心主体高光点缀',
    lightingDirection: '柔和主光 + 清晰人物眼神光与轮廓分离光',
    items: [],
    readyCount: 0,
    totalCount: 0,
    pendingCount: 0,
    failedCount: 0,
  }
}

function parseAssetAliases(raw: string, assetName?: string): string[] {
  const canonicalLower = (assetName || '').trim().toLowerCase()
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of raw.split(/[,，、;\s]+/)) {
    const token = part.trim().replace(/^@+/, '').slice(0, 64)
    if (!token) continue
    const lower = token.toLowerCase()
    if (canonicalLower && lower === canonicalLower) continue
    if (seen.has(lower)) continue
    seen.add(lower)
    result.push(token)
    if (result.length >= 12) break
  }
  return result
}

function extractHexSwatches(text: string): string[] {
  const matches = text.match(/#[0-9a-fA-F]{6}\b/g)
  if (matches && matches.length > 0) return Array.from(new Set(matches)).slice(0, 5)
  return []
}

function recomputeCounts(artifact: AssetsArtifact): AssetsArtifact {
  let readyCount = 0
  let pendingCount = 0
  let failedCount = 0
  for (const asset of artifact.items) {
    if (asset.status === 'ready' || asset.status === 'reused') readyCount += 1
    else if (asset.status === 'failed') failedCount += 1
    else pendingCount += 1
  }
  return {
    ...artifact,
    totalCount: artifact.items.length,
    readyCount,
    pendingCount,
    failedCount,
  }
}

export const Stage3AssetsLookbookView = memo(function Stage3AssetsLookbookView({
  projectId,
  item,
  artifact,
  hasUpstreamScript,
  isTrialView,
  stageState,
  stageParams,
  running,
  elapsedSeconds = 0,
  expectedSeconds = DEFAULT_STAGE_SECONDS.asset_extraction,
  cost,
  generatingAssets,
  saving,
  draftSyncNonce = 0,
  canManageSkills,
  onRunExtract,
  onGenerateAssets,
  onGenerateReverseAngle,
  onUploadAssetImage,
  onBindAssetMaterial,
  onSaveDraft,
  onApproveAndNext,
  onRegisterGetDraft,
  onDirtyChange,
  onQuoteSnippet,
  onNotify,
  onFlushBeforeRun,
  simpleMode = false,
}: Stage3AssetsLookbookViewProps) {
  const [draft, setDraft] = useState<AssetsArtifact | null>(artifact)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'all' | WorkflowAssetKind>('all')
  const [preferWorkspaceReuse, setPreferWorkspaceReuse] = useState<boolean>(
    stageParams?.preferWorkspaceReuse === true,
  )
  const [editingStyleBible, setEditingStyleBible] = useState(false)
  const [expandedAssetId, setExpandedAssetId] = useState<string | null>(null)
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null)
  const [reverseGeneratingSourceId, setReverseGeneratingSourceId] = useState<string | null>(null)
  const [uploadingAssetId, setUploadingAssetId] = useState<string | null>(null)
  const [dragOverAssetId, setDragOverAssetId] = useState<string | null>(null)
  const directUploadInputRef = useRef<HTMLInputElement | null>(null)
  const uploadTargetAssetRef = useRef<WorkflowAssetItem | null>(null)
  const [pickerState, setPickerState] = useState<{
    assetId: string
    assetName: string
    mode: 'image' | 'audio'
    kind: WorkflowAssetKind
  } | null>(null)
  const [playingVoiceAssetId, setPlayingVoiceAssetId] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  // Add manual asset modal
  const [showAddModal, setShowAddModal] = useState(false)
  const [toolbarRef, toolbarStuck] = useStuckToolbar()
  const [newAssetKind, setNewAssetKind] = useState<WorkflowAssetKind>('character')
  const [newAssetSourceId, setNewAssetSourceId] = useState('')
  const [newAssetName, setNewAssetName] = useState('')
  const [newAssetAliases, setNewAssetAliases] = useState('')
  const [newAssetRole, setNewAssetRole] = useState('')
  const [newAssetAspectRatio, setNewAssetAspectRatio] = useState<VideoAspectRatio>('3:4')
  const [newAssetAspectRatioCustomized, setNewAssetAspectRatioCustomized] = useState(false)
  const [newAssetDesc, setNewAssetDesc] = useState('')
  const [newAssetPrompt, setNewAssetPrompt] = useState('')
  const [newAssetFile, setNewAssetFile] = useState<File | null>(null)
  const [creatingManualAsset, setCreatingManualAsset] = useState(false)
  const [aliasDraftById, setAliasDraftById] = useState<Record<string, string>>({})
  const manualUploadInputRef = useRef<HTMLInputElement | null>(null)
  const manualAssetCounterRef = useRef(0)

  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const prevScopeRef = useRef<{ itemId: string; isTrialView: boolean }>({
    itemId: item.id,
    isTrialView,
  })
  const prevRunningRef = useRef(running)
  const lastSyncNonceRef = useRef(draftSyncNonce)

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.itemId !== item.id
      || prevScopeRef.current.isTrialView !== isTrialView
      || draftSyncNonce !== lastSyncNonceRef.current
    const rerunJustCompleted = prevRunningRef.current && !running
    prevScopeRef.current = { itemId: item.id, isTrialView }
    prevRunningRef.current = running
    lastSyncNonceRef.current = draftSyncNonce

    if (scopeChanged || (rerunJustCompleted && !dirtyRef.current) || !dirtyRef.current) {
      setDraft(artifact)
      setDirty(false)
      setAliasDraftById({})
      return
    }

    // Dirty local edits active: merge server-owned async generation/binding fields AND include newly added server items
    if (artifact && Array.isArray(artifact.items)) {
      setDraft((prev) => {
        if (!prev) return artifact
        const localById = new Map(prev.items.map((a) => [a.id, a]))
        const serverIds = new Set(artifact.items.map((a) => a.id))
        const mergedFromServer = artifact.items.map((srv) => {
          const localItem = localById.get(srv.id)
          if (!localItem) return srv
          return {
            ...localItem,
            status: srv.status,
            imageUrl: srv.imageUrl,
            storageKey: srv.storageKey,
            materialId: srv.materialId,
            toolboxAssetId: srv.toolboxAssetId,
            versions: srv.versions,
            selectedVersionIndex: srv.selectedVersionIndex,
            errorMessage: srv.errorMessage,
            taskId: srv.taskId,
            voiceMaterialId: srv.voiceMaterialId,
            voiceMaterialTitle: srv.voiceMaterialTitle,
            voiceMaterialUrl: srv.voiceMaterialUrl,
          }
        })
        const localOnly = prev.items.filter((a) => !serverIds.has(a.id))
        return recomputeCounts({ ...prev, items: [...mergedFromServer, ...localOnly] })
      })
    }
  }, [artifact, draftSyncNonce, isTrialView, item.id, running])

  useEffect(() => {
    onDirtyChange?.(dirty && !isTrialView)
  }, [dirty, isTrialView, onDirtyChange])

  useEffect(() => () => {
    onDirtyChange?.(false)
  }, [onDirtyChange])

  useEffect(() => {
    setPreferWorkspaceReuse(stageParams?.preferWorkspaceReuse === true)
  }, [stageParams?.preferWorkspaceReuse])

  useEffect(() => () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
  }, [])

  // Reset modals / inline edit state when the active item changes.
  useEffect(() => {
    setExpandedAssetId(null)
    setPreviewImageUrl(null)
    setPickerState(null)
    setShowAddModal(false)
    setNewAssetFile(null)
    setNewAssetAliases('')
    setNewAssetAspectRatio('3:4')
    setNewAssetAspectRatioCustomized(false)
    setCreatingManualAsset(false)
    setAliasDraftById({})
    setUploadingAssetId(null)
    setDragOverAssetId(null)
    uploadTargetAssetRef.current = null
    setEditingStyleBible(false)
    setSaveError(null)
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    setPlayingVoiceAssetId(null)
  }, [item.id])

  const draftRef = useRef<AssetsArtifact | null>(draft)
  draftRef.current = draft
  const draftVersionRef = useRef(0)
  const commitDirtySuccess = useCallback((version: number) => {
    if (draftVersionRef.current === version) setDirty(false)
  }, [])

  useEffect(() => {
    if (!onRegisterGetDraft) return
    onRegisterGetDraft(() => (draftRef.current ? recomputeCounts(draftRef.current) : null))
    return () => onRegisterGetDraft(null)
  }, [onRegisterGetDraft])

  const counts = useMemo(() => {
    const items = draft?.items || []
    return {
      all: items.length,
      character: items.filter((a) => a.kind === 'character').length,
      location: items.filter((a) => a.kind === 'location').length,
      prop: items.filter((a) => a.kind === 'prop').length,
      missing: items.filter((a) => a.status === 'pending' || a.status === 'failed').length,
      failed: items.filter((a) => a.status === 'failed').length,
      ready: items.filter((a) => a.status === 'ready' || a.status === 'reused').length,
      inFlight: items.filter((a) => a.status === 'queued' || a.status === 'processing').length,
    }
  }, [draft])

  const pendingImageJobs = useMemo<PendingMediaJob[]>(() => (
    (draft?.items || [])
      .filter((a) => a.status === 'queued' || a.status === 'processing')
      .map((a) => {
        const activeVersion = a.versions?.findLast((v) => v.status === 'queued' || v.status === 'processing')
          ?? a.versions?.[a.versions.length - 1]
        return { startedAtMs: parseIsoMs(activeVersion?.createdAt) }
      })
  ), [draft])

  const visibleItems = useMemo(() => {
    const items = draft?.items || []
    if (activeTab === 'all') return items
    return items.filter((a) => a.kind === activeTab)
  }, [activeTab, draft])

  /** Cards grouped by kind so every grid has one frame shape (3:4 / 16:9 / 1:1). Empty groups are skipped. */
  const assetGroups = useMemo(() => (
    (['character', 'location', 'prop'] as const)
      .map((kind) => ({ kind, items: visibleItems.filter((a) => a.kind === kind) }))
      .filter((group) => group.items.length > 0)
  ), [visibleItems])

  const draftAssetById = useMemo(
    () => new Map((draft?.items || []).map((a) => [a.id, a])),
    [draft?.items],
  )

  const swatches = useMemo(
    () => extractHexSwatches(`${draft?.colorPalette || ''} ${draft?.styleBible || ''}`),
    [draft?.colorPalette, draft?.styleBible],
  )

  const toggleVoicePreview = (asset: WorkflowAssetItem) => {
    if (playingVoiceAssetId === asset.id) {
      audioRef.current?.pause()
      setPlayingVoiceAssetId(null)
      return
    }
    const url = toPlayableAudioUrl(asset.voiceMaterialUrl)
    if (!url) {
      onNotify('音色播放链接不可用。', 'error')
      return
    }
    if (audioRef.current) audioRef.current.pause()
    const audio = new Audio(url)
    audioRef.current = audio
    setPlayingVoiceAssetId(asset.id)
    audio.onended = () => setPlayingVoiceAssetId(null)
    audio.onerror = () => {
      setPlayingVoiceAssetId(null)
      onNotify('播放角色音色失败。', 'error')
    }
    void audio.play().catch(() => setPlayingVoiceAssetId(null))
  }

  const updateStyleField = (field: 'styleBible' | 'colorPalette' | 'lightingDirection', value: string) => {
    if (isTrialView) return
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev))
    draftVersionRef.current += 1
    setDirty(true)
  }

  const updateAssetItem = (assetId: string, patch: Partial<WorkflowAssetItem>) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      return recomputeCounts({
        ...prev,
        items: prev.items.map((a) => (a.id === assetId ? { ...a, ...patch } : a)),
      })
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const changeAssetKind = (assetId: string, nextKind: WorkflowAssetKind) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      return recomputeCounts({
        ...prev,
        items: prev.items.map((a) => {
          if (a.id === assetId) {
            return {
              ...a,
              kind: nextKind,
              aspectRatio: a.aspectRatioCustomized ? a.aspectRatio : defaultAspectRatioForKind(nextKind),
              ...(a.sourceAssetId ? { sourceAssetId: null, awaitingSourceAsset: false } : {}),
            }
          }
          if (a.sourceAssetId === assetId) {
            return { ...a, sourceAssetId: null, awaitingSourceAsset: false }
          }
          return a
        }),
      })
    })
    if (activeTab !== 'all' && activeTab !== nextKind) {
      setActiveTab(nextKind)
    }
    draftVersionRef.current += 1
    setDirty(true)
  }

  const removeAssetItem = async (asset: WorkflowAssetItem) => {
    if (isTrialView || !draftRef.current) return
    const ok = await confirmAction({
      title: `移除资产「${asset.name}」？`,
      message: '删除后该资产将不再出现在分镜 @引用候选列表中，确认移除？',
      confirmLabel: '确认移除',
      danger: true,
    })
    if (!ok) return
    const latestDraft = draftRef.current
    if (!latestDraft) return
    const next = recomputeCounts({
      ...latestDraft,
      items: latestDraft.items
        .filter((a) => a.id !== asset.id)
        .map((a) => (
          a.sourceAssetId === asset.id
            ? { ...a, sourceAssetId: null, awaitingSourceAsset: false }
            : a
        )),
    })
    if (expandedAssetId === asset.id) setExpandedAssetId(null)
    setAliasDraftById((prev) => {
      if (!(asset.id in prev)) return prev
      const copy = { ...prev }
      delete copy[asset.id]
      return copy
    })
    setDraft(next)
    draftVersionRef.current += 1
    const version = draftVersionRef.current
    setDirty(true)
    setSaveError(null)
    const res = await trySave(onSaveDraft, next)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }

  const flushDirtyBeforeServerAction = async (): Promise<boolean> => {
    if (!draft || !dirty || isTrialView) return true
    const version = draftVersionRef.current
    const normalized = recomputeCounts({
      ...draft,
      items: draft.items.map((a) => ({
        ...a,
        imagePrompt: clampImagePrompt(a.imagePrompt || a.description || a.name, ASSET_PROMPT_LIMIT),
      })),
    })
    setDraft(normalized)
    const res = await trySave(onSaveDraft, normalized)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
      return true
    }
    setSaveError(res.error)
    onNotify(res.error, 'error')
    return false
  }

  const handleSaveAndRegenerateSingle = async (assetId: string) => {
    if (!draft) return
    const version = draftVersionRef.current
    const normalized = recomputeCounts({
      ...draft,
      items: draft.items.map((a) => ({
        ...a,
        imagePrompt: clampImagePrompt(a.imagePrompt || a.description || a.name, ASSET_PROMPT_LIMIT),
      })),
    })
    setDraft(normalized)
    if (dirty) {
      const res = await trySave(onSaveDraft, normalized)
      if (!res.ok) {
        setSaveError(res.error)
        onNotify(res.error, 'error')
        return
      }
      commitDirtySuccess(version)
      setSaveError(null)
    }
    try {
      await onGenerateAssets([assetId])
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }

  const handleBatchGenerateMissing = async () => {
    const flushed = await flushDirtyBeforeServerAction()
    if (!flushed) return
    try {
      await onGenerateAssets()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '批量生成失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }

  const handleGenerateReverseAngle = async (sourceAsset: WorkflowAssetItem) => {
    if (!onGenerateReverseAngle || isTrialView || reverseGeneratingSourceId) return
    const flushed = await flushDirtyBeforeServerAction()
    if (!flushed) return
    setReverseGeneratingSourceId(sourceAsset.id)
    try {
      await onGenerateReverseAngle(sourceAsset.id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成场景反打图失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    } finally {
      setReverseGeneratingSourceId((cur) => (cur === sourceAsset.id ? null : cur))
    }
  }

  const handleSafeBindAssetMaterial = async (payload: {
    assetItemId: string
    materialId?: string
    voiceMaterialId?: string
    clearVoice?: boolean
    selectVersionIndex?: number
  }) => {
    const flushed = await flushDirtyBeforeServerAction()
    if (!flushed) return
    try {
      await onBindAssetMaterial(payload)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '绑定失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }

  const openDirectUploadPicker = (asset: WorkflowAssetItem) => {
    if (!onUploadAssetImage || isTrialView || uploadingAssetId) return
    uploadTargetAssetRef.current = asset
    if (directUploadInputRef.current) {
      directUploadInputRef.current.value = ''
      directUploadInputRef.current.click()
    }
  }

  const handleDirectUploadFile = async (asset: WorkflowAssetItem, file: File) => {
    if (!onUploadAssetImage || isTrialView || uploadingAssetId) return
    const validationError = validateStage3DirectImageFile(file)
    if (validationError) {
      onNotify(validationError, 'error')
      return
    }
    const flushed = await flushDirtyBeforeServerAction()
    if (!flushed) return
    setUploadingAssetId(asset.id)
    setSaveError(null)
    try {
      await onUploadAssetImage(asset, file)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '直接上传资产图片失败'
      setSaveError(msg)
    } finally {
      setUploadingAssetId((cur) => (cur === asset.id ? null : cur))
    }
  }

  const handleDirectUploadInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null
    e.target.value = ''
    const targetAsset = uploadTargetAssetRef.current
    uploadTargetAssetRef.current = null
    if (!file || !targetAsset) return
    void handleDirectUploadFile(targetAsset, file)
  }

  const closeAddModal = () => {
    if (creatingManualAsset) return
    setShowAddModal(false)
    setNewAssetFile(null)
    setNewAssetSourceId('')
    setNewAssetAliases('')
    setNewAssetAspectRatioCustomized(false)
  }

  useEffect(() => {
    if (!showAddModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (!creatingManualAsset) {
        setShowAddModal(false)
        setNewAssetFile(null)
        setNewAssetSourceId('')
        setNewAssetAliases('')
        setNewAssetAspectRatioCustomized(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [creatingManualAsset, showAddModal])

  const openAddModal = (kindOverride?: WorkflowAssetKind) => {
    const targetKind = kindOverride || (activeTab !== 'all' ? activeTab : 'character')
    setNewAssetKind(targetKind)
    setNewAssetAspectRatio(defaultAspectRatioForKind(targetKind))
    setNewAssetAspectRatioCustomized(false)
    setNewAssetSourceId('')
    setNewAssetName('')
    setNewAssetAliases('')
    setNewAssetRole('')
    setNewAssetDesc('')
    setNewAssetPrompt('')
    setNewAssetFile(null)
    setShowAddModal(true)
  }

  const handleCreateManualAsset = async () => {
    if (creatingManualAsset || isTrialView) return
    const name = newAssetName.trim()
    if (!name) {
      onNotify('请填写资产名称。', 'error')
      return
    }
    if (newAssetFile) {
      const validationError = validateStage3DirectImageFile(newAssetFile)
      if (validationError) {
        onNotify(validationError, 'error')
        return
      }
    }
    const baseDraft = draft ?? createEmptyManualAssetsArtifact()
    const validManualSource = newAssetSourceId
      && baseDraft.items.some((cand) => cand.id === newAssetSourceId && cand.kind === newAssetKind)
      ? newAssetSourceId
      : undefined
    manualAssetCounterRef.current += 1
    const newItem: WorkflowAssetItem = {
      id: `manual_${Date.now().toString(36)}_${manualAssetCounterRef.current}_${Math.random().toString(36).slice(2, 5)}`,
      kind: newAssetKind,
      name,
      aliases: parseAssetAliases(newAssetAliases, name),
      roleOrUsage: newAssetRole.trim() || KIND_LABELS[newAssetKind],
      ...(validManualSource ? { sourceAssetId: validManualSource } : {}),
      description: newAssetDesc.trim() || name,
      imagePrompt: clampImagePrompt(
        newAssetPrompt.trim() || `${baseDraft.styleBible ? `${baseDraft.styleBible}，` : ''}${name}，${newAssetDesc.trim() || '电影级定妆参考图'}`,
        ASSET_PROMPT_LIMIT,
      ),
      aspectRatio: newAssetAspectRatio,
      ...(newAssetAspectRatioCustomized ? { aspectRatioCustomized: true } : {}),
      status: 'pending',
      materialId: null,
      imageUrl: null,
      storageKey: null,
      toolboxAssetId: null,
      taskId: null,
      errorMessage: null,
      versions: [],
      selectedVersionIndex: -1,
    }
    const attachedFile = newAssetFile
    setCreatingManualAsset(true)
    try {
      const next = recomputeCounts({ ...baseDraft, items: [...baseDraft.items, newItem] })
      const res = await trySave(onSaveDraft, next)
      if (!res.ok) {
        setSaveError(res.error)
        onNotify(res.error, 'error')
        return
      }
      setDraft(next)
      draftVersionRef.current += 1
      setDirty(false)
      setSaveError(null)
      if (activeTab !== 'all' && activeTab !== newAssetKind) {
        setActiveTab(newAssetKind)
      }
      setNewAssetSourceId('')
      setNewAssetName('')
      setNewAssetAliases('')
      setNewAssetRole('')
      setNewAssetAspectRatio(defaultAspectRatioForKind(newAssetKind))
      setNewAssetAspectRatioCustomized(false)
      setNewAssetDesc('')
      setNewAssetPrompt('')
      setNewAssetFile(null)
      if (attachedFile && onUploadAssetImage) {
        setUploadingAssetId(newItem.id)
        try {
          await onUploadAssetImage(newItem, attachedFile)
        } catch (err) {
          const msg = err instanceof Error ? err.message : '直接上传资产图片失败'
          setSaveError(msg)
        } finally {
          setUploadingAssetId((cur) => (cur === newItem.id ? null : cur))
        }
      } else {
        onNotify(`已新增${KIND_LABELS[newAssetKind]}资产「${name}」`, 'success')
      }
      setShowAddModal(false)
    } finally {
      setCreatingManualAsset(false)
    }
  }

  const handleMaterialSelected = async (material: FrameosMaterialItem) => {
    if (!pickerState) return
    const target = pickerState
    setPickerState(null)
    if (target.mode === 'image') {
      await handleSafeBindAssetMaterial({ assetItemId: target.assetId, materialId: material.id })
    } else {
      await handleSafeBindAssetMaterial({ assetItemId: target.assetId, voiceMaterialId: material.id })
    }
  }

  const handleSave = async () => {
    if (!draft) return
    const version = draftVersionRef.current
    const normalized = recomputeCounts({
      ...draft,
      items: draft.items.map((a) => ({
        ...a,
        imagePrompt: clampImagePrompt(a.imagePrompt || a.description || a.name, ASSET_PROMPT_LIMIT),
      })),
    })
    setDraft(normalized)
    const res = await trySave(onSaveDraft, normalized)
    if (res.ok) {
      commitDirtySuccess(version)
      setAliasDraftById({})
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }

  const handleApprove = async () => {
    if (!draft) return
    const version = draftVersionRef.current
    const normalized = recomputeCounts({
      ...draft,
      items: draft.items.map((a) => ({
        ...a,
        imagePrompt: clampImagePrompt(a.imagePrompt || a.description || a.name, ASSET_PROMPT_LIMIT),
      })),
    })
    const res = await trySave(onApproveAndNext, normalized)
    if (res.ok) {
      commitDirtySuccess(version)
      setAliasDraftById({})
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }

  const handleRerunExtract = useCallback(async () => {
    if (dirty) {
      const ok = await confirmAction({
        title: '先保存修改，再重新抽取资产？',
        message: '当前资产清单有未保存修改。保存成功后才提交重新抽取。',
        confirmLabel: '保存并重跑',
        cancelLabel: '取消',
      })
      if (!ok) return
    }
    try {
      const version = draftVersionRef.current
      const latestDraft = draftRef.current
      if (onFlushBeforeRun) {
        await onFlushBeforeRun()
      } else if (dirtyRef.current && latestDraft) {
        const res = await trySave(onSaveDraft, recomputeCounts(latestDraft))
        if (!res.ok) { setSaveError(res.error); onNotify(res.error, 'error'); return }
        commitDirtySuccess(version)
      }
      setSaveError(null)
      await onRunExtract({ preferWorkspaceReuse }, true)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '执行失败，请重试'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }, [commitDirtySuccess, dirty, draft, onFlushBeforeRun, onNotify, onRunExtract, onSaveDraft, preferWorkspaceReuse])

  const addModalNode = showAddModal ? (
    <ViewportDialogLayer>
      <div
        className="wf-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="手动新增视觉资产"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeAddModal()
        }}
      >
        <div className="wf-modal is-sm" data-testid="wf-s3-add-modal">
          <div className="wf-modal-head">
            <div className="wf-modal-title">
              <AppIcon name="plus" className="h-4 w-4" />
              <span>手动新增视觉资产</span>
            </div>
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
              aria-label="关闭"
              disabled={creatingManualAsset}
              onClick={closeAddModal}
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>
          <div className="wf-modal-body">
            <div className="wf-field">
              <label className="wf-label">资产类型</label>
              <div className="wf-param-pills">
                {(['character', 'location', 'prop'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-testid={`wf-add-asset-kind-${k}`}
                    className={`wf-param-pill${newAssetKind === k ? ' is-active' : ''}`}
                    onClick={() => {
                      setNewAssetKind(k)
                      setNewAssetSourceId('')
                      if (!newAssetAspectRatioCustomized) {
                        setNewAssetAspectRatio(defaultAspectRatioForKind(k))
                      }
                    }}
                  >
                    {KIND_LABELS[k]}
                  </button>
                ))}
              </div>
            </div>
            <div className="wf-field">
              <div className="flex items-center justify-between gap-2">
                <label className="wf-label" style={{ marginBottom: 0 }}>生图宽高比</label>
                <span className="wf-num text-[11px] text-[var(--fos-text-4)]">
                  {newAssetAspectRatioCustomized ? `已自定义 ${newAssetAspectRatio}` : `默认 ${newAssetAspectRatio}`}
                </span>
              </div>
              <div className="wf-cap-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                {IMAGE_ASPECT_RATIO_VALUES.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    data-testid={`wf-add-asset-ratio-${ratio}`}
                    className={`wf-cap-chip wf-num${newAssetAspectRatio === ratio ? ' is-active' : ''}`}
                    onClick={() => {
                      setNewAssetAspectRatio(ratio)
                      setNewAssetAspectRatioCustomized(true)
                    }}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>
            <div className="wf-field">
              <label className="wf-label">主次层级（可选：设为同类型主体资产的因果变体）</label>
              <select
                className="wf-select wf-select-sm"
                aria-label="新增资产主次层级"
                value={newAssetSourceId}
                onChange={(e) => setNewAssetSourceId(e.target.value)}
              >
                <option value="">主体资产（文生图定型）</option>
                {(draft?.items || [])
                  .filter((cand) => cand.kind === newAssetKind)
                  .map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      变体 · 基于「{cand.name}」图生图（{KIND_CONSISTENCY_HINTS[newAssetKind].short}）
                    </option>
                  ))}
              </select>
            </div>
            {onUploadAssetImage ? (
              <div className="wf-field">
                <label className="wf-label">直接上传已有参考图（可选，自动存入当前项目资产库）</label>
                <input
                  ref={manualUploadInputRef}
                  type="file"
                  accept={S3_DIRECT_IMAGE_ACCEPT}
                  className="hidden"
                  data-testid="wf-manual-asset-file-input"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null
                    e.target.value = ''
                    if (!file) return
                    const err = validateStage3DirectImageFile(file)
                    if (err) {
                      onNotify(err, 'error')
                      return
                    }
                    setNewAssetFile(file)
                    if (!newAssetName.trim()) {
                      setNewAssetName(materialTitleFromFilename(file.name))
                    }
                  }}
                />
                <div className="wf-manual-upload-row">
                  <button
                    type="button"
                    className="wf-btn wf-btn-sm"
                    disabled={creatingManualAsset || saving || running}
                    onClick={() => manualUploadInputRef.current?.click()}
                  >
                    <AppIcon name="upload" className="h-3.5 w-3.5" />
                    <span>{newAssetFile ? '更换图片' : '选择本地图片'}</span>
                  </button>
                  {newAssetFile ? (
                    <div className="wf-manual-upload-file">
                      <span className="truncate" title={newAssetFile.name}>{newAssetFile.name}</span>
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                        aria-label="移除已选图片"
                        disabled={creatingManualAsset}
                        onClick={() => setNewAssetFile(null)}
                      >
                        <AppIcon name="close" className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <span className="wf-manual-upload-hint">支持 PNG / JPG / WebP，创建后立即绑定</span>
                  )}
                </div>
              </div>
            ) : null}
            <div className="wf-field-row">
              <div className="wf-field">
                <label className="wf-label">资产名称（将在分镜中以 @名称 引用）</label>
                <input
                  className="wf-input"
                  aria-label="新增资产名称"
                  value={newAssetName}
                  placeholder="例：林晚 / 赛博雨夜天台 / 翡翠吊坠"
                  onChange={(e) => setNewAssetName(e.target.value)}
                />
              </div>
              <div className="wf-field">
                <label className="wf-label">定位 / 用途</label>
                <input
                  className="wf-input"
                  aria-label="新增资产定位"
                  value={newAssetRole}
                  placeholder="例：女主 / 核心反转道具"
                  onChange={(e) => setNewAssetRole(e.target.value)}
                />
              </div>
            </div>
            <div className="wf-field">
              <label className="wf-label">别名（可选，逗号或空格分隔，分镜可用 @别名 引用）</label>
              <input
                className="wf-input"
                aria-label="新增资产别名"
                value={newAssetAliases}
                placeholder="例：小满, 阿满"
                onChange={(e) => setNewAssetAliases(e.target.value)}
              />
            </div>
            <div className="wf-field">
              <label className="wf-label">设定描述</label>
              <textarea
                className="wf-textarea"
                aria-label="新增资产设定描述"
                rows={2}
                value={newAssetDesc}
                placeholder="外貌服装、材质纹理或环境氛围…"
                onChange={(e) => setNewAssetDesc(e.target.value)}
              />
            </div>
            <div className="wf-field">
              <div className="flex items-center justify-between gap-2">
                <label className="wf-label" style={{ marginBottom: 0 }}>生图提示词（可选，留空自动拼接画风）</label>
                <span className="wf-num text-[11px] text-[var(--fos-text-4)]">
                  {newAssetPrompt.length} / {ASSET_PROMPT_LIMIT}
                </span>
              </div>
              <textarea
                className="wf-textarea"
                aria-label="新增资产生图提示词"
                rows={3}
                value={newAssetPrompt}
                placeholder="电影写实光影，角色全身定妆照，纯色背景…"
                onChange={(e) => setNewAssetPrompt(e.target.value)}
              />
            </div>
          </div>
          <div className="wf-modal-foot">
            <button type="button" className="wf-btn wf-btn-ghost" disabled={creatingManualAsset} onClick={closeAddModal}>
              取消
            </button>
            <button type="button" className="wf-btn wf-btn-primary" disabled={creatingManualAsset || saving || running} onClick={() => void handleCreateManualAsset()}>
              {creatingManualAsset || saving ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
              <span>{creatingManualAsset ? (newAssetFile ? '上传并绑定中…' : '保存中…') : (newAssetFile ? '创建并上传图片' : '添加到资产清单')}</span>
            </button>
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  ) : null

  // Empty State
  if (!draft) {
    return (
      <>
        <div className="wf-card" data-stage="asset_extraction">
          <div className="wf-empty">
            <span className="wf-empty-icon">
              {running ? <span className="wf-spinner" /> : <AppIcon name="image" className="h-5 w-5" />}
            </span>
            <div className="wf-empty-title">
              {running
                ? `正在解析剧本角色、场景与核心道具…${elapsedSeconds > 0 ? `（已用 ${elapsedSeconds}s）` : ''}`
                : simpleMode ? (hasUpstreamScript ? '给角色、场景和道具配图' : '先完成前面的步骤') : '抽取全剧视觉资产与画风圣经'}
            </div>
            <div className="wf-empty-desc" data-expert-only>
              自动提炼角色定妆、主场景与核心道具清单，支持按需开启工作区资产库复用，并批量生成一致性参考图与绑定角色音色。
            </div>
            <div className="flex items-center gap-2 mt-1" data-expert-only>
              <label className="inline-flex items-center gap-2 text-[12px] text-[var(--fos-text-2)] cursor-pointer">
                <input
                  type="checkbox"
                  role="switch"
                  className="wf-switch"
                  checked={preferWorkspaceReuse}
                  onChange={(e) => setPreferWorkspaceReuse(e.target.checked)}
                />
                <span>工作区资产库优先复用</span>
              </label>
            </div>
            {stageState.error ? (
              <div className="wf-badge is-danger" data-expert-only>{stageState.error}</div>
            ) : null}
            {saveError ? (
              <div className="wf-badge is-danger" role="alert">保存失败：{saveError}</div>
            ) : null}
            <div className="wf-empty-actions">
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                data-expert-only
                disabled={running || !hasUpstreamScript}
                onClick={() => void handleRerunExtract()}
              >
                {running ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
                <span>{hasUpstreamScript ? '开始解析资产清单' : '请先完成 S1 或 S2 剧本'}</span>
              </button>
              {!isTrialView ? (
                <button
                  type="button"
                  className="wf-btn"
                  data-testid="wf-s3-empty-manual-add"
                  disabled={running || generatingAssets}
                  onClick={() => openAddModal()}
                >
                  <AppIcon name="plus" className="h-3.5 w-3.5" />
                  <span>手动添加资产</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {addModalNode}
      </>
    )
  }

  const imagesFirst = counts.missing > 0 || generatingAssets
  const addLabel = `新增${activeTab === 'all' ? '资产' : KIND_LABELS[activeTab]}`

  return (
    <div className="wf-stage-root" data-stage="asset_extraction">
      <div ref={toolbarRef} className={`wf-stage-toolbar${toolbarStuck ? ' is-stuck' : ''}`}>
        <div className="wf-stage-toolbar-info">
          <span className="wf-stage-toolbar-title">资产与出图</span>
          <span className="wf-stage-toolbar-meta wf-num">
            {[`${counts.all} 项资产`, `已出图 ${counts.ready}/${counts.all}`, counts.inFlight > 0 ? `${counts.inFlight} 张生成中` : ''].filter(Boolean).join(' · ')}
          </span>
          <StageCostMeta cost={cost} />
        </div>
        {!isTrialView ? (
          <div className="wf-stage-toolbar-actions">
            <button
              type="button"
              className="wf-btn wf-btn-ghost"
              disabled={running || generatingAssets}
              title="按当前剧本重新识别角色、场景与物品"
              onClick={() => void handleRerunExtract()}
            >
              {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
              <span>{running ? `解析中 ${elapsedSeconds}s` : '重新抽取'}</span>
            </button>
            <SaveState dirty={dirty} saving={saving} disabled={running} onSave={() => void handleSave()} />
            {imagesFirst ? (
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                disabled={running || generatingAssets}
                onClick={() => void handleBatchGenerateMissing()}
              >
                {generatingAssets ? <span className="wf-spinner" /> : <AppIcon name="image" className="h-3.5 w-3.5" />}
                <span>{generatingAssets ? '出图中…' : `生成缺失资产图 · ${counts.missing}`}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={`wf-btn${imagesFirst ? '' : ' wf-btn-primary'}`}
              disabled={saving || running}
              title={imagesFirst ? '也可以先进入分镜，出图在后台继续（⌘↵ / Ctrl+Enter）' : '确认并进入下一步（⌘↵ / Ctrl+Enter）'}
              onClick={() => void handleApprove()}
            >
              <span>确认并进入分镜</span>
            </button>
          </div>
        ) : null}
      </div>

      <LlmStageProgress
        stage="asset_extraction"
        title="正在抽取资产"
        running={running}
        elapsedSeconds={elapsedSeconds}
        expectedSeconds={expectedSeconds}
      />
      <MediaStageProgress
        stage="asset_extraction"
        title="正在生成资产图"
        total={counts.all}
        done={counts.ready}
        pending={pendingImageJobs}
        failed={counts.failed}
        expectedSeconds={DEFAULT_ASSET_IMAGE_SECONDS}
        concurrency={DEFAULT_ASSET_IMAGE_CONCURRENCY}
        unit="张"
      />

      {stageState.error ? (
        <div className="wf-stale-banner" data-expert-only>
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>{stageState.error}</span>
          </div>
        </div>
      ) : null}

      {saveError ? (
        <div className="wf-stale-banner wf-save-error" role="alert">
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>保存失败：{saveError}（修改仍在本地，可重试）</span>
          </div>
          <div className="wf-stale-banner-actions">
            <button
              type="button"
              className="wf-btn wf-btn-warning wf-btn-xs"
              disabled={saving || running}
              onClick={() => void handleSave()}
            >
              <AppIcon name="refresh" className="h-3 w-3" />重试保存
            </button>
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" onClick={() => setSaveError(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className="wf-style-bible-strip">
        <div className="wf-style-bible-main">
          <span className="wf-style-bible-label">{simpleMode ? '整体风格' : '画风'}</span>
          {swatches.length > 0 ? (
            <div className="wf-style-swatch-row" aria-label="色彩基调色板" data-expert-only>
              {swatches.slice(0, 6).map((hex) => (
                <span key={hex} className="wf-style-swatch" style={{ background: hex }} title={hex} />
              ))}
            </div>
          ) : null}
          {!editingStyleBible ? (
            <span
              className="wf-style-bible-text"
              title={[draft.styleBible, draft.lightingDirection ? `光影：${draft.lightingDirection}` : '', draft.colorPalette ? `色板：${draft.colorPalette}` : ''].filter(Boolean).join('\n')}
            >
              <strong>{draft.styleBible || '未定义画风规范'}</strong>
              {!simpleMode && draft.lightingDirection ? ` · 光影：${draft.lightingDirection}` : ''}
              {!simpleMode && draft.colorPalette ? ` · 色板：${draft.colorPalette}` : ''}
            </span>
          ) : (
            <span className="wf-style-bible-text">编辑画风规范，保存后对后续出图生效</span>
          )}
        </div>
        {!isTrialView ? (
          <button
            type="button"
            className={`wf-btn wf-btn-ghost wf-btn-xs shrink-0${editingStyleBible ? ' is-pressed' : ''}`}
            title="编辑画风规范"
            onClick={() => setEditingStyleBible((v) => !v)}
          >
            <AppIcon name={editingStyleBible ? 'check' : 'edit'} className="h-3 w-3" />
            <span>{editingStyleBible ? '收起' : '编辑'}</span>
          </button>
        ) : null}

        {editingStyleBible && !isTrialView ? (
          <div className="wf-style-bible-editor">
            <div className="wf-field">
              <label className="wf-label">整体画风与质感</label>
              <input
                className="wf-input wf-input-sm"
                value={draft.styleBible}
                onChange={(e) => updateStyleField('styleBible', e.target.value)}
              />
            </div>
            <div className="wf-field">
              <label className="wf-label">光影方向</label>
              <input
                className="wf-input wf-input-sm"
                value={draft.lightingDirection}
                onChange={(e) => updateStyleField('lightingDirection', e.target.value)}
              />
            </div>
            <div className="wf-field">
              <label className="wf-label">色板与负向约束</label>
              <input
                className="wf-input wf-input-sm"
                value={draft.colorPalette}
                onChange={(e) => updateStyleField('colorPalette', e.target.value)}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="wf-asset-toolbar">
        <div className="wf-asset-tabs" role="tablist" aria-label="资产分类">
          {([
            { id: 'all' as const, label: '全部', count: counts.all },
            { id: 'character' as const, label: '角色', count: counts.character },
            { id: 'location' as const, label: '场景', count: counts.location },
            { id: 'prop' as const, label: '物品', count: counts.prop },
          ]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`wf-asset-tab${activeTab === tab.id ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="wf-asset-tab-count">{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="wf-asset-toolbar-actions">
          <label
            className="wf-switch-label"
            data-expert-only
            title="出图前先在工作区资产库里找同名资产，命中就直接复用"
          >
            <input
              type="checkbox"
              role="switch"
              className="wf-switch"
              checked={preferWorkspaceReuse}
              onChange={(e) => setPreferWorkspaceReuse(e.target.checked)}
            />
            <span>优先复用资产库</span>
          </label>
          {!isTrialView ? (
            <button
              type="button"
              className="wf-btn wf-btn-sm"
              data-testid="wf-s3-toolbar-add-asset"
              disabled={running || generatingAssets}
              onClick={() => openAddModal()}
            >
              <AppIcon name="plus" className="h-3.5 w-3.5" />
              <span>新增资产</span>
            </button>
          ) : null}
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="wf-card">
          <div className="wf-empty" style={{ padding: '32px 20px' }}>
            <div className="wf-empty-title">这一类还没有资产</div>
            <div className="wf-empty-desc">剧本里没识别到{activeTab === 'all' ? '角色、场景或物品' : KIND_LABELS[activeTab]}，可以手动补一个。</div>
            {!isTrialView ? (
              <div className="wf-empty-actions">
                <button type="button" className="wf-btn wf-btn-sm" disabled={running || generatingAssets} onClick={() => openAddModal()}>
                  <AppIcon name="plus" className="h-3.5 w-3.5" />{addLabel}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {assetGroups.map((group) => (
            <section key={group.kind} className="wf-asset-section" aria-label={KIND_LABELS[group.kind]}>
              {activeTab === 'all' ? (
                <div className="wf-asset-section-head">
                  <span>{KIND_LABELS[group.kind]}</span>
                  <span className="wf-asset-section-count wf-num">{group.items.length}</span>
                </div>
              ) : null}
              <div className={`wf-asset-grid is-${group.kind}`}>
                {group.items.map((asset) => {
                  const isGenerating = asset.status === 'queued' || asset.status === 'processing'
                  const isUploadingThis = uploadingAssetId === asset.id
                  const isDragOverThis = dragOverAssetId === asset.id
                  const canDirectUpload = !isTrialView && Boolean(onUploadAssetImage)
                  const isFailed = asset.status === 'failed'
                  const sourceAsset = asset.sourceAssetId ? draftAssetById.get(asset.sourceAssetId) ?? null : null
                  const sourceHasImage = Boolean(asset.referenceImageUrl || sourceAsset?.imageUrl || sourceAsset?.storageKey)
                  const blockedBySource = Boolean(sourceAsset && !sourceHasImage)
                  const isAwaitingSource = Boolean(asset.awaitingSourceAsset && blockedBySource)
                  const consistencyHint = KIND_CONSISTENCY_HINTS[asset.kind]
                  const statusMeta = STATUS_LABELS[asset.status] || STATUS_LABELS.pending
                  const displayUrl = toCanvasDisplayImageUrl(asset.imageUrl || asset.storageKey || null, 960)
                  const isNeverGenerated = asset.status === 'pending' && !displayUrl && (!asset.versions || asset.versions.length === 0)
                  const isExpanded = expandedAssetId === asset.id
                  const promptLen = (asset.imagePrompt || '').length
                  const promptOverLimit = promptLen > ASSET_PROMPT_LIMIT

                  return (
                    <article
                      key={asset.id}
                      className={`wf-asset-card is-${asset.kind}${isGenerating || isAwaitingSource || isUploadingThis ? ' is-generating' : ''}${isFailed ? ' is-failed' : ''} ${aspectRatioClassFromValue(asset.aspectRatio)}`}
                    >
                      {/* Artwork Frame */}
                      <div
                        className={`wf-asset-frame${isDragOverThis ? ' is-dragover' : ''}`}
                        onDragEnter={(e) => {
                          if (!canDirectUpload || isGenerating || running || saving || Boolean(uploadingAssetId)) return
                          if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
                          e.preventDefault()
                          setDragOverAssetId(asset.id)
                        }}
                        onDragOver={(e) => {
                          if (!canDirectUpload || isGenerating || running || saving || Boolean(uploadingAssetId)) return
                          if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
                          e.preventDefault()
                          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
                          if (dragOverAssetId !== asset.id) setDragOverAssetId(asset.id)
                        }}
                        onDragLeave={(e) => {
                          if (dragOverAssetId !== asset.id) return
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setDragOverAssetId((cur) => (cur === asset.id ? null : cur))
                          }
                        }}
                        onDrop={(e) => {
                          if (!canDirectUpload || isGenerating || running || saving || Boolean(uploadingAssetId)) return
                          e.preventDefault()
                          setDragOverAssetId((cur) => (cur === asset.id ? null : cur))
                          const droppedFile = e.dataTransfer?.files?.[0]
                          if (droppedFile) void handleDirectUploadFile(asset, droppedFile)
                        }}
                      >
                        {displayUrl ? (
                          <MediaImage
                            src={displayUrl}
                            alt={asset.name}
                            className="wf-asset-img"
                          />
                        ) : isGenerating || isAwaitingSource || isUploadingThis ? (
                          <div className="wf-shimmer w-full h-full flex flex-col items-center justify-center gap-2">
                            <span className="wf-spinner" />
                            <span className="wf-asset-generating-text">
                              {isUploadingThis
                                ? '正在上传至项目资产库…'
                                : isAwaitingSource && sourceAsset
                                  ? `等待主体「${sourceAsset.name}」出图后自动图生图…`
                                  : '正在生成…'}
                            </span>
                          </div>
                        ) : (
                          <div className="wf-asset-placeholder">
                            <AppIcon
                              name={asset.kind === 'character' ? 'user' : asset.kind === 'location' ? 'image' : 'package'}
                              className="h-7 w-7 opacity-60"
                            />
                            <span title={isFailed ? asset.errorMessage || undefined : undefined}>
                              {isFailed
                                ? (simpleMode ? '没成功' : (asset.errorMessage || '出图失败，可改词重试'))
                                : blockedBySource && sourceAsset
                                  ? `需先生成主体图「${sourceAsset.name}」，再图生图${consistencyHint.short}`
                                  : (canDirectUpload ? '拖拽或直接上传图片' : '尚未生成参考图')}
                            </span>
                          </div>
                        )}

                        {isUploadingThis && displayUrl ? (
                          <div className="wf-asset-drop-hint is-uploading" aria-live="polite">
                            <span className="wf-spinner" />
                            <span>正在上传并存入项目资产库…</span>
                          </div>
                        ) : isDragOverThis ? (
                          <div className="wf-asset-drop-hint" aria-live="polite">
                            <AppIcon name="upload" className="h-5 w-5" />
                            <span>松开直接上传并存入项目资产库</span>
                          </div>
                        ) : null}

                        {asset.status !== 'ready' && asset.status !== 'pending' ? (
                          <span className={`wf-badge wf-asset-status ${statusMeta.tone}`}>
                            {isGenerating ? <span className="wf-spinner" style={{ width: 10, height: 10 }} /> : null}
                            <span>{statusMeta.label}</span>
                          </span>
                        ) : null}

                        {/* Scrim Overlay */}
                        <div className={`wf-asset-overlay${!displayUrl && !isGenerating && !isUploadingThis ? ' is-visible' : ''}`}>
                          {displayUrl && !isTrialView ? (
                            <button
                              type="button"
                              className="wf-asset-overlay-preview-btn"
                              data-expert-only
                              title="查看大图"
                              aria-label={`查看「${asset.name}」大图`}
                              onClick={() => setPreviewImageUrl(asset.imageUrl || asset.storageKey || displayUrl)}
                            >
                              <AppIcon name="eye" className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                          {!isTrialView ? (
                            <div className="wf-asset-overlay-actions">
                              {asset.kind === 'location' && displayUrl && onGenerateReverseAngle ? (
                                <button
                                  type="button"
                                  className="wf-asset-overlay-btn is-reverse-angle"
                                  data-testid="wf-asset-reverse-angle"
                                  disabled={isGenerating || generatingAssets || running || saving || Boolean(uploadingAssetId) || reverseGeneratingSourceId === asset.id}
                                  title="基于当前场景图生成对面视角的反打场景图（将新增反打场景卡供分镜 @引用）"
                                  onClick={() => void handleGenerateReverseAngle(asset)}
                                >
                                  {reverseGeneratingSourceId === asset.id
                                    ? <span className="wf-spinner" style={{ width: 11, height: 11 }} />
                                    : <AppIcon name="imageEdit" className="h-3 w-3" />}
                                  <span>生成反打图</span>
                                </button>
                              ) : null}
                              {simpleMode ? (
                                <button
                                  type="button"
                                  className="wf-asset-overlay-btn"
                                  data-testid="wf-asset-redo"
                                  disabled={isGenerating || isAwaitingSource || blockedBySource || generatingAssets || running || saving || isUploadingThis}
                                  title={blockedBySource && sourceAsset
                                    ? `请先生成主体图「${sourceAsset.name}」，变体必须基于主体图进行图生图以${consistencyHint.detail}`
                                    : sourceAsset
                                      ? `将基于「${sourceAsset.name}」进行图生图以${consistencyHint.detail}`
                                      : undefined}
                                  onClick={() => void handleSaveAndRegenerateSingle(asset.id)}
                                >
                                  <AppIcon name={isNeverGenerated ? 'sparkles' : 'refresh'} className="h-3 w-3" />
                                  {isAwaitingSource ? '等主体图' : blockedBySource ? '先出主图' : isNeverGenerated ? '生成' : '重做'}
                                </button>
                              ) : null}
                              {onUploadAssetImage ? (
                                <button
                                  type="button"
                                  className="wf-asset-overlay-btn is-direct-upload"
                                  data-testid="wf-asset-upload-image"
                                  disabled={isGenerating || running || saving || Boolean(uploadingAssetId)}
                                  title="一步直接上传本地图片并绑定，图片默认进入当前项目资产库"
                                  onClick={() => openDirectUploadPicker(asset)}
                                >
                                  {isUploadingThis
                                    ? <span className="wf-spinner" style={{ width: 11, height: 11 }} />
                                    : <AppIcon name="upload" className="h-3 w-3" />}
                                  <span>{isUploadingThis ? '上传中…' : '上传图片'}</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="wf-asset-overlay-btn"
                                disabled={isGenerating || running || saving || isUploadingThis}
                                title="从资产库已有素材中选择替换"
                                onClick={() => setPickerState({
                                  assetId: asset.id,
                                  assetName: asset.name,
                                  mode: 'image',
                                  kind: asset.kind,
                                })}
                              >
                                <AppIcon name="folderOpen" className="h-3 w-3" />资产库
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {/* Card Body */}
                      <div className="wf-asset-body">
                        <div className="wf-asset-head">
                          <div className="wf-asset-name" title={asset.name}>{asset.name}</div>
                          <span className="wf-asset-ratio wf-num" title="资产生图比例" data-expert-only>{asset.aspectRatio}</span>
                          {asset.versions && asset.versions.length > 0 ? (
                            <div className="wf-version-pills" aria-label="资产图片版本" data-expert-only>
                              {asset.versions.map((ver, vIdx) => {
                                const verStatusMeta = STATUS_LABELS[ver.status] || STATUS_LABELS.pending
                                const verGenerating = ver.status === 'queued' || ver.status === 'processing'
                                const selectable = isVersionSelectable(ver.status)
                                return (
                                  <button
                                    key={`${asset.id}-v${ver.versionIndex}-${vIdx}`}
                                    type="button"
                                    className={`wf-version-pill${asset.selectedVersionIndex === vIdx ? ' is-active' : ''}${ver.status === 'failed' ? ' is-failed' : ''}${!selectable ? ' is-disabled' : ''}`}
                                    disabled={isTrialView || !selectable}
                                    title={`${selectable ? `切换到版本 v${ver.versionIndex}` : `版本 v${ver.versionIndex} 尚不可选`}（${verStatusMeta.label}）`}
                                    onClick={() => void handleSafeBindAssetMaterial({ assetItemId: asset.id, selectVersionIndex: vIdx })}
                                  >
                                    {verGenerating ? (
                                      <span className="wf-spinner" style={{ width: 8, height: 8 }} />
                                    ) : (
                                      <span className={`wf-version-dot is-${ver.status}`} aria-hidden="true" />
                                    )}
                                    <span>v{ver.versionIndex}</span>
                                  </button>
                                )
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="wf-asset-desc" title={asset.description}>
                          {sourceAsset ? `[图生图 · 基于 ${sourceAsset.name}] ` : ''}
                          {asset.roleOrUsage ? `[${asset.roleOrUsage}] ` : ''}{asset.description}
                        </div>
                        {asset.aliases && asset.aliases.length > 0 ? (
                          <div className="wf-asset-aliases" title="分镜中可用 @别名 引用">
                            别名：{asset.aliases.join('、')}
                          </div>
                        ) : null}

                        {/* Character Voice Binding Row */}
                        {asset.kind === 'character' ? (
                          <div className="wf-asset-voice-row">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <AppIcon name="audioWave" className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">
                                {asset.voiceMaterialTitle || '未绑定角色音色'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {asset.voiceMaterialUrl ? (
                                <button
                                  type="button"
                                  className="wf-btn wf-btn-ghost wf-btn-xs"
                                  title="试听绑定音色"
                                  onClick={() => toggleVoicePreview(asset)}
                                >
                                  <AppIcon name={playingVoiceAssetId === asset.id ? 'pause' : 'play'} className="h-3 w-3" />
                                </button>
                              ) : null}
                              {!isTrialView ? (
                                <>
                                  <button
                                    type="button"
                                    className="wf-btn wf-btn-ghost wf-btn-xs"
                                    onClick={() => setPickerState({
                                      assetId: asset.id,
                                      assetName: asset.name,
                                      mode: 'audio',
                                      kind: asset.kind,
                                    })}
                                  >
                                    {asset.voiceMaterialId ? '换音色' : '绑定音色'}
                                  </button>
                                  {asset.voiceMaterialId ? (
                                    <button
                                      type="button"
                                      className="wf-btn wf-btn-ghost wf-btn-xs"
                                      aria-label="解绑音色"
                                      disabled={running || saving}
                                      onClick={() => {
                                        if (playingVoiceAssetId === asset.id) {
                                          audioRef.current?.pause()
                                          setPlayingVoiceAssetId(null)
                                        }
                                        void handleSafeBindAssetMaterial({ assetItemId: asset.id, clearVoice: true })
                                      }}
                                    >
                                      <AppIcon name="close" className="h-3 w-3" />
                                    </button>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        {/* Micro Toolbar */}
                        <div className="wf-asset-actions">
                          <div className="wf-asset-actions-main">
                            <button
                              type="button"
                              className="wf-btn wf-btn-ghost wf-btn-xs"
                              data-testid="wf-asset-edit-btn"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedAssetId((cur) => (cur === asset.id ? null : asset.id))}
                            >
                              <AppIcon name={isExpanded ? 'chevronUp' : 'edit'} className="h-3 w-3" />
                              <span>{isExpanded ? '收起' : '编辑'}</span>
                            </button>
                            {!isTrialView ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-xs"
                                data-expert-only
                                disabled={isGenerating || isAwaitingSource || blockedBySource || generatingAssets || isUploadingThis}
                                title={blockedBySource && sourceAsset
                                  ? `请先生成主体参考图「${sourceAsset.name}」，变体必须基于主体图走图生图以${consistencyHint.detail}`
                                  : sourceAsset
                                    ? `将以「${sourceAsset.name}」作为参考图进行图生图，${consistencyHint.detail}`
                                    : undefined}
                                onClick={() => void handleSaveAndRegenerateSingle(asset.id)}
                              >
                                <AppIcon name={isNeverGenerated ? 'sparkles' : 'refresh'} className="h-3 w-3" />
                                <span>{isAwaitingSource ? '待主体出图' : blockedBySource ? '需先出主图' : isNeverGenerated ? '生成' : '重画'}</span>
                              </button>
                            ) : null}
                            {!isTrialView && asset.kind === 'location' && displayUrl && onGenerateReverseAngle ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-xs"
                                data-testid="wf-asset-reverse-angle-bar"
                                disabled={isGenerating || generatingAssets || running || saving || reverseGeneratingSourceId === asset.id}
                                title="基于原场景参考图生成对面反打视角场景图"
                                onClick={() => void handleGenerateReverseAngle(asset)}
                              >
                                {reverseGeneratingSourceId === asset.id
                                  ? <span className="wf-spinner" style={{ width: 10, height: 10 }} />
                                  : <AppIcon name="imageEdit" className="h-3 w-3" />}
                                <span>反打图</span>
                              </button>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1">
                            {canManageSkills && onQuoteSnippet ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-xs wf-reveal"
                                data-expert-only
                                title="引用此资产提示词到 Skill 调优"
                                onClick={() => onQuoteSnippet({
                                  label: `S3 ${KIND_LABELS[asset.kind]} · ${asset.name}`,
                                  text: `${asset.name}（${asset.roleOrUsage}）\n描述：${asset.description}\n生图提示词：${asset.imagePrompt}`,
                                })}
                              >
                                <AppIcon name="sparkles" className="h-3 w-3" />调优
                              </button>
                            ) : null}
                            {!isTrialView ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-xs is-danger"
                                data-testid="wf-asset-delete-btn"
                                title="删除资产"
                                aria-label={`删除资产 ${asset.name}`}
                                disabled={running || saving || isGenerating || isUploadingThis}
                                onClick={() => void removeAssetItem(asset)}
                              >
                                <AppIcon name="trash" className="h-3 w-3" />
                                <span>删除</span>
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {/* Expandable Inline Prompt Editor */}
                        {isExpanded ? (
                          <div className="wf-asset-editor" data-testid="wf-asset-editor">
                            <div className="wf-field">
                              <label className="wf-label">资产类型</label>
                              <div className="wf-param-pills" role="group" aria-label="资产类型">
                                {(['character', 'location', 'prop'] as const).map((k) => (
                                  <button
                                    key={k}
                                    type="button"
                                    disabled={isTrialView}
                                    aria-pressed={asset.kind === k}
                                    data-testid={`wf-asset-edit-kind-${k}`}
                                    className={`wf-param-pill${asset.kind === k ? ' is-active' : ''}`}
                                    onClick={() => changeAssetKind(asset.id, k)}
                                  >
                                    {KIND_LABELS[k]}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="wf-field-row">
                              <div className="wf-field">
                                <label className="wf-label">资产名称</label>
                                <input
                                  className="wf-input wf-input-sm"
                                  aria-label="资产名称"
                                  value={asset.name}
                                  readOnly={isTrialView}
                                  onChange={(e) => updateAssetItem(asset.id, { name: e.target.value })}
                                />
                              </div>
                              <div className="wf-field">
                                <label className="wf-label">定位/用途</label>
                                <input
                                  className="wf-input wf-input-sm"
                                  aria-label="定位/用途"
                                  value={asset.roleOrUsage || ''}
                                  readOnly={isTrialView}
                                  placeholder="例：女主 / 核心道具"
                                  onChange={(e) => updateAssetItem(asset.id, { roleOrUsage: e.target.value })}
                                />
                              </div>
                            </div>
                            <div className="wf-field">
                              <label className="wf-label">别名（逗号分隔，用于分镜 @别名 或裸词自动绑定）</label>
                              <input
                                className="wf-input wf-input-sm"
                                aria-label="别名"
                                value={aliasDraftById[asset.id] ?? (asset.aliases || []).join(', ')}
                                readOnly={isTrialView}
                                placeholder="例：小满, 阿满"
                                onChange={(e) => {
                                  const raw = e.target.value
                                  setAliasDraftById((prev) => ({ ...prev, [asset.id]: raw }))
                                  updateAssetItem(asset.id, { aliases: parseAssetAliases(raw, asset.name) })
                                }}
                              />
                            </div>
                            <div className="wf-field">
                              <div className="flex items-center justify-between gap-2">
                                <label className="wf-label" style={{ marginBottom: 0 }}>单卡生图宽高比</label>
                                <span className="wf-num text-[11px] text-[var(--fos-text-4)]">
                                  {asset.aspectRatioCustomized ? `已自定义 ${asset.aspectRatio}` : `当前 ${asset.aspectRatio}`}
                                </span>
                              </div>
                              <div className="wf-cap-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                                {IMAGE_ASPECT_RATIO_VALUES.map((ratio) => {
                                  const active = asset.aspectRatio === ratio
                                  return (
                                    <button
                                      key={ratio}
                                      type="button"
                                      disabled={isTrialView}
                                      className={`wf-cap-chip wf-num${active ? ' is-active' : ''}`}
                                      onClick={() => updateAssetItem(asset.id, { aspectRatio: ratio, aspectRatioCustomized: true })}
                                    >
                                      {ratio}
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                            <div className="wf-field">
                              <label className="wf-label">主次关系（变体强制先出主体图再图生图）</label>
                              <select
                                className="wf-select wf-select-sm"
                                aria-label="主次关系"
                                value={asset.sourceAssetId || ''}
                                disabled={isTrialView}
                                onChange={(e) => {
                                  const nextSourceId = e.target.value || null
                                  updateAssetItem(asset.id, {
                                    sourceAssetId: nextSourceId,
                                    ...(nextSourceId ? {} : { awaitingSourceAsset: false }),
                                  })
                                }}
                              >
                                <option value="">主体资产（文生图独立定型）</option>
                                {(draft?.items || [])
                                  .filter((cand) => (
                                    cand.kind === asset.kind
                                    && cand.id !== asset.id
                                    && !wouldCreateSourceCycle(asset.id, cand.id, draftAssetById)
                                  ))
                                  .map((cand) => (
                                    <option key={cand.id} value={cand.id}>
                                      衍生变体 · 基于「{cand.name}」图生图（{consistencyHint.short}）
                                    </option>
                                  ))}
                              </select>
                            </div>
                            <div className="wf-field">
                              <label className="wf-label">外观/设定</label>
                              <textarea
                                className="wf-textarea"
                                aria-label="外观/设定"
                                rows={2}
                                value={asset.description}
                                readOnly={isTrialView}
                                onChange={(e) => updateAssetItem(asset.id, { description: e.target.value })}
                              />
                            </div>
                            <div className="wf-field">
                              <div className="flex items-center justify-between gap-2">
                                <label className="wf-label" style={{ marginBottom: 0 }}>生图提示词</label>
                                <span className={`wf-num text-[11px] font-semibold ${promptOverLimit ? 'text-[var(--fos-danger-text)]' : 'text-[var(--fos-text-4)]'}`}>
                                  {promptLen} / {ASSET_PROMPT_LIMIT}
                                </span>
                              </div>
                              <textarea
                                className="wf-textarea"
                                aria-label="生图提示词"
                                rows={4}
                                value={asset.imagePrompt}
                                readOnly={isTrialView}
                                onChange={(e) => updateAssetItem(asset.id, { imagePrompt: e.target.value })}
                              />
                              {promptOverLimit && !isTrialView ? (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="wf-field-hint">超出 900 字安全上限，生成时会自动裁剪</span>
                                  <button
                                    type="button"
                                    className="wf-btn wf-btn-warning wf-btn-xs"
                                    onClick={() => updateAssetItem(asset.id, {
                                      imagePrompt: clampImagePrompt(asset.imagePrompt, ASSET_PROMPT_LIMIT),
                                    })}
                                  >
                                    一键裁剪
                                  </button>
                                </div>
                              ) : null}
                            </div>
                            {!isTrialView ? (
                              <div className="wf-asset-editor-foot">
                                <button
                                  type="button"
                                  className="wf-btn wf-btn-danger wf-btn-xs"
                                  data-testid="wf-asset-editor-delete"
                                  disabled={saving || running || generatingAssets || isGenerating || isUploadingThis}
                                  onClick={() => void removeAssetItem(asset)}
                                >
                                  <AppIcon name="trash" className="h-3 w-3" />
                                  <span>删除资产</span>
                                </button>
                                <div className="wf-asset-editor-foot-right">
                                  <button
                                    type="button"
                                    className={`wf-btn ${dirty ? 'wf-btn-stage' : 'wf-btn-ghost'} wf-btn-xs`}
                                    data-testid="wf-asset-editor-save"
                                    disabled={saving || running}
                                    onClick={() => void handleSave()}
                                  >
                                    {saving ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3 w-3" />}
                                    <span>{saving ? '保存中…' : '保存修改'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'} wf-btn-xs`}
                                    disabled={isGenerating || isAwaitingSource || blockedBySource || generatingAssets || isUploadingThis}
                                    title={blockedBySource && sourceAsset
                                      ? `请先生成主体参考图「${sourceAsset.name}」，变体必须基于主体图走图生图以${consistencyHint.detail}`
                                      : undefined}
                                    onClick={() => void handleSaveAndRegenerateSingle(asset.id)}
                                  >
                                    <AppIcon name="sparkles" className="h-3 w-3" />
                                    {isAwaitingSource ? '等待主体出图' : blockedBySource ? '需先出主体图' : isNeverGenerated ? '保存并生成此卡' : '保存并重画此卡'}
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </article>
                  )
                })}
                {!isTrialView && activeTab !== 'all' ? (
                  <button
                    type="button"
                    className="wf-asset-add-tile"
                    disabled={running || generatingAssets}
                    onClick={() => openAddModal()}
                  >
                    <AppIcon name="plus" className="h-4 w-4" />
                    <span>{addLabel}</span>
                  </button>
                ) : null}
              </div>
              {!isTrialView && activeTab === 'all' ? (
                <button
                  type="button"
                  className="wf-add-row"
                  disabled={running || generatingAssets}
                  onClick={() => openAddModal(group.kind)}
                >
                  <AppIcon name="plus" className="h-3.5 w-3.5" />新增{KIND_LABELS[group.kind]}
                </button>
              ) : null}
            </section>
          ))}
          {!isTrialView && activeTab === 'all' && assetGroups.length < 3 ? (
            <button
              type="button"
              className="wf-add-row"
              disabled={running || generatingAssets}
              onClick={() => openAddModal()}
            >
              <AppIcon name="plus" className="h-3.5 w-3.5" />新增其他类型资产
            </button>
          ) : null}
        </>
      )}

      {/* Hidden native image picker for 1-step direct upload to current project's asset library */}
      {!isTrialView && onUploadAssetImage ? (
        <input
          ref={directUploadInputRef}
          type="file"
          accept={S3_DIRECT_IMAGE_ACCEPT}
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          data-testid="wf-asset-direct-upload-input"
          onChange={handleDirectUploadInputChange}
        />
      ) : null}

      {/* Fullscreen Image Preview (Portalled via ViewportDialogLayer to escape .fos-app zoom) */}
      {previewImageUrl ? (
        <ViewportDialogLayer>
          <ImagePreviewModal imageUrl={previewImageUrl} onClose={() => setPreviewImageUrl(null)} />
        </ViewportDialogLayer>
      ) : null}

      {/* Material Picker for Image Replacement or Character Voice Binding */}
      {pickerState ? (
        <MaterialPickerDialog
          projectId={projectId}
          type={pickerState.mode}
          assetCategory={pickerState.mode === 'image' ? toStage3MaterialAssetCategory(pickerState.kind) : undefined}
          title={
            pickerState.mode === 'image'
              ? `替换「${pickerState.assetName}」参考图`
              : `为角色「${pickerState.assetName}」绑定音色`
          }
          onSelect={(mat) => void handleMaterialSelected(mat)}
          onClose={() => setPickerState(null)}
        />
      ) : null}

      {/* Manual Add Asset Modal (Portalled via ViewportDialogLayer) */}
      {addModalNode}
    </div>
  )
})
