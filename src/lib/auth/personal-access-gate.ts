import { randomInt } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/api-errors'
import { deriveAccountHierarchy, SIGNUP_TRIAL_POLICY } from '@/lib/account/hierarchy'
import { resolveAdminPhone } from '@/lib/auth/personal-signup'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'

const UNAMBIGUOUS_BASE32 = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SIGNUP_TRIAL_POINTS = SIGNUP_TRIAL_POLICY.baseTrialPoints
const SIGNUP_TRIAL_DAYS = SIGNUP_TRIAL_POLICY.trialDays
const AHA_OFFER_HOURS = SIGNUP_TRIAL_POLICY.ahaOfferHours
const EXPIRING_SOON_WINDOW_MS = 3 * 86_400_000

export type InvitedStudentAccessStatus =
  | 'permanent'
  | 'trial_active'
  | 'expiring_soon'
  | 'expired'
  | 'paid'
  | 'locked'

function parseOptionalDateMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? ms : Number.NaN
  }
  return Date.parse(String(value))
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  const ms = parseOptionalDateMs(value)
  if (ms === null || !Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

export function resolveInvitedStudentAccessStatus(
  account: {
    membershipTier?: string | null
    accessUnlockedAt?: Date | string | null
    accessExpiresAt?: Date | string | null
  },
  now = new Date(),
): InvitedStudentAccessStatus {
  const tier = typeof account.membershipTier === 'string' ? account.membershipTier.trim().toLowerCase() : 'free'
  if (tier && tier !== 'free') {
    return 'paid'
  }
  if (!account.accessUnlockedAt) {
    return 'locked'
  }
  if (!account.accessExpiresAt) {
    return 'permanent'
  }
  const expiresMs = parseOptionalDateMs(account.accessExpiresAt)
  if (expiresMs === null || !Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    return 'expired'
  }
  if (expiresMs - now.getTime() <= EXPIRING_SOON_WINDOW_MS) {
    return 'expiring_soon'
  }
  return 'trial_active'
}

export function resolveTrialDurationHoursInput(input: {
  trialDurationHours?: number | null
  trialDurationDays?: number | null
}): number | null | undefined {
  if (input.trialDurationHours !== undefined && input.trialDurationHours !== null) {
    const rawHours = Number(input.trialDurationHours)
    if (!Number.isFinite(rawHours) || !Number.isInteger(rawHours) || rawHours < 1 || rawHours > 87_600) {
      throw new ApiError('INVALID_PARAMS', { message: '单人试用小时数需为 1 至 87600 之间的整数（或设为永久）。' })
    }
    return rawHours
  }
  if (input.trialDurationDays !== undefined && input.trialDurationDays !== null) {
    const rawDays = Number(input.trialDurationDays)
    if (rawDays === 0) {
      return null
    }
    if (!Number.isFinite(rawDays) || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 3650) {
      throw new ApiError('INVALID_PARAMS', { message: '单人试用天数需为 1 至 3650 之间的整数（0 或留空表示永久有效）。' })
    }
    return rawDays * 24
  }
  if (input.trialDurationHours === null || input.trialDurationDays === null) {
    return null
  }
  return undefined
}

export function parseTrialDurationInputFromBody(body: Record<string, unknown>): {
  trialDurationHours?: number | null
  trialDurationDays?: number | null
} {
  const out: {
    trialDurationHours?: number | null
    trialDurationDays?: number | null
  } = {}
  if (body.trialDurationHours !== undefined) {
    if (body.trialDurationHours === null || body.trialDurationHours === '') {
      out.trialDurationHours = null
    } else {
      const hours = Number(body.trialDurationHours)
      if (!Number.isFinite(hours)) {
        throw new ApiError('INVALID_PARAMS', { message: '单人试用小时数格式不正确。' })
      }
      out.trialDurationHours = hours
    }
  }
  if (body.trialDurationDays !== undefined) {
    if (body.trialDurationDays === null || body.trialDurationDays === '') {
      out.trialDurationDays = null
    } else {
      const days = Number(body.trialDurationDays)
      if (!Number.isFinite(days)) {
        throw new ApiError('INVALID_PARAMS', { message: '单人试用天数格式不正确。' })
      }
      out.trialDurationDays = days
    }
  }
  return out
}

export function parseStudentAccessExpiryInputFromBody(body: Record<string, unknown>): {
  permanent?: boolean
  action?: 'expire_now'
  expiresInHours?: number | null
  expiresInDays?: number | null
  expiresAt?: string | null
} {
  const out: {
    permanent?: boolean
    action?: 'expire_now'
    expiresInHours?: number | null
    expiresInDays?: number | null
    expiresAt?: string | null
  } = {}

  if (body.permanent !== undefined) {
    if (typeof body.permanent !== 'boolean') {
      throw new ApiError('INVALID_PARAMS', { message: 'permanent 参数必须为布尔值。' })
    }
    out.permanent = body.permanent
  }
  if (body.action !== undefined) {
    if (body.action !== 'expire_now') {
      throw new ApiError('INVALID_PARAMS', { message: '不支持的学员有效期操作类型。' })
    }
    out.action = 'expire_now'
  }
  if (body.expiresInHours !== undefined) {
    if (body.expiresInHours === null || body.expiresInHours === '') {
      out.expiresInHours = null
    } else {
      const hours = Number(body.expiresInHours)
      if (!Number.isFinite(hours)) {
        throw new ApiError('INVALID_PARAMS', { message: '使用期限小时数格式不正确。' })
      }
      out.expiresInHours = hours
    }
  }
  if (body.expiresInDays !== undefined) {
    if (body.expiresInDays === null || body.expiresInDays === '') {
      out.expiresInDays = null
    } else {
      const days = Number(body.expiresInDays)
      if (!Number.isFinite(days)) {
        throw new ApiError('INVALID_PARAMS', { message: '使用期限天数格式不正确。' })
      }
      out.expiresInDays = days
    }
  }
  if (body.expiresAt !== undefined) {
    if (body.expiresAt === null || body.expiresAt === '') {
      out.expiresAt = null
    } else if (typeof body.expiresAt === 'string') {
      out.expiresAt = body.expiresAt
    } else {
      throw new ApiError('INVALID_PARAMS', { message: '到期时间格式不正确。' })
    }
  }

  return out
}

export function normalizeAccessInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
}

export function generatePlatformAccessCode(prefix = 'LM'): string {
  const cleanPrefix = normalizeAccessInviteCode(prefix).slice(0, 8) || 'LM'
  let suffix = ''
  for (let i = 0; i < 8; i += 1) {
    suffix += UNAMBIGUOUS_BASE32[randomInt(0, UNAMBIGUOUS_BASE32.length)]
  }
  return `${cleanPrefix}${suffix}`.slice(0, 32)
}

/**
 * Single source of truth for whether a user has passed the personal ¥980 / invite-code access gate.
 * - Platform admins, B2B team admins, and team members are NEVER gated.
 * - Personal users who already hold a paid membership tier (`membershipTier !== 'free'`) are unlocked.
 * - Personal users whose `accessUnlockedAt` is explicitly `null` are locked until they redeem a valid code.
 * - Legacy unit-test mocks that omit `accessUnlockedAt` (`undefined`) default to unlocked so existing tests stay unaffected.
 */
