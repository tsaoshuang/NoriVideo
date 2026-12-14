import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const VIDEO_OPERATION_TIMEOUT_MS = 15 * 60 * 1_000
const MAX_OUTPUT_LOG = 16_000
const MAX_OUTPUT_EDGE = 4_096

export type CanvasVideoRegion = {
  x: number
  y: number
  width: number
  height: number
}

export type CanvasVideoInfo = {
  width: number
  height: number
  duration: number
  fps: number
}

export type CanvasVideoResult = CanvasVideoInfo & {
  body: Buffer
  enhanced?: boolean
  subtitlesBurned?: boolean
  warning?: string
}

export type CanvasVideoOperationHooks = {
  /** Called periodically while ffmpeg is running. Throw to terminate the child process. */
  assertActive?: () => Promise<void>
  /** Receives normalized media progress in the inclusive 0..1 range. */
  onProgress?: (progress: number) => Promise<void> | void
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function even(value: number) {
  const rounded = Math.max(2, Math.round(value))
  return rounded % 2 === 0 ? rounded : rounded - 1
}

function evenUp(value: number) {
  const rounded = Math.max(2, Math.ceil(value))
  const aligned = rounded % 2 === 0 ? rounded : rounded + 1
  return Math.min(MAX_OUTPUT_EDGE, aligned)
}

function parseRate(value: unknown) {
  if (typeof value !== 'string') return 0
  const [rawNumerator, rawDenominator = '1'] = value.split('/')
  const numerator = Number(rawNumerator)
  const denominator = Number(rawDenominator)
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0
  return numerator / denominator
}

export function normalizeCanvasVideoRegion(
  value: CanvasVideoRegion,
  mode: 'subtitle' | 'text' = 'subtitle',
): CanvasVideoRegion {
  const values = [value.x, value.y, value.width, value.height]
  if (values.some((item) => !finite(item))) throw new Error('去字幕区域格式无效')
  const x = Math.max(0, Math.min(0.98, value.x))
  const minimumY = mode === 'subtitle' ? 0.5 : 0
  const y = Math.max(minimumY, Math.min(0.98, value.y))
  const width = Math.max(0.02, Math.min(1 - x, value.width))
  const height = Math.max(0.02, Math.min(1 - y, value.height))
  if (width < 0.02 || height < 0.02) throw new Error('去字幕区域过小')
  return { x, y, width, height }
}

function run(binary: string, args: string[], options?: {
  timeoutMs?: number
  durationSeconds?: number
  hooks?: CanvasVideoOperationHooks
}) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let progressBuffer = ''
    let settled = false
    let checkingActive = false
    let lastProgressAt = 0
    const timeoutMs = options?.timeoutMs ?? VIDEO_OPERATION_TIMEOUT_MS

    const cleanup = () => {
      clearTimeout(timer)
      if (activeTimer) clearInterval(activeTimer)
    }
    const fail = (error: unknown, kill = false) => {
      if (settled) return
      settled = true
      cleanup()
      if (kill && child.exitCode === null) child.kill('SIGKILL')
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    const succeed = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(stderr)
    }
    const timer = setTimeout(() => {
      fail(new Error('视频处理超时，请缩短视频后重试'), true)
    }, timeoutMs)

    const activeTimer = options?.hooks?.assertActive
      ? setInterval(() => {
        if (checkingActive || settled) return
        checkingActive = true
        void options.hooks?.assertActive?.()
          .catch((error) => fail(error, true))
          .finally(() => { checkingActive = false })
      }, 1_500)
      : null

    child.stderr.on('data', (chunk: Buffer) => {
      const value = chunk.toString('utf8')
      stderr = `${stderr}${value}`.slice(-MAX_OUTPUT_LOG)
      if (!options?.hooks?.onProgress || !options.durationSeconds || options.durationSeconds <= 0) return

      progressBuffer = `${progressBuffer}${value}`.slice(-2_000)
      const matches = Array.from(progressBuffer.matchAll(/out_time_(?:us|ms)=(\d+)/g))
      const latest = matches.at(-1)?.[1]
      if (!latest) return
      const now = Date.now()
      if (now - lastProgressAt < 750) return
      lastProgressAt = now
      const elapsedSeconds = Number(latest) / 1_000_000
      const ratio = Math.max(0, Math.min(1, elapsedSeconds / options.durationSeconds))
      void Promise.resolve(options.hooks.onProgress(ratio)).catch(() => undefined)
    })
    child.once('error', (error) => {
      fail(error)
    })
    child.once('close', (code) => {
      if (code === 0) succeed()
      else fail(new Error(stderr.trim().split('\n').slice(-6).join('\n') || `视频处理失败（${code ?? 'unknown'}）`))
    })
  })
}

