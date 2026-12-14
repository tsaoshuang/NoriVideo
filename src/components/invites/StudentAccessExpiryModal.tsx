'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import { AppIcon, Clock3, ShieldCheck } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

export type InvitedStudentAccessStatus = 'permanent' | 'trial_active' | 'expiring_soon' | 'expired' | 'paid' | 'locked'
export type StudentAccessStatusFilter = 'all' | 'permanent' | 'trial_active' | 'expiring_soon' | 'expired' | 'paid'

export interface StudentAccessExpiryTarget {
  userId: string
  nicknameMasked: string
  phoneMasked?: string | null
  accessExpiresAt?: string | null
  accessStatus?: string
  membershipTier?: string
}

export interface StudentAccessExpiryModalProps {
  open: boolean
  target: StudentAccessExpiryTarget | null
  endpoint: string
  extraBody?: Record<string, unknown>
  onClose: () => void
  onUpdated: () => void | Promise<void>
}

export const STUDENT_ACCESS_FILTER_OPTIONS: ReadonlyArray<{ key: StudentAccessStatusFilter; label: string }> = [
  { key: 'all', label: '全部学员' },
  { key: 'permanent', label: '永久有效' },
  { key: 'trial_active', label: '试用期内' },
  { key: 'expiring_soon', label: '即将到期' },
  { key: 'expired', label: '已过期' },
  { key: 'paid', label: '已付费' },
]

const STATUS_BADGE_META: Record<InvitedStudentAccessStatus, { badgeText: string; badgeClass: string; detailText: string }> = {
  paid: { badgeText: '已付费会员', badgeClass: 'border-violet-400/35 bg-violet-500/15 text-violet-200', detailText: '会员有效' },
  locked: { badgeText: '未解锁', badgeClass: 'border-white/20 bg-white/10 text-white/60', detailText: '待激活' },
  permanent: { badgeText: '永久有效', badgeClass: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300', detailText: '不限时长' },
  expired: { badgeText: '已过期', badgeClass: 'border-rose-400/35 bg-rose-500/15 text-rose-200', detailText: '试用已结束' },
  expiring_soon: { badgeText: '即将到期', badgeClass: 'border-amber-400/35 bg-amber-500/15 text-amber-200', detailText: '3天内到期' },
  trial_active: { badgeText: '试用中', badgeClass: 'border-sky-400/35 bg-sky-500/15 text-sky-200', detailText: '限时试用' },
}

const DURATION_PRESETS = [
  { testId: 'student-expiry-preset-24h', label: '24小时', payload: { expiresInHours: 24 }, msg: '已设该学员使用期限为 24 小时' },
  { testId: 'student-expiry-preset-3d', label: '3天', payload: { expiresInDays: 3 }, msg: '已设该学员使用期限为 3 天' },
  { testId: 'student-expiry-preset-7d', label: '7天', payload: { expiresInDays: 7 }, msg: '已设该学员使用期限为 7 天' },
  { testId: 'student-expiry-preset-30d', label: '30天', payload: { expiresInDays: 30 }, msg: '已设该学员使用期限为 30 天' },
] as const

const pad2 = (n: number) => String(n).padStart(2, '0')

export function toDatetimeLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatAccessDeadline(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatTrialDurationShort(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours) || hours <= 0) return '永久有效'
  if (hours === 24) return '24小时'
  if (hours % 24 === 0) return `${hours / 24}天`
  return `${hours}小时`
}

export function formatTrialDurationLabel(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours) || hours <= 0) return '单人永久有效'
  return `单人试用 ${formatTrialDurationShort(hours)}`
}

export interface StudentAccessDisplayMeta {
  status: InvitedStudentAccessStatus
  badgeText: string
  badgeClass: string
  detailText: string
}

