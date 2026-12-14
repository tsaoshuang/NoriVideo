'use client'

import { useEffect, useRef, useState } from 'react'
import { signIn } from 'next-auth/react'
import { useLocale } from 'next-intl'
import { FosAuthShell } from '@/components/frameos/FosAuthShell'
import { Link } from '@/i18n/navigation'
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  UserRound,
} from '@/components/ui/icons'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { SliderCaptchaModal } from '@/components/auth/SliderCaptchaModal'
import { clearVideoPricingAnnouncementDismissal } from '@/lib/frameos/video-pricing-dismissal'

export default function SignUpPersonalPage() {
  const locale = useLocale()
  const english = locale === 'en'

  const [phone, setPhone] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [password, setPassword] = useState('')
  const [referralCode, setReferralCode] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [intent, setIntent] = useState('')
  const [signinQuery, setSigninQuery] = useState<Record<string, string> | undefined>(undefined)
  const [countdown, setCountdown] = useState(0)
  const [sandboxHint, setSandboxHint] = useState('')
  const [sending, setSending] = useState(false)
  const [captchaOpen, setCaptchaOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const lockRef = useRef(false)
  const phoneInputRef = useRef<HTMLInputElement>(null)
  const smsInputRef = useRef<HTMLInputElement>(null)
  const isValidChinaPhone = /^1[3-9]\d{9}$/.test(phone)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const intentParam = (params.get('intent') || '').trim()
    if (intentParam) setIntent(intentParam)
    // Preserve optional invite link query ONLY for post-signup 980 access gate modal (never submitted at signup)
    const accessCodeParam = (params.get('code') || params.get('invite') || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 32)
    if (accessCodeParam) {
      try {
        window.sessionStorage.setItem('lm_prefill_access_code', accessCodeParam)
      } catch {
        // ignore storage errors
      }
      try {
        window.localStorage.setItem('lm_prefill_access_code', accessCodeParam)
      } catch {
        // ignore storage errors
      }
    }
    const refParam = (params.get('ref') || params.get('s') || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 32)
    if (refParam) {
      setReferralCode(refParam)
      void fetch('/api/referral/touch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: refParam }),
      }).catch(() => undefined)
    }
    const nextSigninQuery: Record<string, string> = {}
    if (accessCodeParam) nextSigninQuery.code = accessCodeParam
    if (refParam) nextSigninQuery.ref = refParam
    if (intentParam) nextSigninQuery.intent = intentParam
    if (Object.keys(nextSigninQuery).length > 0) {
      setSigninQuery(nextSigninQuery)
    }
  }, [])

  useEffect(() => {
    if (countdown <= 0) return
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [countdown])

  const sendCodeWithTicket = async (captchaTicket: string) => {
    setCaptchaOpen(false)
    if (sending || countdown > 0) return
    setError('')
    setSending(true)
    try {
      const response = await fetch('/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, purpose: 'register', captchaTicket }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, english ? 'Failed to send verification code.' : '验证码发送失败，请检查手机号。'))
      }
      const data = (await response.json()) as { cooldownSec?: number; sandboxPreviewCode?: string }
      setCountdown(data.cooldownSec || 60)
      if (data.sandboxPreviewCode) {
        setSandboxHint(data.sandboxPreviewCode)
        setSmsCode(data.sandboxPreviewCode)
      }
      window.setTimeout(() => smsInputRef.current?.focus(), 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码发送失败。')
    } finally {
      setSending(false)
    }
  }

  const sendCode = () => {
    if (sending || countdown > 0) return
    if (!isValidChinaPhone) {
      setError(english ? 'Please enter a valid 11-digit China mobile number.' : '请输入有效的 11 位中国大陆手机号。')
      phoneInputRef.current?.focus()
      return
    }
    setError('')
    setCaptchaOpen(true)
  }

  const handleRegister = async (event: React.FormEvent) => {
    event.preventDefault()
    if (lockRef.current) return
    if (password.length > 0 && (password.length < 8 || password.length > 128)) {
      setError(
        english
          ? 'Password must be 8–128 characters (or leave it blank to use SMS sign-in).'
          : '登录密码长度需为 8–128 个字符，如暂不设置可留空。',
      )
      return
    }

    lockRef.current = true
    setSubmitting(true)
    setError('')

    try {
      const response = await fetch('/api/auth/register-personal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: phone.trim(),
          smsCode: smsCode.trim(),
          password: password || undefined,
          referralCode: referralCode || undefined,
          intent: intent || undefined,
        }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, english ? 'Sign-up failed.' : '注册失败，请检查验证码后重试。'))
      }
      const data = (await response.json()) as { autoSignInToken?: string }
      if (!data.autoSignInToken) {
        throw new Error('注册成功，请前往登录页使用手机号登录。')
      }

      const signInResult = await signIn('credentials', {
        loginType: 'auto_signin',
        token: data.autoSignInToken,
        redirect: false,
      })

      if (signInResult?.error || !signInResult?.ok) {
        window.location.href = `/${locale}/auth/signin`
        return
      }

      clearVideoPricingAnnouncementDismissal()
      window.location.href = `/${locale}/works`
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败，请稍后重试。')
    } finally {
      lockRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <FosAuthShell
      title={english ? 'Create Creator Account' : '注册 LanMiaoTV 个人账号'}
      subtitle={english
        ? 'Verify your phone to create your account. Enter your exclusive invite code after signing in to unlock workspace access.'
        : '使用手机号验证完成注册；登录后可在准入弹窗中输入专属邀请码解锁创作空间。'}
      footer={(
        <span>
          {english ? 'Already have an account?' : '已有账号？'}{' '}
          <Link href={signinQuery ? { pathname: '/auth/signin', query: signinQuery } : { pathname: '/auth/signin' }} className="underline">
            {english ? 'Sign in' : '返回登录'}
          </Link>
        </span>
      )}
    >
      <form onSubmit={handleRegister} className="nori-auth-form" aria-busy={submitting}>
        <div className="nori-auth-field">
          <label htmlFor="personal-phone">{english ? 'Mobile Phone' : '手机号'}</label>
          <div className="nori-auth-input-wrap">
            <UserRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
            <input
              id="personal-phone"
              ref={phoneInputRef}
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              maxLength={11}
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
              required
              disabled={submitting}
              placeholder={english ? '11-digit China mobile number' : '请输入 11 位中国大陆手机号'}
            />
          </div>
        </div>

        <div className="nori-auth-field">
          <label htmlFor="personal-sms">{english ? 'SMS Verification Code' : '短信验证码'}</label>
          <div className="flex gap-2">
            <div className="nori-auth-input-wrap flex-1">
              <KeyRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
              <input
                id="personal-sms"
                ref={smsInputRef}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={smsCode}
                onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                disabled={submitting}
                placeholder={english ? '6-digit code' : '6 位数字验证码'}
              />
            </div>
            <button
              type="button"
              onClick={() => void sendCode()}
              disabled={sending || countdown > 0 || submitting || !isValidChinaPhone}
              className="nori-auth-submit"
              style={{ width: 'auto', minWidth: 118, paddingInline: 14, marginTop: 0, fontSize: 13 }}
            >
              {sending ? '发送中...' : countdown > 0 ? `${countdown}s 后重发` : '获取验证码'}
            </button>
          </div>
          {sandboxHint ? (
            <p className="mt-1.5 text-[12px] text-emerald-400">
              测试沙箱验证码：<strong className="font-mono">{sandboxHint}</strong>（已自动填入）
            </p>
          ) : null}
        </div>

        <div className="nori-auth-field">
          <label htmlFor="personal-password">
            {english ? 'Set Login Password (Optional)' : '设置登录密码（选填）'}
          </label>
          <div className="nori-auth-input-wrap">
            <KeyRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
            <input
              id="personal-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              placeholder={english ? '8–128 chars (for phone + password sign-in)' : '8–128 位，设置后可用手机号+密码直接登录'}
            />
            <button
              type="button"
              className="nori-auth-password-toggle"
              disabled={submitting}
              aria-label={english ? (showPassword ? 'Hide password' : 'Show password') : (showPassword ? '隐藏密码' : '显示密码')}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((value) => !value)}
            >
              {showPassword ? <EyeOff size={16} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="nori-auth-form-info">
          <ShieldCheck size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>
            {english
              ? 'No invite code needed at sign-up · Unlock workspace access with your invite code after signing in'
              : '注册无需填写邀请码 · 登录后在准入弹窗中输入专属邀请码即可激活'}
          </span>
        </div>

        {error ? (
          <div className="nori-auth-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <button type="submit" disabled={submitting} className="nori-auth-submit" data-testid="personal-signup-submit">
          <span>{submitting ? '正在创建账号...' : '完成注册并进入'}</span>
          {submitting ? <Loader2 size={16} className="nori-auth-spinner" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
        </button>
      </form>
      <SliderCaptchaModal
        open={captchaOpen}
        purpose="register"
        english={english}
        onClose={() => setCaptchaOpen(false)}
        onSuccess={(ticket) => void sendCodeWithTicket(ticket)}
      />
    </FosAuthShell>
  )
}