export type CanvasProbedMedia = {
  video: { width: number; height: number; fps: number } | null
  audio: boolean
  duration: number
}

export async function probeStreams(filePath: string): Promise<CanvasProbedMedia> {
  const ffprobe = process.env.FFPROBE_PATH?.trim() || 'ffprobe'
  const output: string[] = []
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffprobe, [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,width,height,avg_frame_rate:format=duration',
      '-of', 'json',
      filePath,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('读取媒体信息超时'))
    }, 30_000)
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || '无法读取媒体信息'))
    })
  })
  const payload = JSON.parse(output.join('')) as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }>
    format?: { duration?: string }
  }
  const streams = payload.streams || []
  const videoStream = streams.find((stream) => stream.codec_type === 'video')
  const width = Number(videoStream?.width)
  const height = Number(videoStream?.height)
  const duration = Number(payload.format?.duration)
  return {
    video: videoStream && Number.isFinite(width) && Number.isFinite(height) && width >= 2 && height >= 2
      ? { width, height, fps: parseRate(videoStream.avg_frame_rate) }
      : null,
    audio: streams.some((stream) => stream.codec_type === 'audio'),
    duration: Number.isFinite(duration) ? duration : 0,
  }
}

async function probeFile(filePath: string): Promise<CanvasVideoInfo> {
  const media = await probeStreams(filePath)
  if (!media.video) throw new Error('视频尺寸无效')
  return {
    ...media.video,
    duration: media.duration,
  }
}

async function fileHasAudio(filePath: string) {
  const ffprobe = process.env.FFPROBE_PATH?.trim() || 'ffprobe'
  return await new Promise<boolean>((resolve, reject) => {
    const child = spawn(ffprobe, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', filePath,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('读取视频音轨超时')) }, 30_000)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Boolean(stdout.trim()))
      else reject(new Error(stderr.trim() || '无法读取视频音轨'))
    })
  })
}

async function withVideoFiles<T>(
  input: Buffer,
  task: (inputPath: string, outputPath: string) => Promise<T>,
  extension: 'mp4' | 'mp3' = 'mp4',
) {
  const directory = await mkdtemp(path.join(tmpdir(), 'nori-canvas-video-'))
  const inputPath = path.join(directory, 'input.mp4')
  const outputPath = path.join(directory, `output.${extension}`)
  try {
    await writeFile(inputPath, input)
    const value = await task(inputPath, outputPath)
    const output = await readFile(outputPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return input
      throw error
    })
    return { value, output }
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

export type CanvasAudioExtractRange = {
  startMs: number
  endMs: number
}

export type CanvasAudioExtractionResult = {
  body: Buffer
  duration: number
}

/**
 * Validate a timeline selection before it reaches ffmpeg. When the source
 * duration is known, an end beyond the media is clamped instead of failing;
 * a start at or beyond the end is always rejected.
 */
export function normalizeCanvasAudioExtractRange(
  range: CanvasAudioExtractRange,
  durationSeconds?: number,
): { startMs: number; endMs: number; durationSeconds: number } {
  const { startMs, endMs } = range
  if (!finite(startMs) || !finite(endMs) || startMs < 0 || endMs <= startMs) {
    throw new Error('音频提取区间无效，请重新选择起点和终点')
  }
  const sourceDurationMs = finite(durationSeconds) && durationSeconds > 0
    ? Math.round(durationSeconds * 1_000)
    : null
  if (sourceDurationMs !== null && startMs >= sourceDurationMs) {
    throw new Error('音频提取起点超出视频时长')
  }
  const resolvedEndMs = sourceDurationMs !== null ? Math.min(endMs, sourceDurationMs) : endMs
  const selectionMs = resolvedEndMs - startMs
  if (selectionMs < 100) throw new Error('音频提取区间过短，请至少选择 0.1 秒')
  return {
    startMs,
    endMs: resolvedEndMs,
    durationSeconds: selectionMs / 1_000,
  }
}

/** Extract the selected timeline range as a local MP3 track without model billing. */
export async function extractCanvasVideoAudio(
  input: Buffer,
  range: CanvasAudioExtractRange,
  hooks?: CanvasVideoOperationHooks,
): Promise<CanvasAudioExtractionResult> {
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const processed = await withVideoFiles(input, async (inputPath, outputPath) => {
    const media = await probeStreams(inputPath)
    if (!media.video) throw new Error('源文件不包含视频画面，无法按时间线提取音频')
    if (!media.audio) throw new Error('源视频没有音轨，无法提取音频')
    const selection = normalizeCanvasAudioExtractRange(range, media.duration)
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', (selection.startMs / 1_000).toFixed(3),
      '-t', selection.durationSeconds.toFixed(3),
      '-i', inputPath,
      '-vn',
      '-map', '0:a:0',
      '-c:a', 'libmp3lame', '-q:a', '2',
      '-movflags', '+faststart',
      '-progress', 'pipe:2', '-nostats',
      outputPath,
    ], { durationSeconds: selection.durationSeconds, hooks })
    const output = await probeStreams(outputPath)
    return { duration: output.duration || selection.durationSeconds }
  }, 'mp3')
  return {
    body: processed.output,
    duration: processed.value.duration,
  }
}

