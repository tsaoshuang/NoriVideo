import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { BILLING_CURRENCY } from '@/lib/billing/currency'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { apiHandler, ApiError } from '@/lib/api-errors'
import type { Prisma } from '@prisma/client'
import { toMoneyNumber } from '@/lib/billing/money'
import { projectReadScopeWhere } from '@/lib/collaboration/access'
import {
    normalizeBillingPagination,
    stripInternalBillingMetadata,
} from '@/lib/billing/reporting'
import { isInternalBillingViewer } from '@/lib/billing/internal-viewer'
import {
    consumeTransactionWhere,
    isManagerPaid,
    resolveRecordScope,
    transactionWhere,
} from '@/lib/billing/actor-scope'
import {
    isInternalBalanceTransactionRecord,
    parseJsonRecord,
} from '@/lib/workspace/internal-record-visibility'

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const MAX_FALLBACK_TRANSACTIONS_TAKE = 2000
const INTERNAL_TRANSACTION_SQL_TOKENS = [
    'NORI_AGENT',
    'super_agent',
    'super-agent',
    'super agent',
    '自动创作模式',
] as const

function parseCstDateBoundary(raw: string, boundary: 'start' | 'end'): Date {
    const trimmed = raw.trim()
    if (DATE_ONLY_PATTERN.test(trimmed)) {
        const [y, m, d] = trimmed.split('-').map(Number)
        const check = new Date(Date.UTC(y, m - 1, d))
        if (
            check.getUTCFullYear() !== y
            || check.getUTCMonth() !== m - 1
            || check.getUTCDate() !== d
        ) {
            throw new ApiError('INVALID_PARAMS', {
                message: boundary === 'start' ? '开始日期筛选参数无效' : '结束日期筛选参数无效',
            })
        }
        const suffix = boundary === 'start' ? 'T00:00:00.000+08:00' : 'T23:59:59.999+08:00'
        return new Date(`${trimmed}${suffix}`)
    }
    const parsed = new Date(trimmed)
    if (Number.isNaN(parsed.getTime())) {
        throw new ApiError('INVALID_PARAMS', {
            message: boundary === 'start' ? '开始日期筛选参数无效' : '结束日期筛选参数无效',
        })
    }
    return parsed
}

function buildVisibleTransactionWhere(baseWhere: Prisma.BalanceTransactionWhereInput): Prisma.BalanceTransactionWhereInput {
    const andConditions: Prisma.BalanceTransactionWhereInput[] = [baseWhere]
    for (const token of INTERNAL_TRANSACTION_SQL_TOKENS) {
        andConditions.push(
            { OR: [{ taskType: null }, { taskType: { not: { contains: token } } }] },
            { OR: [{ description: null }, { description: { not: { contains: token } } }] },
            { OR: [{ billingMeta: null }, { billingMeta: { not: { contains: token } } }] },
        )
    }
    return { AND: andConditions }
}

// action key 的特征：小写字母、数字、下划线组成
const ACTION_KEY_PATTERN = /^[a-z][a-z0-9_]*$/

/**
 * 从 BalanceTransaction.description 中解析出 action key
 * 支持的格式：
 *   "[SHADOW] modify_asset_image - gemini-compatible:... - ¥0.96"
 *   "modify_asset_image - gemini-compatible:... - ¥0.96"
 * 返回 action key（如 "modify_asset_image"），解析失败返回 null
 */
function extractActionFromDescription(description: string | null): string | null {
    if (!description) return null
    const cleaned = description.replace(/^\[SHADOW\]\s*/i, '').trim()
    const firstPart = cleaned.split(' - ')[0].trim()
    if (ACTION_KEY_PATTERN.test(firstPart)) return firstPart
    return null
}

/**
 * GET /api/user/transactions
 * 获取用户余额流水记录
 */
