'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AppIcon } from '@/components/ui/icons'
import { ViewportPopover } from '@/components/ui/viewport-popover'
import { CANVAS_VIDEO_DURATION_MAX, isBopbopModelKey } from '@/lib/canvas/generator-options'
import {
  VIDEO_UNDERSTANDING_MODEL_OPTIONS,
  normalizeVideoUnderstandingModel,
  type ImageAspectRatio,
  type ImageQualityLevel,
  type VideoAspectRatio,
  type VideoInputMode,
  type WorkflowModelConfig,
} from '@/lib/batch-workflow/types'
import {
  modelDeclaresNoImageResolution,
  normalizeImageAspectRatioForOptions,
  normalizeImageDraftForModel,
  normalizeVideoDraftForModel,
  readModelStringOptions,
  resolveImageAspectRatioOptions,
  type VideoModelCapabilities,
} from './model-config-normalize'
import { findMatchingVideoModel, resolveVideoModelMeta } from './workflow-client-utils'

export type ModelSlotKind = 'video_understanding' | 'text' | 'image' | 'video'

export interface GenerationConfigCapabilityOptions {
  resolution?: ReadonlyArray<string | number | boolean>
  resolutionOptions?: ReadonlyArray<string | number | boolean>
  resolutions?: ReadonlyArray<string | number | boolean>
  quality?: ReadonlyArray<string | number | boolean>
  qualityOptions?: ReadonlyArray<string | number | boolean>
  aspectRatio?: ReadonlyArray<string | number | boolean>
  aspectRatioOptions?: ReadonlyArray<string | number | boolean>
  duration?: ReadonlyArray<string | number | boolean>
  durationOptions?: ReadonlyArray<string | number | boolean>
  generationMode?: ReadonlyArray<string | number | boolean>
  generationModeOptions?: ReadonlyArray<string | number | boolean>
  generateAudio?: ReadonlyArray<string | number | boolean> | boolean
  generateAudioOptions?: ReadonlyArray<string | number | boolean>
  supportGenerateAudio?: boolean
  firstlastframe?: boolean
  firstLastFrame?: boolean
  supportsFirstFrame?: boolean
  minDurationSeconds?: number
  minDuration?: number
  maxDurationSeconds?: number
  maxDuration?: number
  [key: string]: unknown
}

export interface GenerationConfigOption {
  modelKey: string
  name: string
  label?: string
  description?: string | null
  available?: boolean
  configured?: boolean
  unavailableReason?: string | null
  runtimeModelKey?: string | null
  unitPriceCny?: number | null
  healthStatus?: string | null
  healthMessage?: string | null
  healthCheckedAt?: string | null
  options?: GenerationConfigCapabilityOptions | null
  firstLastFrame?: boolean
  supportGenerateAudio?: boolean
  supportsInpaint?: boolean
  supportsOmniReferenceTaskMode?: boolean
  omniReferenceTaskModes?: readonly string[]
  supportsAdaptiveAspectRatio?: boolean
  supportsAudioOnlyReference?: boolean
  supportsFirstFrame?: boolean
  inputSchema?: Record<string, unknown> | null
  raw?: {
    modelKey?: string
    name?: string
    available?: boolean
    configured?: boolean
    unavailableReason?: string | null
    runtimeModelKey?: string | null
    healthStatus?: string | null
    healthMessage?: string | null
    options?: GenerationConfigCapabilityOptions | null
    firstLastFrame?: boolean
    supportGenerateAudio?: boolean
    supportsInpaint?: boolean
    supportsOmniReferenceTaskMode?: boolean
    omniReferenceTaskModes?: readonly string[]
    supportsAdaptiveAspectRatio?: boolean
    supportsAudioOnlyReference?: boolean
    supportsFirstFrame?: boolean
    inputSchema?: Record<string, unknown> | null
    [key: string]: unknown
  } | null
}

export interface ModelConfigPopoverProps {
  kind: ModelSlotKind
  anchorRef: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  modelConfig: WorkflowModelConfig
  models: GenerationConfigOption[]
  saving?: boolean
  onApply: (patch: Partial<WorkflowModelConfig>) => Promise<void> | void
}

