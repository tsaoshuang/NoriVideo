import { randomBytes, randomInt } from 'node:crypto'
import sharp from 'sharp'
import { redis } from '@/lib/redis'
import { ApiError } from '@/lib/api-errors'
import { checkRateLimit } from '@/lib/rate-limit'
import { BoundedTtlStore } from '@/lib/ttl-memory-store'

export const SLIDER_CAPTCHA_WIDTH = 320
export const SLIDER_CAPTCHA_HEIGHT = 160
export const SLIDER_CAPTCHA_BODY_SIZE = 44
export const SLIDER_CAPTCHA_PIECE_SIZE = 56
export const SLIDER_CAPTCHA_CHALLENGE_TTL_SEC = 120
export const SLIDER_CAPTCHA_TICKET_TTL_SEC = 60
export const SLIDER_CAPTCHA_TOLERANCE_PX = 6
export const SLIDER_CAPTCHA_MIN_DURATION_MS = 250
export const SLIDER_CAPTCHA_MAX_DURATION_MS = 30_000
export const SLIDER_CAPTCHA_MIN_TRAIL_POINTS = 6

const CHALLENGE_KEY_PREFIX = 'auth:captcha:challenge:'
const TICKET_KEY_PREFIX = 'auth:captcha:ticket:'

export type SliderCaptchaPurpose = 'login' | 'register'

export interface SliderCaptchaChallengeResponse {
  challengeId: string
  bgImage: string
  pieceImage: string
  targetY: number
  width: number
  height: number
  pieceSize: number
  expiresInSec: number
}

interface StoredChallenge {
  targetX: number
  targetY: number
  width: number
  height: number
  pieceSize: number
  ip: string
  issuedAt: number
}

interface StoredTicket {
  ip: string
  purpose: SliderCaptchaPurpose
  issuedAt: number
}

const memoryFallbackStore = new BoundedTtlStore(5_000)

export function _resetSliderCaptchaStoreForTest() {
  memoryFallbackStore.clear()
}

async function storeSetEx(key: string, ttlSec: number, value: string): Promise<void> {
  try {
    if (typeof redis?.set === 'function' && redis.status === 'ready') {
      await redis.set(key, value, 'EX', ttlSec)
      return
    }
  } catch {
    // Fall through to in-memory fallback when Redis is unavailable.
  }
  memoryFallbackStore.set(key, value, ttlSec)
}

async function storeGet(key: string): Promise<string | null> {
  try {
    if (typeof redis?.get === 'function' && redis.status === 'ready') {
      return await redis.get(key)
    }
  } catch {
    // Fallback
  }
  return memoryFallbackStore.get(key)
}

async function storeDel(key: string): Promise<void> {
  try {
    if (typeof redis?.del === 'function' && redis.status === 'ready') {
      await redis.del(key)
      return
    }
  } catch {
    // Fallback
  }
  memoryFallbackStore.delete(key)
}

async function storeGetDel(key: string): Promise<string | null> {
  try {
    if (typeof redis?.call === 'function' && redis.status === 'ready') {
      const val = await redis.call('GETDEL', key)
      return typeof val === 'string' ? val : null
    }
  } catch {
    // Fallback if Redis < 6.2 or offline
  }
  const val = await storeGet(key)
  if (val !== null) {
    await storeDel(key)
  }
  return val
}

/**
 * Builds a classic jigsaw piece SVG path inside a 56x56 bounding box whose
 * 44x44 main square sits at (ox + 4, oy + 10) with top and right tabs.
 */
