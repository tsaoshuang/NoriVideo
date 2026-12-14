// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoPricingAnnouncementData } from '@/lib/platform-services/video-pricing-announcement'

const apiFetchMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
const navigationState = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
}))
const sessionState = vi.hoisted(() => ({
  status: 'authenticated' as 'authenticated' | 'loading' | 'unauthenticated',
  user: {
    id: 'user-1',
    loginId: 'login-1' as string | null | undefined,
    role: 'personal',
    accountLayer: 'personal_user' as 'personal_user' | 'platform_admin' | 'team_subaccount' | undefined,
    accessUnlocked: true as boolean | undefined,
    projectLeader: true,
  } as {
    id: string
    loginId?: string | null
    role: string
    accountLayer?: 'personal_user' | 'platform_admin' | 'team_subaccount'
    accessUnlocked?: boolean
    projectLeader: boolean
  } | null,
}))

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: sessionState.user ? { user: sessionState.user } : null,
    status: sessionState.status,
  }),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => navigationState.searchParams,
}))

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    href,
    children,
    ...props
  }: {
    href: string | { pathname: string; query?: Record<string, string> }
    children: ReactNode
    [key: string]: unknown
  }) => {
    const serializedHref = typeof href === 'string'
      ? href
      : `${href.pathname}${href.query ? `?${new URLSearchParams(href.query).toString()}` : ''}`
    return (
      <a href={serializedHref} data-href-json={JSON.stringify(href)} {...props}>
        {children}
      </a>
    )
  },
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}))

vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (url: string, init?: RequestInit) => apiFetchMock(url, init),
}))

vi.mock('@/components/ui/icons', () => ({
  AppIcon: ({ name }: { name: string }) => <span data-icon={name} />,
}))

vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: ReactNode }) => <div className="fos-app">{children}</div>,
  rememberProjectCreationMode: vi.fn(),
}))

vi.mock('@/components/frameos/CreateProjectDialog', () => ({
  CreateProjectDialog: () => null,
}))

vi.mock('@/components/frameos/FosProjectModelConfigDialog', () => ({
  FosProjectModelConfigDialog: () => null,
}))

vi.mock('@/components/frameos/works/FosWorkPanels', () => ({
  WorkPanel: () => <div data-testid="mock-work-panel" />,
}))

vi.mock('@/components/frameos/works/FosWorksDialogs', () => ({
  ConfirmActionDialog: () => null,
  CreateWorkDialog: () => null,
  MemberManagerDialog: () => null,
  MoveProjectsDialog: () => null,
  ProjectCoverDialog: () => null,
  RenameDialog: () => null,
  projectMemberCandidatesEndpoint: () => '',
  projectMembersEndpoint: () => '',
  workMemberCandidatesEndpoint: () => '',
  workMembersEndpoint: () => '',
}))

import { VideoPricingAnnouncementCard } from '@/components/frameos/VideoPricingAnnouncementCard'
import { FosProjectsClient } from '@/components/frameos/FosProjectsClient'

const DISMISS_STORAGE_KEY = 'nori:video-pricing-announcement-dismissed'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function getDialog(): HTMLElement | null {
  return document.body.querySelector('[data-testid="home-video-pricing-announcement"]')
}

const SAMPLE_WITH_4K: VideoPricingAnnouncementData = {
  unit: '元/秒',
  columns: ['480p', '720p', '1080p', '4k'],
  isTeamMapped: false,
  updatedAt: '2026-12-06T06:00:00.000Z',
  models: [
    {
      key: 'nori::norivideo2.5',
      displayName: 'Seedance 2.5',
      badge: '旗舰',
      description: 'Seedance 2.5 高质量视频',
      isDefault: true,
      pricesPerSecond: {
        '480p': 0.31,
        '720p': 0.46,
        '1080p': 0.83,
        '4k': 1.89,
      },
    },
    {
      key: 'nori::seedance2.5-flash',
      displayName: 'Seedance 2.5 Flash',
      badge: '特惠',
      isDefault: false,
      pricesPerSecond: {
        '480p': 0.21,
        '720p': 0.31,
        '1080p': null,
        '4k': null,
      },
    },
  ],
}

