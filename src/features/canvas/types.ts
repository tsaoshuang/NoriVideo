import type { CANVAS_DOCUMENT_SCHEMA_VERSION } from '@/lib/canvas/document-version'
import type { CanvasGenerationInputSchema } from '@/lib/canvas/generation-input-schema'
import type { CanvasGenerationReferenceRole } from '@/lib/canvas/generation-reference-contract'
import { isCanvasPanoramaProcessType } from '@/lib/canvas/panorama-contract'

export type Viewport = { x: number; y: number; zoom: number }

export type CanvasProjectOption = {
  id: string
  name: string
  workId?: string | null
  workName?: string | null
  coverImageUrl?: string | null
  creationMode?: 'workflow' | 'canvas' | 'batch_workflow'
}

export type CanvasWorkOption = {
  id: string
  name: string
  projectCount: number
  canCreateProjects?: boolean
}

/** Story-mode breadcrumb data: the parent 影游 and its chapters in config order. */
export type CanvasStoryNavigation = {
  workId: string
  workName: string
  chapters: Array<{ projectId: string; name: string; order: number }>
  currentProjectId: string
}

export type Canvas = {
  id: string
  projectId: string
  title: string
  themeColor: string | null
  viewport: Viewport | null
  revision: number
  visibility: string
  forkedFromId: string | null
  nodeCount?: number
  createdAt: string
  updatedAt: string
}

/** Includes async worker write-backs, so detailVersion cannot just be canvas.revision. */
export function createCanvasNodeDetailVersion(
  node: Pick<CanvasNode, 'data' | 'status' | 'taskId' | 'runId' | 'mediaObjectId' | 'parentNodeId'>,
): string {
  const payload = JSON.stringify([node.data, node.status, node.taskId, node.runId, node.mediaObjectId, node.parentNodeId])
  // A pure djb2/FNV-style digest keeps this helper usable in browser code without node:crypto.
  let hash = 2166136261
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `v1-${(hash >>> 0).toString(16).padStart(8, '0')}-${payload.length}`
}

export type CanvasNodeSummaryV1 = Omit<CanvasNode, 'data'> & {
  data: CanvasNodeData
  detailVersion: string
  historyCount: number
}

export type CanvasGraphSummaryV1 = {
  kind: 'summary-v1'
  canvas: Canvas
  nodes: CanvasNodeSummaryV1[]
  edges: CanvasEdge[]
}

export type CanvasNodeDetailV1 = {
  kind: 'detail-v1'
  detailVersion: string
  node: CanvasNode
}

export type CanvasHistorySummaryItemV1 = Omit<CanvasGenerationHistoryItem, 'prompt' | 'text' | 'references' | 'parameters'> & {
  prompt?: string | null
  text?: string | null
  referenceCount?: number
  parameters?: Record<string, string | number | boolean | null>
  references?: undefined
}

export type CanvasNodeHistoryV1 = {
  kind: 'history-v1'
  detailVersion: string
  items: CanvasHistorySummaryItemV1[]
  total?: number
  nextCursor: string | null
}

export type CanvasNodeHistoryItemV1 = {
  kind: 'history-item-v1'
  detailVersion: string
  item: CanvasGenerationHistoryItem
}

export type CanvasNode = {
  id: string
  canvasId: string
  type: string
  position: { x: number; y: number }
  size: { width: number; height: number } | null
  data: CanvasNodeData | null
  status: 'IDLE' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | string
  taskId: string | null
  runId: string | null
  mediaObjectId: string | null
  parentNodeId: string | null
}

export type CanvasTextHighlight = 'yellow' | 'green' | 'pink' | 'blue'
export type CanvasTextMark = { start: number; end: number; bold?: true; highlight?: CanvasTextHighlight }

