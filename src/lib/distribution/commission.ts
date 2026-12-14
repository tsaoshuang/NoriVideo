import { Prisma, type DealerProfile } from '@prisma/client'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'
import { toMoneyNumber } from '@/lib/billing/money'
import { isSubscriptionPlan, type ProductPlanSeed } from '@/lib/payments/catalog'
import type {
  OrderRefundedHookContext,
  OrderSettledHookContext,
  ReferralDiscountResolution,
} from '@/lib/payments/service'
import { prisma } from '@/lib/prisma'
import {
  bindOrOverrideAttributionBeforePayment,
  hasActiveIdentityLink,
  incrementDailyStatInTx,
  recordAccountIdentityLink,
} from './attribution'
import {
  isEnterpriseRecruitEligible,
  releaseRedemptionSlot,
  reserveRedemptionSlot,
  resolveActiveReferralCode,
} from './codes'
import {
  ATTRIBUTION_OVERRIDE_WINDOW_DAYS,
  COMMISSION_RATE_CAPS,
  C_INVITE_FIRST_PAID_INVITEE_POINTS,
  C_INVITE_FIRST_PAID_INVITER_POINTS,
  C_INVITE_FIRST_WORK_POINTS,
  DEALER_LEVEL_CONFIG,
  LOCK_VALIDITY_DAYS,
  MAX_COMMISSION_DEPTH,
  MAX_REFERRAL_DISCOUNT_BPS,
  PACK_UNLOCK_DAYS,
  STUDIO_UPGRADE_BOOST_BONUS_BPS,
  STUDIO_UPGRADE_BOOST_MIN_FEN,
  SUB_UNLOCK_DAYS,
  generateCustomerCode,
  maskOrderNo,
  normalizeCodeInput,
  normalizeDealerLevel,
  roundCny4,
  shanghaiDateKey,
  type DealerLevel,
} from './constants'

function bpsOnFenToCny(fen: number, bps: number): number {
  if (fen <= 0 || bps <= 0) return 0
  return roundCny4((fen * bps) / 1_000_000)
}

function getQualifiedLevel(directPaidCustomers: number, directGmvFen: number): DealerLevel {
  if (
    directPaidCustomers >= DEALER_LEVEL_CONFIG.L3.minDirectPaidCustomers
    || directGmvFen >= DEALER_LEVEL_CONFIG.L3.minDirectGmvFen
  ) {
    return 'L3'
  }
  if (
    directPaidCustomers >= DEALER_LEVEL_CONFIG.L2.minDirectPaidCustomers
    || directGmvFen >= DEALER_LEVEL_CONFIG.L2.minDirectGmvFen
  ) {
    return 'L2'
  }
  return 'L1'
}

const LEVEL_RANK: Record<DealerLevel, number> = { L1: 1, L2: 2, L3: 3 }

export async function evaluateDealerLevelInTx(
  tx: Prisma.TransactionClient,
  dealerUserId: string,
  now = new Date(),
): Promise<DealerLevel> {
  const profile = await tx.dealerProfile.findUnique({ where: { userId: dealerUserId } })
  if (!profile) return 'L1'

  const [directPaidCustomers, gmvAgg] = await Promise.all([
    tx.referralAttribution.count({
      where: {
        dealerUserId,
        track: 'DEALER_REF',
        status: 'LOCKED',
        paidOrderCount: { gte: 1 },
      },
    }),
    tx.referralAttribution.aggregate({
      _sum: { totalPaidFen: true },
      where: {
        dealerUserId,
        track: 'DEALER_REF',
        status: 'LOCKED',
      },
    }),
  ])

  const currentLevel = normalizeDealerLevel(profile.level)
  const qualified = getQualifiedLevel(directPaidCustomers, gmvAgg._sum.totalPaidFen ?? 0)
  const nextLevel = LEVEL_RANK[qualified] > LEVEL_RANK[currentLevel] ? qualified : currentLevel

  await tx.dealerProfile.update({
    where: { userId: dealerUserId },
    data: {
      level: nextLevel,
      lastEvaluatedAt: now,
    },
  })

  return nextLevel
}

