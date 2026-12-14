'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import {
  MAX_WORKFLOW_CONCURRENCY,
  MIN_WORKFLOW_CONCURRENCY,
  normalizeUserConcurrencyCap,
  normalizeUserConcurrencyPolicy,
  normalizeWorkflowConcurrencyValueWithCap,
  type ConcurrencyPresetKey,
  type UserConcurrencyPolicy,
} from '@/lib/workflow-concurrency'

export type ConcurrencyAccountType = 'personal' | 'manager' | 'subaccount'

export interface AccountConcurrencyTarget {
  id: string
  username: string
  role?: string
  roleLabel?: string | null
  accountType?: ConcurrencyAccountType
  managerName?: string | null
  concurrency: UserConcurrencyPolicy
}
export interface AccountConcurrencyModalProps {
  open: boolean
  target: AccountConcurrencyTarget | null
  onClose: () => void
  onSaved: (updatedPolicy: UserConcurrencyPolicy) => void
}
const ACCOUNT_TYPE_BADGE: Record<ConcurrencyAccountType, string> = { personal: '个人账号', manager: '管理账号', subaccount: '团队子账号（独立池）' }
const PRESET_BUTTONS: ReadonlyArray<{ preset: ConcurrencyPresetKey; label: string; hint: string }> = [
  { preset: 'standard_5', label: '标准 5/5（上限5）', hint: '全通道 5 · 上限 5' },
  { preset: 'unlocked_5_10', label: '默认 5/10（默认5 · 上限10）', hint: '全通道 5 · 上限 10' },
  { preset: 'max_10', label: '满额 10/10（上限10）', hint: '全通道 10 · 上限 10' },
]
const CHANNEL_FIELDS: ReadonlyArray<{ key: 'analysis' | 'image' | 'video' | 'voice'; label: string; desc: string }> = [
  { key: 'analysis', label: '分析', desc: '文本/剧本/拆解' },
  { key: 'image', label: '图像', desc: '角色/场景/分镜图' },
  { key: 'video', label: '视频', desc: '镜头/工具箱视频' },
  { key: 'voice', label: '语音', desc: '配音/音频合成' },
]

function clampChannelInput(raw: string, cap: number, fallback: number): number {
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return fallback
  return normalizeWorkflowConcurrencyValueWithCap(parsed, fallback, cap)
}

