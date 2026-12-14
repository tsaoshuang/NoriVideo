import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const checkRateLimitMock = vi.hoisted(() => vi.fn(async () => ({
  limited: false,
  remaining: 19,
  retryAfterSeconds: 0,
})))
const createSliderCaptchaChallengeMock = vi.hoisted(() => vi.fn(async () => ({
  challengeId: 'ch_1',
  bgImage: 'data:image/png;base64,AAAA',
  pieceImage: 'data:image/png;base64,BBBB',
  y: 20,
  width: 300,
  height: 150,
  expiresInSec: 120,
})))
const verifySliderCaptchaMock = vi.hoisted(() => vi.fn(async () => ({
  passTicket: 'ticket_1',
  expiresInSec: 180,
})))
const previewTeamInviteCodeMock = vi.hoisted(() => vi.fn(async () => ({
  valid: true,
  workspaceName: 'Test',
})))
const redisMock = vi.hoisted(() => ({
  get: vi.fn(async (): Promise<string | null> => null),
  set: vi.fn(async (): Promise<string | null> => 'OK'),
  del: vi.fn(async (): Promise<number> => 1),
}))
const requireUserAuthMock = vi.hoisted(() => vi.fn(async () => ({
  session: {
    user: { id: 'user-1', role: 'personal', workspaceOwnerId: null },
  },
})))
const logErrorMock = vi.hoisted(() => vi.fn())
const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
  userBalance: { findUnique: vi.fn() },
  project: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
  usageCost: { findMany: vi.fn(async () => []) },
  novelPromotionProject: { findMany: vi.fn(async () => []) },
  workflowRun: { findMany: vi.fn(async () => []) },
  task: { findMany: vi.fn(async () => []) },
  mpWork: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
  mpTopic: { findFirst: vi.fn(async () => null) },
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: checkRateLimitMock,
  getClientIp: () => '203.0.113.55',
}))
vi.mock('@/lib/auth/slider-captcha', () => ({
  createSliderCaptchaChallenge: createSliderCaptchaChallengeMock,
  verifySliderCaptcha: verifySliderCaptchaMock,
}))
vi.mock('@/lib/team/invite-codes', () => ({
  previewTeamInviteCode: previewTeamInviteCodeMock,
}))
vi.mock('@/lib/redis', () => ({ redis: redisMock }))
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/prisma-retry', () => ({ withPrismaRetry: async (run: () => unknown) => run() }))
vi.mock('@next-auth/prisma-adapter', () => ({ PrismaAdapter: () => ({}) }))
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
vi.mock('@/lib/mp/media', () => ({
  mpMediaUrl: vi.fn(async (key: string) => `https://cdn.example/${key}`),
}))
vi.mock('@/lib/logging/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/logging/core')>()
  return {
    ...actual,
    logInfo: vi.fn(),
    logWarn: vi.fn(),
    logError: logErrorMock,
  }
})
vi.mock('@/lib/logging/semantic', () => ({
  logAuthAction: vi.fn(),
}))

import { GET as getCaptchaChallenge } from '@/app/api/auth/captcha/challenge/route'
import { POST as postCaptchaVerify } from '@/app/api/auth/captcha/verify/route'
import { GET as getTeamInvitePreview } from '@/app/api/team/invite-codes/preview/route'
import { GET as getMpRankings } from '@/app/api/mp/rankings/[kind]/route'
import { GET as getMpTopics } from '@/app/api/mp/topics/[slug]/route'
import { GET as getProjects } from '@/app/api/projects/route'
import { cached } from '@/lib/mp/catalog'
import { authOptions } from '@/lib/auth'
import { register as registerInstrumentation } from '@/instrumentation'
import { assertProductionNextAuthHttps } from '@/instrumentation-runtime'

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8')
}