function buildJigsawPath(ox: number, oy: number): string {
  const x0 = ox + 4
  const y0 = oy + 10
  const s = SLIDER_CAPTCHA_BODY_SIZE // 44
  const r = 6
  const midX = x0 + s / 2
  const midY = y0 + s / 2
  const x1 = x0 + s
  const y1 = y0 + s

  return [
    `M ${x0 + 4} ${y0}`,
    `L ${midX - r} ${y0}`,
    // Top outward tab
    `C ${midX - r - 2} ${y0 - 8}, ${midX + r + 2} ${y0 - 8}, ${midX + r} ${y0}`,
    `L ${x1 - 4} ${y0}`,
    `Q ${x1} ${y0}, ${x1} ${y0 + 4}`,
    `L ${x1} ${midY - r}`,
    // Right outward tab
    `C ${x1 + 8} ${midY - r - 2}, ${x1 + 8} ${midY + r + 2}, ${x1} ${midY + r}`,
    `L ${x1} ${y1 - 4}`,
    `Q ${x1} ${y1}, ${x1 - 4} ${y1}`,
    `L ${x0 + 4} ${y1}`,
    `Q ${x0} ${y1}, ${x0} ${y1 - 4}`,
    `L ${x0} ${midY + r}`,
    // Left subtle inward notch for stronger visual anchor
    `C ${x0 + 6} ${midY + r - 1}, ${x0 + 6} ${midY - r + 1}, ${x0} ${midY - r}`,
    `L ${x0} ${y0 + 4}`,
    `Q ${x0} ${y0}, ${x0 + 4} ${y0}`,
    'Z',
  ].join(' ')
}

const SCENE_PALETTES = [
  { bg0: '#0d1024', bg1: '#1b1d45', bg2: '#2d1e5a', glow0: '#6e7bff', glow1: '#38bdf8', accent: '#c084fc' },
  { bg0: '#0b1622', bg1: '#122a3a', bg2: '#1a3846', glow0: '#2dd4bf', glow1: '#38bdf8', accent: '#818cf8' },
  { bg0: '#16111c', bg1: '#2a1d2e', bg2: '#3a2520', glow0: '#f59e0b', glow1: '#fb7185', accent: '#6e7bff' },
  { bg0: '#0e1420', bg1: '#1c243b', bg2: '#262147', glow0: '#60a5fa', glow1: '#a78bfa', accent: '#34d399' },
] as const

