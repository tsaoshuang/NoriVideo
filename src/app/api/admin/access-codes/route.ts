import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import {
  createPlatformAccessInviteCode,
  listPlatformAccessInviteCodes,
  parseStudentAccessExpiryInputFromBody,
  parseTrialDurationInputFromBody,
  setInvitedStudentAccessExpiry,
  updatePlatformAccessInviteCode,
} from '@/lib/auth/personal-access-gate'

type ListedAccessCode = Awaited<ReturnType<typeof listPlatformAccessInviteCodes>>[number]

function summarizeAccessCodes(items: ListedAccessCode[]) {
  let activeCodes = 0
  let redeemedCodes = 0
  let totalRedemptions = 0
  for (const item of items) {
    if (item.status === 'active') activeCodes += 1
    const isSingleUseRedeemed =
      item.status === 'redeemed'
      || (item.maxUses === 1 && !item.fixedOwnerUserId && Boolean(item.redeemedByUserId))
    if (isSingleUseRedeemed) {
      redeemedCodes += 1
    }
    totalRedemptions += item.redeemedCount ?? item.usedCount
  }
  return {
    totalCodes: items.length,
    activeCodes,
    redeemedCodes,
    totalRedemptions,
  }
}

export const GET = apiHandler(async () => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const codes = await listPlatformAccessInviteCodes()
  const platformCodes = codes.filter((item) => item.issuerType !== 'whitelisted_issuer')
  const whitelistedCodes = codes.filter((item) => item.issuerType === 'whitelisted_issuer')

  return NextResponse.json(
    {
      success: true,
      summary: summarizeAccessCodes(codes),
      platformSummary: summarizeAccessCodes(platformCodes),
      whitelistedSummary: summarizeAccessCodes(whitelistedCodes),
      platformCodes,
      whitelistedCodes,
      codes,
    },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
})

function parseOptionalNumericInput(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string' && value.trim() === '') return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const trialDurationPatch = parseTrialDurationInputFromBody(body)

  // ADM-009: Treat empty string "" as unset instead of Number("") === 0 (which meant unlimited uses)
  const created = await createPlatformAccessInviteCode({
    code: typeof body.code === 'string' ? body.code : null,
    label: typeof body.label === 'string' ? body.label : null,
    maxUses: parseOptionalNumericInput(body.maxUses, 50),
    bonusPoints: parseOptionalNumericInput(body.bonusPoints, 0),
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
    ...trialDurationPatch,
    operatorId,
  })

  return NextResponse.json(
    {
      success: true,
      code: created,
    },
    { status: 201 },
  )
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const studentUserId = typeof body.studentUserId === 'string' ? body.studentUserId.trim() : ''
  if (studentUserId) {
    const expiryInput = parseStudentAccessExpiryInputFromBody(body)
    const student = await setInvitedStudentAccessExpiry({
      isSuperAdmin: true,
      studentUserId,
      ...expiryInput,
    })
    return NextResponse.json({
      success: true,
      student,
    })
  }

  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (!id) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少准入邀请码 ID。' })
  }

  const trialDurationPatch = parseTrialDurationInputFromBody(body)
  const parsedPatchMaxUses = body.maxUses !== undefined && body.maxUses !== null && !(typeof body.maxUses === 'string' && body.maxUses.trim() === '')
    ? Number(body.maxUses)
    : undefined
  const parsedPatchBonusPoints = body.bonusPoints !== undefined && body.bonusPoints !== null && !(typeof body.bonusPoints === 'string' && body.bonusPoints.trim() === '')
    ? Number(body.bonusPoints)
    : undefined

  const updated = await updatePlatformAccessInviteCode({
    id,
    status: body.status === 'active' || body.status === 'disabled' ? body.status : undefined,
    maxUses: parsedPatchMaxUses !== undefined && Number.isFinite(parsedPatchMaxUses) ? parsedPatchMaxUses : undefined,
    bonusPoints: parsedPatchBonusPoints !== undefined && Number.isFinite(parsedPatchBonusPoints) ? parsedPatchBonusPoints : undefined,
    label: body.label !== undefined ? (typeof body.label === 'string' ? body.label : null) : undefined,
    expiresAt: body.expiresAt !== undefined ? (typeof body.expiresAt === 'string' ? body.expiresAt : null) : undefined,
    ...trialDurationPatch,
  })

  return NextResponse.json({
    success: true,
    code: updated,
  })
})
