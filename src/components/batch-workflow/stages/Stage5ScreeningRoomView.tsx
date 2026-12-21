'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { workflowFilename } from '@/lib/frameos/generation-source'
import { AppIcon, Maximize2 } from '@/components/ui/icons'
import { confirmAction } from '@/lib/ui/feedback'
import { toPlayableVideoUrl, toVideoPosterUrl } from '@/lib/media/image-url'
import {
  reconcileShotAssetMentions,
  type AssetsArtifact,
  type BatchItemDTO,
  type BatchStageState,
  type BatchTaskCostEntry,
  type StoryboardArtifact,
  type VideoGenArtifact,
  type VideoGenShotEntry,
  type VideoGenShotOverride,
  type VideoGenStageParams,
  type VideoInputMode,
  type VideoShotTake,
  type WorkflowAssetItem,
  type WorkflowModelConfig,
} from '@/lib/batch-workflow/types'
import { normalizeVideoDraftForModel } from '../model-config-normalize'
import { isBopbopModelKey } from '@/lib/canvas/generator-options'
import {
  hasExplicitVideoAudioCapability,
  resolveVideoModelMeta,
  type ResolvedVideoCapabilities,
} from '../workflow-client-utils'
import {
  Stage5ShotModelRerollFields,
  Stage5StaleModelBanner,
  Stage5ToolbarModelSwitcher,
} from './Stage5VideoModelControls'
import {
  buildShotDurationOptionsForCapabilities,
  clampShotDurationForCapabilities,
  computeShotModelMismatchSummary,
  formatVideoInputModeLabel,
  resolveVideoDisplayName,
  toVideoNormalizationCaps,
  type NamedVideoModelLike,
} from './video-model-helpers'
import {
  clampDurationSec,
  findNavigableShotIndex,
  findNextPlayableShotIndex,
  isShotPlayable,
  normalizeDurationBounds,
} from './_helpers'
import { useStuckToolbar } from './useStuckToolbar'
import { ShotPicker } from './ShotPicker'
import { ShotHistoryDialog, type AcceptHistory } from './ShotHistoryDialog'
import { reviewableHistory, takeMatch, usableMatch } from '@/lib/batch-workflow/video-version'
import { MediaStageProgress, StageCostMeta, type StageCostInfo } from './StageProgress'
import type { VoiceLibraryConsent, VoiceLibraryPlan } from '@/lib/batch-workflow/voice-library'
import { ShotVoiceClipDialog, type VoiceClipResult, type VoiceClipSelection } from './ShotVoiceClipDialog'
import { Stage5ExportModal } from './Stage5ExportModal'
import {
  MentionPromptEditor,
  splitPromptMentionParts,
  type MentionPromptAsset,
} from '@/components/frameos/materials/MentionPromptEditor'
import { DEFAULT_VIDEO_TAKE_CONCURRENCY, DEFAULT_VIDEO_TAKE_SECONDS, formatPointsFromCny, parseIsoMs, type PendingMediaJob } from '@/lib/batch-workflow/progress-estimate'

export interface Stage5VideoModelCapabilities {
  /** Min duration seconds allowed for the current video model. */
  minDurationSec?: number
  /** Max duration seconds allowed for the current video model. */
  maxDurationSec?: number
  supportsFirstLastFrame?: boolean
  supportsFirstFrame?: boolean
  supportsAdaptiveAspectRatio?: boolean
  supportGenerateAudio?: boolean
  durationOptions?: number[]
  resolutionOptions?: string[]
  aspectRatioOptions?: string[]
}

export interface Stage5ScreeningRoomViewProps {
  item: BatchItemDTO
  assetsArtifact?: AssetsArtifact | null
  storyboardArtifact: StoryboardArtifact | null
  artifact: VideoGenArtifact | null
  stageState: BatchStageState
  running: boolean
  /** Optional externally-tracked shotIds whose HTTP submit is currently in flight. */
  submittingShotIds?: readonly string[]
  materializing: boolean
  cost?: StageCostInfo | null
  /** Per-task cost lookup from the run cost endpoint, keyed by Task id. */
  taskCosts?: Record<string, BatchTaskCostEntry>
  expectedTakeSeconds?: number
  onGenerateVideos: (opts?: {
    shotIds?: string[]
    forceRerun?: boolean
    updatedStoryboard?: StoryboardArtifact
    shotOverrides?: Record<string, VideoGenShotOverride>
    stageParamsOverride?: VideoGenStageParams | null
  }) => Promise<void>
  onExtractVoiceClip?: (selection: VoiceClipSelection) => Promise<VoiceClipResult>
  onPreviewVoiceLibrary?: (assetId: string, voiceId: string) => Promise<VoiceLibraryPlan>
  onBindVoiceClip?: (payload: { assetItemId: string; voiceMaterialId: string; librarySync?: VoiceLibraryConsent }) => Promise<void>
  onUpdateShotDuration?: (shotId: string, durationSec: number) => Promise<void>
  onAcceptHistory?: AcceptHistory
  onSelectTake: (shotId: string, takeIndex: number) => Promise<void>
  onMaterializeCanvas: (forceNew?: boolean) => Promise<void>
  onJumpToStoryboard: () => void
  onJumpToAssets?: () => void
  onNotify?: (msg: string, tone?: 'success' | 'error' | 'info') => void
  /** Optional current model capabilities, used to clamp duration options. */
  videoCapabilities?: Stage5VideoModelCapabilities
  videoModels?: readonly NamedVideoModelLike[]
  modelDisplayNames?: Readonly<Record<string, string>> | null
  modelConfig?: WorkflowModelConfig
  savingModelConfig?: boolean
  onUpdateModelConfig?: (patch: Partial<WorkflowModelConfig>) => Promise<void> | void
  /** 文稿模式：隐藏单价/版本/提示词，用白话文案 */
  simpleMode?: boolean
}

function isAssetImageReady(asset: WorkflowAssetItem): boolean {
  return (asset.status === 'ready' || asset.status === 'reused') && Boolean(asset.materialId)
}

function getSelectedTake(shot: VideoGenShotEntry): VideoShotTake | null {
  if (!Array.isArray(shot.takes) || shot.takes.length === 0) return null
  if (shot.selectedTakeIndex >= 0 && shot.selectedTakeIndex < shot.takes.length) {
    return shot.takes[shot.selectedTakeIndex]
  }
  const latestReady = [...shot.takes].reverse().find((t) => t.status === 'ready')
  return latestReady || shot.takes[shot.takes.length - 1]
}

function getPlayableTake(shot: VideoGenShotEntry): VideoShotTake | null {
  if (!Array.isArray(shot.takes) || shot.takes.length === 0) return null
  const selected = getSelectedTake(shot)
  if (selected && selected.status === 'ready' && resolveTakeVideoUrl(selected)) return selected
  return [...shot.takes].reverse().find((t) => t.status === 'ready' && Boolean(resolveTakeVideoUrl(t))) || null
}

function hasActiveTakeInShot(shot: VideoGenShotEntry): boolean {
  return Array.isArray(shot.takes) && shot.takes.some((t) => t.status === 'queued' || t.status === 'processing')
}

function resolveTakeVideoUrl(take: VideoShotTake | null): string | null {
  if (!take || take.status !== 'ready') return null
  return toPlayableVideoUrl(take.videoUrl || take.storageKey || null)
}

function resolveTakePosterUrl(take: VideoShotTake | null): string | null {
  if (!take) return null
  if (take.posterUrl) return take.posterUrl
  return toVideoPosterUrl(take.videoUrl || take.storageKey || null, 480)
}

function takeCostSuffix(take: VideoShotTake, taskCosts?: Record<string, BatchTaskCostEntry>): string {
  const entry = take.taskId ? taskCosts?.[take.taskId] : undefined
  if (!entry || entry.cny <= 0) return ''
  return ` · ${entry.basis === 'charged' ? '已消耗' : '预扣'} ${formatPointsFromCny(entry.cny)}`
}

function shotCostCny(shot: VideoGenShotEntry, taskCosts?: Record<string, BatchTaskCostEntry>): number {
  if (!taskCosts) return 0
  let total = 0
  for (const take of shot.takes || []) {
    const entry = take.taskId ? taskCosts[take.taskId] : undefined
    if (entry) total += entry.cny
  }
  return total
}

function TaskStatus({ status }: { status: 'queued' | 'processing' }) {
  return (
    <div className={`wf-task-status is-${status}`} role="status">
      <span className="wf-spinner" aria-hidden="true" />
      <span>{status === 'processing' ? '生成中' : '排队中'}</span>
    </div>
  )
}