export async function calculateReferralDiscountForOrder(ctx: {
  workspaceOwnerId: string
  plan: ProductPlanSeed
  orderKind: string
  explicitCode: string | null
  netBeforeDiscountFen: number
}): Promise<ReferralDiscountResolution> {
  const now = new Date()
  const existingAttr = typeof prisma.referralAttribution?.findUnique === 'function'
    ? await prisma.referralAttribution.findUnique({
        where: { referredUserId: ctx.workspaceOwnerId },
      })
    : null

  if (
    existingAttr?.status === 'LOCKED'
    && existingAttr.lockExpiresAt
    && existingAttr.lockExpiresAt.getTime() <= now.getTime()
  ) {
    return {
      discountFen: 0,
      referralCodeSnapshot: null,
      referralCodeId: null,
    }
  }

  if (!existingAttr) {
    const priorPaidOrder = typeof prisma.paymentOrder?.findFirst === 'function'
      ? await prisma.paymentOrder.findFirst({
          where: {
            workspaceOwnerId: ctx.workspaceOwnerId,
            status: { in: ['paid', 'settled', 'refunded'] },
          },
          select: { id: true },
        })
      : null
    if (priorPaidOrder) {
      return {
        discountFen: 0,
        referralCodeSnapshot: null,
        referralCodeId: null,
      }
    }
    if (
      typeof prisma.user?.findUnique === 'function'
      && typeof prisma.phoneEligibilityLedger?.findUnique === 'function'
    ) {
      const buyerRow = await prisma.user.findUnique({
        where: { id: ctx.workspaceOwnerId },
        select: { phoneHash: true },
      })
      if (buyerRow?.phoneHash) {
        const phoneLedger = await prisma.phoneEligibilityLedger.findUnique({
          where: { phoneHash: buyerRow.phoneHash },
          select: { firstPaidOrderId: true },
        })
        if (phoneLedger?.firstPaidOrderId) {
          return {
            discountFen: 0,
            referralCodeSnapshot: null,
            referralCodeId: null,
          }
        }
      }
    }
  }

  const cleanExplicit = normalizeCodeInput(ctx.explicitCode)
  let candidateCode = existingAttr?.codeUsedSnapshot || ''

  if (cleanExplicit) {
    if (!existingAttr) {
      candidateCode = cleanExplicit
    } else if (
      existingAttr.status === 'SOFT_BOUND'
      && existingAttr.sourceKind !== 'signup_manual'
      && existingAttr.overrideCount < 1
      && (now.getTime() - existingAttr.boundAt.getTime()) <= ATTRIBUTION_OVERRIDE_WINDOW_DAYS * 86_400_000
    ) {
      candidateCode = cleanExplicit
    } else {
      candidateCode = existingAttr.codeUsedSnapshot
    }
  }

  if (!candidateCode) {
    return {
      discountFen: 0,
      referralCodeSnapshot: null,
      referralCodeId: null,
    }
  }

  const resolved = await resolveActiveReferralCode(candidateCode, now)
  if (!resolved || resolved.purpose === 'RECRUIT_SUB_DEALER' || resolved.referrerUserId === ctx.workspaceOwnerId) {
    return {
      discountFen: 0,
      referralCodeSnapshot: existingAttr?.codeUsedSnapshot || null,
      referralCodeId: existingAttr?.referralCodeId || null,
    }
  }

  if (await hasActiveIdentityLink(ctx.workspaceOwnerId, resolved.referrerUserId, now)) {
    return {
      discountFen: 0,
      referralCodeSnapshot: null,
      referralCodeId: null,
    }
  }

  // Promotion mutual exclusion: Aha offer, yearly 20% off, credit packs, seat addons,
  // renewals, upgrades, and returning paid users never stack referral discount.
  const isDiscountEligiblePlan =
    isSubscriptionPlan(ctx.plan)
    && !ctx.plan.isAhaOffer
    && ctx.plan.billingCycle !== 'yearly'
    && ctx.orderKind === 'subscription_new'
    && (!existingAttr || existingAttr.paidOrderCount === 0)

  const effectiveBps =
    isDiscountEligiblePlan && resolved.track === 'DEALER_REF'
      ? Math.max(0, Math.min(MAX_REFERRAL_DISCOUNT_BPS, resolved.discountBps))
      : 0

  const discountFen =
    effectiveBps > 0 && ctx.netBeforeDiscountFen > 0
      ? Math.floor((ctx.netBeforeDiscountFen * effectiveBps) / 10_000)
      : 0

  const shouldReserveSlot = resolved.referralCodeId != null && resolved.maxRedemptions != null

  return {
    discountFen,
    referralCodeSnapshot: resolved.code,
    referralCodeId: resolved.referralCodeId,
    ...(shouldReserveSlot
      ? {
          onOrderCreated: async (orderNo: string) => {
            await reserveRedemptionSlot(resolved.referralCodeId!, orderNo)
          },
        }
      : {}),
  }
}

