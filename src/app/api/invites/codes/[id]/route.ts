import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { updateIssuerFixedInviteCode } from '@/lib/auth/personal-access-gate'
import { assertInviteIssuerSession } from '@/lib/invites/issuer-stats'

function parseExpiryFields(body: Record<string, unknown>) {
  const out: {
    expiresAt?: string | null
    expiresInHours?: number | null
    expiresInDays?: number | null
  } = {}
  if (body.expiresInHours !== undefined) {
    if (body.expiresInHours === null || body.expiresInHours === '') {
      out.expiresInHours = null
    } else {
      const hours = Number(body.expiresInHours)
      if (!Number.isFinite(hours)) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期小时数格式不正确。' })
      }
      out.expiresInHours = hours
    }
  }
  if (body.expiresInDays !== undefined) {
    if (body.expiresInDays === null || body.expiresInDays === '') {
      out.expiresInDays = null
    } else {
      const days = Number(body.expiresInDays)
      if (!Number.isFinite(days)) {
        throw new ApiError('INVALID_PARAMS', { message: '有效期天数格式不正确。' })
      }
      out.expiresInDays = days
    }
  }
  if (body.expiresAt !== undefined) {
    if (body.expiresAt === null || body.expiresAt === '') {
      out.expiresAt = null
    } else if (typeof body.expiresAt === 'string') {
      out.expiresAt = body.expiresAt
    } else {
      throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
    }
  }
  return out
}

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const principal = await assertInviteIssuerSession(authResult.session, { requireActiveIssuer: true })
  if (isErrorResponse(principal)) return principal

  const { id } = await context.params
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (body.maxUses !== undefined || body.quota !== undefined || body.bonusPoints !== undefined) {
    throw new ApiError('FORBIDDEN', {
      code: 'ISSUER_SELF_ESCALATION_FORBIDDEN',
      message: '无权自行修改邀请码可用次数上限或赠分额度，请联系平台管理员调整。',
    })
  }
  const action = typeof body.action === 'string' ? body.action.trim() : ''

  // Zero-IDOR: strictly scope lookup to the authenticated issuer's own codes
  const existing = await prisma.platformAccessInviteCode.findFirst({
    where: {
      id,
      issuerUserId: principal.userId,
    },
  })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '邀请码不存在或无权操作。' })
  }

  const isFixedCode = Boolean(
    (existing as { fixedOwnerUserId?: string | null }).fixedOwnerUserId === principal.userId,
  )

  if (action === 'disable') {
    if (isFixedCode) {
      const fixedCode = await updateIssuerFixedInviteCode({
        issuerUserId: principal.userId,
        codeId: existing.id,
        status: 'disabled',
      })
      return NextResponse.json({
        success: true,
        fixedCode,
        code: fixedCode,
      })
    }

    if (existing.status === 'redeemed' || existing.redeemedByUserId) {
      throw new ApiError('CONFLICT', { message: '该邀请码已被注册账户核销绑定，不能作废。' })
    }
    // ADM-009: Atomic CAS active & unredeemed -> disabled so concurrent signup cannot be overwritten as disabled
    if (typeof prisma.platformAccessInviteCode.updateMany === 'function') {
      const cas = await prisma.platformAccessInviteCode.updateMany({
        where: {
          id: existing.id,
          status: 'active',
          redeemedByUserId: null,
        },
        data: { status: 'disabled' },
      })
      if (cas.count !== 1) {
        throw new ApiError('CONFLICT', { message: '该邀请码已被核销或已停用，无法作废。' })
      }
      return NextResponse.json({
        success: true,
        code: {
          id: existing.id,
          code: existing.code,
          label: existing.label,
          status: 'disabled',
        },
      })
    }
    const updated = await prisma.platformAccessInviteCode.update({
      where: { id: existing.id },
      data: { status: 'disabled' },
    })
    return NextResponse.json({
      success: true,
      code: {
        id: updated.id,
        code: updated.code,
        label: updated.label,
        status: updated.status,
      },
    })
  }

  if (action === 'enable') {
    if (!isFixedCode) {
      throw new ApiError('CONFLICT', { message: '仅固定专属邀请码支持恢复启用。' })
    }
    const fixedCode = await updateIssuerFixedInviteCode({
      issuerUserId: principal.userId,
      codeId: existing.id,
      status: 'active',
    })
    return NextResponse.json({
      success: true,
      fixedCode,
      code: fixedCode,
    })
  }

  if (action === 'set_expiry') {
    if (!isFixedCode) {
      throw new ApiError('CONFLICT', { message: '仅固定专属邀请码支持调整有效期。' })
    }
    const expiryFields = parseExpiryFields(body)
    if (
      expiryFields.expiresAt === undefined
      && expiryFields.expiresInHours === undefined
      && expiryFields.expiresInDays === undefined
    ) {
      throw new ApiError('INVALID_PARAMS', { message: '请提供有效期参数（expiresAt、expiresInHours 或 expiresInDays）。' })
    }
    const fixedCode = await updateIssuerFixedInviteCode({
      issuerUserId: principal.userId,
      codeId: existing.id,
      ...expiryFields,
    })
    return NextResponse.json({
      success: true,
      fixedCode,
      code: fixedCode,
    })
  }

  if (action === 'update_label') {
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 120) : null
    if (isFixedCode) {
      const fixedCode = await updateIssuerFixedInviteCode({
        issuerUserId: principal.userId,
        codeId: existing.id,
        label,
      })
      return NextResponse.json({
        success: true,
        fixedCode,
        code: fixedCode,
      })
    }
    const updated = await prisma.platformAccessInviteCode.update({
      where: { id: existing.id },
      data: { label },
    })
    return NextResponse.json({
      success: true,
      code: {
        id: updated.id,
        code: updated.code,
        label: updated.label,
        status: updated.status,
      },
    })
  }

  if (!action && isFixedCode) {
    const expiryFields = parseExpiryFields(body)
    const status =
      body.status === 'active' || body.status === 'disabled'
        ? body.status
        : body.status !== undefined
          ? (() => {
              throw new ApiError('INVALID_PARAMS', { message: '邀请码状态仅支持 active 或 disabled。' })
            })()
          : undefined
    const label = body.label !== undefined ? (typeof body.label === 'string' ? body.label : null) : undefined
    if (
      status !== undefined
      || label !== undefined
      || expiryFields.expiresAt !== undefined
      || expiryFields.expiresInHours !== undefined
      || expiryFields.expiresInDays !== undefined
    ) {
      const fixedCode = await updateIssuerFixedInviteCode({
        issuerUserId: principal.userId,
        codeId: existing.id,
        status,
        label,
        ...expiryFields,
      })
      return NextResponse.json({
        success: true,
        fixedCode,
        code: fixedCode,
      })
    }
  }

  throw new ApiError('INVALID_PARAMS', { message: '不支持的操作类型（仅支持 disable、enable、set_expiry 或 update_label）。' })
})
