import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  kv: new Map<string, { value: string; expiresAt: number }>(),
  smsSendSpy: vi.fn(async () => ({
    cooldownSec: 60,
    expiresInSec: 300,
    deliveryMode: 'sandbox',
    sandboxPreviewCode: '123456',
  })),
  rateLimitLimited: false,
}))

vi.mock('@/lib/redis', () => ({
  redis: {
    status: 'ready',
    set: vi.fn(async (key: string, value: string, _ex?: string, ttlSec?: number) => {
      mockState.kv.set(key, {
        value,
        expiresAt: Date.now() + (ttlSec || 60) * 1000,
      })
      return 'OK'
    }),
    get: vi.fn(async (key: string) => {
      const item = mockState.kv.get(key)
      if (!item || item.expiresAt <= Date.now()) {
        mockState.kv.delete(key)
        return null
      }
      return item.value
    }),
    del: vi.fn(async (key: string) => {
      mockState.kv.delete(key)
      return 1
    }),
    call: vi.fn(async (cmd: string, key: string) => {
      if (cmd !== 'GETDEL') return null
      const item = mockState.kv.get(key)
      mockState.kv.delete(key)
      if (!item || item.expiresAt <= Date.now()) return null
      return item.value
    }),
  },
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({
    limited: mockState.rateLimitLimited,
    remaining: mockState.rateLimitLimited ? 0 : 29,
    retryAfterSeconds: mockState.rateLimitLimited ? 60 : 0,
  })),
  getClientIp: (req: NextRequest) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1',
}))

vi.mock('@/lib/auth/personal-signup', () => ({
  sendPersonalSmsCode: mockState.smsSendSpy,
}))

import { _resetSliderCaptchaStoreForTest } from '@/lib/auth/slider-captcha'
import { GET as getChallenge } from '@/app/api/auth/captcha/challenge/route'
import { POST as postVerify } from '@/app/api/auth/captcha/verify/route'
import { POST as postSmsSend } from '@/app/api/auth/sms/send/route'

const routeCtx = { params: Promise.resolve({}) }

function buildHumanTrail(targetX: number): Array<[number, number, number]> {
  return [
    [0, 0, 0],
    [Math.round(targetX * 0.14), 0.5, 95],
    [Math.round(targetX * 0.36), 1.5, 210],
    [Math.round(targetX * 0.62), 1, 355],
    [Math.round(targetX * 0.84), -0.5, 490],
    [Math.round(targetX * 0.96), 0, 610],
    [targetX, 0.5, 680],
  ]
}

function readStoredTargetX(challengeId: string): number {
  const raw = mockState.kv.get(`auth:captcha:challenge:${challengeId}`)?.value
  if (!raw) throw new Error('challenge not found in store')
  return (JSON.parse(raw) as { targetX: number }).targetX
}