async function detectDealerOrderRiskFlags(input: {
  orderId: string
  buyerId: string
  buyerPhoneHash: string | null
  orderPayerChannelHash: string | null
  orderClientIp: string | null
  orderDeviceFingerprint: string | null
  l1Profile: DealerProfile
  l2Profile: DealerProfile | null
  now: Date
}): Promise<{
  hardBlock: { ruleCode: string; summary: string; severity: 'P0' } | null
  holdReasons: Array<{ ruleCode: string; summary: string; severity: 'P1' | 'P2' }>
}> {
  const { l1Profile, l2Profile, now } = input
  const l1User = await prisma.user.findUnique({
    where: { id: l1Profile.userId },
    select: { id: true, phoneHash: true },
  })

  if (
    input.buyerId === l1Profile.userId
    || (input.buyerPhoneHash && l1User?.phoneHash && input.buyerPhoneHash === l1User.phoneHash)
  ) {
    return {
      hardBlock: {
        ruleCode: 'SELF_REFERRAL_BLOCKED',
        summary: '检测到下单账号与推广官为同一主体或同一手机号，已阻断计佣。',
        severity: 'P0',
      },
      holdReasons: [],
    }
  }

  const holdReasons: Array<{ ruleCode: string; summary: string; severity: 'P1' | 'P2' }> = []

  if (l1Profile.status === 'frozen') {
    holdReasons.push({
      ruleCode: 'DEALER_FROZEN',
      summary: `推广官当前处于冻结状态：${l1Profile.freezeReason || '待审核'}`,
      severity: 'P1',
    })
  }

  const linkedL1 = await hasActiveIdentityLink(input.buyerId, l1Profile.userId, now)
  const linkedL2 = l2Profile ? await hasActiveIdentityLink(input.buyerId, l2Profile.userId, now) : false
  if (linkedL1 || linkedL2) {
    holdReasons.push({
      ruleCode: 'IDENTITY_LINK_SELF_REF',
      summary: '检测到 180 天内关联身份链路（曾属同一企业或共同身份凭证），转入人工复核。',
      severity: 'P1',
    })
  }

  if (input.orderPayerChannelHash) {
    const l1SelfOrderWithSamePayer = await prisma.paymentOrder.findFirst({
      where: {
        workspaceOwnerId: l1Profile.userId,
        payerChannelHash: input.orderPayerChannelHash,
        status: 'settled',
      },
      select: { id: true },
    })

    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000)
    const recentAttributedOrders = await prisma.commissionLedger.findMany({
      where: {
        dealerUserId: l1Profile.userId,
        tier: 1,
        createdAt: { gte: thirtyDaysAgo },
      },
      select: { orderId: true },
      take: 100,
    })

    let sharedPayerCount = 0
    if (recentAttributedOrders.length > 0) {
      const orderIds = recentAttributedOrders.map((r) => r.orderId)
      const siblingOrders = await prisma.paymentOrder.findMany({
        where: {
          id: { in: orderIds },
          payerChannelHash: input.orderPayerChannelHash,
        },
        select: { workspaceOwnerId: true },
      })
      sharedPayerCount = new Set(siblingOrders.map((o) => o.workspaceOwnerId).concat(input.buyerId)).size
    }

    if (l1SelfOrderWithSamePayer || sharedPayerCount >= 3) {
      holdReasons.push({
        ruleCode: 'SHARED_PAYER_CHANNEL',
        summary: l1SelfOrderWithSamePayer
          ? '检测到付款渠道账户与推广官本人付款渠道一致，疑似自买自返。'
          : `同一付款渠道账号 30 天内为该推广官名下 ${sharedPayerCount} 个不同账号付款，疑似刷单聚合。`,
        severity: 'P1',
      })
    }

    if (l1SelfOrderWithSamePayer) {
      await recordAccountIdentityLink(
        input.buyerId,
        l1Profile.userId,
        'same_payer_channel',
        { orderId: input.orderId },
        now,
      )
    }
  }

  if (input.orderClientIp || input.orderDeviceFingerprint) {
    const dayAgo = new Date(now.getTime() - 86_400_000)
    const recentL1Ledgers = await prisma.commissionLedger.findMany({
      where: {
        dealerUserId: l1Profile.userId,
        tier: 1,
        createdAt: { gte: dayAgo },
      },
      select: { orderId: true },
      take: 50,
    })
    if (recentL1Ledgers.length >= 3) {
      const siblingOrders = await prisma.paymentOrder.findMany({
        where: { id: { in: recentL1Ledgers.map((l) => l.orderId) } },
        select: { workspaceOwnerId: true, clientIp: true, deviceFingerprint: true },
      })
      const sameIpBuyers = input.orderClientIp
        ? new Set(
            siblingOrders
              .filter((o) => o.clientIp === input.orderClientIp)
              .map((o) => o.workspaceOwnerId)
              .concat(input.buyerId),
          ).size
        : 0
      const sameDeviceBuyers = input.orderDeviceFingerprint
        ? new Set(
            siblingOrders
              .filter((o) => o.deviceFingerprint === input.orderDeviceFingerprint)
              .map((o) => o.workspaceOwnerId)
              .concat(input.buyerId),
          ).size
        : 0
      if (sameIpBuyers >= 4 || sameDeviceBuyers >= 4) {
        holdReasons.push({
          ruleCode: 'HIGH_VELOCITY_IP_DEVICE',
          summary: `24 小时内相同网络或设备指纹归因成交 ${Math.max(sameIpBuyers, sameDeviceBuyers)} 个账号，触发风控挂起。`,
          severity: 'P2',
        })
      }
    }
  }

  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000)
  const [recentPositiveCount, recentClawbackCount] = await Promise.all([
    prisma.commissionLedger.count({
      where: {
        dealerUserId: l1Profile.userId,
        tier: 1,
        entryKind: 'COMMISSION_EARN',
        createdAt: { gte: thirtyDaysAgo },
      },
    }),
    prisma.commissionLedger.count({
      where: {
        dealerUserId: l1Profile.userId,
        tier: 1,
        entryKind: 'REFUND_CLAWBACK',
        createdAt: { gte: thirtyDaysAgo },
      },
    }),
  ])
  if (recentPositiveCount >= 4 && recentClawbackCount / recentPositiveCount > 0.25) {
    holdReasons.push({
      ruleCode: 'HIGH_REFUND_RATE',
      summary: `近 30 天归因订单退款率达 ${Math.round((recentClawbackCount / recentPositiveCount) * 100)}%，触发审慎挂起。`,
      severity: 'P1',
    })
  }

  return { hardBlock: null, holdReasons }
}

