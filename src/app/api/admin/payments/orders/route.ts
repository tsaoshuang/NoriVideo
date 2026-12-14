import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { buildAdminPhoneSearchClauses, resolveAdminPhone } from '@/lib/auth/personal-signup'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const { searchParams } = request.nextUrl
  const status = searchParams.get('status')?.trim() || ''
  const provider = searchParams.get('provider')?.trim() || ''
  const q = searchParams.get('q')?.trim() || ''
  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(searchParams.get('pageSize') || '20', 10) || 20))

  const where: Prisma.PaymentOrderWhereInput = {
    ...(status && status !== 'all' ? { status } : {}),
    ...(provider && provider !== 'all' ? { provider } : {}),
    ...(q
      ? {
          OR: [
            { orderNo: { contains: q } },
            { providerTradeNo: { contains: q } },
            { user: { name: { contains: q } } },
            ...buildAdminPhoneSearchClauses(q).map((clause) => ({ user: clause })),
          ],
        }
      : {}),
  }

  const [total, orders, settledAgg] = await Promise.all([
    prisma.paymentOrder.count({ where }),
    prisma.paymentOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            phoneMasked: true,
            phoneEncrypted: true,
            membershipTier: true,
          },
        },
        refunds: {
          orderBy: { createdAt: 'desc' },
          select: {
            refundNo: true,
            amountFen: true,
            status: true,
            reason: true,
            completedAt: true,
          },
        },
      },
    }),
    prisma.paymentOrder.aggregate({
      where: { status: 'settled' },
      _sum: { payableFen: true },
      _count: { _all: true },
    }),
  ])

  return NextResponse.json({
    success: true,
    page,
    pageSize,
    total,
    summary: {
      settledCount: settledAgg._count._all,
      settledFen: settledAgg._sum.payableFen || 0,
    },
    orders: orders.map((order) => ({
      ...order,
      user: order.user
        ? {
            id: order.user.id,
            name: order.user.name,
            phoneMasked: resolveAdminPhone(order.user),
            membershipTier: order.user.membershipTier,
          }
        : null,
    })),
  })
})
