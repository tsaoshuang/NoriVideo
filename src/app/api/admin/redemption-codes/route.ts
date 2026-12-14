import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import {
  createCreditRedemptionCodes,
  listCreditRedemptionCodes,
  updateCreditRedemptionCode,
} from '@/lib/billing/redemption-codes'

function parseOptionalNumericBodyField(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  if (typeof value !== 'number' && typeof value !== 'string') return Number.NaN
  return typeof value === 'number' ? value : Number(value.trim())
}

function parseOptionalExpiresAtField(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'string') return value
  throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const q = request.nextUrl.searchParams.get('q')
  const status = request.nextUrl.searchParams.get('status')
  const pageRaw = request.nextUrl.searchParams.get('page')
  const pageSizeRaw = request.nextUrl.searchParams.get('pageSize')
  const page = pageRaw ? Number(pageRaw) : 1
  const pageSize = pageSizeRaw ? Number(pageSizeRaw) : 20

  const result = await listCreditRedemptionCodes({
    q,
    status,
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 20,
  })

  return NextResponse.json(
    {
      success: true,
      ...result,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const points = parseOptionalNumericBodyField(body.points)
  if (points === undefined) {
    throw new ApiError('INVALID_PARAMS', { message: '积分额度需为 1 至 10,000,000 之间的整数。' })
  }

  const expiresAt = parseOptionalExpiresAtField(body.expiresAt)

  const codes = await createCreditRedemptionCodes({
    code: typeof body.code === 'string' ? body.code : null,
    label: typeof body.label === 'string' ? body.label : null,
    points,
    maxUses: parseOptionalNumericBodyField(body.maxUses),
    maxUsesPerUser: parseOptionalNumericBodyField(body.maxUsesPerUser),
    count: parseOptionalNumericBodyField(body.count),
    expiresAt: expiresAt ?? null,
    operatorId,
  })

  return NextResponse.json(
    {
      success: true,
      codes,
    },
    { status: 201 },
  )
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (!id) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少兑换码 ID。' })
  }

  let status: 'active' | 'disabled' | undefined
  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'disabled') {
      throw new ApiError('INVALID_PARAMS', { message: '兑换码状态仅支持 active 或 disabled。' })
    }
    status = body.status
  }

  const label = body.label !== undefined
    ? (typeof body.label === 'string' ? body.label : null)
    : undefined

  const maxUses = parseOptionalNumericBodyField(body.maxUses)
  const maxUsesPerUser = parseOptionalNumericBodyField(body.maxUsesPerUser)
  const expiresAt = parseOptionalExpiresAtField(body.expiresAt)

  const code = await updateCreditRedemptionCode({
    id,
    status,
    label,
    maxUses,
    maxUsesPerUser,
    expiresAt,
  })

  return NextResponse.json({
    success: true,
    code,
  })
})
