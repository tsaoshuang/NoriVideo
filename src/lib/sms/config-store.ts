import { prisma } from '@/lib/prisma'
import { decryptApiKey, encryptApiKey } from '@/lib/crypto-utils'
import * as redisModule from '@/lib/redis'

export const SMS_PROVIDERS = ['aliyun_dypns', 'sandbox'] as const
export type SmsProviderId = (typeof SMS_PROVIDERS)[number]

export const ALIYUN_SYSTEM_SIGN_NAMES = [
  '恒创联众',
  '恒创联众科技',
  '北京恒创联众',
  '恒锐创岳',
  '恒锐创岳科技',
  '北京恒锐创岳',
] as const

export const ALIYUN_SYSTEM_TEMPLATES = [
  { code: '100001', label: '登录 / 注册（默认）' },
  { code: '100002', label: '修改绑定手机号' },
  { code: '100003', label: '重置密码' },
  { code: '100004', label: '绑定新手机号' },
  { code: '100005', label: '验证绑定手机号' },
] as const

export interface SmsGatewayRuntimeConfig {
  provider: SmsProviderId
  enabled: boolean
  publicConfig: Record<string, string | boolean | null>
  secrets: Record<string, string>
  source: 'database' | 'env' | 'none'
}

export type ActiveSmsRuntimeResolution =
  | {
      provider: 'aliyun_dypns'
      ready: true
      source: 'database' | 'env'
      config: {
        accessKeyId: string
        accessKeySecret: string
        signName: string
        templateCode: string
        endpoint: string
      }
    }
  | {
      provider: 'aliyun_dypns'
      ready: false
      source: 'database' | 'env'
      reason: string
    }
  | {
      provider: 'sandbox'
      ready: true
      source: 'database' | 'env' | 'none'
    }
  | {
      provider: 'none'
      ready: false
      source: 'none'
      reason: string
    }

const CONFIG_CHANNEL = 'nori:sms-config:updated'
const CACHE_TTL_MS = 30_000

interface CachedEntry {
  config: SmsGatewayRuntimeConfig
  expiresAt: number
}

const configCache = new Map<SmsProviderId, CachedEntry>()
let subscriberInitialized = false

function ensureSubscriber() {
  if (subscriberInitialized) return
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return
  subscriberInitialized = true
  try {
    if (typeof redisModule.createSubscriber !== 'function') return
    const sub = redisModule.createSubscriber()
    sub.on('message', (channel, message) => {
      if (channel !== CONFIG_CHANNEL) return
      const provider = message.trim() as SmsProviderId
      if (provider === 'aliyun_dypns' || provider === 'sandbox') {
        configCache.delete(provider)
      } else {
        configCache.clear()
      }
    })
    void sub.subscribe(CONFIG_CHANNEL).catch(() => {})
  } catch {
    // Degrade gracefully to 30s TTL cache.
  }
}

export function normalizeSmsProvider(raw: unknown): SmsProviderId | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'aliyun_dypns' || normalized === 'aliyun') return 'aliyun_dypns'
  if (normalized === 'sandbox') return 'sandbox'
  return null
}

export function invalidateSmsGatewayConfigCache(provider?: SmsProviderId) {
  if (provider) {
    configCache.delete(provider)
  } else {
    configCache.clear()
  }
}