export type CanvasPlaylistRenderInput = {
  body?: Buffer
  filePath?: string
  trimStartMs: number
  trimEndMs: number
}

export type CanvasPlaylistRenderOptions = {
  targetWidth?: number
  targetHeight?: number
  fps?: number
  subtitleSrtPath?: string
}

export function buildPlaylistScaleFilter(
  options?: Pick<CanvasPlaylistRenderOptions, 'targetWidth' | 'targetHeight' | 'fps'>,
): string {
  const width = finite(options?.targetWidth) && options.targetWidth >= 2 ? evenUp(options.targetWidth) : 1920
  const height = finite(options?.targetHeight) && options.targetHeight >= 2 ? evenUp(options.targetHeight) : 1080
  const fps = finite(options?.fps) && options.fps >= 1 && options.fps <= 120 ? Math.round(options.fps) : 30
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps},format=yuv420p`
}

export function deriveWorkflowExportDimensions(
  probes: ReadonlyArray<{ width: number; height: number }>,
  aspectRatio?: string | null,
): { width: number; height: number } {
  const valid = probes.filter((p) => finite(p.width) && finite(p.height) && p.width >= 2 && p.height >= 2)
  const ratio = (aspectRatio || '').trim().toLowerCase()
  const isPortrait = ratio === '9:16' || ratio === '3:4'
  const isLandscape = ratio === '16:9' || ratio === '4:3' || ratio === '21:9'
  const isSquare = ratio === '1:1'

  const orientationMatched = isPortrait
    ? valid.filter((p) => p.height >= p.width)
    : isLandscape
      ? valid.filter((p) => p.width >= p.height)
      : isSquare
        ? valid.filter((p) => Math.abs(p.width - p.height) <= Math.max(p.width, p.height) * 0.15)
        : valid

  const pool = orientationMatched.length > 0 ? orientationMatched : valid
  if (pool.length === 0) {
    if (ratio === '9:16') return { width: 720, height: 1280 }
    if (ratio === '3:4') return { width: 720, height: 960 }
    if (ratio === '1:1') return { width: 720, height: 720 }
    if (ratio === '4:3') return { width: 960, height: 720 }
    if (ratio === '21:9') return { width: 1680, height: 720 }
    return { width: 1280, height: 720 }
  }

  let best = pool[0]
  let bestArea = best.width * best.height
  for (const item of pool.slice(1)) {
    const area = item.width * item.height
    if (area > bestArea) {
      best = item
      bestArea = area
    }
  }

  const maxW = best.height > best.width ? 1080 : best.width === best.height ? 1080 : 1920
  const maxH = best.height > best.width ? 1920 : best.width === best.height ? 1080 : 1080
  const scale = Math.min(1, maxW / best.width, maxH / best.height)
  return {
    width: evenUp(best.width * scale),
    height: evenUp(best.height * scale),
  }
}

function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
}

export async function extractVideoFirstFrameJpg(
  inputFilePath: string,
  outputJpgPath: string,
): Promise<boolean> {
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  try {
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inputFilePath,
      '-frames:v', '1',
      '-q:v', '3',
      outputJpgPath,
    ], { timeoutMs: 30_000 })
    return true
  } catch {
    return false
  }
}

/** Normalize every clip, fill missing audio with silence, then concatenate losslessly. */
export async function renderCanvasPlaylistVideo(
  clips: CanvasPlaylistRenderInput[],
  hooks?: CanvasVideoOperationHooks,
  options?: CanvasPlaylistRenderOptions,
): Promise<CanvasVideoResult> {
  if (!clips.length) throw new Error('播放列表为空')
  const directory = await mkdtemp(path.join(tmpdir(), 'nori-canvas-playlist-'))
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const normalizedPaths: string[] = []
  const totalSeconds = clips.reduce((sum, clip) => sum + Math.max(0, clip.trimEndMs - clip.trimStartMs) / 1_000, 0)
  const scaleFilter = buildPlaylistScaleFilter(options)
  try {
    for (let index = 0; index < clips.length; index += 1) {
      await hooks?.assertActive?.()
      const clip = clips[index]
      const durationSeconds = Math.max(0.034, (clip.trimEndMs - clip.trimStartMs) / 1_000)
      let inputPath: string
      if (clip.filePath) {
        inputPath = clip.filePath
      } else if (clip.body) {
        inputPath = path.join(directory, `source-${index}.mp4`)
        await writeFile(inputPath, clip.body)
      } else {
        throw new Error(`片段 #${index + 1} 缺少视频内容`)
      }
      const outputPath = path.join(directory, `clip-${String(index).padStart(4, '0')}.mp4`)
      const hasAudio = await fileHasAudio(inputPath)
      const baseArgs = [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-ss', (clip.trimStartMs / 1_000).toFixed(3), '-t', durationSeconds.toFixed(3), '-i', inputPath,
      ]
      if (!hasAudio) baseArgs.push('-f', 'lavfi', '-t', durationSeconds.toFixed(3), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
      baseArgs.push(
        '-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0',
        '-vf', scaleFilter,
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-shortest', '-movflags', '+faststart',
        '-progress', 'pipe:2', '-nostats', outputPath,
      )
      await run(ffmpeg, baseArgs, {
        durationSeconds,
        hooks: {
          assertActive: hooks?.assertActive,
          onProgress: hooks?.onProgress
            ? async (ratio) => await hooks.onProgress?.((index + ratio) / clips.length * 0.85)
            : undefined,
        },
      })
      normalizedPaths.push(outputPath)
    }

    const concatPath = path.join(directory, 'concat.txt')
    const stitchedPath = path.join(directory, 'output.mp4')
    await writeFile(concatPath, normalizedPaths.map((entry) => `file '${entry.replace(/'/g, "'\\''")}'`).join('\n'))
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', concatPath,
      '-c', 'copy', '-movflags', '+faststart',
      '-progress', 'pipe:2', '-nostats', stitchedPath,
    ], {
      durationSeconds: totalSeconds,
      hooks: {
        assertActive: hooks?.assertActive,
        onProgress: hooks?.onProgress
          ? async (ratio) => await hooks.onProgress?.(0.85 + ratio * (options?.subtitleSrtPath ? 0.08 : 0.15))
          : undefined,
      },
    })

    let finalPath = stitchedPath
    let subtitlesBurned: boolean | undefined
    let warning: string | undefined

    if (options?.subtitleSrtPath) {
      const burnedPath = path.join(directory, 'output-subtitled.mp4')
      const escapedSrt = escapeFfmpegFilterPath(options.subtitleSrtPath)
      const forceStyle = 'FontName=Noto Sans CJK SC,FontSize=18,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,MarginV=42'
      try {
        await run(ffmpeg, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-i', stitchedPath,
          '-vf', `subtitles='${escapedSrt}':charenc=UTF-8:force_style='${forceStyle}'`,
          '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
          '-c:a', 'copy',
          '-movflags', '+faststart',
          '-progress', 'pipe:2', '-nostats', burnedPath,
        ], {
          durationSeconds: totalSeconds,
          hooks: {
            assertActive: hooks?.assertActive,
            onProgress: hooks?.onProgress ? async (ratio) => await hooks.onProgress?.(0.93 + ratio * 0.07) : undefined,
          },
        })
        finalPath = burnedPath
        subtitlesBurned = true
      } catch {
        subtitlesBurned = false
        warning = '当前渲染环境缺少字幕烧录字体或组件，已导出无烧录字幕的完整成片（可在剪映工程包或分镜包中获取独立 SRT 字幕）'
      }
    }

    const [info, body] = await Promise.all([probeFile(finalPath), readFile(finalPath)])
    await hooks?.onProgress?.(1)
    return {
      ...info,
      body,
      ...(subtitlesBurned !== undefined ? { subtitlesBurned } : {}),
      ...(warning ? { warning } : {}),
    }
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Cut an exact frame-accurate segment between the selected start and end frames. */
export async function trimCanvasVideo(
  input: Buffer,
  options: { startMs: number; endMs: number },
  hooks?: CanvasVideoOperationHooks,
): Promise<CanvasVideoResult> {
  const durationSeconds = Math.max(0.034, (options.endMs - options.startMs) / 1_000)
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const processed = await withVideoFiles(input, async (inputPath, outputPath) => {
    const hasAudio = await fileHasAudio(inputPath)
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', (options.startMs / 1_000).toFixed(3),
      '-t', durationSeconds.toFixed(3),
      '-i', inputPath,
      '-map', '0:v:0',
      ...(hasAudio ? ['-map', '0:a:0'] : []),
      '-vf', 'format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
      '-movflags', '+faststart',
      '-progress', 'pipe:2', '-nostats',
      outputPath,
    ], { durationSeconds, hooks })
    return await probeFile(outputPath)
  })
  return { ...processed.value, body: processed.output }
}

