'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { MaterialPickerDialog } from '@/components/frameos/materials/MaterialPickerDialog'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import {
  formatUploadBytes,
  formatUploadEta,
  formatUploadSpeed,
  isUploadCancelledError,
  uploadVideoMaterialWithMultipart,
  type VideoMultipartUploadProgress,
} from '@/lib/frameos/multipart-upload-client'
import { confirmAction } from '@/lib/ui/feedback'
import { useRegenSignal } from './useRegenSignal'
import { WorkflowSourceInput } from '../WorkflowSourceInput'
import { readScriptFileInBrowser, SCRIPT_FILE_ACCEPT } from '@/lib/batch-workflow/read-script-file-client'
import { readMaterialDurationSec } from '../source-seed'
import { toPlayableVideoUrl, toVideoPosterUrl } from '@/lib/media/image-url'
import { retryVideoProxy } from '@/lib/media/retry-video-proxy'
import {
  SCRIPT_DIALOGUE_DELIVERIES,
  SCRIPT_DIALOGUE_DELIVERY_LABELS,
  SCRIPT_DIALOGUE_SPANS,
  SCRIPT_DIALOGUE_SPAN_LABELS,
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  formatBeatDialogueForScript,
  getBeatDialogueLines,
  normalizeVideoUnderstandingModel,
  resolveVideoUnderstandingModelLabel,
  syncBeatDialogueFields,
  type BatchItemDTO,
  type BatchRunMode,
  type BatchStageState,
  type OriginalScriptArtifact,
  type OriginalScriptBeat,
  type ScriptAnalysisStageParams,
  type ScriptDialogueDelivery,
  type ScriptDialogueLine,
  type ScriptDialogueSpan,
  type VideoUnderstandingModelId,
} from '@/lib/batch-workflow/types'
import type { GenerationConfigOption } from '../ModelConfigPopover'
import { buildStage1Payload, trySave } from './_helpers'
import { useStuckToolbar } from './useStuckToolbar'
import { LlmStageProgress, SaveState, StageCostMeta, type StageCostInfo } from './StageProgress'
import { DEFAULT_STAGE_SECONDS } from '@/lib/batch-workflow/progress-estimate'

export interface Stage1ScriptAnalysisViewProps {
  projectId?: string
  item: BatchItemDTO
  artifact: OriginalScriptArtifact | null
  isTrialView: boolean
  stageState: BatchStageState
  stageParams?: ScriptAnalysisStageParams
  videoUnderstandingModel?: VideoUnderstandingModelId
  videoUnderstandingModels?: readonly GenerationConfigOption[]
  onChangeVideoUnderstandingModel?: (next: VideoUnderstandingModelId) => Promise<void> | void
  runMode?: BatchRunMode
  running: boolean
  elapsedSeconds?: number
  expectedSeconds?: number
  cost?: StageCostInfo | null
  saving: boolean
  draftSyncNonce?: number
  canManageSkills: boolean
  onRunStage: (opts?: {
    pastedScript?: string
    sourceVideoMaterialId?: string
    sourceVideoStorageKey?: string | null
    sourceVideoUrl?: string | null
    sourceVideoFileName?: string | null
    sourceVideoDurationSec?: number | null
    stageParamsOverride?: ScriptAnalysisStageParams
    forceRerun?: boolean
    jumpAfterRun?: 'script_rewrite' | 'asset_extraction'
  }) => Promise<void>
  onSaveDraft: (edited: OriginalScriptArtifact) => Promise<void>
  onApproveAndNext: (edited: OriginalScriptArtifact) => Promise<void>
  onSkipRewriteAndNext?: (edited: OriginalScriptArtifact) => Promise<void>
  onRegisterGetDraft?: (getter: (() => OriginalScriptArtifact | null) | null) => void
  onDirtyChange?: (dirty: boolean) => void
  onQuoteSnippet?: (snippet: { label: string; text: string }) => void
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void
  /** Optional flush-before-rerun hook supplied by parent (D). */
  onFlushBeforeRun?: () => Promise<void> | void
  regenSignal?: number
  /** Reports the pasted-script text so the parent action bar can offer 「用这段剧本」. */
  onPastedScriptChange?: (text: string) => void
  /** 文稿模式：隐藏模型/采样等工具控件，来源与要素收成一行。 */
  simpleMode?: boolean
}