function buildSceneSvg(targetX: number, targetY: number): string {
  const palette = SCENE_PALETTES[randomInt(0, SCENE_PALETTES.length)]
  const angle = randomInt(15, 75)

  // Random glowing bokeh spheres
  const circles: string[] = []
  for (let i = 0; i < 9; i += 1) {
    const cx = randomInt(15, SLIDER_CAPTCHA_WIDTH - 15)
    const cy = randomInt(15, SLIDER_CAPTCHA_HEIGHT - 15)
    const radius = randomInt(16, 48)
    const color = i % 3 === 0 ? palette.glow0 : i % 3 === 1 ? palette.glow1 : palette.accent
    const opacity = (randomInt(14, 34) / 100).toFixed(2)
    circles.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}" fill-opacity="${opacity}" />`)
  }

  // Random flowing bezier ribbons
  const curves: string[] = []
  for (let i = 0; i < 6; i += 1) {
    const yStart = randomInt(10, SLIDER_CAPTCHA_HEIGHT - 10)
    const yEnd = randomInt(10, SLIDER_CAPTCHA_HEIGHT - 10)
    const cx1 = randomInt(50, 140)
    const cy1 = randomInt(-10, SLIDER_CAPTCHA_HEIGHT + 10)
    const cx2 = randomInt(170, 270)
    const cy2 = randomInt(-10, SLIDER_CAPTCHA_HEIGHT + 10)
    const stroke = i % 2 === 0 ? palette.glow0 : palette.glow1
    const sw = randomInt(1, 3)
    const opacity = (randomInt(22, 55) / 100).toFixed(2)
    curves.push(
      `<path d="M -10 ${yStart} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${SLIDER_CAPTCHA_WIDTH + 10} ${yEnd}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-opacity="${opacity}" />`,
    )
  }

  // Subtle geometric grid + crisp texture shapes so piece matching is clear to human eyes
  const polygons: string[] = []
  for (let i = 0; i < 8; i += 1) {
    const px = randomInt(10, SLIDER_CAPTCHA_WIDTH - 30)
    const py = randomInt(10, SLIDER_CAPTCHA_HEIGHT - 30)
    const w = randomInt(16, 42)
    const h = randomInt(14, 36)
    const rot = randomInt(-35, 35)
    const color = i % 2 === 0 ? palette.accent : palette.glow1
    const opacity = (randomInt(12, 28) / 100).toFixed(2)
    polygons.push(
      `<rect x="${px}" y="${py}" width="${w}" height="${h}" rx="4" transform="rotate(${rot} ${px + w / 2} ${py + h / 2})" fill="${color}" fill-opacity="${opacity}" stroke="#ffffff" stroke-opacity="0.14" stroke-width="1" />`,
    )
  }

  // 1-2 semi-transparent decoy shapes placed well away from the real cutout
  const decoys: string[] = []
  const decoyCount = randomInt(1, 3)
  let attempts = 0
  while (decoys.length < decoyCount && attempts < 20) {
    attempts += 1
    const dx = randomInt(18, SLIDER_CAPTCHA_WIDTH - SLIDER_CAPTCHA_PIECE_SIZE - 12)
    const dy = randomInt(14, SLIDER_CAPTCHA_HEIGHT - SLIDER_CAPTCHA_PIECE_SIZE - 12)
    if (Math.hypot(dx - targetX, dy - targetY) < 62) continue
    const path = buildJigsawPath(dx, dy)
    decoys.push(
      `<path d="${path}" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" stroke-width="1" />`,
    )
  }

  // Subtle scanline/noise dots
  const dots: string[] = []
  for (let i = 0; i < 36; i += 1) {
    const x = randomInt(4, SLIDER_CAPTCHA_WIDTH - 4)
    const y = randomInt(4, SLIDER_CAPTCHA_HEIGHT - 4)
    const r = (randomInt(10, 24) / 10).toFixed(1)
    const opacity = (randomInt(15, 45) / 100).toFixed(2)
    dots.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" fill-opacity="${opacity}" />`)
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_CAPTCHA_WIDTH}" height="${SLIDER_CAPTCHA_HEIGHT}" viewBox="0 0 ${SLIDER_CAPTCHA_WIDTH} ${SLIDER_CAPTCHA_HEIGHT}">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%" gradientTransform="rotate(${angle} 0.5 0.5)">
      <stop offset="0%" stop-color="${palette.bg0}" />
      <stop offset="52%" stop-color="${palette.bg1}" />
      <stop offset="100%" stop-color="${palette.bg2}" />
    </linearGradient>
    <pattern id="gridPat" width="24" height="24" patternUnits="userSpaceOnUse">
      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.045)" stroke-width="1" />
    </pattern>
  </defs>
  <rect width="${SLIDER_CAPTCHA_WIDTH}" height="${SLIDER_CAPTCHA_HEIGHT}" fill="url(#bgGrad)" />
  <rect width="${SLIDER_CAPTCHA_WIDTH}" height="${SLIDER_CAPTCHA_HEIGHT}" fill="url(#gridPat)" />
  ${circles.join('\n  ')}
  ${polygons.join('\n  ')}
  ${curves.join('\n  ')}
  ${decoys.join('\n  ')}
  ${dots.join('\n  ')}
