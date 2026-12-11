'use client'

import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useStoreApi, ViewportPortal } from '@xyflow/react'
import { requireExistingReferenceNodeIds } from '../reference-resolution'
import {
  ArrowLeft,
  Box,
  ChevronDown,
  Film,
  Focus,
  FolderOpen,
  ImageIcon,
  LayoutGrid,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Music2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Type,
  Upload,
  X,
} from '@/components/ui/icons'
import { createIcon } from '@/components/ui/icons/ph/createIcon'
import Zap from '@/components/ui/icons/ph/lightning'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { toDisplayImageUrl, toPlayableVideoUrl, toVideoPosterUrl } from '@/lib/media/image-url'
import { characterVoiceMaterialId } from '@/lib/frameos/character-voice-reference'
import { frameosAssetCategoryFromMetadata } from '@/lib/frameos/material-category'
import { useAccountBalance } from '@/hooks/common/useAccountBalance'
import { MediaImage } from '@/components/media/MediaImage'
import { ViewportPopover } from '@/components/ui/viewport-popover'
import { MentionPromptEditor, type MentionPromptAsset } from '@/components/frameos/materials/MentionPromptEditor'
import { fetchAllFrameosMaterials } from '@/components/frameos/materials/fetch-all-materials'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'
import {
  CANVAS_IMAGE_ASPECT_RATIOS,
  CANVAS_IMAGE_QUALITIES,
  CANVAS_IMAGE_RESOLUTIONS,
  CANVAS_PANORAMA_ASPECT_RATIO,
  CANVAS_VIDEO_DURATION_MAX,
  CANVAS_VIDEO_DURATION_MIN,
  CANVAS_VIDEO_RESOLUTIONS,
  CANVAS_VIDEO_SUPERRESOLVE_TARGETS,
  canvasVideoAspectRatioOptions,
  isSeedance25VideoModelKey,
  resolveCanvasSuperresolveGenerationResolution,
  resolveSupportedResolution,
  canvasPanoramaEditorAspectRatio,
  canvasVideoEditorMode,
  type CanvasImageQuality,
  type CanvasVideoEditorMode,
  type CanvasVideoSuperresolveTarget,
} from '@/lib/canvas/generator-options'

type VideoModeParameters = {
  aspectRatio: string
  resolution: string
  duration: number
  fps: number | null
  superresolveTarget: CanvasVideoSuperresolveTarget | null
}

const ASPECT_RATIO_THUMBNAILS: Record<string, { width: number; height: number }> = {
  '16:9': { width: 26, height: 15 },
  '4:3': { width: 22, height: 16 },
  '1:1': { width: 18, height: 18 },
  '3:4': { width: 16, height: 21 },
  '9:16': { width: 13, height: 23 },
  '21:9': { width: 28, height: 12 },
  adaptive: { width: 20, height: 20 },
}

function aspectRatioThumbnail(value: string) {
  return ASPECT_RATIO_THUMBNAILS[value] || ASPECT_RATIO_THUMBNAILS['16:9']
}

function snapDurationValue(options: readonly number[], value: number): number {
  if (options.length === 0) return value
  return options.reduce((nearest, option) => (
    Math.abs(option - value) < Math.abs(nearest - value) ? option : nearest
  ), options[0])
}
import {
  firstLastFrameInputSchema,
  imageToVideoInputSchema,
  readMediaDurationSeconds,
  resolveCanvasGenerationInputSchema,
  validateCanvasReferenceMedia,
  validateCanvasRequiredFields,
  validateVideoReferenceMediaCombination,
  type CanvasReferenceMediaSummary,
} from '@/lib/canvas/generation-input-schema'
import { buildCanvasGenerateRequest, buildQuoteParams, canvasProviderResolution, compatibleIncomingReferences, mediaTypeForReference, modelOptions, nodeKind, normalizeStoryboardCount, orderedReferenceSummaries, referenceSummary, STORYBOARD_COUNTS, usesCanvasProviderDefaultResolution, type CanvasGenerateRequest as CoreCanvasGenerateRequest, type CanvasGenerationModelOption as ModelOption, type CanvasGenerationServiceConfig as GenerationConfig } from '../generation/generate-request-core'
export { quoteInputVideoSeconds, estimateTtsSeconds } from '../generation/generate-request-core'
import { shouldCreateVideoComparison } from '../video-comparison'
import type { CanvasFlowNode } from '../editor-types'
import type { CanvasGenerationConfig, CanvasGenerationReferenceSummary, CanvasNodeData, CanvasOmniReferenceTaskType } from '../types'

export type CanvasGenerateRequest = CoreCanvasGenerateRequest & {
  omniReferenceTaskType?: CanvasOmniReferenceTaskType
  createComparison?: boolean
}

const OMNI_REFERENCE_TASK_MODES = [
  { value: 'auto', label: '自动' },
  { value: 'edit', label: '编辑参考视频' },
  { value: 'extend', label: '延长参考视频' },
] as const

function readOmniReferenceTaskType(generation: CanvasFlowNode['data']['generation']): CanvasOmniReferenceTaskType {
  const value = generation?.omniReferenceTaskType ?? generation?.parameters?.omniReferenceTaskType
  return value === 'reference' || value === 'edit' || value === 'extend' ? value : 'auto'
}
import {
  buildCanvasReferencePickerItems,
  canvasReferenceOrderLabel,
  canvasReferencePickerTypes,
  canvasReferenceRemaining,
  mergePickedReferenceIds,
} from '../canvas-reference-picker'
import { CanvasReferencePickerDialog } from './CanvasReferencePickerDialog'
import {
  buildCanvasLibraryMentionAssets,
  buildCanvasMentionAssets,
  canvasMentionCategoryLabel,
  mergeCanvasReferenceNodeIds,
  planCanvasPromptMentions,
  shouldBindCanvasMentionReference,
  type CanvasMentionAsset,
  type CanvasMentionMediaType,
  type CanvasMentionNameSelection,
} from './canvas-mention-references'
import { describeUnknownPromptMentions, unknownPromptMentionMessage } from '@/lib/prompt-mentions'
import { matchCanvasPromptAssets } from './canvas-auto-match'


type VoiceOption = { value: string; label: string }
type AudioMode = 'tts'
type GenerationQuote = { points: number; costCny: number }

const AUDIO_MODES: Array<{ value: AudioMode; label: string }> = [
  { value: 'tts', label: '配音' },
]
const AUDIO_MODE_PREFERRED_MODEL_KEYS: Record<AudioMode, string> = {
  tts: 'nori::nori-audio',
}
const VIDEO_MENTION_TYPES = ['image', 'video', 'audio'] as const satisfies readonly CanvasMentionMediaType[]
const IMAGE_MENTION_TYPES = ['image'] as const satisfies readonly CanvasMentionMediaType[]
const AUDIO_MENTION_TYPES = ['audio'] as const satisfies readonly CanvasMentionMediaType[]
const NO_MENTION_TYPES: readonly CanvasMentionMediaType[] = []

/** 引用素材上限按当前输入模式取对应媒体类型的上限。 */
export function resolveReferencePickerMax(
  picker: 'all' | 'image' | 'video' | 'audio' | null,
  maxes: { image: number; video: number; audio: number },
): number {
  let limit = maxes.image
  if (picker === 'video') limit = maxes.video
  else if (picker === 'audio') limit = maxes.audio
  else if (picker === 'all') limit = maxes.image + maxes.video + maxes.audio
  return Math.max(1, limit || 9)
}

function resolutionLabel(value: string) {
  return value.toLowerCase() === '4k' ? '4K' : value
}

function optionalPositiveInteger(value: unknown) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function videoGenerationParameters(
  current: Record<string, string | number | boolean> | undefined,
  fps: number | null,
  superresolveTarget: CanvasVideoSuperresolveTarget | null,
) {
  const next = { ...(current || {}) }
  if (fps !== null) next.fps = fps
  else delete next.fps
  if (superresolveTarget) next.superresolveTarget = superresolveTarget
  else delete next.superresolveTarget
  return next
}

function materialReferenceSummary(id: string, material: FrameosMaterialItem): CanvasReferenceMediaSummary | null {
  const type = material.type
  if (type !== 'image' && type !== 'video' && type !== 'audio') return null
  const durationSeconds = type === 'image' ? null : readMediaDurationSeconds(material.metadata)
  return {
    id,
    title: material.title?.trim() || '未命名素材',
    type,
    previewUrl: material.url,
    ...(durationSeconds !== null ? { durationSeconds } : {}),
  }
}

/** Drafts persisted before this field existed simply carry no selections. */
function readPersistedMentionSelections(generation: CanvasFlowNode['data']['generation']): CanvasMentionNameSelection[] {
  const raw = generation?.referenceMentionSelections
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const selections: CanvasMentionNameSelection[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const nodeId = typeof item.nodeId === 'string' ? item.nodeId.trim() : ''
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const key = name.toLocaleLowerCase()
    if (!nodeId || !name || seen.has(key)) continue
    seen.add(key)
    selections.push({ nodeId, name })
  }
  return selections
}

function ReferenceThumb({ node, selected, wired, order, onToggle, onRemove, onToggleVoice, previewEnabled, pauseOnly }: { node: CanvasFlowNode; selected: boolean; wired: boolean; order: string | null; onToggle: () => void; onRemove: () => void; onToggleVoice?: () => void; previewEnabled: boolean; pauseOnly: boolean }) {
  const mediaType = mediaTypeForReference(node)
  const image = toDisplayImageUrl(mediaType === 'video'
    ? node.data.posterUrl || node.data.imageUrl || null
    : mediaType === 'image' ? node.data.contentUrl || node.data.imageUrl || node.data.posterUrl || null : null)
  const video = mediaType === 'video' ? toPlayableVideoUrl(node.data.videoUrl || node.data.contentUrl) : null
  const videoPoster = mediaType === 'video' ? toVideoPosterUrl(node.data.videoUrl || node.data.contentUrl, 480) : null
  const audio = mediaType === 'audio' ? toPlayableVideoUrl(node.data.audioUrl || node.data.contentUrl) : null
  const previewAnchorRef = useRef<HTMLButtonElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const pointerPreview = useRef(false)
  const previewCloseTimer = useRef<number | undefined>(undefined)
  const [previewOpen, setPreviewOpen] = useState(false)
  const cancelPreviewClose = () => window.clearTimeout(previewCloseTimer.current)
  const closePreview = () => {
    cancelPreviewClose()
    audioRef.current?.pause()
    setPreviewOpen(false)
  }
  const schedulePreviewClose = () => {
    if (!previewOpen) return
    if (!audio) { closePreview(); return }
    cancelPreviewClose()
    previewCloseTimer.current = window.setTimeout(() => setPreviewOpen(false), 240)
  }
  const openPreview = () => {
    if (!previewEnabled || (!image && !audio) || mediaType === 'video') return
    cancelPreviewClose()
    setPreviewOpen(true)
  }
  useEffect(() => {
    if (!previewEnabled || !previewOpen || !pointerPreview.current) return
    const player = audioRef.current
    if (!player) return
    // Browsers can block audible playback until the page has been interacted with.
    void player.play().catch(() => {})
    return () => player.pause()
  }, [audio, previewEnabled, previewOpen])
  useEffect(() => () => window.clearTimeout(previewCloseTimer.current), [])
  useEffect(() => {
    if (!previewEnabled) setPreviewOpen(false)
  }, [previewEnabled])
  const Icon = node.type === 'text' ? Type : node.type === 'video' ? Film : node.type === 'audio' ? Music2 : ImageIcon
  const isCharacter = mediaType === 'image' && frameosAssetCategoryFromMetadata(node.data.sourceMetadata) === 'character'
  const characterVoiceBound = isCharacter && Boolean(characterVoiceMaterialId(node.data.sourceMetadata))
  const voiceDetached = characterVoiceBound && node.data.voiceDetached === true
  const title = node.data.title || '上游节点'
  const voiceHint = isCharacter
    ? characterVoiceBound
      ? voiceDetached
        ? ' · 角色音色已拆卸，生成时不会带入音频'
        : ' · 角色已绑定音色，全能参考且开启声音时会自动带入'
      : ' · 角色未绑定音色，全能参考时不会带入音频'
    : ''
  const toggleHint = !selected
    ? ' · 点击加入本次引用'
    : wired ? ' · 点击本次不引用（连线保留）' : ' · 点击移出引用'
  return (
    <span className="nori-canvas-generator-ref-item" onPointerEnter={() => {
      pointerPreview.current = true
      openPreview()
      if (audioRef.current) void audioRef.current.play().catch(() => {})
    }} onPointerLeave={() => {
      pointerPreview.current = false
      closePreview()
    }}>
      <button
        ref={previewAnchorRef}
        data-canvas-reference-node-id={node.id}
        onFocus={openPreview}
        onBlur={schedulePreviewClose}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && previewOpen && audioRef.current) {
            event.preventDefault()
            audioRef.current.focus()
          }
        }}
        type="button"
        className={`nori-canvas-generator-ref${selected ? ' is-selected' : ''}${image || video ? '' : ' is-icon'}`}
        title={`${title}${voiceHint}${toggleHint}`}
        aria-pressed={selected}
        onClick={onToggle}
      >
        {image ? <MediaImage src={image} alt="" /> : videoPoster ? <img src={videoPoster} alt="" loading="lazy" decoding="async" /> : video ? <video src={video} muted playsInline preload="none" /> : <Icon />}
        {order ? <b className="nori-canvas-generator-ref-order">{order}</b> : null}
        {isCharacter && !(characterVoiceBound && onToggleVoice) ? <em className={`nori-canvas-generator-ref-voice${characterVoiceBound ? ' is-bound' : ' is-missing'}`}>{characterVoiceBound ? '音色' : '缺音色'}</em> : null}
        <span className="nori-canvas-generator-ref-name">{title}</span>
      </button>
      {characterVoiceBound && onToggleVoice ? <button
        type="button"
        className={`nori-canvas-generator-ref-voice nori-canvas-generator-ref-voice-toggle${voiceDetached ? ' is-detached' : ' is-bound'}`}
        aria-pressed={!voiceDetached}
        aria-label={voiceDetached ? `恢复携带角色音色 ${title}` : `拆卸角色音色 ${title}`}
        title={voiceDetached ? '音色已拆卸：生成时不带入这张角色图的音频。点击恢复携带' : '携带音色：生成时会带入这张角色图的音频。点击拆卸（仅本画布生效）'}
        onClick={onToggleVoice}
      >{voiceDetached ? '已拆卸' : '音色'}</button> : null}
      <button
        type="button"
        className="nori-canvas-generator-ref-remove"
        aria-label={`${pauseOnly ? '暂停使用' : '移除引用素材'} ${title}`}
        title={pauseOnly ? '暂停用于本次生成' : wired ? '移除引用并删除这条连线' : '移除引用（素材仍保留在画布上）'}
        onClick={onRemove}
      >
        <X />
      </button>
      {previewEnabled && previewOpen ? (
        <ViewportPopover anchorRef={previewAnchorRef} onClose={closePreview} preferredSide="above" width={320}
          className="nori-canvas-reference-preview" aria-label={`预览 ${title}`} role="region"
          closeOnOutsideWheel repositionHeartbeat
          onPointerEnter={cancelPreviewClose} onPointerLeave={schedulePreviewClose}
          onFocus={cancelPreviewClose} onBlur={schedulePreviewClose}
          onDismissKey={() => {
            requestAnimationFrame(closePreview)
            return true
          }}
        >
          {audio
            ? <audio ref={audioRef} aria-label={`播放 ${title}`} src={audio} controls preload="metadata" />
            : image ? <MediaImage src={image} alt={title} /> : null}
          <span>{title}</span>
        </ViewportPopover>
      ) : null}
    </span>
  )
}