export async function handleOrderSettledForDistribution(ctx: OrderSettledHookContext) {
  if (
    typeof prisma.referralAttribution?.findUnique !== 'function'
    || typeof prisma.commissionLedger?.findUnique !== 'function'
  ) {
    return
  }

  const order = await prisma.paymentOrder.findUnique({ where: { id: ctx.orderId } })
  if (!order || order.payableFen <= 0) return

  let attribution = await prisma.referralAttribution.findUnique({
    where: { referredUserId: ctx.workspaceOwnerId },
  })

  if (!attribution && ctx.referralCodeSnapshot) {
    try {
      const bound = await bindOrOverrideAttributionBeforePayment({
        userId: ctx.workspaceOwnerId,
        rawCode: ctx.referralCodeSnapshot,
        excludeOrderId: order.id,
        now: ctx.settledAt,
      })
      attribution = bound.attribution
    } catch {
      // Self-referral, expired override, existing paid user, or invalid code: keep order settled without commission.
    }
  }

  if (!attribution) return

  if (attribution.referralCodeId) {
    await releaseRedemptionSlot(attribution.referralCodeId, ctx.orderNo)
  }

  const now = ctx.settledAt || new Date()
  const buyer = await prisma.user.findUnique({
    where: { id: ctx.workspaceOwnerId },
    select: { id: true, phoneHash: true, name: true },
  })
  if (!buyer) return

  // Track 1: C_INVITE permanently remains points-only (Corner Case #9).
  if (attribution.track === 'C_INVITE') {
    await prisma.$transaction(async (tx) => {
      const freshAttr = await tx.referralAttribution.findUnique({ where: { id: attribution!.id } })
      if (!freshAttr) return

      await tx.referralAttribution.update({
        where: { id: freshAttr.id },
        data: {
          status: 'LOCKED',
          lockedAt: freshAttr.lockedAt ?? now,
          lockExpiresAt: freshAttr.lockExpiresAt ?? new Date(now.getTime() + LOCK_VALIDITY_DAYS * 86_400_000),
          paidOrderCount: { increment: 1 },
          totalPaidFen: { increment: ctx.payableFen },
          lastPaidAt: now,
        },
      })

      const idempotencyKey = `c_invite:first_paid:${buyer.id}`
      const existingGrant = await tx.inviteRewardGrant.findUnique({ where: { idempotencyKey } })
      if (!existingGrant && freshAttr.referrerUserId !== buyer.id) {
        const inviter = await tx.user.findUnique({
          where: { id: freshAttr.referrerUserId },
          select: { id: true, status: true },
        })
        if (inviter && inviter.status === 'active') {
          await tx.inviteRewardGrant.create({
            data: {
              inviterUserId: inviter.id,
              inviteeUserId: buyer.id,
              orderId: order.id,
              milestone: 'first_paid',
              inviterPoints: C_INVITE_FIRST_PAID_INVITER_POINTS,
              inviteePoints: C_INVITE_FIRST_PAID_INVITEE_POINTS,
              idempotencyKey,
            },
          })

          const rewardExpiry = new Date(now.getTime() + 90 * 86_400_000)
          await grantCreditBucketInTx(tx, {
            userId: inviter.id,
            sourceType: 'referral_bonus',
            sourceId: order.id,
            points: C_INVITE_FIRST_PAID_INVITER_POINTS,
            expiresAt: rewardExpiry,
            refundable: false,
            reclaimable: false,
            idempotencyKey: `${idempotencyKey}:inviter`,
            externalOrderId: order.id,
            description: `邀请好友首单付费奖励 (+${C_INVITE_FIRST_PAID_INVITER_POINTS} 积分)`,
          })
          await grantCreditBucketInTx(tx, {
            userId: buyer.id,
            sourceType: 'referral_bonus',
            sourceId: order.id,
            points: C_INVITE_FIRST_PAID_INVITEE_POINTS,
            expiresAt: rewardExpiry,
            refundable: false,
            reclaimable: false,
            idempotencyKey: `${idempotencyKey}:invitee`,
            externalOrderId: order.id,
            description: `受邀好友首单成交加赠 (+${C_INVITE_FIRST_PAID_INVITEE_POINTS} 积分)`,
          })
        }
      }
    })
    return
  }

  // Track 2: DEALER_REF compliant 2-tier cash commission engine.
  if (!attribution.dealerUserId) return
  if (attribution.status === 'LOCKED' && attribution.lockExpiresAt && attribution.lockExpiresAt.getTime() <= now.getTime()) {
    return
  }

  const l1Profile = await prisma.dealerProfile.findUnique({
    where: { userId: attribution.dealerUserId },
  })
  // Corner Case #10: Banned dealers stop accruing new order commission immediately.
  if (!l1Profile || l1Profile.status === 'banned') return

  let l2Profile: DealerProfile | null = null
  if (l1Profile.parentDealerUserId) {
    const candidateL2 = await prisma.dealerProfile.findUnique({
      where: { userId: l1Profile.parentDealerUserId },
    })
    if (isEnterpriseRecruitEligible(candidateL2) && candidateL2!.userId !== buyer.id) {
      l2Profile = candidateL2
    }
  }

  const risk = await detectDealerOrderRiskFlags({
    orderId: order.id,
    buyerId: buyer.id,
    buyerPhoneHash: buyer.phoneHash,
    orderPayerChannelHash: order.payerChannelHash,
    orderClientIp: order.clientIp,
    orderDeviceFingerprint: order.deviceFingerprint,
    l1Profile,
    l2Profile,
    now,
  })

  if (risk.hardBlock) {
    await prisma.distributionRiskEvent.create({
      data: {
        dealerUserId: l1Profile.userId,
        referredUserId: buyer.id,
        orderId: order.id,
        severity: risk.hardBlock.severity,
        ruleCode: risk.hardBlock.ruleCode,
        status: 'open',
        summary: risk.hardBlock.summary,
        evidenceJson: { orderNo: order.orderNo, codeUsed: attribution.codeUsedSnapshot },
      },
    })
    return
  }

  const plan = await prisma.productPlan.findUnique({ where: { code: order.planCode } })
  const isSubscription = Boolean(
    plan && (plan.kind === 'membership_monthly' || plan.kind === 'membership_yearly'),
  )
  const isPackOrAddon = !isSubscription
  const hasPriorPaidOrder = typeof prisma.paymentOrder?.findFirst === 'function'
    ? Boolean(await prisma.paymentOrder.findFirst({
        where: {
          workspaceOwnerId: ctx.workspaceOwnerId,
          id: { not: order.id },
          status: { in: ['paid', 'settled', 'refunded'] },
        },
        select: { id: true },
      }))
    : false
  const isFirstPaidOrder = attribution.paidOrderCount === 0 && !hasPriorPaidOrder

  const l1Policy = DEALER_LEVEL_CONFIG[normalizeDealerLevel(l1Profile.level)]
  const l1RateBps = isPackOrAddon
    ? l1Policy.packBps
    : (isFirstPaidOrder ? l1Policy.subFirstBps : l1Policy.subRenewBps)

  const l2RateBps = l2Profile
    ? (isPackOrAddon
        ? DEALER_LEVEL_CONFIG[normalizeDealerLevel(l2Profile.level)].l2PackBps
        : DEALER_LEVEL_CONFIG[normalizeDealerLevel(l2Profile.level)].l2SubBps)
    : 0

  const capBps = isPackOrAddon
    ? COMMISSION_RATE_CAPS.packMaxBps
    : COMMISSION_RATE_CAPS.subscriptionMaxBps

  const eligibleStudioBoost =
    !isPackOrAddon
    && plan?.tier === 'studio'
    && order.payableFen >= STUDIO_UPGRADE_BOOST_MIN_FEN
    && !attribution.studioUpgradeBoostUsed

  const boostBps = eligibleStudioBoost
    ? Math.max(0, Math.min(STUDIO_UPGRADE_BOOST_BONUS_BPS, capBps - l1RateBps - l2RateBps))
    : 0

  if (l1RateBps + boostBps + l2RateBps > capBps) {
    throw new Error(`Commission rate exceeds hard cap: ${l1RateBps + boostBps + l2RateBps} > ${capBps}`)
  }

  const basisFen = order.payableFen
  const l1AmountCny = bpsOnFenToCny(basisFen, l1RateBps)
  const boostAmountCny = bpsOnFenToCny(basisFen, boostBps)
  const l2AmountCny = bpsOnFenToCny(basisFen, l2RateBps)
  const l1TotalCny = roundCny4(l1AmountCny + boostAmountCny)

  const unlockDays = isPackOrAddon ? PACK_UNLOCK_DAYS : SUB_UNLOCK_DAYS
  const unlockAt = new Date(now.getTime() + unlockDays * 86_400_000)
  const ledgerStatus = risk.holdReasons.length > 0 ? 'RISK_HOLD' : 'FROZEN'
  const riskReasonText = risk.holdReasons.map((r) => `[${r.ruleCode}] ${r.summary}`).join('；')
  const orderNoMasked = maskOrderNo(order.orderNo)
  const customerCode = generateCustomerCode(l1Profile.customerSalt, buyer.id)
  const l2CustomerCode = l2Profile ? generateCustomerCode(l2Profile.customerSalt, buyer.id) : customerCode
  const statDate = shanghaiDateKey(now)

  await prisma.$transaction(async (tx) => {
    const t1Key = `comm:t1:${order.id}`
    const alreadySettled = await tx.commissionLedger.findUnique({ where: { idempotencyKey: t1Key } })
    if (alreadySettled) return

    const freshAttr = await tx.referralAttribution.findUnique({ where: { id: attribution!.id } })
    if (!freshAttr) return

    const nextPaidCount = freshAttr.paidOrderCount + 1
    const isPotentialStudio = Boolean(
      (plan?.tier === 'pro' || nextPaidCount >= 2) && plan?.tier !== 'studio',
    )

    await tx.referralAttribution.update({
      where: { id: freshAttr.id },
      data: {
        status: 'LOCKED',
        lockedAt: freshAttr.lockedAt ?? now,
        lockExpiresAt: freshAttr.lockExpiresAt ?? new Date(now.getTime() + LOCK_VALIDITY_DAYS * 86_400_000),
        paidOrderCount: nextPaidCount,
        totalPaidFen: { increment: basisFen },
        totalCommissionCny: { increment: l1TotalCny },
        lastPaidAt: now,
        potentialStudio: isPotentialStudio,
        ...(boostBps > 0 ? { studioUpgradeBoostUsed: true } : {}),
      },
    })

    if (isFirstPaidOrder && freshAttr.referralCodeId) {
      await tx.referralCode.update({
        where: { id: freshAttr.referralCodeId },
        data: { usedRedemptions: { increment: 1 } },
      })
    }

    const displayReasonCode = isPackOrAddon
      ? 'DIRECT_PACK'
      : (isFirstPaidOrder ? 'DIRECT_SUB_FIRST' : 'DIRECT_SUB_RENEW')

    const l1Ledger = await tx.commissionLedger.create({
      data: {
        dealerUserId: l1Profile.userId,
        orderId: order.id,
        tier: 1,
        entryKind: 'COMMISSION_EARN',
        orderKind: order.orderKind,
        referralCodeId: freshAttr.referralCodeId,
        codeUsedSnapshot: freshAttr.codeUsedSnapshot,
        orderNoMasked,
        customerCode,
        displayReasonCode,
        basisFen,
        rateBps: l1RateBps,
        amountCny: l1AmountCny,
        status: ledgerStatus,
        unlockAt,
        riskReason: riskReasonText || null,
        idempotencyKey: t1Key,
      },
    })

    if (boostBps > 0 && boostAmountCny > 0) {
      await tx.commissionLedger.create({
        data: {
          dealerUserId: l1Profile.userId,
          orderId: order.id,
          sourceLedgerId: l1Ledger.id,
          tier: 1,
          entryKind: 'STUDIO_UPGRADE_BOOST',
          orderKind: order.orderKind,
          referralCodeId: freshAttr.referralCodeId,
          codeUsedSnapshot: freshAttr.codeUsedSnapshot,
          orderNoMasked,
          customerCode,
          displayReasonCode: 'STUDIO_UPGRADE_BOOST',
          basisFen,
          rateBps: boostBps,
          amountCny: boostAmountCny,
          status: ledgerStatus,
          unlockAt,
          riskReason: riskReasonText || null,
          idempotencyKey: `comm:boost:${order.id}`,
        },
      })
      await tx.referralAttributionAudit.create({
        data: {
          attributionId: freshAttr.id,
          referredUserId: buyer.id,
          action: 'upgrade_boost',
          toReferrerUserId: l1Profile.userId,
          toCode: freshAttr.codeUsedSnapshot,
          reason: `首次升级/购入 Studio 大额单触发 +${boostBps / 100}% 冲刺奖`,
        },
      })
    }

    if (ledgerStatus === 'FROZEN' && l1TotalCny > 0) {
      await tx.dealerWallet.upsert({
        where: { dealerUserId: l1Profile.userId },
        create: {
          dealerUserId: l1Profile.userId,
          frozenCny: l1TotalCny,
          totalEarnedCny: l1TotalCny,
        },
        update: {
          frozenCny: { increment: l1TotalCny },
          totalEarnedCny: { increment: l1TotalCny },
        },
      })
    }

    // Strictly enforce statutory depth <= 2 for L2 enterprise training allowance.
    const tier2 = 2
    if (l2Profile && tier2 <= MAX_COMMISSION_DEPTH && l2AmountCny > 0) {
      await tx.commissionLedger.create({
        data: {
          dealerUserId: l2Profile.userId,
          orderId: order.id,
          sourceLedgerId: l1Ledger.id,
          tier: tier2,
          entryKind: 'COMMISSION_EARN',
          orderKind: order.orderKind,
          referralCodeId: null,
          codeUsedSnapshot: freshAttr.codeUsedSnapshot,
          orderNoMasked,
          customerCode: l2CustomerCode,
          displayReasonCode: 'L2_TRAINING_ALLOWANCE',
          basisFen,
          rateBps: l2RateBps,
          amountCny: l2AmountCny,
          status: ledgerStatus,
          unlockAt,
          riskReason: riskReasonText || null,
          idempotencyKey: `comm:t2:${order.id}`,
        },
      })

      if (ledgerStatus === 'FROZEN') {
        await tx.dealerWallet.upsert({
          where: { dealerUserId: l2Profile.userId },
          create: {
            dealerUserId: l2Profile.userId,
            frozenCny: l2AmountCny,
            totalEarnedCny: l2AmountCny,
          },
          update: {
            frozenCny: { increment: l2AmountCny },
            totalEarnedCny: { increment: l2AmountCny },
          },
        })
      }
    }

    if (risk.holdReasons.length > 0) {
      const topSeverity = risk.holdReasons.some((r) => r.severity === 'P1') ? 'P1' : 'P2'
      await tx.distributionRiskEvent.create({
        data: {
          dealerUserId: l1Profile.userId,
          referredUserId: buyer.id,
          orderId: order.id,
          ledgerId: l1Ledger.id,
          severity: topSeverity,
          ruleCode: risk.holdReasons[0].ruleCode,
          status: 'open',
          summary: risk.holdReasons[0].summary,
          evidenceJson: {
            rules: risk.holdReasons,
            orderNoMasked,
            basisFen,
            l1TotalCny,
          } as Prisma.InputJsonValue,
        },
      })
    }

    if (freshAttr.referralCodeId) {
      await incrementDailyStatInTx(tx, {
        referralCodeId: freshAttr.referralCodeId,
        dealerUserId: l1Profile.userId,
        statDate,
        firstPaidUsers: isFirstPaidOrder ? 1 : 0,
        paidOrders: 1,
        gmvFen: basisFen,
        commissionCny: ledgerStatus === 'FROZEN' ? l1TotalCny : 0,
      })
    }

    await evaluateDealerLevelInTx(tx, l1Profile.userId, now)
  })
}

