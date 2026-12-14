import { randomInt, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/api-errors'
import { resolveAdminPhone } from '@/lib/auth/personal-signup'
import { grantCreditBucketInTx, lockUsersForBillingInTx } from '@/lib/billing/credit-buckets'
import { cnyToPoints, pointsToCny } from '@/lib/billing/credit-policy'

const UNAMBIGUOUS_BASE32 = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const MIN_CODE_LENGTH = 4
const MAX_CODE_LENGTH = 32
const MAX_POINTS_PER_CODE = 10_000_000
const MAX_BATCH_CREATE_COUNT = 100
const MAX_TOTAL_USES = 1_000_000
const MAX_USES_PER_USER = 1_000
const RECENT_REDEMPTIONS_PER_CODE = 5

export interface CreditRedemptionRecentItem {
  id: string
  userId: string
  userName: string | null
  userPhoneMasked: string | null
  pointsGranted: number
  redeemedAt: string
}

export interface CreditRedemptionCodeView {
  id: string
  code: string
  label: string | null
  points: number
  maxUses: number
  usedCount: number
  maxUsesPerUser: number
  status: string
  expiresAt: string | null
  isExpired: boolean
  createdByUserId: string
  createdByName: string | null
  createdByPhoneMasked: string | null
  createdAt: string
  updatedAt: string
  recentRedemptions: CreditRedemptionRecentItem[]
}

export interface RedeemCreditCodeResult {
  code: string
  pointsGranted: number
  balanceAfterCny: number
  balanceAfterPoints: number
  redeemedAt: string
}

interface UserBasicRecord {
  id: string
  name: string | null
  phoneMasked: string | null
  phoneEncrypted: string | null
}

interface RedemptionCodeRowLike {
  id: string
  code: string
  label: string | null
  points: number
  maxUses: number
  usedCount: number
  maxUsesPerUser: number
  status: string
  expiresAt: Date | null
  createdByUserId: string
  createdAt: Date
  updatedAt: Date
}

export function normalizeRedemptionCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, MAX_CODE_LENGTH)
}

export function generateRedemptionCode(prefix = 'RC'): string {
  const cleanPrefix = normalizeRedemptionCode(prefix).slice(0, 8) || 'RC'
  let suffix = ''
  for (let i = 0; i < 8; i += 1) {
    suffix += UNAMBIGUOUS_BASE32[randomInt(0, UNAMBIGUOUS_BASE32.length)]
  }
  return `${cleanPrefix}${suffix}`.slice(0, MAX_CODE_LENGTH)
}

function parseOptionalExpiresAt(
  raw: string | null | undefined,
  options?: { requireFuture?: boolean },
): Date | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError('INVALID_PARAMS', { message: '有效期时间格式不正确。' })
  }
  if (options?.requireFuture && parsed.getTime() <= Date.now()) {
    throw new ApiError('INVALID_PARAMS', { message: '有效期时间必须晚于当前时间。' })
  }
  return parsed
}

function parseIntegerInRange(
  value: unknown,
  defaultValue: number | null,
  min: number,
  max: number,
  errorMessage: string,
): number {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (defaultValue !== null) return defaultValue
    throw new ApiError('INVALID_PARAMS', { message: errorMessage })
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: errorMessage })
  }
  const parsed = typeof value === 'number' ? value : Number(value.trim())
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ApiError('INVALID_PARAMS', { message: errorMessage })
  }
  return parsed
}

function formatRedemptionCode(
  row: RedemptionCodeRowLike,
  options?: {
    now?: Date
    creator?: UserBasicRecord | null
    recentRedemptions?: CreditRedemptionRecentItem[]
  },
): CreditRedemptionCodeView {
  const now = options?.now ?? new Date()
  return {
    id: row.id,
    code: row.code,
    label: row.label ?? null,
    points: row.points,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    maxUsesPerUser: row.maxUsesPerUser,
    status: row.status,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    isExpired: Boolean(row.expiresAt && row.expiresAt.getTime() <= now.getTime()),
    createdByUserId: row.createdByUserId,
    createdByName: options?.creator?.name ?? null,
    createdByPhoneMasked: resolveAdminPhone(options?.creator),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    recentRedemptions: options?.recentRedemptions ?? [],
  }
}

