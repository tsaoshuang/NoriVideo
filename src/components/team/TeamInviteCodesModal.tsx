'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocale } from 'next-intl'
import { ViewportDialogLayer } from '@/components/frameos/ViewportDialogLayer'
import '@/components/frameos/team-accounts.css'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'
import { notify } from '@/lib/ui/feedback'

interface TeamInviteRow {
  id: string
  code: string
  displayCode: string
  label: string
  maxUses: number
  usedCount: number
  expiresAt: string | null
  expired: boolean
  defaultPointMode: string
  status: string
  createdAt: string
}

export function TeamInviteCodesModal({ onClose }: { onClose: () => void }) {
  const locale = useLocale()
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [revokingId, setRevokingId] = useState('')
  const [error, setError] = useState('')
  const [seatInfo, setSeatInfo] = useState({ teamName: '我的团队', usedSeats: 1, seatLimit: 10, remainingSeats: 9, teamSeatsFrozen: false })
  const [codes, setCodes] = useState<TeamInviteRow[]>([])

  const [label, setLabel] = useState('成员协作邀请')
  const [maxUses, setMaxUses] = useState('5')
  const [expiresInDays, setExpiresInDays] = useState('7')
  const [defaultPointMode, setDefaultPointMode] = useState<'unlimited' | 'allocated'>('unlimited')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiFetch('/api/team/invite-codes', { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载团队邀请码失败'))
      const data = (await res.json()) as {
        teamName: string
        usedSeats: number
        seatLimit: number
        remainingSeats: number
        teamSeatsFrozen: boolean
        codes: TeamInviteRow[]
      }
      setSeatInfo({
        teamName: data.teamName,
        usedSeats: data.usedSeats,
        seatLimit: data.seatLimit,
        remainingSeats: data.remainingSeats,
        teamSeatsFrozen: data.teamSeatsFrozen,
      })
      setCodes(Array.isArray(data.codes) ? data.codes : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const createCode = async (event: FormEvent) => {
    event.preventDefault()
    if (creatingRef.current || creating) return
    creatingRef.current = true
    setCreating(true)
    setError('')
    try {
      const res = await apiFetch('/api/team/invite-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: label.trim() || '成员协作邀请',
          maxUses: Math.max(1, Number(maxUses) || 5),
          expiresInDays: Math.max(1, Number(expiresInDays) || 7),
          defaultPointMode,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '生成邀请码失败'))
      notify('团队邀请码已生成', 'success')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成邀请码失败')
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const revoke = async (id: string) => {
    setRevokingId(id)
    try {
      const res = await apiFetch(`/api/team/invite-codes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke' }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '撤销失败'))
      notify('已撤销该团队邀请码', 'success')
      await load()
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤销失败', 'error')
    } finally {
      setRevokingId('')
    }
  }

  const copyInviteLink = async (code: string) => {
    const link = `${window.location.origin}/${locale}/join/team?code=${encodeURIComponent(code)}`
    const ok = await copyTextToClipboard(link)
    notify(ok ? '已复制团队邀请链接' : '复制失败，请手动复制', ok ? 'success' : 'error')
  }

  return (
    <ViewportDialogLayer>
      <div
        className="fos-overlay z-[70]"
        role="dialog"
        aria-modal="true"
        aria-label="团队邀请码管理"
        onClick={(event) => {
          if (event.target === event.currentTarget && !creating) onClose()
        }}
      >
        <div className="fos-accounts-dialog fos-dialog my-auto max-h-[90vh] w-full max-w-[680px] overflow-y-auto p-6 text-[var(--fos-text-1)] space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[17px] font-bold text-[var(--fos-text-1)]">通过团队邀请码拉人（T 开头）</h3>
              <p className="mt-1 text-[12px] text-[var(--fos-text-3)]">
                成员扫码或打开链接自主设置账号密码，直接加入「{seatInfo.teamName}」，消耗团队席位，与外部推广分享码完全隔离。
              </p>
            </div>
            <button type="button" onClick={onClose} aria-label="关闭" className="fos-icon-btn">
              <AppIcon name="close" className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] px-4 py-2.5 text-[12px]">
            <span className="text-[var(--fos-text-2)]">当前团队席位（含主账号）</span>
            <strong className={seatInfo.remainingSeats <= 0 ? 'text-[var(--fos-warning)]' : 'text-[var(--fos-success)]'}>
              已用 {seatInfo.usedSeats} / {seatInfo.seatLimit}（剩余 {seatInfo.remainingSeats} 席）
            </strong>
          </div>

          {error ? (
            <div className="rounded-lg border border-[var(--fos-danger)]/25 bg-[var(--fos-danger-soft)] px-3 py-2 text-[12px] text-[var(--fos-danger-text)]">{error}</div>
          ) : null}

          <form onSubmit={(e) => void createCode(e)} className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--fos-border-mid)] bg-[var(--fos-fill-soft)] p-4 sm:grid-cols-4">
            <label className="space-y-1 text-[12px] sm:col-span-2">
              <span className="text-[var(--fos-text-2)]">备注名称</span>
              <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} className="fos-input w-full py-1.5 text-[12px]" />
            </label>
            <label className="space-y-1 text-[12px]">
              <span className="text-[var(--fos-text-2)]">可用人数</span>
              <input type="number" min={1} max={50} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className="fos-input w-full py-1.5 text-[12px]" />
            </label>
            <label className="space-y-1 text-[12px]">
              <span className="text-[var(--fos-text-2)]">有效天数</span>
              <input type="number" min={1} max={90} value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)} className="fos-input w-full py-1.5 text-[12px]" />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-4">
              <div className="flex items-center gap-2 text-[12px]">
                <span className="text-[var(--fos-text-2)]">新成员默认积分方式：</span>
                <button type="button" onClick={() => setDefaultPointMode('unlimited')} className={`fos-btn fos-btn-sm ${defaultPointMode === 'unlimited' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}>无限积分</button>
                <button type="button" onClick={() => setDefaultPointMode('allocated')} className={`fos-btn fos-btn-sm ${defaultPointMode === 'allocated' ? 'fos-btn-primary' : 'fos-btn-ghost'}`}>分配积分</button>
              </div>
              <button type="submit" disabled={creating || seatInfo.teamSeatsFrozen || seatInfo.remainingSeats <= 0} className="fos-btn fos-btn-primary fos-btn-sm">
                <AppIcon name="plus" className="h-3.5 w-3.5" />{creating ? '生成中…' : '生成团队邀请码'}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            {loading ? (
              <div className="py-6 text-center text-[12px] text-[var(--fos-text-3)]">正在加载邀请码…</div>
            ) : codes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--fos-border-mid)] py-6 text-center text-[12px] text-[var(--fos-text-3)]">
                还没有团队邀请码，点击上方按钮一键生成
              </div>
            ) : codes.map((row) => {
              const active = row.status === 'active' && !row.expired && row.usedCount < row.maxUses
              return (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--fos-border-mid)] bg-[var(--fos-bg-2)] px-4 py-3 text-[12px]">
                  <div>
                    <div className="flex items-center gap-2">
                      <code className="font-mono text-[13px] font-bold text-[var(--fos-text-1)]">{row.displayCode}</code>
                      <span className="text-[var(--fos-text-2)]">{row.label}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${active ? 'bg-[var(--fos-success-soft)] text-[var(--fos-success)]' : 'bg-[var(--fos-fill-soft)] text-[var(--fos-text-3)]'}`}>
                        {active ? '生效中' : row.status === 'revoked' ? '已撤销' : row.expired ? '已过期' : '已用完'}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--fos-text-3)]">
                      已用 {row.usedCount} / {row.maxUses} 人 · {row.defaultPointMode === 'allocated' ? '分配积分' : '无限积分'}
                      {row.expiresAt ? ` · 有效期至 ${new Date(row.expiresAt).toLocaleDateString('zh-CN')}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {active ? (
                      <>
                        <button type="button" onClick={() => void copyInviteLink(row.code)} className="fos-btn fos-btn-ghost fos-btn-sm">
                          <AppIcon name="copy" className="h-3.5 w-3.5" />复制链接
                        </button>
                        <button
                          type="button"
                          disabled={revokingId === row.id}
                          onClick={() => void revoke(row.id)}
                          className="fos-btn fos-btn-danger fos-btn-sm"
                        >
                          撤销
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </ViewportDialogLayer>
  )
}
