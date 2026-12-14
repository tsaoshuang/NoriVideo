import { createHash, createHmac } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface MockSmsGatewayRow {
  id: string
  provider: string
  enabled: boolean
  credentialsEnc: string
  publicConfigJson: unknown
  lastProbeStatus: string | null
  lastProbeAt: Date | null
  lastProbeError: string | null
  updatedById: string | null
  createdAt: Date
  updatedAt: Date
}

const state = vi.hoisted(() => ({
  smsRows: new Map<string, MockSmsGatewayRow>(),
  authMode: 'super_admin' as 'super_admin' | 'forbidden',
}))

const prismaMock = vi.hoisted(() => ({
  prisma: {
    smsGatewayConfig: {
      findUnique: vi.fn(async ({ where }: { where: { provider: string } }) => {
        return state.smsRows.get(where.provider) ?? null
      }),
      findMany: vi.fn(async () => Array.from(state.smsRows.values())),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { provider: string }
          create: Partial<MockSmsGatewayRow> & { provider: string; enabled: boolean; credentialsEnc: string }
          update: Partial<MockSmsGatewayRow>
        }) => {
          const now = new Date()
          const existing = state.smsRows.get(where.provider)
          const row: MockSmsGatewayRow = existing
            ? {
                ...existing,
                ...update,
                updatedAt: now,
              }
            : {
                id: `sms_${where.provider}`,
                provider: create.provider,
                enabled: create.enabled,
                credentialsEnc: create.credentialsEnc,
                publicConfigJson: create.publicConfigJson ?? null,
                lastProbeStatus: create.lastProbeStatus ?? null,
                lastProbeAt: create.lastProbeAt ?? null,
                lastProbeError: create.lastProbeError ?? null,
                updatedById: create.updatedById ?? null,
                createdAt: now,
                updatedAt: now,
              }
          state.smsRows.set(where.provider, row)
          return row
        },
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: Partial<MockSmsGatewayRow> & { provider: string; enabled: boolean; credentialsEnc: string }
        }) => {
          const now = new Date()
          const row: MockSmsGatewayRow = {
            id: `sms_${data.provider}`,
            provider: data.provider,
            enabled: data.enabled,
            credentialsEnc: data.credentialsEnc,
            publicConfigJson: data.publicConfigJson ?? null,
            lastProbeStatus: data.lastProbeStatus ?? null,
            lastProbeAt: data.lastProbeAt ?? null,
            lastProbeError: data.lastProbeError ?? null,
            updatedById: data.updatedById ?? null,
            createdAt: now,
            updatedAt: now,
          }
          state.smsRows.set(data.provider, row)
          return row
        },
      ),
      update: vi.fn(async ({ where, data }: { where: { provider: string }; data: Partial<MockSmsGatewayRow> }) => {
        const existing = state.smsRows.get(where.provider)
        if (!existing) throw new Error('Row not found')
        const updated: MockSmsGatewayRow = {
          ...existing,
          ...data,
          updatedAt: new Date(),
        }
        state.smsRows.set(where.provider, updated)
        return updated
      }),
    },
  },
}))

vi.mock('@/lib/prisma', () => prismaMock)
vi.mock('@/lib/redis', () => ({
  redis: {
    status: 'end',
    set: vi.fn(),
    get: vi.fn(),
    del: vi.fn(),
    publish: vi.fn(async () => 0),
  },
  createSubscriber: vi.fn(),
}))
vi.mock('@/lib/api-auth', () => ({
  isErrorResponse: (value: unknown) => value instanceof NextResponse,
  requireSuperAdminAuth: vi.fn(async () => {
    if (state.authMode === 'forbidden') {
      return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
    }
    return {
      session: {
        user: {
          id: 'super_admin_1',
          actorId: 'super_admin_1',
          name: 'platform_super_admin',
          role: 'super_admin',
        },
      },
    }
  }),
}))

