import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const sp = request.nextUrl.searchParams
  const statusFilter = sp.get('status')?.trim() || 'open'
  const severityFilter = sp.get('severity')?.trim() || 'all'

  const events = await prisma.distributionRiskEvent.findMany({
    where: {
      ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      ...(severityFilter !== 'all' ? { severity: severityFilter } : {}),
    },
    orderBy: [{ createdAt: 'desc' }],
    take: 100,
  })

  const dealerIds = Array.from(new Set(events.map((e) => e.dealerUserId).filter((id): id is string => Boolean(id))))
  const dealers = dealerIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: dealerIds } },
        select: { id: true, name: true, phoneMasked: true },
      })
    : []
  const dealerMap = new Map(dealers.map((d) => [d.id, d]))

  return NextResponse.json({
    success: true,
    events: events.map((ev) => ({
      ...ev,
      dealerName: ev.dealerUserId ? dealerMap.get(ev.dealerUserId)?.name || ev.dealerUserId : null,
      dealerPhoneMasked: ev.dealerUserId ? dealerMap.get(ev.dealerUserId)?.phoneMasked || null : null,
    })),
  })
})
