import { NextRequest, NextResponse } from 'next/server'
import { assertNotSelfOpsTarget, isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { ensureDealerProfileAndPrimaryCode } from '@/lib/distribution/codes'
import { roundCny4 } from '@/lib/distribution/constants'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const sp = request.nextUrl.searchParams
  const page = Math.max(1, Number(sp.get('page') || '1') || 1)
  const pageSize = Math.min(50, Math.max(5, Number(sp.get('pageSize') || '20') || 20))
  const statusFilter = sp.get('status')?.trim() || ''
  const entityFilter = sp.get('entityType')?.trim() || ''
  const query = sp.get('q')?.trim() || ''

  let matchedUserIds: string[] | null = null
  if (query) {
    const matchedUsers = await prisma.user.findMany({
      where: {
        OR: [
          { name: { contains: query } },
          { phoneMasked: { contains: query } },
          { inviteCode: { contains: query.toUpperCase() } },
          { id: query },
        ],
      },
      select: { id: true },
      take: 100,
    })
    matchedUserIds = matchedUsers.map((u) => u.id)
  }

  const where = {
    ...(statusFilter && statusFilter !== 'all' ? { status: statusFilter } : {}),
    ...(entityFilter && entityFilter !== 'all' ? { entityType: entityFilter } : {}),
    ...(query
      ? {
          OR: [
            ...(matchedUserIds && matchedUserIds.length > 0 ? [{ userId: { in: matchedUserIds } }] : []),
            { companyName: { contains: query } },
            { contractNo: { contains: query } },
          ],
        }
      : {}),
  }

  const [total, profiles] = await Promise.all([
    prisma.dealerProfile.count({ where }),
    prisma.dealerProfile.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ])

  const userIds = profiles.map((p) => p.userId)
  const [users, wallets, customerCounts] = userIds.length > 0
    ? await Promise.all([
        prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, phoneMasked: true, membershipTier: true, inviteCode: true },
        }),
        prisma.dealerWallet.findMany({ where: { dealerUserId: { in: userIds } } }),
        prisma.referralAttribution.groupBy({
          by: ['dealerUserId'],
          where: { dealerUserId: { in: userIds }, track: 'DEALER_REF', status: 'LOCKED' },
          _count: { id: true },
          _sum: { totalPaidFen: true },
        }),
      ])
    : [[], [], []]

  const userMap = new Map(users.map((u) => [u.id, u]))
  const walletMap = new Map(wallets.map((w) => [w.dealerUserId, w]))
  const custMap = new Map(customerCounts.map((c) => [c.dealerUserId || '', c]))

  return NextResponse.json({
    success: true,
    total,
    page,
    pageSize,
    dealers: profiles.map((p) => {
      const u = userMap.get(p.userId)
      const w = walletMap.get(p.userId)
      const c = custMap.get(p.userId)
      return {
        userId: p.userId,
        userName: u?.name || '未知用户',
        phoneMasked: u?.phoneMasked || null,
        inviteCode: u?.inviteCode || null,
        membershipTier: u?.membershipTier || 'free',
        level: p.level,
        status: p.status,
        entityType: p.entityType,
        companyName: p.companyName,
        contractNo: p.contractNo,
        contractSignedAt: p.contractSignedAt,
        parentDealerUserId: p.parentDealerUserId,
        realNameStatus: p.realNameStatus,
        realNameMasked: p.realNameMasked,
        freezeReason: p.freezeReason,
        directLockedCustomers: c?._count.id ?? 0,
        directGmvFen: c?._sum.totalPaidFen ?? 0,
        wallet: w
          ? {
              frozenCny: roundCny4(toMoneyNumber(w.frozenCny)),
              availableCny: roundCny4(toMoneyNumber(w.availableCny)),
              totalEarnedCny: roundCny4(toMoneyNumber(w.totalEarnedCny)),
              totalClawbackCny: roundCny4(toMoneyNumber(w.totalClawbackCny)),
            }
          : { frozenCny: 0, availableCny: 0, totalEarnedCny: 0, totalClawbackCny: 0 },
        createdAt: p.createdAt,
      }
    }),
  })
})

/**
 * Direct partner enrollment by operations specialist (in-place upgrade of the user's M share code).
 */
export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : ''
  const userIdInput = typeof body.userId === 'string' ? body.userId.trim() : ''
  if (!identifier && !userIdInput) {
    throw new ApiError('INVALID_PARAMS', { message: '请输入用户 ID、用户名或默认分享码。' })
  }

  const target = userIdInput
    ? await prisma.user.findUnique({
        where: { id: userIdInput },
        select: { id: true, name: true, role: true, accountLayer: true, billingOrigin: true, status: true },
      })
    : await prisma.user.findFirst({
        where: {
          status: 'active',
          OR: [
            { id: identifier },
            { name: identifier },
            { inviteCode: identifier.toUpperCase() },
            { phoneMasked: identifier },
          ],
        },
        select: { id: true, name: true, role: true, accountLayer: true, billingOrigin: true, status: true },
      })

  if (!target || target.status !== 'active') {
    throw new ApiError('NOT_FOUND', { message: '未找到对应的活跃用户账号。' })
  }
  const selfBlock = assertNotSelfOpsTarget(authResult.operatorUserId, target.id)
  if (selfBlock) return selfBlock

  if (!isPersonalUserAccount(target)) {
    throw new ApiError('FORBIDDEN', {
      message: '仅个人用户体验空间账号可开通分销推广资格，B2B 团队账号及子账号不可开通。',
    })
  }

  const enrolled = await ensureDealerProfileAndPrimaryCode(target.id)
  await writeOpsAuditLog({
    operatorUserId: authResult.operatorUserId,
    scope: 'distribution_ops',
    action: 'direct_enroll_dealer',
    targetUserId: target.id,
    targetEntity: 'dealer_profile',
    targetId: enrolled.profile.id,
    detail: { primaryCode: enrolled.primaryCode?.code || null },
  })

  return NextResponse.json({
    success: true,
    dealer: {
      userId: target.id,
      userName: target.name,
      level: enrolled.profile.level,
      status: enrolled.profile.status,
      primaryCode: enrolled.primaryCode?.code || null,
    },
  }, { status: 201 })
})
