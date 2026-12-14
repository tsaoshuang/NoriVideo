import { spawn, type ChildProcess } from 'node:child_process'
import { rename, rm, stat } from 'node:fs/promises'

/** Videos longer than 5 minutes enter the smart segmented long-video pipeline. */
export const LONG_VIDEO_THRESHOLD_SEC = 300
/** Target duration per segment (~5 minutes). */
export const TARGET_SEGMENT_DURATION_SEC = 300
/** Total overlap shared across each internal cut boundary (2s before + 2s after = 4s). */
export const SEGMENT_OVERLAP_SEC = 4
/** Search radius around each ideal cut timestamp for a silence/scene boundary. */
export const BOUNDARY_SEARCH_WINDOW_SEC = 35
/** Safety upper bound on supported long-video duration (2 hours; UI advertises 60 min). */
export const MAX_LONG_VIDEO_DURATION_SEC = 7200
/** Target upper size bound for each 480p/1fps segment (well under Gemini 14MB inline cap). */
export const TARGET_SEGMENT_MAX_BYTES = 13 * 1024 * 1024

const FFPROBE_TIMEOUT_MS = 30_000
const SILENCE_DETECT_TIMEOUT_MS = 120_000
const SCENE_PROBE_TIMEOUT_MS = 45_000
const SEGMENT_SLICE_TIMEOUT_MS = 180_000

export interface LocalVideoMetadata {
  durationSec: number
  width: number | null
  height: number | null
  sizeBytes: number
  hasAudio: boolean
}

export interface VideoSegmentPlan {
  /** 0-based segment index. */
  segmentIndex: number
  totalSegments: number
  /** Non-overlapping core ownership start in global seconds. */
  coreStartSec: number
  /** Non-overlapping core ownership end in global seconds. */
  coreEndSec: number
  /** Actual sliced start in global seconds (includes overlap lead-in for index > 0). */
  startSec: number
  /** Actual sliced end in global seconds (includes overlap tail-out for index < N - 1). */
  endSec: number
  /** Actual sliced duration in seconds (`endSec - startSec`). */
  durationSec: number
}

export interface PlanVideoSegmentsOptions {
  targetSegmentSec?: number
  overlapSec?: number
  searchWindowSec?: number
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('LONG_VIDEO_ABORTED: 超长视频解析已取消')
  }
}

function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  captureStdout = false,
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(command, args, {
        stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'pipe'],
      })
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : `${command} spawn failed`,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (ok: boolean, code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ ok, code, stdout, stderr })
    }
    const onAbort = () => {
      child.kill('SIGKILL')
      finish(false, null)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      stderr = `${stderr}\n${command} timed out after ${timeoutMs}ms`.slice(-8192)
      finish(false, null)
    }, timeoutMs)

    if (captureStdout && child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (stdout.length < 512 * 1024) stdout += chunk
      })
    }
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      // Retain full silence/scene logs up to 256 KB; tail-truncate beyond that.
      if (stderr.length < 256 * 1024) {
        stderr += chunk
      } else {
        stderr = `${stderr.slice(-128 * 1024)}${chunk}`
      }
    })
    child.once('error', (err) => {
      stderr = `${stderr}\n${err.message}`.slice(-8192)
      finish(false, null)
    })
    child.once('close', (code) => finish(code === 0, code))
  })
}

/**
 * Pure, deterministic smart segment planner.
 * - For `durationSec <= targetSegmentSec` (default 300s), returns a single segment covering `[0, durationSec]`.
 * - For longer videos, chooses balanced ~5-minute segments, snaps each internal boundary
 *   to the nearest silence/scene-cut candidate within `±searchWindowSec`, and adds
 *   `overlapSec` (default 4s: 2s before + 2s after) across every internal boundary.
 */