async function fetchUsersByIds(userIds: string[]): Promise<Map<string, UserBasicRecord>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  )
  const userMap = new Map<string, UserBasicRecord>()
  if (uniqueIds.length === 0) return userMap

  const userClient = prisma.user as unknown as {
    findMany?: (args: {
      where: { id: { in: string[] } }
      select: { id: true; name: true; phoneMasked: true; phoneEncrypted: true }
    }) => Promise<Array<{ id: string; name?: string | null; phoneMasked?: string | null; phoneEncrypted?: string | null }>>
    findUnique?: (args: {
      where: { id: string }
      select: { id: true; name: true; phoneMasked: true; phoneEncrypted: true }
    }) => Promise<{ id: string; name?: string | null; phoneMasked?: string | null; phoneEncrypted?: string | null } | null>
  }

  if (typeof userClient?.findMany === 'function') {
    const users = await userClient.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, name: true, phoneMasked: true, phoneEncrypted: true },
    })
    for (const user of users) {
      userMap.set(user.id, {
        id: user.id,
        name: user.name ?? null,
        phoneMasked: user.phoneMasked ?? null,
        phoneEncrypted: user.phoneEncrypted ?? null,
      })
    }
    return userMap
  }

  if (uniqueIds.length === 1 && typeof userClient?.findUnique === 'function') {
    const user = await userClient.findUnique({
      where: { id: uniqueIds[0] },
      select: { id: true, name: true, phoneMasked: true, phoneEncrypted: true },
    })
    if (user) {
      userMap.set(user.id, {
        id: user.id,
        name: user.name ?? null,
        phoneMasked: user.phoneMasked ?? null,
        phoneEncrypted: user.phoneEncrypted ?? null,
      })
    }
  }

  return userMap
}

async function findExistingRedemptionOrInviteCollisions(
  client: Prisma.TransactionClient | typeof prisma,
  codes: string[],
): Promise<Set<string>> {
  const collisions = new Set<string>()
  if (codes.length === 0) return collisions

  const redemptionClient = client.creditRedemptionCode as unknown as {
    findMany?: (args: { where: { code: { in: string[] } }; select: { code: true } }) => Promise<Array<{ code: string }>>
    findUnique?: (args: { where: { code: string }; select?: { id: true } }) => Promise<{ id: string } | null>
  }

  if (typeof redemptionClient?.findMany === 'function') {
    const existing = await redemptionClient.findMany({
      where: { code: { in: codes } },
      select: { code: true },
    })
    for (const row of existing) collisions.add(row.code)
  } else if (typeof redemptionClient?.findUnique === 'function') {
    for (const code of codes) {
      const existing = await redemptionClient.findUnique({ where: { code }, select: { id: true } })
      if (existing) collisions.add(code)
    }
  }

  const inviteClient = (client as unknown as {
    platformAccessInviteCode?: {
      findMany?: (args: { where: { code: { in: string[] } }; select: { code: true } }) => Promise<Array<{ code: string }>>
      findUnique?: (args: { where: { code: string }; select?: { id: true } }) => Promise<{ id: string } | null>
    }
  }).platformAccessInviteCode

  if (typeof inviteClient?.findMany === 'function') {
    const existing = await inviteClient.findMany({
      where: { code: { in: codes } },
      select: { code: true },
    })
    for (const row of existing) collisions.add(row.code)
  } else if (typeof inviteClient?.findUnique === 'function') {
    for (const code of codes) {
      if (collisions.has(code)) continue
      const existing = await inviteClient.findUnique({ where: { code }, select: { id: true } })
      if (existing) collisions.add(code)
    }
  }

  return collisions
}

async function allocateUniqueRedemptionCodes(
  client: Prisma.TransactionClient | typeof prisma,
  count: number,
): Promise<string[]> {
  const allocated: string[] = []
  const seen = new Set<string>()

  for (let round = 0; round < 8 && allocated.length < count; round += 1) {
    const batch: string[] = []
    while (batch.length < count - allocated.length) {
      const candidate = generateRedemptionCode('RC')
      if (seen.has(candidate)) continue
      seen.add(candidate)
      batch.push(candidate)
    }
    const collisions = await findExistingRedemptionOrInviteCollisions(client, batch)
    for (const candidate of batch) {
      if (!collisions.has(candidate)) {
        allocated.push(candidate)
      }
    }
  }

  if (allocated.length < count) {
    throw new ApiError('INTERNAL_ERROR', { message: '生成唯一积分兑换码失败，请重试。' })
  }
  return allocated
}

