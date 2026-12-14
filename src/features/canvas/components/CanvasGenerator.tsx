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
  type ReactNode,
  type RefObject,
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
  canvasImageAspectRatioOptions,
  canvasVideoAspectRatioOptions,
  isBopbopSeedanceVideoModelKey,
  videoSoundPolicy,
  resolveVideoModelSurfaceFlags,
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
  '3:2': { width: 24, height: 16 },
  '2:3': { width: 16, height: 24 },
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

import { carries, resolveShot, toggleShot, type ShotVoices } from '../shot-voices'
import { Volume2 as VoiceOn, VolumeX as VoiceOff } from '@/components/ui/icons'
import { videoTextPlan } from '../video-text'
import './video-text.css'
export type CanvasGenerateRequest = CoreCanvasGenerateRequest & {
  providerControlsSound?: boolean
  videoDraft?: string
  omniReferenceTaskType?: CanvasOmniReferenceTaskType
  supportsOmniReferenceTaskMode?: boolean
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
import { scanPromptMentions, describeUnknownPromptMentions, unknownPromptMentionMessage } from '@/lib/prompt-mentions'
import { resolveVideoReferenceSyntax } from '@/lib/novel-promotion/seedance-prompt-assets'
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
  providerControlsSound=false,
) {
  const next:Record<string,string|number|boolean> = { ...(current || {}),providerControlsSound }
  if (fps !== null) next.fps = fps
  else delete next.fps
  if (superresolveTarget) next.superresolveTarget = superresolveTarget
  else delete next.superresolveTarget
  return next
}

function canvasNodeAsMatchMaterial(node: CanvasFlowNode, projectId: string): FrameosMaterialItem | null {
  const materialId = typeof node.data.materialId === 'string' ? node.data.materialId.trim() : ''
  const type = node.data.mediaType || node.type
  if (!materialId || !['image', 'video', 'audio'].includes(type)) return null
  const url = node.data.contentUrl || node.data.imageUrl || node.data.videoUrl || node.data.audioUrl || null
  if (!url) return null
  return {
    id: materialId,
    projectId,
    projectName: '',
    ownerName: null,
    title: node.data.title || null,
    type: type as FrameosMaterialItem['type'],
    source: 'production',
    status: 'ready',
    isFavorited: false,
    resultUrl: url,
    storageKey: url,
    url,
    metadata: node.data.sourceMetadata || null,
    createdAt: '',
    updatedAt: '',
  }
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
        title={voiceDetached ? '音色已拆卸：生成时不带入这张角色图的音频。点击恢复携带' : '携带音色：生成时会带入这张角色图的音频。点击切换，仅影响当前视频分镜'}
        onClick={onToggleVoice}
      >{voiceDetached ? '仅形象' : '音色'}</button> : null}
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
          className="nori-canvas-reference-preview fos-viewport-theme" aria-label={`预览 ${title}`} role="region"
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

