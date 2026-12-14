import { NextRequest, NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import {
  parseStudentAccessExpiryInputFromBody,
  setInvitedStudentAccessExpiry,
} from '@/lib/auth/personal-access-gate'
import { assertInviteIssuerSession } from '@/lib/invites/issuer-stats'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ studentUserId: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session, { requireActiveIssuer: true })
  if (isErrorResponse(principal)) return principal

  const { studentUserId } = await context.params
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const expiryInput = parseStudentAccessExpiryInputFromBody(body)

  const student = await setInvitedStudentAccessExpiry({
    issuerUserId: principal.userId,
    studentUserId,
    ...expiryInput,
  })

  return NextResponse.json({
    success: true,
    student,
  })
})