export async function createCreditRedemptionCodes(input: {
  code?: string | null
  label?: string | null
  points: number
  maxUses?: number
  maxUsesPerUser?: number
  count?: number
  expiresAt?: string | null
  operatorId: string
}): Promise<CreditRedemptionCodeView[]> {
  const operatorId = typeof input.operatorId === 'string' ? input.operatorId.trim() : ''
  if (!operatorId) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少操作人信息。' })
  }

  const points = parseIntegerInRange(
    input.points,
    null,
    1,
    MAX_POINTS_PER_CODE,
    '积分额度需为 1 至 10,000,000 之间的整数。',
  )
  const count = parseIntegerInRange(
    input.count,
    1,
    1,
    MAX_BATCH_CREATE_COUNT,
    '单次生成数量需为 1 至 100 之间的整数。',
  )
  const maxUses = parseIntegerInRange(
    input.maxUses,
    1,
    0,
    MAX_TOTAL_USES,
    '兑换次数上限需为 0 至 1,000,000 之间的整数（0 表示不限次数）。',
  )
  const maxUsesPerUser = parseIntegerInRange(
    input.maxUsesPerUser,
    1,
    0,
    MAX_USES_PER_USER,
    '每人限兑次数需为 0 至 1,000 之间的整数（0 表示不限次数）。',
  )
  const expiresAt = parseOptionalExpiresAt(input.expiresAt, { requireFuture: true })
  const label = typeof input.label === 'string' && input.label.trim()
    ? input.label.trim().slice(0, 120)
    : null

  const rawCustomCode = typeof input.code === 'string' ? input.code.trim() : ''
  let customCode: string | null = null
  if (rawCustomCode) {
    if (count > 1) {
      throw new ApiError('INVALID_PARAMS', {
        message: '批量生成多个兑换码时不支持自定义编码，请将生成数量设为 1 或留空自动生成。',
      })
    }
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(rawCustomCode)) {
      throw new ApiError('INVALID_PARAMS', {
        message: '自定义兑换码长度需为 4–32 位（仅支持字母、数字、-、_）。',
      })
    }
    customCode = normalizeRedemptionCode(rawCustomCode)
    if (customCode.length < MIN_CODE_LENGTH || customCode.length > MAX_CODE_LENGTH) {
      throw new ApiError('INVALID_PARAMS', {
        message: '自定义兑换码长度需为 4–32 位（仅支持大写字母、数字、-、_）。',
      })
    }

    const existing = await prisma.creditRedemptionCode.findUnique({ where: { code: customCode } })
    if (existing) {
      throw new ApiError('CONFLICT', {
        code: 'REDEMPTION_CODE_EXISTS',
        message: `兑换码 ${customCode} 已存在，请更换其他编码。`,
      })
    }

    const inviteClient = (prisma as unknown as {
      platformAccessInviteCode?: {
        findUnique?: (args: { where: { code: string }; select?: { id: true } }) => Promise<{ id: string } | null>
      }
    }).platformAccessInviteCode
    if (typeof inviteClient?.findUnique === 'function') {
      const inviteConflict = await inviteClient.findUnique({ where: { code: customCode }, select: { id: true } })
      if (inviteConflict) {
        throw new ApiError('CONFLICT', {
          code: 'REDEMPTION_CODE_CONFLICTS_WITH_INVITE',
          message: `编码 ${customCode} 与现有邀请码冲突，请更换其他编码。`,
        })
      }
    }
  }

  let createdRows: RedemptionCodeRowLike[]
  try {
    createdRows = await prisma.$transaction(async (tx) => {
      const codesToCreate = customCode
        ? [customCode]
        : await allocateUniqueRedemptionCodes(tx, count)

      const rows: RedemptionCodeRowLike[] = []
      for (const code of codesToCreate) {
        const created = await tx.creditRedemptionCode.create({
          data: {
            code,
            label,
            points,
            maxUses,
            usedCount: 0,
            maxUsesPerUser,
            status: 'active',
            expiresAt,
            createdByUserId: operatorId,
          },
        })
        rows.push(created)
      }
      return rows
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError('CONFLICT', {
        code: 'REDEMPTION_CODE_EXISTS',
        message: customCode ? `兑换码 ${customCode} 已存在，请更换其他编码。` : '兑换码生成冲突，请重试。',
      })
    }
    throw error
  }

  const userMap = await fetchUsersByIds([operatorId])
  const creator = userMap.get(operatorId) ?? null
  const now = new Date()

  return createdRows.map((row) =>
    formatRedemptionCode(row, {
      now,
      creator,
      recentRedemptions: [],
    }),
  )
}

