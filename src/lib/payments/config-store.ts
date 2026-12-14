import { prisma } from '@/lib/prisma'
import { decryptApiKey, encryptApiKey } from '@/lib/crypto-utils'
import { createSubscriber, redis } from '@/lib/redis'
import type { GatewayRuntimeConfig, PaymentProviderId } from './providers/types'

const CONFIG_CHANNEL = 'nori:payment-config:updated'
const CACHE_TTL_MS = 30_000

interface CachedEntry {
  config: GatewayRuntimeConfig
  expiresAt: number
}

const configCache = new Map<PaymentProviderId, CachedEntry>()
let subscriberInitialized = false

function ensureSubscriber() {
  if (subscriberInitialized) return
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return
  subscriberInitialized = true
  try {
    const sub = createSubscriber()
    sub.on('message', (channel, message) => {
      if (channel !== CONFIG_CHANNEL) return
      const provider = message.trim() as PaymentProviderId
      if (provider === 'lakala' || provider === 'alipay' || provider === 'wechat' || provider === 'mock') {
        configCache.delete(provider)
      } else {
        configCache.clear()
      }
    })
    void sub.subscribe(CONFIG_CHANNEL).catch(() => {})
  } catch {
    // Subscriber failure degrades gracefully to 30s TTL cache.
  }
}

export function invalidateGatewayConfigCache(provider?: PaymentProviderId) {
  if (provider) {
    configCache.delete(provider)
  } else {
    configCache.clear()
  }
}

function maskSecret(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '****'
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
}

function isMaskedOrEmpty(value: unknown): boolean {
  if (typeof value !== 'string') return true
  const trimmed = value.trim()
  if (!trimmed) return true
  return trimmed.includes('****')
}

function readEnvFallbackConfig(provider: PaymentProviderId): {
  enabled: boolean
  sandbox: boolean
  publicConfig: Record<string, string | boolean | null>
  secrets: Record<string, string>
} {
  if (provider === 'lakala') {
    const appId = (process.env.LAKALA_APP_ID || '').trim()
    const serialNo = (process.env.LAKALA_SERIAL_NO || '').trim()
    const merchantNo = (process.env.LAKALA_MERCHANT_NO || '').trim()
    const termNo = (process.env.LAKALA_TERM_NO || '').trim()
    const productMode = process.env.LAKALA_PRODUCT_MODE === 'preorder' ? 'preorder' : 'cashier'
    const accountType = (process.env.LAKALA_ACCOUNT_TYPE || 'WECHAT').trim().toUpperCase()
    const sandbox = process.env.LAKALA_SANDBOX === 'true' || process.env.PAYMENT_SANDBOX === 'true'
    const gatewayUrl =
      (process.env.LAKALA_GATEWAY_URL || '').trim()
      || (sandbox ? 'https://test.wsmsd.cn/sit' : 'https://s2.lakala.com')
    const privateKey = (process.env.LAKALA_PRIVATE_KEY || '').trim()
    const platformCert = (process.env.LAKALA_PLATFORM_CERT || '').trim()
    const sm4Key = (process.env.LAKALA_SM4_KEY || '').trim()
    return {
      enabled: Boolean(appId && serialNo && merchantNo && privateKey),
      sandbox,
      publicConfig: {
        appId: appId || null,
        serialNo: serialNo || null,
        merchantNo: merchantNo || null,
        termNo: termNo || null,
        productMode,
        accountType,
        gatewayUrl,
      },
      secrets: {
        ...(privateKey ? { privateKey } : {}),
        ...(platformCert ? { platformCert } : {}),
        ...(sm4Key ? { sm4Key } : {}),
      },
    }
  }

  if (provider === 'alipay') {
    const appId = (process.env.ALIPAY_APP_ID || '').trim()
    const privateKey = (process.env.ALIPAY_PRIVATE_KEY || '').trim()
    const alipayPublicKey = (process.env.ALIPAY_PUBLIC_KEY || '').trim()
    const gatewayUrl =
      (process.env.ALIPAY_GATEWAY_URL || '').trim()
      || (process.env.PAYMENT_SANDBOX === 'true'
        ? 'https://openapi-sandbox.dl.alipaydev.com/gateway.do'
        : 'https://openapi.alipay.com/gateway.do')
    return {
      enabled: Boolean(appId && privateKey && alipayPublicKey),
      sandbox: process.env.PAYMENT_SANDBOX === 'true' || gatewayUrl.includes('alipaydev.com'),
      publicConfig: {
        appId: appId || null,
        gatewayUrl,
        signType: 'RSA2',
      },
      secrets: {
        ...(privateKey ? { privateKey } : {}),
        ...(alipayPublicKey ? { alipayPublicKey } : {}),
      },
    }
  }

  if (provider === 'wechat') {
    const appId = (process.env.WECHAT_PAY_APP_ID || '').trim()
    const mchId = (process.env.WECHAT_PAY_MCH_ID || '').trim()
    const serialNo = (process.env.WECHAT_PAY_SERIAL_NO || '').trim()
    const privateKey = (process.env.WECHAT_PAY_PRIVATE_KEY || '').trim()
    const apiV3Key = (process.env.WECHAT_PAY_API_V3_KEY || '').trim()
    const platformPublicKey = (process.env.WECHAT_PAY_PLATFORM_PUBLIC_KEY || '').trim()
    const platformSerial = (process.env.WECHAT_PAY_PLATFORM_SERIAL || '').trim()
    return {
      enabled: Boolean(appId && mchId && serialNo && privateKey && apiV3Key),
      sandbox: process.env.PAYMENT_SANDBOX === 'true',
      publicConfig: {
        appId: appId || null,
        mchId: mchId || null,
        serialNo: serialNo || null,
        platformSerial: platformSerial || null,
      },
      secrets: {
        ...(privateKey ? { privateKey } : {}),
        ...(apiV3Key ? { apiV3Key } : {}),
        ...(platformPublicKey ? { platformPublicKey } : {}),
      },
    }
  }

  const prodMockAllowed = process.env.PAYMENT_SANDBOX === 'true'
  const mockEnabled = process.env.NODE_ENV !== 'production' || prodMockAllowed
  // BILL-006: Never fall back to hardcoded public string or NEXTAUTH_SECRET in production
  const webhookSecret = (
    process.env.MOCK_PAYMENT_SECRET
    || (process.env.NODE_ENV !== 'production' ? 'nori-mock-payment-secret' : '')
  ).trim()
  return {
    enabled: mockEnabled,
    sandbox: true,
    publicConfig: {
      label: '沙箱模拟支付（仅测试/联调）',
      allowInProduction: prodMockAllowed,
    },
    secrets: {
      ...(webhookSecret ? { webhookSecret } : {}),
    },
  }
}