export function maskSmsSecret(value: string): string {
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

function readEnvFallbackConfig(provider: SmsProviderId): {
  enabled: boolean
  publicConfig: Record<string, string | boolean | null>
  secrets: Record<string, string>
} {
  const envProvider = (process.env.SMS_PROVIDER || '').trim().toLowerCase()
  if (provider === 'aliyun_dypns') {
    const accessKeyId = (process.env.ALIYUN_SMS_ACCESS_KEY_ID || '').trim()
    const accessKeySecret = (process.env.ALIYUN_SMS_ACCESS_KEY_SECRET || '').trim()
    const signName = (process.env.ALIYUN_SMS_SIGN_NAME || '恒创联众').trim()
    const templateCode = (process.env.ALIYUN_SMS_TEMPLATE_CODE || '100001').trim()
    const endpoint = (process.env.ALIYUN_SMS_ENDPOINT || 'dypnsapi.aliyuncs.com').trim()
    const explicitAliyun = envProvider === 'aliyun_dypns' || envProvider === 'aliyun'
    const hasCreds = Boolean(accessKeyId && accessKeySecret && signName && templateCode)
    const enabled = envProvider === 'sandbox' ? false : (explicitAliyun || hasCreds)
    return {
      enabled,
      publicConfig: {
        accessKeyId: accessKeyId || null,
        signName,
        templateCode,
        endpoint,
      },
      secrets: {
        ...(accessKeySecret ? { accessKeySecret } : {}),
      },
    }
  }

  const sandboxAllowedInProd = process.env.SMS_SANDBOX_PREVIEW === 'true'
  const enabled = process.env.NODE_ENV !== 'production' || sandboxAllowedInProd
  return {
    enabled,
    publicConfig: {
      label: '沙箱预览模式（仅开发/测试环境）',
      allowInProduction: sandboxAllowedInProd,
    },
    secrets: {},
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

export async function getSmsGatewayRuntimeConfig(
  provider: SmsProviderId,
  options?: { bypassCache?: boolean },
): Promise<SmsGatewayRuntimeConfig> {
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

  const smsDelegate = (prisma as unknown as {
    smsGatewayConfig?: {
      findUnique?: (args: unknown) => Promise<{
        enabled: boolean
        credentialsEnc: string
        publicConfigJson: unknown
      } | null>
    }
  }).smsGatewayConfig

  if (typeof smsDelegate?.findUnique === 'function') {
    dbRow = await smsDelegate.findUnique({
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
  if (provider === 'sandbox' && process.env.NODE_ENV === 'production' && process.env.SMS_SANDBOX_PREVIEW !== 'true') {
    enabled = false
  }

  const runtime: SmsGatewayRuntimeConfig = {
    provider,
    enabled,
    publicConfig: {
      ...envFallback.publicConfig,
      ...dbPublic,
    },
    secrets: {
      ...envFallback.secrets,
      ...dbSecrets,
    },
    source: dbRow ? 'database' : (Object.keys(envFallback.secrets).length > 0 || envFallback.enabled ? 'env' : 'none'),
  }

  configCache.set(provider, { config: runtime, expiresAt: now + CACHE_TTL_MS })
  return runtime
}

export async function getActiveSmsRuntimeConfig(
  options?: { bypassCache?: boolean },
): Promise<ActiveSmsRuntimeResolution> {
  const aliyun = await getSmsGatewayRuntimeConfig('aliyun_dypns', options)
  if (aliyun.enabled) {
    const accessKeyId = typeof aliyun.publicConfig.accessKeyId === 'string' ? aliyun.publicConfig.accessKeyId.trim() : ''
    const accessKeySecret = (aliyun.secrets.accessKeySecret || '').trim()
    const signName = typeof aliyun.publicConfig.signName === 'string' ? aliyun.publicConfig.signName.trim() : ''
    const templateCode = typeof aliyun.publicConfig.templateCode === 'string' ? aliyun.publicConfig.templateCode.trim() : ''
    const endpoint = typeof aliyun.publicConfig.endpoint === 'string' && aliyun.publicConfig.endpoint.trim()
      ? aliyun.publicConfig.endpoint.trim()
      : 'dypnsapi.aliyuncs.com'

    if (accessKeyId && accessKeySecret && signName && templateCode) {
      return {
        provider: 'aliyun_dypns',
        ready: true,
        source: aliyun.source === 'database' ? 'database' : 'env',
        config: {
          accessKeyId,
          accessKeySecret,
          signName,
          templateCode,
          endpoint,
        },
      }
    }

    return {
      provider: 'aliyun_dypns',
      ready: false,
      source: aliyun.source === 'database' ? 'database' : 'env',
      reason: '阿里云短信认证通道已启用，但 AccessKey ID / Secret、签名或模板配置不完整。',
    }
  }

  const sandbox = await getSmsGatewayRuntimeConfig('sandbox', options)
  const sandboxAllowed = process.env.NODE_ENV !== 'production' || process.env.SMS_SANDBOX_PREVIEW === 'true'
  if (sandbox.enabled && sandboxAllowed) {
    return {
      provider: 'sandbox',
      ready: true,
      source: sandbox.source,
    }
  }

  return {
    provider: 'none',
    ready: false,
    source: 'none',
    reason: '当前环境未启用可用的短信发送通道，请联系平台管理员在 :8080 后台配置阿里云短信认证网关。',
  }
}

export async function listSmsGatewayPublicStatuses() {
  const smsDelegate = (prisma as unknown as {
    smsGatewayConfig?: {
      findMany?: () => Promise<Array<{
        provider: string
        lastProbeStatus: string | null
        lastProbeAt: Date | null
        lastProbeError: string | null
        updatedAt: Date
      }>>
    }
  }).smsGatewayConfig

  const rows = typeof smsDelegate?.findMany === 'function' ? await smsDelegate.findMany() : []
  const byProvider = new Map(rows.map((r) => [r.provider, r]))

  return await Promise.all(
    SMS_PROVIDERS.map(async (provider) => {
      const runtime = await getSmsGatewayRuntimeConfig(provider)
      const dbRow = byProvider.get(provider)
      const secretKeys = provider === 'aliyun_dypns' ? ['accessKeySecret'] : []
      const secretStatus: Record<string, { configured: boolean; masked: string }> = {}
      for (const key of secretKeys) {
        const val = runtime.secrets[key] || ''
        secretStatus[key] = {
          configured: Boolean(val),
          masked: maskSmsSecret(val),
        }
      }

      return {
        provider,
        enabled: runtime.enabled,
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

export async function saveSmsGatewayConfig(
  provider: SmsProviderId,
  input: {
    enabled: boolean
    publicConfig?: Record<string, unknown>
    secrets?: Record<string, unknown>
  },
  operatorId: string,
) {
  const existingRow = typeof prisma.smsGatewayConfig?.findUnique === 'function'
    ? await prisma.smsGatewayConfig.findUnique({ where: { provider } })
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

  const credentialsEnc = encryptApiKey(JSON.stringify(mergedSecrets))

  await prisma.smsGatewayConfig.upsert({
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

  invalidateSmsGatewayConfigCache(provider)
  try {
    if (typeof redisModule.redis?.publish === 'function') {
      await redisModule.redis.publish(CONFIG_CHANNEL, provider)
    }
  } catch {
    // Non-fatal when Redis is offline.
  }

  return await getSmsGatewayRuntimeConfig(provider, { bypassCache: true })
}

export async function recordSmsProbeResult(
  provider: SmsProviderId,
  result: { ok: boolean; message: string },
  operatorId: string,
) {
  if (typeof prisma.smsGatewayConfig?.findUnique !== 'function') return
  const existing = await prisma.smsGatewayConfig.findUnique({ where: { provider } })
  const status = result.ok ? 'ok' : 'failed'
  if (!existing) {
    const runtime = await getSmsGatewayRuntimeConfig(provider)
    await prisma.smsGatewayConfig.create({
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
    await prisma.smsGatewayConfig.update({
      where: { provider },
      data: {
        lastProbeStatus: status,
        lastProbeAt: new Date(),
        lastProbeError: result.ok ? null : result.message,
      },
    })
  }
  invalidateSmsGatewayConfigCache(provider)
}
