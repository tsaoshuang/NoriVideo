import { Prisma } from '@prisma/client'
import { emptyProfile } from '@/lib/interactive/achievements'
import { emptySaves } from '@/lib/interactive/saves'
import { prisma } from '@/lib/prisma'
import { workBySlug } from './catalog'
import { MP_RATING_PRIOR_M } from './constants'
import { MpApiError } from './errors'
import { mergeSaveState, normalizeSaveState, type SaveState } from './save-merge'

export const MP_SAVE_LIMIT = { windowSeconds: 60, maxRequests: 30 }
export const MP_RATING_LIMIT = { windowSeconds: 60, maxRequests: 20 }
export const MP_REPORT_LIMIT = { windowSeconds: 86400, maxRequests: 10 }

const REPORT_REASONS = ['vulgar', 'violence', 'politics', 'copyright', 'minor', 'other'] as const

const toJson = (value: unknown) => value as unknown as Prisma.InputJsonValue

function isP2002(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

// 首次写入撞上并发创建（P2002）时重试一次，此时行已存在，走合并/更新分支。
async function withCreateRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (isP2002(error)) return run()
    throw error
  }
}

export interface SavePutBody {
  baseRev?: unknown
  releaseId?: unknown
  profile?: unknown
  saves?: unknown
  permanent?: unknown
  progress?: unknown
  endingsGot?: unknown
}

