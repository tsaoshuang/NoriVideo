import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { EXPORT_URL_TTL_SECONDS } from '@/lib/distribution/export-csv'
import { requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'
import { getObjectBuffer, getSignedObjectUrl } from '@/lib/storage'

export const GET = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ jobNo: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const { jobNo } = await context.params

  // Zero-IDOR enforcement: always scope by verified `ctx.dealerUserId`.
  const job = await prisma.partnerExportJob.findFirst({
    where: {
      jobNo,
      dealerUserId: ctx.dealerUserId,
    },
  })
  if (!job) {
    throw new ApiError('NOT_FOUND', { message: '导出任务不存在或无权访问。' })
  }
  if (job.status !== 'ready' || !job.storageKey) {
    throw new ApiError('CONFLICT', { message: `当前导出任务状态为 ${job.status}，暂不可下载。` })
  }
  if (job.expiresAt && job.expiresAt.getTime() <= Date.now()) {
    throw new ApiError('CONFLICT', { message: '导出文件已超过 24 小时有效期，请重新生成导出任务。' })
  }

  const mode = request.nextUrl.searchParams.get('mode')
  if (mode === 'signed') {
    const filename = `${job.jobNo}_${job.exportType}.csv`
    const signedUrl = await getSignedObjectUrl(job.storageKey, EXPORT_URL_TTL_SECONDS, {
      responseContentType: 'text/csv; charset=utf-8',
      responseContentDisposition: `attachment; filename="${filename}"`,
      responseCacheControl: 'private, no-store',
    })
    return NextResponse.json({
      success: true,
      signedUrl,
      expiresInSec: EXPORT_URL_TTL_SECONDS,
    })
  }

  const buffer = await getObjectBuffer(job.storageKey)
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${job.jobNo}_${job.exportType}.csv"`,
      'Cache-Control': 'private, no-store, max-age=0',
    },
  })
})
