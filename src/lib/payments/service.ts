import { createHash, randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import { ApiError } from '@/lib/api-errors'
import { assertBillingEnforceMode } from '@/lib/billing/mode'
import {
  expireDueCreditBuckets,
  grantCreditBucketInTx,
  lockCreditBucketsForUpdateInTx,
  lockUserBalancesForBillingInTx,
  lockUsersForBillingInTx,
  revokeOrderCreditBucketsInTx,
  roundPoints,
} from '@/lib/billing/credit-buckets'
import { pointsToCny } from '@/lib/billing/credit-policy'
import { roundMoney, toMoneyNumber } from '@/lib/billing/money'
import {
  MEMBERSHIP_TIER_RANK,
  ensureProductPlansSeeded,
  getMembershipTierPolicy,
  getProductPlanByCode,
  isSubscriptionPlan,
  normalizeMembershipTier,
  type ProductPlanSeed,
} from './catalog'
import { getGatewayRuntimeConfig } from './config-store'
import { advanceAnchoredFromDate, computeUpgradeResidualFen } from './proration'
import { getPaymentProvider, normalizePaymentProvider, type PaymentProviderId } from './providers'

export class OutOfOrderRefundDeferredError extends Error {
  constructor(orderNo: string, detail?: string) {
    super(`Deferred out-of-order refund for order ${orderNo}${detail ? `: ${detail}` : ''}`)
    this.name = 'OutOfOrderRefundDeferredError'
  }
}

export interface OrderSettledHookContext {
  orderId: string
  orderNo: string
  workspaceOwnerId: string
  actorId: string
  planCode: string
  orderKind: string
  payableFen: number
  referralCodeSnapshot: string | null
  settledAt: Date
}

export interface OrderRefundedHookContext {
  orderId: string
  orderNo: string
  workspaceOwnerId: string
  refundAmountFen: number
  payableFen: number
  isFullRefund: boolean
  refundedAt: Date
}

export interface ReferralDiscountResolution {
  discountFen: number
  referralCodeSnapshot: string | null
  referralCodeId?: string | null
  onOrderCreated?: (orderNo: string) => Promise<void> | void
}

export type ReferralDiscountResolver = (ctx: {
  workspaceOwnerId: string
  plan: ProductPlanSeed
  orderKind: string
  explicitCode: string | null
  netBeforeDiscountFen: number
}) => Promise<ReferralDiscountResolution> | ReferralDiscountResolution

type OrderSettledHook = (ctx: OrderSettledHookContext) => Promise<void> | void
type OrderRefundedHook = (ctx: OrderRefundedHookContext) => Promise<void> | void

const orderSettledHooks: OrderSettledHook[] = []
const orderRefundedHooks: OrderRefundedHook[] = []
let referralDiscountResolver: ReferralDiscountResolver | null = null

export function registerOrderSettledHook(hook: OrderSettledHook) {
  if (!orderSettledHooks.includes(hook)) {
    orderSettledHooks.push(hook)
  }
}

export function registerOrderRefundedHook(hook: OrderRefundedHook) {
  if (!orderRefundedHooks.includes(hook)) {
    orderRefundedHooks.push(hook)
  }
}

export function registerReferralDiscountResolver(resolver: ReferralDiscountResolver | null) {
  referralDiscountResolver = resolver
}

async function notifyOrderSettledHooks(ctx: OrderSettledHookContext) {
  for (const hook of orderSettledHooks) {
    try {
      await hook(ctx)
    } catch {
      // Downstream growth/commission hooks must not fail already committed order settlement.
    }
  }
}

async function notifyOrderRefundedHooks(ctx: OrderRefundedHookContext) {
  for (const hook of orderRefundedHooks) {
    try {
      await hook(ctx)
    } catch {
      // Downstream commission clawback hooks must not break webhook idempotency responses.
    }
  }
}

function generateOrderNo(prefix = 'LM'): string {
  const now = new Date()
  const stamp = [
    now.getUTCFullYear().toString(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
    String(now.getUTCHours()).padStart(2, '0'),
    String(now.getUTCMinutes()).padStart(2, '0'),
    String(now.getUTCSeconds()).padStart(2, '0'),
  ].join('')
  const rand = randomBytes(4).toString('hex').toUpperCase()
  return `${prefix}${stamp}${rand}`
}

function resolveDefaultAppOrigin(): string {
  return (process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
}

function resolveSafeReturnUrl(
  rawReturnUrl: string | null | undefined,
  origin: string,
  orderNo: string,
): string {
  const fallback = `${origin}/billing?orderNo=${encodeURIComponent(orderNo)}`
  const candidate = typeof rawReturnUrl === 'string' ? rawReturnUrl.trim() : ''
  if (!candidate) return fallback

  try {
    const originUrl = new URL(origin)
    if (candidate.startsWith('/') && !candidate.startsWith('//') && !candidate.startsWith('/\\')) {
      const resolved = new URL(candidate, originUrl)
      if (
        (resolved.protocol === 'http:' || resolved.protocol === 'https:')
        && resolved.origin === originUrl.origin
        && !resolved.username
        && !resolved.password
      ) {
        return resolved.toString()
      }
      return fallback
    }

    const parsed = new URL(candidate)
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && parsed.origin === originUrl.origin
      && !parsed.username
      && !parsed.password
    ) {
      return parsed.toString()
    }
    return fallback
  } catch {
    return fallback
  }
}

async function lockRowForUpdate(tx: Prisma.TransactionClient, table: 'payment_orders' | 'user', id: string) {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return
  }
  if (table === 'payment_orders') {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM payment_orders WHERE id = ${id} FOR UPDATE`)
    return
  }
  await tx.$queryRaw(Prisma.sql`SELECT id FROM user WHERE id = ${id} FOR UPDATE`)
}

export const CUSTOM_TOPUP_PLAN_CODE = 'custom_topup'
export const PACK_98_PLAN_CODE = 'pack_98'
export const PACK_998_PLAN_CODE = 'pack_998'
export const PACK_9998_PLAN_CODE = 'pack_9998'
export const VIP_95_RECHARGE_PLAN_CODE = 'vip_1000_95'
export const VIP_90_RECHARGE_PLAN_CODE = 'vip_5000_90'
export const VIP_95_THRESHOLD_FEN = 100_000
export const VIP_90_THRESHOLD_FEN = 500_000
export const CUSTOM_TOPUP_MIN_FEN = 1000
export const CUSTOM_TOPUP_MAX_FEN = 5_000_000

/**
 * 已全面取消会员等级与消费折扣，充值不再自动升级或创建任何打折会员。
 */
export function resolveRechargeMembershipGrant(
  _plan: Pick<ProductPlanSeed, 'code' | 'kind' | 'tier' | 'discountRate'>,
  _payableFen: number,
): null {
  return null
}

/**
 * 计算算力包入账明细：
 * - 自定义金额充值（custom_topup）：严格按 1:100（¥1 = 100 分），无加赠。
 * - 三档阶梯算力包（pack_98 / pack_998 / pack_9998）：基础积分 + 档位一次性加赠积分。
 * - 历史算力包：严格按实付 1:100，无加赠。
 */
export function calculateCreditPackGrant(
  plan: Pick<ProductPlanSeed, 'code' | 'priceFen' | 'monthlyPoints' | 'bonusPoints'>,
  payableFen: number,
): { basePoints: number; bonusPoints: number; totalPoints: number } {
  const fromFen = calculateCreditPackPointsFromFen(payableFen)
  if (plan.code === CUSTOM_TOPUP_PLAN_CODE) {
    return { basePoints: fromFen, bonusPoints: 0, totalPoints: fromFen }
  }
  const configuredBase = Math.max(0, Math.round(Number(plan.monthlyPoints) || 0))
  const configuredBonus = Math.max(0, Math.round(Number(plan.bonusPoints) || 0))
  if (configuredBase > 0) {
    return {
      basePoints: configuredBase,
      bonusPoints: configuredBonus,
      totalPoints: configuredBase + configuredBonus,
    }
  }
  return { basePoints: fromFen, bonusPoints: 0, totalPoints: fromFen }
}

/**
 * 谁支付了，谁就充了积分：充值类订单严格入账至实际支付人 `actorId` 的个人钱包。
 */
export function resolveCreditPackRecipientId(order: {
  actorId?: string | null
  workspaceOwnerId: string
}): string {
  const actor = typeof order.actorId === 'string' ? order.actorId.trim() : ''
  return actor || order.workspaceOwnerId
}

/**
 * 人民币与积分严格 1:100（1 元 = 100 分 = 100 积分）。
 */
export function calculateCreditPackPointsFromFen(payableFen: number): number {
  const normalizedFen = Math.round(Number(payableFen))
  if (!Number.isFinite(normalizedFen) || normalizedFen <= 0) return 0
  return normalizedFen
}

function formatYuanLabel(fen: number): string {
  return `¥${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 2)}`
}

export async function createPaymentOrder(input: {
  actorId: string
  workspaceOwnerId: string
  planCode: string
  provider: string
  channel?: 'page' | 'wap' | 'native' | 'mock'
  customAmountFen?: number | null
  referralCodeSnapshot?: string | null
  clientIp?: string | null
  deviceFingerprint?: string | null
  origin?: string | null
  returnUrl?: string | null
}) {
  await assertBillingEnforceMode()

  const provider = normalizePaymentProvider(input.provider)
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持的支付方式。' })
  }

  const gatewayConfig = await getGatewayRuntimeConfig(provider)
  if (!gatewayConfig.enabled) {
    throw new ApiError('CONFLICT', {
      code: 'PAYMENT_CHANNEL_DISABLED',
      message: `支付渠道 ${provider} 当前未启用，请选择其他支付方式。`,
    })
  }

  await ensureProductPlansSeeded().catch(() => {})
  const plan = await getProductPlanByCode(input.planCode)
  if (!plan) {
    throw new ApiError('INVALID_PARAMS', { message: '所选套餐或充值包不存在或已下架。' })
  }

  const owner = await prisma.user.findUnique({
    where: { id: input.workspaceOwnerId },
    select: {
      id: true,
      phoneHash: true,
      membershipTier: true,
      ahaOfferExpiresAt: true,
      ahaOfferUsedAt: true,
      membershipSubscription: true,
      workspaceTeamProfile: true,
    },
  })
  if (!owner) {
    throw new ApiError('NOT_FOUND', { message: '工作区主账号不存在。' })
  }

  const now = new Date()

  if (plan.isAhaOffer) {
    // BILL-029: Require explicit non-null, non-expired ahaOfferExpiresAt
    if (
      owner.ahaOfferUsedAt
      || !owner.ahaOfferExpiresAt
      || owner.ahaOfferExpiresAt.getTime() <= now.getTime()
    ) {
      throw new ApiError('CONFLICT', {
        code: 'AHA_OFFER_UNAVAILABLE',
        message: '新客首月特惠仅限注册 48 小时内未付费账号首次购买。',
      })
    }
    if (owner.phoneHash && typeof prisma.phoneEligibilityLedger?.findUnique === 'function') {
      const ledger = await prisma.phoneEligibilityLedger.findUnique({
        where: { phoneHash: owner.phoneHash },
      })
      if (ledger?.ahaOfferClaimedAt || ledger?.firstPaidAt) {
        throw new ApiError('CONFLICT', {
          code: 'AHA_OFFER_UNAVAILABLE',
          message: '当前手机号已参与过新客首月特惠。',
        })
      }
    }
  }

  let orderKind = 'credit_pack'
  let prorationCreditFen = 0
  let grossFen = plan.priceFen
  if (plan.code === CUSTOM_TOPUP_PLAN_CODE) {
    const parsedFen = Math.round(Number(input.customAmountFen))
    if (
      !Number.isFinite(parsedFen)
      || parsedFen < CUSTOM_TOPUP_MIN_FEN
      || parsedFen > CUSTOM_TOPUP_MAX_FEN
    ) {
      throw new ApiError('INVALID_PARAMS', {
        message: '自定义充值金额需在 ¥10 ~ ¥50,000 之间（按 1:100 兑换积分）。',
      })
    }
    grossFen = parsedFen
  }
  const existingSub = owner.membershipSubscription

  if (isSubscriptionPlan(plan)) {
    const hasActiveSub = Boolean(existingSub && existingSub.status === 'active' && existingSub.currentPeriodEnd > now)
    if (hasActiveSub && existingSub) {
      const existingRank = MEMBERSHIP_TIER_RANK[normalizeMembershipTier(existingSub.tier)]
      const targetRank = MEMBERSHIP_TIER_RANK[normalizeMembershipTier(plan.tier)]
      if (targetRank < existingRank) {
        throw new ApiError('CONFLICT', {
          code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
          message: '当前会员周期内不支持直接降级套餐，到期后可自由切换。',
        })
      }
      if (targetRank > existingRank) {
        orderKind = 'subscription_upgrade'
        // BILL-029: Aggregate ALL active unexpired subscription_cycle buckets (regular + bonus)
        let currentBucketRemainingPoints = 0
        let currentBucketInitialPoints = 0
        if (typeof prisma.creditGrantBucket?.findMany === 'function') {
          const activeCycleBuckets = await prisma.creditGrantBucket.findMany({
            where: {
              userId: owner.id,
              sourceType: 'subscription_cycle',
              status: 'active',
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            select: {
              initialPoints: true,
              remainingPoints: true,
            },
          })
          for (const b of activeCycleBuckets) {
            currentBucketRemainingPoints += toMoneyNumber(b.remainingPoints)
            currentBucketInitialPoints += toMoneyNumber(b.initialPoints)
          }
        } else if (typeof prisma.creditGrantBucket?.findFirst === 'function') {
          const activeCycleBucket = await prisma.creditGrantBucket.findFirst({
            where: {
              userId: owner.id,
              sourceType: 'subscription_cycle',
              status: 'active',
            },
            orderBy: { createdAt: 'desc' },
            select: {
              initialPoints: true,
              remainingPoints: true,
            },
          })
          if (activeCycleBucket) {
            currentBucketRemainingPoints = toMoneyNumber(activeCycleBucket.remainingPoints)
            currentBucketInitialPoints = toMoneyNumber(activeCycleBucket.initialPoints)
          }
        }

        const periodTotalDays = Math.max(
          1,
          (existingSub.currentPeriodEnd.getTime() - existingSub.currentPeriodStart.getTime()) / 86_400_000,
        )
        const periodRemainingDays = Math.max(
          0,
          (existingSub.currentPeriodEnd.getTime() - now.getTime()) / 86_400_000,
        )
        const remainingUnissuedCycles = Math.max(0, (existingSub.totalCycles || 1) - (existingSub.cycleIndex || 1))
        const rawResidual = computeUpgradeResidualFen({
          paidFen: existingSub.paidFen,
          totalCycles: existingSub.totalCycles,
          remainingUnissuedCycles,
          periodRemainingDays,
          periodTotalDays,
          currentBucketRemainingPoints,
          currentBucketInitialPoints,
        })
        prorationCreditFen = Math.max(0, Math.min(grossFen - 1, rawResidual))
      } else {
        orderKind = 'subscription_renew'
      }
    } else {
      orderKind = 'subscription_new'
    }
  } else if (plan.kind === 'seat_addon') {
    orderKind = 'seat_addon'
  } else {
    orderKind = 'credit_pack'
  }

  const netBeforeDiscountFen = Math.max(0, grossFen - prorationCreditFen)
  const explicitCode = input.referralCodeSnapshot?.trim() || null
  let discountFen = 0
  let resolvedReferralCodeSnapshot: string | null = explicitCode
  let onOrderCreatedSlotHook: ((createdOrderNo: string) => Promise<void> | void) | undefined

  if (referralDiscountResolver) {
    try {
      const resolved = await referralDiscountResolver({
        workspaceOwnerId: owner.id,
        plan,
        orderKind,
        explicitCode,
        netBeforeDiscountFen,
      })
      discountFen = Math.max(0, Math.min(Math.max(0, netBeforeDiscountFen - 1), resolved.discountFen || 0))
      resolvedReferralCodeSnapshot = resolved.referralCodeSnapshot
      onOrderCreatedSlotHook = resolved.onOrderCreated
    } catch {
      // Malformed/ineligible optional referral must never block core checkout creation.
    }
  }

  const payableFen = Math.max(1, grossFen - discountFen - prorationCreditFen)

  const recentCutoff = new Date(now.getTime() - 15 * 60_000)
  const reuseCutoff = new Date(now.getTime() + 60_000)
  const existingPending = await prisma.paymentOrder.findFirst({
    where: {
      workspaceOwnerId: owner.id,
      actorId: input.actorId,
      planCode: plan.code,
      provider,
      status: 'pending',
      createdAt: { gte: recentCutoff },
      expiresAt: { gt: reuseCutoff },
    },
    orderBy: { createdAt: 'desc' },
  })

  if (
    existingPending
    && existingPending.payableFen === payableFen
    && existingPending.discountFen === discountFen
    && (existingPending.referralCodeSnapshot ?? null) === (resolvedReferralCodeSnapshot ?? null)
    && (existingPending.checkoutUrl || existingPending.qrCodeUrl)
  ) {
    return {
      order: existingPending,
      plan,
      reused: true,
    }
  }

  const orderNo = generateOrderNo('LM')
  const expiresAt = new Date(now.getTime() + 30 * 60_000)
  const origin = (input.origin || resolveDefaultAppOrigin()).replace(/\/$/, '')
  const notifyUrl = `${origin}/api/payments/webhooks/${provider}`
  const returnUrl = resolveSafeReturnUrl(input.returnUrl, origin, orderNo)
  const creditPackGrant = orderKind === 'credit_pack'
    ? calculateCreditPackGrant(plan, payableFen)
    : null
  const resolvedPlanName =
    plan.code === CUSTOM_TOPUP_PLAN_CODE
      ? `自定义充值 ${formatYuanLabel(payableFen)}（${(creditPackGrant?.totalPoints ?? 0).toLocaleString('zh-CN')} 积分）`
      : plan.name

  const order = await prisma.paymentOrder.create({
    data: {
      orderNo,
      workspaceOwnerId: owner.id,
      actorId: input.actorId,
      planCode: plan.code,
      orderKind,
      provider,
      status: 'pending',
      grossFen,
      discountFen,
      prorationCreditFen,
      payableFen,
      currency: 'CNY',
      referralCodeSnapshot: resolvedReferralCodeSnapshot,
      clientIp: input.clientIp || null,
      deviceFingerprint: input.deviceFingerprint || null,
      expiresAt,
      metadata: {
        planName: resolvedPlanName,
        tier: plan.tier,
        billingCycle: plan.billingCycle,
        creditRecipientUserId: orderKind === 'credit_pack' ? input.actorId : owner.id,
        ...(creditPackGrant
          ? {
              basePoints: creditPackGrant.basePoints,
              bonusPoints: creditPackGrant.bonusPoints,
              expectedCreditPoints: creditPackGrant.totalPoints,
            }
          : {}),
      },
    },
  })

  if (onOrderCreatedSlotHook) {
    await Promise.resolve(onOrderCreatedSlotHook(orderNo)).catch(() => {})
  }

  try {
    const adapter = getPaymentProvider(provider)
    const charge = await adapter.createCharge(gatewayConfig, {
      orderNo,
      amountFen: payableFen,
      subject: `LanmiaoTV - ${resolvedPlanName}`,
      body: plan.description,
      notifyUrl,
      returnUrl,
      clientIp: input.clientIp,
      channel: input.channel || (provider === 'wechat' || provider === 'lakala' ? 'native' : provider === 'mock' ? 'mock' : 'page'),
      expiresAt,
    })

    const updatedOrder = await prisma.paymentOrder.update({
      where: { id: order.id },
      data: {
        checkoutUrl: charge.checkoutUrl || null,
        qrCodeUrl: charge.qrCodeUrl || null,
        providerTradeNo: charge.providerTradeNo || null,
      },
    })

    return {
      order: updatedOrder,
      plan: {
        ...plan,
        name: resolvedPlanName,
      },
      reused: false,
    }
  } catch (error) {
    await prisma.paymentOrder.update({
      where: { id: order.id },
      data: {
        status: 'failed',
        closedAt: new Date(),
        metadata: {
          planName: plan.name,
          chargeError: error instanceof Error ? error.message : String(error),
        },
      },
    })
    throw error
  }
}

async function applyRolloverCapInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  plan: ProductPlanSeed,
  now: Date,
  options?: {
    isUpgrade?: boolean
    rolloverExpiresAt?: Date
    periodStart?: Date
    idempotencySuffix?: string
  },
) {
  if (typeof tx.creditGrantBucket?.findMany !== 'function') return
  await lockUsersForBillingInTx(tx, [userId])

  const existingCycleBuckets = await tx.creditGrantBucket.findMany({
    where: {
      userId,
      sourceType: 'subscription_cycle',
      status: 'active',
    },
    orderBy: [{ createdAt: 'desc' }],
  })
  if (!existingCycleBuckets.length) return

  await lockUserBalancesForBillingInTx(tx, [userId])
  await lockCreditBucketsForUpdateInTx(tx, existingCycleBuckets.map((b) => b.id))

  // BILL-043:
  // - Upgrades already refunded unused prior cycle value into prorationCreditFen -> maxCarryPoints = 0.
  // - Renewals / scheduled monthly tranches keep up to (rolloverMultiplier - 1) * monthlyPoints carry-over,
  //   extend carried buckets' expiresAt to rolloverExpiresAt so expireDueCreditBuckets preserves them,
  //   and leave unexpired subscription_bonus buckets untouched.
  const isUpgrade = options?.isUpgrade === true
  const maxCarryPoints = isUpgrade
    ? 0
    : Math.max(0, Math.round(plan.monthlyPoints * Math.max(0, plan.rolloverMultiplier - 1)))
  let carryAllowedLeft = maxCarryPoints
  let totalTrimmedPoints = 0

  for (const bucketRow of existingCycleBuckets) {
    const bucket = typeof tx.creditGrantBucket.findUnique === 'function'
      ? (await tx.creditGrantBucket.findUnique({ where: { id: bucketRow.id } })) ?? bucketRow
      : bucketRow
    if (bucket.status !== 'active') continue

    const meta = (bucket as { metadata?: unknown }).metadata
    const isBonusBucket = Boolean(
      meta && typeof meta === 'object' && !Array.isArray(meta)
      && (meta as Record<string, unknown>).grantKind === 'subscription_bonus',
    )
    const remainingPts = roundPoints(toMoneyNumber(bucket.remainingPoints))
    const frozenPts = roundPoints(toMoneyNumber(bucket.frozenPoints))
    const bucketExpiresMs = bucket.expiresAt ? bucket.expiresAt.getTime() : null
    const isLapsedBeforePeriod = Boolean(
      bucketExpiresMs !== null
      && options?.periodStart
      && bucketExpiresMs < options.periodStart.getTime(),
    )
    const isAlreadyExpired = options?.rolloverExpiresAt
      ? isLapsedBeforePeriod
      : Boolean(bucketExpiresMs !== null && bucketExpiresMs <= now.getTime())

    // Preserve unexpired subscription bonus points across monthly tranches on same-tier yearly/extended plans
    if (!isUpgrade && isBonusBucket && (bucketExpiresMs === null || bucketExpiresMs > now.getTime())) {
      continue
    }

    if (isAlreadyExpired || remainingPts <= 0 || carryAllowedLeft <= 0) {
      if (remainingPts > 0) {
        totalTrimmedPoints = roundPoints(totalTrimmedPoints + remainingPts)
      }
      await tx.creditGrantBucket.update({
        where: { id: bucket.id },
        data: {
          ...(remainingPts > 0 ? { remainingPoints: { decrement: remainingPts } } : {}),
          status: frozenPts > 0 ? 'expiring_frozen' : 'expired',
        },
      })
      continue
    }

    if (remainingPts <= carryAllowedLeft) {
      carryAllowedLeft = roundPoints(carryAllowedLeft - remainingPts)
      if (options?.rolloverExpiresAt && (!bucket.expiresAt || bucket.expiresAt.getTime() < options.rolloverExpiresAt.getTime())) {
        await tx.creditGrantBucket.update({
          where: { id: bucket.id },
          data: {
            expiresAt: options.rolloverExpiresAt,
          },
        })
      }
    } else {
      const trim = roundPoints(remainingPts - carryAllowedLeft)
      totalTrimmedPoints = roundPoints(totalTrimmedPoints + trim)
      await tx.creditGrantBucket.update({
        where: { id: bucket.id },
        data: {
          ...(trim > 0 ? { remainingPoints: { decrement: trim } } : {}),
          ...(options?.rolloverExpiresAt && (!bucket.expiresAt || bucket.expiresAt.getTime() < options.rolloverExpiresAt.getTime())
            ? { expiresAt: options.rolloverExpiresAt }
            : {}),
        },
      })
      carryAllowedLeft = 0
    }
  }

  if (totalTrimmedPoints > 0) {
    const balanceRow = await tx.userBalance.findUnique({ where: { userId } })
    if (balanceRow) {
      const currentBal = toMoneyNumber(balanceRow.balance)
      const deductCny = roundMoney(Math.min(currentBal, pointsToCny(totalTrimmedPoints)), 6)
      const fallbackNextBal = roundMoney(Math.max(0, currentBal - deductCny), 6)
      if (deductCny > 0) {
        const updatedBal = await tx.userBalance.update({
          where: { userId },
          data: { balance: { decrement: deductCny } },
        })
        const balanceAfter = roundMoney(Math.max(0, toMoneyNumber(updatedBal?.balance ?? fallbackNextBal)), 6)
        const idemKey = `rollover_trim:${userId}:${options?.idempotencySuffix || now.getTime()}`
        const description = isUpgrade
          ? `升级套餐旧周期分清零（已折抵差价，-${totalTrimmedPoints} 积分，非任务扣费）`
          : `续费滚存上限结算（超过上限周期分清零，-${totalTrimmedPoints} 积分，非任务扣费）`
        if (typeof tx.balanceTransaction?.upsert === 'function') {
          await tx.balanceTransaction.upsert({
            where: {
              userId_type_idempotencyKey: {
                userId,
                type: 'subscription_expire',
                idempotencyKey: idemKey,
              },
            },
            create: {
              userId,
              type: 'subscription_expire',
              amount: -deductCny,
              balanceAfter,
              description,
              idempotencyKey: idemKey,
            },
            update: {},
          })
        } else {
          await tx.balanceTransaction.create({
            data: {
              userId,
              type: 'subscription_expire',
              amount: -deductCny,
              balanceAfter,
              description,
              idempotencyKey: idemKey,
            },
          })
        }
      }
    }
  }
}

async function applyRefundSettlementInTx(
  tx: Prisma.TransactionClient,
  params: {
    order: {
      id: string
      orderNo: string
      workspaceOwnerId: string
      actorId?: string | null
      orderKind?: string | null
      status: string
      payableFen: number
    }
    refundNo: string
    providerRefundNo?: string | null
    refundAmountFen: number
    reason: string
    requestedById?: string | null
    now: Date
  },
) {
  const { order, refundAmountFen, now } = params
  const creditOwnerId =
    order.orderKind === 'credit_pack'
      ? resolveCreditPackRecipientId(order)
      : order.workspaceOwnerId
  await lockRowForUpdate(tx, 'payment_orders', order.id)
  const userIdsToLock = Array.from(new Set([order.workspaceOwnerId, creditOwnerId])).sort()
  for (const uid of userIdsToLock) {
    await lockRowForUpdate(tx, 'user', uid)
  }

  await tx.paymentRefund.create({
    data: {
      refundNo: params.refundNo,
      orderId: order.id,
      providerRefundNo: params.providerRefundNo || null,
      amountFen: refundAmountFen,
      reason: params.reason,
      status: 'succeeded',
      requestedById: params.requestedById || null,
      completedAt: now,
    },
  })

  await tx.paymentOrder.update({
    where: { id: order.id },
    data: {
      status: 'refunded',
      closedAt: now,
    },
  })

  if (order.status !== 'settled' || refundAmountFen < order.payableFen) {
    return
  }

  // Revoke unconsumed granted credits for this refunded order from the exact recipient wallet.
  await revokeOrderCreditBucketsInTx(tx, {
    userId: creditOwnerId,
    orderId: order.id,
    orderNo: order.orderNo,
  })

  if (typeof tx.membershipSubscription?.findUnique === 'function') {
    const sub = await tx.membershipSubscription.findUnique({
      where: { workspaceOwnerId: order.workspaceOwnerId },
    })
    if (sub && sub.lastOrderId === order.id && sub.status === 'active') {
      if (typeof tx.membershipSubscription.update === 'function') {
        await tx.membershipSubscription.update({
          where: { id: sub.id },
          data: { status: 'canceled', nextGrantAt: null },
        })
      }
      if (typeof tx.user?.update === 'function') {
        await tx.user.update({
          where: { id: order.workspaceOwnerId },
          data: { membershipTier: 'free' },
        })
      }
      if (sub.tier === 'studio' && typeof tx.workspaceTeamProfile?.updateMany === 'function') {
        const activeSubCount = typeof tx.user?.count === 'function'
          ? await tx.user.count({
              where: {
                parentAccountId: order.workspaceOwnerId,
                status: { not: 'deleted' },
              },
            })
          : 0
        if (activeSubCount > 0 && typeof tx.workspaceTeamProfile?.upsert === 'function') {
          await tx.workspaceTeamProfile.upsert({
            where: { userId: order.workspaceOwnerId },
            create: {
              userId: order.workspaceOwnerId,
              mode: 'team',
              seatLimit: Math.max(5, activeSubCount + 1),
              teamSeatsFrozen: true,
            },
            update: { teamSeatsFrozen: true },
          })
        } else {
          await tx.workspaceTeamProfile.updateMany({
            where: { userId: order.workspaceOwnerId },
            data: { mode: 'personal', seatLimit: 1, teamSeatsFrozen: false },
          })
        }
      }
    }
  }
}

export async function initiateAdminOrderRefund(input: {
  orderNo: string
  adminId: string
  reason?: string | null
}) {
  const order = await prisma.paymentOrder.findUnique({
    where: { orderNo: input.orderNo.trim() },
  })
  if (!order) {
    throw new ApiError('NOT_FOUND', { message: '支付订单不存在。' })
  }
  if (order.status === 'refunded') {
    throw new ApiError('CONFLICT', { message: '该订单已全额退款，无需重复发起。' })
  }
  if (order.status !== 'settled' && order.status !== 'paid') {
    throw new ApiError('CONFLICT', { message: `仅已支付或已核销订单可退款（当前状态：${order.status}）。` })
  }

  const provider = normalizePaymentProvider(order.provider)
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '未知支付渠道。' })
  }
  const config = await getGatewayRuntimeConfig(provider)
  const adapter = getPaymentProvider(provider)
  const refundNo = generateOrderNo('RF')
  const reason = input.reason?.trim().slice(0, 200) || '平台管理员发起原路退款'

  const refundResult = await adapter.refundOrder(config, {
    orderNo: order.orderNo,
    refundNo,
    providerTradeNo: order.providerTradeNo,
    totalAmountFen: order.payableFen,
    refundAmountFen: order.payableFen,
    reason,
  })

  if (refundResult.status === 'failed') {
    throw new ApiError('CONFLICT', { message: '支付渠道拒绝了本次退款请求，请检查商户账户状态或渠道流水。' })
  }

  const now = new Date()
  if (refundResult.status === 'succeeded') {
    await prisma.$transaction(async (tx) => {
      await applyRefundSettlementInTx(tx, {
        order,
        refundNo,
        providerRefundNo: refundResult.providerRefundNo,
        refundAmountFen: order.payableFen,
        reason,
        requestedById: input.adminId,
        now,
      })
    })

    await notifyOrderRefundedHooks({
      orderId: order.id,
      orderNo: order.orderNo,
      workspaceOwnerId: order.workspaceOwnerId,
      refundAmountFen: order.payableFen,
      payableFen: order.payableFen,
      isFullRefund: true,
      refundedAt: now,
    })
  } else {
    await prisma.paymentRefund.create({
      data: {
        refundNo,
        orderId: order.id,
        providerRefundNo: refundResult.providerRefundNo || null,
        amountFen: order.payableFen,
        reason,
        status: 'pending',
        requestedById: input.adminId,
      },
    })
  }

  return {
    refundNo,
    status: refundResult.status,
    orderNo: order.orderNo,
  }
}

export async function settlePaidOrder(orderId: string) {
  let hookContext: OrderSettledHookContext | null = null

  const txResult = await prisma.$transaction(async (tx) => {
    await lockRowForUpdate(tx, 'payment_orders', orderId)
    const order = await tx.paymentOrder.findUnique({ where: { id: orderId } })
    if (!order) {
      throw new Error(`Order not found: ${orderId}`)
    }
    if (order.status === 'settled' || order.status === 'refunded') {
      return { settled: false, alreadyProcessed: true, status: order.status }
    }
    if (order.status !== 'paid') {
      throw new Error(`Order ${order.orderNo} is in status ${order.status}, cannot settle`)
    }

    const plan = await getProductPlanByCode(order.planCode)
    if (!plan) {
      throw new Error(`ProductPlan not found: ${order.planCode}`)
    }

    const creditRecipientId =
      plan.kind === 'credit_pack'
        ? resolveCreditPackRecipientId(order)
        : order.workspaceOwnerId
    const lockUserIds = Array.from(new Set([order.workspaceOwnerId, creditRecipientId])).sort()
    for (const uid of lockUserIds) {
      await lockRowForUpdate(tx, 'user', uid)
    }

    const owner = await tx.user.findUnique({
      where: { id: order.workspaceOwnerId },
      select: {
        id: true,
        phoneHash: true,
        membershipTier: true,
        ahaOfferUsedAt: true,
        membershipSubscription: true,
        workspaceTeamProfile: true,
      },
    })
    if (!owner) {
      throw new Error(`Workspace owner not found: ${order.workspaceOwnerId}`)
    }

    const now = order.paidAt || new Date()
    const policy = getMembershipTierPolicy(plan.tier)

    if (isSubscriptionPlan(plan)) {
      const totalCyclesForOrder = plan.billingCycle === 'yearly' ? 12 : 1
      const existingSub = owner.membershipSubscription
      const isActiveSameTierExtend =
        Boolean(existingSub && existingSub.status === 'active' && existingSub.currentPeriodEnd > now)
        && normalizeMembershipTier(existingSub?.tier) === normalizeMembershipTier(plan.tier)

      // BILL-007 & BILL-043: Only apply rollover cap & immediate cycle-1 grant on new/upgrade/expired-renewal;
      // active same-tier early extensions preserve current cycle & defer future cycle grants to nextGrantAt.
      if (!isActiveSameTierExtend) {
        await applyRolloverCapInTx(tx, owner.id, plan, now, {
          isUpgrade: order.orderKind === 'subscription_upgrade',
          idempotencySuffix: order.orderNo,
        })
      }

      let anchorDay = now.getUTCDate()
      let periodStart = now
      let cycleGrantExpiresAt = advanceAnchoredFromDate(anchorDay, now, 1)
      let currentPeriodEnd = advanceAnchoredFromDate(anchorDay, now, totalCyclesForOrder)
      let nextGrantAt: Date | null = totalCyclesForOrder > 1 ? cycleGrantExpiresAt : null
      let cycleIndex = 1
      let totalCycles = totalCyclesForOrder
      // BILL-029: Preserve historical proration credit in paidFen on upgrades so chained upgrades don't lose prior value
      let paidFen = order.payableFen + Math.max(0, Number(order.prorationCreditFen || 0))

      if (isActiveSameTierExtend && existingSub) {
        anchorDay = existingSub.billingAnchorDay
        periodStart = existingSub.currentPeriodStart
        currentPeriodEnd = advanceAnchoredFromDate(anchorDay, existingSub.currentPeriodEnd, totalCyclesForOrder)
        cycleGrantExpiresAt = existingSub.currentPeriodEnd
        nextGrantAt = existingSub.nextGrantAt || existingSub.currentPeriodEnd
        cycleIndex = existingSub.cycleIndex
        totalCycles = existingSub.totalCycles + totalCyclesForOrder
        paidFen = existingSub.paidFen + order.payableFen
      }

      if (!isActiveSameTierExtend && plan.monthlyPoints > 0) {
        await grantCreditBucketInTx(tx, {
          userId: owner.id,
          sourceType: 'subscription_cycle',
          sourceId: order.id,
          points: plan.monthlyPoints,
          expiresAt: cycleGrantExpiresAt,
          refundable: false,
          idempotencyKey: `order:${order.orderNo}:cycle1`,
          externalOrderId: order.id,
          description: `${plan.name} 首期周期积分 (+${plan.monthlyPoints})`,
        })
      }

      if (plan.bonusPoints > 0) {
        await grantCreditBucketInTx(tx, {
          userId: owner.id,
          sourceType: 'subscription_cycle',
          sourceId: order.id,
          points: plan.bonusPoints,
          expiresAt: isActiveSameTierExtend || plan.billingCycle === 'yearly' ? currentPeriodEnd : cycleGrantExpiresAt,
          refundable: false,
          idempotencyKey: `order:${order.orderNo}:bonus`,
          externalOrderId: order.id,
          description: `${plan.name} 加赠积分 (+${plan.bonusPoints})`,
          metadata: { grantKind: 'subscription_bonus' },
        })
      }

      await tx.membershipSubscription.upsert({
        where: { workspaceOwnerId: owner.id },
        create: {
          workspaceOwnerId: owner.id,
          tier: plan.tier,
          status: 'active',
          billingCycle: plan.billingCycle === 'yearly' ? 'yearly' : 'monthly',
          planCode: plan.code,
          discountRate: plan.discountRate,
          billingAnchorDay: anchorDay,
          cycleIndex,
          totalCycles,
          paidFen,
          currentPeriodStart: periodStart,
          currentPeriodEnd,
          nextGrantAt,
          lastOrderId: order.id,
        },
        update: {
          tier: plan.tier,
          status: 'active',
          billingCycle: plan.billingCycle === 'yearly' ? 'yearly' : 'monthly',
          planCode: plan.code,
          discountRate: plan.discountRate,
          billingAnchorDay: anchorDay,
          cycleIndex,
          totalCycles,
          paidFen,
          currentPeriodStart: periodStart,
          currentPeriodEnd,
          nextGrantAt,
          lastOrderId: order.id,
        },
      })

      await tx.user.update({
        where: { id: owner.id },
        data: {
          membershipTier: plan.tier,
          ...(plan.isAhaOffer && !owner.ahaOfferUsedAt ? { ahaOfferUsedAt: now } : {}),
        },
      })

      if (owner.phoneHash && typeof tx.phoneEligibilityLedger?.upsert === 'function') {
        const existingPhone = await tx.phoneEligibilityLedger.findUnique({ where: { phoneHash: owner.phoneHash } })
        await tx.phoneEligibilityLedger.upsert({
          where: { phoneHash: owner.phoneHash },
          create: {
            phoneHash: owner.phoneHash,
            firstUserId: owner.id,
            firstPaidOrderId: order.id,
            firstPaidAt: now,
            ...(plan.isAhaOffer ? { ahaOfferClaimedAt: now } : {}),
          },
          update: {
            ...(existingPhone?.firstPaidOrderId ? {} : { firstPaidOrderId: order.id, firstPaidAt: now }),
            ...(plan.isAhaOffer && !existingPhone?.ahaOfferClaimedAt ? { ahaOfferClaimedAt: now } : {}),
          },
        })
      }

      // Corner Case #1: Studio subscription performs in-place lossless upgrade to team mode.
      if (plan.tier === 'studio') {
        const currentSeatLimit = owner.workspaceTeamProfile?.seatLimit ?? 0
        await tx.workspaceTeamProfile.upsert({
          where: { userId: owner.id },
          create: {
            userId: owner.id,
            mode: 'team',
            seatLimit: Math.max(policy.defaultSeatLimit, currentSeatLimit),
            upgradedToTeamAt: now,
            teamSeatsFrozen: false,
          },
          update: {
            mode: 'team',
            seatLimit: Math.max(policy.defaultSeatLimit, currentSeatLimit),
            upgradedToTeamAt: owner.workspaceTeamProfile?.upgradedToTeamAt ?? now,
            teamSeatsFrozen: false,
          },
        })
      }
    } else if (plan.kind === 'credit_pack') {
      // 谁支付充给谁；三档阶梯算力包发放基础 + 加赠永久积分，自定义充值严格 1:100 无加赠，不升级任何打折会员
      const { basePoints, bonusPoints, totalPoints } = calculateCreditPackGrant(plan, order.payableFen)
      const description = bonusPoints > 0
        ? `充值 ${formatYuanLabel(order.payableFen)}（基础 ${basePoints.toLocaleString('zh-CN')} + 加赠 ${bonusPoints.toLocaleString('zh-CN')}，共 +${totalPoints.toLocaleString('zh-CN')} 永久积分）`
        : `充值 ${formatYuanLabel(order.payableFen)}（到账 +${totalPoints.toLocaleString('zh-CN')} 永久积分）`

      await grantCreditBucketInTx(tx, {
        userId: creditRecipientId,
        sourceType: 'credit_pack',
        sourceId: order.id,
        points: totalPoints,
        expiresAt: null,
        refundable: false,
        idempotencyKey: `order:${order.orderNo}:pack`,
        externalOrderId: order.id,
        description,
      })
    } else if (plan.kind === 'seat_addon') {
      const existingSeatLimit = owner.workspaceTeamProfile?.seatLimit ?? 1
      const addSeats = Math.max(1, plan.seatLimit || 1)
      await tx.workspaceTeamProfile.upsert({
        where: { userId: owner.id },
        create: {
          userId: owner.id,
          mode: 'team',
          seatLimit: Math.max(5, existingSeatLimit + addSeats),
          upgradedToTeamAt: now,
          teamSeatsFrozen: false,
        },
        update: {
          mode: 'team',
          seatLimit: Math.max(existingSeatLimit + addSeats, 2),
          upgradedToTeamAt: owner.workspaceTeamProfile?.upgradedToTeamAt ?? now,
          teamSeatsFrozen: false,
        },
      })
    }

    const settledAt = new Date()
    await tx.paymentOrder.update({
      where: { id: order.id },
      data: {
        status: 'settled',
        settledAt,
      },
    })

    hookContext = {
      orderId: order.id,
      orderNo: order.orderNo,
      workspaceOwnerId: order.workspaceOwnerId,
      actorId: order.actorId,
      planCode: order.planCode,
      orderKind: order.orderKind,
      payableFen: order.payableFen,
      referralCodeSnapshot: order.referralCodeSnapshot,
      settledAt,
    }

    return { settled: true, alreadyProcessed: false, status: 'settled' }
  })

  if (hookContext) {
    await notifyOrderSettledHooks(hookContext)
  }

  return txResult
}

export async function handlePaymentWebhook(input: {
  provider: string
  rawBody: string
  headers: Headers
}) {
  const provider = normalizePaymentProvider(input.provider)
  if (!provider) {
    return { accepted: false, statusCode: 400, reason: 'Unsupported payment provider' }
  }

  const config = await getGatewayRuntimeConfig(provider)
  // BILL-006: Reject webhooks for disabled gateways and hard-block mock in production unless PAYMENT_SANDBOX=true
  if (!config.enabled || (provider === 'mock' && process.env.NODE_ENV === 'production' && process.env.PAYMENT_SANDBOX !== 'true')) {
    return { accepted: false, statusCode: 403, reason: 'Payment gateway disabled' }
  }
  const adapter = getPaymentProvider(provider)
  const verification = await adapter.verifyWebhook(config, input.rawBody, input.headers)

  if (!verification.verified || !verification.event) {
    const hash = createHash('sha256').update(input.rawBody, 'utf8').digest('hex').slice(0, 24)
    if (typeof prisma.paymentWebhookEvent?.create === 'function') {
      await prisma.paymentWebhookEvent.create({
        data: {
          provider,
          eventId: `unverified_${hash}_${Date.now()}`,
          eventType: 'unverified',
          signatureVerified: false,
          rawBody: input.rawBody,
          errorMessage: verification.reason || 'Invalid signature',
        },
      }).catch(() => {})
    }
    return { accepted: false, statusCode: 400, reason: verification.reason || 'Signature verification failed' }
  }

  const event = verification.event

  // Redis NX 24h anti-replay pre-filter; DB unique key enforces hard atomic idempotency.
  try {
    if (typeof redis?.set === 'function') {
      await redis.set(`nori:paywh:${provider}:${event.eventId}`, '1', 'EX', 86_400, 'NX')
    }
  } catch {
    // Redis unavailability must not block webhook persistence.
  }

  let webhookRecordId: string | null = null
  if (typeof prisma.paymentWebhookEvent?.create === 'function') {
    try {
      const created = await prisma.paymentWebhookEvent.create({
        data: {
          provider,
          eventId: event.eventId,
          orderNo: event.orderNo || null,
          eventType: event.eventType,
          signatureVerified: true,
          rawBody: input.rawBody,
        },
        select: { id: true },
      })
      webhookRecordId = created.id
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { accepted: true, statusCode: 200, duplicate: true, orderNo: event.orderNo }
      }
      throw error
    }
  }

  const order = event.orderNo
    ? await prisma.paymentOrder.findUnique({ where: { orderNo: event.orderNo } })
    : null

  if (!order) {
    if (webhookRecordId) {
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecordId },
        data: { errorMessage: 'Order not found', processedAt: new Date() },
      })
    }
    return { accepted: true, statusCode: 200, ignored: true, reason: 'Order not found' }
  }

  // BILL-006: Reject cross-provider webhook spoofing (e.g. mock webhook targeting a lakala/alipay/wechat order)
  if (order.provider && order.provider !== provider) {
    if (webhookRecordId) {
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecordId },
        data: { errorMessage: `Provider mismatch: order=${order.provider}, webhook=${provider}`, processedAt: new Date() },
      })
    }
    return { accepted: false, statusCode: 400, reason: 'Payment provider mismatch' }
  }

  // Corner Case #11: Out-of-order refund arrival before payment.succeeded
  if (event.eventType === 'refund.succeeded') {
    if (order.status === 'pending') {
      const upstream = await adapter.queryOrder(config, order.orderNo, event.providerTradeNo || order.providerTradeNo)
      if (upstream.status !== 'paid' && upstream.status !== 'refunded') {
        if (webhookRecordId) {
          await prisma.paymentWebhookEvent.update({
            where: { id: webhookRecordId },
            data: { errorMessage: `Out-of-order refund deferred: upstream status=${upstream.status}` },
          })
        }
        throw new OutOfOrderRefundDeferredError(order.orderNo, `upstream=${upstream.status}`)
      }

      const refundAmountFen = event.amountFen || order.payableFen
      const now = new Date()
      await prisma.$transaction(async (tx) => {
        await lockRowForUpdate(tx, 'payment_orders', order.id)
        await tx.paymentOrder.update({
          where: { id: order.id },
          data: {
            status: 'paid',
            paidAt: event.paidAt || upstream.paidAt || now,
            providerTradeNo: event.providerTradeNo || upstream.providerTradeNo || order.providerTradeNo,
            payerChannelHash: event.payerChannelHash || upstream.payerChannelHash || order.payerChannelHash,
          },
        })
        await tx.paymentRefund.create({
          data: {
            refundNo: generateOrderNo('RF'),
            orderId: order.id,
            providerRefundNo: event.providerRefundNo || null,
            amountFen: refundAmountFen,
            reason: '乱序退款直结：零发分闭环',
            status: 'succeeded',
            completedAt: now,
          },
        })
        await tx.paymentOrder.update({
          where: { id: order.id },
          data: {
            status: 'refunded',
            closedAt: now,
          },
        })
      })

      await notifyOrderRefundedHooks({
        orderId: order.id,
        orderNo: order.orderNo,
        workspaceOwnerId: order.workspaceOwnerId,
        refundAmountFen,
        payableFen: order.payableFen,
        isFullRefund: refundAmountFen >= order.payableFen,
        refundedAt: now,
      })

      if (webhookRecordId) {
        await prisma.paymentWebhookEvent.update({
          where: { id: webhookRecordId },
          data: { processedAt: new Date() },
        })
      }
      return { accepted: true, statusCode: 200, outOfOrderRefundResolved: true, orderNo: order.orderNo }
    }

    if (order.status === 'paid' || order.status === 'settled') {
      const now = new Date()
      const refundAmountFen = event.amountFen || order.payableFen
      await prisma.$transaction(async (tx) => {
        await applyRefundSettlementInTx(tx, {
          order,
          refundNo: generateOrderNo('RF'),
          providerRefundNo: event.providerRefundNo || null,
          refundAmountFen,
          reason: '渠道退款成功通知',
          now,
        })
      })

      await notifyOrderRefundedHooks({
        orderId: order.id,
        orderNo: order.orderNo,
        workspaceOwnerId: order.workspaceOwnerId,
        refundAmountFen,
        payableFen: order.payableFen,
        isFullRefund: refundAmountFen >= order.payableFen,
        refundedAt: now,
      })
    }

    if (webhookRecordId) {
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecordId },
        data: { processedAt: new Date() },
      })
    }
    return { accepted: true, statusCode: 200, orderNo: order.orderNo, refunded: true }
  }

  if (event.eventType === 'payment.closed') {
    if (order.status === 'pending') {
      // BILL-005: Atomic CAS so concurrent payment.succeeded is never overwritten to closed
      if (typeof prisma.paymentOrder.updateMany === 'function') {
        await prisma.paymentOrder.updateMany({
          where: { id: order.id, status: 'pending' },
          data: { status: 'closed', closedAt: new Date() },
        })
      } else {
        await prisma.paymentOrder.update({
          where: { id: order.id },
          data: { status: 'closed', closedAt: new Date() },
        })
      }
    }
    if (webhookRecordId) {
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecordId },
        data: { processedAt: new Date() },
      })
    }
    return { accepted: true, statusCode: 200, closed: true, orderNo: order.orderNo }
  }

  if (event.eventType === 'payment.succeeded') {
    if (event.amountFen != null && Math.abs(event.amountFen - order.payableFen) > 1) {
      if (webhookRecordId) {
        await prisma.paymentWebhookEvent.update({
          where: { id: webhookRecordId },
          data: { errorMessage: `Amount mismatch: expected=${order.payableFen}, got=${event.amountFen}` },
        })
      }
      return { accepted: false, statusCode: 400, reason: 'Payment amount mismatch' }
    }

    if (order.status === 'settled') {
      if (webhookRecordId) {
        await prisma.paymentWebhookEvent.update({
          where: { id: webhookRecordId },
          data: { processedAt: new Date() },
        })
      }
      return { accepted: true, statusCode: 200, alreadySettled: true, orderNo: order.orderNo }
    }

    if (order.status === 'refunded') {
      if (webhookRecordId) {
        await prisma.paymentWebhookEvent.update({
          where: { id: webhookRecordId },
          data: { processedAt: new Date() },
        })
      }
      return { accepted: true, statusCode: 200, alreadyRefunded: true, orderNo: order.orderNo }
    }

    // Corner Case #6: Concurrent dual-pay check on exclusive/Aha plans before marking settled
    const plan = await getProductPlanByCode(order.planCode)
    let isDuplicateAhaConflict = false
    if (plan?.isAhaOffer) {
      const siblingAha = await prisma.paymentOrder.findFirst({
        where: {
          workspaceOwnerId: order.workspaceOwnerId,
          id: { not: order.id },
          status: 'settled',
          planCode: order.planCode,
        },
        select: { id: true },
      })
      if (siblingAha) {
        isDuplicateAhaConflict = true
      }
    }

    const now = new Date()
    // BILL-005: Atomic CAS pending|closed -> paid so concurrent webhooks or refunded orders cannot overwrite status or double-settle
    if (typeof prisma.paymentOrder.updateMany === 'function') {
      const transitioned = await prisma.paymentOrder.updateMany({
        where: {
          id: order.id,
          status: { in: ['pending', 'closed'] },
        },
        data: {
          status: 'paid',
          paidAt: event.paidAt || now,
          providerTradeNo: event.providerTradeNo || order.providerTradeNo,
          payerChannelHash: event.payerChannelHash || order.payerChannelHash,
          ...(isDuplicateAhaConflict ? { orderKind: 'duplicate_auto_refund' } : {}),
        },
      })
      if (transitioned.count === 0) {
        if (webhookRecordId) {
          await prisma.paymentWebhookEvent.update({
            where: { id: webhookRecordId },
            data: { processedAt: new Date() },
          })
        }
        return { accepted: true, statusCode: 200, duplicate: true, orderNo: order.orderNo }
      }
    } else {
      await prisma.paymentOrder.update({
        where: { id: order.id },
        data: {
          status: 'paid',
          paidAt: event.paidAt || now,
          providerTradeNo: event.providerTradeNo || order.providerTradeNo,
          payerChannelHash: event.payerChannelHash || order.payerChannelHash,
          ...(isDuplicateAhaConflict ? { orderKind: 'duplicate_auto_refund' } : {}),
        },
      })
    }

    if (isDuplicateAhaConflict) {
      const refundNo = generateOrderNo('RF')
      const refundResult = await adapter.refundOrder(config, {
        orderNo: order.orderNo,
        refundNo,
        providerTradeNo: event.providerTradeNo || order.providerTradeNo,
        totalAmountFen: order.payableFen,
        refundAmountFen: order.payableFen,
        reason: '新客特惠并发双付自动原路退款',
      })
      await prisma.$transaction(async (tx) => {
        await tx.paymentRefund.create({
          data: {
            refundNo,
            orderId: order.id,
            providerRefundNo: refundResult.providerRefundNo || null,
            amountFen: order.payableFen,
            reason: '新客特惠并发双付自动退款',
            status: refundResult.status === 'succeeded' ? 'succeeded' : 'pending',
            completedAt: refundResult.status === 'succeeded' ? new Date() : null,
          },
        })
        await tx.paymentOrder.update({
          where: { id: order.id },
          data: {
            status: refundResult.status === 'succeeded' ? 'refunded' : 'paid',
            closedAt: refundResult.status === 'succeeded' ? new Date() : null,
          },
        })
      })
      if (webhookRecordId) {
        await prisma.paymentWebhookEvent.update({
          where: { id: webhookRecordId },
          data: { processedAt: new Date() },
        })
      }
      return {
        accepted: true,
        statusCode: 200,
        duplicateAutoRefunded: true,
        orderNo: order.orderNo,
      }
    }

    await settlePaidOrder(order.id)

    if (webhookRecordId) {
      await prisma.paymentWebhookEvent.update({
        where: { id: webhookRecordId },
        data: { processedAt: new Date() },
      })
    }
    return { accepted: true, statusCode: 200, settled: true, orderNo: order.orderNo }
  }

  if (webhookRecordId) {
    await prisma.paymentWebhookEvent.update({
      where: { id: webhookRecordId },
      data: { processedAt: new Date() },
    })
  }
  return { accepted: true, statusCode: 200, ignored: true, orderNo: order.orderNo }
}

export async function processExpiredSubscriptionsAndGrants(now = new Date()) {
  let yearlyGranted = 0
  let subscriptionsExpired = 0

  // 1. Grant scheduled monthly tranches for all active multi-cycle subscriptions due (yearly OR extended monthly)
  if (typeof prisma.membershipSubscription?.findMany === 'function') {
    let lastGrantSubId: string | null = null
    for (let page = 0; page < 20; page += 1) {
      const dueYearly: Awaited<ReturnType<typeof prisma.membershipSubscription.findMany>> = await prisma.membershipSubscription.findMany({
        where: {
          status: 'active',
          nextGrantAt: { lte: now },
          ...(lastGrantSubId ? { id: { gt: lastGrantSubId } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 100,
      })
      if (dueYearly.length === 0) break
      lastGrantSubId = dueYearly[dueYearly.length - 1]?.id || null

      for (const sub of dueYearly) {
        try {
          if (sub.cycleIndex >= sub.totalCycles) {
            // BILL-060: Clear dirty nextGrantAt on already-completed cycle schedules so they don't hog pagination
            await prisma.membershipSubscription.updateMany({
              where: { id: sub.id, nextGrantAt: { not: null } },
              data: { nextGrantAt: null },
            })
            continue
          }

          await prisma.$transaction(async (tx) => {
            await lockRowForUpdate(tx, 'user', sub.workspaceOwnerId)
            const fresh = typeof tx.membershipSubscription?.findUnique === 'function'
              ? await tx.membershipSubscription.findUnique({ where: { id: sub.id } })
              : sub
            // BILL-026: Re-validate inside transaction under lock using fresh subscription state
            if (
              !fresh
              || fresh.status !== 'active'
              || fresh.cycleIndex >= fresh.totalCycles
              || !fresh.nextGrantAt
              || fresh.nextGrantAt.getTime() > now.getTime()
            ) {
              return
            }

            const plan = await getProductPlanByCode(fresh.planCode)
            if (!plan) return
            const nextCycleIndex = fresh.cycleIndex + 1
            const currentGrantAnchor = fresh.nextGrantAt
            const nextExpiresAt = advanceAnchoredFromDate(fresh.billingAnchorDay, currentGrantAnchor, 1)
            const followingGrantAt = nextCycleIndex < fresh.totalCycles ? nextExpiresAt : null

            // BILL-043: Carry over up to (rolloverMultiplier - 1) * monthlyPoints and extend carried buckets' expiresAt
            await applyRolloverCapInTx(tx, fresh.workspaceOwnerId, plan, now, {
              rolloverExpiresAt: nextExpiresAt,
              periodStart: fresh.currentPeriodStart,
              idempotencySuffix: `${fresh.id}:${nextCycleIndex}`,
            })
            if (plan.monthlyPoints > 0) {
              // BILL-007: Include lastOrderId in idempotencyKey so re-subscribed annual plans never collide with prior year's cycle keys
              await grantCreditBucketInTx(tx, {
                userId: fresh.workspaceOwnerId,
                sourceType: 'subscription_cycle',
                sourceId: fresh.id,
                points: plan.monthlyPoints,
                expiresAt: nextExpiresAt,
                refundable: false,
                idempotencyKey: `yearly_cycle:${fresh.id}:${fresh.lastOrderId || 'base'}:${nextCycleIndex}`,
                description: `${plan.name} 第 ${nextCycleIndex}/${fresh.totalCycles} 期周期积分 (+${plan.monthlyPoints})`,
              })
            }
            await tx.membershipSubscription.update({
              where: { id: fresh.id },
              data: {
                cycleIndex: nextCycleIndex,
                nextGrantAt: followingGrantAt,
              },
            })
            yearlyGranted += 1
          })
        } catch {
          // BILL-060: Single subscription failure must not abort remaining grants
        }
      }
      if (dueYearly.length < 100) break
    }
  }

  // 2. Expire due credit buckets (leaves frozen points intact for Corner Case #4 anti-laundering)
  const bucketExpiryStats = await expireDueCreditBuckets(now)

  // 3. Expire lapsed subscriptions; Corner Case #2 freezes Studio seats when active subaccounts exist
  if (typeof prisma.membershipSubscription?.findMany === 'function') {
    let lastExpiredSubId: string | null = null
    for (let page = 0; page < 20; page += 1) {
      const expiredSubs: Awaited<ReturnType<typeof prisma.membershipSubscription.findMany>> = await prisma.membershipSubscription.findMany({
        where: {
          status: 'active',
          currentPeriodEnd: { lte: now },
          ...(lastExpiredSubId ? { id: { gt: lastExpiredSubId } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 100,
      })
      if (expiredSubs.length === 0) break
      lastExpiredSubId = expiredSubs[expiredSubs.length - 1]?.id || null

      for (const sub of expiredSubs) {
        try {
          await prisma.$transaction(async (tx) => {
            await lockRowForUpdate(tx, 'user', sub.workspaceOwnerId)
            // BILL-026: Re-read under lock so a concurrent renewal is NEVER overwritten to expired
            const fresh = typeof tx.membershipSubscription?.findUnique === 'function'
              ? await tx.membershipSubscription.findUnique({ where: { id: sub.id } })
              : sub
            if (!fresh || fresh.status !== 'active' || fresh.currentPeriodEnd.getTime() > now.getTime()) {
              return
            }
            await tx.membershipSubscription.update({
              where: { id: fresh.id },
              data: { status: 'expired', nextGrantAt: null },
            })
            await tx.user.update({
              where: { id: fresh.workspaceOwnerId },
              data: { membershipTier: 'free' },
            })

            if (fresh.tier === 'studio') {
              const activeSubCount = await tx.user.count({
                where: {
                  parentAccountId: sub.workspaceOwnerId,
                  status: { not: 'deleted' },
                },
              })
              if (activeSubCount > 0) {
                await tx.workspaceTeamProfile.upsert({
                  where: { userId: sub.workspaceOwnerId },
                  create: {
                    userId: sub.workspaceOwnerId,
                    mode: 'team',
                    seatLimit: Math.max(5, activeSubCount + 1),
                    teamSeatsFrozen: true,
                  },
                  update: {
                    teamSeatsFrozen: true,
                  },
                })
              } else {
                await tx.workspaceTeamProfile.updateMany({
                  where: { userId: sub.workspaceOwnerId },
                  data: {
                    mode: 'personal',
                    seatLimit: 1,
                    teamSeatsFrozen: false,
                  },
                })
              }
            }
            subscriptionsExpired += 1
          })
        } catch {
          // BILL-060: Single subscription expiry error must not abort batch
        }
      }
      if (expiredSubs.length < 100) break
    }
  }

  return {
    yearlyGranted,
    subscriptionsExpired,
    ...bucketExpiryStats,
  }
}

export async function reconcilePendingOrders(now = new Date()) {
  const twoMinutesAgo = new Date(now.getTime() - 2 * 60_000)
  const pendingOrders = await prisma.paymentOrder.findMany({
    where: {
      status: 'pending',
      createdAt: { lte: twoMinutesAgo },
      expiresAt: { gt: now },
    },
    take: 50,
    orderBy: { createdAt: 'asc' },
  })

  let settled = 0
  let closed = 0
  for (const order of pendingOrders) {
    const provider = normalizePaymentProvider(order.provider)
    if (!provider) continue
    if (provider === 'mock' && process.env.NODE_ENV === 'production' && process.env.PAYMENT_SANDBOX !== 'true') {
      continue
    }
    try {
      const config = await getGatewayRuntimeConfig(provider)
      if (!config.enabled) continue
      const adapter = getPaymentProvider(provider)
      const query = await adapter.queryOrder(config, order.orderNo, order.providerTradeNo)
      if (query.status === 'paid') {
        if (typeof query.paidAmountFen === 'number' && Math.abs(query.paidAmountFen - order.payableFen) > 1) {
          continue
        }
        // BILL-005: Atomic CAS from pending -> paid so racing webhooks never revert settled/refunded orders
        const transitioned = await prisma.paymentOrder.updateMany({
          where: { id: order.id, status: 'pending' },
          data: {
            status: 'paid',
            paidAt: query.paidAt || now,
            providerTradeNo: query.providerTradeNo || order.providerTradeNo,
            payerChannelHash: query.payerChannelHash || order.payerChannelHash,
          },
        })
        if (transitioned.count > 0) {
          await settlePaidOrder(order.id)
          settled += 1
        }
      } else if (query.status === 'closed') {
        const transitioned = await prisma.paymentOrder.updateMany({
          where: { id: order.id, status: 'pending' },
          data: { status: 'closed', closedAt: now },
        })
        if (transitioned.count > 0) {
          closed += 1
        }
      }
    } catch {
      // Single-order network error must not break batch reconciliation.
    }
  }

  return { scanned: pendingOrders.length, settled, closed }
}

export async function closeExpiredPendingOrders(now = new Date()) {
  const res = await prisma.paymentOrder.updateMany({
    where: {
      status: 'pending',
      expiresAt: { lte: now },
    },
    data: {
      status: 'closed',
      closedAt: now,
    },
  })
  return { closed: res.count }
}

export async function compensatePaidUnsettledOrders() {
  const paidOrders = await prisma.paymentOrder.findMany({
    where: {
      status: 'paid',
    },
    take: 50,
    orderBy: { paidAt: 'asc' },
    select: { id: true },
  })
  let settled = 0
  for (const order of paidOrders) {
    try {
      const res = await settlePaidOrder(order.id)
      if (res.settled) settled += 1
    } catch {
      // Leave for next retry window.
    }
  }
  return { scanned: paidOrders.length, settled }
}

const pendingSyncThrottle = new Map<string, number>()

export async function syncPendingPaymentOrder(
  orderId: string,
  options?: { force?: boolean },
): Promise<{ synced: boolean; status: string }> {
  const order = await prisma.paymentOrder.findUnique({ where: { id: orderId } })
  if (!order || order.status !== 'pending') {
    return { synced: false, status: order?.status || 'missing' }
  }
  const provider = normalizePaymentProvider(order.provider)
  if (!provider || provider === 'mock') {
    return { synced: false, status: order.status }
  }

  const nowMs = Date.now()
  if (!options?.force) {
    const lastSyncAt = pendingSyncThrottle.get(order.id) || 0
    if (nowMs - lastSyncAt < 3_000) {
      return { synced: false, status: order.status }
    }
  }
  pendingSyncThrottle.set(order.id, nowMs)
  if (pendingSyncThrottle.size > 500) {
    const oldestKey = pendingSyncThrottle.keys().next().value
    if (oldestKey) pendingSyncThrottle.delete(oldestKey)
  }

  try {
    const config = await getGatewayRuntimeConfig(provider)
    if (!config.enabled) {
      return { synced: false, status: order.status }
    }
    const adapter = getPaymentProvider(provider)
    const query = await adapter.queryOrder(config, order.orderNo, order.providerTradeNo)
    const now = new Date()
    if (query.status === 'paid') {
      const updated = await prisma.paymentOrder.updateMany({
        where: { id: order.id, status: 'pending' },
        data: {
          status: 'paid',
          paidAt: query.paidAt || now,
          providerTradeNo: query.providerTradeNo || order.providerTradeNo,
          payerChannelHash: query.payerChannelHash || order.payerChannelHash,
        },
      })
      if (updated.count > 0) {
        await settlePaidOrder(order.id)
        return { synced: true, status: 'settled' }
      }
      const latest = await prisma.paymentOrder.findUnique({ where: { id: order.id }, select: { status: true } })
      return { synced: false, status: latest?.status || order.status }
    }
    if (query.status === 'closed') {
      await prisma.paymentOrder.updateMany({
        where: { id: order.id, status: 'pending' },
        data: { status: 'closed', closedAt: now },
      })
      return { synced: true, status: 'closed' }
    }
  } catch {
    // Non-fatal upstream sync error; client poll or webhook will retry.
  }

  return { synced: false, status: order.status }
}

export type { PaymentProviderId }
