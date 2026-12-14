import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const authState = vi.hoisted(() => ({
  role: 'super_admin' as string,
  opsScopes: [] as string[],
  userId: 'ops_user_1',
}))

vi.mock('@/lib/api-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-auth')>()
  return {
    ...actual,
    requireSuperAdminAuth: vi.fn(async () => ({
      session: {
        user: {
          id: 'super_1',
          actorId: 'super_1',
          role: 'super_admin',
          accountLayer: 'platform_admin',
          billingOrigin: 'platform',
        },
      },
    })),
    requireOpsAuth: vi.fn(async () => ({
      session: {
        user: {
          id: authState.userId,
          actorId: authState.userId,
          role: 'personal',
          accountLayer: 'personal_user',
          billingOrigin: 'self_serve',
          opsScopes: authState.opsScopes,
        },
      },
      operatorUserId: authState.userId,
    })),
  }
})

import {
  SIGNUP_TRIAL_POLICY,
  deriveAccountHierarchy,
  getPartnerEnrollmentMode,
  hasOpsScope,
  isPersonalUserAccount,
  isPureB2bAdminAccount,
  canAccessTeamWorkspaceManagement,
} from '@/lib/account/hierarchy'
import { assertNotSelfOpsTarget } from '@/lib/api-auth'

describe('v3.1 Account Hierarchy, Pure :8080 Admin & Dedicated /ops/distribution Guards', () => {
  it('enforces 4-layer hierarchy predicates, zero self-approval (CC-14), and default invite_or_apply mode', () => {
    expect(SIGNUP_TRIAL_POLICY.baseTrialPoints).toBe(300)
    expect(SIGNUP_TRIAL_POLICY.referralExtraPoints).toBe(0)
    expect(getPartnerEnrollmentMode({})).toBe('invite_or_apply')
    expect(getPartnerEnrollmentMode({ PARTNER_ENROLLMENT_MODE: 'open_self_serve' })).toBe('open_self_serve')

    const personal = deriveAccountHierarchy({ role: 'personal', phoneHash: 'hash_1', workspaceMode: 'personal' })
    expect(personal).toEqual({ accountLayer: 'personal_user', billingOrigin: 'self_serve' })
    expect(isPersonalUserAccount({ role: 'personal', ...personal })).toBe(true)
    expect(isPureB2bAdminAccount({ role: 'personal', ...personal })).toBe(false)
    expect(canAccessTeamWorkspaceManagement({ role: 'personal', ...personal, workspaceMode: 'personal', workspaceSeatLimit: 1 })).toBe(false)
    expect(canAccessTeamWorkspaceManagement({ role: 'personal', ...personal, workspaceMode: 'team', workspaceSeatLimit: 5 })).toBe(true)

    const b2b = deriveAccountHierarchy({ role: 'admin', parentAccountId: 'super_1', workspaceMode: 'team' })
    expect(b2b).toEqual({ accountLayer: 'team_admin', billingOrigin: 'b2b_managed' })
    expect(isPureB2bAdminAccount({ role: 'admin', ...b2b })).toBe(true)
    expect(isPersonalUserAccount({ role: 'admin', ...b2b })).toBe(false)

    // CC-14: zero self-approval
    const blocked = assertNotSelfOpsTarget('ops_1', 'ops_1')
    expect(blocked).not.toBeNull()
    expect(blocked?.status).toBe(403)
    expect(assertNotSelfOpsTarget('ops_1', 'dealer_2')).toBeNull()

    expect(hasOpsScope({ opsScopes: ['distribution_ops'] }, 'distribution_ops')).toBe(true)
    expect(hasOpsScope({ opsScopes: [] }, 'distribution_ops')).toBe(false)
  })

  it('keeps :8080 Platform Admin completely pure without distribution nav or C2C personal accounts tab (CC-15)', () => {
    const adminShell = fs.readFileSync(path.join(process.cwd(), 'src/components/admin/PlatformAdminShell.tsx'), 'utf8')
    const adminAccounts = fs.readFileSync(path.join(process.cwd(), 'src/components/admin/PlatformAdminAccountsClient.tsx'), 'utf8')
    expect(adminShell).not.toContain("key: 'distribution'")
    expect(adminShell).not.toContain('分销与合伙人')
    expect(adminAccounts).not.toContain('AdminPersonalAccountsPanel')
    expect(adminAccounts).not.toContain('个人版用户（C2C 裂变）')
    expect(adminAccounts).toContain('运营专员授权')
  })

  it('returns 410 Gone from deprecated /api/admin/distribution/* endpoints (CC-15)', async () => {
    const { GET: overviewGet } = await import('@/app/api/admin/distribution/overview/route')
    const { GET: dealersGet } = await import('@/app/api/admin/distribution/dealers/route')
    const { PATCH: dealerPatch } = await import('@/app/api/admin/distribution/dealers/[userId]/route')
    const { GET: payoutsGet, PATCH: payoutsPatch } = await import('@/app/api/admin/distribution/payouts/route')
    const { GET: riskGet } = await import('@/app/api/admin/distribution/risk-events/route')
    const { PATCH: riskPatch } = await import('@/app/api/admin/distribution/risk-events/[id]/route')

    const req = new NextRequest('http://localhost:8080/api/admin/distribution/overview')
    for (const handler of [overviewGet, dealersGet, dealerPatch, payoutsGet, payoutsPatch, riskGet, riskPatch]) {
      const res = await handler(req, { params: Promise.resolve({ userId: 'u1', id: 'e1' }) } as never)
      expect(res.status).toBe(410)
      const json = (await res.json()) as { code?: string; migrateTo?: string }
      expect(json.code).toBe('DEPRECATED_ROUTE')
      expect(json.migrateTo).toContain('/api/ops/distribution/')
    }
  })

  it('blocks self-approval inside /api/ops/distribution/dealers/[userId] PATCH (CC-14)', async () => {
    authState.userId = 'ops_self_1'
    authState.opsScopes = ['distribution_ops']
    const { PATCH } = await import('@/app/api/ops/distribution/dealers/[userId]/route')
    const req = new NextRequest('http://localhost:3000/api/ops/distribution/dealers/ops_self_1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set_level', level: 'L3' }),
    })
    const res = await PATCH(req, { params: Promise.resolve({ userId: 'ops_self_1' }) } as never)
    expect(res.status).toBe(403)
  })
})
