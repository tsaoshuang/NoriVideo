// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import zhProfile from '../../../messages/zh/profile.json'
import enProfile from '../../../messages/en/profile.json'

const {
  apiFetchMock,
  notifyMock,
  useSessionSpy,
  updateSessionMock,
  sessionRef,
} = vi.hoisted(() => {
  const updateFn = vi.fn(async () => null)
  const sessionHolder = {
    current: {
      data: {
        user: {
          id: 'u-personal-1',
          name: '创作者_A1',
          email: null as string | null,
          role: 'personal',
          accountLayer: 'personal_user',
          billingOrigin: 'self_serve',
          phoneMasked: '138****0001',
        },
      },
      status: 'authenticated' as const,
      update: updateFn,
    },
  }
  return {
    apiFetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
    notifyMock: vi.fn(),
    useSessionSpy: vi.fn(() => sessionHolder.current),
    updateSessionMock: updateFn,
    sessionRef: sessionHolder,
  }
})

vi.mock('next-auth/react', () => ({
  useSession: () => useSessionSpy(),
  signOut: vi.fn(),
}))

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => (key: string) => {
    if (ns === 'common') return key === 'loading' ? '加载中…' : key
    if (ns !== 'profile') return key
    const parts = key.split('.')
    let curr: unknown = zhProfile
    for (const part of parts) {
      curr = curr && typeof curr === 'object' ? (curr as Record<string, unknown>)[part] : undefined
    }
    return typeof curr === 'string' ? curr : key
  },
}))

