import { describe, expect, it } from 'vitest'
import { canvasAlignment, CANVAS_ALIGNMENTS, snapCanvasMedia } from '@/features/canvas/canvas-alignment'
import { createMaterialFlowNode } from '@/features/canvas/material-node'
import type { CanvasFlowNode } from '@/features/canvas/editor-types'
import type { FrameosMaterialItem } from '@/components/frameos/materials/contracts'

const nodes: CanvasFlowNode[] = [
  { id: 'portrait', type: 'image', position: { x: 20, y: 40 }, width: 90, height: 160, data: {} },
  { id: 'landscape', type: 'image', position: { x: 190, y: 100 }, width: 160, height: 90, data: {} },
]

describe('canvas media layout', () => {
  it.each(CANVAS_ALIGNMENTS)('aligns mixed media sizes along $value', ({ value }) => {
    const { positions, guide } = canvasAlignment(nodes, value)
    const expected = { left: 20, 'center-x': 185, right: 350, top: 40, 'center-y': 120, bottom: 200 }[value]
    for (const node of nodes) {
      const position = positions.get(node.id)!
      const vertical = guide.axis === 'x'
      const size = (vertical ? node.width : node.height)!
      const offset = value.startsWith('center') ? size / 2 : value === 'right' || value === 'bottom' ? size : 0
      expect(position[guide.axis] + offset).toBe(expected)
      expect(position[vertical ? 'y' : 'x']).toBe(node.position[vertical ? 'y' : 'x'])
    }
    expect(guide.coordinate).toBe(expected)
  })

  it.each([{ type: 'image', width: 540, height: 960 }, { type: 'video', width: 1920, height: 1080 }] as const)(
    'keeps the $type dimensions proportional and centered at the insertion point',
    ({ type, width, height }) => {
      const material = { id: 'uploaded', url: '/media/file', type, source: 'upload', metadata: { width, height } } as unknown as FrameosMaterialItem
      const node = createMaterialFlowNode(material, { x: 100, y: 200 })!
      expect(node.width! / node.height!).toBeCloseTo(width / height)
      expect(node.position.x + node.width! / 2).toBe(100)
      expect(node.position.y + node.height! / 2).toBe(200)
    },
  )
})


describe('drag alignment', () => {
  const target = { x: 200, y: 90, width: 160, height: 90 }

  it('snaps mixed-size nodes to the horizontal and vertical midlines independently', () => {
    const portrait = { x: 231, y: 59, width: 90, height: 160 }
    const snap = snapCanvasMedia(portrait, [target], 1)
    expect(snap.offset).toEqual({ x: 4, y: -4 })
    expect(snap.guides.map(({ axis, coordinate }) => [axis, coordinate])).toEqual([['x', 280], ['y', 135]])
  })

  it('releases beyond the screen-space threshold at any zoom', () => {
    const portrait = { x: 231, y: 400, width: 90, height: 160 }
    expect(snapCanvasMedia(portrait, [target], 2)).toEqual({ offset: { x: 0, y: 0 }, guides: [] })
    expect(snapCanvasMedia(portrait, [target], 0.5).offset.x).toBe(4)
  })

  it('still snaps adjacent cards to matching edges and ignores distant cards', () => {
    const portrait = { x: 195, y: 240, width: 90, height: 160 }
    expect(snapCanvasMedia(portrait, [target], 1).offset).toEqual({ x: 5, y: 0 })
    expect(snapCanvasMedia({ ...portrait, y: 800 }, [target], 1).guides).toEqual([])
  })
})
