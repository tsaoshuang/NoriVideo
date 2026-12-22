'use client'

import { BoardDiagnostics } from './BoardDiagnostics'
import { boardTimelines } from '@/lib/batch-workflow/board-source'
import { BoardModeControl } from './BoardModeControl'
import { boardKey, currentBoardWarnings, patchedShots, readyEdits } from '@/lib/batch-workflow/board-direction'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon, Maximize2 } from '@/components/ui/icons'
import { ViewportPopover } from '@/components/ui/viewport-popover'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { MediaImage } from '@/components/media/MediaImage'
import {
  MentionPromptEditor,
  type MentionPromptAsset,
} from '@/components/frameos/materials/MentionPromptEditor'
import { confirmAction } from '@/lib/ui/feedback'
import { toCanvasDisplayImageUrl } from '@/lib/media/image-url'
import {
  reconcileShotAssetMentions,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type StoryboardArtifact,
  type StoryboardShotItem,
  type StoryboardStageParams,
  type VideoInputMode,
  type WorkflowAssetItem,
  type WorkflowAssetKind,
  type WorkflowModelConfig,
} from '@/lib/batch-workflow/types'
import {
  buildMaxShotDurationCapOptions,
  clampDurationSec,
  isAssetChipBound,
  normalizeDurationBounds,
  resolveDefaultMaxShotDurationCap,
  trySave,
} from './_helpers'
import {
  adaptStoryboardArtifactToCapabilities,
  analyzeStoryboardModelCompatibility,
  buildShotDurationOptionsForCapabilities,
  clampShotDurationForCapabilities,
  isDiscreteDurationOptions,
  normalizeStoryboardInputMode,
  resolveVideoDisplayName,
  VIDEO_INPUT_MODE_OPTIONS,
  type NamedVideoModelLike,
} from './video-model-helpers'
import { useStuckToolbar } from './useStuckToolbar'
import { scrollParamsBarIntoView, useRegenSignal } from './useRegenSignal'
import { LlmStageProgress, SaveState, StageCostMeta, type StageCostInfo } from './StageProgress'
import { resolveStageQcReport } from '../workflow-client-utils'
import { DEFAULT_STAGE_SECONDS } from '@/lib/batch-workflow/progress-estimate'

export interface StoryboardVideoCapabilities {
  supportsFirstLastFrame: boolean
  supportsFirstFrame?: boolean
  minDurationSec: number
  maxDurationSec: number
  durationOptions?: number[]
}

import { requiresPacingReview } from '@/lib/batch-workflow/shot-refinement'
import { mergeKey } from '@/lib/batch-workflow/board-merge'
import { BoardPacingPanel, type PacingControl } from '../BoardPacingPanel'
import { RefinementPanel, type RefinementControl } from '../RefinementPanel'

export interface Stage4StoryboardViewProps {
  pacingControl?: PacingControl
  refinement?: RefinementControl
  item: BatchItemDTO
  assetsArtifact: AssetsArtifact | null
  hasUpstreamScript: boolean
  artifact: StoryboardArtifact | null
  modelConfig: WorkflowModelConfig
  videoModels?: readonly NamedVideoModelLike[]
  modelDisplayNames?: Readonly<Record<string, string>> | null
  videoCapabilities: StoryboardVideoCapabilities
  isTrialView: boolean
  stageState: BatchStageState
  stageParams?: StoryboardStageParams
  running: boolean
  elapsedSeconds?: number
  expectedSeconds?: number
  cost?: StageCostInfo | null
  saving: boolean
  draftSyncNonce?: number
  canManageSkills: boolean
  onRunStage: (paramsOverride: StoryboardStageParams, forceRerun?: boolean) => Promise<void>
  onUpdateModelConfig: (patch: Partial<WorkflowModelConfig>) => Promise<void>
  onUpdateStageParams?: (patch: Partial<StoryboardStageParams>) => Promise<void>
  onSaveDraft: (edited: StoryboardArtifact) => Promise<void>
  onApproveAndNext: (edited: StoryboardArtifact) => Promise<void | boolean>
  onRegisterGetDraft?: (getter: (() => StoryboardArtifact | null) | null) => void
  onDirtyChange?: (dirty: boolean) => void
  onQuoteSnippet?: (snippet: { label: string; text: string }) => void
  onJumpToAssets?: () => void
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void
  /** Optional flush hook supplied by parent (D). */
  onFlushBeforeRun?: () => Promise<void> | void
  regenSignal?: number
  simpleMode?: boolean
  hasBottomActionBar?: boolean
}

const KIND_LABELS: Record<WorkflowAssetKind, string> = {
  character: '角色',
  location: '场景',
  prop: '物品',
}