const SAMPLE_WITHOUT_4K: VideoPricingAnnouncementData = {
  unit: '元/秒',
  columns: ['480p', '720p', '1080p'],
  isTeamMapped: false,
  updatedAt: '2026-12-06T06:00:00.000Z',
  models: [
    {
      key: 'nori::wan3.0',
      displayName: 'Wan 3.0',
      isDefault: true,
      pricesPerSecond: {
        '480p': 0.129,
        '720p': 0.258,
        '1080p': 0.516,
      },
    },
  ],
}

describe('VideoPricingAnnouncementCard modal & FosProjectsClient integration', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.sessionStorage.clear()
    delete document.documentElement.dataset.noriTheme
    navigationState.searchParams = new URLSearchParams()
    sessionState.status = 'authenticated'
    sessionState.user = {
      id: 'user-1',
      loginId: 'login-1',
      role: 'personal',
      accountLayer: 'personal_user',
      accessUnlocked: true,
      projectLeader: true,
    }
    apiFetchMock.mockReset()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    window.sessionStorage.clear()
    delete document.documentElement.dataset.noriTheme
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('portals modal dialog to document.body, renders dynamic 4K columns, tabular prices, close button, and /works CTA that dismisses modal', async () => {
    apiFetchMock.mockResolvedValue(jsonResponse({ success: true, ...SAMPLE_WITH_4K }))
    const onDismiss = vi.fn()
    const onAvailabilityChange = vi.fn()

    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          onDismiss={onDismiss}
          onAvailabilityChange={onAvailabilityChange}
        />,
      )
    })

    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/frameos/video-pricing-announcement',
      expect.objectContaining({ cache: 'no-store' }),
    )
    expect(onAvailabilityChange).toHaveBeenLastCalledWith(true)

    // Portaled outside host directly into document.body inside ViewportDialogLayer
    expect(host.querySelector('[data-testid="home-video-pricing-announcement"]')).toBeNull()
    const dialog = getDialog()
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('role')).toBe('dialog')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.classList.contains('vpa-card')).toBe(true)
    expect(dialog?.classList.contains('vpa-dialog')).toBe(true)
    expect(dialog?.closest('.fos-viewport-theme')).not.toBeNull()
    expect(dialog?.closest('.fos-overlay.vpa-overlay')).not.toBeNull()
    expect(document.activeElement).toBe(dialog)

    const labelledBy = dialog?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(document.getElementById(labelledBy!)?.textContent).toBe('视频模型特惠上线')

    expect(dialog?.textContent).toContain('NEW')
    expect(dialog?.textContent).toContain('限时特惠')
    expect(dialog?.textContent).toContain('多款视频模型按秒透明计费，工作流、画布、百宝箱、分镜均可使用。')

    const closeBtn = dialog?.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null
    expect(closeBtn).not.toBeNull()
    expect(closeBtn?.getAttribute('aria-label')).toBe('关闭视频模型价格公告')
    expect(closeBtn?.querySelector('[data-icon="close"]')).not.toBeNull()

    const headers = Array.from(dialog?.querySelectorAll('thead th') ?? []).map((th) => th.textContent?.trim())
    expect(headers).toEqual(['模型 (元/秒)', '480P', '720P', '1080P', '4K'])

    const rows = Array.from(dialog?.querySelectorAll('tbody tr') ?? [])
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Seedance 2.5')
    expect(rows[0].textContent).toContain('旗舰')
    expect(rows[0].textContent).toContain('默认')
    expect(rows[0].textContent).toContain('¥0.31')
    expect(rows[0].textContent).toContain('¥0.46')
    expect(rows[0].textContent).toContain('¥0.83')
    expect(rows[0].textContent).toContain('¥1.89')

    expect(rows[1].textContent).toContain('Seedance 2.5 Flash')
    expect(rows[1].textContent).toContain('¥0.21')
    expect(rows[1].textContent).toContain('¥0.31')
    const emptyCells = Array.from(rows[1].querySelectorAll('.vpa-price-empty')).map((el) => el.textContent?.trim())
    expect(emptyCells).toEqual(['—', '—'])

    const cta = dialog?.querySelector('[data-testid="home-video-pricing-cta"]') as HTMLAnchorElement | null
    expect(cta).not.toBeNull()
    expect(cta?.textContent).toContain('立即体验 →')
    expect(cta?.getAttribute('href')).toBe('/works')
    expect(cta?.getAttribute('data-href-json')).toBe(JSON.stringify({ pathname: '/works' }))

    await act(async () => {
      cta?.click()
    })

    expect(getDialog()).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem(DISMISS_STORAGE_KEY)).toBe('login-1:2026-12-06T06:00:00.000Z')
  })

  it('omits 4K column when unsupported and renders null when models list is empty or fails', async () => {
    const onAvailabilityChange = vi.fn()

    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={SAMPLE_WITHOUT_4K}
          onAvailabilityChange={onAvailabilityChange}
        />,
      )
    })
    expect(onAvailabilityChange).toHaveBeenLastCalledWith(true)
    const headers = Array.from(getDialog()?.querySelectorAll('thead th') ?? []).map((th) => th.textContent?.trim())
    expect(headers).toEqual(['模型 (元/秒)', '480P', '720P', '1080P'])
    expect(getDialog()?.textContent).toContain('¥0.13')
    expect(getDialog()?.textContent).toContain('¥0.26')
    expect(getDialog()?.textContent).toContain('¥0.52')

    apiFetchMock.mockResolvedValueOnce(jsonResponse({ success: false }, false))
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard onAvailabilityChange={onAvailabilityChange} />)
    })
    expect(getDialog()).toBeNull()
    expect(onAvailabilityChange).toHaveBeenLastCalledWith(false)

    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{ unit: '元/秒', columns: ['480p', '720p', '1080p'], models: [], isTeamMapped: false, updatedAt: null }}
          onAvailabilityChange={onAvailabilityChange}
        />,
      )
    })
    expect(getDialog()).toBeNull()
    expect(onAvailabilityChange).toHaveBeenLastCalledWith(false)
  })

  it('persists dismissal per updatedAt, supports close/Escape/backdrop/openTrigger reopen, and tolerates sessionStorage errors', async () => {
    const onDismiss = vi.fn()

    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{ ...SAMPLE_WITHOUT_4K, updatedAt: null }}
          onDismiss={onDismiss}
        />,
      )
    })
    expect(getDialog()).not.toBeNull()

    // Close button dismisses and stores 'default' when updatedAt is null
    await act(async () => {
      const closeBtn = document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null
      closeBtn?.click()
    })
    expect(getDialog()).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem(DISMISS_STORAGE_KEY)).toBe('login-1:default')

    // Remount with same updatedAt stays closed until updatedAt changes or openTrigger increments
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard initialData={{ ...SAMPLE_WITHOUT_4K, updatedAt: null }} onDismiss={onDismiss} />)
    })
    expect(getDialog()).toBeNull()

    // Pressing Escape when closed does not fire onDismiss (useDismissableDialog unmounted)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // Incrementing openTrigger reopens modal even though sessionStorage has dismissal
    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{ ...SAMPLE_WITHOUT_4K, updatedAt: null }}
          openTrigger={1}
          onDismiss={onDismiss}
        />,
      )
    })
    expect(getDialog()).not.toBeNull()

    // Escape key dismisses open dialog
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(getDialog()).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(2)

    // Backdrop mousedown dismisses reopened dialog
    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{ ...SAMPLE_WITHOUT_4K, updatedAt: null }}
          openTrigger={2}
          onDismiss={onDismiss}
        />,
      )
    })
    expect(getDialog()).not.toBeNull()
    await act(async () => {
      const overlay = document.body.querySelector('.vpa-overlay')
      overlay?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(getDialog()).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(3)

    // Changing updatedAt auto-opens the modal again
    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{ ...SAMPLE_WITH_4K, updatedAt: '2026-12-07T00:00:00.000Z' }}
          openTrigger={2}
          onDismiss={onDismiss}
        />,
      )
    })
    expect(getDialog()).not.toBeNull()

    // sessionStorage exceptions are caught cleanly
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    await act(async () => {
      const closeBtn = document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null
      closeBtn?.click()
    })
    expect(getDialog()).toBeNull()
  })

  it('mounts modal and header reopen trigger on /works homepage and hides both when a work is selected', async () => {
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/frameos/video-pricing-announcement') {
        return jsonResponse({ success: true, ...SAMPLE_WITHOUT_4K })
      }
      if (url.startsWith('/api/works')) {
        return jsonResponse({
          works: [
            {
              id: 'work-1',
              name: '测试项目',
              projectCount: 0,
              projects: [],
              canCreateProjects: true,
            },
          ],
          pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
        })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<FosProjectsClient />)
    })

    const worksView = host.querySelector('.works-view')
    const viewHeader = host.querySelector('.works-view-header')
    const recycleTrigger = host.querySelector('.works-recycle-trigger')
    const pricingTrigger = host.querySelector('[data-testid="home-video-pricing-trigger"]') as HTMLButtonElement | null
    expect(worksView).not.toBeNull()
    expect(viewHeader).not.toBeNull()
    expect(recycleTrigger).not.toBeNull()
    expect(pricingTrigger).not.toBeNull()
    expect(pricingTrigger?.classList.contains('vpa-trigger-pill')).toBe(true)
    expect(pricingTrigger?.textContent).toContain('视频模型价格')
    expect(
      Boolean(recycleTrigger && pricingTrigger && (recycleTrigger.compareDocumentPosition(pricingTrigger) & Node.DOCUMENT_POSITION_FOLLOWING)),
    ).toBe(true)

    // Modal is portaled to document.body (not inline inside host)
    expect(host.querySelector('[data-testid="home-video-pricing-announcement"]')).toBeNull()
    expect(getDialog()).not.toBeNull()

    // Dismissing via close button closes modal while trigger stays visible
    await act(async () => {
      const closeBtn = document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null
      closeBtn?.click()
    })
    expect(getDialog()).toBeNull()
    expect(host.querySelector('[data-testid="home-video-pricing-trigger"]')).not.toBeNull()

    // Clicking trigger reopens modal
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="home-video-pricing-trigger"]')?.click()
    })
    expect(getDialog()).not.toBeNull()

    // Clicking CTA closes modal onto /works homepage
    await act(async () => {
      const cta = document.body.querySelector('[data-testid="home-video-pricing-cta"]') as HTMLAnchorElement | null
      expect(cta?.getAttribute('href')).toBe('/works')
      cta?.click()
    })
    expect(getDialog()).toBeNull()

    // Reopen then hide both modal & trigger when ?work_id=work-1 is active
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="home-video-pricing-trigger"]')?.click()
    })
    expect(getDialog()).not.toBeNull()

    navigationState.searchParams = new URLSearchParams('work_id=work-1')
    await act(async () => {
      root.render(<FosProjectsClient />)
    })
    expect(getDialog()).toBeNull()
    expect(host.querySelector('[data-testid="home-video-pricing-trigger"]')).toBeNull()
  })

  it('supports both Dark mode and Light/Day mode modal and trigger styling rules', async () => {
    document.documentElement.dataset.noriTheme = 'light'
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard initialData={SAMPLE_WITH_4K} />)
    })

    const dialog = getDialog()
    expect(dialog?.classList.contains('vpa-card')).toBe(true)
    expect(dialog?.classList.contains('vpa-dialog')).toBe(true)
    expect(dialog?.parentElement?.classList.contains('vpa-overlay')).toBe(true)

    const css = fs.readFileSync(
      path.join(process.cwd(), 'src/components/frameos/video-pricing-announcement.css'),
      'utf8',
    )
    expect(css).toContain('width: min(740px, calc(100vw - 40px));')
    expect(css).toContain('max-height: min(82vh, 660px);')
    expect(css).toContain('max-height: min(82dvh, 660px);')
    expect(css).toContain('.vpa-thead th')
    expect(css).toContain('position: sticky;')
    expect(css).toContain('var(--vpa-thead-sticky-bg)')
    expect(css).toContain('width: 78px;')
    expect(css).toContain('max-width: 380px;')
    expect(css).toContain('rgba(234, 179, 8, 0.35)')
    expect(css).toContain('html[data-nori-theme="light"] .vpa-card:not(.nori-force-dark)')
    expect(css).toContain('html[data-nori-theme="light"] .vpa-trigger-pill:not(.nori-force-dark)')
    expect(css).toContain('--vpa-model-name: #18181b;')
    expect(css).toContain('--vpa-price: #b45309;')
    expect(css).toContain('font-variant-numeric: tabular-nums;')
  })

  it('scopes dismissal per loginId, re-opens automatically when loginId switches even with identical updatedAt, and ignores out-of-order responses', async () => {
    let resolveSlowFetch!: (res: Response) => void
    let slowSignal: AbortSignal | undefined
    apiFetchMock.mockImplementation((_url, init) => {
      const currentLogin = sessionState.user?.loginId
      if (currentLogin === 'login-1') {
        return Promise.resolve(jsonResponse({ success: true, ...SAMPLE_WITH_4K }))
      }
      if (currentLogin === 'login-2') {
        slowSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => {
          resolveSlowFetch = resolve
        })
      }
      return Promise.resolve(
        jsonResponse({
          success: true,
          ...SAMPLE_WITH_4K,
          models: [
            {
              ...SAMPLE_WITH_4K.models[0],
              displayName: 'Seedance 2.5 新会话',
            },
          ],
        }),
      )
    })

    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Seedance 2.5')

    // Dismiss under login-1
    await act(async () => {
      ;(document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null)?.click()
    })
    expect(getDialog()).toBeNull()
    expect(window.sessionStorage.getItem(DISMISS_STORAGE_KEY)).toBe('login-1:2026-12-06T06:00:00.000Z')

    // Remounting under login-1 stays closed
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(getDialog()).toBeNull()

    // Start slow fetch when switching to login-2, then switch immediately to login-3 before login-2 resolves
    sessionState.user = { ...sessionState.user!, loginId: 'login-2' }
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(getDialog()).toBeNull()
    expect(slowSignal?.aborted).toBe(false)

    sessionState.user = { ...sessionState.user!, loginId: 'login-3' }
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(slowSignal?.aborted).toBe(true)

    // Identical updatedAt pops up automatically under new loginId
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Seedance 2.5 新会话')

    // Stale login-2 response arriving late must not overwrite login-3 state
    await act(async () => {
      resolveSlowFetch(jsonResponse({ success: true, ...SAMPLE_WITHOUT_4K }))
    })
    expect(getDialog()?.textContent).toContain('Seedance 2.5 新会话')
    expect(getDialog()?.textContent).not.toContain('Wan 3.0')
  })

  it('re-fetches on openTrigger click and throttled window focus / document visibilitychange to sync renamed models live and re-open on updatedAt change', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T08:00:00.000Z'))

    let currentPayload: VideoPricingAnnouncementData = {
      ...SAMPLE_WITH_4K,
      updatedAt: '2026-12-06T08:00:00.000Z',
    }

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/frameos/video-pricing-announcement') {
        return jsonResponse({ success: true, ...currentPayload })
      }
      if (url.startsWith('/api/works')) {
        return jsonResponse({
          works: [],
          pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1 },
        })
      }
      return jsonResponse({})
    })

    await act(async () => {
      root.render(<FosProjectsClient />)
    })

    expect(getDialog()?.textContent).toContain('Seedance 2.5')
    const initialCalls = apiFetchMock.mock.calls.filter(
      ([url]) => url === '/api/frameos/video-pricing-announcement',
    ).length
    expect(initialCalls).toBe(1)

    // Dismiss modal
    await act(async () => {
      ;(document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null)?.click()
    })
    expect(getDialog()).toBeNull()

    // Admin renames model in /zh/admin/models; clicking "视频模型价格" trigger re-fetches immediately (bypassing cooldown)
    currentPayload = {
      ...SAMPLE_WITH_4K,
      updatedAt: '2026-12-06T08:00:00.000Z',
      models: [
        {
          ...SAMPLE_WITH_4K.models[0],
          displayName: 'Seedance 2.5 特价版',
        },
        SAMPLE_WITH_4K.models[1],
      ],
    }

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="home-video-pricing-trigger"]')?.click()
    })
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Seedance 2.5 特价版')
    expect(
      apiFetchMock.mock.calls.filter(([url]) => url === '/api/frameos/video-pricing-announcement').length,
    ).toBe(2)

    // Dismiss again
    await act(async () => {
      ;(document.body.querySelector('[data-testid="home-video-pricing-close"]') as HTMLButtonElement | null)?.click()
    })
    expect(getDialog()).toBeNull()

    // Rapid focus + visibilitychange within 2000ms cooldown are throttled
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await act(async () => {
      vi.advanceTimersByTime(500)
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(
      apiFetchMock.mock.calls.filter(([url]) => url === '/api/frameos/video-pricing-announcement').length,
    ).toBe(2)

    // After 2000ms cooldown, window focus re-fetches and auto-reopens when updatedAt changes
    currentPayload = {
      ...SAMPLE_WITHOUT_4K,
      updatedAt: '2026-12-06T08:05:00.000Z',
      models: [
        {
          ...SAMPLE_WITHOUT_4K.models[0],
          displayName: 'Wan 3.0',
        },
      ],
    }
    await act(async () => {
      vi.advanceTimersByTime(2000)
      window.dispatchEvent(new Event('focus'))
      // Immediate paired visibilitychange within cooldown does not double-fetch
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(
      apiFetchMock.mock.calls.filter(([url]) => url === '/api/frameos/video-pricing-announcement').length,
    ).toBe(3)
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Wan 3.0')

    // Hidden visibilitychange is ignored; visible visibilitychange after cooldown updates open modal live
    visibilitySpy.mockReturnValue('hidden')
    await act(async () => {
      vi.advanceTimersByTime(2500)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(
      apiFetchMock.mock.calls.filter(([url]) => url === '/api/frameos/video-pricing-announcement').length,
    ).toBe(3)

    currentPayload = {
      ...SAMPLE_WITHOUT_4K,
      updatedAt: '2026-12-06T08:05:00.000Z',
      models: [
        {
          ...SAMPLE_WITHOUT_4K.models[0],
          displayName: 'Wan 3.0 限时冲量版',
        },
      ],
    }
    visibilitySpy.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(
      apiFetchMock.mock.calls.filter(([url]) => url === '/api/frameos/video-pricing-announcement').length,
    ).toBe(4)
    expect(getDialog()?.textContent).toContain('Wan 3.0 限时冲量版')
  })

  it('defers opening while personal_user accessUnlocked is false, then opens automatically once unlocked', async () => {
    sessionState.status = 'authenticated'
    sessionState.user = {
      id: 'user-locked',
      loginId: 'login-locked',
      role: 'personal',
      accountLayer: 'personal_user',
      accessUnlocked: false,
      projectLeader: true,
    }
    apiFetchMock.mockResolvedValue(jsonResponse({ success: true, ...SAMPLE_WITH_4K }))

    await act(async () => {
      root.render(<VideoPricingAnnouncementCard openTrigger={0} />)
    })

    // Pricing data loaded, but modal stays closed while access gate is active and does not write dismissal
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(getDialog()).toBeNull()
    expect(window.sessionStorage.getItem(DISMISS_STORAGE_KEY)).toBeNull()

    // Even incrementing openTrigger while locked must not open modal
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard openTrigger={1} />)
    })
    expect(getDialog()).toBeNull()

    // Unlocking via session update() automatically opens the deferred modal without re-fetching
    sessionState.user = {
      ...sessionState.user,
      accessUnlocked: true,
    }
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard openTrigger={1} />)
    })
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Seedance 2.5')
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
  })

  it('waits while session status is loading and recovers via bounded retries after transient errors', async () => {
    vi.useFakeTimers()
    sessionState.status = 'loading'
    sessionState.user = null

    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(apiFetchMock).not.toHaveBeenCalled()
    expect(getDialog()).toBeNull()

    // Become authenticated -> attempt 0 (500) -> 800ms retry 1 (network error) -> 2000ms retry 2 (200 OK)
    sessionState.status = 'authenticated'
    sessionState.user = {
      id: 'user-retry',
      loginId: 'login-retry',
      role: 'personal',
      accountLayer: 'personal_user',
      accessUnlocked: true,
      projectLeader: true,
    }

    apiFetchMock
      .mockResolvedValueOnce(jsonResponse({ success: false }, false))
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(jsonResponse({ success: true, ...SAMPLE_WITHOUT_4K }))

    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(getDialog()).toBeNull()

    // Before 800ms: no retry yet
    await act(async () => {
      await vi.advanceTimersByTimeAsync(799)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)

    // At 800ms: retry 1 fires (and fails with network error)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(2)
    expect(getDialog()).toBeNull()

    // Before 2000ms: retry 2 has not fired yet
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(2)

    // At 2000ms: retry 2 fires and succeeds
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(3)
    expect(getDialog()).not.toBeNull()
    expect(getDialog()?.textContent).toContain('Wan 3.0')

    // Bounded retries stop after 2 retries and cancel cleanly on unmount
    apiFetchMock.mockReset()
    apiFetchMock.mockResolvedValue(jsonResponse({ success: false }, false))
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800)
      await vi.advanceTimersByTimeAsync(2000)
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(3)

    // Unmounting while a retry timer is pending cancels it
    apiFetchMock.mockReset()
    apiFetchMock.mockResolvedValue(jsonResponse({ success: false }, false))
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(<VideoPricingAnnouncementCard />)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
  })

  it('renders /条 unit and adapted copy for per-request video models without breaking light/day mode', async () => {
    document.documentElement.dataset.noriTheme = 'light'
    const mixedPayload: VideoPricingAnnouncementData = {
      unit: '元/秒',
      columns: ['480p', '720p', '1080p'],
      isTeamMapped: false,
      updatedAt: '2026-12-11T08:00:00.000Z',
      models: [
        {
          key: 'nori::happywan',
          displayName: 'HappyWan 全能',
          isDefault: false,
          pricesPerSecond: { '480p': 0.16, '720p': 0.29, '1080p': 0.52 },
        },
        {
          key: 'nori::happywan-fixed-nv',
          displayName: 'HappyWan 仅文生按条',
          badge: '按条',
          isDefault: false,
          billingUnit: 'request',
          pricesPerSecond: { '480p': 5.5, '720p': 10, '1080p': 16.7 },
        },
      ],
    }

    await act(async () => {
      root.render(<VideoPricingAnnouncementCard initialData={mixedPayload} />)
    })

    const dialog = getDialog()
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('支持按秒与按条透明计费')
    expect(dialog?.textContent).toContain('按实际生成秒数或按条（标有 /条）计费')

    const headers = Array.from(dialog?.querySelectorAll('thead th') ?? []).map((th) => th.textContent?.trim())
    expect(headers).toEqual(['模型 (元/秒)', '480P', '720P', '1080P'])

    const rows = Array.from(dialog?.querySelectorAll('tbody tr') ?? [])
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('¥0.16')
    expect(rows[0].textContent).not.toContain('/条')
    expect(rows[1].textContent).toContain('¥5.50/条')
    expect(rows[1].textContent).toContain('¥10.00/条')
    expect(rows[1].textContent).toContain('¥16.70/条')

    // Pure per-request list uses 元/条 header and fixed-rate copy
    await act(async () => {
      root.render(
        <VideoPricingAnnouncementCard
          initialData={{
            ...mixedPayload,
            updatedAt: '2026-12-11T08:01:00.000Z',
            models: [mixedPayload.models[1]],
          }}
        />,
      )
    })

    const requestOnlyHeaders = Array.from(getDialog()?.querySelectorAll('thead th') ?? []).map((th) => th.textContent?.trim())
    expect(requestOnlyHeaders).toEqual(['模型 (元/条)', '480P', '720P', '1080P'])
    expect(getDialog()?.textContent).toContain('按条固定透明计费（与时长无关）')
    expect(getDialog()?.textContent).toContain('按条固定计费（与时长无关）')
  })
})
