import type { DealerProfile, DealerWallet } from '@prisma/client'
import type { NextResponse } from 'next/server'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { isErrorResponse, requireUserAuth, type AuthSession } from '@/lib/api-auth'
import { ApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'

export interface DealerPortalAuthContext {
  session: AuthSession
  dealerUserId: string
  profile: DealerProfile | null
  wallet: DealerWallet | null
  isReadOnly: boolean
}

type RequireUserAuthResult = Awaited<ReturnType<typeof requireUserAuth>>

/**
 * Zero-IDOR portal authenticator (v3.1 strict layering):
 * - Strictly binds `dealerUserId` to the verified session's `actorId || id`
 * - Never reads caller-supplied `dealerId`
 * - Exclusively allows `accountLayer === 'personal_user'` (blocks platform_admin, pure B2B team_admin, and team_member)
 * - Preserves read-only audit access when `profile.status` is `frozen` or `banned`
 */
export async function requireDealerPortalAuth(
  preAuth?: Exclude<RequireUserAuthResult, NextResponse>,
): Promise<DealerPortalAuthContext | NextResponse> {
  const authResult = preAuth ?? (await requireUserAuth())
  if (isErrorResponse(authResult)) {
    return authResult
  }

  const dealerUserId = authResult.session.user.actorId || authResult.session.user.id
  if (!isPersonalUserAccount(authResult.session.user)) {
    throw new ApiError('FORBIDDEN', {
      message: '仅个人体验空间账号可访问推广中心，团队工作区与平台管理端不开放分销功能。',
    })
  }

  const profile = typeof prisma.dealerProfile?.findUnique === 'function'
    ? await prisma.dealerProfile.findUnique({ where: { userId: dealerUserId } })
    : null

  const wallet = profile && typeof prisma.dealerWallet?.findUnique === 'function'
    ? await prisma.dealerWallet.findUnique({ where: { dealerUserId } })
    : null

  const isReadOnly = profile ? profile.status !== 'active' : false

  return {
    session: authResult.session,
    dealerUserId,
    profile,
    wallet,
    isReadOnly,
  }
}

export function assertActiveDealerWriteAccess(ctx: DealerPortalAuthContext): DealerProfile {
  if (!ctx.profile) {
    throw new ApiError('CONFLICT', {
      code: 'DEALER_NOT_ENROLLED',
      message: '当前账号尚未开通分销合作资格，请通过合作机构渠道邀请码或合作申请开通。',
    })
  }
  if (ctx.profile.status === 'banned') {
    throw new ApiError('FORBIDDEN', {
      code: 'DEALER_BANNED',
      message: `合作分销资格已被封禁（${ctx.profile.freezeReason || '违反合规或风控规定'}），当前仅开放历史账单与学员记录只读查询。`,
    })
  }
  if (ctx.profile.status !== 'active') {
    throw new ApiError('FORBIDDEN', {
      code: 'DEALER_FROZEN',
      message: `合作分销资格已冻结（${ctx.profile.freezeReason || '风控审核中'}），当前仅开放历史账单与学员记录只读查询。`,
    })
  }
  return ctx.profile
}