function formatSec(sec: number | null | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '00:00'
  const total = Math.floor(sec)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function formatBeatTimecode(beat: OriginalScriptBeat): string {
  if (beat.timecode && beat.timecode.trim()) return beat.timecode.trim()
  if (typeof beat.startSec === 'number' && typeof beat.endSec === 'number') {
    return `${formatSec(beat.startSec)}–${formatSec(beat.endSec)}`
  }
  if (typeof beat.startSec === 'number') return formatSec(beat.startSec)
  return `节拍 ${String(beat.beatIndex).padStart(2, '0')}`
}

export const Stage1ScriptAnalysisView = memo(function Stage1ScriptAnalysisView({
  projectId,
  item,
  artifact,
  isTrialView,
  stageState,
  stageParams,
  videoUnderstandingModel,
  videoUnderstandingModels,
  onChangeVideoUnderstandingModel,
  runMode = 'gated',
  running,
  elapsedSeconds = 0,
  expectedSeconds = DEFAULT_STAGE_SECONDS.script_analysis,
  cost,
  saving,
  draftSyncNonce = 0,
  canManageSkills,
  onRunStage,
  onSaveDraft,
  onApproveAndNext,
  onSkipRewriteAndNext,
  onRegisterGetDraft,
  onDirtyChange,
  onQuoteSnippet,
  onNotify,
  onFlushBeforeRun,
  regenSignal,
  onPastedScriptChange,
  simpleMode = false,
}: Stage1ScriptAnalysisViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const [draft, setDraft] = useState<OriginalScriptArtifact | null>(artifact)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<VideoMultipartUploadProgress | null>(null)
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const [showVideoPicker, setShowVideoPicker] = useState(false)
  const [pastedScript, setPastedScript] = useState(item.inputPayload.pastedScript || '')
  const [extractingScriptFile, setExtractingScriptFile] = useState(false)
  const scriptFileInputRef = useRef<HTMLInputElement | null>(null)
  const [samplingPreset, setSamplingPreset] = useState<'standard' | 'detailed' | 'fast'>(
    stageParams?.samplingPreset || 'standard',
  )
  const [detectSceneCuts, setDetectSceneCuts] = useState<boolean>(
    stageParams?.detectSceneCuts ?? true,
  )
  const [selectedVideoModel, setSelectedVideoModel] = useState<VideoUnderstandingModelId>(() =>
    normalizeVideoUnderstandingModel(videoUnderstandingModel || stageParams?.videoUnderstandingModel),
  )
  const [currentTime, setCurrentTime] = useState(0)
  const [isPortraitVideo, setIsPortraitVideo] = useState(item.inputPayload.aspectRatio === '9:16')
  const [showRepasteBox, setShowRepasteBox] = useState(false)
  const [sourceMode, setSourceMode] = useState<'video' | 'script'>(item.inputPayload.pastedScript ? 'script' : 'video')
  const [elementsOpen, setElementsOpen] = useState(false)
  const [openBeatExtras, setOpenBeatExtras] = useState<ReadonlySet<string>>(() => new Set())
  const [toolbarRef, toolbarStuck] = useStuckToolbar()
  const toggleBeatExtras = useCallback((key: string) => {
    setOpenBeatExtras((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }, [])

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
    }
  }, [artifact, draftSyncNonce, isTrialView, item.id, running])

  useEffect(() => {
    onDirtyChange?.(dirty && !isTrialView)
  }, [dirty, isTrialView, onDirtyChange])

  useEffect(() => () => {
    onDirtyChange?.(false)
  }, [onDirtyChange])

  const prevPastedItemIdRef = useRef(item.id)
  useEffect(() => {
    if (prevPastedItemIdRef.current !== item.id) {
      prevPastedItemIdRef.current = item.id
      setPastedScript(item.inputPayload.pastedScript || '')
      setCurrentTime(0)
      setIsPortraitVideo(item.inputPayload.aspectRatio === '9:16')
      setSourceMode(item.inputPayload.pastedScript ? 'script' : 'video')
      setShowRepasteBox(false)
      setSaveError(null)
    }
  }, [item.id, item.inputPayload.aspectRatio, item.inputPayload.pastedScript])

  useEffect(() => {
    if (stageParams?.samplingPreset) setSamplingPreset(stageParams.samplingPreset)
    if (typeof stageParams?.detectSceneCuts === 'boolean') setDetectSceneCuts(stageParams.detectSceneCuts)
  }, [stageParams?.samplingPreset, stageParams?.detectSceneCuts])

  useEffect(() => {
    if (videoUnderstandingModel) {
      setSelectedVideoModel(normalizeVideoUnderstandingModel(videoUnderstandingModel))
    } else if (stageParams?.videoUnderstandingModel) {
      setSelectedVideoModel(normalizeVideoUnderstandingModel(stageParams.videoUnderstandingModel))
    }
  }, [stageParams?.videoUnderstandingModel, videoUnderstandingModel])

  const handlePickVideoModel = useCallback((next: VideoUnderstandingModelId) => {
    setSelectedVideoModel(next)
    if (onChangeVideoUnderstandingModel && next !== videoUnderstandingModel) {
      void Promise.resolve(onChangeVideoUnderstandingModel(next)).catch(() => {})
    }
  }, [onChangeVideoUnderstandingModel, videoUnderstandingModel])

  const videoModelAvailabilityById = useMemo(() => {
    const map = new Map<string, GenerationConfigOption>()
    for (const opt of videoUnderstandingModels || []) {
      map.set(opt.modelKey, opt)
    }
    return map
  }, [videoUnderstandingModels])

  const renderVideoModelPills = (label = '视频理解模型') => (
    <div className="wf-param-group" role="group" aria-label={label}>
      <span className="wf-param-label">{label}</span>
      <div className="wf-param-pills">
        {VIDEO_UNDERSTANDING_MODEL_OPTIONS.map((opt) => {
          const live = videoModelAvailabilityById.get(opt.id)
          const disabled = Boolean(live && live.available === false)
          const active = selectedVideoModel === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              disabled={disabled || running}
              className={`wf-param-pill${active ? ' is-active' : ''}`}
              title={disabled ? (live?.unavailableReason || '当前模型未配置') : `${opt.providerLabel} · ${opt.description}`}
              onClick={() => handlePickVideoModel(opt.id)}
            >
              {opt.shortLabel}
            </button>
          )
        })}
      </div>
    </div>
  )

  const draftRef = useRef<OriginalScriptArtifact | null>(draft)
  draftRef.current = draft
  const draftVersionRef = useRef(0)
  const commitDirtySuccess = useCallback((version: number) => {
    if (draftVersionRef.current === version) setDirty(false)
  }, [])
  useEffect(() => {
    if (!onRegisterGetDraft) return
    onRegisterGetDraft(() => {
      if (!draftRef.current) return null
      return buildStage1Payload(draftRef.current, artifact)
    })
    return () => onRegisterGetDraft(null)
  }, [onRegisterGetDraft, artifact])

  const playableVideoUrl = useMemo(() => {
    if (item.inputPayload.skipVideoAnalysis || item.inputPayload.sourceType === 'pasted_script') {
      return null
    }
    const raw = item.inputPayload.sourceVideoUrl || item.inputPayload.sourceVideoStorageKey || null
    return toPlayableVideoUrl(raw)
  }, [
    item.inputPayload.skipVideoAnalysis,
    item.inputPayload.sourceType,
    item.inputPayload.sourceVideoUrl,
    item.inputPayload.sourceVideoStorageKey,
  ])

  const activeBeatIndex = useMemo(() => {
    if (!draft || !playableVideoUrl) return -1
    return draft.beats.findIndex((beat) => {
      if (typeof beat.startSec !== 'number') return false
      const end = typeof beat.endSec === 'number' && beat.endSec > beat.startSec ? beat.endSec : beat.startSec + 4
      return currentTime >= beat.startSec && currentTime < end
    })
  }, [currentTime, draft, playableVideoUrl])

  const seekToSecond = useCallback((sec: number | null | undefined, togglePauseIfPlaying = false) => {
    const video = videoRef.current
    if (!video || typeof sec !== 'number' || !Number.isFinite(sec)) return
    if (togglePauseIfPlaying && !video.paused) {
      video.pause()
      return
    }
    video.currentTime = Math.max(0, sec)
    void video.play().catch(() => {
      // Autoplay can be restricted until user interacts; seek still succeeds.
    })
  }, [])

  const handleCancelUpload = useCallback(() => {
    uploadAbortRef.current?.abort()
    uploadAbortRef.current = null
  }, [])

  useEffect(() => () => {
    uploadAbortRef.current?.abort()
  }, [])

  const uploadLocalVideo = useCallback(async (file: File) => {
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|avi|mkv)$/i.test(file.name)) {
      onNotify('请选择 MP4 / MOV / WEBM / AVI / MKV 视频文件。', 'error')
      return
    }
    uploadAbortRef.current?.abort()
    const controller = new AbortController()
    uploadAbortRef.current = controller
    setUploading(true)
    setUploadProgress(null)
    setUploadingFileName(file.name)
    try {
      const baseTitle = file.name.replace(/\.[^.]+$/, '').trim() || '参考视频'
      const mat = await uploadVideoMaterialWithMultipart(file, {
        title: baseTitle,
        projectId: projectId || 'personal',
        signal: controller.signal,
        onProgress: (progress) => setUploadProgress(progress),
      })
      const durationSec = readMaterialDurationSec(mat)
      setDirty(false)
      setSaveError(null)
      onNotify(`视频「${mat.title || file.name}」已上传，正在调用 ${resolveVideoUnderstandingModelLabel(selectedVideoModel)} 解析剧本…`, 'info')
      await onRunStage({
        sourceVideoMaterialId: mat.id,
        sourceVideoStorageKey: mat.storageKey || null,
        sourceVideoUrl: mat.url || mat.resultUrl || null,
        sourceVideoFileName: mat.title || file.name,
        sourceVideoDurationSec: durationSec,
        stageParamsOverride: {
          videoUnderstandingModel: selectedVideoModel,
          samplingPreset,
          detectSceneCuts,
        },
        forceRerun: true,
      })
    } catch (err) {
      if (!isUploadCancelledError(err)) {
        onNotify(err instanceof Error ? err.message : '上传视频失败', 'error')
      }
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null
      }
      setUploading(false)
      setUploadProgress(null)
      setUploadingFileName(null)
    }
  }, [detectSceneCuts, onNotify, onRunStage, projectId, samplingPreset, selectedVideoModel])

  const handleSelectLibraryVideo = useCallback(async (material: FrameosMaterialItem) => {
    setShowVideoPicker(false)
    setDirty(false)
    setSaveError(null)
    const durationSec = readMaterialDurationSec(material)
    onNotify(`已选用视频「${material.title || '未命名视频'}」，开始使用 ${resolveVideoUnderstandingModelLabel(selectedVideoModel)} 解析剧本…`, 'info')
    try {
      await onRunStage({
        sourceVideoMaterialId: material.id,
        sourceVideoStorageKey: material.storageKey || null,
        sourceVideoUrl: material.url || material.resultUrl || null,
        sourceVideoFileName: material.title || '资产库视频',
        sourceVideoDurationSec: durationSec,
        stageParamsOverride: {
          videoUnderstandingModel: selectedVideoModel,
          samplingPreset,
          detectSceneCuts,
        },
        forceRerun: true,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : '视频剧本解析失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }, [detectSceneCuts, onNotify, onRunStage, samplingPreset, selectedVideoModel])

  const handleImportScriptFile = useCallback(async (file: File) => {
    setExtractingScriptFile(true)
    try {
      const content = await readScriptFileInBrowser(file)
      setPastedScript(content)
      onNotify(`已导入剧本文件「${file.name}」（${content.length} 字）`, 'success')
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入剧本文件失败', 'error')
    } finally {
      setExtractingScriptFile(false)
    }
  }, [onNotify])

  const handleImportPastedScript = useCallback(async (target: 'script_analysis' | 'script_rewrite' | 'asset_extraction' = 'script_analysis') => {
    const trimmed = pastedScript.trim()
    if (!trimmed) {
      onNotify('请先粘贴或输入剧本内容。', 'error')
      return
    }
    setDirty(false)
    setSaveError(null)
    try {
      await onRunStage({
        pastedScript: trimmed,
        ...(target === 'script_analysis'
          ? {}
          : {
              stageParamsOverride: { targetStage: target },
              jumpAfterRun: target,
            }),
        forceRerun: true,
      })
      setShowRepasteBox(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '剧本解析失败'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }, [onNotify, onRunStage, pastedScript])

  const updateDraftField = <K extends keyof OriginalScriptArtifact>(
    key: K,
    value: OriginalScriptArtifact[K],
  ) => {
    if (isTrialView) return
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
    draftVersionRef.current += 1
    setDirty(true)
  }

  const updateBeat = (index: number, patch: Partial<OriginalScriptBeat>) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextBeats = prev.beats.map((b, idx) => (idx === index ? { ...b, ...patch } : b))
      return { ...prev, beats: nextBeats }
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const updateBeatDialogueLines = (beatIndex: number, nextLines: ScriptDialogueLine[]) => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const nextBeats = prev.beats.map((b, idx) => (
        idx === beatIndex
          ? syncBeatDialogueFields(b, nextLines, { preserveEmptyRows: true })
          : b
      ))
      return { ...prev, beats: nextBeats }
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const addBeatDialogueLine = (beatIndex: number, delivery: ScriptDialogueDelivery = 'dialogue') => {
    if (isTrialView || !draft) return
    const beat = draft.beats[beatIndex]
    if (!beat) return
    const currentLines = getBeatDialogueLines(beat)
    const defaultSpeaker =
      delivery === 'voiceover'
        ? '旁白'
        : delivery === 'offscreen'
          ? (draft.characters[0]?.name || '画外音')
          : delivery === 'group'
            ? '众人'
            : (draft.characters[0]?.name || '')
    updateBeatDialogueLines(beatIndex, [
      ...currentLines,
      { speaker: defaultSpeaker, delivery, text: '', span: 'single' },
    ])
  }

  const updateBeatDialogueLineField = (
    beatIndex: number,
    lineIndex: number,
    patch: Partial<ScriptDialogueLine>,
  ) => {
    if (isTrialView || !draft) return
    const beat = draft.beats[beatIndex]
    if (!beat) return
    const currentLines = getBeatDialogueLines(beat)
    const nextLines = currentLines.map((line, idx) => {
      if (idx !== lineIndex) return line
      const merged: ScriptDialogueLine = { ...line, ...patch }
      if (patch.delivery === 'voiceover' && !merged.speaker.trim()) {
        merged.speaker = '旁白'
      } else if (patch.delivery && patch.delivery !== 'voiceover' && line.delivery === 'voiceover' && merged.speaker.trim() === '旁白') {
        merged.speaker = ''
      }
      if (merged.span === 'single') {
        delete merged.span
      }
      return merged
    })
    updateBeatDialogueLines(beatIndex, nextLines)
  }

  const removeBeatDialogueLine = (beatIndex: number, lineIndex: number) => {
    if (isTrialView || !draft) return
    const beat = draft.beats[beatIndex]
    if (!beat) return
    const currentLines = getBeatDialogueLines(beat)
    updateBeatDialogueLines(beatIndex, currentLines.filter((_, idx) => idx !== lineIndex))
  }

  const addBeat = () => {
    if (isTrialView) return
    setDraft((prev) => {
      if (!prev) return prev
      const last = prev.beats[prev.beats.length - 1]
      const startSec = typeof last?.endSec === 'number' ? last.endSec : 0
      const nextBeat: OriginalScriptBeat = {
        beatIndex: prev.beats.length + 1,
        startSec,
        endSec: startSec + 5,
        timecode: `${formatSec(startSec)}–${formatSec(startSec + 5)}`,
        sceneHeading: `新增段落 ${prev.beats.length + 1}`,
        visualAction: '',
        dialogue: '',
        dialogueLines: [],
        sfxOrMusic: '',
        hookNote: '',
      }
      return { ...prev, beats: [...prev.beats, nextBeat] }
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const removeBeat = async (index: number) => {
    if (isTrialView || !draft) return
    const ok = await confirmAction({
      title: '删除此节拍？',
      message: `将移除「#${String(index + 1).padStart(2, '0')} ${draft.beats[index]?.sceneHeading || ''}」，保存后生效。`,
      confirmLabel: '确认删除',
      danger: true,
    })
    if (!ok) return
    setDraft((prev) => {
      if (!prev) return prev
      const removedBeatIndex = prev.beats[index]?.beatIndex ?? (index + 1)
      const nextBeats = prev.beats
        .filter((_, idx) => idx !== index)
        .map((b, idx) => ({ ...b, beatIndex: idx + 1 }))
      const nextChapters = prev.chapters
        ? prev.chapters
            .map((ch) => {
              const start = ch.beatStartIndex > removedBeatIndex ? ch.beatStartIndex - 1 : ch.beatStartIndex
              const end = ch.beatEndIndex >= removedBeatIndex ? ch.beatEndIndex - 1 : ch.beatEndIndex
              if (end < start || nextBeats.length === 0) return null
              return {
                ...ch,
                beatStartIndex: Math.max(1, Math.min(nextBeats.length, start)),
                beatEndIndex: Math.max(1, Math.min(nextBeats.length, end)),
              }
            })
            .filter((ch): ch is NonNullable<typeof ch> => Boolean(ch))
        : prev.chapters
      return { ...prev, beats: nextBeats, ...(nextChapters ? { chapters: nextChapters } : {}) }
    })
    draftVersionRef.current += 1
    setDirty(true)
  }

  const buildPayloadForSave = useCallback((): OriginalScriptArtifact | null => {
    const current = draftRef.current
    return current ? buildStage1Payload(current, artifact) : null
  }, [artifact])

  const handleSave = useCallback(async () => {
    const payload = buildPayloadForSave()
    if (!payload) return
    const version = draftVersionRef.current
    const res = await trySave(onSaveDraft, payload)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }, [buildPayloadForSave, commitDirtySuccess, onNotify, onSaveDraft])

  const handleApprove = useCallback(async () => {
    const payload = buildPayloadForSave()
    if (!payload) return
    const version = draftVersionRef.current
    const res = await trySave(onApproveAndNext, payload)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }, [buildPayloadForSave, commitDirtySuccess, onApproveAndNext, onNotify])

  const handleSkipRewriteAndNext = useCallback(async () => {
    if (!onSkipRewriteAndNext) return
    const payload = buildPayloadForSave()
    if (!payload) return
    const version = draftVersionRef.current
    const res = await trySave(onSkipRewriteAndNext, payload)
    if (res.ok) {
      commitDirtySuccess(version)
      setSaveError(null)
    } else {
      setSaveError(res.error)
      onNotify(res.error, 'error')
    }
  }, [buildPayloadForSave, commitDirtySuccess, onNotify, onSkipRewriteAndNext])

  const handleRerunRequest = useCallback(async (opts?: Parameters<typeof onRunStage>[0]) => {
    if (dirty) {
      const ok = await confirmAction({
        title: '先保存修改，再重新解析？',
        message: '当前剧本有未保存修改。确认后将先保存，保存成功才提交重新解析。',
        confirmLabel: '保存并重跑',
        cancelLabel: '取消',
      })
      if (!ok) return
    }
    try {
      const version = draftVersionRef.current
      if (onFlushBeforeRun) {
        await onFlushBeforeRun()
      } else if (dirty) {
        const payload = buildPayloadForSave()
        if (payload) {
          const res = await trySave(onSaveDraft, payload)
          if (!res.ok) { setSaveError(res.error); onNotify(res.error, 'error'); return }
          commitDirtySuccess(version)
        }
      }
      setSaveError(null)
      await onRunStage(opts)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '执行失败，请重试'
      setSaveError(msg)
      onNotify(msg, 'error')
    }
  }, [buildPayloadForSave, commitDirtySuccess, dirty, onFlushBeforeRun, onNotify, onRunStage, onSaveDraft])

  useRegenSignal(regenSignal, () => {
    void (async () => {
      const ok = await confirmAction({
        title: '重新解析？',
        message: '当前解析结果会被新版本替换。',
        confirmLabel: '重新解析',
        cancelLabel: '取消',
      })
      if (!ok) return
      const scriptSource = item.inputPayload.sourceType === 'pasted_script' ? item.inputPayload.pastedScript?.trim() : ''
      await handleRerunRequest({
        forceRerun: true,
        ...(scriptSource ? { pastedScript: scriptSource } : {}),
      })
    })()
  })

  useEffect(() => {
    onPastedScriptChange?.(pastedScript)
  }, [onPastedScriptChange, pastedScript])

  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="video/mp4,video/quicktime,video/webm,video/x-msvideo,video/x-matroska,.mp4,.mov,.webm,.avi,.mkv"
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void uploadLocalVideo(file)
      }}
    />
  )

  const renderPhaseProgressStrip = () => {
    if (!uploading && !running) return null
    const longProgress = stageState.longVideoProgress || null
    const isSegmented = !uploading && Boolean(longProgress && longProgress.totalSegments > 1)
    const isVideoMode = Boolean(uploading || playableVideoUrl)
    const segmentedPhaseIndex = longProgress?.currentPhase === 'downloading'
      ? 0
      : longProgress?.currentPhase === 'slicing'
        ? 1
        : longProgress?.currentPhase === 'analyzing'
          ? 2
          : 3
    const phaseIndex = isSegmented
      ? segmentedPhaseIndex
      : uploading
        ? 0
        : elapsedSeconds < 12
          ? 1
          : 2
    const phases = isSegmented
      ? ['流式拉取原片', '静音/切点切片', `并发分段解析 ${longProgress?.completedSegments ?? 0}/${longProgress?.totalSegments ?? 0}`, '全局对齐归并']
      : isVideoMode
        ? ['上传视频', '抽帧切镜', '生成结构化剧拍']
        : ['读取剧本文本', '拆解结构化剧拍']
    const uploadLabel = uploadProgress
      ? [
          uploadProgress.phase === 'finalizing'
            ? '确认视频中…'
            : `上传中 ${uploadProgress.percent}%`,
          uploadProgress.totalBytes > 0
            ? `${formatUploadBytes(uploadProgress.uploadedBytes)}/${formatUploadBytes(uploadProgress.totalBytes)}`
            : '',
          formatUploadSpeed(uploadProgress.bytesPerSecond),
          formatUploadEta(uploadProgress.etaSeconds),
          (uploadProgress.resumedParts ?? 0) > 0 ? '续传' : '',
          uploadProgress.mode === 'direct' ? '直传' : '',
        ].filter(Boolean).join(' · ')
      : '上传中…'
    const segmentedLabel = isSegmented && longProgress
      ? longProgress.currentPhase === 'merging'
        ? '全局角色对齐与分章归并中…'
        : `已完成 ${longProgress.completedSegments}/${longProgress.totalSegments} 段 · 断点已落库`
      : null
    return (
      <>
      <div className="wf-run-progress-strip" role="status" aria-live="polite">
        <div className="wf-run-progress-left">
          <span className="wf-spinner" />
          <div className="wf-run-phase-steps">
            {phases.map((label, idx) => {
              const stepIdx = isVideoMode ? idx : idx + 1
              const isDone = isVideoMode ? idx < phaseIndex : idx === 0 && elapsedSeconds >= 3
              const isActive = isVideoMode ? idx === phaseIndex : !isDone && (idx === 0 || elapsedSeconds >= 3)
              return (
                <span key={label} className="wf-run-phase-item">
                  <span
                    className={`wf-run-phase-pill${isActive ? ' is-active' : ''}${isDone ? ' is-done' : ''}`}
                  >
                    {isDone ? '✓ ' : `${stepIdx > 0 ? idx + 1 : 1}. `}{label}
                  </span>
                  {idx < phases.length - 1 ? <span className="wf-run-phase-arrow">→</span> : null}
                </span>
              )
            })}
          </div>
        </div>
        {uploading ? (
          <div className="flex items-center gap-2 shrink-0">
            <span className="wf-badge is-stage wf-num shrink-0">{uploadLabel}</span>
            <button type="button" className="wf-source-link" onClick={handleCancelUpload}>取消</button>
          </div>
        ) : null}
        {segmentedLabel ? <span className="wf-badge is-stage wf-num shrink-0">{segmentedLabel}</span> : null}
      </div>
      <LlmStageProgress
        stage="script_analysis"
        title={isSegmented ? '正在分段解析超长视频' : isVideoMode ? '正在解析视频剧本' : '正在拆解剧本'}
        running={running && !uploading}
        elapsedSeconds={elapsedSeconds}
        expectedSeconds={isSegmented && longProgress ? Math.max(expectedSeconds, longProgress.totalSegments * 35) : isVideoMode ? expectedSeconds : Math.min(expectedSeconds, 25)}
      />
      </>
    )
  }

  // Empty / Unparsed State
  if (!draft) {
    return (
      <div className="wf-s1-empty-hero" data-stage="script_analysis">
        {hiddenFileInput}
        {renderPhaseProgressStrip()}
        {saveError ? <div className="wf-stale-banner wf-save-error" role="alert">{saveError}（可重试）</div> : null}

        {playableVideoUrl ? (
          <div className="wf-card">
            <div className="wf-card-head">
              <div className="wf-card-title">
                <AppIcon name="video" className="h-4 w-4" />
                <span>已关联参考视频 · {item.inputPayload.sourceVideoFileName || item.title}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-xs"
                  disabled={uploading || running}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <AppIcon name="upload" className="h-3.5 w-3.5" />{simpleMode ? '上传新的' : '替换本地视频'}
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-xs"
                  disabled={uploading || running}
                  onClick={() => setShowVideoPicker(true)}
                >
                  <AppIcon name="folderOpen" className="h-3.5 w-3.5" />{simpleMode ? '换一个' : '从资产库重选'}
                </button>
              </div>
            </div>
            <div className="wf-s1-player-wrap" style={{ borderRadius: 0, border: 0 }}>
              <div className="wf-s1-player-frame nori-force-dark">
                <video
                  src={playableVideoUrl}
                  className={`wf-s1-video${isPortraitVideo ? ' is-portrait' : ''}`}
                  controls
                  playsInline
                  preload="none"
                  poster={toVideoPosterUrl(playableVideoUrl, 480) || undefined}
                  onError={event => { retryVideoProxy(event.currentTarget) }}
                  onLoadedMetadata={(e) => {
                    const el = e.currentTarget
                    if (el.videoWidth && el.videoHeight) {
                      setIsPortraitVideo(el.videoHeight > el.videoWidth)
                    }
                  }}
                />
              </div>
            </div>
            <div className="wf-card-foot flex-wrap gap-3" data-expert-only>
              <div className="flex flex-wrap items-center gap-3">
                {renderVideoModelPills('视频理解模型')}
                <div className="wf-param-group">
                  <span className="wf-param-label">采样粒度</span>
                  <div className="wf-param-pills">
                    {([
                      { value: 'fast', label: '快速' },
                      { value: 'standard', label: '标准' },
                      { value: 'detailed', label: '精细切镜' },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`wf-param-pill${samplingPreset === opt.value ? ' is-active' : ''}`}
                        onClick={() => setSamplingPreset(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--fos-text-2)] cursor-pointer">
                    <input
                      type="checkbox"
                      role="switch"
                      className="wf-switch"
                      checked={detectSceneCuts}
                      onChange={(e) => setDetectSceneCuts(e.target.checked)}
                    />
                    <span>自动标记剪辑点</span>
                  </label>
                </div>
              </div>
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                disabled={running || uploading}
                onClick={() => {
                  void handleRerunRequest({
                    stageParamsOverride: {
                      videoUnderstandingModel: selectedVideoModel,
                      samplingPreset,
                      detectSceneCuts,
                    },
                    forceRerun: true,
                  })
                }}
              >
                {running ? <span className="wf-spinner" /> : <AppIcon name="sparkles" className="h-3.5 w-3.5" />}
                <span>
                  {running
                    ? `正在解析视频剧本…${elapsedSeconds > 0 ? ` (${elapsedSeconds}s)` : ''}`
                    : runMode === 'auto'
                      ? '开始解析视频剧本（全流程）'
                      : '开始解析视频剧本'}
                </span>
              </button>
            </div>
          </div>
        ) : simpleMode ? (
          <div className="flex flex-col gap-3">
            <WorkflowSourceInput
              size="hero"
              mode={sourceMode}
              video={null}
              script={pastedScript}
              uploading={uploading}
              uploadProgress={uploadProgress}
              uploadingFileName={uploadingFileName}
              disabled={running}
              onModeChange={setSourceMode}
              onPickFile={(file) => void uploadLocalVideo(file)}
              onClearVideo={() => undefined}
              onCancelUpload={uploading ? handleCancelUpload : undefined}
              onScriptChange={setPastedScript}
            />
            {sourceMode === 'script' ? (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  className="wf-btn wf-btn-primary"
                  data-testid="wf-s1-parse-script-btn"
                  disabled={running || uploading || !pastedScript.trim()}
                  onClick={() => void handleImportPastedScript('script_analysis')}
                >
                  <AppIcon name="sparkles" className="h-3.5 w-3.5" />
                  <span>{running ? '正在按 S1 Skill 解析…' : '按当前 S1 Skill 解析并格式化剧本'}</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className={`wf-s1-dropzone${dragOver ? ' is-dragover' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragOver(false)
              const file = event.dataTransfer.files?.[0]
              if (file) void uploadLocalVideo(file)
            }}
          >
            <span className="wf-s1-dropzone-icon">
              {uploading || running ? (
                <span className="wf-spinner" />
              ) : (
                <AppIcon name="cloudUpload" className="h-6 w-6" />
              )}
            </span>
            <div className="wf-s1-dropzone-title">
              {uploading
                ? '正在上传视频至资产库…'
                : running
                  ? '正在调用视频理解拆解剧本与分拍…'
                  : '拖入参考视频，或选择资产库视频开始解析'}
            </div>
            <div className="wf-s1-dropzone-sub">
              支持 MP4 / MOV / WEBM / AVI · 自动提取时间码节拍、镜头动作、对白与前 3 秒钩子
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3" style={{ marginTop: 4 }}>
              {renderVideoModelPills('视频理解模型')}
              <div className="wf-param-group">
                <span className="wf-param-label">解析精度</span>
                <div className="wf-param-pills">
                  {([
                    { value: 'fast', label: '快速' },
                    { value: 'standard', label: '标准' },
                    { value: 'detailed', label: '精细切镜' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`wf-param-pill${samplingPreset === opt.value ? ' is-active' : ''}`}
                      onClick={() => setSamplingPreset(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="wf-s1-dropzone-actions">
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                disabled={uploading || running}
                onClick={() => fileInputRef.current?.click()}
              >
                <AppIcon name="upload" className="h-3.5 w-3.5" />上传本地视频
              </button>
              <button
                type="button"
                className="wf-btn"
                disabled={uploading || running}
                onClick={() => setShowVideoPicker(true)}
              >
                <AppIcon name="folderOpen" className="h-3.5 w-3.5" />从资产库选取视频
              </button>
            </div>
          </div>
        )}

        {stageState.error ? (
          <div className="wf-stale-banner" data-expert-only>
            <div className="wf-stale-banner-main">
              <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
              <span>上次解析失败：{stageState.error}</span>
            </div>
          </div>
        ) : null}

        <div className="wf-divider" data-expert-only>导入已有剧本，按当前 S1 Skill 解析并格式化</div>

        <div className="wf-s1-paste-box" data-expert-only>
          <input
            ref={scriptFileInputRef}
            type="file"
            accept={SCRIPT_FILE_ACCEPT}
            hidden
            data-testid="wf-s1-script-file-input"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void handleImportScriptFile(file)
            }}
          />
          <label className="wf-label" htmlFor="wf-s1-paste-textarea">
            已有文字剧本 / 分场大纲 / 口播稿（将经 S1 标准化拆解为结构化节拍，支持 .txt / .md / .srt / .docx / .pdf）
          </label>
          <textarea
            id="wf-s1-paste-textarea"
            className="wf-textarea"
            rows={6}
            value={pastedScript}
            onChange={(e) => setPastedScript(e.target.value)}
            placeholder={'例：\n场景1 城市夜景高楼天台\n女主站在边缘，冷风吹起风衣，手持发光神秘吊坠。\n女主：三年前你们欠我的，今晚加倍讨回来！\n\n场景2 奢华宴会厅\n大门轰然推开，全场宾客惊愕回头……'}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="wf-field-hint wf-num">
              当前字数：{pastedScript.trim().length} 字
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="wf-btn"
                disabled={running || uploading || extractingScriptFile}
                onClick={() => scriptFileInputRef.current?.click()}
              >
                <AppIcon name="fileText" className="h-3.5 w-3.5" />
                {extractingScriptFile ? '正在读取文件…' : '上传剧本文件'}
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                data-testid="wf-s1-parse-script-btn"
                disabled={running || uploading || !pastedScript.trim()}
                onClick={() => void handleImportPastedScript('script_analysis')}
              >
                <AppIcon name="sparkles" className="h-3.5 w-3.5" />按当前 S1 Skill 解析并格式化剧本
              </button>
              <button
                type="button"
                className="wf-btn"
                disabled={running || uploading || !pastedScript.trim()}
                onClick={() => void handleImportPastedScript('asset_extraction')}
              >
                <AppIcon name="image" className="h-3.5 w-3.5" />直接解析资产 (S3)
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-stage"
                disabled={running || uploading || !pastedScript.trim()}
                onClick={() => void handleImportPastedScript('script_rewrite')}
              >
                <AppIcon name="arrowRight" className="h-3.5 w-3.5" />导入并进入洗稿 (S2)
              </button>
            </div>
          </div>
        </div>

        {showVideoPicker ? (
          <MaterialPickerDialog
            projectId={projectId}
            type="video"
            title="从资产库选取参考视频"
            onSelect={(mat) => void handleSelectLibraryVideo(mat)}
            onClose={() => setShowVideoPicker(false)}
          />
        ) : null}
      </div>
    )
  }

  // Parsed Split Workbench
  return (
    <div className="wf-stage-root" data-stage="script_analysis">
      <div ref={toolbarRef} className={`wf-stage-toolbar${toolbarStuck ? ' is-stuck' : ''}`}>
        <div className="wf-stage-toolbar-info">
          <span className="wf-stage-toolbar-title">原剧本</span>
          <span
            className="wf-stage-toolbar-meta wf-num"
            title={draft.sourceMode !== 'pasted_script' && draft.arkModel ? `解析引擎：${resolveVideoUnderstandingModelLabel(draft.arkModel)}` : undefined}
          >
            {[
              draft.genre,
              draft.chapters && draft.chapters.length > 0 ? `${draft.chapters.length} 章` : null,
              `${draft.beats.length} 拍`,
              `${draft.estimatedDurationSec}s`,
            ].filter(Boolean).join(' · ')}
          </span>
          {draft.editedScriptText ? <span className="wf-badge" title="后续步骤使用你修改后的版本，原文仍保留">已编辑</span> : null}
          <StageCostMeta cost={cost} />
        </div>
        {!isTrialView ? (
          <div className="wf-stage-toolbar-actions">
            <SaveState dirty={dirty} saving={saving} disabled={running} onSave={() => void handleSave()} />
            {onSkipRewriteAndNext && item.stageStates?.script_rewrite?.status !== 'skipped' ? (
              <button
                type="button"
                className="wf-btn wf-btn-subtle"
                data-testid="wf-s1-skip-rewrite"
                disabled={saving || running}
                title="跳过 S2 剧本改编，直接使用原剧本进入 S3 配图"
                onClick={() => void handleSkipRewriteAndNext()}
              >
                <AppIcon name="image" className="h-3.5 w-3.5" />
                <span>跳过改编，直接配图</span>
              </button>
            ) : null}
            <button
              type="button"
              className="wf-btn wf-btn-primary"
              disabled={saving || running}
              title="确认并进入下一步（⌘↵ / Ctrl+Enter）"
              onClick={() => void handleApprove()}
            >
              <span>{item.stageStates?.script_rewrite?.status === 'skipped' ? '确认并进入配图' : '确认并进入洗稿'}</span>
            </button>
          </div>
        ) : null}
      </div>
      {renderPhaseProgressStrip()}
      <div className={`wf-s1-split${simpleMode ? ' is-simple' : ''}`}>
        {hiddenFileInput}

      {/* Left 42%: Cinema Video Player or Pasted-Script Source Card */}
      <div className="wf-s1-media-col">
        {playableVideoUrl ? (
          <div className="wf-s1-player-wrap">
            <div className="wf-s1-player-frame nori-force-dark">
              <video
                ref={videoRef}
                src={playableVideoUrl}
                className={`wf-s1-video${isPortraitVideo ? ' is-portrait' : ''}`}
                controls
                playsInline
                preload="none"
                poster={toVideoPosterUrl(playableVideoUrl, 480) || undefined}
                onError={event => { retryVideoProxy(event.currentTarget) }}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget
                  if (el.videoWidth && el.videoHeight) {
                    setIsPortraitVideo(el.videoHeight > el.videoWidth)
                  }
                }}
              />
            </div>
            <div className="wf-s1-media-meta">
              <div className="flex items-center gap-2 min-w-0">
                <AppIcon name="video" className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate font-semibold">
                  {item.inputPayload.sourceVideoFileName || draft.title || '参考视频'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="wf-num">{formatSec(currentTime)}</span>
                <span>·</span>
                <span className="wf-num">约 {draft.estimatedDurationSec}s</span>
              </div>
            </div>
            {draft.cutHints && draft.cutHints.length > 0 ? (
              <div className="wf-s1-cut-markers" aria-label="自动检测剪辑点">
                <span className="text-[11px] opacity-70 self-center mr-1">切镜点</span>
                {draft.cutHints.slice(0, 18).map((cutSec, idx) => (
                  <button
                    key={`${cutSec}-${idx}`}
                    type="button"
                    className="wf-timecode-btn"
                    onClick={() => seekToSecond(cutSec)}
                  >
                    {formatSec(cutSec)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="wf-card">
            <div className="wf-card-head">
              <div className="wf-card-title">
                <AppIcon name="fileText" className="h-4 w-4" />
                <span>{simpleMode ? '文字剧本' : (draft.arkModel ? '文字剧本（S1 Skill 解析标准化）' : '文字剧本（免模型结构化直通）')}</span>
              </div>
              <span className="wf-badge is-stage" data-testid="wf-s1-text-mode-badge">
                {draft.arkModel ? '经 S1 Skill 解析标准化' : '免模型结构化直通'}
              </span>
            </div>
            <div className="wf-card-body flex flex-col gap-3">
              <p className="wf-field-hint" data-expert-only>
                {draft.arkModel
                  ? '当前条目已按当前 S1 Skill 解析并标准化为结构化原剧本。你可以在右侧逐拍编辑，也可以随时切换参考视频或重新解析。'
                  : '当前条目为完整结构化导入，已免模型直通映射为原剧本。你可以在右侧逐拍编辑，也可以随时按当前 S1 Skill 重新解析。'}
              </p>
              <div className="wf-meta-line wf-num">
                {draft.beats.length} 个节拍 · 预估 {draft.estimatedDurationSec}s{draft.estimatedDurationSec >= 120 ? `（约 ${(draft.estimatedDurationSec / 60).toFixed(draft.estimatedDurationSec % 60 === 0 ? 0 : 1)} 分）` : ''} · {draft.characters.length} 角色
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {item.inputPayload.pastedScript?.trim() ? (
                  <button
                    type="button"
                    className="wf-btn wf-btn-stage wf-btn-sm"
                    disabled={uploading || running}
                    onClick={() => {
                      const raw = item.inputPayload.pastedScript?.trim()
                      if (raw) {
                        void handleRerunRequest({ forceRerun: true, pastedScript: raw })
                      }
                    }}
                  >
                    {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                    <span>按当前 S1 Skill 重新解析并格式化</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="wf-btn wf-btn-sm"
                  disabled={uploading || running}
                  onClick={() => setShowRepasteBox((v) => !v)}
                >
                  <AppIcon name="edit" className="h-3.5 w-3.5" />重新粘贴原稿
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-sm"
                  disabled={uploading || running}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <AppIcon name="upload" className="h-3.5 w-3.5" />改为上传视频
                </button>
              </div>
              {showRepasteBox ? (
                <div className="flex flex-col gap-2 pt-2 border-t border-[var(--fos-border-soft)]">
                  <input
                    ref={scriptFileInputRef}
                    type="file"
                    accept={SCRIPT_FILE_ACCEPT}
                    hidden
                    data-testid="wf-s1-repaste-file-input"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0]
                      e.currentTarget.value = ''
                      if (file) void handleImportScriptFile(file)
                    }}
                  />
                  <textarea
                    className="wf-textarea"
                    rows={5}
                    value={pastedScript}
                    onChange={(e) => setPastedScript(e.target.value)}
                    placeholder="粘贴新的完整剧本文本，或上传 .txt / .md / .srt / .docx / .pdf…"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className="wf-btn wf-btn-ghost wf-btn-xs"
                      disabled={running || extractingScriptFile}
                      onClick={() => scriptFileInputRef.current?.click()}
                    >
                      {extractingScriptFile ? '读取中…' : '上传文件'}
                    </button>
                    <button type="button" className="wf-btn wf-btn-ghost wf-btn-xs" onClick={() => setShowRepasteBox(false)}>
                      取消
                    </button>
                    <button
                      type="button"
                      className={`wf-btn${simpleMode ? '' : ' wf-btn-stage'} wf-btn-xs`}
                      disabled={running || !pastedScript.trim()}
                      onClick={() => void handleImportPastedScript('script_rewrite')}
                    >
                      {simpleMode ? '换成这段' : '替换并重拆节拍'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* Quick Video Controls & Re-analyze Card */}
        {playableVideoUrl && simpleMode ? (
          <div className="wf-s1-source-bar">
            <span className="wf-s1-source-name" title={item.inputPayload.sourceVideoFileName || draft.title}>
              {item.inputPayload.sourceVideoFileName || draft.title || '参考视频'}
            </span>
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-xs"
              disabled={running || uploading}
              onClick={() => setShowVideoPicker(true)}
            >
              换一个
            </button>
            <button
              type="button"
              className="wf-btn wf-btn-ghost wf-btn-xs"
              disabled={running || uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              上传新的
            </button>
          </div>
        ) : null}
        {playableVideoUrl ? (
          <div className="wf-card" data-expert-only>
            <div className="wf-card-body flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {renderVideoModelPills('视频理解模型')}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="wf-param-label">采样粒度</span>
                <div className="wf-param-pills">
                  {([
                    { value: 'fast', label: '快速' },
                    { value: 'standard', label: '标准' },
                    { value: 'detailed', label: '精细' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`wf-param-pill${samplingPreset === opt.value ? ' is-active' : ''}`}
                      onClick={() => setSamplingPreset(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="wf-btn wf-btn-stage wf-btn-sm"
                  disabled={running || uploading}
                  onClick={() => {
                    void handleRerunRequest({
                      stageParamsOverride: {
                        videoUnderstandingModel: selectedVideoModel,
                        samplingPreset,
                        detectSceneCuts,
                      },
                      forceRerun: true,
                    })
                  }}
                >
                  {running ? <span className="wf-spinner" /> : <AppIcon name="refresh" className="h-3.5 w-3.5" />}
                  <span>{running ? `解析中 ${elapsedSeconds}s` : '重新解析'}</span>
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-sm"
                  disabled={running || uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <AppIcon name="upload" className="h-3.5 w-3.5" />更换视频
                </button>
                <button
                  type="button"
                  className="wf-btn wf-btn-ghost wf-btn-sm"
                  disabled={running || uploading}
                  onClick={() => setShowVideoPicker(true)}
                >
                  <AppIcon name="folderOpen" className="h-3.5 w-3.5" />资产库替换
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Long-Video Chapters Overview */}
        {draft.chapters && draft.chapters.length > 0 ? (
          <div className="wf-card">
            <div className="wf-card-head">
              <span className="wf-card-title">
                <AppIcon name="fileText" className="h-3.5 w-3.5" />分章结构
              </span>
              <span className="wf-badge is-stage wf-num">
                {draft.chapters.length} 章{draft.longVideoMeta?.segmented ? ` · ${draft.longVideoMeta.segmentCount} 段归并` : ''}
              </span>
            </div>
            <div className="wf-card-body flex flex-col gap-2 text-[12px]">
              {draft.chapters.map((chapter) => (
                <button
                  key={`chapter-${chapter.chapterIndex}`}
                  type="button"
                  className="text-left rounded-md px-2.5 py-2 border border-[var(--fos-border-soft)] hover:border-[var(--fos-primary)] transition-colors flex flex-col gap-1"
                  onClick={() => seekToSecond(chapter.startSec)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">
                      第 {chapter.chapterIndex} 章 · {chapter.title}
                    </span>
                    <span className="wf-num text-[11px] opacity-75 shrink-0">{chapter.timecode}</span>
                  </div>
                  {chapter.summary ? (
                    <span className="text-[11px] opacity-80 line-clamp-2">{chapter.summary}</span>
                  ) : null}
                  <span className="text-[10px] opacity-60 wf-num">
                    节拍 #{chapter.beatStartIndex}–#{chapter.beatEndIndex}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Extracted Elements Quick Summary */}
        {(draft.characters.length > 0 || draft.locations.length > 0 || draft.props.length > 0) ? (
          <div className={`wf-card${simpleMode ? ' wf-s1-elements' : ''}`}>
            <div
              className="wf-card-head"
              {...(simpleMode
                ? {
                    role: 'button',
                    tabIndex: 0,
                    'aria-expanded': elementsOpen,
                    onClick: () => setElementsOpen((value) => !value),
                    onKeyDown: (event: ReactKeyboardEvent) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setElementsOpen((value) => !value)
                      }
                    },
                  }
                : {})}
            >
              <span className="wf-card-title">
                <AppIcon name="sparkles" className="h-3.5 w-3.5" />{simpleMode ? '角色 · 场景 · 道具' : '识别到的核心要素'}
              </span>
              <span className="wf-badge is-muted wf-num">
                {draft.characters.length}角 · {draft.locations.length}景 · {draft.props.length}物
              </span>
              {simpleMode ? <AppIcon name={elementsOpen ? 'chevronUp' : 'chevronDown'} className="h-3.5 w-3.5" /> : null}
            </div>
            {!simpleMode || elementsOpen ? (
            <div className="wf-card-body flex flex-col gap-2.5 text-[12px]">
              {draft.characters.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="wf-param-label">角色</span>
                  {draft.characters.map((ch, idx) => (
                    <span key={`${ch.name}-${idx}`} className="wf-badge is-stage" title={`${ch.role} · ${ch.traits}`}>
                      {ch.name}
                    </span>
                  ))}
                </div>
              ) : null}
              {draft.locations.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="wf-param-label">场景</span>
                  {draft.locations.map((loc, idx) => (
                    <span key={`${loc.name}-${idx}`} className="wf-badge" title={loc.description}>
                      {loc.name}
                    </span>
                  ))}
                </div>
              ) : null}
              {draft.props.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="wf-param-label">道具</span>
                  {draft.props.map((prop, idx) => (
                    <span key={`${prop.name}-${idx}`} className="wf-badge is-muted" title={prop.description}>
                      {prop.name}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Right 58%: Editable Summary + Beats */}
      <div className="wf-s1-script-col">
        {saveError ? (
          <div className="wf-stale-banner wf-save-error" role="alert">
            <div className="wf-stale-banner-main">
              <AppIcon name="alert" className="wf-stale-banner-icon h-4 w-4" />
              <span>保存失败：{saveError}（修改仍在本地，可点击重试）</span>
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
              <button
                type="button"
                className="wf-btn wf-btn-ghost wf-btn-xs"
                onClick={() => setSaveError(null)}
              >
                关闭
              </button>
            </div>
          </div>
        ) : null}
        <div className="wf-s1-summary">
          <div className="wf-field-row">
            <div className="wf-field">
              <label className="wf-label">剧目标题</label>
              <input
                className="wf-input wf-input-sm"
                value={draft.title}
                readOnly={isTrialView}
                onChange={(e) => updateDraftField('title', e.target.value)}
              />
            </div>
            <div className="wf-field">
              <label className="wf-label">预估时长（秒）</label>
              <input
                type="number"
                min={5}
                max={3600}
                step={5}
                className="wf-input wf-input-sm wf-num"
                value={draft.estimatedDurationSec}
                readOnly={isTrialView}
                aria-label="预估时长（秒）"
                onChange={(e) => {
                  const n = Math.round(Number(e.target.value))
                  if (Number.isFinite(n) && n >= 5 && n <= 3600) {
                    updateDraftField('estimatedDurationSec', n)
                  }
                }}
              />
            </div>
          </div>

          <div className="wf-field">
            <label className="wf-label">前 3 秒钩子与节奏分析</label>
            <input
              className="wf-input wf-input-sm"
              value={draft.hookAnalysis || ''}
              readOnly={isTrialView}
              placeholder="开场冲突、悬念或视觉抓手分析…"
              onChange={(e) => updateDraftField('hookAnalysis', e.target.value)}
            />
          </div>

          <div className="wf-field">
            <label className="wf-label">故事梗概</label>
            <textarea
              className="wf-textarea"
              rows={2}
              value={draft.summary}
              readOnly={isTrialView}
              onChange={(e) => updateDraftField('summary', e.target.value)}
            />
          </div>
        </div>

        {/* Editable Beats */}
        <datalist id={`wf-s1-speakers-${item.id}`}>
          {Array.from(new Set([
            ...draft.characters.map((ch) => ch.name).filter(Boolean),
            '旁白',
            '画外音',
            '众人',
          ])).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>

        <div className="wf-beat-list">
          {draft.beats.map((beat, idx) => {
            const isActive = idx === activeBeatIndex
            const extrasKey = `${item.id}:${idx}`
            const extrasOpen = openBeatExtras.has(extrasKey)
            const beatLines = getBeatDialogueLines(beat)
            const extrasSummary = [
              beat.sfxOrMusic ? `音效：${beat.sfxOrMusic}` : '',
              beat.hookNote ? `钩子：${beat.hookNote}` : '',
            ].filter(Boolean).join('　·　')
            return (
              <article
                key={`${beat.beatIndex}-${idx}`}
                className={`wf-beat-card${isActive ? ' is-active' : ''}`}
              >
                <div className="wf-beat-head">
                  <div className="wf-beat-head-left flex-1">
                    <span className="wf-beat-index">#{String(idx + 1).padStart(2, '0')}</span>
                    <button
                      type="button"
                      className={`wf-timecode-btn${isActive ? ' is-playing' : ''}`}
                      disabled={!playableVideoUrl || typeof beat.startSec !== 'number'}
                      title={playableVideoUrl ? (isActive ? '点击暂停或重新播放该时间点' : '点击跳转到视频对应时间点') : '纯文字剧本模式无时间轴'}
                      onClick={() => seekToSecond(beat.startSec, isActive)}
                    >
                      <AppIcon name={isActive ? 'pause' : 'play'} className="h-3 w-3" />
                      <span>{formatBeatTimecode(beat)}</span>
                    </button>
                    <input
                      className="wf-input wf-input-sm wf-input-quiet wf-beat-heading flex-1 min-w-[140px]"
                      value={beat.sceneHeading}
                      readOnly={isTrialView}
                      placeholder="场景 / 镜头标题"
                      onChange={(e) => updateBeat(idx, { sceneHeading: e.target.value })}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {canManageSkills && onQuoteSnippet ? (
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-xs wf-reveal"
                        data-expert-only
                        title="引用本拍内容到右侧 Skill 调优面板"
                        onClick={() => {
                          const speechLines = formatBeatDialogueForScript(beat)
                          onQuoteSnippet({
                            label: `S1 节拍 #${String(idx + 1).padStart(2, '0')} (${formatBeatTimecode(beat)})`,
                            text: `[${formatBeatTimecode(beat)}] ${beat.sceneHeading}\n画面：${beat.visualAction}${speechLines.length > 0 ? `\n${speechLines.join('\n')}` : ''}${beat.sfxOrMusic ? `\n音效：${beat.sfxOrMusic}` : ''}`,
                          })
                        }}
                      >
                        <AppIcon name="sparkles" className="h-3 w-3" />引用调优
                      </button>
                    ) : null}
                    {!isTrialView && draft.beats.length > 1 ? (
                      <button
                        type="button"
                        className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs is-danger wf-reveal"
                        title="删除本拍"
                        aria-label={`删除节拍 ${idx + 1}`}
                        onClick={() => void removeBeat(idx)}
                      >
                        <AppIcon name="trash" className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="wf-field">
                  <label className="wf-label" data-expert-only>画面与运镜</label>
                  <textarea
                    className="wf-textarea"
                    rows={2}
                    value={beat.visualAction}
                    readOnly={isTrialView}
                    placeholder="描述人物动作、景别、运镜与核心道具…"
                    onChange={(e) => updateBeat(idx, { visualAction: e.target.value })}
                  />
                </div>

                <div className="wf-beat-dialogue-box">
                  <div className="wf-beat-dialogue-head">
                    <div className="wf-beat-dialogue-head-left">
                      <span className="wf-label">台词与人声</span>
                      {beatLines.length > 0 ? (
                        <span className="wf-badge is-muted wf-num">{beatLines.length} 条</span>
                      ) : null}
                    </div>
                    {!isTrialView ? (
                      <div className="wf-beat-dialogue-actions">
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs"
                          onClick={() => addBeatDialogueLine(idx, 'dialogue')}
                        >
                          <AppIcon name="plus" className="h-3 w-3" />添加台词
                        </button>
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs"
                          title="新增一条画外音（OS）"
                          onClick={() => addBeatDialogueLine(idx, 'offscreen')}
                        >
                          + 画外音
                        </button>
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost wf-btn-xs"
                          title="新增一条旁白（VO）"
                          onClick={() => addBeatDialogueLine(idx, 'voiceover')}
                        >
                          + 旁白
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {beatLines.length > 0 ? (
                    <div className="wf-dialogue-list">
                      {beatLines.map((line, lineIdx) => {
                        const spanVal: ScriptDialogueSpan = line.span || 'single'
                        const isCrossBeat = spanVal !== 'single'
                        return (
                          <div
                            key={`dl-${beat.beatIndex}-${lineIdx}`}
                            className={`wf-dialogue-row is-${line.delivery}${isCrossBeat ? ' is-cross' : ''}`}
                          >
                            <div className="wf-dialogue-controls">
                              <input
                                className="wf-input wf-input-sm wf-input-xs wf-dialogue-speaker"
                                list={`wf-s1-speakers-${item.id}`}
                                value={line.speaker}
                                readOnly={isTrialView}
                                aria-label={`节拍 ${idx + 1} 第 ${lineIdx + 1} 条说话人`}
                                placeholder="说话人"
                                onChange={(e) => updateBeatDialogueLineField(idx, lineIdx, { speaker: e.target.value })}
                              />
                              <select
                                className={`wf-select wf-select-xs wf-dialogue-delivery is-${line.delivery}`}
                                value={line.delivery}
                                disabled={isTrialView}
                                aria-label={`节拍 ${idx + 1} 第 ${lineIdx + 1} 条发声方式`}
                                onChange={(e) => updateBeatDialogueLineField(idx, lineIdx, {
                                  delivery: e.target.value as ScriptDialogueDelivery,
                                })}
                              >
                                {SCRIPT_DIALOGUE_DELIVERIES.map((d) => (
                                  <option key={d} value={d}>{SCRIPT_DIALOGUE_DELIVERY_LABELS[d]}</option>
                                ))}
                              </select>
                              <select
                                className={`wf-select wf-select-xs wf-dialogue-span${isCrossBeat ? ' is-cross' : ''}`}
                                value={spanVal}
                                disabled={isTrialView}
                                aria-label={`节拍 ${idx + 1} 第 ${lineIdx + 1} 条跨镜状态`}
                                title="标注是否为跨镜头台词"
                                onChange={(e) => updateBeatDialogueLineField(idx, lineIdx, {
                                  span: e.target.value as ScriptDialogueSpan,
                                })}
                              >
                                {SCRIPT_DIALOGUE_SPANS.map((s) => (
                                  <option key={s} value={s}>{SCRIPT_DIALOGUE_SPAN_LABELS[s]}</option>
                                ))}
                              </select>
                            </div>
                            <textarea
                              className="wf-textarea wf-dialogue-text"
                              rows={line.text.length > 34 ? 2 : 1}
                              value={line.text}
                              readOnly={isTrialView}
                              aria-label={`节拍 ${idx + 1} 第 ${lineIdx + 1} 条台词内容`}
                              placeholder={
                                line.delivery === 'voiceover'
                                  ? '输入旁白或口播内容…'
                                  : line.delivery === 'offscreen'
                                    ? '输入画外音内容…'
                                    : line.delivery === 'inner_monologue'
                                      ? '输入角色内心独白…'
                                      : '输入台词内容…'
                              }
                              onChange={(e) => updateBeatDialogueLineField(idx, lineIdx, { text: e.target.value })}
                            />
                            {!isTrialView ? (
                              <button
                                type="button"
                                className="wf-btn wf-btn-ghost wf-btn-icon wf-btn-xs is-danger wf-dialogue-remove"
                                title="删除此条台词"
                                aria-label={`删除节拍 ${idx + 1} 第 ${lineIdx + 1} 条台词`}
                                onClick={() => removeBeatDialogueLine(idx, lineIdx)}
                              >
                                <AppIcon name="close" className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="wf-dialogue-empty">
                      <span>本镜暂无台词（纯画面 / 动作镜头）</span>
                    </div>
                  )}
                </div>

                {extrasOpen ? (
                  <>
                    <div className="wf-field-row">
                      <div className="wf-field">
                        <label className="wf-label">时间码</label>
                        <input
                          className="wf-input wf-input-sm"
                          value={beat.timecode || ''}
                          readOnly={isTrialView}
                          placeholder="例如 00:05–00:12"
                          onChange={(e) => updateBeat(idx, { timecode: e.target.value })}
                        />
                      </div>
                      <div className="wf-field">
                        <label className="wf-label">音效 / 配乐</label>
                        <input
                          className="wf-input wf-input-sm"
                          value={beat.sfxOrMusic || ''}
                          readOnly={isTrialView}
                          placeholder="BGM 情绪转折、环境音或重音音效…"
                          onChange={(e) => updateBeat(idx, { sfxOrMusic: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="wf-field">
                      <label className="wf-label">钩子 / 情绪备注</label>
                      <input
                        className="wf-input wf-input-sm"
                        value={beat.hookNote || ''}
                        readOnly={isTrialView}
                        placeholder="本拍的留存点、情绪爆发或信息转折…"
                        onChange={(e) => updateBeat(idx, { hookNote: e.target.value })}
                      />
                    </div>
                  </>
                ) : null}

                <div className="wf-beat-extra" data-expert-only>
                  <span className="wf-beat-extra-text" title={!extrasOpen && extrasSummary ? extrasSummary : undefined}>
                    {extrasOpen ? '' : extrasSummary}
                  </span>
                  <button
                    type="button"
                    className="wf-btn wf-btn-ghost wf-btn-xs shrink-0"
                    aria-expanded={extrasOpen}
                    onClick={() => toggleBeatExtras(extrasKey)}
                  >
                    <span>{extrasOpen ? '收起' : '时间码 · 音效 · 备注'}</span>
                    <AppIcon name={extrasOpen ? 'chevronUp' : 'chevronDown'} className="h-3 w-3" />
                  </button>
                </div>
              </article>
            )
          })}
        </div>

        {!isTrialView ? (
          <button type="button" className="wf-add-row" onClick={addBeat}>
            <AppIcon name="plus" className="h-3.5 w-3.5" />新增节拍
          </button>
        ) : null}
      </div>

      {showVideoPicker ? (
        <MaterialPickerDialog
          projectId={projectId}
          type="video"
          title="从资产库选取参考视频"
          onSelect={(mat) => void handleSelectLibraryVideo(mat)}
          onClose={() => setShowVideoPicker(false)}
        />
      ) : null}
      </div>
    </div>
  )
})