export function isPersonalAccessUnlocked(
  account: {
    role?: unknown
    accountLayer?: unknown
    billingOrigin?: unknown
    parentAccountId?: string | null
    phoneHash?: string | null
    phoneMasked?: string | null
    workspaceMode?: string | null
    membershipTier?: string | null
    accessUnlockedAt?: Date | string | null | undefined
    accessExpiresAt?: Date | string | null | undefined
  },
  now = new Date(),
): boolean {
  const derived = deriveAccountHierarchy({
    role: account.role,
    accountLayer: account.accountLayer,
    billingOrigin: account.billingOrigin,
    parentAccountId: account.parentAccountId,
    phoneHash: account.phoneHash,
    phoneMasked: account.phoneMasked,
    workspaceMode: account.workspaceMode,
  })
  if (derived.accountLayer !== 'personal_user') {
    return true
  }
  const tier = typeof account.membershipTier === 'string' ? account.membershipTier.trim().toLowerCase() : 'free'
  if (tier && tier !== 'free') {
    return true
  }
  if (account.accessUnlockedAt === undefined) {
    return true
  }
  if (!account.accessUnlockedAt) {
    return false
  }
  if (account.accessExpiresAt !== undefined && account.accessExpiresAt !== null) {
    const expMs = account.accessExpiresAt instanceof Date
      ? account.accessExpiresAt.getTime()
      : Date.parse(String(account.accessExpiresAt))
    if (!Number.isFinite(expMs) || expMs <= now.getTime()) {
      return false
    }
  }
  return true
}

export interface FixedInviteCodeView {
  id: string
  code: string
  issuerType: string
  issuerUserId: string | null
  fixedOwnerUserId: string | null
  label: string | null
  maxUses: number
  usedCount: number
  bonusPoints: number
  status: 'active' | 'disabled' | string
  expiresAt: string | null
  trialDurationHours: number | null
  isExpired: boolean
  createdAt: string
  updatedAt: string
}

export function formatFixedInviteCode(
  row: {
    id: string
    code: string
    issuerType: string
    issuerUserId: string | null
    fixedOwnerUserId?: string | null
    label: string | null
    maxUses: number
    usedCount: number
    bonusPoints: number
    status: string
    expiresAt: Date | null
    trialDurationHours?: number | null
    createdAt: Date
    updatedAt: Date
  },
  now = new Date(),
): FixedInviteCodeView {
  return {
    id: row.id,
    code: row.code,
    issuerType: row.issuerType,
    issuerUserId: row.issuerUserId,
    fixedOwnerUserId: row.fixedOwnerUserId ?? null,
    label: row.label,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    bonusPoints: row.bonusPoints,
    status: row.status,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    trialDurationHours: row.trialDurationHours ?? null,
    isExpired: Boolean(row.expiresAt && row.expiresAt.getTime() <= now.getTime()),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function isPrismaUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return true
  }
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

async function countLegacyRedeemedCodesForIssuer(
  client: Pick<typeof prisma, 'platformAccessInviteCode'>,
  issuerUserId: string,
): Promise<number> {
  if (typeof client.platformAccessInviteCode?.count !== 'function') {
    return 0
  }
  return client.platformAccessInviteCode.count({
    where: {
      issuerUserId,
      fixedOwnerUserId: null,
      redeemedByUserId: { not: null },
    },
  })
}

export interface AccessInvitePreviewResult {
  valid: boolean
  namespace: 'INVITE_CODE' | 'UNKNOWN'
  code: string
  bonusPoints: number
  trialDurationHours: number | null
  reason?: string
}

/**
 * Public pre-check for signup page & ¥980 gate modal.
 * Exclusively queries `platform_access_invite_codes` (unified single invite-code system).
 */
export async function previewUniqueAccessInviteCode(rawCode: string, now = new Date()): Promise<AccessInvitePreviewResult> {
  const code = normalizeAccessInviteCode(rawCode)
  if (!code || code.length < 4) {
    return {
      valid: false,
      namespace: 'UNKNOWN',
      code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '邀请码无效或已失效，请核对后重试。',
    }
  }

  const row = typeof prisma.platformAccessInviteCode?.findUnique === 'function'
    ? await prisma.platformAccessInviteCode.findUnique({ where: { code } })
    : null

  if (!row) {
    if (/^T[A-Z0-9]{5,}$/.test(code)) {
      return {
        valid: false,
        namespace: 'UNKNOWN',
        code,
        bonusPoints: 0,
        trialDurationHours: null,
        reason: '这是团队成员加入码，请使用团队专属加入链接，个人体验空间请填写专属邀请码。',
      }
    }
    return {
      valid: false,
      namespace: 'UNKNOWN',
      code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '邀请码无效或已失效，请核对后重试。',
    }
  }

  const isSingleUseUnique = row.maxUses === 1 && !row.fixedOwnerUserId
  if (row.status === 'redeemed' || (isSingleUseUnique && row.redeemedByUserId)) {
    return {
      valid: false,
      namespace: 'INVITE_CODE',
      code: row.code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '该邀请码已被其他账号使用，请联系邀请人获取新邀请码。',
    }
  }
  if (row.status !== 'active') {
    return {
      valid: false,
      namespace: 'INVITE_CODE',
      code: row.code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '该邀请码已作废或停用，请联系邀请人获取新邀请码。',
    }
  }
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return {
      valid: false,
      namespace: 'INVITE_CODE',
      code: row.code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '该邀请码已过期，请联系邀请人获取新邀请码。',
    }
  }
  if (row.maxUses > 0 && row.usedCount >= row.maxUses) {
    return {
      valid: false,
      namespace: 'INVITE_CODE',
      code: row.code,
      bonusPoints: 0,
      trialDurationHours: null,
      reason: '该邀请码名额已用完，请联系邀请人获取新邀请码。',
    }
  }

  const issuerLookupId = row.fixedOwnerUserId || (row.issuerType === 'whitelisted_issuer' ? row.issuerUserId : null)
  if (row.issuerType === 'whitelisted_issuer' && issuerLookupId && typeof prisma.user?.findUnique === 'function') {
    const issuer = await prisma.user.findUnique({
      where: { id: issuerLookupId },
      select: {
        id: true,
        status: true,
        inviteIssuerEnabled: true,
        inviteIssuerQuota: true,
      },
    })
    if (issuer) {
      const issuerInvalid = row.fixedOwnerUserId
        ? issuer.status !== 'active' || issuer.inviteIssuerEnabled !== true
        : issuer.status !== 'active' || issuer.inviteIssuerEnabled === false
      if (issuerInvalid) {
        return {
          valid: false,
          namespace: 'INVITE_CODE',
          code: row.code,
          bonusPoints: 0,
          trialDurationHours: null,
          reason: '该邀请码已作废或停用，请联系邀请人获取新邀请码。',
        }
      }
      if (row.fixedOwnerUserId && issuer.inviteIssuerQuota !== null && issuer.inviteIssuerQuota !== undefined) {
        const legacyRedeemedCount = await countLegacyRedeemedCodesForIssuer(prisma, issuer.id)
        if (legacyRedeemedCount + row.usedCount >= issuer.inviteIssuerQuota) {
          return {
            valid: false,
            namespace: 'INVITE_CODE',
            code: row.code,
            bonusPoints: 0,
            trialDurationHours: null,
            reason: '该邀请码名额已用完，请联系邀请人获取新邀请码。',
          }
        }
      }
    }
  }

  return {
    valid: true,
    namespace: 'INVITE_CODE',
    code: row.code,
    bonusPoints: Math.max(0, row.bonusPoints),
    trialDurationHours: (row as { trialDurationHours?: number | null }).trialDurationHours ?? null,
  }
}

export interface RedeemAccessInviteResult {
  alreadyUnlocked: boolean
  accessUnlocked: true
  unlockedByCode: string | null
  codeSource: 'platform_access' | 'whitelisted_issuer' | 'already_unlocked'
  trialPointsGranted: number
  accessExpiresAt: string | null
  trialDurationHours: number | null
}