export function planVideoSegments(
  durationSec: number,
  candidateBoundaries: readonly number[] = [],
  options: PlanVideoSegmentsOptions = {},
): VideoSegmentPlan[] {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? round2(durationSec) : 0
  if (safeDuration <= 0) return []

  const targetSegmentSec = Math.max(60, options.targetSegmentSec ?? TARGET_SEGMENT_DURATION_SEC)
  const overlapSec = Math.max(0, Math.min(20, options.overlapSec ?? SEGMENT_OVERLAP_SEC))
  const searchWindowSec = Math.max(5, Math.min(Math.floor(targetSegmentSec / 3), options.searchWindowSec ?? BOUNDARY_SEARCH_WINDOW_SEC))

  if (safeDuration <= targetSegmentSec) {
    return [{
      segmentIndex: 0,
      totalSegments: 1,
      coreStartSec: 0,
      coreEndSec: safeDuration,
      startSec: 0,
      endSec: safeDuration,
      durationSec: safeDuration,
    }]
  }

  let segmentCount = Math.max(2, Math.round(safeDuration / targetSegmentSec))
  while (safeDuration / segmentCount > targetSegmentSec + 45) {
    segmentCount += 1
  }

  const sortedCandidates = [...candidateBoundaries]
    .filter((t) => Number.isFinite(t) && t > 5 && t < safeDuration - 5)
    .sort((a, b) => a - b)

  const boundaries: number[] = [0]
  const minSegmentGap = Math.max(30, Math.min(90, safeDuration / (segmentCount * 2)))

  for (let i = 1; i < segmentCount; i += 1) {
    const ideal = (safeDuration * i) / segmentCount
    const prevBoundary = boundaries[boundaries.length - 1]
    const minAllowed = Math.max(prevBoundary + minSegmentGap, ideal - searchWindowSec)
    const maxAllowed = Math.min(safeDuration - minSegmentGap, ideal + searchWindowSec)

    let chosen = ideal
    let bestDistance = Number.POSITIVE_INFINITY
    for (const candidate of sortedCandidates) {
      if (candidate < minAllowed) continue
      if (candidate > maxAllowed) break
      const distance = Math.abs(candidate - ideal)
      if (distance < bestDistance) {
        bestDistance = distance
        chosen = candidate
      }
    }
    boundaries.push(round2(chosen))
  }
  boundaries.push(safeDuration)

  const halfOverlap = overlapSec / 2
  const plans: VideoSegmentPlan[] = []
  const totalSegments = boundaries.length - 1

  for (let idx = 0; idx < totalSegments; idx += 1) {
    const coreStartSec = boundaries[idx]
    const coreEndSec = boundaries[idx + 1]
    const startSec = idx === 0 ? 0 : round2(Math.max(0, coreStartSec - halfOverlap))
    const endSec = idx === totalSegments - 1 ? safeDuration : round2(Math.min(safeDuration, coreEndSec + halfOverlap))
    plans.push({
      segmentIndex: idx,
      totalSegments,
      coreStartSec,
      coreEndSec,
      startSec,
      endSec,
      durationSec: round2(Math.max(1, endSec - startSec)),
    })
  }

  return plans
}

/** Parses `silencedetect` stderr output into silence midpoint timestamps (seconds). */
export function parseSilenceMidpoints(stderr: string): number[] {
  const midpoints: number[] = []
  let pendingStart: number | null = null
  const lines = stderr.split(/\r?\n/)
  for (const line of lines) {
    const startMatch = line.match(/silence_start:\s*([0-9]+(?:\.[0-9]+)?)/)
    if (startMatch) {
      const val = Number.parseFloat(startMatch[1])
      pendingStart = Number.isFinite(val) ? val : null
      continue
    }
    const endMatch = line.match(/silence_end:\s*([0-9]+(?:\.[0-9]+)?)/)
    if (endMatch) {
      const endVal = Number.parseFloat(endMatch[1])
      if (Number.isFinite(endVal)) {
        const mid = pendingStart !== null && endVal >= pendingStart
          ? (pendingStart + endVal) / 2
          : endVal
        midpoints.push(round2(mid))
      }
      pendingStart = null
    }
  }
  return midpoints
}

/** Parses `showinfo` pts_time entries offset by windowStartSec. */
export function parseSceneCutTimestamps(stderr: string, windowStartSec: number): number[] {
  const cuts: number[] = []
  const regex = /pts_time:([0-9]+(?:\.[0-9]+)?)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(stderr)) !== null) {
    const pts = Number.parseFloat(match[1])
    if (Number.isFinite(pts) && pts >= 0) {
      cuts.push(round2(windowStartSec + pts))
    }
  }
  return cuts
}

