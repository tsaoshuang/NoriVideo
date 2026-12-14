import { randomBytes } from 'node:crypto'
import { Queue } from 'bullmq'
import { ApiError } from '@/lib/api-errors'
import { toMoneyNumber } from '@/lib/billing/money'
import { prisma } from '@/lib/prisma'
import { queueRedis, redis } from '@/lib/redis'
import { uploadObject } from '@/lib/storage'
import { generateCustomerCode, maskCustomerNickname, roundCny4 } from './constants'

export const PARTNER_EXPORT_QUEUE = 'nori-export'
export const MAX_EXPORT_ROWS = 100_000
export const MAX_EXPORTS_PER_24H = 10
export const EXPORT_URL_TTL_SECONDS = 15 * 60
export const EXPORT_OBJECT_RETENTION_HOURS = 24

export type PartnerExportType = 'ledger' | 'crm' | 'payouts'

const FORMULA_INJECTION_RE = /^[\s\u0000-\u001f]*[=+\-@\t\r]/

/**
 * Neutralize Excel/WPS CSV formula injection payloads (=CMD, +..., -..., @...)
 * and RFC-4180 quote any cell containing quotes, commas, or newlines.
 */
export function sanitizeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  let str = String(raw)
  if (FORMULA_INJECTION_RE.test(str)) {
    str = `'${str}`
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function formatCsvRow(cells: unknown[]): string {
  return cells.map((cell) => sanitizeCsvCell(cell)).join(',')
}

export function buildCsvBuffer(headers: string[], rows: unknown[][]): Buffer {
  const lines = [formatCsvRow(headers), ...rows.map((r) => formatCsvRow(r))]
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8')
}

export async function enqueuePartnerExportJob(jobId: string): Promise<boolean> {
  try {
    if (redis.status !== 'ready') {
      return false
    }
    const queue = new Queue(PARTNER_EXPORT_QUEUE, { connection: queueRedis })
    try {
      await queue.add('partner-export-csv', { jobId }, {
        jobId: `export:${jobId}`,
        attempts: 2,
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 50 },
      })
      return true
    } finally {
      await queue.close().catch(() => {})
    }
  } catch {
    return false
  }
}

export async function createPartnerExportJob(
  dealerUserId: string,
  input: {
    exportType: PartnerExportType
    fromDate?: string | null
    toDate?: string | null
  },
  now = new Date(),
) {
  const exportType: PartnerExportType =
    input.exportType === 'crm' || input.exportType === 'payouts' ? input.exportType : 'ledger'

  const activeJob = await prisma.partnerExportJob.findFirst({
    where: {
      dealerUserId,
      status: { in: ['queued', 'processing'] },
    },
    select: { id: true, jobNo: true },
  })
  if (activeJob) {
    throw new ApiError('CONFLICT', {
      code: 'EXPORT_JOB_IN_PROGRESS',
      message: `已有导出任务 (${activeJob.jobNo}) 正在处理，请等待完成后再发起新导出。`,
    })
  }

  const dayAgo = new Date(now.getTime() - 86_400_000)
  const dailyCount = await prisma.partnerExportJob.count({
    where: {
      dealerUserId,
      createdAt: { gte: dayAgo },
    },
  })
  if (dailyCount >= MAX_EXPORTS_PER_24H) {
    throw new ApiError('RATE_LIMIT', {
      message: `每 24 小时最多发起 ${MAX_EXPORTS_PER_24H} 次对账单导出。`,
    })
  }

  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14)
  const jobNo = `EX${stamp}${randomBytes(3).toString('hex').toUpperCase()}`

  const job = await prisma.partnerExportJob.create({
    data: {
      jobNo,
      dealerUserId,
      exportType,
      dateRangeJson: {
        fromDate: input.fromDate || null,
        toDate: input.toDate || null,
      },
      status: 'queued',
    },
  })

  const queued = await enqueuePartnerExportJob(job.id)
  if (!queued) {
    // In single-process dev/serverless environments without Redis worker connected, run inline cleanly.
    return await executePartnerExportJob(job.id)
  }

  return job
}

