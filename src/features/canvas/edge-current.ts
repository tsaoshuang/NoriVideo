import { createContext } from 'react'
import type { CanvasFlowEdge, CanvasFlowNode } from './editor-types'

export const FULL_CURRENT_LIMIT = 12
export const CanvasCurrentEdges = createContext<ReadonlySet<string> | null>(null)

export function currentEdgeIds(nodes: readonly CanvasFlowNode[], edges: readonly CanvasFlowEdge[], nodeId?: string, edgeId?: string) {
  if (!nodeId && !edgeId) return null
  if (!edges.length) return null
  // Most nodes have no paused inputs. Avoid indexing every media node per selection.
  const paused = new Map<string, readonly string[]>()
  for (const node of nodes) {
    const ids = node.data.generation?.pausedReferenceNodeIds
    if (ids?.length) paused.set(node.id, ids)
  }
  const active = new Set<string>()
  for (const edge of edges) {
    if (edgeId ? edge.id !== edgeId : edge.source !== nodeId && edge.target !== nodeId) continue
    if (!paused.get(edge.target)?.includes(edge.source)) active.add(edge.id)
  }
  return active.size ? active : null
}