function CanvasGeneratorViewportAnchor({
  node,
  panelRef,
  children,
}: {
  node: Pick<CanvasFlowNode, 'id'>
  panelRef: RefObject<HTMLElement | null>
  children: ReactNode
}) {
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
    lastGeometryRef.current = null
    lastInverseZoomRef.current = null
    const panelElement = panelRef.current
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
    let shiftX = 0
    let lastAvailableHeight: number | null = null
    let lastTransformX: number | null = null
    let lastTransformY: number | null = null
    const workspace = panelElement?.closest('.nori-canvas-workspace')
    const surface = anchorRef.current?.closest('.react-flow') || workspace
    const shelf = workspace?.querySelector('.lm-shelf')
    const footer = workspace?.querySelector('.canvas-workspace-footer-buttons')
    let lift = 0
    const measurePanel = () => {
      const panel = panelRef.current
      const anchor = anchorRef.current
      if (!panel || !anchor) return
      const bounds = panel.getBoundingClientRect()
      const scale = bounds.width / Math.max(panel.offsetWidth, 1)
      if (scale <= 0) return
      // Use the unshifted anchor to avoid accumulating offsets when panning back.
      const center = anchor.getBoundingClientRect().left
      const area = surface?.getBoundingClientRect()
      const left = Math.max(0, area?.left ?? 0)
      const right = Math.min(window.innerWidth, area?.right ?? window.innerWidth)
      const gap = Math.max(0, Math.min(14, (right - left - bounds.width) / 2))
      const maxLeft = right - gap - bounds.width
      const top = bounds.top + lift * scale
      const side = shelf?.getBoundingClientRect()
      const minLeft = side && side.width > 0 && side.bottom > top && side.top < bounds.bottom && side.right + 12 <= maxLeft
        ? Math.max(left + gap, side.right + 12) : left + gap
      const naturalLeft = center - bounds.width / 2
      const nodeHalfWidth = (lastGeometryRef.current?.width ?? 0) * scale / (lastInverseZoomRef.current || 1) / 2
      const visible = center + nodeHalfWidth > left && center - nodeHalfWidth < right
      const fittedLeft = visible ? Math.max(minLeft, Math.min(naturalLeft, maxLeft)) : naturalLeft
      // CSS cancels the flow zoom before applying the shift, leaving the interface scale.
      const nextShift = (fittedLeft - naturalLeft) / scale
      if (Math.abs(nextShift - shiftX) > 0.05 || (nextShift === 0 && shiftX !== 0)) {
        shiftX = nextShift
        panel.style.setProperty('--canvas-editor-shift-x', `${shiftX}px`)
      }
      // Account for footer controls at the adjusted position.
      let bottomLimit = window.innerHeight - 14
      if (footer) {
        for (const control of footer.children) {
          const bar = control.getBoundingClientRect()
          if (bar.width > 0 && bar.right > fittedLeft && bar.left < fittedLeft + bounds.width) {
            bottomLimit = Math.min(bottomLimit, bar.top - 8)
          }
        }
      }
      const nextLift = top < window.innerHeight && top >= 0
        ? Math.max(0, 160 - (bottomLimit - top) / scale) : 0
      if (Math.abs(nextLift - lift) > 0.5) {
        lift = nextLift
        panel.style.setProperty('--canvas-editor-lift', `${lift}px`)
      }
      const available = (bottomLimit - top) / scale + lift
      const minHeight = Math.min(160, Math.max(96, available))
      const nextHeight = Math.round(Math.max(minHeight, available))
      if (lastAvailableHeight !== null && Math.abs(nextHeight - lastAvailableHeight) < 4) return
      lastAvailableHeight = nextHeight
      panel.style.setProperty('--canvas-editor-available-height', `${nextHeight}px`)
    }
    const fitEditor = (immediate = false) => {
      if (immediate) measurePanel()
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          measurePanel()
        })
      }
    }
    const update = (state: ReturnType<typeof flowStore.getState>) => {
      const { changed, dragging } = apply(state)
      const [tx, ty] = state.transform
      const panned = lastTransformX !== tx || lastTransformY !== ty
      lastTransformX = tx
      lastTransformY = ty
      if (changed || panned) fitEditor(changed && !dragging)
    }
    apply(flowStore.getState())
    fitEditor(true)
    const unsubscribe = flowStore.subscribe(update)
    const onResize = () => fitEditor()
    const resize = new ResizeObserver(onResize)
    const controls = new MutationObserver(onResize)
    if (footer) {
      resize.observe(footer)
      controls.observe(footer, { childList: true })
    }
    if (panelElement) resize.observe(panelElement)
    if (surface && surface !== workspace) resize.observe(surface)
    if (shelf) resize.observe(shelf)
    if (workspace) resize.observe(workspace)
    window.addEventListener('resize', onResize)
    return () => {
      controls.disconnect()
      resize.disconnect()
      unsubscribe()
      cancelAnimationFrame(frame)
      panelElement?.style.removeProperty('--canvas-editor-shift-x')
      window.removeEventListener('resize', onResize)
      panelElement?.style.removeProperty('--canvas-editor-lift')
      panelElement?.style.removeProperty('--canvas-editor-available-height')
    }
  }, [flowStore, node.id, panelRef])
  return (
    <div ref={anchorRef} className="nori-canvas-generator-anchor nodrag nowheel nopan">
      {children}
    </div>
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
  assetRevision = 0,
  onCompareModels, quickAsset, consumeQuickAsset,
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
  onToggleVideoPrefix,
  videoPrefixNodeId,
  videoPrefixSourceTitle,
  videoPrefixPrompt,
  onVideoPrefixPromptChange,
}: {
  projectId: string
  assetRevision?: number
  canvasId: string
  node: CanvasFlowNode
  incomingNodes: CanvasFlowNode[]
  secondaryNodeIds?: ReadonlySet<string>
  referenceNodes: CanvasFlowNode[]
  onDraftChange: (patch: Record<string, unknown>) => void
  onGenerate: (request: CanvasGenerateRequest) => Promise<void>
  onCompareModels?: (request: CanvasGenerateRequest, models: ModelOption[]) => void
  quickAsset?: CanvasMentionAsset | null
  consumeQuickAsset?: () => void
  onOpenHistory?: () => void
  onReplace: () => void
  onClose: () => void
  onFocus: () => void
  onAddReferences?: (request: { type: 'all' | 'image' | 'video' | 'audio'; maxSelected: number }) => void
  onRemoveReference?: (sourceNodeId: string) => void
  onToggleReferenceVoice?: (state: ShotVoices) => void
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
  onToggleVideoPrefix?: (id: string, enabled: boolean) => void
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
    const query = new URLSearchParams({ projectId, forCanvas: canvasId, limit: '500' })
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
  }, [node.id, projectId, canvasId, assetRevision, mentionSignature])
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
  const selectedVideoModel = type === 'video' ? config?.videoModels?.find((model) => model.modelKey === modelKey) : undefined
  const soundPolicy = type === 'video' ? selectedVideoModel?.soundPolicy ?? videoSoundPolicy(selectedVideoModel?.runtimeModelKey || modelKey) : null
  const providerControlsSound = !!soundPolicy
  const effectiveGenerateAudio = type === 'video'
    ? (selectedVideoModel ? (selectedVideoModel.supportGenerateAudio === true ? generateAudio : false) : generateAudio)
    : generateAudio
  const isWan3VideoModel = type === 'video' && resolveVideoReferenceSyntax(
    selectedVideoModel?.runtimeModelKey || selectedVideoModel?.modelKey || modelKey,
    selectedVideoModel?.referenceSyntax,
  ) === 'wan'
  const bindsMentionReferences = shouldBindCanvasMentionReference(type)
  const mentionBinding = useMemo(() => ({
    nodeIds: new Set(referenceNodeIds),
    materialIds: new Set(referenceNodeIds.flatMap((id) => {
      const materialId = referenceNodes.find((item) => item.id === id)?.data.materialId
      return typeof materialId === 'string' && materialId.trim() ? [materialId.trim()] : []
    })),
  }), [referenceNodeIds, referenceNodes])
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
    return { boundNames, flagUnknown: !isWan3VideoModel && libraryReady }
  }, [bindsMentionReferences, isWan3VideoModel, libraryReady, mentionBinding, promptMentionPlan])
  const hasUnresolvedPromptMentions = promptMentionPlan.unknown.length > 0
  useEffect(() => {
    if (bindsMentionReferences && !isWan3VideoModel && hasUnresolvedPromptMentions && !libraryReady) loadMentionLibrary()
    // loadMentionLibrary is cached per node; only a change in resolution state matters.
  }, [bindsMentionReferences, hasUnresolvedPromptMentions, isWan3VideoModel, libraryReady])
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
  const prevModelAudioRef = useRef<{ modelKey: string; supportsAudio: boolean } | null>(null)
  const userExplicitlyMutedModelKeyRef = useRef<string | null>(null)
  const panelResizeCleanupRef = useRef<(() => void) | null>(null)
  const closeEditorRef = useRef<() => void>(() => undefined)

  useEffect(() => { onDraftChangeRef.current = onDraftChange }, [onDraftChange])

  const usesProviderDefaultResolution = usesCanvasProviderDefaultResolution(type, selectedVideoModel)
  const selectedResolution = canvasProviderResolution(type, resolution, selectedVideoModel)
  const quotable = (type === 'image' || type === 'video' || type === 'audio') && Boolean(modelKey)
  const quoteKey = useMemo(() => buildQuoteParams({
    type, modelKey, count, storyboard, resolution: type === 'video' ? selectedResolution : resolution,
    quality, duration, inputMode, providerControlsSound, generateAudio: effectiveGenerateAudio, superresolveTarget: superresolveTarget ?? undefined,
    referenceNodeIds, audioMode, prompt,
  }, referenceNodes).toString(), [providerControlsSound, audioMode, count, duration, effectiveGenerateAudio, inputMode, modelKey, prompt, quality, referenceNodeIds, referenceNodes, resolution, selectedResolution, storyboard, superresolveTarget, type])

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
      if (event.key !== 'Escape' || event.defaultPrevented || editorDialogRef.current?.open || document.querySelector('.fos-dialog[aria-label^="设置角色音色"]')) return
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
    prevModelAudioRef.current = null
    userExplicitlyMutedModelKeyRef.current = null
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
  const currentModelRaw = currentModel?.raw as (ModelOption & {
    omniReferenceTaskModes?: readonly string[]
    supportsFirstFrame?: boolean
    usesReferenceAudio?: boolean
  }) | undefined
  const effectiveRawModelKey = currentModelRaw?.runtimeModelKey || modelKey
  const videoSurfaceFlags = resolveVideoModelSurfaceFlags(effectiveRawModelKey)
  const supportsFirstFrame = typeof currentModelRaw?.supportsFirstFrame === 'boolean'
    ? currentModelRaw.supportsFirstFrame
    : videoSurfaceFlags.supportsFirstFrame
  const supportsOmniVideoTaskMode = typeof currentModelRaw?.supportsOmniReferenceTaskMode === 'boolean'
    ? currentModelRaw.supportsOmniReferenceTaskMode
    : videoSurfaceFlags.supportsOmniReferenceTaskMode
  const supportedOmniTaskModes = Array.isArray(currentModelRaw?.omniReferenceTaskModes)
    ? currentModelRaw.omniReferenceTaskModes
    : videoSurfaceFlags.omniReferenceTaskModes
  const allowedOmniTaskModes = useMemo(
    () => OMNI_REFERENCE_TASK_MODES.filter((mode) => supportedOmniTaskModes.includes(mode.value)),
    [supportedOmniTaskModes],
  )
  const supportsAudioOnlyReference = typeof currentModelRaw?.supportsAudioOnlyReference === 'boolean'
    ? currentModelRaw.supportsAudioOnlyReference
    : videoSurfaceFlags.supportsAudioOnlyReference
  const supportsAdaptiveAspectRatio = typeof currentModelRaw?.supportsAdaptiveAspectRatio === 'boolean'
    ? currentModelRaw.supportsAdaptiveAspectRatio
    : videoSurfaceFlags.supportsAdaptiveAspectRatio
  const imageAspectRatios = useMemo(
    () => canvasImageAspectRatioOptions(
      effectiveRawModelKey,
      modelOptions(currentModel?.raw || undefined, 'aspectRatio'),
    ),
    [currentModel?.raw, effectiveRawModelKey],
  )
  const videoAspectRatios = useMemo(
    () => canvasVideoAspectRatioOptions(effectiveRawModelKey, inputMode, supportsAdaptiveAspectRatio),
    [effectiveRawModelKey, inputMode, supportsAdaptiveAspectRatio],
  )

  useEffect(() => {
    if (type !== 'video' || loadingConfig || !currentModel) return
    const supportsAudio = currentModel.raw?.supportGenerateAudio === true
    const prev = prevModelAudioRef.current
    const savedRawModelKey = (node.data.generation?.modelKey || '').trim()
    const resolvedSavedModelKey = savedRawModelKey ? (config?.modelAliases?.[savedRawModelKey] || savedRawModelKey) : ''

    if (
      prev === null
      && resolvedSavedModelKey
      && resolvedSavedModelKey !== currentModel.key
      && availableModels.some((model) => model.key === resolvedSavedModelKey)
    ) {
      // Wait for the node hydration effect's setModelKey to settle before recording prevModelAudioRef.
      return
    }

    prevModelAudioRef.current = { modelKey: currentModel.key, supportsAudio }

    if (!supportsAudio) {
      // Keep the user's audio preference intact across non-audio models; checkbox, quote,
      // draftPatch, and submit all derive effectiveGenerateAudio = false cleanly.
      return
    }

    const switchedFromNonAudio = prev !== null && !prev.supportsAudio
    const switchedModel = prev !== null && prev.modelKey !== currentModel.key
    const loadedDifferentModelThanSaved = prev === null && resolvedSavedModelKey !== currentModel.key

    if (switchedFromNonAudio || switchedModel) {
      if (switchedFromNonAudio || userExplicitlyMutedModelKeyRef.current !== currentModel.key) {
        userExplicitlyMutedModelKeyRef.current = null
        setGenerateAudio(true)
      }
      return
    }

    if (loadedDifferentModelThanSaved || node.data.generation?.generateAudio === undefined) {
      userExplicitlyMutedModelKeyRef.current = null
      setGenerateAudio(true)
      return
    }

    if (prev === null && node.data.generation?.generateAudio === false && resolvedSavedModelKey === currentModel.key) {
      userExplicitlyMutedModelKeyRef.current = currentModel.key
    }
  }, [availableModels, config?.modelAliases, currentModel, loadingConfig, node.data.generation?.generateAudio, node.data.generation?.modelKey, node.id, type])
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
  const supportsImageToVideo = supportsFirstFrame && maximumVideoReferenceImages > 0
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
    && supportsOmniVideoTaskMode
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
  const canSendVoice = inputMode==='text' && (effectiveInputSchema?.audio.max || 0)>0 && (providerControlsSound || effectiveGenerateAudio)
  const activeMedia = useMemo(()=>{
    const byId = new Map(referenceNodes.map(n=>[n.id,n]))
    return referenceNodeIds.flatMap(id=>byId.get(id) || [])
  },[referenceNodes,referenceNodeIds])
  const characters = type==='video' ? activeMedia.filter(n=>mediaTypeForReference(n)==='image' && frameosAssetCategoryFromMetadata(n.data.sourceMetadata)==='character') : []
  const voiceSource = (n: CanvasFlowNode)=>({id:n.data.materialId || n.id,voice:characterVoiceMaterialId(n.data.sourceMetadata),legacyMuted:n.data.voiceDetached})
  const sources = characters.map(voiceSource)
  const voicePlan = resolveShot(node.data.shotVoices,sources,activeMedia.filter(n=>mediaTypeForReference(n)==='audio').map(n=>n.data.materialId || n.id),canSendVoice)
  const voiceFields = providerControlsSound
    ? {references:voicePlan.audio.map(id=>({type:'audio',role:'reference',source:`素材 ${id}`}))}
    : effectiveRawModelKey.startsWith('bytestream::doubao-seedance')
      ? {generate_audio:effectiveGenerateAudio,content:voicePlan.audio.map(id=>({type:'audio_url',role:'reference_audio',audio_url:{url:`素材 ${id}`}}))}
      : {generateAudio:effectiveGenerateAudio,referenceAudios:voicePlan.audio}
  const toggleVoice = (n:CanvasFlowNode)=>onToggleReferenceVoice?.(toggleShot(node.data.shotVoices,sources,voiceSource(n).id,!carries(node.data.shotVoices,voiceSource(n))))
  const voicePanel = characters.length ? <div className="lm-shot-voices nodrag nowheel">
    <div><strong>本镜音色 · {voicePlan.voices.length} 条</strong>
      {canSendVoice && <>{[true,false].map(enabled=><button key={String(enabled)} type="button" onClick={()=>onToggleReferenceVoice?.(toggleShot(node.data.shotVoices,sources,undefined,enabled))}>{enabled?'全部开启':'全部关闭'}</button>)}</>}
    </div>
    {!canSendVoice && <small>{inputMode!=='text'?'当前模式仅发送图片':!effectiveInputSchema?.audio.max?'当前模型不支持音频参考':'生成声音已关闭'}</small>}
    {characters.map(n=>{const c=voiceSource(n),enabled=canSendVoice && carries(node.data.shotVoices,c)
      return <div key={n.id}><span>{n.data.title || '角色'}</span>{c.voice || ['character','global-character'].includes(String(n.data.sourceMetadata?.originType)) ? <button type="button" disabled={!canSendVoice} aria-pressed={enabled} onClick={()=>toggleVoice(n)}>{enabled?<VoiceOn/>:<VoiceOff/>}{enabled?c.voice?'携带音色':'继承角色音色':'仅用形象'}</button>:<small>请在快捷引用中绑定音色</small>}</div>})}
    {providerControlsSound && <small>{soundPolicy === 'default-on' ? '声音默认开启。选择“仅用形象”会移除角色音色，仍可生成环境音。' : '模型自行决定输出声音，关闭音色只移除参考音频。'}</small>}
    {voicePlan.audio.length>(effectiveInputSchema?.audio.max ?? 0) && <small role="alert">超出音频参考上限，请减少音色或音频引用</small>}
  </div>:null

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
    if (type === 'image' && !isPanorama) {
      setAspectRatio((current) => imageAspectRatios.includes(current as (typeof imageAspectRatios)[number])
        ? current
        : imageAspectRatios.includes('16:9')
          ? '16:9'
          : imageAspectRatios[0] || '16:9')
    }
    if (type === 'video') {
      setAspectRatio((current) => videoAspectRatios.includes(current as (typeof videoAspectRatios)[number])
        ? current
        : videoAspectRatios[0] || '16:9')
      if (omniReferenceTaskType !== 'auto' && !supportedOmniTaskModes.includes(omniReferenceTaskType)) {
        setOmniReferenceTaskType('auto')
      }
    }
  }, [config?.defaults.resolution, currentModel, fpsOptions, imageAspectRatios, inputMode, isPanorama, omniReferenceTaskType, supportedOmniTaskModes, supportedResolutions, supportsImageToVideo, type, videoAspectRatios, videoDurationOptions])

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
      generateAudio: effectiveGenerateAudio,
      ...(type === 'video' ? { omniReferenceTaskType: omniReferenceTaskType === 'auto' ? undefined : omniReferenceTaskType } : {}),
      count: storyboard ? normalizeStoryboardCount(count) : count,
      parameters: type === 'audio'
        ? { mode: audioMode, voice: audioVoice, genre: '', sfxKind: '' }
        : type === 'model3d'
          ? { topology: model3dTopology, generateTexture: model3dGenerateTexture, pose: model3dPose }
          : type === 'video'
            ? videoGenerationParameters(node.data.generation?.parameters, fps, superresolveTarget,providerControlsSound)
            : undefined,
    },
  }), [providerControlsSound, aspectRatio, audioMode, audioVoice, count, currentModel?.label, currentModel?.raw?.inputSchema, duration, effectiveGenerateAudio, fps, inputMode, mentionSelections, model3dGenerateTexture, model3dPose, model3dTopology, modelKey, node.data.generation?.parameters, node.data.processType, omniReferenceTaskType, pausedReferenceIds, prompt, quality, referenceNodeIds, selectedResolution, selectedReferenceSummaries, settingsEditedAt, storyboard, superresolveTarget, type])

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
    const bopbopVideoErrors: string[] = []
    if (type === 'video' && strict && isBopbopSeedanceVideoModelKey(effectiveRawModelKey)) {
      const imageCount = summaries.filter((item) => item.type === 'image').length
      const videoCount = summaries.filter((item) => item.type === 'video').length
      const audioCount = summaries.filter((item) => item.type === 'audio').length
      const lowerRes = selectedResolution.trim().toLowerCase()
      if (effectiveOmniReferenceTaskType === 'edit' && inputMode === 'text') {
        if (videoCount !== 1 || imageCount > 0 || audioCount > 0) {
          bopbopVideoErrors.push('当前模型编辑模式仅支持 1 个参考视频，不支持图片或音频参考。')
        }
        if (lowerRes === '1080p' || lowerRes === '4k') {
          bopbopVideoErrors.push('当前模型编辑模式仅支持 480p 或 720p 分辨率。')
        }
      } else if (videoCount > 0 && (lowerRes === '1080p' || lowerRes === '4k')) {
        bopbopVideoErrors.push(`当前模型在 ${selectedResolution} 分辨率下不支持参考视频，请切换为 480p 或 720p。`)
      }
    }
    return [
      ...validateCanvasReferenceMedia(effectiveInputSchema, summaries, {
        enforceMinimums: strict,
        requireKnownAudioDuration: false,
      }),
      ...(type === 'video' && strict ? validateVideoReferenceMediaCombination(summaries, {
        allowAudioOnly: supportsAudioOnlyReference,
      }) : []),
      ...bopbopVideoErrors,
    ]
  }

  // One-click matching selects assets already present on this canvas by their
  // official names and aliases. It never queries the project asset library or
  // creates a new canvas node.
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
      const canvasMaterials = referenceNodes.flatMap((canvasNode) => {
        if (canvasNode.id === node.id) return []
        const material = canvasNodeAsMatchMaterial(canvasNode, projectId)
        return material ? [material] : []
      })
      const hits = matchCanvasPromptAssets(text, canvasMaterials, mentionAllowedTypes)
      if (hits.length === 0) {
        setAutoMatchNotice('当前画布中没有匹配到可用资产（正式名或别名）。')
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
        ? `已匹配 ${result.matched} 个画布资产，新连线 ${result.added} 条${result.restored ? `，恢复引用 ${result.restored} 个` : ''}${detail}`
        : skipped
          ? `已有 ${result.matched} 个匹配画布资产在引用中${detail}`
          : `匹配到 ${result.matched} 个画布资产，均已在引用中${detail}`)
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
        const existingNode = referenceNodes.find((item) => (
          item.id !== node.id
          && item.data.materialId === material.id
          && (
            referenceNodeIds.includes(item.id)
            || pausedReferenceIds.includes(item.id)
            || incomingNodes.some((wired) => wired.id === item.id)
          )
        )) || referenceNodes.find((item) => item.id !== node.id && item.data.materialId === material.id)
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
      const selectedNodeId = onSelectLibraryMaterial(material)
      if (!selectedNodeId) {
        setError('素材未能引用到当前生成节点，请检查素材类型和模型引用上限。')
        return false
      }
      nodeId = selectedNodeId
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
    if (!nodeId) {
      setError('素材未能引用到当前生成节点，请检查素材类型和模型引用上限。')
      return false
    }
    const nextReferenceNodeIds = mergeCanvasReferenceNodeIds(referenceNodeIds, nodeId)
    const errors = referenceErrors(nextReferenceNodeIds, false, createdSummaries)
    if (errors.length > 0) { setError(errors[0]); return false }
    if (pausedReferenceIds.includes(nodeId)) {
      setPausedReferenceIds((current) => current.filter((id) => id !== nodeId))
    }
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
  const deleteReference = (reference: CanvasFlowNode) => {
    const id = reference.id
    draftUserEditRef.current = true
    setReferenceNodeIds(current => current.filter(item => item !== id))
    setPausedReferenceIds(current => current.filter(item => item !== id))
    // Keep the user's words, but unlink resolved @ tokens so submit cannot re-add the asset.
    const plan = planCanvasPromptMentions([prompt], mentionAssets, mentionBinding, mentionSelections)
    let unlinked = prompt
    for (const match of scanPromptMentions(prompt, plan.targets.keys()).reverse()) {
      const asset = match.name && plan.targets.get(match.name.toLocaleLowerCase())
      if (asset && (asset.id === id || (asset.section === 'library' && asset.materialId && asset.materialId === reference.data.materialId))) {
        unlinked = unlinked.slice(0,match.start) + unlinked.slice(match.start + 1)
      }
    }
    if (unlinked !== prompt) setPrompt(unlinked)
    setMentionSelections(current => current.filter(item => item.nodeId !== id))
    setEditorChecked(current => current.filter(item => item !== id))
    onRemoveReference?.(id)
    setEditorNotice(`已移除「${reference.data.title || '素材'}」的引用，源节点保留`)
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
    let accepted = false
    setReferenceNodeIds(changeDraftField((current) => {
      const next = [...current]
      for (const id of ids) if (!next.includes(id)) next.push(id)
      if (next.length === current.length) return current
      const errors = injectionRef.current.validate(next, false)
      if (errors.length > 0) { setError(errors[0]); return current }
      setError(null)
      accepted = true
      return next
    }))
    if (accepted) {
      const injected = new Set(ids)
      setPausedReferenceIds((current) => (
        current.some((id) => injected.has(id)) ? current.filter((id) => !injected.has(id)) : current
      ))
    }
    // 只有新的注入批次才需要合并，签名保证同一批不会重复触发。
  }, [injectedSignature])

  /**
   * Every @mention must resolve to a reference that is actually submitted;
   * otherwise the model reads a bare name and substitutes whoever is in the
   * reference images. Mentioned but unbound assets are bound here, and the
   * mention names travel with each node so the server can compile 图片N.
   */
  const bindPromptMentions = async (texts: string[]): Promise<
    | { ok: true; ids: string[]; created: CanvasReferenceMediaSummary[]; names: Record<string, string[]>; unpausedIds: string[] }
    | { ok: false; error: string }
  > => {
    if (isWan3VideoModel) {
      return { ok: true, ids: referenceNodeIds, created: [], names: {}, unpausedIds: [] }
    }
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

    const referencedNodeFor = (materialId: string) => {
      const normalized = materialId.trim()
      if (!normalized) return undefined
      const match = (id: string) => referenceNodes.find((item) => item.id === id)?.data.materialId?.trim() === normalized
      return referenceNodeIds.find(match) ?? pausedReferenceIds.find(match)
    }
    let ids = referenceNodeIds
    const pending: Array<{ placeholder: string; material: FrameosMaterialItem }> = []
    const created: CanvasReferenceMediaSummary[] = []
    const names = new Map<string, string[]>()
    const paused = new Set(pausedReferenceIds.filter((id) => !referenceNodeIds.includes(id)))
    const unpausedIds: string[] = []
    const unpausedNames: string[] = []
    for (const { asset, names: mentionNames } of plan.mentioned) {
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
      if (paused.has(nodeId)) {
        if (!unpausedIds.includes(nodeId)) unpausedIds.push(nodeId)
        const displayName = mentionNames[0] || asset.name
        if (displayName && !unpausedNames.includes(displayName)) unpausedNames.push(displayName)
      }
      ids = mergeCanvasReferenceNodeIds(ids, nodeId)
      names.set(nodeId, [...new Set([...(names.get(nodeId) || []), ...mentionNames])])
    }
    const limitErrors = referenceErrors(ids, false, created)
    if (limitErrors.length > 0) {
      if (unpausedNames.length > 0) {
        return {
          ok: false,
          error: `${limitErrors[0]}（提示词中的 @${unpausedNames.slice(0, 3).join('、@')} 当前处于「已暂停」，请先在「管理引用」暂停其他未用素材或删去多余 @ 引用）`,
        }
      }
      return { ok: false, error: limitErrors[0] }
    }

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
    return { ok: true, ids, created, names: Object.fromEntries(names), unpausedIds }
  }

  const lastQuick = useRef<CanvasMentionAsset | null>(null)
  useEffect(() => {
    if (!quickAsset || quickAsset === lastQuick.current || loadingConfig) return
    lastQuick.current = quickAsset
    consumeQuickAsset?.()
    selectMentionAsset(quickAsset, prompt)
  }, [quickAsset, loadingConfig])

  const videoText = useMemo(() => videoTextPlan(prompt, type === 'video' ? incomingNodes : [], videoPrefixPrompt, globalStylePrompt), [type, incomingNodes, prompt, videoPrefixPrompt, globalStylePrompt])
  const textReferences = videoText.text.length ? <div className="lm-video-texts nodrag nowheel" aria-label="文本引用">
    {videoText.text.map(source => {
      const value = source.data.text?.trim() || ''
      const prefix = source.id === videoPrefixNodeId
      const style = source.id === globalStyleNodeId
      const included = !!value && (videoText.body === value || videoText.body.split('\n\n').includes(value))
      const status = prefix ? '全画布前置' : style ? '全局风格' : !value ? '空文本' : !videoText.body ? '作为正文' : included ? '已在正文' : '仅参考'
      return <div key={source.id} className="lm-video-text-row">
        <Type/><span title={source.data.title || '文本节点'}>{source.data.title || '文本节点'}</span>
        <small>{status}</small><div title={value}>{value || '请先编辑文本节点'}</div>
        {value && videoText.body && !prefix && !style && !included ? <button type="button" onClick={()=>setPrompt(changeDraftValue(`${prompt.trim()}\n\n${value}`))}>插入正文</button> : null}
        {onToggleVideoPrefix && <button type="button" disabled={!prefix && !value} aria-pressed={prefix} title={prefix ? '取消当前画布所有视频的统一前置提示词' : '将此文本放在当前画布所有视频提示词最前面'} onClick={()=>onToggleVideoPrefix(source.id,!prefix)}>{prefix ? '取消前置' : '设为统一前置'}</button>}
      </div>
    })}
  </div> : null
  const submit = async (createComparison = false, multi = false) => {
    if (!generationAllowed) { setError(generationDisabledReason || '当前账号不可生成'); return }
    const upstreamText = incomingNodes
      .filter((item) => item.type === 'text' || item.type === 'note' || item.data.mediaType === 'text')
      .map((item) => item.data.text?.trim() || '')
      .filter(Boolean)
      .join('\n\n')
    const cleanPrompt = type === 'video' ? videoText.prompt : prompt.trim() || upstreamText
    if (!cleanPrompt) { setError('请输入提示词，或连接一个文本节点。'); return }
    if (!modelKey) { setError('暂无可用生成模型，请先在服务配置中接入。'); return }
    if (currentModel?.raw?.available === false) { setError(currentModel.raw.unavailableReason || '3D 模型服务尚未配置。'); return }
    if (superresolveResolutionError) { setError(superresolveResolutionError); return }
    if (imageEditModelUnavailable) { setError('当前图片模型不支持蒙版重绘，请在管理平台接入并选择支持 Inpaint 的模型。'); return }
    if (submitting) return
    if (type==='video' && activeMedia.some(n=>n.data.__canvasUnhydrated)) {setError('正在读取引用素材，请稍后再试');return}
    if(type==='video' && voicePlan.audio.length>(effectiveInputSchema?.audio.max ?? 0)){setError('超出当前模型音频参考上限');return}
    let submitReferenceNodeIds = referenceNodeIds
    let submitPausedReferenceIds = pausedReferenceIds
    let createdReferences: CanvasReferenceMediaSummary[] = []
    let referenceMentionNames: Record<string, string[]> | undefined
    if (bindsMentionReferences && !isWan3VideoModel) {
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
      if (binding.unpausedIds.length > 0) {
        const unpaused = new Set(binding.unpausedIds)
        submitPausedReferenceIds = pausedReferenceIds.filter((id) => !unpaused.has(id))
        setPausedReferenceIds(submitPausedReferenceIds)
      }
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
        generateAudio: effectiveGenerateAudio,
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
          prompt: type === 'video' ? prompt : cleanPrompt,
          generation: {
            ...draftPatch.generation,
            referenceNodeIds: submitReferenceNodeIds,
            referenceSummary: submitReferenceSummaries,
            pausedReferenceNodeIds: submitPausedReferenceIds,
          },
        })
      }
    })
    const submitHasReferenceVideo = submitReferenceSummaries.some((item) => item.type === 'video')
    const submitOmniReferenceTaskType = type === 'video'
      && inputMode === 'text'
      && submitHasReferenceVideo
      && supportsOmniVideoTaskMode
      && omniReferenceTaskType !== 'auto'
      ? omniReferenceTaskType
      : undefined
    try {
      const request: CanvasGenerateRequest = {
        createComparison,
        ...(type === 'video' ? {videoDraft: prompt,providerControlsSound} : {}),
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
          generateAudio: currentModel?.raw?.supportGenerateAudio === true ? generateAudio : false,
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
        ...(supportsOmniVideoTaskMode ? { supportsOmniReferenceTaskMode: true } : {}),
      }
      if (multi) {
        persistDraft()
        onCompareModels?.(request, availableModels.map(m => m.raw as ModelOption))
      } else await onGenerate(request)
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
    const picked = new Set(pickedIds)
    if (pausedReferenceIds.some((id) => picked.has(id))) {
      setPausedReferenceIds((current) => current.filter((id) => !picked.has(id)))
    }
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
      {textReferences}
      {type === 'image' || type === 'video' || type === 'audio' ? (
        <div className="nori-canvas-generator-refs">
          <span className="nori-canvas-generator-refs-label">引用素材</span>
          {type === 'image' && !isPanorama ? <button type="button" className="nori-canvas-generator-entry" title={storyboard ? '故事版模式下不可使用聚焦' : displayedReferenceNodes.length > 0 ? '框选画面局部作为聚焦参考' : '请先添加或连接一张图片'} disabled={storyboard || displayedReferenceNodes.length === 0} onClick={onFocus}><Focus /><span>聚焦</span></button> : null}
          {type === 'image' && !isPanorama ? <button type="button" className={`nori-canvas-generator-entry${storyboard ? ' is-active' : ''}`} onClick={toggleStoryboard}><LayoutGrid /><span>故事版</span></button> : null}
          {visibleReferenceThumbnails.map((incoming) => <ReferenceThumb key={incoming.id} node={type==='video'?{...incoming,data:{...incoming.data,voiceDetached:!canSendVoice || !carries(node.data.shotVoices,voiceSource(incoming))}}:incoming} pauseOnly={managesReferences} previewEnabled={referencePreviewEnabled} selected={referenceNodeIds.includes(incoming.id)} wired={wiredReferenceIds.has(incoming.id)} order={referenceOrderLabels.get(incoming.id) || null} onToggle={() => managesReferences ? applyEditorReferences([incoming.id], false) : toggleReferenceNode(incoming)} onRemove={() => removeReference(incoming)} onToggleVoice={type==='video' && canSendVoice && onToggleReferenceVoice ? () => toggleVoice(incoming) : undefined} />)}
          {managesReferences && activeReferenceThumbnails.length > 6 ? (
            <button type="button" className="nori-canvas-generator-entry" aria-expanded={referencesExpanded}
              aria-label={referencesExpanded ? '收起引用缩略图' : `展开其余 ${activeReferenceThumbnails.length - 6} 项引用缩略图`}
              onClick={() => setExpandedReferenceNodeId(referencesExpanded ? null : node.id)}>
              <span>{referencesExpanded ? '收起' : `+${activeReferenceThumbnails.length - 6}`}</span>
            </button>
          ) : null}
          {referencePickerType ? <button ref={referenceAddRef} type="button" className={`nori-canvas-generator-ref-add${referenceMenuOpen ? ' is-active' : ''}`} title="添加引用素材（无需连线）" aria-label="添加引用素材" aria-haspopup="menu" aria-expanded={referenceMenuOpen} onClick={() => setReferenceMenuOpen((open) => !open)}><Plus /><span aria-hidden="true">参考</span></button> : null}
          {onMatchPromptMaterials && shouldBindCanvasMentionReference(type) ? <button type="button" className="nori-canvas-generator-entry" title="按提示词中出现的资产名/别名，一键引用当前画布已有资产并自动连线（不影响已有引用）" aria-label="一键匹配引用" disabled={autoMatching} onClick={() => { void autoMatchReferences() }}><Sparkles /><span>{autoMatching ? '匹配中…' : '一键匹配'}</span></button> : null}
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
      {voicePanel}
      {showOmniReferenceTaskSelector ? (
        <div className="nori-canvas-model3d-options" style={{ flexWrap: 'wrap', gap: '6px 10px' }}>
          <div className="nori-canvas-model3d-option">
            <span id="nori-canvas-omni-task-label">参考视频模式</span>
            <div role="group" aria-labelledby="nori-canvas-omni-task-label">
              {allowedOmniTaskModes.map((mode) => (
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
          <span>{textReferences ? `文本 ${videoText.text.length} 项 · 媒体 ` : '本次发送 '}{referenceNodeIds.length} 项 · 已暂停 {editorRows.filter((reference) => !editorActiveIds.has(reference.id)).length} 项</span>
          <button type="button" onClick={() => openReferenceDialog('manage')}>管理引用 <small>{editorRows.length + videoText.text.length}</small></button>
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
            {type === 'video' && <><h3>视频提示词 · 前置、正文、全局风格</h3><pre className="lm-video-payload">{videoText.preview || '暂无提示词'}</pre></>}
            {type==='video' && <><h3>音频参考预览 · {voicePlan.audio.length} 条</h3>{voicePanel}<small>预计音频字段 · 使用素材 ID 代替临时地址</small><pre className="lm-video-payload">{JSON.stringify({voiceDetachedMaterialIds:voicePlan.detached,...voiceFields},null,2)}</pre><small>根据当前引用计算，继承音色及提交时新增的素材由服务器解析。</small></>}
            <h3>参考素材 · {referenceNodeIds.length} 项</h3>
            {referenceNodeIds.length ? <ol className="canvas-editor-scroll canvas-editor-payload-list" tabIndex={0} aria-label="发送顺序">
              {referenceNodeIds.map((id, index) => {
                const reference = referenceNodes.find((item) => item.id === id)
                return <li key={id}><span className="canvas-editor-order">{index + 1}</span><strong>{reference?.data.title || '素材不可用'}</strong><small>{reference ? editorReferenceRole(reference, index) : ''}</small></li>
              })}
            </ol> : <p>本次没有媒体素材</p>}
          </div> : <>
          {textReferences}
          {textReferences && <strong>媒体素材</strong>}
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
          {editorVisible.length === 0 && <p className="canvas-editor-empty">{textReferences ? '没有符合条件的媒体素材' : '没有符合条件的素材'}</p>}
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
            <button type="button" title="解除当前节点的引用和连线，保留源节点及素材" onClick={() => deleteReference(reference)}>删除引用</button>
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
        {editorModelOpen && <ViewportPopover anchorRef={editorModelTrigger} onClose={() => setEditorModelOpen(false)} preferredSide="above" width={282} maxHeight={340} role="menu" aria-label="生成模型" className="nori-canvas-parameter-popover canvas-editor-generation-popover canvas-editor-model-popover fos-viewport-theme">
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
                  const nextKey = model.key
                  const switchingModel = nextKey !== modelKey
                  setModelKey(changeGenerationSetting(nextKey))
                  if (type === 'video' && model.raw?.supportGenerateAudio === true) {
                    const prevSupportsAudio = currentModel?.raw?.supportGenerateAudio === true
                    if (!prevSupportsAudio || (switchingModel && userExplicitlyMutedModelKeyRef.current !== nextKey)) {
                      userExplicitlyMutedModelKeyRef.current = null
                      setGenerateAudio(changeGenerationSetting(true))
                    }
                  }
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
        {type==='video' && providerControlsSound ? <span className="nori-canvas-generator-sound">{soundPolicy === 'default-on' ? '声音默认开启' : '声音由模型决定'}</span> : type === 'video' ? <label className="nori-canvas-generator-sound" title={currentModel?.raw?.supportGenerateAudio ? '默认生成有声视频，可按需关闭' : '当前模型不支持生成声音'}><input type="checkbox" checked={Boolean(currentModel?.raw?.supportGenerateAudio && generateAudio)} disabled={!currentModel?.raw?.supportGenerateAudio} onChange={(event) => {
          const next = event.target.checked
          if (currentModel?.raw?.supportGenerateAudio === true) {
            userExplicitlyMutedModelKeyRef.current = next ? null : currentModel.key
          }
          setGenerateAudio(changeGenerationSetting(next))
        }} /><span>生成声音</span></label> : null}
        {quotable ? (
          <span
            className={`nori-canvas-generator-quote${quoteError ? ' is-error' : ''}${quoteLoading ? ' is-loading' : ''}`}
            title={quoteError || (quote ? `预计消耗 ${quotePoints} 积分` : '生成积分报价')}
          >
            <Zap />
            {quoteError ? '暂无法报价' : quote ? <><span className="sr-only">预计消耗</span>{quotePoints}<span className="sr-only">积分</span></> : quoteLoading ? '…' : '—'}
          </span>
        ) : null}
        {onCompareModels && !node.data.processType && !storyboard && (type === 'image' || type === 'video') ? <button type="button" className="nori-canvas-compare-button" disabled={submitDisabled} onClick={() => void submit(false, true)}>多模型对比</button> : null}
        {type === 'video' && shouldCreateVideoComparison(node) ? <button type="button" className="nori-canvas-compare-button" disabled={submitDisabled} onClick={() => void submit(true)}>生成对照</button> : null}
        <button type="button" className="nori-canvas-generate-button" aria-busy={submitting} disabled={submitDisabled} onClick={() => void submit()} title={superresolveResolutionError || (!generationAllowed ? generationDisabledReason || '当前账号不可生成' : imageEditModelUnavailable ? '当前模型不支持蒙版重绘' : currentModel?.raw?.available === false ? currentModel.raw.unavailableReason || '服务未配置' : type === 'audio' && audioMode === 'tts' && !audioVoice ? '请先在资产库创建并选择音色' : '生成')}>{submitting ? <LoaderCircle className="animate-spin" aria-label="提交中" /> : <span>生成</span>}</button>
        </div>
      </div>

      {moreOpen && (type === 'image' || type === 'video') ? (
        <ViewportPopover anchorRef={parameterTriggerRef} onClose={() => setMoreOpen(false)} preferredSide="above" width={420} maxHeight={420} lockAnchorWhileOpen role="dialog" aria-label="生成参数设置" className="nori-canvas-generator-more nori-canvas-parameter-popover canvas-editor-generation-popover fos-viewport-theme">
          <div className="nori-canvas-generator-parameter-grid">
            <div className="nori-canvas-parameter-field is-full">
              <span className="nori-canvas-parameter-label" id="nori-canvas-parameter-aspect-label">画面比例{isOmniVideoEditMode ? <small style={{ marginLeft: 6, opacity: 0.75 }}>（编辑模式跟随参考视频）</small> : null}</span>
              <div className="nori-canvas-parameter-aspects" role="group" aria-labelledby="nori-canvas-parameter-aspect-label" style={isOmniVideoEditMode ? { opacity: 0.55 } : undefined}>
                {(isPanorama ? [CANVAS_PANORAMA_ASPECT_RATIO] : type === 'image' ? (imageAspectRatios.length > 0 ? imageAspectRatios : CANVAS_IMAGE_ASPECT_RATIOS) : videoAspectRatios).map((value) => {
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
            {superresolveTarget ? <p className="text-[12px] leading-5 text-[var(--fos-text-3)]">{superresolveResolutionError || <>模型按 {resolutionLabel(superresolveGenerationResolution!)} 生成并计费，完成后自动超分到 {resolutionLabel(superresolveTarget)}；本地超分不另收积分。</>}</p> : null}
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
      <CanvasGeneratorViewportAnchor node={node} panelRef={panelRef}>
        {editor}
      </CanvasGeneratorViewportAnchor>
    </ViewportPortal>
  )
})
