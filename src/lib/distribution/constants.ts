import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { toMoneyNumber } from '@/lib/billing/money'

export const MAX_COMMISSION_DEPTH = 2

export const COMMISSION_RATE_CAPS = {
  subscriptionMaxBps: 2200,
  packMaxBps: 800,
} as const

export type DealerLevel = 'L1' | 'L2' | 'L3'
export type DealerStatus = 'active' | 'frozen' | 'banned'
export type DealerEntityType = 'individual' | 'enterprise'
export type ReferralCodePurpose = 'CUSTOMER_REF' | 'RECRUIT_SUB_DEALER'

export interface DealerLevelPolicy {
  level: DealerLevel
  label: string
  subFirstBps: number
  subRenewBps: number
  packBps: number
  l2SubBps: number
  l2PackBps: number
  maxActiveAndCooldownCodes: number
  maxVanityCodes: number
  mintLimit30d: number
  maxRecruitCodes: number
  minDirectPaidCustomers: number
  minDirectGmvFen: number
}

export const DEALER_LEVEL_CONFIG: Record<DealerLevel, DealerLevelPolicy> = {
  L1: {
    level: 'L1',
    label: 'L1 新锐推广官',
    subFirstBps: 1200,
    subRenewBps: 600,
    packBps: 400,
    l2SubBps: 0,
    l2PackBps: 0,
    maxActiveAndCooldownCodes: 3,
    maxVanityCodes: 0,
    mintLimit30d: 5,
    maxRecruitCodes: 0,
    minDirectPaidCustomers: 0,
    minDirectGmvFen: 0,
  },
  L2: {
    level: 'L2',
    label: 'L2 认证合伙人',
    subFirstBps: 1500,
    subRenewBps: 800,
    packBps: 500,
    l2SubBps: 250,
    l2PackBps: 100,
    maxActiveAndCooldownCodes: 15,
    maxVanityCodes: 3,
    mintLimit30d: 30,
    maxRecruitCodes: 2,
    minDirectPaidCustomers: 10,
    minDirectGmvFen: 300_000,
  },
  L3: {
    level: 'L3',
    label: 'L3 战略渠道机构',
    subFirstBps: 1800,
    subRenewBps: 1000,
    packBps: 600,
    l2SubBps: 300,
    l2PackBps: 150,
    maxActiveAndCooldownCodes: 50,
    maxVanityCodes: 10,
    mintLimit30d: 100,
    maxRecruitCodes: 5,
    minDirectPaidCustomers: 30,
    minDirectGmvFen: 1_500_000,
  },
}

export const C_INVITE_FIRST_WORK_POINTS = 100
export const C_INVITE_FIRST_PAID_INVITER_POINTS = 300
export const C_INVITE_FIRST_PAID_INVITEE_POINTS = 100

export const STUDIO_UPGRADE_BOOST_MIN_FEN = 99_900
export const STUDIO_UPGRADE_BOOST_BONUS_BPS = 300

export const SUB_UNLOCK_DAYS = 15
export const PACK_UNLOCK_DAYS = 7
export const ATTRIBUTION_OVERRIDE_WINDOW_DAYS = 7
export const LOCK_VALIDITY_DAYS = 365
export const CODE_COOLDOWN_DAYS = 90
export const IDENTITY_LINK_DAYS = 180

export const REF_COOKIE_NAME = 'lm_ref_ctx'
export const REF_COOKIE_MAX_AGE_SEC = 30 * 86_400
export const MAX_REFERRAL_DISCOUNT_BPS = 500
export const CODE_RESERVATION_TTL_MS = 30 * 60_000

