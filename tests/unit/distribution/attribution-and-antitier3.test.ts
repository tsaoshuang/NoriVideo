import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  users: new Map<string, Row>(),
  dealerProfiles: new Map<string, Row>(),
  dealerWallets: new Map<string, Row>(),
  referralCodes: [] as Row[],
  attributions: new Map<string, Row>(),
  audits: [] as Row[],
  identityLinks: new Map<string, Row>(),
  dailyStats: new Map<string, Row>(),
  clicks: [] as Row[],
  idSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const applyInc = (obj: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in v) {
        obj[k] = (obj[k] || 0) + (v as { increment: number }).increment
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
      count: vi.fn(async ({ where }: { where: { parentDealerUserId?: string } }) => {
        let count = 0
        for (const p of db.dealerProfiles.values()) {
          if (where.parentDealerUserId && p.parentDealerUserId === where.parentDealerUserId) count += 1
        }
        return count
      }),
    },
    dealerWallet: {
      upsert: vi.fn(async ({ where, create }: { where: { dealerUserId: string }; create: Row }) => {
        const existing = db.dealerWallets.get(where.dealerUserId)
        if (existing) return existing
        const rec: Row = { id: `dw_${db.idSeq++}`, ...create }
        db.dealerWallets.set(rec.dealerUserId, rec)
        return rec
      }),
    },
    referralCode: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        return db.referralCodes.find((c) => {
          if (where.id && c.id !== where.id) return false
          if (where.dealerUserId && c.dealerUserId !== where.dealerUserId) return false
          if (where.primaryLockKey && c.primaryLockKey !== where.primaryLockKey) return false
          if (where.reservedCode && c.reservedCode !== where.reservedCode) return false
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
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.referralCodes.find((c) => c.id === where.id) || null),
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
    },
    referralClickEvent: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `clk_${db.idSeq++}`, ...data }
        db.clicks.push(rec)
        return rec
      }),
    },
    referralCodeDailyStat: {
      upsert: vi.fn(async ({ where, create, update }: { where: { referralCodeId_statDate: { referralCodeId: string; statDate: string } }; create: Row; update: Row }) => {
        const key = `${where.referralCodeId_statDate.referralCodeId}:${where.referralCodeId_statDate.statDate}`
        const existing = db.dailyStats.get(key)
        if (!existing) {
          const rec = { id: `ds_${db.idSeq++}`, ...create }
          db.dailyStats.set(key, rec)
          return rec
        }
        applyInc(existing, update)
        return existing
      }),
    },
    accountIdentityLink: {
      findUnique: vi.fn(async ({ where }: { where: { userIdA_userIdB: { userIdA: string; userIdB: string } } }) => {
        const key = `${where.userIdA_userIdB.userIdA}:${where.userIdA_userIdB.userIdB}`
        return db.identityLinks.get(key) || null
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { userIdA_userIdB: { userIdA: string; userIdB: string } }; create: Row; update: Row }) => {
        const key = `${where.userIdA_userIdB.userIdA}:${where.userIdA_userIdB.userIdB}`
        const existing = db.identityLinks.get(key)
        if (!existing) {
          const rec = { id: `il_${db.idSeq++}`, createdAt: new Date(), ...create }
          db.identityLinks.set(key, rec)
          return rec
        }
        Object.assign(existing, update)
        return existing
      }),
    },
    referralAttribution: {
      findUnique: vi.fn(async ({ where }: { where: { referredUserId: string } }) => db.attributions.get(where.referredUserId) || null),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `att_${db.idSeq++}`, paidOrderCount: 0, totalPaidFen: 0, totalCommissionCny: 0, studioUpgradeBoostUsed: false, ...data }
        db.attributions.set(rec.referredUserId, rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        for (const rec of db.attributions.values()) {
          if (rec.id === where.id) {
            applyInc(rec, data)
            return rec
          }
        }
        return null
      }),
    },
    referralAttributionAudit: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `aud_${db.idSeq++}`, createdAt: new Date(), ...data }
        db.audits.push(rec)
        return rec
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

import { ensureDealerProfileAndPrimaryCode, mintReferralCode } from '@/lib/distribution/codes'
import {
  _resetAttributionMemoryCachesForTest,
  bindAttributionOnSignup,
  bindOrOverrideAttributionBeforePayment,
  hasActiveIdentityLink,
  recruitSubDealer,
  touchReferralClick,
} from '@/lib/distribution/attribution'