import { ApiError } from '@/lib/api-errors'
import {
  buildAliyunDypnsSignedRequest,
  percentEncode,
  sendAliyunDypnsVerifyCode,
} from '@/lib/sms/providers/aliyun-dypns'
import {
  getSmsGatewayRuntimeConfig,
  invalidateSmsGatewayConfigCache,
} from '@/lib/sms/config-store'
import { _resetSmsMemoryStoreForTest, sendPersonalSmsCode } from '@/lib/auth/personal-signup'
import { GET as getAdminSmsConfig, PUT as putAdminSmsConfig } from '@/app/api/admin/sms/config/route'
import { POST as postAdminSmsProbe } from '@/app/api/admin/sms/probe/route'

const TEST_ALIYUN_CONFIG = {
  accessKeyId: 'LTAI5tTestKeyId000001',
  accessKeySecret: '4GHFTestPlainSecret9999YKE1',
  signName: '恒创联众',
  templateCode: '100001',
  endpoint: 'dypnsapi.aliyuncs.com',
}

const ENV_KEYS = [
  'API_ENCRYPTION_KEY',
  'SMS_PROVIDER',
  'ALIYUN_SMS_ACCESS_KEY_ID',
  'ALIYUN_SMS_ACCESS_KEY_SECRET',
  'ALIYUN_SMS_SIGN_NAME',
  'ALIYUN_SMS_TEMPLATE_CODE',
  'ALIYUN_SMS_ENDPOINT',
  'SMS_SANDBOX_PREVIEW',
  'NODE_ENV',
] as const

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}
const originalFetch = globalThis.fetch

function clearSmsEnv() {
  delete process.env.SMS_PROVIDER
  delete process.env.ALIYUN_SMS_ACCESS_KEY_ID
  delete process.env.ALIYUN_SMS_ACCESS_KEY_SECRET
  delete process.env.ALIYUN_SMS_SIGN_NAME
  delete process.env.ALIYUN_SMS_TEMPLATE_CODE
  delete process.env.ALIYUN_SMS_ENDPOINT
  delete process.env.SMS_SANDBOX_PREVIEW
}