function readProgress(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

function countEndings(profile: SaveState['profile']): number {
  return Array.isArray(profile?.endings) ? profile.endings.length : 0
}

export async function getSave(slug: string, consumerId: string) {
  const work = await workBySlug(slug)
  const row = await prisma.consumerSave.findUnique({ where: { consumerId_mpWorkId: { consumerId, mpWorkId: work.id } } })
  if (!row) return { rev: 0, releaseId: null, profile: emptyProfile(), saves: emptySaves(), permanent: {} }
  return { rev: row.rev, releaseId: row.releaseId, profile: row.profile, saves: row.saves, permanent: row.permanent }
}

export async function putSave(slug: string, consumerId: string, body: SavePutBody): Promise<SaveState & { rev: number; merged: boolean }> {
  const baseRev = body.baseRev
  if (typeof baseRev !== 'number' || !Number.isInteger(baseRev) || baseRev < 0) throw new MpApiError('MP_VALIDATION', { message: '存档版本无效' })
  const releaseId = typeof body.releaseId === 'string' ? body.releaseId.trim() : ''
  if (!releaseId || releaseId.length > 191) throw new MpApiError('MP_VALIDATION', { message: '缺少版本信息' })
  const work = await workBySlug(slug)
  if (work.status !== 'live') throw new MpApiError('MP_NOT_PLAYABLE')
  if (releaseId !== work.liveReleaseId) {
    const ownedRelease = await prisma.storyRelease.findFirst({
      where: { id: releaseId, workId: work.workId },
      select: { id: true },
    })
    if (!ownedRelease) throw new MpApiError('MP_VALIDATION', { message: '版本不属于当前作品' })
  }
  const client = normalizeSaveState(body)
  const progress = readProgress(body.progress)
  const where = { consumerId_mpWorkId: { consumerId, mpWorkId: work.id } }

  const outcome = await withCreateRetry(() => prisma.$transaction(async (tx) => {
    const row = await tx.consumerSave.findUnique({ where })
    if (!row) {
      const endingsGot = countEndings(client.profile)
      await tx.consumerSave.create({
        data: { consumerId, mpWorkId: work.id, releaseId, profile: toJson(client.profile), saves: toJson(client.saves), permanent: toJson(client.permanent), rev: 1, progress, endingsGot },
      })
      await tx.mpWork.update({ where: { id: work.id }, data: { playerCount: { increment: 1 } } })
      return { rev: 1, state: client, merged: false }
    }
    const merged = baseRev !== row.rev
    const state = merged ? mergeSaveState(row, body) : client
    const rev = row.rev + 1
    const endingsGot = countEndings(state.profile)
    await tx.consumerSave.update({
      where: { id: row.id },
      data: { releaseId, profile: toJson(state.profile), saves: toJson(state.saves), permanent: toJson(state.permanent), rev, progress, endingsGot, lastPlayedAt: new Date() },
    })
    return { rev, state, merged }
  }))

  return { rev: outcome.rev, profile: outcome.state.profile, saves: outcome.state.saves, permanent: outcome.state.permanent, merged: outcome.merged }
}

export async function setFavorite(slug: string, consumerId: string, favorited: boolean): Promise<{ favorited: boolean }> {
  const work = await workBySlug(slug)
  const where = { consumerId_mpWorkId: { consumerId, mpWorkId: work.id } }
  const existing = await prisma.consumerFavorite.findUnique({ where, select: { id: true } })
  if (favorited && !existing) {
    try {
      await prisma.$transaction([
        prisma.consumerFavorite.create({ data: { consumerId, mpWorkId: work.id } }),
        prisma.mpWork.update({ where: { id: work.id }, data: { favoriteCount: { increment: 1 } } }),
      ])
    } catch (error) {
      if (!isP2002(error)) throw error
    }
  } else if (!favorited && existing) {
    await prisma.$transaction([
      prisma.consumerFavorite.delete({ where: { id: existing.id } }),
      prisma.mpWork.update({ where: { id: work.id }, data: { favoriteCount: { decrement: 1 } } }),
    ])
  }
  return { favorited }
}

export async function setReservation(slug: string, consumerId: string, reserved: boolean): Promise<{ reserved: boolean; reserveCount: number }> {
  const work = await workBySlug(slug)
  if (work.status !== 'scheduled') throw new MpApiError('MP_INVALID_STATE')
  const where = { consumerId_mpWorkId: { consumerId, mpWorkId: work.id } }
  const existing = await prisma.mpReservation.findUnique({ where, select: { id: true } })
  if (reserved && !existing) {
    try {
      await prisma.$transaction([
        prisma.mpReservation.create({ data: { consumerId, mpWorkId: work.id } }),
        prisma.mpWork.update({ where: { id: work.id }, data: { reserveCount: { increment: 1 } } }),
      ])
    } catch (error) {
      if (!isP2002(error)) throw error
    }
  } else if (!reserved && existing) {
    await prisma.$transaction([
      prisma.mpReservation.delete({ where: { id: existing.id } }),
      prisma.mpWork.update({ where: { id: work.id }, data: { reserveCount: { decrement: 1 } } }),
    ])
  }
  const fresh = await prisma.mpWork.findUnique({ where: { id: work.id }, select: { reserveCount: true } })
  return { reserved, reserveCount: fresh?.reserveCount ?? 0 }
}

export async function addSubscription(slug: string, consumerId: string, kind: unknown, accepted: unknown): Promise<{ credits: number }> {
  if (kind !== 'work_live' && kind !== 'chapter_update') throw new MpApiError('MP_VALIDATION', { message: '订阅类型无效' })
  const work = await workBySlug(slug)
  const validKind = kind
  const where = { consumerId_mpWorkId_kind: { consumerId, mpWorkId: work.id, kind: validKind } }
  const existing = await prisma.mpSubscription.findUnique({ where, select: { id: true, credits: true } })
  if (accepted !== true) return { credits: existing?.credits ?? 0 }
  if (existing) {
    const row = await prisma.mpSubscription.update({ where: { id: existing.id }, data: { credits: Math.min(20, existing.credits + 1) } })
    return { credits: row.credits }
  }
  const row = await withCreateRetry(() => prisma.mpSubscription.create({ data: { consumerId, mpWorkId: work.id, kind: validKind, credits: 1 } }))
  return { credits: row.credits }
}

export async function setRating(slug: string, consumerId: string, score: unknown): Promise<{ score: number }> {
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5) throw new MpApiError('MP_VALIDATION', { message: '评分需要 1–5 分' })
  const validScore = score
  const work = await workBySlug(slug)
  if (work.status !== 'live') throw new MpApiError('MP_INVALID_STATE', { message: '作品上线后才可评分' })
  const where = { consumerId_mpWorkId: { consumerId, mpWorkId: work.id } }

  await withCreateRetry(() => prisma.$transaction(async (tx) => {
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM mp_works WHERE id = ${work.id} FOR UPDATE`)
    }
    await tx.consumerRating.upsert({
      where,
      create: { consumerId, mpWorkId: work.id, score: validScore },
      update: { score: validScore },
    })
    const agg = await tx.consumerRating.aggregate({
      where: { mpWorkId: work.id },
      _count: { _all: true },
      _sum: { score: true },
    })
    const count = agg._count._all ?? 0
    const sum = agg._sum.score ?? 0
    const site = await tx.mpWork.aggregate({
      where: { id: { not: work.id } },
      _sum: { ratingCount: true, ratingSum: true },
    })
    const siteCount = (site._sum.ratingCount ?? 0) + count
    const siteSum = (site._sum.ratingSum ?? 0) + sum
    const priorMean = siteCount > 0 ? siteSum / siteCount : 4.0
    const mean = count > 0 ? sum / count : 0
    const m = MP_RATING_PRIOR_M
    const ratingScore = (count / (count + m)) * mean + (m / (count + m)) * priorMean
    await tx.mpWork.update({
      where: { id: work.id },
      data: { ratingCount: count, ratingSum: sum, ratingScore },
    })
  }))

  return { score: validScore }
}

export async function createReport(slug: string, consumerId: string, reason: unknown, detail: unknown): Promise<{ ok: true }> {
  if (typeof reason !== 'string' || !REPORT_REASONS.includes(reason as (typeof REPORT_REASONS)[number])) {
    throw new MpApiError('MP_VALIDATION', { message: '请选择举报原因' })
  }
  const text = typeof detail === 'string' ? detail.trim() : ''
  if ([...text].length > 200) throw new MpApiError('MP_VALIDATION', { message: '举报说明最多 200 字' })
  const work = await workBySlug(slug)
  await prisma.mpReport.create({ data: { consumerId, mpWorkId: work.id, reason, detail: text } })
  return { ok: true }
}