function decryptSecretsJson(credentialsEnc: string | null | undefined): Record<string, string> {
  if (!credentialsEnc || !credentialsEnc.trim()) return {}
  try {
    const raw = decryptApiKey(credentialsEnc)
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out[k] = v.trim()
      }
    }
    return out
  } catch {
    return {}
  }
}

export async function getGatewayRuntimeConfig(
  provider: PaymentProviderId,
  options?: { bypassCache?: boolean },
): Promise<GatewayRuntimeConfig> {
  ensureSubscriber()
  const now = Date.now()
  if (!options?.bypassCache) {
    const cached = configCache.get(provider)
    if (cached && cached.expiresAt > now) {
      return cached.config
    }
  }

  const envFallback = readEnvFallbackConfig(provider)
  let dbRow: {
    enabled: boolean
    credentialsEnc: string
    publicConfigJson: unknown
  } | null = null

  if (typeof prisma.paymentGatewayConfig?.findUnique === 'function') {
    dbRow = await prisma.paymentGatewayConfig.findUnique({
      where: { provider },
      select: {
        enabled: true,
        credentialsEnc: true,
        publicConfigJson: true,
      },
    })
  }

  const dbPublic =
    dbRow?.publicConfigJson && typeof dbRow.publicConfigJson === 'object' && !Array.isArray(dbRow.publicConfigJson)
      ? (dbRow.publicConfigJson as Record<string, string | boolean | null>)
      : {}
  const dbSecrets = decryptSecretsJson(dbRow?.credentialsEnc)

  let enabled = dbRow ? dbRow.enabled : envFallback.enabled
  if (provider === 'mock' && process.env.NODE_ENV === 'production') {
    // BILL-006: Only PAYMENT_SANDBOX=true env var may allow mock in production (ignore DB allowInProduction)
    if (process.env.PAYMENT_SANDBOX !== 'true') enabled = false
  }

  const sandbox =
    typeof dbPublic.sandbox === 'boolean'
      ? dbPublic.sandbox
      : envFallback.sandbox

  const runtime: GatewayRuntimeConfig = {
    provider,
    enabled,
    sandbox,
    publicConfig: {
      ...envFallback.publicConfig,
      ...dbPublic,
    },
    secrets: {
      ...envFallback.secrets,
      ...dbSecrets,
    },
    source: dbRow ? 'database' : (Object.keys(envFallback.secrets).length > 0 ? 'env' : 'none'),
  }

  configCache.set(provider, { config: runtime, expiresAt: now + CACHE_TTL_MS })
  return runtime
}

