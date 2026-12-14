import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  users: new Map<string, Row>(),
  plans: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  dealerProfiles: new Map<string, Row>(),
  dealerWallets: new Map<string, Row>(),
  referralCodes: [] as Row[],
  attributions: new Map<string, Row>(),
  audits: [] as Row[],
  identityLinks: new Map<string, Row>(),
  inviteGrants: [] as Row[],
  ledgers: [] as Row[],
  riskEvents: [] as Row[],
  dailyStats: new Map<string, Row>(),
  balances: new Map<string, { userId: string; balance: number; frozenAmount: number; totalSpent: number }>(),
  buckets: [] as Row[],
  txs: [] as Row[],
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
    $executeRaw: vi.fn(async (sqlObj: { values?: unknown[] }) => {
      // Simulate GREATEST(0, usedRedemptions - 1) on referral_codes
      const codeId = sqlObj?.values?.[0]
      if (typeof codeId === 'string') {
        const code = db.referralCodes.find((c) => c.id === codeId)
        if (code && code.usedRedemptions > 0) code.usedRedemptions -= 1
      }
      return 1
    }),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; inviteCode?: string } }) => {
        if (where.id) return db.users.get(where.id) || null
        if (where.inviteCode) {
          for (const u of db.users.values()) {
            if (u.inviteCode === where.inviteCode) return u
          }
        }
        return null
      }),
    },
    productPlan: {
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) => db.plans.get(where.code) || null),
    },
    paymentOrder: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.orders.get(where.id) || null),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        for (const o of db.orders.values()) {
          if (where.workspaceOwnerId && o.workspaceOwnerId !== where.workspaceOwnerId) continue
          if (where.payerChannelHash && o.payerChannelHash !== where.payerChannelHash) continue
          if (where.status && o.status !== where.status) continue
          return o
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        const ids: string[] | undefined = where.id?.in
        return Array.from(db.orders.values()).filter((o) => {
          if (ids && !ids.includes(o.id)) return false
          if (where.payerChannelHash && o.payerChannelHash !== where.payerChannelHash) return false
          return true
        })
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
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Row }) => {
        const cur = db.balances.get(where.userId)!
        applyInc(cur, data)
        return cur
      }),
    },
    balanceTransaction: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `bt_${db.idSeq++}`, ...data }
        db.txs.push(rec)
        return rec
      }),
    },
    creditGrantBucket: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `cb_${db.idSeq++}`, ...data }
        db.buckets.push(rec)
        return rec
      }),
    },
    dealerProfile: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => db.dealerProfiles.get(where.userId) || null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `dp_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.dealerProfiles.set(rec.userId, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Row }) => {
        const rec = db.dealerProfiles.get(where.userId)!
        applyInc(rec, data)
        return rec
      }),
    },
    dealerWallet: {
      findUnique: vi.fn(async ({ where }: { where: { dealerUserId: string } }) => db.dealerWallets.get(where.dealerUserId) || null),
      upsert: vi.fn(async ({ where, create, update }: { where: { dealerUserId: string }; create: Row; update: Row }) => {
        const cur = db.dealerWallets.get(where.dealerUserId)
        if (!cur) {
          const rec = {
            id: `dw_${db.idSeq++}`,
            frozenCny: 0,
            availableCny: 0,
            withdrawingCny: 0,
            totalEarnedCny: 0,
            totalWithdrawnCny: 0,
            totalConvertedToCreditsCny: 0,
            totalClawbackCny: 0,
            invoiceHoldCny: 0,
            ...create,
          }
          db.dealerWallets.set(where.dealerUserId, rec)
          return rec
        }
        applyInc(cur, update)
        return cur
      }),
      update: vi.fn(async ({ where, data }: { where: { dealerUserId: string }; data: Row }) => {
        const cur = db.dealerWallets.get(where.dealerUserId)!
        applyInc(cur, data)
        return cur
      }),
    },
    referralCode: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        return db.referralCodes.find((c) => {
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) return false
          if (where.primaryLockKey && c.primaryLockKey !== where.primaryLockKey) return false
          if (where.reservedCode && c.reservedCode !== where.reservedCode) return false
          if (where.status && c.status !== where.status) return false
          return true
        }) || null
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `rc_${db.idSeq++}`, createdAt: new Date(), usedRedemptions: 0, ...data }
        db.referralCodes.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.referralCodes.find((c) => c.id === where.id)!
        applyInc(row, data)
        return row
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0
        for (const c of db.referralCodes) {
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) continue
          if (where.status && c.status !== where.status) continue
          applyInc(c, data)
          count += 1
        }
        return { count }
      }),
    },
    referralCodeDailyStat: {
      upsert: vi.fn(async ({ where, create, update }: { where: { referralCodeId_statDate: { referralCodeId: string; statDate: string } }; create: Row; update: Row }) => {
        const key = `${where.referralCodeId_statDate.referralCodeId}:${where.referralCodeId_statDate.statDate}`
        const cur = db.dailyStats.get(key)
        if (!cur) {
          const rec = { id: `ds_${db.idSeq++}`, ...create }
          db.dailyStats.set(key, rec)
          return rec
        }
        applyInc(cur, update)
        return cur
      }),
    },
    accountIdentityLink: {
      findUnique: vi.fn(async ({ where }: { where: { userIdA_userIdB: { userIdA: string; userIdB: string } } }) => {
        return db.identityLinks.get(`${where.userIdA_userIdB.userIdA}:${where.userIdA_userIdB.userIdB}`) || null
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { userIdA_userIdB: { userIdA: string; userIdB: string } }; create: Row; update: Row }) => {
        const key = `${where.userIdA_userIdB.userIdA}:${where.userIdA_userIdB.userIdB}`
        const cur = db.identityLinks.get(key)
        if (!cur) {
          const rec = { id: `il_${db.idSeq++}`, ...create }
          db.identityLinks.set(key, rec)
          return rec
        }
        Object.assign(cur, update)
        return cur
      }),
    },
    referralAttribution: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; referredUserId?: string } }) => {
        if (where.referredUserId) return db.attributions.get(where.referredUserId) || null
        if (where.id) {
          for (const a of db.attributions.values()) {
            if (a.id === where.id) return a
          }
        }
        return null
      }),
      count: vi.fn(async ({ where }: { where: Row }) => {
        let cnt = 0
        for (const a of db.attributions.values()) {
          if (where.dealerUserId && a.dealerUserId !== where.dealerUserId) continue
          if (where.status && a.status !== where.status) continue
          if (where.paidOrderCount?.gte != null && a.paidOrderCount < where.paidOrderCount.gte) continue
          cnt += 1
        }
        return cnt
      }),
      aggregate: vi.fn(async ({ where }: { where: Row }) => {
        let sum = 0
        for (const a of db.attributions.values()) {
          if (where.dealerUserId && a.dealerUserId !== where.dealerUserId) continue
          if (where.status && a.status !== where.status) continue
          sum += Number(a.totalPaidFen || 0)
        }
        return { _sum: { totalPaidFen: sum } }
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `att_${db.idSeq++}`, paidOrderCount: 0, totalPaidFen: 0, totalCommissionCny: 0, studioUpgradeBoostUsed: false, ...data }
        db.attributions.set(rec.referredUserId, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        for (const a of db.attributions.values()) {
          if (a.id === where.id) {
            applyInc(a, data)
            return a
          }
        }
        return null
      }),
    },
    referralAttributionAudit: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `aud_${db.idSeq++}`, ...data }
        db.audits.push(rec)
        return rec
      }),
    },
    inviteRewardGrant: {
      findUnique: vi.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        db.inviteGrants.find((g) => g.idempotencyKey === where.idempotencyKey) || null,
      ),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `irg_${db.idSeq++}`, ...data }
        db.inviteGrants.push(rec)
        return rec
      }),
    },
    commissionLedger: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) =>
        db.ledgers.find((l) => (where.id && l.id === where.id) || (where.idempotencyKey && l.idempotencyKey === where.idempotencyKey)) || null,
      ),
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        return db.ledgers.filter((l) => {
          if (where.dealerUserId && l.dealerUserId !== where.dealerUserId) return false
          if (where.orderId && l.orderId !== where.orderId) return false
          if (where.tier != null && l.tier !== where.tier) return false
          if (where.status) {
            if (typeof where.status === 'string' && l.status !== where.status) return false
            if (where.status.in && !where.status.in.includes(l.status)) return false
          }
          if (where.entryKind?.in && !where.entryKind.in.includes(l.entryKind)) return false
          if (where.unlockAt?.lte && (!l.unlockAt || l.unlockAt.getTime() > where.unlockAt.lte.getTime())) return false
          return true
        })
      }),
      count: vi.fn(async () => 0),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `cl_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.ledgers.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.ledgers.find((l) => l.id === where.id)!
        applyInc(row, data)
        return row
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Row }) => {
        let count = 0
        for (const row of db.ledgers) {
          if (row.id === where.id && row.status === where.status) {
            applyInc(row, data)
            count += 1
          }
        }
        return { count }
      }),
    },
    distributionRiskEvent: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.riskEvents.find((e) => e.id === where.id) || null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `re_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.riskEvents.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.riskEvents.find((e) => e.id === where.id)!
        Object.assign(row, data)
        return row
      }),
    },
  }

  return {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
})

const authState = vi.hoisted(() => ({
  sessionUser: {
    id: 'dealer_l1',
    actorId: 'dealer_l1',
    workspaceOwnerId: 'dealer_l1',
    role: 'admin',
    status: 'active',
  } as {
    id: string
    actorId: string
    workspaceOwnerId: string
    role: string
    status: string
    accountLayer?: string
    billingOrigin?: string
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/redis', () => ({ redis: { status: 'end' } }))
vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return {
    ...actual,
    requireUserAuth: vi.fn(async () => ({ session: { user: authState.sessionUser } })),
  }
})

import { checkWalletGoldenIdentity, type WalletLike } from '@/lib/distribution/constants'
import { ensureDealerProfileAndPrimaryCode } from '@/lib/distribution/codes'
import { bindAttributionOnSignup } from '@/lib/distribution/attribution'
import { assertActiveDealerWriteAccess, requireDealerPortalAuth } from '@/lib/distribution/portal-auth'
import {
  banDealerAndVoidPending,
  calculateReferralDiscountForOrder,
  handleOrderRefundedForDistribution,
  handleOrderSettledForDistribution,
  resolveRiskEvent,
  unfreezeDueCommissions,
} from '@/lib/distribution/commission'
import { PRODUCT_PLANS } from '@/lib/payments/catalog'

describe('Phase 2: Commission Calculation, Anti-Fraud, Clawbacks, Golden Identity & Zero-IDOR', () => {
  beforeEach(() => {
    db.users.clear()
    db.plans.clear()
    db.orders.clear()
    db.dealerProfiles.clear()
    db.dealerWallets.clear()
    db.referralCodes = []
    db.attributions.clear()
    db.audits = []
    db.identityLinks.clear()
    db.inviteGrants = []
    db.ledgers = []
    db.riskEvents = []
    db.dailyStats.clear()
    db.balances.clear()
    db.buckets = []
    db.txs = []
    db.idSeq = 1
    for (const plan of PRODUCT_PLANS) {
      db.plans.set(plan.code, plan)
    }
  })

  it('enforces promotion mutual exclusion (Aha/yearly/pack 0%, monthly sub 5% off)', async () => {
    db.users.set('dealer_l1', { id: 'dealer_l1', status: 'active' })
    db.users.set('buyer_1', { id: 'buyer_1', status: 'active' })
    const { primaryCode } = await ensureDealerProfileAndPrimaryCode('dealer_l1')

    const proMonthly = db.plans.get('pro_monthly')!
    const ahaMonthly = db.plans.get('creator_aha_monthly')!
    const proYearly = db.plans.get('pro_yearly')!
    const pack299 = db.plans.get('pack_299')!

    const resPro = await calculateReferralDiscountForOrder({
      workspaceOwnerId: 'buyer_1',
      plan: proMonthly as any,
      orderKind: 'subscription_new',
      explicitCode: primaryCode!.code,
      netBeforeDiscountFen: proMonthly.priceFen,
    })
    expect(resPro.discountFen).toBe(Math.floor(29900 * 0.05))

    for (const excluded of [ahaMonthly, proYearly, pack299]) {
      const res = await calculateReferralDiscountForOrder({
        workspaceOwnerId: 'buyer_1',
        plan: excluded as any,
        orderKind: excluded.kind === 'credit_pack' ? 'credit_pack' : 'subscription_new',
        explicitCode: primaryCode!.code,
        netBeforeDiscountFen: excluded.priceFen,
      })
      expect(res.discountFen).toBe(0)
      expect(res.referralCodeSnapshot).toBe(primaryCode!.code)
    }
  })

  it('calculates 2-tier commission on incremental payableFen + 1-time Studio boost, preserves O(1) golden identity across unfreeze & clawback', async () => {
    db.users.set('ent_l2', { id: 'ent_l2', status: 'active', name: '机构A' })
    db.users.set('dealer_l1', { id: 'dealer_l1', status: 'active', name: '推手B' })
    db.users.set('buyer_1', { id: 'buyer_1', status: 'active', name: '张三' })

    await ensureDealerProfileAndPrimaryCode('ent_l2')
    const pEnt = db.dealerProfiles.get('ent_l2')!
    pEnt.level = 'L2'
    pEnt.entityType = 'enterprise'
    pEnt.contractSignedAt = new Date('2026-01-01T00:00:00Z')

    const { primaryCode: codeB } = await ensureDealerProfileAndPrimaryCode('dealer_l1')
    db.dealerProfiles.get('dealer_l1')!.parentDealerUserId = 'ent_l2'

    // Bind buyer_1 to dealer_l1
    await bindAttributionOnSignup({ newUserId: 'buyer_1', manualCode: codeB!.code })

    // 1. First paid order: Pro Monthly ¥299 (payableFen = 28405 after 5% discount)
    const t1 = new Date('2026-02-01T10:00:00Z')
    db.orders.set('ord_1', {
      id: 'ord_1',
      orderNo: 'LM202602010001',
      workspaceOwnerId: 'buyer_1',
      actorId: 'buyer_1',
      planCode: 'pro_monthly',
      orderKind: 'subscription_new',
      payableFen: 28405,
      payerChannelHash: 'buyer_pay_hash_1',
      referralCodeSnapshot: codeB!.code,
      status: 'settled',
    })

    await handleOrderSettledForDistribution({
      orderId: 'ord_1',
      orderNo: 'LM202602010001',
      workspaceOwnerId: 'buyer_1',
      actorId: 'buyer_1',
      planCode: 'pro_monthly',
      orderKind: 'subscription_new',
      payableFen: 28405,
      referralCodeSnapshot: codeB!.code,
      settledAt: t1,
    })

    // T1 (L1 12%) = 28405 * 1200 / 1_000_000 = 34.086 CNY; T2 (L2 2.5%) = 28405 * 250 / 1_000_000 = 7.1013 CNY
    const wB = db.dealerWallets.get('dealer_l1')!
    const wEnt = db.dealerWallets.get('ent_l2')!
    expect(wB.frozenCny).toBeCloseTo(34.086, 3)
    expect(wEnt.frozenCny).toBeCloseTo(7.1013, 3)
    expect(checkWalletGoldenIdentity(wB as WalletLike).balanced).toBe(true)
    expect(checkWalletGoldenIdentity(wEnt as WalletLike).balanced).toBe(true)
    expect(codeB!.usedRedemptions).toBe(1)

    // 2. Corner Case #5: Upgrade to Studio with proration -> payableFen=100000 (>=¥999 triggers +3% 1-time Studio boost!)
    const t2 = new Date('2026-02-05T10:00:00Z')
    db.orders.set('ord_2', {
      id: 'ord_2',
      orderNo: 'LM202602050002',
      workspaceOwnerId: 'buyer_1',
      actorId: 'buyer_1',
      planCode: 'studio_monthly',
      orderKind: 'subscription_upgrade',
      payableFen: 100000,
      payerChannelHash: 'buyer_pay_hash_1',
      status: 'settled',
    })

    await handleOrderSettledForDistribution({
      orderId: 'ord_2',
      orderNo: 'LM202602050002',
      workspaceOwnerId: 'buyer_1',
      actorId: 'buyer_1',
      planCode: 'studio_monthly',
      orderKind: 'subscription_upgrade',
      payableFen: 100000,
      referralCodeSnapshot: null,
      settledAt: t2,
    })

    const boostRow = db.ledgers.find((l) => l.entryKind === 'STUDIO_UPGRADE_BOOST')
    expect(boostRow).toBeTruthy()
    expect(boostRow!.rateBps).toBe(300)
    expect(boostRow!.amountCny).toBe(30)
    expect(checkWalletGoldenIdentity(wB as WalletLike).balanced).toBe(true)

    // 3. Unfreeze at +16 days -> moves from frozenCny to availableCny
    const tUnlock = new Date(t2.getTime() + 16 * 86_400_000)
    await unfreezeDueCommissions(tUnlock)
    expect(wB.frozenCny).toBe(0)
    expect(wB.availableCny).toBeGreaterThan(100)
    expect(checkWalletGoldenIdentity(wB as WalletLike).balanced).toBe(true)

    // 4. Simulate payout withdrawal reduced availableCny -> then full refund on ord_1 creates negative availableCny offset!
    wB.totalWithdrawnCny = wB.availableCny
    wB.availableCny = 0
    await handleOrderRefundedForDistribution({
      orderId: 'ord_1',
      orderNo: 'LM202602010001',
      workspaceOwnerId: 'buyer_1',
      refundAmountFen: 28405,
      payableFen: 28405,
      isFullRefund: true,
      refundedAt: new Date(tUnlock.getTime() + 86_400_000),
    })

    expect(wB.availableCny).toBeCloseTo(-34.086, 3)
    expect(checkWalletGoldenIdentity(wB as WalletLike).balanced).toBe(true)
    expect(codeB!.usedRedemptions).toBe(0)
  })

  it('triggers 6-dim anti-fraud RISK_HOLD on shared payerChannelHash and enforces C_INVITE points-only', async () => {
    db.users.set('dealer_l1', { id: 'dealer_l1', status: 'active' })
    db.users.set('buyer_shared', { id: 'buyer_shared', status: 'active' })
    const { primaryCode } = await ensureDealerProfileAndPrimaryCode('dealer_l1')

    // Dealer previously paid their own order with hash_abc
    db.orders.set('dealer_own_ord', {
      id: 'dealer_own_ord',
      orderNo: 'LM000',
      workspaceOwnerId: 'dealer_l1',
      payerChannelHash: 'hash_abc',
      status: 'settled',
    })

    db.orders.set('ord_shared', {
      id: 'ord_shared',
      orderNo: 'LM_SHARED_1',
      workspaceOwnerId: 'buyer_shared',
      planCode: 'creator_monthly',
      orderKind: 'subscription_new',
      payableFen: 9900,
      payerChannelHash: 'hash_abc',
      referralCodeSnapshot: primaryCode!.code,
      status: 'settled',
    })

    await handleOrderSettledForDistribution({
      orderId: 'ord_shared',
      orderNo: 'LM_SHARED_1',
      workspaceOwnerId: 'buyer_shared',
      actorId: 'buyer_shared',
      planCode: 'creator_monthly',
      orderKind: 'subscription_new',
      payableFen: 9900,
      referralCodeSnapshot: primaryCode!.code,
      settledAt: new Date(),
    })

    const ledger = db.ledgers.find((l) => l.orderId === 'ord_shared')!
    expect(ledger.status).toBe('RISK_HOLD')
    expect(db.riskEvents.some((e) => e.ruleCode === 'SHARED_PAYER_CHANNEL')).toBe(true)
    const wallet = db.dealerWallets.get('dealer_l1')!
    expect(wallet.frozenCny).toBe(0)
    expect(checkWalletGoldenIdentity(wallet as WalletLike).balanced).toBe(true)

    // Admin approves risk event -> wallet updates and keeps golden identity balanced
    await resolveRiskEvent({ eventId: db.riskEvents[0].id, decision: 'approve', adminId: 'super_1' })
    expect(ledger.status).toBe('FROZEN')
    expect(wallet.frozenCny).toBeGreaterThan(0)
    expect(checkWalletGoldenIdentity(wallet as WalletLike).balanced).toBe(true)

    // C_INVITE never creates CommissionLedger cash rows
    db.users.set('inviter_c', { id: 'inviter_c', status: 'active', inviteCode: 'U9998887' })
    db.users.set('invitee_c', { id: 'invitee_c', status: 'active' })
    await bindAttributionOnSignup({ newUserId: 'invitee_c', manualCode: 'U9998887' })
    db.orders.set('ord_c', {
      id: 'ord_c',
      orderNo: 'LM_C_1',
      workspaceOwnerId: 'invitee_c',
      planCode: 'creator_monthly',
      orderKind: 'subscription_new',
      payableFen: 9900,
      status: 'settled',
    })
    const beforeLedgers = db.ledgers.length
    await handleOrderSettledForDistribution({
      orderId: 'ord_c',
      orderNo: 'LM_C_1',
      workspaceOwnerId: 'invitee_c',
      actorId: 'invitee_c',
      planCode: 'creator_monthly',
      orderKind: 'subscription_new',
      payableFen: 9900,
      referralCodeSnapshot: null,
      settledAt: new Date(),
    })
    expect(db.ledgers.length).toBe(beforeLedgers)
    expect(db.inviteGrants).toHaveLength(1)
    expect(db.balances.get('inviter_c')?.balance).toBe(3)
    expect(db.balances.get('invitee_c')?.balance).toBe(1)
  })

  it('Corner Case #10 & Zero-IDOR: banDealerAndVoidPending voids frozen commissions, stops new earn, preserves read-only audit', async () => {
    db.users.set('dealer_l1', { id: 'dealer_l1', status: 'active' })
    await ensureDealerProfileAndPrimaryCode('dealer_l1')
    db.ledgers.push({
      id: 'cl_frozen_1',
      dealerUserId: 'dealer_l1',
      orderId: 'o_1',
      status: 'FROZEN',
      amountCny: 20,
    })
    db.dealerWallets.set('dealer_l1', {
      dealerUserId: 'dealer_l1',
      frozenCny: 20,
      availableCny: 10,
      withdrawingCny: 0,
      totalEarnedCny: 30,
      totalWithdrawnCny: 0,
      totalConvertedToCreditsCny: 0,
      totalClawbackCny: 0,
    })

    await banDealerAndVoidPending('dealer_l1', '严重恶意刷单')
    const w = db.dealerWallets.get('dealer_l1')!
    expect(w.frozenCny).toBe(0)
    expect(w.totalEarnedCny).toBe(10)
    expect(checkWalletGoldenIdentity(w as WalletLike).balanced).toBe(true)

    // Zero-IDOR portal auth strictly blocks pure B2B admin and binds personal_user to read-only audit mode
    authState.sessionUser = {
      id: 'dealer_l1',
      actorId: 'dealer_l1',
      workspaceOwnerId: 'dealer_l1',
      role: 'admin',
      accountLayer: 'team_admin',
      billingOrigin: 'b2b_managed',
      status: 'active',
    }
    await expect(requireDealerPortalAuth()).rejects.toMatchObject({ code: 'FORBIDDEN' })

    authState.sessionUser = {
      id: 'dealer_l1',
      actorId: 'dealer_l1',
      workspaceOwnerId: 'dealer_l1',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      status: 'active',
    }
    const ctx = await requireDealerPortalAuth()
    expect('dealerUserId' in ctx && ctx.dealerUserId).toBe('dealer_l1')
    expect('isReadOnly' in ctx && ctx.isReadOnly).toBe(true)
    expect(() => assertActiveDealerWriteAccess(ctx as any)).toThrow()
  })
})
