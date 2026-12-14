import { randomBytes } from 'node:crypto'
import { Prisma, type DealerProfile, type ReferralCode } from '@prisma/client'
import { ApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import {
  CODE_COOLDOWN_DAYS,
  CODE_RESERVATION_TTL_MS,
  DEALER_LEVEL_CONFIG,
  MAX_REFERRAL_DISCOUNT_BPS,
  generateDealerCustomerCode,
  generateRecruitSubDealerCode,
  isPersonalInviteCode,
  isTeamInviteCode,
  maskCustomerNickname,
  normalizeCodeInput,
  normalizeDealerLevel,
  validateVanityCode,
  type ReferralCodePurpose,
} from './constants'
import { SIGNUP_TRIAL_POLICY } from '@/lib/account/hierarchy'

const MINT_RATE_LIMIT_MAX = 3
const MINT_RATE_LIMIT_WINDOW_SEC = 60

const memoryMintRateWindows = new Map<string, number[]>()
const memoryReservationSlots = new Map<string, Map<string, number>>()

export function _resetCodeMemoryCachesForTest() {
  memoryMintRateWindows.clear()
  memoryReservationSlots.clear()
}

async function runSerializableTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    })
  } catch (error) {
    // Allow unit test prisma mocks that only accept a single callback argument.
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw error
    }
    const msg = error instanceof Error ? error.message : ''
    if (msg.includes('isolationLevel') || msg.includes('Expected 1 arguments')) {
      return await prisma.$transaction(fn)
    }
    throw error
  }
}

