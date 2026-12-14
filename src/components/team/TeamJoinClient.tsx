'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { signIn } from 'next-auth/react'
import { useLocale } from 'next-intl'
import { Link } from '@/i18n/navigation'
import { FosAuthShell } from '@/components/frameos/FosAuthShell'
import { AlertCircle, ArrowRight, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, UserRound } from '@/components/ui/icons'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { clearVideoPricingAnnouncementDismissal } from '@/lib/frameos/video-pricing-dismissal'

interface TeamInvitePreview {
  valid: boolean
  code: string
  displayCode?: string
  teamName?: string
  label?: string
  remainingSeats?: number
  remainingUses?: number
  expiresAt?: string | null
  reason?: string
}

export function TeamJoinClient({ initialCode = '' }: { initialCode?: string }) {
  const locale = useLocale()
  const [code, setCode] = useState(initialCode.trim().toUpperCase())
  const [preview, setPreview] = useState<TeamInvitePreview | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const trimmed = code.trim()
    if (trimmed.length < 8) {
      setPreview(null)
      return
    }
    let active = true
    setLoadingPreview(true)
    const timer = window.setTimeout(() => {
      void fetch(`/api/team/invite-codes/preview?code=${encodeURIComponent(trimmed)}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: TeamInvitePreview | null) => {
          if (active && data) setPreview(data)
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoadingPreview(false)
        })
    }, 180)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [code])

  const handleJoin = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      const response = await fetch('/api/team/invite-codes/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code.trim(),
          username: username.trim(),
          password,
        }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '加入团队失败，请检查邀请码与账号信息。'))
      }

      const signInResult = await signIn('credentials', {
        name: username.trim(),
        password,
        redirect: false,
      })

      if (signInResult?.error || !signInResult?.ok) {
        window.location.href = `/${locale}/auth/signin`
        return
      }

      clearVideoPricingAnnouncementDismissal()
      window.location.href = `/${locale}/works`
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入团队失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <FosAuthShell
      title="受邀加入团队工作区"
      subtitle="输入团队管理员发送的 T 开头邀请码，自主设置成员账号和密码，立即加入协作。"
      footer={(
        <span>
          已有工作区账号？{' '}
          <Link href={{ pathname: '/auth/signin' }} className="underline">
            直接登录
          </Link>
        </span>
      )}
    >
      <form onSubmit={(e) => void handleJoin(e)} className="nori-auth-form" aria-busy={submitting}>
        <div className="nori-auth-field">
          <label htmlFor="team-invite-code">团队邀请码（T 开头）</label>
          <div className="nori-auth-input-wrap">
            <ShieldCheck className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
            <input
              id="team-invite-code"
              type="text"
              maxLength={16}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
              disabled={submitting}
              placeholder="例如 T-ABCD-234"
            />
          </div>
          {loadingPreview ? (
            <p className="mt-1.5 text-[12px] text-white/50">正在核验邀请码…</p>
          ) : preview?.valid ? (
            <p className="mt-1.5 text-[12px] text-emerald-400" data-testid="team-join-preview-valid">
              将加入团队「<strong>{preview.teamName}</strong>」· 当前剩余 {preview.remainingSeats} 个可用席位
            </p>
          ) : preview && !preview.valid ? (
            <p className="mt-1.5 text-[12px] text-amber-300" data-testid="team-join-preview-invalid">
              {preview.reason || '邀请码无效'}
            </p>
          ) : null}
        </div>

        <div className="nori-auth-field">
          <label htmlFor="team-member-username">设置登录账号</label>
          <div className="nori-auth-input-wrap">
            <UserRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
            <input
              id="team-member-username"
              type="text"
              minLength={2}
              maxLength={64}
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              placeholder="2-64 位用户名（用于后续登录）"
            />
          </div>
        </div>

        <div className="nori-auth-field">
          <label htmlFor="team-member-password">设置登录密码</label>
          <div className="nori-auth-input-wrap">
            <KeyRound className="nori-auth-input-icon" strokeWidth={1.5} aria-hidden="true" />
            <input
              id="team-member-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              placeholder="至少 8 位密码"
            />
            <button
              type="button"
              className="nori-auth-password-toggle"
              disabled={submitting}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? <EyeOff size={16} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.5} aria-hidden="true" />}
            </button>
          </div>
        </div>

        {error ? (
          <div className="nori-auth-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={submitting || (preview !== null && !preview.valid)}
          className="nori-auth-submit"
          data-testid="team-join-submit"
        >
          <span>{submitting ? '正在加入团队…' : '创建成员账号并加入团队'}</span>
          {submitting ? <Loader2 size={16} className="nori-auth-spinner" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
        </button>
      </form>
    </FosAuthShell>
  )
}
