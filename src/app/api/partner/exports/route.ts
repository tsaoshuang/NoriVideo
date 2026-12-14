import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { createPartnerExportJob, type PartnerExportType } from '@/lib/distribution/export-csv'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({ success: true, enrolled: false, jobs: [] })
  }

  const jobs = await prisma.partnerExportJob.findMany({
    where: { dealerUserId: ctx.dealerUserId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      jobNo: true,
      exportType: true,
      dateRangeJson: true,
      status: true,
      rowCount: true,
      expiresAt: true,
      errorMessage: true,
      createdAt: true,
    },
  })

  return NextResponse.json({ success: true, enrolled: true, jobs })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  if (!ctx.profile) {
    return NextResponse.json({ success: false, message: '请先开通推广官身份后再导出账单。' }, { status: 403 })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const exportType: PartnerExportType =
    body.exportType === 'crm' || body.exportType === 'payouts' ? body.exportType : 'ledger'

  const job = await createPartnerExportJob(ctx.dealerUserId, {
    exportType,
    fromDate: typeof body.fromDate === 'string' ? body.fromDate : null,
    toDate: typeof body.toDate === 'string' ? body.toDate : null,
  })

  return NextResponse.json({
    success: true,
    job: {
      id: job?.id,
      jobNo: job?.jobNo,
      exportType: job?.exportType,
      status: job?.status,
      rowCount: job?.rowCount,
      expiresAt: job?.expiresAt,
      createdAt: job?.createdAt,
    },
  }, { status: 201 })
})
