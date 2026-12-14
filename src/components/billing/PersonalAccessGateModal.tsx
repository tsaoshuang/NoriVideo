'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { signOut, useSession } from 'next-auth/react'
import { useLocale } from 'next-intl'
import { usePathname, useRouter } from 'next/navigation'
import { NoriBrandMark } from '@/components/brand/NoriBrandMark'
import {
  AlertCircle,
  AppIcon,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Clock3,
  Film,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
} from '@/components/ui/icons'
import { notifyBalanceChanged } from '@/lib/billing/client'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { clearVideoPricingAnnouncementDismissal } from '@/lib/frameos/video-pricing-dismissal'

const BENEFITS = [
  { icon: Clapperboard, title: '电影级全流程创作台', desc: '编剧拆本 · 分镜推演 · 角色资产库 · 无限画布' },
  { icon: Film, title: '多顶配视频模型统一调度', desc: 'Seedance / Wan / Kling / Sora 等主流通道直连' },
  { icon: Sparkles, title: '激活即赠 300 体验积分', desc: '14 天有效，立即可完整跑通首支商业级短片' },
  { icon: ShieldCheck, title: '专属独立云端资产空间', desc: '私有资产隔离存储与 1080p 高清无损交付' },
] as const

function formatExpiryLabel(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function PersonalAccessGateModal() {
  const { data: session, status, update } = useSession()
  const pathname = usePathname() || ''
  const locale = useLocale()
  const router = useRouter()

  const [inviteCode, setInviteCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [payNoticeOpen, setPayNoticeOpen] = useState(false)
  const [unlockedSummary, setUnlockedSummary] = useState<{
    code: string | null
    points: number
  } | null>(null)
  const [dismissedAfterUnlock, setDismissedAfterUnlock] = useState(false)

  const inviteInputRef = useRef<HTMLInputElement>(null)
  const prefilledRef = useRef(false)

  const isExemptRoute =
    pathname.includes('/auth/')
    || pathname.includes('/admin')
    || pathname.includes('/join/')

  const shouldLock =
    !dismissedAfterUnlock
    && status === 'authenticated'
    && !isExemptRoute
    && session?.user?.accountLayer === 'personal_user'
    && session?.user?.accessUnlocked === false

  const rawExpiresAt = session?.user?.accessExpiresAt
  const expiresAtMs = typeof rawExpiresAt === 'string' ? Date.parse(rawExpiresAt) : NaN
  const isTrialExpired = Boolean(
    shouldLock
    && rawExpiresAt
    && (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()),
  )
  const expiredTimeLabel = isTrialExpired ? formatExpiryLabel(rawExpiresAt) : ''

  // Prefill invite code if user arrived via a referral/invite link prior to signup.
  useEffect(() => {
    if (!shouldLock) {
      prefilledRef.current = false
      return
    }
    if (prefilledRef.current) return
    prefilledRef.current = true
    try {
      const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
      const urlCode = params?.get('code') || params?.get('invite') || ''
      const prefill =
        urlCode
        || window.sessionStorage.getItem('lm_prefill_access_code')
        || window.localStorage.getItem('lm_prefill_access_code')
        || ''
      const normalized = prefill.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)
      if (normalized) {
        setInviteCode((cur) => cur || normalized)
      }
    } catch {
      // ignore storage errors
    }
  }, [shouldLock])

  // Lock page scroll & block Escape dismissal while gate is active.
  useEffect(() => {
    if (!shouldLock) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [shouldLock])

  if (!shouldLock) return null

  const handlePayClick = () => {
    setPayNoticeOpen(true)
    setError('')
    window.setTimeout(() => inviteInputRef.current?.focus(), 60)
  }

  const handleRefreshPermission = async () => {
    if (refreshing) return
    setRefreshing(true)
    setError('')
    try {
      const updated = await update()
      router.refresh()
      if (updated?.user?.accessUnlocked === false) {
        setError('权限尚未更新，请确认邀请人已延长使用期限或设为永久后重试。')
      }
    } catch {
      setError('刷新权限失败，请稍后重试。')
    } finally {
      setRefreshing(false)
    }
  }

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting || unlockedSummary) return
    const cleaned = inviteCode.trim().toUpperCase()
    if (cleaned.length < 4) {
      setError('请输入有效的专属邀请码。')
      inviteInputRef.current?.focus()
      return
    }

    setSubmitting(true)
    setError('')
    try {
      const response = await fetch('/api/auth/unlock-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: cleaned }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '邀请码无效或已失效，请核对后重试。'))
      }
      const data = (await response.json()) as {
        unlockedByCode?: string | null
        trialPointsGranted?: number
      }
      try {
        window.sessionStorage.removeItem('lm_prefill_access_code')
        window.localStorage.removeItem('lm_prefill_access_code')
      } catch {
        // ignore
      }
      setUnlockedSummary({
        code: data.unlockedByCode || cleaned,
        points: Number(data.trialPointsGranted || 0),
      })
      notifyBalanceChanged()
      await update()
      window.setTimeout(() => {
        setDismissedAfterUnlock(true)
        router.refresh()
      }, 900)
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证邀请码失败，请稍后重试。')
    } finally {
      setSubmitting(false)
    }
  }

  const phoneMasked = session?.user?.phoneMasked || session?.user?.name || ''
  const errorAlert = error ? (
    <div
      role="alert"
      data-testid="access-gate-error"
      className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200"
    >
      <AlertCircle size={14} className="mt-0.5 shrink-0 text-rose-300" aria-hidden="true" />
      <span>{error}</span>
    </div>
  ) : null

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto px-4 py-6 sm:px-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="personal-access-gate-title"
      data-testid="personal-access-gate-modal"
      style={{
        background:
          'radial-gradient(760px circle at 24% 16%, rgba(226, 189, 115, 0.14), transparent 58%), radial-gradient(620px circle at 82% 84%, rgba(124, 108, 246, 0.10), transparent 55%), rgba(5, 6, 10, 0.86)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
      }}
    >
      {/* Metallic champagne-gold outer hairline rim */}
      <div
        className="relative w-full max-w-[920px] rounded-[24px] p-[1px]"
        style={{
          background:
            'linear-gradient(140deg, rgba(243, 217, 160, 0.52) 0%, rgba(255, 255, 255, 0.12) 40%, rgba(212, 175, 106, 0.28) 100%)',
          boxShadow: '0 40px 120px rgba(0, 0, 0, 0.88), 0 0 60px rgba(218, 178, 102, 0.08)',
        }}
      >
        <div className="relative overflow-hidden rounded-[23px] bg-[#0a0b10] text-white">
          {/* Top specular hairline sheen */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px"
            style={{
              background:
                'linear-gradient(90deg, transparent 5%, rgba(246, 224, 173, 0.72) 48%, transparent 95%)',
            }}
          />
          {/* Subtle architectural ambient highlight */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full opacity-35 blur-3xl"
            style={{ background: 'radial-gradient(circle, rgba(229, 190, 116, 0.45), transparent 70%)' }}
          />

          <div className="relative grid grid-cols-1 md:grid-cols-12">
            {/* Left Showcase Panel */}
            <div className="flex flex-col justify-between border-b border-white/[0.07] p-6 sm:p-8 md:col-span-7 md:border-b-0 md:border-r">
              <div>
                {/* Brand & Prestige Pill */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <NoriBrandMark className="h-6 w-6" />
                    <span className="text-[13px] font-semibold tracking-[0.16em] text-white/90">
                      LANMIAO<span className="text-[#e6c687]">TV</span>
                    </span>
                  </div>
                  {isTrialExpired ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-[11px] font-medium tracking-[0.12em] text-amber-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />
                      TRIAL EXPIRED · 试用已到期
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e8c98a]/35 bg-[#e8c98a]/10 px-3 py-1 text-[11px] font-medium tracking-[0.12em] text-[#f0d59a]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#e8c98a]" />
                      PRIVATE ACCESS · 邀请准入制
                    </span>
                  )}
                </div>

                {/* Display Headline */}
                <h1
                  id="personal-access-gate-title"
                  className="mt-6 bg-gradient-to-b from-white via-[#faf3e3] to-[#d9c396] bg-clip-text text-[26px] font-semibold leading-[1.22] tracking-[-0.02em] text-transparent sm:text-[30px]"
                >
                  解锁电影级 AI 视频创作工作台
                </h1>
                <p className="mt-2.5 text-[13.5px] leading-relaxed text-white/60">
                  LanMiaoTV 当前面向受邀创作者开放全流程影视工作台。开通准入资格或填入专属邀请码，即刻进入工作区开始创作。
                </p>

                {/* Entitlement Grid */}
                <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {BENEFITS.map((item) => {
                    const Icon = item.icon
                    return (
                      <div key={item.title} className="rounded-xl border border-white/[0.06] bg-white/[0.025] p-3.5 transition-colors hover:border-[#e8c98a]/20 hover:bg-white/[0.04]">
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#e8c98a]/25 bg-[#e8c98a]/10 text-[#ebd097]">
                            <Icon size={14} strokeWidth={1.6} aria-hidden="true" />
                          </span>
                          <span className="text-[13px] font-semibold text-white/92">{item.title}</span>
                        </div>
                        <p className="mt-2 text-[11.5px] leading-relaxed text-white/52">{item.desc}</p>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Account Status & Sign-Out Footer */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4 text-[12px] text-white/48">
                <span className="truncate">
                  当前账号：<strong className="font-mono font-medium text-white/75">{phoneMasked}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    clearVideoPricingAnnouncementDismissal()
                    void signOut({ callbackUrl: `/${locale}/auth/signin` })
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[12px] font-medium text-white/70 transition-colors hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
                >
                  <AppIcon name="logout" className="h-3.5 w-3.5" />
                  <span>退出登录 / 切换账号</span>
                </button>
              </div>
            </div>

            {/* Right Pass + Invite Unlock Panel */}
            <div className="flex flex-col justify-between bg-gradient-to-b from-[#121119] via-[#0e0e14] to-[#0a0b10] p-6 sm:p-8 md:col-span-5">
              {/* ¥980 Luxury Pass Card */}
              <div
                className="relative overflow-hidden rounded-2xl border border-[#e8c98a]/28 p-5"
                style={{
                  background:
                    'linear-gradient(155deg, rgba(35, 29, 22, 0.92) 0%, rgba(18, 17, 25, 0.96) 52%, rgba(14, 15, 22, 0.98) 100%)',
                  boxShadow: 'inset 0 1px 0 rgba(248, 225, 173, 0.22)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium tracking-wide text-[#ecd093]">创作者尊享通行证</span>
                  <span className="rounded-full border border-[#e8c98a]/30 bg-[#e8c98a]/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#f3dca8]">官方准入版</span>
                </div>

                <div className="mt-4 flex items-baseline gap-1.5">
                  <span className="text-[20px] font-medium text-[#e6c687]">¥</span>
                  <span
                    className="bg-gradient-to-b from-[#fff8e6] via-[#f1d598] to-[#c99b49] bg-clip-text text-[46px] font-semibold leading-none tracking-[-0.03em] text-transparent tabular-nums"
                    data-testid="access-gate-price-980"
                  >980</span>
                  <span className="ml-1 text-[12px] text-white/55">/ 永久准入资格</span>
                </div>

                <p className="mt-2.5 text-[12px] leading-relaxed text-white/55">含全功能个人创作空间准入资格、首发体验积分与多模型调度权限。</p>

                <button
                  type="button"
                  onClick={handlePayClick}
                  data-testid="access-gate-pay-980-btn"
                  className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-[14px] font-semibold text-[#171106] transition-all hover:brightness-105 active:scale-[0.99]"
                  style={{
                    background: 'linear-gradient(135deg, #f6e2b3 0%, #e1ba6f 52%, #c99944 100%)',
                    boxShadow: '0 10px 28px rgba(212, 175, 106, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.45)',
                  }}
                >
                  <span>立即支付 ¥980 开通</span>
                  <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
                </button>

                {payNoticeOpen ? (
                  <div
                    role="status"
                    data-testid="access-gate-pay-notice"
                    className="mt-3 rounded-xl border border-[#e8c98a]/30 bg-[#e8c98a]/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-[#f5e1b6]"
                  >
                    {isTrialExpired
                      ? '当前处于内测邀请制阶段，¥980 在线直购通道暂未对外开放。请联系邀请人为您延长试用期限或设为永久，或联系官方商务开通资格。'
                      : '当前处于内测邀请制阶段，¥980 在线直购通道暂未对外开放。请在下方输入专属邀请码免费激活，或联系官方商务获取准入码。'}
                  </div>
                ) : null}
              </div>

              {/* Hairline Divider */}
              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-gradient-to-r from-transparent to-white/12" />
                <span className="text-[11px] font-medium tracking-[0.14em] text-white/45">
                  {isTrialExpired ? '试用权限已到期' : '或输入邀请码免费解锁'}
                </span>
                <div className="h-px flex-1 bg-gradient-to-l from-transparent to-white/12" />
              </div>

              {/* Expired Trial Notice or Invite Code Activation Form */}
              {isTrialExpired ? (
                <div className="space-y-3">
                  <div
                    role="alert"
                    data-testid="access-gate-expired-banner"
                    className="rounded-2xl border border-amber-400/35 bg-amber-500/10 p-4 text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-amber-200">
                        <Clock3 size={16} strokeWidth={1.8} className="shrink-0 text-amber-300" aria-hidden="true" />
                        <span>单人试用期限已到期</span>
                      </div>
                      {session?.user?.accessInviteCode ? (
                        <span className="rounded-md border border-amber-300/25 bg-amber-400/10 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                          {session.user.accessInviteCode}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-2 text-[12px] leading-relaxed text-amber-100/85">
                      {expiredTimeLabel
                        ? `您的邀请试用权限已于 ${expiredTimeLabel} 到期，可联系邀请人延长使用期限或设为永久，也可开通会员立即继续使用。`
                        : '您的邀请试用权限已到期，可联系邀请人延长使用期限或设为永久，也可开通会员立即继续使用。'}
                    </p>
                  </div>
                  {errorAlert}
                  <button
                    type="button"
                    onClick={() => void handleRefreshPermission()}
                    disabled={refreshing}
                    data-testid="access-gate-refresh-btn"
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white px-4 py-3 text-[13.5px] font-semibold text-[#0b0c12] transition-all hover:bg-[#f6ebd4] active:scale-[0.99] disabled:opacity-55"
                  >
                    {refreshing ? (
                      <><Loader2 size={15} className="animate-spin" aria-hidden="true" /><span>正在刷新权限…</span></>
                    ) : (
                      <><AppIcon name="refresh" className="h-4 w-4" /><span>我已续期，刷新权限</span></>
                    )}
                  </button>
                </div>
              ) : unlockedSummary ? (
                <div data-testid="access-gate-unlocked-banner" className="rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-4 text-center">
                  <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-300" strokeWidth={1.8} />
                  <p className="mt-2 text-[14px] font-semibold text-emerald-200">验证通过，工作台已激活</p>
                  <p className="mt-1 text-[12px] text-emerald-200/80">
                    {unlockedSummary.points > 0 ? `已为您发放 +${unlockedSummary.points} 体验积分，正在进入创作空间…` : '正在进入创作空间…'}
                  </p>
                </div>
              ) : (
                <form onSubmit={(e) => void handleUnlock(e)} className="space-y-3">
                  <div>
                    <label htmlFor="access-gate-invite-input" className="mb-1.5 block text-[12px] font-medium text-white/75">专属邀请码</label>
                    <div className="relative flex items-center">
                      <KeyRound size={15} strokeWidth={1.6} aria-hidden="true" className="pointer-events-none absolute left-3.5 text-[#e6c687]/75" />
                      <input
                        id="access-gate-invite-input"
                        ref={inviteInputRef}
                        data-testid="access-gate-invite-input"
                        type="text"
                        maxLength={32}
                        autoComplete="off"
                        spellCheck={false}
                        value={inviteCode}
                        onChange={(e) => {
                          setInviteCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
                          if (error) setError('')
                        }}
                        disabled={submitting}
                        placeholder="请输入专属邀请码（如 LM...）"
                        className="w-full rounded-xl border border-white/12 bg-white/[0.04] py-3 pl-10 pr-3.5 font-mono text-[13.5px] tracking-[0.12em] text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-white/35 focus:border-[#e8c98a]/60 focus:bg-white/[0.06] focus:outline-none"
                      />
                    </div>
                  </div>
                  {errorAlert}
                  <button
                    type="submit"
                    disabled={submitting}
                    data-testid="access-gate-unlock-submit"
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white px-4 py-3 text-[13.5px] font-semibold text-[#0b0c12] transition-all hover:bg-[#f6ebd4] active:scale-[0.99] disabled:opacity-55"
                  >
                    {submitting ? (
                      <><Loader2 size={15} className="animate-spin" aria-hidden="true" /><span>正在验证邀请码…</span></>
                    ) : (
                      <><span>验证邀请码并开始使用</span><ArrowRight size={15} strokeWidth={2} aria-hidden="true" /></>
                    )}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