export const CanvasGenerator = memo(function CanvasGenerator({
  projectId,
  canvasId,
  node,
  incomingNodes,
  secondaryNodeIds,
  referenceNodes,
  onDraftChange,
  onGenerate,
  onOpenHistory,
  onReplace,
  onClose,
  onFocus,
  onAddReferences,
  onRemoveReference,
  onToggleReferenceVoice,
  onSelectLibraryMaterial,
  onMatchPromptMaterials,
  injectedReferenceNodeIds,
  viewportLayerTarget,
  panelWidth,
  onPanelWidthChange,
  globalStyleNodeId,
  globalStyleSourceTitle,
  globalStylePrompt,
  onGlobalStylePromptChange,
  videoPrefixNodeId,
  videoPrefixSourceTitle,
  videoPrefixPrompt,
  onVideoPrefixPromptChange,
}: {
  projectId: string
  canvasId: string
  node: CanvasFlowNode
  incomingNodes: CanvasFlowNode[]
  secondaryNodeIds?: ReadonlySet<string>
  referenceNodes: CanvasFlowNode[]
  onDraftChange: (patch: Record<string, unknown>) => void
  onGenerate: (request: CanvasGenerateRequest) => Promise<void>
  onOpenHistory?: () => void
  onReplace: () => void
  onClose: () => void
  onFocus: () => void
  onAddReferences?: (request: { type: 'all' | 'image' | 'video' | 'audio'; maxSelected: number }) => void
  onRemoveReference?: (sourceNodeId: string) => void
  onToggleReferenceVoice?: (nodeId: string) => void
  onSelectLibraryMaterial: (material: FrameosMaterialItem) => string | null
  injectedReferenceNodeIds?: string[]
  onMatchPromptMaterials?: (materials: FrameosMaterialItem[], validateReferences: (references: CanvasFlowNode[]) => boolean) => { added: number; restored: number; matched: number; skippedForNodeCapacity: number } | null
  viewportLayerTarget?: HTMLElement
  panelWidth: number
  onPanelWidthChange: (width: number) => void
  globalStyleNodeId?: string | null
  globalStyleSourceTitle?: string
  globalStylePrompt?: string
  onGlobalStylePromptChange?: (value: string) => void
  videoPrefixNodeId?: string | null
  videoPrefixSourceTitle?: string
  videoPrefixPrompt?: string
  onVideoPrefixPromptChange?: (value: string) => void
}) {
  const { generationAllowed, generationDisabledReason } = useAccountBalance()
  const type = nodeKind(node)
  const isPanorama = type === 'image' && node.data.processType === 'panorama_720'
  const isImageEdit = type === 'image' && node.data.processType === 'image_edit'
  const [inputMode, setInputMode] = useState<CanvasVideoEditorMode>(() => canvasVideoEditorMode(node.data.generation?.inputMode))
  const compatibleIncomingNodes = compatibleIncomingReferences(type, incomingNodes)
  const nodeReferenceSignature = (node.data.generation?.referenceNodeIds || compatibleIncomingNodes.map((item) => item.id)).join('|')
  const mentionAllowedTypes: readonly CanvasMentionMediaType[] = type === 'video'
    ? inputMode === 'text' ? VIDEO_MENTION_TYPES : IMAGE_MENTION_TYPES
    : type === 'image'
      ? IMAGE_MENTION_TYPES
      : type === 'audio'
        ? AUDIO_MENTION_TYPES
        : NO_MENTION_TYPES
  const [libraryMaterials, setLibraryMaterials] = useState<CanvasMentionAsset[]>([])
  const [libraryLoading, setLibraryLoading] = useState(false)
  const [libraryReady, setLibraryReady] = useState(false)
  const libraryPromiseRef = useRef<Promise<CanvasMentionAsset[]> | null>(null)
  const libraryRequestRef = useRef<AbortController | null>(null)
  const mentionSignature = mentionAllowedTypes.join('|')
  const mentionGroups = useMemo(() => [
    { id: 'favorites', label: '收藏' },
    ...(['character', 'location', 'prop', 'shot', 'other'] as const).map((category) => ({
      id: category,
      label: canvasMentionCategoryLabel(category),
    })),
  ], [])
  const ensureMentionLibrary = (): Promise<CanvasMentionAsset[]> => {
    if (libraryPromiseRef.current) return libraryPromiseRef.current
    const controller = new AbortController()
    libraryRequestRef.current?.abort()
    libraryRequestRef.current = controller
    setLibraryLoading(true)
    const query = new URLSearchParams({ projectId, available: '1', limit: '500' })
    const request: Promise<CanvasMentionAsset[]> = fetchAllFrameosMaterials(query, controller.signal).then((materials) => {
      const assets = buildCanvasLibraryMentionAssets(materials, mentionAllowedTypes)
      if (!controller.signal.aborted) {
        setLibraryMaterials(assets)
        setLibraryReady(true)
      }
      return assets
    }).catch((loadError: unknown) => {
      if (libraryPromiseRef.current === request) libraryPromiseRef.current = null
      const message = loadError instanceof Error ? loadError.message : '加载个人素材库失败'
      if (!controller.signal.aborted) setError(message)
      throw new Error(message)
    }).finally(() => {
      if (!controller.signal.aborted) setLibraryLoading(false)
    })
    libraryPromiseRef.current = request
    return request
  }
  const loadMentionLibrary = () => { void ensureMentionLibrary().catch(() => undefined) }
  useEffect(() => {
    libraryRequestRef.current?.abort()
    libraryRequestRef.current = null
    libraryPromiseRef.current = null
    setLibraryMaterials([])
    setLibraryReady(false)
    setLibraryLoading(false)
    // Reload a material list only when the active generator's accepted media changes.
  }, [node.id, projectId, mentionSignature])
  useEffect(() => () => libraryRequestRef.current?.abort(), [])
  const autoMatchEnabled = Boolean(onMatchPromptMaterials)
  // An in-flight one-click match belongs to the node/mode that started it;
  // switching either cancels the request so it can never write a stale graph.
  useEffect(() => {
    autoMatchRequestRef.current?.abort()
    autoMatchRequestRef.current = null
    setAutoMatching(false)
    setAutoMatchNotice(null)
  }, [node.id, projectId, inputMode, mentionSignature, autoMatchEnabled])
  useEffect(() => () => autoMatchRequestRef.current?.abort(), [])
  const [config, setConfig] = useState<GenerationConfig | null>(null)
  const [voiceOptions, setVoiceOptions] = useState<VoiceOption[]>([])
  const [loadingConfig, setLoadingConfig] = useState(true)
  const [prompt, setPrompt] = useState(node.data.prompt || '')
  const [modelKey, setModelKey] = useState(node.data.generation?.modelKey || '')
  const [aspectRatio, setAspectRatio] = useState(() => isPanorama
    ? canvasPanoramaEditorAspectRatio(node.data.generation?.aspectRatio)
    : node.data.generation?.aspectRatio || '16:9')
  const [resolution, setResolution] = useState(node.data.generation?.resolution || (type === 'image' ? '2K' : type === 'video' ? '720p' : ''))
  const [quality, setQuality] = useState<CanvasImageQuality>(node.data.generation?.quality || 'high')
  const [duration, setDuration] = useState(node.data.generation?.duration || (type === 'audio' ? 15 : 5))
  const [fps, setFps] = useState<number | null>(() => optionalPositiveInteger(node.data.generation?.parameters?.fps))
  const [superresolveTarget, setSuperresolveTarget] = useState<CanvasVideoSuperresolveTarget | null>(() => {
    const value = node.data.generation?.parameters?.superresolveTarget
    return CANVAS_VIDEO_SUPERRESOLVE_TARGETS.find((target) => target === value) || null
  })
  const [generateAudio, setGenerateAudio] = useState(node.data.generation?.generateAudio ?? true)
  const [omniReferenceTaskType, setOmniReferenceTaskType] = useState<CanvasOmniReferenceTaskType>(() => readOmniReferenceTaskType(node.data.generation))
  const [count, setCount] = useState(node.data.generation?.count || (node.data.processType === 'storyboard' ? STORYBOARD_COUNTS[0] : 1))
  const [referenceNodeIds, setReferenceNodeIds] = useState<string[]>(node.data.generation?.referenceNodeIds || compatibleIncomingNodes.map((item) => item.id))
  const [settingsEditedAt, setSettingsEditedAt] = useState(node.data.generation?.settingsEditedAt)
  // Unwired references picked from the library count as direct inputs, so a
  // prompt that names them resolves to the node that is actually submitted.

  const [pausedReferenceIds, setPausedReferenceIds] = useState<string[]>(node.data.generation?.pausedReferenceNodeIds || [])
  const directMentionNodeIds = useMemo(
    () => new Set([...incomingNodes.map((item) => item.id), ...referenceNodeIds, ...pausedReferenceIds]),
    [incomingNodes, pausedReferenceIds, referenceNodeIds],
  )
  const canvasMentionAssets = useMemo(() => buildCanvasMentionAssets(
    referenceNodes,
    node.id,
    mentionAllowedTypes,
    directMentionNodeIds,
    secondaryNodeIds,
  ), [directMentionNodeIds, mentionAllowedTypes, node.id, referenceNodes, secondaryNodeIds])
  const mentionAssets = useMemo(
    () => [...canvasMentionAssets, ...libraryMaterials],
    [canvasMentionAssets, libraryMaterials],
  )
  const bindsMentionReferences = shouldBindCanvasMentionReference(type)
  const mentionBinding = useMemo(() => ({
    nodeIds: new Set([...referenceNodeIds, ...pausedReferenceIds]),
    materialIds: new Set(referenceNodeIds.flatMap((id) => {
      const materialId = referenceNodes.find((item) => item.id === id)?.data.materialId
      return typeof materialId === 'string' && materialId.trim() ? [materialId.trim()] : []
    })),
  }), [pausedReferenceIds, referenceNodeIds, referenceNodes])
  const promptMentionPlan = useMemo(
    () => planCanvasPromptMentions([prompt], mentionAssets, mentionBinding),
    [mentionAssets, mentionBinding, prompt],
  )
  const mentionHighlight = useMemo(() => {
    if (!bindsMentionReferences) return undefined
    const boundNames = new Set<string>()
    for (const [name, asset] of promptMentionPlan.targets) {
      const bound = asset.section === 'library'
        ? Boolean(asset.materialId && mentionBinding.materialIds.has(asset.materialId))
        : mentionBinding.nodeIds.has(asset.id)
      if (bound) boundNames.add(name)
    }
    // Unknown @tokens are only flagged once the library is loaded, so a
    // library asset is never shown as broken while it is still loading.
    return { boundNames, flagUnknown: libraryReady }
  }, [bindsMentionReferences, libraryReady, mentionBinding, promptMentionPlan])
  const hasUnresolvedPromptMentions = promptMentionPlan.unknown.length > 0
  useEffect(() => {
    if (bindsMentionReferences && hasUnresolvedPromptMentions && !libraryReady) loadMentionLibrary()
    // loadMentionLibrary is cached per node; only a change in resolution state matters.
  }, [bindsMentionReferences, hasUnresolvedPromptMentions, libraryReady])
  const [storyboard, setStoryboard] = useState(node.data.processType === 'storyboard')
  const [audioMode, setAudioMode] = useState<AudioMode>('tts')
  const [audioVoice, setAudioVoice] = useState(() => String(node.data.generation?.parameters?.voice || ''))
  const [model3dTopology, setModel3dTopology] = useState<'standard' | 'low_poly'>(() => node.data.generation?.parameters?.topology === 'low_poly' ? 'low_poly' : 'standard')
  const [model3dGenerateTexture, setModel3dGenerateTexture] = useState(() => node.data.generation?.parameters?.generateTexture !== false)
  const [model3dPose, setModel3dPose] = useState<'none' | 'a_pose' | 't_pose'>(() => {
    const value = node.data.generation?.parameters?.pose
    return value === 'a_pose' || value === 't_pose' ? value : 'none'
  })
  const [compactEditor, setCompactEditor] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 600px)")
    const update = () => setCompactEditor(query.matches)
    update()
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  const [fullscreen, setFullscreen] = useState(false)
  const previewPreferenceKey = `nori:canvas-reference-preview:${projectId}:${canvasId}`
  const legacyPreviewPreferenceKey = `nori:reference-preview:${projectId}:${node.id}`
  const [referencePreviewPreference, setReferencePreviewPreference] = useState<{ key: string; enabled: boolean } | null>(null)
  const referencePreviewEnabled = referencePreviewPreference?.key === previewPreferenceKey && referencePreviewPreference.enabled
  useEffect(() => {
    let enabled = false
    try {
      const storage = window.sessionStorage
      const saved = storage.getItem(previewPreferenceKey)
      const preference = saved ?? storage.getItem(legacyPreviewPreferenceKey)
      enabled = preference === '1'
      if (saved === null && (preference === '1' || preference === '0')) {
        storage.setItem(previewPreferenceKey, preference)
      }
    } catch { /* Storage may be unavailable. */ }
    setReferencePreviewPreference({ key: previewPreferenceKey, enabled })
  }, [previewPreferenceKey, legacyPreviewPreferenceKey])
  const setReferencePreviewEnabled = (enabled: boolean) => {
    setReferencePreviewPreference({ key: previewPreferenceKey, enabled })
    try { window.sessionStorage.setItem(previewPreferenceKey, enabled ? '1' : '0') } catch { /* Keep the current editor usable. */ }
  }
  const panelRef = useRef<HTMLElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const flowStore = useStoreApi()
  const lastGeometryRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const lastInverseZoomRef = useRef<number | null>(null)
  // The anchor lives in flow space inside the ReactFlow viewport transform, so
  // panning/zooming moves it with the node on the compositor without React
  // renders. The inverse zoom keeps the panel at a constant on-screen size.
  // Both are written straight to the DOM from the store subscription: only
  // node moves/resizes and zoom changes touch these styles, never canvas pans.
  useLayoutEffect(() => {
    if (fullscreen || compactEditor || !viewportLayerTarget) return
    lastGeometryRef.current = null
    lastInverseZoomRef.current = null
    const apply = (state: { transform: [number, number, number]; nodeLookup: Map<string, { dragging?: boolean; internals: { positionAbsolute: { x: number; y: number } }; measured?: { width?: number; height?: number }; width?: number; height?: number }> }) => {
      const internal = state.nodeLookup.get(node.id)
      const anchor = anchorRef.current
      const panel = panelRef.current
      if (!internal || !anchor || !panel) return { changed: false, dragging: false }
      let changed = false
      const geometry = {
        x: internal.internals.positionAbsolute.x,
        y: internal.internals.positionAbsolute.y,
        width: internal.measured?.width ?? internal.width ?? 300,
        height: internal.measured?.height ?? internal.height ?? 200,
      }
      const previous = lastGeometryRef.current
      if (!previous || previous.x !== geometry.x || previous.y !== geometry.y || previous.width !== geometry.width || previous.height !== geometry.height) {
        anchor.style.transform = `translate(${geometry.x + geometry.width / 2}px, ${geometry.y + geometry.height}px)`
        lastGeometryRef.current = geometry
        changed = true
      }
      const zoom = state.transform[2]
      const inverseZoom = 1 / (zoom > 0 ? zoom : 1)
      if (lastInverseZoomRef.current !== inverseZoom) {
        panel.style.setProperty('--nori-generator-inverse-zoom', String(inverseZoom))
        lastInverseZoomRef.current = inverseZoom
        changed = true
      }
      return { changed, dragging: internal.dragging === true }
    }

    let frame = 0
    let settleTimer: number | null = null
    let lastAvailableHeight: number | null = null
    let lastTransformX: number | null = null
    let lastTransformY: number | null = null
    const fitEditor = () => {
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer)
        settleTimer = null
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        const panel = panelRef.current
        if (!panel) return
        const bounds = panel.getBoundingClientRect()
        const scale = bounds.width / Math.max(panel.offsetWidth, 1)
        if (scale <= 0) return
        const nextHeight = Math.round(Math.max(245, (window.innerHeight - bounds.top - 14) / scale))
        if (lastAvailableHeight !== null && Math.abs(nextHeight - lastAvailableHeight) < 4) return
        lastAvailableHeight = nextHeight
        panel.style.setProperty('--canvas-editor-available-height', `${nextHeight}px`)
      })
    }
    const schedulePostPanFit = () => {
      if (settleTimer !== null) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(fitEditor, 140)
    }
    const update = (state: ReturnType<typeof flowStore.getState>) => {
      const { changed, dragging } = apply(state)
      const [tx, ty] = state.transform
      const panned = lastTransformX !== tx || lastTransformY !== ty
      lastTransformX = tx
      lastTransformY = ty
      if (dragging) {
        if (changed) schedulePostPanFit()
        return
      }
      if (changed) fitEditor()
      else if (panned) schedulePostPanFit()
    }
    apply(flowStore.getState())
    fitEditor()
    const unsubscribe = flowStore.subscribe(update)
    window.addEventListener('resize', fitEditor)
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
      if (settleTimer !== null) window.clearTimeout(settleTimer)
      window.removeEventListener('resize', fitEditor)
      panelRef.current?.style.removeProperty('--canvas-editor-available-height')
    }
  }, [flowStore, node.id, fullscreen, compactEditor, viewportLayerTarget])
  const [moreOpen, setMoreOpen] = useState(false)

  const parameterTriggerRef = useRef<HTMLButtonElement>(null)
  const [editorModelOpen, setEditorModelOpen] = useState(false)
  const editorModelTrigger = useRef<HTMLButtonElement>(null)
  const editorModelOptions = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!editorModelOpen) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const options = editorModelOptions.current
        const current = options?.querySelector<HTMLButtonElement>('button[aria-checked=true]:not(:disabled)')
        ;(current ?? options?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus()
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [editorModelOpen])
  const [referenceMenuOpen, setReferenceMenuOpen] = useState(false)
  const [canvasPickerOpen, setCanvasPickerOpen] = useState(false)
  const referenceAddRef = useRef<HTMLButtonElement>(null)
  const canvasPickItemRef = useRef<HTMLButtonElement>(null)
  const libraryPickItemRef = useRef<HTMLButtonElement>(null)
  const [quote, setQuote] = useState<GenerationQuote | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mentionSelections, setMentionSelections] = useState(() => readPersistedMentionSelections(node.data.generation))
  const [autoMatching, setAutoMatching] = useState(false)
  const [autoMatchNotice, setAutoMatchNotice] = useState<string | null>(null)
  const autoMatchRequestRef = useRef<AbortController | null>(null)
  const promptRef = useRef(prompt)
  promptRef.current = prompt
  const autoMatchContext = JSON.stringify([node.id, projectId, inputMode, modelKey, generateAudio, mentionSignature, autoMatchEnabled])
  const autoMatchContextRef = useRef(autoMatchContext)
  autoMatchContextRef.current = autoMatchContext
  const onDraftChangeRef = useRef(onDraftChange)
  const referenceNodeIdsRef = useRef(referenceNodeIds)
  referenceNodeIdsRef.current = referenceNodeIds
  const hydratedInputRef = useRef(node.id)
  const draftUserEditRef = useRef(false)
  const videoModeMemoryRef = useRef<Partial<Record<CanvasVideoEditorMode, VideoModeParameters>>>({})
  const previousInputModeRef = useRef(inputMode)
  const panelResizeCleanupRef = useRef<(() => void) | null>(null)
  const closeEditorRef = useRef<() => void>(() => undefined)

  useEffect(() => { onDraftChangeRef.current = onDraftChange }, [onDraftChange])

  const selectedVideoModel = type === 'video' ? config?.videoModels?.find((model) => model.modelKey === modelKey) : undefined
  const usesProviderDefaultResolution = usesCanvasProviderDefaultResolution(type, selectedVideoModel)
  const selectedResolution = canvasProviderResolution(type, resolution, selectedVideoModel)
  const quotable = (type === 'image' || type === 'video' || type === 'audio') && Boolean(modelKey)
  const quoteKey = useMemo(() => buildQuoteParams({
    type, modelKey, count, storyboard, resolution: type === 'video' ? selectedResolution : resolution,
    quality, duration, inputMode, generateAudio, superresolveTarget: superresolveTarget ?? undefined,
    referenceNodeIds, audioMode, prompt,
  }, referenceNodes).toString(), [audioMode, count, duration, generateAudio, inputMode, modelKey, prompt, quality, referenceNodeIds, referenceNodes, resolution, selectedResolution, storyboard, superresolveTarget, type])

  useEffect(() => {
    if (!quoteKey) {
      setQuote(null)
      setQuoteError(null)
      return
    }
    let active = true
    setQuoteLoading(true)
    apiFetch(`/api/frameos/generation-quote?${quoteKey}`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readApiErrorMessage(response, '获取积分报价失败'))
        return await response.json() as GenerationQuote
      })
      .then((payload) => {
        if (!active) return
        setQuote(payload)
        setQuoteError(null)
      })
      .catch((error: unknown) => {
        if (!active) return
        setQuote(null)
        setQuoteError(error instanceof Error ? error.message : '获取积分报价失败')
      })
      .finally(() => {
        if (active) setQuoteLoading(false)
      })
    return () => { active = false }
  }, [quoteKey])

  useEffect(() => () => panelResizeCleanupRef.current?.(), [])

  useEffect(() => {
    const exitNodeEditor = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      closeEditorRef.current()
    }
    window.addEventListener('keydown', exitNodeEditor)
    return () => window.removeEventListener('keydown', exitNodeEditor)
  }, [])

  useEffect(() => {
    if (isPanorama) setAspectRatio(CANVAS_PANORAMA_ASPECT_RATIO)
  }, [isPanorama])

  useEffect(() => {
    if (hydratedInputRef.current === node.id) return
    hydratedInputRef.current = node.id
    draftUserEditRef.current = false
    setMentionSelections(readPersistedMentionSelections(node.data.generation))
    videoModeMemoryRef.current = {}
    previousInputModeRef.current = canvasVideoEditorMode(node.data.generation?.inputMode)
    setPrompt(node.data.prompt || '')
    setModelKey(node.data.generation?.modelKey || '')
    setAspectRatio(isPanorama
      ? canvasPanoramaEditorAspectRatio(node.data.generation?.aspectRatio)
      : node.data.generation?.aspectRatio || '16:9')
    setResolution(node.data.generation?.resolution || (type === 'image' ? '2K' : type === 'video' ? '720p' : ''))
    setQuality(node.data.generation?.quality || 'high')
    setDuration(node.data.generation?.duration || (type === 'audio' ? 15 : 5))
    setFps(optionalPositiveInteger(node.data.generation?.parameters?.fps))
    const savedSuperresolveTarget = node.data.generation?.parameters?.superresolveTarget
    setSuperresolveTarget(CANVAS_VIDEO_SUPERRESOLVE_TARGETS.find((target) => target === savedSuperresolveTarget) || null)
    setInputMode(canvasVideoEditorMode(node.data.generation?.inputMode))
    setGenerateAudio(node.data.generation?.generateAudio ?? true)
    setOmniReferenceTaskType(readOmniReferenceTaskType(node.data.generation))
    setCount(node.data.generation?.count || (node.data.processType === 'storyboard' ? STORYBOARD_COUNTS[0] : 1))
    setReferenceNodeIds(node.data.generation?.referenceNodeIds || compatibleIncomingNodes.map((item) => item.id))
    setStoryboard(node.data.processType === 'storyboard')
    setAudioMode('tts')
    setAudioVoice(String(node.data.generation?.parameters?.voice || ''))
    setModel3dTopology(node.data.generation?.parameters?.topology === 'low_poly' ? 'low_poly' : 'standard')
    setModel3dGenerateTexture(node.data.generation?.parameters?.generateTexture !== false)
    const nextModel3dPose = node.data.generation?.parameters?.pose
    setModel3dPose(nextModel3dPose === 'a_pose' || nextModel3dPose === 't_pose' ? nextModel3dPose : 'none')
    setReferenceMenuOpen(false)
    setCanvasPickerOpen(false)
    setError(null)
    setSettingsEditedAt(node.data.generation?.settingsEditedAt)
    // Rehydrate fields only when switching nodes. Reference ids have a separate
    // sync effect so adding or removing wires cannot overwrite an in-progress draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id])

  const pausedReferenceSignature = (node.data.generation?.pausedReferenceNodeIds || []).join('|')
  useEffect(() => {
    setPausedReferenceIds(pausedReferenceSignature ? pausedReferenceSignature.split('|') : [])
  }, [node.id, pausedReferenceSignature])

  useEffect(() => {
    // Bulk drops and undo/redo may change references without changing the
    // active node or wires. Sync only ids, not the user's in-progress prompt.
    if (referenceNodeIdsRef.current.join('|') === nodeReferenceSignature) return
    const next = nodeReferenceSignature ? nodeReferenceSignature.split('|') : []
    setReferenceNodeIds(next)
  }, [node.id, nodeReferenceSignature])

  useEffect(() => {
    setLoadingConfig(true)
    Promise.all([
      apiFetch(`/api/frameos/generation-config?projectId=${encodeURIComponent(projectId)}`).then(async (response) => {
        if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载生成模型失败'))
        return await response.json() as GenerationConfig
      }),
      apiFetch('/api/asset-hub/voices').then(async (response) => response.ok
        ? await response.json() as { voices?: Array<{ name?: string | null; voiceId?: string | null; voiceType?: string | null; customVoiceUrl?: string | null }> }
        : { voices: [] }),
    ]).then(([next, voicePayload]) => {
      if (!next?.defaults || typeof next.defaults !== 'object') throw new Error('生成模型配置不完整，请刷新后重试')
      setConfig(next)
      const voices = (voicePayload.voices || []).flatMap((voice) => {
        const label = voice.name?.trim() || '未命名音色'
        const voiceId = voice.voiceType === 'kuaizi' ? voice.voiceId?.trim() : ''
        if (voiceId) return [{ value: `kuaizi-voice:${voiceId}`, label: `${label} · MiniMax` }]
        const referenceAudio = voice.customVoiceUrl?.trim()
        return referenceAudio ? [{ value: `kuaizi-audio:${referenceAudio}`, label: `${label} · Seed Audio` }] : []
      })
      setVoiceOptions(Array.from(new Map(voices.map((voice) => [voice.value, voice])).values()))
    }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : '加载生成模型失败'))
      .finally(() => setLoadingConfig(false))
  }, [projectId])

  const availableModels = useMemo(() => {
    const mapModel = (model: ModelOption) => ({ key: model.modelKey, label: model.name, raw: model })
    if (type === 'text') return (config?.textModels || []).map(mapModel)
    if (type === 'image') return (config?.imageModels || []).map(mapModel)
    if (type === 'video') return (config?.videoModels || []).map(mapModel)
    if (type === 'audio') return (config?.audioModels || []).map(mapModel)
    if (type === 'model3d') return (config?.model3dModels || []).map((model) => ({ key: model.modelKey, label: model.name, raw: model }))
    return []
  }, [config, type])

  useEffect(() => {
    if (loadingConfig || availableModels.length === 0) return
    const configuredDefault = type === 'text' ? config?.defaults.textModel
      : type === 'image'
      ? node.data.processType === 'image_edit' ? config?.defaults.editModel : storyboard ? config?.defaults.storyboardModel : config?.defaults.imageModel
      : type === 'video' ? config?.defaults.videoModel : type === 'audio' ? config?.defaults.audioModel : null
    const effectiveDefault = type === 'model3d' ? config?.defaults.model3dModel : configuredDefault
    const configuredModels = availableModels.filter((model) => model.raw?.available !== false)
    const selectableModels = isImageEdit
      ? configuredModels.filter((model) => model.raw?.supportsInpaint === true)
      : configuredModels
    setModelKey((stored) => {
      const current = config?.modelAliases?.[stored] || stored
      return selectableModels.some((model) => model.key === current)
        ? current
        : selectableModels.some((model) => model.key === effectiveDefault)
          ? effectiveDefault || ''
          : selectableModels[0]?.key || effectiveDefault || availableModels[0].key
    })
  }, [availableModels, config, isImageEdit, loadingConfig, node.data.processType, storyboard, type])

  const currentModel = availableModels.find((model) => model.key === modelKey)
  const videoAspectRatios = useMemo(
    () => canvasVideoAspectRatioOptions(modelKey, inputMode),
    [inputMode, modelKey],
  )

  useEffect(() => {
    if (type !== 'video' || !currentModel) return
    if (currentModel.raw?.supportGenerateAudio !== true) {
      setGenerateAudio(false)
      return
    }
    if (node.data.generation?.generateAudio === undefined) setGenerateAudio(true)
  }, [currentModel, node.data.generation?.generateAudio, type])
  const audioModeModels = useMemo(() => Object.fromEntries(AUDIO_MODES.map((item) => {
    const candidates = availableModels.filter((model) => (
      model.raw?.available !== false
      && (model.raw?.audioModes || []).includes(item.value)
    ))
    const preferred = candidates.find((model) => model.key === AUDIO_MODE_PREFERRED_MODEL_KEYS[item.value])
    return [item.value, preferred || candidates[0] || null]
  })) as Record<AudioMode, (typeof availableModels)[number] | null>, [availableModels])


  const imageEditModelUnavailable = isImageEdit && currentModel?.raw?.supportsInpaint !== true
  const modelResolutions = useMemo(() => modelOptions(currentModel?.raw || undefined, 'resolution'), [currentModel?.raw])
  const surfaceResolutions = useMemo<readonly string[]>(
    () => type === 'image' ? CANVAS_IMAGE_RESOLUTIONS : type === 'video' ? CANVAS_VIDEO_RESOLUTIONS : [],
    [type],
  )
  const supportedResolutions = useMemo(
    () => usesProviderDefaultResolution ? [] : modelResolutions.length > 0
      ? surfaceResolutions.filter((value) => modelResolutions.includes(value))
      : [...surfaceResolutions],
    [modelResolutions, surfaceResolutions, usesProviderDefaultResolution],
  )
  const durations = useMemo(() => modelOptions(currentModel?.raw || undefined, 'duration').map(Number).filter(Number.isFinite), [currentModel?.raw])
  const fpsOptions = useMemo(() => modelOptions(currentModel?.raw || undefined, 'fps').map(Number).filter((value) => Number.isInteger(value) && value > 0), [currentModel?.raw])
  const videoDurationOptions = useMemo(() => {
    const supported = durations.filter((value) => Number.isInteger(value) && value >= CANVAS_VIDEO_DURATION_MIN && value <= CANVAS_VIDEO_DURATION_MAX)
    return supported.length > 0
      ? Array.from(new Set(supported)).sort((left, right) => left - right)
      : Array.from({ length: CANVAS_VIDEO_DURATION_MAX - CANVAS_VIDEO_DURATION_MIN + 1 }, (_, index) => CANVAS_VIDEO_DURATION_MIN + index)
  }, [durations])
  const durationSliderBounds = useMemo(() => {
    const minimum = videoDurationOptions[0] ?? CANVAS_VIDEO_DURATION_MIN
    const maximum = videoDurationOptions[videoDurationOptions.length - 1] ?? CANVAS_VIDEO_DURATION_MAX
    return { minimum, maximum }
  }, [videoDurationOptions])
  const durationMinimum = durationSliderBounds.minimum
  const durationMaximum = durationSliderBounds.maximum
  const durationSliderOptions = useMemo(
    () => Array.from({ length: Math.max(1, durationMaximum - durationMinimum + 1) }, (_, index) => durationMinimum + index),
    [durationMinimum, durationMaximum],
  )
  // Long ranges (e.g. 4–30s) cannot label every second legibly. Keep a tick for
  // every second but only label endpoints, multiples of five and the current
  // value; the rest stay as slim unlabeled marks.
  const durationTickLabels = useMemo(() => {
    const span = durationMaximum - durationMinimum
    if (span <= 10) return new Set(durationSliderOptions)
    const labeled = new Set<number>([durationMinimum, durationMaximum, duration])
    for (const value of durationSliderOptions) {
      if (value % 5 === 0) labeled.add(value)
    }
    return labeled
  }, [duration, durationMaximum, durationMinimum, durationSliderOptions])
  const durationSliderPercent = durationMaximum > durationMinimum
    ? ((Math.min(durationMaximum, Math.max(durationMinimum, duration)) - durationMinimum) / (durationMaximum - durationMinimum)) * 100
    : 0
  const durationRangeRef = useRef<HTMLInputElement>(null)
  const durationValueRef = useRef<HTMLInputElement>(null)
  const durationTickRefs = useRef(new Map<number, HTMLButtonElement>())
  const durationDraggingRef = useRef(false)
  const durationSyncTimerRef = useRef<number | null>(null)
  const durationBoundsRef = useRef({ minimum: durationMinimum, maximum: durationMaximum })
  durationBoundsRef.current = { minimum: durationMinimum, maximum: durationMaximum }
  useEffect(() => () => {
    if (durationSyncTimerRef.current !== null) window.clearTimeout(durationSyncTimerRef.current)
  }, [])
  const paintDurationDom = () => {
    // The prop is the single source of truth for the number box, progress fill,
    // ticks and the idle thumb, so external changes (mode memory, model clamp,
    // hydration) and fresh mounts always land on the current duration. While a
    // drag owns the thumb it keeps following the finger, and a focused slider
    // keeps its native position between keyboard steps; commits write the DOM
    // themselves and the post-change sync re-applies them after React's restore.
    const { minimum, maximum } = durationBoundsRef.current
    const clamped = Math.min(maximum, Math.max(minimum, duration))
    const percent = maximum > minimum ? ((clamped - minimum) / (maximum - minimum)) * 100 : 0
    const slider = durationRangeRef.current
    if (slider) {
      slider.parentElement?.style.setProperty('--nori-duration-progress', `${percent}%`)
      if (!durationDraggingRef.current && document.activeElement !== slider && slider.value !== String(clamped)) {
        slider.value = String(clamped)
        slider.defaultValue = String(clamped)
      }
    }
    const numberInput = durationValueRef.current
    if (numberInput && document.activeElement !== numberInput && numberInput.value !== String(clamped)) {
      numberInput.value = String(clamped)
      numberInput.defaultValue = String(clamped)
    }
    for (const [tickValue, tick] of durationTickRefs.current) tick.classList.toggle('is-active', tickValue === clamped)
  }
  const commitDuration = (next: number) => {
    setDuration(changeGenerationSetting(next))
    // React restores uncontrolled inputs after the change event batch using the
    // props captured at dispatch time, which can trail a lagging render. Write
    // the committed value straight to the DOM now (the render-time paint still
    // closes over the old prop), then re-apply it once that restore has run.
    // While the slider is being dragged the thumb keeps following the finger
    // and the settle handlers snap it; a focused-but-idle slider (keyboard
    // steps already wrote the DOM) is safe to sync here.
    const slider = durationRangeRef.current
    const numberInput = durationValueRef.current
    const { minimum, maximum } = durationBoundsRef.current
    const percent = maximum > minimum ? ((next - minimum) / (maximum - minimum)) * 100 : 0
    slider?.parentElement?.style.setProperty('--nori-duration-progress', `${percent}%`)
    if (slider && !durationDraggingRef.current && slider.value !== String(next)) {
      slider.value = String(next)
      slider.defaultValue = String(next)
    }
    if (numberInput && document.activeElement !== numberInput && numberInput.value !== String(next)) {
      numberInput.value = String(next)
      numberInput.defaultValue = String(next)
    }
    for (const [tickValue, tick] of durationTickRefs.current) tick.classList.toggle('is-active', tickValue === next)
    if (durationSyncTimerRef.current !== null) window.clearTimeout(durationSyncTimerRef.current)
    durationSyncTimerRef.current = window.setTimeout(() => {
      durationSyncTimerRef.current = null
      if (numberInput && document.activeElement !== numberInput && numberInput.value !== String(next)) {
        numberInput.value = String(next)
        numberInput.defaultValue = String(next)
      }
      if (slider && !durationDraggingRef.current && slider.value !== String(next)) {
        slider.value = String(next)
        slider.defaultValue = String(next)
      }
    }, 0)
  }
  const settleDurationNumber = (raw: string) => {
    const trimmed = raw.trim()
    const parsed = Number(trimmed)
    // Empty or invalid edits keep the current setting instead of collapsing to
    // the model minimum; valid edits snap to a supported second.
    const snapped = trimmed !== '' && Number.isFinite(parsed)
      ? snapDurationValue(videoDurationOptions, Math.round(parsed))
      : duration
    const slider = durationRangeRef.current
    if (slider) {
      slider.value = String(snapped)
      slider.defaultValue = String(snapped)
    }
    const numberInput = durationValueRef.current
    if (numberInput) {
      numberInput.value = String(snapped)
      numberInput.defaultValue = String(snapped)
    }
    commitDuration(snapped)
  }
  const handleDurationNumberKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    settleDurationNumber(event.currentTarget.value)
    event.currentTarget.blur()
  }
  const applyDurationSliderChange = (raw: string) => {
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    // The thumb follows the finger continuously while the committed duration
    // snaps to a model-supported second. Aligning defaultValue with the raw DOM
    // position makes React's post-change restore a no-op; settle handlers snap
    // the thumb onto the committed value when the gesture ends.
    const slider = durationRangeRef.current
    if (slider) slider.defaultValue = String(Math.round(parsed))
    commitDuration(snapDurationValue(videoDurationOptions, Math.round(parsed)))
  }
  const settleDurationSlider = () => {
    durationDraggingRef.current = false
    const slider = durationRangeRef.current
    if (!slider) return
    const snapped = duration
    if (slider.value !== String(snapped)) {
      slider.value = String(snapped)
      slider.defaultValue = String(snapped)
    }
  }
  const stepDurationSliderByKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowUp'
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowDown'
    const home = event.key === 'Home'
    const end = event.key === 'End'
    if (!forward && !backward && !home && !end) return
    // Native range stepping races React's post-change restore and can drop a
    // step when renders lag. Own the keyboard path: step through the supported
    // durations explicitly and keep the DOM in lockstep.
    event.preventDefault()
    const currentIndex = videoDurationOptions.indexOf(duration)
    const baseIndex = currentIndex < 0 ? 0 : currentIndex
    const nextIndex = home ? 0
      : end ? videoDurationOptions.length - 1
      : Math.min(videoDurationOptions.length - 1, Math.max(0, baseIndex + (forward ? 1 : -1)))
    const next = videoDurationOptions[nextIndex]
    const slider = durationRangeRef.current
    if (slider) {
      slider.value = String(next)
      slider.defaultValue = String(next)
    }
    commitDuration(next)
  }
  const referenceImages = useMemo(
    () => referenceNodes.filter((item) => item.type === 'image' || item.data.mediaType === 'image'),
    [referenceNodes],
  )
  const maximumVideoReferenceImages = currentModel?.raw?.inputSchema?.image.max ?? 9
  const supportsImageToVideo = maximumVideoReferenceImages > 0
  const effectiveInputSchema = useMemo(() => {
    if (type === 'video' && inputMode === 'firstlastframe') return firstLastFrameInputSchema()
    if (type === 'video' && inputMode === 'image') return imageToVideoInputSchema(maximumVideoReferenceImages)
    if (type === 'image' || type === 'video' || type === 'audio') {
      return currentModel?.raw?.inputSchema || resolveCanvasGenerationInputSchema(type)
    }
    return null
  }, [currentModel?.raw?.inputSchema, inputMode, maximumVideoReferenceImages, type])
  const selectedReferenceSummaries = useMemo(
    () => orderedReferenceSummaries(referenceNodeIds, referenceNodes, type === 'video' && inputMode === 'firstlastframe'),
    [inputMode, referenceNodeIds, referenceNodes, type],
  )
  const hasReferenceVideo = useMemo(
    () => selectedReferenceSummaries.some((item) => item.type === 'video'),
    [selectedReferenceSummaries],
  )
  const showOmniReferenceTaskSelector = type === 'video'
    && inputMode === 'text'
    && hasReferenceVideo
    && isSeedance25VideoModelKey(modelKey)
  const effectiveOmniReferenceTaskType: CanvasOmniReferenceTaskType = showOmniReferenceTaskSelector
    ? omniReferenceTaskType
    : 'auto'
  const isOmniVideoEditMode = effectiveOmniReferenceTaskType === 'edit'
  const missingReferenceCount = referenceNodeIds.filter((id) => !referenceNodes.some((item) => item.id === id)).length
  const visibleIncomingNodes = type === 'video' && inputMode !== 'text'
    ? compatibleIncomingNodes.filter((item) => mediaTypeForReference(item) === 'image')
    : compatibleIncomingNodes
  const displayedReferenceNodes = useMemo(() => {
    const visibleIds = new Set(visibleIncomingNodes.map((item) => item.id))
    const selected = referenceNodeIds.flatMap((id) => {
      if (visibleIds.has(id)) return []
      const reference = referenceNodes.find((item) => item.id === id)
      if (!reference) return []
      if (type === 'video' && inputMode !== 'text' && mediaTypeForReference(reference) !== 'image') return []
      return [reference]
    })
    return [...visibleIncomingNodes, ...selected]
  }, [inputMode, referenceNodeIds, referenceNodes, type, visibleIncomingNodes])
  const referenceOrderLabels = useMemo(() => {
    const ordered = referenceNodeIds.filter((id) => referenceNodes.some((item) => item.id === id))
    const firstLast = type === 'video' && inputMode === 'firstlastframe'
    return new Map(ordered.map((id, index) => [id, firstLast && index < 2 ? index === 0 ? '首' : '尾' : String(index + 1)]))
  }, [inputMode, referenceNodeIds, referenceNodes, type])
  const characterVoiceSummary = useMemo(() => {
    if (type !== 'video') return null
    const characterRefs = displayedReferenceNodes.filter((item) => (
      (item.data.mediaType || item.type) === 'image'
      && frameosAssetCategoryFromMetadata(item.data.sourceMetadata) === 'character'
    ))
    if (characterRefs.length === 0) return null
    const hasVoice = characterRefs.filter((item) => Boolean(characterVoiceMaterialId(item.data.sourceMetadata)))
    const detached = hasVoice.filter((item) => item.data.voiceDetached === true).length
    const bound = hasVoice.length - detached
    return { total: characterRefs.length, bound, detached, missing: characterRefs.length - hasVoice.length }
  }, [displayedReferenceNodes, type])
  const characterVoiceHint = characterVoiceSummary
    ? inputMode !== 'text'
      ? `${inputMode === 'image' ? '图生视频' : '首尾帧'}不提交角色音色；当前 ${characterVoiceSummary.total} 个角色中 ${characterVoiceSummary.bound} 个已绑定。`
      : !generateAudio
        ? `已关闭「同步生成声音」，本次不会提交角色音色${characterVoiceSummary.bound > 0 ? `（已绑定 ${characterVoiceSummary.bound} 个）` : ''}。`
        : characterVoiceSummary.bound > 0
          ? `全能参考将自动带入 ${characterVoiceSummary.bound} 个角色音色${characterVoiceSummary.detached > 0 ? `；${characterVoiceSummary.detached} 个已拆卸` : ''}${characterVoiceSummary.missing > 0 ? `；另有 ${characterVoiceSummary.missing} 个角色缺音色` : ''}。`
          : characterVoiceSummary.detached > 0
            ? `${characterVoiceSummary.detached} 个角色音色已拆卸，生成时不会带入角色音频。`
            : `当前 ${characterVoiceSummary.total} 个角色均未绑定音色，生成时不会带入角色音频。`
    : null
  const characterVoiceHintTone = characterVoiceSummary && inputMode === 'text' && generateAudio
    ? characterVoiceSummary.missing > 0 ? ' is-warning' : ''
    : ' is-muted'

  useLayoutEffect(() => {
    if (type !== 'video') return
    paintDurationDom()
    const previousMode = previousInputModeRef.current
    if (previousMode !== inputMode) {
      // Remember what the user configured for the mode being left, then restore
      // the remembered values of the mode being entered. The clamp effect below
      // still validates everything against the current model's capabilities.
      videoModeMemoryRef.current[previousMode] = { aspectRatio, resolution, duration, fps, superresolveTarget }
      previousInputModeRef.current = inputMode
      const remembered = videoModeMemoryRef.current[inputMode]
      if (remembered) {
        setAspectRatio(remembered.aspectRatio)
        setResolution(remembered.resolution)
        setDuration(remembered.duration)
        setFps(remembered.fps)
        setSuperresolveTarget(remembered.superresolveTarget)
      }
    } else {
      videoModeMemoryRef.current[inputMode] = { aspectRatio, resolution, duration, fps, superresolveTarget }
    }
  }, [aspectRatio, duration, durationMaximum, durationMinimum, fps, inputMode, moreOpen, resolution, superresolveTarget, type])

  useEffect(() => {
    if (!currentModel) return
    if (supportedResolutions.length > 0) {
      setResolution((current) => resolveSupportedResolution(
        current,
        type === 'video' ? config?.defaults.resolution || '' : type === 'image' ? '2K' : '',
        supportedResolutions,
      ))
    }
    if (type === 'video' && videoDurationOptions.length > 0) setDuration((current) => videoDurationOptions.includes(current) ? current : videoDurationOptions[0])
    if (type === 'video') setFps((current) => fpsOptions.length > 0 ? current !== null && fpsOptions.includes(current) ? current : fpsOptions[0] : null)
    // 配置还没加载完或尚未解析出当前模型时，不能把「图生视频 / 首尾帧」当作不支持，
    // 否则打开已保存的首尾帧节点会被错误降级成全能参考。等模型能力就绪后再降级。
    if (currentModel) {
      if (!supportsImageToVideo && inputMode === 'image') setInputMode((current) => current === 'image' ? 'text' : current)
      if (currentModel.raw?.firstLastFrame !== true && inputMode === 'firstlastframe') setInputMode((current) => current === 'firstlastframe' ? 'text' : current)
    }
    if (type === 'video') {
      setAspectRatio((current) => videoAspectRatios.includes(current as (typeof videoAspectRatios)[number])
        ? current
        : videoAspectRatios[0] || '16:9')
    }
  }, [config?.defaults.resolution, currentModel, fpsOptions, inputMode, supportedResolutions, supportsImageToVideo, type, videoAspectRatios, videoDurationOptions])

  useEffect(() => {
    if (type !== 'video' || inputMode === 'text') return
    setReferenceNodeIds((current) => {
      const limit = inputMode === 'firstlastframe' ? 2 : effectiveInputSchema?.image.max || 9
      const next = current.filter((id) => referenceImages.some((item) => item.id === id)).slice(0, limit)
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next
    })
  }, [effectiveInputSchema?.image.max, inputMode, referenceImages, type])

  const audioModelRaw = currentModel?.raw as (ModelOption & { usesReferenceAudio?: boolean }) | undefined
  const usesReferenceAudio = typeof audioModelRaw?.usesReferenceAudio === 'boolean'
    ? audioModelRaw.usesReferenceAudio
    : audioModelRaw?.runtimeModelKey?.split('::')[1] === 'seed-audio'
  const voiceProtocol = usesReferenceAudio ? 'kuaizi-audio:' : 'kuaizi-voice:'
  const compatibleVoiceOptions = useMemo(
    () => voiceOptions.filter((voice) => voice.value.startsWith(voiceProtocol)),
    [voiceOptions, voiceProtocol],
  )

  useEffect(() => {
    if (type !== 'audio') return
    setAudioMode('tts')
    setAudioVoice((current) => compatibleVoiceOptions.some((voice) => voice.value === current)
      ? current
      : compatibleVoiceOptions[0]?.value || '')
  }, [compatibleVoiceOptions, type])

  useEffect(() => {
    if (type !== 'video' || !superresolveTarget) return
    setResolution((current) => CANVAS_VIDEO_SUPERRESOLVE_TARGETS.find((target) => target === current.toLowerCase()) || '720p')
  }, [superresolveTarget, type])

  const draftPatch = useMemo(() => ({
    prompt,
    processType: storyboard ? 'storyboard' as const : node.data.processType === 'storyboard' ? undefined : node.data.processType,
    generation: {
      modelKey,
      settingsEditedAt,
      modelLabel: currentModel?.label || '',
      inputSchema: currentModel?.raw?.inputSchema || null,
      referenceNodeIds,
      referenceSummary: selectedReferenceSummaries,
      referenceMentionSelections: mentionSelections,
      pausedReferenceNodeIds: pausedReferenceIds,
      aspectRatio,
      resolution: selectedResolution,
      ...(type === 'image' ? { quality } : {}),
      duration,
      inputMode,
      generateAudio,
      ...(type === 'video' ? { omniReferenceTaskType: omniReferenceTaskType === 'auto' ? undefined : omniReferenceTaskType } : {}),
      count: storyboard ? normalizeStoryboardCount(count) : count,
      parameters: type === 'audio'
        ? { mode: audioMode, voice: audioVoice, genre: '', sfxKind: '' }
        : type === 'model3d'
          ? { topology: model3dTopology, generateTexture: model3dGenerateTexture, pose: model3dPose }
          : type === 'video'
            ? videoGenerationParameters(node.data.generation?.parameters, fps, superresolveTarget)
            : undefined,
    },
  }), [aspectRatio, audioMode, audioVoice, count, currentModel?.label, currentModel?.raw?.inputSchema, duration, fps, generateAudio, inputMode, mentionSelections, model3dGenerateTexture, model3dPose, model3dTopology, modelKey, node.data.generation?.parameters, node.data.processType, omniReferenceTaskType, pausedReferenceIds, prompt, quality, referenceNodeIds, selectedResolution, selectedReferenceSummaries, settingsEditedAt, storyboard, superresolveTarget, type])

  const draftPatchRef = useRef(draftPatch)
  draftPatchRef.current = draftPatch
  const draftCommitTimerRef = useRef<number | null>(null)
  const clearDraftCommitTimer = () => {
    if (draftCommitTimerRef.current !== null) {
      window.clearTimeout(draftCommitTimerRef.current)
      draftCommitTimerRef.current = null
    }
  }
  const commitDraft = () => {
    if (node.data.__canvasUnhydrated === true) return
    const patch = draftPatchRef.current
    const generation = Object.fromEntries(Object.entries(patch.generation).filter(([key, value]) => (
      JSON.stringify(value) !== JSON.stringify(node.data.generation?.[key as keyof CanvasGenerationConfig])
    )))
    const next: Partial<CanvasNodeData> = {}
    if (patch.prompt !== (node.data.prompt || '')) next.prompt = patch.prompt
    if (patch.processType !== node.data.processType) next.processType = patch.processType
    if (Object.keys(generation).length > 0) next.generation = { ...node.data.generation, ...generation }
    if (Object.keys(next).length === 0) return
    onDraftChangeRef.current(next)
  }
  const commitDraftRef = useRef(commitDraft)
  commitDraftRef.current = commitDraft
  const persistDraft = () => {
    clearDraftCommitTimer()
    if (!draftUserEditRef.current) return
    draftUserEditRef.current = false
    commitDraft()
  }
  const changeDraftField = <T,>(update: (current: T) => T) => (current: T): T => {
    const next = update(current)
    if (next !== current) draftUserEditRef.current = true
    return next
  }
  const changeDraftValue = <T,>(value: T) => {
    draftUserEditRef.current = true
    return value
  }

  function changeGenerationSetting<T>(value: T): T {
    setSettingsEditedAt(Date.now())
    return changeDraftValue(value)
  }

  useEffect(() => () => {
    clearDraftCommitTimer()
    if (draftUserEditRef.current) {
      draftUserEditRef.current = false
      commitDraftRef.current()
    }
  }, [node.id])

  useEffect(() => {
    if (!draftUserEditRef.current || node.data.__canvasUnhydrated === true) return
    clearDraftCommitTimer()
    draftCommitTimerRef.current = window.setTimeout(() => {
      draftCommitTimerRef.current = null
      if (!draftUserEditRef.current) return
      draftUserEditRef.current = false
      commitDraftRef.current()
    }, 250)
  }, [draftPatch, node.data.__canvasUnhydrated])

  /** `created` describes reference nodes inserted during this submit, which are not in props yet. */
  const referenceErrors = (ids: string[], strict: boolean, created: readonly CanvasReferenceMediaSummary[] = []) => {
    if (!effectiveInputSchema) return []
    const createdById = new Map(created.map((summary) => [summary.id, summary]))
    if (strict) {
      try { requireExistingReferenceNodeIds(ids.filter((id) => !createdById.has(id)), referenceNodes) }
      catch (error) { return [error instanceof Error ? error.message : '引用素材失效，请重新选择。'] }
    }
    const summaries = ids.flatMap((id) => {
      const selected = referenceNodes.find((item) => item.id === id)
      const summary = selected ? referenceSummary(selected) : createdById.get(id) || null
      return summary ? [summary] : []
    })
    return [
      ...validateCanvasReferenceMedia(effectiveInputSchema, summaries, {
        enforceMinimums: strict,
        requireKnownAudioDuration: false,
      }),
      ...(type === 'video' && strict ? validateVideoReferenceMediaCombination(summaries, {
        allowAudioOnly: isSeedance25VideoModelKey(modelKey),
      }) : []),
    ]
  }

  // One-click matching selects project assets named in the prompt (official
  // names and aliases) and wires them as references. Additive: existing wires
  // and manual references are never removed.
  const autoMatchReferences = async () => {
    if (!onMatchPromptMaterials || autoMatching) return
    const text = prompt.trim()
    if (!text) { setAutoMatchNotice('请先输入提示词，再一键匹配引用。'); return }
    const startPrompt = text
    setAutoMatching(true)
    setAutoMatchNotice(null)
    const controller = new AbortController()
    autoMatchRequestRef.current?.abort()
    autoMatchRequestRef.current = controller
    const stale = () => controller.signal.aborted
      || autoMatchContextRef.current !== autoMatchContext
    try {
      const query = new URLSearchParams({ projectId, scope: 'current-project', limit: '500' })
      const materials = await fetchAllFrameosMaterials(query, controller.signal)
      if (stale()) return
      if (promptRef.current.trim() !== startPrompt) {
        setAutoMatchNotice('提示词已变化，请重新点击一键匹配。')
        return
      }
      const hits = matchCanvasPromptAssets(text, materials, mentionAllowedTypes)
      if (hits.length === 0) {
        setAutoMatchNotice('提示词中没有匹配到项目资产（正式名或别名）。')
        return
      }
      const result = onMatchPromptMaterials(hits.map((hit) => hit.material), (references) => {
        if (!effectiveInputSchema) return false
        const summaries = references.flatMap((reference) => {
          const summary = referenceSummary(reference)
          return summary ? [summary] : []
        })
        return validateCanvasReferenceMedia(effectiveInputSchema, summaries, {
          enforceMinimums: false,
          requireKnownAudioDuration: false,
        }).length === 0
      })
      if (stale()) return
      if (!result) {
        setAutoMatchNotice('匹配到的素材未能建立引用，请检查模型引用上限。')
        return
      }
      const names = hits.slice(0, 4).map((hit) => hit.matchedTerm).join('、')
      const skippedForOtherLimits = hits.length - result.matched - result.skippedForNodeCapacity
      const skipped = [
        result.skippedForNodeCapacity ? `${result.skippedForNodeCapacity} 个因画布节点已满跳过` : '',
        skippedForOtherLimits ? `${skippedForOtherLimits} 个因引用或连线限制跳过` : '',
      ].filter(Boolean).join('，')
      const detail = skipped ? `（${skipped}）` : `：${names}${hits.length > 4 ? ' 等' : ''}`
      setAutoMatchNotice(result.added > 0 || result.restored > 0
        ? `已匹配 ${result.matched} 个资产，新连线 ${result.added} 条${result.restored ? `，恢复引用 ${result.restored} 个` : ''}${detail}`
        : skipped
          ? `已有 ${result.matched} 个匹配资产在引用中${detail}`
          : `匹配到 ${result.matched} 个资产，均已在引用中${detail}`)
    } catch (matchError) {
      if (stale()) return
      setAutoMatchNotice(matchError instanceof Error ? matchError.message : '一键匹配失败，请重试。')
    } finally {
      if (autoMatchRequestRef.current === controller) autoMatchRequestRef.current = null
      if (!controller.signal.aborted) setAutoMatching(false)
    }
  }

  // The editor's pick is the user's explicit choice of which reference owns a
  // name; keep it so submit never re-guesses ownership by media type.
  const rememberMentionSelection = (nodeId: string | undefined, name: string) => {
    if (!nodeId) return
    const key = name.trim().toLocaleLowerCase()
    if (!key) return
    setMentionSelections((current) => {
      const next = current.filter((selection) => selection.name.trim().toLocaleLowerCase() !== key)
      next.push({ nodeId, name })
      return next
    })
  }

  const selectMentionAsset = (asset: MentionPromptAsset, nextPrompt: string) => {
    const mentionAsset = asset as CanvasMentionAsset
    const bindsReference = shouldBindCanvasMentionReference(type)
    const createdSummaries: CanvasReferenceMediaSummary[] = []
    let nodeId = asset.id
    if (mentionAsset.section === 'library' && mentionAsset.material) {
      const material = mentionAsset.material
      if (bindsReference) {
        const existingNode = referenceNodes.find((item) => item.id !== node.id && item.data.materialId === material.id)
        if (existingNode) {
          const previewIds = mergeCanvasReferenceNodeIds(referenceNodeIds, existingNode.id)
          const preErrors = referenceErrors(previewIds, false)
          if (preErrors.length > 0) {
            setError(preErrors[0])
            return false
          }
        } else {
          const previewId = `__pending_material__:${material.id}`
          const previewSummary = materialReferenceSummary(previewId, material)
          if (!previewSummary) {
            setError('当前生成节点不支持引用该类型的素材。')
            return false
          }
          const previewIds = mergeCanvasReferenceNodeIds(referenceNodeIds, previewId)
          const preErrors = referenceErrors(previewIds, false, [previewSummary])
          if (preErrors.length > 0) {
            setError(preErrors[0])
            return false
          }
        }
      }
      nodeId = onSelectLibraryMaterial(material) || undefined
      if (!nodeId) {
        setError('素材未能引用到当前生成节点，请检查素材类型和模型引用上限。')
        return false
      }
      if (bindsReference && !referenceNodes.some((item) => item.id === nodeId)) {
        const createdSummary = materialReferenceSummary(nodeId, material)
        if (createdSummary) createdSummaries.push(createdSummary)
      }
    }
    if (!bindsReference) {
      setError(null)
      setPrompt(nextPrompt)
      draftUserEditRef.current = true
      return
    }
    const nextReferenceNodeIds = mergeCanvasReferenceNodeIds(referenceNodeIds, nodeId)
    const errors = referenceErrors(nextReferenceNodeIds, false, createdSummaries)
    if (errors.length > 0) { setError(errors[0]); return false }
    rememberMentionSelection(nodeId, asset.name)
    setError(null)
    setPrompt(nextPrompt)
    draftUserEditRef.current = true
    setReferenceNodeIds(nextReferenceNodeIds)
  }



  const toggleReferenceNode = (reference: CanvasFlowNode) => {
    setReferenceNodeIds(changeDraftField((current) => {
      if (current.includes(reference.id)) {
        setError(null)
        return current.filter((id) => id !== reference.id)
      }
      const next = [...current, reference.id]
      const errors = referenceErrors(next, false)
      if (errors.length > 0) {
        setError(errors[0])
        return current
      }
      setError(null)
      return next
    }))
  }

  const wiredReferenceIds = useMemo(() => new Set(incomingNodes.map((item) => item.id)), [incomingNodes])

  const referenceDialogTitleId = useId()
  const editorDialogRef = useRef<HTMLDialogElement>(null)
  const editorBackdropDown = useRef(false)
  const [editorView, setEditorView] = useState<'manage' | 'payload'>('manage')
  const [editorTab, setEditorTab] = useState('all')
  const [editorQuery, setEditorQuery] = useState('')
  const [editorMedia, setEditorMedia] = useState('all')
  const [editorChecked, setEditorChecked] = useState<string[]>([])
  const [editorNotice, setEditorNotice] = useState('')
  const editorActiveIds = new Set(referenceNodeIds)
  const managesReferences = type === 'image' || type === 'video'
  const [expandedReferenceNodeId, setExpandedReferenceNodeId] = useState<string | null>(null)
  const referencesExpanded = expandedReferenceNodeId === node.id
  const activeReferenceThumbnails = managesReferences
    ? displayedReferenceNodes.filter((reference) => editorActiveIds.has(reference.id))
      .sort((a, b) => referenceNodeIds.indexOf(a.id) - referenceNodeIds.indexOf(b.id))
    : displayedReferenceNodes
  const visibleReferenceThumbnails = managesReferences && !referencesExpanded
    ? activeReferenceThumbnails.slice(0, 6)
    : activeReferenceThumbnails
  const editorRows = [...displayedReferenceNodes.filter((reference) => (
    editorActiveIds.has(reference.id) || pausedReferenceIds.includes(reference.id) || wiredReferenceIds.has(reference.id)
  )), ...referenceNodes.filter((reference) =>
    (pausedReferenceIds.includes(reference.id) || referenceNodeIds.includes(reference.id)) &&
    !displayedReferenceNodes.some((current) => current.id === reference.id)
  )]
    .sort((a, b) => (editorActiveIds.has(a.id) ? referenceNodeIds.indexOf(a.id) : Infinity) -
      (editorActiveIds.has(b.id) ? referenceNodeIds.indexOf(b.id) : Infinity))
  const editorVisible = editorRows.filter((reference) => {
    const active = editorActiveIds.has(reference.id)
    return (editorTab === 'all' || active === (editorTab === 'active')) &&
      (editorMedia === 'all' || (reference.data.mediaType || reference.type) === editorMedia) &&
      (reference.data.title || '').toLowerCase().includes(editorQuery.trim().toLowerCase())
  })
  const editorSelectedCount = editorVisible.filter((item) => editorChecked.includes(item.id)).length
  const openReferenceDialog = (view: 'manage' | 'payload') => {
    setEditorView(view); setEditorTab('all'); setEditorQuery(''); setEditorMedia('all'); setEditorChecked([]); setEditorNotice('')
    editorDialogRef.current?.showModal()
  }
  const editorReferenceRole = (reference: CanvasFlowNode, index: number) => {
    const mediaType = reference.data.mediaType || reference.type
    if (inputMode === 'firstlastframe' && index >= 0 && index < 2) return index === 0 ? '首帧' : '尾帧'
    return mediaType === 'audio' ? '音频参考' : mediaType === 'video' ? '视频参考' : '图片参考'
  }
  const applyEditorReferences = (ids: string[], enabled: boolean) => {
    const selected = new Set(ids)
    const next = enabled ? [...new Set([...referenceNodeIds, ...ids])] : referenceNodeIds.filter((id) => !selected.has(id))
    const errors = enabled ? referenceErrors(next, false) : []
    if (errors.length) { setEditorNotice(errors[0]); return }
    setPausedReferenceIds((current) => enabled ? current.filter((id) => !selected.has(id)) : [...new Set([...current, ...ids])])
    draftUserEditRef.current = true
    setReferenceNodeIds(next)
    setEditorChecked([])
    setEditorNotice((enabled ? '已恢复 ' : '已暂停 ') + ids.length + ' 项')
  }
  const removeReference = (reference: CanvasFlowNode) => {
    if (managesReferences) applyEditorReferences([reference.id], false)
    else if (onRemoveReference && wiredReferenceIds.has(reference.id)) onRemoveReference(reference.id)
    else setReferenceNodeIds(changeDraftField((current) => current.filter((id) => id !== reference.id)))
  }

  // 从素材库挑选的引用素材会先落到画布成为节点，再通过这个注入合并进来，
  // 因此引用关系不依赖用户手动画线。
  const injectedSignature = (injectedReferenceNodeIds || []).join('|')
  const injectionRef = useRef({ ids: injectedReferenceNodeIds, validate: referenceErrors })
  injectionRef.current = { ids: injectedReferenceNodeIds, validate: referenceErrors }
  useEffect(() => {
    const ids = injectionRef.current.ids || []
    if (ids.length === 0) return
    setReferenceNodeIds(changeDraftField((current) => {
      const next = [...current]
      for (const id of ids) if (!next.includes(id)) next.push(id)
      if (next.length === current.length) return current
      const errors = injectionRef.current.validate(next, false)
      if (errors.length > 0) { setError(errors[0]); return current }
      setError(null)
      return next
    }))
    // 只有新的注入批次才需要合并，签名保证同一批不会重复触发。
  }, [injectedSignature])

  /**
   * Every @mention must resolve to a reference that is actually submitted;
   * otherwise the model reads a bare name and substitutes whoever is in the
   * reference images. Mentioned but unbound assets are bound here, and the
   * mention names travel with each node so the server can compile 图片N.
   */
  const bindPromptMentions = async (texts: string[]): Promise<
    | { ok: true; ids: string[]; created: CanvasReferenceMediaSummary[]; names: Record<string, string[]> }
    | { ok: false; error: string }
  > => {
    let plan = planCanvasPromptMentions(texts, mentionAssets, mentionBinding, mentionSelections)
    if (plan.unknown.length > 0 && !libraryReady) {
      let library: CanvasMentionAsset[]
      try { library = await ensureMentionLibrary() }
      catch (loadError) {
        const message = loadError instanceof Error ? loadError.message : '素材库加载失败'
        return { ok: false, error: `无法核对提示词中的 @ 素材（${message}），请稍后重试。` }
      }
      plan = planCanvasPromptMentions(texts, [...canvasMentionAssets, ...library], mentionBinding, mentionSelections)
    }
    if (plan.unknown.length > 0) {
      return { ok: false, error: unknownPromptMentionMessage(describeUnknownPromptMentions(plan.unknown)) }
    }

    const referencedNodeFor = (materialId: string) => referenceNodeIds.find((id) => (
      referenceNodes.find((item) => item.id === id)?.data.materialId === materialId
    ))
    let ids = referenceNodeIds
    const pending: Array<{ placeholder: string; material: FrameosMaterialItem }> = []
    const created: CanvasReferenceMediaSummary[] = []
    const names = new Map<string, string[]>()
    const paused = new Set(pausedReferenceIds.filter((id) => !referenceNodeIds.includes(id)))
    const activeMaterials = new Set(referenceNodes.filter((item) => referenceNodeIds.includes(item.id)).map((item) => item.data.materialId))
    const pausedMaterials = new Set(referenceNodes.filter((item) => paused.has(item.id) && !activeMaterials.has(item.data.materialId)).map((item) => item.data.materialId))
    for (const { asset, names: mentionNames } of plan.mentioned) {
      if (asset.section === 'library' ? asset.materialId && pausedMaterials.has(asset.materialId) : paused.has(asset.id)) continue
      let nodeId: string | undefined = asset.section === 'library' ? undefined : asset.id
      if (!nodeId && asset.materialId) nodeId = referencedNodeFor(asset.materialId)
      if (!nodeId && asset.material) {
        // Validate limits before touching the canvas, so a rejected submit
        // never leaves stray reference nodes behind.
        nodeId = `pending-mention:${asset.material.id}`
        const summary = materialReferenceSummary(nodeId, asset.material)
        if (!summary) return { ok: false, error: `素材「${asset.name}」的类型不能作为当前节点的引用。` }
        pending.push({ placeholder: nodeId, material: asset.material })
        created.push(summary)
      }
      if (!nodeId) return { ok: false, error: `素材「${asset.name}」未能引用到当前生成节点，请重新选择该素材。` }
      ids = mergeCanvasReferenceNodeIds(ids, nodeId)
      names.set(nodeId, [...new Set([...(names.get(nodeId) || []), ...mentionNames])])
    }
    const limitErrors = referenceErrors(ids, false, created)
    if (limitErrors.length > 0) return { ok: false, error: limitErrors[0] }

    for (const { placeholder, material } of pending) {
      const nodeId = onSelectLibraryMaterial(material)
        || referenceNodes.find((item) => item.id !== node.id && item.data.materialId === material.id)?.id
      if (!nodeId) return { ok: false, error: `素材「${material.title || '未命名素材'}」未能引用到当前生成节点，请检查画布节点与连线上限。` }
      ids = ids.includes(nodeId) ? ids.filter((id) => id !== placeholder) : ids.map((id) => (id === placeholder ? nodeId : id))
      const index = created.findIndex((item) => item.id === placeholder)
      if (referenceNodes.some((item) => item.id === nodeId)) created.splice(index, 1)
      else created[index] = { ...created[index], id: nodeId }
      const placeholderNames = names.get(placeholder) || []
      names.delete(placeholder)
      names.set(nodeId, [...new Set([...(names.get(nodeId) || []), ...placeholderNames])])
    }
    return { ok: true, ids, created, names: Object.fromEntries(names) }
  }

  const submit = async (createComparison = false) => {
    if (!generationAllowed) { setError(generationDisabledReason || '当前账号不可生成'); return }
    const upstreamText = incomingNodes
      .filter((item) => item.type === 'text' || item.type === 'note' || item.data.mediaType === 'text')
      .map((item) => item.data.text?.trim() || '')
      .filter(Boolean)
      .join('\n\n')
    const cleanPrompt = prompt.trim() || upstreamText
    if (!cleanPrompt) { setError('请输入提示词，或连接一个文本节点。'); return }
    if (!modelKey) { setError('暂无可用生成模型，请先在服务配置中接入。'); return }
    if (currentModel?.raw?.available === false) { setError(currentModel.raw.unavailableReason || '3D 模型服务尚未配置。'); return }
    if (superresolveResolutionError) { setError(superresolveResolutionError); return }
    if (imageEditModelUnavailable) { setError('当前图片模型不支持蒙版重绘，请在管理平台接入并选择支持 Inpaint 的模型。'); return }
    if (submitting) return
    let submitReferenceNodeIds = referenceNodeIds
    let createdReferences: CanvasReferenceMediaSummary[] = []
    let referenceMentionNames: Record<string, string[]> | undefined
    if (bindsMentionReferences) {
      setSubmitting(true)
      const binding = await bindPromptMentions([
        cleanPrompt,
        globalStylePrompt || '',
        type === 'video' ? videoPrefixPrompt || '' : '',
      ]).finally(() => setSubmitting(false))
      if (!binding.ok) { setError(binding.error); return }
      submitReferenceNodeIds = binding.ids
      createdReferences = binding.created
      if (Object.keys(binding.names).length > 0) referenceMentionNames = binding.names
      if (submitReferenceNodeIds !== referenceNodeIds) setReferenceNodeIds(submitReferenceNodeIds)
    }
    const submitReferenceSummaries = submitReferenceNodeIds === referenceNodeIds
      ? selectedReferenceSummaries
      : orderedReferenceSummaries(submitReferenceNodeIds, referenceNodes, type === 'video' && inputMode === 'firstlastframe', createdReferences)
    if (effectiveInputSchema) {
      const requiredErrors = validateCanvasRequiredFields(effectiveInputSchema, {
        prompt: cleanPrompt,
        quotedCostPoints: quote?.points ?? null,
        voice: audioVoice,
        inputMode,
        aspectRatio,
        resolution: selectedResolution,
        quality,
        duration,
        ...(fps !== null ? { fps } : {}),
        generateAudio,
      })
      const mediaErrors = referenceErrors(submitReferenceNodeIds, true, createdReferences)
      const validationError = requiredErrors[0] || mediaErrors[0]
      if (validationError) { setError(validationError); return }
    }
    if (type === 'audio' && !(currentModel?.raw?.audioModes || []).includes(audioMode)) {
      setError('当前音频服务不支持该生成模式。')
      return
    }
    setSubmitting(true)
    setError(null)
    // Commit the current draft before autosave builds the generation snapshot.
    // Otherwise the revision may be acknowledged before newly added references
    // or the current settings have reached nodesRef.
    clearDraftCommitTimer()
    flushSync(() => {
      draftUserEditRef.current = false
      if (node.data.__canvasUnhydrated !== true) {
        onDraftChangeRef.current({
          ...draftPatch,
          prompt: cleanPrompt,
          generation: { ...draftPatch.generation, referenceNodeIds: submitReferenceNodeIds, referenceSummary: submitReferenceSummaries },
        })
      }
    })
    const submitHasReferenceVideo = submitReferenceSummaries.some((item) => item.type === 'video')
    const submitOmniReferenceTaskType = type === 'video'
      && inputMode === 'text'
      && submitHasReferenceVideo
      && isSeedance25VideoModelKey(modelKey)
      && omniReferenceTaskType !== 'auto'
      ? omniReferenceTaskType
      : undefined
    try {
      await onGenerate({
        createComparison,
        ...buildCanvasGenerateRequest({
          nodeId: node.id,
          type,
          prompt: cleanPrompt,
          modelKey,
          modelLabel: currentModel?.label || modelKey,
          referenceNodeIds: submitReferenceNodeIds,
          referenceSummary: submitReferenceSummaries,
          ...(referenceMentionNames ? { referenceMentionNames } : {}),
          inputMode,
          aspectRatio,
          resolution: selectedResolution,
          quality,
          duration,
          ...(fps !== null ? { fps } : {}),
          ...(superresolveTarget ? { superresolveTarget } : {}),
          generateAudio,
          count,
          storyboard,
          audioMode,
          audioVoice,
          audioGenre: '',
          audioSfxKind: '',
          model3dTopology,
          model3dGenerateTexture,
          model3dPose,
        }),
        ...(submitOmniReferenceTaskType ? { omniReferenceTaskType: submitOmniReferenceTaskType } : {}),
      })
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '生成提交失败')
    } finally {
      setSubmitting(false)
    }
  }

  const toggleStoryboard = () => {
    setStoryboard(changeDraftField((current) => {
      const next = !current
      if (next) setCount((currentCount) => normalizeStoryboardCount(currentCount))
      return next
    }))
  }

  const closeEditor = () => {
    persistDraft()
    onClose()
  }
  closeEditorRef.current = closeEditor


  const [editorNormalSize, setEditorNormalSize] = useState<{ width: number; height: number } | null>(null)
  const [editorExpandedSize, setEditorExpandedSize] = useState<{ width: number; height: number } | null>(null)
  const editorSize = fullscreen ? editorExpandedSize : editorNormalSize
  const resizeEditorPanel = (width: number, height: number, scale: number) => {
    const maxWidth = Math.max(1, (window.innerWidth - (fullscreen ? 56 : 48)) / scale)
    const viewportHeight = (fullscreen ? window.innerHeight - 48 : window.innerHeight * .72) / scale
    const availableHeight = parseFloat(panelRef.current?.style.getPropertyValue('--canvas-editor-available-height') || '')
    const maxHeight = fullscreen || !Number.isFinite(availableHeight) ? viewportHeight : Math.min(viewportHeight, availableHeight)
    const minWidth = Math.min(maxWidth, fullscreen ? 470 : 390)
    const minHeight = Math.min(maxHeight, fullscreen ? 350 : 265)
    const next = { width: Math.max(minWidth, Math.min(maxWidth, width)), height: Math.max(minHeight, Math.min(maxHeight, height)) }
    if (fullscreen) setEditorExpandedSize(next)
    else {
      setEditorNormalSize(next)
      if (Math.abs(next.width - panelWidth) > 1) onPanelWidthChange(next.width)
    }
  }
  const startPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    if (!panel || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    panelResizeCleanupRef.current?.()
    const { clientX, clientY, pointerId } = event
    const { offsetWidth: width, offsetHeight: height } = panel
    const scale = panel.getBoundingClientRect().width / Math.max(width, 1)
    const move = (next: PointerEvent) => {
      if (next.pointerId === pointerId) resizeEditorPanel(width + 2 * (next.clientX - clientX) / scale, height + (next.clientY - clientY) / scale, scale)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', cleanup)
      panelResizeCleanupRef.current = null
    }
    const finish = (next: PointerEvent) => { if (next.pointerId === pointerId) cleanup() }
    panelResizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', cleanup)
  }
  const resizePanelByKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    if (!panel || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const { offsetWidth: width, offsetHeight: height } = panel
    const scale = panel.getBoundingClientRect().width / Math.max(width, 1)
    resizeEditorPanel(width + (event.key === 'ArrowRight' ? 32 : event.key === 'ArrowLeft' ? -32 : 0), height + (event.key === 'ArrowDown' ? 24 : event.key === 'ArrowUp' ? -24 : 0), scale)
  }

  const keepWheelInEditor = (event: ReactWheelEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target?.closest('.mention-prompt-options, .nori-canvas-generator-more')) event.stopPropagation()
  }

  const TypeIcon = type === 'text' ? Type : type === 'video' ? Film : type === 'audio' ? Music2 : type === 'model3d' ? Box : ImageIcon
  const referencePickerType: 'all' | 'image' | 'video' | 'audio' | null = type === 'video'
    ? inputMode === 'text' ? 'all' : 'image'
    : type === 'image'
      ? 'image'
      : type === 'audio'
        ? 'audio'
        : null
  const referencePickerMax = resolveReferencePickerMax(referencePickerType, {
    image: effectiveInputSchema?.image.max || 0,
    video: effectiveInputSchema?.video.max || 0,
    audio: effectiveInputSchema?.audio.max || 0,
  })
  const firstLastFrameMode = type === 'video' && inputMode === 'firstlastframe'
  const canvasPickerTypes = useMemo(
    () => canvasReferencePickerTypes(referencePickerType, effectiveInputSchema),
    [effectiveInputSchema, referencePickerType],
  )
  // Scanning every canvas node is only worth it while the menu or dialog is showing.
  const canvasPickerActive = referenceMenuOpen || canvasPickerOpen
  const canvasPickerItems = useMemo(() => canvasPickerActive
    ? buildCanvasReferencePickerItems({
        nodes: referenceNodes,
        generatorNodeId: node.id,
        allowedTypes: canvasPickerTypes,
        selectedIds: referenceNodeIds,
        wiredIds: wiredReferenceIds,
        isCharacter: (item) => frameosAssetCategoryFromMetadata(item.data.sourceMetadata) === 'character',
      })
    : [], [canvasPickerActive, canvasPickerTypes, node.id, referenceNodeIds, referenceNodes, wiredReferenceIds])
  const canvasPickerRemaining = useMemo(() => {
    if (!canvasPickerActive) return canvasReferenceRemaining(null, [], [])
    const nodeById = new Map(referenceNodes.map((item) => [item.id, item]))
    const selectedNodes = referenceNodeIds.flatMap((id) => nodeById.get(id) || [])
    return canvasReferenceRemaining(effectiveInputSchema, canvasPickerTypes, selectedNodes)
  }, [canvasPickerActive, canvasPickerTypes, effectiveInputSchema, referenceNodeIds, referenceNodes])
  const closeCanvasPicker = () => {
    setCanvasPickerOpen(false)
    referenceAddRef.current?.focus()
  }
  const confirmCanvasReferencePick = (pickedIds: string[]): string | null => {
    const next = mergePickedReferenceIds(referenceNodeIds, pickedIds)
    const errors = referenceErrors(next, false)
    if (errors.length > 0) return errors[0]
    setError(null)
    setReferenceNodeIds(next)
    draftUserEditRef.current = true
    closeCanvasPicker()
    return null
  }
  useEffect(() => {
    if (!referenceMenuOpen) return
    const first = canvasPickItemRef.current && !canvasPickItemRef.current.disabled
      ? canvasPickItemRef.current
      : libraryPickItemRef.current
    first?.focus()
  }, [referenceMenuOpen])
  const qualityLabel = quality === 'low' ? '低' : quality === 'medium' ? '中' : '高'
  let superresolveGenerationResolution: string | null = null
  let superresolveResolutionError: string | null = null
  if (superresolveTarget) {
    try {
      superresolveGenerationResolution = resolveCanvasSuperresolveGenerationResolution(superresolveTarget, supportedResolutions)
    } catch (resolutionError) {
      superresolveResolutionError = resolutionError instanceof Error ? resolutionError.message : '当前模型不支持该超分目标。'
    }
  }
  const superresolveParameterSummary = superresolveGenerationResolution
    ? `${resolutionLabel(superresolveGenerationResolution)} 生成 → ${resolutionLabel(superresolveTarget!)}`
    : '当前模型不支持'
  const quotePoints = quote ? quote.points.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : ''
  const parameterSummary = type === 'image'
    ? `${aspectRatio} · ${resolution || '默认'} · ${qualityLabel} · ${storyboard ? normalizeStoryboardCount(count) : count}${storyboard ? '镜' : '张'}`
    : type === 'video'
      ? `${isOmniVideoEditMode ? '自适应(编辑)' : aspectRatio === 'adaptive' ? '自适应' : aspectRatio} · ${superresolveTarget ? superresolveParameterSummary : resolutionLabel(selectedResolution || '默认')} · ${isOmniVideoEditMode ? '跟随原时长' : `${duration}s`}${fps !== null ? ` · ${fps}FPS` : ''}`
      : ''
  const submitDisabled = !generationAllowed || submitting || Boolean(superresolveResolutionError) || availableModels.length === 0 || currentModel?.raw?.available === false || imageEditModelUnavailable || (type === 'audio' && audioMode === 'tts' && !audioVoice)
  const editor = (
    <aside ref={panelRef} className={`nori-canvas-generator${fullscreen ? ' is-fullscreen' : viewportLayerTarget ? ' is-node-anchored' : ''}`} data-editor-mode={fullscreen ? 'expanded' : 'anchored'} data-canvas-editor-resized={editorSize ? 'true' : undefined} style={editorSize ? { width: fullscreen ? editorSize.width : panelWidth, height: editorSize.height } : fullscreen ? undefined : { width: panelWidth }} onPointerDown={(event) => event.stopPropagation()} onWheel={keepWheelInEditor}>
      <div className="nori-canvas-generator-scroll">
      <div className="nori-canvas-generator-head">
        {type === 'video' ? (
          <div className="nori-canvas-generator-mode-tabs" role="group" aria-label="视频生成方式">
            {([['text', '全能参考', true], ['image', '图生视频', supportsImageToVideo], ['firstlastframe', '首尾帧', Boolean(currentModel?.raw?.firstLastFrame)]] as const).map(([value, label, enabled]) => (
              <button type="button" key={value} className={inputMode === value ? 'is-active' : ''} aria-pressed={inputMode === value} disabled={!enabled} onClick={() => { setInputMode(changeGenerationSetting(value)) }}>{label}</button>
            ))}
          </div>
        ) : <span><TypeIcon />{type === 'text' ? '文本生成' : type === 'audio' ? '音频生成' : type === 'model3d' ? '3D 模型生成' : isPanorama ? '720 全景生成' : '图像生成'}</span>}
        <div className="nori-canvas-generator-head-actions">
          {fullscreen ? <button type="button" className="nori-canvas-generator-back" title="返回画布" onClick={() => { persistDraft(); setFullscreen(false) }}><ArrowLeft /><span>返回画布</span></button> : null}
          {type !== 'text' ? <button type="button" aria-label="替换当前节点内容" title="替换当前节点内容" onClick={() => { persistDraft(); onReplace() }}><Upload /></button> : null}
          <button type="button" aria-label={fullscreen ? '返回画布' : '展开大编辑器'} title={fullscreen ? '返回画布' : '展开大编辑器'} onClick={() => { persistDraft(); setFullscreen((value) => !value) }}>{fullscreen ? <Minimize2 /> : <Maximize2 />}</button>
          <button type="button" aria-label="关闭节点编辑器" title="关闭节点编辑器" onClick={closeEditor}><X /></button>
        </div>
      </div>

      <div className="nori-canvas-generator-content">
      {type === 'image' || type === 'video' || type === 'audio' ? (
        <div className="nori-canvas-generator-refs">
          <span className="nori-canvas-generator-refs-label">引用素材</span>
          {type === 'image' && !isPanorama ? <button type="button" className="nori-canvas-generator-entry" title={storyboard ? '故事版模式下不可使用聚焦' : displayedReferenceNodes.length > 0 ? '框选画面局部作为聚焦参考' : '请先添加或连接一张图片'} disabled={storyboard || displayedReferenceNodes.length === 0} onClick={onFocus}><Focus /><span>聚焦</span></button> : null}
          {type === 'image' && !isPanorama ? <button type="button" className={`nori-canvas-generator-entry${storyboard ? ' is-active' : ''}`} onClick={toggleStoryboard}><LayoutGrid /><span>故事版</span></button> : null}
          {visibleReferenceThumbnails.map((incoming) => <ReferenceThumb key={incoming.id} node={incoming} pauseOnly={managesReferences} previewEnabled={referencePreviewEnabled} selected={referenceNodeIds.includes(incoming.id)} wired={wiredReferenceIds.has(incoming.id)} order={referenceOrderLabels.get(incoming.id) || null} onToggle={() => managesReferences ? applyEditorReferences([incoming.id], false) : toggleReferenceNode(incoming)} onRemove={() => removeReference(incoming)} onToggleVoice={onToggleReferenceVoice ? () => onToggleReferenceVoice(incoming.id) : undefined} />)}
          {managesReferences && activeReferenceThumbnails.length > 6 ? (
            <button type="button" className="nori-canvas-generator-entry" aria-expanded={referencesExpanded}
              aria-label={referencesExpanded ? '收起引用缩略图' : `展开其余 ${activeReferenceThumbnails.length - 6} 项引用缩略图`}
              onClick={() => setExpandedReferenceNodeId(referencesExpanded ? null : node.id)}>
              <span>{referencesExpanded ? '收起' : `+${activeReferenceThumbnails.length - 6}`}</span>
            </button>
          ) : null}
          {referencePickerType ? <button ref={referenceAddRef} type="button" className={`nori-canvas-generator-ref-add${referenceMenuOpen ? ' is-active' : ''}`} title="添加引用素材（无需连线）" aria-label="添加引用素材" aria-haspopup="menu" aria-expanded={referenceMenuOpen} onClick={() => setReferenceMenuOpen((open) => !open)}><Plus /><span aria-hidden="true">参考</span></button> : null}
          {onMatchPromptMaterials && shouldBindCanvasMentionReference(type) ? <button type="button" className="nori-canvas-generator-entry" title="按提示词中出现的资产名/别名，一键引用项目资产并自动连线（不影响已有引用）" aria-label="一键匹配引用" disabled={autoMatching} onClick={() => { void autoMatchReferences() }}><Sparkles /><span>{autoMatching ? '匹配中…' : '一键匹配'}</span></button> : null}
          {displayedReferenceNodes.length > 0 ? <label className="nori-canvas-generator-sound nori-canvas-reference-preview-toggle">
            <input type="checkbox" role="switch" checked={referencePreviewEnabled} onChange={(event) => setReferencePreviewEnabled(event.target.checked)} />
            <span>放大模式</span>
          </label> : null}
          {referenceMenuOpen && referencePickerType ? (
            <ViewportPopover anchorRef={referenceAddRef} onClose={() => setReferenceMenuOpen(false)} preferredSide="below" width={208} maxHeight={160} role="menu" aria-label="添加引用素材" className="nori-canvas-reference-add-menu">
              <button ref={canvasPickItemRef} type="button" role="menuitem" disabled={canvasPickerItems.length === 0} title={canvasPickerItems.length === 0 ? '画布上暂无当前模型可引用的素材' : undefined} onClick={() => { setReferenceMenuOpen(false); setCanvasPickerOpen(true) }}><LayoutGrid /><span>从画布选择</span><small>{canvasPickerItems.length}</small></button>
              {onAddReferences ? <button ref={libraryPickItemRef} type="button" role="menuitem" onClick={() => { setReferenceMenuOpen(false); onAddReferences({ type: referencePickerType, maxSelected: referencePickerMax }) }}><FolderOpen /><span>从素材库选择</span></button> : null}
            </ViewportPopover>
          ) : null}
          {canvasPickerOpen ? (
            <CanvasReferencePickerDialog
              items={canvasPickerItems}
              remaining={canvasPickerRemaining}
              orderLabel={(position) => canvasReferenceOrderLabel(referenceOrderLabels.size + position, firstLastFrameMode)}
              onConfirm={confirmCanvasReferencePick}
              onClose={closeCanvasPicker}
            />
          ) : null}
        </div>
      ) : null}
      {autoMatchNotice ? <p className="nori-canvas-generator-automatch-notice" role="status">{autoMatchNotice}</p> : null}
      {characterVoiceHint ? <p className={`nori-canvas-generator-voice-hint${characterVoiceHintTone}`}>{characterVoiceHint}</p> : null}
      {showOmniReferenceTaskSelector ? (
        <div className="nori-canvas-model3d-options" style={{ flexWrap: 'wrap', gap: '6px 10px' }}>
          <div className="nori-canvas-model3d-option">
            <span id="nori-canvas-omni-task-label">参考视频模式</span>
            <div role="group" aria-labelledby="nori-canvas-omni-task-label">
              {OMNI_REFERENCE_TASK_MODES.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  className={omniReferenceTaskType === mode.value ? 'is-active' : ''}
                  aria-pressed={omniReferenceTaskType === mode.value}
                  onClick={() => setOmniReferenceTaskType(changeGenerationSetting(mode.value))}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {isOmniVideoEditMode ? <p className="nori-canvas-storyboard-hint">编辑模式将自动跟随参考视频比例与时长（4–30s）</p> : null}

      {missingReferenceCount > 0 ? <div role="alert" className="nori-canvas-generator-reference-warning">
        <span>有 {missingReferenceCount} 个引用节点已删除。请清除失效引用或重新添加素材；不会自动提交缺少素材的生成。</span>
        <button type="button" onClick={() => {
          const existing = new Set(referenceNodes.map((item) => item.id))
          const nextIds = referenceNodeIds.filter((id) => existing.has(id))
          setReferenceNodeIds(nextIds)
          const referenceSummary: CanvasGenerationReferenceSummary[] = selectedReferenceSummaries.map((summary, index) => ({
            ...summary,
            role: type === 'video' && inputMode === 'firstlastframe' ? index === 0 ? 'FIRST_FRAME' : 'LAST_FRAME' : 'REF',
          }))
          const generation = {
            ...draftPatch.generation,
            referenceNodeIds: nextIds,
            referenceSummary,
          } satisfies CanvasGenerationConfig
          draftUserEditRef.current = false
          onDraftChangeRef.current({ ...draftPatch, generation })
          setError(null)
        }}>清除失效引用</button>
      </div> : null}

      {storyboard ? <p className="nori-canvas-storyboard-hint">描述一个 10–15 秒内能演完的小剧情片段，系统会生成 {normalizeStoryboardCount(count)} 个连续分镜。</p> : null}
      {isImageEdit ? <p className="nori-canvas-storyboard-hint">白色涂抹区域会作为独立蒙版提交；仅可选择明确支持 Inpaint 的图片模型。</p> : null}
      {isPanorama ? <p className="nori-canvas-storyboard-hint">生成无缝 21:9 超宽幅全景图；完成后可进入球形预览并生成四视角或十二视角截图。</p> : null}
      {type === 'model3d' ? <p className="nori-canvas-storyboard-hint">输入物体或角色描述，帧界 3D 1.0 将生成可预览、下载并送入 3D 导演台的 GLB 模型。</p> : null}
      {type === 'video' && videoPrefixNodeId ? (
        <div className="nori-canvas-global-style is-video-prefix">
          <div className="nori-canvas-global-style-head">
            <Film />
            <span>
              <strong>视频统一前置提示词</strong>
              <small>{videoPrefixSourceTitle ? `来自文本节点「${videoPrefixSourceTitle}」` : '来自画布视频前置提示词文本节点'} · 置于提示词最前面 · 编辑会同步该节点</small>
            </span>
          </div>
          <textarea
            aria-label="视频统一前置提示词"
            value={videoPrefixPrompt || ''}
            onChange={(event) => onVideoPrefixPromptChange?.(event.target.value)}
            placeholder="例如：所有镜头保持电影感、24fps、镜头缓慢推进、人物不出戏"
          />
        </div>
      ) : null}


      {(type === 'video' || type === 'image') && <div className="canvas-editor-reference-panel nodrag nowheel">
        <div className="canvas-editor-reference-header">
          <span>本次发送 {referenceNodeIds.length} 项 · 已暂停 {editorRows.filter((reference) => !editorActiveIds.has(reference.id)).length} 项</span>
          <button type="button" onClick={() => openReferenceDialog('manage')}>管理引用 <small>{editorRows.length}</small></button>
          <button type="button" onClick={() => openReferenceDialog('payload')}>查看传参</button>
        </div>
        {createPortal(<dialog ref={editorDialogRef} className="canvas-editor-manager" aria-labelledby={referenceDialogTitleId}
          onPointerDown={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect()
            editorBackdropDown.current = event.button === 0 && event.target === event.currentTarget &&
              (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom)
          }}
          onClick={(event) => {
            const startedOutside = editorBackdropDown.current
            editorBackdropDown.current = false
            if (!startedOutside || event.target !== event.currentTarget) return
            const bounds = event.currentTarget.getBoundingClientRect()
            if (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom) event.currentTarget.close()
          }}>
          <header><div><h2 id={referenceDialogTitleId}>{editorView === 'payload' ? '传参预览' : '管理引用'}</h2><small>{editorView === 'payload' ? '当前已选引用与生成参数' : '调整本次使用的素材'}</small></div><button type="button" onClick={() => editorDialogRef.current?.close()}>{editorView === 'payload' ? '关闭' : '完成'}</button></header>
          {editorView === 'payload' ? <div className="canvas-editor-payload">
            <dl className="canvas-editor-payload-model"><div><dt>模型</dt><dd>{currentModel?.label || modelKey || '未选择'}</dd></div><div><dt>画面参数</dt><dd>{[isOmniVideoEditMode ? '自适应（跟随参考视频）' : aspectRatio, selectedResolution, type === 'video' ? (isOmniVideoEditMode ? '跟随原时长（4–30s）' : duration + ' 秒') : null].filter(Boolean).join(' · ')}</dd></div>{showOmniReferenceTaskSelector ? <div><dt>参考视频模式</dt><dd>{OMNI_REFERENCE_TASK_MODES.find((mode) => mode.value === omniReferenceTaskType)?.label || '自动'}</dd></div> : null}</dl>
            <h3>参考素材 · {referenceNodeIds.length} 项</h3>
            {referenceNodeIds.length ? <ol className="canvas-editor-scroll canvas-editor-payload-list" tabIndex={0} aria-label="发送顺序">
              {referenceNodeIds.map((id, index) => {
                const reference = referenceNodes.find((item) => item.id === id)
                return <li key={id}><span className="canvas-editor-order">{index + 1}</span><strong>{reference?.data.title || '素材不可用'}</strong><small>{reference ? editorReferenceRole(reference, index) : ''}</small></li>
              })}
            </ol> : <p>本次没有参考素材</p>}
          </div> : <>
          <div className="canvas-editor-filters">
            <div className="canvas-editor-tabs" aria-label="按发送状态筛选">
              {[['active', '本次发送', referenceNodeIds.length], ['paused', '已暂停', editorRows.filter((reference) => !editorActiveIds.has(reference.id)).length], ['all', '全部', editorRows.length]].map(([key, label, count]) => <button key={key} type="button" aria-pressed={editorTab === key} onClick={() => { setEditorTab(String(key)); setEditorChecked([]); setEditorNotice('') }}>{label} {count}</button>)}
            </div>
            <input autoFocus type="search" aria-label="搜索引用" placeholder="搜索素材名" value={editorQuery} onChange={(event) => { setEditorQuery(event.target.value); setEditorChecked([]) }} />
            <select aria-label="素材类型" value={editorMedia} onChange={(event) => { setEditorMedia(event.target.value); setEditorChecked([]) }}>
              <option value="all">全部类型</option><option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option>
            </select>
          </div>
          <div className="canvas-editor-bulk">
            <label className="canvas-editor-select-visible">
              <span className="canvas-editor-checkbox">
                <input type="checkbox"
                  ref={(input) => { if (input) input.indeterminate = editorSelectedCount > 0 && editorSelectedCount < editorVisible.length }}
                  checked={editorVisible.length > 0 && editorSelectedCount === editorVisible.length}
                  disabled={!editorVisible.length}
                  onChange={(event) => setEditorChecked(event.target.checked ? editorVisible.map((item) => item.id) : [])} />
              </span>
              选择筛选结果
            </label>
            <button type="button" disabled={!editorChecked.some((id) => editorActiveIds.has(id))} onClick={() => applyEditorReferences(editorChecked.filter((id) => editorActiveIds.has(id)), false)}>批量暂停</button>
            <button type="button" disabled={!editorChecked.some((id) => !editorActiveIds.has(id))} onClick={() => applyEditorReferences(editorChecked.filter((id) => !editorActiveIds.has(id)), true)}>批量恢复</button>
            <span>{editorChecked.length ? '已选 ' + editorChecked.length + ' 项' : editorVisible.length + ' 项'}</span>
          </div>
          <div className="canvas-editor-scroll" tabIndex={0} aria-label="引用列表">
          {editorVisible.length === 0 && <p className="canvas-editor-empty">没有符合条件的素材</p>}
          {editorVisible.map((reference) => {
          const index = referenceNodeIds.indexOf(reference.id)
          const active = index >= 0
          const wired = wiredReferenceIds.has(reference.id)
          const role = editorReferenceRole(reference, index)
          return <div className="canvas-editor-reference-row" key={reference.id}>
            <label className="canvas-editor-checkbox">
              <input type="checkbox" aria-label={'选择' + reference.data.title} checked={editorChecked.includes(reference.id)} onChange={(event) => { const checked = event.target.checked; setEditorChecked((current) => checked ? [...current, reference.id] : current.filter((id) => id !== reference.id)) }} />
            </label>
            <span className="canvas-editor-order">{active ? index + 1 : '—'}</span>
            <div className="canvas-editor-row-title"><strong>{reference.data.title}</strong><small>{role} · {wired ? '已连线' : '未连线'}</small></div>
            <button type="button" onClick={() => applyEditorReferences([reference.id], !active)}>{active ? '暂停使用' : '恢复使用'}</button>
          </div>
        })}
          </div>
          <footer role="status">{editorNotice || (editorTab === 'active' ? '按发送顺序排列' : '暂停素材会保留在列表中')}</footer>
          </>}
        </dialog>, document.body)}
      </div>}
      <div className="nori-canvas-generator-prompt">
        {mentionAllowedTypes.length > 0 ? (
          <MentionPromptEditor
            className="nori-canvas-mention-editor"
            value={prompt}
            assets={mentionAssets}
            highlight={mentionHighlight}
            onChange={(value) => setPrompt(changeDraftValue(value))}
          onSelectAsset={selectMentionAsset}
            onMentionOpen={loadMentionLibrary}
            groups={mentionGroups}
            loading={libraryLoading}
            onBlur={() => persistDraft()}
            menuLabel="@ 素材"
            hint={!fullscreen ? null : type === 'video'
              ? inputMode === 'text'
                ? '输入 @ 可引用连线输入或资产库中的图片、视频或音频；蓝色素材名会与实体引用一并保存。'
                : inputMode === 'image'
                  ? '图生视频模式只接收图片引用；至少选择一张图片。'
                  : '首尾帧模式只接收图片引用；选择顺序对应首帧和尾帧。'
              : type === 'audio'
                ? '输入 @ 可插入连线或资产库音频素材名；当前音频模型仅接收文本，不会把它作为声音条件输入。'
                : '输入 @ 可引用连线或资产库图片；蓝色素材名会与实体引用一并保存。'}
            minHeight={fullscreen ? 280 : 96}
            placeholder={type === 'video'
              ? inputMode === 'image'
                ? '描述画面如何运动，至少引用一张图片'
                : inputMode === 'firstlastframe'
                  ? '描述从首帧到尾帧的变化，按顺序引用两张图片'
                  : '描述你想要的视频，输入 @ 引用素材'
              : type === 'audio' ? '输入要合成语音的台词' : isPanorama ? '描述场景的四周、地面、天空与光影，生成无缝全景图' : '描述你想要的图像，输入 @ 引用素材'}
          />
        ) : (
          <textarea
            value={prompt}
            onChange={(event) => { setPrompt(changeDraftValue(event.target.value)) }}
            onBlur={() => persistDraft()}
            placeholder={type === 'text' ? '描述你想要的文本，例：「写一段儿童剧的开场白」' : type === 'audio' ? '输入要合成语音的台词' : type === 'model3d' ? '描述物体、角色造型、材质与关键细节' : '描述你想生成的内容'}
          />
        )}
      </div>

      {(type === 'image' || type === 'video') && globalStyleNodeId ? (
        <div className="nori-canvas-global-style">
          <div className="nori-canvas-global-style-head">
            <Sparkles />
            <span>
              <strong>画布全局风格</strong>
              <small>{globalStyleSourceTitle ? `来自文本节点「${globalStyleSourceTitle}」` : '来自画布全局风格文本节点'} · 编辑会同步该节点</small>
            </span>
          </div>
          <textarea
            aria-label="画布全局风格提示词"
            value={globalStylePrompt || ''}
            onChange={(event) => onGlobalStylePromptChange?.(event.target.value)}
            placeholder="例如：统一水彩绘本风、柔和自然光、低饱和配色"
          />
        </div>
      ) : null}

      {type === 'audio' ? <div className="nori-canvas-audio-generator-options">
        <div>{AUDIO_MODES.map((item) => {
          const modeModel = audioModeModels[item.value]
          const supported = Boolean(modeModel)
          return <button type="button" key={item.value} disabled={!supported} title={supported ? `使用 ${modeModel?.label}` : '尚未配置支持该模式的真实音频模型'} className={audioMode === item.value ? 'is-active' : ''} onClick={() => { if (modeModel) { setModelKey(changeGenerationSetting(modeModel.key)); setAudioMode(changeGenerationSetting(item.value)) } }}>{item.label}</button>
        })}</div>
        {audioMode === 'tts' ? <label><Music2 /><span>嗓音</span><select value={audioVoice} onChange={(event) => { setAudioVoice(changeGenerationSetting(event.target.value)) }} disabled={compatibleVoiceOptions.length === 0}>{compatibleVoiceOptions.length === 0 ? <option value="">{usesReferenceAudio ? '请先在资产库上传参考音频' : '请先在资产库绑定参考音色 ID'}</option> : compatibleVoiceOptions.map((voice) => <option key={voice.value} value={voice.value}>{voice.label}</option>)}</select></label> : null}
      </div> : null}

      {type === 'model3d' ? <div className="nori-canvas-model3d-options">
        <div className="nori-canvas-model3d-option"><span>模型精度</span><div><button type="button" className={model3dTopology === 'standard' ? 'is-active' : ''} onClick={() => setModel3dTopology(changeGenerationSetting('standard'))}>标准</button><button type="button" className={model3dTopology === 'low_poly' ? 'is-active' : ''} onClick={() => setModel3dTopology(changeGenerationSetting('low_poly'))}>低模</button></div></div>
        <label className="nori-canvas-model3d-texture"><input type="checkbox" checked={model3dGenerateTexture} onChange={(event) => setModel3dGenerateTexture(changeGenerationSetting(event.target.checked))} /><span>生成贴图</span></label>
        <div className="nori-canvas-model3d-option"><span>角色姿势</span><div><button type="button" className={model3dPose === 'none' ? 'is-active' : ''} onClick={() => setModel3dPose(changeGenerationSetting('none'))}>无</button><button type="button" className={model3dPose === 'a_pose' ? 'is-active' : ''} onClick={() => setModel3dPose(changeGenerationSetting('a_pose'))}>A 姿势</button><button type="button" className={model3dPose === 't_pose' ? 'is-active' : ''} onClick={() => setModel3dPose(changeGenerationSetting('t_pose'))}>T 姿势</button></div></div>
      </div> : null}

      {currentModel?.raw?.available === false ? <div className="nori-canvas-generator-error">{currentModel.raw.unavailableReason || '当前模型服务尚未配置。'}</div> : null}
      {error ? <div className="nori-canvas-generator-error">{error}</div> : null}
      </div>
      <div className="nori-canvas-generator-controls">
        <div className="nori-canvas-generator-settings-row">

        <button ref={editorModelTrigger} type="button" className={`nori-canvas-parameter-trigger canvas-editor-model-trigger${editorModelOpen ? ' is-active' : ''}`}
          aria-label="选择生成模型" aria-haspopup="menu" aria-expanded={editorModelOpen} disabled={loadingConfig || availableModels.length === 0}
          onClick={() => { setMoreOpen(false); setEditorModelOpen(!editorModelOpen) }}
          onKeyDown={(event) => {
            if (editorModelOpen && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditorModelOpen(false) }
            else if (!editorModelOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); event.stopPropagation(); setMoreOpen(false); setEditorModelOpen(true) }
          }}>
          <span><small>{currentModel?.label || (loadingConfig ? '正在加载模型…' : '暂无可用模型')}</small></span><ChevronDown />
        </button>
        {editorModelOpen && <ViewportPopover anchorRef={editorModelTrigger} onClose={() => setEditorModelOpen(false)} preferredSide="above" width={282} maxHeight={340} role="menu" aria-label="生成模型" className="nori-canvas-parameter-popover canvas-editor-generation-popover canvas-editor-model-popover">
          <div className="canvas-editor-popover-title">生成模型</div>
          <div className="canvas-editor-model-options" ref={editorModelOptions} onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
            if (!options.length) return
            event.preventDefault(); event.stopPropagation()
            const active = options.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
              : active < 0 ? 0 : (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
            options[next].focus()
          }}>
            {availableModels.map((model) => {
              const inpaintUnsupported = isImageEdit && model.raw?.supportsInpaint !== true
              const unavailable = model.raw?.available === false
              const status = inpaintUnsupported ? '不支持蒙版重绘' : unavailable ? (model.raw?.healthStatus === 'unhealthy' ? '服务异常' : '未配置') : ''
              return <button key={model.key} type="button" role="menuitemradio" aria-checked={modelKey === model.key}
                disabled={inpaintUnsupported || unavailable} onClick={() => {
                  setModelKey(changeGenerationSetting(model.key))
                  setEditorModelOpen(false)
                  editorModelTrigger.current?.focus()
                }}>
                <span>{model.label}{status && <small>{status}</small>}</span>
                {modelKey === model.key && <span className="canvas-editor-model-check" aria-hidden="true">✓</span>}
              </button>
            })}
          </div>
        </ViewportPopover>}
        {(type === 'image' || type === 'video') ? <button ref={parameterTriggerRef} type="button" className={`nori-canvas-parameter-trigger${moreOpen ? ' is-active' : ''}`} aria-label="生成参数" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => { setEditorModelOpen(false); setMoreOpen((value) => !value) }}><SlidersHorizontal /><span><b>生成参数</b><small>{parameterSummary}</small></span><ChevronDown /></button> : null}
        </div>
        <div className="nori-canvas-generator-submit-row">
        {type === 'video' && onOpenHistory && Boolean(node.data.history?.length || node.data.historyCount) ? <button type="button" className="nori-canvas-compare-button" onClick={onOpenHistory}>生成历史</button> : null}
        {type === 'video' ? <label className="nori-canvas-generator-sound" title={currentModel?.raw?.supportGenerateAudio ? '默认生成有声视频，可按需关闭' : '当前模型不支持生成声音'}><input type="checkbox" checked={generateAudio} disabled={!currentModel?.raw?.supportGenerateAudio} onChange={(event) => { setGenerateAudio(changeGenerationSetting(event.target.checked)) }} /><span>生成声音</span></label> : null}
        {quotable ? (
          <span
            className={`nori-canvas-generator-quote${quoteError ? ' is-error' : ''}${quoteLoading ? ' is-loading' : ''}`}
            title={quoteError || (quote ? `预计消耗 ${quotePoints} 积分` : '生成积分报价')}
          >
            <Zap />
            {quoteError ? '暂无法报价' : quote ? <><span className="sr-only">预计消耗</span>{quotePoints}<span className="sr-only">积分</span></> : quoteLoading ? '…' : '—'}
          </span>
        ) : null}
        {type === 'video' && shouldCreateVideoComparison(node) ? <button type="button" className="nori-canvas-compare-button" disabled={submitDisabled} onClick={() => void submit(true)}>生成对照</button> : null}
        <button type="button" className="nori-canvas-generate-button" aria-busy={submitting} disabled={submitDisabled} onClick={() => void submit()} title={superresolveResolutionError || (!generationAllowed ? generationDisabledReason || '当前账号不可生成' : imageEditModelUnavailable ? '当前模型不支持蒙版重绘' : currentModel?.raw?.available === false ? currentModel.raw.unavailableReason || '服务未配置' : type === 'audio' && audioMode === 'tts' && !audioVoice ? '请先在资产库创建并选择音色' : '生成')}>{submitting ? <LoaderCircle className="animate-spin" aria-label="提交中" /> : <span>生成</span>}</button>
        </div>
      </div>

      {moreOpen && (type === 'image' || type === 'video') ? (
        <ViewportPopover anchorRef={parameterTriggerRef} onClose={() => setMoreOpen(false)} preferredSide="above" width={420} maxHeight={420} lockAnchorWhileOpen role="dialog" aria-label="生成参数设置" className="nori-canvas-generator-more nori-canvas-parameter-popover canvas-editor-generation-popover">
          <div className="nori-canvas-generator-parameter-grid">
            <div className="nori-canvas-parameter-field is-full">
              <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-aspect-label">画面比例{isOmniVideoEditMode ? <small style={{ marginLeft: 6, opacity: 0.75 }}>（编辑模式跟随参考视频）</small> : null}</span>
              <div className="nori-canvas-parameter-aspects" role="group" aria-labelledby="nori-canvas-parameter-aspect-label" style={isOmniVideoEditMode ? { opacity: 0.55 } : undefined}>
                {(isPanorama ? [CANVAS_PANORAMA_ASPECT_RATIO] : type === 'image' ? CANVAS_IMAGE_ASPECT_RATIOS : videoAspectRatios).map((value) => {
                  const thumbnail = aspectRatioThumbnail(value)
                  const locked = isPanorama || (type === 'video' && videoAspectRatios.length === 1)
                  return (
                    <button type="button" key={value} className={`nori-canvas-parameter-aspect${aspectRatio === value ? ' is-active' : ''}`} aria-pressed={aspectRatio === value} disabled={locked && aspectRatio !== value} onClick={() => setAspectRatio(changeGenerationSetting(value))}>
                      <span className="nori-canvas-parameter-aspect-frame" aria-hidden="true"><i style={{ width: thumbnail.width, height: thumbnail.height }} /></span>
                      <small>{value === 'adaptive' ? '自适应' : value}</small>
                    </button>
                  )
                })}
              </div>
            </div>
            {!usesProviderDefaultResolution || superresolveTarget ? <div className={`nori-canvas-parameter-field${type === 'image' ? '' : ' is-full'}`}>
              <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-resolution-label">{type === 'image' ? '图片分辨率' : superresolveTarget ? '输出分辨率' : '视频分辨率'}</span>
              <div className="nori-canvas-parameter-segments" role="group" aria-labelledby="nori-canvas-parameter-resolution-label">
                {(superresolveTarget ? CANVAS_VIDEO_SUPERRESOLVE_TARGETS : supportedResolutions).map((value) => (
                  <button type="button" key={value} className={(superresolveTarget || resolution) === value ? 'is-active' : ''} aria-pressed={(superresolveTarget || resolution) === value} onClick={() => {
                    if (superresolveTarget) setSuperresolveTarget(changeGenerationSetting(value as CanvasVideoSuperresolveTarget))
                    else setResolution(changeGenerationSetting(value))
                  }}>{type === 'video' ? resolutionLabel(value) : value}</button>
                ))}
              </div>
            </div> : null}
            {superresolveTarget ? <p className="text-[12px] leading-5 text-white/55">{superresolveResolutionError || <>模型按 {resolutionLabel(superresolveGenerationResolution!)} 生成并计费，完成后自动超分到 {resolutionLabel(superresolveTarget)}；本地超分不另收积分。</>}</p> : null}
            {type === 'image' ? (
              <div className="nori-canvas-parameter-field">
                <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-count-label">{storyboard ? '分镜数量' : '生成数量'}</span>
                <div className="nori-canvas-parameter-segments" role="group" aria-labelledby="nori-canvas-parameter-count-label">
                  {(storyboard ? STORYBOARD_COUNTS : [1, 2, 4]).map((value) => (
                    <button type="button" key={value} className={(storyboard ? normalizeStoryboardCount(count) : count) === value ? 'is-active' : ''} aria-pressed={(storyboard ? normalizeStoryboardCount(count) : count) === value} onClick={() => setCount(changeGenerationSetting(value))}>{value} {storyboard ? '镜' : '张'}</button>
                  ))}
                </div>
              </div>
            ) : null}
            {type === 'image' ? (
              <div className="nori-canvas-parameter-field is-full">
                <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-quality-label">图片质量</span>
                <div className="nori-canvas-parameter-segments" role="group" aria-labelledby="nori-canvas-parameter-quality-label">
                  {CANVAS_IMAGE_QUALITIES.map((value) => (
                    <button type="button" key={value} className={quality === value ? 'is-active' : ''} aria-pressed={quality === value} onClick={() => setQuality(changeGenerationSetting(value))}>{value === 'low' ? '低' : value === 'medium' ? '中' : '高'}</button>
                  ))}
                </div>
              </div>
            ) : null}
            {type === 'video' ? (
              <div className="nori-canvas-parameter-field is-full nori-canvas-duration-field" style={isOmniVideoEditMode ? { opacity: 0.55 } : undefined}>
                <div className="nori-canvas-duration-head">
                  <span className="nori-canvas-parameter-label" id="nori-canvas-duration-label">视频时长{isOmniVideoEditMode ? <small style={{ marginLeft: 6, opacity: 0.75 }}>（编辑模式跟随参考视频 4–30s）</small> : null}</span>
                  <span className="nori-canvas-duration-value"><input ref={durationValueRef} type="number" aria-label="视频时长" min={durationMinimum} max={durationMaximum} step={1} defaultValue={duration} onChange={(event) => settleDurationNumber(event.target.value)} onBlur={(event) => settleDurationNumber(event.target.value)} onKeyDown={handleDurationNumberKeyDown} /><small>s</small></span>
                </div>
                <div className="nori-canvas-duration-slider" style={{ '--nori-duration-progress': `${durationSliderPercent}%` } as CSSProperties}>
                  <input
                    ref={durationRangeRef}
                    type="range"
                    className="nori-canvas-duration-range"
                    aria-label="视频时长滑杆"
                    min={durationMinimum}
                    max={durationMaximum}
                    step={1}
                    defaultValue={duration}
                    onChange={(event) => applyDurationSliderChange(event.target.value)}
                    onKeyDown={stepDurationSliderByKey}
                    onPointerDown={() => { durationDraggingRef.current = true }}
                    onPointerUp={settleDurationSlider}
                    onPointerCancel={settleDurationSlider}
                    onBlur={settleDurationSlider}
                  />
                  <div className="nori-canvas-duration-ticks">
                    {durationSliderOptions.map((value) => (
                      <button type="button" key={value} ref={(element) => { if (element) durationTickRefs.current.set(value, element); else durationTickRefs.current.delete(value) }} tabIndex={-1} aria-label={`${value} 秒`} className={`nori-canvas-duration-tick${duration === value ? ' is-active' : ''}${videoDurationOptions.includes(value) ? '' : ' is-muted'}${durationTickLabels.has(value) ? '' : ' is-unlabeled'}`} style={{ left: `${durationMaximum > durationMinimum ? ((value - durationMinimum) / (durationMaximum - durationMinimum)) * 100 : 0}%` }} onClick={() => settleDurationNumber(String(value))}>{durationTickLabels.has(value) ? value : ''}</button>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
            {type === 'video' && fpsOptions.length > 0 ? (
              <div className="nori-canvas-parameter-field is-full">
                <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-fps-label">视频帧率</span>
                <div className="nori-canvas-parameter-segments" role="group" aria-labelledby="nori-canvas-parameter-fps-label">
                  {fpsOptions.map((value) => (
                    <button type="button" key={value} className={(fps || fpsOptions[0]) === value ? 'is-active' : ''} aria-pressed={(fps || fpsOptions[0]) === value} onClick={() => setFps(changeGenerationSetting(value))}>{value} FPS</button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <p>{type === 'video' && inputMode === 'firstlastframe' ? '首尾帧模式固定接收按顺序选择的两张图片。' : type === 'video' && inputMode === 'image' ? '图生视频至少需要一张参考图片，不接收视频或音频参考。' : `当前模型允许图片 ${effectiveInputSchema?.image.min || 0}–${effectiveInputSchema?.image.max || 0}、视频 ${effectiveInputSchema?.video.min || 0}–${effectiveInputSchema?.video.max || 0}、音频 ${effectiveInputSchema?.audio.min || 0}–${effectiveInputSchema?.audio.max || 0}${effectiveInputSchema?.audio.maxTotalDurationSeconds ? `（总计不超过 ${effectiveInputSchema.audio.maxTotalDurationSeconds}s）` : ''}。`}</p>
        </ViewportPopover>
      ) : null}
      </div>
      <div className="canvas-editor-resize-corner nodrag nopan" role="group" aria-label="调整提示词框大小" tabIndex={0} onPointerDown={startPanelResize} onKeyDown={resizePanelByKeyboard} title="拖动或使用方向键调整宽高" />
    </aside>
  )
  if (!viewportLayerTarget) return editor
  if (fullscreen || compactEditor) return createPortal(editor, viewportLayerTarget)
  return (
    <ViewportPortal>
      <div ref={anchorRef} className="nori-canvas-generator-anchor nodrag nowheel nopan">
        {editor}
      </div>
    </ViewportPortal>
  )
})
