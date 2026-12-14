import { NextRequest, NextResponse } from 'next/server'
import { getUserCostDetails } from '@/lib/billing'
import { isInternalBillingViewer } from '@/lib/billing/internal-viewer'
import { BILLING_CURRENCY } from '@/lib/billing/currency'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler } from '@/lib/api-errors'
import { findHiddenProjectIds } from '@/lib/collaboration/access'
import { resolveRecordScope, usageCostWhere } from '@/lib/billing/actor-scope'

/**
 * GET /api/user/costs/details
 * 获取用户费用明细（分页，严格按子账号权限与项目可见性隔离）
 */
export const GET = apiHandler(async (request: NextRequest) => {
    // 🔐 统一权限验证
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    const { session } = authResult

    const { searchParams } = new URL(request.url)
    const page = parseInt(searchParams.get('page') || '1')
    const pageSize = parseInt(searchParams.get('pageSize') || '20')

    const scope = await resolveRecordScope(session.user)
    const result = await getUserCostDetails(
        session.user.id,
        page,
        pageSize,
        usageCostWhere(scope),
        (projectIds) => findHiddenProjectIds(session, projectIds),
        { isInternalViewer: isInternalBillingViewer(session) },
    )

    return NextResponse.json({
        success: true,
        currency: BILLING_CURRENCY,
        ...result
    })
})
