import { Prisma, type ReferralAttribution } from '@prisma/client'
import { ApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import {
  ensureDealerProfileAndPrimaryCodeInTx,
  isEnterpriseRecruitEligible,
  resolveActiveReferralCode,
} from './codes'
import {
  ATTRIBUTION_OVERRIDE_WINDOW_DAYS,
  IDENTITY_LINK_DAYS,
  hashVisitorToken,
  normalizeCodeInput,
  shanghaiDateKey,
  signRefCookiePayload,
  verifyRefCookiePayload,
  type RefCookiePayload,
} from './constants'

const memoryDailyUvSets = new Map<string, Set<string>>()
const MAX_MEMORY_UV_KEYS = 500
const MAX_MEMORY_UV_HASHES_PER_KEY = 5_000

export function _resetAttributionMemoryCachesForTest() {
  memoryDailyUvSets.clear()
}

function pruneMemoryDailyUvSets(activeStatDate: string) {
  const activeSuffix = `:${activeStatDate}`
  for (const existingKey of memoryDailyUvSets.keys()) {
    if (!existingKey.endsWith(activeSuffix)) {
      memoryDailyUvSets.delete(existingKey)
    }
  }
  while (memoryDailyUvSets.size >= MAX_MEMORY_UV_KEYS) {
    const oldestKey = memoryDailyUvSets.keys().next().value
    if (oldestKey === undefined) break
    memoryDailyUvSets.delete(oldestKey)
  }
}

async function markDailyUniqueVisitor(codeId: string, statDate: string, visitorHash: string): Promise<boolean> {
  const key = `nori:refuv:${codeId}:${statDate}`
  try {
    if (typeof redis?.sadd === 'function' && redis.status === 'ready') {
      const added = await redis.sadd(key, visitorHash)
      if (added > 0) {
        await redis.expire(key, 3 * 86_400)
      }
      return added > 0
    }
  } catch {
    // Fallback
  }

  let set = memoryDailyUvSets.get(key)
  if (!set) {
    pruneMemoryDailyUvSets(statDate)
    set = new Set<string>()
    memoryDailyUvSets.set(key, set)
  }
  if (set.has(visitorHash)) return false
  if (set.size >= MAX_MEMORY_UV_HASHES_PER_KEY) {
    return false
  }
  set.add(visitorHash)
  return true
}

export async function incrementDailyStatInTx(
  tx: Prisma.TransactionClient,
  params: {
    referralCodeId: string
    dealerUserId: string
    statDate: string
    clicks?: number
    uniqueVisitors?: number
    signups?: number
    firstPaidUsers?: number
    paidOrders?: number
    gmvFen?: number
    commissionCny?: number
  },
) {
  if (typeof tx.referralCodeDailyStat?.upsert !== 'function') return
  await tx.referralCodeDailyStat.upsert({
    where: {
      referralCodeId_statDate: {
        referralCodeId: params.referralCodeId,
        statDate: params.statDate,
      },
    },
    create: {
      referralCodeId: params.referralCodeId,
      dealerUserId: params.dealerUserId,
      statDate: params.statDate,
      clicks: params.clicks ?? 0,
      uniqueVisitors: params.uniqueVisitors ?? 0,
      signups: params.signups ?? 0,
      firstPaidUsers: params.firstPaidUsers ?? 0,
      paidOrders: params.paidOrders ?? 0,
      gmvFen: params.gmvFen ?? 0,
      commissionCny: params.commissionCny ?? 0,
    },
    update: {
      ...(params.clicks ? { clicks: { increment: params.clicks } } : {}),
      ...(params.uniqueVisitors ? { uniqueVisitors: { increment: params.uniqueVisitors } } : {}),
      ...(params.signups ? { signups: { increment: params.signups } } : {}),
      ...(params.firstPaidUsers ? { firstPaidUsers: { increment: params.firstPaidUsers } } : {}),
      ...(params.paidOrders ? { paidOrders: { increment: params.paidOrders } } : {}),
      ...(params.gmvFen ? { gmvFen: { increment: params.gmvFen } } : {}),
      ...(params.commissionCny ? { commissionCny: { increment: params.commissionCny } } : {}),
    },
  })
}

export async function touchReferralClick(input: {
  code: string
  utmSource?: string | null
  utmCampaign?: string | null
  landingPath?: string | null
  visitorId: string
  clientIp?: string | null
  now?: Date
}) {
  const now = input.now || new Date()
  const resolved = await resolveActiveReferralCode(input.code, now)
  if (!resolved || resolved.purpose === 'RECRUIT_SUB_DEALER') {
    return {
      valid: false as const,
      cookieValue: null,
    }
  }

  const visitorHash = hashVisitorToken(input.visitorId)
  const ipHash = input.clientIp ? hashVisitorToken(`ip:${input.clientIp}`) : null
  const statDate = shanghaiDateKey(now)

  if (typeof prisma.referralClickEvent?.create === 'function') {
    await prisma.referralClickEvent.create({
      data: {
        referralCodeId: resolved.referralCodeId,
        dealerUserId: resolved.dealerUserId,
        codeUsed: resolved.code,
        visitorHash,
        ipHash,
        utmSource: input.utmSource?.slice(0, 64) || resolved.utmSource || null,
        utmCampaign: input.utmCampaign?.slice(0, 64) || resolved.utmCampaign || null,
        landingPath: input.landingPath?.slice(0, 255) || null,
      },
    })
  }

  if (resolved.referralCodeId && resolved.dealerUserId) {
    const isUnique = await markDailyUniqueVisitor(resolved.referralCodeId, statDate, visitorHash)
    await prisma.$transaction(async (tx) => {
      await incrementDailyStatInTx(tx, {
        referralCodeId: resolved.referralCodeId!,
        dealerUserId: resolved.dealerUserId!,
        statDate,
        clicks: 1,
        uniqueVisitors: isUnique ? 1 : 0,
      })
    })
  }

  const cookiePayload: RefCookiePayload = {
    code: resolved.code,
    ts: now.getTime(),
    utmSource: input.utmSource?.slice(0, 64) || resolved.utmSource || null,
    utmCampaign: input.utmCampaign?.slice(0, 64) || resolved.utmCampaign || null,
  }

  return {
    valid: true as const,
    track: resolved.track,
    code: resolved.code,
    discountBps: resolved.discountBps,
    cookieValue: signRefCookiePayload(cookiePayload),
  }
}

export function sortIdentityPair(id1: string, id2: string): [string, string] {
  return id1 < id2 ? [id1, id2] : [id2, id1]
}

export async function recordAccountIdentityLink(
  userId1: string | null | undefined,
  userId2: string | null | undefined,
  linkType: 'personal_from_member' | 'same_phone' | 'same_payer_channel',
  sourceMetadata?: Record<string, unknown>,
  now = new Date(),
) {
  if (!userId1 || !userId2 || userId1 === userId2) return null
  if (typeof prisma.accountIdentityLink?.upsert !== 'function') return null

  const [userIdA, userIdB] = sortIdentityPair(userId1, userId2)
  const expiresAt = new Date(now.getTime() + IDENTITY_LINK_DAYS * 86_400_000)

  return await prisma.accountIdentityLink.upsert({
    where: { userIdA_userIdB: { userIdA, userIdB } },
    create: {
      userIdA,
      userIdB,
      linkType,
      ...(sourceMetadata ? { sourceMetadata: sourceMetadata as Prisma.InputJsonValue } : {}),
      expiresAt,
    },
    update: {
      linkType,
      expiresAt,
      ...(sourceMetadata ? { sourceMetadata: sourceMetadata as Prisma.InputJsonValue } : {}),
    },
  })
}

export async function hasActiveIdentityLink(
  userId1: string | null | undefined,
  userId2: string | null | undefined,
  now = new Date(),
): Promise<boolean> {
  if (!userId1 || !userId2) return false
  if (userId1 === userId2) return true
  if (typeof prisma.accountIdentityLink?.findUnique !== 'function') return false

  const [userIdA, userIdB] = sortIdentityPair(userId1, userId2)
  const link = await prisma.accountIdentityLink.findUnique({
    where: { userIdA_userIdB: { userIdA, userIdB } },
    select: { expiresAt: true },
  })
  return Boolean(link && link.expiresAt.getTime() > now.getTime())
}

export async function bindAttributionOnSignup(input: {
  newUserId: string
  manualCode?: string | null
  cookieToken?: string | null
  intent?: string | null
  previousSessionUserId?: string | null
  previousWorkspaceOwnerId?: string | null
  now?: Date
}): Promise<{ bound: boolean; attribution?: ReferralAttribution | null; droppedTeamCookie: boolean }> {
  const now = input.now || new Date()
  let droppedTeamCookie = false

  // Corner Case #3: B2B team subaccount switching to personal account writes 180d identity link
  // and explicitly drops any pre-existing team/device referral cookie.
  if (input.intent === 'personal_from_member') {
    await recordAccountIdentityLink(
      input.newUserId,
      input.previousWorkspaceOwnerId,
      'personal_from_member',
      { reason: 'b2b_subaccount_personal_switch', previousSessionUserId: input.previousSessionUserId || null },
      now,
    )
    if (input.previousSessionUserId && input.previousSessionUserId !== input.previousWorkspaceOwnerId) {
      await recordAccountIdentityLink(
        input.newUserId,
        input.previousSessionUserId,
        'personal_from_member',
        { reason: 'b2b_subaccount_personal_switch_actor' },
        now,
      )
    }

    if (input.cookieToken) {
      droppedTeamCookie = true
      await prisma.referralAttributionAudit.create({
        data: {
          referredUserId: input.newUserId,
          action: 'drop_team_cookie',
          reason: 'Corner Case #3: B2B 成员注册个人账号自动清理旧会话推荐归因 Cookie',
        },
      })
    }
  }

  const manualNormalized = normalizeCodeInput(input.manualCode)
  const verifiedCookie = !droppedTeamCookie && input.intent !== 'personal_from_member'
    ? verifyRefCookiePayload(input.cookieToken, now.getTime())
    : null

  const candidateCode = manualNormalized || verifiedCookie?.code || ''
  const sourceKind = manualNormalized ? 'signup_manual' : 'signup_url'
  if (!candidateCode) {
    return { bound: false, attribution: null, droppedTeamCookie }
  }

  const resolved = await resolveActiveReferralCode(candidateCode, now)
  if (!resolved || resolved.purpose === 'RECRUIT_SUB_DEALER') {
    return { bound: false, attribution: null, droppedTeamCookie }
  }
  if (resolved.referrerUserId === input.newUserId) {
    return { bound: false, attribution: null, droppedTeamCookie }
  }
  if (await hasActiveIdentityLink(input.newUserId, resolved.referrerUserId, now)) {
    return { bound: false, attribution: null, droppedTeamCookie }
  }

  const track = resolved.track === 'C_INVITE' ? 'C_INVITE' : 'DEALER_REF'
  const statDate = shanghaiDateKey(now)

  const attribution = await prisma.$transaction(async (tx) => {
    const existing = await tx.referralAttribution.findUnique({
      where: { referredUserId: input.newUserId },
    })
    if (existing) return existing

    const created = await tx.referralAttribution.create({
      data: {
        referredUserId: input.newUserId,
        track,
        referrerUserId: resolved.referrerUserId,
        dealerUserId: resolved.dealerUserId,
        referralCodeId: resolved.referralCodeId,
        codeUsedSnapshot: resolved.code,
        sourceKind,
        status: 'SOFT_BOUND',
        overrideCount: 0,
        boundAt: now,
      },
    })

    await tx.referralAttributionAudit.create({
      data: {
        attributionId: created.id,
        referredUserId: input.newUserId,
        action: 'bind',
        toReferrerUserId: resolved.referrerUserId,
        toCode: resolved.code,
        reason: `注册归因绑定 (${sourceKind}, track=${track})`,
      },
    })

    if (resolved.referralCodeId && resolved.dealerUserId) {
      await incrementDailyStatInTx(tx, {
        referralCodeId: resolved.referralCodeId,
        dealerUserId: resolved.dealerUserId,
        statDate,
        signups: 1,
      })
    }

    return created
  })

  return { bound: true, attribution, droppedTeamCookie }
}

export async function bindOrOverrideAttributionBeforePayment(input: {
  userId: string
  rawCode: string
  excludeOrderId?: string | null
  now?: Date
}) {
  const now = input.now || new Date()
  const resolved = await resolveActiveReferralCode(input.rawCode, now)
  if (!resolved || resolved.purpose === 'RECRUIT_SUB_DEALER') {
    throw new ApiError('INVALID_PARAMS', { message: '推广码或邀请码无效、已停用或不属于客户下单码。' })
  }
  if (resolved.referrerUserId === input.userId) {
    throw new ApiError('CONFLICT', { code: 'SELF_REFERRAL_FORBIDDEN', message: '不能使用自己的推广码下单。' })
  }
  if (await hasActiveIdentityLink(input.userId, resolved.referrerUserId, now)) {
    throw new ApiError('FORBIDDEN', {
      code: 'IDENTITY_LINKED_REFERRAL_BLOCKED',
      message: '检测到关联账号身份保护期，该推荐码暂不可用于本次绑定。',
    })
  }

  return await prisma.$transaction(async (tx) => {
    const existing = await tx.referralAttribution.findUnique({
      where: { referredUserId: input.userId },
    })

    if (!existing) {
      const priorOrder = typeof tx.paymentOrder?.findFirst === 'function'
        ? await tx.paymentOrder.findFirst({
            where: {
              workspaceOwnerId: input.userId,
              status: { in: ['paid', 'settled', 'refunded'] },
              ...(input.excludeOrderId ? { id: { not: input.excludeOrderId } } : {}),
            },
            select: { id: true },
          })
        : null
      if (priorOrder) {
        throw new ApiError('CONFLICT', {
          code: 'EXISTING_PAID_USER_CANNOT_BIND',
          message: '历史已付费用户不可在付款后补绑推荐归因。',
        })
      }
      if (
        typeof tx.user?.findUnique === 'function'
        && typeof tx.phoneEligibilityLedger?.findUnique === 'function'
      ) {
        const buyerRow = await tx.user.findUnique({
          where: { id: input.userId },
          select: { phoneHash: true },
        })
        if (buyerRow?.phoneHash) {
          const phoneLedger = await tx.phoneEligibilityLedger.findUnique({
            where: { phoneHash: buyerRow.phoneHash },
            select: { firstPaidOrderId: true },
          })
          if (phoneLedger?.firstPaidOrderId && phoneLedger.firstPaidOrderId !== input.excludeOrderId) {
            throw new ApiError('CONFLICT', {
              code: 'EXISTING_PAID_USER_CANNOT_BIND',
              message: '该手机号已有历史付费记录，不可补绑推荐归因。',
            })
          }
        }
      }

      const track = resolved.track === 'C_INVITE' ? 'C_INVITE' : 'DEALER_REF'
      const created = await tx.referralAttribution.create({
        data: {
          referredUserId: input.userId,
          track,
          referrerUserId: resolved.referrerUserId,
          dealerUserId: resolved.dealerUserId,
          referralCodeId: resolved.referralCodeId,
          codeUsedSnapshot: resolved.code,
          sourceKind: 'checkout_bind',
          status: 'SOFT_BOUND',
          overrideCount: 0,
          boundAt: now,
        },
      })
      await tx.referralAttributionAudit.create({
        data: {
          attributionId: created.id,
          referredUserId: input.userId,
          action: 'bind',
          toReferrerUserId: resolved.referrerUserId,
          toCode: resolved.code,
          reason: '收银台首次绑定推荐码',
        },
      })
      return { attribution: created, resolved, overridden: false }
    }

    if (existing.codeUsedSnapshot === resolved.code) {
      return { attribution: existing, resolved, overridden: false }
    }

    if (existing.status === 'LOCKED') {
      throw new ApiError('CONFLICT', {
        code: 'ATTRIBUTION_ALREADY_LOCKED',
        message: '您的推荐人已在首单支付时锁定，不支持更换归因推荐人。',
      })
    }

    // Corner Case #8: Explicitly typed manual code at signup protects initial referrer from checkout override.
    if (existing.sourceKind === 'signup_manual') {
      throw new ApiError('CONFLICT', {
        code: 'MANUAL_ATTRIBUTION_PROTECTED',
        message: '账号注册时已手动填写邀请码并受保护，不支持付款前更换为其他推广码。',
      })
    }

    const windowMs = ATTRIBUTION_OVERRIDE_WINDOW_DAYS * 86_400_000
    if (existing.overrideCount >= 1 || now.getTime() - existing.boundAt.getTime() > windowMs) {
      throw new ApiError('CONFLICT', {
        code: 'ATTRIBUTION_OVERRIDE_EXPIRED',
        message: '未付款窗口改绑机会已用完或超过 7 天改绑有效期。',
      })
    }

    // Corner Case #9: Preserve C_INVITE track snapshot if overriding within same referrer relationship.
    const nextTrack =
      existing.track === 'C_INVITE' && existing.referrerUserId === resolved.referrerUserId
        ? 'C_INVITE'
        : (resolved.track === 'C_INVITE' ? 'C_INVITE' : 'DEALER_REF')

    let updated: ReferralAttribution
    if (typeof tx.referralAttribution.updateMany === 'function') {
      const cutoff = new Date(now.getTime() - windowMs)
      const cas = await tx.referralAttribution.updateMany({
        where: {
          id: existing.id,
          status: 'SOFT_BOUND',
          sourceKind: { not: 'signup_manual' },
          overrideCount: 0,
          boundAt: { gte: cutoff },
        },
        data: {
          track: nextTrack,
          referrerUserId: resolved.referrerUserId,
          dealerUserId: nextTrack === 'C_INVITE' ? null : resolved.dealerUserId,
          referralCodeId: nextTrack === 'C_INVITE' ? null : resolved.referralCodeId,
          codeUsedSnapshot: resolved.code,
          overrideCount: { increment: 1 },
        },
      })
      if (cas.count !== 1) {
        throw new ApiError('CONFLICT', {
          code: 'ATTRIBUTION_OVERRIDE_EXPIRED',
          message: '未付款窗口改绑机会已用完或超过 7 天改绑有效期。',
        })
      }
      const reloaded = await tx.referralAttribution.findUnique({ where: { referredUserId: input.userId } })
      updated = reloaded ?? {
        ...existing,
        track: nextTrack,
        referrerUserId: resolved.referrerUserId,
        dealerUserId: nextTrack === 'C_INVITE' ? null : resolved.dealerUserId,
        referralCodeId: nextTrack === 'C_INVITE' ? null : resolved.referralCodeId,
        codeUsedSnapshot: resolved.code,
        overrideCount: existing.overrideCount + 1,
      }
    } else {
      updated = await tx.referralAttribution.update({
        where: { id: existing.id },
        data: {
          track: nextTrack,
          referrerUserId: resolved.referrerUserId,
          dealerUserId: nextTrack === 'C_INVITE' ? null : resolved.dealerUserId,
          referralCodeId: nextTrack === 'C_INVITE' ? null : resolved.referralCodeId,
          codeUsedSnapshot: resolved.code,
          overrideCount: { increment: 1 },
        },
      })
    }

    await tx.referralAttributionAudit.create({
      data: {
        attributionId: existing.id,
        referredUserId: input.userId,
        action: 'override',
        fromReferrerUserId: existing.referrerUserId,
        toReferrerUserId: resolved.referrerUserId,
        fromCode: existing.codeUsedSnapshot,
        toCode: resolved.code,
        reason: 'Corner Case #8: 7 天未付款窗口 URL 归因单次改绑',
      },
    })

    return { attribution: updated, resolved, overridden: true }
  })
}

export async function recruitSubDealer(input: {
  applicantUserId: string
  recruitCode: string
  now?: Date
}) {
  const now = input.now || new Date()
  const resolved = await resolveActiveReferralCode(input.recruitCode, now)
  if (!resolved || resolved.purpose !== 'RECRUIT_SUB_DEALER' || !resolved.referralCodeId) {
    throw new ApiError('INVALID_PARAMS', { message: '招募码无效、已停用或所属机构未签约。' })
  }
  const recruiterUserId = resolved.referrerUserId
  if (recruiterUserId === input.applicantUserId) {
    throw new ApiError('CONFLICT', { code: 'SELF_RECRUIT_FORBIDDEN', message: '不能使用自己的机构招募码。' })
  }
  if (await hasActiveIdentityLink(input.applicantUserId, recruiterUserId, now)) {
    throw new ApiError('FORBIDDEN', {
      code: 'IDENTITY_LINKED_RECRUIT_BLOCKED',
      message: '检测到关联账号身份保护期，暂不可绑定该签约机构。',
    })
  }

  return await prisma.$transaction(async (tx) => {
    // Corner Case #14: Deadlock-free ordered dual-row lock (`userId ASC FOR UPDATE`)
    // ensures two mutually concurrent recruit calls can never form a 3-tier tree.
    const [firstId, secondId] = recruiterUserId < input.applicantUserId
      ? [recruiterUserId, input.applicantUserId]
      : [input.applicantUserId, recruiterUserId]

    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM dealer_profiles WHERE userId IN (${firstId}, ${secondId}) ORDER BY userId ASC FOR UPDATE`,
      )
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM referral_codes WHERE id = ${resolved.referralCodeId!} FOR UPDATE`,
      )
    }

    const [recruiter, existingApplicant, childCount, codeRow] = await Promise.all([
      tx.dealerProfile.findUnique({ where: { userId: recruiterUserId } }),
      tx.dealerProfile.findUnique({ where: { userId: input.applicantUserId } }),
      tx.dealerProfile.count({ where: { parentDealerUserId: input.applicantUserId } }),
      tx.referralCode.findUnique({ where: { id: resolved.referralCodeId! } }),
    ])

    if (!isEnterpriseRecruitEligible(recruiter)) {
      throw new ApiError('FORBIDDEN', {
        code: 'TIER_DEPTH_EXCEEDED',
        message: '招募方不符合无上级的签约机构资格，无法建立二级关系。',
      })
    }

    if (existingApplicant && existingApplicant.status !== 'active') {
      throw new ApiError('FORBIDDEN', { code: 'DEALER_READ_ONLY', message: '当前推广官状态不可绑定上级机构。' })
    }

    if (existingApplicant?.parentDealerUserId) {
      throw new ApiError('CONFLICT', {
        code: 'PARENT_DEALER_ALREADY_BOUND',
        message: '您已归属签约合作机构，不支持变更或叠加二级代理。',
      })
    }

    if (childCount > 0 || (existingApplicant?.entityType === 'enterprise' && existingApplicant?.contractSignedAt != null)) {
      throw new ApiError('CONFLICT', {
        code: 'TIER_DEPTH_EXCEEDED',
        message: '严格遵守法定二级分销红线（MAX_COMMISSION_DEPTH = 2）：拥有下级推广员或已签约主机构账号不可再成为他人下级。',
      })
    }

    if (!codeRow || codeRow.status !== 'active') {
      throw new ApiError('CONFLICT', { message: '招募码已失效。' })
    }
    if (codeRow.startsAt && codeRow.startsAt.getTime() > now.getTime()) {
      throw new ApiError('CONFLICT', { message: '招募码尚未生效。' })
    }
    if (codeRow.expiresAt && codeRow.expiresAt.getTime() <= now.getTime()) {
      throw new ApiError('CONFLICT', { message: '招募码已过期。' })
    }
    if (codeRow.maxRedemptions != null && codeRow.usedRedemptions >= codeRow.maxRedemptions) {
      throw new ApiError('CONFLICT', { message: '该招募码名额已满。' })
    }

    if (typeof tx.referralCode.updateMany === 'function') {
      const codeUpdated = await tx.referralCode.updateMany({
        where: {
          id: codeRow.id,
          status: 'active',
          ...(codeRow.maxRedemptions != null ? { usedRedemptions: { lt: codeRow.maxRedemptions } } : {}),
        },
        data: { usedRedemptions: { increment: 1 } },
      })
      if (codeUpdated.count !== 1) {
        throw new ApiError('CONFLICT', { message: '该招募码名额已满或已失效。' })
      }
    } else {
      await tx.referralCode.update({
        where: { id: codeRow.id },
        data: { usedRedemptions: { increment: 1 } },
      })
    }

    // Only create dealer profile & primary code inside the transaction after ALL eligibility
    // and quota checks succeed, preventing failed recruit attempts from minting an L1 dealer.
    if (!existingApplicant) {
      await ensureDealerProfileAndPrimaryCodeInTx(tx, input.applicantUserId)
    }

    const updatedApplicant = await tx.dealerProfile.update({
      where: { userId: input.applicantUserId },
      data: { parentDealerUserId: recruiterUserId },
    })

    return {
      applicant: updatedApplicant,
      recruiterUserId,
      codeUsed: codeRow.code,
    }
  })
}
