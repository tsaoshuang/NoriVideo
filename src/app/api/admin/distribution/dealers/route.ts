import { NextResponse } from 'next/server'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'

function deprecatedResponse() {
  return NextResponse.json(
    {
      success: false,
      code: 'DEPRECATED_ROUTE',
      message: '分销运营接口已迁移至 /api/ops/distribution/dealers，请使用持 distribution_ops 授权的运营专员账号在主站 /ops/distribution 访问。',
      migrateTo: '/api/ops/distribution/dealers',
    },
    { status: 410 },
  )
}

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult
  return deprecatedResponse()
})