const SLOT_TITLES: Record<ModelSlotKind, { title: string; icon: 'film' | 'brain' | 'image' | 'video'; sub: string }> = {
  video_understanding: {
    title: '视频理解模型',
    icon: 'film',
    sub: '驱动 S1 参考视频拆解与原剧本提取',
  },
  text: {
    title: '文本推理模型',
    icon: 'brain',
    sub: '驱动剧本洗稿、资产拆解、分镜与 Skill 调优',
  },
  image: {
    title: '资产出图模型',
    icon: 'image',
    sub: '驱动 S3 角色、场景、道具定妆图生成',
  },
  video: {
    title: '分镜视频模型',
    icon: 'video',
    sub: '驱动 S4 能力约束与 S5 批量分镜视频出片',
  },
}

const TEXT_CREATIVITY_PRESETS: ReadonlyArray<{ value: number; label: string; hint: string }> = [
  { value: 0.3, label: '严谨 0.3', hint: '更贴合原剧本结构与约束' },
  { value: 0.7, label: '均衡 0.7', hint: '创意改编与稳定输出平衡' },
  { value: 1.0, label: '发散 1.0', hint: '高张力反转与强脑洞表达' },
]

const IMAGE_QUALITY_LABELS: Record<ImageQualityLevel, string> = {
  low: '低',
  medium: '中',
  high: '高',
}

const IMAGE_RESOLUTION_LABELS: Record<string, string> = {
  auto: '自动',
  '1K': '1K',
  '2K': '2K',
  '4K': '4K',
}

const VIDEO_RATIO_LABELS: Record<string, string> = {
  '9:16': '9:16',
  '16:9': '16:9',
  '3:4': '3:4',
  '4:3': '4:3',
  '1:1': '1:1',
  '21:9': '21:9',
  adaptive: '自适应',
}

const VIDEO_INPUT_MODE_OPTIONS: ReadonlyArray<{
  value: VideoInputMode
  label: string
  hint: string
}> = [
  { value: 'text', label: '全能参考', hint: '支持 @资产 多图与音频参考' },
  { value: 'image', label: '图生视频', hint: '以单张参考图作为首帧生成' },
  { value: 'firstlastframe', label: '首尾帧', hint: '以首帧与尾帧控制运镜起止' },
]

function getOptionMeta(model?: GenerationConfigOption | null, fallbackModelKey?: string | null) {
  const raw = model?.raw ?? null
  const options = (raw?.options ?? model?.options ?? null) as GenerationConfigCapabilityOptions | null
  const videoCaps = resolveVideoModelMeta(model, fallbackModelKey)
  if (!model) {
    return {
      hasKnownModel: false,
      options: null as GenerationConfigCapabilityOptions | null,
      firstLastFrame: videoCaps.supportsFirstLastFrame,
      supportGenerateAudio: videoCaps.supportGenerateAudio,
      supportsFirstFrame: videoCaps.supportsFirstFrame,
      supportsAdaptiveAspectRatio: videoCaps.supportsAdaptiveAspectRatio as boolean | undefined,
      aspectRatioOptions: videoCaps.aspectRatioOptions,
      resolutionOptions: videoCaps.resolutionOptions,
      durationOptions: videoCaps.durationOptions,
      minDurationSec: videoCaps.minDurationSec,
      maxDurationSec: videoCaps.maxDurationSec,
      runtimeModelKey: null as string | null,
      available: true,
      configured: true,
      healthStatus: null as string | null,
      healthMessage: null as string | null,
      unavailableReason: null as string | null,
    }
  }
  const runtimeModelKey = (typeof raw?.runtimeModelKey === 'string' && raw.runtimeModelKey.trim())
    ? raw.runtimeModelKey.trim()
    : (typeof model.runtimeModelKey === 'string' && model.runtimeModelKey.trim())
      ? model.runtimeModelKey.trim()
      : null
  const available = raw?.available !== false && model.available !== false
  const configured = raw?.configured !== false && model.configured !== false
  const healthStatus = (raw?.healthStatus ?? model.healthStatus ?? null) as string | null
  const healthMessage = (raw?.healthMessage ?? model.healthMessage ?? null) as string | null
  const unavailableReason = (raw?.unavailableReason ?? model.unavailableReason ?? null) as string | null
  return {
    hasKnownModel: true,
    options,
    firstLastFrame: videoCaps.supportsFirstLastFrame,
    supportGenerateAudio: videoCaps.supportGenerateAudio,
    supportsFirstFrame: videoCaps.supportsFirstFrame,
    supportsAdaptiveAspectRatio: videoCaps.supportsAdaptiveAspectRatio as boolean | undefined,
    aspectRatioOptions: videoCaps.aspectRatioOptions,
    resolutionOptions: videoCaps.resolutionOptions,
    durationOptions: videoCaps.durationOptions,
    minDurationSec: videoCaps.minDurationSec,
    maxDurationSec: videoCaps.maxDurationSec,
    runtimeModelKey,
    available,
    configured,
    healthStatus,
    healthMessage,
    unavailableReason,
  }
}

