// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  apiFetchMock,
  notifyBalanceChangedMock,
  subscribeBalanceChangesMock,
  notifyMock,
  copyMock,
  sessionRef,
} = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  notifyBalanceChangedMock: vi.fn(),
  subscribeBalanceChangesMock: vi.fn(() => () => {}),
  notifyMock: vi.fn(),
  copyMock: vi.fn(async () => true),
  sessionRef: {
    current: {
      data: {
        user: {
          id: 'u-1',
          name: '创作者A',
          role: 'personal',
          accountLayer: 'personal_user',
          accessUnlocked: false,
          phoneMasked: '138****0001',
        },
      },
      status: 'authenticated',
      update: vi.fn(async () => null),
    },
  },
}))

vi.mock('next-auth/react', () => ({
  useSession: () => sessionRef.current,
  signOut: vi.fn(),
}))

vi.mock('next-intl', () => ({
  useLocale: () => 'zh',
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/zh/works',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/brand/NoriBrandMark', () => ({
  NoriBrandMark: () => <span />,
}))

vi.mock('@/components/ui/QrCodeCanvas', () => ({
  QrCodeCanvas: () => <span />,
}))

vi.mock('@/components/ui/icons', () => ({
  AlertCircle: () => null,
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
  ArrowRight: () => null,
  Check: () => null,
  CheckCircle2: () => null,
  Clapperboard: () => null,
  Clock3: () => null,
  Copy: () => null,
  Film: () => null,
  KeyRound: () => null,
  Loader2: () => null,
  Pause: () => null,
  Play: () => null,
  Plus: () => null,
  ShieldCheck: () => null,
  Sparkles: () => null,
}))

vi.mock('@/components/admin/PlatformAdminShell', () => ({
  AdminAlert: ({ children }: { children: ReactNode }) => <div role="alert">{children}</div>,
}))

vi.mock('@/lib/api-fetch', () => ({
  OPEN_PAYWALL_EVENT: 'nori:open-paywall',
  apiFetch: apiFetchMock,
}))

vi.mock('@/lib/billing/client', () => ({
  notifyBalanceChanged: notifyBalanceChangedMock,
  subscribeBalanceChanges: subscribeBalanceChangesMock,
}))

vi.mock('@/lib/ui/feedback', () => ({
  notify: notifyMock,
}))

vi.mock('@/lib/ui/clipboard', () => ({
  copyTextToClipboard: copyMock,
}))

import { CreditRedeemCard } from '@/components/billing/CreditRedeemCard'
import { BillingCenterClient } from '@/components/billing/BillingCenterClient'
import { GlobalPaywallModal } from '@/components/billing/GlobalPaywallModal'
import { PersonalAccessGateModal } from '@/components/billing/PersonalAccessGateModal'
import { FixedInviteCodeCard } from '@/components/invites/FixedInviteCodeCard'
import { AdminRedemptionCodesPanel } from '@/components/admin/AdminRedemptionCodesPanel'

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

describe('Credit Redemption UI, Fixed Invite Card, Admin Redemption Panel & Invite Prefill', () => {
  let container: HTMLDivElement
  let root: Root
  const originalFetch = globalThis.fetch

  function createMemStorage(): Storage {
    const map = new Map<string, string>()
    return {
      get length() { return map.size },
      clear: () => map.clear(),
      getItem: (key: string) => map.get(key) ?? null,
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      removeItem: (key: string) => { map.delete(key) },
      setItem: (key: string, value: string) => { map.set(key, String(value)) },
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const memLocal = createMemStorage()
    const memSession = createMemStorage()
    Object.defineProperty(window, 'localStorage', { value: memLocal, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: memLocal, configurable: true })
    Object.defineProperty(window, 'sessionStorage', { value: memSession, configurable: true })
    Object.defineProperty(globalThis, 'sessionStorage', { value: memSession, configurable: true })
    window.history.replaceState({}, '', '/zh/works')
    sessionRef.current = {
      data: {
        user: {
          id: 'u-1',
          name: '创作者A',
          role: 'personal',
          accountLayer: 'personal_user',
          accessUnlocked: false,
          phoneMasked: '138****0001',
        },
      },
      status: 'authenticated',
      update: vi.fn(async () => null),
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    globalThis.fetch = originalFetch
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('CreditRedeemCard prevents duplicate submit, notifies balance change, and shows API errors', async () => {
    const onRedeemed = vi.fn()
    let callCount = 0
    let resolvePost!: (res: Response) => void

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      if (String(urlRaw) === '/api/billing/redeem-code' && init?.method === 'POST') {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        return Promise.resolve(jsonResponse({ error: { message: '该兑换码已被领完、停用或已过期。' } }, 409))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<CreditRedeemCard onRedeemed={onRedeemed} />)
    })

    const input = container.querySelector('[data-testid="credit-redeem-input"]') as HTMLInputElement
    const submitBtn = container.querySelector('[data-testid="credit-redeem-submit"]') as HTMLButtonElement
    const form = submitBtn.closest('form') as HTMLFormElement

    // Set lowercase code with spaces -> should uppercase & strip invalid chars
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, ' rc1000test ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('RC1000TEST')

    // Rapid double submit -> only 1 fetch
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(callCount).toBe(1)

    await act(async () => {
      resolvePost(jsonResponse({
        success: true,
        code: 'RC1000TEST',
        pointsGranted: 1000,
        balanceAfterCny: 15,
        balanceAfterPoints: 1500,
        redeemedAt: '2026-12-08T08:00:00Z',
      }))
    })
    await flushUi()

    expect(container.querySelector('[data-testid="credit-redeem-success"]')?.textContent).toContain('+1,000 积分')
    expect(container.querySelector('[data-testid="credit-redeem-success"]')?.textContent).toContain('1,500')
    expect(notifyBalanceChangedMock).toHaveBeenCalledTimes(1)
    expect(onRedeemed).toHaveBeenCalledWith(expect.objectContaining({ code: 'RC1000TEST', pointsGranted: 1000 }))

    // Error handling on second redeem
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'RCEXPIRED')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(container.querySelector('[data-testid="credit-redeem-error"]')?.textContent).toContain('该兑换码已被领完、停用或已过期。')
  })

  it('FixedInviteCodeCard handles copy code/link, presets, custom days, and pause/resume', async () => {
    const patchCalls: Array<Record<string, unknown>> = []
    const onUpdated = vi.fn()
    const fixedCode = {
      id: 'fc-9',
      code: 'LMTEACHER1',
      label: '训练营',
      status: 'active',
      maxUses: 0,
      usedCount: 3,
      bonusPoints: 300,
      expiresAt: null,
      isExpired: false,
      createdAt: '2026-12-01T00:00:00Z',
    }

    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      if (String(urlRaw) === '/api/invites/codes' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>
        patchCalls.push(body)
        return Promise.resolve(jsonResponse({
          success: true,
          fixedCode: { ...fixedCode, ...body },
        }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(
        <FixedInviteCodeCard fixedCode={fixedCode} canIssue locale="zh" onUpdated={onUpdated} />,
      )
    })

    await act(async () => {
      ;(container.querySelector('[data-testid="fixed-copy-code-btn"]') as HTMLButtonElement).click()
    })
    expect(copyMock).toHaveBeenCalledWith('LMTEACHER1')

    await act(async () => {
      ;(container.querySelector('[data-testid="fixed-preset-24h"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchCalls[0]).toEqual({ expiresInHours: 24 })

    await act(async () => {
      ;(container.querySelector('[data-testid="fixed-toggle-status-btn"]') as HTMLButtonElement).click()
    })
    await flushUi()
    expect(patchCalls[1]).toEqual({ status: 'disabled' })
    expect(onUpdated).toHaveBeenCalledTimes(2)
  })

  it('AdminRedemptionCodesPanel loads list, creates codes batch, and toggles code status', async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = []
    apiFetchMock.mockImplementation((urlRaw: string, init?: RequestInit) => {
      const url = String(urlRaw)
      const method = init?.method || 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      requests.push({ url, method, body })
      if (url.startsWith('/api/admin/redemption-codes') && method === 'GET') {
        return Promise.resolve(jsonResponse({
          success: true,
          summary: { totalCodes: 1, activeCodes: 1, totalRedemptions: 2, totalPointsGranted: 2000 },
          codes: [
            {
              id: 'rc-1',
              code: 'RCEXISTING1',
              label: '老用户福利',
              points: 1000,
              maxUses: 10,
              usedCount: 2,
              maxUsesPerUser: 1,
              status: 'active',
              expiresAt: null,
              createdAt: '2026-12-01T00:00:00Z',
              recentRedemptions: [],
            },
          ],
          total: 1,
        }))
      }
      if (url === '/api/admin/redemption-codes' && method === 'POST') {
        return Promise.resolve(jsonResponse({
          success: true,
          codes: [
            { id: 'rc-new-1', code: 'RCNEW0001', label: '双十二福利', points: 2000, maxUses: 5, usedCount: 0, maxUsesPerUser: 1, status: 'active', expiresAt: null, createdAt: '2026-12-08T00:00:00Z' },
          ],
        }, 201))
      }
      if (url === '/api/admin/redemption-codes' && method === 'PATCH') {
        return Promise.resolve(jsonResponse({ success: true }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<AdminRedemptionCodesPanel />)
    })
    await flushUi()

    expect(container.textContent).toContain('RCEXISTING1')
    expect(container.textContent).toContain('兑换码总数 1')

    const pointsInput = container.querySelector('[data-testid="admin-redeem-points-input"]') as HTMLInputElement
    const maxUsesInput = container.querySelector('[data-testid="admin-redeem-max-uses-input"]') as HTMLInputElement
    const labelInput = container.querySelector('[data-testid="admin-redeem-label-input"]') as HTMLInputElement
    const createBtn = container.querySelector('[data-testid="admin-create-redemption-code-btn"]') as HTMLButtonElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!

    await act(async () => {
      setter.call(pointsInput, '2000')
      pointsInput.dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(maxUsesInput, '5')
      maxUsesInput.dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(labelInput, '双十二福利')
      labelInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      ;(createBtn.closest('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const postReq = requests.find((r) => r.method === 'POST')
    expect(postReq?.body).toMatchObject({ points: 2000, maxUses: 5, maxUsesPerUser: 1, count: 1, label: '双十二福利' })
    expect(container.querySelector('[data-testid="admin-created-redemption-codes"]')?.textContent).toContain('RCNEW0001')

    const disableBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '停用') as HTMLButtonElement
    await act(async () => {
      disableBtn.click()
    })
    await flushUi()
    expect(requests.some((r) => r.method === 'PATCH' && r.body?.id === 'rc-1' && r.body?.status === 'disabled')).toBe(true)
  })

  it('mounts CreditRedeemCard in BillingCenterClient (hidden for super_admin) and GlobalPaywallModal, and prefills/clears PersonalAccessGateModal', async () => {
    apiFetchMock.mockImplementation((urlRaw: string) => {
      const url = String(urlRaw)
      if (url === '/api/billing/overview') {
        return Promise.resolve(jsonResponse({
          billingMode: 'ENFORCE',
          workspaceMode: 'personal',
          isOwner: true,
          canBuyCredits: true,
          balancePoints: 500,
          frozenPoints: 0,
          totalSpentPoints: 100,
          expiringPoints: 0,
          permanentPoints: 500,
          nextExpiringBucket: null,
          plans: [],
          enabledProviders: [{ provider: 'mock', sandbox: true }],
          recentOrders: [],
        }))
      }
      if (url === '/api/auth/unlock-access') {
        return Promise.resolve(jsonResponse({ unlockedByCode: 'LMLINK99', trialPointsGranted: 300 }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    // 1. BillingCenterClient shows CreditRedeemCard for personal user
    await act(async () => {
      root.render(<BillingCenterClient />)
    })
    await flushUi()
    expect(container.querySelector('[data-testid="credit-redeem-card"]')).not.toBeNull()

    // 2. Hidden for super_admin
    sessionRef.current = {
      ...sessionRef.current,
      data: { ...sessionRef.current.data, user: { ...sessionRef.current.data.user, role: 'super_admin' } },
    }
    await act(async () => {
      root.render(<BillingCenterClient />)
    })
    await flushUi()
    expect(container.querySelector('[data-testid="credit-redeem-card"]')).toBeNull()

    // 3. GlobalPaywallModal mounts compact CreditRedeemCard for normal user
    sessionRef.current = {
      ...sessionRef.current,
      data: { ...sessionRef.current.data, user: { ...sessionRef.current.data.user, role: 'personal' } },
    }
    await act(async () => {
      root.render(<GlobalPaywallModal />)
    })
    await act(async () => {
      window.dispatchEvent(new CustomEvent('nori:open-paywall', { detail: { path: '/api/test', message: '积分不足' } }))
    })
    await flushUi()
    expect(container.querySelector('[data-testid="credit-redeem-card-compact"]')).not.toBeNull()

    // 4. PersonalAccessGateModal reads localStorage fallback and clears both storages after unlock
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/auth/unlock-access')) {
        return jsonResponse({ unlockedByCode: 'LMLINK99', trialPointsGranted: 300 })
      }
      return jsonResponse({})
    }) as typeof fetch
    window.localStorage.setItem('lm_prefill_access_code', 'LMLINK99')
    await act(async () => {
      root.render(<PersonalAccessGateModal />)
    })
    await flushUi()

    const gateInput = container.querySelector('[data-testid="access-gate-invite-input"]') as HTMLInputElement
    expect(gateInput.value).toBe('LMLINK99')

    await act(async () => {
      ;(gateInput.closest('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(window.sessionStorage.getItem('lm_prefill_access_code')).toBeNull()
    expect(window.localStorage.getItem('lm_prefill_access_code')).toBeNull()

    // 5. Static invite forwarding contract checks on home/signin/signup
    const homeSrc = readFileSync(path.join(process.cwd(), 'src/app/[locale]/page.tsx'), 'utf8')
    const signinSrc = readFileSync(path.join(process.cwd(), 'src/app/[locale]/auth/signin/page.tsx'), 'utf8')
    const signupSrc = readFileSync(path.join(process.cwd(), 'src/app/[locale]/auth/signup/page.tsx'), 'utf8')
    expect(homeSrc).toContain('resolvedSearch.code')
    expect(signinSrc).toContain('lm_prefill_access_code')
    expect(signinSrc).toContain('signupQuery')
    expect(signupSrc).toContain('localStorage.setItem')
  })
})
