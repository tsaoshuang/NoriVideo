import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const checkRateLimitMock = vi.hoisted(() => vi.fn(async () => ({
  limited: false,
  remaining: 19,
  retryAfterSeconds: 0,
})))
const previewTeamInviteCodeMock = vi.hoisted(() => vi.fn(async () => ({ valid: true, workspaceName: 'Test' })))
const rankingMock = vi.hoisted(() => vi.fn(async () => ({ items: [] })))
const topicDetailMock = vi.hoisted(() => vi.fn(async () => ({ topic: null, items: [] })))
const requireUserAuthMock = vi.hoisted(() => vi.fn(async () => ({
  session: {
    user: { id: 'user-1', role: 'personal', workspaceOwnerId: null },
  },
})))
const prismaMock = vi.hoisted(() => ({
  project: {
    count: vi.fn(async () => 0),
    findMany: vi.fn(async () => []),
  },
  usageCost: {
    findMany: vi.fn(async () => []),
  },
  novelPromotionProject: {
    findMany: vi.fn(async () => []),
  },
  workflowRun: {
    findMany: vi.fn(async () => []),
  },
  task: {
    findMany: vi.fn(async () => []),
  },
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: checkRateLimitMock,
  getClientIp: () => '203.0.113.55',
}))
vi.mock('@/lib/team/invite-codes', () => ({
  previewTeamInviteCode: previewTeamInviteCodeMock,
}))
vi.mock('@/lib/mp/catalog', () => ({
  ranking: rankingMock,
  topicDetail: topicDetailMock,
}))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (val: unknown) => val instanceof Response,
  requireUserAuth: requireUserAuthMock,
}))
vi.mock('@/lib/collaboration/access', () => ({
  projectReadScopeWhere: () => ({ userId: 'user-1', deletedAt: null }),
  canAccessProject: vi.fn(async () => true),
  requireProjectWrite: vi.fn(),
  requireWorkAccess: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))

import { BoundedTtlStore } from '@/lib/ttl-memory-store'
import { buildSafeAuthRedirectUrl } from '@/lib/app-surface'
import { GET as getTeamInvitePreview } from '@/app/api/team/invite-codes/preview/route'
import { GET as getMpRankings } from '@/app/api/mp/rankings/[kind]/route'
import { GET as getMpTopics } from '@/app/api/mp/topics/[slug]/route'
import { GET as getProjects } from '@/app/api/projects/route'
import { wechatAdapter } from '@/lib/payments/providers/wechat'
import { alipayAdapter } from '@/lib/payments/providers/alipay'

describe('Rounds 3-6 security hardening verification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    checkRateLimitMock.mockResolvedValue({ limited: false, remaining: 19, retryAfterSeconds: 0 })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('R3-01: BoundedTtlStore sweeps expired keys and enforces maxKeys capacity bound', () => {
    const store = new BoundedTtlStore(3)
    const now = 1_000_000
    store.set('k1', 'v1', 10, now)
    store.set('k2', 'v2', 10, now)
    store.set('k3', 'v3', 100, now)
    // k1/k2 expired at now + 20_000, k3 remains valid; inserting k4 sweeps expired entries first
    store.set('k4', 'v4', 100, now + 20_000)
    expect(store.get('k1', now + 20_000)).toBeNull()
    expect(store.get('k3', now + 20_000)).toBe('v3')
    expect(store.size()).toBe(2)

    store.set('k5', 'v5', 100, now + 20_000)
    store.set('k6', 'v6', 100, now + 20_000)
    expect(store.size()).toBe(3)
    expect(store.get('k3', now + 20_000)).toBeNull()
    expect(store.get('k6', now + 20_000)).toBe('v6')
  })

  it('R5-01 & R5-02: rate-limits MP rankings/topics and team invite preview endpoints', async () => {
    checkRateLimitMock.mockResolvedValue({ limited: true, remaining: 0, retryAfterSeconds: 42 })

    const previewRes = await getTeamInvitePreview(
      new NextRequest('https://lanmiaoai.com/api/team/invite-codes/preview?code=TABCDEFG'),
      { params: Promise.resolve({}) },
    )
    expect(previewRes.status).toBe(429)
    expect(previewTeamInviteCodeMock).not.toHaveBeenCalled()

    const rankRes = await getMpRankings(
      new NextRequest('https://lanmiaoai.com/api/mp/rankings/hot'),
      { params: Promise.resolve({ kind: 'hot' }) },
    )
    expect(rankRes.status).toBe(429)
    expect(rankingMock).not.toHaveBeenCalled()

    const topicRes = await getMpTopics(
      new NextRequest('https://lanmiaoai.com/api/mp/topics/sci-fi'),
      { params: Promise.resolve({ slug: 'sci-fi' }) },
    )
    expect(topicRes.status).toBe(429)
    expect(topicDetailMock).not.toHaveBeenCalled()
  })

  it('R5-03: buildSafeAuthRedirectUrl blocks external & protocol-relative open redirects', () => {
    const env = {
      NODE_ENV: 'production',
      PUBLIC_APP_URL: 'https://lanmiaoai.com',
      PUBLIC_ADMIN_URL: 'https://lanmiaoai.com:8080',
    } as unknown as NodeJS.ProcessEnv

    expect(buildSafeAuthRedirectUrl({ url: '/zh/works?tab=1', baseUrl: 'https://lanmiaoai.com', env }))
      .toBe('https://lanmiaoai.com/zh/works?tab=1')
    expect(buildSafeAuthRedirectUrl({ url: 'https://lanmiaoai.com:8080/zh/admin', baseUrl: 'https://lanmiaoai.com', env }))
      .toBe('https://lanmiaoai.com:8080/zh/admin')
    expect(buildSafeAuthRedirectUrl({ url: '//evil.attacker.tld/phish', baseUrl: 'https://lanmiaoai.com', env }))
      .toBe('https://lanmiaoai.com')
    expect(buildSafeAuthRedirectUrl({ url: 'https://evil.attacker.tld/phish', baseUrl: 'https://lanmiaoai.com', env }))
      .toBe('https://lanmiaoai.com')
  })

  it('R6-01: WeChat & Alipay outbound gateway requests pass AbortSignal and surface clear timeout errors', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const timeoutErr = new DOMException('The operation timed out.', 'TimeoutError')
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      throw timeoutErr
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      wechatAdapter.createCharge(
        {
          provider: 'wechat',
          enabled: true,
          sandbox: false,
          publicConfig: { appId: 'wx1', mchId: 'm1', serialNo: 's1' },
          secrets: { privateKey },
          source: 'database',
        },
        {
          orderNo: 'ORD1',
          amountFen: 100,
          subject: 'test',
          channel: 'native',
          notifyUrl: 'https://lanmiaoai.com/cb',
          expiresAt: new Date(Date.now() + 60_000),
        },
      ),
    ).rejects.toThrow('微信支付网关请求超时')

    await expect(
      alipayAdapter.queryOrder(
        {
          provider: 'alipay',
          enabled: true,
          sandbox: false,
          publicConfig: { appId: 'ali1', gatewayUrl: 'https://openapi.alipay.com/gateway.do' },
          secrets: { privateKey },
          source: 'database',
        },
        'ORD2',
      ),
    ).rejects.toThrow('支付宝网关请求超时')
  })

  it('R6-02: GET /api/projects clamps NaN, negative, and oversized page/pageSize parameters', async () => {
    const res = await getProjects(
      new NextRequest('https://lanmiaoai.com/api/projects?page=not-a-number&pageSize=999999'),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    expect(prismaMock.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 100,
      }),
    )

    vi.clearAllMocks()
    await getProjects(
      new NextRequest('https://lanmiaoai.com/api/projects?page=-5&pageSize=0'),
      { params: Promise.resolve({}) },
    )
    expect(prismaMock.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 12,
      }),
    )
  })
})