export async function eraseCanvasVideoRegion(
  input: Buffer,
  regionInput: CanvasVideoRegion,
  mode: 'subtitle' | 'text' = 'subtitle',
  hooks?: CanvasVideoOperationHooks,
): Promise<CanvasVideoResult> {
  const region = normalizeCanvasVideoRegion(regionInput, mode)
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const processed = await withVideoFiles(input, async (inputPath, outputPath) => {
    const source = await probeFile(inputPath)
    // FFmpeg delogo requires at least a 1px border outside the logo box on all sides.
    const maxX = Math.max(1, source.width - 3)
    const maxY = Math.max(1, source.height - 3)
    const x = Math.max(1, Math.min(maxX, even(source.width * region.x)))
    const y = Math.max(1, Math.min(maxY, even(source.height * region.y)))
    const width = Math.max(2, Math.min(source.width - 1 - x, even(source.width * region.width)))
    const height = Math.max(2, Math.min(source.height - 1 - y, even(source.height * region.height)))
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inputPath,
      '-vf', `delogo=x=${x}:y=${y}:w=${width}:h=${height}:show=0`,
      '-map', '0:v:0', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      '-progress', 'pipe:2', '-nostats',
      outputPath,
    ], { durationSeconds: source.duration, hooks })
    return await probeFile(outputPath)
  })
  return { ...processed.value, body: processed.output }
}

