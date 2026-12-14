import { NextRequest, NextResponse } from 'next/server'
import { assertNotSelfOpsTarget, isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { ensureDealerProfileAndPrimaryCode } from '@/lib/distribution/codes'
import { banDealerAndVoidPending } from '@/lib/distribution/commission'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'

export const PATCH = apiHandler(async (
  request: NextRequest,
  context: { params: Promise<{ userId: string }> },
) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const { userId } = await context.params
  const selfBlock = assertNotSelfOpsTarget(authResult.operatorUserId, userId)
  if (selfBlock) return selfBlock

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const action = typeof body.action === 'string' ? body.action.trim() : ''

  if (action === 'sign_enterprise_contract') {
    const companyName = typeof body.companyName === 'string' ? body.companyName.trim().slice(0, 191) : ''
    const contractNo = typeof body.contractNo === 'string' ? body.contractNo.trim().slice(0, 64) : ''
    const targetLevel = body.level === 'L3' ? 'L3' : 'L2'
    if (!companyName || !contractNo) {
      throw new ApiError('INVALID_PARAMS', { message: '请填写签约公司全称和合同编号。' })
    }

    const userRecord = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, accountLayer: true, billingOrigin: true, status: true },
    })
    if (!userRecord || userRecord.status !== 'active' || !isPersonalUserAccount(userRecord)) {
      throw new ApiError('FORBIDDEN', { message: '仅活跃个人体验账号可签约成为一级合作机构。' })
    }

    await ensureDealerProfileAndPrimaryCode(userId)
    const profile = await prisma.dealerProfile.findUnique({ where: { userId } })
    if (!profile) {
      throw new ApiError('NOT_FOUND', { message: '推广官档案不存在。' })
    }
    if (profile.parentDealerUserId) {
      throw new ApiError('CONFLICT', {
        code: 'TIER_DEPTH_EXCEEDED',
        message: '该账号当前已绑定上级机构，违反法定二级上限，不可签约成为一级招募机构。',
      })
    }

    const updated = await prisma.dealerProfile.update({
      where: { userId },
      data: {
        entityType: 'enterprise',
        companyName,
        contractNo,
        contractSignedAt: new Date(),
        level: profile.level === 'L3' ? 'L3' : targetLevel,
      },
    })
    await writeOpsAuditLog({
      operatorUserId: authResult.operatorUserId,
      scope: 'distribution_ops',
      action: 'sign_enterprise_contract',
      targetUserId: userId,
      targetEntity: 'dealer_profile',
      targetId: updated.id,
      detail: { companyName, contractNo, level: updated.level },
    })
    return NextResponse.json({ success: true, profile: updated })
  }

  const profile = await prisma.dealerProfile.findUnique({ where: { userId } })
  if (!profile) {
    throw new ApiError('NOT_FOUND', { message: '推广官档案不存在。' })
  }

  if (action === 'set_level') {
    const level = body.level === 'L1' || body.level === 'L2' || body.level === 'L3' ? body.level : null
    if (!level) {
      throw new ApiError('INVALID_PARAMS', { message: '等级仅支持 L1 / L2 / L3。' })
    }
    const updated = await prisma.dealerProfile.update({
      where: { userId },
      data: { level },
    })
    await writeOpsAuditLog({
      operatorUserId: authResult.operatorUserId,
      scope: 'distribution_ops',
      action: 'set_level',
      targetUserId: userId,
      targetEntity: 'dealer_profile',
      targetId: updated.id,
      detail: { previousLevel: profile.level, nextLevel: level },
    })
    return NextResponse.json({ success: true, profile: updated })
  }

  if (action === 'freeze') {
    const freezeReason = typeof body.freezeReason === 'string' && body.freezeReason.trim()
      ? body.freezeReason.trim().slice(0, 500)
      : '运营巡检临时冻结待复核'
    const updated = await prisma.dealerProfile.update({
      where: { userId },
      data: { status: 'frozen', freezeReason },
    })
    await writeOpsAuditLog({
      operatorUserId: authResult.operatorUserId,
      scope: 'distribution_ops',
      action: 'freeze_dealer',
      targetUserId: userId,
      targetEntity: 'dealer_profile',
      targetId: updated.id,
      detail: { freezeReason },
    })
    return NextResponse.json({ success: true, profile: updated })
  }

  if (action === 'unfreeze') {
    if (profile.status === 'banned') {
      throw new ApiError('CONFLICT', { message: '已封禁作废账号不可直接解冻。' })
    }
    const updated = await prisma.dealerProfile.update({
      where: { userId },
      data: { status: 'active', freezeReason: null },
    })
    await writeOpsAuditLog({
      operatorUserId: authResult.operatorUserId,
      scope: 'distribution_ops',
      action: 'unfreeze_dealer',
      targetUserId: userId,
      targetEntity: 'dealer_profile',
      targetId: updated.id,
    })
    return NextResponse.json({ success: true, profile: updated })
  }

  if (action === 'ban') {
    const reason = typeof body.freezeReason === 'string' && body.freezeReason.trim()
      ? body.freezeReason.trim().slice(0, 500)
      : '严重违规 / 恶意作弊封禁并作废待结算佣金'
    const res = await banDealerAndVoidPending(userId, reason)
    await writeOpsAuditLog({
      operatorUserId: authResult.operatorUserId,
      scope: 'distribution_ops',
      action: 'ban_dealer',
      targetUserId: userId,
      targetEntity: 'dealer_profile',
      targetId: profile.id,
      detail: { reason, ...res },
    })
    return NextResponse.json({ success: true, ...res })
  }

  throw new ApiError('INVALID_PARAMS', { message: '不支持的分销运营操作。' })
})