export async function listCreditRedemptionCodes(input: {
  q?: string | null
  status?: string | null
  page?: number
  pageSize?: number
}) {
  const page = Math.max(1, Math.floor(Number.isFinite(input.page) ? Number(input.page) : 1))
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number.isFinite(input.pageSize) ? Number(input.pageSize) : 20)))
  const statusFilter = typeof input.status === 'string' ? input.status.trim().toLowerCase() : ''
  const query = typeof input.q === 'string' ? input.q.trim() : ''

  const where: Prisma.CreditRedemptionCodeWhereInput = {}
  if (statusFilter === 'active' || statusFilter === 'disabled') {
    where.status = statusFilter
  }
  if (query) {
    where.OR = [
      { code: { contains: query.toUpperCase() } },
      { label: { contains: query } },
    ]
  }

  const now = new Date()

  const recordAggregatePromise = typeof prisma.creditRedemptionRecord?.aggregate === 'function'
    ? prisma.creditRedemptionRecord.aggregate({
        _count: { _all: true },
        _sum: { pointsGranted: true },
      })
    : typeof prisma.creditRedemptionRecord?.findMany === 'function'
      ? prisma.creditRedemptionRecord.findMany({
          select: { pointsGranted: true },
        }).then((recs) => ({
          _count: { _all: recs.length },
          _sum: { pointsGranted: recs.reduce((acc, item) => acc + (Number(item.pointsGranted) || 0), 0) },
        }))
      : Promise.resolve({ _count: { _all: 0 }, _sum: { pointsGranted: 0 } })

  const [totalCodes, activeCodes, recordAgg, total, rows] = await Promise.all([
    prisma.creditRedemptionCode.count(),
    prisma.creditRedemptionCode.count({
      where: {
        status: 'active',
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    }),
    recordAggregatePromise,
    prisma.creditRedemptionCode.count({ where }),
    prisma.creditRedemptionCode.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ])

  const codeIds = rows.map((row) => row.id)
  const allRecentRecords =
    codeIds.length > 0 && typeof prisma.creditRedemptionRecord?.findMany === 'function'
      ? await prisma.creditRedemptionRecord.findMany({
          where: { codeId: { in: codeIds } },
          orderBy: [{ redeemedAt: 'desc' }],
          take: 5_000,
          select: {
            id: true,
            codeId: true,
            userId: true,
            pointsGranted: true,
            redeemedAt: true,
          },
        })
      : []

  const recentByCodeId = new Map<string, Array<(typeof allRecentRecords)[number]>>()
  for (const record of allRecentRecords) {
    const bucket = recentByCodeId.get(record.codeId)
    if (!bucket) {
      recentByCodeId.set(record.codeId, [record])
    } else if (bucket.length < RECENT_REDEMPTIONS_PER_CODE) {
      bucket.push(record)
    }
  }

  const userIdsToLoad = [
    ...rows.map((row) => row.createdByUserId),
    ...Array.from(recentByCodeId.values()).flatMap((list) => list.map((rec) => rec.userId)),
  ]
  const userMap = await fetchUsersByIds(userIdsToLoad)

  const codes: CreditRedemptionCodeView[] = rows.map((row) => {
    const creator = userMap.get(row.createdByUserId) ?? null
    const rawRecents = recentByCodeId.get(row.id) ?? []
    const recentRedemptions: CreditRedemptionRecentItem[] = rawRecents.map((rec) => {
      const user = userMap.get(rec.userId) ?? null
      return {
        id: rec.id,
        userId: rec.userId,
        userName: user?.name ?? null,
        userPhoneMasked: resolveAdminPhone(user),
        pointsGranted: rec.pointsGranted,
        redeemedAt: rec.redeemedAt instanceof Date ? rec.redeemedAt.toISOString() : String(rec.redeemedAt),
      }
    })
    return formatRedemptionCode(row, {
      now,
      creator,
      recentRedemptions,
    })
  })

  return {
    summary: {
      totalCodes,
      activeCodes,
      totalRedemptions: recordAgg._count._all ?? 0,
      totalPointsGranted: Number(recordAgg._sum.pointsGranted ?? 0),
    },
    codes,
    total,
    page,
    pageSize,
  }
}