export async function enhanceCanvasVideo(
  input: Buffer,
  options: { target: '2x' | '720p' | '1080p' | '2k' | '4k'; interpolate?: boolean; allowNoop?: boolean },
  hooks?: CanvasVideoOperationHooks,
): Promise<CanvasVideoResult> {
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  let noop = false
  const processed = await withVideoFiles(input, async (inputPath, outputPath) => {
    const source = await probeFile(inputPath)
    const targetHeights = { '720p': 720, '1080p': 1080, '2k': 1_440, '4k': 2_160 } as const
    const requestedHeight = options.target === '2x'
      ? source.height * 2
      : targetHeights[options.target]
    const scale = Math.min(
      Math.max(1, requestedHeight / source.height),
      MAX_OUTPUT_EDGE / source.width,
      MAX_OUTPUT_EDGE / source.height,
    )
    if (scale <= 1.001 && !options.interpolate) {
      if (options.allowNoop) {
        noop = true
        return source
      }
      throw new Error('源视频已达到所选清晰度')
    }
    const width = even(source.width * Math.max(1, scale))
    const height = even(source.height * Math.max(1, scale))
    const filters = [
      `scale=${width}:${height}:flags=lanczos`,
      'unsharp=5:5:0.65:5:5:0.0',
    ]
    if (options.interpolate) {
      filters.push('minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1')
    }
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inputPath,
      '-vf', filters.join(','),
      '-map', '0:v:0', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      '-progress', 'pipe:2', '-nostats',
      outputPath,
    ], { durationSeconds: source.duration, hooks })
    return await probeFile(outputPath)
  })
  return { ...processed.value, body: noop ? input : processed.output, enhanced: !noop }
}