export async function executePartnerExportJob(jobId: string, now = new Date()) {
  const job = await prisma.partnerExportJob.findUnique({ where: { id: jobId } })
  if (!job) return null

  const claimed = await prisma.partnerExportJob.updateMany({
    where: { id: job.id, status: 'queued' },
    data: { status: 'processing' },
  })
  if (claimed.count === 0) return job

  try {
    const profile = await prisma.dealerProfile.findUnique({ where: { userId: job.dealerUserId } })
    const dateRange = (job.dateRangeJson || {}) as { fromDate?: string | null; toDate?: string | null }
    const fromAt = dateRange.fromDate ? new Date(`${dateRange.fromDate}T00:00:00+08:00`) : null
    const toAt = dateRange.toDate ? new Date(`${dateRange.toDate}T23:59:59+08:00`) : null

    const createdAtFilter =
      fromAt && !Number.isNaN(fromAt.getTime()) && toAt && !Number.isNaN(toAt.getTime())
        ? { gte: fromAt, lte: toAt }
        : fromAt && !Number.isNaN(fromAt.getTime())
          ? { gte: fromAt }
          : undefined

    let headers: string[] = []
    const rows: unknown[][] = []
    let cursorId: string | null = null
    let cursorDate: Date | null = null
    const BATCH = 500

    if (job.exportType === 'ledger') {
      headers = ['创建时间', '脱敏单号', '客户代号', '层级', '计佣原因', '推广码', '实付(元)', '费率(%)', '佣金(元)', '状态', '预计解冻日']
      while (rows.length < MAX_EXPORT_ROWS) {
        const batch: Awaited<ReturnType<typeof prisma.commissionLedger.findMany>> = await prisma.commissionLedger.findMany({
          where: {
            dealerUserId: job.dealerUserId,
            ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
            ...(cursorId && cursorDate
              ? { OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorId } }] }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: Math.min(BATCH, MAX_EXPORT_ROWS - rows.length),
        })
        if (batch.length === 0) break
        for (const item of batch) {
          rows.push([
            item.createdAt.toISOString(),
            item.orderNoMasked,
            item.customerCode,
            item.tier === 2 ? '二级津贴' : '一级直推',
            item.displayReasonCode,
            item.codeUsedSnapshot || '',
            (item.basisFen / 100).toFixed(2),
            (item.rateBps / 100).toFixed(2),
            roundCny4(toMoneyNumber(item.amountCny)).toFixed(4),
            item.status,
            item.unlockAt ? item.unlockAt.toISOString().slice(0, 10) : '',
          ])
        }
        const last = batch[batch.length - 1]
        cursorId = last.id
        cursorDate = last.createdAt
        if (batch.length < BATCH) break
      }
    } else if (job.exportType === 'crm') {
      headers = ['绑定时间', '客户代号', '脱敏昵称', '推广码', '来源方式', '锁粉状态', '锁粉到期日', '付费单数', '累计实付(元)', '带来佣金(元)', '潜力Studio']
      while (rows.length < MAX_EXPORT_ROWS) {
        const batch: Awaited<ReturnType<typeof prisma.referralAttribution.findMany>> = await prisma.referralAttribution.findMany({
          where: {
            dealerUserId: job.dealerUserId,
            track: 'DEALER_REF',
            ...(cursorId && cursorDate
              ? { OR: [{ boundAt: { lt: cursorDate } }, { boundAt: cursorDate, id: { lt: cursorId } }] }
              : {}),
          },
          orderBy: [{ boundAt: 'desc' }, { id: 'desc' }],
          take: Math.min(BATCH, MAX_EXPORT_ROWS - rows.length),
        })
        if (batch.length === 0) break
        const users = await prisma.user.findMany({
          where: { id: { in: batch.map((b) => b.referredUserId) } },
          select: { id: true, name: true },
        })
        const uMap = new Map(users.map((u) => [u.id, u.name]))
        for (const item of batch) {
          rows.push([
            item.boundAt.toISOString(),
            generateCustomerCode(profile?.customerSalt || job.dealerUserId, item.referredUserId),
            maskCustomerNickname(uMap.get(item.referredUserId)),
            item.codeUsedSnapshot,
            item.sourceKind,
            item.status,
            item.lockExpiresAt ? item.lockExpiresAt.toISOString().slice(0, 10) : '',
            item.paidOrderCount,
            (item.totalPaidFen / 100).toFixed(2),
            roundCny4(toMoneyNumber(item.totalCommissionCny)).toFixed(4),
            item.potentialStudio ? 'YES' : 'NO',
          ])
        }
        const last = batch[batch.length - 1]
        cursorId = last.id
        cursorDate = last.boundAt
        if (batch.length < BATCH) break
      }
    } else {
      headers = ['提现单号', '申报月份', '主体类型', '申请金额(元)', '代扣个税(元)', '实发净额(元)', '提现状态', '发票状态', '发票号', '红冲通知号', '申请时间']
      const payouts = await prisma.payoutRequest.findMany({
        where: { dealerUserId: job.dealerUserId },
        orderBy: [{ createdAt: 'desc' }],
        take: MAX_EXPORT_ROWS,
      })
      for (const p of payouts) {
        rows.push([
          p.payoutNo,
          p.shanghaiTaxMonth,
          p.entityType,
          roundCny4(toMoneyNumber(p.grossCny)).toFixed(2),
          roundCny4(toMoneyNumber(p.taxCny)).toFixed(2),
          roundCny4(toMoneyNumber(p.netCny)).toFixed(2),
          p.status,
          p.invoiceStatus,
          p.invoiceNo || '',
          p.redLetterNoticeNo || '',
          p.createdAt.toISOString(),
        ])
      }
    }

    const csvBuffer = buildCsvBuffer(headers, rows)
    const storageKey = `partner-exports/${job.dealerUserId}/${job.jobNo}.csv`
    await uploadObject(csvBuffer, storageKey, 3, 'text/csv; charset=utf-8')

    const expiresAt = new Date(now.getTime() + EXPORT_OBJECT_RETENTION_HOURS * 3600_000)
    return await prisma.partnerExportJob.update({
      where: { id: job.id },
      data: {
        status: 'ready',
        rowCount: rows.length,
        storageKey,
        expiresAt,
      },
    })
  } catch (error) {
    return await prisma.partnerExportJob.update({
      where: { id: job.id },
      data: {
        status: 'failed',
        errorMessage: error instanceof Error ? error.message.slice(0, 500) : String(error),
      },
    })
  }
}
