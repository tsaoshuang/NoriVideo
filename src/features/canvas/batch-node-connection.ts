import { isStoryNodeType } from '@/lib/interactive/compile'
import { normalizeCanvasConnection, type CanvasConnectionInput, type CanvasFlowEdge, type CanvasFlowNode } from './editor-types'
import { orderedReferenceSummaries } from './generation/generate-request-core'
import { appendCanvasVideoSourceToPlaylist, isCanvasVideoSource } from './playlist-node-drop'
import { resolveMaterialReferenceSchema } from './material-reference-drop'
import { applyStoryConnection, resolveStoryConnection } from './story/story-connection'

export type CanvasConnectionLimitDetail = {
  mediaType: 'image' | 'video' | 'audio'
  max: number
}

export type CanvasBatchConnectionSkippedReasons = {
  duplicate: number
  incompatible: number
  cycle: number
  limit: number
  capacity: number
  limitDetails: CanvasConnectionLimitDetail[]
}

export function canvasConnectionMediaType(node: CanvasFlowNode) {
  return node.data.mediaType || (node.type === 'note' ? 'text' : node.type === 'model_3d' ? 'model3d' : node.type) || 'image'
}

export function syncTargetGenerationReferences(
  node: CanvasFlowNode,
  nextReferenceIds: string[],
  allNodes: readonly CanvasFlowNode[],
  unpauseIds: readonly string[] = [],
): CanvasFlowNode {
  const paused = node.data.generation?.pausedReferenceNodeIds
  const unpause = unpauseIds.length > 0 ? new Set(unpauseIds) : null
  const nextPaused = paused && unpause
    ? paused.filter((id) => !unpause.has(id))
    : paused
  const isFirstLastFrame = canvasConnectionMediaType(node) === 'video' && node.data.generation?.inputMode === 'firstlastframe'
  return {
    ...node,
    data: {
      ...node.data,
      generation: {
        ...(node.data.generation || {}),
        referenceNodeIds: nextReferenceIds,
        referenceSummary: orderedReferenceSummaries(nextReferenceIds, allNodes as CanvasFlowNode[], isFirstLastFrame),
        ...(nextPaused !== undefined ? { pausedReferenceNodeIds: nextPaused } : {}),
      },
    },
  }
}

function createsCycle(edges: readonly CanvasFlowEdge[], source: string, target: string) {
  const nextBySource = new Map<string, string[]>()
  for (const edge of edges) {
    const next = nextBySource.get(edge.source) || []
    next.push(edge.target)
    nextBySource.set(edge.source, next)
  }
  const visited = new Set<string>()
  const pending = [target]
  while (pending.length) {
    const id = pending.pop()!
    if (id === source) return true
    if (visited.has(id)) continue
    visited.add(id)
    pending.push(...(nextBySource.get(id) || []))
  }
  return false
}

/** True when either end of a wire is a story node. */
function touchesStoryNode(input: CanvasConnectionInput, nodes: readonly CanvasFlowNode[]) {
  const ids = new Set([input.source, input.target].filter((id): id is string => Boolean(id)))
  return nodes.some((node) => ids.has(node.id) && isStoryNodeType(node.type))
}

function canvasConnectionRejectionReason(
  input: CanvasConnectionInput,
  nodes: readonly CanvasFlowNode[],
  edges: readonly CanvasFlowEdge[],
  maxEdges = 4000,
  allowStory = true,
  generatorReference = false,
): 'capacity' | 'duplicate' | 'cycle' | 'incompatible' | null {
  if (edges.length >= maxEdges) return 'capacity'
  // Plain canvases have no story layer: story nodes never connect, even to media.
  if (!allowStory && touchesStoryNode(input, nodes)) return 'incompatible'
  const story = allowStory ? resolveStoryConnection(input, nodes) : { kind: 'not_story' as const }
  if (story.kind !== 'not_story') return story.kind !== 'invalid' ? null : 'incompatible'
  const connection = normalizeCanvasConnection(input)
  if (!connection || connection.source === connection.target) return 'incompatible'
  if (edges.some((edge) => (
    (edge.source === connection.source && edge.target === connection.target)
    || (edge.source === connection.target && edge.target === connection.source)
  ))) return 'duplicate'
  const source = nodes.find((node) => node.id === connection.source)
  const target = nodes.find((node) => node.id === connection.target)
  if (!source || !target || source.type === 'group' || target.type === 'group') return 'incompatible'
  if (createsCycle(edges, source.id, target.id)) return 'cycle'
  if (target.type === 'playlist') return isCanvasVideoSource(source) ? null : 'incompatible'
  if (source.type === 'playlist') return 'incompatible'
  const sourceType = canvasConnectionMediaType(source)
  const targetType = canvasConnectionMediaType(target)
  if (target.type === 'video_edit' && sourceType === 'video' && targetType === 'video') return null
  if (target.data.origin === 'upload' && targetType !== 'text' && !(generatorReference && (targetType === 'image' || targetType === 'video'))) return 'incompatible'
  if (targetType === 'text' && sourceType !== 'text') return 'incompatible'
  if (targetType === 'image' && (sourceType === 'video' || sourceType === 'audio')) return 'incompatible'
  if (target.type === 'studio_3d' && sourceType !== 'image' && sourceType !== 'model3d') return 'incompatible'
  return null
}

