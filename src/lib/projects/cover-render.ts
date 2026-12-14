import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { downloadObjectToFile, getObjectBuffer, objectExists } from '@/lib/storage'
import { canvasThumbnailKey } from '@/lib/media/thumbnail'
import { videoPosterKey } from '@/lib/media/video-poster'
import { assertValidVideoContainerFile } from '@/lib/mp/release/transcode'

const run = promisify(execFile)
const limits = { limitInputPixels: 40_000_000, failOn: 'error' as const }
export async function thumbnail(input: Buffer | string) {
  const source = sharp(input, limits)
  const meta = await source.metadata()
  if (!['webp', 'jpeg', 'png', 'avif', 'heif'].includes(meta.format || '')) throw new Error('Unsupported image')
  const image = source.rotate()
  const portrait =
    meta.orientation && meta.orientation >= 5 ? meta.width > meta.height : meta.height > meta.width
  const base = image.clone().resize(480, 270, { fit: 'cover', position: portrait ? 'centre' : 'attention' })
  if (portrait) {
    const inset = await image.resize(480, 270, { fit: 'inside' }).png().toBuffer()
    base
      .blur(15)
      .modulate({ brightness: 0.67 })
      .composite([{ input: inset, gravity: 'centre' }])
  }
  return base.webp({ quality: 82 }).toBuffer()
}

export async function frameScore(bytes: Buffer) {
  const pixels = await sharp(bytes, limits).resize(96, 54, { fit: 'fill' }).greyscale().raw().toBuffer()
  let sum = 0,
    squares = 0,
    edges = 0
  for (let i = 0; i < pixels.length; i++) {
    const v = pixels[i]
    sum += v
    squares += v * v
    if (i % 96) edges += Math.abs(v - pixels[i - 1])
    if (i >= 96) edges += Math.abs(v - pixels[i - 96])
  }
  const mean = sum / pixels.length,
    contrast = Math.sqrt(Math.max(0, squares / pixels.length - mean * mean))
  if (mean < 12 || mean > 244 || contrast < 6) return -Infinity
  return contrast + (2 * edges) / pixels.length - Math.abs(mean - 124) * 0.16
}

export async function bestFrame(path: string, signal = AbortSignal.timeout(30000)) {
  await assertValidVideoContainerFile(path)
  const opts = {
    signal,
    timeout: 7000,
    killSignal: 'SIGKILL' as const,
    maxBuffer: 2_000_000,
    encoding: 'buffer' as const,
  }
  const input = [
    '-v',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-format_whitelist',
    'mov,matroska,webm,avi,mpegts,mpeg,flv',
  ]
  const probe = await run(
    process.env.FFPROBE_PATH || 'ffprobe',
    [...input, '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    opts,
  )
  const seconds = Number(probe.stdout.toString().trim())
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Invalid duration')
  let best: Buffer | undefined,
    max = -Infinity
  for (const part of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    if (signal.aborted) break
    const frame = await run(
      process.env.FFMPEG_PATH || 'ffmpeg',
      [
        ...input,
        '-nostdin',
        '-threads',
        '1',
        '-ss',
        String(part * seconds),
        '-i',
        path,
        '-an',
        '-frames:v',
        '1',
        '-vf',
        'scale=720:720:force_original_aspect_ratio=decrease',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        'pipe:1',
      ],
      opts,
    ).catch(() => null)
    if (!frame?.stdout.length) continue
    const score = await frameScore(frame.stdout)
    if (score > max) {
      max = score
      best = frame.stdout
    }
  }
  if (!best) throw new Error('No usable video frame')
  return best
}

export async function existingPoster(key: string) {
  const poster = videoPosterKey(key, 480)
  if (!(await objectExists(poster))) return null
  const data = await getObjectBuffer(poster)
  return (await frameScore(data)) > -Infinity ? thumbnail(data) : null
}

export async function renderSource(key: string, video: boolean) {
  if (!video) {
    const cached = canvasThumbnailKey(key, 480)
    try {
      if (await objectExists(cached)) return await thumbnail(await getObjectBuffer(cached))
    } catch {
      /* Missing or invalid derivative. Try the authorized original. */
    }
  }
  const dir = await mkdtemp(join(tmpdir(), 'nori-cover-'))
  const file = join(dir, 'source.bin')
  const limit = (video ? 256 : 32) * 1024 * 1024
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
  const monitor = setInterval(() => {
    void stat(file)
      .then((info) => {
        if (info.size > limit) controller.abort()
      })
      .catch(() => undefined)
  }, 250)
  try {
    const { sizeBytes } = await downloadObjectToFile(key, file, signal)
    signal.throwIfAborted()
    if (sizeBytes > limit) throw new Error('Source too large')
    return await thumbnail(video ? await bestFrame(file, signal) : file)
  } finally {
    clearInterval(monitor)
    await rm(dir, { force: true, recursive: true })
  }
}