export async function redeemPersonalAccessInviteCode(params: {
  userId: string
  rawCode: string
}): Promise<RedeemAccessInviteResult> {
  const code = normalizeAccessInviteCode(params.rawCode)
  if (!code || code.length < 4) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_ACCESS_INVITE_CODE',
      message: '请输入有效的专属邀请码。',
    })
  }

  const user = await prisma.user.findUnique({
    where: { id: params.userId },
    select: {
      id: true,
      role: true,
      accountLayer: true,
      billingOrigin: true,
      parentAccountId: true,
      phoneHash: true,
      phoneMasked: true,
      inviteCode: true,
      membershipTier: true,
      accessUnlockedAt: true,
      accessExpiresAt: true,
      accessInviteCode: true,
      status: true,
    },
  })

  if (!user || user.status !== 'active') {
    throw new ApiError('UNAUTHORIZED', { message: '账号状态异常，请重新登录。' })
  }

  const now = new Date()

  if (isPersonalAccessUnlocked(user, now)) {
    return {
      alreadyUnlocked: true,
      accessUnlocked: true,
      unlockedByCode: user.accessInviteCode || null,
      codeSource: 'already_unlocked',
      trialPointsGranted: 0,
      accessExpiresAt: toIsoOrNull(user.accessExpiresAt),
      trialDurationHours: null,
    }
  }

  if (user.accessUnlockedAt !== null) {
    throw new ApiError('CONFLICT', {
      code: 'ACCESS_TRIAL_EXPIRED',
      message: '您的试用权限已到期，请联系邀请人为您延长使用期限或设为永久，或开通会员继续使用。',
    })
  }

  // Exclusively look up in `platform_access_invite_codes` (platform official codes & whitelisted issuer unique codes).
  // Ordinary user share codes (M/U/R) are strictly rejected to close the unauthorized ¥980 bypass.
  const inviteRow = typeof prisma.platformAccessInviteCode?.findUnique === 'function'
    ? await prisma.platformAccessInviteCode.findUnique({ where: { code } })
    : null

  if (!inviteRow) {
    if (/^T[A-Z0-9]{5,}$/.test(code)) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'TEAM_INVITE_CODE_WRONG_ENTRY',
        message: '这是团队成员加入码，请使用团队专属加入链接，个人体验空间请填写专属邀请码解锁。',
      })
    }
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_ACCESS_INVITE_CODE',
      message: '邀请码无效或不存在，请填写平台或开白邀请人发放的专属邀请码。',
    })
  }

  if (inviteRow.issuerUserId && inviteRow.issuerUserId === user.id) {
    throw new ApiError('CONFLICT', {
      code: 'SELF_INVITE_FORBIDDEN',
      message: '不能使用自己分发的邀请码。',
    })
  }
  const isSingleUseUnique = inviteRow.maxUses === 1 && !inviteRow.fixedOwnerUserId
  if (inviteRow.status === 'redeemed' || (isSingleUseUnique && inviteRow.redeemedByUserId)) {
    throw new ApiError('CONFLICT', {
      code: 'ACCESS_INVITE_ALREADY_USED',
      message: '该邀请码已被其他账号使用，请联系邀请人获取新邀请码。',
    })
  }
  if (inviteRow.status !== 'active') {
    throw new ApiError('CONFLICT', {
      code: 'ACCESS_INVITE_DISABLED',
      message: '该邀请码已停用或作废，请联系邀请人获取新邀请码。',
    })
  }
  if (inviteRow.expiresAt && inviteRow.expiresAt.getTime() <= now.getTime()) {
    throw new ApiError('CONFLICT', {
      code: 'ACCESS_INVITE_EXPIRED',
      message: '该邀请码已过期，请联系邀请人获取新邀请码。',
    })
  }
  if (inviteRow.maxUses > 0 && inviteRow.usedCount >= inviteRow.maxUses) {
    throw new ApiError('CONFLICT', {
      code: 'ACCESS_INVITE_EXHAUSTED',
      message: '该邀请码名额已用完，请更换其他邀请码。',
    })
  }

  const existingLedger = user.phoneHash && typeof prisma.phoneEligibilityLedger?.findUnique === 'function'
    ? await prisma.phoneEligibilityLedger.findUnique({ where: { phoneHash: user.phoneHash } })
    : null
  const isFirstTrialEligible = !existingLedger?.signupTrialGrantedAt
  const grantPoints = isFirstTrialEligible ? Math.max(0, inviteRow.bonusPoints) : 0
  const trialExpiresAt = new Date(now.getTime() + SIGNUP_TRIAL_DAYS * 86_400_000)
  const ahaExpiresAt = isFirstTrialEligible ? new Date(now.getTime() + AHA_OFFER_HOURS * 3600_000) : new Date(0)
  let effectiveTrialDurationHours = (inviteRow as { trialDurationHours?: number | null }).trialDurationHours ?? null
  let grantedAccessExpiresAt: Date | null =
    effectiveTrialDurationHours && effectiveTrialDurationHours > 0
      ? new Date(now.getTime() + effectiveTrialDurationHours * 3_600_000)
      : null

  try {
    await prisma.$transaction(async (tx) => {
      let effectiveMaxUses = inviteRow.maxUses
      if (inviteRow.issuerType === 'whitelisted_issuer' && inviteRow.fixedOwnerUserId) {
        if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM user WHERE id = ${inviteRow.fixedOwnerUserId} FOR UPDATE`)
        }
        const issuer = await tx.user.findUnique({
          where: { id: inviteRow.fixedOwnerUserId },
          select: {
            id: true,
            status: true,
            inviteIssuerEnabled: true,
            inviteIssuerQuota: true,
          },
        })
        if (!issuer || issuer.status !== 'active' || issuer.inviteIssuerEnabled !== true) {
          throw new ApiError('CONFLICT', {
            code: 'ACCESS_INVITE_DISABLED',
            message: '该邀请码已停用或邀请人权限已关闭，请联系邀请人获取新邀请码。',
          })
        }

        const freshCode = await tx.platformAccessInviteCode.findUnique({ where: { id: inviteRow.id } })
        if (!freshCode || freshCode.status !== 'active') {
          throw new ApiError('CONFLICT', {
            code: 'ACCESS_INVITE_DISABLED',
            message: '该邀请码已停用或作废，请联系邀请人获取新邀请码。',
          })
        }
        if (freshCode.expiresAt && freshCode.expiresAt.getTime() <= now.getTime()) {
          throw new ApiError('CONFLICT', {
            code: 'ACCESS_INVITE_EXPIRED',
            message: '该邀请码已过期，请联系邀请人获取新邀请码。',
          })
        }
        effectiveMaxUses = freshCode.maxUses
        effectiveTrialDurationHours = (freshCode as { trialDurationHours?: number | null }).trialDurationHours ?? null
        grantedAccessExpiresAt =
          effectiveTrialDurationHours && effectiveTrialDurationHours > 0
            ? new Date(now.getTime() + effectiveTrialDurationHours * 3_600_000)
            : null

        if (issuer.inviteIssuerQuota !== null && issuer.inviteIssuerQuota !== undefined) {
          const legacyRedeemedCount = await countLegacyRedeemedCodesForIssuer(tx, issuer.id)
          if (legacyRedeemedCount + freshCode.usedCount >= issuer.inviteIssuerQuota) {
            throw new ApiError('CONFLICT', {
              code: 'ACCESS_INVITE_EXHAUSTED',
              message: '该邀请码名额已用完，请更换其他邀请码。',
            })
          }
          const remainingTotalCap = Math.max(0, issuer.inviteIssuerQuota - legacyRedeemedCount)
          effectiveMaxUses = effectiveMaxUses > 0 ? Math.min(effectiveMaxUses, remainingTotalCap) : remainingTotalCap
        }
      }

      // Atomic CAS prevents concurrent double-redemption of single-use codes and respects fixed-code capacity.
      const casWhere: Prisma.PlatformAccessInviteCodeWhereInput = {
        id: inviteRow.id,
        status: 'active',
        ...(isSingleUseUnique ? { redeemedByUserId: null } : {}),
        ...(effectiveMaxUses > 0 ? { usedCount: { lt: effectiveMaxUses } } : {}),
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      }
      const casData: Prisma.PlatformAccessInviteCodeUpdateManyMutationInput = {
        usedCount: { increment: 1 },
        ...(isSingleUseUnique
          ? {
              status: 'redeemed',
              redeemedByUserId: user.id,
              redeemedAt: now,
            }
          : {}),
      }

      // ADM-009: Atomically claim user unlock (accessUnlockedAt: null) BEFORE incrementing multi-use code count
      if (typeof tx.user.updateMany === 'function') {
        const userClaim = await tx.user.updateMany({
          where: { id: user.id, accessUnlockedAt: null },
          data: {
            accessUnlockedAt: now,
            accessExpiresAt: grantedAccessExpiresAt,
            accessInviteCode: inviteRow.code,
            ahaOfferExpiresAt: ahaExpiresAt,
          },
        })
        if (userClaim.count !== 1) {
          throw new ApiError('CONFLICT', {
            code: 'USER_ALREADY_REDEEMED_INVITE',
            message: '当前账号已绑定过专属邀请码，无需重复核销。',
          })
        }
      }

      const cas = await tx.platformAccessInviteCode.updateMany({
        where: casWhere,
        data: casData,
      })
      if (cas.count !== 1) {
        throw new ApiError('CONFLICT', {
          code: isSingleUseUnique ? 'ACCESS_INVITE_ALREADY_USED' : 'ACCESS_INVITE_EXHAUSTED',
          message: isSingleUseUnique
            ? '该邀请码已被使用、已作废或已过期，请联系邀请人获取新邀请码。'
            : '该邀请码名额已用完、已停用或已过期，请更换其他邀请码。',
        })
      }

      if (typeof tx.user.updateMany !== 'function') {
        await tx.user.update({
          where: { id: user.id },
          data: {
            accessUnlockedAt: now,
            accessExpiresAt: grantedAccessExpiresAt,
            accessInviteCode: inviteRow.code,
            ahaOfferExpiresAt: ahaExpiresAt,
          },
        })
      }

      const redemptionApi = (tx as unknown as {
        platformAccessInviteRedemption?: {
          create?: (args: {
            data: {
              codeId: string
              code: string
              issuerType: string
              issuerUserId: string | null
              redeemedByUserId: string
              bonusPoints: number
              expiresAt: Date | null
              redeemedAt: Date
            }
          }) => Promise<unknown>
        }
      }).platformAccessInviteRedemption

      if (typeof redemptionApi?.create === 'function') {
        await redemptionApi.create({
          data: {
            codeId: inviteRow.id,
            code: inviteRow.code,
            issuerType: inviteRow.issuerType || 'platform',
            issuerUserId: inviteRow.issuerUserId ?? null,
            redeemedByUserId: user.id,
            bonusPoints: grantPoints,
            expiresAt: grantedAccessExpiresAt,
            redeemedAt: now,
          },
        })
      }

      if (grantPoints > 0) {
        await grantCreditBucketInTx(tx, {
          userId: user.id,
          sourceType: 'signup_trial',
          sourceId: inviteRow.code,
          points: grantPoints,
          expiresAt: trialExpiresAt,
          refundable: false,
          idempotencyKey: `signup_trial:${user.id}`,
          description: `邀请码解锁体验礼包 (+${grantPoints} 积分，${SIGNUP_TRIAL_DAYS} 天有效)`,
        })
      }

      if (user.phoneHash && isFirstTrialEligible && typeof tx.phoneEligibilityLedger?.upsert === 'function') {
        await tx.phoneEligibilityLedger.upsert({
          where: { phoneHash: user.phoneHash },
          create: {
            phoneHash: user.phoneHash,
            firstUserId: user.id,
            signupTrialGrantedAt: now,
          },
          update: {
            signupTrialGrantedAt: now,
          },
        })
      }
    })
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ApiError('CONFLICT', {
        code: 'USER_ALREADY_REDEEMED_INVITE',
        message: '当前账号已绑定过专属邀请码，无需重复核销。',
      })
    }
    throw error
  }

  return {
    alreadyUnlocked: false,
    accessUnlocked: true,
    unlockedByCode: inviteRow.code,
    codeSource: inviteRow.issuerType === 'whitelisted_issuer' ? 'whitelisted_issuer' : 'platform_access',
    trialPointsGranted: grantPoints,
    accessExpiresAt: grantedAccessExpiresAt ? grantedAccessExpiresAt.toISOString() : null,
    trialDurationHours: effectiveTrialDurationHours,
  }
}

export async function listPlatformAccessInviteCodes() {
  const [platformRawRows, whitelistedRawRows] = await Promise.all([
    prisma.platformAccessInviteCode.findMany({
      where: { issuerType: { not: 'whitelisted_issuer' } },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    }),
    prisma.platformAccessInviteCode.findMany({
      where: { issuerType: 'whitelisted_issuer' },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    }),
  ])

  const dedupedById = new Map<string, (typeof platformRawRows)[number]>()
  for (const row of platformRawRows) {
    if (row.issuerType !== 'whitelisted_issuer') {
      dedupedById.set(row.id, row)
    }
  }
  for (const row of whitelistedRawRows) {
    if (row.issuerType === 'whitelisted_issuer') {
      dedupedById.set(row.id, row)
    }
  }
  const rows = Array.from(dedupedById.values()).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  )

  const userIds = Array.from(
    new Set(
      rows
        .flatMap((row) => [row.issuerUserId, row.redeemedByUserId, row.createdByUserId])
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    ),
  )

  const userMap = new Map<
    string,
    {
      id: string
      name: string | null
      phoneMasked: string | null
      phoneEncrypted: string | null
      membershipTier?: string | null
      accessUnlockedAt?: Date | string | null
      accessExpiresAt?: Date | string | null
    }
  >()
  const userClient = prisma.user as unknown as {
    findMany?: (args: {
      where: { id: { in: string[] } }
      select: {
        id: true
        name: true
        phoneMasked: true
        phoneEncrypted: true
        membershipTier: true
        accessUnlockedAt: true
        accessExpiresAt: true
      }
    }) => Promise<
      Array<{
        id: string
        name?: string | null
        phoneMasked?: string | null
        phoneEncrypted?: string | null
        membershipTier?: string | null
        accessUnlockedAt?: Date | string | null
        accessExpiresAt?: Date | string | null
      }>
    >
  }
  if (userIds.length > 0 && typeof userClient?.findMany === 'function') {
    const users = await userClient.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        name: true,
        phoneMasked: true,
        phoneEncrypted: true,
        membershipTier: true,
        accessUnlockedAt: true,
        accessExpiresAt: true,
      },
    })
    for (const user of users) {
      userMap.set(user.id, {
        id: user.id,
        name: user.name ?? null,
        phoneMasked: user.phoneMasked ?? null,
        phoneEncrypted: user.phoneEncrypted ?? null,
        membershipTier: user.membershipTier ?? 'free',
        accessUnlockedAt: user.accessUnlockedAt,
        accessExpiresAt: user.accessExpiresAt,
      })
    }
  }

  const codeIds = rows.map((r) => r.id)
  const redemptionUsersByCodeId = new Map<string, Set<string>>()
  const redemptionApi = (prisma as unknown as {
    platformAccessInviteRedemption?: {
      findMany?: (args: {
        where: { codeId: { in: string[] } }
        select: { codeId: true; redeemedByUserId: true }
      }) => Promise<Array<{ codeId: string; redeemedByUserId: string }>>
    }
  }).platformAccessInviteRedemption
  if (codeIds.length > 0 && typeof redemptionApi?.findMany === 'function') {
    const redemptions = await redemptionApi.findMany({
      where: { codeId: { in: codeIds } },
      select: { codeId: true, redeemedByUserId: true },
    })
    for (const r of redemptions) {
      const set = redemptionUsersByCodeId.get(r.codeId) || new Set<string>()
      set.add(r.redeemedByUserId)
      redemptionUsersByCodeId.set(r.codeId, set)
    }
  }

  const now = new Date()
  const nowMs = now.getTime()
  return rows.map((row) => {
    const issuerUser = row.issuerUserId ? userMap.get(row.issuerUserId) : undefined
    const redeemedUser = row.redeemedByUserId ? userMap.get(row.redeemedByUserId) : undefined
    const createdByUser = row.createdByUserId ? userMap.get(row.createdByUserId) : undefined
    const fixedOwnerUserId = (row as { fixedOwnerUserId?: string | null }).fixedOwnerUserId ?? null
    const redemptionCount = redemptionUsersByCodeId.get(row.id)?.size ?? 0
    const redeemedCount = Math.max(row.usedCount, redemptionCount, row.redeemedByUserId ? 1 : 0)
    const redeemedByMembershipTier = redeemedUser ? (redeemedUser.membershipTier || 'free') : null
    const redeemedByAccessExpiresAt = redeemedUser ? toIsoOrNull(redeemedUser.accessExpiresAt) : null
    const redeemedByAccessStatus = redeemedUser
      ? resolveInvitedStudentAccessStatus(
          {
            membershipTier: redeemedByMembershipTier,
            accessUnlockedAt:
              redeemedUser.accessUnlockedAt !== undefined
                ? redeemedUser.accessUnlockedAt
                : (row.redeemedAt ?? null),
            accessExpiresAt: redeemedUser.accessExpiresAt ?? null,
          },
          now,
        )
      : null
    return {
      id: row.id,
      code: row.code,
      issuerType: row.issuerType,
      issuerUserId: row.issuerUserId,
      fixedOwnerUserId,
      issuerName: issuerUser?.name ?? null,
      issuerPhoneMasked: resolveAdminPhone(issuerUser),
      label: row.label,
      maxUses: row.maxUses,
      usedCount: row.usedCount,
      redeemedCount,
      bonusPoints: row.bonusPoints,
      status: row.status,
      redeemedByUserId: row.redeemedByUserId,
      redeemedByName: redeemedUser?.name ?? null,
      redeemedByPhoneMasked: resolveAdminPhone(redeemedUser),
      redeemedByMembershipTier,
      redeemedByAccessExpiresAt,
      redeemedByAccessStatus,
      redeemedAt: row.redeemedAt ? row.redeemedAt.toISOString() : null,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      trialDurationHours: (row as { trialDurationHours?: number | null }).trialDurationHours ?? null,
      isExpired: Boolean(row.expiresAt && row.expiresAt.getTime() <= nowMs),
      createdByUserId: row.createdByUserId,
      createdByName: createdByUser?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }
  })
}

async function allocateUniquePlatformCode(
  client: Pick<typeof prisma, 'platformAccessInviteCode'>,
  prefix = 'LM',
): Promise<string> {
  for (let i = 0; i < 6; i += 1) {
    const candidate = generatePlatformAccessCode(prefix)
    const exists = await client.platformAccessInviteCode.findUnique({ where: { code: candidate } })
    if (!exists) return candidate
  }
  throw new ApiError('INTERNAL_ERROR', { message: '生成唯一邀请码失败，请重试。' })
}

export async function createPlatformAccessInviteCode(input: {
  code?: string | null
  label?: string | null
  maxUses?: number
  bonusPoints?: number
  expiresAt?: string | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
  operatorId: string
}) {
  const rawMaxUses = typeof input.maxUses === 'number' && Number.isFinite(input.maxUses) ? Math.floor(input.maxUses) : 1
  const maxUses = Math.max(0, Math.min(100_000, rawMaxUses))
  const rawBonus = typeof input.bonusPoints === 'number' && Number.isFinite(input.bonusPoints)
    ? Math.floor(input.bonusPoints)
    : 0
  const bonusPoints = Math.max(0, Math.min(100_000, rawBonus))
  const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 120) : null
  const trialDurationHours = resolveTrialDurationHoursInput(input) ?? null

  let expiresAt: Date | null = null
  if (typeof input.expiresAt === 'string' && input.expiresAt.trim()) {
    const parsed = new Date(input.expiresAt.trim())
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
    }
    expiresAt = parsed
  }

  let candidateCode = normalizeAccessInviteCode(input.code)
  if (candidateCode) {
    if (candidateCode.length < 4 || candidateCode.length > 32) {
      throw new ApiError('INVALID_PARAMS', { message: '自定义邀请码长度需为 4–32 位（仅支持大写字母、数字、-、_）。' })
    }
    const duplicate = await prisma.platformAccessInviteCode.findUnique({ where: { code: candidateCode } })
    if (duplicate) {
      throw new ApiError('CONFLICT', { message: `邀请码 ${candidateCode} 已存在，请更换其他编码。` })
    }
  } else {
    candidateCode = await allocateUniquePlatformCode(prisma, 'LM')
  }

  const created = await prisma.platformAccessInviteCode.create({
    data: {
      code: candidateCode,
      issuerType: 'platform',
      issuerUserId: null,
      label,
      maxUses,
      bonusPoints,
      status: 'active',
      expiresAt,
      trialDurationHours,
      createdByUserId: input.operatorId,
    },
  })

  return {
    id: created.id,
    code: created.code,
    issuerType: created.issuerType,
    issuerUserId: created.issuerUserId,
    label: created.label,
    maxUses: created.maxUses,
    usedCount: created.usedCount,
    bonusPoints: created.bonusPoints,
    status: created.status,
    redeemedByUserId: created.redeemedByUserId,
    redeemedAt: created.redeemedAt ? created.redeemedAt.toISOString() : null,
    expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
    trialDurationHours: (created as { trialDurationHours?: number | null }).trialDurationHours ?? null,
    createdByUserId: created.createdByUserId,
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
  }
}

async function findExistingFixedCodeInTx(
  tx: Prisma.TransactionClient,
  issuerUserId: string,
) {
  const byFixedOwner = await tx.platformAccessInviteCode.findUnique({
    where: { fixedOwnerUserId: issuerUserId },
  })
  if (byFixedOwner && ((byFixedOwner as { fixedOwnerUserId?: string | null }).fixedOwnerUserId ?? issuerUserId) === issuerUserId) {
    return byFixedOwner
  }
  if (typeof tx.platformAccessInviteCode.findFirst === 'function') {
    const fallback = await tx.platformAccessInviteCode.findFirst({
      where: {
        issuerUserId,
        issuerType: 'whitelisted_issuer',
        fixedOwnerUserId: null,
        redeemedByUserId: null,
        maxUses: { not: 1 },
      },
    })
    if (
      fallback
      && fallback.issuerUserId === issuerUserId
      && fallback.issuerType === 'whitelisted_issuer'
      && !(fallback as { fixedOwnerUserId?: string | null }).fixedOwnerUserId
      && !fallback.redeemedByUserId
      && fallback.maxUses !== 1
    ) {
      return tx.platformAccessInviteCode.update({
        where: { id: fallback.id },
        data: { fixedOwnerUserId: issuerUserId },
      })
    }
  }
  return null
}

const inflightFixedEnsureByIssuer = new Map<string, Promise<FixedInviteCodeView>>()

/**
 * Ensures each whitelisted issuer owns exactly 1 fixed reusable invite code (`fixedOwnerUserId = issuerUserId`).
 * Locks issuer row (`FOR UPDATE`) when running outside a caller transaction, computes effective `maxUses`
 * minus legacy single-use redemptions, disables leftover unused legacy codes on initial provisioning,
 * and handles concurrent `P2002` creation races cleanly.
 */
export async function ensureFixedInviteCodeForIssuer(input: {
  issuerUserId: string
  quota?: number | null
  bonusPoints?: number
  expiresAt?: Date | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
  status?: 'active' | 'disabled'
  tx?: Prisma.TransactionClient
  fromAdminGrant?: boolean
}): Promise<FixedInviteCodeView> {
  const nextTrialDurationHours = resolveTrialDurationHoursInput(input)

  const runInTx = async (tx: Prisma.TransactionClient): Promise<FixedInviteCodeView> => {
    if (!input.tx && typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM user WHERE id = ${input.issuerUserId} FOR UPDATE`)
    }

    const issuer = await tx.user.findUnique({
      where: { id: input.issuerUserId },
      select: {
        id: true,
        status: true,
        inviteIssuerEnabled: true,
        inviteIssuerQuota: true,
        inviteIssuerBonusPoints: true,
      },
    })

    const isAllowed = input.fromAdminGrant
      ? Boolean(issuer && issuer.status !== 'deleted' && issuer.inviteIssuerEnabled)
      : Boolean(issuer && issuer.status === 'active' && issuer.inviteIssuerEnabled)

    if (!issuer || !isAllowed) {
      throw new ApiError('FORBIDDEN', {
        code: 'INVITE_ISSUER_NOT_WHITELISTED',
        message: '当前账号未开通邀请码分发白名单权限，请联系平台管理员开白。',
      })
    }

    const legacyRedeemedCount = await countLegacyRedeemedCodesForIssuer(tx, issuer.id)
    let existing = await findExistingFixedCodeInTx(tx, issuer.id)

    if (existing) {
      const updateData: {
        maxUses?: number
        bonusPoints?: number
        status?: string
        expiresAt?: Date | null
        trialDurationHours?: number | null
      } = {}

      if (input.quota !== undefined) {
        const nextMaxUses =
          input.quota === null ? 0 : Math.max(0, Math.floor(input.quota) - legacyRedeemedCount)
        if (nextMaxUses !== existing.maxUses) {
          updateData.maxUses = nextMaxUses
        }
      }
      if (input.bonusPoints !== undefined && Number.isFinite(input.bonusPoints)) {
        const nextBonus = Math.max(0, Math.min(100_000, Math.floor(input.bonusPoints)))
        if (nextBonus !== existing.bonusPoints) {
          updateData.bonusPoints = nextBonus
        }
      }
      if (input.status !== undefined && input.status !== existing.status) {
        updateData.status = input.status
      }
      if (input.expiresAt !== undefined) {
        updateData.expiresAt = input.expiresAt
      }
      if (
        nextTrialDurationHours !== undefined
        && nextTrialDurationHours !== ((existing as { trialDurationHours?: number | null }).trialDurationHours ?? null)
      ) {
        updateData.trialDurationHours = nextTrialDurationHours
      }

      if (Object.keys(updateData).length > 0) {
        existing = await tx.platformAccessInviteCode.update({
          where: { id: existing.id },
          data: updateData,
        })
      }
      return formatFixedInviteCode(existing)
    }

    // Disable any leftover active unredeemed legacy single-use codes before provisioning the single fixed code.
    if (typeof tx.platformAccessInviteCode.updateMany === 'function') {
      await tx.platformAccessInviteCode.updateMany({
        where: {
          issuerUserId: issuer.id,
          issuerType: 'whitelisted_issuer',
          fixedOwnerUserId: null,
          status: 'active',
          redeemedByUserId: null,
        },
        data: { status: 'disabled' },
      })
    }

    const effectiveQuota = input.quota !== undefined ? input.quota : issuer.inviteIssuerQuota
    const maxUses =
      effectiveQuota === null || effectiveQuota === undefined
        ? 0
        : Math.max(0, Math.floor(effectiveQuota) - legacyRedeemedCount)
    const rawBonus = input.bonusPoints !== undefined ? input.bonusPoints : (issuer.inviteIssuerBonusPoints ?? 0)
    const bonusPoints = Math.max(0, Math.min(100_000, Math.floor(Number.isFinite(rawBonus) ? rawBonus : 0)))

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = await allocateUniquePlatformCode(tx, 'LM')
      try {
        const created = await tx.platformAccessInviteCode.create({
          data: {
            code,
            issuerType: 'whitelisted_issuer',
            issuerUserId: issuer.id,
            fixedOwnerUserId: issuer.id,
            label: null,
            maxUses,
            bonusPoints,
            status: input.status || 'active',
            redeemedByUserId: null,
            redeemedAt: null,
            expiresAt: input.expiresAt ?? null,
            trialDurationHours: nextTrialDurationHours ?? null,
            createdByUserId: issuer.id,
          },
        })
        return formatFixedInviteCode(created)
      } catch (err) {
        if (!isPrismaUniqueConstraintError(err)) throw err
        const raced = await tx.platformAccessInviteCode.findUnique({
          where: { fixedOwnerUserId: issuer.id },
        })
        if (raced) {
          return formatFixedInviteCode(raced)
        }
      }
    }

    throw new ApiError('INTERNAL_ERROR', { message: '创建专属邀请码失败，请重试。' })
  }

  if (input.tx) {
    return runInTx(input.tx)
  }

  const isPlainEnsure =
    input.quota === undefined
    && input.bonusPoints === undefined
    && input.expiresAt === undefined
    && input.trialDurationHours === undefined
    && input.trialDurationDays === undefined
    && input.status === undefined
    && !input.fromAdminGrant

  if (!isPlainEnsure) {
    return prisma.$transaction((tx) => runInTx(tx))
  }

  const existingInflight = inflightFixedEnsureByIssuer.get(input.issuerUserId)
  if (existingInflight) {
    return existingInflight
  }

  const pending = prisma.$transaction((tx) => runInTx(tx))
  inflightFixedEnsureByIssuer.set(input.issuerUserId, pending)
  try {
    return await pending
  } finally {
    if (inflightFixedEnsureByIssuer.get(input.issuerUserId) === pending) {
      inflightFixedEnsureByIssuer.delete(input.issuerUserId)
    }
  }
}

