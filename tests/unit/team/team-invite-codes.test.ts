import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  users: new Map<string, Row>(),
  teamProfiles: new Map<string, Row>(),
  teamInviteCodes: new Map<string, Row>(),
  balances: new Map<string, Row>(),
  lockQueries: [] as string[],
  idSeq: 1,
}))

const prismaMock = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(async (sqlObj: { strings?: readonly string[] }) => {
      db.lockQueries.push((sqlObj?.strings || []).join(' '))
      return [{ id: 'locked' }]
    }),
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; name?: string } }) => {
        if (where.id) return db.users.get(where.id) || null
        if (where.name) {
          for (const u of db.users.values()) {
            if (u.name === where.name) return u
          }
        }
        return null
      }),
      count: vi.fn(async ({ where }: { where: Row }) => {
        let count = 0
        for (const u of db.users.values()) {
          if (where.workspaceOwnerId && u.workspaceOwnerId !== where.workspaceOwnerId) continue
          if (where.id?.not && u.id === where.id.not) continue
          if (where.status?.not && u.status === where.status.not) continue
          count += 1
        }
        return count
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec = { id: `member_${db.idSeq++}`, createdAt: new Date(), updatedAt: new Date(), ...data }
        db.users.set(rec.id, rec)
        return rec
      }),
    },
    workspaceTeamProfile: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => db.teamProfiles.get(where.userId) || null),
    },
    teamInviteCode: {
      findUnique: vi.fn(async ({ where }: { where: { code?: string; id?: string } }) => {
        if (where.code) return db.teamInviteCodes.get(where.code) || null
        for (const row of db.teamInviteCodes.values()) {
          if (where.id && row.id === where.id) return row
        }
        return null
      }),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; workspaceOwnerId?: string } }) => {
        for (const row of db.teamInviteCodes.values()) {
          if (where.id && row.id !== where.id) continue
          if (where.workspaceOwnerId && row.workspaceOwnerId !== where.workspaceOwnerId) continue
          return row
        }
        return null
      }),
      findMany: vi.fn(async ({ where }: { where: { workspaceOwnerId?: string } }) => {
        return Array.from(db.teamInviteCodes.values()).filter(
          (row) => !where.workspaceOwnerId || row.workspaceOwnerId === where.workspaceOwnerId,
        )
      }),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const rec: Row = { id: `tic_${db.idSeq++}`, createdAt: new Date(), updatedAt: new Date(), ...data }
        db.teamInviteCodes.set(String(rec.code), rec)
        return rec
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        for (const row of db.teamInviteCodes.values()) {
          if (row.id === where.id) {
            Object.assign(row, data)
            return row
          }
        }
        throw new Error('not found')
      }),
    },
    userBalance: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        db.balances.set(data.userId, data)
        return data
      }),
    },
  }

  return {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

import {
  acceptTeamInviteCode,
  createTeamInviteCode,
  formatTeamInviteCode,
  normalizeTeamInviteCode,
  previewTeamInviteCode,
  revokeTeamInviteCode,
} from '@/lib/team/invite-codes'

describe('Team Invite Codes (T-prefix, zero distribution coupling, seat locking)', () => {
  beforeEach(() => {
    db.users.clear()
    db.teamProfiles.clear()
    db.teamInviteCodes.clear()
    db.balances.clear()
    db.lockQueries = []
    db.idSeq = 1
  })

  it('keeps team invite domain physically isolated from src/lib/distribution/*', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/team/invite-codes.ts'), 'utf8')
    expect(src).not.toMatch(/from\s+['"]@\/lib\/distribution/)
    expect(src).not.toContain('referralAttribution')
    expect(src).not.toContain('dealerProfile')
    expect(src).not.toContain('creditGrantBucket')
  })

  it('creates T-codes, accepts members with inherited billingOrigin, and enforces seatLimit + FOR UPDATE lock', async () => {
    db.users.set('owner_studio', {
      id: 'owner_studio',
      name: 'studio_owner',
      role: 'personal',
      accountLayer: 'personal_user',
      billingOrigin: 'self_serve',
      status: 'active',
    })
    // Seat limit = 2 (1 owner + 1 member slot)
    db.teamProfiles.set('owner_studio', {
      userId: 'owner_studio',
      displayName: '星辰短剧工作室',
      mode: 'team',
      seatLimit: 2,
      teamSeatsFrozen: false,
    })

    const created = await createTeamInviteCode({
      workspaceOwnerId: 'owner_studio',
      createdByUserId: 'owner_studio',
      label: '剪辑组',
      maxUses: 5,
      expiresInDays: 7,
      defaultPointMode: 'allocated',
    })
    expect(created.code).toMatch(/^T[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{7}$/)
    expect(formatTeamInviteCode(created.code)).toMatch(/^T-[A-Z0-9]{4}-[A-Z0-9]{3}$/)
    expect(normalizeTeamInviteCode(created.displayCode)).toBe(created.code)

    const preview1 = await previewTeamInviteCode(created.displayCode)
    expect(preview1.valid).toBe(true)
    if (preview1.valid) {
      expect(preview1.teamName).toBe('星辰短剧工作室')
      expect(preview1.remainingSeats).toBe(1)
    }

    // First member joins -> succeeds and inherits self_serve billingOrigin, accountLayer = team_member, no inviteCode
    const joined = await acceptTeamInviteCode({
      rawCode: created.displayCode,
      username: 'editor_alice',
      password: 'Password123!',
    })
    expect(joined.user.accountLayer).toBe('team_member')
    expect(joined.user.billingOrigin).toBe('self_serve')
    expect(joined.user.workspaceOwnerId).toBe('owner_studio')
    expect(db.users.get(joined.user.id)?.inviteCode).toBeNull()
    expect(db.users.get(joined.user.id)?.passwordChangeRequired).toBe(false)
    expect(db.balances.get(joined.user.id)?.balance).toBe(0)
    expect(db.lockQueries.some((q) => q.includes('team_invite_codes') && q.includes('FOR UPDATE'))).toBe(true)
    expect(db.lockQueries.some((q) => q.includes('workspace_team_profiles') && q.includes('FOR UPDATE'))).toBe(true)

    // Second member hits seatLimit=2 -> rejected with TEAM_SEAT_LIMIT_REACHED
    await expect(
      acceptTeamInviteCode({
        rawCode: created.code,
        username: 'editor_bob',
        password: 'Password123!',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'TEAM_SEAT_LIMIT_REACHED' }),
    })
  })

  it('blocks frozen teams and revoked invite codes', async () => {
    db.users.set('owner_b2b', {
      id: 'owner_b2b',
      name: 'b2b_admin',
      role: 'admin',
      accountLayer: 'team_admin',
      billingOrigin: 'b2b_managed',
      status: 'active',
    })
    db.teamProfiles.set('owner_b2b', {
      userId: 'owner_b2b',
      displayName: '蓝海影业',
      mode: 'team',
      seatLimit: 10,
      teamSeatsFrozen: false,
    })

    const created = await createTeamInviteCode({
      workspaceOwnerId: 'owner_b2b',
      createdByUserId: 'owner_b2b',
      maxUses: 2,
    })

    // Freeze seats -> preview invalid & accept blocked
    db.teamProfiles.get('owner_b2b')!.teamSeatsFrozen = true
    const frozenPreview = await previewTeamInviteCode(created.code)
    expect(frozenPreview.valid).toBe(false)
    await expect(
      acceptTeamInviteCode({ rawCode: created.code, username: 'm_frozen', password: 'Password123!' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      details: expect.objectContaining({ code: 'TEAM_SUBSCRIPTION_EXPIRED' }),
    })

    // Unfreeze then revoke -> blocked
    db.teamProfiles.get('owner_b2b')!.teamSeatsFrozen = false
    await revokeTeamInviteCode('owner_b2b', created.id)
    await expect(
      acceptTeamInviteCode({ rawCode: created.code, username: 'm_revoked', password: 'Password123!' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: expect.objectContaining({ code: 'TEAM_INVITE_INVALID' }),
    })
  })
})