export type CanvasNodeData = {
  /** Note 节点的纯文本内容（M0） */
  text?: string
  textMarks?: CanvasTextMark[]
  title?: string
  mediaType?: CanvasMediaType
  origin?: 'empty' | 'upload' | 'generate' | 'project' | 'derivative'
  processType?: CanvasProcessType
  materialId?: string | null
  contentUrl?: string | null
  posterUrl?: string | null
  audioUrl?: string | null
  modelUrl?: string | null
  isFavorited?: boolean
  prompt?: string | null
  /** 标记该文本节点为画布唯一的全局风格提示词。 */
  globalStylePrompt?: boolean
  /** 标记该文本节点为画布唯一的视频统一前置提示词（仅作用于视频生成，置于提示词最前）。 */
  videoPrefixPrompt?: boolean
  /** 角色图片节点：用户选择在画布生成中不携带该角色卡绑定的音色。 */
  voiceDetached?: boolean
  shotVoices?: import('./shot-voices').ShotVoices
  generation?: CanvasGenerationConfig | null
  generationTask?: CanvasPersistentGenerationTask | null
  history?: CanvasGenerationHistoryItem[]
  progress?: number
  cgtid?: string | null
  errorMessage?: string | null
  pollErrorMessage?: string | null
  sourceMetadata?: Record<string, unknown> | null
  memberIds?: string[]
  groupColor?: string | null
  /** 生产画布节点引用的业务对象 */
  sourceType?: 'episode' | 'storyboard' | 'panel' | 'video'
  sourceId?: string
  subtitle?: string
  description?: string | null
  imageUrl?: string | null
  videoUrl?: string | null
  statusLabel?: string | null
  episodeNumber?: number
  panelIndex?: number
  hasImage?: boolean
  hasVideo?: boolean
  stats?: Record<string, number>
  /** 播放列表节点的非破坏性顺序剪辑清单。 */
  playlistItems?: CanvasPlaylistItem[]
  /** 视频编辑节点的来源与首尾帧区间。 */
  videoEdit?: {
    sourceKind: 'none' | 'upload' | 'material' | 'node'
    sourceNodeId?: string | null
    materialId?: string | null
    startMs?: number | null
    endMs?: number | null
    generateAudio?: boolean
    references?: CanvasGenerationReferenceSummary[]
  }
  /** 视频预览时间线上的审阅标记（秒，帧对齐）。 */
  videoKeyframes?: CanvasVideoKeyframe[]
  /** 首屏摘要中的历史条数；完整 history 仅通过 detail/history 按需加载。 */
  historyCount?: number
  /** 首屏摘要中的当前版本积分；完整历史不作为卡片渲染载荷。 */
  currentCost?: { kind: 'actual' | 'quoted'; points: number } | null
  /** 后续节点类型保留字段，避免破坏向后兼容 */
  [key: string]: unknown
}

export type CanvasVideoKeyframe = {
  id: string
  time: number
  kind: 'manual' | 'shot'
}

export type CanvasPlaylistItem = {
  id: string
  sourceNodeId?: string | null
  materialId?: string | null
  title: string
  videoUrl?: string | null
  posterUrl?: string | null
  sourceInMs: number
  sourceOutMs?: number | null
  durationMs?: number | null
}

export type CanvasPlaylistReviewSummary = {
  assignmentId: string | null
  status: 'draft' | 'pending_review' | 'completed' | 'rejected'
  submittedAt: string | null
  completedAt: string | null
  lastReviewNote: string | null
  annotationCount: number
}

export type CanvasPlaylistRenderSummary = {
  taskId: string | null
  fingerprint: string | null
  status: 'draft' | 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
  progress: number
  outputUrl: string | null
  materialId: string | null
  durationMs: number | null
  completedAt: string | null
  errorMessage: string | null
}

export type CanvasEdge = {
  id: string
  canvasId: string
  sourceNodeId: string
  targetNodeId: string
  sourceHandle: string | null
  targetHandle: string | null
  role: string
}

