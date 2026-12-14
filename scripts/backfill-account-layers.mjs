#!/usr/bin/env node
/**
 * Idempotent v3.1 account hierarchy backfill script (§7.2).
 *
 * Rules:
 * 1. role='super_admin' -> accountLayer='platform_admin', billingOrigin='platform'
 * 2. parentAccountId IS NOT NULL -> accountLayer='team_member' (inherits parent billingOrigin)
 * 3. Top-level non-super_admin with phoneHash OR personal workspace profile OR PaymentOrder ->
 *    accountLayer='personal_user', billingOrigin='self_serve', role='personal'
 * 4. Remaining top-level role='admin' -> accountLayer='team_admin', billingOrigin='b2b_managed'
 * 5. Preserves all DealerProfile / ReferralCode / ReferralAttribution / DealerWallet / PayoutRequest rows untouched.
 *
 * Usage:
 *   node scripts/backfill-account-layers.mjs --dry-run
 *   node scripts/backfill-account-layers.mjs
 */

import { PrismaClient } from '@prisma/client'

const dryRun = process.argv.includes('--dry-run')
const prisma = new PrismaClient()

async function main() {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      role: true,
      accountLayer: true,
      billingOrigin: true,
      parentAccountId: true,
      phoneHash: true,
      workspaceTeamProfile: { select: { mode: true } },
    },
  })

  const orderUsers = new Set(
    (await prisma.paymentOrder.findMany({ select: { workspaceOwnerId: true }, distinct: ['workspaceOwnerId'] })).map((o) => o.workspaceOwnerId),
  )

  const SUBACCOUNT_ROLES = new Set(['writer', 'asset', 'assetArtist', 'storyboard', 'storyboardArtist', 'reviewer', 'review'])
  const parentOriginById = new Map()
  const updates = []

  // Pass 1: workspace owners & platform admins (including B2B team_admins whose parentAccountId is super_admin!)
  for (const u of users) {
    if (SUBACCOUNT_ROLES.has(u.role)) continue
    let nextLayer = 'team_admin'
    let nextOrigin = 'b2b_managed'
    let nextRole = u.role

    if (u.role === 'super_admin' || u.role === 'platform_admin' || u.role === 'owner') {
      nextLayer = 'platform_admin'
      nextOrigin = 'platform'
    } else if (
      u.role === 'personal'
      || u.phoneHash
      || u.workspaceTeamProfile?.mode === 'personal'
      || orderUsers.has(u.id)
    ) {
      nextLayer = 'personal_user'
      nextOrigin = 'self_serve'
      nextRole = 'personal'
    } else {
      nextLayer = 'team_admin'
      nextOrigin = 'b2b_managed'
    }

    parentOriginById.set(u.id, nextOrigin)
    if (u.accountLayer !== nextLayer || u.billingOrigin !== nextOrigin || u.role !== nextRole) {
      updates.push({
        id: u.id,
        name: u.name,
        data: { accountLayer: nextLayer, billingOrigin: nextOrigin, role: nextRole },
      })
    }
  }

  // Pass 2: subaccounts (writer/asset/storyboard/reviewer) inherit parent billingOrigin
  for (const u of users) {
    if (!SUBACCOUNT_ROLES.has(u.role)) continue
    const nextLayer = 'team_member'
    const nextOrigin = parentOriginById.get(u.parentAccountId) || 'b2b_managed'
    if (u.accountLayer !== nextLayer || u.billingOrigin !== nextOrigin) {
      updates.push({
        id: u.id,
        name: u.name,
        data: { accountLayer: nextLayer, billingOrigin: nextOrigin },
      })
    }
  }

  console.log(JSON.stringify({
    dryRun,
    totalUsers: users.length,
    plannedUpdates: updates.length,
    sample: updates.slice(0, 10),
  }, null, 2))

  if (!dryRun) {
    for (const item of updates) {
      await prisma.user.update({ where: { id: item.id }, data: item.data })
    }
    console.log(`Applied ${updates.length} updates.`)
  }
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
