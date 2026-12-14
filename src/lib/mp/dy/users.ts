import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { redis } from '@/lib/redis'
import { MpApiError } from '../errors'
import { isShareId } from '../ids'
import { mergeSaveState } from '../save-merge'
import type { DyAppRow } from './apps'
import { DY_USER_SELECT, type DyUserRow } from './auth'
import type { DySession } from './session'

const toJson = (value: unknown) => value as unknown as Prisma.InputJsonValue

// 与 library.ts 的 isP2002 同款；那个是私有的，§0.2 不允许改 library.ts。
function isP2002(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

export interface DyLoginAttr { source: string | null; shareId: string | null }

async function run(app: DyAppRow, s: DySession, attr: DyLoginAttr): Promise<{ user: DyUserRow; isNew: boolean; merged: boolean }> {
  const a = s.openid
    ? await prisma.dyUser.findUnique({ where: { appId_openid: { appId: app.appId, openid: s.openid } }, select: DY_USER_SELECT })
    : null
  const b = s.anonOpenid
    ? await prisma.dyUser.findUnique({ where: { appId_anonOpenid: { appId: app.appId, anonOpenid: s.anonOpenid } }, select: DY_USER_SELECT })
    : null
  if (a?.status === 'banned') throw new MpApiError('MP_USER_BANNED')
  if (a && a.status !== 'active') throw new MpApiError('MP_UNAUTHORIZED')
  // ADM-035: Only treat `b` as an anonymous account eligible for upgrade/merge/anon-login
  // when `b.openid === null` and `b.status === 'active'`. Never overwrite or merge an existing
  // logged-in user's row when an anonymous_openid is reused on a shared device.
  const anonCandidate = b && b.openid === null && b.status === 'active' ? b : null
  if (b && b.openid === null && b.status === 'banned') throw new MpApiError('MP_USER_BANNED')

  // 同一个玩家先匿名玩、后来登录了抖音：一个事务里把匿名行 B 合并进 A。
  if (a && anonCandidate && a.id !== anonCandidate.id) {
    await prisma.$transaction(async (tx) => {
      const saveB = await tx.dySave.findUnique({ where: { userId: anonCandidate.id } })
      if (saveB) {
        const saveA = await tx.dySave.findUnique({ where: { userId: a.id } })
        if (!saveA) {
          await tx.dySave.update({ where: { id: saveB.id }, data: { userId: a.id } })
        } else {
          const state = mergeSaveState(saveA, saveB)
          await tx.dySave.update({
            where: { id: saveA.id },
            data: { profile: toJson(state.profile), saves: toJson(state.saves), permanent: toJson(state.permanent), rev: saveA.rev + 1 },
          })
          await tx.dySave.delete({ where: { id: saveB.id } })
        }
      }
      await tx.dyUser.update({ where: { id: anonCandidate.id }, data: { status: 'merged', anonOpenid: null, tokenVersion: { increment: 1 } } })
      await tx.dyUser.update({ where: { id: a.id }, data: { anonOpenid: s.anonOpenid } })
    })
    await Promise.resolve(redis.del(`mp:dyu:${anonCandidate.id}`, `mp:dyu:${a.id}`)).catch(() => undefined)
    const user = await prisma.dyUser.findUnique({ where: { id: a.id }, select: DY_USER_SELECT })
    if (!user) throw new MpApiError('MP_UNAUTHORIZED')
    return { user, isNew: false, merged: true }
  }

  if (a) {
    const data: { anonOpenid?: string; unionid?: string } = {}
    if (!a.anonOpenid && s.anonOpenid && !b) data.anonOpenid = s.anonOpenid
    if (!a.unionid && s.unionid) data.unionid = s.unionid
    const user = Object.keys(data).length ? await prisma.dyUser.update({ where: { id: a.id }, data, select: DY_USER_SELECT }) : a
    if (Object.keys(data).length) await Promise.resolve(redis.del(`mp:dyu:${a.id}`)).catch(() => undefined)
    return { user, isNew: false, merged: false }
  }

  if (anonCandidate) {
    // 只有匿名行（openid === null）且这次带了 openid：直接升级。
    if (s.openid) {
      const data: { openid: string; unionid?: string } = { openid: s.openid }
      if (!anonCandidate.unionid && s.unionid) data.unionid = s.unionid
      const user = await prisma.dyUser.update({ where: { id: anonCandidate.id }, data, select: DY_USER_SELECT })
      await Promise.resolve(redis.del(`mp:dyu:${anonCandidate.id}`)).catch(() => undefined)
      return { user, isNew: false, merged: false }
    }
    return { user: anonCandidate, isNew: false, merged: false }
  }

  // ADM-035: Anonymous-only login must never mint a token for an existing logged-in or non-active account
  // that happens to share the device's anonOpenid.
  if (!s.openid && b) {
    throw new MpApiError('MP_UNAUTHORIZED')
  }

  // ADM-049: Scope share attribution strictly to the current Douyin appId.
  const rawShareId = attr.shareId && isShareId(attr.shareId) ? attr.shareId : null
  const validShare = rawShareId && typeof prisma.dyShare?.findFirst === 'function'
    ? await prisma.dyShare.findFirst({ where: { id: rawShareId, appId: app.appId }, select: { id: true } })
    : (rawShareId ? { id: rawShareId } : null)
  const shareId = validShare ? validShare.id : null
  const user = await prisma.dyUser.create({
    data: {
      appId: app.appId,
      openid: s.openid,
      anonOpenid: b ? null : s.anonOpenid,
      unionid: s.unionid,
      firstSource: attr.source,
      firstShareId: shareId,
    },
    select: DY_USER_SELECT,
  })
  // 归因尽力而为：分享计数失败不阻断登录。
  if (shareId) await prisma.dyShare.updateMany({ where: { id: shareId, appId: app.appId }, data: { newUsers: { increment: 1 } } }).catch(() => undefined)
  return { user, isNew: true, merged: false }
}

export async function loginDyUser(app: DyAppRow, s: DySession, attr: DyLoginAttr): Promise<{ user: DyUserRow; isNew: boolean; merged: boolean }> {
  try {
    return await run(app, s, attr)
  } catch (error) {
    // 撞上唯一约束（并发创建）时重新查询一次，第二遍自然走已有用户/合并分支。
    if (isP2002(error)) return run(app, s, attr)
    throw error
  }
}