describe('Phase 2: Multi-Touch Attribution, Identity Links & Anti-Tier-3 Dual Lock', () => {
  beforeEach(() => {
    db.users.clear()
    db.dealerProfiles.clear()
    db.dealerWallets.clear()
    db.referralCodes = []
    db.attributions.clear()
    db.audits = []
    db.identityLinks.clear()
    db.dailyStats.clear()
    db.clicks = []
    db.idSeq = 1
    _resetAttributionMemoryCachesForTest()
  })

  it('Corner Case #3: personal_from_member writes 180d AccountIdentityLink & drops team referral cookie', async () => {
    db.users.set('b2b_boss', { id: 'b2b_boss', status: 'active' })
    const { primaryCode } = await ensureDealerProfileAndPrimaryCode('b2b_boss')

    const touch = await touchReferralClick({ code: primaryCode!.code, visitorId: 'vis_1' })
    expect(touch.valid).toBe(true)

    const res = await bindAttributionOnSignup({
      newUserId: 'member_new_personal',
      cookieToken: touch.cookieValue,
      intent: 'personal_from_member',
      previousWorkspaceOwnerId: 'b2b_boss',
      previousSessionUserId: 'b2b_member_old',
    })

    expect(res.droppedTeamCookie).toBe(true)
    expect(res.bound).toBe(false)
    expect(await hasActiveIdentityLink('member_new_personal', 'b2b_boss')).toBe(true)
    expect(db.audits.some((a) => a.action === 'drop_team_cookie')).toBe(true)

    // Subsequent checkout attempt using the former boss's code must be rejected due to 180d link
    await expect(
      bindOrOverrideAttributionBeforePayment({ userId: 'member_new_personal', rawCode: primaryCode!.code }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('Corner Case #8 & #9: protects manual signup code, permits 1 URL override within 7d, preserves C_INVITE track', async () => {
    db.users.set('friend_c', { id: 'friend_c', status: 'active', inviteCode: 'U234567A' })
    const { primaryCode: dealerB } = await ensureDealerProfileAndPrimaryCode('dealer_b')
    const { primaryCode: dealerD } = await ensureDealerProfileAndPrimaryCode('dealer_d')

    // Case A: Manual invite code protects C_INVITE from overwrite
    await bindAttributionOnSignup({ newUserId: 'buyer_manual', manualCode: 'U234567A' })
    expect(db.attributions.get('buyer_manual')?.track).toBe('C_INVITE')
    expect(db.attributions.get('buyer_manual')?.sourceKind).toBe('signup_manual')

    await expect(
      bindOrOverrideAttributionBeforePayment({ userId: 'buyer_manual', rawCode: dealerB!.code }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Even if Friend C later becomes a Dealer, buyer_manual's snapshot track stays C_INVITE!
    await ensureDealerProfileAndPrimaryCode('friend_c')
    expect(db.attributions.get('buyer_manual')?.track).toBe('C_INVITE')

    // Case B: URL cookie bind permits 1-time override within 7 days, then blocks second override
    const t0 = new Date('2026-02-01T00:00:00Z')
    const touch = await touchReferralClick({ code: dealerB!.code, visitorId: 'vis_url', now: t0 })
    await bindAttributionOnSignup({ newUserId: 'buyer_url', cookieToken: touch.cookieValue, now: t0 })
    expect(db.attributions.get('buyer_url')?.sourceKind).toBe('signup_url')

    const day3 = new Date(t0.getTime() + 3 * 86_400_000)
    const overrideRes = await bindOrOverrideAttributionBeforePayment({
      userId: 'buyer_url',
      rawCode: dealerD!.code,
      now: day3,
    })
    expect(overrideRes.overridden).toBe(true)
    expect(overrideRes.attribution.dealerUserId).toBe('dealer_d')

    // 2nd override rejected
    await expect(
      bindOrOverrideAttributionBeforePayment({ userId: 'buyer_url', rawCode: dealerB!.code, now: day3 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('Corner Case #14: enforces ordered dual-row FOR UPDATE lock and makes tier-3 tree impossible', async () => {
    // Enterprise A signs contract at L2
    await ensureDealerProfileAndPrimaryCode('ent_a')
    const profA = db.dealerProfiles.get('ent_a')!
    profA.level = 'L2'
    profA.entityType = 'enterprise'
    profA.contractSignedAt = new Date('2026-01-01T00:00:00Z')
    const sCodeA = await mintReferralCode('ent_a', { purpose: 'RECRUIT_SUB_DEALER' })

    // B binds under Enterprise A cleanly -> A(tier 2) -> B(tier 1) -> Customer (MAX_DEPTH=2)
    const bindRes = await recruitSubDealer({ applicantUserId: 'dealer_b', recruitCode: sCodeA.code })
    expect(bindRes.recruiterUserId).toBe('ent_a')
    expect(prismaMock.$queryRaw).toHaveBeenCalled()

    // Now even if someone erroneously forged an S-code under B or B tried to recruit C as enterprise, block!
    const profB = db.dealerProfiles.get('dealer_b')!
    profB.level = 'L2'
    profB.entityType = 'enterprise'
    profB.contractSignedAt = new Date('2026-01-02T00:00:00Z')
    // B has parentDealerUserId='ent_a', so B is NOT enterpriseRecruitEligible and cannot create a 3rd tier!
    await expect(mintReferralCode('dealer_b', { purpose: 'RECRUIT_SUB_DEALER' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })

    // Also Enterprise C that already has sub-dealers cannot itself bind as sub-dealer under Enterprise A!
    await ensureDealerProfileAndPrimaryCode('ent_c')
    const profC = db.dealerProfiles.get('ent_c')!
    profC.level = 'L2'
    profC.entityType = 'enterprise'
    profC.contractSignedAt = new Date('2026-01-01T00:00:00Z')
    await expect(recruitSubDealer({ applicantUserId: 'ent_c', recruitCode: sCodeA.code })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })
})
