import { getMembershipTierPolicy, normalizeMembershipTier, type MembershipTierPolicy } from '@/lib/payments/catalog'
import { prisma } from '@/lib/prisma'

/**
 * Resolve membership entitlement policy ONLY for personal-mode workspaces.
 * Returns `null` for B2B team workspaces (or partial test mocks) so B2B workflows
 * remain governed solely by explicit workspace limits and balances.
 */
export async function resolvePersonalWorkspaceTierPolicy(
  workspaceOwnerId: string,
  now = new Date(),
): Promise<MembershipTierPolicy | null> {
  if (
    typeof prisma.workspaceTeamProfile?.findUnique !== 'function'
    || typeof prisma.user?.findUnique !== 'function'
  ) {
    return null
  }

  let effectiveOwnerId = workspaceOwnerId
  const initialUser = await prisma.user.findUnique({
    where: { id: workspaceOwnerId },
    select: {
      id: true,
      parentAccountId: true,
      role: true,
      accountLayer: true,
      billingOrigin: true,
      membershipTier: true,
      membershipSubscription: {
        select: { tier: true, status: true, currentPeriodEnd: true },
      },
    },
  })
  if (!initialUser) return null

  let owner = initialUser
  if (initialUser.parentAccountId && initialUser.parentAccountId !== initialUser.id) {
    effectiveOwnerId = initialUser.parentAccountId
    const parentOwner = await prisma.user.findUnique({
      where: { id: effectiveOwnerId },
      select: {
        id: true,
        parentAccountId: true,
        role: true,
        accountLayer: true,
        billingOrigin: true,
        membershipTier: true,
        membershipSubscription: {
          select: { tier: true, status: true, currentPeriodEnd: true },
        },
      },
    })
    if (parentOwner) {
      owner = parentOwner
    }
  }

  const teamProfile = await prisma.workspaceTeamProfile.findUnique({
    where: { userId: effectiveOwnerId },
    select: { mode: true },
  })

  // BILL-039: Enforce membership quotas for ALL self-serve personal accounts (including Studio active & expired-frozen team mode
  // and legacy personal profiles whose role/accountLayer defaulted to writer/team_member),
  // while leaving B2B managed admin workspaces unrestricted.
  const isB2BManagedAdmin = owner.billingOrigin === 'b2b_managed'
    && (owner.role === 'admin' || owner.role === 'super_admin')
  const isSelfServePersonalOwner = !isB2BManagedAdmin && (
    owner.accountLayer === 'personal_user'
    || owner.role === 'personal'
    || teamProfile?.mode === 'personal'
  )
  if (!isSelfServePersonalOwner) {
    return null
  }

  const sub = owner.membershipSubscription
  const isActiveSub = Boolean(sub && sub.status === 'active' && sub.currentPeriodEnd > now)
  // BILL-039: Once a subscription has passed currentPeriodEnd, degrade immediately to 'free' even before midnight cron runs
  const effectiveTier = isActiveSub && sub
    ? normalizeMembershipTier(sub.tier)
    : (sub ? 'free' : normalizeMembershipTier(owner.membershipTier))
  return getMembershipTierPolicy(effectiveTier)
}

export async function assertWorkspaceBatchSizeAllowed(
  _workspaceOwnerId: string,
  _itemCount: number,
) {
  // Free/membership batch-size gating disabled; usage is governed solely by credit balance.
  return
}

export async function assertWorkspaceConcurrencyAllowed(_workspaceOwnerId: string) {
  // Free/membership concurrency gating disabled; usage is governed solely by credit balance.
  return
}