/** Single wires and batch drops share direction, duplicate and type rules. */
export function isCanvasConnectionAllowed(
  input: CanvasConnectionInput,
  nodes: readonly CanvasFlowNode[],
  edges: readonly CanvasFlowEdge[],
  maxEdges = 4000,
  allowStory = true,
) {
  return canvasConnectionRejectionReason(input, nodes, edges, maxEdges, allowStory) === null
}

export function planCanvasBatchConnections(input: {
  nodes: readonly CanvasFlowNode[]
  edges: readonly CanvasFlowEdge[]
  sourceNodeIds: readonly string[]
  targetNodeId: string
  maxEdges?: number
  createId?: () => string
  generatorReference?: boolean
  allowStory?: boolean
  validateReferences?: (references: CanvasFlowNode[]) => boolean
  newSourceCapacity?: { ids: ReadonlySet<string>; remaining: number }
}) {
  let nodes = [...input.nodes]
  const edges = [...input.edges]
  let added = 0
  let skipped = 0
  let restored = 0
  let skippedForNodeCapacity = 0
  const skippedReasons: CanvasBatchConnectionSkippedReasons = {
    duplicate: 0,
    incompatible: 0,
    cycle: 0,
    limit: 0,
    capacity: 0,
    limitDetails: [],
  }
  const recordLimit = (mediaType: 'image' | 'video' | 'audio', max: number) => {
    skippedReasons.limit++
    if (!skippedReasons.limitDetails.some((detail) => detail.mediaType === mediaType && detail.max === max)) {
      skippedReasons.limitDetails.push({ mediaType, max })
    }
  }
  let remainingNewSources = input.newSourceCapacity?.remaining ?? Infinity
  const createId = input.createId || (() => typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
  const target = nodes.find((node) => node.id === input.targetNodeId)
  const type = target ? canvasConnectionMediaType(target) : null
  const isGenerator = target && target.type !== 'video_edit' && (type === 'image' || type === 'video' || type === 'audio')
  const schema = isGenerator ? resolveMaterialReferenceSchema({
    type, inputMode: target.data.generation?.inputMode, inputSchema: target.data.generation?.inputSchema,
  }) : null
  const referencedIds = new Set(target?.data.generation?.referenceNodeIds
    ?? edges.filter((edge) => edge.target === target?.id).map((edge) => edge.source))
  const counts = { image: 0, video: 0, audio: 0 }
  for (const id of referencedIds) {
    const reference = nodes.find((node) => node.id === id)
    const referenceType = reference ? canvasConnectionMediaType(reference) : null
    if (referenceType === 'image' || referenceType === 'video' || referenceType === 'audio') counts[referenceType]++
  }
  // A video editor has one source video; never silently replace it with the
  // last node in a multi-selection.
  let editSourceTaken = target?.type === 'video_edit'
    && Boolean(target.data.videoEdit?.sourceNodeId || target.data.videoUrl || target.data.contentUrl
      || edges.some((edge) => edge.target === target.id && nodes.some((node) => node.id === edge.source && isCanvasVideoSource(node))))
  for (const id of new Set(input.sourceNodeIds)) {
    const source = nodes.find((node) => node.id === id)
    const currentTarget = nodes.find((node) => node.id === input.targetNodeId)
    const connection = { source: id, target: input.targetNodeId, sourceHandle: 'output', targetHandle: 'input' }
    if (!source || !currentTarget) {
      skipped++
      skippedReasons.incompatible++
      continue
    }
    if (schema && input.validateReferences && !referencedIds.has(id)) {
      const selected = nodes.filter((node) => referencedIds.has(node.id))
      if (!input.validateReferences([...selected, source])) {
        skipped++
        const sourceType = canvasConnectionMediaType(source)
        if ((sourceType === 'image' || sourceType === 'video' || sourceType === 'audio') && counts[sourceType] >= schema[sourceType].max) {
          recordLimit(sourceType, schema[sourceType].max)
        } else {
          skippedReasons.incompatible++
        }
        continue
      }
      if (edges.some((edge) => edge.source === id && edge.target === currentTarget.id)) {
        referencedIds.add(id)
        const nextReferenceIds = [...referencedIds]
        nodes = nodes.map((node) => node.id === currentTarget.id
          ? syncTargetGenerationReferences(node, nextReferenceIds, nodes, [id])
          : node)
        const mediaType = canvasConnectionMediaType(source)
        if (mediaType === 'image' || mediaType === 'video' || mediaType === 'audio') counts[mediaType]++
        restored++
        continue
      }
    }
    const rejectionReason = canvasConnectionRejectionReason(connection, nodes, edges, input.maxEdges, input.allowStory !== false, input.generatorReference)
    if (rejectionReason !== null) {
      skipped++
      skippedReasons[rejectionReason]++
      continue
    }
    const story = input.allowStory === false ? { kind: 'not_story' as const } : resolveStoryConnection(connection, nodes)
    if (story.kind === 'flow' || story.kind === 'media') {
      const next = applyStoryConnection(edges, story, createId)
      if (!next) {
        skipped++
        skippedReasons.duplicate++
        continue
      }
      edges.splice(0, edges.length, ...next)
      added++
      continue
    }
    const mediaType = canvasConnectionMediaType(source)
    if (schema && mediaType !== 'text') {
      if (mediaType !== 'image' && mediaType !== 'video' && mediaType !== 'audio') {
        skipped++
        skippedReasons.incompatible++
        continue
      }
      if (!referencedIds.has(id) && counts[mediaType] >= schema[mediaType].max) {
        skipped++
        recordLimit(mediaType, schema[mediaType].max)
        continue
      }
    }
    const needsNewNode = input.newSourceCapacity?.ids.has(id) ?? false
    if (needsNewNode && remainingNewSources <= 0) {
      skipped++
      skippedForNodeCapacity++
      skippedReasons.capacity++
      continue
    }
    if (currentTarget.type === 'playlist') {
      const result = appendCanvasVideoSourceToPlaylist(currentTarget.data.playlistItems, source, createId)
      if (result.outcome !== 'added' && result.outcome !== 'duplicate') {
        skipped++
        if (result.outcome === 'full') skippedReasons.capacity++
        else skippedReasons.incompatible++
        continue
      }
      if (result.outcome === 'added') nodes = nodes.map((node) => node.id === currentTarget.id
        ? { ...node, data: { ...node.data, playlistItems: result.items } } : node)
    }
    if (currentTarget.type === 'video_edit' && isCanvasVideoSource(source)) {
      if (editSourceTaken) {
        skipped++
        skippedReasons.incompatible++
        continue
      }
      editSourceTaken = true
      nodes = nodes.map((node) => node.id === currentTarget.id ? {
        ...node,
        data: {
          ...node.data, videoUrl: source.data.videoUrl || source.data.contentUrl || null,
          contentUrl: source.data.contentUrl || source.data.videoUrl || null, materialId: source.data.materialId || null,
          videoEdit: { ...(node.data.videoEdit || {}), sourceKind: 'node', sourceNodeId: source.id },
        },
      } : node)
    }
    edges.push({ id: createId(), ...connection, type: 'bezier', data: { role: 'INPUT_DEFAULT' } })
    if (schema && (mediaType === 'image' || mediaType === 'video' || mediaType === 'audio')) {
      // Connected media must also become selected inputs when the generator
      // already stores picker references (including an intentionally empty list).
      // Otherwise a wire is visible but is silently omitted from generation.
      const previousReferences = currentTarget.data.generation?.referenceNodeIds
        ?? edges.filter((edge) => edge.target === currentTarget.id).flatMap((edge) => {
          const upstream = nodes.find((item) => item.id === edge.source)
          const upstreamType = upstream ? canvasConnectionMediaType(upstream) : null
          return upstreamType === 'image' || upstreamType === 'video' || upstreamType === 'audio' ? [edge.source] : []
        })
      const nextReferenceIds = Array.from(new Set([...previousReferences, source.id]))
      nodes = nodes.map((node) => node.id === currentTarget.id
        ? syncTargetGenerationReferences(node, nextReferenceIds, nodes, [source.id])
        : node)
    }
    if (schema && !referencedIds.has(id) && (mediaType === 'image' || mediaType === 'video' || mediaType === 'audio')) counts[mediaType]++
    referencedIds.add(id)
    if (needsNewNode) remainingNewSources--
    added++
  }
  return { nodes, edges, added, skipped, restored, skippedForNodeCapacity, skippedReasons }
}