export async function listGatewayPublicStatuses() {
  const providers: PaymentProviderId[] = ['lakala', 'alipay', 'wechat', 'mock']
  const rows = typeof prisma.paymentGatewayConfig?.findMany === 'function'
    ? await prisma.paymentGatewayConfig.findMany()
    : []
  const byProvider = new Map(rows.map((r) => [r.provider, r]))

  return await Promise.all(
    providers.map(async (provider) => {
      const runtime = await getGatewayRuntimeConfig(provider)
      const dbRow = byProvider.get(provider)
      const secretKeys =
        provider === 'lakala'
          ? ['privateKey', 'platformCert', 'sm4Key']
          : provider === 'alipay'
            ? ['privateKey', 'alipayPublicKey']
            : provider === 'wechat'
              ? ['privateKey', 'apiV3Key', 'platformPublicKey']
              : ['webhookSecret']

      const secretStatus: Record<string, { configured: boolean; masked: string }> = {}
      for (const key of secretKeys) {
        const val = runtime.secrets[key] || ''
        secretStatus[key] = {
          configured: Boolean(val),
          masked: maskSecret(val),
        }
      }

      return {
        provider,
        enabled: runtime.enabled,
        sandbox: runtime.sandbox,
        source: runtime.source,
        publicConfig: runtime.publicConfig,
        secretStatus,
        lastProbeStatus: dbRow?.lastProbeStatus ?? null,
        lastProbeAt: dbRow?.lastProbeAt ? dbRow.lastProbeAt.toISOString() : null,
        lastProbeError: dbRow?.lastProbeError ?? null,
        updatedAt: dbRow?.updatedAt ? dbRow.updatedAt.toISOString() : null,
      }
    }),
  )
}

export async function saveGatewayConfig(
  provider: PaymentProviderId,
  input: {
    enabled: boolean
    sandbox?: boolean
    publicConfig?: Record<string, unknown>
    secrets?: Record<string, unknown>
  },
  operatorId: string,
) {
  const existingRow = typeof prisma.paymentGatewayConfig?.findUnique === 'function'
    ? await prisma.paymentGatewayConfig.findUnique({ where: { provider } })
    : null
  const existingSecrets = decryptSecretsJson(existingRow?.credentialsEnc)
  const mergedSecrets: Record<string, string> = { ...existingSecrets }

  if (input.secrets && typeof input.secrets === 'object') {
    for (const [key, rawValue] of Object.entries(input.secrets)) {
      if (isMaskedOrEmpty(rawValue)) continue
      mergedSecrets[key] = String(rawValue).trim()
    }
  }

  const sanitizedPublic: Record<string, string | boolean | null> = {}
  if (input.publicConfig && typeof input.publicConfig === 'object') {
    for (const [key, val] of Object.entries(input.publicConfig)) {
      if (typeof val === 'string' || typeof val === 'boolean' || val === null) {
        sanitizedPublic[key] = typeof val === 'string' ? val.trim() : val
      }
    }
  }
  if (typeof input.sandbox === 'boolean') {
    sanitizedPublic.sandbox = input.sandbox
  }

  const credentialsEnc = encryptApiKey(JSON.stringify(mergedSecrets))

  await prisma.paymentGatewayConfig.upsert({
    where: { provider },
    create: {
      provider,
      enabled: Boolean(input.enabled),
      credentialsEnc,
      publicConfigJson: sanitizedPublic,
      updatedById: operatorId,
    },
    update: {
      enabled: Boolean(input.enabled),
      credentialsEnc,
      publicConfigJson: sanitizedPublic,
      updatedById: operatorId,
    },
  })

  invalidateGatewayConfigCache(provider)
  try {
    if (typeof redis?.publish === 'function') {
      await redis.publish(CONFIG_CHANNEL, provider)
    }
  } catch {
    // Non-fatal in unit test or offline Redis environments.
  }

  return await getGatewayRuntimeConfig(provider, { bypassCache: true })
}

export async function recordGatewayProbeResult(
  provider: PaymentProviderId,
  result: { ok: boolean; message: string },
  operatorId: string,
) {
  if (typeof prisma.paymentGatewayConfig?.findUnique !== 'function') return
  const existing = await prisma.paymentGatewayConfig.findUnique({ where: { provider } })
  const status = result.ok ? 'ok' : 'failed'
  if (!existing) {
    const runtime = await getGatewayRuntimeConfig(provider)
    await prisma.paymentGatewayConfig.create({
      data: {
        provider,
        enabled: runtime.enabled,
        credentialsEnc: encryptApiKey(JSON.stringify(runtime.secrets)),
        publicConfigJson: runtime.publicConfig,
        lastProbeStatus: status,
        lastProbeAt: new Date(),
        lastProbeError: result.ok ? null : result.message,
        updatedById: operatorId,
      },
    })
  } else {
    await prisma.paymentGatewayConfig.update({
      where: { provider },
      data: {
        lastProbeStatus: status,
        lastProbeAt: new Date(),
        lastProbeError: result.ok ? null : result.message,
      },
    })
  }
}