</svg>`
}

async function renderSliderCaptchaImages(targetX: number, targetY: number): Promise<{
  bgImage: string
  pieceImage: string
}> {
  const sceneSvg = buildSceneSvg(targetX, targetY)
  const baseScenePng = await sharp(Buffer.from(sceneSvg, 'utf8')).png().toBuffer()

  const cutoutPath = buildJigsawPath(targetX, targetY)
  const bgOverlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_CAPTCHA_WIDTH}" height="${SLIDER_CAPTCHA_HEIGHT}" viewBox="0 0 ${SLIDER_CAPTCHA_WIDTH} ${SLIDER_CAPTCHA_HEIGHT}">
  <path d="${cutoutPath}" fill="rgba(5, 7, 15, 0.74)" stroke="rgba(255, 255, 255, 0.52)" stroke-width="1.6" />
  <path d="${cutoutPath}" fill="none" stroke="rgba(0, 0, 0, 0.7)" stroke-width="2.6" stroke-dasharray="2 0" transform="translate(1 1)" opacity="0.55" />
</svg>`

  const localPath = buildJigsawPath(0, 0)
  const pieceMaskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_CAPTCHA_PIECE_SIZE}" height="${SLIDER_CAPTCHA_PIECE_SIZE}" viewBox="0 0 ${SLIDER_CAPTCHA_PIECE_SIZE} ${SLIDER_CAPTCHA_PIECE_SIZE}">
  <path d="${localPath}" fill="#ffffff" />
</svg>`
  const pieceBorderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDER_CAPTCHA_PIECE_SIZE}" height="${SLIDER_CAPTCHA_PIECE_SIZE}" viewBox="0 0 ${SLIDER_CAPTCHA_PIECE_SIZE} ${SLIDER_CAPTCHA_PIECE_SIZE}">
  <path d="${localPath}" fill="none" stroke="rgba(255, 255, 255, 0.92)" stroke-width="1.8" />
  <path d="${localPath}" fill="none" stroke="rgba(110, 123, 255, 0.55)" stroke-width="3.2" opacity="0.65" />
</svg>`

  const [bgBuffer, croppedPiece] = await Promise.all([
    sharp(baseScenePng)
      .composite([{ input: Buffer.from(bgOverlaySvg, 'utf8'), top: 0, left: 0 }])
      .png({ compressionLevel: 6 })
      .toBuffer(),
    sharp(baseScenePng)
      .extract({
        left: targetX,
        top: targetY,
        width: SLIDER_CAPTCHA_PIECE_SIZE,
        height: SLIDER_CAPTCHA_PIECE_SIZE,
      })
      .ensureAlpha()
      .png()
      .toBuffer(),
  ])

  const maskedPiece = await sharp(croppedPiece)
    .composite([{ input: Buffer.from(pieceMaskSvg, 'utf8'), blend: 'dest-in' }])
    .png()
    .toBuffer()

  const pieceBuffer = await sharp(maskedPiece)
    .composite([{ input: Buffer.from(pieceBorderSvg, 'utf8'), top: 0, left: 0 }])
    .png({ compressionLevel: 6 })
    .toBuffer()

  return {
    bgImage: `data:image/png;base64,${bgBuffer.toString('base64')}`,
    pieceImage: `data:image/png;base64,${pieceBuffer.toString('base64')}`,
  }
}

export async function createSliderCaptchaChallenge(input: {
  clientIp: string
  rateLimitChecked?: boolean
}): Promise<SliderCaptchaChallengeResponse> {
  const clientIp = input.clientIp || 'unknown'
  if (!input.rateLimitChecked) {
    const ipLimit = await checkRateLimit('auth:captcha:challenge', clientIp, {
      windowSeconds: 60,
      maxRequests: 30,
    })
    if (ipLimit.limited) {
      throw new ApiError('RATE_LIMIT', {
        message: '安全验证请求过于频繁，请稍后再试。',
        retryAfter: ipLimit.retryAfterSeconds,
      })
    }
  }

  const targetX = randomInt(96, 253) // [96, 252]
  const targetY = randomInt(24, 93)  // [24, 92]
  const challengeId = randomBytes(18).toString('hex')
  const { bgImage, pieceImage } = await renderSliderCaptchaImages(targetX, targetY)

  const record: StoredChallenge = {
    targetX,
    targetY,
    width: SLIDER_CAPTCHA_WIDTH,
    height: SLIDER_CAPTCHA_HEIGHT,
    pieceSize: SLIDER_CAPTCHA_PIECE_SIZE,
    ip: clientIp,
    issuedAt: Date.now(),
  }
  await storeSetEx(
    `${CHALLENGE_KEY_PREFIX}${challengeId}`,
    SLIDER_CAPTCHA_CHALLENGE_TTL_SEC,
    JSON.stringify(record),
  )

  return {
    challengeId,
    bgImage,
    pieceImage,
    targetY,
    width: SLIDER_CAPTCHA_WIDTH,
    height: SLIDER_CAPTCHA_HEIGHT,
    pieceSize: SLIDER_CAPTCHA_PIECE_SIZE,
    expiresInSec: SLIDER_CAPTCHA_CHALLENGE_TTL_SEC,
  }
}

