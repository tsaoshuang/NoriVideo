import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { forbidden, isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { accountIdentity } from '@/lib/account/identity'
import { memberControls } from '@/lib/account/member-controls'
import { isSubaccountRole, normalizeAccountRole, SUBACCOUNT_ROLES } from '@/lib/account/permissions'
import { cnyToPoints } from '@/lib/billing/credit-policy'
import { normalizePointMode } from '@/lib/billing/point-mode'
import { toMoneyNumber } from '@/lib/billing/money'
import { prisma } from '@/lib/prisma'

export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const leaderId = authResult.session.user.actorId || authResult.session.user.id
  const leader = await prisma.user.findUnique({
    where: { id: leaderId },
    select: {
      id: true,
      name: true,
      status: true,
      role: true,
      roleLabel: true,
      projectLeader: true,
      permissions: true,
      workspaceOwnerId: true,
      parentAccountId: true,
      balance: { select: { balance: true, frozenAmount: true } },
    },
  })

  // Legacy subaccounts may only carry parentAccountId; member lookup below accepts both.
  const ownerId = leader?.workspaceOwnerId?.trim() || leader?.parentAccountId?.trim() || ''
  if (
    !leader
    || leader.status !== 'active'
    || !isSubaccountRole(normalizeAccountRole(leader.role))
    || !leader.projectLeader
    || memberControls(leader.permissions).viewer
    || !ownerId
  ) {
    return forbidden('只有启用的项目组长可以使用组长积分分发。')
  }

  const [members, sharedWorkRows, sharedProjectRows, outgoingRows] = await Promise.all([
    prisma.user.findMany({
      where: {
        id: { not: leader.id },
        status: 'active',
        role: { in: [...SUBACCOUNT_ROLES] },
        OR: [{ workspaceOwnerId: ownerId }, { workspaceOwnerId: null, parentAccountId: ownerId }],
      },
      orderBy: [{ name: 'asc' }],
      select: {
        id: true,
        name: true,
        role: true,
        roleLabel: true,
        projectLeader: true,
        pointMode: true,
        permissions: true,
        balance: { select: { balance: true } },
      },
    }),
    prisma.workMember.findMany({
      where: { userId: leader.id },
      select: { workId: true },
    }),
    prisma.projectMember.findMany({
      where: { userId: leader.id },
      select: { projectId: true },
    }),
    prisma.balanceTransaction.findMany({
      where: { userId: leader.id, type: 'allocate_out' },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        relatedId: true,
        amount: true,
        balanceAfter: true,
        description: true,
        createdAt: true,
      },
    }),
  ])

  const workIds = sharedWorkRows.map((row) => row.workId)
  const projectIds = sharedProjectRows.map((row) => row.projectId)
  const [peerWorkMembers, peerProjectMembers] = await Promise.all([
    workIds.length > 0
      ? prisma.workMember.findMany({ where: { workId: { in: workIds } }, select: { userId: true } })
      : Promise.resolve([]),
    projectIds.length > 0
      ? prisma.projectMember.findMany({ where: { projectId: { in: projectIds } }, select: { userId: true } })
      : Promise.resolve([]),
  ])
  const sharedUserIds = new Set<string>([
    ...peerWorkMembers.map((row) => row.userId),
    ...peerProjectMembers.map((row) => row.userId),
  ])

  const memberNameById = new Map(members.map((member) => [member.id, member.name]))
  const missingHistoryUserIds = Array.from(new Set(
    outgoingRows
      .map((row) => row.relatedId)
      .filter((id): id is string => Boolean(id) && !memberNameById.has(id!)),
  ))
  if (missingHistoryUserIds.length > 0) {
    const extraUsers = await prisma.user.findMany({
      where: { id: { in: missingHistoryUserIds } },
      select: { id: true, name: true },
    })
    for (const user of extraUsers) memberNameById.set(user.id, user.name)
  }

  const serializedMembers = members
    .map((member) => ({
      id: member.id,
      username: member.name,
      identity: accountIdentity(member),
      projectLeader: member.projectLeader,
      pointMode: normalizePointMode(member.pointMode),
      viewer: memberControls(member.permissions).viewer,
      balancePoints: member.balance ? cnyToPoints(toMoneyNumber(member.balance.balance)) : 0,
      inSharedProject: sharedUserIds.has(member.id),
    }))
    .sort((a, b) => Number(b.inSharedProject) - Number(a.inSharedProject) || a.username.localeCompare(b.username, 'zh-CN'))

  const history = outgoingRows.map((row) => {
    let note: string | null = null
    if (row.description) {
      try {
        const parsed = JSON.parse(row.description) as { note?: unknown }
        if (typeof parsed.note === 'string' && parsed.note.trim()) note = parsed.note.trim()
      } catch {
        note = null
      }
    }
    return {
      id: row.id,
      targetUserId: row.relatedId,
      targetUsername: row.relatedId ? (memberNameById.get(row.relatedId) || row.relatedId) : '未知成员',
      points: cnyToPoints(Math.abs(toMoneyNumber(row.amount))),
      balanceAfterPoints: cnyToPoints(toMoneyNumber(row.balanceAfter)),
      note,
      createdAt: row.createdAt.toISOString(),
    }
  })

  return NextResponse.json({
    leader: {
      id: leader.id,
      username: leader.name,
      identity: accountIdentity(leader),
      balancePoints: leader.balance ? cnyToPoints(toMoneyNumber(leader.balance.balance)) : 0,
      frozenPoints: leader.balance ? cnyToPoints(toMoneyNumber(leader.balance.frozenAmount)) : 0,
    },
    members: serializedMembers,
    history,
  })
})