export async function updateCreditRedemptionCode(input: {
  id: string
  status?: 'active' | 'disabled'
  label?: string | null
  maxUses?: number
  maxUsesPerUser?: number
  expiresAt?: string | null
}): Promise<CreditRedemptionCodeView> {
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!id) {
    throw new ApiError('INVALID_PARAMS', { message: '缺少兑换码 ID。' })
  }

  const existing = await prisma.creditRedemptionCode.findUnique({ where: { id } })
  if (!existing) {
    throw new ApiError('NOT_FOUND', { message: '积分兑换码不存在。' })
  }

  const data: {
    status?: string
    label?: string | null
    maxUses?: number
    maxUsesPerUser?: number
    expiresAt?: Date | null
  } = {}

  if (input.status !== undefined) {
    if (input.status !== 'active' && input.status !== 'disabled') {
      throw new ApiError('INVALID_PARAMS', { message: '兑换码状态仅支持 active 或 disabled。' })
    }
    data.status = input.status
  }

  if (input.label !== undefined) {
    data.label = typeof input.label === 'string' && input.label.trim()
      ? input.label.trim().slice(0, 120)
      : null
  }

  if (input.maxUses !== undefined) {
    const maxUses = parseIntegerInRange(
      input.maxUses,
      null,
      0,
      MAX_TOTAL_USES,
      '兑换次数上限需为 0 至 1,000,000 之间的整数（0 表示不限次数）。',
    )
    if (maxUses > 0 && maxUses < existing.usedCount) {
      throw new ApiError('INVALID_PARAMS', {
        message: `已兑换次数已超过目标上限（当前已兑 ${existing.usedCount} 次）。`,
      })
    }
    data.maxUses = maxUses
  }

  if (input.maxUsesPerUser !== undefined) {
    data.maxUsesPerUser = parseIntegerInRange(
      input.maxUsesPerUser,
      null,
      0,
      MAX_USES_PER_USER,
      '每人限兑次数需为 0 至 1,000 之间的整数（0 表示不限次数）。',
    )
  }

  if (input.expiresAt !== undefined) {
    data.expiresAt = parseOptionalExpiresAt(input.expiresAt)
  }

  let updated: RedemptionCodeRowLike = existing
  if (Object.keys(data).length > 0) {
    if (
      data.maxUses !== undefined
      && data.maxUses > 0
      && typeof prisma.creditRedemptionCode.updateMany === 'function'
    ) {
      const cas = await prisma.creditRedemptionCode.updateMany({
        where: {
          id: existing.id,
          usedCount: { lte: data.maxUses },
        },
        data,
      })
      if (cas.count !== 1) {
        const latest = await prisma.creditRedemptionCode.findUnique({ where: { id: existing.id } })
        throw new ApiError('INVALID_PARAMS', {
          message: `已兑换次数已超过目标上限（当前已兑 ${latest?.usedCount ?? existing.usedCount} 次）。`,
        })
      }
      updated = (await prisma.creditRedemptionCode.findUnique({ where: { id: existing.id } })) || {
        ...existing,
        ...data,
        updatedAt: new Date(),
      }
    } else {
      updated = await prisma.creditRedemptionCode.update({
        where: { id: existing.id },
        data,
      })
    }
  }

  const userMap = await fetchUsersByIds([updated.createdByUserId])
  return formatRedemptionCode(updated, {
    now: new Date(),
    creator: userMap.get(updated.createdByUserId) ?? null,
    recentRedemptions: [],
  })
}

