'use client'

import { useEffect, useRef, useState } from 'react'
import { getSession, signIn } from 'next-auth/react'
import { useLocale, useTranslations } from 'next-intl'
import { FosAuthShell } from '@/components/frameos/FosAuthShell'
import { Link } from '@/i18n/navigation'
import { SURFACE_LOGIN_ERRORS } from '@/lib/app-surface'
import { AlertCircle, ArrowRight, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, UserRound } from '@/components/ui/icons'
import { AuthHelpButton } from '@/components/frameos/auth/AuthHelpButton'
import { PersonalPassword } from '@/components/account/PersonalPassword'
import { SliderCaptchaModal } from '@/components/auth/SliderCaptchaModal'
import { clearVideoPricingAnnouncementDismissal } from '@/lib/frameos/video-pricing-dismissal'

const PREFILL_ACCESS_CODE_STORAGE_KEY = 'lm_prefill_access_code'

function normalizeCodeParam(raw: string | null | undefined): string {
  return (raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
}

export default function SignIn() {
  const [loginTab, setLoginTab] = useState<'password' | 'phone_sms'>('password')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [phone, setPhone] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [smsCountdown, setSmsCountdown] = useState(0)
  const [smsSandboxHint, setSmsSandboxHint] = useState('')
  const [sendingSms, setSendingSms] = useState(false)
  const [captchaOpen, setCaptchaOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const [signupQuery, setSignupQuery] = useState<Record<string, string> | undefined>(undefined)
  const submitting = useRef(false)
  const usernameInput = useRef<HTMLInputElement>(null)
  const phoneInput = useRef<HTMLInputElement>(null)
  const smsInput = useRef<HTMLInputElement>(null)
  const locale = useLocale()
  const english = locale === 'en'
  const t = useTranslations('auth')
  const isValidChinaPhone = /^1[3-9]\d{9}$/.test(phone)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    let accessCode = normalizeCodeParam(params.get('code') || params.get('invite'))
    if (accessCode) {
      try {
        window.sessionStorage.setItem(PREFILL_ACCESS_CODE_STORAGE_KEY, accessCode)
      } catch {
        // ignore storage errors
      }
      try {
        window.localStorage.setItem(PREFILL_ACCESS_CODE_STORAGE_KEY, accessCode)
      } catch {
        // ignore storage errors
      }
    } else {
      try {
        accessCode = normalizeCodeParam(
          window.sessionStorage.getItem(PREFILL_ACCESS_CODE_STORAGE_KEY)
          || window.localStorage.getItem(PREFILL_ACCESS_CODE_STORAGE_KEY),
        )
      } catch {
        // ignore storage errors
      }
    }

    const nextQuery: Record<string, string> = {}
    if (accessCode) nextQuery.code = accessCode
    const refParam = normalizeCodeParam(params.get('ref'))
    const sParam = normalizeCodeParam(params.get('s'))
    const intentParam = (params.get('intent') || '').trim()
    if (refParam) nextQuery.ref = refParam
    else if (sParam) nextQuery.s = sParam
    if (intentParam) nextQuery.intent = intentParam
    if (Object.keys(nextQuery).length > 0) {
      setSignupQuery(nextQuery)
    }
  }, [])

  useEffect(() => {
    if (smsCountdown <= 0) return
    const timer = window.setInterval(() => {
      setSmsCountdown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [smsCountdown])

  const sendLoginSmsWithTicket = async (captchaTicket: string) => {
    setCaptchaOpen(false)
    if (sendingSms || smsCountdown > 0) return
    setSendingSms(true)
    setError('')
    try {
      const response = await fetch('/api/auth/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, purpose: 'login', captchaTicket }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        cooldownSec?: number
        sandboxPreviewCode?: string
        message?: string
        error?: { message?: string }
      }
      if (!response.ok) {
        throw new Error(payload.error?.message || payload.message || '验证码发送失败。')
      }
      setSmsCountdown(payload.cooldownSec || 60)
      if (payload.sandboxPreviewCode) {
        setSmsSandboxHint(payload.sandboxPreviewCode)
        setSmsCode(payload.sandboxPreviewCode)
      }
      window.setTimeout(() => smsInput.current?.focus(), 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码发送失败。')
    } finally {
      setSendingSms(false)
    }
  }

  const handleSendLoginSms = () => {
    if (sendingSms || smsCountdown > 0) return
    if (!isValidChinaPhone) {
      setError(english ? 'Please enter a valid 11-digit China mobile number.' : '请输入有效的 11 位中国大陆手机号。')
      phoneInput.current?.focus()
      return
    }
    setError('')
    setCaptchaOpen(true)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitting.current) return
    if (loginTab === 'password' && !username.trim()) {
      setError(english ? 'Please enter your phone number or account name.' : '请输入手机号或工作账号，不能只填写空格。')
      usernameInput.current?.focus()
      return
    }
    if (loginTab === 'phone_sms' && (!phone.trim() || !smsCode.trim())) {
      setError(english ? 'Please enter mobile phone and verification code.' : '请输入手机号与 6 位短信验证码。')
      return
    }
    submitting.current = true
    setLoading(true)
    setError('')

    try {
      const result = loginTab === 'phone_sms'
        ? await signIn('credentials', {
            loginType: 'phone_sms',
            phone: phone.trim(),
            smsCode: smsCode.trim(),
            redirect: false,
          })
        : await signIn('credentials', {
            username: username.trim(),
            password,
            redirect: false,
          })

      if ((result?.status || 0) >= 500) {
        setError(english ? 'The sign-in service is temporarily unavailable. Please try again shortly; your credentials may be correct.' : '登录服务暂时异常，请稍后重试；账号密码未必有误。')
      } else if (result?.error === 'RateLimited') {
        setError(t('rateLimited'))
      } else if (result?.error === SURFACE_LOGIN_ERRORS.adminRequired || result?.error === 'ADMIN_SURFACE_FORBIDDEN') {
        setError(english ? 'Platform admins must sign in via the separate admin portal.' : '账号有效，请前往平台独立管理后台登录。')
      } else if (result?.error || !result?.ok) {
        setError(loginTab === 'phone_sms' ? (english ? 'Invalid phone or verification code.' : '手机号未注册或验证码不正确，可点击下方免费开通个人版。') : t('loginFailed'))
      } else {
        const session = await getSession()
        clearVideoPricingAnnouncementDismissal()
        window.location.href = session?.user?.passwordChangeRequired
          ? `/${locale}/auth/change-password`
          : session?.user?.role === 'super_admin'
            ? `/${locale}/admin/accounts`
            : `/${locale}/works`
      }
    } catch {
      setError(t('loginError'))
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  return (
    <FosAuthShell
      title={t('welcomeBack')}
      subtitle={english ? 'Your next story starts in your workspace.' : '登录你的工作区，继续下一段好故事。'}
      footer={(
        <span>
          {english ? 'No personal workspace yet?' : '还没有个人账号？'}{' '}
          <Link href={signupQuery ? { pathname: '/auth/signup', query: signupQuery } : { pathname: '/auth/signup' }} className="underline">
            {english ? 'Register personal account' : '手机号注册账号'}
          </Link>
        </span>
      )}
    >
      <div className="nori-auth-tabs" data-active={loginTab} role="tablist" aria-label={english ? 'Sign-in method' : '登录方式'}>
        <span className="nori-auth-tabs-thumb" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={loginTab === 'password'}
          onClick={() => { setLoginTab('password'); setError('') }}
          className={`nori-auth-tab${loginTab === 'password' ? ' is-active' : ''}`}
        >
          {english ? 'Password Sign-In' : '密码登录'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={loginTab === 'phone_sms'}
          onClick={() => {
            setLoginTab('phone_sms')
            setError('')
            window.setTimeout(() => phoneInput.current?.focus(), 0)
          }}
          className={`nori-auth-tab${loginTab === 'phone_sms' ? ' is-active' : ''}`}
        >
          {english ? 'SMS Code' : '手机验证码登录'}
        </button>
      </div>

      <form onSubmit={handleSubmit} className="nori-auth-form" aria-busy={loading} aria-describedby={error ? 'nori-signin-error' : undefined}>
        {loginTab === 'password' ? (
          <>
            <div className="nori-auth-field">
              <label htmlFor="username">{english ? 'Phone / Account' : '手机号 / 工作账号'}</label>
              <div className="nori-auth-input-wrap">
                <UserRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
                <input
                  id="username"
                  ref={usernameInput}
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                  disabled={loading}
                  placeholder={english ? 'Enter mobile number or account name' : '请输入手机号或工作账号'}
                />
              </div>
            </div>
            <div className="nori-auth-field">
              <div className="lm-password-label">
                <label htmlFor="password">{t('password')}</label>
                <PersonalPassword recovery initialPhone={username} onRecovered={(value) => {
                  setUsername(value)
                  setPassword('')
                  setShowPassword(false)
                  setError('')
                }} />
              </div>
              <div className="nori-auth-input-wrap">
                <KeyRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => setCapsLock(event.getModifierState('CapsLock'))}
                  onKeyUp={(event) => setCapsLock(event.getModifierState('CapsLock'))}
                  onBlur={() => setCapsLock(false)}
                  required
                  disabled={loading}
                  aria-describedby={capsLock ? 'nori-caps-lock-hint' : undefined}
                  placeholder={t('passwordPlaceholder')}
                />
                <button type="button" className="nori-auth-password-toggle" disabled={loading} aria-label={english ? showPassword ? 'Hide password' : 'Show password' : showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>
                  {showPassword ? <EyeOff size={16} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.5} aria-hidden="true" />}
                </button>
              </div>
              {capsLock ? <p id="nori-caps-lock-hint" className="nori-auth-caps-lock" role="status">{english ? 'Caps Lock is on.' : '大写锁定已开启，请注意密码大小写。'}</p> : null}
            </div>
          </>
        ) : (
          <>
            <div className="nori-auth-field">
              <label htmlFor="signin-phone">{english ? 'Mobile Phone' : '手机号'}</label>
              <div className="nori-auth-input-wrap">
                <UserRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
                <input
                  id="signin-phone"
                  ref={phoneInput}
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  maxLength={11}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))}
                  required
                  disabled={loading}
                  placeholder={english ? '11-digit mobile number' : '请输入已注册的 11 位手机号'}
                />
              </div>
            </div>
            <div className="nori-auth-field">
              <label htmlFor="signin-sms">{english ? 'SMS Code' : '短信验证码'}</label>
              <div className="flex gap-2">
                <div className="nori-auth-input-wrap flex-1">
                  <KeyRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
                  <input
                    id="signin-sms"
                    ref={smsInput}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={smsCode}
                    onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                    disabled={loading}
                    placeholder={english ? '6-digit code' : '6 位数字验证码'}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleSendLoginSms()}
                  disabled={sendingSms || smsCountdown > 0 || loading || !isValidChinaPhone}
                  className="nori-auth-submit"
                  style={{ width: 'auto', minWidth: 112, paddingInline: 12, marginTop: 0, fontSize: 12 }}
                >
                  {sendingSms ? '发送中...' : smsCountdown > 0 ? `${smsCountdown}s` : '获取验证码'}
                </button>
              </div>
              {smsSandboxHint ? (
                <p className="mt-1.5 text-[12px] text-emerald-400">
                  沙箱验证码：<strong className="font-mono">{smsSandboxHint}</strong>（已自动填入）
                </p>
              ) : null}
            </div>
          </>
        )}
        <div className="nori-auth-form-info">
          <ShieldCheck size={12} strokeWidth={1.5} aria-hidden="true" />
          <span>{loginTab === 'phone_sms' ? (english ? 'Personal SMS access' : '个人创作空间安全登录') : (english ? 'Phone or team account password' : '支持手机号或工作账号密码登录')}</span>
          <AuthHelpButton label={english ? 'Need help?' : '遇到登录问题？'} />
        </div>
        {error ? <div id="nori-signin-error" className="nori-auth-error" role="alert"><AlertCircle size={14} aria-hidden="true" /><span>{error}</span></div> : null}
        <button type="submit" disabled={loading} className="nori-auth-submit">
          <span>{loading ? t('loginButtonLoading') : english ? 'Enter your workspace' : '进入创作工作台'}</span>
          {loading ? <Loader2 size={16} className="nori-auth-spinner" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
        </button>
        <div className="mt-2 flex items-center justify-center gap-2 text-[12px]">
          <Link className="text-[var(--workspace-accent)] underline hover:text-[var(--workspace-text)]" href={signupQuery ? { pathname: '/auth/signup', query: signupQuery } : { pathname: '/auth/signup' }}>
            {english ? 'Register personal account' : '手机号注册账号'}
          </Link>
        </div>
      </form>
      <SliderCaptchaModal
        open={captchaOpen}
        purpose="login"
        english={english}
        onClose={() => setCaptchaOpen(false)}
        onSuccess={(ticket) => void sendLoginSmsWithTicket(ticket)}
      />
    </FosAuthShell>
  )
}
