import { NextResponse } from 'next/server'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'

export const POST = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  // ADM-014: Refunds are disabled by business policy; return 410 Gone so no upstream refund can be triggered.
  return NextResponse.json(
    {
      success: false,
      code: 'REFUND_DISABLED',
      message: '当前业务政策不支持在线退款。',
      error: {
        code: 'REFUND_DISABLED',
        message: '当前业务政策不支持在线退款。',
        retryable: false,
      },
    },
    { status: 410 },
  )
})
