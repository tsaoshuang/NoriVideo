// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetchMock, notifyMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  notifyMock: vi.fn(),
}))

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'manager-1',
        username: 'boss_team',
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
  useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode; [k: string]: unknown }) => (
    <a href={typeof href === 'string' ? href : '/'} {...rest}>{children}</a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  confirmAction: vi.fn(async () => true),
  notify: notifyMock,
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
  RatioPreviewIcon: () => <span data-icon="ratio" />,
  ShieldCheck: () => <span data-icon="shield" />,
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

vi.mock('@/lib/billing/client', () => ({
  createCreditIdempotencyKey: () => 'key-1',
  notifyBalanceChanges: vi.fn(),
  subscribeBalanceChanges: () => () => {},
}))

import { AccountConcurrencyModal } from '@/components/admin/AccountConcurrencyModal'
import { AdminConcurrencyPanel, type AdminConcurrencyUserItem } from '@/components/admin/AdminConcurrencyPanel'
import { AdminPersonalAccountsPanel } from '@/components/admin/AdminPersonalAccountsPanel'
import { FosAccountManagementClient } from '@/components/frameos/FosAccountManagementClient'
import { ApiConfigTabContainer } from '@/app/[locale]/profile/components/api-config-tab/ApiConfigTabContainer'
import { DefaultModelCards } from '@/app/[locale]/profile/components/api-config-tab/DefaultModelCards'

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

const SAMPLE_ITEMS: AdminConcurrencyUserItem[] = [
  {
    id: 'mgr-1',
    username: 'StudioBoss',
    role: 'admin',
    roleLabel: '管理账号',
    accountType: 'manager',
    managerId: null,
    managerName: null,
    status: 'active',
    phoneMasked: null,
    canEdit: true,
    concurrency: { analysis: 5, image: 5, video: 5, voice: 5, cap: 10 },
  },
  {
    id: 'sub-1',
    username: 'writer_alice',
    role: 'writer',
    roleLabel: '角色子账号',
    accountType: 'subaccount',
    managerId: 'mgr-1',
    managerName: 'StudioBoss',
    status: 'active',
    phoneMasked: null,
    canEdit: true,
    concurrency: { analysis: 5, image: 5, video: 5, voice: 5, cap: 5 },
  },
  {
    id: 'per-1',
    username: 'CreatorBob',
    role: 'personal',
    roleLabel: '个人用户',
    accountType: 'personal',
    managerId: null,
    managerName: null,
    status: 'active',
    phoneMasked: '138****5678',
    canEdit: true,
    concurrency: { analysis: 8, image: 8, video: 6, voice: 5, cap: 10 },
  },
]

describe('5/10 independent user concurrency management UI', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    apiFetchMock.mockReset()
    notifyMock.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ''
  })

  it('AccountConcurrencyModal supports 5/10 presets, auto-clamps channels on cap drop, saves custom config, and guards double-clicks', async () => {
    const onSaved = vi.fn()
    const onClose = vi.fn()
    let resolvePendingPatch: ((res: Response) => void) | null = null

    apiFetchMock.mockImplementation((url, init) => {
      if (url === '/api/admin/accounts/sub-1/concurrency' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        if (body.preset === 'standard_5') {
          return new Promise<Response>((resolve) => {
            resolvePendingPatch = resolve
          })
        }
        return Promise.resolve(jsonResponse({
          success: true,
          userId: 'sub-1',
          concurrency: {
            analysis: Number(body.analysis ?? 4),
            image: Number(body.image ?? 4),
            video: Number(body.video ?? 3),
            voice: Number(body.voice ?? 2),
            cap: Number(body.cap ?? 4),
          },
        }))
      }
      return Promise.resolve(jsonResponse({ success: true }))
    })

    await act(async () => {
      root.render(
        <AccountConcurrencyModal
          open
          target={{
            id: 'sub-1',
            username: 'writer_alice',
            role: 'writer',
            accountType: 'subaccount',
            managerName: 'StudioBoss',
            concurrency: { analysis: 8, image: 7, video: 6, voice: 5, cap: 10 },
          }}
          onClose={onClose}
          onSaved={onSaved}
        />,
      )
    })

    const modal = document.body.querySelector('[data-testid="account-concurrency-modal"]')
    expect(modal?.textContent).toContain('团队子账号（独立池）')
    expect(modal?.textContent).toContain('主号：StudioBoss')

    // Double-click preset standard_5 while in-flight -> only 1 PATCH issued
    const preset5Btn = document.body.querySelector('[data-testid="concurrency-preset-standard_5"]') as HTMLButtonElement
    await act(async () => {
      preset5Btn.click()
      preset5Btn.click()
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePendingPatch?.(jsonResponse({
        success: true,
        userId: 'sub-1',
        concurrency: { analysis: 5, image: 5, video: 5, voice: 5, cap: 5 },
      }))
    })
    await flush(3)

    expect(onSaved).toHaveBeenCalledWith({ analysis: 5, image: 5, video: 5, voice: 5, cap: 5 })
    expect(document.body.querySelector('[data-testid="concurrency-modal-notice"]')?.textContent).toContain('标准 5/5')

    // Lower cap to 3 -> all 4 channel inputs clamp to <= 3 automatically
    const capInput = document.body.querySelector('[data-testid="concurrency-input-cap"]') as HTMLInputElement
    await act(async () => {
      setInputValue(capInput, '3')
    })
    const analysisInput = document.body.querySelector('[data-testid="concurrency-input-analysis"]') as HTMLInputElement
    const imageInput = document.body.querySelector('[data-testid="concurrency-input-image"]') as HTMLInputElement
    const videoInput = document.body.querySelector('[data-testid="concurrency-input-video"]') as HTMLInputElement
    const voiceInput = document.body.querySelector('[data-testid="concurrency-input-voice"]') as HTMLInputElement
    expect(analysisInput.value).toBe('3')
    expect(imageInput.value).toBe('3')
    expect(videoInput.value).toBe('3')
    expect(voiceInput.value).toBe('3')

    // Raise cap to 8, set video=7, save custom config
    await act(async () => {
      setInputValue(capInput, '8')
      setInputValue(videoInput, '7')
    })
    const saveBtn = document.body.querySelector('[data-testid="concurrency-save-btn"]') as HTMLButtonElement
    await act(async () => {
      saveBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush(3)

    expect(apiFetchMock).toHaveBeenLastCalledWith(
      '/api/admin/accounts/sub-1/concurrency',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ cap: 8, analysis: 3, image: 3, video: 7, voice: 3 }),
      }),
    )
    expect(onSaved).toHaveBeenLastCalledWith({ cap: 8, analysis: 3, image: 3, video: 7, voice: 3 })
  })

  it('AdminConcurrencyPanel filters account types, searches, runs quick 5/10 presets with double-click guard, and opens modal', async () => {
    let resolveSlowPreset: ((res: Response) => void) | null = null

    apiFetchMock.mockImplementation((url, init) => {
      if (url.startsWith('/api/admin/accounts/concurrency')) {
        return Promise.resolve(jsonResponse({
          success: true,
          operatorRole: 'super_admin',
          defaultCap: 10,
          defaultConcurrency: 5,
          items: SAMPLE_ITEMS,
          summary: {
            total: 3,
            customConfigured: 2,
            cappedAt5: 1,
            cappedAt10: 2,
            subaccounts: 1,
            managers: 1,
            personal: 1,
          },
        }))
      }
      if (url === '/api/admin/accounts/sub-1/concurrency' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { preset?: string; cap?: number; analysis?: number; image?: number; video?: number; voice?: number }
        if (body.preset === 'max_10') {
          return new Promise<Response>((resolve) => {
            resolveSlowPreset = resolve
          })
        }
        return Promise.resolve(jsonResponse({
          success: true,
          userId: 'sub-1',
          concurrency: {
            analysis: body.analysis ?? 6,
            image: body.image ?? 6,
            video: body.video ?? 6,
            voice: body.voice ?? 6,
            cap: body.cap ?? 10,
          },
        }))
      }
      return Promise.resolve(jsonResponse({ success: true }))
    })

    await act(async () => {
      root.render(<AdminConcurrencyPanel />)
    })
    await flush()

    expect(host.textContent).toContain('总独立账号 3')
    expect(host.textContent).toContain('团队子账号（独立池） 1')
    expect(host.textContent).toContain('主号：StudioBoss')
    expect(host.querySelectorAll('tbody tr')).toHaveLength(3)

    // Filter subaccounts
    await act(async () => {
      (host.querySelector('[data-testid="concurrency-filter-subaccount"]') as HTMLButtonElement).click()
    })
    await flush(3)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(host.textContent).toContain('writer_alice')

    // Filter personal & back to all
    await act(async () => {
      (host.querySelector('[data-testid="concurrency-filter-personal"]') as HTMLButtonElement).click()
    })
    await flush(3)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(host.textContent).toContain('CreatorBob')

    await act(async () => {
      (host.querySelector('[data-testid="concurrency-filter-all"]') as HTMLButtonElement).click()
    })
    await flush(3)

    // Search by parent manager name
    const searchInput = host.querySelector('input[placeholder*="搜索账号名"]') as HTMLInputElement
    await act(async () => {
      setInputValue(searchInput, 'alice')
    })
    await flush(18)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)

    // Quick preset 设为 10 with double-click guard
    const quick10 = host.querySelector('[data-testid="concurrency-quick-10-sub-1"]') as HTMLButtonElement
    await act(async () => {
      quick10.click()
      quick10.click()
    })
    const patchCallsBeforeResolve = apiFetchMock.mock.calls.filter(
      ([u, i]) => u === '/api/admin/accounts/sub-1/concurrency' && i?.method === 'PATCH',
    )
    expect(patchCallsBeforeResolve).toHaveLength(1)
    expect(JSON.parse(String(patchCallsBeforeResolve[0]?.[1]?.body))).toEqual({ preset: 'max_10' })

    await act(async () => {
      resolveSlowPreset?.(jsonResponse({
        success: true,
        userId: 'sub-1',
        concurrency: { analysis: 10, image: 10, video: 10, voice: 10, cap: 10 },
      }))
    })
    await flush(3)

    expect(host.querySelector('[data-testid="concurrency-row-sub-1"]')?.textContent).toContain('上限 10')
    expect(host.textContent).toContain('高并发 10 上限 3')

    // Open fine-tuning modal & save
    await act(async () => {
      (host.querySelector('[data-testid="concurrency-edit-sub-1"]') as HTMLButtonElement).click()
    })
    expect(document.body.querySelector('[data-testid="account-concurrency-modal"]')).not.toBeNull()
    const capInput = document.body.querySelector('[data-testid="concurrency-input-cap"]') as HTMLInputElement
    await act(async () => {
      setInputValue(capInput, '6')
    })
    const saveBtn = document.body.querySelector('[data-testid="concurrency-save-btn"]') as HTMLButtonElement
    await act(async () => {
      saveBtn.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flush(3)
    expect(host.querySelector('[data-testid="concurrency-row-sub-1"]')?.textContent).toContain('上限 6')
  })

  it('Profile DefaultModelCards and ApiConfigTabContainer isolate subaccount 5/10 concurrency from workspace default models', async () => {
    const onConcurrencyChange = vi.fn()
    const onUpdateDefaultModel = vi.fn()

    await act(async () => {
      root.render(
        <DefaultModelCards
          t={(k) => k}
          defaultModels={{ analysisModel: 'nori::gpt-5', videoModel: 'nori::seedance', characterModel: 'nori::img' }}
          getEnabledModelsByType={(type) => [{ modelKey: `nori::${type}`, modelId: `model-${type}` }]}
          parseModelKey={(k) => {
            const [provider, modelId] = (k || '').split('::')
            return provider && modelId ? { provider, modelId } : null
          }}
          encodeModelKey={(p, m) => `${p}::${m}`}
          updateDefaultModel={onUpdateDefaultModel}
          batchUpdateDefaultModels={vi.fn()}
          extractCapabilityFieldsFromModel={() => []}
          toCapabilityFieldLabel={(f) => f}
          capabilityDefaults={{}}
          updateCapabilityDefault={vi.fn()}
          parseBySample={(v) => v}
          workflowConcurrency={{ analysis: 4, image: 5, video: 3 }}
          workflowConcurrencyCap={5}
          canEditWorkspaceModels={false}
          handleWorkflowConcurrencyChange={onConcurrencyChange}
        />,
      )
    })

    expect(host.querySelector('[data-testid="subaccount-readonly-models-banner"]')).not.toBeNull()
    const analysisInput = host.querySelector('[data-testid="concurrency-input-analysis"]') as HTMLInputElement
    const imageInput = host.querySelector('[data-testid="concurrency-input-image"]') as HTMLInputElement
    const videoInput = host.querySelector('[data-testid="concurrency-input-video"]') as HTMLInputElement
    expect(analysisInput.max).toBe('5')
    expect(imageInput.max).toBe('5')
    expect(videoInput.max).toBe('5')
    expect(host.querySelector('[data-testid="concurrency-cap-pill-analysis"]')?.textContent).toContain('上限5')
    expect(host.querySelectorAll('fieldset[disabled]').length).toBeGreaterThanOrEqual(4)

    await act(async () => {
      setInputValue(analysisInput, '5')
    })
    expect(onConcurrencyChange).toHaveBeenCalledWith('analysis', '5')

    // Now test ApiConfigTabContainer subaccount PUT sends ONLY { workflowConcurrency }
    apiFetchMock.mockImplementation((url, init) => {
      if (url === '/api/user/api-config' && (!init || init.method === undefined || init.method === 'GET')) {
        return Promise.resolve(jsonResponse({
          providers: [],
          models: [],
          defaultModels: { analysisModel: 'nori::llm' },
          capabilityDefaults: {},
          workflowConcurrency: { analysis: 5, image: 5, video: 5 },
          workflowConcurrencyPolicy: { analysis: 5, image: 5, video: 5, voice: 5, cap: 5 },
          canEditWorkspaceModels: false,
        }))
      }
      if (url === '/api/user/api-config' && init?.method === 'PUT') {
        return Promise.resolve(jsonResponse({ success: true }))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<ApiConfigTabContainer />)
    })
    await flush()

    const containerAnalysisInput = host.querySelector('[data-testid="concurrency-input-analysis"]') as HTMLInputElement
    expect(containerAnalysisInput.max).toBe('5')

    await act(async () => {
      setInputValue(containerAnalysisInput, '9')
    })
    await flush(3)

    const putCall = apiFetchMock.mock.calls.find(([u, i]) => u === '/api/user/api-config' && i?.method === 'PUT')
    expect(putCall).toBeDefined()
    const putPayload = JSON.parse(String(putCall?.[1]?.body)) as Record<string, unknown>
    expect(putPayload).toEqual({
      workflowConcurrency: { analysis: 5, image: 5, video: 5 },
    })
    expect(putPayload.defaultModels).toBeUndefined()
    expect(putPayload.capabilityDefaults).toBeUndefined()
  })

  it('Team Management and Personal Accounts panels render concurrency and update via AccountConcurrencyModal', async () => {
    apiFetchMock.mockImplementation((url, init) => {
      if (url.startsWith('/api/admin/accounts?')) {
        return Promise.resolve(jsonResponse({
          workspaces: [
            {
              manager: {
                id: 'manager-1',
                username: 'boss_team',
                role: 'admin',
                status: 'active',
                projectLeader: false,
                isPlatformAdmin: false,
                isManager: true,
                parentAccountId: 'super-1',
                workspaceOwnerId: null,
                credits: { coins: 0, points: 5000 },
                pointMode: null,
                dailyLimitPoints: null,
                createdAt: '2026-12-01T00:00:00.000Z',
                updatedAt: '2026-12-01T00:00:00.000Z',
                lastLoginAt: null,
                usage: { calls: 0, cost: 0, lastUsedAt: null, byType: [] },
              },
              subaccounts: [
                {
                  id: 'sub-1',
                  username: 'writer_alice',
                  role: 'writer',
                  status: 'active',
                  projectLeader: false,
                  isPlatformAdmin: false,
                  isManager: false,
                  parentAccountId: 'manager-1',
                  workspaceOwnerId: 'manager-1',
                  credits: { coins: 0, points: 100 },
                  pointMode: 'unlimited',
                  dailyLimitPoints: null,
                  createdAt: '2026-12-01T00:00:00.000Z',
                  updatedAt: '2026-12-01T00:00:00.000Z',
                  lastLoginAt: null,
                  usage: { calls: 0, cost: 0, lastUsedAt: null, byType: [] },
                },
              ],
              usage: { projects: 1, assets: 1, calls: 0, cost: 0, lastUsedAt: null, byType: [] },
            },
          ],
        }))
      }
      if (url.startsWith('/api/admin/accounts/concurrency')) {
        return Promise.resolve(jsonResponse({ success: true, items: [SAMPLE_ITEMS[1]] }))
      }
      if (url.startsWith('/api/admin/accounts/personal')) {
        return Promise.resolve(jsonResponse({
          users: [
            {
              id: 'per-1',
              name: 'CreatorBob',
              status: 'active',
              phoneMasked: '138****5678',
              inviteCode: 'INV01',
              membershipTier: 'pro',
              createdAt: '2026-12-01T00:00:00.000Z',
              lastLoginAt: null,
              balancePoints: 500,
              frozenPoints: 0,
              totalSpentPoints: 100,
              expiringPoints: 200,
              permanentPoints: 300,
              workspaceMode: 'personal',
              concurrency: { analysis: 5, image: 5, video: 5, voice: 5, cap: 5 },
            },
          ],
          total: 1,
        }))
      }
      if (url === '/api/admin/accounts/sub-1/concurrency' && init?.method === 'PATCH') {
        return Promise.resolve(jsonResponse({
          success: true,
          userId: 'sub-1',
          concurrency: { analysis: 10, image: 10, video: 10, voice: 10, cap: 10 },
        }))
      }
      if (url === '/api/admin/accounts/per-1/concurrency' && init?.method === 'PATCH') {
        return Promise.resolve(jsonResponse({
          success: true,
          userId: 'per-1',
          concurrency: { analysis: 10, image: 10, video: 10, voice: 10, cap: 10 },
        }))
      }
      return Promise.resolve(jsonResponse({ success: true }))
    })

    await act(async () => {
      root.render(<FosAccountManagementClient />)
    })
    await flush()

    expect(host.querySelector('[data-testid="subaccount-concurrency-cell-sub-1"]')?.textContent).toContain('5/5/5 · 上限5')
    await act(async () => {
      (host.querySelector('[data-testid="subaccount-concurrency-sub-1"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      (document.body.querySelector('[data-testid="concurrency-preset-max_10"]') as HTMLButtonElement).click()
    })
    await flush(3)
    expect(host.querySelector('[data-testid="subaccount-concurrency-cell-sub-1"]')?.textContent).toContain('10/10/10 · 上限10')

    await act(async () => {
      root.render(<AdminPersonalAccountsPanel />)
    })
    await flush()
    expect(host.textContent).toContain('并发 5/5')
    const personalConcBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('并发 5')) as HTMLButtonElement
    expect(personalConcBtn).toBeDefined()
    await act(async () => {
      personalConcBtn.click()
    })
    await act(async () => {
      (document.body.querySelector('[data-testid="concurrency-preset-max_10"]') as HTMLButtonElement).click()
    })
    await flush(3)
    expect(host.textContent).toContain('并发 10')
  })

  it('AdminConcurrencyPanel preserves global summary counts when updating a filtered subaccount row', async () => {
    apiFetchMock.mockImplementation((url, init) => {
      if (url.startsWith('/api/admin/accounts/concurrency')) {
        const parsed = new URL(url, 'http://localhost')
        const filterType = parsed.searchParams.get('accountType')
        const items = filterType === 'subaccount'
          ? SAMPLE_ITEMS.filter((item) => item.accountType === 'subaccount')
          : SAMPLE_ITEMS
        return Promise.resolve(jsonResponse({
          success: true,
          operatorRole: 'super_admin',
          defaultCap: 10,
          defaultConcurrency: 5,
          items,
          summary: {
            total: 3,
            customConfigured: 2,
            cappedAt5: 1,
            cappedAt10: 2,
            subaccounts: 1,
            managers: 1,
            personal: 1,
          },
        }))
      }
      if (url === '/api/admin/accounts/sub-1/concurrency' && init?.method === 'PATCH') {
        return Promise.resolve(jsonResponse({
          success: true,
          userId: 'sub-1',
          concurrency: { analysis: 10, image: 10, video: 10, voice: 10, cap: 10 },
        }))
      }
      return Promise.resolve(jsonResponse({ success: true }))
    })

    await act(async () => {
      root.render(<AdminConcurrencyPanel />)
    })
    await flush()

    await act(async () => {
      (host.querySelector('[data-testid="concurrency-filter-subaccount"]') as HTMLButtonElement).click()
    })
    await flush()
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)

    await act(async () => {
      (host.querySelector('[data-testid="concurrency-quick-10-sub-1"]') as HTMLButtonElement).click()
    })
    await flush(3)

    expect(host.textContent).toContain('总独立账号 3')
    expect(host.textContent).toContain('管理账号 1')
    expect(host.textContent).toContain('个人用户 1')
    expect(host.textContent).toContain('高并发 10 上限 3')
    expect(host.textContent).toContain('限额 ≤5 0')
  })
})
