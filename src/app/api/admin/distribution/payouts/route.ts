import { NextResponse } from 'next/server'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'

function deprecatedResponse() {
  return NextResponse.json(
    {
      success: false,
      code: 'DEPRECATED_ROUTE',
      message: '提现与专票审批接口已迁移至 /api/ops/distribution/payouts，请使用持 distribution_ops 授权的运营专员账号访问。',
      migrateTo: '/api/ops/distribution/payouts',
    },
    { status: 410 },
  )
}

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult
  return deprecatedResponse()
})

export const PATCH = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult
  return deprecatedResponse()
})
