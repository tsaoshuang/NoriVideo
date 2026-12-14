'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Clock3, Copy, KeyRound, Pause, Play } from '@/components/ui/icons'
import {
  formatTrialDurationLabel,
  formatTrialDurationShort,
  toDatetimeLocalInput,
} from '@/components/invites/StudentAccessExpiryModal'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'
import { notify } from '@/lib/ui/feedback'

export interface FixedInviteCodeData {
  id: string
  code: string
  issuerType?: string
  issuerUserId?: string | null
  fixedOwnerUserId?: string | null
  label: string | null
  maxUses: number
  usedCount: number
  bonusPoints: number
  status: 'active' | 'disabled' | string
  expiresAt: string | null
  trialDurationHours?: number | null
  isExpired: boolean
  createdAt: string
  updatedAt?: string
}

interface FixedInviteCodeCardProps {
  fixedCode: FixedInviteCodeData | null | undefined
  canIssue: boolean
  locale: string
  loading?: boolean
  issuerQuota?: number | null
  issuerRemainingQuota?: number | null
  onUpdated: (nextFixedCode: FixedInviteCodeData) => void | Promise<void>
}

function formatExpiryDisplay(iso: string | null | undefined): string {
  if (!iso) return '永久有效'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '永久有效'
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function FixedInviteCodeCard({
  fixedCode,
  canIssue,
  locale,
  loading = false,
  issuerQuota,
  issuerRemainingQuota,
  onUpdated,
}: FixedInviteCodeCardProps) {
  const [saving, setSaving] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null)
  const [customDays, setCustomDays] = useState('')
  const [customTrialDays, setCustomTrialDays] = useState('')
  const [customDateTime, setCustomDateTime] = useState('')
  const [labelDraft, setLabelDraft] = useState('')
  const [inlineError, setInlineError] = useState('')
  const savingRef = useRef(false)

  useEffect(() => {
    setCustomDateTime(toDatetimeLocalInput(fixedCode?.expiresAt))
    setLabelDraft(fixedCode?.label || '')
    setCustomTrialDays('')
    setInlineError('')
  }, [fixedCode?.id, fixedCode?.expiresAt, fixedCode?.label, fixedCode?.trialDurationHours])

  const signupUrl = fixedCode
    ? `${typeof window !== 'undefined' ? window.location.origin : 'https://lanmiaoai.com'}/${locale}/auth/signup?code=${encodeURIComponent(fixedCode.code)}`
    : ''

  const handleCopy = async (kind: 'code' | 'link') => {
    if (!fixedCode) return
    const text = kind === 'link' ? signupUrl : fixedCode.code
    const ok = await copyTextToClipboard(text)
    if (ok) {
      setCopiedKey(kind)
      notify(kind === 'link' ? '专属邀请链接已复制' : `固定邀请码 ${fixedCode.code} 已复制`, 'success')
      window.setTimeout(() => setCopiedKey((cur) => (cur === kind ? null : cur)), 1800)
    } else {
      notify('复制失败，请手动选中复制', 'error')
    }
  }

  const patchFixedCode = async (payload: Record<string, unknown>, successMsg: string) => {
    if (savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    setInlineError('')
    try {
      const res = await apiFetch('/api/invites/codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新固定邀请码失败'))
      const data = (await res.json()) as { fixedCode?: FixedInviteCodeData }
      if (data.fixedCode) await onUpdated(data.fixedCode)
      notify(successMsg, 'success')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新固定邀请码失败'
      setInlineError(msg)
      notify(msg, 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const handleEnsureFixedCode = async () => {
    if (savingRef.current || saving) return
    savingRef.current = true
    setSaving(true)
    setInlineError('')
    try {
      const res = await apiFetch('/api/invites/codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1 }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '获取固定邀请码失败'))
      const data = (await res.json()) as { fixedCode?: FixedInviteCodeData; codes?: FixedInviteCodeData[] }
      const next = data.fixedCode || data.codes?.[0]
      if (next) await onUpdated(next)
      notify('固定邀请码已就绪', 'success')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '获取固定邀请码失败'
      setInlineError(msg)
      notify(msg, 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const handleCustomDaysApply = () => {
    const parsed = Number.parseInt(customDays.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
      setInlineError('请输入 1–3650 之间的有效天数。')
      return
    }
    setCustomDays('')
    void patchFixedCode({ expiresInDays: parsed }, `已设置有效期为 ${parsed} 天`)
  }

  const handleCustomTrialDaysApply = () => {
    const parsed = Number.parseInt(customTrialDays.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
      setInlineError('请输入 1–3650 之间的单人试用天数，若需永久请点击「永久有效」。')
      return
    }
    setCustomTrialDays('')
    void patchFixedCode({ trialDurationDays: parsed }, `已设被邀请人单人试用期限为 ${parsed} 天`)
  }

  const handleSaveCustomDate = (event: FormEvent) => {
    event.preventDefault()
    if (!customDateTime.trim()) {
      void patchFixedCode({ expiresAt: null }, '已设为永久有效')
      return
    }
    const target = new Date(customDateTime)
    if (Number.isNaN(target.getTime()) || target.getTime() <= Date.now()) {
      setInlineError('截止时间无效或早于当前时间。')
      return
    }
    void patchFixedCode({ expiresAt: target.toISOString() }, '已更新自定义到期时间')
  }

  if (!fixedCode) {
    return (
      <section className="rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-6" data-testid="fixed-invite-code-card">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-[16px] font-bold text-[var(--fos-text-1)]">我的专属固定邀请码</h2>
            <p className="mt-1 text-[12px] text-[var(--fos-text-3)]">
              {loading
                ? '正在加载您的固定邀请码...'
                : canIssue
                  ? '您当前尚未初始化固定邀请码，点击右侧按钮立即生成并开启有效期管理。'
                  : '当前账号发码权限已关闭且暂无固定邀请码记录。'}
            </p>
          </div>
          {canIssue && !loading ? (
            <button type="button" disabled={saving} onClick={() => void handleEnsureFixedCode()} className="fos-btn fos-btn-primary fos-btn-sm" data-testid="fixed-generate-init-btn">
              {saving ? '生成中…' : '立即生成固定邀请码'}
            </button>
          ) : null}
        </div>
      </section>
    )
  }

  const expired = Boolean(fixedCode.isExpired || (fixedCode.expiresAt && new Date(fixedCode.expiresAt).getTime() <= Date.now()))
  const hasFiniteIssuerQuota = typeof issuerQuota === 'number' && Number.isFinite(issuerQuota) && issuerQuota > 0
  const issuerQuotaExhausted = hasFiniteIssuerQuota && typeof issuerRemainingQuota === 'number' && issuerRemainingQuota <= 0
  const exhausted = (fixedCode.maxUses > 0 && fixedCode.usedCount >= fixedCode.maxUses) || issuerQuotaExhausted
  const isActive = fixedCode.status === 'active' && !expired && !exhausted
  const remainingUses = fixedCode.maxUses > 0
    ? Math.max(0, fixedCode.maxUses - fixedCode.usedCount)
    : hasFiniteIssuerQuota
      ? Math.max(0, issuerRemainingQuota ?? 0)
      : null

  const statusMeta = !canIssue
    ? { text: '只读 · 权限已关闭', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-200' }
    : fixedCode.status !== 'active'
      ? { text: '已停用', cls: 'border-white/20 bg-white/10 text-white/70' }
      : expired
        ? { text: '已过期', cls: 'border-rose-400/35 bg-rose-500/15 text-rose-200' }
        : exhausted
          ? { text: '名额已用完', cls: 'border-amber-400/30 bg-amber-500/10 text-amber-200' }
          : { text: '生效中', cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' }

  return (
    <section className="rounded-[18px] border border-[#e6c687]/35 bg-[var(--fos-bg-2)] p-6" data-testid="fixed-invite-code-card">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e6c687]/35 bg-[#e6c687]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#f3d99f]">
              <KeyRound size={12} aria-hidden="true" />专属固定邀请码（可多人复用）
            </span>
            <span data-testid="fixed-invite-status-badge" className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusMeta.cls}`}>
              {statusMeta.text}
            </span>
            <span className="rounded-full border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--fos-text-2)]">
              {fixedCode.maxUses === 0 && !hasFiniteIssuerQuota
                ? `已激活 ${fixedCode.usedCount} 户 · 不限次数`
                : fixedCode.maxUses > 0
                  ? `已激活 ${fixedCode.usedCount} / ${fixedCode.maxUses} 户（余 ${remainingUses}）`
                  : `总配额 ${issuerQuota} 户（余 ${remainingUses}）`}
            </span>
            <span className="rounded-full border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
              {fixedCode.bonusPoints > 0 ? `解锁赠 +${fixedCode.bonusPoints} 积分` : '解锁准入资格'}
            </span>
            <span
              data-testid="fixed-trial-duration-badge"
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                fixedCode.trialDurationHours != null && fixedCode.trialDurationHours > 0
                  ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                  : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              }`}
            >
              {formatTrialDurationLabel(fixedCode.trialDurationHours)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <code data-testid="fixed-invite-code-value" className="rounded-[12px] border border-[#e6c687]/30 bg-[var(--fos-bg-1)] px-4 py-2.5 font-mono text-[26px] font-bold tracking-[0.16em] text-[#f5dfae]">
              {fixedCode.code}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void handleCopy('code')} data-testid="fixed-copy-code-btn" className="fos-btn fos-btn-soft fos-btn-sm">
                {copiedKey === 'code' ? <Check size={13} className="mr-1 text-emerald-300" aria-hidden="true" /> : <Copy size={13} className="mr-1" aria-hidden="true" />}
                {copiedKey === 'code' ? '已复制邀请码' : '复制邀请码'}
              </button>
              <button type="button" onClick={() => void handleCopy('link')} data-testid="fixed-copy-link-btn" className="fos-btn fos-btn-primary fos-btn-sm">
                {copiedKey === 'link' ? <Check size={13} className="mr-1" aria-hidden="true" /> : <Copy size={13} className="mr-1" aria-hidden="true" />}
                {copiedKey === 'link' ? '已复制链接' : '复制专属邀请链接'}
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] px-3.5 py-2.5 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[var(--fos-text-3)]">专属邀请链接（打开即自动记忆并预填至准入弹窗）：</span>
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--fos-text-2)]">
                <Clock3 size={12} className={expired ? 'text-rose-300' : 'text-sky-300'} aria-hidden="true" />
                邀请码本身有效期至：{formatExpiryDisplay(fixedCode.expiresAt)} · 单人试用：{formatTrialDurationShort(fixedCode.trialDurationHours)}
              </span>
            </div>
            <div data-testid="fixed-invite-link-preview" className="select-all truncate font-mono text-[11.5px] text-sky-300" title={signupUrl}>
              {signupUrl}
            </div>
          </div>

          {!isActive && canIssue ? (
            <p className="text-[11.5px] text-amber-200/90">
              {fixedCode.status !== 'active'
                ? '当前固定邀请码已暂停，新学员暂无法使用；点击「恢复生效」即可重新启用。'
                : expired
                  ? '当前邀请码已过截止时间，请选择右侧新有效期（如 7 天 / 30 天 / 永久有效）立即恢复使用。'
                  : '当前邀请码已达可用名额上限，如需扩容请联系平台管理员调整配额。'}
            </p>
          ) : null}
        </div>

        {canIssue ? (
          <div className="w-full space-y-3 rounded-[14px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-4 lg:w-[400px] lg:shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--fos-text-1)]">有效期与状态控制</span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void patchFixedCode({ status: fixedCode.status === 'active' ? 'disabled' : 'active' }, fixedCode.status === 'active' ? '固定邀请码已停用' : '固定邀请码已恢复生效')}
                data-testid="fixed-toggle-status-btn"
                className={`fos-btn fos-btn-sm ${fixedCode.status === 'active' ? 'fos-btn-ghost text-rose-300' : 'fos-btn-primary'}`}
              >
                {fixedCode.status === 'active' ? <><Pause size={12} className="mr-1" aria-hidden="true" />停用此码</> : <><Play size={12} className="mr-1" aria-hidden="true" />恢复生效</>}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[var(--fos-text-3)]">邀请码本身有效期（过期后新学员不可使用此码）：</div>
              <div className="grid grid-cols-4 gap-1.5">
                <button type="button" disabled={saving} data-testid="fixed-preset-24h" onClick={() => void patchFixedCode({ expiresInHours: 24 }, '已设有效期为 24 小时')} className="fos-btn fos-btn-ghost fos-btn-sm justify-center px-1.5 text-[11px]">24小时</button>
                <button type="button" disabled={saving} data-testid="fixed-preset-7d" onClick={() => void patchFixedCode({ expiresInDays: 7 }, '已设有效期为 7 天')} className="fos-btn fos-btn-ghost fos-btn-sm justify-center px-1.5 text-[11px]">7天</button>
                <button type="button" disabled={saving} data-testid="fixed-preset-30d" onClick={() => void patchFixedCode({ expiresInDays: 30 }, '已设有效期为 30 天')} className="fos-btn fos-btn-ghost fos-btn-sm justify-center px-1.5 text-[11px]">30天</button>
                <button type="button" disabled={saving} data-testid="fixed-preset-permanent" onClick={() => void patchFixedCode({ expiresAt: null }, '已设为永久有效')} className="fos-btn fos-btn-ghost fos-btn-sm justify-center px-1.5 text-[11px]">永久有效</button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <input type="number" min={1} max={3650} value={customDays} disabled={saving} onChange={(e) => setCustomDays(e.target.value)} placeholder="自定义天数 (如 14)" aria-label="自定义有效天数" className="fos-input h-8 flex-1 text-[12px]" />
              <button type="button" disabled={saving || !customDays.trim()} onClick={handleCustomDaysApply} className="fos-btn fos-btn-soft fos-btn-sm shrink-0">按天数设置</button>
            </div>

            <form onSubmit={handleSaveCustomDate} className="flex items-center gap-1.5">
              <input type="datetime-local" value={customDateTime} disabled={saving} onChange={(e) => setCustomDateTime(e.target.value)} aria-label="自定义截止时间" className="fos-input h-8 flex-1 font-mono text-[11.5px]" />
              <button type="submit" disabled={saving} data-testid="fixed-save-expiry-btn" className="fos-btn fos-btn-soft fos-btn-sm shrink-0">{saving ? '保存中…' : '保存有效期'}</button>
            </form>

            <div className="space-y-2 border-t border-[var(--fos-border-soft)] pt-2.5" data-testid="fixed-trial-duration-panel">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-[var(--fos-text-1)]">被邀请人单人试用期限</span>
                <span className="font-mono text-[11px] text-sky-300">{formatTrialDurationShort(fixedCode.trialDurationHours)}</span>
              </div>
              <div className="text-[10.5px] text-[var(--fos-text-3)]">仅对新注册学员生效，独立于上方邀请码本身有效期。</div>
              <div className="grid grid-cols-5 gap-1">
                {([
                  { testId: 'fixed-trial-preset-24h', label: '24小时', hours: 24, payload: { trialDurationHours: 24 }, msg: '已设单人试用期限为 24 小时' },
                  { testId: 'fixed-trial-preset-3d', label: '3天', hours: 72, payload: { trialDurationDays: 3 }, msg: '已设单人试用期限为 3 天' },
                  { testId: 'fixed-trial-preset-7d', label: '7天', hours: 168, payload: { trialDurationDays: 7 }, msg: '已设单人试用期限为 7 天' },
                  { testId: 'fixed-trial-preset-30d', label: '30天', hours: 720, payload: { trialDurationDays: 30 }, msg: '已设单人试用期限为 30 天' },
                  { testId: 'fixed-trial-preset-permanent', label: '永久有效', hours: null, payload: { trialDurationHours: null }, msg: '已设被邀请人单人永久有效' },
                ] as const).map((opt) => {
                  const active = opt.hours === null
                    ? fixedCode.trialDurationHours == null || fixedCode.trialDurationHours <= 0
                    : fixedCode.trialDurationHours === opt.hours
                  return (
                    <button
                      key={opt.testId}
                      type="button"
                      disabled={saving}
                      data-testid={opt.testId}
                      onClick={() => void patchFixedCode(opt.payload, opt.msg)}
                      className={`fos-btn fos-btn-sm justify-center px-1 text-[10.5px] ${
                        active
                          ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]'
                          : 'fos-btn-ghost'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={customTrialDays}
                  disabled={saving}
                  onChange={(e) => setCustomTrialDays(e.target.value)}
                  placeholder="自定义单人试用天数 (1–3650)"
                  aria-label="自定义单人试用天数"
                  data-testid="fixed-trial-custom-days-input"
                  className="fos-input h-8 flex-1 text-[11.5px]"
                />
                <button
                  type="button"
                  disabled={saving || !customTrialDays.trim()}
                  onClick={handleCustomTrialDaysApply}
                  data-testid="fixed-trial-custom-days-btn"
                  className="fos-btn fos-btn-soft fos-btn-sm shrink-0"
                >
                  设试用天数
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 border-t border-[var(--fos-border-soft)] pt-2.5">
              <input type="text" maxLength={100} value={labelDraft} disabled={saving} onChange={(e) => setLabelDraft(e.target.value)} placeholder="备注标签（选填，如：第12期训练营）" aria-label="固定邀请码备注" className="fos-input h-8 flex-1 text-[12px]" />
              <button type="button" disabled={saving} onClick={() => void patchFixedCode({ label: labelDraft.trim() || null }, '已保存邀请码备注')} data-testid="fixed-save-label-btn" className="fos-btn fos-btn-ghost fos-btn-sm shrink-0">保存备注</button>
            </div>

            {inlineError ? <div role="alert" className="text-[11.5px] text-rose-300">{inlineError}</div> : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}
