// @vitest-environment happy-dom
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
const confirmActionMock = vi.hoisted(() => vi.fn<() => Promise<boolean>>(async () => false))

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'manager-1',
        username: 'manager',
        role: 'admin',
        isManager: true,
        isPlatformAdmin: false,
      },
    },
    status: 'authenticated',
  }),
}))

vi.mock('next-intl', () => ({
  useLocale: () => 'zh',
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: () => confirmActionMock(),
  notify: vi.fn(),
}))

vi.mock('@/lib/ui/clipboard', () => ({
  copyTextToClipboard: vi.fn(async () => true),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
  Eye: () => <span data-icon="eye" />,
  EyeOff: () => <span data-icon="eye-off" />,
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div className="fos-app">{children}</div>,
}))

vi.mock('@/components/frameos/TeamManagementTabs', () => ({
  TeamManagementTabs: ({ active }: { active: string }) => <nav data-testid="team-tabs" data-active={active} />,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div className="fos-viewport-theme">{children}</div>,
}))

vi.mock('@/lib/billing/client', () => ({
  createCreditIdempotencyKey: () => 'key-1',
  notifyBalanceChanges: vi.fn(),
  subscribeBalanceChanges: () => () => {},
}))

import { filterSubaccountsByQuery } from '@/lib/account/subaccount-search'
import { FosAccountManagementClient } from '@/components/frameos/FosAccountManagementClient'
import { FosStaffActivityClient } from '@/components/frameos/FosStaffActivityClient'
import { TeamInviteCodesModal } from '@/components/team/TeamInviteCodesModal'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

const ACCOUNTS_FIXTURE = {
  workspaces: [
    {
      manager: {
        id: 'manager-1',
        username: 'boss_team',
        role: 'admin' as const,
        status: 'active' as const,
        projectLeader: false,
        isPlatformAdmin: false,
        isManager: true,
        parentAccountId: 'super-1',
        workspaceOwnerId: null,
        credits: { coins: 0, points: 10000 },
        pointMode: null,
        dailyLimitPoints: null,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        lastLoginAt: '2026-12-06T01:00:00.000Z',
        usage: { totalCost: 0, byType: [] },
      },
      subaccounts: [
        {
          id: 'sub-1',
          username: '张博阳',
          role: 'writer' as const,
          status: 'active' as const,
          projectLeader: true,
          isPlatformAdmin: false,
          isManager: false,
          parentAccountId: 'manager-1',
          workspaceOwnerId: 'manager-1',
          credits: { coins: 0, points: 500 },
          pointMode: 'unlimited' as const,
          dailyLimitPoints: null,
          managerPaid90dPoints: 0,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: '2026-12-06T02:00:00.000Z',
          usage: { totalCost: 0, byType: [] },
        },
        {
          id: 'sub-2',
          username: 'test1',
          role: 'storyboard' as const,
          status: 'active' as const,
          projectLeader: false,
          isPlatformAdmin: false,
          isManager: false,
          parentAccountId: 'manager-1',
          workspaceOwnerId: 'manager-1',
          credits: { coins: 0, points: 100 },
          pointMode: 'allocated' as const,
          dailyLimitPoints: 500,
          managerPaid90dPoints: 0,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: '2026-12-06T03:00:00.000Z',
          usage: { totalCost: 0, byType: [] },
        },
        {
          id: 'sub-3',
          username: '李成龙',
          role: 'storyboard' as const,
          status: 'disabled' as const,
          projectLeader: false,
          isPlatformAdmin: false,
          isManager: false,
          parentAccountId: 'manager-1',
          workspaceOwnerId: 'manager-1',
          credits: { coins: 0, points: 0 },
          pointMode: 'allocated' as const,
          dailyLimitPoints: 0,
          managerPaid90dPoints: 0,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: null,
          usage: { totalCost: 0, byType: [] },
        },
      ],
      usage: { projects: 1, assets: 2, totalCost: 0, byType: [] },
    },
  ],
}

