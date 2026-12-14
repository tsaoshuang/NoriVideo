import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { resolveBillingPrincipals } from '@/lib/account/billing-identity'
import { isPersonalUserAccount, isPureB2bAdminAccount } from '@/lib/account/hierarchy'
import { isWorkspaceOwnerRole, normalizeAccountRole } from '@/lib/account/permissions'
import { prisma } from '@/lib/prisma'
import { getUserCreditBucketsSummary } from '@/lib/billing/credit-buckets'
import { getBalance } from '@/lib/billing/ledger'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { getBillingMode } from '@/lib/billing/mode'
import {
  MEMBERSHIP_TIER_POLICIES,
  ensureProductPlansSeeded,
  listActiveProductPlans,
  normalizeMembershipTier,
} from '@/lib/payments/catalog'
import { listGatewayPublicStatuses } from '@/lib/payments/config-store'
import { getSupportGroupQrPublicView } from '@/lib/platform-services/support-group-qr'
import { resolveActiveReferralCode } from '@/lib/distribution/codes'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const { session } = authResult
  const { walletUserId, actorUserId, ownerUserId, isMember } = resolveBillingPrincipals(session.user)
  const actorRole = normalizeAccountRole(session.user.role)
  const canBuyMembership =
    !isMember
    && isWorkspaceOwnerRole(actorRole)
    && actorRole !== 'super_admin'
    && isPersonalUserAccount(session.user)
    && !isPureB2bAdminAccount(session.user)
  const billingMode = await getBillingMode()

  await ensureProductPlansSeeded().catch(() => {})

  const [owner, payerUser, balance, bucketSummary, gateways, recentOrders, attribution] = await Promise.all([
    prisma.user.findUnique({
      where: { id: ownerUserId },
      select: {
        id: true,
        name: true,
        phoneMasked: true,
        inviteCode: true,
        membershipTier: true,
        ahaOfferExpiresAt: true,
        ahaOfferUsedAt: true,
        membershipSubscription: true,
        workspaceTeamProfile: true,
      },
    }),
    actorUserId === ownerUserId
      ? Promise.resolve(null)
      : prisma.user.findUnique({
          where: { id: actorUserId },
          select: { id: true, name: true },
        }),
    getBalance(walletUserId),
    getUserCreditBucketsSummary(walletUserId),
    listGatewayPublicStatuses(),
    prisma.paymentOrder.findMany({
      where: isMember
        ? { actorId: actorUserId }
        : { OR: [{ actorId: actorUserId }, { workspaceOwnerId: ownerUserId }] },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        orderNo: true,
        actorId: true,
        planCode: true,
        orderKind: true,
        provider: true,
        status: true,
        grossFen: true,
        discountFen: true,
        prorationCreditFen: true,
        payableFen: true,
        paidAt: true,
        settledAt: true,
        createdAt: true,
        expiresAt: true,
      },
    }),
    typeof prisma.referralAttribution?.findUnique === 'function'
      ? prisma.referralAttribution.findUnique({ where: { referredUserId: ownerUserId } })
      : Promise.resolve(null),
  ])

  const activeRefResolved = attribution?.codeUsedSnapshot
    ? await resolveActiveReferralCode(attribution.codeUsedSnapshot).catch(() => null)
    : null

  const now = new Date()
  const sub = owner?.membershipSubscription
  const isActiveSub = Boolean(sub && sub.status === 'active' && sub.currentPeriodEnd > now)
  // BILL-039: Degrade immediately to 'free' when subscription has passed currentPeriodEnd
  const effectiveTier = isActiveSub && sub
    ? normalizeMembershipTier(sub.tier)
    : (sub ? 'free' : normalizeMembershipTier(owner?.membershipTier))
  const policy = MEMBERSHIP_TIER_POLICIES[effectiveTier]
  const ahaEligible = Boolean(
    canBuyMembership
    && owner
    && !owner.ahaOfferUsedAt
    && owner.ahaOfferExpiresAt
    && owner.ahaOfferExpiresAt > now,
  )

  return NextResponse.json({
    success: true,
    billingMode,
    workspaceMode: session.user.workspaceMode || 'team',
    workspaceSeatLimit: session.user.workspaceSeatLimit ?? 1,
    teamSeatsFrozen: Boolean(session.user.teamSeatsFrozen),
    isOwner: !isMember,
    canBuyCredits: true,
    canBuyMembership: false,
    payerUserId: actorUserId,
    payerName: (payerUser?.name || owner?.name || session.user.name || '').trim(),
    balancePoints: cnyToPoints(balance.balance),
    frozenPoints: cnyToPoints(balance.frozenAmount),
    totalSpentPoints: cnyToPoints(balance.totalSpent),
    expiringPoints: bucketSummary.expiringPoints,
    permanentPoints: bucketSummary.permanentPoints,
    nextExpiringBucket: bucketSummary.nextExpiringBucket,
    buckets: bucketSummary.buckets,
    membership: {
      tier: effectiveTier,
      policy,
      ahaEligible,
      ahaOfferExpiresAt: owner?.ahaOfferExpiresAt ? owner.ahaOfferExpiresAt.toISOString() : null,
      subscription: sub
        ? {
            id: sub.id,
            tier: sub.tier,
            status: sub.status,
            billingCycle: sub.billingCycle,
            planCode: sub.planCode,
            discountRate: Number(sub.discountRate),
            billingAnchorDay: sub.billingAnchorDay,
            cycleIndex: sub.cycleIndex,
            totalCycles: sub.totalCycles,
            paidFen: sub.paidFen,
            currentPeriodStart: sub.currentPeriodStart.toISOString(),
            currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
            nextGrantAt: sub.nextGrantAt ? sub.nextGrantAt.toISOString() : null,
          }
        : null,
    },
    plans: listActiveProductPlans(),
    enabledProviders: gateways.filter((g) => g.enabled).map((g) => ({
      provider: g.provider,
      sandbox: g.sandbox,
    })),
    referral: {
      userInviteCode: owner?.inviteCode || null,
      boundAttribution: attribution
        ? {
            code: attribution.codeUsedSnapshot,
            track: attribution.track,
            status: attribution.status,
            sourceKind: attribution.sourceKind,
            discountBps: activeRefResolved?.discountBps ?? 0,
            canOverride:
              attribution.status === 'SOFT_BOUND'
              && attribution.sourceKind !== 'signup_manual'
              && attribution.overrideCount < 1,
          }
        : null,
    },
    recentOrders,
    supportGroupQr: getSupportGroupQrPublicView(),
  })
})
