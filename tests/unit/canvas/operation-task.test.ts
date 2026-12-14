import { describe, expect, it } from 'vitest'
import {
  buildCanvasOperationDedupeKey,
  listCanvasOperationEngines,
  parseCanvasAsyncOperationInput,
  parseCanvasOperationTaskPayload,
  serializeCanvasOperationTask,
  type CanvasOperationTaskPayload,
} from '@/lib/canvas/operation-task'

describe('canvas asynchronous operation contract', () => {
  it('publishes local defaults without pretending regular generation models are processing engines', () => {
    const engines = listCanvasOperationEngines()
    expect(engines).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'superresolve', engineKey: 'local-sharp', modelKey: 'local-sharp', isDefault: true }),
      expect.objectContaining({ operation: 'video_superresolve', engineKey: 'local-ffmpeg', modelKey: 'local-ffmpeg', isDefault: true }),
      expect.objectContaining({ operation: 'subtitle_erase', engineKey: 'local-ffmpeg', modelKey: 'local-ffmpeg', isDefault: true }),
      expect.objectContaining({ operation: 'video_edit', engineKey: 'nori::norivideo2.5', modelKey: 'nori::norivideo2.5', isDefault: true }),
      expect.objectContaining({
        operation: 'audio_extract',
        engineKey: 'local-ffmpeg',
        modelKey: 'local-ffmpeg',
        isDefault: true,
        capabilities: { formats: ['mp3'], timelineSelection: true, billed: false },
      }),
    ]))
    expect(engines.find((engine) => engine.operation === 'video_edit')?.capabilities)
      .toMatchObject({ maxSegmentSeconds: 30 })

    expect(parseCanvasAsyncOperationInput({ operation: 'superresolve', scale: 2 })).toEqual({
      operation: 'superresolve',
      engineKey: 'local-sharp',
      modelKey: 'local-sharp',
      parameters: { scale: 2 },
    })
    expect(() => parseCanvasAsyncOperationInput({
      operation: 'superresolve',
      scale: 2,
      modelKey: 'ark::seedream',
    })).toThrow('不支持')
  })

  it('normalizes video parameters and creates stable dedupe keys', () => {
    const parsed = parseCanvasAsyncOperationInput({
      operation: 'subtitle_erase',
      modelKey: 'local-ffmpeg',
      mode: 'subtitle',
      region: { x: 0.1, y: 0.2, width: 0.7, height: 0.25 },
    })
    expect(parsed.parameters).toEqual({
      mode: 'subtitle',
      region: { x: 0.1, y: 0.5, width: 0.7, height: 0.25 },
    })

    const payload: CanvasOperationTaskPayload = {
      canvasId: 'canvas-1',
      sourceNodeId: 'node-1',
      sourceStorageKey: 'video/source.mp4',
      sourceTitle: '源视频',
      operation: parsed.operation,
      engineKey: parsed.engineKey,
      modelKey: parsed.modelKey,
      parameters: parsed.parameters,
      retryOf: null,
    }
    expect(parseCanvasOperationTaskPayload(payload)).toEqual(payload)
    expect(buildCanvasOperationDedupeKey(payload)).toBe(buildCanvasOperationDedupeKey({ ...payload }))
  })

  it('parses a local timeline-selected audio extraction without accepting generation models', () => {
    expect(parseCanvasAsyncOperationInput({
      operation: 'audio_extract',
      startMs: 500,
      endMs: 2_500,
    })).toEqual({
      operation: 'audio_extract',
      engineKey: 'local-ffmpeg',
      modelKey: 'local-ffmpeg',
      parameters: { startMs: 500, endMs: 2_500 },
    })
    expect(() => parseCanvasAsyncOperationInput({
      operation: 'audio_extract',
      startMs: 3_000,
      endMs: 2_000,
    })).toThrow('区间无效')
    expect(() => parseCanvasAsyncOperationInput({
      operation: 'audio_extract',
      startMs: 0,
      endMs: 2_000,
      modelKey: 'ark::seedream',
    })).toThrow('不支持')
  })

  it('normalizes video edit segments and rejects invalid or oversized ranges', () => {
    expect(parseCanvasAsyncOperationInput({
      operation: 'video_edit',
      prompt: '把背景换成黄昏',
      startMs: 1_000,
      endMs: 5_500,
      generateAudio: false,
    })).toEqual({
      operation: 'video_edit',
      engineKey: 'nori::norivideo2.5',
      modelKey: 'nori::norivideo2.5',
      parameters: {
        prompt: '把背景换成黄昏',
        startMs: 1_000,
        endMs: 5_500,
        generateAudio: false,
        references: [],
      },
    })
    expect(() => parseCanvasAsyncOperationInput({
      operation: 'video_edit',
      prompt: '裁剪',
      startMs: 0,
      endMs: 2_000,
    })).toThrow('至少需要 4 秒')
    expect(() => parseCanvasAsyncOperationInput({
      operation: 'video_edit',
      prompt: '裁剪',
      startMs: 0,
      endMs: 31_000,
    })).toThrow('最多支持 30 秒')
  })

  it('keeps materialId-backed image/audio references and drops raw unverified URLs (ADM-024)', () => {
    const parsed = parseCanvasAsyncOperationInput({
      operation: 'video_edit',
      prompt: '参考图片替换背景',
      startMs: 0,
      endMs: 4_000,
      references: [
        { id: 'ref-1', title: '参考图', type: 'image', materialId: 'm-1', url: '' },
        { id: 'ref-2', title: '参考音', type: 'audio', materialId: 'm-2', url: 'https://example.com/a.mp3' },
        { id: 'ref-raw-url-only', title: '外部链接', type: 'audio', url: 'https://evil.example.com/ssrf.mp3' },
        { id: 'broken', title: '' },
      ],
    })
    expect(parsed.parameters.references).toEqual([
      { id: 'ref-1', title: '参考图', type: 'image', materialId: 'm-1' },
      { id: 'ref-2', title: '参考音', type: 'audio', materialId: 'm-2' },
    ])
  })

  it('serializes progress, failure reason and allowed actions without exposing source storage keys', () => {
    const payload: CanvasOperationTaskPayload = {
      canvasId: 'canvas-1',
      sourceNodeId: 'node-1',
      sourceStorageKey: 'private/source.jpg',
      sourceTitle: '源图',
      operation: 'superresolve',
      engineKey: 'local-sharp',
      modelKey: 'local-sharp',
      parameters: { scale: 2 },
    }
    const serialized = serializeCanvasOperationTask({
      id: 'task-1',
      type: 'canvas_image_operation',
      status: 'failed',
      progress: 32,
      attempt: 1,
      maxAttempts: 1,
      payload: { ...payload, stage: 'canvas_operation_process' },
      result: null,
      errorCode: 'INTERNAL_ERROR',
      errorMessage: 'sharp failed',
      queuedAt: new Date('2026-07-17T00:00:00.000Z'),
      startedAt: new Date('2026-07-17T00:00:01.000Z'),
      finishedAt: new Date('2026-07-17T00:00:02.000Z'),
      updatedAt: new Date('2026-07-17T00:00:02.000Z'),
    })
    expect(serialized).toMatchObject({
      id: 'task-1',
      operation: 'superresolve',
      engineKey: 'local-sharp',
      progress: 32,
      stage: 'canvas_operation_process',
      canCancel: false,
      canRetry: true,
      error: { code: 'INTERNAL_ERROR', message: 'sharp failed' },
    })
    expect(serialized).not.toHaveProperty('sourceStorageKey')
  })
})