/**
 * Probes a local video file on disk using `ffprobe` (zero full-file memory buffering).
 */
export async function probeLocalVideoMetadata(
  filePath: string,
  signal?: AbortSignal,
): Promise<LocalVideoMetadata> {
  throwIfAborted(signal)
  const fileStat = await stat(filePath)
  const ffprobePath = process.env.FFPROBE_PATH?.trim() || 'ffprobe'
  const res = await runProcess(
    ffprobePath,
    [
      '-v', 'error',
      '-protocol_whitelist', 'file',
      '-show_entries', 'format=duration:stream=width,height,codec_type',
      '-of', 'json',
      filePath,
    ],
    FFPROBE_TIMEOUT_MS,
    signal,
    true,
  )
  if (!res.ok || !res.stdout.trim()) {
    throw new Error(`FFPROBE_FAILED: 无法读取视频元数据（${res.stderr.slice(-300) || 'ffprobe failed'}）`)
  }
  const parsed = JSON.parse(res.stdout) as {
    format?: { duration?: string | number }
    streams?: Array<{ width?: number; height?: number; codec_type?: string }>
  }
  const durationSec = Number(parsed.format?.duration)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('FFPROBE_INVALID_DURATION: 视频时长无效或文件损坏。')
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : []
  const videoStream = streams.find((s) => s.codec_type === 'video')
  const hasAudio = streams.some((s) => s.codec_type === 'audio')
  return {
    durationSec: round2(durationSec),
    width: typeof videoStream?.width === 'number' && videoStream.width > 0 ? videoStream.width : null,
    height: typeof videoStream?.height === 'number' && videoStream.height > 0 ? videoStream.height : null,
    sizeBytes: fileStat.size,
    hasAudio,
  }
}

/**
 * Detects natural cut boundaries across a long video:
 * 1. Audio-only silence detection (`silencedetect`, fast ~2-4s even for 60-min video).
 * 2. Targeted visual scene-cut fallback ONLY in boundary windows lacking any silence pause.
 */
export async function detectSmartBoundaryTimes(
  filePath: string,
  durationSec: number,
  options: {
    hasAudio?: boolean
    targetSegmentSec?: number
    searchWindowSec?: number
    signal?: AbortSignal
  } = {},
): Promise<number[]> {
  throwIfAborted(options.signal)
  const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const candidates: number[] = []

  if (options.hasAudio !== false) {
    const silenceRes = await runProcess(
      ffmpegPath,
      [
        '-nostdin',
        '-hide_banner',
        '-i', filePath,
        '-vn',
        '-af', 'silencedetect=noise=-30dB:d=0.35',
        '-f', 'null',
        '-',
      ],
      SILENCE_DETECT_TIMEOUT_MS,
      options.signal,
    )
    if (silenceRes.stderr) {
      candidates.push(...parseSilenceMidpoints(silenceRes.stderr))
    }
  }

  // Check if any ideal split window still has no silence candidate; if so, run fast local scene-cut detection.
  const targetSegmentSec = Math.max(60, options.targetSegmentSec ?? TARGET_SEGMENT_DURATION_SEC)
  const searchWindowSec = Math.max(5, options.searchWindowSec ?? BOUNDARY_SEARCH_WINDOW_SEC)
  let segmentCount = Math.max(2, Math.round(durationSec / targetSegmentSec))
  while (durationSec / segmentCount > targetSegmentSec + 45) {
    segmentCount += 1
  }

  for (let i = 1; i < segmentCount; i += 1) {
    throwIfAborted(options.signal)
    const ideal = (durationSec * i) / segmentCount
    const hasNearbySilence = candidates.some((t) => Math.abs(t - ideal) <= searchWindowSec)
    if (hasNearbySilence) continue

    const winStart = Math.max(0, ideal - searchWindowSec)
    const winDuration = Math.min(durationSec - winStart, searchWindowSec * 2)
    if (winDuration < 5) continue

    const sceneRes = await runProcess(
      ffmpegPath,
      [
        '-nostdin',
        '-hide_banner',
        '-ss', String(round2(winStart)),
        '-i', filePath,
        '-t', String(round2(winDuration)),
        '-an',
        '-vf', `scale=320:-2,fps=2,select='gt(scene,0.3)',showinfo`,
        '-f', 'null',
        '-',
      ],
      SCENE_PROBE_TIMEOUT_MS,
      options.signal,
    )
    if (sceneRes.stderr) {
      candidates.push(...parseSceneCutTimestamps(sceneRes.stderr, winStart))
    }
  }

  return Array.from(new Set(candidates)).sort((a, b) => a - b)
}

