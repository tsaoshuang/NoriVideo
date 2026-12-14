import { EventEmitter } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const spawnCalls: Array<{ command: string; args: string[] }> = []

vi.mock('node:child_process', () => ({
  spawn: vi.fn((command: string, args: string[]) => {
    spawnCalls.push({ command, args: [...args] })
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
      kill: () => void
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = vi.fn()

    queueMicrotask(async () => {
      if (command.includes('ffprobe')) {
        const isAudioProbe = args.includes('a')
        const payload = isAudioProbe
          ? 'audio\n'
          : JSON.stringify({
            streams: [
              { codec_type: 'video', width: 720, height: 1280, avg_frame_rate: '30/1', duration: '4.0' },
              { codec_type: 'audio', duration: '4.0' },
            ],
            format: { duration: '4.0' },
          })
        child.stdout.emit('data', Buffer.from(payload))
        child.emit('close', 0)
        return
      }
      // Fake ffmpeg output file at the final argument so readFile succeeds
      const outputPath = args[args.length - 1]
      if (outputPath && !outputPath.startsWith('-')) {
        await writeFile(outputPath, Buffer.from('fake-mp4-bytes')).catch(() => undefined)
      }
      child.emit('close', 0)
    })

    return child
  }),
}))

import {
  buildPlaylistScaleFilter,
  deriveWorkflowExportDimensions,
  renderCanvasPlaylistVideo,
} from '@/lib/canvas/video-operations'

describe('workflow playlist adaptive aspect ratio', () => {
  beforeEach(() => {
    spawnCalls.length = 0
  })

  it('defaults buildPlaylistScaleFilter to 1920x1080 @ 30fps for backward compatibility', () => {
    expect(buildPlaylistScaleFilter()).toBe(
      'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,fps=30,format=yuv420p',
    )
  })

  it('supports portrait 9:16 dimensions without 1920x1080 hardcoding and aligns odd values to even', () => {
    const filter = buildPlaylistScaleFilter({ targetWidth: 720, targetHeight: 1280, fps: 30 })
    expect(filter).toContain('scale=720:1280:force_original_aspect_ratio=decrease')
    expect(filter).toContain('pad=720:1280:(ow-iw)/2:(oh-ih)/2:black')
    expect(filter).not.toContain('1920:1080')

    const evenAligned = buildPlaylistScaleFilter({ targetWidth: 495, targetHeight: 863, fps: 24 })
    expect(evenAligned).toContain('scale=496:864:')
    expect(evenAligned).toContain('fps=24')
  })

  it('derives native workflow export dimensions without upscaling 720p or letterboxing portrait clips', () => {
    expect(deriveWorkflowExportDimensions([
      { width: 720, height: 1280 },
      { width: 720, height: 1280 },
    ], '9:16')).toEqual({ width: 720, height: 1280 })

    expect(deriveWorkflowExportDimensions([
      { width: 720, height: 1280 },
      { width: 1080, height: 1920 },
    ], '9:16')).toEqual({ width: 1080, height: 1920 })

    expect(deriveWorkflowExportDimensions([
      { width: 496, height: 864 },
    ], '9:16')).toEqual({ width: 496, height: 864 })

    expect(deriveWorkflowExportDimensions([
      { width: 2160, height: 3840 },
    ], '9:16')).toEqual({ width: 1080, height: 1920 })

    expect(deriveWorkflowExportDimensions([
      { width: 1280, height: 720 },
    ], '16:9')).toEqual({ width: 1280, height: 720 })

    expect(deriveWorkflowExportDimensions([], '9:16')).toEqual({ width: 720, height: 1280 })
  })

  it('passes portrait 720:1280 ffmpeg filter when options specify targetWidth/targetHeight', async () => {
    const result = await renderCanvasPlaylistVideo(
      [
        { body: Buffer.from('clip-1'), trimStartMs: 0, trimEndMs: 4_000 },
        { body: Buffer.from('clip-2'), trimStartMs: 0, trimEndMs: 4_000 },
      ],
      undefined,
      { targetWidth: 720, targetHeight: 1280, fps: 30 },
    )

    expect(result.body.byteLength).toBeGreaterThan(0)
    const normalizeCalls = spawnCalls.filter(
      (call) => !call.command.includes('ffprobe') && call.args.includes('-vf'),
    )
    expect(normalizeCalls.length).toBe(2)
    for (const call of normalizeCalls) {
      const vfArg = call.args[call.args.indexOf('-vf') + 1]
      expect(vfArg).toContain('scale=720:1280:force_original_aspect_ratio=decrease')
      expect(vfArg).toContain('pad=720:1280:(ow-iw)/2:(oh-ih)/2:black')
      expect(vfArg).not.toContain('1920:1080')
    }
  })

  it('keeps legacy 1920:1080 ffmpeg filter when options are omitted', async () => {
    await renderCanvasPlaylistVideo([
      { body: Buffer.from('clip-1'), trimStartMs: 0, trimEndMs: 3_000 },
    ])

    const normalizeCalls = spawnCalls.filter(
      (call) => !call.command.includes('ffprobe') && call.args.includes('-vf'),
    )
    expect(normalizeCalls.length).toBe(1)
    const vfArg = normalizeCalls[0].args[normalizeCalls[0].args.indexOf('-vf') + 1]
    expect(vfArg).toContain('scale=1920:1080:force_original_aspect_ratio=decrease')
    expect(vfArg).toContain('pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black')
  })
})