type OptionMeta = ReturnType<typeof getOptionMeta>

function buildVideoNormalizationCaps(
  meta: OptionMeta,
  fallbackDurationSec?: number,
): VideoModelCapabilities {
  if (!meta.hasKnownModel) {
    return {
      resolutionOptions: [],
      aspectRatioOptions: meta.aspectRatioOptions,
      durationOptions: [],
      minDurationSec: 1,
      maxDurationSec: Math.max(CANVAS_VIDEO_DURATION_MAX, fallbackDurationSec || 15),
      firstLastFrame: true,
      firstFrame: meta.supportsFirstFrame,
      supportGenerateAudio: true,
    }
  }
  return {
    resolutionOptions: meta.resolutionOptions,
    aspectRatioOptions: meta.aspectRatioOptions,
    durationOptions: meta.durationOptions,
    minDurationSec: meta.minDurationSec,
    maxDurationSec: meta.maxDurationSec,
    firstLastFrame: meta.firstLastFrame,
    firstFrame: meta.supportsFirstFrame,
    supportGenerateAudio: meta.supportGenerateAudio,
  }
}

function isSameModelConfigDraft(a: WorkflowModelConfig, b: WorkflowModelConfig): boolean {
  return (
    a.videoUnderstandingModel === b.videoUnderstandingModel
    && a.textModelKey === b.textModelKey
    && a.imageModelKey === b.imageModelKey
    && a.videoModelKey === b.videoModelKey
    && a.textCreativity === b.textCreativity
    && a.imageAspectRatio === b.imageAspectRatio
    && a.imageResolution === b.imageResolution
    && a.imageQuality === b.imageQuality
    && a.videoAspectRatio === b.videoAspectRatio
    && a.videoResolution === b.videoResolution
    && a.videoDurationSeconds === b.videoDurationSeconds
    && a.videoGenerateAudio === b.videoGenerateAudio
    && a.videoInputMode === b.videoInputMode
    && a.visualStyleId === b.visualStyleId
    && a.visualStyleName === b.visualStyleName
    && a.visualStylePrompt === b.visualStylePrompt
  )
}

function modelDisplayName(model: GenerationConfigOption): string {
  return (model.label || model.name || model.modelKey).trim()
}