vi.mock('next/dynamic', () => ({
  default: () => function DynamicStub() {
    return <div data-testid="api-config-tab" />
  },
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => (
    <a href={typeof rest.href === 'string' ? rest.href : '#'}>{children}</a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/components/Navbar', () => ({
  default: () => <nav data-testid="navbar" />,
}))

vi.mock('@/components/frameos/ViewportDialogLayer', () => ({
  ViewportDialogLayer: ({ children }: { children: ReactNode }) => <div data-testid="viewport-dialog">{children}</div>,
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/lib/ui/feedback', () => ({
  notify: (...args: unknown[]) => notifyMock(...args),
  confirmAction: vi.fn(async () => true),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

import { AccountModal } from '@/components/frameos/FosShellModals'
import ProfilePage from '@/app/[locale]/profile/page'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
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

describe('Personal self-service username editing UI', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
    apiFetchMock.mockReset()
    notifyMock.mockReset()
    useSessionSpy.mockClear()
    updateSessionMock.mockReset()
    sessionRef.current = {
      data: {
        user: {
          id: 'u-personal-1',
          name: '创作者_A1',
          email: null,
          role: 'personal',
          accountLayer: 'personal_user',
          billingOrigin: 'self_serve',
          phoneMasked: '138****0001',
        },
      },
      status: 'authenticated',
      update: updateSessionMock,
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('renders AccountModal without SessionProvider and hides edit button unless canEditUsername=true', async () => {
    await act(async () => {
      root.render(<AccountModal account="theme-test" onLogout={vi.fn()} onClose={vi.fn()} />)
    })
    expect(useSessionSpy).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="edit-username-button"]')).toBeNull()
    expect(host.querySelector('[data-testid="account-modal-username"]')?.textContent).toBe('theme-test')

    await act(async () => {
      root.render(
        <AccountModal
          account="b2b_team_user"
          workspaceMode="team"
          canEditUsername={false}
          onLogout={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    })
    expect(host.querySelector('[data-testid="edit-username-button"]')).toBeNull()
  })

  it('submits PATCH /api/user/profile, updates displayed username, and calls onUsernameUpdated', async () => {
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ success: true, username: '新星导演' }))
    const onUsernameUpdated = vi.fn(async () => {})

    await act(async () => {
      root.render(
        <AccountModal
          account="创作者_A1"
          workspaceMode="personal"
          canEditUsername={true}
          onUsernameUpdated={onUsernameUpdated}
          onLogout={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    })

    const editBtn = host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement
    expect(editBtn).not.toBeNull()

    await act(async () => {
      editBtn.click()
    })

    const input = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.value).toBe('创作者_A1')

    await act(async () => {
      setInputValue(input, '  新星导演  ')
    })

    const saveBtn = host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement
    await act(async () => {
      saveBtn.click()
    })

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock).toHaveBeenCalledWith('/api/user/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '新星导演' }),
    })
    expect(host.querySelector('[data-testid="edit-username-input"]')).toBeNull()
    expect(host.querySelector('[data-testid="account-modal-username"]')?.textContent).toBe('新星导演')
    expect(onUsernameUpdated).toHaveBeenCalledWith('新星导演')
    expect(notifyMock).toHaveBeenCalledWith('用户名已修改', 'success')
  })

  it('displays 409 conflict inline without closing edit form and guards double-click', async () => {
    let resolveDeferred!: (value: Response) => void
    const deferred = new Promise<Response>((resolve) => { resolveDeferred = resolve })
    apiFetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'USERNAME_TAKEN', message: '该用户名已被占用，请更换其他名称。' } }, 409))
      .mockReturnValueOnce(deferred)

    const onUsernameUpdated = vi.fn()

    await act(async () => {
      root.render(
        <AccountModal
          account="创作者_A1"
          workspaceMode="personal"
          canEditUsername={true}
          onUsernameUpdated={onUsernameUpdated}
          onLogout={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    })

    await act(async () => {
      ;(host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement).click()
    })

    const input = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(input, '已被占用名')
    })
    await act(async () => {
      ;(host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement).click()
    })

    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('该用户名已被占用，请更换其他名称')
    expect(host.querySelector('[data-testid="edit-username-input"]')).not.toBeNull()
    expect(onUsernameUpdated).not.toHaveBeenCalled()

    await act(async () => {
      setInputValue(host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement, '可用新名字')
    })

    const saveBtn = host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement
    await act(async () => {
      saveBtn.click()
      saveBtn.click()
    })

    expect(apiFetchMock).toHaveBeenCalledTimes(2)
    expect((host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      resolveDeferred(jsonResponse({ success: true, username: '可用新名字' }, 200))
    })

    expect(host.querySelector('[data-testid="account-modal-username"]')?.textContent).toBe('可用新名字')
    expect(onUsernameUpdated).toHaveBeenCalledWith('可用新名字')
  })

  it('rejects phone number and invalid client-side usernames before fetching', async () => {
    await act(async () => {
      root.render(
        <AccountModal
          account="创作者_A1"
          workspaceMode="personal"
          canEditUsername={true}
          onLogout={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    })

    await act(async () => {
      ;(host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement).click()
    })

    for (const invalid of ['13800138000', '+8613912345678', 'a', 'deleted-user1', 'bad<tag>']) {
      const input = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
      await act(async () => {
        setInputValue(input, invalid)
      })
      await act(async () => {
        ;(host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement).click()
      })
      expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy()
      expect(apiFetchMock).not.toHaveBeenCalled()
    }
  })

  it('supports Escape to cancel inline editing without closing modal and Enter to submit', async () => {
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ success: true, username: '键盘确认名' }))
    const onClose = vi.fn()

    await act(async () => {
      root.render(
        <AccountModal
          account="创作者_A1"
          workspaceMode="personal"
          canEditUsername={true}
          onLogout={vi.fn()}
          onClose={onClose}
        />,
      )
    })

    await act(async () => {
      ;(host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement).click()
    })
    const input = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(input, '临时修改')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })

    expect(host.querySelector('[data-testid="edit-username-input"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      ;(host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement).click()
    })
    const input2 = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(input2, '键盘确认名')
    })
    await act(async () => {
      input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    expect(apiFetchMock).toHaveBeenCalledWith('/api/user/profile', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ username: '键盘确认名' }),
    }))
    expect(host.querySelector('[data-testid="account-modal-username"]')?.textContent).toBe('键盘确认名')
  })

  it('shows username editor on /profile for personal user, calls updateSession on save, and hides for B2B writer', async () => {
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ success: true, username: '侧栏新昵称' }))

    await act(async () => {
      root.render(<ProfilePage />)
    })

    expect(host.querySelector('[data-testid="profile-username"]')?.textContent).toBe('创作者_A1')
    const editBtn = host.querySelector('[data-testid="edit-username-button"]') as HTMLButtonElement
    expect(editBtn).not.toBeNull()

    await act(async () => {
      editBtn.click()
    })
    const input = host.querySelector('[data-testid="edit-username-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(input, '侧栏新昵称')
    })
    await act(async () => {
      ;(host.querySelector('[data-testid="save-username-button"]') as HTMLButtonElement).click()
    })

    expect(apiFetchMock).toHaveBeenCalledWith('/api/user/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '侧栏新昵称' }),
    })
    expect(host.querySelector('[data-testid="profile-username"]')?.textContent).toBe('侧栏新昵称')
    expect(updateSessionMock).toHaveBeenCalledWith({ name: '侧栏新昵称' })

    // B2B writer subaccount must NOT see username editor
    sessionRef.current = {
      data: {
        user: {
          id: 'u-writer-1',
          name: 'b2b_writer_01',
          email: null,
          role: 'writer',
          accountLayer: 'team_member',
          billingOrigin: 'b2b_managed',
          phoneMasked: null as unknown as string,
        },
      },
      status: 'authenticated',
      update: updateSessionMock,
    }
    await act(async () => {
      root.render(<ProfilePage />)
    })
    expect(host.querySelector('[data-testid="profile-username"]')?.textContent).toBe('b2b_writer_01')
    expect(host.querySelector('[data-testid="edit-username-button"]')).toBeNull()
  })

  it('maintains zh/en profile i18n key parity and keeps client components free of useSession/Node-only imports', () => {
    expect(Object.keys(zhProfile.editUsername).sort()).toEqual(Object.keys(enProfile.editUsername).sort())
    for (const val of Object.values(enProfile.editUsername)) {
      expect(val.trim().length).toBeGreaterThan(0)
    }

    const editorSource = readFileSync(path.join(process.cwd(), 'src/components/account/UsernameEditor.tsx'), 'utf8')
    const modalsSource = readFileSync(path.join(process.cwd(), 'src/components/frameos/FosShellModals.tsx'), 'utf8')
    expect(editorSource).not.toContain('useSession')
    expect(editorSource).not.toContain('personal-signup')
    expect(modalsSource).not.toContain('useSession')
    expect(modalsSource).not.toContain('personal-signup')
  })
})
