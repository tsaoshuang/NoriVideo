import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const getTokenMock = vi.hoisted(() => vi.fn())
const redisMock = vi.hoisted(() => ({
  eval: vi.fn(),
  set: vi.fn(),
}))
const logWarnMock = vi.hoisted(() => vi.fn())
const logErrorMock = vi.hoisted(() => vi.fn())
const logInfoMock = vi.hoisted(() => vi.fn())
const handlePaymentWebhookMock = vi.hoisted(() => vi.fn())
const prismaMock = vi.hoisted(() => ({
  task: {
    updateMany: vi.fn(async () => ({ count: 0 })),
    findMany: vi.fn(async () => []),
  },
}))
const startTaskWatchdogMock = vi.hoisted(() => vi.fn())

vi.mock('next-auth/jwt', () => ({ getToken: getTokenMock }))
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server')
  return { default: () => () => NextResponse.next() }
})
vi.mock('@/lib/redis', () => ({ redis: redisMock }))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task/reconcile', () => ({ startTaskWatchdog: startTaskWatchdogMock }))
vi.mock('@/lib/logging/core', () => ({
  logWarn: logWarnMock,
  logError: logErrorMock,
  logInfo: logInfoMock,
  createScopedLogger: () => ({
    info: logInfoMock,
    warn: logWarnMock,
    error: logErrorMock,
    debug: vi.fn(),
  }),
}))
vi.mock('@/lib/distribution/bootstrap', () => ({
  ensureDistributionHooksRegistered: vi.fn(),
}))
vi.mock('@/lib/payments/service', async () => {
  class OutOfOrderRefundDeferredError extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'OutOfOrderRefundDeferredError'
    }
  }
  return {
    OutOfOrderRefundDeferredError,
    handlePaymentWebhook: handlePaymentWebhookMock,
  }
})

import workspaceMiddleware from '@/middleware'
import combinedMiddleware from '../../../middleware'
import { buildSafePlatformAdminUrl, DEFAULT_NON_UPLOAD_API_MAX_BODY_BYTES } from '@/lib/app-surface'
import {
  checkRateLimit,
  getClientIp,
  resetRateLimitFallbackStateForTests,
} from '@/lib/rate-limit'
import { POST as paymentWebhookPost } from '@/app/api/payments/webhooks/[provider]/route'
import { OutOfOrderRefundDeferredError } from '@/lib/payments/service'

describe('R1-01 Host header validation & open redirect protection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('uses authoritative PUBLIC_ADMIN_URL even when attacker spoofs Host and X-Forwarded-Host', () => {
    const url = buildSafePlatformAdminUrl({
      requestUrl: 'https://evil.example/zh/admin',
      requestPathname: '/zh/admin',
      hostHeader: 'evil.example',
      forwardedHostHeader: 'phishing.attacker.tld',
      forwardedProtoHeader: 'https',
      targetPathname: '/zh/admin/signin',
      env: {
        NODE_ENV: 'production',
        PUBLIC_ADMIN_URL: 'https://heblm.com:8080',
        PUBLIC_APP_URL: 'https://heblm.com',
      } as unknown as NodeJS.ProcessEnv,
    })

    expect(url.toString()).toBe('https://heblm.com:8080/zh/admin/signin')
  })

  it('rejects untrusted Host / X-Forwarded-Host and @-injection when PUBLIC_ADMIN_URL is unset', () => {
    const url = buildSafePlatformAdminUrl({
      requestUrl: 'https://evil.example/zh/admin',
      requestPathname: '/zh/admin',
      hostHeader: 'evil.example',
      forwardedHostHeader: 'heblm.com@evil.example',
      forwardedProtoHeader: 'https',
      targetPathname: '/zh/admin/accounts',
      env: {
        NODE_ENV: 'production',
        NEXTAUTH_URL: 'https://heblm.com',
        ADMIN_PUBLIC_PORT: '8080',
      } as unknown as NodeJS.ProcessEnv,
    })

    expect(url.toString()).toBe('https://heblm.com:8080/zh/admin/accounts')
  })

  it('neutralizes protocol-relative redirect target paths', () => {
    const url = buildSafePlatformAdminUrl({
      requestUrl: 'https://heblm.com/zh/admin',
      requestPathname: '/zh/admin',
      targetPathname: '//evil.example/steal',
      env: {
        NODE_ENV: 'production',
        PUBLIC_ADMIN_URL: 'https://heblm.com:8080',
      } as unknown as NodeJS.ProcessEnv,
    })

    expect(url.toString()).toBe('https://heblm.com:8080/zh/admin/signin')
  })
})

