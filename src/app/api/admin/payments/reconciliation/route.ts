import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { runDailyPaymentReconciliation } from '@/lib/payments/reconciliation'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const reports = await prisma.paymentReconciliationReport.findMany({
    orderBy: [{ reportDate: 'desc' }, { provider: 'asc' }],
    take: 30,
  })

  return NextResponse.json({ success: true, reports })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const reportDate = typeof body.reportDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.reportDate.trim())
    ? body.reportDate.trim()
    : undefined

  const result = await runDailyPaymentReconciliation(reportDate)
  return NextResponse.json({ success: true, ...result })
})
