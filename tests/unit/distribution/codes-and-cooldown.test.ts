import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  users: new Map<string, Row>(),
  dealerProfiles: new Map<string, Row>(),
  dealerWallets: new Map<string, Row>(),
  referralCodes: [] as Row[],
  idSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const applyInc = (obj: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in v) {
        obj[k] = (obj[k] || 0) + (v as { increment: number }).increment
      } else if (v && typeof v === 'object' && 'decrement' in v) {
        obj[k] = (obj[k] || 0) - (v as { decrement: number }).decrement
      } else {
        obj[k] = v
      }
    }
  }

  const tx = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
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
    dealerProfile: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => db.dealerProfiles.get(where.userId) || null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `dp_${db.idSeq++}`, createdAt: new Date(), updatedAt: new Date(), ...data }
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
      upsert: vi.fn(async ({ where, create, update }: { where: { dealerUserId: string }; create: Row; update: Row }) => {
        const existing = db.dealerWallets.get(where.dealerUserId)
        if (!existing) {
          const rec: Row = {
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
          db.dealerWallets.set(rec.dealerUserId, rec)
          return rec
        }
        applyInc(existing, update)
        return existing
      }),
    },
    referralCode: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        return db.referralCodes.find((c) => {
          if (where.id && c.id !== where.id) return false
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) return false
          if (where.primaryLockKey && c.primaryLockKey !== where.primaryLockKey) return false
          if (where.reservedCode && c.reservedCode !== where.reservedCode) return false
          if (where.purpose && c.purpose !== where.purpose) return false
          if (where.isPrimary !== undefined && c.isPrimary !== where.isPrimary) return false
          if (where.status && c.status !== where.status) return false
          return true
        }) || null
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        return db.referralCodes.filter((c) => {
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) return false
          if (where.OR) {
            const matched = (where.OR as Row[]).some((branch) => {
              if (branch.status && c.status !== branch.status) return false
              if (branch.cooldownUntil?.gt) {
                return c.cooldownUntil != null && c.cooldownUntil.getTime() > branch.cooldownUntil.gt.getTime()
              }
              return true
            })
            if (!matched) return false
          }
          return true
        })
      }),
      count: vi.fn(async ({ where }: { where: Row }) => {
        return db.referralCodes.filter((c) => {
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) return false
          if (where.isPrimary !== undefined && c.isPrimary !== where.isPrimary) return false
          if (where.createdAt?.gte && c.createdAt.getTime() < where.createdAt.gte.getTime()) return false
          return true
        }).length
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        if (data.reservedCode && db.referralCodes.some((c) => c.reservedCode === data.reservedCode)) {
          throw new Prisma.PrismaClientKnownRequestError('Duplicate reservedCode', { code: 'P2002', clientVersion: '6.19.2' })
        }
        const rec = { id: `rc_${db.idSeq++}`, createdAt: new Date(), updatedAt: new Date(), usedRedemptions: 0, ...data }
        db.referralCodes.push(rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = db.referralCodes.find((c) => c.id === where.id)!
        if (data.reservedCode && db.referralCodes.some((c) => c.id !== where.id && c.reservedCode === data.reservedCode)) {
          throw new Prisma.PrismaClientKnownRequestError('Duplicate reservedCode', { code: 'P2002', clientVersion: '6.19.2' })
        }
        applyInc(row, data)
        return row
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0
        for (const c of db.referralCodes) {
          if (where.status && c.status !== where.status) continue
          if (where.cooldownUntil?.lte && (!c.cooldownUntil || c.cooldownUntil.getTime() > where.cooldownUntil.lte.getTime())) continue
          if (where.reservedCode?.not === null && c.reservedCode == null) continue
          applyInc(c, data)
          count += 1
        }
        return { count }
      }),
    },
  }

  return {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/redis', () => ({ redis: { status: 'end' } }))

import { MAX_COMMISSION_DEPTH, validateVanityCode } from '@/lib/distribution/constants'
import {
  _resetCodeMemoryCachesForTest,
  archiveExpiredCooldownCodes,
  disableReferralCode,
  ensureDealerProfileAndPrimaryCode,
  mintReferralCode,
  reserveRedemptionSlot,
  resolveActiveReferralCode,
} from '@/lib/distribution/codes'

describe('Phase 2: Self-Service Code Quotas, Reserved Namespaces & 90d Cooldown', () => {
  beforeEach(() => {
    db.users.clear()
    db.dealerProfiles.clear()
    db.dealerWallets.clear()
    db.referralCodes = []
    db.idSeq = 1
    _resetCodeMemoryCachesForTest()
  })

  it('enforces statutory MAX_COMMISSION_DEPTH=2 and protects M/C/P/T/U/R/S 8-char & reserved vanity names', () => {
    expect(MAX_COMMISSION_DEPTH).toBe(2)
    expect(validateVanityCode('R2345678').ok).toBe(false)
    expect(validateVanityCode('U2345678').ok).toBe(false)
    expect(validateVanityCode('S2345678').ok).toBe(false)
    expect(validateVanityCode('M2345678').ok).toBe(false)
    expect(validateVanityCode('C2345678').ok).toBe(false)
    expect(validateVanityCode('P2345678').ok).toBe(false)
    expect(validateVanityCode('T2345678').ok).toBe(false)
    expect(validateVanityCode('ADMIN').ok).toBe(false)
    expect(validateVanityCode('LANMIAO').ok).toBe(false)
    expect(validateVanityCode('vip888')).toEqual({ ok: true, code: 'VIP888' })
  })

  it('upgrades user M share code in-place on dealer enrollment and routes legacy U code to DEALER_REF (CC-02)', async () => {
    db.users.set('teacher_m', { id: 'teacher_m', status: 'active', inviteCode: 'M2345678' })
    const { primaryCode } = await ensureDealerProfileAndPrimaryCode('teacher_m')
    expect(primaryCode?.code).toBe('M2345678')
    const resolvedM = await resolveActiveReferralCode('M2345678')
    expect(resolvedM?.track).toBe('DEALER_REF')
    expect(resolvedM?.dealerUserId).toBe('teacher_m')
    expect(resolvedM?.discountBps).toBe(500)

    // Legacy dealer with old U inviteCode on PPT + separate R primary ReferralCode still resolves to DEALER_REF (CC-02)
    db.users.set('legacy_dealer', { id: 'legacy_dealer', status: 'active', inviteCode: 'U2345678' })
    db.dealerProfiles.set('legacy_dealer', { id: 'dp_legacy', userId: 'legacy_dealer', level: 'L1', status: 'active' })
    db.referralCodes.push({
      id: 'rc_legacy_r',
      code: 'R2345678',
      reservedCode: 'R2345678',
      dealerUserId: 'legacy_dealer',
      purpose: 'CUSTOMER_REF',
      isPrimary: true,
      discountBps: 500,
      status: 'active',
    })
    const resolvedU = await resolveActiveReferralCode('U2345678')
    expect(resolvedU?.track).toBe('DEALER_REF')
    expect(resolvedU?.dealerUserId).toBe('legacy_dealer')
    expect(resolvedU?.referralCodeId).toBe('rc_legacy_r')
  })

  it('enforces L1 max 3 active/cooldown codes, rate limit, primary disable protection & enterprise 4-check guard', async () => {
    await ensureDealerProfileAndPrimaryCode('dealer_1')
    expect(db.referralCodes).toHaveLength(1)
    expect(db.referralCodes[0].isPrimary).toBe(true)

    // Cannot disable primary code
    await expect(disableReferralCode('dealer_1', db.referralCodes[0].id)).rejects.toMatchObject({
      code: 'CONFLICT',
    })

    // Cannot mint vanity on L1
    await expect(mintReferralCode('dealer_1', { vanityCode: 'CREATOR88' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })

    // Cannot mint RECRUIT_SUB_DEALER when individual
    await expect(mintReferralCode('dealer_1', { purpose: 'RECRUIT_SUB_DEALER' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })

    // Reset rate-limit counter so quota exhaustion is verified independently
    _resetCodeMemoryCachesForTest()

    // Mint 2 more active codes (total 3 = L1 cap)
    await mintReferralCode('dealer_1', { label: 'B站' })
    await mintReferralCode('dealer_1', { label: '抖音' })

    // 4th hits quota (clear rate limit cache first)
    _resetCodeMemoryCachesForTest()
    await expect(mintReferralCode('dealer_1', { label: '小红书' })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('enforces 90d cooldown retention on disable, lazy release on day 91, and ignores archived codes', async () => {
    await ensureDealerProfileAndPrimaryCode('dealer_l2')
    const profile = db.dealerProfiles.get('dealer_l2')!
    profile.level = 'L2'
    profile.entityType = 'enterprise'
    profile.contractSignedAt = new Date('2026-01-01T00:00:00Z')

    // Also test RECRUIT_SUB_DEALER passes all 4 enterprise checks (v3.1 mints P-prefix channel invite codes)
    const recruit = await mintReferralCode('dealer_l2', { purpose: 'RECRUIT_SUB_DEALER' })
    expect(recruit.code.startsWith('P')).toBe(true)

    const t0 = new Date('2026-01-10T00:00:00Z')
    const vanity = await mintReferralCode('dealer_l2', { vanityCode: 'DRAMA88', discountBps: 500 }, t0)
    expect(vanity.reservedCode).toBe('DRAMA88')

    // Disable at day 0 -> enters 90-day cooldown, keeping reservedCode!
    await disableReferralCode('dealer_l2', vanity.id, t0)
    expect(vanity.status).toBe('disabled')
    expect(vanity.reservedCode).toBe('DRAMA88')

    // Archived/disabled code does NOT resolve
    expect(await resolveActiveReferralCode('DRAMA88', t0)).toBeNull()

    // Another dealer cannot steal DRAMA88 at day 89
    await ensureDealerProfileAndPrimaryCode('dealer_other')
    db.dealerProfiles.get('dealer_other')!.level = 'L2'
    const day89 = new Date(t0.getTime() + 89 * 86_400_000)
    await expect(mintReferralCode('dealer_other', { vanityCode: 'DRAMA88' }, day89)).rejects.toMatchObject({
      code: 'CONFLICT',
    })

    // At day 91, lazy release inside Serializable tx archives old code & mints DRAMA88 cleanly
    const day91 = new Date(t0.getTime() + 91 * 86_400_000)
    const reclaimed = await mintReferralCode('dealer_other', { vanityCode: 'DRAMA88' }, day91)
    expect(reclaimed.reservedCode).toBe('DRAMA88')
    expect(vanity.status).toBe('archived')
    expect(vanity.reservedCode).toBeNull()

    // Cron cleanup test
    await archiveExpiredCooldownCodes(day91)
  })

  it('gracefully falls back to dealer primary code when campaign code expires or reaches maxRedemptions cap', async () => {
    const { primaryCode } = await ensureDealerProfileAndPrimaryCode('dealer_cap')
    db.dealerProfiles.get('dealer_cap')!.level = 'L2'
    const limited = await mintReferralCode('dealer_cap', {
      label: '限量首发',
      maxRedemptions: 1,
      discountBps: 500,
    })

    // First visitor resolves campaign code
    const res1 = await resolveActiveReferralCode(limited.code)
    expect(res1?.code).toBe(limited.code)
    expect(res1?.fallbackUsed).toBe(false)

    // Reserve pending slot -> saturates capacity
    await reserveRedemptionSlot(limited.id, 'LM_ORDER_1')
    const res2 = await resolveActiveReferralCode(limited.code)
    expect(res2?.code).toBe(primaryCode!.code)
    expect(res2?.fallbackUsed).toBe(true)
    expect(res2?.fallbackReason).toBe('CAMPAIGN_CAP_REACHED')
  })
})