export function resolveStudentAccessMeta(
  account: { accessStatus?: string | null; accessExpiresAt?: string | null; membershipTier?: string | null },
  now = new Date(),
): StudentAccessDisplayMeta {
  const tier = (account.membershipTier || '').trim().toLowerCase()
  if ((tier && tier !== 'free') || account.accessStatus === 'paid') return { status: 'paid', ...STATUS_BADGE_META.paid }
  if (account.accessStatus === 'locked') return { status: 'locked', ...STATUS_BADGE_META.locked }
  if (account.accessStatus === 'permanent' || (!account.accessStatus && !account.accessExpiresAt)) {
    return { status: 'permanent', ...STATUS_BADGE_META.permanent }
  }
  if (account.accessExpiresAt) {
    const expMs = Date.parse(account.accessExpiresAt)
    const deadline = formatAccessDeadline(account.accessExpiresAt)
    const nowMs = now.getTime()
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { status: 'expired', ...STATUS_BADGE_META.expired, detailText: deadline ? `到期 ${deadline}` : '试用已结束' }
    }
    const daysLeft = Math.max(1, Math.ceil((expMs - nowMs) / 86_400_000))
    if (expMs - nowMs <= 3 * 86_400_000 || account.accessStatus === 'expiring_soon') {
      return { status: 'expiring_soon', ...STATUS_BADGE_META.expiring_soon, detailText: `剩 ${daysLeft} 天 / 到期 ${deadline}` }
    }
    return { status: 'trial_active', ...STATUS_BADGE_META.trial_active, badgeText: `试用中 · 剩 ${daysLeft} 天`, detailText: `到期 ${deadline}` }
  }
  if (account.accessStatus === 'expired' || account.accessStatus === 'expiring_soon' || account.accessStatus === 'trial_active') {
    return { status: account.accessStatus, ...STATUS_BADGE_META[account.accessStatus] }
  }
  return { status: 'permanent', ...STATUS_BADGE_META.permanent }
}

export function matchesStudentAccessFilter(
  account: { accessStatus?: string | null; accessExpiresAt?: string | null; membershipTier?: string | null },
  filter: StudentAccessStatusFilter,
): boolean {
  if (filter === 'all') return true
  const { status } = resolveStudentAccessMeta(account)
  return filter === 'trial_active' ? status === 'trial_active' || status === 'expiring_soon' : status === filter
}