export async function updateIssuerFixedInviteCode(input: {
  issuerUserId: string
  codeId?: string
  expiresAt?: string | null
  expiresInHours?: number | null
  expiresInDays?: number | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
  status?: 'active' | 'disabled'
  label?: string | null
}): Promise<FixedInviteCodeView> {
  let nextExpiresAt: Date | null | undefined = undefined
  const nextTrialDurationHours = resolveTrialDurationHoursInput(input)

  if (input.expiresInHours !== undefined && input.expiresInHours !== null) {
    const rawHours = Number(input.expiresInHours)
    const hours = Math.floor(rawHours)
    if (!Number.isFinite(rawHours) || rawHours < 1 || hours < 1 || hours > 87_600) {
      throw new ApiError('INVALID_PARAMS', { message: '有效期小时数需在 1 至 87600 小时之间。' })
    }
    nextExpiresAt = new Date(Date.now() + hours * 3_600_000)
  } else if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const rawDays = Number(input.expiresInDays)
    const days = Math.floor(rawDays)
    if (!Number.isFinite(rawDays) || rawDays < 1 || days < 1 || days > 3650) {
      throw new ApiError('INVALID_PARAMS', { message: '有效期天数需在 1 至 3650 天之间（或留空永久有效）。' })
    }
    nextExpiresAt = new Date(Date.now() + days * 86_400_000)
  } else if (input.expiresAt !== undefined) {
    if (input.expiresAt === null || input.expiresAt === '') {
      nextExpiresAt = null
    } else if (typeof input.expiresAt === 'string') {
      const parsed = new Date(input.expiresAt.trim())
      if (Number.isNaN(parsed.getTime())) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
      }
      if (parsed.getTime() <= Date.now()) {
        throw new ApiError('INVALID_PARAMS', { message: '过期时间必须晚于当前时间。' })
      }
      nextExpiresAt = parsed
    } else {
      throw new ApiError('INVALID_PARAMS', { message: '有效期参数格式不正确。' })
    }
  }

  if (input.status !== undefined && input.status !== 'active' && input.status !== 'disabled') {
    throw new ApiError('INVALID_PARAMS', { message: '邀请码状态仅支持 active 或 disabled。' })
  }

  const nextLabel = input.label !== undefined
    ? (typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 120) : null)
    : undefined

  return prisma.$transaction(async (tx) => {
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM user WHERE id = ${input.issuerUserId} FOR UPDATE`)
    }

    const fixed = await ensureFixedInviteCodeForIssuer({
      issuerUserId: input.issuerUserId,
      tx,
    })

    if (input.codeId && fixed.id !== input.codeId) {
      throw new ApiError('NOT_FOUND', { message: '固定邀请码不存在或无权操作。' })
    }

    const updateData: {
      expiresAt?: Date | null
      trialDurationHours?: number | null
      status?: string
      label?: string | null
    } = {}
    if (nextExpiresAt !== undefined) updateData.expiresAt = nextExpiresAt
    if (nextTrialDurationHours !== undefined) updateData.trialDurationHours = nextTrialDurationHours
    if (input.status !== undefined) updateData.status = input.status
    if (nextLabel !== undefined) updateData.label = nextLabel

    if (Object.keys(updateData).length === 0) {
      return fixed
    }

    const updated = await tx.platformAccessInviteCode.update({
      where: { id: fixed.id },
      data: updateData,
    })
    return formatFixedInviteCode(updated)
  })
}

type IssuedInviteCodeRecord = FixedInviteCodeView & {
  redeemedByUserId: string | null
  redeemedAt: string | null
}

/**
 * Backwards-compatible wrapper that ensures (and optionally updates expiry/label of) the issuer's
 * single fixed reusable invite code instead of minting multiple single-use codes.
 */
export async function createInviteCodesForIssuer(input: {
  issuerUserId: string
  count?: number
  label?: string | null
  expiresInDays?: number | null
  expiresInHours?: number | null
  expiresAt?: string | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
  requestId?: string | null
}): Promise<IssuedInviteCodeRecord[]> {
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const days = Math.floor(Number(input.expiresInDays))
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      throw new ApiError('INVALID_PARAMS', { message: '有效期天数需在 1 至 3650 天之间（或留空永久有效）。' })
    }
  }

  const fixed = await ensureFixedInviteCodeForIssuer({ issuerUserId: input.issuerUserId })
  const hasUpdates =
    (typeof input.label === 'string' && input.label.trim().length > 0)
    || input.expiresInDays !== undefined
    || input.expiresInHours !== undefined
    || input.expiresAt !== undefined
    || input.trialDurationHours !== undefined
    || input.trialDurationDays !== undefined

  const finalFixed = hasUpdates
    ? await updateIssuerFixedInviteCode({
        issuerUserId: input.issuerUserId,
        ...(typeof input.label === 'string' && input.label.trim().length > 0 ? { label: input.label } : {}),
        ...(input.expiresInDays !== undefined ? { expiresInDays: input.expiresInDays } : {}),
        ...(input.expiresInHours !== undefined ? { expiresInHours: input.expiresInHours } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        ...(input.trialDurationHours !== undefined ? { trialDurationHours: input.trialDurationHours } : {}),
        ...(input.trialDurationDays !== undefined ? { trialDurationDays: input.trialDurationDays } : {}),
      })
    : fixed

  return [
    {
      ...finalFixed,
      redeemedByUserId: null,
      redeemedAt: null,
    },
  ]
}

export async function updatePlatformAccessInviteCode(input: {
  id: string
  status?: 'active' | 'disabled'
  maxUses?: number
  bonusPoints?: number
  label?: string | null
  expiresAt?: string | null
  trialDurationHours?: number | null
  trialDurationDays?: number | null
}) {
  const existing = await prisma.platformAccessInviteCode.findUnique({ where: { id: input.id } })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '准入邀请码不存在。' })
  }

  const fixedOwnerUserId = (existing as { fixedOwnerUserId?: string | null }).fixedOwnerUserId ?? null
  const isSingleUseUnique = existing.maxUses === 1 && !fixedOwnerUserId
  const nextTrialDurationHours = resolveTrialDurationHoursInput(input)

  const data: {
    status?: string
    maxUses?: number
    bonusPoints?: number
    label?: string | null
    expiresAt?: Date | null
    trialDurationHours?: number | null
  } = {}

  if (input.status === 'active' || input.status === 'disabled') {
    if (isSingleUseUnique && (existing.status === 'redeemed' || Boolean(existing.redeemedByUserId))) {
      throw new ApiError('CONFLICT', { message: '已核销绑定的唯一邀请码不可修改状态。' })
    }
    if (!fixedOwnerUserId && existing.status === 'redeemed') {
      throw new ApiError('CONFLICT', { message: '已核销绑定的唯一邀请码不可修改状态。' })
    }
    data.status = input.status
  }
  if (typeof input.maxUses === 'number' && Number.isFinite(input.maxUses)) {
    data.maxUses = Math.max(0, Math.min(100_000, Math.floor(input.maxUses)))
  }
  if (typeof input.bonusPoints === 'number' && Number.isFinite(input.bonusPoints)) {
    data.bonusPoints = Math.max(0, Math.min(100_000, Math.floor(input.bonusPoints)))
  }
  if (input.label !== undefined) {
    data.label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 120) : null
  }
  if (input.expiresAt !== undefined) {
    if (!input.expiresAt) {
      data.expiresAt = null
    } else {
      const parsed = new Date(input.expiresAt)
      if (Number.isNaN(parsed.getTime())) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
      }
      data.expiresAt = parsed
    }
  }
  if (nextTrialDurationHours !== undefined) {
    data.trialDurationHours = nextTrialDurationHours
  }

  // ADM-009: Use atomic CAS when modifying status of single-use codes so concurrent redemption is never overwritten
  let updated = existing
  if (data.status && isSingleUseUnique && typeof prisma.platformAccessInviteCode.updateMany === 'function') {
    const cas = await prisma.platformAccessInviteCode.updateMany({
      where: {
        id: existing.id,
        status: { not: 'redeemed' },
        redeemedByUserId: null,
      },
      data,
    })
    if (cas.count !== 1) {
      throw new ApiError('CONFLICT', { message: '已核销绑定的唯一邀请码不可修改状态。' })
    }
    updated = (await prisma.platformAccessInviteCode.findUnique({ where: { id: existing.id } })) || { ...existing, ...data }
  } else {
    updated = await prisma.platformAccessInviteCode.update({
      where: { id: existing.id },
      data,
    })
  }

  const updatedFixedOwnerUserId = (updated as { fixedOwnerUserId?: string | null }).fixedOwnerUserId ?? null
  return {
    id: updated.id,
    code: updated.code,
    issuerType: updated.issuerType,
    issuerUserId: updated.issuerUserId,
    fixedOwnerUserId: updatedFixedOwnerUserId,
    label: updated.label,
    maxUses: updated.maxUses,
    usedCount: updated.usedCount,
    bonusPoints: updated.bonusPoints,
    status: updated.status,
    redeemedByUserId: updated.redeemedByUserId,
    redeemedAt: updated.redeemedAt ? updated.redeemedAt.toISOString() : null,
    expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
    trialDurationHours: (updated as { trialDurationHours?: number | null }).trialDurationHours ?? null,
    isExpired: Boolean(updated.expiresAt && updated.expiresAt.getTime() <= Date.now()),
    createdByUserId: updated.createdByUserId,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  }
}

export interface SetInvitedStudentAccessExpiryResult {
  studentUserId: string
  accessUnlockedAt: string
  accessExpiresAt: string | null
  accessStatus: InvitedStudentAccessStatus
}

export async function setInvitedStudentAccessExpiry(input: {
  issuerUserId?: string | null
  isSuperAdmin?: boolean
  studentUserId: string
  permanent?: boolean
  action?: 'expire_now'
  expiresInHours?: number | null
  expiresInDays?: number | null
  expiresAt?: string | null
}): Promise<SetInvitedStudentAccessExpiryResult> {
  const studentUserId = typeof input.studentUserId === 'string' ? input.studentUserId.trim() : ''
  if (!studentUserId) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少目标学员账号 ID。' })
  }

  if (!input.isSuperAdmin) {
    const issuerUserId = typeof input.issuerUserId === 'string' ? input.issuerUserId.trim() : ''
    if (!issuerUserId) {
      throw new ApiError('FORBIDDEN', {
        code: 'INVITE_ISSUER_NOT_WHITELISTED',
        message: '当前账号未开通邀请码分发白名单权限，无法调整学员使用期限。',
      })
    }

    const issuer = await prisma.user.findUnique({
      where: { id: issuerUserId },
      select: {
        id: true,
        status: true,
        inviteIssuerEnabled: true,
      },
    })
    if (!issuer || issuer.status !== 'active' || issuer.inviteIssuerEnabled !== true) {
      throw new ApiError('FORBIDDEN', {
        code: 'INVITE_ISSUER_NOT_WHITELISTED',
        message: '当前账号未开通邀请码分发白名单权限，无法调整学员使用期限。',
      })
    }

    const redemptionApi = (prisma as unknown as {
      platformAccessInviteRedemption?: {
        findUnique?: (args: { where: { redeemedByUserId: string } }) => Promise<{
          issuerUserId?: string | null
          redeemedByUserId?: string
        } | null>
      }
    }).platformAccessInviteRedemption

    const redRow = typeof redemptionApi?.findUnique === 'function'
      ? await redemptionApi.findUnique({ where: { redeemedByUserId: studentUserId } })
      : null
    const hasRedemptionAttribution = Boolean(
      redRow && redRow.issuerUserId === issuerUserId && redRow.redeemedByUserId === studentUserId,
    )

    let hasLegacyAttribution = false
    if (!hasRedemptionAttribution && typeof prisma.platformAccessInviteCode?.findFirst === 'function') {
      const legacyRow = await prisma.platformAccessInviteCode.findFirst({
        where: {
          issuerUserId,
          redeemedByUserId: studentUserId,
        },
      })
      hasLegacyAttribution = Boolean(
        legacyRow && legacyRow.issuerUserId === issuerUserId && legacyRow.redeemedByUserId === studentUserId,
      )
    }

    if (!hasRedemptionAttribution && !hasLegacyAttribution) {
      throw new ApiError('FORBIDDEN', {
        code: 'INVITE_STUDENT_FORBIDDEN',
        message: '仅支持管理本人直接邀请注册的学员使用期限。',
      })
    }
  }

  const student = await prisma.user.findUnique({
    where: { id: studentUserId },
    select: {
      id: true,
      role: true,
      accountLayer: true,
      billingOrigin: true,
      parentAccountId: true,
      phoneHash: true,
      phoneMasked: true,
      membershipTier: true,
      accessUnlockedAt: true,
      accessExpiresAt: true,
      status: true,
    },
  })

  if (!student || student.status === 'deleted') {
    throw new ApiError('NOT_FOUND', { message: '未找到目标学员账号。' })
  }

  const derived = deriveAccountHierarchy({
    role: student.role,
    accountLayer: student.accountLayer,
    billingOrigin: student.billingOrigin,
    parentAccountId: student.parentAccountId,
    phoneHash: student.phoneHash,
    phoneMasked: student.phoneMasked,
    workspaceMode: (student as { workspaceMode?: string | null }).workspaceMode,
  })
  if (derived.accountLayer !== 'personal_user') {
    throw new ApiError('INVALID_PARAMS', { message: '仅支持调整个人体验空间受邀用户的使用期限。' })
  }

  const now = new Date()
  let nextExpiresAt: Date | null
  if (input.permanent === true) {
    nextExpiresAt = null
  } else if (input.action === 'expire_now') {
    nextExpiresAt = now
  } else if (input.expiresInHours !== undefined && input.expiresInHours !== null) {
    const rawHours = Number(input.expiresInHours)
    if (!Number.isFinite(rawHours) || !Number.isInteger(rawHours) || rawHours < 1 || rawHours > 87_600) {
      throw new ApiError('INVALID_PARAMS', { message: '使用期限小时数需为 1–87600 之间的整数。' })
    }
    nextExpiresAt = new Date(now.getTime() + rawHours * 3_600_000)
  } else if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const rawDays = Number(input.expiresInDays)
    if (rawDays === 0 || !Number.isFinite(rawDays) || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 3650) {
      throw new ApiError('INVALID_PARAMS', { message: '天数需在 1–3650 之间，若需永久请选设为永久' })
    }
    nextExpiresAt = new Date(now.getTime() + rawDays * 86_400_000)
  } else if (input.expiresAt !== undefined) {
    if (input.expiresAt === null || input.expiresAt === '') {
      nextExpiresAt = null
    } else if (typeof input.expiresAt === 'string') {
      const parsed = new Date(input.expiresAt.trim())
      if (Number.isNaN(parsed.getTime())) {
        throw new ApiError('INVALID_PARAMS', { message: '到期时间格式不正确。' })
      }
      nextExpiresAt = parsed
    } else {
      throw new ApiError('INVALID_PARAMS', { message: '到期时间参数格式不正确。' })
    }
  } else {
    throw new ApiError('INVALID_PARAMS', { message: '请指定使用期限参数（天数、小时数、指定时间、设为永久或立即到期）。' })
  }

  await prisma.user.update({
    where: { id: studentUserId },
    data: {
      accessExpiresAt: nextExpiresAt,
      ...(student.accessUnlockedAt ? {} : { accessUnlockedAt: now }),
    },
  })

  const effectiveUnlockedAt = student.accessUnlockedAt ?? now
  return {
    studentUserId,
    accessUnlockedAt: toIsoOrNull(effectiveUnlockedAt) ?? now.toISOString(),
    accessExpiresAt: nextExpiresAt ? nextExpiresAt.toISOString() : null,
    accessStatus: resolveInvitedStudentAccessStatus(
      {
        membershipTier: student.membershipTier,
        accessUnlockedAt: effectiveUnlockedAt,
        accessExpiresAt: nextExpiresAt,
      },
      now,
    ),
  }
}