async function lockDealerProfileForUpdate(tx: Prisma.TransactionClient, userId: string) {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM dealer_profiles WHERE userId = ${userId} FOR UPDATE`)
  }
}

async function enforceMintRateLimit(dealerUserId: string, nowMs = Date.now()) {
  const key = `nori:refmint:${dealerUserId}`
  try {
    if (typeof redis?.incr === 'function' && redis.status === 'ready') {
      const count = await redis.incr(key)
      if (count === 1) {
        await redis.expire(key, MINT_RATE_LIMIT_WINDOW_SEC)
      }
      if (count > MINT_RATE_LIMIT_MAX) {
        throw new ApiError('RATE_LIMIT', {
          message: '生成推广码过于频繁，每分钟最多生成 3 枚，请稍后再试。',
        })
      }
      return
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
  }

  const cutoff = nowMs - MINT_RATE_LIMIT_WINDOW_SEC * 1000
  const recent = (memoryMintRateWindows.get(key) || []).filter((ts) => ts > cutoff)
  if (recent.length >= MINT_RATE_LIMIT_MAX) {
    throw new ApiError('RATE_LIMIT', {
      message: '生成推广码过于频繁，每分钟最多生成 3 枚，请稍后再试。',
    })
  }
  recent.push(nowMs)
  memoryMintRateWindows.set(key, recent)
}

export function isEnterpriseRecruitEligible(profile: DealerProfile | null | undefined): boolean {
  if (!profile) return false
  return (
    profile.status === 'active'
    && profile.entityType === 'enterprise'
    && profile.contractSignedAt != null
    && profile.parentDealerUserId == null
  )
}

async function generateUniqueReservedCode(
  tx: Prisma.TransactionClient,
  purpose: ReferralCodePurpose,
): Promise<string> {
  for (let i = 0; i < 8; i += 1) {
    const candidate = purpose === 'RECRUIT_SUB_DEALER'
      ? generateRecruitSubDealerCode()
      : generateDealerCustomerCode()
    const conflict = await tx.referralCode.findFirst({
      where: { reservedCode: candidate },
      select: { id: true },
    })
    if (!conflict) return candidate
  }
  throw new ApiError('INTERNAL_ERROR', { message: '分配推广码失败，请重试。' })
}

export async function ensureDealerProfileAndPrimaryCodeInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  options?: { entityType?: 'individual' | 'enterprise'; companyName?: string | null },
): Promise<{ profile: DealerProfile; primaryCode: ReferralCode | null }> {
  let profile = await tx.dealerProfile.findUnique({ where: { userId } })
  if (!profile) {
    profile = await tx.dealerProfile.create({
      data: {
        userId,
        level: 'L1',
        status: 'active',
        entityType: options?.entityType || 'individual',
        companyName: options?.companyName || null,
        customerSalt: randomBytes(16).toString('hex'),
      },
    })
  }

  await tx.dealerWallet.upsert({
    where: { dealerUserId: userId },
    create: { dealerUserId: userId },
    update: {},
  })

  const primaryLockKey = `${userId}:CUSTOMER_REF`
  let primaryCode = await tx.referralCode.findFirst({
    where: { primaryLockKey },
  })

  if (!primaryCode) {
    // v3.1 in-place upgrade: reuse the user's existing M/U unified share code as primary
    // ReferralCode so PPTs/courseware links never split into two competing codes.
    const userRecord = typeof tx.user?.findUnique === 'function'
      ? await tx.user.findUnique({
          where: { id: userId },
          select: { inviteCode: true },
        })
      : null
    const candidateFromUser = userRecord?.inviteCode ? normalizeCodeInput(userRecord.inviteCode) : ''
    let code: string | null = null
    if (candidateFromUser && isPersonalInviteCode(candidateFromUser)) {
      const conflict = await tx.referralCode.findFirst({
        where: { reservedCode: candidateFromUser },
        select: { id: true, dealerUserId: true },
      })
      if (!conflict) {
        code = candidateFromUser
      }
    }
    if (!code) {
      code = await generateUniqueReservedCode(tx, 'CUSTOMER_REF')
    }
    try {
      primaryCode = await tx.referralCode.create({
        data: {
          code,
          reservedCode: code,
          primaryLockKey,
          dealerUserId: userId,
          purpose: 'CUSTOMER_REF',
          isPrimary: true,
          isVanity: false,
          label: '默认主分享码',
          discountBps: MAX_REFERRAL_DISCOUNT_BPS,
          status: 'active',
        },
      })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        primaryCode = await tx.referralCode.findFirst({ where: { primaryLockKey } })
      } else {
        throw error
      }
    }
  }

  return { profile, primaryCode }
}

export async function ensureDealerProfileAndPrimaryCode(
  userId: string,
  options?: { entityType?: 'individual' | 'enterprise'; companyName?: string | null },
): Promise<{ profile: DealerProfile; primaryCode: ReferralCode | null }> {
  return await prisma.$transaction((tx) => ensureDealerProfileAndPrimaryCodeInTx(tx, userId, options))
}

export async function getDealerCodeQuotas(dealerUserId: string, profile: DealerProfile, now = new Date()) {
  const policy = DEALER_LEVEL_CONFIG[normalizeDealerLevel(profile.level)]
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000)

  const [codes, minted30d] = await Promise.all([
    prisma.referralCode.findMany({
      where: {
        dealerUserId,
        OR: [
          { status: 'active' },
          { status: 'disabled', cooldownUntil: { gt: now } },
        ],
      },
      select: {
        id: true,
        purpose: true,
        isVanity: true,
        status: true,
      },
    }),
    prisma.referralCode.count({
      where: {
        dealerUserId,
        isPrimary: false,
        createdAt: { gte: thirtyDaysAgo },
      },
    }),
  ])

  const usedActiveAndCooldown = codes.length
  const usedVanity = codes.filter((c) => c.isVanity).length
  const usedRecruit = codes.filter((c) => c.purpose === 'RECRUIT_SUB_DEALER').length
  const enterpriseEligible = isEnterpriseRecruitEligible(profile)

  return {
    level: policy.level,
    usedActiveAndCooldown,
    maxActiveAndCooldown: policy.maxActiveAndCooldownCodes,
    usedVanity,
    maxVanity: policy.maxVanityCodes,
    usedMint30d: minted30d,
    maxMint30d: policy.mintLimit30d,
    usedRecruit,
    maxRecruit: enterpriseEligible ? policy.maxRecruitCodes : 0,
    enterpriseRecruitEligible: enterpriseEligible,
  }
}

export interface MintReferralCodeInput {
  purpose?: ReferralCodePurpose
  vanityCode?: string | null
  label?: string | null
  utmSource?: string | null
  utmCampaign?: string | null
  discountBps?: number | null
  startsAt?: string | Date | null
  expiresAt?: string | Date | null
  maxRedemptions?: number | null
}

function parseOptionalDate(raw: string | Date | null | undefined, fieldLabel: string): Date | null {
  if (!raw) return null
  const date = raw instanceof Date ? raw : new Date(raw)
  if (Number.isNaN(date.getTime())) {
    throw new ApiError('INVALID_PARAMS', { message: `${fieldLabel} 日期格式不正确。` })
  }
  return date
}

export async function mintReferralCode(
  dealerUserId: string,
  input: MintReferralCodeInput,
  now = new Date(),
): Promise<ReferralCode> {
  const purpose: ReferralCodePurpose =
    input.purpose === 'RECRUIT_SUB_DEALER' ? 'RECRUIT_SUB_DEALER' : 'CUSTOMER_REF'

  await enforceMintRateLimit(dealerUserId, now.getTime())

  const requestedVanity = typeof input.vanityCode === 'string' && input.vanityCode.trim()
    ? input.vanityCode.trim()
    : null

  if (requestedVanity && purpose === 'RECRUIT_SUB_DEALER') {
    throw new ApiError('INVALID_PARAMS', { message: '二级合作机构招募码不支持自定义靓号。' })
  }

  let validatedVanityCode: string | null = null
  if (requestedVanity) {
    const check = validateVanityCode(requestedVanity)
    if (!check.ok) {
      throw new ApiError('INVALID_PARAMS', { message: check.reason })
    }
    validatedVanityCode = check.code
  }

  const startsAt = parseOptionalDate(input.startsAt, '生效时间')
  const expiresAt = parseOptionalDate(input.expiresAt, '到期时间')
  if (startsAt && expiresAt && expiresAt <= startsAt) {
    throw new ApiError('INVALID_PARAMS', { message: '到期时间必须晚于生效时间。' })
  }

  const maxRedemptions =
    input.maxRedemptions != null && Number.isFinite(Number(input.maxRedemptions))
      ? Math.max(1, Math.floor(Number(input.maxRedemptions)))
      : null

  const requestedDiscountBps =
    purpose === 'RECRUIT_SUB_DEALER'
      ? 0
      : input.discountBps != null && Number.isFinite(Number(input.discountBps))
        ? Math.max(0, Math.min(MAX_REFERRAL_DISCOUNT_BPS, Math.round(Number(input.discountBps))))
        : MAX_REFERRAL_DISCOUNT_BPS

  const label = typeof input.label === 'string' && input.label.trim()
    ? input.label.trim().slice(0, 64)
    : (purpose === 'RECRUIT_SUB_DEALER' ? '签约机构招募码' : '渠道活动推广码')

  try {
    return await runSerializableTransaction(async (tx) => {
      await lockDealerProfileForUpdate(tx, dealerUserId)
      const profile = await tx.dealerProfile.findUnique({ where: { userId: dealerUserId } })
      if (!profile) {
        throw new ApiError('CONFLICT', { code: 'DEALER_NOT_ENROLLED', message: '请先开通推广官资格。' })
      }
      if (profile.status !== 'active') {
        throw new ApiError('FORBIDDEN', { code: 'DEALER_READ_ONLY', message: '当前推广官状态不可新建推广码。' })
      }

      const policy = DEALER_LEVEL_CONFIG[normalizeDealerLevel(profile.level)]
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000)

      const [occupyingCodes, minted30d] = await Promise.all([
        tx.referralCode.findMany({
          where: {
            dealerUserId,
            OR: [
              { status: 'active' },
              { status: 'disabled', cooldownUntil: { gt: now } },
            ],
          },
          select: { id: true, purpose: true, isVanity: true },
        }),
        tx.referralCode.count({
          where: {
            dealerUserId,
            isPrimary: false,
            createdAt: { gte: thirtyDaysAgo },
          },
        }),
      ])

      if (occupyingCodes.length >= policy.maxActiveAndCooldownCodes) {
        throw new ApiError('CONFLICT', {
          code: 'CODE_QUOTA_EXCEEDED',
          message: `当前 ${policy.level} 最多持有 ${policy.maxActiveAndCooldownCodes} 枚有效或冷静期内的推广码。`,
        })
      }

      if (minted30d >= policy.mintLimit30d) {
        throw new ApiError('CONFLICT', {
          code: 'MINT_30D_QUOTA_EXCEEDED',
          message: `近 30 天生成推广码次数已达 ${policy.level} 上限（${policy.mintLimit30d} 次）。`,
        })
      }

      if (validatedVanityCode) {
        if (policy.maxVanityCodes <= 0) {
          throw new ApiError('FORBIDDEN', {
            code: 'VANITY_REQUIRES_L2',
            message: '升级至 L2 认证合伙人后方可创建自定义英文/数字靓号。',
          })
        }
        const vanityCount = occupyingCodes.filter((c) => c.isVanity).length
        if (vanityCount >= policy.maxVanityCodes) {
          throw new ApiError('CONFLICT', {
            code: 'VANITY_QUOTA_EXCEEDED',
            message: `当前 ${policy.level} 最多拥有 ${policy.maxVanityCodes} 枚自定义靓号。`,
          })
        }

        const existingReservation = await tx.referralCode.findFirst({
          where: { reservedCode: validatedVanityCode },
        })
        if (existingReservation) {
          const inActiveOrCooldown =
            existingReservation.status === 'active'
            || (existingReservation.status === 'disabled'
              && existingReservation.cooldownUntil != null
              && existingReservation.cooldownUntil.getTime() > now.getTime())

          if (inActiveOrCooldown) {
            throw new ApiError('CONFLICT', {
              code: 'CODE_ALREADY_TAKEN',
              message: `推广码 ${validatedVanityCode} 已被占用或仍在 90 天回收冷静期内。`,
            })
          }

          // Corner Case #12: Lazy day-91 release inside the same Serializable transaction.
          await tx.referralCode.update({
            where: { id: existingReservation.id },
            data: {
              status: 'archived',
              reservedCode: null,
            },
          })
        }
      }

      if (purpose === 'RECRUIT_SUB_DEALER') {
        if (!isEnterpriseRecruitEligible(profile)) {
          throw new ApiError('FORBIDDEN', {
            code: 'ENTERPRISE_CONTRACT_REQUIRED',
            message: '仅限已签约且无归属上级的合作机构主号可签发一级分销商招募码。',
          })
        }
        const recruitCount = occupyingCodes.filter((c) => c.purpose === 'RECRUIT_SUB_DEALER').length
        if (recruitCount >= policy.maxRecruitCodes) {
          throw new ApiError('CONFLICT', {
            code: 'RECRUIT_QUOTA_EXCEEDED',
            message: `当前 ${policy.level} 机构最多同时持有 ${policy.maxRecruitCodes} 枚招募码。`,
          })
        }
      }

      const finalCode = validatedVanityCode || (await generateUniqueReservedCode(tx, purpose))

      return await tx.referralCode.create({
        data: {
          code: finalCode,
          reservedCode: finalCode,
          primaryLockKey: null,
          dealerUserId,
          purpose,
          isPrimary: false,
          isVanity: Boolean(validatedVanityCode),
          label,
          utmSource: typeof input.utmSource === 'string' && input.utmSource.trim() ? input.utmSource.trim().slice(0, 64) : null,
          utmCampaign: typeof input.utmCampaign === 'string' && input.utmCampaign.trim() ? input.utmCampaign.trim().slice(0, 64) : null,
          discountBps: requestedDiscountBps,
          startsAt,
          expiresAt,
          maxRedemptions,
          usedRedemptions: 0,
          status: 'active',
        },
      })
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError('CONFLICT', {
        code: 'CODE_ALREADY_TAKEN',
        message: '该推广码刚被他人抢注或处于冷静期，请换用其他编码。',
      })
    }
    throw error
  }
}

export async function disableReferralCode(
  dealerUserId: string,
  codeId: string,
  now = new Date(),
): Promise<ReferralCode> {
  const row = await prisma.referralCode.findFirst({
    where: { id: codeId, dealerUserId },
  })
  if (!row) {
    throw new ApiError('NOT_FOUND', { message: '推广码不存在或无权操作。' })
  }
  if (row.isPrimary) {
    throw new ApiError('CONFLICT', {
      code: 'PRIMARY_CODE_PROTECTED',
      message: '主推广码支持长期兜底归因，不可停用或删除。',
    })
  }
  if (row.status === 'archived') {
    throw new ApiError('CONFLICT', { message: '该推广码已归档。' })
  }
  if (row.status === 'disabled') {
    return row
  }

  const cooldownUntil = new Date(now.getTime() + CODE_COOLDOWN_DAYS * 86_400_000)
  return await prisma.referralCode.update({
    where: { id: row.id },
    data: {
      status: 'disabled',
      disabledAt: now,
      cooldownUntil,
      // Explicitly retain `reservedCode` for 90 days so hijacking old shares is blocked.
    },
  })
}

export async function updateReferralCodeLabel(
  dealerUserId: string,
  codeId: string,
  labelRaw: string,
): Promise<ReferralCode> {
  const row = await prisma.referralCode.findFirst({
    where: { id: codeId, dealerUserId },
  })
  if (!row) {
    throw new ApiError('NOT_FOUND', { message: '推广码不存在或无权操作。' })
  }
  const label = labelRaw.trim().slice(0, 64)
  if (!label) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入有效的渠道标签。' })
  }
  return await prisma.referralCode.update({
    where: { id: row.id },
    data: { label },
  })
}

export async function archiveExpiredCooldownCodes(now = new Date()) {
  if (typeof prisma.referralCode?.updateMany !== 'function') {
    return { archived: 0 }
  }
  const res = await prisma.referralCode.updateMany({
    where: {
      status: 'disabled',
      cooldownUntil: { lte: now },
      reservedCode: { not: null },
    },
    data: {
      status: 'archived',
      reservedCode: null,
    },
  })
  return { archived: res.count }
}

export async function countActiveRedemptionSlots(codeId: string, nowMs = Date.now()): Promise<number> {
  const key = `nori:refslots:${codeId}`
  try {
    if (typeof redis?.zremrangebyscore === 'function' && redis.status === 'ready') {
      await redis.zremrangebyscore(key, 0, nowMs)
      return await redis.zcard(key)
    }
  } catch {
    // Fallback to in-memory slot tracking.
  }

  const map = memoryReservationSlots.get(key)
  if (!map) return 0
  for (const [orderNo, exp] of map.entries()) {
    if (exp <= nowMs) map.delete(orderNo)
  }
  return map.size
}

export async function reserveRedemptionSlot(codeId: string, orderNo: string, nowMs = Date.now()) {
  const key = `nori:refslots:${codeId}`
  const expiresAtMs = nowMs + CODE_RESERVATION_TTL_MS
  try {
    if (typeof redis?.zadd === 'function' && redis.status === 'ready') {
      await redis.zadd(key, expiresAtMs, orderNo)
      await redis.pexpire(key, CODE_RESERVATION_TTL_MS + 60_000)
      return
    }
  } catch {
    // Fallback
  }

  let map = memoryReservationSlots.get(key)
  if (!map) {
    map = new Map<string, number>()
    memoryReservationSlots.set(key, map)
  }
  map.set(orderNo, expiresAtMs)
}

export async function releaseRedemptionSlot(codeId: string, orderNo: string) {
  const key = `nori:refslots:${codeId}`
  try {
    if (typeof redis?.zrem === 'function' && redis.status === 'ready') {
      await redis.zrem(key, orderNo)
    }
  } catch {
    // Fallback
  }
  memoryReservationSlots.get(key)?.delete(orderNo)
}

export interface ResolvedReferralCode {
  track: 'C_INVITE' | 'DEALER_REF' | 'RECRUIT'
  purpose: 'C_INVITE' | 'CUSTOMER_REF' | 'RECRUIT_SUB_DEALER'
  code: string
  referrerUserId: string
  dealerUserId: string | null
  referralCodeId: string | null
  discountBps: number
  maxRedemptions: number | null
  utmSource: string | null
  utmCampaign: string | null
  fallbackUsed: boolean
  fallbackReason?: string
}

export async function resolveActiveReferralCode(
  rawCode: string,
  now = new Date(),
): Promise<ResolvedReferralCode | null> {
  const normalized = normalizeCodeInput(rawCode)
  if (!normalized) return null

  // 1. Check active ReferralCode first (covers upgraded M/U primary codes, C/R cohort codes, P/S channel invites, and vanity codes).
  const codeRow = await prisma.referralCode.findFirst({
    where: {
      reservedCode: normalized,
      status: 'active',
    },
  })

  if (!codeRow) {
    // 2. Fallback to User.inviteCode (M or legacy U).
    if (!isPersonalInviteCode(normalized)) return null
    const user = await prisma.user.findUnique({
      where: { inviteCode: normalized },
      select: { id: true, status: true },
    })
    if (!user || user.status !== 'active') return null

    // CC-02: If the holder is already an active (non-banned) dealer whose primary ReferralCode
    // still uses a legacy R code, route their old U/M share code to DEALER_REF automatically.
    const existingDealer = await prisma.dealerProfile.findUnique({
      where: { userId: user.id },
      select: { status: true },
    })
    if (existingDealer && existingDealer.status !== 'banned') {
      const primaryDealerCode = await prisma.referralCode.findFirst({
        where: {
          dealerUserId: user.id,
          purpose: 'CUSTOMER_REF',
          isPrimary: true,
          status: 'active',
        },
      })
      if (primaryDealerCode) {
        return {
          track: 'DEALER_REF',
          purpose: 'CUSTOMER_REF',
          code: normalized,
          referrerUserId: user.id,
          dealerUserId: user.id,
          referralCodeId: primaryDealerCode.id,
          discountBps: Math.max(0, Math.min(MAX_REFERRAL_DISCOUNT_BPS, primaryDealerCode.discountBps)),
          maxRedemptions: null,
          utmSource: null,
          utmCampaign: null,
          fallbackUsed: false,
        }
      }
    }

    return {
      track: 'C_INVITE',
      purpose: 'C_INVITE',
      code: normalized,
      referrerUserId: user.id,
      dealerUserId: null,
      referralCodeId: null,
      discountBps: 0,
      maxRedemptions: null,
      utmSource: null,
      utmCampaign: null,
      fallbackUsed: false,
    }
  }

  const dealerProfile = await prisma.dealerProfile.findUnique({
    where: { userId: codeRow.dealerUserId },
    select: { status: true, entityType: true, contractSignedAt: true, parentDealerUserId: true },
  })
  if (!dealerProfile || dealerProfile.status === 'banned') return null

  if (codeRow.purpose === 'RECRUIT_SUB_DEALER') {
    if (
      dealerProfile.status !== 'active'
      || dealerProfile.entityType !== 'enterprise'
      || dealerProfile.contractSignedAt == null
      || dealerProfile.parentDealerUserId != null
    ) {
      return null
    }
    if (codeRow.startsAt && codeRow.startsAt.getTime() > now.getTime()) {
      return null
    }
    if (codeRow.expiresAt && codeRow.expiresAt.getTime() <= now.getTime()) {
      return null
    }
    if (codeRow.maxRedemptions != null && codeRow.usedRedemptions >= codeRow.maxRedemptions) {
      return null
    }
    return {
      track: 'RECRUIT',
      purpose: 'RECRUIT_SUB_DEALER',
      code: codeRow.code,
      referrerUserId: codeRow.dealerUserId,
      dealerUserId: codeRow.dealerUserId,
      referralCodeId: codeRow.id,
      discountBps: 0,
      maxRedemptions: codeRow.maxRedemptions,
      utmSource: codeRow.utmSource,
      utmCampaign: codeRow.utmCampaign,
      fallbackUsed: false,
    }
  }

  const beforeStart = Boolean(codeRow.startsAt && codeRow.startsAt.getTime() > now.getTime())
  const pastExpiry = Boolean(codeRow.expiresAt && codeRow.expiresAt.getTime() <= now.getTime())
  let overCapacity = false
  if (codeRow.maxRedemptions != null) {
    const reservedSlots = await countActiveRedemptionSlots(codeRow.id, now.getTime())
    if (codeRow.usedRedemptions + reservedSlots >= codeRow.maxRedemptions) {
      overCapacity = true
    }
  }

  if (beforeStart || pastExpiry || overCapacity) {
    // Graceful fallback to dealer's primary code so customer attribution isn't lost on expired/full campaign codes.
    const primary = codeRow.isPrimary
      ? codeRow
      : await prisma.referralCode.findFirst({
          where: {
            dealerUserId: codeRow.dealerUserId,
            purpose: 'CUSTOMER_REF',
            isPrimary: true,
            status: 'active',
          },
        })
    if (!primary) return null
    return {
      track: 'DEALER_REF',
      purpose: 'CUSTOMER_REF',
      code: primary.code,
      referrerUserId: primary.dealerUserId,
      dealerUserId: primary.dealerUserId,
      referralCodeId: primary.id,
      discountBps: beforeStart || pastExpiry || overCapacity ? 0 : Math.min(MAX_REFERRAL_DISCOUNT_BPS, primary.discountBps),
      maxRedemptions: null,
      utmSource: codeRow.utmSource,
      utmCampaign: codeRow.utmCampaign,
      fallbackUsed: !codeRow.isPrimary,
      fallbackReason: overCapacity ? 'CAMPAIGN_CAP_REACHED' : 'CAMPAIGN_EXPIRED',
    }
  }

  return {
    track: 'DEALER_REF',
    purpose: 'CUSTOMER_REF',
    code: codeRow.code,
    referrerUserId: codeRow.dealerUserId,
    dealerUserId: codeRow.dealerUserId,
    referralCodeId: codeRow.id,
    discountBps: Math.max(0, Math.min(MAX_REFERRAL_DISCOUNT_BPS, codeRow.discountBps)),
    maxRedemptions: codeRow.maxRedemptions,
    utmSource: codeRow.utmSource,
    utmCampaign: codeRow.utmCampaign,
    fallbackUsed: false,
  }
}

export interface CodePreviewResult {
  valid: boolean
  namespace: 'SHARE_CODE' | 'CHANNEL_INVITE' | 'TEAM_INVITE' | 'UNKNOWN'
  code: string
  track?: 'C_INVITE' | 'DEALER_REF' | 'RECRUIT'
  referrerLabel?: string
  teamName?: string
  remainingSeats?: number
  discountBps?: number
  redirectPath?: string
  reason?: string
  policy: typeof SIGNUP_TRIAL_POLICY
}

/**
 * Safe public cross-namespace code validator for `/`, `/auth/signup`, and `/works`.
 * Never leaks unmasked PII (only masked nickname or signed enterprise company name).
 */
export async function previewCodeAcrossNamespaces(
  rawCode: string,
  now = new Date(),
): Promise<CodePreviewResult> {
  const normalized = normalizeCodeInput(rawCode)
  if (!normalized) {
    return { valid: false, namespace: 'UNKNOWN', code: '', reason: '请输入有效的分享码或邀请码。', policy: SIGNUP_TRIAL_POLICY }
  }

  if (isTeamInviteCode(normalized)) {
    const teamDelegate = (prisma as unknown as {
      teamInviteCode?: {
        findUnique?: (args: unknown) => Promise<{
          code: string
          workspaceOwnerId: string
          status: string
          maxUses: number
          usedCount: number
          expiresAt: Date | null
        } | null>
      }
    }).teamInviteCode
    if (typeof teamDelegate?.findUnique === 'function') {
      const invite = await teamDelegate.findUnique({ where: { code: normalized } })
      if (
        invite
        && invite.status === 'active'
        && invite.usedCount < invite.maxUses
        && (!invite.expiresAt || invite.expiresAt.getTime() > now.getTime())
      ) {
        const [profile, activeSubs] = await Promise.all([
          prisma.workspaceTeamProfile.findUnique({
            where: { userId: invite.workspaceOwnerId },
            select: { displayName: true, mode: true, seatLimit: true, teamSeatsFrozen: true },
          }),
          prisma.user.count({
            where: {
              workspaceOwnerId: invite.workspaceOwnerId,
              id: { not: invite.workspaceOwnerId },
              status: { not: 'deleted' },
            },
          }),
        ])
        const remainingSeats = profile && profile.mode === 'team' && !profile.teamSeatsFrozen
          ? Math.max(0, profile.seatLimit - 1 - activeSubs)
          : 0
        if (profile && remainingSeats > 0) {
          return {
            valid: true,
            namespace: 'TEAM_INVITE',
            code: invite.code,
            teamName: profile.displayName || '团队工作区',
            remainingSeats,
            redirectPath: `/join/team?code=${encodeURIComponent(invite.code)}`,
            policy: SIGNUP_TRIAL_POLICY,
          }
        }
        return {
          valid: false,
          namespace: 'TEAM_INVITE',
          code: normalized,
          reason: '该团队邀请码已失效或当前团队席位已满，请联系团队管理员重新生成。',
          policy: SIGNUP_TRIAL_POLICY,
        }
      }
    }
    return {
      valid: false,
      namespace: 'TEAM_INVITE',
      code: normalized,
      reason: '该团队邀请码无效或已过期，请联系团队管理员重新获取。',
      policy: SIGNUP_TRIAL_POLICY,
    }
  }

  const resolved = await resolveActiveReferralCode(normalized, now)
  if (!resolved) {
    return {
      valid: false,
      namespace: 'UNKNOWN',
      code: normalized,
      reason: '未找到有效的分享码或邀请码，请核对后重试。',
      policy: SIGNUP_TRIAL_POLICY,
    }
  }

  const [user, dealer] = await Promise.all([
    prisma.user.findUnique({
      where: { id: resolved.referrerUserId },
      select: { name: true },
    }),
    prisma.dealerProfile.findUnique({
      where: { userId: resolved.referrerUserId },
      select: { entityType: true, companyName: true, contractSignedAt: true },
    }),
  ])

  const referrerLabel =
    dealer?.entityType === 'enterprise' && dealer.contractSignedAt && dealer.companyName
      ? dealer.companyName
      : maskCustomerNickname(user?.name)

  if (resolved.track === 'RECRUIT') {
    return {
      valid: true,
      namespace: 'CHANNEL_INVITE',
      track: 'RECRUIT',
      code: resolved.code,
      referrerLabel,
      discountBps: 0,
      redirectPath: `/partner?join=${encodeURIComponent(resolved.code)}`,
      policy: SIGNUP_TRIAL_POLICY,
    }
  }

  return {
    valid: true,
    namespace: 'SHARE_CODE',
    track: resolved.track,
    code: resolved.code,
    referrerLabel,
    discountBps: resolved.discountBps,
    policy: SIGNUP_TRIAL_POLICY,
  }
}