function isAssetImageReady(asset: WorkflowAssetItem): boolean {
  return (asset.status === 'ready' || asset.status === 'reused') && Boolean(asset.materialId)
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripAssetMentionTokens(
  prompt: string,
  asset: Pick<WorkflowAssetItem, 'id' | 'name' | 'aliases'>,
  allAssets: readonly Pick<WorkflowAssetItem, 'id' | 'name' | 'aliases'>[] = [],
): string {
  const otherLongerNames = allAssets
    .filter((other) => other.id !== asset.id)
    .flatMap((other) => [other.name, ...(Array.isArray(other.aliases) ? other.aliases : [])])
    .map((t) => (typeof t === 'string' ? t.trim().toLowerCase() : ''))
    .filter(Boolean)
  const tokens = [asset.name, ...(Array.isArray(asset.aliases) ? asset.aliases : [])]
    .map((t) => (typeof t === 'string' ? t.trim() : ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  let next = prompt
  for (const token of tokens) {
    const tokenLower = token.toLowerCase()
    const extendingPrefixes = otherLongerNames.filter(
      (other) => other.length > tokenLower.length && other.startsWith(tokenLower),
    )
    const lookaheadSuffixes = extendingPrefixes.map((other) => escapeRegExp(other.slice(tokenLower.length)))
    const isAsciiWord = /[a-z0-9_]$/i.test(token)
    const boundary = [
      ...(isAsciiWord ? ['[a-z0-9_]'] : []),
      ...lookaheadSuffixes,
    ]
    const guard = boundary.length > 0 ? `(?!${boundary.join('|')})` : ''
    const re = new RegExp(`@${escapeRegExp(token)}${guard}(?:\\s+)?`, 'gi')
    next = next.replace(re, '')
  }
  return next.replace(/[ \t]{2,}/g, ' ').trimStart()
}

function recomputeStoryboardTotals(artifact: StoryboardArtifact): StoryboardArtifact {
  const normalizedShots = artifact.shots.map((shot, idx) => ({
    ...shot,
    shotIndex: idx + 1,
  }))
  const totalDurationSec = normalizedShots.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0)
  return {
    ...artifact,
    shots: normalizedShots,
    totalDurationSec,
  }
}

/** Parses and clamps a saved S4 max-shot ceiling against the current video model's bounds. */
function parseStage4SavedDurationCap(
  rawCap: number | null | undefined,
  modelBounds: { min: number; max: number },
  presetSet: ReadonlySet<number>,
): { nextCap: number | null; isCustom: boolean; inputValue: string } {
  if (typeof rawCap !== 'number' || !Number.isFinite(rawCap) || rawCap <= 0) {
    return { nextCap: null, isCustom: false, inputValue: '' }
  }
  const clamped = clampDurationSec(Math.round(rawCap), modelBounds)
  const isCustom = !presetSet.has(clamped)
  return { nextCap: clamped, isCustom, inputValue: isCustom ? String(clamped) : '' }
}

export const Stage4StoryboardView = memo(function Stage4StoryboardView({
  refinement,
  pacingControl,
  item,
  assetsArtifact,
  hasUpstreamScript,
  artifact,
  modelConfig,
  videoModels,
  modelDisplayNames,
  videoCapabilities,
  isTrialView,
  stageState,
  stageParams,
  running,
  elapsedSeconds = 0,
  expectedSeconds = DEFAULT_STAGE_SECONDS.storyboard,
  cost,
  saving,
  draftSyncNonce = 0,
  canManageSkills,
  onRunStage,
  onUpdateModelConfig,
  onUpdateStageParams,
  onSaveDraft,
  onApproveAndNext,
  onRegisterGetDraft,
  onDirtyChange,
  onQuoteSnippet,
  onJumpToAssets,
  onNotify,
  onFlushBeforeRun,
  regenSignal,
  simpleMode = false,
  hasBottomActionBar = false,
}: Stage4StoryboardViewProps) {
  const [pacingBusy, setPacingBusy] = useState(false)
  const [draft, setDraft] = useState<StoryboardArtifact | null>(artifact)
  const [dirty, setDirty] = useState(false)
  const [stageError, setStageError] = useState<{ kind: 'save' | 'run'; message: string } | null>(null)
  const setSaveError = useCallback((message: string | null) => {
    setStageError(message ? { kind: 'save', message } : null)
  }, [])
  const rerunPending = useRef(false)
  const [filmstripMode, setFilmstripMode] = useState(false)
  const [regenOpen, setRegenOpen] = useState(false)
  useRegenSignal(regenSignal, () => { setRegenOpen(true); scrollParamsBarIntoView() })
  const [toolbarRef, toolbarStuck] = useStuckToolbar()
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null)
  const [expandedAdvancedShotId, setExpandedAdvancedShotId] = useState<string | null>(null)
  const [promptModalShotId, setPromptModalShotId] = useState<string | null>(null)
  const [assetPickerShotIdx, setAssetPickerShotIdx] = useState<number | null>(null)
  const shotCounterRef = useRef(0)
  const assetPickerAnchorRef = useRef<HTMLButtonElement | null>(null)
  const [assetPickerQuery, setAssetPickerQuery] = useState('')
  const [assetPickerKind, setAssetPickerKind] = useState<'all' | WorkflowAssetKind>('all')
  const [assetPickerReadyOnly, setAssetPickerReadyOnly] = useState(false)
  const [adjustOpenIds, setAdjustOpenIds] = useState<ReadonlySet<string>>(() => new Set())
  const toggleAdjust = useCallback((shotId: string) => {
    setAdjustOpenIds((current) => {
      const next = new Set(current)
      if (next.has(shotId)) next.delete(shotId)
      else next.add(shotId)
      return next
    })
  }, [])

  const modelDurationBounds = useMemo(() => normalizeDurationBounds({
    min: videoCapabilities.minDurationSec,
    max: videoCapabilities.maxDurationSec,
  }), [videoCapabilities.maxDurationSec, videoCapabilities.minDurationSec])

  const defaultCapSec = useMemo(
    () => resolveDefaultMaxShotDurationCap(modelDurationBounds),
    [modelDurationBounds],
  )

  const presetCapOptions = useMemo(
    () => buildMaxShotDurationCapOptions(modelDurationBounds),
    [modelDurationBounds],
  )
  const presetCapSet = useMemo(() => new Set(presetCapOptions), [presetCapOptions])

  const initialCapState = parseStage4SavedDurationCap(stageParams?.maxShotDurationSec, modelDurationBounds, presetCapSet)
  const [savedCapSec, setSavedCapSec] = useState<number | null>(initialCapState.nextCap)
  const [customCapOpen, setCustomCapOpen] = useState<boolean>(initialCapState.isCustom)
  const [customCapInput, setCustomCapInput] = useState<string>(initialCapState.inputValue)
  const customCapInputRef = useRef<HTMLInputElement | null>(null)
  const prevPropCapRef = useRef<number | null | undefined>(stageParams?.maxShotDurationSec)
  const prevModelMaxRef = useRef<number>(modelDurationBounds.max)

  const effectiveMaxShotDurationSec = useMemo(() => {
    if (customCapOpen) {
      const trimmed = customCapInput.trim()
      if (trimmed) {
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && parsed > 0) {
          return clampDurationSec(Math.round(parsed), modelDurationBounds)
        }
      }
    }
    return resolveDefaultMaxShotDurationCap(modelDurationBounds, savedCapSec)
  }, [customCapInput, customCapOpen, modelDurationBounds, savedCapSec])

  const durationBounds = useMemo(() => ({
    min: modelDurationBounds.min,
    max: effectiveMaxShotDurationSec,
  }), [effectiveMaxShotDurationSec, modelDurationBounds.min])

  const isUsingCustomCap = useMemo(
    () => customCapOpen || !presetCapSet.has(effectiveMaxShotDurationSec),
    [customCapOpen, effectiveMaxShotDurationSec, presetCapSet],
  )

  const [customInstruction, setCustomInstruction] = useState<string>(stageParams?.customInstruction || '')

  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const prevScopeRef = useRef<{ itemId: string; isTrialView: boolean }>({
    itemId: item.id,
    isTrialView,
  })
  const [mergePending, setMergePending] = useState(false)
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
    }
  }, [artifact, draftSyncNonce, isTrialView, item.id, running])

  useEffect(() => {
    onDirtyChange?.(dirty && !isTrialView)
  }, [dirty, isTrialView, onDirtyChange])

  useEffect(() => () => {
    onDirtyChange?.(false)
  }, [onDirtyChange])

  const prevItemIdRef = useRef(item.id)
  useEffect(() => {
    if (prevItemIdRef.current !== item.id) {
      prevItemIdRef.current = item.id
      setSaveError(null)
      setRegenOpen(false)
      setSelectedShotId(null)
      setExpandedAdvancedShotId(null)
      setPromptModalShotId(null)
      setAssetPickerShotIdx(null)
      setAdjustOpenIds(new Set())
      setCustomInstruction(stageParams?.customInstruction || '')
      prevPropCapRef.current = stageParams?.maxShotDurationSec
      const nextCapState = parseStage4SavedDurationCap(stageParams?.maxShotDurationSec, modelDurationBounds, presetCapSet)
      setSavedCapSec(nextCapState.nextCap)
      setCustomCapOpen(nextCapState.isCustom)
      setCustomCapInput(nextCapState.inputValue)
    }
  }, [
    item.id,
    modelDurationBounds,
    presetCapSet,
    stageParams?.customInstruction,
    stageParams?.maxShotDurationSec,
  ])

  useEffect(() => {
    if (stageParams?.customInstruction !== undefined) setCustomInstruction(stageParams.customInstruction)
    if (stageParams?.maxShotDurationSec !== prevPropCapRef.current) {
      prevPropCapRef.current = stageParams?.maxShotDurationSec
      const nextCapState = parseStage4SavedDurationCap(stageParams?.maxShotDurationSec, modelDurationBounds, presetCapSet)
      setSavedCapSec(nextCapState.nextCap)
      setCustomCapOpen(nextCapState.isCustom)
      setCustomCapInput(nextCapState.inputValue)
    }
  }, [modelDurationBounds, presetCapSet, stageParams?.customInstruction, stageParams?.maxShotDurationSec])

  useEffect(() => {
    if (prevModelMaxRef.current === modelDurationBounds.max) return
    prevModelMaxRef.current = modelDurationBounds.max
    setSavedCapSec((prev) => {
      if (prev === null) return null
      return clampDurationSec(prev, modelDurationBounds)
    })
    if (customCapOpen) {
      const parsed = Number(customCapInput.trim())
      if (Number.isFinite(parsed) && parsed > modelDurationBounds.max) {
        const clamped = clampDurationSec(Math.round(parsed), modelDurationBounds)
        setSavedCapSec(clamped)
        if (presetCapSet.has(clamped)) {
          setCustomCapOpen(false)
          setCustomCapInput('')
        } else {
          setCustomCapInput(String(clamped))
        }
      }
    }
  }, [customCapInput, customCapOpen, modelDurationBounds, presetCapSet])

  const draftRef = useRef<StoryboardArtifact | null>(draft)
  draftRef.current = draft
  const draftVersionRef = useRef(0)
  const commitDirtySuccess = useCallback((version: number) => {
    if (draftVersionRef.current === version) setDirty(false)
  }, [])

  const supportsFirstFrame = videoCapabilities.supportsFirstFrame !== false
  const supportsFirstLastFrame = Boolean(videoCapabilities.supportsFirstLastFrame && supportsFirstFrame)
  const liveVideoModelName = resolveVideoDisplayName(modelConfig.videoModelKey, videoModels, modelDisplayNames)
  const liveAspectRatio = modelConfig.videoAspectRatio || draft?.aspectRatio || item.inputPayload.aspectRatio || '9:16'

  const stage3Assets = useMemo(() => assetsArtifact?.items || [], [assetsArtifact?.items])
  const stage3AssetById = useMemo(
    () => new Map(stage3Assets.map((a) => [a.id, a])),
    [stage3Assets],
  )

  const ungeneratedReferencedAssets = useMemo(() => {
    if (!draft || stage3Assets.length === 0) return [] as WorkflowAssetItem[]
    const missing: WorkflowAssetItem[] = []
    const seen = new Set<string>()
    for (const shot of draft.shots) {
      for (const id of shot.referencedAssetIds || []) {
        if (seen.has(id)) continue
        const asset = stage3AssetById.get(id)
        if (asset && !isAssetImageReady(asset)) {
          seen.add(id)
          missing.push(asset)
        }
      }
    }
    return missing
  }, [draft, stage3AssetById, stage3Assets.length])

  const assetKindCounts = useMemo(() => {
    const counts = { character: 0, location: 0, prop: 0 }
    for (const asset of stage3Assets) {
      if (asset.kind === 'character') counts.character += 1
      else if (asset.kind === 'location') counts.location += 1
      else counts.prop += 1
    }
    return counts
  }, [stage3Assets])

  const filteredPickerAssets = useMemo(() => {
    const q = assetPickerQuery.trim().toLowerCase()
    return stage3Assets.filter((asset) => {
      if (assetPickerKind !== 'all' && asset.kind !== assetPickerKind) return false
      if (assetPickerReadyOnly && !isAssetImageReady(asset)) return false
      if (!q) return true
      return (
        asset.name.toLowerCase().includes(q)
        || (asset.roleOrUsage || '').toLowerCase().includes(q)
        || (asset.description || '').toLowerCase().includes(q)
        || (asset.aliases || []).some((al) => al.toLowerCase().includes(q))
      )
    })
  }, [assetPickerKind, assetPickerQuery, assetPickerReadyOnly, stage3Assets])

  const stage3AliasNames = useMemo(() => {
    const names: string[] = []
    for (const asset of stage3Assets) {
      if (Array.isArray(asset.aliases)) {
        for (const alias of asset.aliases) {
          if (alias && alias.trim()) names.push(alias.trim())
        }
      }
    }
    return names
  }, [stage3Assets])

  const mentionAssets: MentionPromptAsset[] = useMemo(() => (
    stage3Assets.map((asset) => ({
      id: asset.id,
      name: asset.name,
      imageUrl: asset.imageUrl || asset.storageKey || null,
      mediaType: 'image' as const,
      description: `${KIND_LABELS[asset.kind]} · ${isAssetImageReady(asset) ? (asset.roleOrUsage || asset.description) : '未出图 · 建议先返回第 3 步出图'}`,
      category: asset.kind,
      materialId: asset.materialId || null,
    }))
  ), [stage3Assets])

  const currentStageParams: StoryboardStageParams = useMemo(() => ({
    maxShotDurationSec: !customCapOpen && savedCapSec === null ? null : effectiveMaxShotDurationSec,
    ...(customInstruction.trim() ? { customInstruction: customInstruction.trim() } : {}),
  }), [customCapOpen, customInstruction, effectiveMaxShotDurationSec, savedCapSec])

  const overCapShotCount = useMemo(
    () => (draft?.shots || []).filter((s) => Number(s.durationSec) > durationBounds.max).length,
    [draft?.shots, durationBounds.max],
  )

  const modelCompat = useMemo(() => (
    draft
      ? analyzeStoryboardModelCompatibility(draft.shots, modelDurationBounds, {
        supportsFirstFrame,
        supportsFirstLastFrame,
        durationOptions: videoCapabilities.durationOptions,
      })
      : { incompatibleDurationCount: 0, incompatibleInputModeCount: 0, totalIncompatibleShotCount: 0 }
  ), [draft, modelDurationBounds, supportsFirstFrame, supportsFirstLastFrame, videoCapabilities.durationOptions])

  const adaptDraftShotsToVideoModel = useCallback(() => {
    if (isTrialView || !draft) return
    setDraft(adaptStoryboardArtifactToCapabilities(draft, modelConfig, modelDurationBounds, {
      supportsFirstFrame,
      supportsFirstLastFrame,
      durationOptions: videoCapabilities.durationOptions,
    }))
    draftVersionRef.current += 1
    setDirty(true)
    onNotify?.('已按当前视频模型适配分镜参数，保存后生效', 'info')
  }, [
    draft,
    isTrialView,
    modelConfig,
    modelDurationBounds,
    onNotify,
    supportsFirstFrame,
    supportsFirstLastFrame,
    videoCapabilities.durationOptions,
  ])

  const clampDraftShotsToCap = useCallback(() => {
    if (isTrialView || !draft) return
    const nextShots = draft.shots.map((shot) => ({
      ...shot,
      durationSec: clampDurationSec(shot.durationSec, durationBounds),
    }))
    setDraft(recomputeStoryboardTotals({ ...draft, allowedDurationRange: durationBounds, shots: nextShots }))
    draftVersionRef.current += 1
    setDirty(true)
  }, [draft, durationBounds, isTrialView])

  const applyPresetCap = useCallback((cap: number) => {
    if (isTrialView) return
    setCustomCapOpen(false)
    setCustomCapInput('')
    const clamped = clampDurationSec(Math.round(cap), modelDurationBounds)
    setSavedCapSec(clamped)
    void onUpdateStageParams?.({ maxShotDurationSec: clamped }).catch(() => {})
  }, [isTrialView, modelDurationBounds, onUpdateStageParams])

  const commitCustomCapInput = useCallback(() => {
    if (isTrialView) return
    const trimmed = customCapInput.trim()
    if (!trimmed) {
      setCustomCapOpen(false)
      setCustomCapInput('')
      setSavedCapSec(null)
      void onUpdateStageParams?.({ maxShotDurationSec: null }).catch(() => {})
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCustomCapOpen(false)
      setCustomCapInput('')
      setSavedCapSec(null)
      void onUpdateStageParams?.({ maxShotDurationSec: null }).catch(() => {})
      return
    }
    const clamped = clampDurationSec(Math.round(parsed), modelDurationBounds)
    if (Math.round(parsed) > modelDurationBounds.max) {
      onNotify?.(`单镜上限不能超过当前视频模型上限 ${modelDurationBounds.max}s，已自动设为 ${clamped}s`, 'info')
    }
    setSavedCapSec(clamped)
    setCustomCapInput(String(clamped))
    void onUpdateStageParams?.({ maxShotDurationSec: clamped }).catch(() => {})
  }, [customCapInput, isTrialView, modelDurationBounds, onNotify, onUpdateStageParams])

  const normalizeForSave = useCallback((source: StoryboardArtifact): StoryboardArtifact => (
    recomputeStoryboardTotals({
      ...source,
      aspectRatio: modelConfig.videoAspectRatio || source.aspectRatio,
      videoModelKey: modelConfig.videoModelKey || source.videoModelKey,
      supportsFirstLastFrame,
      allowedDurationRange: durationBounds,
      shots: source.shots.map((shot) => ({
        ...shot,
        durationSec: clampShotDurationForCapabilities(
          shot.durationSec,
          durationBounds,
          videoCapabilities.durationOptions,
        ),
        inputMode: normalizeStoryboardInputMode(shot.inputMode, {
          supportsFirstFrame,
          supportsFirstLastFrame,
        }),
      })),
    })
  ), [
    durationBounds,
    modelConfig.videoAspectRatio,
    modelConfig.videoModelKey,
    supportsFirstFrame,
    supportsFirstLastFrame,
    videoCapabilities.durationOptions,
  ])

  useEffect(() => {
    if (!onRegisterGetDraft) return
    onRegisterGetDraft(() => (draftRef.current ? normalizeForSave(draftRef.current) : null))
    return () => onRegisterGetDraft(null)
  }, [normalizeForSave, onRegisterGetDraft])

  const totalDurationSec = useMemo(() => (
    draft ? draft.shots.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0) : 0
  ), [draft])

  const updateShot = (index: number, patch: Partial<StoryboardShotItem>) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextShots = prev.shots.map((sh, idx) => (idx === index ? { ...sh, ...patch } : sh))
      return recomputeStoryboardTotals({ ...prev, shots: nextShots })
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const toggleAssetBinding = (shotIndex: number, asset: WorkflowAssetItem) => {
    if (isTrialView || !draft) return
    const shot = draft.shots[shotIndex]
    if (!shot) return
    const alreadyBound = isAssetChipBound(shot, asset)
    let nextIds: string[]
    let nextNames: string[]
    let nextPrompt = shot.videoPrompt
    if (alreadyBound) {
      nextPrompt = stripAssetMentionTokens(nextPrompt, asset, stage3Assets)
      nextIds = shot.referencedAssetIds.filter((id) => id !== asset.id)
      nextNames = shot.referencedAssetNames.filter((name) => name !== asset.name)
    } else {
      nextIds = Array.from(new Set([...(shot.referencedAssetIds || []), asset.id]))
      nextNames = Array.from(new Set([...(shot.referencedAssetNames || []), asset.name]))
      const token = `@${asset.name}`
      const alreadyMentioned = reconcileShotAssetMentions(nextPrompt, stage3Assets).referencedAssetIds.includes(asset.id)
      if (!alreadyMentioned) {
        nextPrompt = nextPrompt.trim() ? `${token} ${nextPrompt}` : `${token} `
      }
    }
    updateShot(shotIndex, {
      referencedAssetIds: nextIds,
      referencedAssetNames: nextNames,
      videoPrompt: nextPrompt,
    })
  }

  const handlePromptChange = (shotIndex: number, nextVal: string) => {
    if (isTrialView) return
    const reconciled = reconcileShotAssetMentions(nextVal, stage3Assets)
    updateShot(shotIndex, {
      videoPrompt: nextVal,
      referencedAssetIds: reconciled.referencedAssetIds,
      referencedAssetNames: reconciled.referencedAssetNames,
    })
  }

  const handleMentionSelectAsset = (shotIndex: number, asset: MentionPromptAsset, nextValue?: string) => {
    if (isTrialView || !draft || !asset.id) return
    const shot = draft.shots[shotIndex]
    if (!shot) return
    const promptToScan = typeof nextValue === 'string' ? nextValue : shot.videoPrompt
    const reconciled = reconcileShotAssetMentions(promptToScan, stage3Assets)
    const nextIds = reconciled.referencedAssetIds.includes(asset.id)
      ? reconciled.referencedAssetIds
      : [...reconciled.referencedAssetIds, asset.id]
    const nextNames = Array.from(new Set([...reconciled.referencedAssetNames, asset.name]))
    updateShot(shotIndex, {
      ...(typeof nextValue === 'string' ? { videoPrompt: nextValue } : {}),
      referencedAssetIds: nextIds,
      referencedAssetNames: nextNames,
    })
  }

  const moveShot = (index: number, delta: -1 | 1) => {
    if (isTrialView || !draft) return
    const target = index + delta
    if (target < 0 || target >= draft.shots.length) return
    const nextShots = [...draft.shots]
    const [moved] = nextShots.splice(index, 1)
    nextShots.splice(target, 0, moved)
    setAssetPickerShotIdx(null)
    setDraft(recomputeStoryboardTotals({ ...draft, shots: nextShots }))
    draftVersionRef.current += 1
    setDirty(true)
  }

  useEffect(() => {
    if (!promptModalShotId) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[role="listbox"]')) return
      setPromptModalShotId(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promptModalShotId])

  const createEmptyStoryboardArtifact = (): StoryboardArtifact => ({
    aspectRatio: modelConfig.videoAspectRatio || item.inputPayload.aspectRatio || '9:16',
    totalDurationSec: 0,
    pacingStyle: '手动编排',
    videoModelKey: modelConfig.videoModelKey,
    supportsFirstLastFrame,
    allowedDurationRange: durationBounds,
    shots: [],
  })

  const buildInsertedShot = (
    shotId: string,
    position: number,
    existingShots: readonly StoryboardShotItem[],
  ): StoryboardShotItem => {
    const defaultDur = clampDurationSec(10, durationBounds)
    const prevShot = position > 0 ? existingShots[position - 1] : undefined
    const nextShot = existingShots[position]
    const contextShot = prevShot || nextShot
    const sceneIndex = contextShot?.sceneIndex && Number.isFinite(contextShot.sceneIndex)
      ? contextShot.sceneIndex
      : Math.max(1, position + 1)
    const rawPrevIds = prevShot?.referencedAssetIds || []
    const validPrevIds = rawPrevIds.filter((id) => stage3AssetById.size === 0 || stage3AssetById.has(id))
    const validPrevNames = validPrevIds
      .map((id) => {
        const fromS3 = stage3AssetById.get(id)?.name
        if (fromS3) return fromS3
        const rawIdx = rawPrevIds.indexOf(id)
        return rawIdx >= 0 ? prevShot?.referencedAssetNames?.[rawIdx] : undefined
      })
      .filter((name): name is string => Boolean(name))
    return {
      shotId,
      shotIndex: position + 1,
      sceneIndex,
      title: `新增分镜 ${position + 1}`,
      durationSec: defaultDur,
      shotType: '中景',
      cameraMovement: '固定镜头',
      visualDescription: '',
      firstFramePrompt: '',
      videoPrompt: '',
      referencedAssetIds: validPrevIds,
      referencedAssetNames: validPrevNames,
      inputMode: normalizeStoryboardInputMode(modelConfig.videoInputMode, {
        supportsFirstFrame,
        supportsFirstLastFrame,
      }),
      negativeConstraints: '无字幕、无水印、无BGM',
    }
  }

  const insertShotAt = (position: number) => {
    if (isTrialView) return
    shotCounterRef.current += 1
    const createdId = `shot_${Date.now().toString(36)}_${shotCounterRef.current}_${Math.random().toString(36).slice(2, 5)}`
    setDraft((prev) => {
      const base = prev ?? createEmptyStoryboardArtifact()
      const clampedPos = Math.max(0, Math.min(base.shots.length, position))
      const newShot = buildInsertedShot(createdId, clampedPos, base.shots)
      const nextShots = [...base.shots]
      nextShots.splice(clampedPos, 0, newShot)
      return recomputeStoryboardTotals({ ...base, shots: nextShots })
    })
    setAssetPickerShotIdx(null)
    setSelectedShotId(createdId)
    draftVersionRef.current += 1
    setDirty(true)
  }

  const addShot = () => {
    insertShotAt(draftRef.current?.shots.length ?? 0)
  }

  const removeShot = async (index: number) => {
    const initialDraft = draftRef.current
    if (isTrialView || !initialDraft || initialDraft.shots.length === 0) return
    const shot = initialDraft.shots[index]
    if (!shot) return
    const isLastShot = initialDraft.shots.length === 1
    const ok = await confirmAction({
      title: `删除镜头 S${String(index + 1).padStart(2, '0')}？`,
      message: isLastShot
        ? '删除最后一个镜头后将恢复为空白分镜状态，保存后生效。'
        : `将移除「${shot.title || `分镜 ${index + 1}`}」，保存后生效。`,
      confirmLabel: '确认删除',
      danger: true,
    })
    if (!ok) return
    const latestDraft = draftRef.current
    if (!latestDraft || latestDraft.shots.length === 0) return
    setAssetPickerShotIdx(null)
    if (promptModalShotId === shot.shotId) setPromptModalShotId(null)
    const remainingShots = latestDraft.shots.filter((entry) => entry.shotId !== shot.shotId)
    if (selectedShotId === shot.shotId) {
      const nextSelected = remainingShots[Math.min(index, remainingShots.length - 1)]?.shotId ?? null
      setSelectedShotId(nextSelected)
    }
    setDraft(recomputeStoryboardTotals({
      ...latestDraft,
      shots: remainingShots,
    }))
    draftVersionRef.current += 1
    setDirty(true)
  }

  const handleSave = async (): Promise<boolean> => {
    if (!draft) return false
    const version = draftVersionRef.current
    const normalized = normalizeForSave(draft)
    const res = await trySave(onSaveDraft, normalized)
    if (res.ok) {
      setDraft(normalized)
      commitDirtySuccess(version)
      setSaveError(null)
      return true
    }
    setSaveError(res.error)
    onNotify?.(res.error, 'error')
    return false
  }

  const handleApprove = async () => {
    if (!draft) return
    const version = draftVersionRef.current
    let cancelled = false
    const res = await trySave(async (value: StoryboardArtifact) => {
      cancelled = (await onApproveAndNext(value)) === false
    }, normalizeForSave(draft))
    if (cancelled) return
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify?.(res.error, 'error')
    }
  }

  const handleRerunRequest = useCallback(async () => {
    if (rerunPending.current || running || saving) return
    rerunPending.current = true
    try {
      if (dirty && !await confirmAction({
        title: '先保存修改，再重新生成分镜？',
        message: '当前分镜有未保存修改。保存成功后才提交重新生成。',
        confirmLabel: '保存并重跑',
        cancelLabel: '取消',
      })) return

      const version = draftVersionRef.current
      try {
        if (onFlushBeforeRun) await onFlushBeforeRun()
        else if (dirty && draft) await onSaveDraft(normalizeForSave(draft))
        if (draftVersionRef.current !== version) throw new Error('保存期间分镜有新修改，请先保存。')
        if (dirty) commitDirtySuccess(version)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '保存草稿失败'
        setSaveError(msg)
        onNotify?.(msg, 'error')
        return
      }

      setStageError(null)
      try {
        await onRunStage(currentStageParams, true)
      } catch (err) {
        // The parent already surfaced the request error. Never retry a paid step here.
        setStageError({ kind: 'run', message: err instanceof Error ? err.message : '请核对任务状态。' })
      }
    } finally {
      rerunPending.current = false
    }
  }, [commitDirtySuccess, currentStageParams, dirty, draft, normalizeForSave, onFlushBeforeRun, onNotify, onRunStage, onSaveDraft, running, saving, setSaveError])

  const check = item.stageOutputs.boardReview
  const tracks = useMemo(()=>draft ? boardTimelines(item,draft.shots) : [],[draft,item])
  const diagnostics = useMemo(()=>draft ? currentBoardWarnings(item,draft.shots,tracks) : [],[draft,item,tracks])
  const currentReview = draft && check && !isTrialView && check.key===boardKey(item,draft.shots) ? check : null
  return (
    <div className="wf-stage-root" data-stage="storyboard" inert={pacingBusy || undefined} aria-busy={pacingBusy}>
      {draft && draft.shots.length > 0 ? (
        <div ref={toolbarRef} className={`wf-stage-toolbar${toolbarStuck ? ' is-stuck' : ''}`}>
          <div className="wf-stage-toolbar-info">
            <span className="wf-stage-toolbar-title">分镜</span>
            <span className="wf-stage-toolbar-meta wf-num" data-testid="wf-s4-toolbar-meta">
              {draft.shots.length} 镜 · 总计 {totalDurationSec}s · {liveAspectRatio} · {liveVideoModelName}
              {stage3Assets.length > 0 ? ` · ${stage3Assets.length} 项资产可引用` : ''}
            </span>
            {!simpleMode ? (
              <button
                type="button"
                className={`wf-btn ${effectiveMaxShotDurationSec !== defaultCapSec ? 'wf-btn-subtle' : 'wf-btn-ghost'} wf-btn-xs wf-num`}
                data-testid="wf-s4-max-duration-chip"
                title={`点击设置分镜单镜时长上限（默认 ${defaultCapSec}s，当前模型原生上限 ${modelDurationBounds.max}s）`}
                onClick={() => setRegenOpen((v) => !v)}
              >
                <span>
                  {`单镜上限 ${effectiveMaxShotDurationSec}s${effectiveMaxShotDurationSec >= modelDurationBounds.max ? '（模型上限）' : ` / ${modelDurationBounds.max}s`}`}
                </span>
              </button>
            ) : null}
            <StageCostMeta cost={cost} />
          </div>
          <div className="wf-stage-toolbar-actions">
            <div className="wf-param-pills" role="group" aria-label="分镜视图">
              <button
                type="button"
                aria-pressed={!filmstripMode}
                className={`wf-param-pill${!filmstripMode ? ' is-active' : ''}`}
                onClick={() => setFilmstripMode(false)}
              >
                列表
              </button>
              <button
                type="button"
                aria-pressed={filmstripMode}
                className={`wf-param-pill${filmstripMode ? ' is-active' : ''}`}
                onClick={() => {
                  setAssetPickerShotIdx(null)
                  setFilmstripMode(true)
                }}
              >
                胶片墙
              </button>
            </div>
            {!isTrialView ? (
              <>
                <SaveState dirty={dirty} saving={saving} disabled={running} onSave={() => void handleSave()} />
                <button
                  type="button"
                  className="wf-btn wf-btn-sm"
                  data-testid="wf-s4-toolbar-add-shot"
                  disabled={running}
                  title="在末尾新增一个分镜"
                  onClick={addShot}
                >
                  <AppIcon name="plus" className="h-3.5 w-3.5" />
                  <span>新增镜头</span>
                </button>
              </>
            ) : null}
            <div className={`wf-split-btn${regenOpen ? ' is-open' : ''}`} role="group" aria-label="重新生成分镜">
              <button
                type="button"
                className="wf-btn wf-split-btn-main"
                data-testid="wf-s4-regenerate"
                disabled={running || !hasUpstreamScript}
                title="按当前剧本与资产立即重新生成全部分镜"
                onClick={() => void handleRerunRequest()}
              >
                {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                <span>{running ? `生成中 ${elapsedSeconds}s` : '重新生成'}</span>
              </button>
              <button
                type="button"
                className={`wf-btn wf-split-btn-toggle${regenOpen ? ' is-pressed' : ''}`}
                data-testid="wf-s4-regen-options"
                aria-expanded={regenOpen}
                aria-label="调整绑定模式与分镜要求"
                title="调整资产绑定模式或补充要求后再重新生成"
                disabled={running}
                onClick={() => setRegenOpen((v) => !v)}
              >
                <AppIcon name={regenOpen ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5" />
              </button>
            </div>
            {!isTrialView && !hasBottomActionBar ? (
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                disabled={saving || running}
                title="确认并进入下一步（⌘↵ / Ctrl+Enter）"
                onClick={() => void handleApprove()}
              >
                <span>确认并进入视频生成</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <LlmStageProgress
        stage="storyboard"
        title="正在编写分镜"
        running={running}
        elapsedSeconds={elapsedSeconds}
        expectedSeconds={expectedSeconds}
      />

      {(!draft && !simpleMode) || regenOpen ? (
        <div className="wf-stage-params-bar">
          <div className="wf-params-row">
            <div className="wf-param-group">
              <span className="wf-param-label">单镜上限</span>
              <div className="wf-param-pills" data-testid="wf-s4-max-duration-pills">
                {presetCapOptions.map((sec) => {
                  const isModelMax = sec === modelDurationBounds.max
                  const isDefaultCap = !isModelMax && sec === defaultCapSec
                  const isActive = !isUsingCustomCap && effectiveMaxShotDurationSec === sec
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={running || isTrialView}
                      className={`wf-param-pill wf-num${isActive ? ' is-active' : ''}`}
                      title={
                        isModelMax
                          ? `使用当前视频模型原生上限（${sec}s）`
                          : isDefaultCap
                            ? `使用工作流默认单镜上限（${sec}s）`
                            : `将分镜单镜时长上限设为 ${sec} 秒`
                      }
                      onClick={() => applyPresetCap(sec)}
                    >
                      {sec}s{isModelMax ? ' · 模型上限' : isDefaultCap ? ' · 默认' : ''}
                    </button>
                  )
                })}
                <button
                  type="button"
                  disabled={running || isTrialView}
                  data-testid="wf-s4-max-duration-custom-btn"
                  className={`wf-param-pill${isUsingCustomCap ? ' is-active' : ''}`}
                  title={`自定义单镜时长上限（${modelDurationBounds.min}–${modelDurationBounds.max} 秒，不超过模型上限）`}
                  onClick={() => {
                    setCustomCapOpen(true)
                    setCustomCapInput(String(effectiveMaxShotDurationSec))
                    requestAnimationFrame(() => {
                      customCapInputRef.current?.focus()
                      customCapInputRef.current?.select()
                    })
                  }}
                >
                  自定义
                </button>
              </div>
              {isUsingCustomCap ? (
                <div className="wf-duration-custom">
                  <input
                    ref={customCapInputRef}
                    type="number"
                    inputMode="numeric"
                    min={modelDurationBounds.min}
                    max={modelDurationBounds.max}
                    step={1}
                    disabled={running || isTrialView}
                    className="wf-input wf-input-sm wf-num wf-duration-custom-input"
                    aria-label="自定义分镜单镜时长上限（秒）"
                    data-testid="wf-s4-max-duration-input"
                    placeholder={`<= ${modelDurationBounds.max}`}
                    value={customCapInput}
                    onChange={(e) => {
                      const raw = e.target.value
                      setCustomCapInput(raw)
                      const parsed = Number(raw)
                      if (Number.isFinite(parsed) && parsed > 0) {
                        const clamped = clampDurationSec(Math.round(parsed), modelDurationBounds)
                        setSavedCapSec(clamped)
                      }
                    }}
                    onBlur={commitCustomCapInput}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitCustomCapInput()
                      } else if (e.key === 'Escape') {
                        setCustomCapOpen(false)
                        setCustomCapInput('')
                        setSavedCapSec(null)
                        void onUpdateStageParams?.({ maxShotDurationSec: null }).catch(() => {})
                      }
                    }}
                  />
                  <span className="wf-duration-custom-unit">秒</span>
                </div>
              ) : null}
              <span className="wf-param-hint wf-num" style={{ fontSize: 11, color: 'var(--fos-text-3)' }}>
                {defaultCapSec < modelDurationBounds.max
                  ? `默认 ${defaultCapSec}s，可选 ${modelDurationBounds.min}–${modelDurationBounds.max}s（最高不超过当前模型上限 ${modelDurationBounds.max}s）`
                  : `可选 ${modelDurationBounds.min}–${modelDurationBounds.max}s（最高不超过当前模型上限 ${modelDurationBounds.max}s）`}
              </span>
              {overCapShotCount > 0 && !isTrialView ? (
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-xs"
                  data-testid="wf-s4-clamp-shots-btn"
                  onClick={clampDraftShotsToCap}
                >
                  <span>压平超限 {overCapShotCount} 镜至 {effectiveMaxShotDurationSec}s</span>
                </button>
              ) : null}
            </div>

            <div className="wf-param-group">
              <span className="wf-param-label">资产绑定模式</span>
              <div className="wf-param-pills" data-testid="wf-s4-input-mode-pills">
                {VIDEO_INPUT_MODE_OPTIONS.map((opt) => {
                  const disabled = (opt.value === 'image' && !supportsFirstFrame)
                    || (opt.value === 'firstlastframe' && !supportsFirstLastFrame)
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled}
                      title={
                        opt.value === 'image' && !supportsFirstFrame
                          ? '当前所选视频模型不支持图生视频模式，请使用全能参考模式'
                          : disabled
                            ? '当前所选视频模型不支持首尾帧模式，请切换支持首尾帧的模型'
                            : opt.hint
                      }
                      className={`wf-param-pill${modelConfig.videoInputMode === opt.value ? ' is-active' : ''}`}
                      style={disabled ? { opacity: 0.42, cursor: 'not-allowed' } : undefined}
                      onClick={() => {
                        if (!disabled) void onUpdateModelConfig({ videoInputMode: opt.value }).catch(() => {})
                      }}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="wf-params-command">
            <input
              className="wf-input wf-input-sm"
              aria-label="补充分镜要求"
              value={customInstruction}
              placeholder="补充运镜或剧情节奏要求（可选，如：多用固定机位正反打、强化微表情特写）…"
              onChange={(e) => setCustomInstruction(e.target.value)}
            />
            {draft && draft.shots.length > 0 ? (
              <>
                <button
                  type="button"
                  className="wf-btn wf-btn-stage wf-btn-sm shrink-0"
                  data-testid="wf-regen-confirm"
                  disabled={running || !hasUpstreamScript}
                  onClick={() => void handleRerunRequest()}
                >
                  {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                  <span>{running ? `生成分镜中…${elapsedSeconds > 0 ? ` ${elapsedSeconds}s` : ''}` : '按此要求重新生成'}</span>
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-sm shrink-0"
                  onClick={() => setRegenOpen(false)}
                >
                  收起
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {stageState.error ? (
        <div className="wf-stale-banner" data-expert-only>
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>分镜生成失败：{stageState.error}</span>
          </div>
        </div>
      ) : null}

      {stageError ? (
        <div className="wf-stale-banner wf-save-error" role="alert">
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            {stageError.kind === 'save'
              ? <span>保存失败：{stageError.message}（修改仍在本地，可重试）</span>
              : <span>执行失败：{stageError.message}（请先核对任务状态，避免重复生成）</span>}
          </div>
          <div className="wf-stale-banner-actions">
            {stageError.kind === 'save' && <button
              type="button"
              className="wf-btn wf-btn-warning wf-btn-xs"
              disabled={saving || running}
              onClick={() => void handleSave()}
            >
              <AppIcon name="refresh" className="h-3 w-3" />重试保存
            </button>}
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" onClick={() => setStageError(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      {(() => {
        const effectiveQc = resolveStageQcReport(artifact, stageState)
        if (!effectiveQc || effectiveQc.status === 'passed') return null
        return (
          <div className={`wf-qc-banner is-${effectiveQc.status}`} role="status">
            <div className="wf-stale-banner-main">
              <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
              <span>
                质量检查：{effectiveQc.status === 'failed' ? '未通过' : '警告'}
                {effectiveQc.violations.length > 0 ? `（${effectiveQc.violations.length} 项）` : ''}
              </span>
            </div>
            {effectiveQc.violations.length > 0 ? (
              <ul className="wf-qc-violation-list">
                {effectiveQc.violations.slice(0, 5).map((v, i) => (
                  <li key={i} className="wf-qc-violation-item">
                    <span className="wf-qc-rule">{v.rule}</span>
                    <span className="wf-qc-path">{v.path}</span>
                    <span className="wf-qc-msg">{v.message}</span>
                  </li>
                ))}
                {effectiveQc.violations.length > 5 ? (
                  <li className="wf-qc-violation-item is-more">… 共 {effectiveQc.violations.length} 项违规</li>
                ) : null}
              </ul>
            ) : null}
          </div>
        )
      })()}

      {!isTrialView && pacingControl && artifact && <BoardPacingPanel key={item.id} item={item} submit={async body=>{setPacingBusy(true);try{return await pacingControl(body)}finally{setPacingBusy(false)}}} blocked={dirty || saving || running || stageState.stale || stageState.status !== 'waiting_review'} onPending={setMergePending}/>}
      {!isTrialView && refinement && requiresPacingReview(refinement.skill) && item.stageOutputs.pacingReviewedKey!==mergeKey(item) && <p>请先分析时长并确认合并，或确认保留当前编排，再进行精细化。</p>}
      {!isTrialView && refinement && <RefinementPanel key={`${item.id}:${refinement.skill.id}`} item={item} control={refinement} dirty={dirty || saving || mergePending || (requiresPacingReview(refinement.skill) && item.stageOutputs.pacingReviewedKey!==mergeKey(item))} running={running}/>}
      {!isTrialView && <BoardModeControl item={item} mode={stageParams?.boardMode} min={durationBounds.min} max={durationBounds.max}
        params={stageParams ?? {}} update={onUpdateStageParams} shots={draft?.shots.map(s=>s.durationSec)}
        options={videoCapabilities.durationOptions} disabled={running||saving} reviewed={!!currentReview} hasDraft={Boolean(draft && draft.shots.length > 0)} issues={diagnostics.length}
        modelMax={modelDurationBounds.max} setCap={onUpdateStageParams ? cap=>onUpdateStageParams({maxShotDurationSec:cap}) : undefined}
        save={onUpdateStageParams ? boardMode=>onUpdateStageParams({boardMode}) : undefined}/>}
      {draft && draft.shots.length > 0 && <BoardDiagnostics diagnostics={diagnostics} tracks={tracks} shots={draft.shots} />}
      {draft && draft.shots.length > 0 && currentReview?.edits?.length ? <details className="wf-card" open>
        <summary>局部修订 · {currentReview.edits.length} 处，尚未写入草稿</summary>
        {currentReview.edits.map(e=><p key={e.shot} className="break-words">第 {e.shot} 镜　<del>{e.before}</del> → {e.after}</p>)}
        {readyEdits(currentReview) ? <button type="button" className="wf-btn wf-btn-subtle wf-btn-xs" disabled={running||saving||dirty||item.stageStates.storyboard.stale} onClick={()=>{
          if (!draftRef.current || currentReview.key!==boardKey(item,draftRef.current.shots)) return
          const next={...draftRef.current,shots:patchedShots(draftRef.current.shots,currentReview.edits!)}
          draftRef.current=next
          dirtyRef.current=true
          draftVersionRef.current++
          setDraft(next)
          setDirty(true)
        }}>写入草稿，稍后手动保存</button> : <p>复查未通过或证据不足，保留原镜。请在安装包执行记录中查看。</p>}
      </details> : null}
      {/* Empty State */}
      {!draft || draft.shots.length === 0 ? (
        <div className="wf-card">
          <div className="wf-empty">
            <span className="wf-empty-icon">
              {running ? <span className="wf-spinner" /> : <AppIcon name="film" className="h-5 w-5" />}
            </span>
            <div className="wf-empty-title">
              {running
                ? `正在编写带 @资产引用的电影级分镜提示词…${elapsedSeconds > 0 ? `（已用 ${elapsedSeconds}s）` : ''}`
                : simpleMode ? '把剧本和配图排成分镜' : '将洗稿剧本与视觉资产编译为可执行分镜'}
            </div>
            <div className="wf-empty-desc" data-expert-only>
              当前视频模型 {liveVideoModelName} · {liveAspectRatio}，当前单镜上限 {durationBounds.max}s（范围 {modelDurationBounds.min}–{modelDurationBounds.max}s，最高不超过当前视频模型上限），生成含 @角色/@场景/@道具 提及语法的视频提示词。
            </div>
            <div className="wf-empty-actions">
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                data-expert-only
                disabled={running || !hasUpstreamScript}
                onClick={() => void handleRerunRequest()}
              >
                <AppIcon name="sparkles" className="h-3.5 w-3.5" />生成分镜提示词
              </button>
              {!isTrialView ? (
                <button
                  type="button"
                  className="wf-btn"
                  data-testid="wf-s4-empty-manual-create"
                  disabled={running}
                  onClick={() => insertShotAt(0)}
                >
                  <AppIcon name="plus" className="h-3.5 w-3.5" />
                  <span>手动新建分镜</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <>
          {!isTrialView && modelCompat.totalIncompatibleShotCount > 0 ? (
            <div className="wf-stale-banner" role="status" data-testid="wf-s4-model-compat-banner">
              <div className="wf-stale-banner-main">
                <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                <span>
                  当前视频模型（{liveVideoModelName}）下，有 <strong>{modelCompat.totalIncompatibleShotCount}</strong> 个分镜的
                  {[
                    modelCompat.incompatibleDurationCount > 0
                      ? `时长（支持 ${isDiscreteDurationOptions(videoCapabilities.durationOptions) ? videoCapabilities.durationOptions!.map((d) => `${d}s`).join('/') : `${modelDurationBounds.min}–${modelDurationBounds.max}s`}）`
                      : '',
                    modelCompat.incompatibleInputModeCount > 0 ? '输入模式' : '',
                  ].filter(Boolean).join('与')}
                  超出当前模型能力
                </span>
              </div>
              <div className="wf-stale-banner-actions">
                <button
                  type="button"
                  className="wf-btn wf-btn-warning wf-btn-xs"
                  data-testid="wf-s4-adapt-model-btn"
                  disabled={running || saving}
                  onClick={adaptDraftShotsToVideoModel}
                >
                  <AppIcon name="sparkles" className="h-3 w-3" />
                  <span>按当前视频模型适配分镜参数</span>
                </button>
              </div>
            </div>
          ) : null}

          {ungeneratedReferencedAssets.length > 0 ? (
            <div className="wf-stale-banner" role="alert">
              <div className="wf-stale-banner-main">
                <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
                <span title={ungeneratedReferencedAssets.map(a => `@${a.name}`).join('、')}>
                  <strong>{ungeneratedReferencedAssets.length} 项资产未出图</strong>　生成视频前请先补图，保持角色和场景一致。
                </span>
              </div>
              {onJumpToAssets ? (
                <div className="wf-stale-banner-actions">
                  <button
                    type="button"
                    className="wf-btn wf-btn-warning wf-btn-xs"
                    onClick={onJumpToAssets}
                  >
                    <AppIcon name="image" className="h-3 w-3" />{simpleMode ? '去配图' : '去第 3 步补图'}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Storyboard Cards */}
          <div className={`wf-shot-list${filmstripMode ? ' is-filmstrip' : ''}`}>
            {!isTrialView && !filmstripMode ? (
              <div className="wf-shot-insert-divider" data-position={0}>
                <button
                  type="button"
                  className="wf-shot-insert-btn"
                  data-testid="wf-shot-insert-between"
                  data-insert-position={0}
                  disabled={running}
                  title="在最前面插入分镜"
                  aria-label="在第 1 镜前插入分镜"
                  onClick={() => insertShotAt(0)}
                >
                  <AppIcon name="plus" className="h-3 w-3" />
                  <span>插入分镜</span>
                </button>
              </div>
            ) : null}
            {draft.shots.map((shot, idx) => {
              const isSelected = selectedShotId === shot.shotId
              const isAdvOpen = expandedAdvancedShotId === shot.shotId
              const allowedDurationList = videoCapabilities.durationOptions ?? Array.from({length:durationBounds.max-durationBounds.min+1},(_,i)=>durationBounds.min+i)
              const selectDurationOptions = buildShotDurationOptionsForCapabilities(
                durationBounds,
                shot.durationSec,
                videoCapabilities.durationOptions,
              )
              const durationOutOfRange = Number.isFinite(shot.durationSec) && (
                shot.durationSec > durationBounds.max
                || shot.durationSec < durationBounds.min
                || !allowedDurationList.includes(shot.durationSec)
              )
              const adjOpen = adjustOpenIds.has(shot.shotId)
              const hideMeta = simpleMode && !adjOpen
              const metaSummary = [shot.shotType, shot.cameraMovement, shot.durationSec ? `${shot.durationSec} 秒` : ''].filter(Boolean).join(' · ')

              return (
                <div key={shot.shotId || `shot-${idx}`} className="wf-shot-slot">
                  <article
                    data-testid="wf-shot-card"
                    data-shot-id={shot.shotId}
                    className={`wf-shot-card${isSelected ? ' is-selected' : ''}`}
                    onClick={() => setSelectedShotId(shot.shotId)}
                  >
                  {/* Shot Header */}
                  <div className="wf-shot-head">
                    <div className="wf-shot-head-left flex-1">
                      <span className="wf-shot-num">{simpleMode ? idx + 1 : `S${String(idx + 1).padStart(2, '0')}`}</span>
                      <input
                        className="wf-input wf-input-sm wf-input-quiet wf-shot-title flex-1 min-w-[120px]"
                        aria-label={`镜头 ${idx + 1} 标题`}
                        value={shot.title}
                        readOnly={isTrialView}
                        placeholder="镜头标题"
                        onChange={(e) => updateShot(idx, { title: e.target.value })}
                      />
                    </div>

                    <div className="wf-shot-meta">
                      {simpleMode ? (
                        <>
                          {hideMeta ? <span className="wf-shot-summary wf-num">{metaSummary}</span> : null}
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-xs wf-shot-adjust"
                            data-testid="wf-shot-adjust"
                            aria-expanded={adjOpen}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleAdjust(shot.shotId)
                            }}
                          >
                            <span>{adjOpen ? '收起' : '调整'}</span>
                            <AppIcon name={adjOpen ? 'chevronUp' : 'chevronDown'} className="h-3 w-3" />
                          </button>
                        </>
                      ) : null}
                      <select
                        data-expert-only={hideMeta || undefined}
                        className="wf-select wf-select-sm wf-input-quiet wf-num"
                        style={{ width: 124 }}
                        aria-invalid={durationOutOfRange}
                        title={durationOutOfRange ? '当前模型不支持这个时长，请重新选择' : '镜头时长'}
                        aria-label={`镜头 ${idx + 1} 时长`}
                        disabled={isTrialView}
                        value={shot.durationSec}
                        onChange={(e) => updateShot(idx, { durationSec: Number(e.target.value) || durationBounds.min })}
                      >
                        {selectDurationOptions.map((sec) => (
                          <option key={sec} value={sec}>
                            {sec}s{durationOutOfRange && sec === shot.durationSec ? (sec > durationBounds.max ? '（超上限）' : '（不兼容）') : ''}
                          </option>
                        ))}
                      </select>

                      <input
                        data-expert-only={hideMeta || undefined}
                        className="wf-input wf-input-sm wf-input-quiet"
                        style={{ width: 116 }}
                        aria-label={`镜头 ${idx + 1} 景别`}
                        value={shot.shotType}
                        readOnly={isTrialView}
                        placeholder="景别"
                        title="景别（如：特写 / 中景 / 全景）"
                        onChange={(e) => updateShot(idx, { shotType: e.target.value })}
                      />

                      <input
                        data-expert-only={hideMeta || undefined}
                        className="wf-input wf-input-sm wf-input-quiet"
                        style={{ width: 212 }}
                        aria-label={`镜头 ${idx + 1} 运镜`}
                        value={shot.cameraMovement}
                        readOnly={isTrialView}
                        placeholder="运镜"
                        title={shot.cameraMovement || '运镜方式（如：缓推 / 手持跟拍 / 环绕）'}
                        onChange={(e) => updateShot(idx, { cameraMovement: e.target.value })}
                      />

                      <select
                        data-expert-only={hideMeta || undefined}
                        className="wf-select wf-select-sm wf-input-quiet"
                        style={{ width: 96 }}
                        title="生成模式"
                        aria-label={`镜头 ${idx + 1} 模式`}
                        disabled={isTrialView}
                        value={shot.inputMode}
                        onChange={(e) => updateShot(idx, { inputMode: e.target.value as VideoInputMode })}
                      >
                        <option value="text">全能参考</option>
                        <option value="image" disabled={!supportsFirstFrame}>
                          图生视频{!supportsFirstFrame ? ' (不支持)' : ''}
                        </option>
                        <option value="firstlastframe" disabled={!supportsFirstLastFrame}>
                          首尾帧{!supportsFirstLastFrame ? ' (不支持)' : ''}
                        </option>
                      </select>

                      {!isTrialView ? (
                        <div className="wf-shot-reorder">
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                            disabled={idx === 0}
                            title="上移镜头"
                            aria-label="上移镜头"
                            onClick={(e) => {
                              e.stopPropagation()
                              moveShot(idx, -1)
                            }}
                          >
                            <AppIcon name="chevronUp" className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                            disabled={idx === draft.shots.length - 1}
                            title="下移镜头"
                            aria-label="下移镜头"
                            onClick={(e) => {
                              e.stopPropagation()
                              moveShot(idx, 1)
                            }}
                          >
                            <AppIcon name="chevronDown" className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : null}

                      {canManageSkills && onQuoteSnippet ? (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs wf-reveal"
                          data-expert-only
                          title="引用此镜头提示词到右侧 Skill 调优"
                          onClick={(e) => {
                            e.stopPropagation()
                            onQuoteSnippet({
                              label: `S4 镜头 S${String(idx + 1).padStart(2, '0')} · ${shot.title}`,
                              text: `S${String(idx + 1).padStart(2, '0')} (${shot.durationSec}s · ${shot.shotType} · ${shot.cameraMovement})\n视频提示词：${shot.videoPrompt}${shot.dialogue ? `\n台词：${shot.dialogue}` : ''}`,
                            })
                          }}
                        >
                          <AppIcon name="sparkles" className="h-3 w-3" />调优
                        </button>
                      ) : null}

                      {!isTrialView ? (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs is-danger"
                          data-testid="wf-shot-delete-btn"
                          disabled={running}
                          title="删除镜头"
                          aria-label={`删除镜头 ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void removeShot(idx)
                          }}
                        >
                          <AppIcon name="trash" className="h-3.5 w-3.5" />
                          <span>删除</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {/* Compact Bound-Only Stage 3 Asset Bar + Categorized Popover Picker */}
                  {stage3Assets.length > 0 ? (() => {
                    const boundAssets = stage3Assets.filter((asset) => isAssetChipBound(shot, asset))
                    const missingCount = boundAssets.filter(asset => !isAssetImageReady(asset)).length
                    const pickerOpenHere = assetPickerShotIdx === idx
                    return (
                      <div className="wf-shot-asset-chips is-compact" aria-label="绑定第 3 步视觉资产">
                        <span
                          className="wf-shot-asset-label"
                          title="本镜已挂载的第 3 步视觉资产，提交生视频时将作为参考图传入"
                        >
                          <span>本镜资产</span>
                          <small className="wf-num">{boundAssets.length}</small>
                          {missingCount > 0 && <span className="wf-missing-count">{missingCount} 项未出图</span>}
                        </span>
                        {boundAssets.length === 0 ? (
                          <span className="wf-shot-asset-empty">暂未引用资产</span>
                        ) : (
                          boundAssets.map((asset) => {
                            const isReady = isAssetImageReady(asset)
                            const thumbUrl = toCanvasDisplayImageUrl(asset.imageUrl || asset.storageKey || null, 480)
                            return (
                              <button
                                key={asset.id}
                                type="button"
                                disabled={isTrialView}
                                className={`wf-shot-asset-chip is-bound${!isReady ? ' is-unready' : ''}`}
                                title={
                                  !isReady
                                    ? `已挂载 @${asset.name}（尚未出图，生视频将缺少该参考图）；点击移除`
                                    : `已挂载 @${asset.name}，点击取消并移除提示词中的 @引用`
                                }
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleAssetBinding(idx, asset)
                                }}
                              >
                                {thumbUrl ? (
                                  <MediaImage
                                    src={thumbUrl}
                                    alt={asset.name}
                                    className="wf-shot-asset-avatar"
                                  />
                                ) : (
                                  <span className="wf-shot-asset-avatar inline-flex items-center justify-center">
                                    <AppIcon
                                      name={asset.kind === 'character' ? 'user' : asset.kind === 'location' ? 'image' : 'package'}
                                      className="h-3 w-3"
                                    />
                                  </span>
                                )}
                                <span className="wf-shot-asset-name">@{asset.name}</span>
                                {!isReady && <span className="wf-missing-dot"><span className="sr-only">未出图</span></span>}
                                {!isTrialView ? <AppIcon name="close" className="h-3 w-3 wf-shot-asset-remove" /> : null}
                              </button>
                            )
                          })
                        )}
                        {!isTrialView ? (
                          <button
                            type="button"
                            className={`wf-shot-asset-add${pickerOpenHere ? ' is-open' : ''}`}
                            data-testid="wf-shot-add-asset-btn"
                            aria-expanded={pickerOpenHere}
                            aria-haspopup="dialog"
                            title={`从第 3 步全部 ${stage3Assets.length} 项资产中勾选或取消`}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (pickerOpenHere) {
                                setAssetPickerShotIdx(null)
                                return
                              }
                              assetPickerAnchorRef.current = e.currentTarget
                              setAssetPickerQuery('')
                              setAssetPickerKind('all')
                              setAssetPickerReadyOnly(false)
                              setAssetPickerShotIdx(idx)
                            }}
                          >
                            <AppIcon name="plus" className="h-3 w-3" />
                            <span>添加资产</span>
                          </button>
                        ) : null}
                      </div>
                    )
                  })() : null}

                  {/* MentionPromptEditor for Video Prompt with @ Asset Autocomplete */}
                  <div className="wf-field">
                    <div className="wf-label-row">
                      <label className="wf-label" data-expert-only title="标准视频提示词（含景别切镜、主体动作表情、内嵌台词与音效；支持输入 @ 自动补全资产）">视频提示词（含台词与音效）</label>
                      <div className="wf-label-actions">
                        <span className="wf-label-hint" data-expert-only title="输入 @ 可联想第 3 步资产中的全部角色、场景与道具参考图；提交生视频时将自动附带对应参考图与角色绑定音色。">输入 @ 引用资产</span>
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs"
                          data-testid="wf-s4-expand-prompt-btn"
                          title={isTrialView ? '放大查看分镜提示词' : '放大窗口编辑分镜提示词'}
                          onClick={(e) => {
                            e.stopPropagation()
                            setPromptModalShotId(shot.shotId)
                          }}
                        >
                          <Maximize2 size={12} aria-hidden="true" />
                          <span>{isTrialView ? '放大查看' : '放大编辑'}</span>
                        </button>
                      </div>
                    </div>
                    <div className="wf-shot-prompt-wrap">
                      <MentionPromptEditor
                        value={shot.videoPrompt}
                        assets={mentionAssets}
                        highlight={{
                          highlightAllMentions: true,
                          extraNames: [
                            ...stage3AliasNames,
                            ...(shot.referencedAssetNames || []),
                          ],
                        }}
                        readOnly={isTrialView}
                        minHeight={132}
                        menuLabel={simpleMode ? '引用资产' : '引用第 3 步资产'}
                        placeholder="输入 @ 引用角色/场景/道具；按场景与景别切镜描述机位运镜、主体动作表情、内嵌台词与音效…"
                        hint={simpleMode ? '输入 @ 可引用角色、场景与道具' : '输入 @ 可联想第 3 步资产中的全部角色、场景与道具参考图；提交生视频时将自动附带对应参考图与角色绑定音色。'}
                        onChange={(nextVal) => handlePromptChange(idx, nextVal)}
                        onSelectAsset={(asset, nextValue) => handleMentionSelectAsset(idx, asset, nextValue)}
                      />
                    </div>
                  </div>

                  {/* Advanced Shot Fields Accordion */}
                  <div className="wf-accordion" data-expert-only={hideMeta || undefined}>
                    <button
                      type="button"
                      className="wf-accordion-trigger"
                      aria-expanded={isAdvOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        setExpandedAdvancedShotId((cur) => (cur === shot.shotId ? null : shot.shotId))
                      }}
                    >
                      <span>高级<span className="wf-accordion-hint">首帧描述 · 负向约束</span></span>
                      <AppIcon name={isAdvOpen ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5" />
                    </button>
                    {isAdvOpen ? (
                      <div className="wf-accordion-body">
                        <div className="wf-field">
                          <label className="wf-label">首帧静止画面描述（图生视频 / 首尾帧辅助）</label>
                          <textarea
                            className="wf-textarea"
                            rows={2}
                            value={shot.firstFramePrompt || ''}
                            readOnly={isTrialView}
                            onChange={(e) => updateShot(idx, { firstFramePrompt: e.target.value })}
                          />
                        </div>
                        <div className="wf-field">
                          <label className="wf-label">负向约束</label>
                          <input
                            className="wf-input wf-input-sm"
                            value={shot.negativeConstraints || ''}
                            readOnly={isTrialView}
                            onChange={(e) => updateShot(idx, { negativeConstraints: e.target.value })}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                  {!isTrialView && filmstripMode ? (
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-xs"
                        data-testid="wf-shot-insert-between"
                        data-insert-position={idx + 1}
                        disabled={running}
                        title="在此镜头后插入新分镜"
                        onClick={(e) => {
                          e.stopPropagation()
                          insertShotAt(idx + 1)
                        }}
                      >
                        <AppIcon name="plus" className="h-3 w-3" />
                        <span>在此后插入分镜</span>
                      </button>
                    </div>
                  ) : null}
                </article>
                {!isTrialView && !filmstripMode && idx < draft.shots.length - 1 ? (
                  <div className="wf-shot-insert-divider" data-position={idx + 1}>
                    <button
                      type="button"
                      className="wf-shot-insert-btn"
                      data-testid="wf-shot-insert-between"
                      data-insert-position={idx + 1}
                      disabled={running}
                      title={`在 S${String(idx + 1).padStart(2, '0')} 与 S${String(idx + 2).padStart(2, '0')} 之间插入分镜`}
                      aria-label={`在镜头 ${idx + 1} 和镜头 ${idx + 2} 之间插入分镜`}
                      onClick={() => insertShotAt(idx + 1)}
                    >
                      <AppIcon name="plus" className="h-3 w-3" />
                      <span>插入分镜</span>
                    </button>
                  </div>
                ) : null}
                </div>
              )
            })}
          </div>
          {!isTrialView ? (
            <button type="button" className="wf-add-row" data-testid="wf-s4-bottom-add-shot" onClick={addShot}>
              <AppIcon name="plus" className="h-3.5 w-3.5" />新增镜头
            </button>
          ) : null}

          {/* Zoom-Safe Categorized S3 Asset Picker Popover */}
          {!isTrialView && assetPickerShotIdx !== null && draft?.shots[assetPickerShotIdx] ? (() => {
            const targetShot = draft.shots[assetPickerShotIdx]
            const boundCount = stage3Assets.filter((asset) => isAssetChipBound(targetShot, asset)).length
            return (
              <ViewportPopover
                anchorRef={assetPickerAnchorRef}
                onClose={() => setAssetPickerShotIdx(null)}
                width={468}
                maxHeight={460}
                className="wf-popover wf-asset-picker-popover"
                lockAnchorWhileOpen
              >
                <div className="wf-asset-picker-head">
                  <div className="wf-asset-picker-title">
                    <span>关联资产 · S{String(assetPickerShotIdx + 1).padStart(2, '0')}</span>
                    <span className="wf-badge is-accent wf-num">已选 {boundCount} / {stage3Assets.length}</span>
                  </div>
                  <button
                    type="button"
                    className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs"
                    aria-label="关闭资产选择器"
                    onClick={() => setAssetPickerShotIdx(null)}
                  >
                    <AppIcon name="close" className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="wf-asset-picker-controls">
                  <input
                    type="search"
                    autoFocus
                    className="wf-input wf-input-sm"
                    data-testid="wf-asset-picker-search"
                    placeholder="搜索角色、场景或道具名称…"
                    value={assetPickerQuery}
                    onChange={(e) => setAssetPickerQuery(e.target.value)}
                  />
                  <div className="wf-asset-picker-filters">
                    <div className="wf-asset-picker-tabs" role="tablist" aria-label="资产分类">
                      {([
                        { id: 'all', label: `全部 ${stage3Assets.length}` },
                        { id: 'character', label: `角色 ${assetKindCounts.character}` },
                        { id: 'location', label: `场景 ${assetKindCounts.location}` },
                        { id: 'prop', label: `道具 ${assetKindCounts.prop}` },
                      ] as const).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={assetPickerKind === tab.id}
                          className={`wf-asset-picker-tab${assetPickerKind === tab.id ? ' is-active' : ''}`}
                          onClick={() => setAssetPickerKind(tab.id)}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      aria-pressed={assetPickerReadyOnly}
                      className={`wf-asset-picker-ready-toggle${assetPickerReadyOnly ? ' is-active' : ''}`}
                      onClick={() => setAssetPickerReadyOnly((v) => !v)}
                    >
                      仅已出图
                    </button>
                  </div>
                </div>

                <div className="wf-asset-picker-body">
                  {filteredPickerAssets.length === 0 ? (
                    <div className="wf-asset-picker-empty">当前筛选条件下暂无匹配资产</div>
                  ) : (
                    <div className="wf-asset-picker-grid">
                      {filteredPickerAssets.map((asset) => {
                        const isBound = isAssetChipBound(targetShot, asset)
                        const isReady = isAssetImageReady(asset)
                        const thumbUrl = toCanvasDisplayImageUrl(asset.imageUrl || asset.storageKey || null, 480)
                        return (
                          <button
                            key={asset.id}
                            type="button"
                            data-testid="wf-asset-picker-item"
                            aria-pressed={isBound}
                            className={`wf-asset-picker-item${isBound ? ' is-selected' : ''}${!isReady ? ' is-unready' : ''}`}
                            onClick={() => toggleAssetBinding(assetPickerShotIdx, asset)}
                          >
                            {thumbUrl ? (
                              <MediaImage
                                src={thumbUrl}
                                alt={asset.name}
                                className="wf-asset-picker-thumb"
                              />
                            ) : (
                              <span className="wf-asset-picker-thumb is-fallback">
                                <AppIcon
                                  name={asset.kind === 'character' ? 'user' : asset.kind === 'location' ? 'image' : 'package'}
                                  className="h-4 w-4"
                                />
                              </span>
                            )}
                            <span className="wf-asset-picker-meta">
                              <strong title={asset.name}>@{asset.name}</strong>
                              <small>
                                <span>{KIND_LABELS[asset.kind]}</span>
                                {!isReady ? <span className="is-warn">· 未出图</span> : <span className="is-ok">· 已出图</span>}
                              </small>
                            </span>
                            <span className="wf-asset-picker-check" aria-hidden="true">
                              {isBound ? <AppIcon name="check" className="h-3 w-3" /> : null}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                <div className="wf-asset-picker-foot">
                  <span className="wf-field-hint">选中自动插入 @引用，取消同步移除</span>
                  <button
                    type="button"
                    className="wf-btn wf-btn-primary wf-btn-xs"
                    onClick={() => setAssetPickerShotIdx(null)}
                  >
                    完成
                  </button>
                </div>
              </ViewportPopover>
            )
          })() : null}

          {/* Enlarged S4 Prompt Modal (Portalled via ViewportDialogLayer to escape .fos-app zoom) */}
          {(() => {
            if (!promptModalShotId || !draft) return null
            const modalIdx = draft.shots.findIndex((s) => s.shotId === promptModalShotId)
            const modalShot = modalIdx >= 0 ? draft.shots[modalIdx] : null
            if (!modalShot) return null
            const modalAllowedDurationList = videoCapabilities.durationOptions ?? Array.from({length:durationBounds.max-durationBounds.min+1},(_,i)=>durationBounds.min+i)
            const modalSelectDurationOptions = buildShotDurationOptionsForCapabilities(
              durationBounds,
              modalShot.durationSec,
              videoCapabilities.durationOptions,
            )
            const modalDurationOutOfRange = Number.isFinite(modalShot.durationSec) && (
              modalShot.durationSec > durationBounds.max
              || modalShot.durationSec < durationBounds.min
              || !modalAllowedDurationList.includes(modalShot.durationSec)
            )
            return (
              <ViewportDialogLayer>
                <div
                  className="wf-modal-backdrop"
                  role="dialog"
                  aria-modal="true"
                  aria-label="放大编辑分镜提示词"
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) setPromptModalShotId(null)
                  }}
                >
                  <div
                    className="wf-modal"
                    style={{ width: 'min(860px, calc(100vw - 32px))' }}
                    data-testid="wf-s4-prompt-modal"
                  >
                    <div className="wf-modal-head">
                      <div className="wf-modal-title">
                        <AppIcon name="edit" className="h-4 w-4" />
                        <span>
                          {simpleMode ? modalIdx + 1 : `S${String(modalIdx + 1).padStart(2, '0')}`} · {modalShot.title || '未命名分镜'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                        aria-label="关闭"
                        onClick={() => setPromptModalShotId(null)}
                      >
                        <AppIcon name="close" className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="wf-modal-body">
                      <div className="wf-field-row">
                        <div className="wf-field">
                          <label className="wf-label">镜头标题</label>
                          <input
                            className="wf-input wf-input-sm"
                            aria-label="弹窗镜头标题"
                            value={modalShot.title}
                            readOnly={isTrialView}
                            placeholder="镜头标题"
                            onChange={(e) => updateShot(modalIdx, { title: e.target.value })}
                          />
                        </div>
                        <div className="wf-field-row">
                          <div className="wf-field">
                            <label className="wf-label">景别</label>
                            <input
                              className="wf-input wf-input-sm"
                              aria-label="弹窗镜头景别"
                              value={modalShot.shotType}
                              readOnly={isTrialView}
                              placeholder="景别"
                              onChange={(e) => updateShot(modalIdx, { shotType: e.target.value })}
                            />
                          </div>
                          <div className="wf-field">
                            <label className="wf-label">运镜</label>
                            <input
                              className="wf-input wf-input-sm"
                              aria-label="弹窗镜头运镜"
                              value={modalShot.cameraMovement}
                              readOnly={isTrialView}
                              placeholder="运镜"
                              onChange={(e) => updateShot(modalIdx, { cameraMovement: e.target.value })}
                            />
                          </div>
                        </div>
                      </div>
                      <div className="wf-field">
                        <label className="wf-label">视频提示词（支持输入 @ 引用第 3 步资产）</label>
                        <div className="wf-shot-prompt-wrap">
                          <MentionPromptEditor
                            value={modalShot.videoPrompt}
                            assets={mentionAssets}
                            highlight={{
                              highlightAllMentions: true,
                              extraNames: [
                                ...stage3AliasNames,
                                ...(modalShot.referencedAssetNames || []),
                              ],
                            }}
                            readOnly={isTrialView}
                            minHeight={280}
                            menuLabel={simpleMode ? '引用资产' : '引用第 3 步资产'}
                            hint={null}
                            placeholder="输入 @ 引用角色/场景/道具；按场景与景别切镜描述机位运镜、主体动作表情、内嵌台词与音效…"
                            onChange={(nextVal) => handlePromptChange(modalIdx, nextVal)}
                            onSelectAsset={(asset, nextValue) => handleMentionSelectAsset(modalIdx, asset, nextValue)}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="wf-modal-foot">
                      <div className="inline-flex items-center gap-2">
                        <span className="wf-param-label">时长</span>
                        <select
                          className="wf-select wf-select-sm wf-num"
                          aria-label="弹窗镜头时长"
                          style={{ width: 'auto', minWidth: 78 }}
                          disabled={isTrialView}
                          value={modalShot.durationSec}
                          onChange={(e) => updateShot(modalIdx, { durationSec: Number(e.target.value) || durationBounds.min })}
                        >
                          {modalSelectDurationOptions.map((sec) => (
                            <option key={sec} value={sec}>
                              {sec}s{modalDurationOutOfRange && sec === modalShot.durationSec ? (sec > durationBounds.max ? '（超上限）' : '（不兼容）') : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-sm"
                          onClick={() => setPromptModalShotId(null)}
                        >
                          <span>完成编辑</span>
                        </button>
                        {!isTrialView ? (
                          <button
                            type="button"
                            className="wf-btn wf-btn-primary wf-btn-sm"
                            data-testid="wf-s4-prompt-modal-save"
                            disabled={saving || running}
                            onClick={() => {
                              void handleSave().then((ok) => {
                                if (ok) setPromptModalShotId(null)
                              })
                            }}
                          >
                            {saving ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
                            <span>{saving ? '保存中…' : '保存修改'}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              </ViewportDialogLayer>
            )
          })()}
        </>
      )}
    </div>
  )
})
