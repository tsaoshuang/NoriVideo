import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  ensureFixedInviteCodeForIssuer,
  parseTrialDurationInputFromBody,
  updateIssuerFixedInviteCode,
} from '@/lib/auth/personal-access-gate'
import {
  assertInviteIssuerSession,
  listIssuerInviteCodes,
  resolveStatsRange,
} from '@/lib/invites/issuer-stats'

function assertNoIssuerSelfEscalation(body: Record<string, unknown>) {
  if (body.maxUses !== undefined || body.quota !== undefined || body.bonusPoints !== undefined) {
    throw new ApiError('FORBIDDEN', {
      code: 'ISSUER_SELF_ESCALATION_FORBIDDEN',
      message: '无权自行修改邀请码可用次数上限或赠分额度，请联系平台管理员调整。',
    })
  }
}

function parseIssuerFixedCodePatch(body: Record<string, unknown>) {
  const patch: {
    expiresAt?: string | null
    expiresInHours?: number | null
    expiresInDays?: number | null
    trialDurationHours?: number | null
    trialDurationDays?: number | null
    status?: 'active' | 'disabled'
    label?: string | null
  } = {
    ...parseTrialDurationInputFromBody(body),
  }

  if (body.expiresInHours !== undefined) {
    if (body.expiresInHours === null || body.expiresInHours === '') {
      patch.expiresInHours = null
    } else {
      const hours = Number(body.expiresInHours)
      if (!Number.isFinite(hours)) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期小时数格式不正确。' })
      }
      patch.expiresInHours = hours
    }
  }

  if (body.expiresInDays !== undefined) {
    if (body.expiresInDays === null || body.expiresInDays === '') {
      patch.expiresInDays = null
    } else {
      const days = Number(body.expiresInDays)
      if (!Number.isFinite(days)) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期天数格式不正确。' })
      }
      patch.expiresInDays = days
    }
  }

  if (body.expiresAt !== undefined) {
    if (body.expiresAt === null || body.expiresAt === '') {
      patch.expiresAt = null
    } else if (typeof body.expiresAt === 'string') {
      patch.expiresAt = body.expiresAt
    } else {
      throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
    }
  }

  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'disabled') {
      throw new ApiError('INVALID_PARAMS', { message: '邀请码状态仅支持 active 或 disabled。' })
    }
    patch.status = body.status
  }

  if (body.label !== undefined) {
    patch.label = typeof body.label === 'string' ? body.label : null
  }

  return patch
}

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session)
  if (isErrorResponse(principal)) return principal

  const sp = request.nextUrl.searchParams
  const range = resolveStatsRange(sp.get('range'), sp.get('from'), sp.get('to'))
  const page = Number.parseInt(sp.get('page') || '1', 10)
  const pageSize = Number.parseInt(sp.get('pageSize') || '20', 10)

  const list = await listIssuerInviteCodes({
    issuerUserId: principal.userId,
    status: sp.get('status'),
    accessStatus: sp.get('accessStatus'),
    roleFilter: sp.get('roleFilter'),
    q: sp.get('q'),
    range,
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 20,
  })

  return NextResponse.json(
    {
      success: true,
      canIssue: principal.canIssue,
      ...list,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session, { requireActiveIssuer: true })
  if (isErrorResponse(principal)) return principal

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  assertNoIssuerSelfEscalation(body)

  const patch = parseIssuerFixedCodePatch(body)
  let fixedCode = await ensureFixedInviteCodeForIssuer({ issuerUserId: principal.userId })

  const hasPatchFields =
    patch.expiresAt !== undefined
    || patch.expiresInHours !== undefined
    || patch.expiresInDays !== undefined
    || patch.trialDurationHours !== undefined
    || patch.trialDurationDays !== undefined
    || patch.status !== undefined
    || (patch.label !== undefined && patch.label !== null && patch.label.trim().length > 0)

  if (hasPatchFields) {
    fixedCode = await updateIssuerFixedInviteCode({
      issuerUserId: principal.userId,
      ...patch,
    })
  }

  return NextResponse.json(
    {
      success: true,
      fixedCode,
      codes: [fixedCode],
    },
    { status: 201 },
  )
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session, { requireActiveIssuer: true })
  if (isErrorResponse(principal)) return principal

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  assertNoIssuerSelfEscalation(body)

  const patch = parseIssuerFixedCodePatch(body)
  const fixedCode = await updateIssuerFixedInviteCode({
    issuerUserId: principal.userId,
    ...patch,
  })

  return NextResponse.json({
    success: true,
    fixedCode,
  })
})
