// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetchMock, notifyMock, copyMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  notifyMock: vi.fn(),
  copyMock: vi.fn(async () => true),
}))

vi.mock('next-intl', () => ({
  useLocale: () => 'zh',
}))

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useScreencastCleanMode: () => [false, vi.fn()] as const,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
  Check: () => null,
  Clock3: () => null,
  Copy: () => null,
  EyeOff: () => null,
  KeyRound: () => null,
  Pause: () => null,
  Play: () => null,
  Plus: () => null,
  ShieldCheck: () => null,
}))

vi.mock('@/components/admin/PlatformAdminShell', () => ({
  AdminAlert: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: apiFetchMock,
}))

vi.mock('@/lib/ui/feedback', () => ({
  notify: notifyMock,
}))

vi.mock('@/lib/ui/clipboard', () => ({
  copyTextToClipboard: copyMock,
}))

vi.mock('@/lib/ui/screencast-mode', () => ({
  useScreencastCleanMode: () => [false, vi.fn()] as const,
}))

import { FixedInviteCodeCard } from '@/components/invites/FixedInviteCodeCard'
import { InviteIssuerPortalClient } from '@/components/invites/InviteIssuerPortalClient'
import { PlatformAdminAccessCodesCard } from '@/components/admin/PlatformAdminAccessCodesCard'

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Fixed Invite Portal double-submit prevention & Admin ledger + redemption panel', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('displays 1 fixed reusable invite code, prevents duplicate PATCH /api/invites/codes, and passes userId/redemptionId for usage drilldown', async () => {
    let patchCallCount = 0
    const patchBodies: Array<Record<string, unknown>> = []
    const requestedUrls: string[] = []
    let resolvePatch!: (res: Response) => void

    const baseFixedCode = {
      id: 'fc-1',
      code: 'LMFIXED88',
      label: '第12期训练营',
      status: 'active',
      maxUses: 100,
      usedCount: 1,
      bonusPoints: 300,
      expiresAt: null,
      isExpired: false,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      const url = String(urlRaw)
      requestedUrls.push(url)
      if (url.startsWith('/api/invites/overview')) {
        return Promise.resolve(jsonResponse({
          overview: {
            canIssue: true,
            issuerName: '测试讲师',
            quota: 100,
            remainingQuota: 99,
            defaultBonusPoints: 300,
            fixedCode: baseFixedCode,
            range: 'month',
            totalIssued: 1,
            redeemedCount: 1,
            activeUnusedCount: 0,
            disabledCount: 0,
            totalConsumedPoints: 500,
            totalConsumedCny: 5,
            periodConsumedPoints: 200,
            periodConsumedCny: 2,
            totalPaidCny: 98,
            totalPaidOrders: 1,
            totalRemainingPoints: 800,
          },
        }))
      }
      if (url.startsWith('/api/invites/codes?')) {
        return Promise.resolve(jsonResponse({
          fixedCode: baseFixedCode,
          items: [
            {
              id: 'redemp-1',
              redemptionId: 'redemp-1',
              codeId: 'fc-1',
              code: 'LMFIXED88',
              label: '第12期训练营',
              status: 'redeemed',
              bonusPoints: 300,
              createdAt: '2026-12-02T00:00:00Z',
              expiresAt: null,
              redeemedAt: '2026-12-02T08:00:00Z',
              redeemedByUserId: 'stu-1',
              invitedAccount: {
                userId: 'stu-1',
                nicknameMasked: '学员_小明',
                phoneMasked: '138****8888',
                membershipTier: 'free',
                remainingPoints: 800,
                totalConsumedPoints: 500,
                totalConsumedCny: 5,
                periodConsumedPoints: 200,
                periodConsumedCny: 2,
                totalPaidCny: 98,
                paidOrderCount: 1,
                registeredAt: '2026-12-02T08:00:00Z',
                lastActiveAt: '2026-12-05T10:00:00Z',
              },
            },
          ],
          total: 1,
        }))
      }
      if (url === '/api/invites/codes' && init?.method === 'PATCH') {
        patchCallCount += 1
        patchBodies.push(JSON.parse(String(init.body || '{}')) as Record<string, unknown>)
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve
        })
      }
      if (url.startsWith('/api/invites/codes/fc-1/usage')) {
        return Promise.resolve(jsonResponse({
          code: { id: 'fc-1', code: 'LMFIXED88', label: '第12期训练营', status: 'active', redeemedAt: '2026-12-02T08:00:00Z' },
          account: {
            userId: 'stu-1',
            nicknameMasked: '学员_小明',
            phoneMasked: '138****8888',
            membershipTier: 'free',
            remainingPoints: 800,
            totalConsumedPoints: 500,
            totalConsumedCny: 5,
            periodConsumedPoints: 200,
            periodConsumedCny: 2,
            totalPaidCny: 98,
            paidOrderCount: 1,
            registeredAt: '2026-12-02T08:00:00Z',
            lastActiveAt: null,
          },
          byType: [{ category: 'video', costCny: 5, points: 500, count: 3 }],
          dailyTrend: [{ date: '2026-12-05', costCny: 2, points: 200 }],
        }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<InviteIssuerPortalClient />)
    })
    await flushUi()

    expect(container.querySelector('[data-testid="fixed-invite-code-value"]')?.textContent).toBe('LMFIXED88')
    expect(container.querySelector('[data-testid="fixed-invite-link-preview"]')?.textContent).toContain('/zh/auth/signup?code=LMFIXED88')
    expect(container.textContent).toContain('学员_小明')

    // Click copy link
    const copyLinkBtn = container.querySelector('[data-testid="fixed-copy-link-btn"]') as HTMLButtonElement
    await act(async () => {
      copyLinkBtn.click()
    })
    expect(copyMock).toHaveBeenCalledWith(expect.stringContaining('/zh/auth/signup?code=LMFIXED88'))

    // Rapid double-click 7天 preset -> only 1 PATCH request sent
    const preset7dBtn = container.querySelector('[data-testid="fixed-preset-7d"]') as HTMLButtonElement
    await act(async () => {
      preset7dBtn.click()
      preset7dBtn.click()
    })
    expect(patchCallCount).toBe(1)
    expect(patchBodies[0]).toEqual({ expiresInDays: 7 })

    await act(async () => {
      resolvePatch(jsonResponse({
        success: true,
        fixedCode: { ...baseFixedCode, expiresAt: '2026-12-15T00:00:00Z' },
      }))
    })
    await flushUi()

    // Click 消耗明细 -> passes codeId + userId + redemptionId
    const detailBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '消耗明细') as HTMLButtonElement
    await act(async () => {
      detailBtn.click()
    })
    await flushUi()

    expect(requestedUrls.some((u) => u.includes('/api/invites/codes/fc-1/usage?') && u.includes('userId=stu-1') && u.includes('redemptionId=redemp-1'))).toBe(true)
    expect(container.textContent).toContain('邀请码账户消耗拆解')
    expect(container.textContent).toContain('视频生成')
  })

  it('renders separated team and personal ledger tabs, issuer fixed code info, and redemption codes panel', async () => {
    const ledgerUrls: string[] = []
    apiFetchMock.mockImplementation((urlRaw: string) => {
      const url = String(urlRaw)
      if (url.startsWith('/api/admin/accounts/consumption-ledger')) {
        ledgerUrls.push(url)
        const sp = new URL(url, 'http://localhost').searchParams
        const personalPage = Number(sp.get('personalPage') || '1')
        return Promise.resolve(jsonResponse({
          success: true,
          range: sp.get('range') || 'all',
          reconciliation: {
            all: { totalUsers: 5, activeUsers: 3, totalConsumedPoints: 5000, totalConsumedCny: 50, periodConsumedPoints: 5000, periodConsumedCny: 50, totalPaidCny: 150 },
            team: { totalTeams: 1, totalMembers: 1, totalAccounts: 2, activeAccounts: 2, totalConsumedPoints: 4000, totalConsumedCny: 40, periodConsumedPoints: 4000, periodConsumedCny: 40, ownerConsumedPoints: 3000, ownerConsumedCny: 30, membersConsumedPoints: 1000, membersConsumedCny: 10, totalPaidCny: 100, sharePct: 80 },
            personal: { totalUsers: 3, activeUsers: 1, totalConsumedPoints: 1000, totalConsumedCny: 10, periodConsumedPoints: 1000, periodConsumedCny: 10, totalPaidCny: 50, sharePct: 20 },
          },
          teamLedger: {
            summary: { totalTeams: 1, totalMembers: 1, totalAccounts: 2, activeAccounts: 2, totalConsumedPoints: 4000, totalConsumedCny: 40, periodConsumedPoints: 4000, periodConsumedCny: 40, ownerConsumedPoints: 3000, ownerConsumedCny: 30, membersConsumedPoints: 1000, membersConsumedCny: 10, totalPaidCny: 100 },
            pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1 },
            items: [{
              ownerUserId: 'team_1',
              ownerName: 'caoshuang',
              teamDisplayName: 'caoshuang团队',
              phoneMasked: 'team_1',
              status: 'active',
              seatLimit: 45,
              memberCount: 1,
              totalAccounts: 2,
              activeConsumingAccounts: 2,
              ownerRemainingPoints: 9900,
              membersRemainingPoints: 0,
              teamRemainingPoints: 9900,
              ownerConsumedPoints: 3000,
              ownerConsumedCny: 30,
              ownerPeriodConsumedPoints: 3000,
              ownerPeriodConsumedCny: 30,
              membersConsumedPoints: 1000,
              membersConsumedCny: 10,
              membersPeriodConsumedPoints: 1000,
              membersPeriodConsumedCny: 10,
              totalConsumedPoints: 4000,
              totalConsumedCny: 40,
              periodConsumedPoints: 4000,
              periodConsumedCny: 40,
              consumeTxCount: 12,
              totalPaidCny: 100,
              paidOrderCount: 1,
              lastActiveAt: '2026-12-05T09:00:00Z',
              createdAt: '2026-12-01T00:00:00Z',
              matchedByMember: false,
              owner: null,
              members: [],
            }],
          },
          personalLedger: {
            summary: { totalUsers: 3, activeUsers: 1, totalConsumedPoints: 1000, totalConsumedCny: 10, periodConsumedPoints: 1000, periodConsumedCny: 10, totalPaidCny: 50 },
            pagination: { page: personalPage, pageSize: 2, total: 3, totalPages: 2 },
            items: [
              personalPage === 2
                ? {
                    userId: 'p_3', name: '个人创作者_第2页', phoneMasked: '139****0003', role: 'personal', accountLayer: 'personal_user',
                    status: 'active', membershipTier: 'free', inviteIssuerEnabled: false, accessInviteCode: null,
                    invitedByUserId: null, invitedByName: null, invitedByPhoneMasked: null,
                    remainingPoints: 100, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0,
                    consumeTxCount: 0, totalPaidCny: 0, paidOrderCount: 0, createdAt: '2026-12-01T00:00:00Z', lastActiveAt: null,
                  }
                : {
                    userId: 'p_1', name: '个人创作者_第1页', phoneMasked: '138****0001', role: 'personal', accountLayer: 'personal_user',
                    status: 'active', membershipTier: 'pro', inviteIssuerEnabled: false, accessInviteCode: 'LMAAA111',
                    invitedByUserId: 'issuer_1', invitedByName: '老师A', invitedByPhoneMasked: null,
                    remainingPoints: 800, totalConsumedPoints: 1000, totalConsumedCny: 10, periodConsumedPoints: 1000, periodConsumedCny: 10,
                    consumeTxCount: 5, totalPaidCny: 50, paidOrderCount: 1, createdAt: '2026-12-01T00:00:00Z', lastActiveAt: '2026-12-05T09:00:00Z',
                  },
            ],
          },
          issuerLedger: {
            summary: { totalIssuers: 0, activeIssuers: 0, totalStudents: 0, ownConsumedCny: 0, ownConsumedPoints: 0, studentsConsumedCny: 0, studentsConsumedPoints: 0, studentsPeriodConsumedCny: 0, studentsPeriodConsumedPoints: 0 },
            pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 },
            issuers: [],
          },
        }))
      }
      if (url.startsWith('/api/admin/invite-issuers')) {
        return Promise.resolve(jsonResponse({
          issuers: [{
            userId: 'issuer_1',
            name: '老师A',
            role: 'personal',
            accountLayer: 'personal_user',
            phoneMasked: '138****1234',
            status: 'active',
            enabled: true,
            quota: 50,
            bonusPoints: 300,
            grantedAt: '2026-12-01T00:00:00Z',
            fixedCode: { id: 'fc-issuer-1', code: 'LMISSUER01', status: 'active', maxUses: 50, usedCount: 2, expiresAt: null, bonusPoints: 300 },
            issuedCount: 1,
            redeemedCount: 2,
            totalConsumedCny: 0,
            totalConsumedPoints: 0,
            totalPaidCny: 0,
          }],
          summary: { totalIssuers: 1, activeIssuers: 1, totalRedeemed: 2, totalConsumedCny: 0, totalConsumedPoints: 0 },
        }))
      }
      if (url.startsWith('/api/admin/access-codes')) {
        return Promise.resolve(jsonResponse({ codes: [], platformCodes: [], whitelistedCodes: [] }))
      }
      if (url.startsWith('/api/admin/redemption-codes')) {
        return Promise.resolve(jsonResponse({
          summary: { totalCodes: 1, activeCodes: 1, totalRedemptions: 0, totalPointsGranted: 0 },
          codes: [],
          total: 0,
        }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<PlatformAdminAccessCodesCard />)
    })
    await flushUi()

    expect(container.querySelector('[data-testid="admin-ledger-teams-panel"]')?.textContent).toContain('caoshuang团队')
    expect(container.querySelector('[data-testid="admin-ledger-teams-panel"]')?.textContent).not.toContain('个人创作者_第1页')
    expect(container.querySelector('[data-testid="admin-invite-issuers-card"]')?.textContent).toContain('LMISSUER01')
    expect(container.querySelector('[data-testid="admin-redemption-codes-panel"]')).not.toBeNull()

    const personalTab = container.querySelector('[data-testid="admin-ledger-tab-personal"]') as HTMLButtonElement
    await act(async () => {
      personalTab.click()
    })
    await flushUi()

    const personalPanel = container.querySelector('[data-testid="admin-ledger-personal-panel"]') as HTMLElement
    expect(personalPanel.textContent).toContain('个人创作者_第1页')
    expect(personalPanel.textContent).toContain('第 1 / 2 页')

    const nextBtn = Array.from(personalPanel.querySelectorAll('button')).find((b) => b.textContent?.trim() === '下一页') as HTMLButtonElement
    await act(async () => {
      nextBtn.click()
    })
    await flushUi()

    expect(ledgerUrls.some((u) => u.includes('personalPage=2'))).toBe(true)
    expect(container.querySelector('[data-testid="admin-ledger-personal-panel"]')?.textContent).toContain('个人创作者_第2页')
  })

  it('FixedInviteCodeCard manages per-code single-user trial presets & custom days with double-submit lock', async () => {
    const patchCalls: Array<Record<string, unknown>> = []
    let resolvePendingPatch!: (res: Response) => void
    const onUpdated = vi.fn()
    const baseCode = {
      id: 'fc-trial-1',
      code: 'LMTRIAL88',
      label: '试用期测试',
      status: 'active',
      maxUses: 50,
      usedCount: 2,
      bonusPoints: 300,
      expiresAt: null,
      trialDurationHours: null as number | null,
      isExpired: false,
      createdAt: '2026-12-01T00:00:00Z',
    }

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      if (String(urlRaw) === '/api/invites/codes' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>
        patchCalls.push(body)
        if (body.trialDurationDays === 7) {
          return new Promise<Response>((resolve) => {
            resolvePendingPatch = resolve
          })
        }
        const nextHours = body.trialDurationHours !== undefined
          ? (body.trialDurationHours as number | null)
          : typeof body.trialDurationDays === 'number'
            ? body.trialDurationDays * 24
            : baseCode.trialDurationHours
        return Promise.resolve(jsonResponse({
          success: true,
          fixedCode: { ...baseCode, trialDurationHours: nextHours },
        }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<FixedInviteCodeCard fixedCode={baseCode} canIssue locale="zh" onUpdated={onUpdated} />)
    })

    expect(container.querySelector('[data-testid="fixed-trial-duration-badge"]')?.textContent).toBe('单人永久有效')

    // Click 24小时 single-user trial preset
    await act(async () => {
      ;(container.querySelector('[data-testid="fixed-trial-preset-24h"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchCalls[0]).toEqual({ trialDurationHours: 24 })

    // Re-render with updated 24h code -> badge shows 单人试用 24小时
    await act(async () => {
      root.render(
        <FixedInviteCodeCard
          fixedCode={{ ...baseCode, trialDurationHours: 24 }}
          canIssue
          locale="zh"
          onUpdated={onUpdated}
        />,
      )
    })
    expect(container.querySelector('[data-testid="fixed-trial-duration-badge"]')?.textContent).toBe('单人试用 24小时')

    // Rapid double-click 7天 preset -> sends only 1 PATCH request
    const trial7dBtn = container.querySelector('[data-testid="fixed-trial-preset-7d"]') as HTMLButtonElement
    await act(async () => {
      trial7dBtn.click()
      trial7dBtn.click()
    })
    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1]).toEqual({ trialDurationDays: 7 })

    await act(async () => {
      resolvePendingPatch(jsonResponse({
        success: true,
        fixedCode: { ...baseCode, trialDurationHours: 168 },
      }))
    })
    await flushUi()

    // Custom days 14 -> sends { trialDurationDays: 14 }
    const customInput = container.querySelector('[data-testid="fixed-trial-custom-days-input"]') as HTMLInputElement
    const customBtn = container.querySelector('[data-testid="fixed-trial-custom-days-btn"]') as HTMLButtonElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(customInput, '14')
      customInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      customBtn.click()
    })
    await flushUi()
    expect(patchCalls[2]).toEqual({ trialDurationDays: 14 })

    // Click 永久有效 -> sends { trialDurationHours: null }
    await act(async () => {
      ;(container.querySelector('[data-testid="fixed-trial-preset-permanent"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchCalls[3]).toEqual({ trialDurationHours: null })
  })

  it('InviteIssuerPortalClient filters by accessStatus & roleFilter and updates student expiry via StudentAccessExpiryModal', async () => {
    const requestedUrls: string[] = []
    const accessPatchRequests: Array<{ url: string; body: Record<string, unknown> }> = []
    let resolveAccessPatch!: (res: Response) => void

    const futureIso = new Date(Date.now() + 8 * 86_400_000).toISOString()
    const pastIso = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const soonIso = new Date(Date.now() + 2 * 86_400_000).toISOString()

    const fixedCode = {
      id: 'fc-2',
      code: 'LMFILTER9',
      label: '第15期',
      status: 'active',
      maxUses: 100,
      usedCount: 2,
      bonusPoints: 300,
      expiresAt: null,
      trialDurationHours: 168,
      isExpired: false,
      createdAt: '2026-12-01T00:00:00Z',
    }

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      const url = String(urlRaw)
      requestedUrls.push(url)
      if (url.startsWith('/api/invites/overview')) {
        return Promise.resolve(jsonResponse({
          overview: {
            canIssue: true,
            issuerName: '张老师',
            quota: 100,
            remainingQuota: 98,
            defaultBonusPoints: 300,
            fixedCode,
            range: 'month',
            totalIssued: 1,
            redeemedCount: 2,
            activeUnusedCount: 0,
            disabledCount: 0,
            totalConsumedPoints: 600,
            totalConsumedCny: 6,
            periodConsumedPoints: 600,
            periodConsumedCny: 6,
            totalPaidCny: 0,
            totalPaidOrders: 0,
            totalRemainingPoints: 400,
            subAgentCount: 1,
            indirectRedeemedCount: 1,
            subAgents: [
              {
                userId: 'stu-trial',
                nicknameMasked: '代理_试用中',
                phoneMasked: '139****1111',
                invitedByUserId: 'issuer-1',
                invitedByName: '张老师',
                inviteCode: 'LMFILTER9',
                enabled: true,
                depth: 1,
                issuedCount: 1,
                redeemedCount: 1,
                downstreamUserCount: 1,
                subAgentCount: 0,
                ownRemainingPoints: 200,
                ownConsumedPoints: 100,
                ownConsumedCny: 1,
                ownPeriodConsumedPoints: 100,
                ownPeriodConsumedCny: 1,
                ownPaidCny: 0,
                ownPaidOrders: 0,
                downstreamConsumedPoints: 50,
                downstreamConsumedCny: 0.5,
                downstreamPeriodConsumedPoints: 50,
                downstreamPeriodConsumedCny: 0.5,
                downstreamPaidCny: 0,
                downstreamPaidOrders: 0,
                downstreamRemainingPoints: 150,
                teamConsumedPoints: 150,
                teamConsumedCny: 1.5,
                teamPeriodConsumedPoints: 150,
                teamPeriodConsumedCny: 1.5,
                teamPaidCny: 0,
                teamPaidOrders: 0,
                teamRemainingPoints: 350,
                lastActiveAt: null,
                students: [
                  {
                    redemptionId: 'sub-red-1',
                    codeId: 'fc-sub',
                    code: 'LMSUB11',
                    label: null,
                    redeemedAt: '2026-12-03T00:00:00Z',
                    userId: 'sub-stu-1',
                    nicknameMasked: '下级学员_临期',
                    phoneMasked: '137****2222',
                    membershipTier: 'free',
                    accessUnlockedAt: '2026-12-03T00:00:00Z',
                    accessExpiresAt: soonIso,
                    accessStatus: 'expiring_soon',
                    isSubAgent: false,
                    remainingPoints: 150,
                    totalConsumedPoints: 50,
                    totalConsumedCny: 0.5,
                    periodConsumedPoints: 50,
                    periodConsumedCny: 0.5,
                    totalPaidCny: 0,
                    paidOrderCount: 0,
                    lastActiveAt: null,
                    downstreamUserCount: 0,
                    downstreamConsumedPoints: 0,
                    downstreamConsumedCny: 0,
                  },
                ],
              },
            ],
          },
        }))
      }
      if (url.startsWith('/api/invites/codes?')) {
        return Promise.resolve(jsonResponse({
          fixedCode,
          accessSummary: {
            totalStudents: 4,
            permanentCount: 1,
            trialActiveCount: 2,
            expiringSoonCount: 1,
            expiredCount: 1,
            paidCount: 0,
            subAgentCount: 1,
          },
          items: [
            {
              id: 'red-trial',
              redemptionId: 'red-trial',
              codeId: 'fc-2',
              code: 'LMFILTER9',
              label: '第15期',
              status: 'redeemed',
              bonusPoints: 300,
              createdAt: '2026-12-01T00:00:00Z',
              expiresAt: null,
              redeemedAt: '2026-12-02T00:00:00Z',
              redeemedByUserId: 'stu-trial',
              invitedAccount: {
                userId: 'stu-trial',
                nicknameMasked: '代理_试用中',
                phoneMasked: '139****1111',
                membershipTier: 'free',
                accessUnlockedAt: '2026-12-02T00:00:00Z',
                accessExpiresAt: futureIso,
                accessStatus: 'trial_active',
                remainingPoints: 200,
                totalConsumedPoints: 100,
                totalConsumedCny: 1,
                periodConsumedPoints: 100,
                periodConsumedCny: 1,
                totalPaidCny: 0,
                paidOrderCount: 0,
                registeredAt: '2026-12-02T00:00:00Z',
                lastActiveAt: null,
              },
            },
            {
              id: 'red-expired',
              redemptionId: 'red-expired',
              codeId: 'fc-2',
              code: 'LMFILTER9',
              label: '第15期',
              status: 'redeemed',
              bonusPoints: 300,
              createdAt: '2026-12-01T00:00:00Z',
              expiresAt: null,
              redeemedAt: '2026-12-01T00:00:00Z',
              redeemedByUserId: 'stu-expired',
              invitedAccount: {
                userId: 'stu-expired',
                nicknameMasked: '学员_已过期',
                phoneMasked: '136****3333',
                membershipTier: 'free',
                accessUnlockedAt: '2026-12-01T00:00:00Z',
                accessExpiresAt: pastIso,
                accessStatus: 'expired',
                remainingPoints: 50,
                totalConsumedPoints: 250,
                totalConsumedCny: 2.5,
                periodConsumedPoints: 250,
                periodConsumedCny: 2.5,
                totalPaidCny: 0,
                paidOrderCount: 0,
                registeredAt: '2026-12-01T00:00:00Z',
                lastActiveAt: null,
              },
            },
          ],
          total: 2,
        }))
      }
      if (url.startsWith('/api/invites/students/') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>
        accessPatchRequests.push({ url, body })
        if (body.expiresInDays === 7) {
          return new Promise<Response>((resolve) => {
            resolveAccessPatch = resolve
          })
        }
        return Promise.resolve(jsonResponse({ success: true }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<InviteIssuerPortalClient />)
    })
    await flushUi()

    // Check accessSummary filter chips & student access badges
    expect(container.querySelector('[data-testid="access-filter-all"]')?.textContent).toContain('全部学员 (4)')
    expect(container.querySelector('[data-testid="access-filter-expired"]')?.textContent).toContain('已过期 (1)')
    expect(container.querySelector('[data-testid="role-filter-sub_agent"]')?.textContent).toContain('二级代理 (1)')
    expect(container.querySelector('[data-testid="student-access-status-stu-trial"]')?.textContent).toContain('试用中')
    expect(container.querySelector('[data-testid="student-access-status-stu-expired"]')?.textContent).toContain('已过期')

    // Expand sub-agent students table -> displays 使用期限 column & badge
    await act(async () => {
      ;(container.querySelector('[data-testid="toggle-sub-agent-stu-trial"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="issuer-sub-agents-section"]')?.textContent).toContain('即将到期')

    // Filter by accessStatus=expired & roleFilter=sub_agent
    await act(async () => {
      ;(container.querySelector('[data-testid="access-filter-expired"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(requestedUrls.some((u) => u.includes('/api/invites/codes?') && u.includes('accessStatus=expired'))).toBe(true)

    await act(async () => {
      ;(container.querySelector('[data-testid="role-filter-sub_agent"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(requestedUrls.some((u) => u.includes('/api/invites/codes?') && u.includes('roleFilter=sub_agent'))).toBe(true)

    // Open modal for stu-trial -> rapid double click 7天 -> sends single PATCH { expiresInDays: 7 }
    await act(async () => {
      ;(container.querySelector('[data-testid="student-expiry-btn-stu-trial"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="student-access-expiry-modal"]')).not.toBeNull()

    const modal7dBtn = document.body.querySelector('[data-testid="student-expiry-preset-7d"]') as HTMLButtonElement
    await act(async () => {
      modal7dBtn.click()
      modal7dBtn.click()
    })
    expect(accessPatchRequests).toHaveLength(1)
    expect(accessPatchRequests[0]).toEqual({
      url: '/api/invites/students/stu-trial/access',
      body: { expiresInDays: 7 },
    })

    await act(async () => {
      resolveAccessPatch(jsonResponse({ success: true }))
    })
    await flushUi()
    expect(document.body.querySelector('[data-testid="student-access-expiry-modal"]')).toBeNull()

    // Open modal for stu-expired -> click 设为永久 -> sends { permanent: true }
    await act(async () => {
      ;(container.querySelector('[data-testid="student-expiry-btn-stu-expired"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(document.body.querySelector('[data-testid="student-expiry-preset-permanent"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(accessPatchRequests[1]).toEqual({
      url: '/api/invites/students/stu-expired/access',
      body: { permanent: true },
    })

    // Re-open modal for stu-trial -> test custom days (21) and 立即到期（收回试用）
    await act(async () => {
      ;(container.querySelector('[data-testid="student-expiry-btn-stu-trial"]') as HTMLButtonElement).click()
    })
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const modalDaysInput = document.body.querySelector('[data-testid="student-expiry-custom-days-input"]') as HTMLInputElement
    await act(async () => {
      inputSetter.call(modalDaysInput, '21')
      modalDaysInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      ;(document.body.querySelector('[data-testid="student-expiry-apply-days-btn"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(accessPatchRequests[2]).toEqual({
      url: '/api/invites/students/stu-trial/access',
      body: { expiresInDays: 21 },
    })

    await act(async () => {
      ;(container.querySelector('[data-testid="student-expiry-btn-stu-trial"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(document.body.querySelector('[data-testid="student-expiry-preset-expire-now"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(accessPatchRequests[3]).toEqual({
      url: '/api/invites/students/stu-trial/access',
      body: { action: 'expire_now' },
    })
  })

  it('PlatformAdminAccessCodesCard supports trialDuration configuration, student expiry filter chips, and StudentAccessExpiryModal', async () => {
    const postAccessBodies: Array<Record<string, unknown>> = []
    const patchAccessBodies: Array<Record<string, unknown>> = []
    const pastIso = new Date(Date.now() - 86_400_000).toISOString()

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      const url = String(urlRaw)
      const method = init?.method || 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      if (url.startsWith('/api/admin/accounts/consumption-ledger')) {
        return Promise.resolve(jsonResponse({
          success: true,
          reconciliation: {
            all: { totalUsers: 2, activeUsers: 1, totalConsumedPoints: 100, totalConsumedCny: 1, periodConsumedPoints: 100, periodConsumedCny: 1, totalPaidCny: 0 },
            team: { totalTeams: 0, totalMembers: 0, totalAccounts: 0, activeAccounts: 0, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0, ownerConsumedPoints: 0, ownerConsumedCny: 0, membersConsumedPoints: 0, membersConsumedCny: 0, totalPaidCny: 0, sharePct: 0 },
            personal: { totalUsers: 2, activeUsers: 1, totalConsumedPoints: 100, totalConsumedCny: 1, periodConsumedPoints: 100, periodConsumedCny: 1, totalPaidCny: 0, sharePct: 100 },
          },
          teamLedger: { summary: { totalTeams: 0, totalMembers: 0, totalAccounts: 0, activeAccounts: 0, totalConsumedPoints: 0, totalConsumedCny: 0, periodConsumedPoints: 0, periodConsumedCny: 0, ownerConsumedPoints: 0, ownerConsumedCny: 0, membersConsumedPoints: 0, membersConsumedCny: 0, totalPaidCny: 0 }, pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 }, items: [] },
          personalLedger: { summary: { totalUsers: 2, activeUsers: 1, totalConsumedPoints: 100, totalConsumedCny: 1, periodConsumedPoints: 100, periodConsumedCny: 1, totalPaidCny: 0 }, pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 }, items: [] },
          issuerLedger: { summary: { totalIssuers: 0, activeIssuers: 0, totalStudents: 0, ownConsumedCny: 0, ownConsumedPoints: 0, studentsConsumedCny: 0, studentsConsumedPoints: 0, studentsPeriodConsumedCny: 0, studentsPeriodConsumedPoints: 0 }, pagination: { page: 1, pageSize: 15, total: 0, totalPages: 1 }, issuers: [] },
        }))
      }
      if (url.startsWith('/api/admin/invite-issuers')) {
        return Promise.resolve(jsonResponse({
          issuers: [{
            userId: 'issuer_1',
            name: '老师A',
            role: 'personal',
            accountLayer: 'personal_user',
            phoneMasked: '138****1234',
            status: 'active',
            enabled: true,
            quota: 50,
            bonusPoints: 300,
            grantedAt: '2026-12-01T00:00:00Z',
            fixedCode: { id: 'fc-issuer-1', code: 'LMISSUER01', status: 'active', maxUses: 50, usedCount: 2, expiresAt: null, trialDurationHours: 168, bonusPoints: 300 },
            issuedCount: 1,
            redeemedCount: 2,
            totalConsumedCny: 0,
            totalConsumedPoints: 0,
            totalPaidCny: 0,
            students: [
              {
                codeId: 'fc-issuer-1',
                redemptionId: 'r-a',
                code: 'LMISSUER01',
                label: null,
                redeemedAt: '2026-12-01T00:00:00Z',
                userId: 'stu-perm',
                name: '永久学员_A',
                phoneMasked: '131****0001',
                membershipTier: 'free',
                accessUnlockedAt: '2026-12-01T00:00:00Z',
                accessExpiresAt: null,
                accessStatus: 'permanent',
                remainingPoints: 300,
                totalConsumedPoints: 0,
                totalConsumedCny: 0,
                periodConsumedPoints: 0,
                periodConsumedCny: 0,
                totalPaidCny: 0,
                paidOrderCount: 0,
                lastActiveAt: null,
              },
              {
                codeId: 'fc-issuer-1',
                redemptionId: 'r-b',
                code: 'LMISSUER01',
                label: null,
                redeemedAt: '2026-12-01T00:00:00Z',
                userId: 'stu-exp',
                name: '过期学员_B',
                phoneMasked: '132****0002',
                membershipTier: 'free',
                accessUnlockedAt: '2026-12-01T00:00:00Z',
                accessExpiresAt: pastIso,
                accessStatus: 'expired',
                remainingPoints: 50,
                totalConsumedPoints: 250,
                totalConsumedCny: 2.5,
                periodConsumedPoints: 250,
                periodConsumedCny: 2.5,
                totalPaidCny: 0,
                paidOrderCount: 0,
                lastActiveAt: null,
              },
            ],
          }],
          summary: { totalIssuers: 1, activeIssuers: 1, totalRedeemed: 2, totalConsumedCny: 0, totalConsumedPoints: 0 },
        }))
      }
      if (url === '/api/admin/access-codes' && method === 'GET') {
        return Promise.resolve(jsonResponse({
          platformCodes: [
            {
              id: 'pc-1',
              code: 'VIP3DAYS',
              issuerType: 'platform_admin',
              label: '3天试用官方码',
              maxUses: 10,
              usedCount: 0,
              bonusPoints: 300,
              status: 'active',
              expiresAt: null,
              trialDurationHours: 72,
              createdAt: '2026-12-01T00:00:00Z',
            },
            {
              id: 'pc-redeemed-single',
              code: 'VIPSINGLEEXP',
              issuerType: 'platform',
              label: '单码已到期学员',
              maxUses: 1,
              usedCount: 1,
              bonusPoints: 300,
              status: 'redeemed',
              redeemedByUserId: 'stu-single-exp',
              redeemedByName: '单码学员_已过期',
              redeemedByPhoneMasked: '135****4444',
              redeemedByMembershipTier: 'free',
              redeemedByAccessExpiresAt: pastIso,
              redeemedByAccessStatus: 'expired',
              redeemedAt: '2026-12-01T00:00:00Z',
              expiresAt: null,
              trialDurationHours: 24,
              createdAt: '2026-12-01T00:00:00Z',
            },
          ],
          whitelistedCodes: [],
          codes: [],
        }))
      }
      if (url === '/api/admin/access-codes' && method === 'POST') {
        if (body) postAccessBodies.push(body)
        return Promise.resolve(jsonResponse({ success: true, code: { id: 'pc-new', code: 'LMNEW7D' } }, 201))
      }
      if (url === '/api/admin/access-codes' && method === 'PATCH') {
        if (body) patchAccessBodies.push(body)
        return Promise.resolve(jsonResponse({ success: true }))
      }
      if (url.startsWith('/api/admin/redemption-codes')) {
        return Promise.resolve(jsonResponse({ summary: { totalCodes: 0, activeCodes: 0, totalRedemptions: 0, totalPointsGranted: 0 }, codes: [], total: 0 }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<PlatformAdminAccessCodesCard />)
    })
    await flushUi()

    expect(container.querySelector('[data-testid="admin-invite-issuers-card"]')?.textContent).toContain('单人试用 7天')
    expect(container.querySelector('[data-testid="admin-access-codes-platform-section"]')?.textContent).toContain('单人试用 3天')

    // Create official code with 7d trial preset
    const createTrialSelect = container.querySelector('[data-testid="admin-create-trial-preset-select"]') as HTMLSelectElement
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      selectSetter.call(createTrialSelect, '7d')
      createTrialSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      const createBtn = container.querySelector('[data-testid="admin-create-access-code-btn"]') as HTMLButtonElement
      ;(createBtn.closest('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(postAccessBodies[0]).toMatchObject({ trialDurationDays: 7 })

    // Edit issuer fixed code to permanent
    await act(async () => {
      ;(container.querySelector('[data-testid="admin-edit-issuer-code-btn-fc-issuer-1"]') as HTMLButtonElement).click()
    })
    const editTrialSelect = container.querySelector('[data-testid="admin-edit-trial-preset-select"]') as HTMLSelectElement
    await act(async () => {
      selectSetter.call(editTrialSelect, 'permanent')
      editTrialSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="admin-edit-access-code-save-btn"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchAccessBodies[0]).toMatchObject({ id: 'fc-issuer-1', trialDurationHours: null })

    // Expand issuer students -> filter to expired -> open modal -> set permanent
    const expandStudentsBtn = container.querySelector('[data-testid="admin-whitelist-expand-students-issuer_1"]') as HTMLButtonElement
    await act(async () => {
      expandStudentsBtn.click()
    })
    expect(container.textContent).toContain('永久学员_A')
    expect(container.textContent).toContain('过期学员_B')

    await act(async () => {
      ;(container.querySelector('[data-testid="admin-student-filter-expired"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).not.toContain('永久学员_A')
    expect(container.textContent).toContain('过期学员_B')

    await act(async () => {
      ;(container.querySelector('[data-testid="admin-student-expiry-btn-stu-exp"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(document.body.querySelector('[data-testid="student-expiry-preset-permanent"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchAccessBodies[1]).toEqual({ studentUserId: 'stu-exp', permanent: true })

    // Single-use redeemed platform code passes redeemedByAccessStatus/ExpiresAt to StudentAccessExpiryModal
    const singleExpBtn = Array.from(
      container.querySelectorAll('[data-testid="admin-access-codes-platform-section"] button'),
    ).find((b) => b.textContent?.trim() === '使用期限') as HTMLButtonElement
    expect(singleExpBtn).toBeTruthy()
    await act(async () => {
      singleExpBtn.click()
    })
    const modalText = document.body.querySelector('[data-testid="student-access-expiry-modal"]')?.textContent || ''
    expect(modalText).toContain('单码学员_已过期')
    expect(modalText).toContain('已过期')
    expect(modalText).not.toContain('当前使用期限：永久有效')
  })
})
