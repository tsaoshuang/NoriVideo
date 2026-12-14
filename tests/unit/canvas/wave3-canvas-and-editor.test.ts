import { describe, expect, it } from 'vitest'
import { applyCanvasOperationsToDocument } from '@/features/canvas/state/canvas-operations'
import { canvasPlaylistFingerprint, resolveCanvasPlaylistItems } from '@/lib/canvas/playlist'
import { calculateTimelineDuration, computeClipPositions } from '@/features/video-editor/utils/time-utils'
import type { VideoClip } from '@/features/video-editor/types/editor.types'

describe('Wave 3 canvas and video editor logic fixes', () => {
  it('skips edge.add operations targeting missing or deleted nodes', () => {
    const baseDoc = {
      expectedRevision: 1,
      clientId: 'client-1',
      changeSummary: 'init',
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        { id: 'n1', canvasId: 'c1', type: 'image', position: { x: 0, y: 0 }, size: { width: 200, height: 200 }, data: {} },
      ],
      edges: [],
    }
    const next = applyCanvasOperationsToDocument(
      baseDoc as never,
      [
        {
          type: 'edge.add',
          edge: { id: 'e-dangling', sourceNodeId: 'n1', targetNodeId: 'n-deleted', data: {} },
        } as never,
      ],
      'client-1',
      'add edge',
    )
    expect(next.edges).toHaveLength(0)
  })

  it('invalidates playlist fingerprint when a referenced source node changes videoUrl or materialId', () => {
    const items = [
      { id: 'clip-1', sourceNodeId: 'v1', materialId: 'mat-1', title: '镜头 1', videoUrl: 'a.mp4', sourceInMs: 0, sourceOutMs: 3000, durationMs: 3000 },
    ]
    const before = canvasPlaylistFingerprint(
      resolveCanvasPlaylistItems(items, [{ id: 'v1', type: 'video', data: { videoUrl: 'a.mp4', materialId: 'mat-1' } }]),
    )
    const after = canvasPlaylistFingerprint(
      resolveCanvasPlaylistItems(items, [{ id: 'v1', type: 'video', data: { videoUrl: 'b.mp4', materialId: 'mat-2' } }]),
    )
    expect(after).not.toBe(before)
  })

  it('ignores transition.type="none" and clamps zero-duration clips in timeline math', () => {
    const clips: VideoClip[] = [
      { id: 'c1', src: '1.mp4', durationInFrames: 60, transition: { type: 'none', durationInFrames: 15 }, metadata: { panelId: 'p1', storyboardId: 's1' } },
      { id: 'c2', src: '2.mp4', durationInFrames: 60, transition: { type: 'dissolve', durationInFrames: 10 }, metadata: { panelId: 'p2', storyboardId: 's1' } },
      { id: 'c3', src: '3.mp4', durationInFrames: 0, metadata: { panelId: 'p3', storyboardId: 's1' } },
    ]
    expect(calculateTimelineDuration(clips)).toBe(120)
    const positions = computeClipPositions(clips)
    expect(positions.map((clip) => [clip.startFrame, clip.endFrame])).toEqual([
      [0, 60],
      [60, 120],
      [120, 120],
    ])
  })
})