describe('Self-hosted Redis + sharp slider CAPTCHA', () => {
  beforeEach(() => {
    mockState.kv.clear()
    mockState.rateLimitLimited = false
    mockState.smsSendSpy.mockClear()
    _resetSliderCaptchaStoreForTest()
    delete process.env.AUTH_SMS_CAPTCHA_DISABLED
  })

  it('renders raster PNG images (never SVG) and never leaks targetX in challenge response', async () => {
    const res = await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', {
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
      routeCtx,
    )
    expect(res.status).toBe(200)
    const rawText = await res.text()
    expect(rawText).not.toContain('<svg')
    expect(rawText).not.toContain('targetX')

    const data = JSON.parse(rawText) as {
      challengeId: string
      bgImage: string
      pieceImage: string
      targetY: number
      width: number
      height: number
      pieceSize: number
      expiresInSec: number
    }
    expect(data.challengeId).toBeTruthy()
    expect(data.width).toBe(320)
    expect(data.height).toBe(160)
    expect(data.pieceSize).toBe(56)
    expect(data.targetY).toBeGreaterThanOrEqual(24)
    expect(data.targetY).toBeLessThanOrEqual(92)
    expect(data.bgImage.startsWith('data:image/png;base64,')).toBe(true)
    expect(data.pieceImage.startsWith('data:image/png;base64,')).toBe(true)

    const bgBytes = Buffer.from(data.bgImage.replace('data:image/png;base64,', ''), 'base64')
    const pieceBytes = Buffer.from(data.pieceImage.replace('data:image/png;base64,', ''), 'base64')
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(bgBytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(Array.from(pieceBytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('issues a single-use passTicket bound to IP + purpose and blocks replay on /api/auth/sms/send', async () => {
    const ip = '203.0.113.11'
    const challengeRes = await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', {
        headers: { 'x-forwarded-for': ip },
      }),
      routeCtx,
    )
    const { challengeId } = (await challengeRes.json()) as { challengeId: string }
    const targetX = readStoredTargetX(challengeId)

    // Verify within ±6px tolerance (offset +4px)
    const verifyRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({
          challengeId,
          x: targetX + 4,
          durationMs: 680,
          trail: buildHumanTrail(targetX + 4),
          purpose: 'register',
        }),
      }),
      routeCtx,
    )
    expect(verifyRes.status).toBe(200)
    const { passTicket } = (await verifyRes.json()) as { passTicket: string }
    expect(passTicket).toBeTruthy()

    // First SMS send succeeds
    const smsRes1 = await postSmsSend(
      new NextRequest('http://localhost:3000/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ phone: '13800138000', purpose: 'register', captchaTicket: passTicket }),
      }),
      routeCtx,
    )
    expect(smsRes1.status).toBe(200)
    expect(mockState.smsSendSpy).toHaveBeenCalledTimes(1)

    // Replaying the SAME passTicket is rejected with 403 and NEVER sends SMS
    const smsRes2 = await postSmsSend(
      new NextRequest('http://localhost:3000/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ phone: '13800138000', purpose: 'register', captchaTicket: passTicket }),
      }),
      routeCtx,
    )
    expect(smsRes2.status).toBe(403)
    expect(mockState.smsSendSpy).toHaveBeenCalledTimes(1)
  })

  it('destroys challenge atomically after 1 failed verify attempt (blocks targetX brute-force)', async () => {
    const ip = '203.0.113.12'
    const challengeRes = await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', {
        headers: { 'x-forwarded-for': ip },
      }),
      routeCtx,
    )
    const { challengeId } = (await challengeRes.json()) as { challengeId: string }
    const targetX = readStoredTargetX(challengeId)

    // 1st attempt: wrong coordinate
    const badRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({
          challengeId,
          x: 20,
          durationMs: 680,
          trail: buildHumanTrail(20),
          purpose: 'login',
        }),
      }),
      routeCtx,
    )
    expect(badRes.status).toBe(400)

    // 2nd attempt with exact targetX MUST still fail because challengeId was GETDEL'd
    const retryRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({
          challengeId,
          x: targetX,
          durationMs: 680,
          trail: buildHumanTrail(targetX),
          purpose: 'login',
        }),
      }),
      routeCtx,
    )
    expect(retryRes.status).toBe(400)
  })

  it('enforces purpose binding, IP binding, missing ticket 403, and rejects robotic duration/trail', async () => {
    const ipA = '203.0.113.21'
    const ipB = '203.0.113.22'

    // 1) Missing ticket -> 403, zero SMS sent
    const noTicketRes = await postSmsSend(
      new NextRequest('http://localhost:3000/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({ phone: '13800138000', purpose: 'login' }),
      }),
      routeCtx,
    )
    expect(noTicketRes.status).toBe(403)
    expect(mockState.smsSendSpy).not.toHaveBeenCalled()

    // 2) Robotic 40ms instant drag -> rejected
    const c1 = (await (await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', { headers: { 'x-forwarded-for': ipA } }),
      routeCtx,
    )).json()) as { challengeId: string }
    const x1 = readStoredTargetX(c1.challengeId)
    const fastRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({
          challengeId: c1.challengeId,
          x: x1,
          durationMs: 40,
          trail: buildHumanTrail(x1),
          purpose: 'login',
        }),
      }),
      routeCtx,
    )
    expect(fastRes.status).toBe(400)

    // 3) 2-point fake trail -> rejected
    const c2 = (await (await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', { headers: { 'x-forwarded-for': ipA } }),
      routeCtx,
    )).json()) as { challengeId: string }
    const x2 = readStoredTargetX(c2.challengeId)
    const shortTrailRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({
          challengeId: c2.challengeId,
          x: x2,
          durationMs: 500,
          trail: [[0, 0, 0], [x2, 0, 500]],
          purpose: 'login',
        }),
      }),
      routeCtx,
    )
    expect(shortTrailRes.status).toBe(400)

    // 4) Purpose mismatch: login ticket cannot send register SMS
    const c3 = (await (await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', { headers: { 'x-forwarded-for': ipA } }),
      routeCtx,
    )).json()) as { challengeId: string }
    const x3 = readStoredTargetX(c3.challengeId)
    const v3 = (await (await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({
          challengeId: c3.challengeId,
          x: x3,
          durationMs: 650,
          trail: buildHumanTrail(x3),
          purpose: 'login',
        }),
      }),
      routeCtx,
    )).json()) as { passTicket: string }

    const wrongPurposeRes = await postSmsSend(
      new NextRequest('http://localhost:3000/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({ phone: '13800138000', purpose: 'register', captchaTicket: v3.passTicket }),
      }),
      routeCtx,
    )
    expect(wrongPurposeRes.status).toBe(403)
    expect(mockState.smsSendSpy).not.toHaveBeenCalled()

    // 5) IP mismatch: ticket issued for ipA cannot be used by ipB
    const c4 = (await (await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', { headers: { 'x-forwarded-for': ipA } }),
      routeCtx,
    )).json()) as { challengeId: string }
    const x4 = readStoredTargetX(c4.challengeId)
    const v4 = (await (await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipA },
        body: JSON.stringify({
          challengeId: c4.challengeId,
          x: x4,
          durationMs: 700,
          trail: buildHumanTrail(x4),
          purpose: 'register',
        }),
      }),
      routeCtx,
    )).json()) as { passTicket: string }

    const wrongIpRes = await postSmsSend(
      new NextRequest('http://localhost:3000/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ipB },
        body: JSON.stringify({ phone: '13800138000', purpose: 'register', captchaTicket: v4.passTicket }),
      }),
      routeCtx,
    )
    expect(wrongIpRes.status).toBe(403)
    expect(mockState.smsSendSpy).not.toHaveBeenCalled()
  })

  it('rate-limits both challenge and verify endpoints with 429 when exceeded', async () => {
    mockState.rateLimitLimited = true

    const challengeRes = await getChallenge(
      new NextRequest('http://localhost:3000/api/auth/captcha/challenge', {
        headers: { 'x-forwarded-for': '203.0.113.88' },
      }),
      routeCtx,
    )
    expect(challengeRes.status).toBe(429)

    const verifyRes = await postVerify(
      new NextRequest('http://localhost:3000/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.88' },
        body: JSON.stringify({ challengeId: 'abc', x: 100, durationMs: 680, trail: buildHumanTrail(100), purpose: 'register' }),
      }),
      routeCtx,
    )
    expect(verifyRes.status).toBe(429)
  })
})