export function StudentAccessExpiryModal({
  open,
  target,
  endpoint,
  extraBody,
  onClose,
  onUpdated,
}: StudentAccessExpiryModalProps) {
  const [customDays, setCustomDays] = useState('')
  const [customDateTime, setCustomDateTime] = useState('')
  const [saving, setSaving] = useState(false)
  const [inlineError, setInlineError] = useState('')
  const savingRef = useRef(false)

  useEffect(() => {
    if (!open || !target) return
    setCustomDays('')
    setCustomDateTime(toDatetimeLocalInput(target.accessExpiresAt))
    setInlineError('')
  }, [open, target])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !savingRef.current) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open || !target) return null
  const meta = resolveStudentAccessMeta(target)

  const submitAccessPatch = async (payload: Record<string, unknown>, successMsg: string) => {
    if (savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    setInlineError('')
    try {
      const res = await apiFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(extraBody || {}), ...payload }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新学员使用期限失败'))
      await onUpdated()
      notify(successMsg, 'success')
      onClose()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新学员使用期限失败'
      setInlineError(msg)
      notify(msg, 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const handleApplyCustomDays = () => {
    const parsed = Number.parseInt(customDays.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
      setInlineError('请输入 1–3650 之间的有效天数，若需永久请点击「设为永久」。')
      return
    }
    void submitAccessPatch({ expiresInDays: parsed }, `已设置该学员使用期限为 ${parsed} 天`)
  }

  const handleSubmitCustomDate = (event: FormEvent) => {
    event.preventDefault()
    if (!customDateTime.trim()) {
      setInlineError('请选择具体的到期日期时间，或直接点击「设为永久」。')
      return
    }
    const parsed = new Date(customDateTime)
    if (Number.isNaN(parsed.getTime())) {
      setInlineError('到期时间格式无效。')
      return
    }
    void submitAccessPatch({ expiresAt: parsed.toISOString() }, '已更新学员自定义到期时间')
  }

  return (
    <ViewportDialogLayer>
      <div
        className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-black/65 p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        data-testid="student-access-expiry-modal"
        onClick={(e) => {
          if (e.target === e.currentTarget && !saving) onClose()
        }}
      >
        <div className="my-auto w-full max-w-[460px] rounded-[16px] border border-[var(--fos-border-strong)] bg-[var(--fos-bg-3)] p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-[16px] font-bold text-[var(--fos-text-1)]">
                <Clock3 size={16} className="text-sky-300" aria-hidden="true" />
                <span>调整学员使用期限</span>
              </h3>
              <p className="mt-1 text-[12px] text-[var(--fos-text-3)]">
                <strong className="text-[var(--fos-text-1)]">{target.nicknameMasked}</strong>
                {target.phoneMasked ? ` · ${target.phoneMasked}` : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              aria-label="关闭"
              data-testid="student-expiry-close-btn"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fos-text-4)] hover:bg-[var(--fos-fill-mid)]"
            >
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-3.5 py-2.5 text-[12px]">
            <span className="text-[var(--fos-text-3)]">当前使用期限：</span>
            <div className="flex items-center gap-2">
              <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}>
                {meta.badgeText}
              </span>
              <span className="font-mono text-[11px] text-[var(--fos-text-3)]">{meta.detailText}</span>
            </div>
          </div>

          {meta.status === 'paid' ? (
            <div className="mt-3 rounded-[10px] border border-violet-400/25 bg-violet-500/10 px-3 py-2 text-[11.5px] text-violet-200">
              该学员当前为付费会员，会员有效期内不受试用期限制；下方设置将在恢复免费身份后生效。
            </div>
          ) : null}

          <div className="mt-4 space-y-3">
            <div>
              <div className="mb-1.5 text-[11.5px] text-[var(--fos-text-3)]">快捷续期 / 权限控制（从此刻起算）：</div>
              <div className="grid grid-cols-4 gap-1.5">
                {DURATION_PRESETS.map((preset) => (
                  <button
                    key={preset.testId}
                    type="button"
                    disabled={saving}
                    data-testid={preset.testId}
                    onClick={() => void submitAccessPatch(preset.payload, preset.msg)}
                    className="fos-btn fos-btn-soft fos-btn-sm justify-center px-2 text-[11.5px]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" disabled={saving} data-testid="student-expiry-preset-permanent" onClick={() => void submitAccessPatch({ permanent: true }, '已将该学员设为永久有效')} className="fos-btn fos-btn-primary fos-btn-sm justify-center">
                  <ShieldCheck size={13} className="mr-1" aria-hidden="true" />
                  设为永久
                </button>
                <button type="button" disabled={saving} data-testid="student-expiry-preset-expire-now" onClick={() => void submitAccessPatch({ action: 'expire_now' }, '已立即收回该学员试用权限')} className="fos-btn fos-btn-ghost fos-btn-sm justify-center border border-rose-400/30 text-rose-300 hover:bg-rose-500/15">
                  立即到期（收回试用）
                </button>
              </div>
            </div>

            <div className="border-t border-[var(--fos-border-soft)] pt-3">
              <div className="mb-1.5 text-[11.5px] text-[var(--fos-text-3)]">自定义天数（1–3650 天）：</div>
              <div className="flex items-center gap-2">
                <input type="number" min={1} max={3650} value={customDays} disabled={saving} onChange={(e) => setCustomDays(e.target.value)} placeholder="输入天数 (如 14)" aria-label="自定义试用天数" data-testid="student-expiry-custom-days-input" className="fos-input h-8 flex-1 text-[12px]" />
                <button type="button" disabled={saving || !customDays.trim()} onClick={handleApplyCustomDays} data-testid="student-expiry-apply-days-btn" className="fos-btn fos-btn-soft fos-btn-sm shrink-0">应用天数</button>
              </div>
            </div>

            <form onSubmit={handleSubmitCustomDate} className="border-t border-[var(--fos-border-soft)] pt-3">
              <div className="mb-1.5 text-[11.5px] text-[var(--fos-text-3)]">指定精准到期时间：</div>
              <div className="flex items-center gap-2">
                <input type="datetime-local" value={customDateTime} disabled={saving} onChange={(e) => setCustomDateTime(e.target.value)} aria-label="自定义到期时间" data-testid="student-expiry-datetime-input" className="fos-input h-8 flex-1 font-mono text-[11.5px]" />
                <button type="submit" disabled={saving} data-testid="student-expiry-save-date-btn" className="fos-btn fos-btn-soft fos-btn-sm shrink-0">{saving ? '保存中…' : '保存截止时间'}</button>
              </div>
            </form>

            {inlineError ? (
              <div role="alert" className="rounded-[8px] border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">{inlineError}</div>
            ) : null}
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
