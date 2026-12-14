import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { getAuthSession } from '@/lib/api-auth'
import { registerPersonalUser } from '@/lib/auth/personal-signup'
import { bindAttributionOnSignup } from '@/lib/distribution/attribution'
import { REF_COOKIE_NAME } from '@/lib/distribution/constants'
import { logError } from '@/lib/logging/core'
import { AUTH_REGISTER_LIMIT, checkRateLimit, getClientIp } from '@/lib/rate-limit'

const SESSION_COOKIE_NAMES = [
  'next-auth.session-token',
  '__Secure-next-auth.session-token',
  'nori-workspace.session-token',
  '__Secure-nori-workspace.session-token',
  'nori.session-token',
  '__Secure-nori.session-token',
]

export const POST = apiHandler(async (request: NextRequest) => {
  const clientIp = getClientIp(request)
  const rate = await checkRateLimit('auth:register-personal', clientIp, AUTH_REGISTER_LIMIT)
  if (rate.limited) {
    throw new ApiError('RATE_LIMIT', {
      message: `注册请求过于频繁，请在 ${rate.retryAfterSeconds} 秒后重试。`,
      retryAfterSeconds: rate.retryAfterSeconds,
    })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const rawInviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : ''
  if (rawInviteCode) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SIGNUP_INVITE_CODE_DISABLED',
      message: '注册阶段不支持填写邀请码，请完成注册后在准入弹窗中输入邀请码解锁。',
    })
  }

  const intent = typeof body.intent === 'string' ? body.intent : null
  const manualReferralCode = typeof body.referralCode === 'string' ? body.referralCode.trim() : null
  const refCookieToken = request.cookies.get(REF_COOKIE_NAME)?.value?.trim() || null
  // BILL-012: Capture prior session before registration for Corner Case #3 personal_from_member identity link
  const priorSession = intent === 'personal_from_member'
    ? await getAuthSession().catch(() => null)
    : null

  const result = await registerPersonalUser({
    phone: typeof body.phone === 'string' ? body.phone : '',
    smsCode: typeof body.smsCode === 'string' ? body.smsCode : '',
    password: typeof body.password === 'string' ? body.password : null,
    inviteCode: null,
    intent,
    clientIp,
  })

  // BILL-012: Bind referral attribution on signup from lm_ref_ctx cookie or manual referralCode
  let attributionBound = false
  if (refCookieToken || manualReferralCode || intent === 'personal_from_member') {
    try {
      const bound = await bindAttributionOnSignup({
        newUserId: result.user.id,
        manualCode: manualReferralCode,
        cookieToken: refCookieToken,
        intent,
        previousSessionUserId: priorSession?.user?.actorId || priorSession?.user?.id || null,
        previousWorkspaceOwnerId: priorSession?.user?.workspaceOwnerId || priorSession?.user?.id || null,
      })
      attributionBound = bound.bound
    } catch (err) {
      logError('[RegisterPersonal] bindAttributionOnSignup failed (non-fatal)', err)
    }
  }

  const response = NextResponse.json({
    success: true,
    ...result,
    accessUnlocked: result.accessUnlocked,
    trialPointsGranted: result.trialPointsGranted,
    unlockedByCode: null,
    attributionBound,
  }, { status: 201 })

  // Corner Case #3: When a B2B team subaccount switches to register their own personal workspace,
  // explicitly clear lingering session cookies and referral cookies before client executes auto_signin.
  if (body.intent === 'personal_from_member') {
    for (const cookieName of [...SESSION_COOKIE_NAMES, REF_COOKIE_NAME]) {
      response.cookies.set(cookieName, '', { path: '/', maxAge: 0 })
    }
  }

  return response
})
