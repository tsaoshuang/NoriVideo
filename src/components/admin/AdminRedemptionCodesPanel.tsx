'use client'

import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { AdminAlert } from '@/components/admin/PlatformAdminShell'
import { AppIcon, Check, Copy, KeyRound, Plus } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { copyTextToClipboard } from '@/lib/ui/clipboard'

export interface CreditRedemptionRecentRecord {
  id: string
  userId: string
  userName?: string | null
  name?: string | null
  userPhoneMasked?: string | null
  phoneMasked?: string | null
  pointsGranted: number
  redeemedAt: string
}

export interface CreditRedemptionCodeItem {
  id: string
  code: string
  label: string | null
  points: number
  maxUses: number
  usedCount: number
  maxUsesPerUser: number
  status: 'active' | 'disabled' | string
  expiresAt: string | null
  isExpired?: boolean
  createdByUserId?: string
  createdByName?: string | null
  createdAt: string
  recentRedemptions?: CreditRedemptionRecentRecord[]
}

interface RedemptionSummary {
  totalCodes: number
  activeCodes: number
  totalRedemptions: number
  totalPointsGranted: number
}

const EMPTY_SUMMARY: RedemptionSummary = { totalCodes: 0, activeCodes: 0, totalRedemptions: 0, totalPointsGranted: 0 }

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '永久有效'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '永久有效'
  return d.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function AdminRedemptionCodesPanel() {
  const [summary, setSummary] = useState<RedemptionSummary>(EMPTY_SUMMARY)
  const [codes, setCodes] = useState<CreditRedemptionCodeItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const pageSize = 20
  const [loading, setLoading] = useState(true)
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all')

  const [points, setPoints] = useState('1000')
  const [maxUses, setMaxUses] = useState('1')
  const [unlimitedUses, setUnlimitedUses] = useState(false)
  const [maxUsesPerUser, setMaxUsesPerUser] = useState('1')
  const [expiresLocal, setExpiresLocal] = useState('')
  const [count, setCount] = useState('1')
  const [customCode, setCustomCode] = useState('')
  const [label, setLabel] = useState('')
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const [createdBatch, setCreatedBatch] = useState<CreditRedemptionCodeItem[]>([])

  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editingRow, setEditingRow] = useState<CreditRedemptionCodeItem | null>(null)
  const [editMaxUses, setEditMaxUses] = useState('1')
  const [editMaxPerUser, setEditMaxPerUser] = useState('1')
  const [editExpiresLocal, setEditExpiresLocal] = useState('')
  const [editLabel, setEditLabel] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadCodes = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize), status: statusFilter })
      if (appliedSearch) qs.set('q', appliedSearch)
      const res = await apiFetch(`/api/admin/redemption-codes?${qs.toString()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '加载积分兑换码失败'))
      const data = (await res.json()) as { summary?: RedemptionSummary; codes?: CreditRedemptionCodeItem[]; total?: number }
      setSummary(data.summary ?? EMPTY_SUMMARY)
      setCodes(Array.isArray(data.codes) ? data.codes : [])
      setTotal(Number(data.total || 0))
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载积分兑换码失败')
    } finally {
      setLoading(false)
    }
  }, [page, statusFilter, appliedSearch])

  useEffect(() => { void loadCodes() }, [loadCodes])

  const copyText = async (key: string, text: string, successLabel: string) => {
    const ok = await copyTextToClipboard(text)
    if (ok) {
      setCopiedKey(key)
      setNotice(successLabel)
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600)
    } else {
      setError('复制失败，请手动选中复制。')
    }
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (creatingRef.current || creating) return
    const parsedPoints = Number.parseInt(points.trim(), 10)
    const parsedCount = Number.parseInt(count.trim() || '1', 10)
    const parsedMaxUses = unlimitedUses ? 0 : Number.parseInt(maxUses.trim() || '1', 10)
    const parsedPerUser = Number.parseInt(maxUsesPerUser.trim() || '1', 10)
    if (!Number.isFinite(parsedPoints) || parsedPoints < 1 || parsedPoints > 10_000_000) return setError('积分额度需为 1–10,000,000 的整数。')
    if (!Number.isFinite(parsedCount) || parsedCount < 1 || parsedCount > 100) return setError('生成数量需在 1–100 之间。')
    if (!unlimitedUses && (!Number.isFinite(parsedMaxUses) || parsedMaxUses < 1)) return setError('请填写有效的兑换次数上限，或勾选「不限次数」。')
    if (!Number.isFinite(parsedPerUser) || parsedPerUser < 0) return setError('每人限兑次数不能小于 0（0 表示不限）。')
    let expiresAtIso: string | null = null
    if (expiresLocal.trim()) {
      const parsedDate = new Date(expiresLocal)
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) return setError('自定义截止时间无效或已过期，请重新选择或清空设为永久。')
      expiresAtIso = parsedDate.toISOString()
    }
    creatingRef.current = true
    setCreating(true)
    setError('')
    setNotice('')
    try {
      const res = await apiFetch('/api/admin/redemption-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          points: parsedPoints,
          maxUses: parsedMaxUses,
          maxUsesPerUser: parsedPerUser,
          count: parsedCount,
          code: parsedCount === 1 && customCode.trim() ? customCode.trim() : null,
          label: label.trim() || null,
          expiresAt: expiresAtIso,
        }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '生成积分兑换码失败'))
      const data = (await res.json()) as { codes?: CreditRedemptionCodeItem[] }
      const batch = Array.isArray(data.codes) ? data.codes : []
      setCreatedBatch(batch)
      setCustomCode('')
      setLabel('')
      setNotice(`已成功生成 ${batch.length} 枚积分兑换码（单码面额 +${parsedPoints.toLocaleString('zh-CN')} 积分）。`)
      setPage(1)
      await loadCodes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成积分兑换码失败')
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const handleToggleStatus = async (row: CreditRedemptionCodeItem) => {
    if (togglingId) return
    setTogglingId(row.id)
    setError('')
    const nextStatus = row.status === 'active' ? 'disabled' : 'active'
    try {
      const res = await apiFetch('/api/admin/redemption-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, status: nextStatus }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '更新兑换码状态失败'))
      setNotice(`兑换码 ${row.code} 已${nextStatus === 'active' ? '恢复启用' : '停用'}。`)
      await loadCodes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新兑换码状态失败')
    } finally {
      setTogglingId(null)
    }
  }

  const handleSaveEdit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editingRow || savingEdit) return
    const nextMaxUses = Number.parseInt(editMaxUses.trim() || '0', 10)
    const nextMaxPerUser = Number.parseInt(editMaxPerUser.trim() || '1', 10)
    if (!Number.isFinite(nextMaxUses) || nextMaxUses < 0 || !Number.isFinite(nextMaxPerUser) || nextMaxPerUser < 0) {
      return setError('上限与每人限兑需为 >= 0 的整数（0 表示不限）。')
    }
    let nextExpiresAt: string | null = null
    if (editExpiresLocal.trim()) {
      const d = new Date(editExpiresLocal)
      if (Number.isNaN(d.getTime())) return setError('截止时间格式无效。')
      nextExpiresAt = d.toISOString()
    }
    setSavingEdit(true)
    setError('')
    try {
      const res = await apiFetch('/api/admin/redemption-codes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editingRow.id, maxUses: nextMaxUses, maxUsesPerUser: nextMaxPerUser, expiresAt: nextExpiresAt, label: editLabel.trim() || null }),
      })
      if (!res.ok) throw new Error(await readApiErrorMessage(res, '保存兑换码配置失败'))
      setNotice(`兑换码 ${editingRow.code} 配置已更新。`)
      setEditingRow(null)
      await loadCodes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存兑换码配置失败')
    } finally {
      setSavingEdit(false)
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const parsedCountNum = Number.parseInt(count || '1', 10) || 1

  return (
    <section className="nori-admin-panel" data-testid="admin-redemption-codes-panel">
      <div className="nori-admin-panel-head">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound size={15} className="text-emerald-300" aria-hidden="true" />
            <h2>积分兑换码管理（仅 Admin 生成）</h2>
            <span className="nori-admin-pill">兑换码总数 {summary.totalCodes}</span>
            <span className="nori-admin-pill is-ok">生效中 {summary.activeCodes}</span>
            <span className="nori-admin-pill">累计兑换 {summary.totalRedemptions} 人次</span>
            <span className="nori-admin-pill is-info">累计发放 {summary.totalPointsGranted.toLocaleString('zh-CN')} 积分</span>
          </div>
          <p>仅平台超级管理员可生成与管理积分兑换码；用户可在「算力充值」或「余额不足弹窗」输入兑换码直接充值永久积分。</p>
        </div>
        <button type="button" className="fos-btn fos-btn-ghost fos-btn-sm" disabled={loading} onClick={() => void loadCodes()}>
          <AppIcon name="refresh" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
        </button>
      </div>

      <div className="nori-admin-panel-body space-y-5">
        {error ? <AdminAlert tone="error" onDismiss={() => setError('')}>{error}</AdminAlert> : null}
        {notice ? <AdminAlert tone="success" onDismiss={() => setNotice('')}>{notice}</AdminAlert> : null}

        <form onSubmit={(e) => void handleCreate(e)} className="grid gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-4 md:grid-cols-12">
          <label className="space-y-1 text-[12px] md:col-span-2">
            <span className="text-white/75">积分额度</span>
            <input type="number" min={1} max={10000000} value={points} onChange={(e) => setPoints(e.target.value)} disabled={creating} className="fos-input w-full font-mono" data-testid="admin-redeem-points-input" />
          </label>
          <div className="space-y-1 text-[12px] md:col-span-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-white/75">兑换次数上限</span>
              <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-white/65">
                <input type="checkbox" checked={unlimitedUses} onChange={(e) => setUnlimitedUses(e.target.checked)} disabled={creating} />
                <span>不限次数 (0)</span>
              </label>
            </div>
            <input type="number" min={1} max={1000000} value={unlimitedUses ? '0' : maxUses} onChange={(e) => setMaxUses(e.target.value)} disabled={creating || unlimitedUses} placeholder={unlimitedUses ? '0 = 不限' : '1'} className="fos-input w-full font-mono" data-testid="admin-redeem-max-uses-input" />
          </div>
          <label className="space-y-1 text-[12px] md:col-span-2">
            <span className="text-white/75">每人限兑次数</span>
            <input type="number" min={0} max={1000} value={maxUsesPerUser} onChange={(e) => setMaxUsesPerUser(e.target.value)} disabled={creating} className="fos-input w-full font-mono" data-testid="admin-redeem-per-user-input" />
          </label>
          <label className="space-y-1 text-[12px] md:col-span-2">
            <span className="text-white/75">生成数量 (1–100)</span>
            <input type="number" min={1} max={100} value={count} onChange={(e) => setCount(e.target.value)} disabled={creating} className="fos-input w-full font-mono" data-testid="admin-redeem-count-input" />
          </label>
          <label className="space-y-1 text-[12px] md:col-span-3">
            <span className="text-white/75">自定义兑换码（仅数量=1）</span>
            <input type="text" value={parsedCountNum === 1 ? customCode : ''} onChange={(e) => setCustomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32))} disabled={creating || parsedCountNum !== 1} placeholder={parsedCountNum === 1 ? '留空自动生成 RC...' : '批量生成自动编号'} className="fos-input w-full font-mono" data-testid="admin-redeem-custom-code-input" />
          </label>
          <div className="space-y-1 text-[12px] md:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-white/75">有效期（留空=永久）</span>
              <div className="flex items-center gap-1 text-[11px]">
                <button type="button" onClick={() => setExpiresLocal(toLocalInput(new Date(Date.now() + 7 * 86_400_000).toISOString()))} className="rounded border border-white/15 px-1.5 py-0.5 text-white/70 hover:text-white">7天</button>
                <button type="button" onClick={() => setExpiresLocal(toLocalInput(new Date(Date.now() + 30 * 86_400_000).toISOString()))} className="rounded border border-white/15 px-1.5 py-0.5 text-white/70 hover:text-white">30天</button>
                <button type="button" onClick={() => setExpiresLocal('')} className="rounded border border-white/15 px-1.5 py-0.5 text-white/70 hover:text-white">永久</button>
              </div>
            </div>
            <input type="datetime-local" value={expiresLocal} onChange={(e) => setExpiresLocal(e.target.value)} disabled={creating} className="fos-input w-full font-mono text-[12px]" />
          </div>
          <label className="space-y-1 text-[12px] md:col-span-5">
            <span className="text-white/75">备注说明（选填）</span>
            <input type="text" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} disabled={creating} placeholder="如：直播活动补偿 / 代理大礼包" className="fos-input w-full" data-testid="admin-redeem-label-input" />
          </label>
          <div className="flex items-end md:col-span-2">
            <button type="submit" disabled={creating} className="fos-btn fos-btn-primary fos-btn-sm w-full justify-center" data-testid="admin-create-redemption-code-btn">
              <Plus size={14} aria-hidden="true" /><span>{creating ? '生成中…' : '生成兑换码'}</span>
            </button>
          </div>
        </form>

        {createdBatch.length > 0 ? (
          <div data-testid="admin-created-redemption-codes" className="space-y-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-3.5 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-emerald-200">最新生成 {createdBatch.length} 枚积分兑换码（点击可单独复制）：</span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void copyText('batch-codes', createdBatch.map((c) => c.code).join('\n'), `已复制全部 ${createdBatch.length} 个兑换码`)} className="fos-btn fos-btn-soft fos-btn-sm">一键复制全部兑换码</button>
                <button type="button" onClick={() => void copyText('batch-summary', createdBatch.map((c) => `${c.code} | +${c.points}积分 | 限兑${c.maxUses === 0 ? '不限' : c.maxUses}次${c.label ? ` | ${c.label}` : ''}`).join('\n'), '已复制兑换码与额度明细')} className="fos-btn fos-btn-ghost fos-btn-sm">复制汇总明细</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {createdBatch.map((item) => (
                <button key={item.id} type="button" onClick={() => void copyText(item.id, item.code, `已复制兑换码 ${item.code}`)} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-black/25 px-2.5 py-1 font-mono text-[12px] text-emerald-100 hover:bg-black/40">
                  <span>{item.code}</span><span className="text-[11px] text-emerald-300">+{item.points}</span>{copiedKey === item.id ? <Check size={11} /> : <Copy size={11} />}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {([{ key: 'all', label: '全部' }, { key: 'active', label: '生效中' }, { key: 'disabled', label: '已停用' }] as const).map((tab) => (
              <button key={tab.key} type="button" onClick={() => { setStatusFilter(tab.key); setPage(1) }} className={`rounded-lg border px-3 py-1 text-[12px] font-medium ${statusFilter === tab.key ? 'border-[var(--fos-primary-border)] bg-[var(--fos-primary-soft)] text-[var(--fos-primary-text)]' : 'border-white/10 bg-white/[0.02] text-white/60 hover:text-white'}`}>{tab.label}</button>
            ))}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); setPage(1); setAppliedSearch(searchInput.trim()) }} className="flex items-center gap-2">
            <input type="text" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="搜索兑换码 / 备注" className="fos-input h-8 w-[210px] text-[12px]" />
            <button type="submit" className="fos-btn fos-btn-soft fos-btn-sm">查询</button>
          </form>
        </div>

        {editingRow ? (
          <form onSubmit={(e) => void handleSaveEdit(e)} className="grid gap-3 rounded-xl border border-sky-400/30 bg-sky-500/10 p-3.5 md:grid-cols-12">
            <div className="flex items-center font-mono text-[12.5px] font-semibold text-sky-200 md:col-span-2">编辑 {editingRow.code}</div>
            <label className="space-y-1 text-[11.5px] md:col-span-2"><span className="text-white/70">总上限 (0=不限)</span><input type="number" min={0} max={1000000} value={editMaxUses} onChange={(e) => setEditMaxUses(e.target.value)} className="fos-input h-8 w-full font-mono text-[12px]" /></label>
            <label className="space-y-1 text-[11.5px] md:col-span-2"><span className="text-white/70">每人限兑 (0=不限)</span><input type="number" min={0} max={1000} value={editMaxPerUser} onChange={(e) => setEditMaxPerUser(e.target.value)} className="fos-input h-8 w-full font-mono text-[12px]" /></label>
            <label className="space-y-1 text-[11.5px] md:col-span-3"><span className="text-white/70">有效期（清空=永久）</span><input type="datetime-local" value={editExpiresLocal} onChange={(e) => setEditExpiresLocal(e.target.value)} className="fos-input h-8 w-full font-mono text-[11.5px]" /></label>
            <label className="space-y-1 text-[11.5px] md:col-span-2"><span className="text-white/70">备注</span><input type="text" maxLength={120} value={editLabel} onChange={(e) => setEditLabel(e.target.value)} className="fos-input h-8 w-full text-[12px]" /></label>
            <div className="flex items-end justify-end gap-1.5 md:col-span-1">
              <button type="submit" disabled={savingEdit} className="fos-btn fos-btn-primary fos-btn-sm">保存</button>
              <button type="button" onClick={() => setEditingRow(null)} className="fos-btn fos-btn-ghost fos-btn-sm">取消</button>
            </div>
          </form>
        ) : null}

        <div className="overflow-x-auto rounded-xl border border-white/10">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-white/10 bg-white/[0.03] text-white/60">
              <tr>
                <th className="px-3.5 py-2.5 font-medium">兑换码</th><th className="px-3.5 py-2.5 font-medium">积分面额</th><th className="px-3.5 py-2.5 font-medium">已兑 / 上限</th>
                <th className="px-3.5 py-2.5 font-medium">每人限兑</th><th className="px-3.5 py-2.5 font-medium">有效期</th><th className="px-3.5 py-2.5 font-medium">状态</th>
                <th className="px-3.5 py-2.5 font-medium">备注 / 兑换记录</th><th className="px-3.5 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {loading ? (
                <tr><td colSpan={8} className="px-3.5 py-6 text-center text-white/50">加载中…</td></tr>
              ) : codes.length === 0 ? (
                <tr><td colSpan={8} className="px-3.5 py-6 text-center text-white/50">暂无符合条件的积分兑换码。</td></tr>
              ) : (
                codes.map((row) => {
                  const expired = Boolean(row.isExpired || (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()))
                  const exhausted = row.maxUses > 0 && row.usedCount >= row.maxUses
                  const statusLabel = row.status !== 'active' ? '已停用' : expired ? '已过期' : exhausted ? '已领完' : '生效中'
                  const statusCls = statusLabel === '生效中' ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300' : 'border-white/15 bg-white/5 text-white/55'
                  const recent = row.recentRedemptions || []
                  const isExpanded = expandedId === row.id
                  return (
                    <Fragment key={row.id}>
                      <tr className="hover:bg-white/[0.02]">
                        <td className="px-3.5 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <code className="font-mono text-[13px] font-semibold text-white">{row.code}</code>
                            <button type="button" onClick={() => void copyText(row.id, row.code, `已复制 ${row.code}`)} className="inline-flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[10.5px] text-white/65 hover:text-white">
                              {copiedKey === row.id ? <Check size={10} /> : <Copy size={10} />}<span>{copiedKey === row.id ? '已复制' : '复制'}</span>
                            </button>
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold text-emerald-300">+{row.points.toLocaleString('zh-CN')} 积分</td>
                        <td className="px-3.5 py-2.5 font-mono text-white/85">{row.usedCount} / {row.maxUses === 0 ? '不限' : row.maxUses}</td>
                        <td className="px-3.5 py-2.5 font-mono text-white/75">{row.maxUsesPerUser === 0 ? '不限' : `${row.maxUsesPerUser} 次`}</td>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] text-white/70">{formatDateTime(row.expiresAt)}</td>
                        <td className="px-3.5 py-2.5"><span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${statusCls}`}>{statusLabel}</span></td>
                        <td className="px-3.5 py-2.5">
                          <div className="text-white/75">{row.label || '—'}</div>
                          {recent.length > 0 ? <button type="button" onClick={() => setExpandedId(isExpanded ? null : row.id)} className="mt-0.5 text-[11px] text-sky-300 hover:underline">{isExpanded ? '收起记录' : `查看最近 ${recent.length} 条兑换`}</button> : null}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button type="button" onClick={() => { setEditingRow(row); setEditMaxUses(String(row.maxUses)); setEditMaxPerUser(String(row.maxUsesPerUser)); setEditExpiresLocal(toLocalInput(row.expiresAt)); setEditLabel(row.label || ''); setError('') }} className="fos-btn fos-btn-ghost fos-btn-sm">编辑</button>
                            <button type="button" disabled={togglingId === row.id} onClick={() => void handleToggleStatus(row)} className="fos-btn fos-btn-ghost fos-btn-sm">{row.status === 'active' ? '停用' : '启用'}</button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && recent.length > 0 ? (
                        <tr className="bg-white/[0.02]">
                          <td colSpan={8} className="px-4 py-2.5">
                            <div className="flex flex-wrap gap-2 text-[11px]">
                              {recent.map((rec) => (
                                <span key={rec.id} className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 font-mono text-white/80">
                                  {rec.userName || rec.name || rec.userId.slice(0, 8)}{(rec.userPhoneMasked || rec.phoneMasked) ? ` (${rec.userPhoneMasked || rec.phoneMasked})` : ''} · +{rec.pointsGranted} 分 · {formatDateTime(rec.redeemedAt)}
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 ? (
          <div className="flex items-center justify-between text-[12px] text-white/60">
            <span>共 {total} 枚 · 第 {page} / {totalPages} 页</span>
            <div className="flex items-center gap-2">
              <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))} className="fos-btn fos-btn-ghost fos-btn-sm">上一页</button>
              <button type="button" disabled={page >= totalPages || loading} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="fos-btn fos-btn-ghost fos-btn-sm">下一页</button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
