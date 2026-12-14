import { randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { ApiError } from '@/lib/api-errors'
import { grantCreditBucketInTx } from '@/lib/billing/credit-buckets'
import { roundMoney, toMoneyNumber } from '@/lib/billing/money'
import { prisma } from '@/lib/prisma'
import { roundCny4, shanghaiMonthKey } from './constants'
import { computeConsolidatedLaborTax, computeCumulativeLaborTaxCny } from './tax-calc'

export { computeConsolidatedLaborTax, computeCumulativeLaborTaxCny }

export const MIN_PAYOUT_CNY = 100
export const MIN_CREDIT_CONVERSION_CNY = 10
export const COMMISSION_TO_CREDIT_MULTIPLIER = 1.1

function generateCodeNo(prefix: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14)
  return `${prefix}${stamp}${randomBytes(3).toString('hex').toUpperCase()}`
}

async function runSerializableTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    })
  } catch (error) {
    if (error instanceof ApiError || error instanceof Prisma.PrismaClientKnownRequestError) {
      throw error
    }
    const msg = error instanceof Error ? error.message : ''
    if (msg.includes('isolationLevel') || msg.includes('Expected 1 arguments')) {
      return await prisma.$transaction(fn)
    }
    throw error
  }
}

async function lockDealerWalletForUpdate(tx: Prisma.TransactionClient, dealerUserId: string) {
  if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM dealer_wallets WHERE dealerUserId = ${dealerUserId} FOR UPDATE`)
  }
}

export async function getMonthlyConsolidatedTaxSummary(
  idNumberHash: string,
  shanghaiTaxMonth: string,
) {
  const priorRows = await prisma.payoutRequest.findMany({
    where: {
      idNumberHash,
      shanghaiTaxMonth,
      status: { in: ['pending', 'approved', 'paid'] },
    },
    select: {
      grossCny: true,
      taxCny: true,
    },
  })

  let priorMonthGrossCny = 0
  let priorMonthTaxCny = 0
  for (const r of priorRows) {
    priorMonthGrossCny = roundMoney(priorMonthGrossCny + toMoneyNumber(r.grossCny), 2)
    priorMonthTaxCny = roundMoney(priorMonthTaxCny + toMoneyNumber(r.taxCny), 2)
  }

  return { priorMonthGrossCny, priorMonthTaxCny, requestCount: priorRows.length }
}

export async function requestDealerPayout(
  dealerUserId: string,
  input: { grossCny: number; invoiceNo?: string | null },
  now = new Date(),
) {
  const grossCny = roundMoney(Number(input.grossCny), 2)
  if (!Number.isFinite(grossCny) || grossCny < MIN_PAYOUT_CNY) {
    throw new ApiError('INVALID_PARAMS', {
      message: `单笔提现申请金额最低为 ¥${MIN_PAYOUT_CNY}。`,
    })
  }

  const shanghaiTaxMonth = shanghaiMonthKey(now)
  const cleanInvoiceNo = typeof input.invoiceNo === 'string' && input.invoiceNo.trim()
    ? input.invoiceNo.trim().slice(0, 64)
    : null

  return await runSerializableTransaction(async (tx) => {
    await lockDealerWalletForUpdate(tx, dealerUserId)

    const [profile, wallet] = await Promise.all([
      tx.dealerProfile.findUnique({ where: { userId: dealerUserId } }),
      tx.dealerWallet.findUnique({ where: { dealerUserId } }),
    ])

    if (!profile) {
      throw new ApiError('CONFLICT', { code: 'DEALER_NOT_ENROLLED', message: '请先开通推广官资格。' })
    }
    if (profile.status !== 'active') {
      throw new ApiError('FORBIDDEN', { code: 'DEALER_READ_ONLY', message: '当前推广官状态不可发起提现。' })
    }
    if (!profile.payoutAccountEnc) {
      throw new ApiError('CONFLICT', {
        code: 'PAYOUT_ACCOUNT_REQUIRED',
        message: '请先完成实名认证并绑定加密收款账户后再发起提现。',
      })
    }

    const isEnterpriseContracted =
      profile.entityType === 'enterprise' && profile.contractSignedAt != null

    if (!isEnterpriseContracted && (profile.realNameStatus !== 'verified' || !profile.idNumberHash)) {
      throw new ApiError('CONFLICT', {
        code: 'REAL_NAME_REQUIRED',
        message: '个人推广官提现需先完成实名身份证核验。',
      })
    }
    if (isEnterpriseContracted && !cleanInvoiceNo) {
      throw new ApiError('INVALID_PARAMS', {
        code: 'ENTERPRISE_INVOICE_REQUIRED',
        message: '签约企业主体提现需登记 6% 增值税专用发票号码（享 0% 代扣个税）。',
      })
    }

    const availableCny = roundCny4(toMoneyNumber(wallet?.availableCny))
    const invoiceHoldCny = roundCny4(toMoneyNumber(wallet?.invoiceHoldCny))
    const withdrawableCny = roundCny4(Math.max(0, availableCny - invoiceHoldCny))

    if (withdrawableCny < grossCny) {
      if (invoiceHoldCny > 0 && availableCny >= grossCny) {
        throw new ApiError('CONFLICT', {
          code: 'INVOICE_HOLD_ACTIVE',
          message: `存在发票红冲冻结挂账 ¥${invoiceHoldCny.toFixed(2)}，当前实际可提余额为 ¥${withdrawableCny.toFixed(2)}。`,
        })
      }
      throw new ApiError('CONFLICT', {
        code: 'INSUFFICIENT_WITHDRAWABLE_BALANCE',
        message: `当前可提现余额 ¥${withdrawableCny.toFixed(2)} 不足 ¥${grossCny.toFixed(2)}。`,
      })
    }

    let taxCny = 0
    let netCny = grossCny
    let taxBreakdownJson: Record<string, unknown>

    if (isEnterpriseContracted) {
      taxBreakdownJson = {
        entityType: 'enterprise',
        formula: 'enterprise_vat_special_invoice_zero_withholding',
        invoiceNo: cleanInvoiceNo,
        grossCny,
        taxCny: 0,
        netCny: grossCny,
      }
    } else {
      const priorRows = await tx.payoutRequest.findMany({
        where: {
          idNumberHash: profile.idNumberHash!,
          shanghaiTaxMonth,
          status: { in: ['pending', 'approved', 'paid'] },
        },
        select: { grossCny: true, taxCny: true },
      })
      let priorMonthGrossCny = 0
      let priorMonthTaxCny = 0
      for (const r of priorRows) {
        priorMonthGrossCny = roundMoney(priorMonthGrossCny + toMoneyNumber(r.grossCny), 2)
        priorMonthTaxCny = roundMoney(priorMonthTaxCny + toMoneyNumber(r.taxCny), 2)
      }
      const calc = computeConsolidatedLaborTax({
        priorMonthGrossCny,
        priorMonthTaxCny,
        requestGrossCny: grossCny,
      })
      taxCny = calc.taxCny
      netCny = calc.netCny
      taxBreakdownJson = {
        entityType: 'individual',
        shanghaiTaxMonth,
        ...calc,
      }
    }

    await tx.dealerWallet.update({
      where: { dealerUserId },
      data: {
        availableCny: { decrement: grossCny },
        withdrawingCny: { increment: grossCny },
      },
    })

    const payoutNo = generateCodeNo('PO', now)
    const created = await tx.payoutRequest.create({
      data: {
        payoutNo,
        dealerUserId,
        entityType: isEnterpriseContracted ? 'enterprise' : 'individual',
        idNumberHash: isEnterpriseContracted ? null : profile.idNumberHash,
        shanghaiTaxMonth,
        grossCny,
        taxCny,
        netCny,
        taxBreakdownJson: taxBreakdownJson as Prisma.InputJsonValue,
        status: 'pending',
        invoiceStatus: isEnterpriseContracted ? 'pending' : 'none',
        invoiceNo: cleanInvoiceNo,
        bankSnapshotEnc: profile.payoutAccountEnc,
      },
    })

    return created
  })
}

export type PayoutReviewAction =
  | 'approve'
  | 'mark_paid'
  | 'reject'
  | 'verify_invoice'
  | 'void_red_letter'
  | 'resolve_invoice_hold'

export async function reviewDealerPayout(input: {
  payoutId: string
  action: PayoutReviewAction
  adminId: string
  receiptStorageKey?: string | null
  rejectReason?: string | null
  redLetterNoticeNo?: string | null
  now?: Date
}) {
  const now = input.now || new Date()

  return await runSerializableTransaction(async (tx) => {
    const payout = await tx.payoutRequest.findUnique({ where: { id: input.payoutId } })
    if (!payout) {
      throw new ApiError('NOT_FOUND', { message: '提现申请不存在。' })
    }

    await lockDealerWalletForUpdate(tx, payout.dealerUserId)
    const grossCny = roundCny4(toMoneyNumber(payout.grossCny))

    switch (input.action) {
      case 'approve': {
        if (payout.status !== 'pending') {
          throw new ApiError('CONFLICT', { message: '仅待审核状态的提现单可通过审批。' })
        }
        return await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            status: 'approved',
            reviewedById: input.adminId,
            reviewedAt: now,
          },
        })
      }

      case 'mark_paid': {
        if (payout.status !== 'pending' && payout.status !== 'approved') {
          throw new ApiError('CONFLICT', { message: '当前提现单状态不可标记为已打款。' })
        }
        await tx.dealerWallet.update({
          where: { dealerUserId: payout.dealerUserId },
          data: {
            withdrawingCny: { decrement: grossCny },
            totalWithdrawnCny: { increment: grossCny },
          },
        })
        return await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            status: 'paid',
            reviewedById: payout.reviewedById || input.adminId,
            reviewedAt: payout.reviewedAt || now,
            paidAt: now,
            receiptStorageKey: input.receiptStorageKey?.slice(0, 255) || payout.receiptStorageKey,
          },
        })
      }

      case 'reject': {
        if (payout.status !== 'pending' && payout.status !== 'approved') {
          throw new ApiError('CONFLICT', { message: '已打款或已驳回的提现单不可驳回退回。' })
        }
        await tx.dealerWallet.update({
          where: { dealerUserId: payout.dealerUserId },
          data: {
            withdrawingCny: { decrement: grossCny },
            availableCny: { increment: grossCny },
          },
        })
        return await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            status: 'rejected',
            reviewedById: input.adminId,
            reviewedAt: now,
            rejectReason: input.rejectReason?.slice(0, 500) || '审核驳回，佣金已退回可用余额',
          },
        })
      }

      case 'verify_invoice': {
        if (payout.entityType !== 'enterprise') {
          throw new ApiError('CONFLICT', { message: '仅企业对公提现单支持发票核验。' })
        }
        if (payout.invoiceStatus === 'voided_red_letter') {
          throw new ApiError('CONFLICT', { message: '已红冲作废的发票请使用解除红冲挂账流程。' })
        }
        return await tx.payoutRequest.update({
          where: { id: payout.id },
          data: { invoiceStatus: 'verified' },
        })
      }

      case 'void_red_letter': {
        if (payout.entityType !== 'enterprise') {
          throw new ApiError('CONFLICT', { message: '仅企业专票提现单适用红字发票挂账扣减。' })
        }
        const noticeNo = input.redLetterNoticeNo?.trim().slice(0, 64)
        if (!noticeNo) {
          throw new ApiError('INVALID_PARAMS', { message: '请填写红字发票信息表编号。' })
        }
        if (payout.invoiceStatus === 'voided_red_letter') {
          throw new ApiError('CONFLICT', { message: '该笔提现单已执行过红冲挂账。' })
        }

        await tx.dealerWallet.update({
          where: { dealerUserId: payout.dealerUserId },
          data: {
            invoiceHoldCny: { increment: grossCny },
          },
        })

        const updatedPayout = await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            invoiceStatus: 'voided_red_letter',
            redLetterNoticeNo: noticeNo,
          },
        })

        await tx.distributionRiskEvent.create({
          data: {
            dealerUserId: payout.dealerUserId,
            severity: 'P0',
            ruleCode: 'INVOICE_RED_LETTER_VOID',
            status: 'open',
            summary: `对公提现单 ${payout.payoutNo} 对应专票发生红冲作废（通知号 ${noticeNo}），已冻结等额提现额度 ¥${grossCny.toFixed(2)}。`,
            evidenceJson: {
              payoutNo: payout.payoutNo,
              invoiceNo: payout.invoiceNo,
              redLetterNoticeNo: noticeNo,
              holdCny: grossCny,
            } as Prisma.InputJsonValue,
          },
        })

        return updatedPayout
      }

      case 'resolve_invoice_hold': {
        if (payout.invoiceStatus !== 'voided_red_letter') {
          throw new ApiError('CONFLICT', { message: '该笔提现单当前未处于发票红冲挂账状态。' })
        }
        const wallet = await tx.dealerWallet.findUnique({ where: { dealerUserId: payout.dealerUserId } })
        const currentHold = roundCny4(toMoneyNumber(wallet?.invoiceHoldCny))
        const nextHold = roundCny4(Math.max(0, currentHold - grossCny))
        await tx.dealerWallet.update({
          where: { dealerUserId: payout.dealerUserId },
          data: { invoiceHoldCny: nextHold },
        })
        return await tx.payoutRequest.update({
          where: { id: payout.id },
          data: { invoiceStatus: 'verified' },
        })
      }

      default:
        throw new ApiError('INVALID_PARAMS', { message: '不支持的提现审核操作。' })
    }
  })
}

export async function convertCommissionToCredits(
  dealerUserId: string,
  input: { cashCny: number; idempotencyKey?: string | null },
  now = new Date(),
) {
  const cashCny = roundMoney(Number(input.cashCny), 2)
  if (!Number.isFinite(cashCny) || cashCny < MIN_CREDIT_CONVERSION_CNY) {
    throw new ApiError('INVALID_PARAMS', {
      message: `佣金转积分最低 ¥${MIN_CREDIT_CONVERSION_CNY} 起兑。`,
    })
  }

  const conversionNo = generateCodeNo('CC', now)
  const idemKey = input.idempotencyKey?.trim() || `comm_credit:${conversionNo}`

  return await runSerializableTransaction(async (tx) => {
    const existing = await tx.commissionCreditConversion.findUnique({
      where: { idempotencyKey: idemKey },
    })
    if (existing) {
      return { conversion: existing, idempotent: true }
    }

    await lockDealerWalletForUpdate(tx, dealerUserId)
    const [profile, wallet] = await Promise.all([
      tx.dealerProfile.findUnique({ where: { userId: dealerUserId } }),
      tx.dealerWallet.findUnique({ where: { dealerUserId } }),
    ])

    if (!profile) {
      throw new ApiError('CONFLICT', { code: 'DEALER_NOT_ENROLLED', message: '请先开通推广官资格。' })
    }
    if (profile.status !== 'active') {
      throw new ApiError('FORBIDDEN', { code: 'DEALER_READ_ONLY', message: '当前推广官状态不可操作转积分。' })
    }

    const availableCny = roundCny4(toMoneyNumber(wallet?.availableCny))
    const invoiceHoldCny = roundCny4(toMoneyNumber(wallet?.invoiceHoldCny))
    const withdrawableCny = roundCny4(Math.max(0, availableCny - invoiceHoldCny))

    if (withdrawableCny < cashCny) {
      throw new ApiError('CONFLICT', {
        code: 'INSUFFICIENT_WITHDRAWABLE_BALANCE',
        message: `当前可用余额 ¥${withdrawableCny.toFixed(2)} 不足 ¥${cashCny.toFixed(2)}。`,
      })
    }

    const pointsGranted = Math.round(cashCny * 100 * COMMISSION_TO_CREDIT_MULTIPLIER)

    await tx.dealerWallet.update({
      where: { dealerUserId },
      data: {
        availableCny: { decrement: cashCny },
        totalConvertedToCreditsCny: { increment: cashCny },
      },
    })

    const bucketRes = await grantCreditBucketInTx(tx, {
      userId: dealerUserId,
      sourceType: 'credit_pack',
      sourceId: conversionNo,
      points: pointsGranted,
      expiresAt: null,
      refundable: false,
      reclaimable: false,
      idempotencyKey: `bucket_${idemKey}`,
      description: `合伙人佣金 1.10x 兑换永久算力分（¥${cashCny.toFixed(2)} → +${pointsGranted} 积分）`,
    })

    const conversion = await tx.commissionCreditConversion.create({
      data: {
        conversionNo,
        dealerUserId,
        cashCny,
        multiplier: COMMISSION_TO_CREDIT_MULTIPLIER,
        pointsGranted,
        bucketId: bucketRes.bucket?.id || null,
        idempotencyKey: idemKey,
      },
    })

    return { conversion, idempotent: false, balanceAfterCny: bucketRes.balanceAfter }
  })
}