export type CanvasGraphResponse = {
  canvas: Canvas
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

/** Opts the operation save into a delta response; absent means the full graph. */
export const CANVAS_DELTA_RESPONSE_HEADER = 'x-nori-canvas-response'

export type CanvasGeometryUpdate = {
  id: string
  position?: { x: number; y: number }
  size?: { width: number; height: number }
}

export type CanvasGraphDelta = CanvasGraphResponse & {
  deletedNodeIds: string[]
  deletedEdgeIds: string[]
  /** Moved or resized nodes; absent when the batch carried no geometry operation. */
  geometry?: CanvasGeometryUpdate[]
}

export type CanvasRevision = {
  id: string
  revision: number
  clientId: string | null
  changeSummary: string | null
  createdAt: string
}

export type CanvasMediaType = 'text' | 'image' | 'video' | 'audio' | 'model3d'

export type CanvasProcessType =
  | 'model_3d'
  | 'studio_3d'
  | 'panorama_720'
  | 'image_edit'
  | 'video_edit'
  | 'grid_split'
  | 'lens_focus'
  | 'storyboard'
  | 'superresolve'
  | 'subtitle_erase'
  | 'audio_extract'

export type CanvasOmniReferenceTaskType = 'auto' | 'reference' | 'edit' | 'extend'

export type CanvasGenerationConfig = {
  settingsEditedAt?: number
  modelKey?: string
  modelLabel?: string
  inputSchema?: CanvasGenerationInputSchema | null
  assetId?: string
  taskId?: string
  inputMode?: 'text' | 'image' | 'firstlastframe'
  referenceNodeIds?: string[]
  referenceSummary?: CanvasGenerationReferenceSummary[]
  /** Reference node id → the @names the last submitted prompt used for it. */
  referenceMentionNames?: Record<string, string[]>
  /** Explicit @name → reference node picks made in the editor, persisted with the draft. */
  referenceMentionSelections?: CanvasGenerationMentionSelection[]
  pausedReferenceNodeIds?: string[]
  aspectRatio?: string
  resolution?: string
  quality?: 'low' | 'medium' | 'high'
  duration?: number
  generateAudio?: boolean
  omniReferenceTaskType?: CanvasOmniReferenceTaskType
  count?: number
  parameters?: Record<string, string | number | boolean>
}

export type CanvasGenerationMentionSelection = {
  nodeId: string
  name: string
}

export type CanvasGenerationReferenceSummary = {
  id: string
  title: string
  type: 'image' | 'video' | 'audio'
  previewUrl?: string | null
  durationSeconds?: number | null
  role?: CanvasGenerationReferenceRole
  url?: string | null
  materialId?: string | null
}

/**
 * New nodes carry an explicit processType. The title/ratio fallback keeps
 * panoramas created by early canvas builds discoverable after reopening them.
 */
export function isCanvasPanoramaNodeData(
  data: Pick<CanvasNodeData, 'processType' | 'title' | 'generation'>,
): boolean {
  if (isCanvasPanoramaProcessType(data.processType)) return true
  if (isCanvasPanoramaProcessType(data.generation?.parameters?.processType)) return true

  const title = typeof data.title === 'string' ? data.title.replace(/\s+/g, '') : ''
  const aspectRatio = data.generation?.aspectRatio
  return (aspectRatio === '21:9' || aspectRatio === '2:1')
    && /720(?:°|度)?全景/.test(title)
}

export type CanvasPersistentGenerationTask = {
  kind: 'text' | 'storyboard_plan'
  taskId: string
  retryOf?: string | null
  submittedAt?: string
  completed?: boolean
}

export type CanvasGenerationHistoryItem = {
  id: string
  assetId?: string
  taskId?: string
  url?: string | null
  text?: string | null
  materialId?: string | null
  prompt?: string | null
  modelKey?: string | null
  parameters?: Record<string, string | number | boolean | null>
  references?: CanvasGenerationReferenceSummary[]
  source?: 'generation' | 'upload' | 'canvas' | 'project'
  status: 'pending' | 'processing' | 'ready' | 'failed'
  errorMessage?: string | null
  quotedCostPoints?: number | null
  actualCostPoints?: number | null
  createdAt: string
}

const CANVAS_GENERATION_HISTORY_MAX_ITEMS = 40
const CANVAS_GENERATION_HISTORY_MAX_BYTES = 192 * 1024

/**
 * Keep generation history comfortably below the 512 KiB node-data ceiling.
 * Oversized individual entries are omitted from history; the generated value
 * itself still remains on the node as the current version.
 */
export function prependCanvasGenerationHistory(
  item: CanvasGenerationHistoryItem,
  history: CanvasGenerationHistoryItem[] | undefined,
): CanvasGenerationHistoryItem[] {
  const encoder = new TextEncoder()
  const candidates = [item, ...(history || []).filter((entry) => entry.id !== item.id)]
  const kept: CanvasGenerationHistoryItem[] = []
  let bytes = 2

  for (const candidate of candidates) {
    if (kept.length >= CANVAS_GENERATION_HISTORY_MAX_ITEMS) break
    const candidateBytes = encoder.encode(JSON.stringify(candidate)).byteLength + (kept.length > 0 ? 1 : 0)
    if (candidateBytes > CANVAS_GENERATION_HISTORY_MAX_BYTES || bytes + candidateBytes > CANVAS_GENERATION_HISTORY_MAX_BYTES) continue
    kept.push(candidate)
    bytes += candidateBytes
  }
  return kept
}

export function resolveCanvasRegenerationMode(data: Pick<CanvasNodeData, 'processType' | 'generation' | 'generationTask'>) {
  const configuredCount = data.generation?.count
  const count = typeof configuredCount === 'number' && Number.isFinite(configuredCount)
    ? Math.max(1, Math.floor(configuredCount))
    : 1
  if (data.generationTask?.kind === 'storyboard_plan') {
    return { count: Math.max(4, Math.min(8, count)), storyboard: true as const }
  }
  return data.processType === 'storyboard'
    ? { count: 1, storyboard: false as const }
    : { count, storyboard: false as const }
}

export function resolveCanvasModel3DRegenerationOptions(
  data: Pick<CanvasNodeData, 'generation'>,
): {
  model3dTopology: 'standard' | 'low_poly'
  model3dGenerateTexture: boolean
  model3dPose: 'none' | 'a_pose' | 't_pose'
} {
  const parameters = data.generation?.parameters
  const topology = parameters?.topology === 'low_poly' ? 'low_poly' as const : 'standard' as const
  const pose: 'none' | 'a_pose' | 't_pose' = parameters?.pose === 'a_pose' || parameters?.pose === 't_pose'
    ? parameters.pose
    : 'none'
  return {
    model3dTopology: topology,
    model3dGenerateTexture: parameters?.generateTexture !== false,
    model3dPose: pose,
  }
}

type CanvasEdgeEndpoint = { source: string; target: string }

export function removeDisconnectedCanvasReferences(
  referenceNodeIds: string[] | undefined,
  targetNodeId: string,
  removedEdges: CanvasEdgeEndpoint[],
  remainingEdges: CanvasEdgeEndpoint[],
) {
  if (!referenceNodeIds?.length) return referenceNodeIds
  const removedSources = new Set(removedEdges.filter((edge) => edge.target === targetNodeId).map((edge) => edge.source))
  if (removedSources.size === 0) return referenceNodeIds
  const stillConnected = new Set(remainingEdges.filter((edge) => edge.target === targetNodeId).map((edge) => edge.source))
  const next = referenceNodeIds.filter((sourceId) => !removedSources.has(sourceId) || stillConnected.has(sourceId))
  return next.length === referenceNodeIds.length ? referenceNodeIds : next
}

export function pruneDisconnectedCanvasReferenceSummary(
  referenceSummary: CanvasGenerationReferenceSummary[] | undefined,
  remainingReferenceNodeIds: readonly string[] | undefined,
) {
  if (!referenceSummary?.length || !remainingReferenceNodeIds) return referenceSummary
  const remaining = new Set(remainingReferenceNodeIds)
  const next = referenceSummary.filter((item) => remaining.has(item.id))
  return next.length === referenceSummary.length ? referenceSummary : next
}

export function canvasHistoryHasRestorableValue(item: CanvasGenerationHistoryItem, mediaType: string) {
  return mediaType === 'text' ? typeof item.text === 'string' : Boolean(item.url)
}

export function isCanvasHistoryItemCurrent(item: CanvasGenerationHistoryItem, data: CanvasNodeData, mediaType: string) {
  if (mediaType === 'text') return typeof item.text === 'string' && item.text === (data.text ?? '')
  return Boolean(item.url && [data.contentUrl, data.imageUrl, data.videoUrl, data.audioUrl, data.modelUrl].includes(item.url))
}

export function getCanvasNodeCurrentCostLabel(data: CanvasNodeData, mediaType: string) {
  return data.currentCost ?? getCanvasCurrentCostLabel(data.history, data, mediaType)
}

export function getCanvasCurrentCostLabel(
  history: CanvasGenerationHistoryItem[] | undefined,
  data: CanvasNodeData,
  mediaType: string,
) {
  const current = history?.find((item) => isCanvasHistoryItemCurrent(item, data, mediaType))
  if (!current) return null
  if (typeof current.actualCostPoints === 'number' && current.actualCostPoints >= 0) {
    return { kind: 'actual' as const, points: current.actualCostPoints }
  }
  if (typeof current.quotedCostPoints === 'number' && current.quotedCostPoints >= 0) {
    return { kind: 'quoted' as const, points: current.quotedCostPoints }
  }
  return null
}

export type CanvasDocumentInput = {
  /** Missing only on legacy documents; every current writer emits v1. */
  schema_version?: typeof CANVAS_DOCUMENT_SCHEMA_VERSION
  expectedRevision: number
  clientId: string
  changeSummary?: string | null
  viewport: Viewport
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export type CanvasOperation =
  | { type: 'node.upsert'; node: Omit<CanvasNode, 'canvasId'> }
  | { type: 'node.delete'; id: string }
  | ({ type: 'node.update_geometry' } & CanvasGeometryUpdate)
  | { type: 'edge.add'; edge: Omit<CanvasEdge, 'canvasId'> }
  | { type: 'edge.delete'; id: string }
  | {
      type: 'canvas.update_meta'
      title?: string
      themeColor?: string | null
      viewport?: Viewport
    }

export type CanvasOperationsInput = {
  expectedRevision: number
  clientId: string
  changeSummary?: string | null
  ops: CanvasOperation[]
}

export type CanvasListResponse = {
  canvases: Canvas[]
}

export const CANVAS_NODE_TYPE_NOTE = 'note'
export const CANVAS_NODE_TYPE_TEXT = 'text'
export const CANVAS_NODE_TYPE_IMAGE = 'image'
export const CANVAS_NODE_TYPE_VIDEO = 'video'
export const CANVAS_NODE_TYPE_VIDEO_SUPERRESOLVE = 'video_superresolve'
export const CANVAS_NODE_TYPE_VIDEO_EDIT = 'video_edit'
export const CANVAS_NODE_TYPE_AUDIO = 'audio'
export const CANVAS_NODE_TYPE_MODEL_3D = 'model_3d'
export const CANVAS_NODE_TYPE_STUDIO_3D = 'studio_3d'
export const CANVAS_NODE_TYPE_GROUP = 'group'
export const CANVAS_NODE_TYPE_PRODUCTION_EPISODE = 'production_episode'
export const CANVAS_NODE_TYPE_PRODUCTION_STORYBOARD = 'production_storyboard'
export const CANVAS_NODE_TYPE_PRODUCTION_PANEL = 'production_panel'
export const CANVAS_NODE_TYPE_PRODUCTION_VIDEO = 'production_video'
export const CANVAS_NODE_TYPE_PLAYLIST = 'playlist'