export async function handleOrderRefundedForDistribution(ctx: OrderRefundedHookContext) {
  if (typeof prisma.commissionLedger?.findMany !== 'function') return

  const attr = typeof prisma.referralAttribution?.findUnique === 'function'
    ? await prisma.referralAttribution.findUnique({ where: { referredUserId: ctx.workspaceOwnerId } })
    : null
  if (attr?.referralCodeId) {
    await releaseRedemptionSlot(attr.referralCodeId, ctx.orderNo)
  }

  const targetLedgers = await prisma.commissionLedger.findMany({
    where: {
      orderId: ctx.orderId,
      entryKind: { in: ['COMMISSION_EARN', 'STUDIO_UPGRADE_BOOST'] },
      status: { in: ['FROZEN', 'AVAILABLE', 'RISK_HOLD'] },
    },
  })

  await prisma.$transaction(async (tx) => {
    const codeIdsToRestore = new Set<string>()
    for (const entry of targetLedgers) {
      const clawbackKey = `clawback:${entry.id}`
      const existingClawback = await tx.commissionLedger.findUnique({
        where: { idempotencyKey: clawbackKey },
      })
      if (existingClawback) continue

      const prevStatus = entry.status
      const amt = roundCny4(toMoneyNumber(entry.amountCny))
      if (entry.referralCodeId) codeIdsToRestore.add(entry.referralCodeId)

      if (prevStatus === 'RISK_HOLD') {
        await tx.commissionLedger.update({
          where: { id: entry.id },
          data: { status: 'VOIDED' },
        })
        continue
      }

      await tx.commissionLedger.update({
        where: { id: entry.id },
        data: { status: 'CLAWED_BACK' },
      })

      await tx.commissionLedger.create({
        data: {
          dealerUserId: entry.dealerUserId,
          orderId: entry.orderId,
          sourceLedgerId: entry.id,
          tier: entry.tier,
          entryKind: 'REFUND_CLAWBACK',
          orderKind: entry.orderKind,
          referralCodeId: entry.referralCodeId,
          codeUsedSnapshot: entry.codeUsedSnapshot,
          orderNoMasked: entry.orderNoMasked,
          customerCode: entry.customerCode,
          displayReasonCode: 'REFUND_CLAWBACK',
          basisFen: -entry.basisFen,
          rateBps: entry.rateBps,
          amountCny: -amt,
          status: 'CLAWED_BACK',
          idempotencyKey: clawbackKey,
        },
      })

      if (prevStatus === 'FROZEN') {
        await tx.dealerWallet.update({
          where: { dealerUserId: entry.dealerUserId },
          data: {
            frozenCny: { decrement: amt },
            totalClawbackCny: { increment: amt },
          },
        })
      } else if (prevStatus === 'AVAILABLE') {
        // Available wallet balance may turn negative to offset future commissions cleanly.
        await tx.dealerWallet.update({
          where: { dealerUserId: entry.dealerUserId },
          data: {
            availableCny: { decrement: amt },
            totalClawbackCny: { increment: amt },
          },
        })
      }
    }

    if (ctx.isFullRefund) {
      if (attr?.referralCodeId) codeIdsToRestore.add(attr.referralCodeId)
      for (const codeId of codeIdsToRestore) {
        if (typeof (tx as unknown as { $executeRaw?: unknown }).$executeRaw === 'function') {
          await tx.$executeRaw(
            Prisma.sql`UPDATE referral_codes SET usedRedemptions = GREATEST(0, usedRedemptions - 1) WHERE id = ${codeId}`,
          )
        } else {
          const codeRow = await tx.referralCode.findUnique({ where: { id: codeId } })
          if (codeRow && codeRow.usedRedemptions > 0) {
            await tx.referralCode.update({
              where: { id: codeId },
              data: { usedRedemptions: codeRow.usedRedemptions - 1 },
            })
          }
        }
      }
    }
  })
}

