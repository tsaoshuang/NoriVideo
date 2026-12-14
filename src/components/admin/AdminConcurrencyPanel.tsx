'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AdminAlert, AdminEmpty, AdminLoading, AdminSearch } from '@/components/admin/PlatformAdminShell'
import { AccountConcurrencyModal, type AccountConcurrencyTarget, type ConcurrencyAccountType } from '@/components/admin/AccountConcurrencyModal'
import { AppIcon } from '@/components/ui/icons'
import { apiFetch } from '@/lib/api-fetch'
import { readApiErrorMessage } from '@/lib/api/read-error-message'
import { createLatestRequestTracker } from '@/lib/api/latest-request'
import {
  DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY,
  MAX_WORKFLOW_CONCURRENCY,
  normalizeUserConcurrencyPolicy,
  type ConcurrencyPresetKey,
  type UserConcurrencyPolicy,
} from '@/lib/workflow-concurrency'

export interface AdminConcurrencyUserItem {
  id: string
  username: string
  role: string
  roleLabel?: string | null
  accountType: ConcurrencyAccountType
  managerId: string | null
  managerName: string | null
  status: string
  phoneMasked: string | null
  canEdit: boolean
  concurrency: UserConcurrencyPolicy
}

export interface AdminConcurrencySummary {
  total: number
  customConfigured: number
  cappedAt5: number
  cappedAt10: number
  subaccounts: number
  managers: number
  personal: number
}

const EMPTY_SUMMARY: AdminConcurrencySummary = {
  total: 0,
  customConfigured: 0,
  cappedAt5: 0,
  cappedAt10: 0,
  subaccounts: 0,
  managers: 0,
  personal: 0,
}

type TypeFilter = 'all' | ConcurrencyAccountType

const ACCOUNT_TYPE_FILTERS: ReadonlyArray<{ key: TypeFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'manager', label: '管理账号' },
  { key: 'subaccount', label: '子账号（独立计算）' },
  { key: 'personal', label: '个人账号' },
]

const TYPE_PILL_META: Record<ConcurrencyAccountType, { label: string; cls: string }> = {
  manager: { label: '管理账号', cls: 'is-info' },
  subaccount: { label: '子账号', cls: 'is-internal' },
  personal: { label: '个人用户', cls: 'is-customer' },
}

function isCustomConcurrencyPolicy(c: UserConcurrencyPolicy): boolean {
  return (
    c.cap !== MAX_WORKFLOW_CONCURRENCY
    || c.analysis !== DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    || c.image !== DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    || c.video !== DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
    || c.voice !== DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY
  )
}

function summarizeItems(items: AdminConcurrencyUserItem[]): AdminConcurrencySummary {
  const summary: AdminConcurrencySummary = {
    total: items.length,
    customConfigured: 0,
    cappedAt5: 0,
    cappedAt10: 0,
    subaccounts: 0,
    managers: 0,
    personal: 0,
  }
  for (const item of items) {
    if (item.accountType === 'manager') summary.managers += 1
    else if (item.accountType === 'subaccount') summary.subaccounts += 1
    else summary.personal += 1

    const c = item.concurrency
    if (c.cap <= DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY) summary.cappedAt5 += 1
    if (c.cap >= MAX_WORKFLOW_CONCURRENCY) summary.cappedAt10 += 1
    if (isCustomConcurrencyPolicy(c)) {
      summary.customConfigured += 1
    }
  }
  return summary
}