export function AccountConcurrencyModal({
  open,
  target,
  onClose,
  onSaved,
}: AccountConcurrencyModalProps) {
  const [draft, setDraft] = useState<UserConcurrencyPolicy>(() => normalizeUserConcurrencyPolicy())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const savingRef = useRef(false)

  useEffect(() => {
    if (!open || !target) return
    setDraft(normalizeUserConcurrencyPolicy(target.concurrency))
    setError('')
    setNotice('')
    savingRef.current = false
  }, [open, target])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !savingRef.current) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  if (!open || !target || typeof document === 'undefined') return null

  const submitPatch = async (payload: Record<string, unknown>, successText: string) => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch(`/api/admin/accounts/${encodeURIComponent(target.id)}/concurrency`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '保存并发配置失败'))
      }
      const data = (await response.json()) as { concurrency?: UserConcurrencyPolicy }
      const updated = normalizeUserConcurrencyPolicy(data.concurrency ?? draft)
      setDraft(updated)
      setNotice(successText)
      onSaved(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存并发配置失败')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const handleCapChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10)
    const nextCap = Number.isFinite(parsed)
      ? Math.max(MIN_WORKFLOW_CONCURRENCY, Math.min(MAX_WORKFLOW_CONCURRENCY, parsed))
      : normalizeUserConcurrencyCap(draft.cap)
    setDraft((prev) => ({
      cap: nextCap,
      analysis: Math.min(prev.analysis, nextCap),
      image: Math.min(prev.image, nextCap),
      video: Math.min(prev.video, nextCap),
      voice: Math.min(prev.voice, nextCap),
    }))
    setNotice('')
    setError('')
  }

  const handleChannelChange = (key: 'analysis' | 'image' | 'video' | 'voice', raw: string) => {
    setDraft((prev) => ({
      ...prev,
      [key]: clampChannelInput(raw, prev.cap, prev[key]),
    }))
    setNotice('')
    setError('')
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitPatch(
      { cap: draft.cap, analysis: draft.analysis, image: draft.image, video: draft.video, voice: draft.voice },
      `已保存 ${target.username} 并发配置（上限 ${draft.cap}）`,
    )
  }

  const typeLabel = target.accountType ? ACCOUNT_TYPE_BADGE[target.accountType] : (target.roleLabel || target.role || '独立账号')

  return createPortal(
    <div className="fos-viewport-theme nori-admin-portal">
      <div className="fos-overlay nori-adm-confirm-overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose() }}>
        <section role="dialog" aria-modal="true" aria-label={`并发上限配置 · ${target.username}`} data-testid="account-concurrency-modal" className="fos-accounts-dialog fos-dialog w-full max-w-[540px]">
          <div className="fos-dialog-head">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="m-0 text-[16px] font-bold text-[var(--fos-text-1)]">并发上限配置 · {target.username}</h2>
                <span className="rounded-full border border-[var(--fos-border-strong)] bg-[var(--fos-fill-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--fos-text-2)]">{typeLabel}</span>
                {target.managerName ? <span className="rounded-full border border-[var(--fos-info)]/25 bg-[var(--fos-info-soft,rgb(56_189_248_/_0.12))] px-2 py-0.5 text-[10px] font-medium text-[var(--fos-info)]">主号：{target.managerName}</span> : null}
              </div>
              <p className="mt-1 mb-0 text-[11.5px] text-[var(--fos-text-3)]">每位用户按独立执行池计算并发；子账号不与主账号共享池，上限可设 1–10。</p>
            </div>
            <button type="button" className="fos-dialog-x" disabled={saving} onClick={onClose} aria-label="关闭并发弹窗"><AppIcon name="close" className="h-4 w-4" /></button>
          </div>

          <form onSubmit={handleSubmit} className="fos-dialog-body space-y-4">
            <div>
              <div className="mb-2 text-[11.5px] font-semibold text-[var(--fos-text-2)]">快捷预设</div>
              <div className="grid gap-2 sm:grid-cols-3">
                {PRESET_BUTTONS.map((item) => (
                  <button key={item.preset} type="button" disabled={saving} data-testid={`concurrency-preset-${item.preset}`} onClick={() => void submitPatch({ preset: item.preset }, `已应用预设：${item.label}`)} className="rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-3 py-2 text-left transition-colors hover:border-[var(--fos-primary-border)] hover:bg-[var(--fos-primary-soft)] disabled:opacity-55">
                    <div className="text-[12px] font-semibold text-[var(--fos-text-1)]">{item.label}</div>
                    <div className="mt-0.5 text-[10.5px] text-[var(--fos-text-3)]">{item.hint}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-4)] p-3.5">
              <div>
                <label htmlFor="concurrency-cap-input" className="text-[12px] font-semibold text-[var(--fos-text-1)]">可调上限（1–10）</label>
                <p className="mt-0.5 mb-0 text-[11px] text-[var(--fos-text-3)]">调低上限会自动将各通道并发钳制到不超过该上限</p>
              </div>
              <input id="concurrency-cap-input" data-testid="concurrency-input-cap" type="number" min={MIN_WORKFLOW_CONCURRENCY} max={MAX_WORKFLOW_CONCURRENCY} step={1} disabled={saving} value={draft.cap} onChange={(e) => handleCapChange(e.target.value)} className="fos-input w-24 text-center text-[13px] font-bold tabular-nums" />
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {CHANNEL_FIELDS.map((item) => (
                <label key={item.key} className="block rounded-[10px] border border-[var(--fos-border-mid)] bg-[var(--fos-bg-4)] p-3">
                  <span className="block text-[12px] font-semibold text-[var(--fos-text-1)]">{item.label}</span>
                  <span className="mt-0.5 mb-2 block text-[10px] text-[var(--fos-text-3)]">{item.desc}</span>
                  <input type="number" aria-label={`${item.label}并发`} data-testid={`concurrency-input-${item.key}`} min={MIN_WORKFLOW_CONCURRENCY} max={draft.cap} step={1} disabled={saving} value={draft[item.key]} onChange={(e) => handleChannelChange(item.key, e.target.value)} className="fos-input w-full text-center text-[13px] font-semibold tabular-nums" />
                </label>
              ))}
            </div>

            {error ? <div role="alert" data-testid="concurrency-modal-error" className="rounded-[9px] border border-[var(--fos-danger)]/35 bg-[var(--fos-danger-soft)] px-3 py-2 text-[12px] text-[var(--fos-danger-text)]">{error}</div> : null}
            {notice ? <div role="status" data-testid="concurrency-modal-notice" className="rounded-[9px] border border-[var(--fos-success)]/35 bg-[var(--fos-success-soft)] px-3 py-2 text-[12px] text-[var(--fos-success)]">{notice}</div> : null}

            <div className="fos-dialog-foot !px-0 !pb-0">
              <button type="button" className="fos-btn fos-btn-ghost" disabled={saving} onClick={onClose}>关闭</button>
              <button type="submit" className="fos-btn fos-btn-primary" disabled={saving} data-testid="concurrency-save-btn">{saving ? '保存中…' : '保存并发配置'}</button>
            </div>
          </form>
        </section>
      </div>
    </div>,
    document.body,
  )
}