describe('subaccount search & Team Management Day-mode surfaces', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.documentElement.dataset.noriTheme = 'light'
    apiFetchMock.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    delete document.documentElement.dataset.noriTheme
  })

  it('filters subaccounts by username, role, status, pointMode, and multi-token queries', () => {
    const list = ACCOUNTS_FIXTURE.workspaces[0].subaccounts
    expect(filterSubaccountsByQuery(list, '')).toHaveLength(3)
    expect(filterSubaccountsByQuery(list, 'TEST1').map((a) => a.username)).toEqual(['test1'])
    expect(filterSubaccountsByQuery(list, '项目组长').map((a) => a.username)).toEqual(['张博阳'])
    expect(filterSubaccountsByQuery(list, '停用').map((a) => a.username)).toEqual(['李成龙'])
    expect(filterSubaccountsByQuery(list, '启用 分配积分').map((a) => a.username)).toEqual(['test1'])
    expect(filterSubaccountsByQuery(list, '不存在').map((a) => a.username)).toEqual([])
  })

  it('searches subaccounts in FosAccountManagementClient, scopes select-all to visible rows, and clears via Escape or button', async () => {
    apiFetchMock.mockResolvedValue(jsonResponse(ACCOUNTS_FIXTURE))

    await act(async () => {
      root.render(<FosAccountManagementClient />)
    })

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="account-search-input"]')
    expect(searchInput).not.toBeNull()
    expect(host.querySelectorAll('.fos-accounts-row')).toHaveLength(3)

    await act(async () => {
      setInputValue(searchInput!, 'test1')
    })

    expect(host.querySelectorAll('.fos-accounts-row')).toHaveLength(1)
    expect(host.querySelector('[data-testid="account-search-count"]')?.textContent).toContain('匹配 1 / 3 人')

    const selectAll = host.querySelector<HTMLInputElement>('[data-testid="account-select-all"]')
    expect(selectAll?.checked).toBe(false)

    await act(async () => {
      selectAll?.click()
    })

    expect(host.querySelector('[data-testid="bulk-allocate-open"]')?.textContent).toBe('批量分配（1）')
    expect(host.querySelector<HTMLInputElement>('[data-testid="account-select-sub-2"]')?.checked).toBe(true)

    await act(async () => {
      searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(searchInput?.value).toBe('')
    expect(host.querySelectorAll('.fos-accounts-row')).toHaveLength(3)
    expect(host.querySelector<HTMLInputElement>('[data-testid="account-select-sub-1"]')?.checked).toBe(false)

    await act(async () => {
      setInputValue(searchInput!, '没有人')
    })
    expect(host.querySelector('[data-testid="account-search-empty"]')?.textContent).toContain('没有匹配「没有人」的子账号')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="account-search-reset"]')?.click()
    })
    expect(host.querySelectorAll('.fos-accounts-row')).toHaveLength(3)
  })

  it('searches subaccounts in FosStaffActivityClient and uses semantic Day-mode classes', async () => {
    apiFetchMock.mockResolvedValue(jsonResponse({
      range: 'today',
      summary: {
        accounts: 2,
        generated: { total: 5, image: 2, video: 2, audio: 1 },
        uploaded: { total: 1, image: 1, video: 0, audio: 0 },
        points: 120,
        failed: 0,
        retried: 0,
        kept: 5,
      },
      rows: [
        {
          userId: 'sub-1',
          name: '张博阳',
          status: 'active',
          lastLoginAt: '2026-12-06T02:00:00.000Z',
          generated: { total: 4, image: 2, video: 1, audio: 1 },
          uploaded: { total: 1, image: 1, video: 0, audio: 0 },
          points: 100,
          failed: 0,
          retried: 0,
          kept: 4,
          lastOutputAt: '2026-12-06T02:10:00.000Z',
        },
        {
          userId: 'sub-3',
          name: '李成龙',
          status: 'disabled',
          lastLoginAt: null,
          generated: { total: 1, image: 0, video: 1, audio: 0 },
          uploaded: { total: 0, image: 0, video: 0, audio: 0 },
          points: 20,
          failed: 0,
          retried: 0,
          kept: 1,
          lastOutputAt: null,
        },
      ],
    }))

    await act(async () => {
      root.render(<FosStaffActivityClient />)
    })

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="activity-search-input"]')
    expect(searchInput).not.toBeNull()
    expect(host.querySelectorAll('.fos-activity-row')).toHaveLength(2)

    await act(async () => {
      setInputValue(searchInput!, '停用')
    })

    expect(host.querySelectorAll('.fos-activity-row')).toHaveLength(1)
    expect(host.innerHTML).toContain('李成龙')
    expect(host.innerHTML).not.toContain('bg-white/[.05]')
    expect(host.innerHTML).not.toContain('border-white/')
  })

  it('uses semantic Paper v2 tokens in TeamInviteCodesModal', async () => {
    apiFetchMock.mockResolvedValue(jsonResponse({
      teamName: '测试团队',
      usedSeats: 2,
      seatLimit: 10,
      remainingSeats: 8,
      teamSeatsFrozen: false,
      codes: [
        {
          id: 'code-1',
          code: 'T123456',
          displayCode: 'T123456',
          label: '测试邀请',
          maxUses: 5,
          usedCount: 1,
          expiresAt: null,
          expired: false,
          defaultPointMode: 'unlimited',
          status: 'active',
          createdAt: '2026-12-06T00:00:00.000Z',
        },
      ],
    }))

    await act(async () => {
      root.render(<TeamInviteCodesModal onClose={() => {}} />)
    })

    const html = host.innerHTML
    expect(html).toContain('fos-accounts-dialog')
    expect(html).toContain('T123456')
    expect(html).not.toContain('bg-black/20')
    expect(html).not.toContain('border-white/10')
    expect(html).not.toContain('text-emerald-300')
    expect(html).not.toContain('text-red-300')
  })
})