describe('Aliyun Dypnsapi SMS gateway, rollback, daily limit & :8080 admin endpoints', () => {
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k]
    }
    process.env.API_ENCRYPTION_KEY = 'unit-test-encryption-secret-for-sms-gateway'
    clearSmsEnv()
    state.smsRows.clear()
    state.authMode = 'super_admin'
    invalidateSmsGatewayConfigCache()
    _resetSmsMemoryStoreForTest()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    const env = process.env as Record<string, string | undefined>
    for (const k of ENV_KEYS) {
      const prev = savedEnv[k]
      if (prev === undefined) {
        delete env[k]
      } else {
        env[k] = prev
      }
    }
    globalThis.fetch = originalFetch
    invalidateSmsGatewayConfigCache()
    _resetSmsMemoryStoreForTest()
    vi.restoreAllMocks()
  })

  describe('1. ACS3-HMAC-SHA256 deterministic signing', () => {
    it('percent-encodes RFC3986 reserved characters and builds exact canonical signature', () => {
      expect(percentEncode("a!b'c(d)e* 恒创")).toBe('a%21b%27c%28d%29e%2A%20%E6%81%92%E5%88%9B')

      const fixedNow = new Date('2026-12-03T05:12:00.456Z')
      const fixedNonce = 'fixed-nonce-20261203-0001'
      const signed = buildAliyunDypnsSignedRequest({
        config: TEST_ALIYUN_CONFIG,
        phone: '13800138000',
        code: '682941',
        validMinutes: 5,
        intervalSec: 60,
        now: fixedNow,
        nonce: fixedNonce,
      })

      // Alphabetical query parameter ordering check
      const queryKeys = signed.canonicalQueryString.split('&').map((kv) => kv.split('=')[0])
      expect(queryKeys).toEqual([
        'CodeLength',
        'Interval',
        'PhoneNumber',
        'SignName',
        'TemplateCode',
        'TemplateParam',
        'ValidTime',
      ])

      const emptyPayloadHash = createHash('sha256').update('').digest('hex')
      expect(signed.headers['host']).toBe('dypnsapi.aliyuncs.com')
      expect(signed.headers['x-acs-action']).toBe('SendSmsVerifyCode')
      expect(signed.headers['x-acs-version']).toBe('2017-05-25')
      expect(signed.headers['x-acs-date']).toBe('2026-12-03T05:12:00Z')
      expect(signed.headers['x-acs-signature-nonce']).toBe(fixedNonce)
      expect(signed.headers['x-acs-content-sha256']).toBe(emptyPayloadHash)
      expect(signed.url).toBe(`https://dypnsapi.aliyuncs.com/?${signed.canonicalQueryString}`)

      // Independent ACS3-HMAC-SHA256 recomputation
      const expectedCanonicalHeaders =
        `host:dypnsapi.aliyuncs.com\n` +
        `x-acs-action:SendSmsVerifyCode\n` +
        `x-acs-content-sha256:${emptyPayloadHash}\n` +
        `x-acs-date:2026-12-03T05:12:00Z\n` +
        `x-acs-signature-nonce:${fixedNonce}\n` +
        `x-acs-version:2017-05-25\n`
      const expectedSignedHeaders =
        'host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version'
      const expectedCanonicalRequest = [
        'POST',
        '/',
        signed.canonicalQueryString,
        expectedCanonicalHeaders,
        expectedSignedHeaders,
        emptyPayloadHash,
      ].join('\n')
      const expectedStringToSign = `ACS3-HMAC-SHA256\n${createHash('sha256').update(expectedCanonicalRequest).digest('hex')}`
      const expectedSignature = createHmac('sha256', TEST_ALIYUN_CONFIG.accessKeySecret)
        .update(expectedStringToSign)
        .digest('hex')
      const expectedAuth = `ACS3-HMAC-SHA256 Credential=${TEST_ALIYUN_CONFIG.accessKeyId},SignedHeaders=${expectedSignedHeaders},Signature=${expectedSignature}`

      expect(signed.canonicalRequest).toBe(expectedCanonicalRequest)
      expect(signed.stringToSign).toBe(expectedStringToSign)
      expect(signed.authorization).toBe(expectedAuth)
      expect(signed.headers.Authorization).toBe(expectedAuth)
    })
  })

  describe('2. sendAliyunDypnsVerifyCode response & error mapping', () => {
    it('handles success, rate-limit, quota-exhausted, RAM auth failure, timeout, and bad JSON', async () => {
      // (a) Success
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            Code: 'OK',
            Message: 'OK',
            Success: true,
            RequestId: 'REQ-OUTER-1',
            Model: { BizId: 'BIZ-20261203-01', RequestId: 'REQ-INNER-1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as typeof fetch

      const ok = await sendAliyunDypnsVerifyCode({
        config: TEST_ALIYUN_CONFIG,
        phone: '13800138000',
        code: '123456',
      })
      expect(ok).toEqual({
        provider: 'aliyun_dypns',
        bizId: 'BIZ-20261203-01',
        requestId: 'REQ-INNER-1',
      })

      // (b) isv.BUSINESS_LIMIT_CONTROL -> 409 SMS_RATE_LIMITED
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ Code: 'isv.BUSINESS_LIMIT_CONTROL', Message: '触发分钟级流控', Success: false }),
          { status: 200 },
        ),
      ) as typeof fetch
      await expect(
        sendAliyunDypnsVerifyCode({ config: TEST_ALIYUN_CONFIG, phone: '13800138000', code: '123456' }),
      ).rejects.toMatchObject({
        status: 409,
        details: { code: 'SMS_RATE_LIMITED' },
      })

      // (c) isv.AMOUNT_NOT_ENOUGH -> 500 SMS_SERVICE_QUOTA_EXHAUSTED
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ Code: 'isv.AMOUNT_NOT_ENOUGH', Message: '账户余额不足', Success: false }),
          { status: 200 },
        ),
      ) as typeof fetch
      await expect(
        sendAliyunDypnsVerifyCode({ config: TEST_ALIYUN_CONFIG, phone: '13800138000', code: '123456' }),
      ).rejects.toMatchObject({
        status: 500,
        details: { code: 'SMS_SERVICE_QUOTA_EXHAUSTED' },
      })

      // (d) Forbidden.RAM -> 500 SMS_GATEWAY_AUTH_FAILED
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ Code: 'Forbidden.RAM', Message: 'User not authorized', Success: false }),
          { status: 403 },
        ),
      ) as typeof fetch
      await expect(
        sendAliyunDypnsVerifyCode({ config: TEST_ALIYUN_CONFIG, phone: '13800138000', code: '123456' }),
      ).rejects.toMatchObject({
        status: 500,
        details: { code: 'SMS_GATEWAY_AUTH_FAILED' },
      })

      // (e) Timeout (AbortError) -> 500 SMS_GATEWAY_NETWORK_ERROR
      globalThis.fetch = vi.fn(async () => {
        const abortErr = new Error('The operation was aborted')
        abortErr.name = 'AbortError'
        throw abortErr
      }) as typeof fetch
      try {
        await sendAliyunDypnsVerifyCode({ config: TEST_ALIYUN_CONFIG, phone: '13800138000', code: '123456' })
        expect.unreachable('should have thrown timeout ApiError')
      } catch (err) {
        expect(err).toBeInstanceOf(ApiError)
        const apiErr = err as ApiError
        expect(apiErr.status).toBe(500)
        expect(apiErr.details?.code).toBe('SMS_GATEWAY_NETWORK_ERROR')
        expect(apiErr.message).toContain('超时')
      }

      // (f) Non-JSON response -> 500 SMS_GATEWAY_BAD_RESPONSE
      globalThis.fetch = vi.fn(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })) as typeof fetch
      await expect(
        sendAliyunDypnsVerifyCode({ config: TEST_ALIYUN_CONFIG, phone: '13800138000', code: '123456' }),
      ).rejects.toMatchObject({
        status: 500,
        details: { code: 'SMS_GATEWAY_BAD_RESPONSE' },
      })
    })
  })

  describe('3. sendPersonalSmsCode rollback, daily cap & production sandbox guard', () => {
    it('rolls back 60s cooldown and code on gateway failure, and omits sandboxPreviewCode for Aliyun', async () => {
      process.env.SMS_PROVIDER = 'aliyun_dypns'
      process.env.ALIYUN_SMS_ACCESS_KEY_ID = TEST_ALIYUN_CONFIG.accessKeyId
      process.env.ALIYUN_SMS_ACCESS_KEY_SECRET = TEST_ALIYUN_CONFIG.accessKeySecret
      process.env.ALIYUN_SMS_SIGN_NAME = TEST_ALIYUN_CONFIG.signName
      process.env.ALIYUN_SMS_TEMPLATE_CODE = TEST_ALIYUN_CONFIG.templateCode
      invalidateSmsGatewayConfigCache()

      let attempt = 0
      globalThis.fetch = vi.fn(async () => {
        attempt += 1
        if (attempt === 1) {
          throw new Error('ECONNRESET')
        }
        return new Response(
          JSON.stringify({ Code: 'OK', Success: true, Model: { BizId: 'BIZ-RETRY-OK', RequestId: 'REQ-2' } }),
          { status: 200 },
        )
      }) as typeof fetch

      const phone = '13900001111'
      // 1st attempt fails at network layer
      await expect(sendPersonalSmsCode({ phone, purpose: 'register' })).rejects.toMatchObject({
        details: { code: 'SMS_GATEWAY_NETWORK_ERROR' },
      })

      // 2nd attempt immediately succeeds because cooldown & code were rolled back!
      const second = await sendPersonalSmsCode({ phone, purpose: 'register' })
      expect(second.phoneMasked).toBe('139****1111')
      expect(second.cooldownSec).toBe(60)
      expect(second.sandboxPreviewCode).toBeUndefined()

      // 3rd attempt immediately after a successful send IS blocked by 60s cooldown
      await expect(sendPersonalSmsCode({ phone, purpose: 'register' })).rejects.toMatchObject({
        status: 409,
      })
    })

    it('enforces per-phone 10 SMS/day daily limit', async () => {
      process.env.SMS_PROVIDER = 'aliyun_dypns'
      process.env.ALIYUN_SMS_ACCESS_KEY_ID = TEST_ALIYUN_CONFIG.accessKeyId
      process.env.ALIYUN_SMS_ACCESS_KEY_SECRET = TEST_ALIYUN_CONFIG.accessKeySecret
      process.env.ALIYUN_SMS_SIGN_NAME = TEST_ALIYUN_CONFIG.signName
      process.env.ALIYUN_SMS_TEMPLATE_CODE = TEST_ALIYUN_CONFIG.templateCode
      invalidateSmsGatewayConfigCache()

      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ Code: 'OK', Success: true, Model: { BizId: 'BIZ-DAY', RequestId: 'REQ-DAY' } }),
          { status: 200 },
        ),
      ) as typeof fetch

      // Base timestamp: 2026-12-03T02:00:00Z = 10:00 Asia/Shanghai
      let mockNow = Date.parse('2026-12-03T02:00:00Z')
      vi.spyOn(Date, 'now').mockImplementation(() => mockNow)

      const phone = '13900002222'
      for (let i = 0; i < 10; i += 1) {
        const res = await sendPersonalSmsCode({ phone, purpose: 'register' })
        expect(res.phoneMasked).toBe('139****2222')
        mockNow += 61_000 // move past 60s cooldown while staying on the same Shanghai day
      }

      // 11th send on the same calendar day must be blocked with SMS_DAILY_LIMIT_EXCEEDED
      await expect(sendPersonalSmsCode({ phone, purpose: 'register' })).rejects.toMatchObject({
        status: 409,
        details: { code: 'SMS_DAILY_LIMIT_EXCEEDED' },
      })
    })

    it('forbids sandbox fallback in production unless SMS_SANDBOX_PREVIEW=true', async () => {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
      clearSmsEnv()
      invalidateSmsGatewayConfigCache()

      await expect(
        sendPersonalSmsCode({ phone: '13900003333', purpose: 'register' }),
      ).rejects.toMatchObject({
        status: 500,
        details: { code: 'SMS_NOT_CONFIGURED' },
      })
    })
  })

  describe('4. :8080 /api/admin/sms/config & /api/admin/sms/probe routes', () => {
    const routeCtx = { params: Promise.resolve({}) }

    it('rejects non-super_admin callers with 403', async () => {
      state.authMode = 'forbidden'

      const getRes = await getAdminSmsConfig(new NextRequest('http://localhost:8080/api/admin/sms/config'), routeCtx)
      expect(getRes.status).toBe(403)

      const putRes = await putAdminSmsConfig(
        new NextRequest('http://localhost:8080/api/admin/sms/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', enabled: true }),
        }),
        routeCtx,
      )
      expect(putRes.status).toBe(403)

      const probeRes = await postAdminSmsProbe(
        new NextRequest('http://localhost:8080/api/admin/sms/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', testPhone: '13911112222' }),
        }),
        routeCtx,
      )
      expect(probeRes.status).toBe(403)
    })

    it('encrypts secrets at rest, returns masked secret on GET, and preserves secret on masked/empty PUT', async () => {
      // 1) Initial PUT with plaintext secret
      const put1 = await putAdminSmsConfig(
        new NextRequest('http://localhost:8080/api/admin/sms/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'aliyun_dypns',
            enabled: true,
            publicConfig: {
              accessKeyId: TEST_ALIYUN_CONFIG.accessKeyId,
              signName: '恒创联众',
              templateCode: '100001',
              endpoint: 'dypnsapi.aliyuncs.com',
            },
            secrets: {
              accessKeySecret: TEST_ALIYUN_CONFIG.accessKeySecret,
            },
          }),
        }),
        routeCtx,
      )
      expect(put1.status).toBe(200)

      // Stored DB credentialsEnc must NEVER contain plaintext secret
      const savedRow = state.smsRows.get('aliyun_dypns')
      expect(savedRow).toBeDefined()
      expect(savedRow!.credentialsEnc).not.toContain(TEST_ALIYUN_CONFIG.accessKeySecret)
      expect(savedRow!.credentialsEnc.split(':').length).toBe(3) // iv:authTag:ciphertext

      // 2) GET returns masked secret and presets, never plaintext
      const get1 = await getAdminSmsConfig(new NextRequest('http://localhost:8080/api/admin/sms/config'), routeCtx)
      expect(get1.status).toBe(200)
      const get1Text = await get1.text()
      expect(get1Text).not.toContain(TEST_ALIYUN_CONFIG.accessKeySecret)
      const get1Json = JSON.parse(get1Text) as {
        success: boolean
        gateways: Array<{
          provider: string
          enabled: boolean
          source: string
          publicConfig: Record<string, string | boolean | null>
          secretStatus: Record<string, { configured: boolean; masked: string }>
        }>
        presets: { signNames: string[]; templates: Array<{ code: string; label: string }> }
      }
      expect(get1Json.success).toBe(true)
      expect(get1Json.presets.signNames).toHaveLength(6)
      expect(get1Json.presets.templates).toHaveLength(5)
      const aliyunGw = get1Json.gateways.find((g) => g.provider === 'aliyun_dypns')
      expect(aliyunGw?.enabled).toBe(true)
      expect(aliyunGw?.source).toBe('database')
      expect(aliyunGw?.secretStatus.accessKeySecret).toEqual({
        configured: true,
        masked: '4GHF****YKE1',
      })

      // 3) PUT with masked secret preserves existing secret while updating signName
      const put2 = await putAdminSmsConfig(
        new NextRequest('http://localhost:8080/api/admin/sms/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'aliyun_dypns',
            enabled: true,
            publicConfig: {
              accessKeyId: TEST_ALIYUN_CONFIG.accessKeyId,
              signName: '恒锐创岳',
              templateCode: '100001',
              endpoint: 'dypnsapi.aliyuncs.com',
            },
            secrets: {
              accessKeySecret: '4GHF****YKE1',
            },
          }),
        }),
        routeCtx,
      )
      expect(put2.status).toBe(200)
      const runtimeAfterMasked = await getSmsGatewayRuntimeConfig('aliyun_dypns', { bypassCache: true })
      expect(runtimeAfterMasked.publicConfig.signName).toBe('恒锐创岳')
      expect(runtimeAfterMasked.secrets.accessKeySecret).toBe(TEST_ALIYUN_CONFIG.accessKeySecret)

      // 4) PUT with empty secret string also preserves existing secret
      const put3 = await putAdminSmsConfig(
        new NextRequest('http://localhost:8080/api/admin/sms/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'aliyun_dypns',
            enabled: true,
            publicConfig: {
              accessKeyId: TEST_ALIYUN_CONFIG.accessKeyId,
              signName: '恒创联众',
              templateCode: '100001',
              endpoint: 'dypnsapi.aliyuncs.com',
            },
            secrets: {
              accessKeySecret: '',
            },
          }),
        }),
        routeCtx,
      )
      expect(put3.status).toBe(200)
      const runtimeAfterEmpty = await getSmsGatewayRuntimeConfig('aliyun_dypns', { bypassCache: true })
      expect(runtimeAfterEmpty.secrets.accessKeySecret).toBe(TEST_ALIYUN_CONFIG.accessKeySecret)
    })

    it('probes real send path, persists probe status, enforces 60s cooldown, and rolls back cooldown on failure', async () => {
      // Seed config via PUT
      await putAdminSmsConfig(
        new NextRequest('http://localhost:8080/api/admin/sms/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'aliyun_dypns',
            enabled: true,
            publicConfig: {
              accessKeyId: TEST_ALIYUN_CONFIG.accessKeyId,
              signName: '恒创联众',
              templateCode: '100001',
              endpoint: 'dypnsapi.aliyuncs.com',
            },
            secrets: {
              accessKeySecret: TEST_ALIYUN_CONFIG.accessKeySecret,
            },
          }),
        }),
        routeCtx,
      )

      // (a) Probe success
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            Code: 'OK',
            Success: true,
            Model: { BizId: 'BIZ-PROBE-99', RequestId: 'REQ-PROBE-99' },
          }),
          { status: 200 },
        ),
      ) as typeof fetch

      const probeOk = await postAdminSmsProbe(
        new NextRequest('http://localhost:8080/api/admin/sms/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', testPhone: '13911112222' }),
        }),
        routeCtx,
      )
      expect(probeOk.status).toBe(200)
      const probeOkJson = (await probeOk.json()) as {
        success: boolean
        probe: { ok: boolean; bizId: string | null; requestId: string | null }
      }
      expect(probeOkJson.success).toBe(true)
      expect(probeOkJson.probe.ok).toBe(true)
      expect(probeOkJson.probe.bizId).toBe('BIZ-PROBE-99')
      expect(state.smsRows.get('aliyun_dypns')?.lastProbeStatus).toBe('ok')

      // (b) Immediate duplicate probe for same phone blocked by 60s cooldown
      const probeDup = await postAdminSmsProbe(
        new NextRequest('http://localhost:8080/api/admin/sms/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', testPhone: '13911112222' }),
        }),
        routeCtx,
      )
      expect(probeDup.status).toBe(409)

      // (c) Failed probe rolls back cooldown and records failed status
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ Code: 'Forbidden.RAM', Message: 'No RAM permission', Success: false }),
          { status: 403 },
        ),
      ) as typeof fetch

      const probeFail = await postAdminSmsProbe(
        new NextRequest('http://localhost:8080/api/admin/sms/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', testPhone: '13911113333' }),
        }),
        routeCtx,
      )
      expect(probeFail.status).toBe(200)
      const probeFailJson = (await probeFail.json()) as { probe: { ok: boolean; message: string } }
      expect(probeFailJson.probe.ok).toBe(false)
      expect(probeFailJson.probe.message).toContain('鉴权失败')
      expect(state.smsRows.get('aliyun_dypns')?.lastProbeStatus).toBe('failed')

      // Immediate retry on same phone succeeds once gateway recovers (proving cooldown rolled back)
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            Code: 'OK',
            Success: true,
            Model: { BizId: 'BIZ-PROBE-RETRY', RequestId: 'REQ-PROBE-RETRY' },
          }),
          { status: 200 },
        ),
      ) as typeof fetch

      const probeRetry = await postAdminSmsProbe(
        new NextRequest('http://localhost:8080/api/admin/sms/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'aliyun_dypns', testPhone: '13911113333' }),
        }),
        routeCtx,
      )
      expect(probeRetry.status).toBe(200)
      const probeRetryJson = (await probeRetry.json()) as { probe: { ok: boolean; bizId: string | null } }
      expect(probeRetryJson.probe.ok).toBe(true)
      expect(probeRetryJson.probe.bizId).toBe('BIZ-PROBE-RETRY')
    })
  })
})
