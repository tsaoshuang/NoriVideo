'use client'

import { useRef, useState, type FormEvent } from 'react'
import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { notifyBalanceChanged } from '@/lib/billing/client'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { notify } from '@/lib/ui/feedback'

export interface CreditRedeemResult {
  code: string
  pointsGranted: number
  balanceAfterCny: number
  balanceAfterPoints: number
  redeemedAt: string
}

interface CreditRedeemCardProps {
  compact?: boolean
  onRedeemed?: (result: CreditRedeemResult) => void | Promise<void>
}

export function CreditRedeemCard({ compact = false, onRedeemed }: CreditRedeemCardProps) {
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [successResult, setSuccessResult] = useState<CreditRedeemResult | null>(null)
  const submittingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submittingRef.current || submitting) return

    const cleaned = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
    if (cleaned.length < 4) {
      setError('请输入有效的积分兑换码（至少 4 位字符）。')
      setSuccessResult(null)
      inputRef.current?.focus()
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    setError('')
    setSuccessResult(null)
    try {
      const response = await apiFetch('/api/billing/redeem-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-silent-paywall': '1',
        },
        body: JSON.stringify({ code: cleaned }),
      })
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, '兑换失败，请核对兑换码后重试。'))
      }
      const data = (await response.json()) as CreditRedeemResult
      setCode('')
      setSuccessResult(data)
      notify(`兑换成功！已到账 +${data.pointsGranted.toLocaleString('zh-CN')} 积分`, 'success')
      notifyBalanceChanged()
      await onRedeemed?.(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : '兑换失败，请稍后重试。')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <section
      aria-label="积分兑换码充值"
      data-testid={compact ? 'credit-redeem-card-compact' : 'credit-redeem-card'}
      className={
        compact
          ? 'mt-3 rounded-[12px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-1)] p-3.5'
          : 'rounded-[16px] border border-[var(--fos-border-soft)] bg-[var(--fos-bg-2)] p-5'
      }
    >
      <div className={compact ? 'flex flex-col gap-2.5' : 'flex flex-col gap-4 md:flex-row md:items-center md:justify-between'}>
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-[var(--fos-primary-text)]" aria-hidden="true" />
            <h3 className={compact ? 'text-[13px] font-bold text-[var(--fos-text-1)]' : 'text-[16px] font-bold text-[var(--fos-text-1)]'}>
              积分兑换码充值
            </h3>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              永久有效
            </span>
          </div>
          <p className={compact ? 'text-[11px] text-[var(--fos-text-3)]' : 'text-[12px] text-[var(--fos-text-3)]'}>
            输入管理员发放的积分兑换码（如 RC...），立即兑换为永久算力积分。
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className={`flex items-center gap-2 ${compact ? 'w-full' : 'w-full md:w-[420px]'}`}>
          <input
            ref={inputRef}
            type="text"
            maxLength={32}
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))
              if (error) setError('')
            }}
            disabled={submitting}
            placeholder="请输入管理员发放的积分兑换码，如 RC..."
            aria-label="积分兑换码"
            data-testid="credit-redeem-input"
            className={`fos-input flex-1 font-mono tracking-wider ${compact ? 'h-9 text-[12px]' : 'h-10 text-[13px]'}`}
          />
          <button
            type="submit"
            disabled={submitting}
            data-testid="credit-redeem-submit"
            className={`fos-btn fos-btn-primary shrink-0 ${compact ? 'fos-btn-sm' : ''}`}
          >
            {submitting ? (
              <>
                <Loader2 size={14} className="mr-1 animate-spin" aria-hidden="true" />
                <span>兑换中…</span>
              </>
            ) : (
              <span>立即兑换</span>
            )}
          </button>
        </form>
      </div>

      {successResult ? (
        <div
          role="status"
          data-testid="credit-redeem-success"
          className="mt-3 flex items-center gap-2 rounded-[10px] border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-200"
        >
          <CheckCircle2 size={14} className="shrink-0 text-emerald-300" aria-hidden="true" />
          <span>
            兑换成功！已到账 +{successResult.pointsGranted.toLocaleString('zh-CN')} 积分，当前可用{' '}
            <strong className="font-mono">{successResult.balanceAfterPoints.toLocaleString('zh-CN')}</strong> 积分
          </span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-testid="credit-redeem-error"
          className="mt-3 flex items-center gap-2 rounded-[10px] border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-200"
        >
          <AlertCircle size={14} className="shrink-0 text-rose-300" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}
    </section>
  )
}
