import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { prisma } from '@/lib/prisma'

/**
 * Personal / student user lookup for `distribution_ops` specialists.
 * Moved out of `:8080` so Platform Admin remains strictly pure infra + B2B.
 */
export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const sp = request.nextUrl.searchParams
  const page = Math.max(1, Number(sp.get('page') || '1') || 1)
  const pageSize = Math.min(50, Math.max(5, Number(sp.get('pageSize') || '20') || 20))
  const q = sp.get('q')?.trim() || ''
  const tier = sp.get('tier')?.trim() || 'all'

  const where = {
    accountLayer: 'personal_user',
    status: { not: 'deleted' },
    ...(tier !== 'all' ? { membershipTier: tier } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q } },
            { phoneMasked: { contains: q } },
            { inviteCode: { contains: q.toUpperCase() } },
            { id: q },
          ],
        }
      : {}),
  }

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        name: true,
        status: true,
        phoneMasked: true,
        inviteCode: true,
        membershipTier: true,
        createdAt: true,
        lastLoginAt: true,
        balance: { select: { balance: true, totalSpent: true } },
        workspaceTeamProfile: { select: { mode: true, seatLimit: true } },
      },
    }),
  ])

  const userIds = users.map((u) => u.id)
  const [attributions, dealerProfiles] = userIds.length > 0
    ? await Promise.all([
        prisma.referralAttribution.findMany({
          where: { referredUserId: { in: userIds } },
          select: { referredUserId: true, track: true, status: true, codeUsedSnapshot: true, totalPaidFen: true },
        }),
        prisma.dealerProfile.findMany({
          where: { userId: { in: userIds } },
          select: { userId: true, level: true, status: true, entityType: true },
        }),
      ])
    : [[], []]
  const attrMap = new Map(attributions.map((a) => [a.referredUserId, a]))
  const dealerMap = new Map(dealerProfiles.map((d) => [d.userId, d]))

  return NextResponse.json({
    success: true,
    total,
    page,
    pageSize,
    users: users.map((u) => {
      const attr = attrMap.get(u.id)
      const dealer = dealerMap.get(u.id)
      return {
        id: u.id,
        name: u.name,
        status: u.status,
        phoneMasked: u.phoneMasked,
        inviteCode: u.inviteCode,
        membershipTier: u.membershipTier,
        workspaceMode: u.workspaceTeamProfile?.mode || 'personal',
        balancePoints: u.balance ? Math.round(cnyToPoints(Number(u.balance.balance))) : 0,
        totalSpentPoints: u.balance ? Math.round(cnyToPoints(Number(u.balance.totalSpent))) : 0,
        dealer: dealer ? { level: dealer.level, status: dealer.status, entityType: dealer.entityType } : null,
        attribution: attr
          ? {
              track: attr.track,
              status: attr.status,
              codeSnapshot: attr.codeUsedSnapshot,
              totalPaidFen: attr.totalPaidFen,
            }
          : null,
        createdAt: u.createdAt.toISOString(),
        lastLoginAt: u.lastLoginAt?.toISOString() || null,
      }
    }),
  })
})
