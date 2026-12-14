import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { decryptApiKey, encryptApiKey } from '@/lib/crypto-utils'
import {
  ensureDealerProfileAndPrimaryCode,
  getDealerCodeQuotas,
  isEnterpriseRecruitEligible,
} from '@/lib/distribution/codes'
import { getPartnerEnrollmentMode } from '@/lib/account/hierarchy'
import {
  DEALER_LEVEL_CONFIG,
  normalizeDealerLevel,
  roundCny4,
} from '@/lib/distribution/constants'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import { prisma } from '@/lib/prisma'

function maskRealName(name: string): string {
  const chars = Array.from(name.trim())
  if (chars.length <= 1) return '*'
  if (chars.length === 2) return `${chars[0]}*`
  return `${chars[0]}${'*'.repeat(chars.length - 2)}${chars[chars.length - 1]}`
}

function maskPayoutAccount(account: string): string {
  const clean = account.trim()
  if (clean.length <= 4) return '****'
  return `${clean.slice(0, 3)}****${clean.slice(-4)}`
}

function hashIdNumber(idNumber: string): string {
  const pepper = process.env.IDENTITY_HASH_PEPPER || process.env.NEXTAUTH_SECRET || 'lanmiao_id_pepper'
  return createHash('sha256').update(`lm_id:${idNumber.trim().toUpperCase()}:${pepper}`, 'utf8').digest('hex')
}

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const [user, latestApplication] = await Promise.all([
    prisma.user.findUnique({
      where: { id: ctx.dealerUserId },
      select: { id: true, name: true, phoneMasked: true, inviteCode: true, membershipTier: true },
    }),
    typeof (prisma as unknown as { partnerApplication?: { findFirst?: unknown } }).partnerApplication?.findFirst === 'function'
      ? prisma.partnerApplication.findFirst({
          where: { userId: ctx.dealerUserId },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            status: true,
            contactWechat: true,
            channelSummary: true,
            reviewNote: true,
            createdAt: true,
            reviewedAt: true,
          },
        })
      : Promise.resolve(null),
  ])
  const enrollmentMode = getPartnerEnrollmentMode()

  if (!ctx.profile) {
    return NextResponse.json({
      success: true,
      enrolled: false,
      enrollmentMode,
      latestApplication,
      userInviteCode: user?.inviteCode || null,
      profile: null,
      wallet: null,
      quotas: null,
      levelPolicy: DEALER_LEVEL_CONFIG.L1,
      nextLevelPolicy: DEALER_LEVEL_CONFIG.L2,
      isReadOnly: false,
    })
  }

  const level = normalizeDealerLevel(ctx.profile.level)
  const levelPolicy = DEALER_LEVEL_CONFIG[level]
  const nextLevelPolicy = level === 'L1' ? DEALER_LEVEL_CONFIG.L2 : level === 'L2' ? DEALER_LEVEL_CONFIG.L3 : null
  const quotas = await getDealerCodeQuotas(ctx.dealerUserId, ctx.profile)

  let payoutSummary: { channel: string; accountMasked: string; holderMasked: string } | null = null
  if (ctx.profile.payoutAccountEnc) {
    try {
      const decrypted = JSON.parse(decryptApiKey(ctx.profile.payoutAccountEnc)) as {
        channel?: string
        account?: string
        holder?: string
      }
      payoutSummary = {
        channel: decrypted.channel || 'alipay',
        accountMasked: maskPayoutAccount(decrypted.account || ''),
        holderMasked: maskRealName(decrypted.holder || ''),
      }
    } catch {
      payoutSummary = null
    }
  }

  return NextResponse.json({
    success: true,
    enrolled: true,
    enrollmentMode,
    latestApplication,
    userInviteCode: user?.inviteCode || null,
    isReadOnly: ctx.isReadOnly,
    profile: {
      userId: ctx.profile.userId,
      level: ctx.profile.level,
      status: ctx.profile.status,
      entityType: ctx.profile.entityType,
      companyName: ctx.profile.companyName,
      contractNo: ctx.profile.contractNo,
      contractSignedAt: ctx.profile.contractSignedAt,
      parentDealerUserId: ctx.profile.parentDealerUserId,
      realNameStatus: ctx.profile.realNameStatus,
      realNameMasked: ctx.profile.realNameMasked,
      freezeReason: ctx.profile.freezeReason,
      enterpriseRecruitEligible: isEnterpriseRecruitEligible(ctx.profile),
      payoutSummary,
      createdAt: ctx.profile.createdAt,
    },
    wallet: ctx.wallet
      ? {
          frozenCny: roundCny4(toMoneyNumber(ctx.wallet.frozenCny)),
          availableCny: roundCny4(toMoneyNumber(ctx.wallet.availableCny)),
          withdrawingCny: roundCny4(toMoneyNumber(ctx.wallet.withdrawingCny)),
          invoiceHoldCny: roundCny4(toMoneyNumber(ctx.wallet.invoiceHoldCny)),
          totalEarnedCny: roundCny4(toMoneyNumber(ctx.wallet.totalEarnedCny)),
          totalWithdrawnCny: roundCny4(toMoneyNumber(ctx.wallet.totalWithdrawnCny)),
          totalConvertedToCreditsCny: roundCny4(toMoneyNumber(ctx.wallet.totalConvertedToCreditsCny)),
          totalClawbackCny: roundCny4(toMoneyNumber(ctx.wallet.totalClawbackCny)),
        }
      : null,
    quotas,
    levelPolicy,
    nextLevelPolicy,
  })
})

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const ctx = await requireDealerPortalAuth(authResult)
  if (isErrorResponse(ctx)) return ctx

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const action = typeof body.action === 'string' ? body.action.trim() : 'enroll'

  if (action === 'enroll') {
    if (!ctx.profile && getPartnerEnrollmentMode() === 'invite_or_apply') {
      throw new ApiError('FORBIDDEN', {
        code: 'ENROLLMENT_INVITE_OR_APPLY_REQUIRED',
        message: '推广合作当前实行定向邀请或申请审核制，请使用 P 开头渠道邀请码加入，或前往合作申请页提交资料。',
      })
    }
    const enrolled = await ensureDealerProfileAndPrimaryCode(ctx.dealerUserId)
    return NextResponse.json({
      success: true,
      enrolled: true,
      profile: {
        userId: enrolled.profile.userId,
        level: enrolled.profile.level,
        status: enrolled.profile.status,
      },
      primaryCode: enrolled.primaryCode?.code || null,
    }, { status: ctx.profile ? 200 : 201 })
  }

  const profile = assertActiveDealerWriteAccess(ctx)

  if (action === 'update_payout') {
    const realName = typeof body.realName === 'string' ? body.realName.trim() : ''
    const idNumber = typeof body.idNumber === 'string' ? body.idNumber.trim().toUpperCase() : ''
    const payoutChannel = typeof body.payoutChannel === 'string' ? body.payoutChannel.trim() : 'alipay'
    const payoutAccount = typeof body.payoutAccount === 'string' ? body.payoutAccount.trim() : ''
    const accountHolder = typeof body.accountHolder === 'string' ? body.accountHolder.trim() : realName

    if (!realName || !/^\d{17}[\dX]$/.test(idNumber) || !payoutAccount) {
      throw new ApiError('INVALID_PARAMS', {
        message: '请填写真实姓名、有效的 18 位身份证号以及收款账号。',
      })
    }

    const payoutAccountEnc = encryptApiKey(JSON.stringify({
      channel: payoutChannel,
      account: payoutAccount,
      holder: accountHolder || realName,
    }))

    const updated = await prisma.dealerProfile.update({
      where: { userId: profile.userId },
      data: {
        realNameStatus: 'verified',
        realNameMasked: maskRealName(realName),
        idNumberHash: hashIdNumber(idNumber),
        payoutAccountEnc,
      },
    })

    return NextResponse.json({
      success: true,
      realNameStatus: updated.realNameStatus,
      realNameMasked: updated.realNameMasked,
    })
  }

  if (action === 'apply_enterprise') {
    const companyName = typeof body.companyName === 'string' ? body.companyName.trim().slice(0, 191) : ''
    if (!companyName) {
      throw new ApiError('INVALID_PARAMS', { message: '请输入企业 / MCN 机构名称。' })
    }
    const updated = await prisma.dealerProfile.update({
      where: { userId: profile.userId },
      data: { companyName },
    })
    return NextResponse.json({
      success: true,
      companyName: updated.companyName,
      message: '机构资料已保存，签约协议审核通过后将由平台管理员为您解锁二级招募权限。',
    })
  }

  throw new ApiError('INVALID_PARAMS', { message: '不支持的操作类型。' })
})