/**
 * Slices and compresses a single segment directly from disk to disk (~480p / 1fps, ~3-5 MB per 5-min clip).
 * Output stays compact enough for BOTH Gemini 3.8 Flash `inline_data` AND Volcengine Ark Doubao Files API.
 */
export async function sliceAndCompressSegmentToFile(params: {
  sourceFilePath: string
  segment: VideoSegmentPlan
  outFilePath: string
  fps?: number
  signal?: AbortSignal
}): Promise<{ filePath: string; sizeBytes: number; fps: number }> {
  throwIfAborted(params.signal)
  const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const fps = typeof params.fps === 'number' && Number.isFinite(params.fps) && params.fps >= 0.5 && params.fps <= 2
    ? params.fps
    : 1

  const scaleFilter = `scale='if(gte(iw,ih),-2,max(2,trunc(min(480,iw)/2)*2))':'if(gte(iw,ih),max(2,trunc(min(480,ih)/2)*2),-2)',fps=${fps}`
  const pass1 = await runProcess(
    ffmpegPath,
    [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-ss', String(round2(params.segment.startSec)),
      '-i', params.sourceFilePath,
      '-t', String(round2(params.segment.durationSec)),
      '-vf', scaleFilter,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '30',
      '-maxrate', '145k',
      '-bufsize', '290k',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-ac', '1',
      '-b:a', '32k',
      '-ar', '22050',
      '-movflags', '+faststart',
      '-threads', '2',
      params.outFilePath,
    ],
    SEGMENT_SLICE_TIMEOUT_MS,
    params.signal,
  )
  if (!pass1.ok) {
    throw new Error(
      `LONG_VIDEO_SLICE_FAILED: 第 ${params.segment.segmentIndex + 1}/${params.segment.totalSegments} 段切片压缩失败（${pass1.stderr.slice(-300) || 'ffmpeg failed'}）`,
    )
  }

  let fileStat = await stat(params.outFilePath)
  if (fileStat.size <= 0) {
    throw new Error(`LONG_VIDEO_SLICE_EMPTY: 第 ${params.segment.segmentIndex + 1} 段切片结果为空。`)
  }

  // Tighter pass if a high-motion clip exceeded 13 MB so Gemini inline_data never fails.
  // Write to a sibling temp file and atomically replace so a failed pass2 never corrupts pass1.
  if (fileStat.size > TARGET_SEGMENT_MAX_BYTES) {
    const pass2Path = `${params.outFilePath}.pass2.mp4`
    try {
      const pass2 = await runProcess(
        ffmpegPath,
        [
          '-y',
          '-nostdin',
          '-hide_banner',
          '-ss', String(round2(params.segment.startSec)),
          '-i', params.sourceFilePath,
          '-t', String(round2(params.segment.durationSec)),
          '-vf', `scale='if(gte(iw,ih),-2,max(2,trunc(min(360,iw)/2)*2))':'if(gte(iw,ih),max(2,trunc(min(360,ih)/2)*2),-2)',fps=1`,
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '34',
          '-maxrate', '96k',
          '-bufsize', '192k',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-ac', '1',
          '-b:a', '24k',
          '-ar', '16000',
          '-movflags', '+faststart',
          '-threads', '2',
          pass2Path,
        ],
        SEGMENT_SLICE_TIMEOUT_MS,
        params.signal,
      )
      if (pass2.ok) {
        const pass2Stat = await stat(pass2Path)
        if (pass2Stat.size > 0) {
          await rename(pass2Path, params.outFilePath)
          fileStat = pass2Stat
        }
      }
    } finally {
      await rm(pass2Path, { force: true }).catch(() => undefined)
    }
  }

  return {
    filePath: params.outFilePath,
    sizeBytes: fileStat.size,
    fps,
  }
}
