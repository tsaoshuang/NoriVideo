// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetchMock = vi.hoisted(() => vi.fn())
const fetchAllWorksMock = vi.hoisted(() => vi.fn())
const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'u-1', name: 'caoshuang', role: 'member' } },
  }),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('tab=todo'),
}))
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => routerMock,
}))
vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}))
vi.mock('@/lib/logging/core', () => ({
  logError: vi.fn(),
}))
vi.mock('@/components/frameos/FosShell', () => ({
  FosShell: ({ children }: { children: React.ReactNode }) => <div data-testid="shell">{children}</div>,
}))
vi.mock('@/components/frameos/works/fetch-all-works', () => ({
  fetchAllWorks: (...args: unknown[]) => fetchAllWorksMock(...args),
}))

import { FosAssignmentsClient } from '@/components/frameos/FosAssignmentsClient'

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function makeAssignment(id: string, projectName: string) {
  return {
    id,
    projectId: `proj-${id}`,
    projectName,
    workId: 'work-1',
    workName: '测试项目',
    stage: 'video',
    status: 'in_progress',
    assigneeUserId: 'u-1',
    assigneeName: 'caoshuang',
    assignedAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
  }
}

describe('FosAssignmentsClient background silent refresh (no screen flicker)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    apiFetchMock.mockReset()
    fetchAllWorksMock.mockReset()
    fetchAllWorksMock.mockResolvedValue({ works: [] })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  it('refreshes silently every 15s without flashing the loading mask or wiping rows on transient error', async () => {
    let resolveSecondList: ((res: Response) => void) | null = null
    let listCallCount = 0

    apiFetchMock.mockImplementation((url: string) => {
      if (url.includes('/api/collaboration/assignments/counts')) {
        return Promise.resolve(jsonResponse({
          counts: { todo: 1, inReview: 0, done: 0, pendingReview: 0 },
          showPendingReviewTab: false,
        }))
      }
      if (url.includes('/api/collaboration/assignments/my')) {
        listCallCount += 1
        if (listCallCount === 1) {
          return Promise.resolve(jsonResponse({
            assignments: [makeAssignment('a1', '初始作品')],
            total: 1,
            showPendingReviewTab: false,
          }))
        }
        if (listCallCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveSecondList = resolve
          })
        }
        return Promise.reject(new Error('transient network error'))
      }
      return Promise.resolve(jsonResponse({}))
    })

    await act(async () => {
      root.render(<FosAssignmentsClient />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('初始作品')
    expect(container.querySelector('.fa-loading-mask')).toBeNull()
    expect(listCallCount).toBe(1)

    // Trigger 15s periodic background refresh while request stays in-flight
    await act(async () => {
      vi.advanceTimersByTime(15_000)
    })
    expect(listCallCount).toBe(2)
    // CRITICAL: loading mask MUST NOT appear during silent background refresh!
    expect(container.querySelector('.fa-loading-mask')).toBeNull()
    expect(container.textContent).toContain('初始作品')

    // Resolve background refresh with updated data
    await act(async () => {
      resolveSecondList?.(jsonResponse({
        assignments: [makeAssignment('a1', '更新后作品')],
        total: 1,
        showPendingReviewTab: false,
      }))
      await Promise.resolve()
    })
    expect(container.textContent).toContain('更新后作品')
    expect(container.querySelector('.fa-loading-mask')).toBeNull()

    // Trigger another 15s background refresh that fails transiently -> existing rows must remain intact!
    await act(async () => {
      vi.advanceTimersByTime(15_000)
      await Promise.resolve()
    })
    expect(listCallCount).toBe(3)
    expect(container.textContent).toContain('更新后作品')
    expect(container.querySelector('.fa-loading-mask')).toBeNull()
    expect(container.querySelector('.fa-error-state')).toBeNull()
  })
})