export const GET = apiHandler(async (request: NextRequest) => {
    // 🔐 统一权限验证
    const authResult = await requireUserAuth()
    if (isErrorResponse(authResult)) return authResult
    const { session } = authResult

    const { searchParams } = new URL(request.url)
    const { page, pageSize } = normalizeBillingPagination(
        searchParams.get('page'),
        searchParams.get('pageSize'),
    )
    const type = searchParams.get('type') // recharge | consume | all
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')

    const scope = await resolveRecordScope(session.user)
    const filters: Prisma.BalanceTransactionWhereInput = {}
    if (type && type !== 'all') {
        filters.type = type
    }

    // 日期筛选（纯 YYYY-MM-DD 按 CST +08:00 自然日边界解析）
    if (startDate || endDate) {
        filters.createdAt = {}
        if (startDate) {
            filters.createdAt.gte = parseCstDateBoundary(startDate, 'start')
        }
        if (endDate) {
            filters.createdAt.lte = parseCstDateBoundary(endDate, 'end')
        }
    }
    const baseScopeWhere = type === 'consume'
        ? consumeTransactionWhere(scope)
        : transactionWhere(scope)
    const where: Prisma.BalanceTransactionWhereInput = { AND: [baseScopeWhere, filters] }

    const txClient = prisma.balanceTransaction as typeof prisma.balanceTransaction & {
        count?: (args: { where: Prisma.BalanceTransactionWhereInput }) => Promise<number>
    }
    let total = 0
    let transactionsRaw: Awaited<ReturnType<typeof prisma.balanceTransaction.findMany>> = []
    if (typeof txClient.count === 'function') {
        const visibleWhere = buildVisibleTransactionWhere(where)
        const [visibleCount, pageRows] = await Promise.all([
            txClient.count({ where: visibleWhere }),
            prisma.balanceTransaction.findMany({
                where: visibleWhere,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
        ])
        total = visibleCount
        transactionsRaw = pageRows.filter((item) => !isInternalBalanceTransactionRecord(item))
    } else {
        // Fallback path for mocked Prisma clients without count(): bounded read before filtering internal rows.
        const fallbackTake = Math.min(
            MAX_FALLBACK_TRANSACTIONS_TAKE,
            Math.max(50, pageSize * (page + 1)),
        )
        const transactionsAll = await prisma.balanceTransaction.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: fallbackTake,
        })
        const visibleTransactions = transactionsAll.filter((item) => !isInternalBalanceTransactionRecord(item))
        total = visibleTransactions.length
        transactionsRaw = visibleTransactions.slice((page - 1) * pageSize, page * pageSize)
    }

    // 批量查询涉及的项目名和集数（避免 N+1）
    const projectIds = [...new Set(transactionsRaw.map((t) => t.projectId).filter(Boolean) as string[])]
    const episodeIds = [...new Set(transactionsRaw.map((t) => t.episodeId).filter(Boolean) as string[])]

    const [projects, episodes] = await Promise.all([
        projectIds.length > 0
            ? prisma.project.findMany({
                where: {
                    id: { in: projectIds },
                    ...projectReadScopeWhere(session),
                },
                select: { id: true, name: true },
            })
            : Promise.resolve([]),
        episodeIds.length > 0
            ? prisma.novelPromotionEpisode.findMany({
                where: {
                    id: { in: episodeIds },
                    novelPromotionProject: {
                        project: projectReadScopeWhere(session),
                    },
                },
                select: { id: true, episodeNumber: true, name: true },
            })
            : Promise.resolve([]),
    ])

    const projectMap = new Map(projects.map((p) => [p.id, p.name]))
    const episodeMap = new Map(episodes.map((e) => [e.id, { episodeNumber: e.episodeNumber, name: e.name }]))

    const isInternalViewer = isInternalBillingViewer(session)
    const transactions = transactionsRaw.map((item) => {
        // 解析 billingMeta JSON 并对非内部账号剥离内部上游成本字段
        const billingMeta = stripInternalBillingMetadata(parseJsonRecord(item.billingMeta), isInternalViewer)
        const maskSubaccountBalance = scope.kind === 'team' && item.userId !== scope.ownerId
        const managerPaid = isManagerPaid(item, scope)

        return {
            ...item,
            amount: toMoneyNumber(item.amount),
            balanceAfter: managerPaid || maskSubaccountBalance ? null : toMoneyNumber(item.balanceAfter),
            paidBy: managerPaid ? 'manager' as const : undefined,
            // 优先用新字段 taskType，其次从 description 解析，供前端做 i18n 翻译
            action: item.taskType ?? extractActionFromDescription(item.description),
            // 项目名（新记录有 projectId 时有值，老记录为 null）
            projectName: item.projectId ? (projectMap.get(item.projectId) ?? null) : null,
            // 集数（新记录有 episodeId 时有值）
            episodeNumber: item.episodeId ? (episodeMap.get(item.episodeId)?.episodeNumber ?? null) : null,
            episodeName: item.episodeId ? (episodeMap.get(item.episodeId)?.name ?? null) : null,
            // 结构化计费详情
            billingMeta,
        }
    })

    return NextResponse.json({
        currency: BILLING_CURRENCY,
        transactions,
        pagination: {
            page,
            pageSize,
            total,
            totalPages: Math.ceil(total / pageSize)
        }
    })
})
