import { NextRequest, NextResponse } from 'next/server'
import { assertNotSelfOpsTarget, isErrorResponse, requireOpsAuth } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isPersonalUserAccount } from '@/lib/account/hierarchy'
import { ensureDealerProfileAndPrimaryCode } from '@/lib/distribution/codes'
import { writeOpsAuditLog } from '@/lib/ops/audit'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const statusFilter = request.nextUrl.searchParams.get('status')?.trim() || 'pending'
  const applications = await prisma.partnerApplication.findMany({
    where: statusFilter !== 'all' ? { status: statusFilter } : {},
    orderBy: [{ createdAt: 'desc' }],
    take: 100,
  })

  const userIds = Array.from(new Set(applications.map((a) => a.userId)))
  const users = userIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: {
          id: true,
          name: true,
          phoneMasked: true,
          inviteCode: true,
          membershipTier: true,
        },
      })
    : []
  const userMap = new Map(users.map((u) => [u.id, u]))

  return NextResponse.json({
    success: true,
    applications: applications.map((app) => {
      const user = userMap.get(app.userId)
      return {
        id: app.id,
        userId: app.userId,
        userName: user?.name || app.userId,
        phoneMasked: user?.phoneMasked || null,
        inviteCode: user?.inviteCode || null,
        membershipTier: user?.membershipTier || 'free',
        contactWechat: app.contactWechat,
        channelSummary: app.channelSummary,
        status: app.status,
        reviewedById: app.reviewedById,
        reviewedAt: app.reviewedAt,
        reviewNote: app.reviewNote,
        createdAt: app.createdAt,
      }
    }),
  })
})

export const PATCH = apiHandler(async (request: NextRequest) => {
  const authResult = await requireOpsAuth('distribution_ops')
  if (isErrorResponse(authResult)) return authResult

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const applicationId = typeof body.applicationId === 'string' ? body.applicationId.trim() : ''
  const decision = body.decision === 'approve' || body.decision === 'reject' ? body.decision : null
  const reviewNote = typeof body.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 500) : null

  if (!applicationId || !decision) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少 applicationId 或有效的审核动作（approve / reject）。' })
  }

  const application = await prisma.partnerApplication.findUnique({
    where: { id: applicationId },
  })
  if (!application) {
    throw new ApiError('NOT_FOUND', { message: '合作申请记录不存在。' })
  }
  if (application.status !== 'pending') {
    throw new ApiError('CONFLICT', { message: '该合作申请已审核，请勿重复操作。' })
  }

  const selfBlock = assertNotSelfOpsTarget(authResult.operatorUserId, application.userId)
  if (selfBlock) return selfBlock

  let primaryCode: string | null = null
  if (decision === 'approve') {
    const applicant = await prisma.user.findUnique({
      where: { id: application.userId },
      select: { id: true, role: true, accountLayer: true, billingOrigin: true, status: true },
    })
    if (!applicant || !isPersonalUserAccount(applicant) || applicant.status !== 'active') {
      throw new ApiError('FORBIDDEN', { message: '目标账号不满足个人体验空间分销资格。' })
    }
    const enrolled = await ensureDealerProfileAndPrimaryCode(application.userId)
    primaryCode = enrolled.primaryCode?.code || null
  }

  const updated = await prisma.partnerApplication.update({
    where: { id: application.id },
    data: {
      status: decision === 'approve' ? 'approved' : 'rejected',
      reviewedById: authResult.operatorUserId,
      reviewedAt: new Date(),
      reviewNote,
    },
  })

  await writeOpsAuditLog({
    operatorUserId: authResult.operatorUserId,
    scope: 'distribution_ops',
    action: decision === 'approve' ? 'approve_partner_application' : 'reject_partner_application',
    targetUserId: application.userId,
    targetEntity: 'partner_application',
    targetId: application.id,
    detail: { decision, reviewNote, primaryCode },
  })

  return NextResponse.json({
    success: true,
    application: updated,
    primaryCode,
  })
})
