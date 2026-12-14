import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { isEnterpriseRecruitEligible } from '@/lib/distribution/codes'
import {
  generateCustomerCode,
  maskCustomerNickname,
  roundCny4,
} from '@/lib/distribution/constants'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

function decodeCursor(raw: string | null): { date: Date; id: string } | null {
  if (!raw) return null
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8')
    const idx = decoded.lastIndexOf('|')
    if (idx <= 0) return null
    const date = new Date(decoded.slice(0, idx))
    const id = decoded.slice(idx + 1).trim()
    if (Number.isNaN(date.getTime()) || !id) return null
    return { date, id }
  } catch {
    return null
  }
}

function encodeCursor(date: Date, id: string): string {
  return Buffer.from(`${date.toISOString()}|${id}`, 'utf8').toString('base64url')
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({
      success: true,
      enrolled: false,
      items: [],
      nextCursor: null,
      enterpriseRecruitEligible: false,
      subDealers: [],
    })
  }

  const sp = request.nextUrl.searchParams
  const limitRaw = Number(sp.get('limit') || '20')
  const limit = Math.min(50, Math.max(5, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 20))
  const statusFilter = sp.get('status')?.trim() || ''
  const codeIdFilter = sp.get('codeId')?.trim() || ''
  const potentialOnly = sp.get('potentialStudio') === 'true'
  const cursor = decodeCursor(sp.get('cursor'))

  let codeFilterClause: Record<string, unknown> = {}
  if (codeIdFilter && codeIdFilter !== 'all') {
    const ownedCode = await prisma.referralCode.findFirst({
      where: { id: codeIdFilter, dealerUserId: ctx.dealerUserId },
      select: { id: true, code: true },
    })
    if (ownedCode) {
      codeFilterClause = {
        OR: [{ referralCodeId: ownedCode.id }, { codeUsedSnapshot: ownedCode.code }],
      }
    } else {
      codeFilterClause = { referralCodeId: codeIdFilter }
    }
  }

  const where = {
    dealerUserId: ctx.dealerUserId,
    track: 'DEALER_REF',
    ...(statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {}),
    ...(potentialOnly ? { potentialStudio: true } : {}),
    ...(Object.keys(codeFilterClause).length > 0 ? { AND: [codeFilterClause] } : {}),
    ...(cursor
      ? {
          OR: [
            { boundAt: { lt: cursor.date } },
            { boundAt: cursor.date, id: { lt: cursor.id } },
          ],
        }
      : {}),
  }

  const rows = await prisma.referralAttribution.findMany({
    where,
    orderBy: [{ boundAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  })

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]
  const referredUserIds = pageRows.map((r) => r.referredUserId)

  const users = referredUserIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: referredUserIds } },
        select: { id: true, name: true, membershipTier: true },
      })
    : []
  const userMap = new Map(users.map((u) => [u.id, u]))

  const nowMs = Date.now()
  const items = pageRows.map((r) => {
    const u = userMap.get(r.referredUserId)
    const lockDaysLeft = r.lockExpiresAt
      ? Math.max(0, Math.ceil((r.lockExpiresAt.getTime() - nowMs) / 86_400_000))
      : null
    return {
      id: r.id,
      customerCode: generateCustomerCode(ctx.profile!.customerSalt, r.referredUserId),
      nicknameMasked: maskCustomerNickname(u?.name),
      membershipTier: u?.membershipTier || 'free',
      codeUsedSnapshot: r.codeUsedSnapshot,
      sourceKind: r.sourceKind,
      status: r.status,
      boundAt: r.boundAt,
      lockedAt: r.lockedAt,
      lockExpiresAt: r.lockExpiresAt,
      lockDaysLeft,
      paidOrderCount: r.paidOrderCount,
      totalPaidFen: r.totalPaidFen,
      totalCommissionCny: roundCny4(toMoneyNumber(r.totalCommissionCny)),
      lastPaidAt: r.lastPaidAt,
      potentialStudio: r.potentialStudio,
    }
  })

  // Direct L1 sub-dealers strictly bounded to MAX_COMMISSION_DEPTH = 2 for contracted enterprises.
  const enterpriseEligible = isEnterpriseRecruitEligible(ctx.profile)
  let subDealers: Array<{
    subDealerCode: string
    level: string
    status: string
    joinedAt: Date
    directCustomers: number
    l2CommissionCny: number
  }> = []

  if (enterpriseEligible) {
    const childProfiles = await prisma.dealerProfile.findMany({
      where: { parentDealerUserId: ctx.dealerUserId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })

    if (childProfiles.length > 0) {
      const childIds = childProfiles.map((p) => p.userId)
      const [childCustomerCounts, l2Ledgers] = await Promise.all([
        prisma.referralAttribution.groupBy({
          by: ['dealerUserId'],
          where: {
            dealerUserId: { in: childIds },
            status: 'LOCKED',
            paidOrderCount: { gte: 1 },
          },
          _count: { id: true },
        }),
        prisma.commissionLedger.findMany({
          where: {
            dealerUserId: ctx.dealerUserId,
            tier: 2,
            status: { in: ['FROZEN', 'AVAILABLE'] },
          },
          select: { orderId: true, amountCny: true },
        }),
      ])

      const countMap = new Map(childCustomerCounts.map((c) => [c.dealerUserId || '', c._count.id]))
      const l2OrderIds = l2Ledgers.map((l) => l.orderId)
      const t1ForOrders = l2OrderIds.length > 0
        ? await prisma.commissionLedger.findMany({
            where: { orderId: { in: l2OrderIds }, tier: 1 },
            select: { orderId: true, dealerUserId: true },
          })
        : []
      const orderToChild = new Map(t1ForOrders.map((t) => [t.orderId, t.dealerUserId]))
      const l2ByChild = new Map<string, number>()
      for (const l of l2Ledgers) {
        const childId = orderToChild.get(l.orderId)
        if (!childId) continue
        l2ByChild.set(childId, roundCny4((l2ByChild.get(childId) || 0) + toMoneyNumber(l.amountCny)))
      }

      subDealers = childProfiles.map((cp) => ({
        subDealerCode: generateCustomerCode(ctx.profile!.customerSalt, cp.userId).replace('CUS-', 'SUB-'),
        level: cp.level,
        status: cp.status,
        joinedAt: cp.createdAt,
        directCustomers: countMap.get(cp.userId) ?? 0,
        l2CommissionCny: l2ByChild.get(cp.userId) ?? 0,
      }))
    }
  }

  return NextResponse.json({
    success: true,
    enrolled: true,
    isReadOnly: ctx.isReadOnly,
    enterpriseRecruitEligible: enterpriseEligible,
    items,
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.boundAt, lastRow.id) : null,
    subDealers,
  })
})