type NormalizedTrailPoint = [number, number, number]

function normalizeTrail(rawTrail: unknown): NormalizedTrailPoint[] {
  if (!Array.isArray(rawTrail)) return []
  const points: NormalizedTrailPoint[] = []
  const limit = Math.min(rawTrail.length, 300)
  for (let i = 0; i < limit; i += 1) {
    const entry = rawTrail[i]
    if (Array.isArray(entry) && entry.length >= 3) {
      const dx = Number(entry[0])
      const dy = Number(entry[1])
      const dt = Number(entry[2])
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dt)) {
        points.push([dx, dy, dt])
      }
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>
      const dx = Number(obj.x ?? obj.dx)
      const dy = Number(obj.y ?? obj.dy)
      const dt = Number(obj.t ?? obj.dt)
      if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dt)) {
        points.push([dx, dy, dt])
      }
    }
  }
  return points
}

function isPlausibleHumanTrail(trail: NormalizedTrailPoint[], submittedX: number): boolean {
  if (trail.length < SLIDER_CAPTCHA_MIN_TRAIL_POINTS) return false
  const first = trail[0]
  const last = trail[trail.length - 1]
  // Final sample must align with submitted x
  if (Math.abs(last[0] - submittedX) > 8) return false
  // Must show meaningful horizontal travel
  if (last[0] - first[0] < 20) return false

  let minY = first[1]
  let maxY = first[1]
  const dtSet = new Set<number>()
  const stepXSet = new Set<number>()
  let monotonicTimeViolations = 0

  for (let i = 1; i < trail.length; i += 1) {
    const prev = trail[i - 1]
    const curr = trail[i]
    if (curr[1] < minY) minY = curr[1]
    if (curr[1] > maxY) maxY = curr[1]
    const dt = Math.round(curr[2] - prev[2])
    const dx = Math.round((curr[0] - prev[0]) * 10)
    if (dt < 0) monotonicTimeViolations += 1
    if (dt > 0) dtSet.add(dt)
    if (dx !== 0) stepXSet.add(dx)
  }

  if (monotonicTimeViolations > 2) return false
  const hasVerticalMicroJitter = maxY - minY > 0.5
  const hasTimeVariation = dtSet.size >= 2
  const hasStepVariation = stepXSet.size >= 2
  return hasVerticalMicroJitter || hasTimeVariation || hasStepVariation
}