describe.each([
  ['src/middleware.ts', workspaceMiddleware],
  ['middleware.ts', combinedMiddleware],
])('R2-04 & R1-02 middleware hardening: %s', (_label, middleware) => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NORI_APP_SURFACE', 'workspace')
    vi.stubEnv('NEXTAUTH_URL', 'https://heblm.com')
    vi.stubEnv('PUBLIC_ADMIN_URL', 'https://heblm.com:8080')
    vi.stubEnv('ADMIN_PUBLIC_PORT', '8080')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('degrades cleanly to unauthenticated when getToken throws on a malformed Bearer header', async () => {
    getTokenMock.mockRejectedValueOnce(new Error('Invalid Compact JWE'))
    const request = new NextRequest('https://heblm.com/zh/works', {
      headers: { authorization: 'Bearer malformed.jwt.garbage' },
    })

    const response = await middleware(request)
    expect(response.status).toBe(200)
  })

  it('blocks spoofed X-Forwarded-Host when redirecting /zh/admin to the admin surface', async () => {
    getTokenMock.mockResolvedValue(null)
    const request = new NextRequest('https://heblm.com/zh/admin', {
      headers: {
        host: 'evil.attacker.test',
        'x-forwarded-host': 'evil.attacker.test',
      },
    })

    const response = await middleware(request)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('https://heblm.com:8080/zh/admin/signin')
  })

  it('returns 413 for oversized non-upload API POST requests while allowing upload routes', async () => {
    const oversizedBytes = String(DEFAULT_NON_UPLOAD_API_MAX_BODY_BYTES + 1024)

    const blocked = await middleware(new NextRequest('https://heblm.com/api/user/projects', {
      method: 'POST',
      headers: { 'content-length': oversizedBytes },
    }))
    expect(blocked.status).toBe(413)

    const allowedUpload = await middleware(new NextRequest('https://heblm.com/api/frameos/materials', {
      method: 'POST',
      headers: { 'content-length': oversizedBytes },
    }))
    expect(allowedUpload.status).toBe(200)
  })

  it('still blocks workspace upload APIs on the admin surface with 404', async () => {
    vi.stubEnv('NORI_APP_SURFACE', 'admin')
    const blockedOnAdmin = await middleware(new NextRequest('https://heblm.com:8080/api/frameos/materials', {
      method: 'POST',
      headers: { 'content-length': '1024' },
    }))
    expect(blockedOnAdmin.status).toBe(404)
  })
})

describe('R1-04 payment webhook error sanitization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sanitizes unexpected internal error details in webhook 500 responses', async () => {
    handlePaymentWebhookMock.mockRejectedValueOnce(
      new Error('PrismaClientKnownRequestError: Unknown column secret_key in table payment_orders'),
    )
    const req = new NextRequest('https://heblm.com/api/payments/webhooks/wechat', {
      method: 'POST',
      body: '{}',
    })

    const res = await paymentWebhookPost(req, { params: Promise.resolve({ provider: 'wechat' }) })
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body).toEqual({ code: 'FAIL', message: 'Webhook processing failed' })
    expect(logErrorMock).toHaveBeenCalledTimes(1)
  })

  it('preserves 500 retry semantics without leaking internal details for OutOfOrderRefundDeferredError', async () => {
    handlePaymentWebhookMock.mockRejectedValueOnce(
      new OutOfOrderRefundDeferredError('Order LM_SECRET_ORDER_999 waiting for upstream sync'),
    )
    const req = new NextRequest('https://heblm.com/api/payments/webhooks/alipay', {
      method: 'POST',
      body: 'notify_id=1',
    })

    const res = await paymentWebhookPost(req, { params: Promise.resolve({ provider: 'alipay' }) })
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body).toEqual({ code: 'FAIL', message: 'Webhook retry requested' })
    expect(JSON.stringify(body)).not.toContain('LM_SECRET_ORDER_999')
  })
})

describe('R1-05 & R1-06 rate limit Redis fallback and missing proxy IP warning', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRateLimitFallbackStateForTests()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('falls back to bounded in-memory sliding window and logs warning when Redis fails', async () => {
    redisMock.eval.mockRejectedValue(new Error('ECONNREFUSED'))
    const cfg = { windowSeconds: 60, maxRequests: 2 }

    const first = await checkRateLimit('auth:login', '203.0.113.10', cfg)
    const second = await checkRateLimit('auth:login', '203.0.113.10', cfg)
    const third = await checkRateLimit('auth:login', '203.0.113.10', cfg)

    expect(first.limited).toBe(false)
    expect(second.limited).toBe(false)
    expect(third.limited).toBe(true)
    expect(third.retryAfterSeconds).toBeGreaterThan(0)
    // Throttled warning emitted once within the 30s window
    expect(logWarnMock).toHaveBeenCalledTimes(1)
  })

  it('logs a throttled production warning when proxy IP headers are absent', () => {
    vi.stubEnv('NODE_ENV', 'production')
    const req = new NextRequest('https://heblm.com/api/auth/register')

    expect(getClientIp(req)).toBe('127.0.0.1')
    expect(getClientIp(req)).toBe('127.0.0.1')
    expect(logWarnMock).toHaveBeenCalledTimes(1)
  })
})

describe('R2-06 startup task recovery distributed lock & heartbeat grace window', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    vi.stubEnv('NORI_APP_SURFACE', 'workspace')
    vi.stubEnv('SERVICE_MODE', 'all')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('skips duplicate Phase 1/2 task replay when another instance holds the Redis recovery lock', async () => {
    redisMock.set.mockResolvedValueOnce(null)
    const { registerProductionInstrumentation } = await import('@/instrumentation-runtime')

    await registerProductionInstrumentation()

    expect(redisMock.set).toHaveBeenCalledWith(
      'nori:instrumentation:startup-recovery:lock',
      expect.any(String),
      'EX',
      45,
      'NX',
    )
    expect(prismaMock.task.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.task.findMany).not.toHaveBeenCalled()
    expect(startTaskWatchdogMock).toHaveBeenCalledTimes(1)
  })

  it('resets only stale/un-heartbeated processing tasks when startup recovery lock is acquired', async () => {
    redisMock.set.mockResolvedValueOnce('OK')
    const { registerProductionInstrumentation } = await import('@/instrumentation-runtime')

    await registerProductionInstrumentation()

    expect(prismaMock.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'processing',
          OR: [
            { heartbeatAt: null },
            { heartbeatAt: { lt: expect.any(Date) } },
          ],
        }),
      }),
    )
    expect(startTaskWatchdogMock).toHaveBeenCalledTimes(1)
  })
})
