// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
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

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: () => confirmActionMock(),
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

vi.mock('@/components/team/TeamInviteCodesModal', () => ({
  TeamInviteCodesModal: () => null,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div className="fos-viewport-theme">{children}</div>,
}))

vi.mock('@/lib/billing/client', () => ({
  createCreditIdempotencyKey: () => 'key-1',
  notifyBalanceChanges: vi.fn(),
  subscribeBalanceChanges: () => () => {},
}))

import { FosAccountManagementClient } from '@/components/frameos/FosAccountManagementClient'
import {
  AccountCapabilitiesNotice,
  AccountDialog,
  BulkAllocateDialog,
  CreditOperationDialog,
  DailyUsageCell,
} from '@/components/frameos/FosAccountManagementParts'
import type { DailyUsagePayload } from '@/lib/billing/daily-limit'

function makeDailyUsage(overrides: Partial<DailyUsagePayload>): DailyUsagePayload {
  return {
    timeZone: 'Asia/Shanghai',
    limitPoints: null,
    usedPoints: 0,
    consumedPoints: 0,
    pendingPoints: 0,
    remainingPoints: null,
    exceeded: false,
    resetsAt: '2026-12-07T00:00:00.000+08:00',
    ...overrides,
  }
}

function readRepo(relPath: string) {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8')
}

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

const WORKSPACES_PAYLOAD = {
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
        usage: { totalCost: 12.5, byType: [{ type: 'video', label: '视频', cost: 12.5 }] },
      },
      subaccounts: [
        {
          id: 'sub-1',
          username: 'leader_alice',
          role: 'writer' as const,
          status: 'active' as const,
          projectLeader: true,
          isPlatformAdmin: false,
          isManager: false,
          parentAccountId: 'manager-1',
          workspaceOwnerId: 'manager-1',
          credits: { coins: 0, points: 500 },
          pointMode: 'unlimited' as const,
          dailyLimitPoints: 1000,
          usageToday: makeDailyUsage({ usedPoints: 250, consumedPoints: 250, limitPoints: 1000, remainingPoints: 750, exceeded: false }),
          managerPaid90dPoints: 120,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: '2026-12-06T02:00:00.000Z',
          usage: { totalCost: 8.4, byType: [{ type: 'video', label: '视频', cost: 8.4 }] },
        },
        {
          id: 'sub-2',
          username: 'member_bob',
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
          usageToday: makeDailyUsage({ usedPoints: 0, limitPoints: 0, remainingPoints: 0, exceeded: true }),
          managerPaid90dPoints: 0,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: null,
          usage: { totalCost: 0, byType: [{ type: 'video', label: '视频', cost: 0 }] },
        },
      ],
      usage: { projects: 3, assets: 12, totalCost: 12.5, byType: [{ type: 'video', label: '视频', cost: 12.5 }] },
    },
  ],
}

