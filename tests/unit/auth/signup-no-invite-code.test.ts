import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const signupMock = vi.hoisted(() => ({
  registerPersonalUser: vi.fn(),
  checkRateLimit: vi.fn(async () => ({ limited: false, retryAfterSeconds: 0 })),
}))

vi.mock('@/lib/auth/personal-signup', () => ({
  registerPersonalUser: signupMock.registerPersonalUser,
}))
vi.mock('@/lib/rate-limit', () => ({
  AUTH_REGISTER_LIMIT: { max: 10, windowMs: 60_000 },
  checkRateLimit: signupMock.checkRateLimit,
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/api-auth', () => ({
  getAuthSession: vi.fn(async () => null),
}))
vi.mock('@/lib/distribution/attribution', () => ({
  bindAttributionOnSignup: vi.fn(async () => ({ bound: false })),
}))

import { POST as postRegisterPersonal } from '@/app/api/auth/register-personal/route'

const emptyRouteContext = { params: Promise.resolve({}) }

describe('Signup disables invite code; 980 gate remains the sole invite code entry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signupMock.registerPersonalUser.mockResolvedValue({
      user: { id: 'u-new', name: '创作者_1234', role: 'personal' },
      autoSignInToken: 'tok-1',
      accessUnlocked: false,
      trialPointsGranted: 0,
    })
  })

  it('removes invite code input from signup page while keeping 980 gate modal invite unlock intact', () => {
    const signupSrc = readFileSync(path.join(process.cwd(), 'src/app/[locale]/auth/signup/page.tsx'), 'utf8')
    const gateSrc = readFileSync(path.join(process.cwd(), 'src/components/billing/PersonalAccessGateModal.tsx'), 'utf8')

    expect(signupSrc).not.toContain('signup-invite-code-input')
    expect(signupSrc).not.toContain('邀请码（选填）')
    expect(signupSrc).not.toContain('/api/referral/preview')
    expect(signupSrc).toContain('注册无需填写邀请码')

    expect(gateSrc).toContain('access-gate-price-980')
    expect(gateSrc).toContain('/api/auth/unlock-access')
    expect(gateSrc).toContain('专属邀请码')
  })

  it('rejects inviteCode on POST /api/auth/register-personal and registers locked without inviteCode', async () => {
    const rejected = await postRegisterPersonal(
      new NextRequest('http://localhost:3000/api/auth/register-personal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '13800138000',
          smsCode: '123456',
          inviteCode: 'LM123456',
        }),
      }),
      emptyRouteContext,
    )
    expect(rejected.status).toBe(400)
    expect(signupMock.registerPersonalUser).not.toHaveBeenCalled()

    const okRes = await postRegisterPersonal(
      new NextRequest('http://localhost:3000/api/auth/register-personal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: '13800138000',
          smsCode: '123456',
        }),
      }),
      emptyRouteContext,
    )
    expect(okRes.status).toBe(201)
    expect(signupMock.registerPersonalUser).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '13800138000', smsCode: '123456', inviteCode: null }),
    )
    const body = await okRes.json()
    expect(body.accessUnlocked).toBe(false)
    expect(body.unlockedByCode).toBeNull()
  })
})