export async function unfreezeDueCommissions(now = new Date()) {
  if (typeof prisma.commissionLedger?.findMany !== 'function') {
    return { scanned: 0, unfrozen: 0, failed: 0 }
  }

  const PAGE_SIZE = 100
  const MAX_PAGES = 500
  let lastId: string | undefined
  let scanned = 0
  let unfrozen = 0
  let failed = 0

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const due = await prisma.commissionLedger.findMany({
      where: {
        status: 'FROZEN',
        unlockAt: { lte: now },
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      take: PAGE_SIZE,
      orderBy: { id: 'asc' },
    })
    if (due.length === 0) break

    scanned += due.length
    const nextCursor = due[due.length - 1]?.id
    if (nextCursor && nextCursor === lastId) break
    lastId = nextCursor

    const dealerIds = Array.from(new Set(due.map((row) => row.dealerUserId)))
    const activeDealerIds = new Set<string>()
    if (typeof prisma.dealerProfile?.findMany === 'function') {
      const profiles = await prisma.dealerProfile.findMany({
        where: { userId: { in: dealerIds }, status: 'active' },
        select: { userId: true },
      })
      for (const p of profiles) {
        activeDealerIds.add(p.userId)
      }
    } else if (typeof prisma.dealerProfile?.findUnique === 'function') {
      for (const dealerUserId of dealerIds) {
        const profile = await prisma.dealerProfile.findUnique({
          where: { userId: dealerUserId },
          select: { status: true },
        })
        if (profile?.status === 'active') {
          activeDealerIds.add(dealerUserId)
        }
      }
    }

    for (const row of due) {
      if (!activeDealerIds.has(row.dealerUserId)) {
        continue
      }

      const amt = roundCny4(toMoneyNumber(row.amountCny))
      try {
        await prisma.$transaction(async (tx) => {
          const updated = await tx.commissionLedger.updateMany({
            where: { id: row.id, status: 'FROZEN' },
            data: { status: 'AVAILABLE', unlockedAt: now },
          })
          if (updated.count === 0) return

          await tx.dealerWallet.upsert({
            where: { dealerUserId: row.dealerUserId },
            create: {
              dealerUserId: row.dealerUserId,
              frozenCny: 0,
              availableCny: amt,
            },
            update: {
              frozenCny: { decrement: amt },
              availableCny: { increment: amt },
            },
          })
          unfrozen += 1
        })
      } catch (error) {
        failed += 1
        console.error('[unfreezeDueCommissions] failed to unfreeze commission row', {
          commissionId: row.id,
          dealerUserId: row.dealerUserId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    if (due.length < PAGE_SIZE) break
  }

  return { scanned, unfrozen, failed }
}

export async function grantCInviteFirstWorkReward(userId: string, now = new Date()) {
  if (typeof prisma.referralAttribution?.findUnique !== 'function') return { granted: false }
  const attr = await prisma.referralAttribution.findUnique({ where: { referredUserId: userId } })
  if (!attr || attr.track !== 'C_INVITE' || attr.referrerUserId === userId) {
    return { granted: false }
  }

  const idempotencyKey = `c_invite:first_work:${userId}`
  return await prisma.$transaction(async (tx) => {
    const existing = await tx.inviteRewardGrant.findUnique({ where: { idempotencyKey } })
    if (existing) return { granted: false }

    const inviter = await tx.user.findUnique({
      where: { id: attr.referrerUserId },
      select: { id: true, status: true },
    })
    if (!inviter || inviter.status !== 'active') return { granted: false }

    await tx.inviteRewardGrant.create({
      data: {
        inviterUserId: inviter.id,
        inviteeUserId: userId,
        milestone: 'first_work',
        inviterPoints: C_INVITE_FIRST_WORK_POINTS,
        inviteePoints: 0,
        idempotencyKey,
      },
    })

    await grantCreditBucketInTx(tx, {
      userId: inviter.id,
      sourceType: 'referral_bonus',
      sourceId: userId,
      points: C_INVITE_FIRST_WORK_POINTS,
      expiresAt: new Date(now.getTime() + 90 * 86_400_000),
      refundable: false,
      reclaimable: false,
      idempotencyKey,
      description: `邀请好友首支成片完成奖励 (+${C_INVITE_FIRST_WORK_POINTS} 积分)`,
    })

    return { granted: true, inviterUserId: inviter.id, points: C_INVITE_FIRST_WORK_POINTS }
  })
}

export async function banDealerAndVoidPending(
  dealerUserId: string,
  reason: string,
  now = new Date(),
) {
  const cooldownUntil = new Date(now.getTime() + 90 * 86_400_000)

  return await prisma.$transaction(async (tx) => {
    await tx.dealerProfile.update({
      where: { userId: dealerUserId },
      data: {
        status: 'banned',
        freezeReason: reason,
      },
    })

    await tx.referralCode.updateMany({
      where: { dealerUserId, status: 'active' },
      data: {
        status: 'disabled',
        disabledAt: now,
        cooldownUntil,
      },
    })

    const pendingLedgers = await tx.commissionLedger.findMany({
      where: {
        dealerUserId,
        status: { in: ['FROZEN', 'RISK_HOLD'] },
      },
    })

    let frozenVoided = 0
    for (const row of pendingLedgers) {
      const prevStatus = row.status
      await tx.commissionLedger.update({
        where: { id: row.id },
        data: { status: 'VOIDED' },
      })
      if (prevStatus === 'FROZEN') {
        frozenVoided = roundCny4(frozenVoided + toMoneyNumber(row.amountCny))
      }
    }

    if (frozenVoided > 0) {
      await tx.dealerWallet.update({
        where: { dealerUserId },
        data: {
          frozenCny: { decrement: frozenVoided },
          totalEarnedCny: { decrement: frozenVoided },
        },
      })
    }

    return { voidedCount: pendingLedgers.length, frozenVoidedCny: frozenVoided }
  })
}

export async function resolveRiskEvent(input: {
  eventId: string
  decision: 'approve' | 'reject' | 'dismiss'
  adminId: string
  reviewNote?: string | null
  now?: Date
}) {
  const now = input.now || new Date()
  const nextStatus =
    input.decision === 'approve'
      ? 'approved'
      : input.decision === 'reject'
        ? 'rejected'
        : 'dismissed'

  return await prisma.$transaction(async (tx) => {
    const ev = await tx.distributionRiskEvent.findUnique({ where: { id: input.eventId } })
    if (!ev) return null
    if (ev.status !== 'open') return ev

    // BILL-013: Atomic CAS open -> nextStatus so concurrent/duplicate approvals never double-credit DealerWallet
    if (typeof tx.distributionRiskEvent.updateMany === 'function') {
      const claimedEvent = await tx.distributionRiskEvent.updateMany({
        where: { id: ev.id, status: 'open' },
        data: {
          status: nextStatus,
          reviewedById: input.adminId,
          reviewedAt: now,
          reviewNote: input.reviewNote?.slice(0, 500) || null,
        },
      })
      if (claimedEvent.count === 0) {
        return await tx.distributionRiskEvent.findUnique({ where: { id: ev.id } })
      }
    } else {
      await tx.distributionRiskEvent.update({
        where: { id: ev.id },
        data: {
          status: nextStatus,
          reviewedById: input.adminId,
          reviewedAt: now,
          reviewNote: input.reviewNote?.slice(0, 500) || null,
        },
      })
    }
    const updatedEvent = (await tx.distributionRiskEvent.findUnique({ where: { id: ev.id } })) || {
      ...ev,
      status: nextStatus,
      reviewedById: input.adminId,
      reviewedAt: now,
      reviewNote: input.reviewNote?.slice(0, 500) || null,
    }

    if (ev.ledgerId) {
      const ledger = await tx.commissionLedger.findUnique({ where: { id: ev.ledgerId } })
      if (ledger && ledger.status === 'RISK_HOLD') {
        const relatedLedgers = await tx.commissionLedger.findMany({
          where: {
            orderId: ledger.orderId,
            status: 'RISK_HOLD',
          },
        })

        for (const item of relatedLedgers) {
          if (input.decision === 'approve') {
            // BILL-013: Check dealerProfile.status before releasing funds
            if (typeof tx.dealerProfile?.findUnique === 'function') {
              const profile = await tx.dealerProfile.findUnique({
                where: { userId: item.dealerUserId },
                select: { status: true },
              })
              if (profile && profile.status !== 'active') {
                await tx.commissionLedger.updateMany({
                  where: { id: item.id, status: 'RISK_HOLD' },
                  data: { status: 'VOIDED' },
                })
                continue
              }
            }
            const amt = roundCny4(toMoneyNumber(item.amountCny))
            const isAlreadyDue = Boolean(item.unlockAt && item.unlockAt.getTime() <= now.getTime())
            const ledgerData = {
              status: isAlreadyDue ? 'AVAILABLE' : 'FROZEN',
              ...(isAlreadyDue ? { unlockedAt: now } : {}),
            }
            if (typeof tx.commissionLedger.updateMany === 'function') {
              const claimed = await tx.commissionLedger.updateMany({
                where: { id: item.id, status: 'RISK_HOLD' },
                data: ledgerData,
              })
              if (claimed.count === 0) continue
            } else {
              await tx.commissionLedger.update({
                where: { id: item.id },
                data: ledgerData,
              })
            }
            await tx.dealerWallet.upsert({
              where: { dealerUserId: item.dealerUserId },
              create: {
                dealerUserId: item.dealerUserId,
                ...(isAlreadyDue ? { availableCny: amt } : { frozenCny: amt }),
                totalEarnedCny: amt,
              },
              update: {
                ...(isAlreadyDue
                  ? { availableCny: { increment: amt } }
                  : { frozenCny: { increment: amt } }),
                totalEarnedCny: { increment: amt },
              },
            })
          } else {
            // BILL-013 & ADM-011: Both 'reject' and 'dismiss' cleanly void RISK_HOLD ledgers so they never stay stuck
            if (typeof tx.commissionLedger.updateMany === 'function') {
              await tx.commissionLedger.updateMany({
                where: { id: item.id, status: 'RISK_HOLD' },
                data: { status: 'VOIDED' },
              })
            } else {
              await tx.commissionLedger.update({
                where: { id: item.id },
                data: { status: 'VOIDED' },
              })
            }
          }
        }
      }
    }

    return updatedEvent
  })
}