const UNAMBIGUOUS_BASE32 = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const PERSONAL_INVITE_RE = /^[MU][23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/
const DEALER_SYS_CODE_RE = /^[CRPS][23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/
const CHANNEL_INVITE_RE = /^[PS][23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/
const TEAM_INVITE_RE = /^T[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/
const VANITY_FORMAT_RE = /^[A-Z0-9]{4,12}$/
const RESERVED_SYS_8CHAR_RE = /^[URSMCPT][A-Z0-9]{7}$/

export const VANITY_RESERVED_WORDS = new Set([
  'ADMIN',
  'LANMIAO',
  'LANMIAOTV',
  'NORI',
  'OFFICIAL',
  'SUPPORT',
  'SYSTEM',
  'ROOT',
  'STAFF',
  'SERVICE',
  'PARTNER',
  'STUDIO',
  'TEST',
  'NULL',
  'NONE',
  'BILLING',
  'VIP0',
  'VIP1',
])

export function roundCny4(value: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.round(num * 10_000) / 10_000
}

export function fenToCny(fen: number): number {
  return roundCny4(fen / 100)
}

export function normalizeCodeInput(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const upper = raw.trim().toUpperCase().slice(0, 24)
  if (upper.includes('-')) {
    const collapsed = upper.replace(/-/g, '')
    if (RESERVED_SYS_8CHAR_RE.test(collapsed)) {
      return collapsed
    }
  }
  return upper
}

export function isPersonalInviteCode(code: string): boolean {
  return PERSONAL_INVITE_RE.test(code)
}

export function isSystemDealerCode(code: string): boolean {
  return DEALER_SYS_CODE_RE.test(code)
}

export function isChannelInviteCode(code: string): boolean {
  return CHANNEL_INVITE_RE.test(code)
}

export function isTeamInviteCode(code: string): boolean {
  return TEAM_INVITE_RE.test(code)
}

export function generateDealerCustomerCode(): string {
  let code = 'C'
  for (let i = 0; i < 7; i += 1) {
    code += UNAMBIGUOUS_BASE32[randomInt(0, UNAMBIGUOUS_BASE32.length)]
  }
  return code
}

export function generateRecruitSubDealerCode(): string {
  let code = 'P'
  for (let i = 0; i < 7; i += 1) {
    code += UNAMBIGUOUS_BASE32[randomInt(0, UNAMBIGUOUS_BASE32.length)]
  }
  return code
}

export function validateVanityCode(raw: string): { ok: true; code: string } | { ok: false; reason: string } {
  const normalized = normalizeCodeInput(raw)
  if (!VANITY_FORMAT_RE.test(normalized)) {
    return { ok: false, reason: '靓号分享码仅支持 4-12 位大写字母或数字组合。' }
  }
  if (RESERVED_SYS_8CHAR_RE.test(normalized)) {
    return { ok: false, reason: '8 位以 M/C/P/T/U/R/S 开头的编码为系统保留命名空间，请换用其他靓号。' }
  }
  if (VANITY_RESERVED_WORDS.has(normalized)) {
    return { ok: false, reason: '该编码属于平台保留词，无法注册。' }
  }
  return { ok: true, code: normalized }
}

export function normalizeDealerLevel(raw: string | null | undefined): DealerLevel {
  if (raw === 'L3') return 'L3'
  if (raw === 'L2') return 'L2'
  return 'L1'
}

export function generateCustomerCode(customerSalt: string, referredUserId: string): string {
  const digest = createHmac('sha256', customerSalt || 'nori_cus_salt')
    .update(referredUserId, 'utf8')
    .digest('hex')
    .slice(0, 6)
    .toUpperCase()
  return `CUS-${digest}`
}

export function maskCustomerNickname(name: string | null | undefined): string {
  const trimmed = (name || '').trim()
  if (!trimmed) return '匿名***'
  const firstChar = Array.from(trimmed)[0] || '用'
  return `${firstChar}***`
}

export function maskOrderNo(orderNo: string): string {
  const clean = (orderNo || '').trim()
  if (clean.length <= 10) return clean
  return `${clean.slice(0, 6)}****${clean.slice(-4)}`
}

export function shanghaiDateKey(date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  return shifted.toISOString().slice(0, 10)
}

export function shanghaiMonthKey(date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  return shifted.toISOString().slice(0, 7)
}

export function hashVisitorToken(value: string): string {
  return createHash('sha256').update(`lm_vis:${value}`, 'utf8').digest('hex')
}

function resolveCookieSecret(): string {
  return process.env.REFERRAL_COOKIE_SECRET || process.env.NEXTAUTH_SECRET || 'lanmiao_ref_ctx_secret'
}

export interface RefCookiePayload {
  code: string
  ts: number
  utmSource?: string | null
  utmCampaign?: string | null
}

export function signRefCookiePayload(payload: RefCookiePayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', resolveCookieSecret()).update(encoded, 'utf8').digest('base64url')
  return `${encoded}.${sig}`
}

export function verifyRefCookiePayload(token: string | null | undefined, now = Date.now()): RefCookiePayload | null {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [encoded, sig] = parts
  if (!encoded || !sig) return null

  const expectedSig = createHmac('sha256', resolveCookieSecret()).update(encoded, 'utf8').digest('base64url')
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expectedSig, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as RefCookiePayload
    if (!parsed || typeof parsed.code !== 'string' || typeof parsed.ts !== 'number') return null
    if (now - parsed.ts > REF_COOKIE_MAX_AGE_SEC * 1000) return null
    return {
      code: normalizeCodeInput(parsed.code),
      ts: parsed.ts,
      utmSource: typeof parsed.utmSource === 'string' ? parsed.utmSource.slice(0, 64) : null,
      utmCampaign: typeof parsed.utmCampaign === 'string' ? parsed.utmCampaign.slice(0, 64) : null,
    }
  } catch {
    return null
  }
}

export interface WalletLike {
  frozenCny: Prisma.Decimal | number | string | null | undefined
  availableCny: Prisma.Decimal | number | string | null | undefined
  withdrawingCny: Prisma.Decimal | number | string | null | undefined
  totalEarnedCny: Prisma.Decimal | number | string | null | undefined
  totalWithdrawnCny: Prisma.Decimal | number | string | null | undefined
  totalConvertedToCreditsCny: Prisma.Decimal | number | string | null | undefined
  totalClawbackCny: Prisma.Decimal | number | string | null | undefined
  invoiceHoldCny?: Prisma.Decimal | number | string | null | undefined
}

export function checkWalletGoldenIdentity(wallet: WalletLike) {
  const frozen = roundCny4(toMoneyNumber(wallet.frozenCny))
  const available = roundCny4(toMoneyNumber(wallet.availableCny))
  const withdrawing = roundCny4(toMoneyNumber(wallet.withdrawingCny))
  const withdrawn = roundCny4(toMoneyNumber(wallet.totalWithdrawnCny))
  const converted = roundCny4(toMoneyNumber(wallet.totalConvertedToCreditsCny))
  const clawback = roundCny4(toMoneyNumber(wallet.totalClawbackCny))
  const earned = roundCny4(toMoneyNumber(wallet.totalEarnedCny))
  const lhs = roundCny4(frozen + available + withdrawing + withdrawn + converted + clawback)
  const diff = roundCny4(Math.abs(lhs - earned))
  return {
    balanced: diff <= 0.0005,
    lhsCny: lhs,
    rhsCny: earned,
    diffCny: diff,
  }
}