export function ModelConfigPopover({
  kind,
  anchorRef,
  open,
  onClose,
  modelConfig,
  models,
  saving = false,
  onApply,
}: ModelConfigPopoverProps) {
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<WorkflowModelConfig>(modelConfig)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirtyRef = useRef(false)
  const prevSessionRef = useRef<{ open: boolean; kind: ModelSlotKind }>({ open: false, kind })
  const prevSyncedVideoRef = useRef<{ modelKey: string; supportGenerateAudio: boolean } | null>(null)

  const updateDraft = useCallback(
    (updater: WorkflowModelConfig | ((prev: WorkflowModelConfig) => WorkflowModelConfig)) => {
      dirtyRef.current = true
      setDraft(updater)
    },
    [],
  )

  useEffect(() => {
    if (!open) {
      dirtyRef.current = false
      prevSessionRef.current = { open: false, kind }
      prevSyncedVideoRef.current = null
      return
    }
    const justOpenedOrSwitchedSlot = !prevSessionRef.current.open || prevSessionRef.current.kind !== kind
    prevSessionRef.current = { open: true, kind }
    if (justOpenedOrSwitchedSlot) {
      dirtyRef.current = false
      prevSyncedVideoRef.current = null
      setSearch('')
      setError(null)
    }
    if (dirtyRef.current) return
    let nextDraft = modelConfig
    if (kind === 'video') {
      const matched = findMatchingVideoModel(modelConfig.videoModelKey, models)
      if (matched) {
        const meta = getOptionMeta(matched, modelConfig.videoModelKey)
        const prevSynced = prevSyncedVideoRef.current
        const switchedFromOtherOrNonAudio = prevSynced !== null && (
          prevSynced.modelKey !== modelConfig.videoModelKey
          || !prevSynced.supportGenerateAudio
        )
        prevSyncedVideoRef.current = {
          modelKey: modelConfig.videoModelKey,
          supportGenerateAudio: meta.supportGenerateAudio,
        }
        nextDraft = {
          ...modelConfig,
          ...normalizeVideoDraftForModel(
            modelConfig,
            buildVideoNormalizationCaps(meta, modelConfig.videoDurationSeconds),
            { resetAudioToDefault: switchedFromOtherOrNonAudio },
          ),
        }
      } else {
        prevSyncedVideoRef.current = models.length > 0
          ? {
              modelKey: modelConfig.videoModelKey,
              supportGenerateAudio: false,
            }
          : null
      }
    }
    setDraft((prev) => (isSameModelConfigDraft(prev, nextDraft) ? prev : nextDraft))
  }, [open, kind, modelConfig, models])

  const selectedModelKey = kind === 'video_understanding'
    ? draft.videoUnderstandingModel
    : kind === 'text'
      ? draft.textModelKey
      : kind === 'image'
        ? draft.imageModelKey
        : draft.videoModelKey

  const selectedModel = useMemo(
    () => (kind === 'video'
      ? findMatchingVideoModel(selectedModelKey, models)
      : (models.find((m) => m.modelKey === selectedModelKey) || null)),
    [kind, models, selectedModelKey],
  )
  const selectedMeta = useMemo(() => getOptionMeta(selectedModel, selectedModelKey), [selectedModel, selectedModelKey])

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return models
    return models.filter((m) => {
      const meta = getOptionMeta(m)
      return (
        modelDisplayName(m).toLowerCase().includes(q)
        || m.modelKey.toLowerCase().includes(q)
        || (meta.runtimeModelKey || '').toLowerCase().includes(q)
      )
    })
  }, [models, search])

  // Capability options derived from selected model
  const concreteImageAspectRatioOptions = useMemo(
    () => resolveImageAspectRatioOptions(selectedModel),
    [selectedModel],
  )
  const imageAspectRatioOptions = useMemo(
    (): Array<ImageAspectRatio | '3:2' | '2:3'> => ['auto', ...concreteImageAspectRatioOptions],
    [concreteImageAspectRatioOptions],
  )

  const supportsImageResolution = useMemo(
    () => !modelDeclaresNoImageResolution(selectedModel || { modelKey: selectedModelKey, runtimeModelKey: selectedMeta.runtimeModelKey, options: selectedMeta.options as Record<string, unknown> | null }),
    [selectedMeta.options, selectedMeta.runtimeModelKey, selectedModel, selectedModelKey],
  )
  const imageResolutionOptions = useMemo(() => {
    if (!supportsImageResolution) return []
    const fromModel = readModelStringOptions(selectedMeta.options, ['resolutionOptions', 'resolution'])
    if (fromModel.length > 0) return fromModel
    return ['auto', '1K', '2K']
  }, [selectedMeta.options, supportsImageResolution])

  const imageQualityOptions = useMemo((): ImageQualityLevel[] => {
    const fromModel = readModelStringOptions(selectedMeta.options, ['qualityOptions', 'quality'])
      .map((item) => item.toLowerCase())
      .filter((item): item is ImageQualityLevel => item === 'low' || item === 'medium' || item === 'high')
    if (fromModel.length > 0) return fromModel
    // Show quality pills when options metadata is absent or explicitly includes quality
    if (!selectedMeta.options || Object.keys(selectedMeta.options).length === 0) {
      return ['low', 'medium', 'high']
    }
    return []
  }, [selectedMeta.options])

  const videoAspectRatioOptions = selectedMeta.aspectRatioOptions
  const videoResolutionOptions = selectedMeta.resolutionOptions

  const handleSelectModel = (option: GenerationConfigOption) => {
    const meta = getOptionMeta(option)
    if (!meta.available) return
    updateDraft((prev) => {
      if (kind === 'video_understanding') {
        return {
          ...prev,
          videoUnderstandingModel: normalizeVideoUnderstandingModel(option.modelKey, prev.videoUnderstandingModel),
        }
      }
      if (kind === 'text') {
        return { ...prev, textModelKey: option.modelKey }
      }
      if (kind === 'image') {
        const nextSupportsRes = !modelDeclaresNoImageResolution(option)
        const nextResList = nextSupportsRes
          ? readModelStringOptions(meta.options, ['resolutionOptions', 'resolution'])
          : []
        const nextRatioList = resolveImageAspectRatioOptions(option)
        const nextQualityList = readModelStringOptions(meta.options, ['qualityOptions', 'quality'])
          .map((value) => value.toLowerCase())
          .filter((value): value is ImageQualityLevel => value === 'low' || value === 'medium' || value === 'high')
        const normalizedImageDraft = normalizeImageDraftForModel(prev, {
          aspectRatioOptions: nextRatioList,
          resolutionOptions: nextResList,
          qualityOptions: nextQualityList,
          supportsResolution: nextSupportsRes,
        }, { allowAuto: true })
        return {
          ...prev,
          imageModelKey: option.modelKey,
          ...normalizedImageDraft,
        }
      }
      const prevModel = models.find((m) => m.modelKey === prev.videoModelKey) || null
      const prevMeta = getOptionMeta(prevModel, prev.videoModelKey)
      const resetAudioToDefault = prev.videoModelKey !== option.modelKey || !prevMeta.supportGenerateAudio
      const normalizedVideoDraft = normalizeVideoDraftForModel(
        prev,
        buildVideoNormalizationCaps(meta, prev.videoDurationSeconds),
        { resetAudioToDefault },
      )
      return {
        ...prev,
        videoModelKey: option.modelKey,
        ...normalizedVideoDraft,
      }
    })
  }

  const handleApply = async () => {
    if (saving || submitting) return
    const safeImageAspectRatio = normalizeImageAspectRatioForOptions(
      draft.imageAspectRatio,
      concreteImageAspectRatioOptions,
      { allowAuto: true },
    )
    const matchedImageResolution = imageResolutionOptions.find(
      (option) => option.toLowerCase() === draft.imageResolution.toLowerCase(),
    )
    const safeImageResolution = imageResolutionOptions.length === 0
      ? 'auto'
      : (matchedImageResolution || imageResolutionOptions[0] || draft.imageResolution)
    const normalizedVideo = normalizeVideoDraftForModel(
      draft,
      buildVideoNormalizationCaps(selectedMeta, draft.videoDurationSeconds),
    )
    const patch: Partial<WorkflowModelConfig> = kind === 'video_understanding'
      ? {
          videoUnderstandingModel: normalizeVideoUnderstandingModel(draft.videoUnderstandingModel),
        }
      : kind === 'text'
      ? {
          textModelKey: draft.textModelKey,
          textCreativity: draft.textCreativity,
        }
      : kind === 'image'
        ? {
            imageModelKey: draft.imageModelKey,
            imageAspectRatio: safeImageAspectRatio as ImageAspectRatio,
            imageResolution: safeImageResolution,
            imageQuality: draft.imageQuality,
          }
        : {
            videoModelKey: draft.videoModelKey,
            videoAspectRatio: normalizedVideo.videoAspectRatio,
            videoResolution: normalizedVideo.videoResolution,
            videoDurationSeconds: normalizedVideo.videoDurationSeconds,
            videoGenerateAudio: normalizedVideo.videoGenerateAudio,
            videoInputMode: normalizedVideo.videoInputMode,
          }
    setSubmitting(true)
    setError(null)
    try {
      await onApply(patch)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存模型配置失败，请重试。')
    } finally {
      setSubmitting(false)
    }
  }

  if (!open) return null

  const slotInfo = SLOT_TITLES[kind]
  const busy = saving || submitting

  return (
    <ViewportPopover
      anchorRef={anchorRef}
      onClose={onClose}
      lockAnchorWhileOpen
      preferredSide="below"
      width={kind === 'video' ? 428 : 372}
      maxHeight={560}
      className="wf-popover"
      role="dialog"
      aria-label={slotInfo.title}
    >
      <div className="wf-popover-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <AppIcon name={slotInfo.icon} className="h-3.5 w-3.5" />
          <span>{slotInfo.title}</span>
          <span className="wf-badge is-muted wf-num">{models.length}</span>
        </span>
        <button
          type="button"
          className="wf-btn wf-btn-icon wf-btn-xs wf-btn-ghost"
          onClick={onClose}
          aria-label="关闭模型配置"
        >
          <AppIcon name="close" className="h-3.5 w-3.5" />
        </button>
      </div>

      {models.length > 6 ? (
        <div className="wf-popover-search">
          <input
            className="wf-input wf-input-sm"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索模型名称…"
            aria-label="搜索模型"
          />
        </div>
      ) : null}

      <div className="wf-popover-body" style={{ maxHeight: 224 }}>
        <div className="wf-popover-section">选择默认模型 · {slotInfo.sub}</div>
        {filteredModels.length === 0 ? (
          <div className="wf-dock-readonly" style={{ margin: '4px 6px' }}>
            暂无可选模型，请联系管理员检查平台模型通道配置。
          </div>
        ) : (
          filteredModels.map((option) => {
            const meta = getOptionMeta(option)
            const isSelected = option.modelKey === selectedModelKey
            const disabled = !meta.available
            const isDegraded = meta.available && (meta.healthStatus === 'unhealthy' || meta.healthStatus === 'degraded')
            return (
              <button
                key={option.modelKey}
                type="button"
                disabled={disabled}
                className={`wf-popover-item${isSelected ? ' is-active' : ''}`}
                style={disabled ? { opacity: 0.52, cursor: 'not-allowed' } : undefined}
                title={disabled ? (meta.unavailableReason || meta.healthMessage || '当前模型不可用') : undefined}
                onClick={() => handleSelectModel(option)}
              >
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <div className="wf-popover-item-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {modelDisplayName(option)}
                    </span>
                    {!meta.available ? (
                      <span className="wf-badge is-danger">
                        {!meta.configured ? '未配置' : '不可用'}
                      </span>
                    ) : isDegraded ? (
                      <span className="wf-badge is-warning">波动</span>
                    ) : null}
                  </div>
                  {option.description ? (
                    <div className="wf-popover-item-desc" style={{ fontSize: 11, marginTop: 2 }}>
                      {option.description}
                    </div>
                  ) : null}
                  {meta.runtimeModelKey ? (
                    <div className="wf-popover-item-desc wf-mono" style={{ fontSize: 10.5 }}>
                      {meta.runtimeModelKey}
                    </div>
                  ) : null}
                  {!meta.available && (meta.unavailableReason || meta.healthMessage) ? (
                    <div className="wf-popover-item-desc" style={{ color: 'var(--fos-danger-text)' }}>
                      {meta.unavailableReason || meta.healthMessage}
                    </div>
                  ) : null}
                </div>
                {isSelected ? (
                  <AppIcon name="check" className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--fos-primary-text)', marginTop: 2 }} />
                ) : null}
              </button>
            )
          })
        )}
      </div>

      {/* Bottom Capability Pills */}
      {kind === 'video_understanding' ? (() => {
        const activeMeta = VIDEO_UNDERSTANDING_MODEL_OPTIONS.find(
          (item) => item.id === draft.videoUnderstandingModel,
        ) || VIDEO_UNDERSTANDING_MODEL_OPTIONS[0]
        return (
          <div className="wf-cap-section">
            <div className="wf-dock-section-title">
              <span>当前解析通道</span>
              <span className="wf-badge is-accent">{activeMeta.providerLabel}</span>
            </div>
            <div className="wf-field-hint">
              {draft.videoUnderstandingModel === 'gemini-3.8-flash'
                ? '使用 Gemini 原生视听理解方式，自动轻量压缩后直传解析（适合常规短视频，同步理解画面与声音）。'
                : '使用现有火山方舟 Files API 抽帧视频理解方式，支持最长及最高 512MB 大原片解析。'}
            </div>
          </div>
        )
      })() : null}

      {kind === 'text' ? (
        <div className="wf-cap-section">
          <div className="wf-dock-section-title">
            <span>创造力 / 采样温度</span>
            <span className="wf-badge is-accent wf-num">{draft.textCreativity.toFixed(1)}</span>
          </div>
          <div className="wf-cap-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            {TEXT_CREATIVITY_PRESETS.map((preset) => {
              const active = Math.abs(draft.textCreativity - preset.value) < 0.16
              return (
                <button
                  key={preset.value}
                  type="button"
                  className={`wf-cap-chip${active ? ' is-active' : ''}`}
                  title={preset.hint}
                  onClick={() => updateDraft((prev) => ({ ...prev, textCreativity: preset.value }))}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <div className="wf-field-hint">
            {TEXT_CREATIVITY_PRESETS.find((p) => Math.abs(draft.textCreativity - p.value) < 0.16)?.hint
              || '影响洗稿、资产拆解与分镜的想象力幅度'}
          </div>
        </div>
      ) : null}

      {kind === 'image' ? (
        <div className="wf-cap-section">
          <div className="wf-dock-section-title">
            <span>出图宽高比</span>
            <span className="wf-badge is-accent wf-num">
              {draft.imageAspectRatio === 'auto' ? '智能默认' : draft.imageAspectRatio}
            </span>
          </div>
          <div className="wf-cap-grid" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(3, imageAspectRatioOptions.length))}, minmax(0, 1fr))` }}>
            {imageAspectRatioOptions.map((ratio) => {
              const active = draft.imageAspectRatio === ratio
              return (
                <button
                  key={ratio}
                  type="button"
                  className={`wf-cap-chip wf-num${active ? ' is-active' : ''}`}
                  onClick={() => updateDraft((prev) => ({ ...prev, imageAspectRatio: ratio as ImageAspectRatio }))}
                >
                  {ratio === 'auto' ? '智能默认' : ratio}
                </button>
              )
            })}
          </div>
          <div className="wf-field-hint">
            {draft.imageAspectRatio === 'auto'
              ? '智能默认：角色 3:4、物品 1:1、场景跟随视频比例；选固定比例则统一按所选宽高比出图'
              : `所有未单独定制比例的资产图都将按 ${draft.imageAspectRatio} 比例生成`}
          </div>

          {imageResolutionOptions.length > 0 ? (
            <>
              <div className="wf-dock-section-title" style={{ marginTop: 4 }}>
                <span>出图清晰度</span>
                <span className="wf-badge is-muted wf-num">
                  {IMAGE_RESOLUTION_LABELS[draft.imageResolution] || draft.imageResolution}
                </span>
              </div>
              <div className="wf-cap-grid" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(3, imageResolutionOptions.length))}, minmax(0, 1fr))` }}>
                {imageResolutionOptions.map((res) => {
                  const active = draft.imageResolution.toLowerCase() === res.toLowerCase()
                  return (
                    <button
                      key={res}
                      type="button"
                      className={`wf-cap-chip${active ? ' is-active' : ''}`}
                      onClick={() => updateDraft((prev) => ({ ...prev, imageResolution: res }))}
                    >
                      {IMAGE_RESOLUTION_LABELS[res] || res}
                    </button>
                  )
                })}
              </div>
            </>
          ) : null}

          {imageQualityOptions.length > 0 ? (
            <>
              <div className="wf-dock-section-title" style={{ marginTop: 4 }}>
                <span>画面质量档位</span>
                <span className="wf-badge is-muted">{IMAGE_QUALITY_LABELS[draft.imageQuality]}</span>
              </div>
              <div className="wf-cap-grid" style={{ gridTemplateColumns: `repeat(${imageQualityOptions.length}, minmax(0, 1fr))` }}>
                {imageQualityOptions.map((quality) => {
                  const active = draft.imageQuality === quality
                  return (
                    <button
                      key={quality}
                      type="button"
                      className={`wf-cap-chip${active ? ' is-active' : ''}`}
                      onClick={() => updateDraft((prev) => ({ ...prev, imageQuality: quality }))}
                    >
                      {IMAGE_QUALITY_LABELS[quality]}
                    </button>
                  )
                })}
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {kind === 'video' ? (() => {
        const allowGenerateAudio = selectedMeta.hasKnownModel
          ? selectedMeta.supportGenerateAudio
          : !isBopbopModelKey(selectedModelKey)
        const allowFirstLastFrame = selectedMeta.hasKnownModel ? selectedMeta.firstLastFrame : true
        const allowFirstFrame = selectedMeta.supportsFirstFrame
        return (
        <div className="wf-cap-section">
          {/* Aspect Ratio */}
          <div className="wf-dock-section-title">
            <span>画幅比例</span>
            <span className="wf-badge is-accent wf-num">
              {VIDEO_RATIO_LABELS[draft.videoAspectRatio] || draft.videoAspectRatio}
            </span>
          </div>
          <div className="wf-cap-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(52px, 1fr))' }}>
            {videoAspectRatioOptions.map((ratio) => {
              const active = String(draft.videoAspectRatio) === ratio
              return (
                <button
                  key={ratio}
                  type="button"
                  className={`wf-cap-chip${active ? ' is-active' : ''}`}
                  onClick={() => updateDraft((prev) => ({ ...prev, videoAspectRatio: ratio as VideoAspectRatio }))}
                >
                  {VIDEO_RATIO_LABELS[ratio] || ratio}
                </button>
              )
            })}
          </div>

          {/* Resolution */}
          <div className="wf-dock-section-title" style={{ marginTop: 4 }}>
            <span>清晰度</span>
            <span className="wf-badge is-muted wf-num">{draft.videoResolution}</span>
          </div>
          <div className="wf-cap-grid" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(3, videoResolutionOptions.length))}, minmax(0, 1fr))` }}>
            {videoResolutionOptions.map((res) => {
              const active = draft.videoResolution.toLowerCase() === res.toLowerCase()
              return (
                <button
                  key={res}
                  type="button"
                  className={`wf-cap-chip${active ? ' is-active' : ''}`}
                  onClick={() => updateDraft((prev) => ({ ...prev, videoResolution: res }))}
                >
                  {res}
                </button>
              )
            })}
          </div>

          {/* Generate Audio Switch */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '6px 0 2px',
            }}
          >
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--fos-text-1)' }}>生成声音（原声对白 / 音效）</div>
              <div className="wf-field-hint">
                {allowGenerateAudio
                  ? '开启后随画面同步生成角色人声与环境音效'
                  : '当前所选视频模型暂不支持同步生成声音'}
              </div>
            </div>
            <input
              type="checkbox"
              role="switch"
              className="wf-switch"
              checked={allowGenerateAudio ? draft.videoGenerateAudio : false}
              disabled={!allowGenerateAudio}
              onChange={(event) => updateDraft((prev) => ({ ...prev, videoGenerateAudio: event.target.checked }))}
              aria-label="生成声音"
            />
          </div>

          {/* Default Input Mode */}
          <div className="wf-dock-section-title" style={{ marginTop: 2 }}>
            <span>默认参考输入模式</span>
            {!allowFirstFrame ? (
              <span className="wf-badge is-warning">仅支持全能参考</span>
            ) : selectedMeta.hasKnownModel && !allowFirstLastFrame ? (
              <span className="wf-badge is-warning">不支持首尾帧</span>
            ) : null}
          </div>
          <div className="wf-cap-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            {VIDEO_INPUT_MODE_OPTIONS.map((mode) => {
              const disabled = (mode.value === 'firstlastframe' && (!allowFirstLastFrame || !allowFirstFrame))
                || (mode.value === 'image' && !allowFirstFrame)
              const active = !disabled && draft.videoInputMode === mode.value
              return (
                <button
                  key={mode.value}
                  type="button"
                  disabled={disabled}
                  title={
                    mode.value === 'image' && !allowFirstFrame
                      ? '当前所选视频模型不支持单图首帧模式，请使用全能参考模式'
                      : disabled
                        ? '当前所选视频模型不支持首尾帧模式'
                        : mode.hint
                  }
                  className={`wf-cap-chip${active ? ' is-active' : ''}`}
                  style={disabled ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                  onClick={() => {
                    if (!disabled) updateDraft((prev) => ({ ...prev, videoInputMode: mode.value }))
                  }}
                >
                  {mode.label}
                </button>
              )
            })}
          </div>
        </div>
        )
      })() : null}

      <div className="wf-popover-foot">
        {error ? <div role="alert" style={{ color: 'var(--fos-danger-text)', fontSize: 12, marginBottom: 8 }}>{error}</div> : null}
        <span className="wf-field-hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedModel ? modelDisplayName(selectedModel) : selectedModelKey || '未选择'}
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button type="button" className="wf-btn wf-btn-sm wf-btn-ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="wf-btn wf-btn-sm wf-btn-primary" disabled={busy} onClick={() => void handleApply()}>
            {busy ? <span className="wf-spinner" /> : <AppIcon name="check" className="h-3.5 w-3.5" />}
            <span>{busy ? '应用中…' : '应用配置'}</span>
          </button>
        </div>
      </div>
    </ViewportPopover>
  )
}