export function AdminConcurrencyPanel() {
  const [items, setItems] = useState<AdminConcurrencyUserItem[]>([])
  const [serverSummary, setServerSummary] = useState<AdminConcurrencySummary>(EMPTY_SUMMARY)
  const [accountType, setAccountType] = useState<TypeFilter>('all')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [mutatingId, setMutatingId] = useState('')
  const [modalTarget, setModalTarget] = useState<AccountConcurrencyTarget | null>(null)
  const mutatingRef = useRef<string>('')
  const requestsRef = useRef(createLatestRequestTracker())

  const loadConcurrency = useCallback(async (opts?: { silent?: boolean; type?: TypeFilter; q?: string }) => {
    const request = requestsRef.current.begin()
    const silent = opts?.silent ?? false
    if (!silent) setLoading(true)
    else setRefreshing(true)
    setError('')
    try {
      const nextType = opts?.type ?? accountType
      const nextQuery = (opts?.q ?? query).trim()
      const params = new URLSearchParams()
      if (nextType !== 'all') params.set('accountType', nextType)
      if (nextQuery) params.set('q', nextQuery)
      const qs = params.toString()
      const response = await apiFetch(`/api/admin/accounts/concurrency${qs ? `?${qs}` : ''}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '加载独立并发配置失败'))
      const payload = (await response.json().catch(() => ({}))) as {
        items?: AdminConcurrencyUserItem[]
        summary?: Partial<AdminConcurrencySummary>
      }
      if (!requestsRef.current.isCurrent(request)) return
      const nextItems = Array.isArray(payload.items)
        ? payload.items.map((row) => ({ ...row, concurrency: normalizeUserConcurrencyPolicy(row.concurrency) }))
        : []
      setItems(nextItems)
      setServerSummary(
        payload.summary
          ? { ...EMPTY_SUMMARY, ...payload.summary }
          : summarizeItems(nextItems),
      )
    } catch (err) {
      if (!requestsRef.current.isCurrent(request)) return
      setError(err instanceof Error ? err.message : '加载独立并发配置失败')
    } finally {
      if (requestsRef.current.isCurrent(request)) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [accountType, query])

  useEffect(() => {
    const tracker = requestsRef.current
    const timer = window.setTimeout(() => {
      void loadConcurrency()
    }, query ? 150 : 0)
    return () => {
      window.clearTimeout(timer)
      tracker.invalidate()
    }
  }, [loadConcurrency, query])

  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return items.filter((item) => {
      if (accountType !== 'all' && item.accountType !== accountType) return false
      if (!needle) return true
      return (
        item.username.toLowerCase().includes(needle)
        || item.id.toLowerCase().includes(needle)
        || (item.managerName || '').toLowerCase().includes(needle)
        || (item.phoneMasked || '').toLowerCase().includes(needle)
      )
    })
  }, [accountType, items, query])

  const applyUpdatedPolicy = useCallback((userId: string, updated: UserConcurrencyPolicy) => {
    setItems((prev) => {
      const previousRow = prev.find((row) => row.id === userId)
      const next = prev.map((row) => (row.id === userId ? { ...row, concurrency: updated } : row))
      if (previousRow) {
        const oldPolicy = previousRow.concurrency
        setServerSummary((cur) => ({
          ...cur,
          cappedAt5: Math.max(0, cur.cappedAt5 + (updated.cap <= DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY ? 1 : 0) - (oldPolicy.cap <= DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY ? 1 : 0)),
          cappedAt10: Math.max(0, cur.cappedAt10 + (updated.cap >= MAX_WORKFLOW_CONCURRENCY ? 1 : 0) - (oldPolicy.cap >= MAX_WORKFLOW_CONCURRENCY ? 1 : 0)),
          customConfigured: Math.max(0, cur.customConfigured + (isCustomConcurrencyPolicy(updated) ? 1 : 0) - (isCustomConcurrencyPolicy(oldPolicy) ? 1 : 0)),
        }))
      }
      return next
    })
    setModalTarget((prev) => (prev && prev.id === userId ? { ...prev, concurrency: updated } : prev))
  }, [])

  const applyQuickPreset = async (item: AdminConcurrencyUserItem, preset: ConcurrencyPresetKey) => {
    if (mutatingRef.current) return
    mutatingRef.current = item.id
    setMutatingId(item.id)
    setError('')
    setNotice('')
    try {
      const response = await apiFetch(`/api/admin/accounts/${encodeURIComponent(item.id)}/concurrency`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset }),
      })
      if (!response.ok) throw new Error(await readApiErrorMessage(response, '更新并发预设失败'))
      const payload = (await response.json()) as { concurrency?: UserConcurrencyPolicy }
      const updated = normalizeUserConcurrencyPolicy(payload.concurrency)
      applyUpdatedPolicy(item.id, updated)
      setNotice(`已将「${item.username}」设置为${preset === 'standard_5' ? '标准 5（上限 5）' : '满额 10（上限 10）'}。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新并发预设失败')
    } finally {
      mutatingRef.current = ''
      setMutatingId('')
    }
  }

  return (
    <section className="nori-admin-panel" data-testid="admin-concurrency-panel">
      <div className="nori-admin-panel-head">
        <div>
          <h2>独立用户并发管理（5 / 10 独立执行池）</h2>
          <p>每位账号（个人用户、管理账号、团队子账号）按独立执行池计算并发；默认 5 路、可调上限最高 10 路。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="nori-admin-pill">总独立账号 {serverSummary.total}</span>
          <span className="nori-admin-pill is-info">管理账号 {serverSummary.managers}</span>
          <span className="nori-admin-pill is-internal">团队子账号（独立池） {serverSummary.subaccounts}</span>
          <span className="nori-admin-pill is-customer">个人用户 {serverSummary.personal}</span>
          <span className="nori-admin-pill is-ok">高并发 10 上限 {serverSummary.cappedAt10}</span>
          <span className="nori-admin-pill is-warn">限额 ≤5 {serverSummary.cappedAt5}</span>
        </div>
      </div>

      <div className="nori-admin-toolbar-bar">
        <div className="nori-admin-seg" role="tablist" aria-label="按账号类型筛选并发列表">
          {ACCOUNT_TYPE_FILTERS.map((opt) => (
            <button key={opt.key} type="button" role="tab" aria-selected={accountType === opt.key} data-testid={`concurrency-filter-${opt.key}`} className={`nori-admin-seg-btn${accountType === opt.key ? ' is-active' : ''}`} onClick={() => setAccountType(opt.key)}>{opt.label}</button>
          ))}
        </div>
        <div className="nori-admin-filter-row">
          <AdminSearch value={query} onChange={setQuery} placeholder="搜索账号名 / 主账号 / 手机 / ID" />
          <button type="button" disabled={loading || refreshing} onClick={() => void loadConcurrency({ silent: true })} className="fos-btn fos-btn-ghost fos-btn-sm">
            <AppIcon name="refresh" className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
      </div>

      {error ? <div className="px-5 pt-4"><AdminAlert tone="error" onDismiss={() => setError('')}>{error}</AdminAlert></div> : null}
      {notice ? <div className="px-5 pt-4"><AdminAlert tone="success" onDismiss={() => setNotice('')}>{notice}</AdminAlert></div> : null}

      <div className="nori-admin-panel-body overflow-x-auto">
        {loading ? (
          <AdminLoading label="正在加载独立账号并发配置…" />
        ) : visibleItems.length === 0 ? (
          <AdminEmpty icon="bolt">没有匹配的账号并发记录</AdminEmpty>
        ) : (
          <table className="w-full text-left text-[12px]" data-testid="admin-concurrency-table">
            <thead className="border-b border-[var(--adm-hairline)] text-[var(--fos-text-3)]">
              <tr>
                <th className="px-3 py-2.5">账号</th>
                <th className="px-3 py-2.5">身份 / 归属</th>
                <th className="px-3 py-2.5">四通道并发（分析 / 图像 / 视频 / 语音）</th>
                <th className="px-3 py-2.5">上限状态</th>
                <th className="px-3 py-2.5 text-right">快捷操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--adm-hairline)]">
              {visibleItems.map((item) => {
                const c = item.concurrency
                const pillMeta = TYPE_PILL_META[item.accountType]
                const busy = mutatingId === item.id
                return (
                  <tr key={item.id} data-testid={`concurrency-row-${item.id}`} className="hover:bg-[var(--adm-row-hover)]">
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        <strong className="text-[var(--fos-text-1)]">{item.username}</strong>
                        <span className={`nori-admin-pill ${item.status === 'active' ? 'is-ok' : 'is-bad'}`}><i />{item.status === 'active' ? '启用' : '停用'}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--fos-text-4)]">{item.phoneMasked || item.id}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`nori-admin-pill ${pillMeta.cls}`}>{item.roleLabel || pillMeta.label}</span>
                        {item.accountType === 'subaccount' ? <span className="nori-admin-pill">主号：{item.managerName || item.managerId || '未知'}</span> : null}
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-[11.5px] tabular-nums text-[var(--fos-text-2)]">分析 {c.analysis} · 图像 {c.image} · 视频 {c.video} · 语音 {c.voice}</td>
                    <td className="px-3 py-3">
                      <span className={`nori-admin-pill ${c.cap <= DEFAULT_ANALYSIS_WORKFLOW_CONCURRENCY ? 'is-warn' : 'is-ok'}`}>上限 {c.cap}</span>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button type="button" disabled={!item.canEdit || busy} data-testid={`concurrency-quick-5-${item.id}`} onClick={() => void applyQuickPreset(item, 'standard_5')} className="fos-btn fos-btn-ghost fos-btn-sm">设为 5</button>
                        <button type="button" disabled={!item.canEdit || busy} data-testid={`concurrency-quick-10-${item.id}`} onClick={() => void applyQuickPreset(item, 'max_10')} className="fos-btn fos-btn-ghost fos-btn-sm">设为 10</button>
                        <button type="button" disabled={!item.canEdit || busy} data-testid={`concurrency-edit-${item.id}`} onClick={() => setModalTarget({ id: item.id, username: item.username, role: item.role, roleLabel: item.roleLabel, accountType: item.accountType, managerName: item.managerName, concurrency: c })} className="fos-btn fos-btn-primary fos-btn-sm">精细调整</button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <AccountConcurrencyModal open={Boolean(modalTarget)} target={modalTarget} onClose={() => setModalTarget(null)} onSaved={(updated) => { if (!modalTarget) return; applyUpdatedPolicy(modalTarget.id, updated); setNotice(`已更新「${modalTarget.username}」的独立并发配置（上限 ${updated.cap}）。`) }} />
    </section>
  )
}
