import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { deleteObject, getObjectBuffer, getSignedObjectUrl, resetStorageProvider, uploadObject } from '@/lib/storage'
import { getRawProviderKey } from '@/lib/model-provider-contract'
import { TOPENROUTER_DEFAULT_BASE_URL } from '@/lib/providers/topenrouter/client'
import { BOPBOP_DEFAULT_BASE_URL } from '@/lib/providers/bopbop/client'
import { BYTESTREAM_DEFAULT_BASE_URL } from '@/lib/providers/bytestream/client'
import { OPENLUX_TEXT_KEY_GROUPS } from '@/lib/providers/openlux/groups'
import { isUsableServiceSecret, readMaterializedPlatformServiceConfig } from './config'
import { recordServiceUsage } from './usage'

type ServiceHealthRow = {
  targetType: string
  targetId: string
  status: string
  latencyMs: number | null
  message: string | null
  checkedAt: Date
}

type ServiceHealthModel = {
  create(args: unknown): Promise<unknown>
  findMany(args: unknown): Promise<ServiceHealthRow[]>
}

const serviceHealthModel = (prisma as unknown as { serviceHealthCheck: ServiceHealthModel }).serviceHealthCheck

export type ServiceHealthTargetType = 'provider' | 'storage'

function compact(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function providerModelsUrl(providerId: string, baseUrl?: string): string {
  if (getRawProviderKey(providerId).toLowerCase() === 'ark') {
    return 'https://ark.cn-beijing.volces.com/api/v3/models'
  }
  const normalized = compact(baseUrl).replace(/\/+$/, '')
  if (!normalized) throw new Error(`服务 ${providerId} 未配置 Base URL`)
  return `${normalized}/models`
}

function kuaiziHealthUrl(baseUrl?: string): string {
  const normalized = (compact(baseUrl) || 'https://aiopenapi.kuaizi.cn').replace(/\/+$/, '')
  const prefix = '/ai-open-platform-api'
  return normalized.endsWith(prefix)
    ? `${normalized}/api/v3/contents/generations/tasks`
    : `${normalized}${prefix}/api/v3/contents/generations/tasks`
}

function topenrouterHealthUrl(baseUrl?: string): string {
  const normalized = (compact(baseUrl) || TOPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '')
  return `${normalized}/v1/models`
}

function bopbopHealthUrl(baseUrl?: string): string {
  const normalized = (compact(baseUrl) || BOPBOP_DEFAULT_BASE_URL).replace(/\/+$/, '')
  return normalized.endsWith('/v1') ? `${normalized}/models` : `${normalized}/v1/models`
}

function bytestreamHealthUrl(baseUrl?: string): string {
  const normalized = (compact(baseUrl) || BYTESTREAM_DEFAULT_BASE_URL).replace(/\/+$/, '')
  return normalized.endsWith('/v1') ? `${normalized}/models` : `${normalized}/v1/models`
}

async function persistHealth(input: {
  targetType: ServiceHealthTargetType
  targetId: string
  status: 'healthy' | 'unhealthy'
  latencyMs: number
  message: string
  checkedBy: string
  details?: Record<string, unknown>
}) {
  await serviceHealthModel.create({
    data: {
      targetType: input.targetType,
      targetId: input.targetId,
      status: input.status,
      latencyMs: input.latencyMs,
      message: compact(input.message),
      checkedBy: input.checkedBy,
      details: input.details
        ? JSON.parse(JSON.stringify(input.details)) as Prisma.InputJsonValue
        : undefined,
    },
  })
}

export async function probeProviderHealth(providerId: string, checkedBy: string) {
  const config = readMaterializedPlatformServiceConfig()
  const provider = (config.llm?.providers || []).find((item) => item.id === providerId)
  if (!provider) throw new Error('服务不存在')
  const startedAt = Date.now()
  const providerKey = getRawProviderKey(provider.id).toLowerCase()
  const isTopenrouter = providerKey === 'topenrouter'
  const isBopbop = providerKey === 'bopbop'
  const isBytestream = providerKey === 'bytestream'
  const isOpenLux = providerKey === 'openlux'
  const isImageProvider = isOpenLux
  const serviceType = isTopenrouter || isBopbop || isBytestream ? 'video' : isImageProvider ? 'image' : 'llm'
  if (isOpenLux) {
    const probes: Array<{ id: string; label: string; apiKey: string }> = []
    if (isUsableServiceSecret(provider.apiKey)) {
      probes.push({ id: 'default', label: '主 Key', apiKey: provider.apiKey!.trim() })
    }
    for (const group of OPENLUX_TEXT_KEY_GROUPS) {
      const groupKey = provider.groupApiKeys?.[group.id]?.trim() || ''
      if (isUsableServiceSecret(groupKey)) {
        probes.push({ id: group.id, label: group.id, apiKey: groupKey })
      }
    }
    if (probes.length === 0) {
      const message = 'API Key 未配置或仍是占位值，请填写真实密钥后重试'
      await persistHealth({
        targetType: 'provider',
        targetId: provider.id,
        status: 'unhealthy',
        latencyMs: 0,
        message,
        checkedBy,
      })
      await recordServiceUsage({
        provider: provider.id,
        serviceType: 'llm',
        operation: 'health-check',
        status: 'failed',
        userId: checkedBy,
        latencyMs: 0,
        units: 0,
        errorCode: 'API_KEY_MISSING',
      })
      return { targetType: 'provider' as const, targetId: provider.id, status: 'unhealthy' as const, latencyMs: 0, message, checkedAt: new Date().toISOString() }
    }
    const url = providerModelsUrl(provider.id, provider.baseUrl)
    const results = await Promise.all(probes.map(async (item) => {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${item.apiKey}` },
          signal: AbortSignal.timeout(15_000),
        })
        const text = await res.text().catch(() => '')
        let count: number | null = null
        if (text) {
          try {
            const payload = JSON.parse(text) as { data?: unknown; models?: unknown }
            const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : null
            count = list?.length ?? null
          } catch {
            count = null
          }
        }
        return {
          id: item.id,
          label: item.label,
          healthy: res.ok,
          httpStatus: res.status,
          modelCount: count,
          summary: res.ok
            ? `${item.label} 正常${count == null ? '' : `(${count})`}`
            : `${item.label} HTTP ${res.status}`,
        }
      } catch (err) {
        const errMsg = compact(err instanceof Error ? err.message : String(err), 80) || '连接失败'
        return {
          id: item.id,
          label: item.label,
          healthy: false,
          httpStatus: 0,
          modelCount: null,
          summary: `${item.label} ${errMsg}`,
        }
      }
    }))
    const latencyMs = Date.now() - startedAt
    const healthy = results.every((item) => item.healthy)
    const status = healthy ? 'healthy' : 'unhealthy'
    const message = results.length === 1
      ? (healthy
        ? (results[0].modelCount == null ? '连接正常' : `连接正常，发现 ${results[0].modelCount} 个模型`)
        : results[0].summary)
      : results.map((item) => item.summary).join(' · ')
    await persistHealth({
      targetType: 'provider',
      targetId: provider.id,
      status,
      latencyMs,
      message,
      checkedBy,
      details: {
        probe: 'models',
        groups: results.map(({ id, healthy: ok, httpStatus, modelCount }) => ({ id, healthy: ok, httpStatus, modelCount })),
      },
    })
    await recordServiceUsage({
      provider: provider.id,
      serviceType: 'llm',
      operation: 'health-check',
      status: healthy ? 'success' : 'failed',
      userId: checkedBy,
      latencyMs,
      units: 0,
      errorCode: healthy ? null : 'OPENLUX_GROUP_PROBE_FAILED',
    })
    return { targetType: 'provider' as const, targetId: provider.id, status, latencyMs, message, checkedAt: new Date().toISOString() }
  }
  if (!isUsableServiceSecret(provider.apiKey)) {
    const message = 'API Key 未配置或仍是占位值，请填写真实密钥后重试'
    await persistHealth({
      targetType: 'provider',
      targetId: provider.id,
      status: 'unhealthy',
      latencyMs: 0,
      message,
      checkedBy,
    })
    await recordServiceUsage({
      provider: provider.id,
      serviceType,
      operation: 'health-check',
      status: 'failed',
      userId: checkedBy,
      latencyMs: 0,
      units: 0,
      errorCode: 'API_KEY_MISSING',
    })
    return { targetType: 'provider' as const, targetId: provider.id, status: 'unhealthy' as const, latencyMs: 0, message, checkedAt: new Date().toISOString() }
  }
  try {
    const isKuaizi = providerKey === 'kuaizi'
    // OpenLux, TopenRouter, BopBop, and ByteStream are probed with read-only GET models endpoints.
    const response = await fetch(
      isKuaizi
        ? kuaiziHealthUrl(provider.baseUrl)
        : isTopenrouter
          ? topenrouterHealthUrl(provider.baseUrl)
          : isBopbop
            ? bopbopHealthUrl(provider.baseUrl)
            : isBytestream
              ? bytestreamHealthUrl(provider.baseUrl)
              : providerModelsUrl(provider.id, provider.baseUrl),
      isKuaizi
        ? {
          method: 'POST',
          headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(15_000),
        }
        : {
          headers: { Authorization: `Bearer ${provider.apiKey}` },
          signal: AbortSignal.timeout(15_000),
        },
    )
    const latencyMs = Date.now() - startedAt
    const bodyText = await response.text().catch(() => '')
    let modelCount: number | null = null
    let kuaiziCode = ''
    if (bodyText) {
      try {
        const payload = JSON.parse(bodyText) as {
          code?: unknown
          data?: unknown
          models?: unknown
          error?: { code?: unknown }
        }
        if (isKuaizi) {
          // The live API nests validation codes under error.code; older
          // responses used a top-level code. Accept both.
          kuaiziCode = compact(payload.error?.code) || compact(payload.code)
        } else {
          const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : null
          modelCount = list?.length ?? null
        }
      } catch {
        modelCount = null
      }
    }
    // Kuaizi does not expose a stable read-only balance/models endpoint. An
    // intentionally empty create request is rejected with InvalidParameter
    // after successful Bearer authentication, without creating a paid task.
    const healthy = isKuaizi
      ? response.status === 400 && kuaiziCode === 'InvalidParameter'
      : response.ok
    const status = healthy ? 'healthy' : 'unhealthy'
    const message = healthy
      ? (isKuaizi
        ? '连接正常，鉴权通过'
        : modelCount == null ? '连接正常' : `连接正常，发现 ${modelCount} 个模型`)
      : `HTTP ${response.status}`
    await persistHealth({
      targetType: 'provider',
      targetId: provider.id,
      status,
      latencyMs,
      message,
      checkedBy,
      details: {
        httpStatus: response.status,
        modelCount,
        ...(isKuaizi ? { validationCode: kuaiziCode || null } : {}),
        ...(isOpenLux || isTopenrouter || isBopbop || isBytestream ? { probe: 'models' } : {}),
      },
    })
    await recordServiceUsage({
      provider: provider.id,
      serviceType,
      operation: 'health-check',
      status: healthy ? 'success' : 'failed',
      userId: checkedBy,
      latencyMs,
      units: 0,
      errorCode: healthy ? null : `HTTP_${response.status}`,
    })
    return { targetType: 'provider' as const, targetId: provider.id, status, latencyMs, message, checkedAt: new Date().toISOString() }
  } catch (error) {
    const latencyMs = Date.now() - startedAt
    const message = compact(error instanceof Error ? error.message : String(error)) || '连接失败'
    await persistHealth({ targetType: 'provider', targetId: provider.id, status: 'unhealthy', latencyMs, message, checkedBy })
    await recordServiceUsage({
      provider: provider.id,
      serviceType,
      operation: 'health-check',
      status: 'failed',
      userId: checkedBy,
      latencyMs,
      units: 0,
      errorCode: 'NETWORK_ERROR',
    })
    return { targetType: 'provider' as const, targetId: provider.id, status: 'unhealthy' as const, latencyMs, message, checkedAt: new Date().toISOString() }
  }
}

export async function probeStorageHealth(checkedBy: string) {
  const startedAt = Date.now()
  const key = `settings-probe/${randomUUID()}.txt`
  const content = `nori storage probe ${new Date().toISOString()}`
  let uploaded = false
  try {
    resetStorageProvider()
    await uploadObject(Buffer.from(content), key, 1, 'text/plain')
    uploaded = true
    const signedUrl = await getSignedObjectUrl(key, 300)
    const [buffer, response] = await Promise.all([getObjectBuffer(key), fetch(signedUrl)])
    const publicText = response.ok ? await response.text() : ''
    if (!response.ok || buffer.toString() !== content || publicText !== content) {
      throw new Error(`TOS 读写校验失败（HTTP ${response.status}）`)
    }
    const latencyMs = Date.now() - startedAt
    const message = '上传、读取、签名地址和删除链路正常'
    await persistHealth({ targetType: 'storage', targetId: 'tos', status: 'healthy', latencyMs, message, checkedBy })
    await recordServiceUsage({
      provider: 'tos',
      serviceType: 'storage',
      operation: 'health-check',
      status: 'success',
      userId: checkedBy,
      latencyMs,
      units: 0,
    })
    return { targetType: 'storage' as const, targetId: 'tos', status: 'healthy' as const, latencyMs, message, checkedAt: new Date().toISOString() }
  } catch (error) {
    const latencyMs = Date.now() - startedAt
    const message = compact(error instanceof Error ? error.message : String(error)) || 'TOS 检测失败'
    await persistHealth({ targetType: 'storage', targetId: 'tos', status: 'unhealthy', latencyMs, message, checkedBy })
    await recordServiceUsage({
      provider: 'tos',
      serviceType: 'storage',
      operation: 'health-check',
      status: 'failed',
      userId: checkedBy,
      latencyMs,
      units: 0,
      errorCode: 'STORAGE_PROBE_FAILED',
    })
    return { targetType: 'storage' as const, targetId: 'tos', status: 'unhealthy' as const, latencyMs, message, checkedAt: new Date().toISOString() }
  } finally {
    if (uploaded) await deleteObject(key).catch(() => undefined)
  }
}

export async function getLatestServiceHealth() {
  const checks = await serviceHealthModel.findMany({
    orderBy: { checkedAt: 'desc' },
    take: 500,
    select: {
      targetType: true,
      targetId: true,
      status: true,
      latencyMs: true,
      message: true,
      checkedAt: true,
    },
  })
  const seen = new Set<string>()
  return checks.flatMap((check) => {
    const key = `${check.targetType}:${check.targetId}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{ ...check, checkedAt: check.checkedAt.toISOString() }]
  })
}
