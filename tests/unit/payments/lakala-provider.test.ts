import { createSign, createVerify, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayRuntimeConfig } from '@/lib/payments/providers/types'

const prismaMock = vi.hoisted(() => ({
  paymentGatewayConfig: {
    findUnique: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/redis', () => ({
  redis: { publish: vi.fn(async () => 0) },
  createSubscriber: vi.fn(),
}))

import {
  buildLakalaSignedRequest,
  formatLakalaShanghaiTime,
  LAKALA_PROD_BASE_URL,
  LAKALA_SANDBOX_BASE_URL,
  lakalaAdapter,
  normalizeLakalaPrivateKeyPem,
  parseLakalaNotifyHeaders,
  resolveLakalaBaseUrl,
  resolveLakalaVerifyKey,
  verifyLakalaNotificationSignature,
} from '@/lib/payments/providers/lakala'
import { getPaymentProvider, normalizePaymentProvider } from '@/lib/payments/providers'
import {
  getGatewayRuntimeConfig,
  invalidateGatewayConfigCache,
  listGatewayPublicStatuses,
} from '@/lib/payments/config-store'

// Minimal DER ASN.1 helpers to synthesize a real self-signed X.509 v1 certificate
// in pure Node.js crypto (no external openssl binary required) for `.cer` testing.
function derLen(len: number): Buffer {
  if (len < 128) return Buffer.from([len])
  const bytes: number[] = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content])
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items))
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items))
}

function derBitString(content: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), content]))
}

