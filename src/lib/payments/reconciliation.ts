import { prisma } from '@/lib/prisma'
import { getGatewayRuntimeConfig } from './config-store'
import { getPaymentProvider, normalizePaymentProvider, type PaymentProviderId } from './providers'

function getYesterdayShanghaiDateKey(now = new Date()): string {
  const shanghaiYesterday = new Date(now.getTime() + 8 * 3600_000 - 86_400_000)
  return shanghaiYesterday.toISOString().slice(0, 10)
}

function getShanghaiDayUtcBounds(dateKey: string): { startUtc: Date; endUtc: Date } {
  const startUtc = new Date(`${dateKey}T00:00:00+08:00`)
  const endUtc = new Date(startUtc.getTime() + 86_400_000)
  return { startUtc, endUtc }
}

export interface ReconciliationDiscrepancy {
  orderNo: string
  kind: 'paid_not_settled' | 'amount_mismatch' | 'status_mismatch' | 'missing_trade_no' | 'query_error'
  platformStatus: string
  platformFen: number
  providerStatus?: string
  providerFen?: number | null
  detail: string
}

export async function runDailyPaymentReconciliation(reportDateArg?: string, now = new Date()) {
  const reportDate = reportDateArg || getYesterdayShanghaiDateKey(now)
  const { startUtc, endUtc } = getShanghaiDayUtcBounds(reportDate)

  const providers: PaymentProviderId[] = ['lakala', 'alipay', 'wechat', 'mock']
  const reports = []

  for (const provider of providers) {
    const config = await getGatewayRuntimeConfig(provider)
    const platformRows = await prisma.paymentOrder.findMany({
      where: {
        provider,
        status: { in: ['paid', 'settled', 'refunded'] },
        paidAt: { gte: startUtc, lt: endUtc },
      },
      orderBy: { paidAt: 'asc' },
      take: 500,
    })

    if (!config.enabled && platformRows.length === 0) {
      continue
    }

    const adapter = getPaymentProvider(normalizePaymentProvider(provider) || provider)
    const discrepancies: ReconciliationDiscrepancy[] = []
    let platformFen = 0
    let providerOrders = 0
    let providerFen = 0
    let queryErrorCount = 0

    for (const order of platformRows) {
      platformFen += order.payableFen
      if (order.status === 'paid') {
        discrepancies.push({
          orderNo: order.orderNo,
          kind: 'paid_not_settled',
          platformStatus: order.status,
          platformFen: order.payableFen,
          detail: '平台已接收付款成功但尚未完成权益落库核销。',
        })
      }
      if (!order.providerTradeNo && provider !== 'mock') {
        discrepancies.push({
          orderNo: order.orderNo,
          kind: 'missing_trade_no',
          platformStatus: order.status,
          platformFen: order.payableFen,
          detail: '缺少上游渠道交易流水号 (providerTradeNo)。',
        })
      }

      if (!config.enabled) continue

      try {
        const upstream = await adapter.queryOrder(config, order.orderNo, order.providerTradeNo)
        const upstreamPaid = upstream.status === 'paid' || upstream.status === 'refunded'
        if (upstreamPaid) {
          providerOrders += 1
          providerFen += upstream.paidAmountFen ?? order.payableFen
        }
        const expectedPaid = order.status === 'paid' || order.status === 'settled' || order.status === 'refunded'
        if (expectedPaid && !upstreamPaid) {
          discrepancies.push({
            orderNo: order.orderNo,
            kind: 'status_mismatch',
            platformStatus: order.status,
            platformFen: order.payableFen,
            providerStatus: upstream.status,
            providerFen: upstream.paidAmountFen,
            detail: `渠道侧状态为 ${upstream.status}，与平台 ${order.status} 不一致（长款异常）。`,
          })
        } else if (
          upstream.paidAmountFen != null
          && Math.abs(upstream.paidAmountFen - order.payableFen) > 1
        ) {
          discrepancies.push({
            orderNo: order.orderNo,
            kind: 'amount_mismatch',
            platformStatus: order.status,
            platformFen: order.payableFen,
            providerStatus: upstream.status,
            providerFen: upstream.paidAmountFen,
            detail: `实付金额差异：平台 ${order.payableFen} 分 vs 渠道 ${upstream.paidAmountFen} 分。`,
          })
        }
      } catch (err) {
        queryErrorCount += 1
        discrepancies.push({
          orderNo: order.orderNo,
          kind: 'query_error',
          platformStatus: order.status,
          platformFen: order.payableFen,
          detail: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const status =
      queryErrorCount > 0 && discrepancies.length === queryErrorCount
        ? 'error'
        : discrepancies.length > 0
          ? 'discrepancy'
          : 'matched'

    const report = await prisma.paymentReconciliationReport.upsert({
      where: {
        reportDate_provider: { reportDate, provider },
      },
      create: {
        reportDate,
        provider,
        platformOrders: platformRows.length,
        platformFen,
        providerOrders,
        providerFen,
        discrepancyCount: discrepancies.length,
        discrepancyJson: discrepancies as unknown as object,
        status,
        notes: discrepancies.length === 0 ? '账实相符，无差异笔数。' : `发现 ${discrepancies.length} 笔差异，请核查明细。`,
      },
      update: {
        platformOrders: platformRows.length,
        platformFen,
        providerOrders,
        providerFen,
        discrepancyCount: discrepancies.length,
        discrepancyJson: discrepancies as unknown as object,
        status,
        notes: discrepancies.length === 0 ? '账实相符，无差异笔数。' : `发现 ${discrepancies.length} 笔差异，请核查明细。`,
      },
    })

    reports.push(report)
  }

  return { reportDate, reportsCount: reports.length, reports }
}
