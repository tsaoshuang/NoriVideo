// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { isAllowedAdminSurfaceApi } from '@/lib/app-surface'
import { mergeLocaleHeader } from '@/lib/api-fetch'

const getTokenMock = vi.hoisted(() => vi.fn())
vi.mock('next-auth/jwt', () => ({ getToken: getTokenMock }))
vi.mock('next-intl/middleware', () => ({
  default: () => () => new Response('i18n-ok', { status: 200 }),
}))

import middleware from '@/middleware'

describe('Port-443 Admin entry & auth isolation', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    getTokenMock.mockReset()
  })

  it('allows /api/admin-auth/* on the isolated admin surface', () => {
    expect(isAllowedAdminSurfaceApi('/api/admin-auth/session')).toBe(true)
    expect(isAllowedAdminSurfaceApi('/api/admin-auth/callback/credentials')).toBe(true)
    expect(isAllowedAdminSurfaceApi('/api/admin/services')).toBe(true)
    expect(isAllowedAdminSurfaceApi('/api/user/storage-config')).toBe(true)
    expect(isAllowedAdminSurfaceApi('/api/projects')).toBe(false)
  })

  it('tags X-Nori-Surface=admin only from /admin pages so workspace B2B team management stays isolated', () => {
    window.history.pushState({}, '', '/zh/admin/accounts')
    const adminHeaders = new Headers(mergeLocaleHeader().headers)
    expect(adminHeaders.get('X-Nori-Surface')).toBe('admin')

    window.history.pushState({}, '', '/zh/account-management')
    const workspaceHeaders = new Headers(mergeLocaleHeader().headers)
    expect(workspaceHeaders.get('X-Nori-Surface')).toBeNull()
  })

  it('redirects admin surface / and /zh/admin cleanly over port 443 without forcing :8080', async () => {
    vi.stubEnv('NORI_APP_SURFACE', 'admin')
    vi.stubEnv('ADMIN_PUBLIC_PORT', '443')
    vi.stubEnv('NEXTAUTH_URL', 'https://lanmiaoai.com/api/admin-auth')

    getTokenMock.mockResolvedValueOnce(null)
    const unauthRes = await middleware(new NextRequest('https://lanmiaoai.com/zh/admin', {
      headers: { host: 'lanmiaoai.com', 'x-forwarded-proto': 'https' },
    }))
    expect(unauthRes.status).toBe(307)
    expect(unauthRes.headers.get('location')).toBe('https://lanmiaoai.com/zh/admin/signin')

    getTokenMock.mockResolvedValueOnce({ id: 'sa-1', role: 'super_admin' })
    const authRes = await middleware(new NextRequest('https://lanmiaoai.com/zh/admin', {
      headers: { host: 'lanmiaoai.com', 'x-forwarded-proto': 'https' },
    }))
    expect(authRes.status).toBe(307)
    expect(authRes.headers.get('location')).toBe('https://lanmiaoai.com/zh/admin/accounts')
  })

  it('keeps workspace root on port 443 out of admin redirect even when ADMIN_PUBLIC_PORT=443', async () => {
    vi.stubEnv('NORI_APP_SURFACE', 'workspace')
    vi.stubEnv('ADMIN_PUBLIC_PORT', '443')
    vi.stubEnv('NEXTAUTH_URL', 'https://lanmiaoai.com')

    getTokenMock.mockResolvedValueOnce(null)
    const homeRes = await middleware(new NextRequest('https://lanmiaoai.com/zh', {
      headers: { host: 'lanmiaoai.com', 'x-forwarded-host': 'lanmiaoai.com', 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' },
    }))
    expect(homeRes.status).toBe(200)
    expect(homeRes.headers.get('location')).toBeNull()
  })
})