export async function redeemCreditCode(input: {
  userId: string
  rawCode: string
}): Promise<RedeemCreditCodeResult> {
  const code = normalizeRedemptionCode(input.rawCode)
  if (!code || code.length < MIN_CODE_LENGTH || code.length > MAX_CODE_LENGTH) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_REDEMPTION_CODE',
      message: '请输入有效的积分兑换码（4–32 位字母或数字）。',
    })
  }

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      status: true,
    },
  })

  if (!user || user.status !== 'active') {
    throw new ApiError('UNAUTHORIZED', { message: '账号状态异常，请重新登录。' })
  }

  const codeRow = await prisma.creditRedemptionCode.findUnique({ where: { code } })
  if (!codeRow) {
    const inviteClient = (prisma as unknown as {
      platformAccessInviteCode?: {
        findUnique?: (args: { where: { code: string }; select?: { id: true } }) => Promise<{ id: string } | null>
      }
    }).platformAccessInviteCode
    const matchesInvite =
      code.startsWith('LM')
      || (typeof inviteClient?.findUnique === 'function'
        && Boolean(await inviteClient.findUnique({ where: { code }, select: { id: true } })))

    if (matchesInvite) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'INVITE_CODE_WRONG_ENTRY',
        message: '该码不是积分兑换码，如需使用邀请码请前往准入弹窗或邀请入口核销。',
      })
    }
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_REDEMPTION_CODE',
      message: '兑换码无效或不存在，请核对后重试。',
    })
  }

  const now = new Date()
  if (codeRow.status !== 'active') {
    throw new ApiError('CONFLICT', {
      code: 'REDEMPTION_CODE_DISABLED',
      message: '该兑换码已停用，无法兑换。',
    })
  }
  if (codeRow.expiresAt && codeRow.expiresAt.getTime() <= now.getTime()) {
    throw new ApiError('CONFLICT', {
      code: 'REDEMPTION_CODE_EXPIRED',
      message: '该兑换码已过期，无法兑换。',
    })
  }
  if (codeRow.maxUses > 0 && codeRow.usedCount >= codeRow.maxUses) {
    throw new ApiError('CONFLICT', {
      code: 'REDEMPTION_CODE_EXHAUSTED',
      message: '该兑换码已被领完，无法继续兑换。',
    })
  }
  if (!Number.isInteger(codeRow.points) || codeRow.points <= 0 || pointsToCny(codeRow.points) <= 0) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'INVALID_REDEMPTION_CODE',
      message: '兑换码积分配置异常，请联系管理员处理。',
    })
  }

  const granted = await prisma.$transaction(async (tx) => {
    const recordId = randomUUID()
    await lockUsersForBillingInTx(tx, [input.userId])

    if (codeRow.maxUsesPerUser > 0) {
      const userUsedCount = await tx.creditRedemptionRecord.count({
        where: { codeId: codeRow.id, userId: input.userId },
      })
      if (userUsedCount >= codeRow.maxUsesPerUser) {
        throw new ApiError('CONFLICT', {
          code: 'CODE_USER_LIMIT_REACHED',
          message: `该兑换码每人限兑 ${codeRow.maxUsesPerUser} 次，您已达到上限。`,
        })
      }
    }

    const cas = await tx.creditRedemptionCode.updateMany({
      where: {
        id: codeRow.id,
        status: 'active',
        ...(codeRow.maxUses > 0 ? { usedCount: { lt: codeRow.maxUses } } : {}),
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { usedCount: { increment: 1 } },
    })
    if (cas.count !== 1) {
      throw new ApiError('CONFLICT', {
        code: 'CODE_EXHAUSTED_OR_INVALID',
        message: '该兑换码已被领完、停用或已过期。',
      })
    }

    const bucketGrant = await grantCreditBucketInTx(tx, {
      userId: input.userId,
      sourceType: 'admin_grant',
      sourceId: recordId,
      points: codeRow.points,
      expiresAt: null,
      refundable: false,
      reclaimable: false,
      idempotencyKey: `redeem_code:${recordId}`,
      description: `兑换码充值 (${codeRow.code}${codeRow.label ? ` · ${codeRow.label}` : ''}，+${codeRow.points} 积分)`,
      metadata: {
        redemptionCodeId: codeRow.id,
        redemptionCode: codeRow.code,
      },
    })

    await tx.creditRedemptionRecord.create({
      data: {
        id: recordId,
        codeId: codeRow.id,
        code: codeRow.code,
        userId: input.userId,
        pointsGranted: codeRow.points,
        bucketId: bucketGrant.bucket?.id ?? null,
        redeemedAt: now,
      },
    })

    return bucketGrant
  })

  const balanceAfterPoints = cnyToPoints(granted.balanceAfter)
  return {
    code: codeRow.code,
    pointsGranted: codeRow.points,
    balanceAfterCny: granted.balanceAfter,
    balanceAfterPoints,
    redeemedAt: now.toISOString(),
  }
}
