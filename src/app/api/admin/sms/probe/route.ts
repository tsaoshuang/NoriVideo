import { randomInt } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireSuperAdminAuth } from '@/lib/api-auth'
import { hashPhone, maskPhone, normalizeChinesePhone } from '@/lib/auth/personal-signup'
import { logInfo } from '@/lib/logging/core'
import { redis } from '@/lib/redis'
import {
  getSmsGatewayRuntimeConfig,
  normalizeSmsProvider,
  recordSmsProbeResult,
} from '@/lib/sms/config-store'
import { sendAliyunDypnsVerifyCode } from '@/lib/sms/providers/aliyun-dypns'

const PROBE_COOLDOWN_SEC = 60
const memoryProbeCooldown = new Map<string, number>()

async function acquireProbeCooldown(key: string): Promise<boolean> {
  try {
    if (typeof redis?.set === 'function' && redis.status === 'ready') {
      const res = await redis.set(key, '1', 'EX', PROBE_COOLDOWN_SEC, 'NX')
      return res === 'OK'
    }
  } catch {
    // Fallback to memory
  }
  const expiresAt = memoryProbeCooldown.get(key)
  if (expiresAt && expiresAt > Date.now()) return false
  memoryProbeCooldown.set(key, Date.now() + PROBE_COOLDOWN_SEC * 1000)
  return true
}

async function releaseProbeCooldown(key: string): Promise<void> {
  try {
    if (typeof redis?.del === 'function' && redis.status === 'ready') {
      await redis.del(key)
      return
    }
  } catch {
    // Fallback
  }
  memoryProbeCooldown.delete(key)
}

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireSuperAdminAuth()
  if (isErrorResponse(authResult)) return authResult

  const operatorId = authResult.session.user.actorId || authResult.session.user.id
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const provider = normalizeSmsProvider(body.provider || 'aliyun_dypns')
  if (!provider) {
    throw new ApiError('INVALID_PARAMS', { message: '不支持的短信通道。' })
  }

  if (provider === 'sandbox') {
    const probe = { ok: true, message: '沙箱模式无需调用外部短信网关', bizId: null, requestId: null }
    await recordSmsProbeResult(provider, { ok: true, message: probe.message }, operatorId)
    return NextResponse.json({ success: true, provider, probe })
  }

  const normalizedPhone = normalizeChinesePhone(body.testPhone)
  const phoneHash = hashPhone(normalizedPhone)
  const cdKey = `nori:sms:probe:cd:${phoneHash}`
  const acquired = await acquireProbeCooldown(cdKey)
  if (!acquired) {
    throw new ApiError('CONFLICT', {
      code: 'SMS_PROBE_COOLDOWN',
      message: '该测试手机号探活过于频繁，请 60 秒后再试。',
    })
  }

  const runtime = await getSmsGatewayRuntimeConfig('aliyun_dypns', { bypassCache: true })
  const accessKeyId = typeof runtime.publicConfig.accessKeyId === 'string' ? runtime.publicConfig.accessKeyId.trim() : ''
  const accessKeySecret = (runtime.secrets.accessKeySecret || '').trim()
  const signName = typeof runtime.publicConfig.signName === 'string' ? runtime.publicConfig.signName.trim() : ''
  const templateCode = typeof runtime.publicConfig.templateCode === 'string' ? runtime.publicConfig.templateCode.trim() : ''
  const endpoint = typeof runtime.publicConfig.endpoint === 'string' && runtime.publicConfig.endpoint.trim()
    ? runtime.publicConfig.endpoint.trim()
    : 'dypnsapi.aliyuncs.com'

  if (!accessKeyId || !accessKeySecret || !signName || !templateCode) {
    await releaseProbeCooldown(cdKey)
    const msg = '配置不完整：请先保存 AccessKey ID、AccessKey Secret、签名与模板编码后再探活。'
    await recordSmsProbeResult('aliyun_dypns', { ok: false, message: msg }, operatorId)
    return NextResponse.json({
      success: true,
      provider,
      probe: { ok: false, message: msg, bizId: null, requestId: null },
    })
  }

  const testCode = String(randomInt(100_000, 1_000_000))
  try {
    const result = await sendAliyunDypnsVerifyCode({
      config: { accessKeyId, accessKeySecret, signName, templateCode, endpoint },
      phone: normalizedPhone,
      code: testCode,
      validMinutes: 5,
    })

    logInfo('[SMS Probe] 探活短信发送成功', {
      operatorUserId: operatorId,
      provider: 'aliyun_dypns',
      phoneMasked: maskPhone(normalizedPhone),
      bizId: result.bizId,
      requestId: result.requestId,
    })

    const msg = `测试短信发送成功（BizId: ${result.bizId || '-'}），请注意查收 ${maskPhone(normalizedPhone)}。`
    await recordSmsProbeResult('aliyun_dypns', { ok: true, message: msg }, operatorId)
    return NextResponse.json({
      success: true,
      provider,
      probe: {
        ok: true,
        message: msg,
        bizId: result.bizId,
        requestId: result.requestId,
      },
    })
  } catch (error) {
    await releaseProbeCooldown(cdKey)
    const message = error instanceof Error ? error.message : '短信探活发送失败'
    await recordSmsProbeResult('aliyun_dypns', { ok: false, message }, operatorId)
    return NextResponse.json({
      success: true,
      provider,
      probe: {
        ok: false,
        message,
        bizId: null,
        requestId: null,
      },
    })
  }
})