describe('FosAccountManagement Day-mode sticky column & contrast polish', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    document.documentElement.dataset.noriTheme = 'light'
    apiFetchMock.mockReset()
    apiFetchMock.mockResolvedValue(jsonResponse(WORKSPACES_PAYLOAD))
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    delete document.documentElement.dataset.noriTheme
  })

  it('renders sticky 操作 header and row cells without hardcoded dark shadow or negative margin overlap', async () => {
    await act(async () => {
      root.render(<FosAccountManagementClient />)
    })

    const table = host.querySelector('.min-w-\\[1660px\\]')
    expect(table).not.toBeNull()
    expect(table?.classList.contains('fos-accounts-table')).toBe(true)

    const headerRow = table?.firstElementChild
    expect(headerRow?.classList.contains('fos-accounts-head')).toBe(true)

    const stickyHeader = headerRow?.querySelector('span.sticky')
    expect(stickyHeader).not.toBeNull()
    expect(stickyHeader?.textContent).toBe('操作')
    expect(stickyHeader?.className).toContain('fos-accounts-sticky-col')
    expect(stickyHeader?.className).toContain('is-head')
    expect(stickyHeader?.className).toContain('sticky')
    expect(stickyHeader?.className).toContain('right-0')
    expect(stickyHeader?.className).toContain('pr-5')
    expect(stickyHeader?.className).not.toContain('rgba(19,19,25,.92)')
    expect(stickyHeader?.className).not.toContain('-my-3')

    const rows = Array.from(table?.querySelectorAll(':scope > div:not(:first-child)') ?? [])
    expect(rows).toHaveLength(2)

    for (const row of rows) {
      expect(row.classList.contains('fos-accounts-row')).toBe(true)
      const stickyCell = row.querySelector('span.sticky')
      expect(stickyCell).not.toBeNull()
      expect(stickyCell?.className).toContain('fos-accounts-sticky-col')
      expect(stickyCell?.className).toContain('sticky')
      expect(stickyCell?.className).toContain('right-0')
      expect(stickyCell?.className).toContain('self-stretch')
      expect(stickyCell?.className).toContain('pr-5')
      expect(stickyCell?.className).not.toContain('rgba(19,19,25,.92)')
      expect(stickyCell?.className).not.toContain('-my-4')
      const buttons = Array.from(stickyCell?.querySelectorAll('button') ?? []).map((btn) => btn.textContent?.trim())
      expect(buttons).toEqual(['流水', '分配', '收回', '设置额度', '编辑', '删除'])
    }

    const html = host.innerHTML
    expect(html).not.toContain('rgba(19,19,25,.92)')
    expect(html).not.toContain('text-sky-200')
    expect(html).not.toContain('text-emerald-200')
    expect(html).not.toContain('text-emerald-300')
    expect(html).not.toContain('text-red-300')
  })

  it('uses semantic FrameOS tokens in DailyUsageCell and parts dialogs across states', () => {
    const sampleAccount = WORKSPACES_PAYLOAD.workspaces[0].subaccounts[0]
    act(() => {
      root.render(
        <div className="fos-app">
          <AccountCapabilitiesNotice />
          <DailyUsageCell usage={makeDailyUsage({ usedPoints: 10, consumedPoints: 10, limitPoints: null, remainingPoints: null, exceeded: false })} />
          <DailyUsageCell usage={makeDailyUsage({ usedPoints: 0, limitPoints: 0, remainingPoints: 0, exceeded: true })} />
          <DailyUsageCell usage={makeDailyUsage({ usedPoints: 90, consumedPoints: 90, limitPoints: 100, remainingPoints: 10, exceeded: false })} />
          <AccountDialog
            mode="create"
            draft={{
              accountType: 'subaccount',
              managerId: 'manager-1',
              username: 'alice',
              password: '',
              projectLeader: false,
              status: 'active',
              coinCredits: '0',
              pointCredits: '0',
              dailyPointLimit: 'unlimited',
              pointMode: 'unlimited',
            }}
            target={null}
            operatorRole="admin"
            workspaces={WORKSPACES_PAYLOAD.workspaces}
            saving={false}
            error="测试错误"
            onDraft={() => {}}
            onClose={() => {}}
            onSubmit={() => {}}
          />
          <BulkAllocateDialog
            targets={[sampleAccount]}
            availablePoints={1000}
            saving={false}
            error=""
            onClose={() => {}}
            onRemove={() => {}}
            onSubmit={() => {}}
          />
          <CreditOperationDialog
            operation="recharge"
            target={sampleAccount}
            saving={false}
            error=""
            onClose={() => {}}
            onSubmit={() => {}}
          />
        </div>,
      )
    })

    const html = host.innerHTML
    expect(html).toContain('text-[var(--fos-success)]')
    expect(html).toContain('text-[var(--fos-danger-text)]')
    expect(html).toContain('text-[var(--fos-warning)]')
    expect(html).toContain('fos-accounts-card')
    expect(html).toContain('fos-accounts-dialog')
    expect(html).not.toContain('text-emerald-300')
    expect(html).not.toContain('text-red-300')
    expect(html).not.toContain('text-red-200')
    expect(html).not.toContain('text-amber-300')
    expect(html).not.toContain('text-neutral-200')
  })

  it('removes dark hardcoded sticky shadows and pale dark-only text tokens from client, parts, and CSS sources', () => {
    const client = readRepo('src/components/frameos/FosAccountManagementClient.tsx')
    const parts = readRepo('src/components/frameos/FosAccountManagementParts.tsx')
    const css = readRepo('src/components/frameos/team-accounts.css')

    for (const source of [client, parts]) {
      expect(source).not.toContain('rgba(19,19,25,.92)')
      expect(source).not.toContain('shadow-[-12px_0_18px')
      expect(source).not.toContain('-my-3')
      expect(source).not.toContain('-my-4')
      expect(source).not.toMatch(/text-(?:sky|emerald|red|amber|violet|neutral)-200/)
      expect(source).not.toMatch(/text-(?:emerald|red|amber)-300/)
    }

    expect(client).toContain("import './team-accounts.css'")
    expect(client).toContain('fos-accounts-sticky-col')
    expect(client).toContain('sticky right-0')

    expect(css).toContain('html[data-nori-theme="light"]')
    expect(css).toContain('--fos-accounts-head-bg')
    expect(css).toContain('--fos-accounts-row-bg')
    expect(css).toContain('--fos-accounts-sticky-shadow')
    expect(css).toContain('clip-path: inset(0 0 0 -18px)')
    expect(css).not.toContain('linear-gradient')
    expect(css).not.toContain('radial-gradient')
  })
})