export const Stage5ScreeningRoomView = memo(function Stage5ScreeningRoomView({
  item,
  assetsArtifact = null,
  storyboardArtifact,
  artifact,
  stageState,
  running,
  submittingShotIds,
  materializing,
  cost,
  taskCosts,
  expectedTakeSeconds = DEFAULT_VIDEO_TAKE_SECONDS,
  onGenerateVideos,
  onExtractVoiceClip,
  onPreviewVoiceLibrary,
  onBindVoiceClip,
  onUpdateShotDuration,
  onAcceptHistory,
  onSelectTake,
  onMaterializeCanvas,
  onJumpToStoryboard,
  onJumpToAssets,
  onNotify,
  videoCapabilities,
  videoModels,
  modelDisplayNames,
  modelConfig,
  savingModelConfig = false,
  onUpdateModelConfig,
  simpleMode = false,
}: Stage5ScreeningRoomViewProps) {
  const shotLabel = (index: number): string => (simpleMode ? String(index + 1) : `S${String(index + 1).padStart(2, '0')}`)
  const [voiceSource, setVoiceSource] = useState<{ shotId: string; title: string; take: VideoShotTake; videoUrl: string } | null>(null)
  const [measured,setMeasured] = useState<{url:string;seconds:number}>()
  const playerRef = useRef<HTMLVideoElement>(null)
  const pendingAutoplayRef = useRef(false)
  const [activeShotIndex, setActiveShotIndex] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const [sequentialPlay, setSequentialPlay] = useState(true)
  const [editingShotId, setEditingShotId] = useState<string | null>(null)
  const [editPrompt, setEditPrompt] = useState('')
  const [editDuration, setEditDuration] = useState(5)
  const [editVideoModelKey, setEditVideoModelKey] = useState('')
  const [editInputMode, setEditInputMode] = useState<VideoInputMode>('text')
  const [editGenerateAudio, setEditGenerateAudio] = useState(true)
  const [promptModalOpen, setPromptModalOpen] = useState(false)
  const [localSubmittingShotIds, setLocalSubmittingShotIds] = useState<ReadonlySet<string>>(() => new Set())
  const localSubmittingShotIdsRef = useRef<Set<string>>(new Set())
  const editingShotIdRef = useRef<string | null>(null)
  editingShotIdRef.current = editingShotId
  const [actionError, setActionError] = useState<string | null>(null)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [videoErrorByShotId, setVideoErrorByShotId] = useState<Record<string, boolean>>({})
  const [loadedReelShotIds, setLoadedReelShotIds] = useState<Set<string>>(new Set())
  const reelObserverRef = useRef<IntersectionObserver | null>(null)
  const reelNodeMapRef = useRef<Map<string, HTMLElement>>(new Map())

  const shots: VideoGenShotEntry[] = useMemo(() => {
    if (artifact && Array.isArray(artifact.shots) && artifact.shots.length > 0) return artifact.shots
    if (storyboardArtifact && Array.isArray(storyboardArtifact.shots) && storyboardArtifact.shots.length > 0) {
      return storyboardArtifact.shots.map((sh) => ({
        shotId: sh.shotId,
        shotIndex: sh.shotIndex,
        title: sh.title,
        durationSec: sh.durationSec,
        prompt: sh.videoPrompt,
        referencedAssetIds: Array.isArray(sh.referencedAssetIds) ? sh.referencedAssetIds : [],
        takes: [],
        selectedTakeIndex: -1,
      }))
    }
    return []
  }, [artifact, storyboardArtifact])

  // Reset per-item UI state when item changes.
  useEffect(() => {
    setActiveShotIndex(0)
    setEditingShotId(null)
    setEditPrompt('')
    setEditDuration(5)
    setEditVideoModelKey('')
    setEditInputMode('text')
    setEditGenerateAudio(true)
    setPromptModalOpen(false)
    localSubmittingShotIdsRef.current = new Set()
    setLocalSubmittingShotIds(new Set())
    setActionError(null)
    setExportModalOpen(false)
    setVideoErrorByShotId({})
    setLoadedReelShotIds(new Set())
    setIsPlaying(false)
    pendingAutoplayRef.current = false
    if (playerRef.current) {
      playerRef.current.pause()
    }
  }, [item.id])

  // Lazy-load reel videos via IntersectionObserver: only mount src when card
  // becomes visible OR has been explicitly activated by the user.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const obs = new IntersectionObserver((entries) => {
      const toAdd: string[] = []
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const shotId = (entry.target as HTMLElement).dataset.shotId
          if (shotId) toAdd.push(shotId)
        }
      })
      if (toAdd.length > 0) {
        setLoadedReelShotIds((prev) => {
          const next = new Set(prev)
          toAdd.forEach((id) => next.add(id))
          return next
        })
      }
    }, { rootMargin: '240px' })
    reelObserverRef.current = obs
    reelNodeMapRef.current.forEach((node) => obs.observe(node))
    return () => {
      obs.disconnect()
      reelObserverRef.current = null
    }
  }, [item.id, shots.length])

  const registerReelNode = useCallback((shotId: string, node: HTMLElement | null) => {
    if (node) {
      reelNodeMapRef.current.set(shotId, node)
      reelObserverRef.current?.observe(node)
    } else {
      reelNodeMapRef.current.delete(shotId)
    }
  }, [])

  const stage3Assets = useMemo(() => assetsArtifact?.items || [], [assetsArtifact?.items])
  const stage3AssetById = useMemo(
    () => new Map(stage3Assets.map((a) => [a.id, a])),
    [stage3Assets],
  )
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
      description: asset.roleOrUsage || asset.description,
      category: asset.kind,
      materialId: asset.materialId || null,
    }))
  ), [stage3Assets])

  const getUngeneratedAssetsForShots = useCallback((targetShots: VideoGenShotEntry[]): WorkflowAssetItem[] => {
    const missing: WorkflowAssetItem[] = []
    const seen = new Set<string>()
    for (const sh of targetShots) {
      const sbShot = storyboardArtifact?.shots?.find((s) => s.shotId === sh.shotId)
      const ids = Array.from(new Set([
        ...(Array.isArray(sh.referencedAssetIds) ? sh.referencedAssetIds : []),
        ...(Array.isArray(sbShot?.referencedAssetIds) ? sbShot.referencedAssetIds : []),
      ]))
      for (const id of ids) {
        if (seen.has(id)) continue
        const asset = stage3AssetById.get(id)
        if (asset && !isAssetImageReady(asset)) {
          seen.add(id)
          missing.push(asset)
        }
      }
    }
    return missing
  }, [stage3AssetById, storyboardArtifact?.shots])

  const ungeneratedReferencedAssets = useMemo(
    () => getUngeneratedAssetsForShots(shots),
    [getUngeneratedAssetsForShots, shots],
  )

  useEffect(() => {
    if (shots.length === 0) {
      setActiveShotIndex(0)
      return
    }
    if (activeShotIndex >= shots.length) {
      const firstReady = shots.findIndex((sh) => getSelectedTake(sh)?.status === 'ready')
      setActiveShotIndex(firstReady >= 0 ? firstReady : 0)
    }
  }, [activeShotIndex, shots])

  const activeShot = shots[activeShotIndex] || null
  const activeTake = activeShot ? getSelectedTake(activeShot) : null
  const activePlayableTake = activeShot ? getPlayableTake(activeShot) : null
  const activeVideoUrl = resolveTakeVideoUrl(activePlayableTake)
  const activePosterUrl = resolveTakePosterUrl(activePlayableTake || activeTake)
  const activePlayerErrorKey = activeShot && activeVideoUrl ? `${activeShot.shotId}:${activeVideoUrl}` : ''
  const activePlayerError = Boolean(activePlayerErrorKey && videoErrorByShotId[activePlayerErrorKey])
  const hasScreeningVideo = Boolean(activeVideoUrl && !activePlayerError)

  // Silently preload at most ONE upcoming playable shot into browser HTTP cache
  // so sequential playback and shot switching start instantaneously.
  const history = useMemo(()=>{
    const board = new Map(storyboardArtifact?.shots?.map(s=>[s.shotId,s]))
    return new Set(shots.filter(entry=>{
      const take=getPlayableTake(entry)
      return storyboardArtifact && take && !usableMatch(takeMatch(take,board.get(entry.shotId),stage3Assets))
    }).map(s=>s.shotId))
  },[shots,storyboardArtifact,stage3Assets])
  const playlist = useMemo(() => shots.map(s => history.has(s.shotId) ? {...s, takes:[], selectedTakeIndex:-1} : s), [shots,history])
  const nextPlayableShotIndex = useMemo(
    () => findNextPlayableShotIndex(playlist, activeShotIndex, resolveTakeVideoUrl),
    [playlist, activeShotIndex],
  )
  const nextVideoUrl = useMemo(() => {
    if (nextPlayableShotIndex < 0) return null
    const nextShot = shots[nextPlayableShotIndex]
    if (!nextShot) return null
    return resolveTakeVideoUrl(getPlayableTake(nextShot))
  }, [shots, nextPlayableShotIndex])

  const submittingShotIdSet = useMemo(() => {
    const merged = new Set<string>(localSubmittingShotIds)
    if (Array.isArray(submittingShotIds)) {
      for (const id of submittingShotIds) {
        if (id) merged.add(id)
      }
    }
    return merged
  }, [localSubmittingShotIds, submittingShotIds])

  const pendingOrFailedShotIds = useMemo(() => (
    shots
      .filter((sh) => {
        if (hasActiveTakeInShot(sh) || submittingShotIdSet.has(sh.shotId)) return false
        const take = getPlayableTake(sh) || getSelectedTake(sh)
        return !take || take.status === 'pending' || take.status === 'failed'
      })
      .map((sh) => sh.shotId)
  ), [shots, submittingShotIdSet])

  const renderingCount = useMemo(
    () => shots.filter((sh) => hasActiveTakeInShot(sh)).length,
    [shots],
  )

  const readyCount = useMemo(
    () => shots.filter((sh) => !history.has(sh.shotId) && Boolean(getPlayableTake(sh))).length,
    [shots,history],
  )

  const pendingTakeJobs = useMemo<PendingMediaJob[]>(() => {
    const jobs: PendingMediaJob[] = []
    for (const shot of shots) {
      for (const take of shot.takes || []) {
        if (take.status === 'queued' || take.status === 'processing') jobs.push({ startedAtMs: parseIsoMs(take.submittedAt) })
      }
    }
    return jobs
  }, [shots])

  const [toolbarRef, toolbarStuck] = useStuckToolbar()
  const failedShotCount = useMemo(
    () => shots.filter((sh) => getSelectedTake(sh)?.status === 'failed').length,
    [shots],
  )

  const liveModelKey = modelConfig?.videoModelKey || artifact?.modelKey || storyboardArtifact?.videoModelKey || ''
  const liveModelName = liveModelKey ? resolveVideoDisplayName(liveModelKey, videoModels, modelDisplayNames) : ''
  const matchedWorkflowModel = useMemo(
    () => (liveModelKey && videoModels
      ? (videoModels.find((m) => m.modelKey === liveModelKey || m.value === liveModelKey) ?? null)
      : null),
    [liveModelKey, videoModels],
  )
  const hasExplicitWorkflowModelCaps = Boolean(
    matchedWorkflowModel
    || (Array.isArray(videoCapabilities?.durationOptions) && videoCapabilities.durationOptions.length > 0),
  )
  const workflowResolvedCaps = useMemo<ResolvedVideoCapabilities>(() => {
    const base = resolveVideoModelMeta(matchedWorkflowModel, liveModelKey || undefined)
    if (!videoCapabilities) return base
    return {
      ...base,
      ...(typeof videoCapabilities.supportsFirstLastFrame === 'boolean'
        ? { supportsFirstLastFrame: videoCapabilities.supportsFirstLastFrame }
        : {}),
      ...(typeof videoCapabilities.supportsFirstFrame === 'boolean'
        ? { supportsFirstFrame: videoCapabilities.supportsFirstFrame }
        : {}),
      ...(typeof videoCapabilities.supportsAdaptiveAspectRatio === 'boolean'
        ? { supportsAdaptiveAspectRatio: videoCapabilities.supportsAdaptiveAspectRatio }
        : {}),
      ...(typeof videoCapabilities.supportGenerateAudio === 'boolean'
        ? { supportGenerateAudio: videoCapabilities.supportGenerateAudio }
        : {}),
      ...(typeof videoCapabilities.minDurationSec === 'number'
        ? { minDurationSec: videoCapabilities.minDurationSec }
        : {}),
      ...(typeof videoCapabilities.maxDurationSec === 'number'
        ? { maxDurationSec: videoCapabilities.maxDurationSec }
        : {}),
      ...(Array.isArray(videoCapabilities.durationOptions) && videoCapabilities.durationOptions.length > 0
        ? { durationOptions: videoCapabilities.durationOptions }
        : {}),
      ...(Array.isArray(videoCapabilities.resolutionOptions) && videoCapabilities.resolutionOptions.length > 0
        ? { resolutionOptions: videoCapabilities.resolutionOptions }
        : {}),
    }
  }, [liveModelKey, matchedWorkflowModel, videoCapabilities])

  const inlineDurationBounds = useMemo(() => normalizeDurationBounds({
    min: workflowResolvedCaps.minDurationSec,
    max: workflowResolvedCaps.maxDurationSec,
  }, storyboardArtifact?.allowedDurationRange), [storyboardArtifact?.allowedDurationRange, workflowResolvedCaps.maxDurationSec, workflowResolvedCaps.minDurationSec])
  const workflowModelDurationOptions = hasExplicitWorkflowModelCaps
    ? workflowResolvedCaps.durationOptions
    : undefined

  const editShotMatchedModel = useMemo(
    () => (editVideoModelKey && videoModels
      ? (videoModels.find((m) => m.modelKey === editVideoModelKey || m.value === editVideoModelKey) ?? null)
      : null),
    [editVideoModelKey, videoModels],
  )
  const editShotCaps = useMemo<ResolvedVideoCapabilities>(() => {
    if (!editVideoModelKey) return workflowResolvedCaps
    return resolveVideoModelMeta(editShotMatchedModel, editVideoModelKey)
  }, [editShotMatchedModel, editVideoModelKey, workflowResolvedCaps])
  const hasLoadedModelCatalog = !videoModels || videoModels.length > 0
  const hasExplicitWorkflowAudioCap = Boolean(
    hasExplicitVideoAudioCapability(matchedWorkflowModel)
    || (hasLoadedModelCatalog && typeof videoCapabilities?.supportGenerateAudio === 'boolean'),
  )
  const workflowSupportsAudio = hasExplicitWorkflowAudioCap
    ? workflowResolvedCaps.supportGenerateAudio
    : !isBopbopModelKey(liveModelKey)
  const editShotSupportsAudio = editVideoModelKey
    ? (hasExplicitVideoAudioCapability(editShotMatchedModel) ? editShotCaps.supportGenerateAudio : !isBopbopModelKey(editVideoModelKey))
    : workflowSupportsAudio
  const hasExplicitEditModelCaps = Boolean(editVideoModelKey || hasExplicitWorkflowModelCaps)
  const editShotDurationBounds = useMemo(() => (
    editVideoModelKey
      ? normalizeDurationBounds({ min: editShotCaps.minDurationSec, max: editShotCaps.maxDurationSec })
      : inlineDurationBounds
  ), [editShotCaps.maxDurationSec, editShotCaps.minDurationSec, editVideoModelKey, inlineDurationBounds])
  const editShotDurationOptions = useMemo(
    () => buildShotDurationOptionsForCapabilities(
      editShotDurationBounds,
      editDuration,
      hasExplicitEditModelCaps ? editShotCaps.durationOptions : undefined,
    ),
    [editDuration, editShotCaps.durationOptions, editShotDurationBounds, hasExplicitEditModelCaps],
  )

  useEffect(() => {
    if (!editingShotId) {
      setEditDuration((current) => clampDurationSec(current, inlineDurationBounds))
      return
    }
    const normalized = normalizeVideoDraftForModel({
      videoAspectRatio: modelConfig?.videoAspectRatio || '9:16',
      videoResolution: modelConfig?.videoResolution || '480p',
      videoDurationSeconds: editDuration,
      videoInputMode: editInputMode,
      videoGenerateAudio: modelConfig?.videoGenerateAudio ?? true,
    }, toVideoNormalizationCaps(editShotCaps))
    const nextDur = hasExplicitEditModelCaps
      ? clampShotDurationForCapabilities(normalized.videoDurationSeconds, editShotDurationBounds, editShotCaps.durationOptions)
      : clampDurationSec(editDuration, editShotDurationBounds)
    if (nextDur !== editDuration) setEditDuration(nextDur)
    if (normalized.videoInputMode !== editInputMode) setEditInputMode(normalized.videoInputMode)
    if (!editShotSupportsAudio && editGenerateAudio) setEditGenerateAudio(false)
  }, [
    editDuration,
    editGenerateAudio,
    editInputMode,
    editShotCaps,
    editShotDurationBounds,
    editShotSupportsAudio,
    editingShotId,
    hasExplicitEditModelCaps,
    inlineDurationBounds,
    modelConfig?.videoAspectRatio,
    modelConfig?.videoGenerateAudio,
    modelConfig?.videoResolution,
  ])

  const displayDuration = activeShot
    ? clampDurationSec(activeShot.durationSec, inlineDurationBounds)
    : 0

  const modelMismatchSummary = useMemo(
    () => computeShotModelMismatchSummary(shots, modelConfig?.videoModelKey, submittingShotIdSet),
    [modelConfig?.videoModelKey, shots, submittingShotIdSet],
  )

  const mediaRatioClass = useMemo(() => {
    const rawRatio =
      activeTake?.aspectRatio
      || modelConfig?.videoAspectRatio
      || artifact?.aspectRatio
      || storyboardArtifact?.aspectRatio
      || item.inputPayload.aspectRatio
      || '9:16'
    const ratio = rawRatio === 'adaptive'
      ? (storyboardArtifact?.aspectRatio && storyboardArtifact.aspectRatio !== 'adaptive'
        ? storyboardArtifact.aspectRatio
        : item.inputPayload.aspectRatio || '9:16')
      : rawRatio
    if (ratio === '9:16' || ratio === '3:4') return ' is-portrait'
    if (ratio === '1:1') return ' is-square'
    return ''
  }, [
    activeTake?.aspectRatio,
    artifact?.aspectRatio,
    item.inputPayload.aspectRatio,
    modelConfig?.videoAspectRatio,
    storyboardArtifact?.aspectRatio,
  ])

  const togglePlayPause = useCallback(() => {
    const el = playerRef.current
    if (!el || !activeVideoUrl) return
    if (el.paused) {
      void el.play().catch(() => {})
    } else {
      el.pause()
    }
  }, [activeVideoUrl])

  const handleVideoEnded = useCallback(() => {
    if (!sequentialPlay) {
      setIsPlaying(false)
      return
    }
    const nextIdx = nextPlayableShotIndex
    if (nextIdx >= 0) {
      pendingAutoplayRef.current = true
      setActiveShotIndex(nextIdx)
      return
    }
    setIsPlaying(false)
  }, [nextPlayableShotIndex, sequentialPlay])

  const jumpShot = (delta: -1 | 1) => {
    if (shots.length === 0) return
    pendingAutoplayRef.current = false
    const next = findNavigableShotIndex(shots, activeShotIndex, delta, resolveTakeVideoUrl)
    if (next < 0) {
      onNotify?.('没有其他可用镜头。', 'info')
      return
    }
    setActiveShotIndex(next)
  }

  // Screening-room keys: Space = play / pause, ← / → = previous / next playable shot.
  // Ignored while a dialog / popover is open or focus sits in any control.
  const screeningKeysRef = useRef({ togglePlayPause, jumpShot, canPlay: Boolean(activeVideoUrl), shots, activeShotIndex })
  screeningKeysRef.current = { togglePlayPause, jumpShot, canPlay: Boolean(activeVideoUrl), shots, activeShotIndex }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const isSpace = event.code === 'Space'
      const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!isSpace && delta === 0) return
      if (document.querySelector('[role="dialog"][aria-modal="true"], .wf-popover, .fos-viewport-popover')) return
      const target = event.target
      if (
        target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select, button, a, video, [role="button"], [role="tab"], [contenteditable="true"]'))
      ) {
        return
      }
      const cur = screeningKeysRef.current
      if (isSpace) {
        if (!cur.canPlay) return
        event.preventDefault()
        cur.togglePlayPause()
        return
      }
      if (findNavigableShotIndex(cur.shots, cur.activeShotIndex, delta as -1 | 1, resolveTakeVideoUrl) < 0) return
      event.preventDefault()
      cur.jumpShot(delta as -1 | 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const safeGenerateVideos = useCallback(async (opts?: {
    confirmReroll?: boolean
    shotIds?: string[]
    forceRerun?: boolean
    updatedStoryboard?: StoryboardArtifact
    shotOverrides?: Record<string, VideoGenShotOverride>
    stageParamsOverride?: VideoGenStageParams | null
  }) => {
    const requestedIds = Array.from(new Set((opts?.shotIds || []).map((id) => id.trim()).filter(Boolean)))
    if (requestedIds.length > 0 && requestedIds.some((id) => localSubmittingShotIdsRef.current.has(id))) {
      return false
    }
    for (const id of requestedIds) localSubmittingShotIdsRef.current.add(id)
    if (requestedIds.length > 0) setLocalSubmittingShotIds(new Set(localSubmittingShotIdsRef.current))
    try {
      const targetShots = requestedIds.length > 0
        ? shots.filter((sh) => requestedIds.includes(sh.shotId))
        : shots
      const missingAssets = getUngeneratedAssetsForShots(targetShots)
      if (missingAssets.length > 0) {
        const namesPreview = missingAssets.slice(0, 4).map((a) => `@${a.name}`).join('、')
        const suffix = missingAssets.length > 4 ? ` 等 ${missingAssets.length} 项` : ''
        const ok = await confirmAction({
          title: '被引用资产尚未出图，仍要提交生视频？',
          message: `有 ${missingAssets.length} 项被引用资产（${namesPreview}${suffix}）尚未出图，生视频将无法保持角色/场景一致且会消耗视频生成额度。建议先回第 3 步补齐资产图。`,
          confirmLabel: '仍要生视频',
          cancelLabel: '取消',
        })
        if (!ok) return false
      }
      setActionError(null)
      await onGenerateVideos(requestedIds.length > 0 ? { ...opts, shotIds: requestedIds } : opts)
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生视频提交失败'
      setActionError(msg)
      onNotify?.(msg, 'error')
      throw err
    } finally {
      if (requestedIds.length > 0) {
        for (const id of requestedIds) localSubmittingShotIdsRef.current.delete(id)
        setLocalSubmittingShotIds(new Set(localSubmittingShotIdsRef.current))
      }
    }
  }, [getUngeneratedAssetsForShots, onGenerateVideos, onNotify, shots])

  const runGenerateVideos = useCallback((opts?: Parameters<typeof safeGenerateVideos>[0]) => {
    void safeGenerateVideos(opts).catch(() => {})
  }, [safeGenerateVideos])

  const handleSelectTake = useCallback(async (shotId: string, takeIndex: number) => {
    pendingAutoplayRef.current = false
    setActionError(null)
    try {
      await onSelectTake(shotId, takeIndex)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '切换视频版本失败'
      setActionError(msg)
      onNotify?.(msg, 'error')
    }
  }, [onNotify, onSelectTake])

  const openInlineReroll = (shot: VideoGenShotEntry) => {
    if (editingShotId === shot.shotId) {
      setEditingShotId(null)
      setPromptModalOpen(false)
      return
    }
    const sbShot = storyboardArtifact?.shots.find((s) => s.shotId === shot.shotId)
    const rawMode = sbShot?.inputMode || getSelectedTake(shot)?.inputMode || modelConfig?.videoInputMode || 'text'
    const normalized = normalizeVideoDraftForModel({
      videoAspectRatio: modelConfig?.videoAspectRatio || '9:16',
      videoResolution: modelConfig?.videoResolution || '480p',
      videoDurationSeconds: sbShot?.durationSec || shot.durationSec || 5,
      videoInputMode: rawMode,
      videoGenerateAudio: modelConfig?.videoGenerateAudio ?? true,
    }, toVideoNormalizationCaps(workflowResolvedCaps))
    setEditingShotId(shot.shotId)
    setPromptModalOpen(false)
    setEditVideoModelKey('')
    setEditInputMode(normalized.videoInputMode)
    setEditGenerateAudio(workflowSupportsAudio ? true : false)
    setEditPrompt(sbShot?.videoPrompt || shot.prompt || '')
    setEditDuration(clampShotDurationForCapabilities(
      sbShot?.durationSec || shot.durationSec || 5,
      inlineDurationBounds,
      workflowModelDurationOptions,
    ))
  }

  const handleChangeEditVideoModel = (nextKey: string) => {
    const trimmed = nextKey.trim()
    setEditVideoModelKey(trimmed)
    const matched = trimmed && videoModels
      ? (videoModels.find((m) => m.modelKey === trimmed || m.value === trimmed) ?? null)
      : null
    const nextCaps = trimmed ? resolveVideoModelMeta(matched, trimmed) : workflowResolvedCaps
    const nextBounds = trimmed
      ? normalizeDurationBounds({ min: nextCaps.minDurationSec, max: nextCaps.maxDurationSec })
      : inlineDurationBounds
    const normalized = normalizeVideoDraftForModel({
      videoAspectRatio: modelConfig?.videoAspectRatio || '9:16',
      videoResolution: modelConfig?.videoResolution || '480p',
      videoDurationSeconds: editDuration,
      videoInputMode: editInputMode,
      videoGenerateAudio: true,
    }, toVideoNormalizationCaps(nextCaps))
    const nextDur = (trimmed || hasExplicitWorkflowModelCaps)
      ? clampShotDurationForCapabilities(normalized.videoDurationSeconds, nextBounds, nextCaps.durationOptions)
      : clampDurationSec(editDuration, nextBounds)
    const nextSupportsAudio = trimmed
      ? (hasExplicitVideoAudioCapability(matched) ? nextCaps.supportGenerateAudio : !isBopbopModelKey(trimmed))
      : workflowSupportsAudio
    setEditDuration(nextDur)
    setEditInputMode(normalized.videoInputMode)
    setEditGenerateAudio(nextSupportsAudio ? true : false)
  }

  const editingShot = useMemo(
    () => (editingShotId ? shots.find((s) => s.shotId === editingShotId) ?? null : null),
    [editingShotId, shots],
  )

  useEffect(() => {
    if (!promptModalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[role="listbox"]')) return
      setPromptModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promptModalOpen])

  const handleSubmitSingleReroll = async (shot: VideoGenShotEntry) => {
    try {
      const sbShot = storyboardArtifact?.shots.find((s) => s.shotId === shot.shotId)
      const nextPrompt = editPrompt.trim() || sbShot?.videoPrompt || shot.prompt
      const clampedDuration = hasExplicitEditModelCaps
        ? clampShotDurationForCapabilities(editDuration, editShotDurationBounds, editShotCaps.durationOptions)
        : clampDurationSec(editDuration, editShotDurationBounds)
      const normalized = normalizeVideoDraftForModel({
        videoAspectRatio: modelConfig?.videoAspectRatio || '9:16',
        videoResolution: modelConfig?.videoResolution || '480p',
        videoDurationSeconds: clampedDuration,
        videoInputMode: editInputMode,
        videoGenerateAudio: modelConfig?.videoGenerateAudio ?? true,
      }, toVideoNormalizationCaps(editShotCaps))
      const safeInputMode = normalized.videoInputMode
      const safeGenerateAudio = editShotSupportsAudio ? editGenerateAudio : false
      const overrideKey = editVideoModelKey.trim()
      const shotOverride: VideoGenShotOverride = {
        ...(overrideKey ? { videoModelKey: overrideKey } : {}),
        durationSeconds: clampedDuration,
        prompt: nextPrompt,
        inputMode: safeInputMode,
        generateAudio: safeGenerateAudio,
      }

      let updatedStoryboard: StoryboardArtifact | undefined
      if (storyboardArtifact && !overrideKey) {
        const nextShots = storyboardArtifact.shots.map((s) => {
          if (s.shotId !== shot.shotId) return s
          const reconciled = reconcileShotAssetMentions(nextPrompt, stage3Assets)
          return {
            ...s,
            videoPrompt: nextPrompt,
            durationSec: clampedDuration,
            inputMode: safeInputMode,
            ...(stage3Assets.length > 0 ? {
              referencedAssetIds: reconciled.referencedAssetIds,
              referencedAssetNames: reconciled.referencedAssetNames,
            } : {}),
          }
        })
        updatedStoryboard = {
          ...storyboardArtifact,
          shots: nextShots,
          totalDurationSec: nextShots.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0),
        }
      }
      const submitted = await safeGenerateVideos({
        shotIds: [shot.shotId],
        forceRerun: true,
        ...(updatedStoryboard ? { updatedStoryboard } : {}),
        shotOverrides: { [shot.shotId]: shotOverride },
      })
      if (submitted) {
        setEditingShotId((cur) => (cur === shot.shotId ? null : cur))
        if (editingShotIdRef.current === shot.shotId) {
          setPromptModalOpen(false)
        }
      }
    } catch {
      // Error already surfaced via setActionError / onNotify in safeGenerateVideos.
    }
  }

  const handleRerollAll = async () => {
    // Confirmation is owned by BatchWorkflowClient.handleGenerateVideos so users are never prompted twice.
    await safeGenerateVideos({ forceRerun: true }).catch(() => {})
  }

  const [reviewOpen, setReviewOpen] = useState(false)
  const reviewRows = useMemo(() => reviewableHistory(item.stageOutputs).filter(({ shot, take }) =>
    history.has(shot.shotId) && !submittingShotIdSet.has(shot.shotId) && resolveTakeVideoUrl(take)),
  [item.stageOutputs, history, submittingShotIdSet])

  const allShotsSettled = history.size === 0 && pendingOrFailedShotIds.length === 0 && renderingCount === 0 && submittingShotIdSet.size === 0

  if (shots.length === 0) {
    return (
      <div className="wf-card" data-stage="video_gen">
        <div className="wf-empty">
          <span className="wf-empty-icon">
            <AppIcon name="clapperboard" className="h-5 w-5" />
          </span>
          <div className="wf-empty-title">{simpleMode ? '先排好分镜' : '请先完成「4. 处理分镜」生成镜头列表'}</div>
          <div className="wf-empty-desc" data-expert-only>
            完成分镜后，即可在这里一键批量提交所有镜头生成视频，支持单镜多版本抽卡对比、顺序连播审片与一键展开至无限画布。
          </div>
          <div className="wf-empty-actions">
            <button type="button" className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'}`} onClick={onJumpToStoryboard}>
              <AppIcon name="arrowRight" className="h-3.5 w-3.5" />{simpleMode ? '去排分镜' : '前往处理分镜'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="wf-stage-root wf-s5-root" data-stage="video_gen">
      {!!artifact?.archivedShots?.length && <details className="wf-card p-3"><summary>合并前视频历史（{artifact.archivedShots.length} 镜）</summary><p>保留全部原镜版本，可播放或打开核对。历史视频不会自动用于当前片段，也不会重新生成。</p>{artifact.archivedShots.map(s=><details key={s.shotId}><summary>原第{s.shotIndex}镜 · {s.title} · {s.takes.length} 个版本</summary>{s.takes.map((take,i)=>{const url=resolveTakeVideoUrl(take);return <div key={`${take.taskId??s.shotId}:${i}`} className="space-y-2 py-2"><p>版本 {i+1} · {take.durationSec} 秒 · {take.status}</p><pre className="whitespace-pre-wrap break-words text-sm">{take.prompt}</pre>{url&&<><video controls preload="none" className="max-h-72 max-w-full" src={url} aria-label={`原第${s.shotIndex}镜版本${i+1}`}/><a className="wf-btn wf-btn-subtle" href={url} target="_blank" rel="noreferrer">打开原视频</a></>}</div>})}</details>)}</details>}
      <div ref={toolbarRef} className={`wf-stage-toolbar${toolbarStuck ? ' is-stuck' : ''}`}>
        <div className="wf-stage-toolbar-info">
          <span className="wf-stage-toolbar-title">成片</span>
          <span className="wf-stage-toolbar-meta wf-num" data-testid="wf-s5-toolbar-meta" title={`${readyCount} / ${shots.length} 镜已成片`}>
            {readyCount}/{shots.length} 镜
            {modelConfig
              ? ` · ${liveModelName} · ${modelConfig.videoAspectRatio} · ${modelConfig.videoResolution} · ${modelConfig.videoDurationSeconds}s · ${modelConfig.videoGenerateAudio ? '含音效' : '静音'} · ${formatVideoInputModeLabel(modelConfig.videoInputMode)}`
              : artifact
                ? `${artifact.modelKey ? ` · ${resolveVideoDisplayName(artifact.modelKey, videoModels, modelDisplayNames)}` : ''} · ${artifact.aspectRatio} · ${artifact.resolution} · ${artifact.generateAudio ? '含音效' : '静音'}`
                : ''}
          </span>
          {modelConfig && videoModels && videoModels.length > 0 && onUpdateModelConfig ? (
            <Stage5ToolbarModelSwitcher
              modelConfig={modelConfig}
              videoModels={videoModels}
              modelDisplayNames={modelDisplayNames}
              saving={savingModelConfig}
              disabled={running}
              onUpdateModelConfig={onUpdateModelConfig}
              onError={(msg) => setActionError(msg)}
            />
          ) : null}
          <StageCostMeta cost={cost} />
        </div>
        <div className="wf-stage-toolbar-actions">
          {pendingOrFailedShotIds.length === 0 && renderingCount > 0 ? (
            <span className="wf-toolbar-status wf-num" role="status">
              <span className="wf-spinner" />
              云端渲染中 {readyCount}/{shots.length}
            </span>
          ) : null}
          {allShotsSettled ? (
            <button
              type="button"
              className="wf-btn"
              disabled={running}
              title="为每个镜头再生成一版，旧版本保留可对比"
              onClick={() => void handleRerollAll()}
            >
              <AppIcon name="refresh" className="h-3.5 w-3.5" />
              <span>{simpleMode ? '全部重做' : '全部再抽一版'}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="wf-btn"
            data-expert-only
            disabled={materializing}
            title="把成片、分镜与资产展开到无限画布继续精修"
            onClick={() => {
              void onMaterializeCanvas(false).catch((err) => {
                const msg = err instanceof Error ? err.message : '展开画布失败'
                setActionError(msg)
                onNotify?.(msg, 'error')
              })
            }}
          >
            {materializing ? <span className="wf-spinner" /> : <AppIcon name="monitor" className="h-3.5 w-3.5" />}
            <span>{materializing ? '正在构建画布…' : '展开到画布精修'}</span>
          </button>
          {readyCount >= 1 ? (
            <button
              type="button"
              className={`wf-btn${allShotsSettled ? ' wf-btn-primary' : ''}`}
              title={readyCount < shots.length
                ? `导出当前已就绪的 ${readyCount} / ${shots.length} 个镜头（完整成片 MP4 / 剪映工程包 / 全部分镜）`
                : '导出完整成片 MP4、剪映工程包或全部分镜 ZIP'}
              onClick={() => setExportModalOpen(true)}
            >
              <AppIcon name="download" className="h-3.5 w-3.5" />
              <span>导出</span>
            </button>
          ) : null}
          {pendingOrFailedShotIds.length > 0 ? (
            <button
              type="button"
              className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'} wf-s5-generate-cta`}
              disabled={running}
              title={artifact || submittingShotIdSet.size > 0 ? '为还没有成片或生成失败的镜头提交生成' : '为全部镜头提交视频生成'}
              onClick={() => runGenerateVideos({
                shotIds: artifact || submittingShotIdSet.size > 0 ? pendingOrFailedShotIds : undefined,
                forceRerun: false,
              })}
            >
              {running ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
              <span>
                {artifact || submittingShotIdSet.size > 0
                  ? `生成剩余 ${pendingOrFailedShotIds.length} 个镜头`
                  : `生成全部 ${shots.length} 个镜头`}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {history.size > 0 && <div className="wf-stale-banner">
        <span role="status">连播和导出将跳过待核对的第 {shots.filter(s=>history.has(s.shotId)).map(s=>s.shotIndex).join('、')} 镜。已有视频可单独预览。</span>
        {onAcceptHistory && item.revision != null && reviewRows.length > 0 && <button type="button" className="wf-btn wf-btn-sm"
          onClick={() => { playerRef.current?.pause(); setReviewOpen(true) }}>批量核对并沿用（{reviewRows.length}）</button>}
      </div>}
      {reviewOpen && onAcceptHistory && <ShotHistoryDialog rows={reviewRows} revision={item.revision ?? -1}
        onAccept={onAcceptHistory} onClose={() => setReviewOpen(false)} />}
      <ShotPicker key={item.id} shots={shots} history={history} busy={submittingShotIdSet} assets={stage3Assets} prices={cost?.videoPerShotCny} bind={onJumpToAssets} submit={ids=>safeGenerateVideos({shotIds:ids,forceRerun:true})} />
      {measured && measured.url===activeVideoUrl && activeShot && Math.abs(measured.seconds-activeShot.durationSec)>0.25 && <div role="status" className="wf-stale-banner">成片实测 {measured.seconds.toFixed(2)} 秒，分镜计划 {activeShot.durationSec} 秒，请核对对白与收尾。</div>}
      {activeShot && history.has(activeShot.shotId) && activePlayableTake && <div className="wf-stale-banner" role="status">本镜为历史视频，当前分镜或素材尚未核实。可重新生成，或核对后沿用。
        <button type="button" className="wf-btn" onClick={()=>handleSelectTake(activeShot.shotId,activeShot.takes.indexOf(activePlayableTake))}>核对并沿用</button></div>}
      {modelConfig?.videoModelKey && modelMismatchSummary.staleShotIds.length > 0 ? (
        <Stage5StaleModelBanner
          liveModelName={liveModelName}
          staleShotIds={modelMismatchSummary.staleShotIds}
          isMixed={modelMismatchSummary.isMixed}
          running={running}
          onRerollAll={() => void handleRerollAll()}
          onRerollStaleShots={(staleIds) => runGenerateVideos({
            shotIds: staleIds,
            forceRerun: true,
            ...(staleIds.length > 1 ? { confirmReroll: true } : {}),
          })}
        />
      ) : null}

      {ungeneratedReferencedAssets.length > 0 ? (
        <div className="wf-stale-banner" role="alert">
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>
              有 <strong>{ungeneratedReferencedAssets.length}</strong> 项被引用资产尚未出图（
              {ungeneratedReferencedAssets.slice(0, 4).map((a) => `@${a.name}`).join('、')}
              {ungeneratedReferencedAssets.length > 4 ? ' 等' : ''}
              ），生视频将无法保持角色/场景一致
            </span>
          </div>
          {onJumpToAssets ? (
            <div className="wf-stale-banner-actions">
              <button
                type="button"
                className="wf-btn wf-btn-warning wf-btn-xs"
                onClick={onJumpToAssets}
              >
                <AppIcon name="image" className="h-3 w-3" />去第 3 步补图
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {stageState.error ? (
        <div className="wf-stale-banner" data-expert-only>
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>{stageState.error}</span>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <div className="wf-stale-banner wf-save-error" role="alert">
          <div className="wf-stale-banner-main">
            <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
            <span>{actionError}</span>
          </div>
          <div className="wf-stale-banner-actions">
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" onClick={() => setActionError(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <MediaStageProgress
        stage="video_gen"
        title="正在生成镜头视频"
        total={shots.length}
        done={readyCount}
        failed={failedShotCount}
        pending={pendingTakeJobs}
        expectedSeconds={expectedTakeSeconds}
        concurrency={DEFAULT_VIDEO_TAKE_CONCURRENCY}
        unit="镜"
      />

      <div className={`wf-s5-layout${mediaRatioClass === ' is-portrait' ? ' is-portrait' : ' is-landscape'}`}>
        {/* Player */}
        <section className="wf-screening-stage" aria-label="导演审片室">
          {/* Viewport */}
          <div className={`wf-screening-viewport${mediaRatioClass}${hasScreeningVideo ? ' has-video nori-force-dark' : ''}`}>
            {hasScreeningVideo && activeVideoUrl ? (
              <video
                key={`${activeShot?.shotId}-${activePlayableTake?.takeIndex}-${activeVideoUrl}`}
                ref={playerRef}
                onLoadedMetadata={e=>{const seconds=e.currentTarget.duration;if(Number.isFinite(seconds)) setMeasured({url:activeVideoUrl,seconds})}}
                src={activeVideoUrl}
                poster={activePosterUrl || undefined}
                preload="auto"
                className="wf-screening-video"
                controls
                playsInline
                muted={isMuted}
                onCanPlay={(e) => {
                  if (pendingAutoplayRef.current) {
                    pendingAutoplayRef.current = false
                    void e.currentTarget.play().catch(() => {})
                  }
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={handleVideoEnded}
                onError={() => {
                  if (activePlayerErrorKey) {
                    setVideoErrorByShotId((prev) => ({ ...prev, [activePlayerErrorKey]: true }))
                  }
                }}
              />
            ) : activeTake?.status === 'ready' && activePosterUrl ? (
              <img
                src={activePosterUrl}
                alt={activeShot?.title || `镜头 ${activeShotIndex + 1}`}
                className="wf-screening-video"
              />
            ) : activeVideoUrl && activePlayerError ? (
              <div className="wf-screening-state">
                <AppIcon name="alert" className="h-6 w-6 opacity-70" />
                <div className="wf-screening-state-title">
                  镜头 {shotLabel(activeShotIndex)} · {activeShot?.title} 视频加载失败
                </div>
                <div className="wf-screening-state-desc">
                  {simpleMode ? '这一镜暂时打不开，再试一次。' : '已生成成片但媒体暂时无法读取。可点击下方按钮重试加载。'}
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-sm"
                  onClick={() => {
                    if (activePlayerErrorKey) {
                      setVideoErrorByShotId((prev) => {
                        const next = { ...prev }
                        delete next[activePlayerErrorKey]
                        return next
                      })
                    }
                  }}
                >
                  <AppIcon name="refresh" className="h-3.5 w-3.5" />重试加载
                </button>
              </div>
            ) : activeTake && (activeTake.status === 'queued' || activeTake.status === 'processing') ? (
              <div className="wf-screening-state">
                <TaskStatus status={activeTake.status} />
                <div className="wf-screening-state-title">
                  镜头 {shotLabel(activeShotIndex)} · {activeShot?.title}
                  {activeTake.status === 'processing' ? ' 正在生成' : ' 正在排队'}
                </div>
                <div className="wf-screening-state-desc">
                  状态将自动轮询刷新，你也可以随时切换下方其他镜头预览或继续操作。
                </div>
              </div>
            ) : (
              <div className="wf-screening-state">
                <AppIcon name="video" className="h-6 w-6 opacity-50" />
                <div className="wf-screening-state-title">
                  镜头 {shotLabel(activeShotIndex)} · {activeShot?.title} 尚未成片
                </div>
                {activeTake?.errorMessage ? (
                  <div className="wf-badge is-danger" data-expert-only>{activeTake.errorMessage}</div>
                ) : null}
                {(() => {
                  const activeSubmitting = Boolean(activeShot && submittingShotIdSet.has(activeShot.shotId))
                  const activeGenerating = Boolean(activeShot && hasActiveTakeInShot(activeShot))
                  return (
                    <button
                      type="button"
                      className="wf-btn wf-btn-sm"
                      disabled={running || !activeShot || activeSubmitting || activeGenerating}
                      onClick={() => {
                        if (activeShot) runGenerateVideos({ shotIds: [activeShot.shotId], forceRerun: true })
                      }}
                    >
                      {activeSubmitting ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
                      <span>{activeSubmitting ? '提交中…' : simpleMode ? '生成这一镜' : '立即生成本镜头'}</span>
                    </button>
                  )
                })()}
              </div>
            )}
            {nextVideoUrl && nextVideoUrl !== activeVideoUrl ? (
              <video
                key={`preload-${nextVideoUrl}`}
                data-testid="wf-s5-next-shot-preload"
                src={nextVideoUrl}
                preload="auto"
                muted
                playsInline
                aria-hidden="true"
                style={{ position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'none' }}
              />
            ) : null}
          </div>

          {/* Controls Bar */}
          <div className="wf-screening-controls">
            <div className="wf-screening-controls-row">
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                disabled={!activeVideoUrl}
                title="播放 / 暂停（Space）"
                aria-label={isPlaying ? '暂停' : '播放'}
                onClick={togglePlayPause}
              >
                <AppIcon name={isPlaying ? 'pause' : 'play'} className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                title="上一镜（←）"
                aria-label="上一镜"
                disabled={findNavigableShotIndex(shots, activeShotIndex, -1, resolveTakeVideoUrl) < 0}
                onClick={() => jumpShot(-1)}
              >
                <AppIcon name="chevronLeft" className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                title="下一镜（→）"
                aria-label="下一镜"
                disabled={findNavigableShotIndex(shots, activeShotIndex, 1, resolveTakeVideoUrl) < 0}
                onClick={() => jumpShot(1)}
              >
                <AppIcon name="chevronRight" className="h-4 w-4" />
              </button>
              <span className="wf-screening-count wf-num">
                镜头 {simpleMode ? activeShotIndex + 1 : String(activeShotIndex + 1).padStart(2, '0')} / {simpleMode ? shots.length : String(shots.length).padStart(2, '0')}
              </span>
              <div className="wf-screening-actions">
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                title={isMuted ? '取消静音' : '静音'}
                aria-label={isMuted ? '取消静音' : '静音'}
                onClick={() => setIsMuted((m) => !m)}
              >
                <AppIcon name={isMuted ? 'volumeOff' : 'volume'} className="h-3.5 w-3.5" />
              </button>
              {activeVideoUrl && activeShot && activePlayableTake && onExtractVoiceClip && onBindVoiceClip ? (
                <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm"
                  onClick={() => {
                    playerRef.current?.pause()
                    setVoiceSource({ shotId: activeShot.shotId, title: activeShot.title, take: activePlayableTake, videoUrl: activeVideoUrl })
                  }}>截取声音</button>
              ) : null}
              {activeVideoUrl ? (
                <a
                  href={toPlayableVideoUrl(activeVideoUrl, { sameOrigin: true }) || activeVideoUrl}
                  download={workflowFilename(item.title, `第${String(activeShot?.shotIndex || activeShotIndex + 1).padStart(3,'0')}镜`, activePlayableTake?.takeIndex || 1, 'mp4')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  title="下载当前镜"
                  aria-label="下载当前镜"
                >
                  <AppIcon name="download" className="h-3.5 w-3.5" />
                </a>
              ) : null}
              </div>
            </div>
            <div className="wf-screening-controls-row is-meta">
              <span className="wf-screening-now wf-num" title={activeShot?.title || undefined}>
                {activeShot ? activeShot.title : ''}
                {activeTake && !simpleMode
                  ? ` · v${activeTake.takeIndex}${activeTake.modelKey ? ` · ${resolveVideoDisplayName(activeTake.modelKey, videoModels, modelDisplayNames)}` : ''}`
                  : ''}
                {activeShot ? ` · ${simpleMode ? '' : '模型时长 '}${displayDuration}s` : ''}
              </span>
              <label className="wf-screening-seq">
                <input
                  type="checkbox"
                  role="switch"
                  className="wf-switch"
                  aria-label="多镜连续播放"
                  checked={sequentialPlay}
                  onChange={(e) => setSequentialPlay(e.target.checked)}
                />
                <span>连续播放</span>
              </label>
            </div>
          </div>

          {/* Clickable Shot Timeline Segments */}
          <div className="wf-screening-timeline" role="tablist" aria-label="分镜时间轴">
            {shots.map((shot, idx) => {
              const take = getSelectedTake(shot)
              const isReady = take?.status === 'ready'
              const isPlayable = isShotPlayable(shot, resolveTakeVideoUrl)
              const isActive = idx === activeShotIndex
              return (
                <button
                  key={shot.shotId || `seg-${idx}`}
                  type="button"
                  role="tab"
                  disabled={!isPlayable}
                  aria-label={`镜头 ${idx + 1}${isPlayable ? '' : '（不可播放）'}`}
                  aria-selected={isActive}
                  title={`${shotLabel(idx)} · ${shot.title} (${clampDurationSec(shot.durationSec, inlineDurationBounds)}s)${isPlayable ? '' : ' · 尚无可播放版本'}`}
                  className={`wf-screening-seg${isReady ? ' is-done' : ''}${isActive ? ' is-active' : ''}`}
                  style={{ flexGrow: Math.max(1, shot.durationSec || 5) }}
                  onClick={() => {
                    pendingAutoplayRef.current = false
                    setActiveShotIndex(idx)
                  }}
                />
              )
            })}
          </div>
        </section>

        {/* Shot reel */}
        <div className="wf-shot-reel">
          {shots.map((shot, idx) => {
            const shotTakes = Array.isArray(shot.takes) ? shot.takes : []
            const take = getSelectedTake(shot)
            const playableTake = getPlayableTake(shot)
            const takeUrl = resolveTakeVideoUrl(playableTake)
            const takePoster = resolveTakePosterUrl(playableTake || take)
            const isActive = idx === activeShotIndex
            const isGenerating = hasActiveTakeInShot(shot)
            const isSubmitting = submittingShotIdSet.has(shot.shotId)
            const isFailed = !isGenerating && take?.status === 'failed'
            const isEditing = editingShotId === shot.shotId
            const clampedShotDuration = clampShotDurationForCapabilities(
              shot.durationSec,
              inlineDurationBounds,
              workflowModelDurationOptions,
            )
            const shotDurationOptions = buildShotDurationOptionsForCapabilities(
              inlineDurationBounds,
              clampedShotDuration,
              workflowModelDurationOptions,
            )
            const shouldMountVideo = Boolean(takeUrl) && (
              isActive || loadedReelShotIds.has(shot.shotId)
            )
            const reelErrorKey = takeUrl ? `reel-${shot.shotId}:${takeUrl}` : `reel-${shot.shotId}`
            const reelMediaError = Boolean(videoErrorByShotId[reelErrorKey])
            const hasReelMedia = !reelMediaError && (Boolean(takeUrl) || Boolean(take?.status === 'ready' && takePoster))

            return (
              <article
                key={shot.shotId || `reel-${idx}`}
                ref={(node) => registerReelNode(shot.shotId, node)}
                data-shot-id={shot.shotId}
                className={`wf-reel-card${isActive ? ' is-active' : ''}${isFailed ? ' is-failed' : ''}${isGenerating ? ' is-generating' : ''}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button, a, input, textarea, select, label, .wf-reel-media')) return
                  pendingAutoplayRef.current = false
                  setActiveShotIndex(idx)
                }}
              >
                {/* Media Frame */}
                <div
                  className={`wf-reel-media${hasReelMedia ? ' has-media nori-force-dark' : ''}${mediaRatioClass}`}
                  onClick={() => {
                    pendingAutoplayRef.current = false
                    setActiveShotIndex(idx)
                    setLoadedReelShotIds((prev) => new Set(prev).add(shot.shotId))
                  }}
                >
                  {shouldMountVideo && !reelMediaError ? (
                    <video
                      src={takeUrl || undefined}
                      poster={takePoster || undefined}
                      muted
                      playsInline
                      preload="none"
                      onMouseEnter={(e) => {
                        void e.currentTarget.play().catch(() => {})
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.pause()
                        e.currentTarget.currentTime = 0
                      }}
                      onError={() => {
                        setVideoErrorByShotId((prev) => ({ ...prev, [reelErrorKey]: true }))
                      }}
                    />
                  ) : takeUrl && reelMediaError ? (
                    <div className="wf-reel-state-overlay">
                      <AppIcon name="alert" className="h-6 w-6 opacity-75" />
                      <span className="wf-reel-overlay-text">视频加载失败</span>
                      <button
                        type="button"
                        className="wf-btn wf-btn-xs"
                        onClick={(e) => {
                          e.stopPropagation()
                          setVideoErrorByShotId((prev) => {
                            const next = { ...prev }
                            delete next[reelErrorKey]
                            return next
                          })
                          setLoadedReelShotIds((prev) => new Set(prev).add(shot.shotId))
                        }}
                      >
                        <AppIcon name="refresh" className="h-3 w-3" /><span className="wf-reel-overlay-label">重试</span>
                      </button>
                    </div>
                  ) : takeUrl && !shouldMountVideo ? (
                    <div className="wf-reel-state-overlay wf-reel-lazy">
                      {takePoster ? (
                        <img src={takePoster} alt={shot.title} className="wf-reel-lazy-poster" loading="lazy" />
                      ) : null}
                      <button
                        type="button"
                        className="wf-btn wf-btn-xs"
                        title="加载预览"
                        onClick={(e) => {
                          e.stopPropagation()
                          setLoadedReelShotIds((prev) => new Set(prev).add(shot.shotId))
                        }}
                      >
                        <AppIcon name="play" className="h-3 w-3" /><span className="wf-reel-overlay-label">加载预览</span>
                      </button>
                    </div>
                  ) : take?.status === 'ready' && takePoster && !takeUrl ? (
                    <img src={takePoster} alt={shot.title} className="wf-reel-poster-img" loading="lazy" />
                  ) : isGenerating ? (
                    <>
                      <div className="wf-shimmer w-full h-full" />
                      <div className="wf-reel-state-overlay">
                        <TaskStatus status={take!.status as 'queued' | 'processing'} />
                        <span className="wf-reel-overlay-text">
                          {take?.status === 'processing' ? '渲染中…' : '排队中…'}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="wf-reel-state-overlay">
                      <AppIcon name={isFailed ? 'alert' : 'video'} className="h-6 w-6 opacity-75" />
                      <span className="wf-reel-overlay-text" title={isFailed ? (take?.errorMessage || '生成失败') : undefined}>
                        {isFailed ? (simpleMode ? '这一镜没成功' : (take?.errorMessage || '生成失败')) : '待生成'}
                      </span>
                      <button
                        type="button"
                        className="wf-btn wf-btn-xs"
                        disabled={running || isSubmitting || isGenerating}
                        onClick={(e) => {
                          e.stopPropagation()
                          void runGenerateVideos({ shotIds: [shot.shotId], forceRerun: true })
                        }}
                      >
                        {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3 w-3" />}
                        <span className="wf-reel-overlay-label">{isSubmitting ? '提交中…' : simpleMode ? (isFailed ? '重做' : '生成') : (isFailed ? '重试本镜' : '生成本镜')}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Reel Card Body */}
                <div className="wf-reel-body">
                  <div className="wf-reel-head">
                    <span className="wf-shot-num">{shotLabel(idx)}</span>
                    <span className="wf-reel-title" title={shot.title}>{shot.title}</span>
                    <span
                      className={`wf-reel-status${isFailed ? ' is-failed' : isGenerating ? ' is-running' : (takeUrl || take?.status === 'ready') ? ' is-ready' : ''}`}
                      title={isFailed ? (take?.errorMessage || '生成失败') : undefined}
                    >
                      {isFailed ? (simpleMode ? '没成功' : '失败') : isGenerating ? (take?.status === 'processing' ? '生成中' : '排队中') : history.has(shot.shotId) ? '历史待核对' : (takeUrl || take?.status === 'ready') ? '已成片' : '待生成'}
                    </span>
                    <span className="wf-reel-meta wf-num">
                      {onUpdateShotDuration && storyboardArtifact && !isGenerating && !takeUrl && take?.status !== 'ready' ? (
                        <select
                          className="wf-select wf-select-sm wf-num"
                          style={{ width: 'auto', minWidth: 68, height: 22, padding: '0 24px 0 8px' }}
                          aria-label={`镜头 ${idx + 1} 时长`}
                          title="调整本镜生成时长"
                          disabled={running || isSubmitting}
                          value={clampedShotDuration}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            e.stopPropagation()
                            const nextSec = clampDurationSec(Number(e.target.value) || shotDurationOptions[0] || 5, inlineDurationBounds)
                            if (editingShotId === shot.shotId) setEditDuration(nextSec)
                            void onUpdateShotDuration(shot.shotId, nextSec).catch((err) => {
                              const msg = err instanceof Error ? err.message : '更新镜头时长失败'
                              setActionError(msg)
                              onNotify?.(msg, 'error')
                            })
                          }}
                        >
                          {shotDurationOptions.map((sec) => (
                            <option key={sec} value={sec}>{sec}s</option>
                          ))}
                        </select>
                      ) : (
                        <span title="按当前模型能力显示">{clampedShotDuration}s</span>
                      )}
                      {(() => {
                        const spentCny = shotCostCny(shot, taskCosts)
                        if (spentCny > 0) {
                          return (
                            <span
                              data-testid="wf-shot-spent-points"
                              title="本镜所有版本的累计已消耗积分（含重抽，按真实扣费结算）"
                            >
                              本镜 {formatPointsFromCny(spentCny)}
                            </span>
                          )
                        }
                        return null
                      })()}
                    </span>
                  </div>

                  {/* Multi-Version Switcher Pills (v1 / v2 / v3) */}
                  {shotTakes.length > 0 ? (
                    <div className="wf-take-pills" data-expert-only aria-label={`镜头 ${idx + 1} 多版本切换`}>
                      {shotTakes.map((t, tIdx) => {
                        const activePill = shot.selectedTakeIndex === tIdx
                        const takeModelLabel = t.modelKey ? resolveVideoDisplayName(t.modelKey, videoModels, modelDisplayNames) : ''
                        const modelSuffix = takeModelLabel ? ` · ${takeModelLabel}` : ''
                        return (
                          <button
                            key={`${shot.shotId}-take-${t.takeIndex}-${tIdx}`}
                            type="button"
                            className={`wf-take-pill${activePill ? ' is-active' : ''}${t.status === 'failed' ? ' is-failed' : ''}`}
                            disabled={t.status !== 'ready'}
                            title={t.status === 'ready'
                              ? `采用版本 v${t.takeIndex}${modelSuffix}${takeCostSuffix(t, taskCosts)}`
                              : `版本 v${t.takeIndex}${modelSuffix}：${t.status === 'failed' ? '生成失败' : t.status === 'processing' ? '生成中' : t.status === 'queued' ? '排队中' : '待生成'}`}
                            onClick={() => {
                              setActiveShotIndex(idx)
                              void handleSelectTake(shot.shotId, tIdx)
                            }}
                          >
                            {(t.status === 'queued' || t.status === 'processing') ? (
                              <span className="wf-spinner" style={{ width: 9, height: 9 }} />
                            ) : null}
                            <span>v{t.takeIndex}</span>
                            {takeModelLabel ? (
                              <span
                                className="text-[10px] opacity-80 max-w-[160px] truncate"
                                data-testid="wf-take-model-badge"
                                title={takeModelLabel}
                              >
                                {takeModelLabel}
                              </span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}

                  <p className="wf-reel-prompt" data-expert-only title={shot.prompt}>
                    {shot.prompt ? (
                      splitPromptMentionParts(shot.prompt, mentionAssets, {
                        highlightAllMentions: true,
                        extraNames: [
                          ...stage3AliasNames,
                          ...(storyboardArtifact?.shots?.find((s) => s.shotId === shot.shotId)?.referencedAssetNames || []),
                        ],
                      }).map((part, pIdx) => (
                        part.mention
                          ? <mark key={`${pIdx}:${part.text}`} className="wf-prompt-mention-token">{part.text}</mark>
                          : <span key={`${pIdx}:${part.text}`}>{part.text}</span>
                      ))
                    ) : '（暂无提示词）'}
                  </p>

                  <div className="wf-reel-actions">
                    <button
                      type="button"
                      className={`wf-btn wf-btn-ghost wf-btn-xs${isEditing ? ' is-pressed' : ''}`}
                      title="微调本镜提示词与时长后重抽，追加为新版本"
                      onClick={() => openInlineReroll(shot)}
                    >
                      <AppIcon name={isEditing ? 'chevronUp' : 'edit'} className="h-3 w-3" />
                      <span>{isEditing ? (simpleMode ? '收起' : '收起微调') : (simpleMode ? '改一下' : '单镜微调')}</span>
                    </button>
                    <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-xs"
                      disabled={running || isGenerating || isSubmitting}
                      title="按当前提示词直接再抽一版，旧版本保留"
                      onClick={() => runGenerateVideos({ shotIds: [shot.shotId], forceRerun: true })}
                    >
                      {isSubmitting ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3 w-3" />}
                      <span>{isSubmitting ? '提交中…' : simpleMode ? '重做' : '重抽'}</span>
                    </button>
                  </div>

                  {/* Inline Single-Shot Reroll Editor */}
                  {isEditing ? (
                    <div className="wf-reel-reroll">
                      <div className="wf-field">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label className="wf-label !mb-0">{simpleMode ? '这一镜想怎么改' : '微调本镜提示词'}</label>
                          <button
                            type="button"
                            className="wf-btn wf-btn-ghost wf-btn-xs"
                            data-testid="wf-s5-expand-prompt-btn"
                            title="放大窗口修改提示词"
                            onClick={() => setPromptModalOpen(true)}
                          >
                            <Maximize2 size={12} aria-hidden="true" />
                            <span>放大修改</span>
                          </button>
                        </div>
                        <div className="wf-shot-prompt-wrap">
                          <MentionPromptEditor
                            value={editPrompt}
                            assets={mentionAssets}
                            highlight={{
                              highlightAllMentions: true,
                              extraNames: [
                                ...stage3AliasNames,
                                ...(storyboardArtifact?.shots?.find((s) => s.shotId === shot.shotId)?.referencedAssetNames || []),
                              ],
                            }}
                            minHeight={84}
                            menuLabel="引用第 3 步资产"
                            hint={null}
                            placeholder="微调画面动作、机位运镜、台词与音效；输入 @ 可引用资产…"
                            onChange={setEditPrompt}
                          />
                        </div>
                      </div>
                      <Stage5ShotModelRerollFields
                        shotId={shot.shotId}
                        liveModelName={liveModelName || '当前模型'}
                        videoModels={videoModels}
                        modelDisplayNames={modelDisplayNames}
                        selectedVideoModelKey={editVideoModelKey}
                        onChangeVideoModelKey={handleChangeEditVideoModel}
                        inputMode={editInputMode}
                        onChangeInputMode={setEditInputMode}
                        durationSec={editDuration}
                        durationOptionsList={editShotDurationOptions}
                        onChangeDurationSec={setEditDuration}
                        generateAudio={editGenerateAudio}
                        onChangeGenerateAudio={setEditGenerateAudio}
                        supportsAudio={editShotSupportsAudio}
                        capabilities={editShotCaps}
                        disabled={isSubmitting || isGenerating || running}
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'} wf-btn-xs`}
                          disabled={isSubmitting || isGenerating || running}
                          onClick={() => void handleSubmitSingleReroll(shot)}
                        >
                          {isSubmitting ? (
                            <span className="wf-spinner" />
                          ) : (
                            <AppIcon name="sparkles" className="h-3 w-3" />
                          )}
                          <span>{isSubmitting ? '提交中…' : simpleMode ? '按这个重做' : '提交单镜重抽'}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      </div>

      {exportModalOpen ? (
        <Stage5ExportModal
          open={exportModalOpen}
          onClose={() => setExportModalOpen(false)}
          runId={item.batchRunId}
          itemId={item.id}
          itemTitle={item.title}
          readyCount={readyCount}
          totalShotCount={shots.length}
          onNotify={onNotify}
        />
      ) : null}

      {voiceSource && onExtractVoiceClip && onBindVoiceClip ? (
        <ShotVoiceClipDialog {...voiceSource}
          characters={(assetsArtifact?.items || []).filter((a) => a.kind === 'character')}
          onPreviewLibrary={onPreviewVoiceLibrary} onExtract={onExtractVoiceClip} onBind={onBindVoiceClip} onClose={() => setVoiceSource(null)} />
      ) : null}
      {promptModalOpen && editingShot ? (
        <ViewportDialogLayer>
          <div
            className="wf-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={simpleMode ? '放大修改本镜描述' : '放大修改本镜提示词'}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setPromptModalOpen(false)
            }}
          >
            <div
              className="wf-modal"
              style={{ width: 'min(860px, calc(100vw - 32px))' }}
              data-testid="wf-s5-prompt-modal"
            >
              <div className="wf-modal-head">
                <div className="wf-modal-title">
                  <AppIcon name="edit" className="h-4 w-4" />
                  <span>
                    {shotLabel(Math.max(0, shots.findIndex((s) => s.shotId === editingShot.shotId)))} · {editingShot.title}
                  </span>
                </div>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-sm"
                  aria-label="关闭"
                  onClick={() => setPromptModalOpen(false)}
                >
                  <AppIcon name="close" className="h-4 w-4" />
                </button>
              </div>
              <div className="wf-modal-body">
                <div className="wf-field">
                  <label className="wf-label">
                    {simpleMode ? '这一镜想怎么改（支持输入 @ 引用资产）' : '微调本镜提示词（支持输入 @ 引用第 3 步资产）'}
                  </label>
                  <div className="wf-shot-prompt-wrap">
                    <MentionPromptEditor
                      value={editPrompt}
                      assets={mentionAssets}
                      highlight={{
                        highlightAllMentions: true,
                        extraNames: [
                          ...stage3AliasNames,
                          ...(storyboardArtifact?.shots?.find((s) => s.shotId === editingShot.shotId)?.referencedAssetNames || []),
                        ],
                      }}
                      minHeight={280}
                      menuLabel="引用第 3 步资产"
                      hint={null}
                      placeholder="微调画面动作、机位运镜、台词与音效；输入 @ 可引用资产…"
                      onChange={setEditPrompt}
                    />
                  </div>
                </div>
              </div>
              <div className="wf-modal-foot">
                <div className="inline-flex items-center gap-2">
                  <span className="wf-param-label">时长</span>
                  <select
                    className="wf-select wf-select-sm wf-num"
                    style={{ width: 'auto', minWidth: 78 }}
                    value={editDuration}
                    onChange={(e) => setEditDuration(Number(e.target.value) || editShotDurationOptions[0] || 5)}
                  >
                    {editShotDurationOptions.map((sec) => (
                      <option key={sec} value={sec}>{sec}s</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="wf-btn wf-btn-ghost wf-btn-sm"
                    onClick={() => setPromptModalOpen(false)}
                  >
                    <span>完成修改</span>
                  </button>
                  <button
                    type="button"
                    className={`wf-btn${simpleMode ? '' : ' wf-btn-primary'} wf-btn-sm`}
                    disabled={submittingShotIdSet.has(editingShot.shotId) || hasActiveTakeInShot(editingShot) || running}
                    onClick={() => void handleSubmitSingleReroll(editingShot)}
                  >
                    {submittingShotIdSet.has(editingShot.shotId) ? (
                      <span className="wf-spinner" />
                    ) : (
                      <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                    )}
                    <span>{submittingShotIdSet.has(editingShot.shotId) ? '提交中…' : simpleMode ? '按这个重做' : '提交单镜重抽'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </ViewportDialogLayer>
      ) : null}
    </div>
  )
})