export async function verifySliderCaptcha(input: {
  challengeId: string
  x: number
  durationMs: number
  trail: unknown
  purpose: SliderCaptchaPurpose
  clientIp: string
  rateLimitChecked?: boolean
}): Promise<{ passTicket: string; expiresInSec: number }> {
  const challengeId = typeof input.challengeId === 'string' ? input.challengeId.trim() : ''
  const clientIp = input.clientIp || 'unknown'
  const purpose: SliderCaptchaPurpose = input.purpose === 'login' ? 'login' : 'register'

  if (!input.rateLimitChecked) {
    const verifyLimit = await checkRateLimit('auth:captcha:verify', clientIp, {
      windowSeconds: 60,
      maxRequests: 20,
    })
    if (verifyLimit.limited) {
      throw new ApiError('RATE_LIMIT', {
        message: '安全验证尝试过于频繁，请稍后再试。',
        retryAfter: verifyLimit.retryAfterSeconds,
      })
    }
  }

  if (!challengeId || challengeId.length > 128) {
    throw new ApiError('INVALID_PARAMS', { message: '验证码参数无效，请刷新重试。' })
  }

  // Atomic GETDEL: every challenge can ONLY be verified once (prevents brute-force enumeration of targetX).
  const rawRecord = await storeGetDel(`${CHALLENGE_KEY_PREFIX}${challengeId}`)
  if (!rawRecord) {
    throw new ApiError('INVALID_PARAMS', { message: '拼图验证码已失效，请刷新后重试。' })
  }

  let record: StoredChallenge
  try {
    record = JSON.parse(rawRecord) as StoredChallenge
  } catch {
    throw new ApiError('INVALID_PARAMS', { message: '拼图验证码状态异常，请刷新后重试。' })
  }

  if (record.ip !== clientIp) {
    throw new ApiError('FORBIDDEN', { message: '验证环境已变化，请重新完成滑动拼图验证。' })
  }

  const submittedX = Number(input.x)
  const durationMs = Number(input.durationMs)
  if (!Number.isFinite(submittedX) || Math.abs(submittedX - record.targetX) > SLIDER_CAPTCHA_TOLERANCE_PX) {
    throw new ApiError('INVALID_PARAMS', { message: '未对齐，请再试一次。' })
  }

  if (
    !Number.isFinite(durationMs)
    || durationMs < SLIDER_CAPTCHA_MIN_DURATION_MS
    || durationMs > SLIDER_CAPTCHA_MAX_DURATION_MS
  ) {
    throw new ApiError('INVALID_PARAMS', { message: '滑动速度异常，请重新拖动拼图。' })
  }

  const trail = normalizeTrail(input.trail)
  if (!isPlausibleHumanTrail(trail, submittedX)) {
    throw new ApiError('INVALID_PARAMS', { message: '拖动轨迹异常，请手动拖动滑块完成验证。' })
  }

  const passTicket = randomBytes(24).toString('hex')
  const ticketRecord: StoredTicket = {
    ip: clientIp,
    purpose,
    issuedAt: Date.now(),
  }
  await storeSetEx(
    `${TICKET_KEY_PREFIX}${passTicket}`,
    SLIDER_CAPTCHA_TICKET_TTL_SEC,
    JSON.stringify(ticketRecord),
  )

  return {
    passTicket,
    expiresInSec: SLIDER_CAPTCHA_TICKET_TTL_SEC,
  }
}

export async function consumeSmsCaptchaTicket(input: {
  ticket: string
  clientIp: string
  purpose: SliderCaptchaPurpose
}): Promise<boolean> {
  if (process.env.AUTH_SMS_CAPTCHA_DISABLED === 'true' && process.env.NODE_ENV !== 'production') {
    return true
  }

  const ticket = typeof input.ticket === 'string' ? input.ticket.trim() : ''
  const clientIp = input.clientIp || 'unknown'
  if (!ticket || ticket.length > 128) {
    throw new ApiError('FORBIDDEN', { message: '请先完成滑动拼图验证。' })
  }

  const rawRecord = await storeGetDel(`${TICKET_KEY_PREFIX}${ticket}`)
  if (!rawRecord) {
    throw new ApiError('FORBIDDEN', { message: '滑动拼图验证已过期或已使用，请重新验证。' })
  }

  let record: StoredTicket
  try {
    record = JSON.parse(rawRecord) as StoredTicket
  } catch {
    throw new ApiError('FORBIDDEN', { message: '请先完成滑动拼图验证。' })
  }

  const expired = Date.now() - record.issuedAt > (SLIDER_CAPTCHA_TICKET_TTL_SEC + 5) * 1000
  if (expired || record.ip !== clientIp || record.purpose !== input.purpose) {
    throw new ApiError('FORBIDDEN', { message: '请先完成滑动拼图验证。' })
  }

  return true
}