describe('Section A/B/C Security, Day Mode v2 & Typography verification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    checkRateLimitMock.mockResolvedValue({ limited: false, remaining: 19, retryAfterSeconds: 0 })
    redisMock.get.mockResolvedValue(null)
    redisMock.set.mockResolvedValue('OK')
    redisMock.del.mockResolvedValue(1)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('R4-01: rate-limits captcha challenge (30/60s) & verify (20/60s) at the route boundary', async () => {
    const okChallenge = await getCaptchaChallenge(
      new NextRequest('https://lanmiaoai.com/api/auth/captcha/challenge'),
      { params: Promise.resolve({}) },
    )
    expect(okChallenge.status).toBe(200)
    expect(checkRateLimitMock).toHaveBeenCalledWith('auth:captcha:challenge', '203.0.113.55', {
      windowSeconds: 60,
      maxRequests: 30,
    })
    expect(createSliderCaptchaChallengeMock).toHaveBeenCalledWith({
      clientIp: '203.0.113.55',
      rateLimitChecked: true,
    })

    const okVerify = await postCaptchaVerify(
      new NextRequest('https://lanmiaoai.com/api/auth/captcha/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeId: 'c1', x: 100, durationMs: 600, trail: [], purpose: 'login' }),
      }),
      { params: Promise.resolve({}) },
    )
    expect(okVerify.status).toBe(200)
    expect(checkRateLimitMock).toHaveBeenCalledWith('auth:captcha:verify', '203.0.113.55', {
      windowSeconds: 60,
      maxRequests: 20,
    })
    expect(verifySliderCaptchaMock).toHaveBeenCalledWith(expect.objectContaining({
      clientIp: '203.0.113.55',
      rateLimitChecked: true,
    }))

    vi.clearAllMocks()
    checkRateLimitMock.mockResolvedValue({ limited: true, remaining: 0, retryAfterSeconds: 30 })

    const blockedChallenge = await getCaptchaChallenge(
      new NextRequest('https://lanmiaoai.com/api/auth/captcha/challenge'),
      { params: Promise.resolve({}) },
    )
    expect(blockedChallenge.status).toBe(429)
    expect(createSliderCaptchaChallengeMock).not.toHaveBeenCalled()

    const jsonSpy = vi.fn()
    const verifyReq = new NextRequest('https://lanmiaoai.com/api/auth/captcha/verify', { method: 'POST', body: '{}' })
    verifyReq.json = jsonSpy
    const blockedVerify = await postCaptchaVerify(verifyReq, { params: Promise.resolve({}) })
    expect(blockedVerify.status).toBe(429)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(verifySliderCaptchaMock).not.toHaveBeenCalled()
  })

  it('R5-02: rate-limits team invite preview with team:rl:invite-preview (10/60s)', async () => {
    checkRateLimitMock.mockResolvedValueOnce({ limited: true, remaining: 0, retryAfterSeconds: 45 })
    const res = await getTeamInvitePreview(
      new NextRequest('https://lanmiaoai.com/api/team/invite-codes/preview?code=TABCDEFG'),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(429)
    expect(checkRateLimitMock).toHaveBeenCalledWith('team:rl:invite-preview', '203.0.113.55', {
      windowSeconds: 60,
      maxRequests: 10,
    })
    expect(previewTeamInviteCodeMock).not.toHaveBeenCalled()
  })

  it('R5-01: rate-limits MP rankings/topics (mp:rl:browse 60/60s) and protects cached() against stampede', async () => {
    checkRateLimitMock.mockResolvedValue({ limited: true, remaining: 0, retryAfterSeconds: 20 })
    const rankBlocked = await getMpRankings(
      new NextRequest('https://lanmiaoai.com/api/mp/rankings/hot'),
      { params: Promise.resolve({ kind: 'hot' }) },
    )
    expect(rankBlocked.status).toBe(429)
    expect(checkRateLimitMock).toHaveBeenCalledWith('mp:rl:browse', '203.0.113.55', {
      windowSeconds: 60,
      maxRequests: 60,
    })

    const topicBlocked = await getMpTopics(
      new NextRequest('https://lanmiaoai.com/api/mp/topics/sci-fi'),
      { params: Promise.resolve({ slug: 'sci-fi' }) },
    )
    expect(topicBlocked.status).toBe(429)
    expect(checkRateLimitMock).toHaveBeenLastCalledWith('mp:rl:browse', '203.0.113.55', {
      windowSeconds: 60,
      maxRequests: 60,
    })

    // Stampede lock acquired -> loader executes, caches value, and releases lock
    const loader = vi.fn(async () => ['work-1'])
    const first = await cached('stampede:warm', 120, loader, () => [])
    expect(first).toEqual(['work-1'])
    expect(loader).toHaveBeenCalledTimes(1)
    expect(redisMock.set).toHaveBeenCalledWith('mp:cache:0:stampede:warm:lock', '1', 'EX', 5, 'NX')
    expect(redisMock.set).toHaveBeenCalledWith('mp:cache:0:stampede:warm', JSON.stringify(['work-1']), 'EX', 120)
    expect(redisMock.del).toHaveBeenCalledWith('mp:cache:0:stampede:warm:lock')

    // Cache expired + lock contended -> returns stale cached value without calling loader
    redisMock.get.mockResolvedValue(null)
    redisMock.set.mockResolvedValue(null)
    const staleFallback = await cached('stampede:warm', 120, loader, () => [])
    expect(staleFallback).toEqual(['work-1'])
    expect(loader).toHaveBeenCalledTimes(1)

    // Cold cache + lock contended -> returns empty fallback without calling loader
    const coldLoader = vi.fn(async () => ['should-not-run'])
    const emptyFallback = await cached('stampede:cold', 120, coldLoader, () => ['fallback'])
    expect(emptyFallback).toEqual(['fallback'])
    expect(coldLoader).not.toHaveBeenCalled()
  })

  it('R6-02: GET /api/projects safely clamps page=abc & pageSize=999999 without 500', async () => {
    const res = await getProjects(
      new NextRequest('https://lanmiaoai.com/api/projects?page=abc&pageSize=999999'),
      { params: Promise.resolve({}) },
    )
    expect(res.status).toBe(200)
    expect(prismaMock.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 100,
      }),
    )
  })

  it('R4-02: Dockerfile runner configures non-root node user and writable permissions', () => {
    const dockerfile = readRepoFile('Dockerfile')
    expect(dockerfile).toContain('chown -R node:node /app')
    expect(dockerfile).toContain('USER node')
    expect(dockerfile.indexOf('USER node')).toBeLessThan(dockerfile.indexOf('CMD ["./docker-start.sh"]'))
  })

  it('R5-03: authOptions.callbacks.redirect only permits same-origin or safe relative paths', async () => {
    const redirect = authOptions.callbacks.redirect as (args: { url: string; baseUrl: string }) => Promise<string>
    expect(await redirect({ url: '/zh/works?tab=1', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com/zh/works?tab=1',
    )
    expect(await redirect({ url: 'https://lanmiaoai.com/zh/projects', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com/zh/projects',
    )
    expect(await redirect({ url: 'https://lanmiaoai.com:8080/zh/admin', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com',
    )
    expect(await redirect({ url: '//evil.attacker.tld/phish', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com',
    )
    expect(await redirect({ url: '/\\evil.attacker.tld/phish', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com',
    )
    expect(await redirect({ url: 'https://evil.attacker.tld/phish', baseUrl: 'https://lanmiaoai.com' })).toBe(
      'https://lanmiaoai.com',
    )
  })

  it('R5-03: assertProductionNextAuthHttps enforces https at runtime boot and skips static next build', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_RUNTIME', 'nodejs')
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')
    vi.stubEnv('NEXTAUTH_URL', '')
    await expect(registerInstrumentation()).resolves.toBeUndefined()
    expect(() => assertProductionNextAuthHttps()).not.toThrow()

    vi.stubEnv('NEXT_PHASE', '')
    vi.stubEnv('NEXTAUTH_URL', '')
    expect(() => assertProductionNextAuthHttps()).toThrow('NEXTAUTH_URL must start with https://')
    await vi.waitFor(() => expect(logErrorMock).toHaveBeenCalled())

    vi.stubEnv('NEXTAUTH_URL', 'http://lanmiaoai.com')
    expect(() => assertProductionNextAuthHttps()).toThrow('NEXTAUTH_URL must start with https://')

    vi.stubEnv('NEXTAUTH_URL', 'https://lanmiaoai.com')
    expect(() => assertProductionNextAuthHttps()).not.toThrow()
  })

  it('Sections B & C: Paper v2 light palette, zero light linear-gradient, Ink CTA, Miao blue indicators, and MoSong typography', () => {
    const theme = readRepoFile('src/styles/theme.css')
    const glass = readRepoFile('src/styles/ui-tokens-glass.css')
    const frameos = readRepoFile('src/styles/frameos-replica.css')
    const globals = readRepoFile('src/app/globals.css')

    // Dark :root baseline preserved + CTA/brand tokens added
    expect(theme).toMatch(/:root,[^}]*--nori-bg-0:\s*8 8 12;/)
    expect(theme).toMatch(/:root,[^}]*--nori-cta:\s*110 123 255;/)

    // Light warm paper palette + Ink CTA + Miao blue brand
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-bg-0:\s*246 246 243;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-bg-1:\s*251 251 249;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-bg-4:\s*241 241 236;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-bg-5:\s*231 231 224;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-page-bg:\s*246 246 243;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-cta:\s*27 29 34;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--nori-brand:\s*42 111 191;/)
    expect(theme).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--fos-on-cta:\s*#ffffff;/i)

    // Near-solid glass surfaces in light mode
    expect(glass).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--glass-bg-surface:\s*rgb\(255 255 255 \/ 0\.96\);/)
    expect(glass).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--glass-bg-canvas:\s*rgb\(246 246 243\);/)
    expect(glass).toMatch(/html\[data-nori-theme="light"\]\s*\{[^}]*--glass-blur-md:\s*4px;/)

    // Zero linear-gradient inside light theme blocks across src/styles/*.css
    const cssFiles = fs.readdirSync(path.join(process.cwd(), 'src/styles')).filter((name) => name.endsWith('.css'))
    for (const file of cssFiles) {
      const css = readRepoFile(path.join('src/styles', file))
      const lightBlocks = css.match(/html\[data-nori-theme="light"\][^{]*\{[^}]*\}/g) ?? []
      for (const block of lightBlocks) {
        expect(block).not.toContain('linear-gradient')
      }
    }

    // frameos-replica CTA alias -> --fos-cta, indicators -> --fos-brand-solid, typography stacks
    expect(frameos).toContain('--fos-gradient-cta: var(--fos-cta);')
    expect(frameos).toMatch(/\.works-project-check\.is-on\s*\{[^}]*var\(--fos-brand-solid\)/)
    expect(frameos).toMatch(/\.fos-switch\.is-on\s*\{[^}]*var\(--fos-brand-solid\)/)
    expect(frameos).toContain('--fos-font: var(--font-geist-sans), "HarmonyOS Sans SC", "MiSans", "PingFang SC"')
    expect(frameos).toContain('--fos-font-display: "Noto Serif SC", "Source Han Serif SC", "Songti SC"')
    expect(globals).toContain('font-synthesis-weight: none;')
    expect(globals).toMatch(/body:lang\(zh\)\s*\{\s*line-height:\s*1\.62;\s*\}/)
    expect(globals).toContain('.fos-display {')

    // Target headings use .fos-display
    expect(readRepoFile('src/components/home/HomeHeadline.tsx')).toContain('lm-headline fos-display')
    expect(readRepoFile('src/components/frameos/FosAuthShell.tsx')).toContain('id="nori-auth-story-title" className="fos-display"')
    expect(readRepoFile('src/components/frameos/FosProjectsClient.tsx')).toContain('<h2 className="fos-display">暂无项目</h2>')
    expect(readRepoFile('src/components/frameos/FosCanvasHubClient.tsx')).toContain('<strong className="fos-display">这个项目还没有作品</strong>')
    expect(readRepoFile('src/components/frameos/views/FosWriterWorkspace.tsx')).toContain('<h2 className="fos-display">')
    expect(readRepoFile('src/features/interactive/InteractiveHub.tsx')).toContain('<strong className="fos-display">还没有影游</strong>')
    expect(readRepoFile('src/components/frameos/works/FosWorksDialogs.tsx')).toContain("titleClassName={danger ? 'fos-display' : undefined}")
  })
})
