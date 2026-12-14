import { ApiError } from '@/lib/api-errors'
import { logInfo } from '@/lib/logging/core'
import { getActiveSmsRuntimeConfig } from './config-store'
import { sendAliyunDypnsVerifyCode } from './providers/aliyun-dypns'

export interface DispatchVerificationSmsInput {
  phone: string
  code: string
  validMinutes?: number
  purpose?: 'register' | 'login' | 'reset_password' | 'bind_phone'
}

export interface DispatchVerificationSmsResult {
  provider: 'aliyun_dypns' | 'sandbox'
  bizId: string | null
  requestId: string | null
  sandboxPreviewCode?: string
}

function maskPhoneSafe(phone: string): string {
  return phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : '***'
}

export async function dispatchVerificationSms(
  input: DispatchVerificationSmsInput,
): Promise<DispatchVerificationSmsResult> {
  const active = await getActiveSmsRuntimeConfig()

  if (active.provider === 'aliyun_dypns') {
    if (!active.ready) {
      throw new ApiError('INTERNAL_ERROR', {
        code: 'SMS_NOT_CONFIGURED',
        message: active.reason,
      })
    }

    const res = await sendAliyunDypnsVerifyCode({
      config: active.config,
      phone: input.phone,
      code: input.code,
      validMinutes: input.validMinutes ?? 5,
    })

    logInfo('[SMS] 验证码发送成功', {
      provider: 'aliyun_dypns',
      source: active.source,
      purpose: input.purpose || 'register',
      phoneMasked: maskPhoneSafe(input.phone),
      bizId: res.bizId,
      requestId: res.requestId,
    })

    return {
      provider: 'aliyun_dypns',
      bizId: res.bizId,
      requestId: res.requestId,
    }
  }

  if (active.provider === 'sandbox' && active.ready) {
    const allowPreview = process.env.NODE_ENV !== 'production' || process.env.SMS_SANDBOX_PREVIEW === 'true'
    if (!allowPreview) {
      throw new ApiError('INTERNAL_ERROR', {
        code: 'SMS_NOT_CONFIGURED',
        message: '生产环境禁止使用沙箱短信模式，请配置阿里云短信认证网关。',
      })
    }

    logInfo('[SMS] 沙箱模式生成验证码', {
      provider: 'sandbox',
      purpose: input.purpose || 'register',
      phoneMasked: maskPhoneSafe(input.phone),
    })

    return {
      provider: 'sandbox',
      bizId: null,
      requestId: null,
      sandboxPreviewCode: input.code,
    }
  }

  throw new ApiError('INTERNAL_ERROR', {
    code: 'SMS_NOT_CONFIGURED',
    message: active.reason || '短信发送通道尚未配置，请联系平台管理员。',
  })
}
