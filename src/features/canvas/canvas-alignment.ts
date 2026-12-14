import type { CanvasFlowNode } from './editor-types'
import { nodeSize } from './canvas-node-presentation-utils'

export const CANVAS_ALIGNMENTS = [
  { value: 'left', label: '左边缘' },
  { value: 'center-x', label: '垂直中轴' },
  { value: 'right', label: '右边缘' },
  { value: 'top', label: '上边缘' },
  { value: 'center-y', label: '水平中轴' },
  { value: 'bottom', label: '下边缘' },
] as const

export type CanvasAlignment = typeof CANVAS_ALIGNMENTS[number]['value']

export function canvasAlignment(nodes: CanvasFlowNode[], alignment: CanvasAlignment) {
  const axis: 'x' | 'y' = alignment === 'left' || alignment === 'center-x' || alignment === 'right' ? 'x' : 'y'
  const crossAxis: 'x' | 'y' = axis === 'x' ? 'y' : 'x'
  const size = axis === 'x' ? 'width' : 'height'
  const crossSize = axis === 'x' ? 'height' : 'width'
  const bounds = nodes.map((node) => ({ ...node.position, ...nodeSize(node) }))
  const min = Math.min(...bounds.map((box) => box[axis]))
  const max = Math.max(...bounds.map((box) => box[axis] + box[size]))
  const fraction = alignment.startsWith('center') ? 0.5 : alignment === 'bottom' || alignment === 'right' ? 1 : 0
  const coordinate = min + (max - min) * fraction
  const start = Math.min(...bounds.map((box) => box[crossAxis])) - 20
  const end = Math.max(...bounds.map((box) => box[crossAxis] + box[crossSize])) + 20
  const positions = new Map(nodes.map((node, index) => [node.id, {
    ...node.position,
    [axis]: coordinate - bounds[index][size] * fraction,
  }]))
  return { positions, guide: { axis, coordinate, start, length: end - start } }
}

export type CanvasAlignmentGuide = ReturnType<typeof canvasAlignment>['guide']
export type CanvasSnapBounds = { x: number; y: number; width: number; height: number }

const SNAP_FRACTIONS = [0, 0.5, 1] as const
const SNAP_DISTANCE_PX = 7
const GUIDE_REACH_PX = 480

export function snapCanvasMedia(moving: CanvasSnapBounds, targets: readonly CanvasSnapBounds[], zoom: number) {
  const offset = { x: 0, y: 0 }
  const guides: CanvasAlignmentGuide[] = []
  const threshold = SNAP_DISTANCE_PX / zoom
  const reach = GUIDE_REACH_PX / zoom
  const padding = 16 / zoom
  for (const axis of ['x', 'y'] as const) {
    const across = axis === 'x' ? 'y' : 'x'
    const size = axis === 'x' ? 'width' : 'height'
    const extent = axis === 'x' ? 'height' : 'width'
    const end = moving[across] + moving[extent]
    let best: { coordinate: number; delta: number; gap: number; targetEnd: number; targetStart: number } | undefined
    for (const target of targets) {
      const targetStart = target[across]
      const targetEnd = targetStart + target[extent]
      const gap = Math.max(0, targetStart - end, moving[across] - targetEnd)
      if (gap > reach) continue
      for (const fraction of SNAP_FRACTIONS) {
        const coordinate = target[axis] + fraction * target[size]
        const delta = coordinate - (moving[axis] + fraction * moving[size])
        const distance = Math.abs(delta)
        if (distance > threshold) continue
        if (best && (distance > Math.abs(best.delta) || (distance === Math.abs(best.delta) && gap >= best.gap))) continue
        best = { coordinate, delta, gap, targetEnd, targetStart }
      }
    }
    if (best) {
      offset[axis] = best.delta
      const start = Math.min(moving[across], best.targetStart) - padding
      guides.push({ axis, coordinate: best.coordinate, start, length: Math.max(end, best.targetEnd) + padding - start })
    }
  }
  return { offset, guides }
}
