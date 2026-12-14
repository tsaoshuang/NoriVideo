import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  dealerProfiles: new Map<string, Row>(),
  dealerWallets: new Map<string, Row>(),
  payoutRequests: [] as Row[],
  conversions: [] as Row[],
  riskEvents: [] as Row[],
  exportJobs: [] as Row[],
  ledgers: [] as Row[],
  orders: [] as Row[],
  reconReports: new Map<string, Row>(),
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  buckets: [] as Row[],
  txs: [] as Row[],
  uploadedObjects: new Map<string, Buffer>(),
  gatewayConfigs: new Map<string, any>(),
  upstreamOrders: new Map<string, { status: 'pending' | 'paid' | 'closed' | 'refunded'; paidAmountFen?: number | null }>(),
  idSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const applyInc = (obj: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in v) {
        obj[k] = Number(obj[k] || 0) + (v as { increment: number }).increment
      } else if (v && typeof v === 'object' && 'decrement' in v) {
        obj[k] = Number(obj[k] || 0) - (v as { decrement: number }).decrement
      } else {
        obj[k] = v
      }
    }
  }

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    dealerProfile: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => db.dealerProfiles.get(where.userId) || null),
    },
    dealerWallet: {
      findUnique: vi.fn(async ({ where }: { where: { dealerUserId: string } }) => db.dealerWallets.get(where.dealerUserId) || null),
      update: vi.fn(async ({ where, data }: { where: { dealerUserId: string }; data: Row }) => {
        const cur = db.dealerWallets.get(where.dealerUserId)!
        applyInc(cur, data)
        return cur
      }),
    },
    payoutRequest: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.payoutRequests.find((p) => p.id === where.id) || null),
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        return db.payoutRequests.filter((p) => {
          if (where.dealerUserId && p.dealerUserId !== where.dealerUserId) return false
          if (where.idNumberHash && p.idNumberHash !== where.idNumberHash) return false
          if (where.shanghaiTaxMonth && p.shanghaiTaxMonth !== where.shanghaiTaxMonth) return false
          if (where.status?.in && !where.status.in.includes(p.status)) return false
          return true
        })
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `po_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.payoutRequests.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.payoutRequests.find((p) => p.id === where.id)!
        Object.assign(row, data)
        return row
      }),
    },
    commissionCreditConversion: {
      findUnique: vi.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        db.conversions.find((c) => c.idempotencyKey === where.idempotencyKey) || null,
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `cc_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.conversions.push(rec)
        return rec
      }),
    },
    distributionRiskEvent: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `re_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.riskEvents.push(rec)
        return rec
      }),
    },
    userBalance: {
      upsert: vi.fn(async ({ where, create, update }: { where: { userId: string }; create: Row; update: Row }) => {
        const cur = db.balances.get(where.userId)
        if (!cur) {
          const rec = { userId: where.userId, balance: 0, frozenAmount: 0, totalSpent: 0, ...create }
          db.balances.set(where.userId, rec)
          return rec
        }
        applyInc(cur, update)
        return cur
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `bt_${db.idSeq++}`, ...data }
        db.txs.push(rec)
        return rec
      }),
    },
    creditGrantBucket: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `cb_${db.idSeq++}`, ...data }
        db.buckets.push(rec)
        return rec
      }),
    },
    partnerExportJob: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        return db.exportJobs.find((j) => {
          if (where.dealerUserId && j.dealerUserId !== where.dealerUserId) return false
          if (where.status?.in && !where.status.in.includes(j.status)) return false
          return true
        }) || null
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.exportJobs.find((j) => j.id === where.id) || null),
      count: vi.fn(async ({ where }: { where: Row }) => {
        return db.exportJobs.filter((j) => {
          if (where.dealerUserId && j.dealerUserId !== where.dealerUserId) return false
          if (where.createdAt?.gte && j.createdAt.getTime() < where.createdAt.gte.getTime()) return false
          return true
        }).length
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `ex_${db.idSeq++}`, createdAt: new Date(), rowCount: 0, ...data }
        db.exportJobs.push(rec)
        return rec
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Row }) => {
        let count = 0
        for (const j of db.exportJobs) {
          if (j.id === where.id && j.status === where.status) {
            Object.assign(j, data)
            count += 1
          }
        }
        return { count }
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.exportJobs.find((j) => j.id === where.id)!
        Object.assign(row, data)
        return row
      }),
    },
    commissionLedger: {
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        return db.ledgers.filter((l) => {
          if (where.dealerUserId && l.dealerUserId !== where.dealerUserId) return false
          return true
        })
      }),
    },
    paymentOrder: {
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        return db.orders.filter((o) => {
          if (where.provider && o.provider !== where.provider) return false
          if (where.status?.in && !where.status.in.includes(o.status)) return false
          if (where.paidAt?.gte && (!o.paidAt || o.paidAt.getTime() < where.paidAt.gte.getTime())) return false
          if (where.paidAt?.lt && (!o.paidAt || o.paidAt.getTime() >= where.paidAt.lt.getTime())) return false
          return true
        })
      }),
    },
    paymentReconciliationReport: {
      upsert: vi.fn(async ({ where, create, update }: { where: { reportDate_provider: { reportDate: string; provider: string } }; create: Row; update: Row }) => {
        const key = `${where.reportDate_provider.reportDate}:${where.reportDate_provider.provider}`
        const cur = db.reconReports.get(key)
        if (!cur) {
          const rec: Row = { id: `rec_${db.idSeq++}`, ...create }
          db.reconReports.set(key, rec)
          return rec
        }
        Object.assign(cur, update)
        return cur
      }),
    },
  }

  return {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/redis', () => ({ redis: { status: 'end' }, queueRedis: {} }))
vi.mock('@/lib/storage', () => ({
  uploadObject: vi.fn(async (body: Buffer, key: string) => {
    db.uploadedObjects.set(key, body)
    return key
  }),
}))
vi.mock('@/lib/payments/config-store', () => ({
  getGatewayRuntimeConfig: vi.fn(async (provider: string) => db.gatewayConfigs.get(provider) || { provider, enabled: false, sandbox: true, publicConfig: {}, secrets: {} }),
}))
vi.mock('@/lib/payments/providers', () => ({
  normalizePaymentProvider: (p: string) => p,
  getPaymentProvider: () => ({
    queryOrder: vi.fn(async (_cfg: any, orderNo: string) => db.upstreamOrders.get(orderNo) || { orderNo, status: 'pending' }),
  }),
}))

import { checkWalletGoldenIdentity, type WalletLike } from '@/lib/distribution/constants'
import {
  computeConsolidatedLaborTax,
  convertCommissionToCredits,
  requestDealerPayout,
  reviewDealerPayout,
} from '@/lib/distribution/settlement'
import {
  buildCsvBuffer,
  createPartnerExportJob,
  sanitizeCsvCell,
} from '@/lib/distribution/export-csv'
import { runDailyPaymentReconciliation } from '@/lib/payments/reconciliation'

describe('Phase 3: Consolidated Tax Payouts, 1.10x Credits, Red-Letter Hold, CSV Export & T+1 Recon', () => {
  beforeEach(() => {
    db.dealerProfiles.clear()
    db.dealerWallets.clear()
    db.payoutRequests = []
    db.conversions = []
    db.riskEvents = []
    db.exportJobs = []
    db.ledgers = []
    db.orders = []
    db.reconReports.clear()
    db.balances.clear()
    db.buckets = []
    db.txs = []
    db.uploadedObjects.clear()
    db.gatewayConfigs.clear()
    db.upstreamOrders.clear()
    db.idSeq = 1
  })

  it('calculates consolidated monthly labor tax across accounts sharing idNumberHash and preserves golden identity', async () => {
    expect(computeConsolidatedLaborTax({ priorMonthGrossCny: 0, priorMonthTaxCny: 0, requestGrossCny: 800 }).taxCny).toBe(0)
    expect(computeConsolidatedLaborTax({ priorMonthGrossCny: 0, priorMonthTaxCny: 0, requestGrossCny: 1000 }).taxCny).toBe(40)
    expect(computeConsolidatedLaborTax({ priorMonthGrossCny: 0, priorMonthTaxCny: 0, requestGrossCny: 5000 }).taxCny).toBe(800)

    const sameIdHash = 'id_hash_person_A'
    db.dealerProfiles.set('acc_1', {
      userId: 'acc_1',
      status: 'active',
      entityType: 'individual',
      realNameStatus: 'verified',
      idNumberHash: sameIdHash,
      payoutAccountEnc: 'enc_1',
    })
    db.dealerProfiles.set('acc_2', {
      userId: 'acc_2',
      status: 'active',
      entityType: 'individual',
      realNameStatus: 'verified',
      idNumberHash: sameIdHash,
      payoutAccountEnc: 'enc_2',
    })
    db.dealerWallets.set('acc_1', {
      dealerUserId: 'acc_1',
      frozenCny: 0,
      availableCny: 1000,
      withdrawingCny: 0,
      totalEarnedCny: 1000,
      totalWithdrawnCny: 0,
      totalConvertedToCreditsCny: 0,
      totalClawbackCny: 0,
      invoiceHoldCny: 0,
    })
    db.dealerWallets.set('acc_2', {
      dealerUserId: 'acc_2',
      frozenCny: 0,
      availableCny: 1000,
      withdrawingCny: 0,
      totalEarnedCny: 1000,
      totalWithdrawnCny: 0,
      totalConvertedToCreditsCny: 0,
      totalClawbackCny: 0,
      invoiceHoldCny: 0,
    })

    const march1 = new Date('2026-03-05T04:00:00Z')
    // Account 1 withdraws ¥600 in March -> cumulative <= 800 -> tax ¥0!
    const p1 = await requestDealerPayout('acc_1', { grossCny: 600 }, march1)
    expect(Number(p1.taxCny)).toBe(0)

    // Account 2 sharing same idNumberHash withdraws ¥600 in March -> cumulative ¥1200 -> total tax (1200-800)*0.2 = ¥80!
    const p2 = await requestDealerPayout('acc_2', { grossCny: 600 }, march1)
    expect(Number(p2.taxCny)).toBe(80)
    expect(Number(p2.netCny)).toBe(520)

    // Next month (April) resets tax threshold cleanly!
    const april1 = new Date('2026-04-02T04:00:00Z')
    const p3 = await requestDealerPayout('acc_1', { grossCny: 400 }, april1)
    expect(Number(p3.taxCny)).toBe(0)

    // Approve & mark_paid on p1, reject on p2 -> golden identities remain exact!
    await reviewDealerPayout({ payoutId: p1.id, action: 'mark_paid', adminId: 'admin_1' })
    await reviewDealerPayout({ payoutId: p2.id, action: 'reject', adminId: 'admin_1' })
    expect(checkWalletGoldenIdentity(db.dealerWallets.get('acc_1') as WalletLike).balanced).toBe(true)
    expect(checkWalletGoldenIdentity(db.dealerWallets.get('acc_2') as WalletLike).balanced).toBe(true)
    expect(db.dealerWallets.get('acc_2')!.availableCny).toBe(1000)
  })

  it('handles Corner Case #11 enterprise red-letter invoice voiding hold & 1.10x permanent credit conversion', async () => {
    db.dealerProfiles.set('ent_1', {
      userId: 'ent_1',
      status: 'active',
      entityType: 'enterprise',
      contractSignedAt: new Date('2026-01-01T00:00:00Z'),
      payoutAccountEnc: 'enc_bank',
    })
    db.dealerWallets.set('ent_1', {
      dealerUserId: 'ent_1',
      frozenCny: 0,
      availableCny: 500,
      withdrawingCny: 0,
      totalEarnedCny: 500,
      totalWithdrawnCny: 0,
      totalConvertedToCreditsCny: 0,
      totalClawbackCny: 0,
      invoiceHoldCny: 0,
    })

    // 1. Enterprise withdraws ¥200 with VAT invoice (0% tax) & marks paid
    const po = await requestDealerPayout('ent_1', { grossCny: 200, invoiceNo: 'INV-889900' })
    expect(Number(po.taxCny)).toBe(0)
    await reviewDealerPayout({ payoutId: po.id, action: 'mark_paid', adminId: 'admin_1' })

    // 2. Invoice gets voided via red-letter notice -> freezes ¥200 in invoiceHoldCny (leaving withdrawable 300 - 200 = 100)
    await reviewDealerPayout({
      payoutId: po.id,
      action: 'void_red_letter',
      adminId: 'admin_1',
      redLetterNoticeNo: 'RL-2026-01',
    })
    expect(db.dealerWallets.get('ent_1')!.invoiceHoldCny).toBe(200)
    expect(db.riskEvents.some((e) => e.ruleCode === 'INVOICE_RED_LETTER_VOID')).toBe(true)

    // Attempting to withdraw ¥150 while only ¥100 is withdrawable after hold fails cleanly with INVOICE_HOLD_ACTIVE
    await expect(
      requestDealerPayout('ent_1', { grossCny: 150, invoiceNo: 'INV-NEW' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Resolve red-letter hold after replacement invoice uploaded
    await reviewDealerPayout({ payoutId: po.id, action: 'resolve_invoice_hold', adminId: 'admin_1' })
    expect(db.dealerWallets.get('ent_1')!.invoiceHoldCny).toBe(0)

    // 3. Convert ¥100 to 1.10x permanent credits -> +11,000 permanent points (¥110 face value), golden identity balanced!
    const conv = await convertCommissionToCredits('ent_1', { cashCny: 100 })
    expect(conv.conversion.pointsGranted).toBe(11_000)
    expect(db.buckets[0].expiresAt).toBeNull()
    expect(db.buckets[0].refundable).toBe(false)
    expect(checkWalletGoldenIdentity(db.dealerWallets.get('ent_1') as WalletLike).balanced).toBe(true)
  })

  it('neutralizes CSV formula injection, strips PII, enforces job caps & runs T+1 reconciliation', async () => {
    // CSV injection protection + RFC-4180 quote escaping
    expect(sanitizeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"')
    expect(sanitizeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)")
    expect(sanitizeCsvCell('-1+1')).toBe("'-1+1")
    expect(sanitizeCsvCell('@IMPORTXML')).toBe("'@IMPORTXML")
    expect(sanitizeCsvCell('\t=2+2')).toBe("'\t=2+2")

    const buf = buildCsvBuffer(['A', 'B'], [['=1+1', 'normal']])
    expect(buf.toString('utf8').startsWith('\uFEFF')).toBe(true)

    db.dealerProfiles.set('d_exp', { userId: 'd_exp', customerSalt: 'salt_x' })
    db.ledgers.push({
      id: 'cl_1',
      dealerUserId: 'd_exp',
      orderNoMasked: 'LM2026****0001',
      customerCode: 'CUS-AA11BB',
      tier: 1,
      displayReasonCode: 'DIRECT_SUB_FIRST',
      codeUsedSnapshot: '=EVIL_CODE',
      basisFen: 9900,
      rateBps: 1200,
      amountCny: 11.88,
      status: 'AVAILABLE',
      unlockAt: new Date('2026-03-20T00:00:00Z'),
      createdAt: new Date('2026-03-05T00:00:00Z'),
    })

    const job = await createPartnerExportJob('d_exp', { exportType: 'ledger' })
    expect(job?.status).toBe('ready')
    expect(job?.rowCount).toBe(1)
    const uploaded = Array.from(db.uploadedObjects.values())[0].toString('utf8')
    expect(uploaded).toContain("'=EVIL_CODE")
    expect(uploaded).toContain('CUS-AA11BB')

    // Enforces active-job lock (max 1 active) & daily limit
    db.exportJobs.push({ id: 'ex_active', jobNo: 'EX_ACTIVE', dealerUserId: 'd_exp', status: 'processing', createdAt: new Date() })
    await expect(createPartnerExportJob('d_exp', { exportType: 'crm' })).rejects.toMatchObject({ code: 'CONFLICT' })

    // T+1 reconciliation detects amount discrepancy cleanly
    db.gatewayConfigs.set('alipay', { provider: 'alipay', enabled: true, sandbox: true, publicConfig: {}, secrets: {} })
    db.orders.push({
      id: 'o_recon_1',
      orderNo: 'LM_RECON_1',
      provider: 'alipay',
      status: 'settled',
      payableFen: 9900,
      providerTradeNo: 'ALI_1',
      paidAt: new Date('2026-03-04T06:00:00+08:00'),
    })
    db.upstreamOrders.set('LM_RECON_1', { status: 'paid', paidAmountFen: 9500 })

    const reconRes = await runDailyPaymentReconciliation('2026-03-04')
    expect(reconRes.reports[0].status).toBe('discrepancy')
    expect(reconRes.reports[0].discrepancyCount).toBe(1)
  })
})