function createSelfSignedCertPem(publicKey: KeyObject, privateKey: KeyObject): string {
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer
  // sha256WithRSAEncryption OID 1.2.840.113549.1.1.11 + NULL
  const sha256WithRsaAlg = derSeq(
    Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    Buffer.from([0x05, 0x00]),
  )
  // CN=LakalaTestCert (OID 2.5.4.3)
  const name = derSeq(
    derSet(
      derSeq(
        Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
        derTag(0x0c, Buffer.from('LakalaTestCert', 'utf8')),
      ),
    ),
  )
  const validity = derSeq(
    derTag(0x17, Buffer.from('250101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('350101000000Z', 'ascii')),
  )
  const serialNumber = Buffer.from([0x02, 0x01, 0x01])
  const tbsCert = derSeq(serialNumber, sha256WithRsaAlg, name, validity, name, spkiDer)

  const signer = createSign('RSA-SHA256')
  signer.update(tbsCert)
  const signature = signer.sign(privateKey)

  const certDer = derSeq(tbsCert, sha256WithRsaAlg, derBitString(signature))
  const b64 = certDer.toString('base64').match(/.{1,64}/g)?.join('\n') || ''
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`
}

const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const merchantPrivatePem = merchantKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const merchantPublicPem = merchantKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

const platformKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const platformPublicPem = platformKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const platformCertPem = createSelfSignedCertPem(platformKeys.publicKey, platformKeys.privateKey)

const rogueKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })

function makeLakalaConfig(overrides?: {
  sandbox?: boolean
  publicConfig?: Record<string, string | boolean | null>
  secrets?: Record<string, string>
}): GatewayRuntimeConfig {
  return {
    provider: 'lakala',
    enabled: true,
    sandbox: overrides?.sandbox ?? false,
    source: 'database',
    publicConfig: {
      appId: 'OP00001234',
      serialNo: '00dfba8194c41b84',
      merchantNo: '822290070111135',
      termNo: '29034705',
      productMode: 'cashier',
      accountType: 'WECHAT',
      ...(overrides?.publicConfig || {}),
    },
    secrets: {
      privateKey: merchantPrivatePem,
      platformCert: platformCertPem,
      ...(overrides?.secrets || {}),
    },
  }
}

function signPlatformMessage(message: string, key = platformKeys.privateKey): string {
  const signer = createSign('RSA-SHA256')
  signer.update(message, 'utf8')
  return signer.sign(key, 'base64')
}

describe('Lakala Open Platform V3 provider', () => {
  const originalFetch = globalThis.fetch
  const envSnapshot: Record<string, string | undefined> = {}
  const lakalaEnvKeys = [
    'LAKALA_APP_ID',
    'LAKALA_SERIAL_NO',
    'LAKALA_MERCHANT_NO',
    'LAKALA_TERM_NO',
    'LAKALA_PRODUCT_MODE',
    'LAKALA_ACCOUNT_TYPE',
    'LAKALA_SANDBOX',
    'LAKALA_GATEWAY_URL',
    'LAKALA_PRIVATE_KEY',
    'LAKALA_PLATFORM_CERT',
    'LAKALA_SM4_KEY',
    'PAYMENT_SANDBOX',
  ]

  beforeEach(() => {
    for (const k of lakalaEnvKeys) {
      envSnapshot[k] = process.env[k]
      delete process.env[k]
    }
    invalidateGatewayConfigCache()
    prismaMock.paymentGatewayConfig.findUnique.mockResolvedValue(null)
    prismaMock.paymentGatewayConfig.findMany.mockResolvedValue([])
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    for (const k of lakalaEnvKeys) {
      if (envSnapshot[k] === undefined) delete process.env[k]
      else process.env[k] = envSnapshot[k]
    }
    invalidateGatewayConfigCache()
    vi.restoreAllMocks()
  })

  describe('signing, certificates, and helper utilities', () => {
    it('formats UTC timestamps to Asia/Shanghai YYYYMMDDHHmmss', () => {
      const utcDate = new Date('2026-12-03T07:05:09.000Z')
      expect(formatLakalaShanghaiTime(utcDate)).toBe('20261203150509')
    })

    it('builds canonical 5-line LKLAPI-SHA256withRSA Authorization header verifiable with merchant public key', () => {
      const now = new Date('2026-12-03T08:00:00.000Z')
      const body = '{"req_time":"20261203160000","version":"3.0","req_data":{"out_order_no":"ORD1"}}'
      const signed = buildLakalaSignedRequest({
        appId: 'OP00001234',
        serialNo: '00dfba8194c41b84',
        body,
        privateKey: merchantPrivatePem,
        now,
        nonceStr: 'abc123def456',
      })

      const expectedTs = String(Math.floor(now.getTime() / 1000))
      expect(signed.timestamp).toBe(expectedTs)
      expect(signed.nonceStr).toBe('abc123def456')
      expect(signed.signContent).toBe(
        `OP00001234\n00dfba8194c41b84\n${expectedTs}\nabc123def456\n${body}\n`,
      )
      expect(signed.authorization).toBe(
        `LKLAPI-SHA256withRSA appid="OP00001234",serial_no="00dfba8194c41b84",timestamp="${expectedTs}",nonce_str="abc123def456",signature="${signed.signature}"`,
      )

      const verifier = createVerify('RSA-SHA256')
      verifier.update(signed.signContent, 'utf8')
      expect(verifier.verify(merchantPublicPem, signed.signature, 'base64')).toBe(true)
    })

    it('normalizes raw base64 private keys and escaped newlines', () => {
      const rawBase64 = merchantPrivatePem
        .replace(/-----BEGIN PRIVATE KEY-----/g, '')
        .replace(/-----END PRIVATE KEY-----/g, '')
        .replace(/\s+/g, '')
      const normalized = normalizeLakalaPrivateKeyPem(rawBase64)
      expect(normalized.startsWith('-----BEGIN PRIVATE KEY-----\n')).toBe(true)
      expect(normalized.endsWith('\n-----END PRIVATE KEY-----')).toBe(true)

      const signed = buildLakalaSignedRequest({
        appId: 'OP1',
        serialNo: 'SN1',
        body: '{}',
        privateKey: rawBase64,
        nonceStr: 'n1',
      })
      expect(signed.signature.length).toBeGreaterThan(20)
    })

    it('resolves verify keys from X.509 .cer PEM, raw base64 cert, and PUBLIC KEY PEM', () => {
      const msg = 'verify-key-check'
      const sig = signPlatformMessage(msg)

      const rawCertB64 = platformCertPem
        .replace(/-----BEGIN CERTIFICATE-----/g, '')
        .replace(/-----END CERTIFICATE-----/g, '')
        .replace(/\s+/g, '')

      for (const material of [platformCertPem, rawCertB64, platformPublicPem]) {
        const key = resolveLakalaVerifyKey(material)
        const v = createVerify('RSA-SHA256')
        v.update(msg, 'utf8')
        expect(v.verify(key, sig, 'base64')).toBe(true)
      }
    })

    it('resolves prod, sandbox, and custom gateway base URLs', () => {
      expect(resolveLakalaBaseUrl(makeLakalaConfig({ sandbox: false }))).toBe(LAKALA_PROD_BASE_URL)
      expect(resolveLakalaBaseUrl(makeLakalaConfig({ sandbox: true }))).toBe(LAKALA_SANDBOX_BASE_URL)
      expect(
        resolveLakalaBaseUrl(makeLakalaConfig({ publicConfig: { gatewayUrl: 'https://custom.lakala.test///' } })),
      ).toBe('https://custom.lakala.test')
    })
  })

  describe('createCharge', () => {
    it('creates a CCSS Cashier order (聚合收银台) and returns counter_url + pay_order_no', async () => {
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe('https://s2.lakala.com/api/v3/ccss/counter/order/special_create')
        const auth = (init?.headers as Record<string, string>)?.Authorization || ''
        expect(auth.startsWith('LKLAPI-SHA256withRSA appid="OP00001234",serial_no="00dfba8194c41b84"')).toBe(true)

        const rawBody = String(init?.body || '')
        const parsed = JSON.parse(rawBody)
        expect(parsed.version).toBe('3.0')
        expect(parsed.req_time).toMatch(/^\d{14}$/)
        expect(parsed.req_data).toMatchObject({
          out_order_no: 'LM202612030001',
          merchant_no: '822290070111135',
          term_no: '29034705',
          total_amount: 98000,
          notify_url: 'https://lanmiaoai.com/api/payments/webhooks/lakala',
          callback_url: 'https://lanmiaoai.com/zh/workspace/billing',
          order_info: '蓝苗 AI 会员授权',
          support_refund: 1,
          support_cancel: 1,
        })

        // Verify outgoing request signature using merchant public key
        const h = parseLakalaNotifyHeaders(new Headers({ authorization: auth }))
        const verifier = createVerify('RSA-SHA256')
        verifier.update(`${h.appId}\n${h.serialNo}\n${h.timestamp}\n${h.nonceStr}\n${rawBody}\n`, 'utf8')
        expect(verifier.verify(merchantPublicPem, h.signature, 'base64')).toBe(true)

        return new Response(
          JSON.stringify({
            code: '000000',
            msg: '成功',
            resp_data: {
              pay_order_no: 'LKL_PAY_202612030001',
              counter_url: 'https://cashier.lakala.com/pay/xyz123',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch

      const result = await lakalaAdapter.createCharge(makeLakalaConfig(), {
        orderNo: 'LM202612030001',
        amountFen: 98000,
        subject: '蓝苗 AI 会员授权',
        channel: 'native',
        notifyUrl: 'https://lanmiaoai.com/api/payments/webhooks/lakala',
        returnUrl: 'https://lanmiaoai.com/zh/workspace/billing',
        clientIp: '203.0.113.10',
        expiresAt: new Date('2026-12-03T09:00:00.000Z'),
      })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result.checkoutUrl).toBe('https://cashier.lakala.com/pay/xyz123')
      expect(result.qrCodeUrl).toBe('https://cashier.lakala.com/pay/xyz123')
      expect(result.providerTradeNo).toBe('LKL_PAY_202612030001')
    })

    it('creates a Labs Preorder charge (聚合主扫) and returns acc_resp_fields.code + trade_no', async () => {
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe('https://test.wsmsd.cn/sit/api/v3/labs/trans/preorder')
        const parsed = JSON.parse(String(init?.body || ''))
        expect(parsed.req_data).toMatchObject({
          merchant_no: '822290070111135',
          term_no: '29034705',
          out_trade_no: 'LM202612030002',
          account_type: 'ALIPAY',
          trans_type: '41',
          total_amount: '19900',
          location_info: { request_ip: '198.51.100.5' },
          notify_url: 'https://lanmiaoai.com/api/payments/webhooks/lakala',
        })
        return new Response(
          JSON.stringify({
            code: 'BBS00000',
            msg: '交易成功',
            resp_data: {
              trade_no: '202612036621000001',
              acc_resp_fields: {
                code: 'weixin://wxpay/bizpayurl?pr=lakala001',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch

      const result = await lakalaAdapter.createCharge(
        makeLakalaConfig({
          sandbox: true,
          publicConfig: { productMode: 'preorder', accountType: 'ALIPAY' },
        }),
        {
          orderNo: 'LM202612030002',
          amountFen: 19900,
          subject: '算力积分充值包',
          channel: 'native',
          notifyUrl: 'https://lanmiaoai.com/api/payments/webhooks/lakala',
          clientIp: '198.51.100.5, 10.0.0.1',
          expiresAt: new Date('2026-12-03T09:00:00.000Z'),
        },
      )

      expect(result.qrCodeUrl).toBe('weixin://wxpay/bizpayurl?pr=lakala001')
      expect(result.checkoutUrl).toBeNull()
      expect(result.providerTradeNo).toBe('202612036621000001')
    })

    it('rejects preorder mode when term_no is missing', async () => {
      await expect(
        lakalaAdapter.createCharge(
          makeLakalaConfig({ publicConfig: { productMode: 'preorder', termNo: '' } }),
          {
            orderNo: 'LM_ERR_1',
            amountFen: 100,
            subject: 'test',
            channel: 'native',
            notifyUrl: 'https://lanmiaoai.com/api/payments/webhooks/lakala',
            expiresAt: new Date(Date.now() + 60_000),
          },
        ),
      ).rejects.toThrow(/终端号/)
    })
  })

  describe('queryOrder', () => {
    it('queries CCSS Cashier order and maps statuses 2/6/4/0 accurately', async () => {
      const responses = [
        {
          code: '000000',
          resp_data: {
            pay_order_no: 'LKL_P1',
            order_status: '2',
            total_amount: 98000,
            order_trade_info: [
              {
                trade_status: 'S',
                trade_no: 'T_PAID_01',
                payer_amount: 98000,
                user_id2: 'openid_wx_123',
                trade_time: '20261203153000',
              },
            ],
          },
        },
        { code: '000000', resp_data: { order_status: '6', total_amount: 98000 } },
        { code: '000000', resp_data: { order_status: '4', total_amount: 98000 } },
        { code: '000000', resp_data: { order_status: '0', total_amount: 98000 } },
      ]
      let idx = 0
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe('https://s2.lakala.com/api/v3/ccss/counter/order/query')
        return new Response(JSON.stringify(responses[idx++]), { status: 200 })
      }) as unknown as typeof fetch

      const cfg = makeLakalaConfig()
      const paid = await lakalaAdapter.queryOrder(cfg, 'ORD_C1', 'LKL_P1')
      expect(paid.status).toBe('paid')
      expect(paid.providerTradeNo).toBe('T_PAID_01')
      expect(paid.paidAmountFen).toBe(98000)
      expect(paid.payerChannelHash).toMatch(/^[a-f0-9]{64}$/)
      expect(paid.paidAt?.toISOString()).toBe('2026-12-03T07:30:00.000Z')

      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_C2')).status).toBe('refunded')
      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_C3')).status).toBe('closed')
      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_C4')).status).toBe('pending')
    })

    it('queries Labs Preorder trade and maps SUCCESS/REFUND/FAIL/INIT', async () => {
      const states = [
        { trade_state: 'SUCCESS', trade_no: 'LAB_T1', payer_amount: '19900', user_id2: 'u_ali_1', trade_time: '20261203160000' },
        { trade_state: 'REFUND', trade_no: 'LAB_T2', total_amount: '19900' },
        { trade_state: 'FAIL', trade_no: 'LAB_T3' },
        { trade_state: 'INIT', trade_no: 'LAB_T4' },
      ]
      let idx = 0
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe('https://s2.lakala.com/api/v3/labs/query/tradequery')
        return new Response(JSON.stringify({ code: 'BBS00000', resp_data: states[idx++] }), { status: 200 })
      }) as unknown as typeof fetch

      const cfg = makeLakalaConfig({ publicConfig: { productMode: 'preorder' } })
      const paid = await lakalaAdapter.queryOrder(cfg, 'ORD_L1')
      expect(paid.status).toBe('paid')
      expect(paid.providerTradeNo).toBe('LAB_T1')
      expect(paid.paidAmountFen).toBe(19900)
      expect(paid.payerChannelHash).toMatch(/^[a-f0-9]{64}$/)

      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_L2')).status).toBe('refunded')
      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_L3')).status).toBe('closed')
      expect((await lakalaAdapter.queryOrder(cfg, 'ORD_L4')).status).toBe('pending')
    })
  })

  describe('refundOrder', () => {
    it('submits /api/v3/rfd/refund_front/refund (cashier) & /api/v3/labs/relation/refund (preorder) and maps succeeded/pending/failed', async () => {
      const responses = [
        { code: '000000', msg: '成功', resp_data: { trade_no: 'RF_LKL_1', trade_state: 'SUCCESS' } },
        { code: 'BBS00000', msg: '处理中', resp_data: { trade_no: 'RF_LKL_2', trade_state: 'DEAL' } },
        { code: 'BBS99999', msg: '余额不足', resp_data: {} },
      ]
      const calledUrls: string[] = []
      let idx = 0
      globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calledUrls.push(String(url))
        const parsed = JSON.parse(String(init?.body || ''))
        expect(parsed.req_data.origin_out_trade_no).toBe('ORD_ORIG')
        expect(parsed.req_data.refund_amount).toBe('98000')
        return new Response(JSON.stringify(responses[idx++]), { status: 200 })
      }) as unknown as typeof fetch

      const cashierCfg = makeLakalaConfig()
      const preorderCfg = makeLakalaConfig({ publicConfig: { productMode: 'preorder' } })
      const okRes = await lakalaAdapter.refundOrder(cashierCfg, {
        orderNo: 'ORD_ORIG',
        providerTradeNo: 'T_ORIG',
        refundNo: 'RF_01',
        refundAmountFen: 98000,
        totalAmountFen: 98000,
        reason: '用户申请退款',
      })
      expect(okRes.status).toBe('succeeded')
      expect(okRes.providerRefundNo).toBe('RF_LKL_1')
      expect(calledUrls[0]).toBe('https://s2.lakala.com/api/v3/rfd/refund_front/refund')

      const pendingRes = await lakalaAdapter.refundOrder(preorderCfg, {
        orderNo: 'ORD_ORIG',
        refundNo: 'RF_02',
        refundAmountFen: 98000,
        totalAmountFen: 98000,
      })
      expect(pendingRes.status).toBe('pending')
      expect(calledUrls[1]).toBe('https://s2.lakala.com/api/v3/labs/relation/refund')

      const failedRes = await lakalaAdapter.refundOrder(cashierCfg, {
        orderNo: 'ORD_ORIG',
        refundNo: 'RF_03',
        refundAmountFen: 98000,
        totalAmountFen: 98000,
      })
      expect(failedRes.status).toBe('failed')
    })
  })

  describe('verifyWebhook', () => {
    it('verifies 5-line Lklapi-* signature with X.509 .cer for CCSS Cashier paid/refund/closed notifications', async () => {
      const cfg = makeLakalaConfig()
      const bodyObj = {
        out_order_no: 'LM_CASHIER_01',
        pay_order_no: 'LKL_PO_01',
        order_status: '2',
        total_amount: 98000,
        order_trade_info: {
          trade_no: 'LKL_TR_01',
          payer_amount: 98000,
          user_id2: 'wx_payer_99',
          trade_time: '20261203151020',
        },
      }
      const rawBody = JSON.stringify(bodyObj)
      const ts = '1796281820'
      const nonce = 'nonce5line01'
      const serial = 'platform_cert_serial'
      const sig = signPlatformMessage(`OP00001234\n${serial}\n${ts}\n${nonce}\n${rawBody}\n`)

      const headers = new Headers({
        'Lklapi-Appid': 'OP00001234',
        'Lklapi-Serial': serial,
        'Lklapi-Timestamp': ts,
        'Lklapi-Nonce': nonce,
        'Lklapi-Signature': sig,
      })

      const res = await lakalaAdapter.verifyWebhook(cfg, rawBody, headers)
      expect(res.verified).toBe(true)
      expect(res.event?.eventType).toBe('payment.succeeded')
      expect(res.event?.orderNo).toBe('LM_CASHIER_01')
      expect(res.event?.providerTradeNo).toBe('LKL_TR_01')
      expect(res.event?.amountFen).toBe(98000)
      expect(res.event?.payerChannelHash).toMatch(/^[a-f0-9]{64}$/)
    })

    it('verifies 3-line Authorization notify header for Labs Preorder paid and refund notifications', async () => {
      const cfg = makeLakalaConfig()

      // 1) Preorder payment succeeded
      const payBody = JSON.stringify({
        out_trade_no: 'LM_PRE_01',
        trade_no: 'LAB_TR_01',
        trade_state: 'SUCCESS',
        payer_amount: '19900',
        user_id2: 'ali_buyer_7',
        trade_time: '20261203151500',
      })
      const ts = '1796282100'
      const nonce = 'nonce3line01'
      const paySig = signPlatformMessage(`${ts}\n${nonce}\n${payBody}\n`)
      const payHeaders = new Headers({
        Authorization: `LKLAPI-SHA256withRSA timestamp="${ts}",nonce_str="${nonce}",signature="${paySig}"`,
      })

      const payRes = await lakalaAdapter.verifyWebhook(cfg, payBody, payHeaders)
      expect(payRes.verified).toBe(true)
      expect(payRes.event?.eventType).toBe('payment.succeeded')
      expect(payRes.event?.orderNo).toBe('LM_PRE_01')
      expect(payRes.event?.providerTradeNo).toBe('LAB_TR_01')
      expect(payRes.event?.amountFen).toBe(19900)

      // 2) Labs refund notify
      const refundBody = JSON.stringify({
        out_trade_no: 'RF_PRE_01',
        origin_out_trade_no: 'LM_PRE_01',
        origin_trade_no: 'LAB_TR_01',
        trade_no: 'LAB_RF_01',
        trade_state: 'SUCCESS',
        refund_amount: '19900',
      })
      const rfSig = signPlatformMessage(`${ts}\n${nonce}\n${refundBody}\n`)
      const rfHeaders = new Headers({
        Authorization: `LKLAPI-SHA256withRSA timestamp="${ts}",nonce_str="${nonce}",signature="${rfSig}"`,
      })

      const rfRes = await lakalaAdapter.verifyWebhook(cfg, refundBody, rfHeaders)
      expect(rfRes.verified).toBe(true)
      expect(rfRes.event?.eventType).toBe('refund.succeeded')
      expect(rfRes.event?.orderNo).toBe('LM_PRE_01')
      expect(rfRes.event?.providerTradeNo).toBe('LAB_TR_01')
      expect(rfRes.event?.providerRefundNo).toBe('LAB_RF_01')
      expect(rfRes.event?.amountFen).toBe(19900)
    })

    it('strictly rejects tampered body, wrong signing key, missing headers, or missing platformCert', async () => {
      const cfg = makeLakalaConfig()
      const rawBody = JSON.stringify({ out_order_no: 'ORD_TAMP', order_status: '2', total_amount: 100 })
      const ts = '1796282200'
      const nonce = 'nonceTamp'
      const validSig = signPlatformMessage(`${ts}\n${nonce}\n${rawBody}\n`)
      const validHeaders = new Headers({
        Authorization: `LKLAPI-SHA256withRSA timestamp="${ts}",nonce_str="${nonce}",signature="${validSig}"`,
      })

      // Tampered amount in body
      const tampered = await lakalaAdapter.verifyWebhook(
        cfg,
        rawBody.replace('100', '999999'),
        validHeaders,
      )
      expect(tampered.verified).toBe(false)

      // Signed by rogue key
      const rogueSig = signPlatformMessage(`${ts}\n${nonce}\n${rawBody}\n`, rogueKeys.privateKey)
      const rogueHeaders = new Headers({
        Authorization: `LKLAPI-SHA256withRSA timestamp="${ts}",nonce_str="${nonce}",signature="${rogueSig}"`,
      })
      const rogueRes = await lakalaAdapter.verifyWebhook(cfg, rawBody, rogueHeaders)
      expect(rogueRes.verified).toBe(false)

      // Missing headers
      const missingHeaderRes = verifyLakalaNotificationSignature({
        rawBody,
        headers: new Headers(),
        platformCert: platformCertPem,
      })
      expect(missingHeaderRes.verified).toBe(false)

      // Missing platformCert in config
      const noCertCfg = makeLakalaConfig({ secrets: { privateKey: merchantPrivatePem, platformCert: '' } })
      const noCertRes = await lakalaAdapter.verifyWebhook(noCertCfg, rawBody, validHeaders)
      expect(noCertRes.verified).toBe(false)
      expect(noCertRes.reason).toContain('lkl-apigw-v2.cer')
    })
  })

  describe('probe', () => {
    it('succeeds when Lakala gateway accepts the signed query (even with order-not-found code)', async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ code: '100001', msg: '订单不存在' }), { status: 200 }),
      ) as unknown as typeof fetch

      const result = await lakalaAdapter.probe(makeLakalaConfig())
      expect(result.ok).toBe(true)
      expect(result.message).toContain('RSA 签名验证通过')
    })

    it('fails when Lakala gateway returns 401 or signature error, or when PEM/cert is malformed', async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ code: 'AUTH_ERR', msg: '签名验证失败' }), { status: 401 }),
      ) as unknown as typeof fetch

      const authErr = await lakalaAdapter.probe(makeLakalaConfig())
      expect(authErr.ok).toBe(false)
      expect(authErr.message).toContain('鉴权或签名失败')

      const badKey = await lakalaAdapter.probe(
        makeLakalaConfig({ secrets: { privateKey: 'NOT_A_VALID_KEY', platformCert: platformCertPem } }),
      )
      expect(badKey.ok).toBe(false)
      expect(badKey.message).toContain('私钥 PEM 格式错误')

      const badCert = await lakalaAdapter.probe(
        makeLakalaConfig({ secrets: { privateKey: merchantPrivatePem, platformCert: 'NOT_A_CERT' } }),
      )
      expect(badCert.ok).toBe(false)
      expect(badCert.message).toContain('验签证书')
    })
  })

  describe('provider registry and config-store integration', () => {
    it('registers lakala in provider registry and lists lakala first with env fallback & masked secrets', async () => {
      expect(normalizePaymentProvider('lakala')).toBe('lakala')
      expect(getPaymentProvider('lakala')).toBe(lakalaAdapter)

      process.env.LAKALA_APP_ID = 'OP_ENV_001'
      process.env.LAKALA_SERIAL_NO = 'SN_ENV_001'
      process.env.LAKALA_MERCHANT_NO = '822290070111999'
      process.env.LAKALA_TERM_NO = '29039999'
      process.env.LAKALA_PRODUCT_MODE = 'cashier'
      process.env.LAKALA_PRIVATE_KEY = merchantPrivatePem
      process.env.LAKALA_PLATFORM_CERT = platformCertPem
      process.env.LAKALA_SM4_KEY = '0123456789abcdef0123456789abcdef'

      const runtime = await getGatewayRuntimeConfig('lakala', { bypassCache: true })
      expect(runtime.enabled).toBe(true)
      expect(runtime.source).toBe('env')
      expect(runtime.publicConfig.appId).toBe('OP_ENV_001')
      expect(runtime.publicConfig.merchantNo).toBe('822290070111999')
      expect(runtime.secrets.sm4Key).toBe('0123456789abcdef0123456789abcdef')

      const statuses = await listGatewayPublicStatuses()
      expect(statuses[0]?.provider).toBe('lakala')
      expect(statuses[0]?.secretStatus.privateKey.configured).toBe(true)
      expect(statuses[0]?.secretStatus.platformCert.configured).toBe(true)
      expect(statuses[0]?.secretStatus.sm4Key.configured).toBe(true)
      expect(statuses[0]?.secretStatus.sm4Key.masked).toContain('****')
    })
  })
})
