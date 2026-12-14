import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { logWarn } from '@/lib/logging/core'

const execFileAsync = promisify(execFile)
const DEFAULT_FASTSTART_TIMEOUT_MS = 15_000

/**
 * Inspects top-level ISO BMFF (MP4/MOV) boxes to locate `moov` and `mdat` offsets.
 * Returns null if the buffer does not resemble an ISO BMFF file or cannot be parsed cleanly.
 */
export function inspectMp4AtomOrder(buffer: Buffer): {
  moovOffset: number
  mdatOffset: number
} | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null
  let offset = 0
  let moovOffset = -1
  let mdatOffset = -1
  let sawFtyp = false

  while (offset + 8 <= buffer.length) {
    const size32 = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1')
    let boxSize = size32
    if (size32 === 1) {
      if (offset + 16 > buffer.length) break
      const high = buffer.readUInt32BE(offset + 8)
      const low = buffer.readUInt32BE(offset + 12)
      boxSize = high * 0x100000000 + low
    } else if (size32 === 0) {
      boxSize = buffer.length - offset
    }
    if (!Number.isFinite(boxSize) || boxSize < 8 || offset + boxSize > buffer.length) {
      break
    }
    if (type === 'ftyp') sawFtyp = true
    if (type === 'moov' && moovOffset === -1) moovOffset = offset
    if (type === 'mdat' && mdatOffset === -1) mdatOffset = offset
    offset += boxSize
  }

  if (!sawFtyp && moovOffset === -1 && mdatOffset === -1) return null
  return { moovOffset, mdatOffset }
}

/**
 * Losslessly remuxes an MP4 buffer with `-c copy -movflags +faststart` so the
 * `moov` atom sits ahead of `mdat` for instant browser progressive playback.
 * Never throws: degrades gracefully to the original buffer on any ffmpeg failure.
 */
export async function remuxMp4Faststart(
  buffer: Buffer,
  options?: {
    timeoutMs?: number
    ffmpegPath?: string
  },
): Promise<Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return buffer

  // Fast-path skip if moov is already before mdat (zero spawn overhead).
  const atomOrder = inspectMp4AtomOrder(buffer)
  if (atomOrder && atomOrder.moovOffset >= 0 && (atomOrder.mdatOffset < 0 || atomOrder.moovOffset < atomOrder.mdatOffset)) {
    return buffer
  }

  const ffmpegBin = options?.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg'
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FASTSTART_TIMEOUT_MS
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nori-faststart-'))
  const inputPath = path.join(tempDir, 'input.mp4')
  const outputPath = path.join(tempDir, 'output.mp4')

  try {
    await fs.writeFile(inputPath, buffer)
    await execFileAsync(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-i', inputPath,
        '-c', 'copy',
        '-movflags', '+faststart',
        outputPath,
      ],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
    )
    const remuxed = await fs.readFile(outputPath)
    if (remuxed.length < 16) return buffer
    return remuxed
  } catch (error) {
    logWarn('[MP4Faststart] remux skipped; falling back to original video buffer', {
      sizeBytes: buffer.length,
      error: error instanceof Error ? error.message : String(error),
    })
    return buffer
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
